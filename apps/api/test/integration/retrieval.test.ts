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

  it('vector side still returns all of a small user chunks when another user has thousands of similar chunks', async () => {
    const small = await makeUser(app);
    const big = await makeUser(app);
    const emb = makeFakeEmbedder();
    for (let i = 0; i < 5; i++) await uploadAndIngest(small.agent, `mine${i}.txt`, `quasar nebula pulsar mine${i}x`);
    // Bulk-insert 300 near-identical chunks for the other user, cloned from one ingested chunk.
    await uploadAndIngest(big.agent, 'big.txt', 'quasar nebula pulsar bigseed');
    await query(
      `INSERT INTO chunks (user_id, document_id, version_id, ord, kind, heading, content, page_start, page_end, embedding)
       SELECT c.user_id, c.document_id, c.version_id, 1000 + g, c.kind, c.heading, c.content, c.page_start, c.page_end, c.embedding
       FROM chunks c, generate_series(1, 5000) g WHERE c.user_id = $1`,
      [big.user.id],
    );
    await query('ANALYZE chunks');
    const { results, bestSimilarity } = await search(small.user.id, 'quasar nebula pulsar', { embedder: emb });
    expect(results.filter((x) => x.documentName.startsWith('mine'))).toHaveLength(5);
    expect(bestSimilarity).toBeGreaterThan(0.5);
  });

  it('all-stopword query does not throw', async () => {
    const { agent, user } = await makeUser(app);
    await uploadAndIngest(agent, 'a.txt', 'Some content about things.');
    await expect(search(user.id, 'what is the', deps)).resolves.toMatchObject({ results: expect.any(Array) });
  });
});
