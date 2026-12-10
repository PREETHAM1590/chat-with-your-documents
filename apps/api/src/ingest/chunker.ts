import type { Block } from './types';

export type Chunk = {
  ord: number;
  kind: 'text' | 'table';
  heading: string | null;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  embedText: string;
};

export type ChunkOptions = { docName: string; targetTokens?: number; overlapRatio?: number };

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

/** A sentence-sized piece of prose. `sep` is what joins it to the previous unit. */
type Unit = { text: string; page: number | null; sep: string; overlap: boolean };

/** Hard-split a string into code-point-safe slices of at most `max` UTF-16 units. */
function hardSplit(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (cur.length + ch.length > max) {
      out.push(cur);
      cur = '';
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Split text into pieces no longer than `max`: sentences, then whitespace (separators kept), then hard split. */
function splitProse(text: string, max: number): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (sentence.length <= max) {
      if (sentence) out.push(sentence);
      continue;
    }
    // Alternating [word, separator, word, ...]; original separators (e.g. newlines) are preserved.
    const parts = sentence.split(/(\s+)/);
    let cur = '';
    let pending = '';
    for (let i = 0; i < parts.length; i += 2) {
      const word = parts[i]!;
      const sep = i === 0 ? '' : parts[i - 1]!;
      if (!word) continue;
      if (cur && cur.length + sep.length + word.length > max) {
        out.push(cur);
        cur = '';
        pending = '';
      } else {
        pending = cur ? sep : '';
      }
      if (word.length > max) {
        if (cur) out.push(cur);
        const slices = hardSplit(word, max);
        out.push(...slices.slice(0, -1));
        cur = slices[slices.length - 1]!;
        continue;
      }
      cur = cur ? cur + pending + word : word;
    }
    if (cur) out.push(cur);
  }
  return out;
}

const cell = (s: string): string => s.replace(/\r?\n|\r/g, ' ').replace(/\|/g, '\\|');
const mdRow = (cells: string[]): string => `| ${cells.map(cell).join(' | ')} |`;

export function chunkBlocks(blocks: Block[], opts: ChunkOptions): Chunk[] {
  const targetChars = (opts.targetTokens ?? 700) * 4;
  const overlapChars = Math.floor(targetChars * (opts.overlapRatio ?? 0.15));
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let buf: Unit[] = [];
  let bufLen = 0;

  const push = (
    kind: 'text' | 'table',
    h: string | null,
    content: string,
    pageStart: number | null,
    pageEnd: number | null,
  ) => {
    chunks.push({
      ord: chunks.length,
      kind,
      heading: h,
      content,
      pageStart,
      pageEnd,
      embedText: `${opts.docName} › ${h ?? ''}\n${content}`,
    });
  };

  const render = (units: Unit[]): string =>
    units.map((u, i) => (i === 0 ? u.text : u.sep + u.text)).join('');

  /** Emit the buffer as a chunk (if it has fresh text). Returns the overlap seed for the next one. */
  const flush = (keepOverlap: boolean) => {
    const fresh = buf.filter((u) => !u.overlap);
    if (fresh.length === 0) {
      buf = [];
      bufLen = 0;
      return;
    }
    // Pages come from fresh units only: overlap text never pulls pageStart backwards.
    const pages = fresh.map((u) => u.page).filter((p): p is number => p !== null);
    push(
      'text',
      heading,
      render(buf),
      pages.length ? Math.min(...pages) : null,
      pages.length ? Math.max(...pages) : null,
    );
    const seed: Unit[] = [];
    if (keepOverlap && overlapChars > 0) {
      let len = 0;
      for (let i = buf.length - 1; i >= 0; i--) {
        const u = buf[i]!;
        const add = u.text.length + (seed.length ? seed[0]!.sep.length : 0);
        if (len + add > overlapChars) break;
        len += add;
        seed.unshift(u);
      }
    }
    buf = seed.map((u) => ({ ...u, overlap: true }));
    bufLen = buf.length ? render(buf).length : 0;
  };

  for (const block of blocks) {
    if (block.kind === 'heading') {
      flush(false);
      buf = [];
      bufLen = 0;
      heading = block.text;
      continue;
    }

    if (block.kind === 'paragraph') {
      const pieces = splitProse(block.text.trim(), targetChars);
      pieces.forEach((text, i) => {
        const joiner = i === 0 ? '\n\n' : ' ';
        const fits = () => bufLen + (buf.length ? joiner.length : 0) + text.length <= targetChars;
        if (buf.length > 0 && !fits()) {
          flush(true);
          // Drop the overlap seed if it would push this chunk past target.
          if (buf.length > 0 && !fits()) {
            buf = [];
            bufLen = 0;
          }
        }
        const sep = buf.length === 0 ? '' : joiner;
        buf.push({ text, page: block.page, sep, overlap: false });
        bufLen += sep.length + text.length;
      });
      continue;
    }

    // table
    flush(false);
    buf = [];
    bufLen = 0;
    const tHeading = heading ?? (block.page !== null ? `Table (page ${block.page})` : 'Table');
    const head = `${mdRow(block.header)}\n|${block.header.map(() => '---').join('|')}|`;
    // Rows carry no per-row page, so every piece spans the table's page..pageEnd.
    const pageStart = block.page;
    const pageEnd = block.pageEnd ?? block.page;
    let cur: string[] = [];
    let curLen = head.length;
    const emit = () => {
      if (cur.length === 0) return;
      push('table', tHeading, [head, ...cur].join('\n'), pageStart, pageEnd);
      cur = [];
      curLen = head.length;
    };
    for (const row of block.rows) {
      const line = mdRow(row);
      if (cur.length > 0 && curLen + 1 + line.length > targetChars) emit();
      cur.push(line);
      curLen += 1 + line.length;
    }
    if (cur.length === 0) push('table', tHeading, head, pageStart, pageEnd);
    else emit();
  }
  flush(false);
  return chunks;
}
