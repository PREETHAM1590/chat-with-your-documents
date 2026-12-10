import { tokenize } from '../retrieval/terms';

/**
 * Very light plural stemmer for overlap comparisons in the answer layer only (citation checks,
 * snippet scoring, the mock). Retrieval's `contentTerms` / coverage gate stay exact.
 * A trailing "e" is dropped too, so "-ses" plurals match their singular ("expenses"/"expense").
 * If stemming would leave fewer than 3 chars, the word is returned unchanged.
 */
export function stem(word: string): string {
  const w = word.toLowerCase().replace(/['’]s$/, '');
  let s = w;
  if (w.endsWith('ies')) s = `${w.slice(0, -3)}y`;
  else if (w.endsWith('sses')) s = w.slice(0, -2);
  else if (/(?:s|x|z|ch|sh)es$/.test(w)) s = w.length - 2 < 3 ? w.slice(0, -1) : w.slice(0, -2); // "uses" -> "use"
  else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) s = w.slice(0, -1);
  // "purchases" -> "purchase" and "purchase" must compare equal: drop one trailing "e" on both sides.
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s.length < 3 ? w : s;
}

/** Stems of every token in `text`. */
export function stemSet(text: string): Set<string> {
  return new Set(tokenize(text).map(stem));
}

/** How many of `terms` (already content terms) appear in `text`, compared on stems. */
export function stemOverlap(terms: string[], text: string): number {
  if (terms.length === 0) return 0;
  const have = stemSet(text);
  return stemTerms(terms).filter((t) => have.has(t)).length;
}

/** Distinct stems of `terms` ("refund", "refunds" count once). */
export function stemTerms(terms: string[]): string[] {
  return [...new Set(terms.map(stem))];
}
