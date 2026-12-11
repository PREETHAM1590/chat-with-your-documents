'use client';
import { useId, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { DocumentDTO } from '@rag/shared';
import { api, ApiError } from '../lib/api';
import { ACCEPT, MAX_UPLOAD_MB_HINT } from '../lib/format';

type Props = {
  onUploaded: (doc: DocumentDTO, unchanged: boolean) => void;
  /** When set, uploads a new version of this document (compact "Replace" button). */
  documentId?: string;
  label?: string;
  /** Accessible name for the file input (e.g. "Replace report.pdf"). */
  ariaLabel?: string;
};

export function UploadZone({ onUploaded, documentId, label, ariaLabel }: Props) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  async function upload(files: File[]) {
    if (files.length === 0) return;
    setErrors([]);
    setNotice(null);
    const errs: string[] = [];
    for (const file of files) {
      setBusy(file.name);
      const form = new FormData();
      form.append('file', file);
      try {
        const res = await api<{ document: DocumentDTO; unchanged: boolean }>(
          documentId ? `/documents/${encodeURIComponent(documentId)}/versions` : '/documents',
          { method: 'POST', body: form },
        );
        if (res.unchanged) setNotice(`${file.name}: identical to the current version, nothing changed.`);
        onUploaded(res.document, res.unchanged);
      } catch (err) {
        errs.push(`${file.name}: ${err instanceof ApiError ? err.message : 'Upload failed.'}`);
      }
    }
    setBusy(null);
    setErrors(errs);
    if (input.current) input.current.value = '';
  }

  const status = (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {busy ? `Uploading ${busy}` : ''}
      </p>
      {errors.length > 0 && (
        <div role="alert" className="mt-2 space-y-1 text-sm text-danger">
          {errors.map((e, i) => (
            <p key={`${i}-${e}`}>{e}</p>
          ))}
        </div>
      )}
      {notice && <p className="mt-2 text-sm text-muted">{notice}</p>}
    </>
  );

  const fileInput = (
    <input
      ref={input}
      id={inputId}
      type="file"
      accept={ACCEPT}
      multiple={!documentId}
      className="peer sr-only"
      aria-label={ariaLabel}
      onChange={(e) => void upload(Array.from(e.target.files ?? []))}
    />
  );

  if (documentId) {
    return (
      <span className="inline-block">
        {fileInput}
        <label htmlFor={inputId} className="btn-quiet cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
          {busy ? 'Uploading…' : (label ?? 'Replace')}
        </label>
        {status}
      </span>
    );
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void upload(Array.from(e.dataTransfer.files));
  };

  return (
    <section aria-label="Upload documents">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`rounded-lg border border-dashed px-4 py-6 text-center ${over ? 'border-accent bg-surface' : 'border-line'}`}
      >
        <p>
          Drop files here or{' '}
          {fileInput}
          <label htmlFor={inputId} className="link cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
            choose files
          </label>
          .
        </p>
        <p className="mt-1 text-sm text-muted">
          Supported: PDF, TXT, MD, up to {MAX_UPLOAD_MB_HINT} MB. Not supported: scanned or image-only PDFs, password-protected PDFs, other file types.
        </p>
        {busy && <p className="mt-2 text-sm text-muted">Uploading {busy}…</p>}
      </div>
      {status}
    </section>
  );
}
