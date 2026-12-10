import type { PoolClient } from 'pg';
import { query, withTx } from '../db/pool';
import { logger } from '../lib/logger';
import { readStoredFile, removeFiles } from '../documents/storage';
import type { Embedder } from '../embeddings/index';
import { BATCH_SIZE } from '../embeddings/index';
import { chunkBlocks } from './chunker';
import type { Chunk } from './chunker';
import { parseMarkdown } from './markdown';
import { parsePdf } from './pdf';
import { parseText } from './text';
import { IngestError } from './types';
import type { Parsed } from './types';

export const SCANNED_PDF_MESSAGE = 'No text found — this looks like a scanned PDF; OCR is not supported.';
export const NO_TEXT_MESSAGE = 'No text found in this file.';
export const PROCESSING_FAILED_MESSAGE = 'Processing failed. Please try uploading again.';

export type EmbeddedChunk = Chunk & { embedding: number[] };
export type IngestResult = 'ready' | 'failed' | 'skipped' | 'superseded';

type VersionInfo = {
  id: string;
  user_id: string;
  document_id: string;
  status: string;
  mime: string;
  storage_path: string;
  display_name: string;
};

// The worker runs outside any request, so it looks the owner up from the version id once and
// then scopes every write by that user_id.
async function loadVersion(versionId: string): Promise<VersionInfo | undefined> {
  const rows = await query<VersionInfo>(
    `SELECT v.id, v.user_id, v.document_id, v.status, v.mime, v.storage_path, d.display_name
       FROM document_versions v JOIN documents d ON d.id = v.document_id AND d.user_id = v.user_id
      WHERE v.id = $1`,
    [versionId],
  );
  return rows[0];
}

async function setProgress(v: VersionInfo, progress: number): Promise<void> {
  await query(
    "UPDATE document_versions SET progress = $3 WHERE user_id = $1 AND id = $2 AND status = 'processing'",
    [v.user_id, v.id, progress],
  );
}

/** Marks a version failed unless it already finished (ready/superseded). */
async function failVersion(userId: string, versionId: string, error: string): Promise<void> {
  await query(
    `UPDATE document_versions SET status = 'failed', error = $3
      WHERE user_id = $1 AND id = $2 AND status IN ('queued', 'processing')`,
    [userId, versionId, error],
  );
}

function parse(mime: string, buf: Buffer): Promise<Parsed> | Parsed {
  if (mime.startsWith('application/pdf')) return parsePdf(buf);
  if (mime.startsWith('text/markdown')) return parseMarkdown(buf.toString('utf8'));
  return parseText(buf.toString('utf8'));
}

/**
 * Parses, chunks, embeds and activates one version. IngestErrors (bad input) mark the version
 * failed and return 'failed'; any other error is rethrown so the queue can retry it.
 */
export async function ingestVersion(versionId: string, deps: { embedder?: Embedder } = {}): Promise<IngestResult> {
  const v = await loadVersion(versionId);
  // Gone (deleted) or already finished by an earlier attempt of the same job.
  if (!v || (v.status !== 'queued' && v.status !== 'processing')) return 'skipped';
  const embedder = deps.embedder ?? (await import('../embeddings/local')).getLocalEmbedder();

  await query(
    "UPDATE document_versions SET status = 'processing', progress = 0, error = NULL WHERE user_id = $1 AND id = $2",
    [v.user_id, v.id],
  );
  try {
    const parsed = await parse(v.mime, await readStoredFile(v.storage_path));
    if (parsed.pageCount && parsed.emptyPages > parsed.pageCount / 2) throw new IngestError(SCANNED_PDF_MESSAGE);
    await query('UPDATE document_versions SET page_count = $3, progress = 10 WHERE user_id = $1 AND id = $2', [
      v.user_id,
      v.id,
      parsed.pageCount,
    ]);

    const chunks = chunkBlocks(parsed.blocks, { docName: v.display_name });
    if (chunks.length === 0) throw new IngestError(NO_TEXT_MESSAGE);
    await setProgress(v, 20);

    const embedded: EmbeddedChunk[] = [];
    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
      const batch = chunks.slice(i, i + BATCH_SIZE);
      const vectors = await embedder.embedDocuments(batch.map((c) => c.embedText));
      if (vectors.length !== batch.length) throw new Error('embedder returned the wrong number of vectors');
      batch.forEach((c, j) => embedded.push({ ...c, embedding: vectors[j]! }));
      // One write per batch; activation sets 100.
      await setProgress(v, 20 + Math.floor((75 * embedded.length) / chunks.length));
    }
    return await activateVersion(versionId, embedded);
  } catch (err) {
    if (err instanceof IngestError) {
      await failVersion(v.user_id, v.id, err.message);
      return 'failed';
    }
    throw err;
  }
}

const ROWS_PER_INSERT = 100;
const toVectorLiteral = (e: number[]): string => `[${e.join(',')}]`;

async function insertChunks(
  c: PoolClient,
  v: { id: string; document_id: string; user_id: string },
  chunks: EmbeddedChunk[],
): Promise<void> {
  for (let i = 0; i < chunks.length; i += ROWS_PER_INSERT) {
    const params: unknown[] = [];
    const tuples = chunks.slice(i, i + ROWS_PER_INSERT).map((ch) => {
      const b = params.length;
      params.push(
        v.id,
        v.document_id,
        v.user_id,
        ch.ord,
        ch.pageStart,
        ch.pageEnd,
        ch.kind,
        ch.heading,
        ch.content,
        toVectorLiteral(ch.embedding),
      );
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}::vector)`;
    });
    await c.query(
      `INSERT INTO chunks (version_id, document_id, user_id, ord, page_start, page_end, kind, heading, content, embedding)
       VALUES ${tuples.join(', ')}`,
      params,
    );
  }
}

/** Inserts the chunks, marks the version ready and makes it the document's current version. */
export async function activateVersion(
  versionId: string,
  chunks: EmbeddedChunk[],
): Promise<'ready' | 'superseded' | 'skipped'> {
  const toRemove: string[] = [];
  const result = await withTx(async (c) => {
    const r = await c.query<{ id: string; document_id: string; user_id: string }>(
      'SELECT id, document_id, user_id FROM document_versions WHERE id = $1',
      [versionId],
    );
    const v = r.rows[0];
    if (!v) return 'skipped' as const;
    await insertChunks(c, v, chunks);
    await c.query(
      "UPDATE document_versions SET status = 'ready', progress = 100, ready_at = now() WHERE user_id = $1 AND id = $2",
      [v.user_id, v.id],
    );
    await c.query('UPDATE documents SET current_version_id = $3 WHERE user_id = $1 AND id = $2', [
      v.user_id,
      v.document_id,
      v.id,
    ]);
    return 'ready' as const;
  });
  if (toRemove.length > 0) await removeFiles(toRemove);
  return result;
}

type FailedJob = { data?: { versionId?: string }; attemptsMade: number; opts: { attempts?: number } };

/**
 * BullMQ `failed` handler. Only the final attempt marks the version failed (with a generic
 * message; the real error goes to the log). Never throws, so it cannot crash the worker.
 */
export async function handleFailedJob(job: FailedJob | undefined, err: Error): Promise<void> {
  const versionId = job?.data?.versionId;
  try {
    logger.error({ err, versionId, attemptsMade: job?.attemptsMade }, 'ingest job failed');
    if (!job || !versionId || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    const rows = await query<{ user_id: string }>('SELECT user_id FROM document_versions WHERE id = $1', [versionId]);
    if (rows[0]) await failVersion(rows[0].user_id, versionId, PROCESSING_FAILED_MESSAGE);
  } catch (e) {
    logger.error({ err: e, versionId }, 'could not mark ingest job failed');
  }
}
