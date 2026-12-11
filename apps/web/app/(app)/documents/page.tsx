'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { DELETE_ALL_PHRASE } from '@rag/shared';
import type { DocumentDTO } from '@rag/shared';
import { DocumentTable } from '../../../components/DocumentTable';
import { UploadZone } from '../../../components/UploadZone';
import { api, ApiError } from '../../../lib/api';
import { isInProgress } from '../../../lib/format';

export default function DocumentsPage() {
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [allError, setAllError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const r = await api<{ documents: DocumentDTO[] }>('/documents');
      setDocs(r.documents);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not load documents.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll every 2 s while any latest version is still queued or processing.
  const pending = docs?.some((d) => isInProgress(d.latest)) ?? false;
  useEffect(() => {
    if (!pending) return;
    timer.current = setTimeout(() => void load(), 2000);
    return () => clearTimeout(timer.current);
  }, [pending, docs, load]);

  async function deleteAll(e: FormEvent) {
    e.preventDefault();
    setAllError(null);
    try {
      await api('/documents', { method: 'DELETE', json: { confirm: DELETE_ALL_PHRASE } });
      setConfirmAll(false);
      setPhrase('');
      await load();
    } catch (err) {
      setAllError(err instanceof ApiError ? err.message : 'Delete failed.');
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-6">
      <h1 className="text-xl font-semibold">Documents</h1>
      <UploadZone onUploaded={() => void load()} />
      {loadError && (
        <p role="alert" className="text-sm text-danger">
          {loadError}
        </p>
      )}
      {docs === null && !loadError ? <p className="text-muted">Loading…</p> : docs && <DocumentTable documents={docs} onChanged={() => void load()} />}
      <p role="status" aria-live="polite" className="sr-only">
        {pending ? 'Some documents are still processing.' : ''}
      </p>
      {docs && docs.length > 0 && (
        <section aria-label="Delete all documents" className="border-t border-line pt-4">
          {!confirmAll ? (
            <button type="button" className="btn-quiet text-danger" onClick={() => setConfirmAll(true)}>
              Delete all documents…
            </button>
          ) : (
            <form onSubmit={deleteAll} className="max-w-md space-y-2 text-sm">
              <label htmlFor="delete-all" className="block">
                This permanently deletes every document and all answers that cited them. Type <strong>{DELETE_ALL_PHRASE}</strong> to confirm.
              </label>
              <input id="delete-all" value={phrase} onChange={(e) => setPhrase(e.target.value)} className="input" autoComplete="off" />
              {allError && (
                <p role="alert" className="text-danger">
                  {allError}
                </p>
              )}
              <div className="flex gap-2">
                <button type="submit" className="btn-danger" disabled={phrase !== DELETE_ALL_PHRASE}>
                  Delete all
                </button>
                <button type="button" className="btn-quiet" onClick={() => { setConfirmAll(false); setPhrase(''); }}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </main>
  );
}
