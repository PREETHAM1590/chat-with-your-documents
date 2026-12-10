import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as C from '../../scripts/fixture-content';
import { groupLines, type Line, type PdfTextItem } from '../../src/ingest/lines';
import { parsePdf } from '../../src/ingest/pdf';
import { mergeContinuedTables, segmentPage } from '../../src/ingest/tables';
import { IngestError, type Block, type Parsed } from '../../src/ingest/types';

const fixture = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
const tables = (p: Parsed) => p.blocks.filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table');
const blockText = (b: Block): string => (b.kind === 'table' ? [...b.header, ...b.rows.flat()].join(' ') : b.text);
const allText = (p: Parsed): string => p.blocks.map(blockText).join(' ');
const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);

/** Every whitespace-separated word of `source` appears in the parsed text, in order of first appearance. */
function missingWords(p: Parsed, source: string[]): string[] {
  const have = new Set(words(allText(p)));
  return source.flatMap(words).filter((w) => !have.has(w));
}

describe('groupLines', () => {
  const item = (str: string, x: number, y: number, width: number, fontSize = 10): PdfTextItem => ({ str, x, y, width, fontSize });

  it('groups items within half a font size vertically and splits cells on wide gaps', () => {
    const lines = groupLines([
      item('Q1', 300, 100.4, 12),
      item('Region', 72, 100, 33),
      item('next line', 72, 112, 40),
      item('North', 200, 112.3, 25),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.cells.map((c) => c.text)).toEqual(['Region', 'Q1']);
    expect(lines[1]!.cells.map((c) => c.text)).toEqual(['next line', 'North']);
  });

  it('joins close items into one cell, inserting a space only where there is a gap', () => {
    // avg char width = 5; 1.5x = 7.5pt split threshold
    const [line] = groupLines([item('Hel', 72, 100, 15), item('lo', 87, 100, 10), item('world', 100, 100, 25), item('far', 200, 100, 15)]);
    expect(line!.cells.map((c) => c.text)).toEqual(['Hello world', 'far']);
    expect(line!.cells[0]).toMatchObject({ x: 72, width: 53 });
  });

  it('keeps a justified line (evenly stretched word gaps) in one cell', () => {
    // pdfjs emits justified lines as word items with explicit space items between them
    const words = ['harbour', 'wall,', 'where', 'the', 'soft'];
    const items: PdfTextItem[] = [];
    let x = 72;
    for (const w of words) {
      items.push(item(w, x, 100, w.length * 5), item(' ', x + w.length * 5, 100, 8));
      x += w.length * 5 + 8;
    }
    const [line] = groupLines(items);
    expect(line!.cells.map((c) => c.text)).toEqual(['harbour wall, where the soft']);
  });

  it('splits a tight table row even though pdfjs fills each cell gap with a space item', () => {
    const [line] = groupLines([
      item('Pump', 72, 100, 20), item(' ', 92, 100, 12), item('12', 104, 100, 10), item(' ', 114, 100, 30), item('1,240', 144, 100, 25),
    ]);
    expect(line!.cells.map((c) => c.text)).toEqual(['Pump', '12', '1,240']);
  });

  it('splits fixed-width text padded with runs of spaces into cells', () => {
    const [line] = groupLines([item('EMEA      4,812      5,034', 72, 100, 156)]);
    expect(line!.cells.map((c) => c.text)).toEqual(['EMEA', '4,812', '5,034']);
  });
});

describe('segmentPage', () => {
  const line = (y: number, cells: [number, string][], fontSize = 10): Line => ({
    y,
    fontSize,
    cells: cells.map(([x, text]) => ({ x, text, width: text.length * 5 })),
  });

  it('detects a table of 3+ aligned rows, pads short rows by column position and merges extras', () => {
    const blocks = segmentPage(
      [
        line(100, [[72, 'Name'], [200, 'Team'], [300, 'City']]),
        line(114, [[72, 'Ann'], [200, 'Red'], [300, 'Oslo']]),
        line(128, [[72, 'Bo'], [300, 'Rome']]), // missing middle cell
        line(142, [[72, 'Cy'], [200, 'Blue'], [300, 'Lima'], [360, 'Peru']]),
      ],
      4,
      10,
    );
    expect(blocks).toEqual([
      {
        kind: 'table',
        header: ['Name', 'Team', 'City'],
        rows: [['Ann', 'Red', 'Oslo'], ['Bo', '', 'Rome'], ['Cy', 'Blue', 'Lima Peru']],
        page: 4,
        pageEnd: 4,
      },
    ]);
  });

  it('keeps two aligned lines, or rows with long cells, as prose', () => {
    const long = 'x'.repeat(45);
    const blocks = segmentPage(
      [
        line(100, [[72, 'a'], [200, 'b']]),
        line(114, [[72, 'c'], [200, 'd']]),
        line(140, [[72, long], [320, long]]),
        line(154, [[72, long], [320, long]]),
        line(168, [[72, long], [320, long]]),
      ],
      1,
      10,
    );
    expect(blocks.some((b) => b.kind === 'table')).toBe(false);
  });

  it('takes a centred header row that does not align with left/right-aligned data', () => {
    const cell = (x: number, text: string, width: number) => ({ x, text, width });
    const l = (y: number, cells: { x: number; text: string; width: number }[]): Line => ({ y, fontSize: 10, cells });
    const blocks = segmentPage(
      [
        l(100, [cell(110, 'Component', 50), cell(280, 'Description', 55), cell(425, 'Cost', 22)]),
        l(116, [cell(72, 'Pump', 25), cell(220, 'Main pump', 45), cell(458, '1,240.00', 42)]),
        l(132, [cell(72, 'Valve', 25), cell(220, 'Brass', 25), cell(475, '86.50', 25)]),
        l(148, [cell(72, 'Hose', 22), cell(220, 'Reinforced', 50), cell(475, '19.99', 25)]),
      ],
      1,
      10,
    );
    expect(blocks).toEqual([
      expect.objectContaining({ kind: 'table', header: ['Component', 'Description', 'Cost'], rows: [['Pump', 'Main pump', '1,240.00'], ['Valve', 'Brass', '86.50'], ['Hose', 'Reinforced', '19.99']] }),
    ]);
  });

  it('does not turn a short numbered or bulleted list into a table', () => {
    for (const markers of [['1.', '2.', '3.'], ['•', '•', '•'], ['a)', 'b)', 'c)']]) {
      const blocks = segmentPage(markers.map((m, i) => line(100 + 14 * i, [[72, m], [90, ['Apples', 'Pears', 'Plums'][i]!]])), 1, 10);
      expect(blocks.some((b) => b.kind === 'table')).toBe(false);
      expect(blocks.map((b) => (b.kind === 'paragraph' ? b.text : '')).join(' ')).toContain('Pears');
    }
  });

  it('keeps a row whose cell wraps onto a second, tightly spaced line in one row', () => {
    const blocks = segmentPage(
      [
        line(100, [[72, 'Item'], [200, 'Notes']]),
        line(116, [[72, 'Pump'], [200, 'Replace seal before']]),
        line(127, [[200, 'the spring season']]), // wrapped cell: 1.1 x font size below
        line(143, [[72, 'Valve'], [200, 'OK']]),
        line(159, [[72, 'Hose'], [200, 'Check']]),
        line(170, [[72, 'Source: site survey']]), // footnote under the table stays prose
      ],
      1,
      10,
    );
    expect(blocks).toEqual([
      { kind: 'table', header: ['Item', 'Notes'], rows: [['Pump', 'Replace seal before the spring season'], ['Valve', 'OK'], ['Hose', 'Check']], page: 1, pageEnd: 1 },
      { kind: 'paragraph', text: 'Source: site survey', page: 1 },
    ]);
  });

  it('marks large short lines as headings and joins hyphenated line ends', () => {
    const blocks = segmentPage(
      [line(80, [[72, 'Results']], 16), line(110, [[72, 'The experi-']]), line(122, [[72, 'ment worked.']])],
      2,
      10,
    );
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Results', level: 2, page: 2 },
      { kind: 'paragraph', text: 'The experiment worked.', page: 2 },
    ]);
  });
});

describe('mergeContinuedTables', () => {
  const line = (y: number, cells: [number, string][]): Line => ({ y, fontSize: 10, cells: cells.map(([x, text]) => ({ x, text, width: text.length * 5 })) });
  const rows = (ys: number[], first: string): Line[] => ys.map((y, i) => line(y, [[72, `${first}${i}`], [200, `${i}`]]));
  const footer = (n: number): Line => line(760, [[290, `Page ${n}`]]);

  it('merges a continuation whose header is not repeated when the columns line up', () => {
    const p1 = segmentPage([line(100, [[72, 'Name'], [200, 'Score']]), ...rows([114, 128, 142], 'a'), footer(1)], 1, 10);
    const p2 = segmentPage([...rows([80, 94, 108], 'b'), footer(2)], 2, 10);
    const merged = mergeContinuedTables([p1, p2]);
    const t = merged.filter((b) => b.kind === 'table');
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ header: ['Name', 'Score'], page: 1, pageEnd: 2 });
    expect((t[0] as Extract<Block, { kind: 'table' }>).rows.map((r) => r[0])).toEqual(['a0', 'a1', 'a2', 'b0', 'b1', 'b2']);
    expect(merged.filter((b) => b.kind === 'paragraph').map((b) => blockText(b))).toEqual(['Page 1', 'Page 2']);
  });

  it('does not merge when real content separates the tables or the columns differ', () => {
    const p1 = segmentPage([line(100, [[72, 'Name'], [200, 'Score']]), ...rows([114, 128, 142], 'a')], 1, 10);
    const moved = segmentPage([0, 1, 2].map((i) => line(80 + 14 * i, [[72, `x${i}`], [400, `${i}`]])), 2, 10);
    expect(mergeContinuedTables([p1, moved]).filter((b) => b.kind === 'table')).toHaveLength(2);
    const prose = 'A full paragraph of ordinary text that clearly is not a page number or a running header.';
    const p2 = segmentPage([line(80, [[72, prose]]), line(120, [[72, 'Name'], [200, 'Score']]), ...rows([134, 148, 162], 'b')], 2, 10);
    expect(mergeContinuedTables([p1, p2]).filter((b) => b.kind === 'table')).toHaveLength(2);
  });
});

describe('parsePdf: table-report.pdf', async () => {
  const parsed = await parsePdf(fixture('table-report.pdf'));

  it('counts pages and finds the intro sentence on page 1', () => {
    expect(parsed.pageCount).toBe(3);
    expect(parsed.emptyPages).toBe(0);
    const intro = parsed.blocks.find((b) => b.kind === 'paragraph' && b.text.includes(C.INTRO_SENTENCE));
    expect(intro?.page).toBe(1);
  });

  it('finds the title and table heading as headings', () => {
    expect(parsed.blocks).toContainEqual({ kind: 'heading', text: C.INTRO_TITLE, level: 1, page: 1 });
    expect(parsed.blocks).toContainEqual(expect.objectContaining({ kind: 'heading', text: C.TABLE_TITLE, page: 2 }));
  });

  it('returns exactly one table spanning pages 2-3 with all 40 rows', () => {
    const t = tables(parsed);
    expect(t).toHaveLength(1);
    expect(t[0]!.header).toEqual(['Region', 'Q1', 'Q2', 'Q3', 'Q4']);
    expect(t[0]!.page).toBe(2);
    expect(t[0]!.pageEnd).toBe(3);
    expect(t[0]!.rows).toHaveLength(40);
    expect(t[0]!.rows).toEqual(C.TABLE_ROWS);
    expect(t[0]!.rows[0]).toEqual(['EMEA', '4,812', '5,034', '5,377', '5,921']);
  });

  it('keeps the table heading directly before the table', () => {
    const i = parsed.blocks.findIndex((b) => b.kind === 'table');
    expect(parsed.blocks[i - 1]).toMatchObject({ kind: 'heading', text: C.TABLE_TITLE });
  });

  it('drops no text: every word the generator wrote is present', () => {
    const source = [
      C.INTRO_TITLE, ...C.INTRO_PARAGRAPHS, C.TABLE_LEAD_IN, C.TABLE_TITLE,
      C.TABLE_HEADER.join(' '), ...C.TABLE_ROWS.map((r) => r.join(' ')),
      C.CLOSING_TITLE, ...C.CLOSING_PARAGRAPHS, 'Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3',
    ];
    expect(missingWords(parsed, source)).toEqual([]);
  });

  it('keeps prose paragraphs whole and on the right page', () => {
    for (const p of C.INTRO_PARAGRAPHS) {
      expect(parsed.blocks).toContainEqual({ kind: 'paragraph', text: p, page: 1 });
    }
    for (const p of C.CLOSING_PARAGRAPHS) {
      expect(parsed.blocks).toContainEqual({ kind: 'paragraph', text: p, page: 3 });
    }
  });
});

describe('parsePdf: other layouts', () => {
  it('two-column.pdf: no tables, and each column reads in order', async () => {
    const p = await parsePdf(fixture('two-column.pdf'));
    expect(tables(p)).toHaveLength(0);
    const paragraphs = p.blocks.filter((b) => b.kind === 'paragraph').map((b) => blockText(b));
    expect(paragraphs).toEqual([...C.TWO_COLUMN_LEFT, ...C.TWO_COLUMN_RIGHT]);
    expect(p.blocks[0]).toMatchObject({ kind: 'heading', text: C.TWO_COLUMN_TITLE, page: 1 });
  });

  it('blank.pdf: counts empty pages', async () => {
    const p = await parsePdf(fixture('blank.pdf'));
    expect(p.pageCount).toBe(2);
    expect(p.emptyPages).toBe(2);
    expect(p.blocks).toEqual([]);
  });

  it('labels.pdf: a label/value list is not a table and keeps every line', async () => {
    const p = await parsePdf(fixture('labels.pdf'));
    expect(tables(p)).toHaveLength(0);
    expect(missingWords(p, [C.LABELS_TITLE, C.LABELS_INTRO, ...C.LABELS, C.LABELS_OUTRO])).toEqual([]);
    const text = allText(p);
    for (const l of C.LABELS) expect(text).toContain(l);
  });

  it('stamped-scan.pdf: pages with only a short stamp count as empty, but the stamp text is kept', async () => {
    const p = await parsePdf(fixture('stamped-scan.pdf'));
    expect(p.pageCount).toBe(2);
    expect(p.emptyPages).toBe(2);
    expect(allText(p)).toContain('Page 2 of 2');
  });

  it('encrypted.pdf: rejects with a user-safe IngestError', async () => {
    const err = await parsePdf(fixture('encrypted.pdf')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IngestError);
    expect((err as Error).message).toBe('PDF could not be read: it is password-protected');
  });

  it('rejects garbage with a PDF header as IngestError', async () => {
    const buf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('not really a pdf '.repeat(50))]);
    await expect(parsePdf(buf)).rejects.toBeInstanceOf(IngestError);
    await expect(parsePdf(buf)).rejects.toThrow(/^PDF could not be read: /);
  });

  it('rejects an empty buffer as IngestError', async () => {
    await expect(parsePdf(Buffer.alloc(0))).rejects.toBeInstanceOf(IngestError);
  });
});
