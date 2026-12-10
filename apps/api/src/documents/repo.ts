import type { DocumentDTO, VersionDTO, VersionStatus } from '@rag/shared';
import { query, withTx } from '../db/pool';
import { notFound } from '../lib/errors';

type VersionRow = {
  id: string;
  document_id: string;
  version: number;
  status: VersionStatus;
  progress: number;
  error: string | null;
  size_bytes: string | number;
  page_count: number | null;
  created_at: Date;
  ready_at: Date | null;
};
type DocRow = { id: string; display_name: string; current_version_id: string | null; created_at: Date };

const VERSION_COLS =
  'id, document_id, version, status, progress, error, size_bytes, page_count, created_at, ready_at';

const toVersion = (r: VersionRow): VersionDTO => ({
  id: r.id,
  version: r.version,
  status: r.status,
  progress: r.progress,
  error: r.error,
  sizeBytes: Number(r.size_bytes),
  pageCount: r.page_count,
  createdAt: r.created_at.toISOString(),
  readyAt: r.ready_at ? r.ready_at.toISOString() : null,
});

function assemble(doc: DocRow, rows: VersionRow[]): DocumentDTO {
  const versions = rows.map(toVersion).sort((a, b) => b.version - a.version);
  return {
    id: doc.id,
    name: doc.display_name,
    createdAt: doc.created_at.toISOString(),
    current: versions.find((v) => v.id === doc.current_version_id) ?? null,
    latest: versions[0]!,
    versions,
  };
}

export type UploadInput = {
  displayName: string;
  nameKey: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
};

export async function createUpload(
  userId: string,
  input: UploadInput,
  targetDocumentId?: string,
): Promise<{ documentId: string; versionId: string; version: number; unchanged: boolean }> {
  return withTx(async (c) => {
    let doc: { id: string; current_version_id: string | null } | undefined;
    if (targetDocumentId) {
      const r = await c.query(
        'SELECT id, current_version_id FROM documents WHERE user_id = $1 AND id = $2 FOR UPDATE',
        [userId, targetDocumentId],
      );
      doc = r.rows[0];
      if (!doc) throw notFound('Document');
    } else {
      const r = await c.query(
        `INSERT INTO documents (user_id, name_key, display_name) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, name_key) DO NOTHING RETURNING id, current_version_id`,
        [userId, input.nameKey, input.displayName],
      );
      doc = r.rows[0];
      if (!doc) {
        const s = await c.query(
          'SELECT id, current_version_id FROM documents WHERE user_id = $1 AND name_key = $2 FOR UPDATE',
          [userId, input.nameKey],
        );
        doc = s.rows[0]!;
      }
    }
    const d = doc!;
    // Dedupe against the newest non-failed version (it may still be processing), so a failed
    // upload can be retried with identical bytes. Version numbers count every row.
    const prior = await c.query<{ id: string; version: number; sha256: string; status: string }>(
      'SELECT id, version, sha256, status FROM document_versions WHERE user_id = $1 AND document_id = $2 ORDER BY version DESC',
      [userId, d.id],
    );
    const last = prior.rows.find((v) => v.status !== 'failed');
    if (last && last.sha256 === input.sha256) {
      return { documentId: d.id, versionId: last.id, version: last.version, unchanged: true };
    }
    const version = (prior.rows[0]?.version ?? 0) + 1;
    const ins = await c.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, user_id, version, status, mime, size_bytes, sha256, storage_path)
       VALUES ($1, $2, $3, 'queued', $4, $5, $6, $7) RETURNING id`,
      [d.id, userId, version, input.mime, input.sizeBytes, input.sha256, input.storagePath],
    );
    return { documentId: d.id, versionId: ins.rows[0]!.id, version, unchanged: false };
  });
}

export async function listDocuments(userId: string): Promise<DocumentDTO[]> {
  const docs = await query<DocRow>(
    'SELECT id, display_name, current_version_id, created_at FROM documents WHERE user_id = $1 ORDER BY created_at DESC, id',
    [userId],
  );
  if (docs.length === 0) return [];
  const versions = await query<VersionRow>(`SELECT ${VERSION_COLS} FROM document_versions WHERE user_id = $1`, [userId]);
  const byDoc = new Map<string, VersionRow[]>();
  for (const v of versions) (byDoc.get(v.document_id) ?? byDoc.set(v.document_id, []).get(v.document_id)!).push(v);
  return docs.filter((d) => byDoc.has(d.id)).map((d) => assemble(d, byDoc.get(d.id)!));
}

export async function getDocument(userId: string, id: string): Promise<DocumentDTO | null> {
  const docs = await query<DocRow>(
    'SELECT id, display_name, current_version_id, created_at FROM documents WHERE user_id = $1 AND id = $2',
    [userId, id],
  );
  if (docs.length === 0) return null;
  const versions = await query<VersionRow>(
    `SELECT ${VERSION_COLS} FROM document_versions WHERE user_id = $1 AND document_id = $2`,
    [userId, id],
  );
  if (versions.length === 0) return null;
  return assemble(docs[0]!, versions);
}

export async function getCurrentFile(
  userId: string,
  id: string,
): Promise<{ path: string; name: string; mime: string } | null> {
  const rows = await query<{ storage_path: string; display_name: string; mime: string }>(
    `SELECT v.storage_path, d.display_name, v.mime
       FROM documents d JOIN document_versions v ON v.id = d.current_version_id
      WHERE d.user_id = $1 AND d.id = $2 AND v.user_id = $1`,
    [userId, id],
  );
  const r = rows[0];
  return r ? { path: r.storage_path, name: r.display_name, mime: r.mime } : null;
}

export async function markVersionFailed(userId: string, versionId: string, error: string): Promise<void> {
  await query("UPDATE document_versions SET status = 'failed', error = $3 WHERE user_id = $1 AND id = $2", [
    userId,
    versionId,
    error,
  ]);
}
