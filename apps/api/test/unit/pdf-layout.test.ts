// Regression tests for layouts found in review, built from synthetic pdfjs-like items.
import { describe, expect, it } from 'vitest';
import { groupLines, orderLines, type Line, type PdfTextItem } from '../../src/ingest/lines';
import { convertItems, readPageItems } from '../../src/ingest/pdf';
import { bodyFontSizeOf, segmentPage } from '../../src/ingest/tables';
import type { Block } from '../../src/ingest/types';

const item = (str: string, x: number, y: number, fs = 10): PdfTextItem => ({ str, x, y, width: (str.length * 5 * fs) / 10, fontSize: fs });
const parse = (items: PdfTextItem[], body = 10): Block[] => segmentPage(orderLines(items, 612), 1, body);
const tables = (bs: Block[]) => bs.filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table');
const text = (bs: Block[]): string => bs.map((b) => (b.kind === 'table' ? [...b.header, ...b.rows.flat()].join(' ') : b.text)).join(' ');
const solidChars = (s: string): number => s.replace(/\s/g, '').length;

/** Grid of cells: rows of [x, text] placed at y = top + k * pitch. */
function grid(rows: (string | null)[][], xs: number[], top: number, pitch: number, fs = 10): PdfTextItem[] {
  return rows.flatMap((r, k) => r.flatMap((c, j) => (c ? [item(c, xs[j]!, top + k * pitch, fs)] : [])));
}

describe('multi-column prose', () => {
  const L = (c: number, r: number): string => `c${c}r${r} ` + 'lorem ipsum dolor sit amet'.slice(0, 22 + ((r * 7 + c) % 5));

  it('reads three prose columns in order and makes no table', () => {
    const items: PdfTextItem[] = [];
    for (let r = 0; r < 15; r++) for (let c = 0; c < 3; c++) items.push(item(L(c, r), 54 + c * 174, 100 + r * 12));
    const blocks = parse(items);
    expect(tables(blocks)).toHaveLength(0);
    const order = [...text(blocks).matchAll(/c(\d)r(\d+)/g)].map((m) => `${m[1]}:${m[2]}`);
    const expected = [0, 1, 2].flatMap((c) => Array.from({ length: 15 }, (_, r) => `${c}:${r}`));
    expect(order).toEqual(expected);
  });

  it('still finds the gutter when both a centred title and a centred page footer cross it (short two-column page)', () => {
    const items: PdfTextItem[] = [item('Facilities Newsletter title', 200, 60, 20), item('Northstar Facilities - Page 1 of 2', 240, 700, 8)];
    const left = ['Office move. The team will move on 14', 'October to the new building at 12', 'Harbour Street. Boxes arrive on 7', 'October, labelled with your name and', 'the number of your new floor, 3 or 4.'];
    const right = ['Cafeteria. Open from 8:00 to 15:30 on', 'weekdays, with hot lunch served from', '11:30 to 13:30. Coffee and snacks are', 'available until it closes. Parking has', '120 spaces, allocated by lottery in 2026.'];
    for (let r = 0; r < 5; r++) {
      items.push(item(left[r]!, 72, 100 + r * 12), item(right[r]!, 318, 100 + r * 12));
    }
    const blocks = parse(items);
    expect(tables(blocks)).toHaveLength(0);
    const t = text(blocks);
    expect(t.indexOf('Boxes arrive')).toBeLessThan(t.indexOf('Cafeteria.'));
  });

  it('rejects a "table" whose cells read like prose even when no gutter is found', () => {
    const prose = ['the river rose slowly over the', 'banks while the village slept on', 'and nobody noticed the water until'];
    const lines: Line[] = [0, 1, 2, 3].map((r) => ({
      y: 100 + r * 12,
      fontSize: 10,
      cells: prose.map((p, c) => ({ x: 54 + c * 180, width: 170, text: p })),
    }));
    expect(tables(segmentPage(lines, 1, 10))).toHaveLength(0);
  });
});

describe('table rows that are not wraps', () => {
  it('keeps a section-label row as its own row', () => {
    const rows = [['Country', 'Q1', 'Q2'], ['France', '1,200', '1,300'], ['Germany', '2,100', '2,200'], ['Asia', null, null], ['Japan', '3,100', '3,200'], ['Korea', '4,100', '4,200']];
    const [t] = tables(parse(grid(rows, [72, 250, 350], 100, 12)));
    expect(t!.rows).toEqual([['France', '1,200', '1,300'], ['Germany', '2,100', '2,200'], ['Asia', '', ''], ['Japan', '3,100', '3,200'], ['Korea', '4,100', '4,200']]);
  });

  it('keeps a sparse numeric row as its own row', () => {
    const rows = [['Item', 'Jan', 'Feb', 'Mar'], ['Pumps', '1,200', '1,300', '1,400'], [null, null, '2,000', null], ['Valves', '3,100', '3,200', '3,300'], ['Hoses', '4,100', '4,200', '4,300']];
    const [t] = tables(parse(grid(rows, [72, 172, 272, 372], 100, 12)));
    expect(t!.rows).toEqual([['Pumps', '1,200', '1,300', '1,400'], ['', '', '2,000', ''], ['Valves', '3,100', '3,200', '3,300'], ['Hoses', '4,100', '4,200', '4,300']]);
  });

  it('only treats a line as a wrap when it is clearly tighter than the row pitch', () => {
    // every line 12pt apart: "seal kit" is a row of its own, not a wrap of "Pump"
    const rows = [['Item', 'Notes', 'Qty'], ['Pump', 'Replace', '2'], [null, 'seal kit', null], ['Valve', 'OK', '1'], ['Hose', 'Check', '4']];
    const [t] = tables(parse(grid(rows, [72, 200, 400], 100, 12)));
    expect(t!.rows).toContainEqual(['', 'seal kit', '']);
  });

  it('folds a units line under the header into the header', () => {
    const rows = [['Region', 'Revenue', 'Cost', 'Margin'], [null, '(USD m)', '(USD m)', '(%)'], ['EMEA', '4,812', '3,100', '35'], ['APAC', '5,034', '3,300', '34'], ['LATAM', '1,200', '900', '25']];
    const [t] = tables(parse(grid(rows, [72, 172, 272, 372], 100, 11)));
    expect(t!.header).toEqual(['Region', 'Revenue (USD m)', 'Cost (USD m)', 'Margin (%)']);
    expect(t!.rows).toHaveLength(3);
  });
});

describe('lists with office bullets', () => {
  it.each([[''], ['o'], ['✓'], ['➢'], ['►'], ['❖'], ['◆'], ['–'], ['→']])('%s bullets are a list, not a table', (bullet) => {
    const items = ['Fast setup', 'Low cost', 'Support 24/7', 'Free trial'].flatMap((t, k) => [item(bullet, 90, 100 + k * 14), item(t, 108, 100 + k * 14)]);
    const blocks = parse(items);
    expect(tables(blocks)).toHaveLength(0);
    expect(text(blocks)).toContain('Support 24/7');
    expect(text(blocks)).toMatch(/\n\S+ Low cost/); // each item on its own line
  });
});

describe('body font size and headings', () => {
  const prose = 'the quick brown fox jumps over the lazy dog while rain falls on the harbour wall and soft light';

  it('takes the body size from non-table lines when small-print tables dominate', () => {
    const table: Line[] = Array.from({ length: 30 }, (_, r) => ({
      y: 100 + r * 10,
      fontSize: 8,
      cells: [{ x: 72, width: 60, text: `Row name ${r}` }, { x: 300, width: 30, text: '1,234' }, { x: 400, width: 30, text: '5,678' }],
    }));
    const para: Line[] = [0, 1, 2, 3].map((r) => ({ y: 500 + r * 12, fontSize: 10, cells: [{ x: 72, width: 460, text: prose }] }));
    expect(bodyFontSizeOf([[...table, ...para]])).toBe(10);
  });

  it('treats 3+ consecutive heading-size lines as a paragraph, not a giant heading', () => {
    const items = [0, 1, 2, 3].map((r) => item(prose, 72, 100 + r * 12, 10));
    const blocks = parse(items, 8);
    expect(blocks.filter((b) => b.kind === 'heading')).toHaveLength(0);
    expect(blocks).toHaveLength(1);
  });

  it('merges a wrapped heading over at most two lines', () => {
    const blocks = parse([item('Quarterly revenue by', 72, 100, 16), item('region and segment', 72, 120, 16), item('Body text follows here.', 72, 150)]);
    expect(blocks[0]).toMatchObject({ kind: 'heading', text: 'Quarterly revenue by region and segment' });
  });
});

describe('degenerate items keep their text', () => {
  it('estimates zero or NaN widths instead of splitting every word into a cell', () => {
    const items: PdfTextItem[] = [];
    for (let r = 0; r < 5; r++) {
      let x = 72;
      for (const w of 'the quick brown fox jumps over the lazy dog'.split(' ')) {
        items.push({ str: w, x, y: 100 + r * 12, width: r % 2 ? Number.NaN : 0, fontSize: 10 });
        x += w.length * 5 + 3;
      }
    }
    const blocks = parse(items);
    expect(tables(blocks)).toHaveLength(0);
    expect(text(blocks)).toContain('the quick brown fox jumps over the lazy dog');
  });

  it('keeps items with font size 0 or NaN, using the line or page size', () => {
    const items: PdfTextItem[] = [
      item('Visible text here', 72, 100),
      { str: 'hidden OCR words', x: 72, y: 120, width: 80, fontSize: 0 },
      { str: 'more words', x: 72, y: 140, width: 50, fontSize: Number.NaN },
    ];
    const lines = groupLines(items);
    const all = lines.flatMap((l) => l.cells.map((c) => c.text)).join(' ');
    expect(all).toContain('hidden OCR words');
    expect(all).toContain('more words');
  });

  it('loses no characters across a mixed page', () => {
    const items: PdfTextItem[] = [
      item('Annual summary', 72, 70, 16),
      ...grid([['Region', 'Q1', 'Q2'], ['EMEA', '4,812', '5,034'], ['APAC', '3,100', '3,200'], ['Asia', null, null], ['Japan', '1,000', '1,100']], [72, 250, 350], 100, 12),
      item('Closing remarks for the year are here', 72, 200),
      { str: 'zero size', x: 72, y: 214, width: 0, fontSize: 0 },
    ];
    const blocks = parse(items);
    expect(solidChars(text(blocks))).toBe(solidChars(items.map((i) => i.str).join('')));
  });

  it('convertItems skips and counts items with non-finite coordinates, estimates width, falls back to height', () => {
    const viewport = { convertToViewportPoint: (x: number, y: number) => [x, 792 - y] };
    const { items, skipped } = convertItems(
      [
        { str: 'ok', transform: [10, 0, 0, 10, 72, 700], width: 10, height: 10 },
        { str: 'degenerate', transform: [0, 0, 0, 0, 72, 680], width: 0, height: 9 },
        { str: 'lost', transform: [10, 0, 0, 10, Number.NaN, 660], width: 10, height: 10 },
        { str: '', transform: [10, 0, 0, 10, 72, 640], width: 0, height: 10 },
      ],
      viewport,
    );
    expect(skipped).toBe(1);
    expect(items.map((i) => i.str)).toEqual(['ok', 'degenerate']);
    expect(items[1]).toMatchObject({ fontSize: 9, width: 45 });
  });
});

describe('readPageItems', () => {
  it('returns null (page counted empty) when getTextContent fails, instead of failing the document', async () => {
    const page = {
      getViewport: () => ({ width: 612, convertToViewportPoint: (x: number, y: number) => [x, y] }),
      getTextContent: () => Promise.reject(new Error('bad content stream')),
      cleanup: () => undefined,
    };
    await expect(readPageItems(page)).resolves.toBeNull();
  });
});
