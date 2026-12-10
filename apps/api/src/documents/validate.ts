import { UNSUPPORTED_TYPE_MESSAGE } from '@rag/shared';
import { AppError } from '../lib/errors';

export type FileType = 'pdf' | 'txt' | 'md';

const EXT: Record<string, FileType> = { pdf: 'pdf', txt: 'txt', md: 'md' };
export const MIME: Record<FileType, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
};

const unsupported = () => new AppError(415, 'UNSUPPORTED_TYPE', UNSUPPORTED_TYPE_MESSAGE);
const empty = () => new AppError(400, 'EMPTY_FILE', 'The file is empty.');

/** Checks extension and content; throws AppError (415 / 400 EMPTY_FILE) when the file is unacceptable. */
export function detectFileType(name: string, buf: Buffer): FileType {
  const dot = name.lastIndexOf('.');
  const type = dot >= 0 ? EXT[name.slice(dot + 1).toLowerCase()] : undefined;
  if (!type) throw unsupported();
  if (buf.length === 0) throw empty();
  if (type === 'pdf') {
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw unsupported();
    return type;
  }
  if (buf.includes(0)) throw unsupported();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw unsupported();
  }
  if (text.trim() === '') throw empty();
  return type;
}
