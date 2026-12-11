import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setupTestDb, resetDb, makeUser, uploadAndIngest, uploadOnly } from '../helpers';
import { makeFakeEmbedder } from '../fakeEmbedder';
import { parseSse } from '../sse';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import { MockLlm } from '../../src/answer/mock';
import { ingestVersion } from '../../src/ingest/pipeline';
import { search } from '../../src/retrieval/search';
import type { LlmClient } from '../../src/answer/llm';
import type { Embedder } from '../../src/embeddings/index';

const embedder = makeFakeEmbedder();
const dequeue = vi.fn(async (_ids: string[]) => {});
const mock = new MockLlm();
let llmImpl: LlmClient['stream'] = (i, t, sig) => mock.stream(i, t, sig);
const llm: LlmClient = { name: 'mock', stream: (i, t, sig) => llmImpl(i, t, sig) };
const app = createApp({ llm, embedder, enqueue: vi.fn(async () => {}), dequeue, rateLimit: false });

const WARRANTY = 'The Falcon X200 warranty period is 24 months from the date of purchase. Batteries are covered for 6 months.';
const SHIPPING = 'Standard shipping to Norway takes 9 business days. Express shipping to Norway takes 3 business days.';
const OTHER = 'The Zephyr Q9 router supports 12 simultaneous VPN tunnels and a 40 gigabit uplink.';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
  dequeue.mockClear();
  llmImpl = (i, t, sig) => mock.stream(i, t, sig);
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

const ask = async (agent: Agent, question: string) => {
  const res = await agent.post('/api/chat').send({ question }).buffer(true);
  const es = parseSse(res.text);
  const meta = es.find((e) => e.type === 'meta') as { conversationId: string; messageId: string };
  return { ...meta, events: es };
};
const count = async (sql: string, params: unknown[] = []) => Number((await query<{ n: string }>(sql, params))[0]!.n);
const userDir = (userId: string) => path.join(process.env.FILES_DIR!, userId);
const filesOf = (userId: string) => (existsSync(userDir(userId)) ? readdirSync(userDir(userId)) : []);
const pathsOf = async (documentId: string) =>
  (await query<{ storage_path: string }>('SELECT storage_path FROM document_versions WHERE document_id = $1', [documentId])).map(
    (r) => path.join(process.env.FILES_DIR!, r.storage_path),
  );
const allMessageText = async () =>
  (await query<{ content: string }>('SELECT content FROM messages')).map((r) => r.content).join('\n');
/** Every 40-char window of `text` that appears in `haystack`. */
const windowsIn = (text: string, haystack: string) => {
  const hits: string[] = [];
  for (let i = 0; i + 40 <= text.length; i++) if (haystack.includes(text.slice(i, i + 40))) hits.push(text.slice(i, i + 40));
  return hits;
};
const rowsFor = async (userId: string) => ({
  documents: await count('SELECT count(*) n FROM documents WHERE user_id = $1', [userId]),
  versions: await count('SELECT count(*) n FROM document_versions WHERE user_id = $1', [userId]),
  chunks: await count('SELECT count(*) n FROM chunks WHERE user_id = $1', [userId]),
  citations: await count('SELECT count(*) n FROM citations WHERE user_id = $1', [userId]),
  conversations: await count('SELECT count(*) n FROM conversations WHERE user_id = $1', [userId]),
  messages: await count('SELECT count(*) n FROM messages WHERE user_id = $1', [userId]),
  users: await count('SELECT count(*) n FROM users WHERE id = $1', [userId]),
});

describe('DELETE /api/documents/:id', () => {
  it('removes the document, its versions, chunks, files and citing answers; leaves other documents alone', async () => {
    const a = await makeUser(app);
    const x = await uploadAndIngest(a.agent, 'warranty.txt', WARRANTY);
    // a second version of X, so version history is covered too
    const x2 = await uploadAndIngest(a.agent, 'warranty.txt', `${WARRANTY} Accidental damage is not covered.`, { documentId: x.documentId });
    const y = await uploadAndIngest(a.agent, 'shipping.txt', SHIPPING);
    const xFiles = await pathsOf(x.documentId);
    expect(xFiles).toHaveLength(2); // two version rows; v1's file was already unlinked when v2 superseded it
    expect(xFiles.filter((f) => existsSync(f))).toHaveLength(1);
    const qx = await ask(a.agent, 'What is the Falcon X200 warranty period?');
    const qy = await ask(a.agent, 'How many business days does standard shipping to Norway take?');
    // One answer that cites both documents (the extractive mock would not).
    llmImpl = async (input, onToken) => {
      const at = (word: string) => input.sources.findIndex((r) => r.content.includes(word)) + 1;
      const text = `The Falcon X200 warranty period is 24 months from the date of purchase. [S${at('Falcon')}] Standard shipping to Norway takes 9 business days. [S${at('shipping')}]`;
      onToken(text);
      return text;
    };
    const qboth = await ask(a.agent, 'Falcon X200 warranty period and standard shipping to Norway business days');
    const citedDocs = async (messageId: string) =>
      (await query<{ document_id: string }>('SELECT document_id FROM citations WHERE message_id = $1', [messageId])).map((r) => r.document_id);
    expect(await citedDocs(qx.messageId)).toEqual([x.documentId]);
    expect(await citedDocs(qy.messageId)).toEqual([y.documentId]);
    expect([...new Set(await citedDocs(qboth.messageId))].sort()).toEqual([x.documentId, y.documentId].sort());
    const yAnswer = (await query<{ content: string }>('SELECT content FROM messages WHERE id = $1', [qy.messageId]))[0]!.content;
    const yCitations = await count('SELECT count(*) n FROM citations WHERE message_id = $1', [qy.messageId]);
    expect(windowsIn(WARRANTY, await allMessageText()).length).toBeGreaterThan(0); // precondition: X text is in answers

    const res = await a.agent.delete(`/api/documents/${x.documentId}`);
    expect(res.status).toBe(204);

    // zero rows for X everywhere
    expect(await count('SELECT count(*) n FROM documents WHERE id = $1', [x.documentId])).toBe(0);
    expect(await count('SELECT count(*) n FROM document_versions WHERE document_id = $1', [x.documentId])).toBe(0);
    expect(await count('SELECT count(*) n FROM chunks WHERE document_id = $1', [x.documentId])).toBe(0);
    expect(await count('SELECT count(*) n FROM citations WHERE document_id = $1', [x.documentId])).toBe(0);
    // files gone; only Y's file is left under the user's directory
    for (const f of xFiles) expect(existsSync(f)).toBe(false);
    expect(filesOf(a.user.id)).toHaveLength(1);
    expect(existsSync((await pathsOf(y.documentId))[0]!)).toBe(true);
    // the queue was told to forget both versions
    expect(dequeue).toHaveBeenCalledTimes(1);
    expect([...dequeue.mock.calls[0]![0]].sort()).toEqual([x.versionId, x2.versionId].sort());
    // retrieval finds nothing of X
    const found = await search(a.user.id, 'The Falcon X200 warranty period is 24 months from the date of purchase.', { embedder });
    expect(found.results.some((r) => r.documentId === x.documentId)).toBe(false);
    expect(found.results.map((r) => r.content).join(' ')).not.toContain('Falcon');
    // citing answers are tombstones; their citations (to any document) are gone
    for (const m of [qx, qboth]) {
      const row = (await query<{ content: string; removed_reason: string | null }>('SELECT content, removed_reason FROM messages WHERE id = $1', [m.messageId]))[0]!;
      expect(row).toEqual({ content: '', removed_reason: 'source_deleted' });
      expect(await count('SELECT count(*) n FROM citations WHERE message_id = $1', [m.messageId])).toBe(0);
    }
    // no message anywhere still contains 40 chars of X's text
    expect(windowsIn(WARRANTY, await allMessageText())).toEqual([]);
    expect(windowsIn('Accidental damage is not covered.', await allMessageText())).toEqual([]);
    // the user's own questions stay, Y's answer is untouched
    expect(await count("SELECT count(*) n FROM messages WHERE role = 'user'")).toBe(3);
    const yRow = (await query<{ content: string; removed_reason: string | null }>('SELECT content, removed_reason FROM messages WHERE id = $1', [qy.messageId]))[0]!;
    expect(yRow).toEqual({ content: yAnswer, removed_reason: null });
    expect(await count('SELECT count(*) n FROM citations WHERE message_id = $1', [qy.messageId])).toBe(yCitations);
    // GET now 404; the conversation API shows the tombstone
    expect((await a.agent.get(`/api/documents/${x.documentId}`)).status).toBe(404);
    expect((await a.agent.delete(`/api/documents/${x.documentId}`)).status).toBe(404);
    const conv = await a.agent.get(`/api/conversations/${qx.conversationId}`);
    expect(JSON.stringify(conv.body)).not.toContain('Falcon X200 warranty period is 24');
  });

  it('user B deleting user A\'s document gets 404 and nothing of A changes; malformed ids are 404', async () => {
    const a = await makeUser(app);
    const b = await makeUser(app);
    const x = await uploadAndIngest(a.agent, 'warranty.txt', WARRANTY);
    await ask(a.agent, 'What is the Falcon X200 warranty period?');
    const before = await rowsFor(a.user.id);
    const res = await b.agent.delete(`/api/documents/${x.documentId}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    expect((await b.agent.delete('/api/documents/not-a-uuid')).status).toBe(404);
    expect(await rowsFor(a.user.id)).toEqual(before);
    expect(filesOf(a.user.id)).toHaveLength(1);
    expect(dequeue).not.toHaveBeenCalled();
    expect((await a.agent.get(`/api/documents/${x.documentId}`)).status).toBe(200);
  });

  it('requires a session', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).delete('/api/documents/00000000-0000-4000-8000-000000000000')).status).toBe(401);
    expect((await request(app).delete('/api/documents').send({ confirm: 'DELETE ALL' })).status).toBe(401);
    expect((await request(app).delete('/api/account').send({ email: 'a@b.co' })).status).toBe(401);
  });

  it('a version being ingested while the document is deleted is not resurrected', async () => {
    const a = await makeUser(app);
    const up = await uploadOnly(a.agent, 'warranty.txt', WARRANTY);
    let release!: () => void;
    let started!: () => void;
    const hasStarted = new Promise<void>((r) => (started = r));
    const gate = new Promise<void>((r) => (release = r));
    const slow: Embedder = {
      ...makeFakeEmbedder(),
      embedDocuments: async (texts: string[]) => {
        started();
        await gate;
        return makeFakeEmbedder().embedDocuments(texts);
      },
    };
    const running = ingestVersion(up.versionId, { embedder: slow });
    await hasStarted; // version is 'processing', embeddings in flight
    expect((await a.agent.delete(`/api/documents/${up.documentId}`)).status).toBe(204);
    release();
    expect(await running).toBe('skipped');
    expect(await rowsFor(a.user.id)).toMatchObject({ documents: 0, versions: 0, chunks: 0, citations: 0 });
    expect(await count('SELECT count(*) n FROM chunks')).toBe(0);
    expect(filesOf(a.user.id)).toHaveLength(0);
    // a redelivered job for the deleted version is also a no-op
    expect(await ingestVersion(up.versionId, { embedder })).toBe('skipped');
    expect(await count('SELECT count(*) n FROM documents')).toBe(0);
  });
});
