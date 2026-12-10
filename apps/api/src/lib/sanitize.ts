const MAX_LEN = 200;

/** Display-safe filename: basename only, no control/reserved chars, collapsed spaces, <= 200 chars. */
export function sanitizeDisplayName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^\.+$/.test(cleaned)) return 'untitled';
  if (cleaned.length <= MAX_LEN) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
  // Truncate by code points so surrogate pairs are never split.
  const stem = Array.from(cleaned.slice(0, cleaned.length - ext.length));
  let out = '';
  for (const ch of stem) {
    if (out.length + ch.length > MAX_LEN - ext.length) break;
    out += ch;
  }
  return out.trimEnd() + ext;
}

/** Case-insensitive, Unicode-normalized key used to match re-uploads to existing documents. */
export function nameKey(display: string): string {
  return display.normalize('NFC').toLowerCase();
}
