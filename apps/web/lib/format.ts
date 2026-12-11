import type { VersionDTO } from '@rag/shared';

export const MAX_UPLOAD_MB_HINT = 25;
export const ACCEPT = '.pdf,.txt,.md';

export const isInProgress = (v: Pick<VersionDTO, 'status'>) => v.status === 'queued' || v.status === 'processing';

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
