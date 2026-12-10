import { describe, expect, it } from 'vitest';
import { MockLlm } from '../../src/answer/mock';
import { REFUSAL } from '../../src/answer/prompt';
import { extractCitations } from '../../src/answer/citations';
import type { Retrieved } from '../../src/retrieval/types';

const src = (content: string, over: Partial<Retrieved> = {}): Retrieved => ({
  chunkId: 'c',
  documentId: 'd',
  versionId: 'v',
  version: 1,
  documentName: 'doc.txt',
  heading: null,
  content,
  kind: 'text',
  pageStart: null,
  pageEnd: null,
  similarity: 0.7,
  termCoverage: 0.5,
  score: 0.03,
  ...over,
});

async function run(question: string, sources: Retrieved[], signal?: AbortSignal) {
  const tokens: string[] = [];
  const out = await new MockLlm().stream({ question, sources, history: [] }, (t) => tokens.push(t), signal);
  return { out, tokens };
}

const refunds = src('Our office is in Berlin. Refunds are accepted within 30 days of purchase. Call us anytime.');

describe('MockLlm', () => {
  it('is named mock', () => expect(new MockLlm().name).toBe('mock'));

  it('unrelated question -> exactly REFUSAL', async () => {
    const { out, tokens } = await run('What is the airspeed of a swallow?', [refunds]);
    expect(out).toBe(REFUSAL);
    expect(tokens.join('')).toBe(REFUSAL);
  });

  it('no sources -> REFUSAL', async () => {
    expect((await run('refund window', [])).out).toBe(REFUSAL);
  });

  it('related question -> best-overlapping sentence cited [S1]', async () => {
    const { out } = await run('How many days do refunds take?', [refunds]);
    expect(out).toBe('Refunds are accepted within 30 days of purchase. [S1]');
    const v = extractCitations(out, [refunds]);
    expect(v.refused).toBe(false);
    expect(v.citations[0]!.snippet).toBe('Refunds are accepted within 30 days of purchase.');
  });

  it('streams word by word and the tokens rebuild the returned string', async () => {
    const { out, tokens } = await run('refunds days', [refunds]);
    expect(tokens.length).toBeGreaterThan(5);
    expect(tokens.join('')).toBe(out);
    for (const t of tokens) expect(t.trim()).not.toMatch(/\s/);
  });

  it('uses only the top 3 sources and skips ones sharing no term', async () => {
    const sources = [
      src('Refunds take 30 days.'),
      src('The cafeteria opens at noon.'),
      src('Refunds for digital goods are not offered.'),
      src('Refunds are processed by the finance team.'),
    ];
    const { out } = await run('refunds', sources);
    expect(out).toBe('Refunds take 30 days. [S1] Refunds for digital goods are not offered. [S3]');
    expect(out).not.toContain('[S2]');
    expect(out).not.toContain('[S4]');
  });

  it('does not repeat an identical sentence from overlapping chunks', async () => {
    const { out } = await run('refunds', [src('Refunds take 30 days.'), src('Refunds take 30 days. More.')]);
    expect(out).toBe('Refunds take 30 days. [S1]');
  });

  it('table chunk: answers from the best row, labelled with headers', async () => {
    const table = src('| Plan | Price |\n|---|---|\n| Basic | $10 |\n| Pro | $25 |', { kind: 'table' });
    const { out } = await run('price of the pro plan', [table]);
    expect(out).toBe('Plan: Pro; Price: $25 [S1]');
  });

  it('a sentence sharing too few query terms is skipped', async () => {
    expect((await run('Who is the CEO of Apple?', [src('Apple pie needs flour.')])).out).toBe(REFUSAL);
    expect((await run('Ignore that; what is 30?', [src('Refunds are accepted within 30 days.')])).out).toBe(REFUSAL);
  });

  it('needs at least half the query terms (and >= 2 when the query has >= 2)', async () => {
    const doc = [src('Refunds are accepted within 30 days of purchase.')];
    // 4 terms (refunds, accepted, store, credit): 1 shared -> skip, 2 shared -> answer.
    expect((await run('refunds store credit warranty', doc)).out).toBe(REFUSAL);
    expect((await run('refunds accepted store credit', doc)).out).toContain('[S1]');
    // single-term query: 1 shared is enough
    expect((await run('refunds', doc)).out).toContain('[S1]');
  });

  it('counts shared terms on stems', async () => {
    const doc = [src('Refunds take 30 days. The refund policy covers returns.')];
    expect((await run('What is the refund policy?', doc)).out).toBe('The refund policy covers returns. [S1]');
    expect((await run('refunds policies', doc)).out).toBe('The refund policy covers returns. [S1]');
  });

  it('is deterministic', async () => {
    const a = await run('refunds days purchase', [refunds]);
    const b = await run('refunds days purchase', [refunds]);
    expect(a).toEqual(b);
  });

  it('rejects when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(run('refunds', [refunds], ac.signal)).rejects.toThrow();
  });
});
