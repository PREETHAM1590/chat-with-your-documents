import { describe, expect, it, vi } from 'vitest';
import type { SseEvent } from '@rag/shared';
import { createSseParser, streamChat } from '../lib/sse';

const ev = (e: SseEvent) => `data: ${JSON.stringify(e)}\n\n`;

function collect() {
  const events: SseEvent[] = [];
  return { events, parser: createSseParser((e) => events.push(e)) };
}

describe('createSseParser', () => {
  it('parses meta, token, replace, citations and done events', () => {
    const { events, parser } = collect();
    const cit = { marker: 1, documentId: 'd', documentName: 'a.pdf', versionId: 'v', version: 1, page: 2, snippet: 's', superseded: false };
    parser.push(
      ev({ type: 'meta', conversationId: 'c1', messageId: 'm1' }) +
        ev({ type: 'token', text: 'Hello' }) +
        ev({ type: 'token', text: ' world' }) +
        ev({ type: 'replace', text: 'Hello world [S1]' }) +
        ev({ type: 'citations', citations: [cit] }) +
        ev({ type: 'done', refused: false }),
    );
    expect(events.map((e) => e.type)).toEqual(['meta', 'token', 'token', 'replace', 'citations', 'done']);
    expect(events[3]).toEqual({ type: 'replace', text: 'Hello world [S1]' });
    expect(events[4]).toMatchObject({ type: 'citations', citations: [cit] });
  });

  it('ignores ": ping" comment lines', () => {
    const { events, parser } = collect();
    parser.push(': ping\n\n' + ev({ type: 'token', text: 'a' }) + ': ping\n\n');
    expect(events).toEqual([{ type: 'token', text: 'a' }]);
  });

  it('handles events split across arbitrary chunk boundaries', () => {
    const { events, parser } = collect();
    const all = ev({ type: 'token', text: 'héllo' }) + ': ping\n\n' + ev({ type: 'done', refused: true });
    for (let i = 0; i < all.length; i += 3) parser.push(all.slice(i, i + 3));
    expect(events).toEqual([
      { type: 'token', text: 'héllo' },
      { type: 'done', refused: true },
    ]);
  });

  it('handles CRLF separators and skips malformed JSON', () => {
    const { events, parser } = collect();
    parser.push('data: {not json}\r\n\r\n' + 'data: {"type":"token","text":"x"}\r\n\r\n');
    expect(events).toEqual([{ type: 'token', text: 'x' }]);
  });

  it('does not emit an incomplete trailing event', () => {
    const { events, parser } = collect();
    parser.push('data: {"type":"token","text":"x"}');
    expect(events).toEqual([]);
  });
});

describe('streamChat', () => {
  it('streams events from a fetch body split across reads and decodes multi-byte text', async () => {
    const bytes = new TextEncoder().encode(ev({ type: 'token', text: 'naïve ✓' }) + ev({ type: 'done', refused: false }));
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5));
        c.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })));
    const events: SseEvent[] = [];
    await streamChat({ question: 'q' }, (e) => events.push(e), new AbortController().signal);
    expect(events).toEqual([
      { type: 'token', text: 'naïve ✓' },
      { type: 'done', refused: false },
    ]);
  });

  it('throws ApiError with the API message on a JSON error response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Conversation not found' } }), { status: 404 })),
    );
    await expect(streamChat({ question: 'q', conversationId: 'x' }, () => {}, new AbortController().signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Conversation not found',
    });
  });
});
