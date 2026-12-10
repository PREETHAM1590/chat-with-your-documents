import { describe, expect, it } from 'vitest';
import { makeFakeEmbedder } from '../fakeEmbedder';

const norm = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

describe('fake embedder', () => {
  it('returns a unit vector for token-less text (never a zero vector)', async () => {
    const [a, b] = await makeFakeEmbedder().embedDocuments(['', '  ... !! ']);
    expect(Math.abs(norm(a!) - 1)).toBeLessThan(1e-9);
    expect(b).toEqual(a);
    expect(Math.abs(norm(await makeFakeEmbedder().embedQuery('?')) - 1)).toBeLessThan(1e-9);
  });
});
