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

/** Placeholder for removed text (a marker or the refusal sentence); whitespace is tidied only around it. */
const GAP = '\u0000';

/** The refusal sentence, also with a typographic apostrophe. */
const REFUSAL_BODY = REFUSAL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace("'", "['‘’]");
const REFUSAL_START_RE = new RegExp(`^\\s*${REFUSAL_BODY}`);
const REFUSAL_ANY_RE = new RegExp(REFUSAL_BODY, 'g');

/**
 * Marker-shaped text in any common style: [S1], (S1), [S 1], [Source 1], 【S1】, [S1; S2], [S1-S3],
 * [S1 and S2]. The first item needs an S/Source prefix so plain "[1]" or "(2)" is left alone.
 */
const LOOSE_MARKER_RE =
  /([ \t]*)[[(【]\s*((?:sources?|src|s)\s*\d+(?:\s*(?:[,;&]|and|[-–—]|to)\s*(?:(?:sources?|src|s)\s*)?\d+)*)\s*[\])】]/gi;
const MAX_RANGE = 50;

function parseIds(body: string): number[] {
  const ids: number[] = [];
  for (const item of body.split(/\s*(?:[,;&]|\band\b)\s*/i)) {
    const m = item.match(/^(?:(?:sources?|src|s)\s*)?(\d+)\s*(?:(?:[-–—]|\bto\b)\s*(?:(?:sources?|src|s)\s*)?(\d+))?$/i);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a || b - a > MAX_RANGE) {
      ids.push(a);
      continue;
    }
    for (let k = a; k <= b; k++) ids.push(k);
  }
  return ids;
}

const canon = (ids: number[]) => `[${ids.map((k) => `S${k}`).join(', ')}]`;

function stripMarkers(s: string): string {
  return s.replace(MARKER_GROUP_RE, '').split(GAP).join('');
}

type CitingContext = { prev: string; next: string; lineStart: boolean; afterStop: boolean };

/** The sentences around a marker spanning text[start, end). */
function citingContext(text: string, start: number, end: number): CitingContext {
  const rawBefore = stripMarkers(text.slice(0, start));
  const before = rawBefore.trimEnd();
  const prevParts = before.replace(/[.!?]+$/, '').split(/(?<=[.!?])\s+|\n+/);
  const after = stripMarkers(text.slice(end)).trimStart();
  const next = (after.split(/(?<=[.!?])\s+|\n/)[0] ?? '').replace(/[.!?]+$/, '');
  return {
    prev: prevParts[prevParts.length - 1] ?? '',
    next,
    lineStart: before === '' || /\n[ \t]*$/.test(rawBefore),
    afterStop: /[.!?]$/.test(before),
  };
}

/**
 * The answer sentence a marker supports. Normally the one before it. A marker at the start of a
 * line cites the sentence after it. A marker between two sentences ("A. [S1] B.") cites whichever
 * of the two overlaps the cited chunk more (ties go to the earlier one).
 */
function citingFor(ctx: CitingContext, chunk: string): string {
  if (ctx.lineStart && /[\p{L}\p{N}]/u.test(ctx.next)) return ctx.next;
  if (ctx.afterStop && /[\p{L}\p{N}]/u.test(ctx.next)) {
    return overlap(contentTerms(ctx.next), chunk) > overlap(contentTerms(ctx.prev), chunk) ? ctx.next : ctx.prev;
  }
  return ctx.prev;
}

/** Remove the placeholder; add one space only when it sat between two words on the same line. */
function closeGaps(text: string): string {
  return text.replace(/[ \t]*\u0000+[ \t]*/g, (m: string, off: number, str: string) => {
    const prev = str[off - 1];
    const next = str[off + m.length];
    if (prev === undefined || prev === '\n' || next === undefined || next === '\n') return '';
    return /[.,;:!?)\]]/.test(next) ? '' : ' ';
  });
}

export type ExtractedAnswer = { answer: string; refused: boolean; citations: CitationDTO[] };

/**
 * Validate the model's markers against the sources it was given.
 *
 * 1. If the trimmed answer starts with the refusal sentence (straight or curly apostrophe), the
 *    result is exactly REFUSAL, whatever follows. A refusal sentence later in the answer is removed.
 * 2. Marker-shaped text in any common style is rewritten to `[S1, S2]` form; ids outside S1..Sn
 *    are dropped, and a marker with no valid id is removed entirely.
 * 3. A citation is dropped when its citing sentence shares no content term with the cited chunk.
 * 4. If no valid citation (or no real text) remains, the result is REFUSAL.
 * Whitespace is tidied only where something was removed. One citation per distinct source, ordered
 * by marker number; the snippet is chosen here from the stored chunk, never taken from the model.
 */
export function extractCitations(answer: string, sources: Retrieved[]): ExtractedAnswer {
  const refusal: ExtractedAnswer = { answer: REFUSAL, refused: true, citations: [] };
  if (REFUSAL_START_RE.test(answer)) return refusal;
  const n = sources.length;
  const chunk = (k: number) => sources[k - 1]!.content;

  let text = answer.replace(REFUSAL_ANY_RE, GAP);
  text = text.replace(LOOSE_MARKER_RE, (_m: string, lead: string, body: string) => {
    const ids = [...new Set(parseIds(body))].filter((k) => k >= 1 && k <= n);
    return ids.length === 0 ? GAP : `${lead}${canon(ids)}`;
  });
  text = text.replace(MARKER_GROUP_RE, (group: string, lead: string, offset: number, whole: string) => {
    const ctx = citingContext(whole, offset, offset + group.length);
    const ids = [...group.matchAll(/S(\d+)/g)]
      .map((m) => Number(m[1]))
      .filter((k) => overlap(contentTerms(citingFor(ctx, chunk(k))), chunk(k)) > 0);
    return ids.length === 0 ? GAP : `${lead}${canon(ids)}`;
  });
  text = closeGaps(text).trim();

  const cited = new Map<number, string[]>();
  for (const m of text.matchAll(MARKER_GROUP_RE)) {
    const ctx = citingContext(text, m.index, m.index + m[0].length);
    for (const id of m[0].matchAll(/S(\d+)/g)) {
      const k = Number(id[1]);
      const list = cited.get(k) ?? [];
      list.push(citingFor(ctx, chunk(k)));
      cited.set(k, list);
    }
  }

  const hasText = /[\p{L}\p{N}]/u.test(stripMarkers(text));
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
