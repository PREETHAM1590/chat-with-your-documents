import type { SseEvent } from '@rag/shared';

/** Parses `data: <json>\n\n` frames from a text/event-stream body. */
export function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .map((f) => f.trim())
    .filter((f) => f.startsWith('data: '))
    .map((f) => JSON.parse(f.slice(6)) as SseEvent);
}
