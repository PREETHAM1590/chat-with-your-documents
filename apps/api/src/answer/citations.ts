import type { CitationDTO } from '@rag/shared';
import { MARKER_GROUP_RE, REFUSAL } from './prompt';
import { contentTerms, tokenize } from '../retrieval/terms';
import type { Retrieved } from '../retrieval/types';

export const SNIPPET_MAX = 300;

const TERMINATORS = /[.!?。！？]/;
const CLOSERS = /[.!?。！？"'”’)\]]/;
const CJK_TERMINATORS = /[。！？]/;

/**
 * Sentences of `text`, each a trimmed slice of it (so always a verbatim substring).
 * A sentence ends at a newline, or at . ! ? (plus closing quotes/brackets) followed by whitespace
 * or end of text, so "3.5" and "4,812" are not split. CJK full stops end a sentence directly.
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const push = (a: number, b: number) => {
    const s = text.slice(a, b).trim();
    if (s) out.push(s);
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\n') {
      push(start, i);
      start = i + 1;
      continue;
    }
    if (!TERMINATORS.test(ch)) continue;
    let j = i + 1;
    while (j < text.length && CLOSERS.test(text[j]!)) j++;
    if (j >= text.length || /\s/.test(text[j]!) || CJK_TERMINATORS.test(ch)) {
      push(start, j);
      start = j;
      i = j - 1;
    }
  }
  push(start, text.length);
  return out;
}

function overlap(terms: string[], text: string): number {
  if (terms.length === 0) return 0;
  const have = new Set(tokenize(text));
  return terms.filter((t) => have.has(t)).length;
}

/** First candidate with the highest overlap (ties go to the earlier one). */
function best(terms: string[], candidates: string[]): string | undefined {
  let top: string | undefined;
  let topScore = -1;
  for (const c of candidates) {
    const s = overlap(terms, c);
    if (s > topScore) {
      top = c;
      topScore = s;
    }
  }
  return top;
}

/** Cut to <= SNIPPET_MAX chars at a word boundary, marking the cut with "…". */
function trimSnippet(s: string): string {
  if (s.length <= SNIPPET_MAX) return s;
  let cut = s.slice(0, SNIPPET_MAX - 1);
  const ws = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'), cut.lastIndexOf('\t'));
  if (ws > 0) cut = cut.slice(0, ws);
  return `${cut.trimEnd()}…`;
}

function isTable(lines: string[]): boolean {
  return lines.length >= 2 && lines[0]!.trim().startsWith('|') && /^\s*\|?\s*:?-{3,}/.test(lines[1]!);
}

/**
 * The part of `chunkContent` that best supports `citingSentence`, chosen by word overlap.
 * Text chunks: one sentence. Table chunks: header row + "\n" + best row (each line verbatim).
 * Always verbatim from the chunk, apart from a trailing "…" when trimmed to SNIPPET_MAX.
 */
export function pickSnippet(citingSentence: string, chunkContent: string): string {
  const terms = contentTerms(citingSentence);
  const lines = chunkContent.split('\n');
  if (isTable(lines)) {
    const header = lines[0]!.trim();
    const rows = lines
      .slice(2)
      .map((l) => l.trim())
      .filter(Boolean);
    const row = best(terms, rows);
    return trimSnippet(row === undefined ? header : `${header}\n${row}`);
  }
  return trimSnippet(best(terms, splitSentences(chunkContent)) ?? '');
}

/** Text between the previous sentence boundary and position `at` (where a marker starts), markers removed. */
function citingSentence(text: string, at: number): string {
  const before = text.slice(0, at).replace(MARKER_GROUP_RE, '').trimEnd();
  const body = before.replace(/[.!?]+$/, '');
  const parts = body.split(/(?<=[.!?])\s+|\n+/);
  return parts[parts.length - 1] ?? '';
}

export type ExtractedAnswer = { answer: string; refused: boolean; citations: CitationDTO[] };

/**
 * Validate the model's [S#] markers against the sources it was given.
 *
 * - Markers naming ids outside S1..Sn are removed (with their leading space); groups are normalised
 *   to `[S1, S2]` form; `[s1]` is accepted.
 * - The refusal sentence is removed wherever it appears. If what remains has at least one valid
 *   citation and some real text, it is kept as the answer (the model hedged, then answered from the
 *   sources). Otherwise the result is exactly REFUSAL with no citations.
 * - One citation per distinct cited source, ordered by marker number; the snippet is chosen here
 *   from the chunk (never taken from the model), using the sentence(s) that cite it.
 */
export function extractCitations(answer: string, sources: Retrieved[]): ExtractedAnswer {
  const refusal: ExtractedAnswer = { answer: REFUSAL, refused: true, citations: [] };
  const n = sources.length;

  let text = answer.split(REFUSAL).join(' ');
  text = text.replace(MARKER_GROUP_RE, (group: string, lead: string) => {
    const ids: number[] = [];
    for (const m of group.matchAll(/[Ss](\d+)/g)) {
      const k = Number(m[1]);
      if (k >= 1 && k <= n && !ids.includes(k)) ids.push(k);
    }
    return ids.length === 0 ? '' : `${lead}[${ids.map((k) => `S${k}`).join(', ')}]`;
  });
  text = text
    .replace(/(\S)[ \t]{2,}/g, '$1 ')
    .replace(/^[ \t]+(?=\S)/, '')
    .trim();

  const cited = new Map<number, string[]>();
  for (const m of text.matchAll(MARKER_GROUP_RE)) {
    const sentence = citingSentence(text, m.index);
    for (const id of m[0].matchAll(/S(\d+)/g)) {
      const k = Number(id[1]);
      const list = cited.get(k) ?? [];
      list.push(sentence);
      cited.set(k, list);
    }
  }

  const hasText = /[\p{L}\p{N}]/u.test(text.replace(MARKER_GROUP_RE, ''));
  if (cited.size === 0 || !hasText) return refusal;

  const citations: CitationDTO[] = [...cited.keys()]
    .sort((a, b) => a - b)
    .map((k) => {
      const s = sources[k - 1]!;
      return {
        marker: k,
        documentId: s.documentId,
        documentName: s.documentName,
        versionId: s.versionId,
        version: s.version,
        page: s.pageStart ?? s.pageEnd,
        snippet: pickSnippet(cited.get(k)!.join(' '), s.content),
        superseded: false,
      };
    });
  return { answer: text, refused: false, citations };
}
