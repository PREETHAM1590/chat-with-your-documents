import type { VersionDTO } from '@rag/shared';

export function statusText(v: Pick<VersionDTO, 'status' | 'progress' | 'error'>): string {
  switch (v.status) {
    case 'processing':
      return `processing ${Math.round(v.progress)}%`;
    case 'failed':
      return v.error ? `failed: ${v.error}` : 'failed';
    default:
      return v.status;
  }
}

const TONE: Record<VersionDTO['status'], string> = {
  queued: 'border-line text-muted',
  processing: 'border-accent text-accent',
  ready: 'border-ok text-ok',
  failed: 'border-danger text-danger',
  superseded: 'border-line text-muted',
};

export function StatusBadge({ version }: { version: VersionDTO }) {
  return <span className={`inline-block rounded border px-1.5 py-0.5 text-xs ${TONE[version.status]}`}>{statusText(version)}</span>;
}
