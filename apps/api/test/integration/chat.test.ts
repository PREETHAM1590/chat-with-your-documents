import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { REFUSAL_TEXT } from '@rag/shared';
import type { CitationDTO, SseEvent } from '@rag/shared';
import { setupTestDb, resetDb, makeUser, uploadAndIngest } from '../helpers';
import { makeFakeEmbedder } from '../fakeEmbedder';
import { parseSse } from '../sse';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import { MockLlm } from '../../src/answer/mock';
import type { LlmClient, PromptInput } from '../../src/answer/llm';

const mock = new MockLlm();
const streamSpy = vi.fn<LlmClient['stream']>((i, t, s) => mock.stream(i, t, s));
let llmImpl: LlmClient['stream'] = streamSpy;
const llm: LlmClient = { name: 'mock', stream: (i, t, s) => llmImpl(i, t, s) };

const app = createApp({ llm, embedder: makeFakeEmbedder(), enqueue: vi.fn(async () => {}), rateLimit: false });

const WARRANTY = 'The Falcon X200 warranty period is 24 months from the date of purchase. Batteries are covered for 6 months.';
/** Session cookie for a raw http request (supertest's agent only talks to its own ephemeral server). */
async function loginCookie(u: { email: string; password: string }): Promise<string> {
  const { default: request } = await import('supertest');
  const res = await request(app).post('/api/auth/login').send({ email: u.email, password: u.password });
  return (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
}
const ask = (agent: Awaited<ReturnType<typeof makeUser>>['agent'], body: object) =>
  agent.post('/api/chat').send(body).buffer(true);
const events = (text: string) => parseSse(text);
const of = <T extends SseEvent['type']>(es: SseEvent[], type: T) => es.filter((e): e is Extract<SseEvent, { type: T }> => e.type === type);

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
  streamSpy.mockClear();
  llmImpl = streamSpy;
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

describe('POST /api/chat', () => {
  it('answers from the user documents with citations and persists the conversation', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const res = await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(res.headers['cache-control']).toBe('no-cache, no-transform');
    expect(res.headers['x-accel-buffering']).toBe('no');
    const es = events(res.text);
    expect(es[0]!.type).toBe('meta');
    expect(of(es, 'token').length).toBeGreaterThan(0);
    const cits = of(es, 'citations')[0]!.citations;
    expect(cits.length).toBe(1);
    expect(cits[0]!.documentName).toBe('warranty.txt');
    expect(WARRANTY).toContain(cits[0]!.snippet);
    expect(es.at(-1)).toEqual({ type: 'done', refused: false });
    expect(streamSpy).toHaveBeenCalledTimes(1);

    const meta = of(es, 'meta')[0]!;
    const conv = await u.agent.get(`/api/conversations/${meta.conversationId}`);
    expect(conv.status).toBe(200);
    expect(conv.body.conversation.title).toBe('What is the Falcon X200 warranty period?');
    const [q, a] = conv.body.messages;
    expect(q).toMatchObject({ role: 'user', content: 'What is the Falcon X200 warranty period?' });
    expect(a).toMatchObject({ id: meta.messageId, role: 'assistant', refused: false, removedReason: null });
    expect(a.content).toContain('24 months');
    expect(a.citations).toHaveLength(1);
    expect(a.citations[0]).toMatchObject({ documentName: 'warranty.txt', version: 1, superseded: false });
    const list = await u.agent.get('/api/conversations');
    expect(list.body.conversations.map((c: { id: string }) => c.id)).toEqual([meta.conversationId]);
  });

  it('refuses an unrelated question without calling the model', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const es = events((await ask(u.agent, { question: 'What is the capital of Mongolia?' })).text);
    expect(of(es, 'token').map((t) => t.text).join('')).toBe(REFUSAL_TEXT);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    expect(streamSpy).not.toHaveBeenCalled();
    const [row] = await query<{ refused: boolean; content: string }>("SELECT refused, content FROM messages WHERE role = 'assistant'");
    expect(row).toEqual({ refused: true, content: REFUSAL_TEXT });
  });

  it('refuses for a user with no documents without calling the model', async () => {
    const u = await makeUser(app);
    const es = events((await ask(u.agent, { question: 'How long does the warranty last?' })).text);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    expect(of(es, 'token')[0]!.text).toBe(REFUSAL_TEXT);
    expect(streamSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['too long', { question: 'a'.repeat(2001) }],
    ['empty', { question: '   ' }],
    ['missing', {}],
    ['bad conversation id', { question: 'hi there', conversationId: 'nope' }],
  ])('400 JSON before streaming: %s', async (_n, body) => {
    const u = await makeUser(app);
    const res = await ask(u.agent, body);
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('requires auth', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).post('/api/chat').send({ question: 'hello there' })).status).toBe(401);
  });

  it('an answer with no valid citation is replaced by the refusal', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    llmImpl = async (_i, onToken) => {
      onToken('The warranty is ten years. ');
      return 'The warranty is ten years.';
    };
    const es = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    expect(of(es, 'replace')).toEqual([{ type: 'replace', text: REFUSAL_TEXT }]);
    expect(of(es, 'citations')).toHaveLength(0);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    const [row] = await query<{ refused: boolean; content: string }>("SELECT refused, content FROM messages WHERE role = 'assistant'");
    expect(row).toEqual({ refused: true, content: REFUSAL_TEXT });
  });

  it('model failure emits a safe error event and stores no assistant message', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    llmImpl = async () => {
      throw new Error('sk-ant-secret upstream detail');
    };
    const res = await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' });
    const es = events(res.text);
    expect(es.at(-1)).toEqual({ type: 'error', message: 'The answer service is unavailable. Please try again.' });
    expect(res.text).not.toContain('sk-ant');
    expect(await query("SELECT 1 FROM messages WHERE role = 'assistant'")).toHaveLength(0);
    expect(await query("SELECT 1 FROM messages WHERE role = 'user'")).toHaveLength(1);
  });

  it('follow-up in the same conversation: short question searches with the previous one; model gets history', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const first = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    const conversationId = of(first, 'meta')[0]!.conversationId;
    const seen: PromptInput[] = [];
    llmImpl = async (input, onToken, signal) => {
      seen.push(input);
      return mock.stream(input, onToken, signal);
    };
    const es = events((await ask(u.agent, { conversationId, question: 'And the batteries?' })).text);
    expect(of(es, 'meta')[0]!.conversationId).toBe(conversationId);
    expect(es.at(-1)).toEqual({ type: 'done', refused: false });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.question).toBe('And the batteries?');
    expect(seen[0]!.history.map((h) => h.role)).toEqual(['user', 'assistant']);
    expect(seen[0]!.history[0]!.content).toBe('What is the Falcon X200 warranty period?');
    const conv = await u.agent.get(`/api/conversations/${conversationId}`);
    expect(conv.body.messages).toHaveLength(4);
  });

  it('an unrelated short follow-up is refused instead of riding on the previous topic', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const first = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    const conversationId = of(first, 'meta')[0]!.conversationId;
    // A model that would cite the old topic for anything: the gate must keep it from being asked.
    llmImpl = async (_i, onToken) => {
      onToken('The warranty is 24 months [S1].');
      return 'The warranty is 24 months [S1].';
    };
    streamSpy.mockClear();
    const es = events((await ask(u.agent, { conversationId, question: 'and the weather?' })).text);
    expect(of(es, 'token').map((t) => t.text).join('')).toBe(REFUSAL_TEXT);
    expect(of(es, 'citations')).toHaveLength(0);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    expect(streamSpy).not.toHaveBeenCalled();
  });

  it('meta-word follow-ups ("explain that", "can you elaborate?") use the previous question and are answered', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    // The extractive mock only looks at the follow-up's own words, so use a model that answers from the sources.
    llmImpl = async (_i, onToken) => {
      onToken('The warranty period is 24 months [S1].');
      return 'The warranty period is 24 months [S1].';
    };
    for (const q of ['explain that', 'can you elaborate?']) {
      const first = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
      const conversationId = of(first, 'meta')[0]!.conversationId;
      const es = events((await ask(u.agent, { conversationId, question: q })).text);
      expect(es.at(-1), q).toEqual({ type: 'done', refused: false });
      expect(of(es, 'citations')[0]!.citations.length, q).toBeGreaterThan(0);
    }
  });

  it('sends SSE heartbeat comments while the model is slow', async () => {
    const slow = createApp({ llm, embedder: makeFakeEmbedder(), enqueue: vi.fn(async () => {}), rateLimit: false, chatHeartbeatMs: 40 });
    const u = await makeUser(slow);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    llmImpl = async (i, t, s) => {
      await new Promise((r) => setTimeout(r, 250));
      return mock.stream(i, t, s);
    };
    const res = await u.agent.post('/api/chat').send({ question: 'What is the Falcon X200 warranty period?' }).buffer(true);
    expect((res.text.match(/^: ping$/gm) ?? []).length).toBeGreaterThanOrEqual(2);
    const es = events(res.text);
    expect(es.at(-1)).toEqual({ type: 'done', refused: false });
  });

  it('client disconnect aborts the model and stores no assistant message', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    let aborted = false;
    let started!: () => void;
    const modelStarted = new Promise<void>((r) => (started = r));
    llmImpl = (_i, onToken, signal) =>
      new Promise((_res, rej) => {
        onToken('partial ');
        started();
        signal?.addEventListener('abort', () => {
          aborted = true;
          rej(new Error('aborted'));
        });
      });
    const cookie = await loginCookie(u);
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const body = JSON.stringify({ question: 'What is the Falcon X200 warranty period?' });
      const req = http.request({
        port,
        method: 'POST',
        path: '/api/chat',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), cookie },
      });
      req.on('error', () => {});
      req.on('response', (r) => {
        r.on('data', () => {});
        r.on('error', () => {});
      });
      req.end(body);
      await modelStarted;
      req.destroy();
      await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 200));
      expect(await query("SELECT 1 FROM messages WHERE role = 'assistant'")).toHaveLength(0);
      expect(await query("SELECT 1 FROM messages WHERE role = 'user'")).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

describe('a document changes while an answer is being produced', () => {
  const Q = { question: 'What is the Falcon X200 warranty period?' };

  it('chunks removed mid-answer (new version activated): the answer is still stored, citation chunk_id becomes null', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    llmImpl = async (i, t, s) => {
      const raw = await mock.stream(i, t, s);
      await query('DELETE FROM chunks');
      return raw;
    };
    const es = events((await ask(u.agent, Q)).text);
    expect(of(es, 'error')).toHaveLength(0);
    expect(es.at(-1)).toEqual({ type: 'done', refused: false });
    expect(of(es, 'citations')[0]!.citations).toHaveLength(1);
    const rows = await query<{ chunk_id: string | null; snippet: string }>('SELECT chunk_id, snippet FROM citations');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.chunk_id).toBeNull();
    expect(WARRANTY).toContain(rows[0]!.snippet);
  });

  it('document deleted mid-answer: the dead citation is dropped and the answer is stored as a refusal', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    llmImpl = async (i, t, s) => {
      const raw = await mock.stream(i, t, s);
      await query('DELETE FROM documents');
      return raw;
    };
    const es = events((await ask(u.agent, Q)).text);
    expect(of(es, 'error')).toHaveLength(0);
    expect(of(es, 'replace')).toEqual([{ type: 'replace', text: REFUSAL_TEXT }]);
    expect(of(es, 'citations')).toHaveLength(0);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    const [row] = await query<{ refused: boolean; content: string }>("SELECT refused, content FROM messages WHERE role = 'assistant'");
    expect(row).toEqual({ refused: true, content: REFUSAL_TEXT });
    expect(await query('SELECT 1 FROM citations')).toHaveLength(0);
  });
});

describe('conversations', () => {
  it('delete removes the conversation, its messages and citations', async () => {
    const u = await makeUser(app);
    await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const es = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    const id = of(es, 'meta')[0]!.conversationId;
    expect((await u.agent.delete(`/api/conversations/${id}`)).status).toBe(204);
    expect((await u.agent.get(`/api/conversations/${id}`)).status).toBe(404);
    for (const t of ['conversations', 'messages', 'citations']) {
      expect(await query(`SELECT 1 FROM ${t}`)).toHaveLength(0);
    }
  });

  it('a tombstoned message reads as empty with its reason; superseded citations are flagged', async () => {
    const u = await makeUser(app);
    const up = await uploadAndIngest(u.agent, 'warranty.txt', WARRANTY);
    const es = events((await ask(u.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    const id = of(es, 'meta')[0]!.conversationId;
    await uploadAndIngest(u.agent, 'warranty.txt', `${WARRANTY} Updated terms.`, { documentId: up.documentId });
    let conv = await u.agent.get(`/api/conversations/${id}`);
    const cit = conv.body.messages[1].citations[0] as CitationDTO;
    expect(cit.superseded).toBe(true);
    expect(cit.version).toBe(1);
    await query("UPDATE messages SET removed_reason = 'Source document was deleted' WHERE role = 'assistant'");
    conv = await u.agent.get(`/api/conversations/${id}`);
    expect(conv.body.messages[1]).toMatchObject({ content: '', removedReason: 'Source document was deleted', citations: [] });
  });
});

describe('GET /api/meta', () => {
  it('is public and reports the provider', async () => {
    const { default: request } = await import('supertest');
    const res = await request(app).get('/api/meta');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ llmProvider: 'mock' });
  });
});

describe('rate limit', () => {
  it('chat is limited to 30/min/user', async () => {
    const limited = createApp({ llm, embedder: makeFakeEmbedder(), enqueue: vi.fn(async () => {}) });
    await getRedis().flushdb();
    const u = await makeUser(limited);
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await u.agent.post('/api/chat').send({ question: '' })).status;
    expect(last).toBe(429);
    await getRedis().flushdb();
  });
});

describe('user isolation', () => {
  it("B gets 404 on A's conversation (GET, DELETE, POST) and A's conversation survives", async () => {
    const a = await makeUser(app);
    const b = await makeUser(app);
    await uploadAndIngest(a.agent, 'warranty.txt', WARRANTY);
    const es = events((await ask(a.agent, { question: 'What is the Falcon X200 warranty period?' })).text);
    const id = of(es, 'meta')[0]!.conversationId;
    streamSpy.mockClear();

    const get = await b.agent.get(`/api/conversations/${id}`);
    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe('not_found');
    expect((await b.agent.delete(`/api/conversations/${id}`)).status).toBe(404);
    const post = await ask(b.agent, { conversationId: id, question: 'What did I ask before?' });
    expect(post.status).toBe(404);
    expect(post.headers['content-type']).toMatch(/json/);
    expect((await b.agent.get('/api/conversations')).body.conversations).toEqual([]);
    expect(streamSpy).not.toHaveBeenCalled();

    const mine = await a.agent.get(`/api/conversations/${id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.messages).toHaveLength(2);
    expect(await query('SELECT 1 FROM messages WHERE user_id = $1', [b.user.id])).toHaveLength(0);
  });

  it("B's answers never cite A's documents, even for a question matching A's document exactly", async () => {
    const a = await makeUser(app);
    const b = await makeUser(app);
    await uploadAndIngest(a.agent, 'warranty.txt', WARRANTY);
    await uploadAndIngest(b.agent, 'recipes.txt', 'Sourdough needs flour, water, salt and a lively starter.');
    const res = await ask(b.agent, { question: 'What is the Falcon X200 warranty period?' });
    const es = events(res.text);
    expect(es.at(-1)).toEqual({ type: 'done', refused: true });
    expect(of(es, 'citations')).toHaveLength(0);
    expect(res.text).not.toContain('24 months');
    expect(res.text).not.toContain('warranty.txt');
    expect(streamSpy).not.toHaveBeenCalled();
    expect(await query('SELECT 1 FROM citations WHERE user_id = $1', [b.user.id])).toHaveLength(0);
  });

  it('a malformed conversation id is a 404', async () => {
    const u = await makeUser(app);
    expect((await u.agent.get('/api/conversations/not-a-uuid')).status).toBe(404);
    expect((await u.agent.delete('/api/conversations/not-a-uuid')).status).toBe(404);
  });
});
