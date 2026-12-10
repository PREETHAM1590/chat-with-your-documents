import { describe, expect, it } from 'vitest';
import { parseText } from '../../src/ingest/text';

describe('parseText', () => {
  it('splits paragraphs on blank lines with page null', () => {
    const p = parseText('First line\nstill first.\n\n\nSecond paragraph.\n');
    expect(p.blocks).toEqual([
      { kind: 'paragraph', text: 'First line\nstill first.', page: null },
      { kind: 'paragraph', text: 'Second paragraph.', page: null },
    ]);
    expect(p.pageCount).toBeNull();
    expect(p.emptyPages).toBe(0);
  });

  it('handles CRLF, a BOM and whitespace-only lines as blank', () => {
    const p = parseText('﻿One\r\n   \r\nTwo\r\n');
    expect(p.blocks.map((b) => (b.kind === 'paragraph' ? b.text : ''))).toEqual(['One', 'Two']);
  });

  it('treats ALL CAPS and KEY: lines up to 80 chars as level 2 headings', () => {
    const p = parseText('INTRODUCTION\nSome text here.\n\nRequirements:\nMust be fast.\n\nName: Alice\n');
    expect(p.blocks).toEqual([
      { kind: 'heading', text: 'INTRODUCTION', level: 2, page: null },
      { kind: 'paragraph', text: 'Some text here.', page: null },
      { kind: 'heading', text: 'Requirements:', level: 2, page: null },
      { kind: 'paragraph', text: 'Must be fast.', page: null },
      // a label with a value is content, not a heading
      { kind: 'paragraph', text: 'Name: Alice', page: null },
    ]);
  });

  it('does not treat long caps lines or sentences ending in a colon as headings', () => {
    const caps = 'A'.repeat(81);
    const p = parseText(`${caps}\n\nThe following items were reviewed by the committee last week:\n- one`);
    expect(p.blocks.every((b) => b.kind === 'paragraph')).toBe(true);
  });

  it('returns no blocks for empty input', () => {
    expect(parseText('  \n\n ').blocks).toEqual([]);
  });
});
