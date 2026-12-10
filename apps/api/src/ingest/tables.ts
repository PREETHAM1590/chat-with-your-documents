import { lineEnd, lineStart, lineText, type Cell, type Line } from './lines';
import { fitRow, type Block } from './types';

type TableBlock = Extract<Block, { kind: 'table' }>;

const ALIGN_TOLERANCE = 4; // pt
const MIN_TABLE_LINES = 3;
const MAX_MEDIAN_CELL_CHARS = 40;
const HEADING_RATIO = 1.2;
const LEVEL1_RATIO = 1.7;
const MAX_HEADING_CHARS = 120;

/** Column geometry of each detected table, used to recognise a continuation without a repeated header. */
const geometry = new WeakMap<TableBlock, Cell[]>();

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

/**
 * Two cells are in the same column when their left edges, right edges or
 * centres are within 4pt. Left edges alone miss right-aligned numbers
 * ("4,812" under "Q1") and centred headers.
 */
function sameColumn(a: Cell, b: Cell): boolean {
  return (
    Math.abs(a.x - b.x) <= ALIGN_TOLERANCE ||
    Math.abs(a.x + a.width - (b.x + b.width)) <= ALIGN_TOLERANCE ||
    Math.abs(a.x + a.width / 2 - (b.x + b.width / 2)) <= ALIGN_TOLERANCE
  );
}

/** At least two cells of `a` line up with distinct cells of `b`. */
function aligned(a: Line, b: Line): boolean {
  const used = new Set<number>();
  let n = 0;
  for (const c of a.cells) {
    const k = b.cells.findIndex((d, i) => !used.has(i) && sameColumn(c, d));
    if (k >= 0) {
      used.add(k);
      n++;
    }
  }
  return n >= 2;
}

const isHeadingLine = (l: Line, body: number): boolean =>
  l.fontSize >= HEADING_RATIO * body && lineText(l).length <= MAX_HEADING_CHARS;

function cellDistance(c: Cell, r: Cell): number {
  return Math.min(
    Math.abs(c.x - r.x),
    Math.abs(c.x + c.width - (r.x + r.width)),
    Math.abs(c.x + c.width / 2 - (r.x + r.width / 2)),
  );
}

/** Lay a line's cells onto `ref`'s columns: by order when counts match, by position when short. */
function mapRow(l: Line, ref: Cell[]): string[] {
  const texts = l.cells.map((c) => c.text);
  if (texts.length >= ref.length) return fitRow(texts, ref.length);
  const out = Array<string>(ref.length).fill('');
  for (const c of l.cells) {
    let best = 0;
    ref.forEach((r, k) => {
      if (cellDistance(c, r) < cellDistance(c, ref[best]!)) best = k;
    });
    out[best] = out[best] ? `${out[best]} ${c.text}` : c.text;
  }
  return out;
}

type Run = { start: number; end: number; wraps: Set<number> };

/** Lines in `[start, end)`; `wraps` holds indices of lines that continue the cell text of the row above. */
function buildTable(lines: Line[], run: Run, page: number): TableBlock {
  const rowLines = lines.slice(run.start, run.end).filter((_, k) => !run.wraps.has(run.start + k));
  const counts = new Map<number, number>();
  for (const l of rowLines) counts.set(l.cells.length, (counts.get(l.cells.length) ?? 0) + 1);
  // Most common cell count (ties go to the wider layout) defines the columns,
  // so a header with an empty top-left cell still lines up with its data.
  const width = [...counts].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0]![0];
  const ref = rowLines.find((l) => l.cells.length === width)!.cells;
  const out: string[][] = [];
  for (let i = run.start; i < run.end; i++) {
    const cells = mapRow(lines[i]!, ref);
    const last = out.at(-1);
    if (run.wraps.has(i) && last) cells.forEach((c, k) => c && (last[k] = last[k] ? `${last[k]} ${c}` : c));
    else out.push(cells);
  }
  const [head, ...body] = out;
  const block: TableBlock = { kind: 'table', header: head!, rows: body, page, pageEnd: page };
  geometry.set(block, ref);
  return block;
}

/**
 * A header row is often centred over columns whose data is left- or
 * right-aligned, so it fails the 4pt alignment test. Accept the line just
 * above a detected table as its header when it is close, has a cell for
 * every column (or all but one, for an empty corner), and each cell's centre
 * falls in a different column's territory (between the midpoints of the gaps
 * to its neighbouring columns).
 */
function isOffsetHeader(h: Line, rows: Line[], body: number): boolean {
  const first = rows[0]!;
  const gap = first.y - h.y;
  const size = Math.max(h.fontSize, first.fontSize);
  const width = first.cells.length;
  if (isHeadingLine(h, body) || gap <= 0 || gap > 4 * size) return false;
  if (h.cells.length < Math.max(2, width - 1) || h.cells.length > width) return false;
  const cols = first.cells.map((_, k) => {
    const inCol = rows.filter((r) => r.cells.length === width).map((r) => r.cells[k]!);
    return { from: Math.min(...inCol.map((c) => c.x)), to: Math.max(...inCol.map((c) => c.x + c.width)) };
  });
  const column = (c: Cell): number => {
    const mid = c.x + c.width / 2;
    return cols.findIndex((col, k) => {
      const lo = k === 0 ? -Infinity : (cols[k - 1]!.to + col.from) / 2;
      const hi = k === cols.length - 1 ? Infinity : (col.to + cols[k + 1]!.from) / 2;
      return mid >= lo && mid < hi;
    });
  };
  const hit = h.cells.map(column);
  return new Set(hit).size === hit.length;
}

/** A first column made only of list markers ("1.", "•", "a)") is a list, not a table. */
const LIST_MARKER = /^(?:[•◦▪▫‣⁃●○■□–—*+·-]|\(?\d{1,3}[.)]|\(?[a-z][.)]|\(?[ivx]{1,5}[.)])$/i;

/**
 * Runs of lines that form tables: >= 3 lines with >= 2 cells, each aligned
 * on >= 2 columns with the row above, median cell length <= 40 chars.
 * A one-line wrap of a cell (single tight line spacing, cells left-aligned
 * with columns of the row above) stays inside the run as part of that row.
 */
function tableRuns(lines: Line[], body: number): Run[] {
  const candidate = (l: Line): boolean => l.cells.length >= 2 && !isHeadingLine(l, body);
  const runs: Run[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!candidate(lines[i]!)) {
      i++;
      continue;
    }
    let j = i + 1;
    let row = lines[i]!;
    const wraps = new Set<number>();
    while (j < lines.length) {
      const prev = lines[j - 1]!;
      const cur = lines[j]!;
      const gap = cur.y - prev.y;
      const size = Math.max(prev.fontSize, cur.fontSize);
      if (candidate(cur) && gap > 0 && gap <= 4 * size && aligned(cur, row)) {
        row = cur;
      } else if (
        !isHeadingLine(cur, body) &&
        gap > 0 &&
        gap <= 1.35 * size &&
        cur.cells.length < row.cells.length &&
        cur.cells.every((c) => row.cells.some((r) => Math.abs(c.x - r.x) <= ALIGN_TOLERANCE))
      ) {
        wraps.add(j);
      } else break;
      j++;
    }
    // A trailing line under the first column is more likely a note ("Source: ...") than a wrap.
    while (wraps.has(j - 1) && lines[j - 1]!.cells.some((c) => Math.abs(c.x - row.cells[0]!.x) <= ALIGN_TOLERANCE)) {
      wraps.delete(j - 1);
      j--;
    }
    const rowLines = lines.slice(i, j).filter((_, k) => !wraps.has(i + k));
    const cells = rowLines.flatMap((l) => l.cells.map((c) => c.text.length));
    const isList = rowLines.every((l) => LIST_MARKER.test(l.cells[0]!.text));
    if (rowLines.length >= MIN_TABLE_LINES && median(cells) <= MAX_MEDIAN_CELL_CHARS && !isList) {
      const prevEnd = runs.at(-1)?.end ?? 0;
      const above = lines[i - 1];
      const start = i - 1 >= prevEnd && above && isOffsetHeader(above, rowLines, body) ? i - 1 : i;
      runs.push({ start, end: j, wraps });
      i = j;
    } else {
      i++;
    }
  }
  return runs;
}

/** Join paragraph lines: undo hyphenation, keep line breaks after short lines (lists, label: value lines). */
function joinLines(lines: Line[], right: number): string {
  const left = Math.min(...lines.map(lineStart));
  const full = right - left;
  let text = lineText(lines[0]!);
  for (let k = 1; k < lines.length; k++) {
    const prev = lines[k - 1]!;
    const next = lineText(lines[k]!);
    const short = lineEnd(prev) - left < 0.7 * full;
    const hyphen = /(\S*)\p{L}-$/u.exec(text);
    if (short) text += `\n${next}`;
    else if (hyphen && /^\p{Ll}/u.test(next)) {
      // "experi-" + "ment" -> "experiment"; a compound ("year-over-") keeps its hyphen.
      text = hyphen[1]!.includes('-') ? text + next : text.slice(0, -1) + next;
    } else text += ` ${next}`;
  }
  return text;
}

/**
 * Turn a page's lines (in reading order) into blocks. Tables: >= 3
 * consecutive lines with >= 2 cells, each aligned with the line above on
 * >= 2 columns, median cell length <= 40 chars; first line is the header.
 * Headings: font >= 1.2 x body and <= 120 chars. Everything else is
 * grouped into paragraphs, split on wider-than-usual vertical gaps.
 */
export function segmentPage(lines: Line[], page: number, bodyFontSize: number): Block[] {
  const runs = tableRuns(lines, bodyFontSize);
  const inTable = new Map<number, Run>();
  for (const r of runs) inTable.set(r.start, r);

  const prose = lines.filter((l, i) => !runs.some((r) => i >= r.start && i < r.end) && !isHeadingLine(l, bodyFontSize));
  const isProse = new Set(prose);
  const proseGaps: number[] = [];
  for (let k = 1; k < lines.length; k++) {
    const a = lines[k - 1]!;
    const b = lines[k]!;
    const gap = b.y - a.y;
    if (isProse.has(a) && isProse.has(b) && gap > 0 && gap <= 3 * a.fontSize) proseGaps.push(gap / a.fontSize);
  }
  const typicalGap = proseGaps.length >= 3 ? median(proseGaps) : 1.2;
  // The right edge of a full line in the same column, to spot short lines.
  const columnRight = (l: Line): number =>
    Math.max(...prose.filter((p) => Math.abs(lineStart(p) - lineStart(l)) <= 12).map(lineEnd), lineEnd(l));

  const blocks: Block[] = [];
  let para: Line[] = [];
  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'paragraph', text: joinLines(para, columnRight(para[0]!)), page });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const run = inTable.get(i);
    if (run) {
      flush();
      blocks.push(buildTable(lines, run, page));
      i = run.end - 1;
      continue;
    }
    const l = lines[i]!;
    if (isHeadingLine(l, bodyFontSize)) {
      flush();
      const prev = blocks.at(-1);
      const prevLine = lines[i - 1];
      // A heading wrapped over two lines stays one heading.
      const wrapped =
        prevLine !== undefined && Math.abs(prevLine.fontSize - l.fontSize) < 0.5 && l.y - prevLine.y > 0 && l.y - prevLine.y <= 2 * l.fontSize;
      if (prev?.kind === 'heading' && wrapped) prev.text += ` ${lineText(l)}`;
      else blocks.push({ kind: 'heading', text: lineText(l), level: l.fontSize >= LEVEL1_RATIO * bodyFontSize ? 1 : 2, page });
      continue;
    }
    const last = para.at(-1);
    if (last) {
      const gap = (l.y - last.y) / Math.max(last.fontSize, l.fontSize);
      const sizeChange = Math.abs(l.fontSize - last.fontSize) > 0.1 * last.fontSize;
      if (gap <= 0 || gap > typicalGap * 1.4 || sizeChange) flush();
    }
    para.push(l);
  }
  flush();
  return blocks;
}

const norm = (cells: string[]): string => cells.map((c) => c.toLowerCase().replace(/\s+/g, ' ').trim()).join('\u0001');

/** Short paragraphs (page numbers, running headers) and "continued" headings may sit between a table and its continuation. */
const isPageFurniture = (b: Block): boolean =>
  (b.kind === 'paragraph' && b.text.length <= 80) || (b.kind === 'heading' && /continued/i.test(b.text));

function sameGeometry(a: TableBlock, b: TableBlock): boolean {
  const ga = geometry.get(a);
  const gb = geometry.get(b);
  return !!ga && !!gb && ga.length === gb.length && ga.every((c, i) => sameColumn(c, gb[i]!));
}

/**
 * Join per-page blocks into one list, merging a table that continues at the
 * top of the next page into the table that ended the previous page. A
 * continuation is recognised by an identical header row, or (when the header
 * is not repeated) by identical column positions, in which case its first
 * line is data and becomes a row.
 */
export function mergeContinuedTables(pages: Block[][]): Block[] {
  const out: Block[] = [];
  let open: TableBlock | null = null;
  for (const blocks of pages) {
    let leading = true;
    let tail: TableBlock | null = null;
    for (const b of blocks) {
      if (b.kind === 'table') {
        let target: TableBlock = b;
        if (leading && open && b.header.length === open.header.length) {
          if (norm(b.header) === norm(open.header)) {
            open.rows.push(...b.rows);
            target = open;
          } else if (sameGeometry(open, b)) {
            open.rows.push(b.header, ...b.rows);
            target = open;
          }
        }
        if (target === b) out.push(b);
        else target.pageEnd = b.page;
        tail = target;
        leading = false;
        continue;
      }
      if (!isPageFurniture(b)) {
        leading = false;
        tail = null;
      }
      out.push(b);
    }
    open = tail;
  }
  return out;
}
