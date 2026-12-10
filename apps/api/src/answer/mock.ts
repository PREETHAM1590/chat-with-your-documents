import type { LlmClient, PromptInput } from './llm';
import { REFUSAL } from './prompt';
import { splitSentences } from './citations';
import { contentTerms, tokenize } from '../retrieval/terms';
import type { Retrieved } from '../retrieval/types';

const TOP_SOURCES = 3;

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/** Candidate statements of a chunk: sentences, or for tables "Header: value; …" per row. */
function candidates(r: Retrieved): string[] {
  const lines = r.content.split('\n');
  if (r.kind === 'table' && lines.length >= 2) {
    const header = cells(lines[0]!);
    return lines
      .slice(2)
      .filter((l) => l.trim())
      .map((l) =>
        cells(l)
          .map((v, i) => (header[i] ? `${header[i]}: ${v}` : v))
          .join('; '),
      );
  }
  return splitSentences(r.content);
}

/**
 * Query terms a statement must share to be used: at least half of them, and at least 2 when the
 * query has 2 or more (one shared word such as "Apple" in "Who is the CEO of Apple?" is not enough).
 */
export function minSharedTerms(termCount: number): number {
  return termCount <= 1 ? termCount : Math.max(2, Math.ceil(termCount / 2));
}

/** Highest query-term overlap, if it reaches minSharedTerms. Ties go to the earlier one. */
function bestStatement(terms: string[], r: Retrieved): string | null {
  if (terms.length === 0) return null;
  let top: string | null = null;
  let topScore = minSharedTerms(terms.length) - 1;
  for (const c of candidates(r)) {
    const have = new Set(tokenize(c));
    const score = terms.filter((t) => have.has(t)).length;
    if (score > topScore) {
      top = c;
      topScore = score;
    }
  }
  return top;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('aborted');
}

/**
 * Extractive stand-in for the model (demo mode, no API key). Deterministic: for each of the top 3
 * sources, the statement sharing the most query content terms (at least minSharedTerms), cited as
 * ` [S#]`. None qualifies → REFUSAL. Tokens are emitted word by word with no delay.
 */
export class MockLlm implements LlmClient {
  readonly name = 'mock' as const;

  async stream(input: PromptInput, onToken: (t: string) => void, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw abortError(signal);
    const terms = contentTerms(input.question);
    const parts: string[] = [];
    const seen = new Set<string>();
    input.sources.slice(0, TOP_SOURCES).forEach((r, i) => {
      const s = bestStatement(terms, r);
      if (s === null || seen.has(s)) return;
      seen.add(s);
      parts.push(`${s} [S${i + 1}]`);
    });
    const answer = parts.length === 0 ? REFUSAL : parts.join(' ');

    for (const token of answer.match(/\S+\s*/g) ?? []) {
      if (signal?.aborted) throw abortError(signal);
      onToken(token);
    }
    return answer;
  }
}
