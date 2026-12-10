const MAX_LEN = 200;

/** Display-safe filename: basename only, no control/reserved chars, collapsed spaces, <= 200 chars. */
export function sanitizeDisplayName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^\.+$/.test(cleaned)) return 'untitled';
  if (cleaned.length <= MAX_LEN) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
  return cleaned.slice(0, MAX_LEN - ext.length).trimEnd() + ext;
}

/** Case-insensitive, Unicode-normalized key used to match re-uploads to existing documents. */
export function nameKey(display: string): string {
  return display.normalize('NFC').toLowerCase();
}
