import { toLines } from './text';
import { fitRow, type Block, type Parsed } from './types';

const ATX = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const ATX_EMPTY = /^ {0,3}(#{1,6})[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Split a pipe-table row into trimmed cells, honouring `\|` escapes. */
function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === '\\' && t[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

const hasPipe = (line: string): boolean => /(^|[^\\])\|/.test(line);

export function parseMarkdown(s: string): Parsed {
  const lines = toLines(s);
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) blocks.push({ kind: 'paragraph', text: para.join('\n'), page: null });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();

    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const close = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
      const code = [line];
      while (++i < lines.length) {
        const l = lines[i]!.trimEnd();
        code.push(l);
        if (close.test(l)) break;
      }
      blocks.push({ kind: 'paragraph', text: code.join('\n'), page: null });
      continue;
    }

    const h = ATX.exec(line) ?? ATX_EMPTY.exec(line);
    if (h) {
      flush();
      const text = (h[2] ?? '').trim();
      if (text) blocks.push({ kind: 'heading', text, level: h[1]!.length, page: null });
      continue;
    }

    const next = lines[i + 1];
    // GFM: the delimiter row must have as many cells as the header row.
    if (hasPipe(line) && next !== undefined && DELIMITER_ROW.test(next) && splitRow(next).length === splitRow(line).length) {
      flush(); // a table may interrupt a paragraph ("Here are the prices:\n| a | b |")
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 1;
      while (i + 1 < lines.length && lines[i + 1]!.trim() !== '' && hasPipe(lines[i + 1]!)) {
        i += 1;
        rows.push(fitRow(splitRow(lines[i]!), header.length));
      }
      blocks.push({ kind: 'table', header, rows, page: null, pageEnd: null });
      continue;
    }

    if (line.trim() === '') flush();
    else para.push(line);
  }
  flush();
  return { blocks, pageCount: null, emptyPages: 0 };
}
