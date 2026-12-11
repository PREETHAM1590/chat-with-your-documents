import { vi } from 'vitest';
import type { DocumentDTO, SseEvent, VersionDTO } from '@rag/shared';

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
export const apiError = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

type Handler = (init?: RequestInit) => Response | Promise<Response>;
/** Routes fetch by "METHOD /path". Unknown routes fail the test loudly with a 599. */
export function stubFetch(handlers: Record<string, Handler>) {
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url)}`;
    const h = handlers[key];
    return h ? h(init) : json({ error: { code: 'UNROUTED', message: `no handler for ${key}` } }, 599);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

export function controlledSse() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
  return {
    body,
    response: () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    send: (e: SseEvent) => ctrl.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)),
    close: () => ctrl.close(),
    error: (e: unknown) => ctrl.error(e),
  };
}

export const ver = (o: Partial<VersionDTO> = {}): VersionDTO => ({
  id: 'ver-1',
  version: 1,
  status: 'ready',
  progress: 100,
  error: null,
  sizeBytes: 10,
  pageCount: 1,
  createdAt: '2026-12-10T10:00:00Z',
  readyAt: null,
  ...o,
});
export const doc = (o: Partial<DocumentDTO> = {}): DocumentDTO => {
  const v = ver();
  return { id: 'd1', name: 'a.txt', createdAt: '2026-12-10T10:00:00Z', current: v, latest: v, versions: [v], ...o };
};
