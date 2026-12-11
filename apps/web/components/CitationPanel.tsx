import type { CitationDTO } from '@rag/shared';

export function versionLabel(c: Pick<CitationDTO, 'version' | 'superseded'>): string {
  return c.superseded ? `v${c.version} (superseded)` : `v${c.version}`;
}

export function CitationPanel({ citation, onClose }: { citation: CitationDTO; onClose: () => void }) {
  return (
    <aside aria-label="Citation" className="flex h-full flex-col gap-3 border-l border-line bg-surface p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <h2 className="break-words text-base font-semibold">{citation.documentName}</h2>
        <button type="button" onClick={onClose} className="btn-quiet shrink-0">
          Close
        </button>
      </div>
      <p className="text-muted">
        <span>{versionLabel(citation)}</span>
        {citation.page !== null && <span>{` · page ${citation.page}`}</span>}
      </p>
      {citation.superseded && (
        <p className="text-muted">This answer was based on an older version of the document.</p>
      )}
      <blockquote className="whitespace-pre-wrap break-words border-l-2 border-accent bg-canvas px-3 py-2">{citation.snippet}</blockquote>
      <a className="link self-start" href={`/api/documents/${encodeURIComponent(citation.documentId)}/file`}>
        Download current file
      </a>
    </aside>
  );
}
