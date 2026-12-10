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
    const r = extractCitations('Pro plan refunds [S2, S9, s1].', two);
    expect(r.answer).toBe('Pro plan refunds [S2, S1].');
    expect(r.citations.map((c) => c.marker)).toEqual([1, 2]);
  });

  it('accepts [S1][S2] and lowercase [s1]', () => {
    const r = extractCitations('Pro refunds take 30 days [S1][S2]. Shipping is free [s1].', two);
    expect(r.answer).toBe('Pro refunds take 30 days [S1][S2]. Shipping is free [S1].');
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

  it('answer that STARTS with the refusal is a refusal, even if cited content follows', () => {
    expect(extractCitations(`${REFUSAL} The handbook says refunds take 30 days [S1].`, two)).toEqual({
      answer: REFUSAL,
      refused: true,
      citations: [],
    });
  });

  it('curly apostrophe refusal is recognised (start and mid-answer)', () => {
    const curly = REFUSAL.replace("'", '\u2019');
    expect(extractCitations(`${curly} Maybe 30 days [S1].`, two)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
    const r = extractCitations(`Refunds take 30 days [S1]. ${curly}`, two);
    expect(r).toMatchObject({ answer: 'Refunds take 30 days [S1].', refused: false });
  });

  it('refusal sentence later in a cited answer is stripped, answer kept', () => {
    const r = extractCitations(`The handbook says refunds take 30 days [S1]. ${REFUSAL}`, two);
    expect(r.refused).toBe(false);
    expect(r.answer).toBe('The handbook says refunds take 30 days [S1].');
    expect(r.citations.map((c) => c.marker)).toEqual([1]);
  });

  it('drops a marker whose citing sentence shares no content term with the cited chunk', () => {
    const ceo = [src(), src({ chunkId: 'c2', content: 'The CEO is Alice.' })];
    expect(extractCitations('The moon is cheese [S2].', ceo)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
    const r = extractCitations('Refunds take 30 days [S1]. The moon is cheese [S2].', ceo);
    expect(r.answer).toBe('Refunds take 30 days [S1]. The moon is cheese.');
    expect(r.citations.map((c) => c.marker)).toEqual([1]);
  });

  it('overlap tolerates plural/singular paraphrase (light stemming)', () => {
    const doc = [src({ content: 'Refunds are accepted within 30 days of purchase.' })];
    const r = extractCitations('Refund requests are honored [S1].', doc);
    expect(r.refused).toBe(false);
    expect(r.citations[0]!.snippet).toBe('Refunds are accepted within 30 days of purchase.');
    const vac = [src({ content: 'Vacation is 25 days.' })];
    expect(extractCitations('Refund requests [S1].', vac)).toEqual({ answer: REFUSAL, refused: true, citations: [] });
  });

  it('snippet scoring uses stems', () => {
    expect(pickSnippet('which policy applies', 'Shipping is free. All policies apply to members.')).toBe(
      'All policies apply to members.',
    );
  });

  it('overlap is checked against the whole chunk, not one sentence', () => {
    // "shipping" is only in the chunk's second sentence; still a valid citation.
    expect(extractCitations('Shipping costs nothing [S1].', two).refused).toBe(false);
  });

  it('normalises non-canonical markers', () => {
    const three = [src(), src({ chunkId: 'c2', content: 'Refunds need a receipt.' }), src({ chunkId: 'c3', content: 'Refunds go to the card.' })];
    const cases: [string, string][] = [
      ['Refunds apply [S1-S3].', 'Refunds apply [S1, S2, S3].'],
      ['Refunds apply [S1–S2].', 'Refunds apply [S1, S2].'],
      ['Refunds apply [S1; S2].', 'Refunds apply [S1, S2].'],
      ['Refunds apply (S1).', 'Refunds apply [S1].'],
      ['Refunds apply (S1, S3).', 'Refunds apply [S1, S3].'],
      ['Refunds apply [S 1].', 'Refunds apply [S1].'],
      ['Refunds apply [Source 2].', 'Refunds apply [S2].'],
      ['Refunds apply [source 1, source 3].', 'Refunds apply [S1, S3].'],
      ['Refunds apply 【S1】.', 'Refunds apply [S1].'],
    ];
    for (const [a, want] of cases) expect(extractCitations(a, three).answer, a).toBe(want);
  });

  it('unknown ids in any marker shape disappear', () => {
    const r = extractCitations('Refunds take 30 days [S1]. The moon is made of cheese (S7). Also [Source 9] and 【S8】.', two);
    expect(r.answer).toBe('Refunds take 30 days [S1]. The moon is made of cheese. Also and.');
    expect(r.answer).not.toMatch(/S7|S8|S9|Source/);
  });

  it('a leading marker cites the sentence that follows it', () => {
    const doc = [src({ content: 'Our office is in Berlin. Refunds are accepted within 30 days. Call us anytime.' })];
    const r = extractCitations('[S1] Refunds take 30 days.', doc);
    expect(r.refused).toBe(false);
    expect(r.citations[0]!.snippet).toBe('Refunds are accepted within 30 days.');
    const r2 = extractCitations('The office is in Berlin.\n[S1] Refunds take 30 days.', doc);
    expect(r2.citations[0]!.snippet).toBe('Refunds are accepted within 30 days.');
  });

  it('a marker after the full stop still cites the preceding sentence', () => {
    const doc = [src({ content: 'Our office is in Berlin. Refunds are accepted within 30 days. Call us anytime.' })];
    const r = extractCitations('Refunds take 30 days. [S1] The office is elsewhere.', doc);
    expect(r.citations[0]!.snippet).toBe('Refunds are accepted within 30 days.');
  });

  it('only tidies whitespace where a marker was removed', () => {
    const table = '| Plan  | Price |\n|-------|-------|\n| Pro   | $25   |\n\nThe Pro plan costs $25  per month [S2].';
    expect(extractCitations(table, two).answer).toBe(table);
    const code = 'Refunds take 30 days [S1].\n\n```\nx  =  1   [S9]\n```';
    expect(extractCitations(code, two).answer).toBe('Refunds take 30 days [S1].\n\n```\nx  =  1\n```');
    expect(extractCitations('[S9] Refunds take 30 days [S1].', two).answer).toBe('Refunds take 30 days [S1].');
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
