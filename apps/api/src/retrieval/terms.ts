const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have how i if in into is it its ' +
    'me my of on or our so than that the their them then there these they this those to was we were what when ' +
    'where which who whom whose why will with would you your about above after again all also any am because ' +
    'before below between both during each few further he her here hers him his just more most no nor not now ' +
    'off once only other out over own same she should some such too under until up very while tell please'
  ).split(/\s+/),
);

// Numbers are not normalised: "4812" and "4,812" are different terms.
// A number keeps inner "." / "," (4,812, 3.5, 1,234.56) and a trailing %; otherwise a run of letters/digits.
const TOKEN_RE = /\d+(?:[.,]\d+)*%?|[\p{L}\p{N}]+/gu;

/** Lowercased tokens of `text` (numbers kept whole). Used for both queries and chunk text so they match. */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(TOKEN_RE) ?? [];
}

/** Query terms that carry meaning: no stopwords, no 1-char tokens, deduped, order preserved. */
export function contentTerms(q: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(q)) {
    if ((t.length < 2 && !/\d/.test(t)) || STOPWORDS.has(t) || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}

/** Fraction (0..1) of `terms` present as whole tokens in `text`. */
export function termCoverage(terms: string[], text: string): number {
  if (terms.length === 0) return 0;
  const have = new Set(tokenize(text));
  return terms.filter((t) => have.has(t)).length / terms.length;
}
