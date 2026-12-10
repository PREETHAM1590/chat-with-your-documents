import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { logger } from '../lib/logger';
import { orderLines, type Line, type PdfTextItem } from './lines';
import { bodyFontSizeOf, mergeContinuedTables, segmentPage } from './tables';
import { IngestError, type Block, type Parsed } from './types';

// Font metrics and CMaps ship with pdfjs-dist; without them pdfjs logs
// warnings and text in non-Latin (CMap-encoded) fonts can come out empty.
const PDFJS_DIR = `${dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')).replace(/\\/g, '/')}/`;

type PageItems = { items: PdfTextItem[]; width: number };

/** A page has "no text" when it has fewer than this many non-whitespace characters (a scan with a page stamp). */
const MIN_PAGE_CHARS = 20;

type RawItem = { str: string; transform: number[]; width: number; height: number };
type Viewport = { width?: number; convertToViewportPoint(x: number, y: number): number[] };
type PageLike = {
  getViewport(o: { scale: number }): Viewport;
  getTextContent(): Promise<{ items: unknown[] }>;
  cleanup(): unknown;
};

/**
 * pdfjs text items -> positioned items in viewport space (origin top-left,
 * rotation and crop box applied). A degenerate text matrix gives font size 0:
 * fall back to the item height, else leave 0 for groupLines to fill in.
 * Missing widths are estimated. Only items with no usable position are
 * skipped, and they are counted.
 */
export function convertItems(raw: RawItem[], viewport: Viewport): { items: PdfTextItem[]; skipped: number } {
  const items: PdfTextItem[] = [];
  let skipped = 0;
  for (const it of raw) {
    if (it.str === '') continue;
    const t = it.transform;
    const [x, y] = viewport.convertToViewportPoint(t[4]!, t[5]!) as [number, number];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      skipped++;
      continue;
    }
    const size = Math.hypot(t[2]!, t[3]!) || Math.hypot(t[0]!, t[1]!) || it.height;
    const fontSize = Number.isFinite(size) && size > 0 ? size : 0;
    const width = Number.isFinite(it.width) && it.width > 0 ? it.width : it.str.length * 0.5 * (fontSize || 10);
    items.push({ str: it.str, x, y, width, fontSize });
  }
  return { items, skipped };
}

/** One page's items, or null when its content cannot be read (the page then counts as empty). */
export async function readPageItems(page: PageLike): Promise<(PageItems & { skipped: number }) | null> {
  try {
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const raw = content.items.filter((i): i is RawItem => typeof i === 'object' && i !== null && 'str' in i);
    const { items, skipped } = convertItems(raw, viewport);
    return { items, width: viewport.width ?? 612, skipped };
  } catch {
    return null;
  } finally {
    page.cleanup();
  }
}

/** Map pdfjs failures to a message that is safe to show the user. */
function readError(err: unknown): IngestError {
  const name = (err as { name?: string })?.name;
  const reason =
    name === 'PasswordException'
      ? 'it is password-protected'
      : name === 'InvalidPDFException'
        ? 'the file is damaged or is not a valid PDF'
        : 'the file is damaged or uses unsupported features';
  return new IngestError(`PDF could not be read: ${reason}`);
}

async function extractPages(buf: Buffer): Promise<(PageItems | null)[]> {
  const task = getDocument({
    data: new Uint8Array(buf), // copy: pdfjs transfers (detaches) the buffer it is given
    // No `isEvalSupported`: pdfjs-dist 6 removed the option together with the
    // eval-based font path it guarded (CVE-2024-4367); no eval code remains.
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0, // errors only; keeps pdfjs warnings out of logs and test output
    standardFontDataUrl: `${PDFJS_DIR}standard_fonts/`,
    cMapUrl: `${PDFJS_DIR}cmaps/`,
    cMapPacked: true,
    wasmUrl: `${PDFJS_DIR}wasm/`,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => undefined);
    throw readError(err);
  }
  try {
    if (doc.numPages < 1) throw new IngestError('PDF could not be read: it has no pages');
    const pages: (PageItems | null)[] = [];
    let skipped = 0;
    let unreadable = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      // One broken page must not fail the document: it counts as empty.
      const page = await doc.getPage(n).catch(() => null);
      const read = page ? await readPageItems(page as unknown as PageLike) : null;
      if (!read) unreadable++;
      skipped += read?.skipped ?? 0;
      pages.push(read);
    }
    if (skipped || unreadable) logger.warn({ skippedItems: skipped, unreadablePages: unreadable }, 'pdf text partially unreadable');
    return pages;
  } catch (err) {
    throw err instanceof IngestError ? err : readError(err);
  } finally {
    await task.destroy(); // also tears down the document and its fake worker
  }
}

/**
 * Parse a PDF into blocks with 1-based page numbers. Pages with fewer than
 * 20 non-whitespace characters, or whose content cannot be read, are counted
 * in `emptyPages` (the caller decides whether
 * the document looks scanned). Throws IngestError for encrypted or corrupt files.
 */
export async function parsePdf(buf: Buffer): Promise<Parsed> {
  if (buf.length === 0) throw new IngestError('PDF could not be read: the file is empty');
  const pages = await extractPages(buf);
  const emptyPages = pages.filter((p) => !p || p.items.reduce((n, it) => n + it.str.replace(/\s/g, '').length, 0) < MIN_PAGE_CHARS).length;
  // Text on near-empty pages (a scanner's page stamp) is still kept as blocks.
  const pageLines: Line[][] = pages.map((p) => (p ? orderLines(p.items, p.width) : []));
  const body = bodyFontSizeOf(pageLines);
  const perPage: Block[][] = pageLines.map((lines, i) => segmentPage(lines, i + 1, body));
  return { blocks: mergeContinuedTables(perPage), pageCount: pages.length, emptyPages };
}
