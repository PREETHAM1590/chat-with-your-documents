import type { Embedder } from '../src/embeddings/index';
import { QUERY_PREFIX } from '../src/embeddings/index';

const DIMS = 384;

/** FNV-1a 32-bit, so a token always lands in the same bucket. */
function bucket(token: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % DIMS;
}

function vectorFor(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  const body = text.startsWith(QUERY_PREFIX) ? text.slice(QUERY_PREFIX.length) : text;
  const tokens = body.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // Token-less text gets a fixed non-zero vector: a zero vector makes pgvector cosine NaN.
  for (const tok of tokens.length > 0 ? tokens : ['<empty>']) v[bucket(tok)]! += 1;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
}

/**
 * Deterministic hashed bag-of-words embedder for tests (no model is loaded).
 * Texts sharing words get high cosine similarity; vectors are 384-d and unit length.
 */
export function makeFakeEmbedder(): Embedder {
  return {
    dims: 384,
    embedDocuments: async (texts) => texts.map(vectorFor),
    embedQuery: async (q) => vectorFor(QUERY_PREFIX + q),
  };
}
