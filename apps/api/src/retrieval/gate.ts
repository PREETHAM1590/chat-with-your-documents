import { contentTerms } from './terms';
import type { Retrieved } from './types';

/** Share of query content terms one chunk must contain to pass without enough vector similarity. */
export const MIN_TERM_COVERAGE = 0.7;

/**
 * Relevance gate: answer only if the best cosine similarity reaches `minSimilarity`, or a single chunk
 * contains >= 70% of the query's content terms (exact numbers/codes that embeddings miss). The coverage path
 * needs >= 2 content terms, or a single term containing a digit, so "what is the policy?" cannot pass on it.
 * `bestSimilarity` should be `search().bestSimilarity` (over all candidates); defaults to the max of `results`.
 */
export function passesGate(results: Retrieved[], query: string, minSimilarity: number, bestSimilarity?: number): boolean {
  if (results.length === 0) return false;
  const best = bestSimilarity ?? Math.max(...results.map((r) => r.similarity));
  if (best >= minSimilarity) return true;
  const terms = contentTerms(query);
  const eligible = terms.length >= 2 || (terms.length === 1 && /\d/.test(terms[0]!));
  return eligible && results.some((r) => r.termCoverage >= MIN_TERM_COVERAGE);
}
