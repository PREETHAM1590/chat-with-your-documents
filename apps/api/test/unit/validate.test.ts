import { describe, expect, it } from 'vitest';
import { detectFileType } from '../../src/documents/validate';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { status: number; code: string }).status + ':' + (e as { code: string }).code;
  }
  return 'ok';
};

describe('detectFileType', () => {
  it('accepts valid files', () => {
    expect(detectFileType('a.PDF', Buffer.from('%PDF-1.7 x'))).toBe('pdf');
    expect(detectFileType('a.txt', Buffer.from('héllo'))).toBe('txt');
    expect(detectFileType('a.md', Buffer.from('# hi'))).toBe('md');
  });
  it('rejects bad extension, fake pdf, binary/invalid utf-8 text', () => {
    expect(code(() => detectFileType('a.docx', Buffer.from('x')))).toBe('415:UNSUPPORTED_TYPE');
    expect(code(() => detectFileType('noext', Buffer.from('x')))).toBe('415:UNSUPPORTED_TYPE');
    expect(code(() => detectFileType('a.pdf', Buffer.from('MZ....')))).toBe('415:UNSUPPORTED_TYPE');
    expect(code(() => detectFileType('a.txt', Buffer.from([0x61, 0, 0x62])))).toBe('415:UNSUPPORTED_TYPE');
    expect(code(() => detectFileType('a.txt', Buffer.from([0xff, 0xfe, 0x41])))).toBe('415:UNSUPPORTED_TYPE');
  });
  it('rejects empty and whitespace-only', () => {
    expect(code(() => detectFileType('a.txt', Buffer.alloc(0)))).toBe('400:EMPTY_FILE');
    expect(code(() => detectFileType('a.md', Buffer.from(' \n\t ')))).toBe('400:EMPTY_FILE');
    expect(code(() => detectFileType('a.pdf', Buffer.alloc(0)))).toBe('400:EMPTY_FILE');
  });
});
