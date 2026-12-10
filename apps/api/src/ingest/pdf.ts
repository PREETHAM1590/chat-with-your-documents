import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { orderLines, type PdfTextItem } from './lines';
import { mergeContinuedTables, segmentPage } from './tables';
import { IngestError, type Block, type Parsed } from './types';

// Font metrics and CMaps ship with pdfjs-dist; without them pdfjs logs
// warnings and text in non-Latin (CMap-encoded) fonts can come out empty.
const PDFJS_DIR = `${dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')).replace(/\\/g, '/')}/`;

type PageItems = { items: PdfTextItem[]; width: number };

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

async function extractPages(buf: Buffer): Promise<PageItems[]> {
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
    const pages: PageItems[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const it of content.items) {
        if (!('str' in it) || it.str === '') continue;
        const t = it.transform as number[];
        // Viewport coordinates: origin top-left, page rotation and crop box applied.
        const [x, y] = viewport.convertToViewportPoint(t[4]!, t[5]!) as [number, number];
        const fontSize = Math.hypot(t[2]!, t[3]!) || Math.hypot(t[0]!, t[1]!);
        items.push({ str: it.str, x, y, width: it.width, fontSize });
      }
      pages.push({ items, width: viewport.width });
      page.cleanup();
    }
    return pages;
  } catch (err) {
    throw err instanceof IngestError ? err : readError(err);
  } finally {
    await task.destroy(); // also tears down the document and its fake worker
  }
}

/** Most common font size, weighted by characters: the size of body text. */
function bodyFontSize(pages: PageItems[]): number {
  const weight = new Map<number, number>();
  for (const p of pages) {
    for (const it of p.items) {
      const size = Math.round(it.fontSize * 2) / 2;
      weight.set(size, (weight.get(size) ?? 0) + it.str.trim().length);
    }
  }
  let best = 0;
  let bestWeight = -1;
  for (const [size, w] of weight) {
    if (w > bestWeight) [best, bestWeight] = [size, w];
  }
  return best || 10;
}

/**
 * Parse a PDF into blocks with 1-based page numbers. Pages without
 * extractable text are counted in `emptyPages` (the caller decides whether
 * the document looks scanned). Throws IngestError for encrypted or corrupt files.
 */
export async function parsePdf(buf: Buffer): Promise<Parsed> {
  if (buf.length === 0) throw new IngestError('PDF could not be read: the file is empty');
  const pages = await extractPages(buf);
  const body = bodyFontSize(pages);
  let emptyPages = 0;
  const perPage: Block[][] = pages.map((p, i) => {
    if (!p.items.some((it) => it.str.trim() !== '')) {
      emptyPages++;
      return [];
    }
    return segmentPage(orderLines(p.items, p.width), i + 1, body);
  });
  return { blocks: mergeContinuedTables(perPage), pageCount: pages.length, emptyPages };
}
