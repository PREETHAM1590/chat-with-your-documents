export type Block =
  | { kind: 'heading'; text: string; level: number; page: number | null }
  | { kind: 'paragraph'; text: string; page: number | null }
  | { kind: 'table'; header: string[]; rows: string[][]; page: number | null; pageEnd: number | null };

export type Parsed = { blocks: Block[]; pageCount: number | null; emptyPages: number };

/** Ingestion failure whose message is safe to show to the user as-is. */
export class IngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestError';
  }
}

/** Fit a row to `width` columns: pad short rows, merge extra cells into the last column. */
export function fitRow(cells: string[], width: number): string[] {
  if (cells.length === width) return cells;
  if (cells.length < width) return [...cells, ...Array<string>(width - cells.length).fill('')];
  const keep = cells.slice(0, width - 1);
  keep.push(cells.slice(width - 1).filter((c) => c !== '').join(' '));
  return keep;
}
