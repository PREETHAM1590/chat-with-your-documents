import { describe, expect, it } from 'vitest';
import { REFUSAL } from '../../src/answer/prompt';
import { extractCitations, pickSnippet } from '../../src/answer/citations';
import type { Retrieved } from '../../src/retrieval/types';

const src = (over: Partial<Retrieved> = {}): Retrieved => ({
  chunkId: 'c1',
  documentId: 'd1',
  versionId: 'v1',
  version: 1,
  documentName: 'handbook.pdf',
  heading: null,
  content: 'Refunds are accepted within 30 days of purchase. Shipping is free over $50.',
  kind: 'text',
  pageStart: 3,
  pageEnd: 4,
  similarity: 0.8,
  termCoverage: 1,
  score: 0.03,
  ...over,
});

const TABLE = [
  '| Plan | Price | Seats |',
  '|---|---|---|',
  '| Basic | $10 | 1 |',
  '| Pro | $25 | 5 |',
  '| Enterprise | $99 | 50 |',
].join('\n');

const two = [
  src(),
  src({
    chunkId: 'c2',
    documentId: 'd2',
    versionId: 'v2',
    version: 2,
    documentName: 'pricing.md',
    content: TABLE,
    kind: 'table',
    pageStart: null,
    pageEnd: null,
  }),
];

/** Snippet is verbatim: either a substring of the chunk, or a prefix (before "…") that is. */
function isVerbatim(snippet: string, chunk: string): boolean {
  const body = snippet.endsWith('…') ? snippet.slice(0, -1) : snippet;
  return body.length > 0 && chunk.includes(body);
}

describe('extractCitations', () => {
  it('keeps valid markers and returns one citation per distinct source', () => {
    const r = extractCitations('Refunds take 30 days [S1]. Pro costs $25 [S2]. Again 30 days [S1].', two);
    expect(r.refused).toBe(false);
    expect(r.answer).toBe('Refunds take 30 days [S1]. Pro costs $25 [S2]. Again 30 days [S1].');
    expect(r.citations.map((c) => c.marker)).toEqual([1, 2]);
    expect(r.citations[0]).toMatchObject({
      marker: 1,
      documentId: 'd1',
      documentName: 'handbook.pdf',
      versionId: 'v1',
      version: 1,
      page: 3,
      superseded: false,
    });
    expect(r.citations[1]).toMatchObject({ marker: 2, documentId: 'd2', version: 2, page: null });
  });

  it('strips [S9] when only 2 sources exist, leaving clean text', () => {
    const r = extractCitations('Refunds take 30 days [S1] [S9]. Made up claim [S9].', two);
    expect(r.answer).toBe('Refunds take 30 days [S1]. Made up claim.');
    expect(r.citations.map((c) => c.marker)).toEqual([1]);
    expect(r.answer).not.toMatch(/\[\s*\]|\s{2}|\s\./);
  });

  it('filters unknown ids inside a group and normalises the group', () => {
    const r = extractCitations('Both say so [S2, S9, s1].', two);
    expect(r.answer).toBe('Both say so [S2, S1].');
    expect(r.citations.map((c) => c.marker)).toEqual([1, 2]);
  });

  it('accepts [S1][S2] and lowercase [s1]', () => {
    const r = extractCitations('Fact one [S1][S2]. Fact two [s1].', two);
    expect(r.answer).toBe('Fact one [S1][S2]. Fact two [S1].');
    expect(r.citations).toHaveLength(2);
  });

  it('answer with no markers becomes the refusal', () => {
    expect(extractCitations('Refunds take 30 days.', two)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
  });

  it('answer whose only markers are unknown becomes the refusal', () => {
    expect(extractCitations('Refunds take 30 days [S3].', two)).toEqual({
      answer: REFUSAL,
      refused: true,
      citations: [],
    });
  });

  it('[S0] is not a valid id', () => {
    expect(extractCitations('Claim [S0].', two).refused).toBe(true);
  });

  it('refusal passes through, with or without surrounding whitespace', () => {
    for (const a of [REFUSAL, `  ${REFUSAL}\n`]) {
      expect(extractCitations(a, two)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
    }
  });

  it('refusal plus uncited text is a refusal', () => {
    expect(extractCitations(`${REFUSAL} But maybe it is 30 days.`, two)).toEqual({
      answer: REFUSAL,
      refused: true,
      citations: [],
    });
  });

  it('refusal plus cited content keeps the cited answer and drops the refusal sentence', () => {
    const r = extractCitations(`${REFUSAL} The handbook says refunds take 30 days [S1].`, two);
    expect(r.refused).toBe(false);
    expect(r.answer).toBe('The handbook says refunds take 30 days [S1].');
    expect(r.citations.map((c) => c.marker)).toEqual([1]);
  });

  it('refusal followed only by a bare marker is still a refusal', () => {
    expect(extractCitations(`${REFUSAL} [S1]`, two)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
  });

  it('every citation snippet is verbatim from its chunk', () => {
    const r = extractCitations('Shipping is free above $50 [S1]. Enterprise costs $99 [S2].', two);
    expect(r.citations[0]!.snippet).toBe('Shipping is free over $50.');
    for (const c of r.citations) {
      const chunk = two[c.marker - 1]!.content;
      for (const line of c.snippet.split('\n')) expect(isVerbatim(line, chunk)).toBe(true);
    }
    expect(r.citations[1]!.snippet).toBe('| Plan | Price | Seats |\n| Enterprise | $99 | 50 |');
  });
});

describe('pickSnippet', () => {
  it('picks the sentence with the most overlap', () => {
    expect(pickSnippet('How long is the refund window?', src().content)).toBe(
      'Refunds are accepted within 30 days of purchase.',
    );
    expect(pickSnippet('free shipping', src().content)).toBe('Shipping is free over $50.');
  });

  it('does not split numbers like 3.5 or 4,812', () => {
    const chunk = 'The rate is 3.5 percent for 4,812 accounts. Other text here.';
    expect(pickSnippet('rate percent', chunk)).toBe('The rate is 3.5 percent for 4,812 accounts.');
  });

  it('falls back to the first sentence when nothing overlaps', () => {
    expect(pickSnippet('zebra', src().content)).toBe('Refunds are accepted within 30 days of purchase.');
  });

  it('table chunk: header row plus best-overlapping row', () => {
    expect(pickSnippet('The Pro plan costs $25', TABLE)).toBe('| Plan | Price | Seats |\n| Pro | $25 | 5 |');
    expect(pickSnippet('nothing matches', TABLE)).toBe('| Plan | Price | Seats |\n| Basic | $10 | 1 |');
  });

  it('trims long sentences to <= 300 chars at a word boundary with an ellipsis', () => {
    const long = 'Alpha ' + 'word '.repeat(100) + 'omega end.';
    const s = pickSnippet('alpha', long);
    expect(s.length).toBeLessThanOrEqual(300);
    expect(s.endsWith('…')).toBe(true);
    expect(s.endsWith(' …')).toBe(false);
    expect(long.startsWith(s.slice(0, -1))).toBe(true);
    expect(long[s.length - 1]).toBe(' '); // cut fell on a word boundary
  });

  it('property: snippet is always verbatim from the chunk and <= 300 chars', () => {
    const chunks = [
      src().content,
      TABLE,
      'No terminal punctuation here at all',
      'Line one without stop\nLine two mentions refunds\n\n  Indented third line.  ',
      'Q: What? A: Yes! Really?! "Quoted sentence." (Parenthetical.) Done',
      'x'.repeat(1000),
      'Word '.repeat(400).trim() + '. Short refund sentence.',
      '# Heading\n\nParagraph about refunds and returns. Another about shipping costs.',
      'Unicode — café naïve résumé. 日本語のテキスト。 Ends.',
    ];
    const queries = ['refunds', 'shipping costs', 'pro price', 'zebra', '', 'what yes', 'café', 'word'];
    for (const chunk of chunks) {
      for (const q of queries) {
        const s = pickSnippet(q, chunk);
        expect(s.length).toBeLessThanOrEqual(300);
        for (const line of s.split('\n')) expect(isVerbatim(line, chunk), `${JSON.stringify(q)} in ${chunk.slice(0, 30)}`).toBe(true);
      }
    }
  });

  it('empty chunk gives empty snippet', () => {
    expect(pickSnippet('anything', '')).toBe('');
  });
});
