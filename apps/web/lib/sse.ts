import type { ChatRequest, SseEvent } from '@rag/shared';
import { ApiError, errorFromResponse } from './api';

/**
 * Incremental parser for the API's SSE stream: `data: <json>` events separated by a blank line.
 * Comment lines (`: ping` heartbeats) and malformed events are ignored. Chunks may split anywhere.
 */
export function createSseParser(onEvent: (e: SseEvent) => void) {
  let buffer = '';
  const dispatch = (raw: string) => {
    const data: string[] = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) return;
    try {
      const parsed = JSON.parse(data.join('\n')) as SseEvent;
      if (parsed && typeof parsed.type === 'string') onEvent(parsed);
    } catch {
      /* skip malformed event */
    }
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      const normalized = buffer.replace(/\r\n/g, '\n');
      const parts = normalized.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const p of parts) dispatch(p);
    },
  };
}

export async function streamChat(body: ChatRequest, onEvent: (e: SseEvent) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    throw new ApiError('NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  if (!res.ok) throw await errorFromResponse(res);
  if (!res.body) throw new ApiError('NO_STREAM', 'The server sent no response body.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onEvent);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode() + '\n\n');
}
