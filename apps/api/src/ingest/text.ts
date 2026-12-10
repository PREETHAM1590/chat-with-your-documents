import type { Block, Parsed } from './types';

/** Normalise line endings and drop a leading BOM. */
export function toLines(s: string): string[] {
  return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
}

const MAX_HEADING = 80;

/**
 * A plain-text heading: an ALL CAPS line, or a short label ending in a colon
 * with nothing after it ("Requirements:"). "Name: Alice" is content, and a
 * sentence that ends in a colon ("The following items were ...:") is prose.
 */
export function isTextHeading(line: string): boolean {
  const t = line.trim();
  if (t.length === 0 || t.length > MAX_HEADING) return false;
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return true;
  if (t.endsWith(':')) {
    const words = t.slice(0, -1).trim().split(/\s+/);
    return words.length <= 5 && !/[.:;!?]/.test(t.slice(0, -1));
  }
  return false;
}

export function parseText(s: string): Parsed {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) blocks.push({ kind: 'paragraph', text: para.join('\n'), page: null });
    para = [];
  };
  for (const raw of toLines(s)) {
    const line = raw.trimEnd();
    if (line.trim() === '') {
      flush();
    } else if (isTextHeading(line)) {
      flush();
      blocks.push({ kind: 'heading', text: line.trim(), level: 2, page: null });
    } else {
      para.push(line);
    }
  }
  flush();
  return { blocks, pageCount: null, emptyPages: 0 };
}
