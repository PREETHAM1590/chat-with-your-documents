import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setupTestDb, resetDb, makeUser, uploadAndIngest, uploadOnly } from '../helpers';
import { makeFakeEmbedder } from '../fakeEmbedder';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import { createUpload } from '../../src/documents/repo';
import { saveFile } from '../../src/documents/storage';
import { handleFailedJob, ingestVersion } from '../../src/ingest/pipeline';
import type { Embedder } from '../../src/embeddings/index';

const FIX = path.join(__dirname, '..', 'fixtures');
const fixture = (n: string) => readFileSync(path.join(FIX, n));

const app = createApp({ llm: {} as never, embedder: {} as never, enqueue: vi.fn(async () => {}), rateLimit: false });

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

type V = { status: string; progress: number; error: string | null; page_count: number | null; ready_at: Date | null };
const version = async (id: string) =>
  (await query<V>('SELECT status, progress, error, page_count, ready_at FROM document_versions WHERE id = $1', [id]))[0]!;
const currentOf = async (docId: string) =>
  (await query<{ current_version_id: string | null }>('SELECT current_version_id FROM documents WHERE id = $1', [docId]))[0]!
    .current_version_id;

describe('ingestVersion', () => {
  it('txt -> ready, progress 100, 384-d chunks owned by the user', async () => {
    const { agent, user } = await makeUser(app);
    const text = 'Refund policy\n\nThe refund window is 30 days from delivery.\n\nShipping is free over $50.';
    const { documentId, versionId, result } = await uploadAndIngest(agent, 'policy.txt', text);
    expect(result).toBe('ready');
    const v = await version(versionId);
    expect(v.status).toBe('ready');
    expect(v.progress).toBe(100);
    expect(v.error).toBeNull();
    expect(v.ready_at).not.toBeNull();
    expect(await currentOf(documentId)).toBe(versionId);
    const chunks = await query<{ user_id: string; document_id: string; dims: number; content: string }>(
      'SELECT user_id, document_id, vector_dims(embedding) AS dims, content FROM chunks WHERE version_id = $1',
      [versionId],
    );
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(c.user_id).toBe(user.id);
      expect(c.document_id).toBe(documentId);
      expect(c.dims).toBe(384);
    }
    expect(chunks.map((c) => c.content).join('\n')).toContain('refund window is 30 days');
  });

  it('table-report.pdf -> ready with a table chunk on page 2', async () => {
    const { agent } = await makeUser(app);
    const { versionId, result } = await uploadAndIngest(agent, 'table-report.pdf', fixture('table-report.pdf'));
    expect(result).toBe('ready');
    const v = await version(versionId);
    expect(v.page_count).toBeGreaterThanOrEqual(2);
    const rows = await query<{ page_start: number; kind: string }>(
      "SELECT page_start, kind FROM chunks WHERE version_id = $1 AND content LIKE '%| Region | Q1 |%'",
      [versionId],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.page_start === 2 && r.kind === 'table')).toBe(true);
  });

  it('blank.pdf -> failed with the scanned-PDF message, current version unchanged', async () => {
    const { agent } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'report.pdf', fixture('table-report.pdf'));
    expect(v1.result).toBe('ready');
    const before = await query('SELECT id FROM chunks WHERE version_id = $1', [v1.versionId]);

    const v2 = await uploadAndIngest(agent, 'report.pdf', fixture('blank.pdf'));
    expect(v2.documentId).toBe(v1.documentId);
    expect(v2.result).toBe('failed');
    const v = await version(v2.versionId);
    expect(v.status).toBe('failed');
    expect(v.error).toBe('No text found — this looks like a scanned PDF; OCR is not supported.');
    expect(await currentOf(v1.documentId)).toBe(v1.versionId);
    expect((await version(v1.versionId)).status).toBe('ready');
    expect(await query('SELECT id FROM chunks WHERE version_id = $1', [v1.versionId])).toHaveLength(before.length);
    expect(await query('SELECT id FROM chunks WHERE version_id = $1', [v2.versionId])).toHaveLength(0);
  });

  it('whitespace-only md that slipped validation -> failed "No text found in this file."', async () => {
    const { user } = await makeUser(app);
    const buf = Buffer.from('   \n\n\t  \n');
    const storagePath = await saveFile(user.id, buf);
    const { versionId, documentId } = await createUpload(user.id, {
      displayName: 'empty.md',
      nameKey: 'empty.md',
      mime: 'text/markdown; charset=utf-8',
      sizeBytes: buf.length,
      sha256: 'x'.repeat(64),
      storagePath,
    });
    expect(await ingestVersion(versionId, { embedder: makeFakeEmbedder() })).toBe('failed');
    const v = await version(versionId);
    expect(v.status).toBe('failed');
    expect(v.error).toBe('No text found in this file.');
    expect(await currentOf(documentId)).toBeNull();
  });

  it('encrypted.pdf -> failed with a readable IngestError message, not retried', async () => {
    const { agent } = await makeUser(app);
    const { versionId, result } = await uploadAndIngest(agent, 'locked.pdf', fixture('encrypted.pdf'));
    expect(result).toBe('failed');
    const v = await version(versionId);
    expect(v.status).toBe('failed');
    expect(v.error).toMatch(/\S/);
  });

  it('updates progress once per embed batch, increasing within 20..95', async () => {
    const { agent } = await makeUser(app);
    // ~45 chunks of ~2800 chars each -> two batches of 32.
    const para = (i: number) => `Paragraph ${i}. ` + 'The quick brown fox jumps over the lazy dog. '.repeat(60);
    const text = Array.from({ length: 45 }, (_, i) => para(i)).join('\n\n');
    const { versionId } = await uploadOnly(agent, 'long.txt', text);
    const fake = makeFakeEmbedder();
    const seen: number[] = [];
    const batchSizes: number[] = [];
    const spy: Embedder = {
      ...fake,
      embedDocuments: async (texts) => {
        batchSizes.push(texts.length);
        seen.push((await version(versionId)).progress);
        return fake.embedDocuments(texts);
      },
    };
    expect(await ingestVersion(versionId, { embedder: spy })).toBe('ready');
    expect(batchSizes.length).toBeGreaterThanOrEqual(2);
    expect(batchSizes.every((n) => n <= 32)).toBe(true);
    expect(seen[0]).toBe(20);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!).toBeGreaterThan(seen[i - 1]!);
      expect(seen[i]!).toBeLessThanOrEqual(95);
    }
    expect((await version(versionId)).progress).toBe(100);
  });

  it('a non-IngestError rethrows (so BullMQ retries) and leaves the version unfailed', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadOnly(agent, 'a.txt', 'some words here');
    const boom: Embedder = { ...makeFakeEmbedder(), embedDocuments: async () => Promise.reject(new Error('onnx exploded')) };
    await expect(ingestVersion(versionId, { embedder: boom })).rejects.toThrow('onnx exploded');
    const v = await version(versionId);
    expect(v.status).not.toBe('failed');
    expect(v.error).toBeNull();
  });


  it('stored file missing (ENOENT) -> skipped (no retry storm), version marked failed', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadOnly(agent, 'a.txt', 'some words here');
    const [row] = await query<{ storage_path: string }>('SELECT storage_path FROM document_versions WHERE id = $1', [versionId]);
    rmSync(path.join(process.env.FILES_DIR!, row!.storage_path));
    expect(await ingestVersion(versionId, { embedder: makeFakeEmbedder() })).toBe('skipped');
    const v = await version(versionId);
    expect(v.status).toBe('failed');
    expect(v.error).not.toMatch(/ENOENT|\//);
  });

  it('skips a version that no longer exists', async () => {
    expect(await ingestVersion('00000000-0000-0000-0000-000000000000', { embedder: makeFakeEmbedder() })).toBe('skipped');
  });

  it('skips a version that is already ready (duplicate job)', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadAndIngest(agent, 'a.txt', 'alpha beta gamma');
    const n = (await query('SELECT id FROM chunks WHERE version_id = $1', [versionId])).length;
    expect(await ingestVersion(versionId, { embedder: makeFakeEmbedder() })).toBe('skipped');
    expect(await query('SELECT id FROM chunks WHERE version_id = $1', [versionId])).toHaveLength(n);
  });
});

describe('handleFailedJob (worker failed handler)', () => {
  const job = (versionId: string, attemptsMade: number) => ({ data: { versionId }, attemptsMade, opts: { attempts: 3 } });

  it('marks the version failed with the generic message only on the final attempt', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadOnly(agent, 'a.txt', 'some words here');
    await handleFailedJob(job(versionId, 1), new Error('transient'));
    expect((await version(versionId)).status).toBe('queued');
    await handleFailedJob(job(versionId, 3), new Error('still broken'));
    const v = await version(versionId);
    expect(v.status).toBe('failed');
    expect(v.error).toBe('Processing failed. Please try uploading again.');
  });

  it('does not overwrite a version that already became ready', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadAndIngest(agent, 'a.txt', 'alpha beta gamma');
    await handleFailedJob(job(versionId, 3), new Error('late'));
    expect((await version(versionId)).status).toBe('ready');
  });

  it('marks failed on a stalled job even before the last attempt', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadOnly(agent, 'a.txt', 'some words here');
    await handleFailedJob(job(versionId, 1), new Error('job stalled more than allowable limit'));
    const v = await version(versionId);
    expect(v.status).toBe('failed');
    expect(v.error).toBe('Processing failed. Please try uploading again.');
  });

  it('never throws, even if the database call fails', async () => {
    await expect(handleFailedJob(job('not-a-uuid', 3), new Error('x'))).resolves.toBeUndefined();
    await expect(handleFailedJob(undefined, new Error('x'))).resolves.toBeUndefined();
  });
});
