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
const EMBEDDING_DIMS = 384;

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

// The worker runs outside any request, so the claim looks the owner up from the version id and
// every later write is scoped by that user_id.
//
// Read and claim are ONE statement: only a version that still exists and is queued/processing
// can be (re)claimed. A redelivered job (e.g. after a stall) can therefore never reset a version
// that another delivery already made ready/current back to 'processing'.
async function claimVersion(versionId: string): Promise<VersionInfo | undefined> {
  const rows = await query<VersionInfo>(
    `UPDATE document_versions v SET status = 'processing', progress = 0, error = NULL
       FROM documents d
      WHERE v.id = $1 AND d.id = v.document_id AND d.user_id = v.user_id
        AND v.status IN ('queued', 'processing')
      RETURNING v.id, v.user_id, v.document_id, v.status, v.mime, v.storage_path, d.display_name`,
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

export type IngestDeps = {
  embedder?: Embedder;
  /** Test seam: runs just before the version is claimed for processing. */
  beforeClaim?: () => Promise<void>;
};

/**
 * Parses, chunks, embeds and activates one version. IngestErrors (bad input) mark the version
 * failed and return 'failed'; any other error is rethrown so the queue can retry it.
 */
export async function ingestVersion(versionId: string, deps: IngestDeps = {}): Promise<IngestResult> {
  await deps.beforeClaim?.();
  const v = await claimVersion(versionId);
  // Gone (deleted) or already finished by another delivery of the same job.
  if (!v) return 'skipped';
  const embedder = deps.embedder ?? (await import('../embeddings/local')).getLocalEmbedder();

  try {
    let bytes: Buffer;
    try {
      bytes = await readStoredFile(v.storage_path);
    } catch (err) {
      // The file is gone (deleted, or lost volume): retrying can never succeed, so do not let BullMQ retry.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        logger.warn({ versionId }, 'stored file missing; skipping ingest');
        await failVersion(v.user_id, v.id, PROCESSING_FAILED_MESSAGE);
        return 'skipped';
      }
      throw err;
    }
    const parsed = await parse(v.mime, bytes);
    if (parsed.pageCount && parsed.emptyPages > parsed.pageCount / 2) throw new IngestError(SCANNED_PDF_MESSAGE);
    await query(
      "UPDATE document_versions SET page_count = $3, progress = 10 WHERE user_id = $1 AND id = $2 AND status = 'processing'",
      [
      v.user_id,
      v.id,
        parsed.pageCount,
      ],
    );

    const chunks = chunkBlocks(parsed.blocks, { docName: v.display_name });
    if (chunks.length === 0) throw new IngestError(NO_TEXT_MESSAGE);
    await setProgress(v, 20);

    const embedded: EmbeddedChunk[] = [];
    for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
      const batch = chunks.slice(i, i + BATCH_SIZE);
      const vectors = await embedder.embedDocuments(batch.map((c) => c.embedText));
      if (vectors.length !== batch.length) throw new Error('embedder returned the wrong number of vectors');
      // A malformed vector is deterministic, so retrying would only fail again: fail now.
      if (!vectors.every((e) => e.length === EMBEDDING_DIMS && e.every(Number.isFinite))) {
        logger.error({ versionId }, 'embedder returned an invalid vector');
        throw new IngestError(PROCESSING_FAILED_MESSAGE);
      }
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

/**
 * Makes `versionId` the document's current version in ONE transaction, so retrieval (which
 * joins chunks on documents.current_version_id) never sees both versions or a partial one.
 *
 * The document row is locked FOR UPDATE, which serialises activations of the same document.
 * Under that lock, version NUMBERS decide: if a higher-numbered version is already current
 * (out-of-order completion), this one is marked superseded and writes no chunks. Otherwise its
 * chunks are inserted, it becomes ready and current, every other version's chunks are deleted
 * and older ready versions are marked superseded. Their files are unlinked after commit.
 * Document (or version) gone -> 'skipped', nothing written.
 */
export async function activateVersion(
  versionId: string,
  chunks: EmbeddedChunk[],
): Promise<'ready' | 'superseded' | 'skipped'> {
  const toRemove: string[] = [];
  const result = await withTx(async (c) => {
    const owner = await c.query<{ document_id: string; user_id: string }>(
      'SELECT document_id, user_id FROM document_versions WHERE id = $1',
      [versionId],
    );
    if (!owner.rows[0]) return 'skipped' as const;
    const { document_id: documentId, user_id: userId } = owner.rows[0];

    // Lock order user -> document, matching a cascading user/account delete, so the two cannot
    // deadlock. KEY SHARE only blocks deleting the user (or changing its key).
    const user = await c.query('SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE', [userId]);
    if (user.rowCount === 0) return 'skipped' as const;

    const doc = await c.query<{ current_version_id: string | null }>(
      'SELECT current_version_id FROM documents WHERE user_id = $1 AND id = $2 FOR UPDATE',
      [userId, documentId],
    );
    if (!doc.rows[0]) return 'skipped' as const;

    // Re-read under the lock: a concurrent delete or activation may have changed things.
    const self = await c.query<{ version: number; status: string; storage_path: string }>(
      'SELECT version, status, storage_path FROM document_versions WHERE user_id = $1 AND id = $2',
      [userId, versionId],
    );
    const me = self.rows[0];
    if (!me || (me.status !== 'queued' && me.status !== 'processing')) return 'skipped' as const;

    const currentId = doc.rows[0].current_version_id;
    if (currentId) {
      const cur = await c.query<{ version: number }>(
        'SELECT version FROM document_versions WHERE user_id = $1 AND id = $2',
        [userId, currentId],
      );
      if (cur.rows[0] && cur.rows[0].version > me.version) {
        await c.query(
          "UPDATE document_versions SET status = 'superseded', progress = 100 WHERE user_id = $1 AND id = $2",
          [userId, versionId],
        );
        toRemove.push(me.storage_path);
        return 'superseded' as const;
      }
    }

    await insertChunks(c, { id: versionId, document_id: documentId, user_id: userId }, chunks);
    await c.query(
      "UPDATE document_versions SET status = 'ready', progress = 100, ready_at = now() WHERE user_id = $1 AND id = $2",
      [userId, versionId],
    );
    await c.query('UPDATE documents SET current_version_id = $3 WHERE user_id = $1 AND id = $2', [
      userId,
      documentId,
      versionId,
    ]);
    await c.query('DELETE FROM chunks WHERE user_id = $1 AND document_id = $2 AND version_id <> $3', [
      userId,
      documentId,
      versionId,
    ]);
    const old = await c.query<{ storage_path: string }>(
      `UPDATE document_versions SET status = 'superseded'
        WHERE user_id = $1 AND document_id = $2 AND id <> $3 AND version < $4 AND status = 'ready'
        RETURNING storage_path`,
      [userId, documentId, versionId, me.version],
    );
    toRemove.push(...old.rows.map((r) => r.storage_path));
    return 'ready' as const;
  });
  if (toRemove.length > 0) {
    try {
      await removeFiles(toRemove);
    } catch (err) {
      // The DB is already consistent; a leftover file is only wasted disk.
      logger.warn({ err, versionId }, 'could not remove superseded files');
    }
  }
  return result;
}

type FailedJob = { data?: { versionId?: string }; attemptsMade: number; opts: { attempts?: number } };

/**
 * BullMQ `failed` handler. The final attempt, or a stall (BullMQ fails stalled jobs past the
 * stall limit without retrying them), marks the version failed with a generic message; the
 * real error goes to the log. Never throws, so it cannot crash the worker.
 */
export async function handleFailedJob(job: FailedJob | undefined, err: Error): Promise<void> {
  const versionId = job?.data?.versionId;
  try {
    logger.error({ err, versionId, attemptsMade: job?.attemptsMade }, 'ingest job failed');
    if (!job || !versionId) return;
    const stalled = /stalled/i.test(err?.message ?? '');
    if (!stalled && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    const rows = await query<{ user_id: string }>('SELECT user_id FROM document_versions WHERE id = $1', [versionId]);
    if (rows[0]) await failVersion(rows[0].user_id, versionId, PROCESSING_FAILED_MESSAGE);
  } catch (e) {
    logger.error({ err: e, versionId }, 'could not mark ingest job failed');
  }
}
