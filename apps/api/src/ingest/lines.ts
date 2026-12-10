/** A positioned run of text from pdfjs. `y` is the baseline, measured down from the top of the page (pt). */
export type PdfTextItem = { str: string; x: number; y: number; width: number; fontSize: number };
export type Cell = { x: number; width: number; text: string };
export type Line = { y: number; fontSize: number; cells: Cell[] };

const isBlank = (s: string): boolean => s.trim() === '';
// Drops soft hyphens (U+00AD) and collapses whitespace.
const clean = (s: string): string => s.replace(/\u00AD/g, '').replace(/\s+/g, ' ').trim();

/**
 * Group items into lines (items whose baselines are within 0.5 x font size
 * share a line), then split each line into cells wherever the horizontal gap
 * between items exceeds 1.5 x the line's average character width.
 */
export function groupLines(items: PdfTextItem[]): Line[] {
  const usable = normalise(items).flatMap(splitPadded);
  const sorted = [...usable].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: { y: number; fontSize: number; items: PdfTextItem[] }[] = [];
  for (const it of sorted) {
    const cur = groups.at(-1);
    if (cur && Math.abs(it.y - cur.y) <= 0.5 * Math.max(cur.fontSize, it.fontSize)) {
      cur.items.push(it);
      cur.fontSize = Math.max(cur.fontSize, it.fontSize);
    } else {
      groups.push({ y: it.y, fontSize: it.fontSize, items: [it] });
    }
  }
  return groups.map(toLine).filter((l): l is Line => l !== null);
}

const validSize = (n: number): boolean => Number.isFinite(n) && n > 0;

/**
 * Repair degenerate items rather than drop their text: a missing font size
 * (degenerate text matrix) takes the median size of the other items, a
 * missing width is estimated as half an em per character. Only items with
 * no usable position are dropped (pdf.ts counts and logs those).
 */
function normalise(items: PdfTextItem[]): PdfTextItem[] {
  const placed = items.filter((i) => i.str.length > 0 && Number.isFinite(i.x) && Number.isFinite(i.y));
  const sizes = placed.filter((i) => validSize(i.fontSize)).map((i) => i.fontSize);
  const fallback = sizes.length ? median(sizes) : 10;
  return placed.map((i) => {
    const fontSize = validSize(i.fontSize) ? i.fontSize : fallback;
    const width = validSize(i.width) ? i.width : i.str.length * 0.5 * fontSize;
    return fontSize === i.fontSize && width === i.width ? i : { ...i, fontSize, width };
  });
}

/**
 * Text laid out with runs of spaces ("EMEA      4,812      5,034", as in
 * fixed-width reports) arrives as one item. Split it where 3+ spaces occur,
 * estimating positions from the item's average character width.
 */
function splitPadded(it: PdfTextItem): PdfTextItem[] {
  if (!/\S\s{3,}\S/.test(it.str)) return [it];
  const charW = it.width / it.str.length;
  return [...it.str.matchAll(/\S+(?:\s{1,2}\S+)*/g)].map((m) => ({
    ...it,
    str: m[0],
    x: it.x + m.index * charW,
    width: m[0].length * charW,
  }));
}

/**
 * Justified text stretches every word gap on a line by the same amount, which
 * can push it past the cell-split threshold. A line with >= 3 word gaps that
 * are all within 1.5x of each other and no wider than 2.5 average characters
 * is prose, never a table row (whose gaps vary with the cell widths).
 */
function isJustified(solid: PdfTextItem[], avgChar: number): boolean {
  const gaps: number[] = [];
  for (let k = 1; k < solid.length; k++) {
    const prev = solid[k - 1]!;
    const gap = solid[k]!.x - (prev.x + prev.width);
    if (gap > 0.5 * avgChar) gaps.push(gap); // ignore kerning splits inside a word
  }
  if (gaps.length < 3) return false;
  const max = Math.max(...gaps);
  return max <= 1.5 * Math.min(...gaps) && max <= 2.5 * avgChar;
}

function toLine(g: { y: number; items: PdfTextItem[] }): Line | null {
  const items = [...g.items].sort((a, b) => a.x - b.x);
  const solid = items.filter((i) => !isBlank(i.str));
  if (solid.length === 0) return null;

  const chars = solid.reduce((n, i) => n + i.str.trim().length, 0);
  const width = solid.reduce((n, i) => n + i.width, 0);
  const avgChar = chars > 0 && width > 0 ? width / chars : solid[0]!.fontSize * 0.5;
  const splitGap = isJustified(solid, avgChar) ? Infinity : 1.5 * avgChar;
  // Font size of the line = that of the item carrying the most text, so a
  // superscript or a drop cap does not change how the line is classified.
  const main = solid.reduce((a, b) => (b.str.trim().length > a.str.trim().length ? b : a));

  const cells: Cell[] = [];
  let cur: { x: number; end: number; text: string } | null = null;
  let pendingSpace = false;
  for (const it of items) {
    if (isBlank(it.str)) {
      // pdfjs puts a space item in every gap, including the whole gap between
      // table cells, so a space item says nothing about cells: measure the gap.
      pendingSpace = true;
      continue;
    }
    const gap = cur ? it.x - cur.end : 0;
    if (!cur || gap > splitGap) {
      if (cur) cells.push({ x: cur.x, width: cur.end - cur.x, text: clean(cur.text) });
      cur = { x: it.x, end: it.x + it.width, text: it.str };
    } else {
      const needsSpace = (pendingSpace || gap > 0.2 * avgChar) && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
      cur.text += (needsSpace ? ' ' : '') + it.str;
      cur.end = Math.max(cur.end, it.x + it.width);
    }
    pendingSpace = /\s$/.test(it.str);
  }
  if (cur) cells.push({ x: cur.x, width: cur.end - cur.x, text: clean(cur.text) });
  const nonEmpty = cells.filter((c) => c.text !== '');
  return nonEmpty.length ? { y: g.y, fontSize: main.fontSize, cells: nonEmpty } : null;
}

export const lineText = (l: Line): string => l.cells.map((c) => c.text).join(' ');
export const lineStart = (l: Line): number => l.cells[0]!.x;
export const lineEnd = (l: Line): number => Math.max(...l.cells.map((c) => c.x + c.width));

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

/**
 * Put a page's items into reading order. A page laid out in prose columns
 * (empty vertical gutters, every column made of long single-cell lines) is
 * read column by column, section by section between full-width lines such
 * as a title. The split is recursive, so three or more columns work. Any
 * other page is read top to bottom. Without this, line grouping would
 * interleave the columns and every row would look like a table row.
 */
export function orderLines(items: PdfTextItem[], pageWidth: number): Line[] {
  return orderRegion(normalise(items), 0, pageWidth).lines;
}

/** Lines of `items` (all within [lo, hi]) in reading order; `prose` = every column found is prose. */
function orderRegion(items: PdfTextItem[], lo: number, hi: number): { lines: Line[]; prose: boolean } {
  const all = groupLines(items);
  const unsplit = { lines: all, prose: looksLikeProseColumn(all) };
  const gutter = findGutter(all, lo, hi);
  if (gutter === null) return unsplit;

  const left = items.filter((i) => i.x + i.width <= gutter.from);
  const right = items.filter((i) => i.x >= gutter.to);
  const sided = new Set([...left, ...right]);
  const spanning = items.filter((i) => !sided.has(i));
  const L = orderRegion(left, lo, gutter.from);
  const R = orderRegion(right, gutter.to, hi);
  if (!L.prose || !R.prose) return unsplit;

  // Full-width lines (a title, a footer) cut the region into sections; each
  // section is read left side then right side. Every line lands in exactly
  // one section, so no text can be dropped here.
  const S = groupLines(spanning);
  const section = (l: Line): number => S.filter((s) => s.y < l.y).length;
  const out: Line[] = [];
  for (let k = 0; k <= S.length; k++) {
    out.push(...L.lines.filter((l) => section(l) === k), ...R.lines.filter((l) => section(l) === k));
    if (k < S.length) out.push(S[k]!);
  }
  return { lines: out, prose: true };
}

/**
 * Widest x-range (>= 10pt) in the middle 30-70% of a region crossed by no
 * cell, or by at most 10% of lines (a title or footer spanning both columns).
 * Cells, not items, so the gaps between words of a line do not look empty.
 */
function findGutter(lines: Line[], regionLo: number, regionHi: number): { from: number; to: number } | null {
  if (lines.length < 6) return null;
  const span = regionHi - regionLo;
  const lo = Math.floor(regionLo + span * 0.3);
  const hi = Math.ceil(regionLo + span * 0.7);
  const cover = new Array<number>(Math.max(0, hi - lo)).fill(0);
  for (const c of lines.flatMap((l) => l.cells)) {
    for (let x = Math.max(lo, Math.floor(c.x)); x < Math.min(hi, Math.ceil(c.x + c.width)); x++) cover[x - lo]! += 1;
  }
  const allowed = Math.max(1, Math.floor(lines.length * 0.1));
  // Candidate gutters are runs of >= 10pt with at most `allowed` crossings.
  // Within each, use only the least-covered core, so a line that just reaches
  // into the gutter's edge stays in its column instead of becoming "spanning".
  let best: { from: number; to: number; min: number } | null = null;
  let start = -1;
  for (let i = 0; i <= cover.length; i++) {
    const open = i < cover.length && cover[i]! <= allowed;
    if (open && start < 0) start = i;
    if (!open && start >= 0) {
      if (i - start >= 10) {
        const run = cover.slice(start, i);
        const min = Math.min(...run);
        let core = { from: 0, to: 0 };
        let s0 = -1;
        for (let k = 0; k <= run.length; k++) {
          const atMin = k < run.length && run[k] === min;
          if (atMin && s0 < 0) s0 = k;
          if (!atMin && s0 >= 0) {
            if (k - s0 > core.to - core.from) core = { from: s0, to: k };
            s0 = -1;
          }
        }
        const width = core.to - core.from;
        const better = !best || min < best.min || (min === best.min && width > best.to - best.from);
        if (width >= 6 && better) best = { from: lo + start + core.from, to: lo + start + core.to, min };
      }
      start = -1;
    }
  }
  return best && { from: best.from, to: best.to };
}

function looksLikeProseColumn(lines: Line[]): boolean {
  if (lines.length < 3) return false;
  const single = lines.filter((l) => l.cells.length === 1).length / lines.length;
  return single >= 0.8 && median(lines.map((l) => lineText(l).length)) >= 25;
}
