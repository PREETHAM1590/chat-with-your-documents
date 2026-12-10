import { describe, expect, it } from 'vitest';
import { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import { AnthropicLlm, type MessagesClient } from '../../src/answer/anthropic';
import { LlmUnavailableError } from '../../src/answer/llm';
import { buildPrompt } from '../../src/answer/prompt';
import type { Retrieved } from '../../src/retrieval/types';

const KEY = 'sk-ant-test-secret-key-0000';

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

type Call = { body: Record<string, unknown>; opts: { signal?: AbortSignal } | undefined };

/** Fake of the slice of the SDK we use. Never touches the network. */
function fakeClient(deltas: string[], fail?: unknown) {
  const calls: Call[] = [];
  const client: MessagesClient = {
    messages: {
      stream(body, opts) {
        calls.push({ body: body as unknown as Record<string, unknown>, opts });
        const handlers: ((d: string) => void)[] = [];
        return {
          on(_event: 'text', cb: (d: string) => void) {
            handlers.push(cb);
            return this;
          },
          async finalMessage() {
            if (fail) throw fail;
            for (const d of deltas) for (const h of handlers) h(d);
            return { content: [{ type: 'text' as const, text: deltas.join('') }] };
          },
        };
      },
    },
  };
  return { client, calls };
}

describe('AnthropicLlm', () => {
  it('is named anthropic', () => {
    expect(new AnthropicLlm(KEY, 'claude-sonnet-5-5', fakeClient([]).client).name).toBe('anthropic');
  });

  it('streams text deltas to onToken and returns the full text', async () => {
    const { client } = fakeClient(['Refunds take ', '30 days ', '[S1].']);
    const tokens: string[] = [];
    const out = await new AnthropicLlm(KEY, 'claude-sonnet-5-5', client).stream(input, (t) => tokens.push(t));
    expect(tokens).toEqual(['Refunds take ', '30 days ', '[S1].']);
    expect(out).toBe('Refunds take 30 days [S1].');
  });

  it('sends the built prompt, configured model, max_tokens 1024 and no tools; forwards the signal', async () => {
    const { client, calls } = fakeClient(['ok [S1]']);
    const ac = new AbortController();
    await new AnthropicLlm(KEY, 'my-model', client).stream(input, () => {}, ac.signal);
    expect(calls).toHaveLength(1);
    const { body, opts } = calls[0]!;
    const sent = (body.messages as { content: string }[])[0]!.content;
    const nonce = sent.match(/<source-([0-9a-f]{8}) /)![1]!;
    const p = buildPrompt(input, { nonce });
    expect(body.model).toBe('my-model');
    expect(body.max_tokens).toBe(1024);
    expect(body.system).toBe(p.system);
    expect(body.messages).toEqual([{ role: 'user', content: p.userMessage }]);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
    expect(opts?.signal).toBe(ac.signal);
  });

  it('wraps SDK errors in LlmUnavailableError without leaking the key or upstream message', async () => {
    const upstream = APIError.generate(529, { error: { message: `overloaded for ${KEY}` } }, `overloaded ${KEY}`, new Headers());
    const { client } = fakeClient([], upstream);
    const err = await new AnthropicLlm(KEY, 'm', client).stream(input, () => {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    const e = err as LlmUnavailableError;
    expect(e.status).toBe(529);
    expect(e.message).not.toContain(KEY);
    expect(e.message).not.toContain('overloaded for');
    expect(JSON.stringify(e)).not.toContain(KEY);
  });

  it('wraps connection errors too', async () => {
    const { client } = fakeClient([], new APIConnectionError({ message: 'ECONNRESET' }));
    await expect(new AnthropicLlm(KEY, 'm', client).stream(input, () => {})).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('rethrows as-is when the caller aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const abortErr = new Error('Request was aborted.');
    const { client } = fakeClient([], abortErr);
    await expect(new AnthropicLlm(KEY, 'm', client).stream(input, () => {}, ac.signal)).rejects.toBe(abortErr);
  });

  it('without an injected client, builds the real SDK client for interactive use: 1 retry, 30 s timeout', () => {
    const llm = new AnthropicLlm(KEY, 'm');
    const real = (llm as unknown as { client: { maxRetries: number; timeout: number } }).client;
    expect(real.maxRetries).toBe(1);
    expect(real.timeout).toBe(30_000);
  });
});
