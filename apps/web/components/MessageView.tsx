import { Fragment } from 'react';
import type { CitationDTO, MessageDTO } from '@rag/shared';
import { REFUSAL_TEXT } from '@rag/shared';
import { splitMarkers } from '../lib/markers';

type Props = {
  message: Pick<MessageDTO, 'role' | 'content' | 'refused' | 'removedReason' | 'citations'>;
  onOpenCitation: (c: CitationDTO) => void;
  streaming?: boolean;
};

function Chip({ c, onOpen }: { c: CitationDTO; onOpen: (c: CitationDTO) => void }) {
  const label = `${c.documentName}${c.page !== null ? `, page ${c.page}` : ''}${c.superseded ? ` (v${c.version}, superseded)` : ''}`;
  return (
    <button
      type="button"
      onClick={() => onOpen(c)}
      aria-label={`Open source ${c.marker}: ${label}`}
      className="mx-0.5 inline-flex max-w-[16rem] items-center gap-1 rounded border border-line bg-canvas px-1.5 py-0.5 align-baseline text-xs text-accent hover:border-accent"
    >
      <span className="font-semibold">S{c.marker}</span>
      <span className="truncate text-muted">
        {c.documentName}
        {c.page !== null ? ` p.${c.page}` : ''}
      </span>
    </button>
  );
}

export function MessageView({ message, onOpenCitation, streaming }: Props) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-accent px-3 py-2 text-white">{message.content}</p>
      </div>
    );
  }
  if (message.removedReason) {
    return (
      <div data-kind="removed" className="max-w-[85%] rounded-lg border border-dashed border-line px-3 py-2 text-muted">
        Source deleted. This answer was removed because a document it cited no longer exists.
      </div>
    );
  }
  if (message.refused || (!streaming && message.content === REFUSAL_TEXT)) {
    return (
      <div data-kind="refusal" className="max-w-[85%] rounded-lg border border-line bg-canvas px-3 py-2">
        <p className="whitespace-pre-wrap break-words font-medium">{message.content || REFUSAL_TEXT}</p>
        <p className="mt-1 text-sm text-muted">Try rephrasing, or check the document is uploaded and ready.</p>
      </div>
    );
  }
  const byMarker = new Map(message.citations.map((c) => [c.marker, c]));
  return (
    <div data-kind="answer" className="max-w-[85%] rounded-lg border border-line bg-surface px-3 py-2">
      <p className="whitespace-pre-wrap break-words leading-relaxed">
        {splitMarkers(message.content).map((seg, i) =>
          seg.kind === 'text' ? (
            <Fragment key={i}>{seg.text}</Fragment>
          ) : (
            <Fragment key={i}>
              {seg.markers.map((n) => {
                const c = byMarker.get(n);
                // While streaming, citations arrive after the text: keep the raw marker until then.
                return c ? <Chip key={n} c={c} onOpen={onOpenCitation} /> : streaming ? <span key={n} className="text-muted">[S{n}]</span> : null;
              })}
            </Fragment>
          ),
        )}
        {streaming && <span aria-hidden className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-muted" />}
      </p>
    </div>
  );
}
