import { describe, expect, it } from 'vitest';
import { passesGate } from '../../src/retrieval/gate';
import { contentTerms, termCoverage } from '../../src/retrieval/terms';
import type { Retrieved } from '../../src/retrieval/types';

const best = (rs: Retrieved[]) => Math.max(0, ...rs.map((x) => x.similarity));
const gate = (rs: Retrieved[], q: string, min: number) => passesGate(rs, q, min, best(rs));
const r = (similarity: number, termCoverage: number): Retrieved => ({
  chunkId: 'c',
  documentId: 'd',
  versionId: 'v',
  version: 1,
  documentName: 'doc.txt',
  heading: null,
  content: 'x',
  kind: 'text',
  pageStart: null,
  pageEnd: null,
  similarity,
  termCoverage,
  score: 0.01,
});

describe('passesGate', () => {
  const q = 'refund window days policy';
  it('empty results -> false', () => expect(gate([], q, 0.5)).toBe(false));
  it('best similarity 0.62 >= 0.5 -> true', () => expect(gate([r(0.2, 0), r(0.62, 0.1)], q, 0.5)).toBe(true));
  it('similarity exactly at threshold passes', () => expect(gate([r(0.5, 0)], q, 0.5)).toBe(true));
  it('low similarity but one chunk covers 3/4 terms -> true', () =>
    expect(gate([r(0.3, 0.25), r(0.3, 0.75)], q, 0.5)).toBe(true));
  it('low similarity and coverage 0.5 -> false', () => expect(gate([r(0.3, 0.5)], q, 0.5)).toBe(false));
  it('coverage is not summed across chunks', () => expect(gate([r(0.3, 0.5), r(0.3, 0.5)], q, 0.5)).toBe(false));
  it('single generic term with coverage 1 and low similarity -> false', () =>
    expect(gate([r(0.3, 1)], 'what is the policy?', 0.5)).toBe(false));
  it('single numeric/code term with coverage 1 -> true', () => {
    expect(gate([r(0.3, 1)], '4,812', 0.5)).toBe(true);
    expect(gate([r(0.3, 1)], 'INV2291', 0.5)).toBe(true);
  });
  it('explicit bestSimilarity (over all candidates) is used when given', () =>
    expect(passesGate([r(0.2, 0)], q, 0.5, 0.7)).toBe(true));
  it('query with no content terms cannot pass on coverage', () => expect(gate([r(0.3, 1)], 'what is the', 0.5)).toBe(false));
});

describe('contentTerms', () => {
  it('lowercases, drops stopwords and 1-char tokens, dedupes', () => {
    expect(contentTerms('What is the Refund window? Refund a')).toEqual(['refund', 'window']);
  });
  it('keeps numbers with , and . and %', () => {
    expect(contentTerms('EMEA revenue 4,812 and 3.5% growth.')).toEqual(['emea', 'revenue', '4,812', '3.5%', 'growth']);
  });
  it('keeps one-character numeric tokens', () => expect(contentTerms('tier 5 pricing')).toEqual(['tier', '5', 'pricing']));
  it('empty for all-stopword query', () => expect(contentTerms('what is the')).toEqual([]));
});

describe('termCoverage', () => {
  it('token match, not substring', () => {
    expect(termCoverage(['tok5'], 'the tok50 value')).toBe(0);
    expect(termCoverage(['tok5'], 'the TOK5 value')).toBe(1);
  });
  it('fraction of terms present', () => expect(termCoverage(['a1', 'b2', 'c3', 'd4'], 'a1 b2 c3')).toBe(0.75));
  it('matches numbers', () => expect(termCoverage(['4,812'], 'EMEA | 4,812 | 3.5%')).toBe(1));
  it('no terms -> 0', () => expect(termCoverage([], 'anything')).toBe(0));
});
