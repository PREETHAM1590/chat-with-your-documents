import { describe, expect, it } from 'vitest';
import { chunkBlocks, estimateTokens } from '../../src/ingest/chunker';
import type { Block } from '../../src/ingest/types';

const sentence = (i: number) => `Sentence number ${i} talks about topic ${i}.`;
const prose = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, k) => sentence(from + k)).join(' ');

describe('estimateTokens', () => {
  it('is ceil(chars/4)', () => {
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('')).toBe(0);
  });
});

describe('chunkBlocks', () => {
  it('returns [] for no blocks', () => {
    expect(chunkBlocks([], { docName: 'd.pdf' })).toEqual([]);
  });

  it('keeps small prose under a heading as one chunk', () => {
    const blocks: Block[] = [
      { kind: 'heading', text: 'Intro', level: 1, page: 1 },
      { kind: 'paragraph', text: 'Hello world.', page: 1 },
      { kind: 'paragraph', text: 'Second para.', page: 2 },
    ];
    const chunks = chunkBlocks(blocks, { docName: 'd.pdf' });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      ord: 0,
      kind: 'text',
      heading: 'Intro',
      pageStart: 1,
      pageEnd: 2,
    });
    expect(chunks[0]!.content).toBe('Hello world.\n\nSecond para.');
    expect(chunks[0]!.embedText).toBe('d.pdf › Intro\nHello world.\n\nSecond para.');
  });

  it('uses empty heading in embedText when none', () => {
    const chunks = chunkBlocks([{ kind: 'paragraph', text: 'Hi.', page: null }], { docName: 'a.md' });
    expect(chunks[0]!.heading).toBeNull();
    expect(chunks[0]!.embedText.startsWith('a.md › \n')).toBe(true);
    expect(chunks[0]!.pageStart).toBeNull();
  });

  it('starts a new chunk on heading change', () => {
    const blocks: Block[] = [
      { kind: 'heading', text: 'A', level: 1, page: 1 },
      { kind: 'paragraph', text: 'Alpha text.', page: 1 },
      { kind: 'heading', text: 'B', level: 2, page: 1 },
      { kind: 'paragraph', text: 'Beta text.', page: 1 },
    ];
    const chunks = chunkBlocks(blocks, { docName: 'd' });
    expect(chunks.map((c) => [c.heading, c.content])).toEqual([
      ['A', 'Alpha text.'],
      ['B', 'Beta text.'],
    ]);
    expect(chunks.map((c) => c.ord)).toEqual([0, 1]);
  });

  it('splits long prose with overlapping whole sentences', () => {
    const text = prose(1, 60); // ~2400 chars
    const chunks = chunkBlocks([{ kind: 'paragraph', text, page: 1 }], {
      docName: 'd',
      targetTokens: 200,
    });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(200 * 4);
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1]!.content;
      const cur = chunks[i]!.content;
      const firstSentence = cur.split(/(?<=\.)\s/)[0]!;
      expect(prev.endsWith(firstSentence) || prev.includes(firstSentence)).toBe(true);
      // overlap is about 15% of target, not more than ~ that
      const shared = cur.split(/(?<=\.)\s/).filter((s) => prev.includes(s));
      expect(shared.join(' ').length).toBeLessThanOrEqual(0.15 * 800);
    }
    // every sentence is covered
    const all = chunks.map((c) => c.content).join(' ');
    for (let i = 1; i <= 60; i++) expect(all).toContain(sentence(i));
  });

  it('splits a single huge sentence-less paragraph on whitespace', () => {
    const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkBlocks([{ kind: 'paragraph', text, page: 1 }], {
      docName: 'd',
      targetTokens: 100,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(400);
  });

  it('hard-splits a token longer than target', () => {
    const blob = 'a1B2'.repeat(1250); // 5000 chars, no whitespace
    const chunks = chunkBlocks([{ kind: 'paragraph', text: blob, page: 1 }], {
      docName: 'd',
      targetTokens: 100,
    });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(400 + 8);
    expect(chunks.map((c) => c.content).join('')).toBe(blob);
  });

  it('does not break surrogate pairs when hard-splitting', () => {
    const blob = '😀'.repeat(600);
    const chunks = chunkBlocks([{ kind: 'paragraph', text: blob, page: 1 }], {
      docName: 'd',
      targetTokens: 100,
    });
    for (const c of chunks) expect(c.content).toMatch(/^(?:😀)+$/u);
  });

  it('preserves newlines in oversized unpunctuated text', () => {
    const text = Array.from({ length: 80 }, (_, i) => `- bullet ${i} here`).join('\n');
    const chunks = chunkBlocks([{ kind: 'paragraph', text, page: 1 }], {
      docName: 'd',
      targetTokens: 100,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.some((c) => c.content.includes('\n- bullet'))).toBe(true);
  });

  it('never exceeds target even with overlap seed', () => {
    const chunks = chunkBlocks([{ kind: 'paragraph', text: prose(1, 200), page: 1 }], {
      docName: 'd',
      targetTokens: 100,
    });
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(400);
  });

  it('loses no words on mixed input', () => {
    const blocks: Block[] = [
      { kind: 'heading', text: 'H', level: 1, page: 1 },
      { kind: 'paragraph', text: prose(1, 30), page: 1 },
      { kind: 'paragraph', text: Array.from({ length: 150 }, (_, i) => `tok${i}`).join(' '), page: 2 },
      { kind: 'paragraph', text: 'x'.repeat(900), page: 2 },
      { kind: 'heading', text: 'H2', level: 2, page: 3 },
      { kind: 'heading', text: 'H3', level: 2, page: 3 },
      { kind: 'paragraph', text: prose(31, 40), page: 3 },
    ];
    const chunks = chunkBlocks(blocks, { docName: 'd', targetTokens: 100 });
    expect(chunks.every((c) => c.content.trim().length > 0)).toBe(true);
    const all = chunks.map((c) => c.content).join('\n');
    for (let i = 1; i <= 40; i++) expect(all).toContain(sentence(i));
    for (let i = 0; i < 150; i++) expect(all).toContain(`tok${i}`);
    expect(all.replace(/[^x]/g, '').length).toBeGreaterThanOrEqual(900);
  });

  it('emits a header-only chunk for a zero-row table', () => {
    const chunks = chunkBlocks(
      [{ kind: 'table', header: ['A', 'B'], rows: [], page: 2, pageEnd: 2 }],
      { docName: 'd' },
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toBe('| A | B |\n|---|---|');
  });

  it('emits no empty chunk for consecutive headings', () => {
    const chunks = chunkBlocks(
      [
        { kind: 'heading', text: 'A', level: 1, page: 1 },
        { kind: 'heading', text: 'B', level: 2, page: 1 },
        { kind: 'paragraph', text: 'Body.', page: 1 },
      ],
      { docName: 'd' },
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.heading).toBe('B');
  });

  it('does not extend pageStart backwards for overlap text', () => {
    const blocks: Block[] = [
      { kind: 'paragraph', text: prose(1, 20), page: 1 },
      { kind: 'paragraph', text: prose(21, 40), page: 2 },
    ];
    const chunks = chunkBlocks(blocks, { docName: 'd', targetTokens: 150 });
    const last = chunks[chunks.length - 1]!;
    expect(last.pageStart).toBe(2);
    expect(last.pageEnd).toBe(2);
    expect(chunks[0]!.pageStart).toBe(1);
  });

  describe('tables', () => {
    const rows = Array.from({ length: 40 }, (_, i) => [`item${i}`, `value ${i}`, `note for row ${i}`]);
    const table: Block = {
      kind: 'table',
      header: ['Name', 'Value', 'Note'],
      rows,
      page: 3,
      pageEnd: 5,
    };

    it('splits on row boundaries, repeating the header', () => {
      const chunks = chunkBlocks([table], { docName: 'd', targetTokens: 150 });
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      for (const c of chunks) {
        expect(c.kind).toBe('table');
        const lines = c.content.split('\n');
        expect(lines[0]).toBe('| Name | Value | Note |');
        expect(lines[1]).toBe('|---|---|---|');
        expect(c.pageStart).toBe(3);
        expect(c.pageEnd).toBe(5);
        expect(c.heading).toBe('Table (page 3)');
      }
      const dataLines = chunks.flatMap((c) => c.content.split('\n').slice(2));
      expect(dataLines).toHaveLength(40);
      rows.forEach((r, i) => {
        expect(dataLines.filter((l) => l === `| ${r.join(' | ')} |`)).toHaveLength(1);
        expect(dataLines[i]).toBe(`| ${r.join(' | ')} |`);
      });
    });

    it('uses nearest heading and escapes pipes/newlines in cells', () => {
      const t: Block = {
        kind: 'table',
        header: ['A', 'B'],
        rows: [['x|y', 'line1\nline2']],
        page: 1,
        pageEnd: 1,
      };
      const chunks = chunkBlocks(
        [{ kind: 'heading', text: 'Prices', level: 1, page: 1 }, t],
        { docName: 'd' },
      );
      expect(chunks).toHaveLength(1);
      expect(chunks[0]!.heading).toBe('Prices');
      expect(chunks[0]!.content).toBe('| A | B |\n|---|---|\n| x\\|y | line1 line2 |');
    });

    it('keeps an over-long single row whole', () => {
      const big = 'z'.repeat(1000);
      const t: Block = { kind: 'table', header: ['H'], rows: [['a'], [big], ['b']], page: 1, pageEnd: 1 };
      const chunks = chunkBlocks([t], { docName: 'd', targetTokens: 50 });
      const withBig = chunks.filter((c) => c.content.includes(big));
      expect(withBig).toHaveLength(1);
      expect(withBig[0]!.content).toContain(`| ${big} |`);
      for (const c of chunks) expect(c.content.split('\n')[0]).toBe('| H |');
    });

    it('flushes prose before a table and orders ords sequentially', () => {
      const chunks = chunkBlocks(
        [
          { kind: 'paragraph', text: 'Before.', page: 1 },
          { kind: 'table', header: ['H'], rows: [['r']], page: 1, pageEnd: 1 },
          { kind: 'paragraph', text: 'After.', page: 1 },
        ],
        { docName: 'd' },
      );
      expect(chunks.map((c) => [c.ord, c.kind])).toEqual([
        [0, 'text'],
        [1, 'table'],
        [2, 'text'],
      ]);
      expect(chunks[2]!.content).toBe('After.');
    });
  });
});
