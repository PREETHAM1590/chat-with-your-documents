import { describe, expect, it } from 'vitest';
import { nameKey, sanitizeDisplayName } from '../../src/lib/sanitize';

describe('sanitizeDisplayName', () => {
  it('keeps only the basename', () => {
    expect(sanitizeDisplayName('../../etc/passwd.md')).toBe('passwd.md');
    expect(sanitizeDisplayName('C:\\Users\\x\\report.pdf')).toBe('report.pdf');
  });
  it('strips control chars and reserved characters', () => {
    expect(sanitizeDisplayName('a\u0000b\u001fc\u007f.txt')).toBe('abc.txt');
    expect(sanitizeDisplayName('we<ir>d:"na?me*|.md')).toBe('weirdname.md');
  });
  it('collapses whitespace', () => {
    expect(sanitizeDisplayName('  my   \t report  .pdf ')).toBe('my report .pdf');
  });
  it('limits to 200 chars keeping the extension', () => {
    const out = sanitizeDisplayName('a'.repeat(300) + '.pdf');
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('.pdf')).toBe(true);
  });
  it('strips bidi controls', () => {
    expect(sanitizeDisplayName('a\u202Eexe.txt\u202C\u2066\u2069\u200E\u200F')).toBe('aexe.txt');
  });
  it('does not split surrogate pairs when truncating', () => {
    const out = sanitizeDisplayName('a' + '\u{1F600}'.repeat(150) + '.pdf');
    expect(out.endsWith('.pdf')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
  it('falls back to untitled', () => {
    expect(sanitizeDisplayName('')).toBe('untitled');
    expect(sanitizeDisplayName('///')).toBe('untitled');
    expect(sanitizeDisplayName('<>:"')).toBe('untitled');
  });
});

describe('nameKey', () => {
  it('is case-insensitive and NFC-normalized', () => {
    expect(nameKey('Report.PDF')).toBe(nameKey('report.pdf'));
    expect(nameKey('e\u0301.txt')).toBe(nameKey('\u00e9.txt'));
  });
});
