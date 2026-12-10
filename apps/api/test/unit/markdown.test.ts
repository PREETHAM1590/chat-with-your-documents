import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/ingest/markdown';

describe('parseMarkdown', () => {
  it('reads ATX heading levels and paragraphs', () => {
    const p = parseMarkdown('# Title\n\nIntro text\nsecond line.\n\n## Section ##\n### Sub\nBody.\n');
    expect(p.blocks).toEqual([
      { kind: 'heading', text: 'Title', level: 1, page: null },
      { kind: 'paragraph', text: 'Intro text\nsecond line.', page: null },
      { kind: 'heading', text: 'Section', level: 2, page: null },
      { kind: 'heading', text: 'Sub', level: 3, page: null },
      { kind: 'paragraph', text: 'Body.', page: null },
    ]);
    expect(p.pageCount).toBeNull();
    expect(p.emptyPages).toBe(0);
  });

  it('turns a GFM pipe table into a table block', () => {
    const md = 'Pricing:\n\n| Plan | Price |\n|:-----|------:|\n| Free | $0 |\n| Pro  | $12 \\| month |\n\nAfter.';
    const p = parseMarkdown(md);
    expect(p.blocks).toEqual([
      { kind: 'paragraph', text: 'Pricing:', page: null },
      { kind: 'table', header: ['Plan', 'Price'], rows: [['Free', '$0'], ['Pro', '$12 | month']], page: null, pageEnd: null },
      { kind: 'paragraph', text: 'After.', page: null },
    ]);
  });

  it('pads short rows and merges extra cells into the last column', () => {
    const p = parseMarkdown('a | b | c\n--|---|--\n1 | 2\n1 | 2 | 3 | 4\n');
    expect(p.blocks).toEqual([
      { kind: 'table', header: ['a', 'b', 'c'], rows: [['1', '2', ''], ['1', '2', '3 4']], page: null, pageEnd: null },
    ]);
  });

  it('keeps a fenced code block whole as one paragraph', () => {
    const md = 'Before\n\n```bash\n# not a heading\n\necho | grep x\n```\n\nAfter';
    const p = parseMarkdown(md);
    expect(p.blocks).toEqual([
      { kind: 'paragraph', text: 'Before', page: null },
      { kind: 'paragraph', text: '```bash\n# not a heading\n\necho | grep x\n```', page: null },
      { kind: 'paragraph', text: 'After', page: null },
    ]);
  });

  it('keeps an unterminated fence to the end of the document', () => {
    const p = parseMarkdown('~~~\ncode\n# still code');
    expect(p.blocks).toEqual([{ kind: 'paragraph', text: '~~~\ncode\n# still code', page: null }]);
  });

  it('does not treat #hashtag or a pipe line without a delimiter row as structure', () => {
    const p = parseMarkdown('#hashtag\na | b\nc');
    expect(p.blocks).toEqual([{ kind: 'paragraph', text: '#hashtag\na | b\nc', page: null }]);
  });

  it('lets a table interrupt a paragraph, but needs a matching delimiter row', () => {
    const p = parseMarkdown('Prices:\n| a | b |\n|---|---|\n| 1 | 2 |\n\nx | y\n---');
    expect(p.blocks).toEqual([
      { kind: 'paragraph', text: 'Prices:', page: null },
      { kind: 'table', header: ['a', 'b'], rows: [['1', '2']], page: null, pageEnd: null },
      { kind: 'paragraph', text: 'x | y\n---', page: null },
    ]);
  });

  it('leaves HTML as text', () => {
    const p = parseMarkdown('<b>bold</b> text');
    expect(p.blocks).toEqual([{ kind: 'paragraph', text: '<b>bold</b> text', page: null }]);
  });
});
