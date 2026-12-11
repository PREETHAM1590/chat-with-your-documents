export type Segment = { kind: 'text'; text: string } | { kind: 'marker'; markers: number[] };

// Same shape the API normalises to: [S1] or [S1, S2].
const MARKER = /\[\s*[Ss](\d+)((?:\s*,\s*[Ss]\d+)*)\s*\]/g;

/** Splits answer text into plain text and citation-marker groups. */
export function splitMarkers(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ kind: 'text', text: text.slice(last, start) });
    const rest = [...(m[2] ?? '').matchAll(/\d+/g)].map((x) => Number(x[0]));
    out.push({ kind: 'marker', markers: [Number(m[1]), ...rest] });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}
