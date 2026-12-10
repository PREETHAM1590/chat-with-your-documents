import { describe, expect, it } from 'vitest';
import '../helpers'; // sets the env that config needs (no DB is touched)
import { getLocalEmbedder } from '../../src/embeddings/local';

// Loads the real local model (the unit under test). First run downloads it to the HF cache.
const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe.skipIf(process.env.SKIP_MODEL_TESTS === '1')('local bge-small embedder', () => {
  it('is a singleton with 384 dims', () => {
    expect(getLocalEmbedder()).toBe(getLocalEmbedder());
    expect(getLocalEmbedder().dims).toBe(384);
  });

  it('returns 384-d unit-length vectors for documents and queries', async () => {
    const e = getLocalEmbedder();
    const docs = await e.embedDocuments(['The cat sat on the mat.', 'Quarterly revenue grew 12%.']);
    expect(docs).toHaveLength(2);
    for (const v of docs) {
      expect(v).toHaveLength(384);
      expect(Math.abs(norm(v) - 1)).toBeLessThan(1e-3);
    }
    const q = await e.embedQuery('what is the refund policy?');
    expect(q).toHaveLength(384);
    expect(Math.abs(norm(q) - 1)).toBeLessThan(1e-3);
  }, 300_000);

  it('ranks a refund sentence above a cooking sentence for a refund query', async () => {
    const e = getLocalEmbedder();
    const [refund, cooking] = await e.embedDocuments([
      'Customers may return items within 30 days for a full refund.',
      'Simmer the onions in butter until golden, then add the garlic.',
    ]);
    const q = await e.embedQuery('refund policy');
    expect(cos(q, refund!)).toBeGreaterThan(cos(q, cooking!));
  }, 300_000);

  it('handles more than one batch (32) and an empty input', async () => {
    const e = getLocalEmbedder();
    expect(await e.embedDocuments([])).toEqual([]);
    const texts = Array.from({ length: 40 }, (_, i) => `sentence number ${i}`);
    const out = await e.embedDocuments(texts);
    expect(out).toHaveLength(40);
    expect(out[39]).toHaveLength(384);
  }, 300_000);
});
