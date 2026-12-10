import { contentTerms } from './terms';
import type { Retrieved } from './types';

/** Share of query content terms one chunk must contain to pass without enough vector similarity. */
export const MIN_TERM_COVERAGE = 0.7;

/**
 * Relevance gate: answer only if the best cosine similarity reaches `minSimilarity`, or a single chunk
 * contains >= 70% of the query's content terms (exact numbers/codes that embeddings miss).
 */
export function passesGate(results: Retrieved[], query: string, minSimilarity: number): boolean {
  if (results.length === 0) return false;
  if (results.some((r) => r.similarity >= minSimilarity)) return true;
  if (contentTerms(query).length === 0) return false;
  return results.some((r) => r.termCoverage >= MIN_TERM_COVERAGE);
}
