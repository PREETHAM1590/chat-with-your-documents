import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestDb, resetDb, makeUser, uploadAndIngest } from '../helpers';
import { makeFakeEmbedder } from '../fakeEmbedder';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import { search } from '../../src/retrieval/search';

const app = createApp({ llm: {} as never, embedder: {} as never, enqueue: vi.fn(async () => {}), rateLimit: false });
const deps = { embedder: makeFakeEmbedder() };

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

describe('search', () => {
  it('user with no documents -> []', async () => {
    const { user } = await makeUser(app);
    expect((await search(user.id, 'falcon', deps)).results).toEqual([]);
  });

  it('isolation: only the searching user chunks are returned', async () => {
    const a = await makeUser(app);
    const b = await makeUser(app);
    await uploadAndIngest(a.agent, 'a.txt', 'The falcon is a fast bird of prey owned by Alice.');
    await uploadAndIngest(b.agent, 'b.txt', 'The falcon is a fast bird of prey owned by Bob.');
    const bIds = (await query<{ id: string }>('SELECT id FROM chunks WHERE user_id = $1', [b.user.id])).map((x) => x.id);
    const aIds = (await query<{ id: string }>('SELECT id FROM chunks WHERE user_id = $1', [a.user.id])).map((x) => x.id);
    const { results: res } = await search(b.user.id, 'falcon bird of prey', deps);
    expect(res.length).toBeGreaterThan(0);
    expect(res.every((x) => bIds.includes(x.chunkId))).toBe(true);
    expect(res.some((x) => aIds.includes(x.chunkId))).toBe(false);
    expect(res[0]!.documentName).toBe('b.txt');
    expect(res[0]!.version).toBe(1);
    expect(res[0]!.similarity).toBeGreaterThan(0.5);
    expect(res[0]!.termCoverage).toBeGreaterThan(0.5);
  });

  it('superseded version facts are not returned', async () => {
    const { agent, user } = await makeUser(app);
    const v1 = await uploadAndIngest(agent, 'policy.txt', 'The zebrafish quota is seventeen units.');
    await uploadAndIngest(agent, 'policy.txt', 'The zebrafish quota is forty units.', { documentId: v1.documentId });
    const { results: res } = await search(user.id, 'zebrafish quota', deps);
    expect(res.length).toBeGreaterThan(0);
    expect(res.every((x) => x.version === 2)).toBe(true);
    expect(res.some((x) => x.content.includes('seventeen'))).toBe(false);
    expect(res.some((x) => x.content.includes('forty'))).toBe(true);
  });

  it('exact number query finds the table chunk via FTS even if it is not in the vector top 30', async () => {
    const { agent, user } = await makeUser(app);
    const table = [
      '# Regional revenue',
      '',
      '| Region | Revenue | Growth | Headcount | Notes |',
      '| --- | --- | --- | --- | --- |',
      '| EMEA | 4,812 | 3.5% | 120 | steady quarterly performance overall |',
      '| APAC | 2,100 | 7.1% | 80 | expanding offices across several markets |',
    ].join('\n');
    const t = await uploadAndIngest(agent, 'revenue.md', table);
    // Decoys: share both tokens "4" and "812" (so they beat the table by cosine) but not adjacently (no FTS phrase match).
    for (let i = 0; i < 35; i++) await uploadAndIngest(agent, `decoy${i}.txt`, `812 apples 4 d${i}x`);

    const qvec = await deps.embedder.embedQuery('4,812');
    const lit = `[${qvec.join(',')}]`;
    const ranked = await query<{ document_id: string }>(
      'SELECT document_id FROM chunks WHERE user_id = $1 ORDER BY embedding <=> $2::vector LIMIT 30',
      [user.id, lit],
    );
    expect(ranked.some((x) => x.document_id === t.documentId)).toBe(false); // premise: vector side misses it

    const { results: res } = await search(user.id, '4,812', deps);
    const hit = res.find((x) => x.documentId === t.documentId);
    expect(hit).toBeDefined();
    expect(hit!.kind).toBe('table');
    expect(hit!.similarity).toBeGreaterThan(0); // real similarity computed for FTS-only rows
    expect(hit!.termCoverage).toBe(1);
    expect(res.length).toBeLessThanOrEqual(8);
  });

  it('vector side returns all of a small user chunks when another user has thousands of closer ones (HNSW forced)', async () => {
    const small = await makeUser(app);
    const big = await makeUser(app);
    // Synthetic geometry (seeded PRNG): the other user's chunks sit very close to the query, the searcher's
    // are farther, so an unfiltered ANN scan of ef_search candidates sees only the other user's rows.
    let seed = 12345;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
    const unit = (v: number[]) => {
      const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
      return v.map((x) => x / n);
    };
    const noisy = (base: number[], sigma: number) => {
      const g = unit(base.map(() => rnd()));
      return unit(base.map((x, i) => x + sigma * g[i]!));
    };
    const q = unit(Array.from({ length: 384 }, () => rnd()));
    const lit = (v: number[]) => `[${v.join(',')}]`;
    const queryEmbedder = { dims: 384 as const, embedDocuments: async () => [], embedQuery: async () => q };

    const mine: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await uploadAndIngest(small.agent, `mine${i}.txt`, `private note number ${i}`);
      mine.push(r.versionId);
    }
    await query('UPDATE chunks c SET embedding = t.e::vector FROM unnest($1::uuid[], $2::text[]) AS t(v, e) WHERE c.version_id = t.v', [
      mine,
      mine.map(() => lit(noisy(q, 1.2))),
    ]);
    const { documentId, versionId } = await uploadAndIngest(big.agent, 'big.txt', 'seed');
    const texts = Array.from({ length: 5000 }, (_, i) => `filler ${i}`);
    await query(
      `INSERT INTO chunks (user_id, document_id, version_id, ord, kind, content, embedding)
       SELECT $1, $2, $3, 1000 + t.i, 'text', t.c, t.e::vector
       FROM unnest($4::text[], $5::text[]) WITH ORDINALITY AS t(c, e, i)`,
      [big.user.id, documentId, versionId, texts, texts.map(() => lit(noisy(q, 0.3)))],
    );
    await query('ANALYZE chunks');

    // Force the planner onto the HNSW index: drop the btree paths to the filter columns and disable seq/bitmap
    // scans for new connections. Otherwise the planner picks a btree and hides the defect. Everything is
    // restored in finally (each step independently), and setupTestDb repairs it if the process is killed.
    expect((await query<{ d: string }>('SELECT current_database() AS d'))[0]!.d).toBe('rag_test');
    const restoreSteps: (() => Promise<unknown>)[] = [
      () => query('ALTER DATABASE rag_test RESET enable_seqscan'),
      () => query('ALTER DATABASE rag_test RESET enable_bitmapscan'),
      () => query('CREATE INDEX IF NOT EXISTS chunks_user_version_idx ON chunks (user_id, version_id)'),
      () => query('CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks (version_id)'),
      () => query('CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks (document_id)'),
      () =>
        query(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chunks_version_ord_key') THEN
            ALTER TABLE chunks ADD CONSTRAINT chunks_version_ord_key UNIQUE (version_id, ord);
          END IF;
        END $$`),
    ];
    try {
      for (const n of ['chunks_user_version_idx', 'chunks_version_idx', 'chunks_document_idx']) {
        await query(`DROP INDEX IF EXISTS ${n}`);
      }
      await query('ALTER TABLE chunks DROP CONSTRAINT IF EXISTS chunks_version_ord_key');
      await query('ALTER DATABASE rag_test SET enable_seqscan = off');
      await query('ALTER DATABASE rag_test SET enable_bitmapscan = off');
      await pool.end(); // recreate the pool so new connections pick up the settings

      const plan = await query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id AND d.user_id = $1 AND d.current_version_id = c.version_id
         JOIN document_versions v ON v.id = c.version_id WHERE c.user_id = $1 ORDER BY c.embedding <=> $2::vector LIMIT 30`,
        [small.user.id, lit(q)],
      );
      expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('chunks_embedding_idx');

      const { results } = await search(small.user.id, 'unrelated words', { embedder: queryEmbedder });
      expect(results.filter((x) => x.documentName.startsWith('mine'))).toHaveLength(5);
    } finally {
      const errors: unknown[] = [];
      for (const step of restoreSteps) {
        try {
          await step();
        } catch (e) {
          errors.push(e);
        }
      }
      await pool.end();
      if (errors.length > 0) throw new AggregateError(errors, 'failed to restore rag_test');
    }
  });

  it('all-stopword query does not throw', async () => {
    const { agent, user } = await makeUser(app);
    await uploadAndIngest(agent, 'a.txt', 'Some content about things.');
    await expect(search(user.id, 'what is the', deps)).resolves.toMatchObject({ results: expect.any(Array) });
  });
});
