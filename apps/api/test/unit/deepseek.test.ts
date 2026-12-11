import { describe, expect, it } from 'vitest';
import { DeepSeekLlm, parseSseLines } from '../../src/answer/deepseek';
import { LlmUnavailableError } from '../../src/answer/llm';
import { buildPrompt } from '../../src/answer/prompt';
import type { Retrieved } from '../../src/retrieval/types';

const KEY = 'sk-deepseek-test-secret-0000';
const BASE = 'https://api.deepseek.com';

const source: Retrieved = {
  chunkId: 'c',
  documentId: 'd',
  versionId: 'v',
  version: 1,
  documentName: 'doc.txt',
  heading: null,
  content: 'Refunds take 30 days.',
  kind: 'text',
  pageStart: null,
  pageEnd: null,
  similarity: 0.8,
  termCoverage: 1,
  score: 0.03,
};
const input = { question: 'How long do refunds take?', sources: [source], history: [] };

const enc = new TextEncoder();
const chunk = (content: string | null, extra: Record<string, unknown> = {}, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: content === null ? { ...extra } : { content, ...extra }, finish_reason: finish }] })}\n\n`;

/** A streaming Response whose body yields exactly the given byte chunks (one read each). */
function sseResponse(parts: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(enc.encode(p));
      c.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

type Call = { url: string; init: RequestInit };
type Step = Response | Error | ((init: RequestInit) => Promise<Response>);

/** Fake fetch: plays the steps in order, records every call. Never touches the network. */
function fakeFetch(...steps: Step[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)]!;
    if (step instanceof Error) throw step;
    if (typeof step === 'function') return step(init ?? {});
    return step;
  }) as typeof fetch;
  return { fn, calls };
}

const make = (f: typeof fetch, over: Partial<ConstructorParameters<typeof DeepSeekLlm>[2]> = {}) =>
  new DeepSeekLlm(KEY, 'deepseek-v4-pro', { fetch: f, retryDelayMs: 0, ...over });

const okStream = () => sseResponse([chunk('Refunds take '), chunk('30 days '), chunk('[S1].', {}, 'stop'), 'data: [DONE]\n\n']);

describe('DeepSeekLlm', () => {
  it('is named deepseek', () => {
    expect(make(fakeFetch(okStream()).fn).name).toBe('deepseek');
  });

  it('sends the documented request: URL, bearer header, model, roles, stream, thinking disabled, temperature 0, no tools', async () => {
    const { fn, calls } = fakeFetch(okStream());
    const ac = new AbortController();
    await make(fn).stream(input, () => {}, ac.signal);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(`${BASE}/chat/completions`);
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(headers.get('content-type')).toBe('application/json');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const msgs = body.messages as { role: string; content: string }[];
    const nonce = msgs[1]!.content.match(/<source-([0-9a-f]{8}) /)![1]!;
    const p = buildPrompt(input, { nonce });
    expect(body.model).toBe('deepseek-v4-pro');
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(1024);
    expect(body.temperature).toBe(0);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(msgs).toEqual([
      { role: 'system', content: p.system },
      { role: 'user', content: p.userMessage },
    ]);
    for (const k of ['tools', 'tool_choice', 'functions', 'function_call']) expect(body).not.toHaveProperty(k);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('honours a custom base URL (trailing slash tolerated)', async () => {
    const { fn, calls } = fakeFetch(okStream());
    await make(fn, { baseUrl: 'https://proxy.example/v1/' }).stream(input, () => {});
    expect(calls[0]!.url).toBe('https://proxy.example/v1/chat/completions');
  });

  it('streams content deltas in order and returns the full text', async () => {
    const tokens: string[] = [];
    const out = await make(fakeFetch(okStream()).fn).stream(input, (t) => tokens.push(t));
    expect(tokens).toEqual(['Refunds take ', '30 days ', '[S1].']);
    expect(out).toBe('Refunds take 30 days [S1].');
  });

  it('ignores reasoning_content and empty deltas: never streamed, never returned', async () => {
    const f = fakeFetch(
      sseResponse([
        chunk(null, { role: 'assistant', content: '' }),
        chunk(null, { reasoning_content: 'SECRET THOUGHTS' }),
        chunk('Answer', { reasoning_content: 'MORE THOUGHTS' }),
        chunk(' [S1].', {}, 'stop'),
        'data: [DONE]\n\n',
      ]),
    );
    const tokens: string[] = [];
    const out = await make(f.fn).stream(input, (t) => tokens.push(t));
    expect(tokens).toEqual(['Answer', ' [S1].']);
    expect(out).toBe('Answer [S1].');
    expect(out).not.toContain('THOUGHTS');
  });

  it('handles events split across reads (mid-line and mid-UTF-8), CRLF, comment lines and [DONE]', async () => {
    const full = chunk('Café ') + ': keep-alive\r\n\r\n' + chunk('ok', {}, 'stop') + 'data: [DONE]\n\n';
    const crlf = full.replace(/\n/g, '\r\n');
    const bytes = enc.encode(crlf);
    // Split into 7-byte pieces: cuts lines and the multi-byte "é" at arbitrary points.
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 7) pieces.push(bytes.slice(i, i + 7));
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of pieces) c.enqueue(p);
        c.close();
      },
    });
    const tokens: string[] = [];
    const out = await make(fakeFetch(new Response(body, { status: 200 })).fn).stream(input, (t) => tokens.push(t));
    expect(tokens.join('')).toBe('Café ok');
    expect(out).toBe('Café ok');
  });

  it('stops at [DONE] and ignores anything after it', async () => {
    const f = fakeFetch(sseResponse([chunk('a'), 'data: [DONE]\n\n', chunk('late')]));
    expect(await make(f.fn).stream(input, () => {})).toBe('a');
  });

  it('rethrows an abort unchanged (not an outage) and passes the signal on to fetch', async () => {
    const ac = new AbortController();
    const reason = new DOMException('aborted by caller', 'AbortError');
    const f = fakeFetch((init) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(reason))));
    const p = make(f.fn).stream(input, () => {}, ac.signal);
    ac.abort();
    await expect(p).rejects.toBe(reason);
    expect(f.calls).toHaveLength(1); // no retry after an abort
  });

  it('an abort while the body is streaming propagates and stops reading', async () => {
    const ac = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(chunk('first ')));
      },
    });
    const f = fakeFetch((init) => {
      init.signal!.addEventListener('abort', () => {});
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const tokens: string[] = [];
    const p = make(f.fn).stream(input, (t) => {
      tokens.push(t);
      ac.abort();
    }, ac.signal);
    const err = await p.catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(LlmUnavailableError);
    expect(tokens).toEqual(['first ']);
  });

  it('5xx: retries once, then throws LlmUnavailableError with no upstream text or key anywhere', async () => {
    const mk = () => new Response(`upstream says: boom ${KEY}`, { status: 503 });
    const f = fakeFetch(mk(), mk());
    const err = await make(f.fn).stream(input, () => {}).catch((e: unknown) => e);
    expect(f.calls).toHaveLength(2);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    const e = err as LlmUnavailableError;
    expect(e.kind).toBe('overloaded');
    expect(e.status).toBe(503);
    expect(e.message).toBe('The answer model is unavailable right now. Please try again.');
    expect(`${e.message} ${e.stack}`).not.toContain(KEY);
    expect(`${e.message} ${e.stack}`).not.toContain('boom');
    expect(JSON.stringify(e)).not.toContain(KEY);
    expect(JSON.stringify(e)).not.toContain('boom');
    expect(e.cause).toBeUndefined();
  });

  it('retries once on 429 and succeeds on the second attempt', async () => {
    const f = fakeFetch(new Response('slow down', { status: 429 }), okStream());
    const tokens: string[] = [];
    const out = await make(f.fn).stream(input, (t) => tokens.push(t));
    expect(f.calls).toHaveLength(2);
    expect(out).toBe('Refunds take 30 days [S1].');
    expect(tokens.join('')).toBe(out);
  });

  it('retries once on a network error, then maps it to kind network', async () => {
    const f = fakeFetch(new TypeError(`fetch failed ${KEY}`), new TypeError('fetch failed'));
    const err = (await make(f.fn).stream(input, () => {}).catch((e: unknown) => e)) as LlmUnavailableError;
    expect(f.calls).toHaveLength(2);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err.kind).toBe('network');
    expect(JSON.stringify(err)).not.toContain(KEY);
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [400, 'bad_request'],
    [402, 'bad_request'],
    [422, 'bad_request'],
  ])('%i is not retried and maps to %s', async (status, kind) => {
    const f = fakeFetch(new Response('nope', { status }));
    const err = (await make(f.fn).stream(input, () => {}).catch((e: unknown) => e)) as LlmUnavailableError;
    expect(f.calls).toHaveLength(1);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
  });

  it('does not retry once tokens have been streamed: a mid-stream failure is a LlmUnavailableError', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(chunk('partial ')));
      },
      pull(c) {
        c.error(new Error(`socket hang up ${KEY}`));
      },
    });
    const f = fakeFetch(new Response(body, { status: 200 }), okStream());
    const tokens: string[] = [];
    const err = (await make(f.fn).stream(input, (t) => tokens.push(t)).catch((e: unknown) => e)) as LlmUnavailableError;
    expect(f.calls).toHaveLength(1);
    expect(tokens).toEqual(['partial ']);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err.kind).toBe('network');
    expect(JSON.stringify(err)).not.toContain(KEY);
  });

  it('a stream that ends without any content or [DONE] before tokens is retried once, then fails', async () => {
    const f = fakeFetch(sseResponse([]), sseResponse([]));
    const err = await make(f.fn).stream(input, () => {}).catch((e: unknown) => e);
    expect(f.calls).toHaveLength(2);
    expect(err).toBeInstanceOf(LlmUnavailableError);
  });

  it('times out when the upstream goes silent (kind timeout), after one retry', async () => {
    const hang = (init: RequestInit) =>
      new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)));
    const f = fakeFetch(hang, hang);
    const err = (await make(f.fn, { timeoutMs: 20 }).stream(input, () => {}).catch((e: unknown) => e)) as LlmUnavailableError;
    expect(f.calls).toHaveLength(2);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err.kind).toBe('timeout');
  });

  it('defaults: 30 s timeout', () => {
    const llm = new DeepSeekLlm(KEY, 'm', { fetch: fakeFetch().fn });
    expect((llm as unknown as { timeoutMs: number }).timeoutMs).toBe(30_000);
  });
});

describe('parseSseLines', () => {
  it('yields data payloads, skipping comments, blank lines and non-data fields', () => {
    const p = parseSseLines();
    expect(p.push(': ping\r\nevent: x\r\ndata: {"a":1}\r\n\r\nda')).toEqual(['{"a":1}']);
    expect(p.push('ta: [DONE]\n')).toEqual(['[DONE]']);
  });
});
