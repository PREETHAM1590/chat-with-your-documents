import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setupTestDb, resetDb, makeUser, uploadAndIngest, uploadOnly } from '../helpers';
import { makeFakeEmbedder } from '../fakeEmbedder';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import { activateVersion, handleFailedJob, ingestVersion } from '../../src/ingest/pipeline';
import type { Embedder } from '../../src/embeddings/index';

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

const statusOf = async (id: string) =>
  (await query<{ status: string }>('SELECT status FROM document_versions WHERE id = $1', [id]))[0]?.status;
const currentOf = async (docId: string) =>
  (await query<{ current_version_id: string | null }>('SELECT current_version_id FROM documents WHERE id = $1', [docId]))[0]
    ?.current_version_id;
const chunkCount = async (versionId: string) =>
  (await query('SELECT id FROM chunks WHERE version_id = $1', [versionId])).length;
const filePath = async (versionId: string) => {
  const r = await query<{ storage_path: string }>('SELECT storage_path FROM document_versions WHERE id = $1', [versionId]);
  return path.join(process.env.FILES_DIR!, r[0]!.storage_path);
};
const run = (versionId: string, embedder: Embedder = makeFakeEmbedder()) => ingestVersion(versionId, { embedder });

describe('version activation', () => {
  it('v1 keeps answering while v2 is queued; v2 then replaces it atomically', async () => {
    const { agent } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'policy.txt', 'Returns. The refund window is 30 days.');
    expect(v1.result).toBe('ready');
    const v1File = await filePath(v1.versionId);
    expect(existsSync(v1File)).toBe(true);

    const v2 = await uploadOnly(agent, 'policy.txt', 'Returns. The refund window is 14 days.');
    expect(v2.documentId).toBe(v1.documentId);

    // Before v2 is ingested, v1 is still the current version and its chunks are intact.
    expect(await currentOf(v1.documentId)).toBe(v1.versionId);
    expect(await chunkCount(v1.versionId)).toBeGreaterThan(0);
    const contents = await query<{ content: string }>(
      'SELECT c.content FROM chunks c JOIN documents d ON c.version_id = d.current_version_id WHERE d.id = $1',
      [v1.documentId],
    );
    expect(contents.map((c) => c.content).join(' ')).toContain('refund window is 30 days');

    expect(await run(v2.versionId)).toBe('ready');
    expect(await currentOf(v1.documentId)).toBe(v2.versionId);
    expect(await chunkCount(v1.versionId)).toBe(0);
    expect(await chunkCount(v2.versionId)).toBeGreaterThan(0);
    expect(await statusOf(v1.versionId)).toBe('superseded');
    expect(await statusOf(v2.versionId)).toBe('ready');
    expect(existsSync(v1File)).toBe(false);
    expect(existsSync(await filePath(v2.versionId))).toBe(true);
    const now = await query<{ content: string }>('SELECT content FROM chunks WHERE document_id = $1', [v1.documentId]);
    const all = now.map((c) => c.content).join(' ');
    expect(all).toContain('refund window is 14 days');
    expect(all).not.toContain('30 days');
  });

  it('out of order: v3 ingested before v2 stays current; v2 is superseded and writes no chunks', async () => {
    const { agent } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'p.txt', 'Version one text about apples.');
    const v2 = await uploadOnly(agent, 'p.txt', 'Version two text about bananas.');
    const v3 = await uploadOnly(agent, 'p.txt', 'Version three text about cherries.');

    expect(await run(v3.versionId)).toBe('ready');
    expect(await run(v2.versionId)).toBe('superseded');

    expect(await currentOf(v1.documentId)).toBe(v3.versionId);
    expect(await statusOf(v1.versionId)).toBe('superseded');
    expect(await statusOf(v2.versionId)).toBe('superseded');
    expect(await statusOf(v3.versionId)).toBe('ready');
    const byVersion = await query<{ version_id: string }>('SELECT DISTINCT version_id FROM chunks WHERE document_id = $1', [
      v1.documentId,
    ]);
    expect(byVersion.map((r) => r.version_id)).toEqual([v3.versionId]);
    expect(existsSync(await filePath(v2.versionId))).toBe(false);
    expect(existsSync(await filePath(v3.versionId))).toBe(true);
  });

  it('concurrent activations of v2 and v3 always end with v3 current and only v3 chunks', async () => {
    const { agent } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'c.txt', 'first');
    const v2 = await uploadOnly(agent, 'c.txt', 'second');
    const v3 = await uploadOnly(agent, 'c.txt', 'third');
    const results = await Promise.all([run(v2.versionId), run(v3.versionId)]);
    expect(results[1]).toBe('ready');
    expect(['ready', 'superseded']).toContain(results[0]);
    expect(await currentOf(v1.documentId)).toBe(v3.versionId);
    const versions = await query<{ version_id: string }>('SELECT DISTINCT version_id FROM chunks WHERE document_id = $1', [
      v1.documentId,
    ]);
    expect(versions.map((r) => r.version_id)).toEqual([v3.versionId]);
    expect(await statusOf(v2.versionId)).toBe('superseded');
  });

  it('document deleted mid-ingest -> skipped, zero chunks written', async () => {
    const { agent } = await makeUser(app);
    const { documentId, versionId } = await uploadOnly(agent, 'gone.txt', 'Some text that will never be indexed.');
    const fake = makeFakeEmbedder();
    const deleting: Embedder = {
      ...fake,
      embedDocuments: async (texts) => {
        await query('DELETE FROM documents WHERE id = $1', [documentId]);
        return fake.embedDocuments(texts);
      },
    };
    expect(await run(versionId, deleting)).toBe('skipped');
    expect(await query('SELECT id FROM chunks WHERE document_id = $1', [documentId])).toHaveLength(0);
    expect(await query('SELECT id FROM chunks')).toHaveLength(0);
    expect(await query('SELECT id FROM documents WHERE id = $1', [documentId])).toHaveLength(0);
  });

  it('redelivered job: version becomes ready between read and claim -> skipped, no duplicate chunks', async () => {
    const { agent } = await makeUser(app);
    const { documentId, versionId } = await uploadOnly(agent, 'r.txt', 'Redelivery text about the refund window.');
    let innerCount = 0;
    // Run B passes its status check, then run A (the original delivery) finishes before B claims.
    const outer = await ingestVersion(versionId, {
      embedder: makeFakeEmbedder(),
      beforeClaim: async () => {
        expect(await run(versionId)).toBe('ready');
        innerCount = await chunkCount(versionId);
      },
    });
    expect(innerCount).toBeGreaterThan(0);
    expect(outer).toBe('skipped');
    expect(await statusOf(versionId)).toBe('ready');
    expect(await currentOf(documentId)).toBe(versionId);
    expect(await chunkCount(versionId)).toBe(innerCount);
    const p = await query<{ progress: number }>('SELECT progress FROM document_versions WHERE id = $1', [versionId]);
    expect(p[0]!.progress).toBe(100);
  });

  it('chunks are unique per (version_id, ord) as a backstop', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadAndIngest(agent, 'u.txt', 'unique ord backstop text');
    await expect(
      query(
        `INSERT INTO chunks (version_id, document_id, user_id, ord, content, embedding)
         SELECT version_id, document_id, user_id, ord, content, embedding FROM chunks WHERE version_id = $1 LIMIT 1`,
        [versionId],
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('invalid embeddings fail the version (no retry) and write nothing', async () => {
    const { agent } = await makeUser(app);
    const { versionId } = await uploadOnly(agent, 'bad.txt', 'some text to embed');
    const bad: Embedder = { ...makeFakeEmbedder(), embedDocuments: async (t) => t.map(() => [NaN, ...new Array(383).fill(0)]) };
    expect(await run(versionId, bad)).toBe('failed');
    const short: Embedder = { ...makeFakeEmbedder(), embedDocuments: async (t) => t.map(() => [1, 0, 0]) };
    const v2 = await uploadOnly(agent, 'bad2.txt', 'other text to embed');
    expect(await run(v2.versionId, short)).toBe('failed');
    const r = await query<{ status: string; error: string }>('SELECT status, error FROM document_versions WHERE id = $1', [versionId]);
    expect(r[0]).toEqual({ status: 'failed', error: 'Processing failed. Please try uploading again.' });
    expect(await chunkCount(versionId)).toBe(0);
    expect(await chunkCount(v2.versionId)).toBe(0);
  });

  it('activateVersion on a missing version writes nothing', async () => {
    const r = await activateVersion('00000000-0000-0000-0000-000000000000', [
      {
        ord: 0,
        kind: 'text',
        heading: null,
        content: 'x',
        pageStart: null,
        pageEnd: null,
        embedText: 'x',
        embedding: new Array(384).fill(0).map((_, i) => (i === 0 ? 1 : 0)),
      },
    ]);
    expect(r).toBe('skipped');
    expect(await query('SELECT id FROM chunks')).toHaveLength(0);
  });

  it('a newer version that fails after retries does not disturb the current one', async () => {
    const { agent } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'f.md', '# Title\n\nGood content here.');
    const v2 = await uploadOnly(agent, 'f.md', '# Title\n\nNewer content.');
    const boom: Embedder = { ...makeFakeEmbedder(), embedDocuments: async () => Promise.reject(new Error('boom')) };
    await expect(run(v2.versionId, boom)).rejects.toThrow('boom');
    await handleFailedJob({ data: { versionId: v2.versionId }, attemptsMade: 3, opts: { attempts: 3 } }, new Error('boom'));
    expect(await statusOf(v2.versionId)).toBe('failed');
    expect(await currentOf(v1.documentId)).toBe(v1.versionId);
    expect(await statusOf(v1.versionId)).toBe('ready');
    expect(await chunkCount(v1.versionId)).toBeGreaterThan(0);
  });
});

describe('migration 002 indexes', () => {
  it('creates the lookup indexes', async () => {
    const rows = await query<{ tablename: string; indexdef: string }>(
      "SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public'",
    );
    const has = (table: string, col: string) =>
      rows.some((r) => r.tablename === table && new RegExp(`\\(${col}\\)$`).test(r.indexdef));
    expect(has('chunks', 'version_id')).toBe(true);
    expect(has('chunks', 'document_id')).toBe(true);
    expect(has('citations', 'chunk_id')).toBe(true);
    expect(has('citations', 'document_id')).toBe(true);
    expect(has('citations', 'message_id')).toBe(true);
    expect(has('messages', 'conversation_id')).toBe(true);
  });
});
