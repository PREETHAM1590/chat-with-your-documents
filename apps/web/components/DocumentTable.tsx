'use client';
import { useEffect, useRef, useState } from 'react';
import type { DocumentDTO } from '@rag/shared';
import { api, ApiError } from '../lib/api';
import { formatDateTime, formatSize } from '../lib/format';
import { StatusBadge } from './StatusBadge';
import { UploadZone } from './UploadZone';

type Props = { documents: DocumentDTO[]; onChanged: () => void };

function Row({ doc, onChanged }: { doc: DocumentDTO; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = doc.latest;
  const deleteBtn = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const id = encodeURIComponent(doc.id);

  // Closing the confirmation (Escape / Cancel) puts focus back on the button that opened it.
  useEffect(() => {
    if (!confirming && restoreFocus.current) {
      restoreFocus.current = false;
      deleteBtn.current?.focus();
    }
  }, [confirming]);
  const cancel = () => {
    restoreFocus.current = true;
    setConfirming(false);
  };
  const answeringFromOlder = doc.current && doc.current.id !== latest.id;

  async function remove() {
    setError(null);
    try {
      await api(`/documents/${id}`, { method: 'DELETE' });
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed.');
    }
  }

  return (
    <tr className="border-t border-line align-top">
      <th scope="row" className="px-3 py-2 text-left font-normal">
        <div className="break-words font-medium">{doc.name}</div>
        <div className="mt-0.5 text-xs text-muted">{formatSize(latest.sizeBytes)}{latest.pageCount ? ` · ${latest.pageCount} pages` : ''}</div>
        {doc.versions.length > 1 && (
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer text-muted">Version history ({doc.versions.length})</summary>
            <ul className="mt-1 space-y-0.5">
              {doc.versions.map((v) => (
                <li key={v.id}>
                  v{v.version} · {formatDateTime(v.createdAt)} · {v.status === 'failed' && v.error ? `failed: ${v.error}` : v.status}
                  {doc.current?.id === v.id ? ' (current)' : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </th>
      <td className="px-3 py-2">v{latest.version}</td>
      <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(latest.createdAt)}</td>
      <td className="px-3 py-2">
        <StatusBadge version={latest} />
        {answeringFromOlder && <div className="mt-1 text-xs text-muted">Answers use v{doc.current!.version} until v{latest.version} is ready.</div>}
        {error && (
          <div role="alert" className="mt-1 text-xs text-danger">
            {error}
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        {confirming ? (
          <div
            role="alertdialog"
            aria-label={`Delete ${doc.name}`}
            className="space-y-1 text-sm"
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancel();
            }}
          >
            <p>Delete this document and every version? Answers that cited it will be removed.</p>
            <div className="flex gap-2">
              <button type="button" className="btn-danger" onClick={() => void remove()}>
                Delete
              </button>
              <button type="button" className="btn-quiet" autoFocus onClick={cancel}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-start gap-2">
            <UploadZone documentId={doc.id} label="Replace" ariaLabel={`Replace ${doc.name}`} onUploaded={onChanged} />
            {doc.current && (
              <a className="btn-quiet" href={`/api/documents/${id}/file`} aria-label={`Download ${doc.name}`}>
                Download
              </a>
            )}
            <button ref={deleteBtn} type="button" className="btn-quiet text-danger" onClick={() => setConfirming(true)} aria-label={`Delete ${doc.name}`}>
              Delete
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

export function DocumentTable({ documents, onChanged }: Props) {
  if (documents.length === 0) {
    return <p className="rounded-lg border border-line bg-surface px-4 py-6 text-center text-muted">No documents yet. Upload a PDF, TXT or MD file to start asking questions.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <caption className="sr-only">Your documents</caption>
        <thead className="text-left text-xs text-muted">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Name</th>
            <th scope="col" className="px-3 py-2 font-medium">Version</th>
            <th scope="col" className="px-3 py-2 font-medium">Uploaded</th>
            <th scope="col" className="px-3 py-2 font-medium">Status</th>
            <th scope="col" className="px-3 py-2 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {documents.map((d) => (
            <Row key={d.id} doc={d} onChanged={onChanged} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
