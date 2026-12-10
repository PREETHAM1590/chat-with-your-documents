// Generates the PDF fixtures used by the parser tests.
// Run from apps/api: npx tsx scripts/make-fixtures.ts
// Output is deterministic (fixed dates), so regenerating gives identical files.
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import * as C from './fixture-content';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');
const LEFT = 72;
const RIGHT = 540;
const WIDTH = RIGHT - LEFT;

type Doc = PDFKit.PDFDocument;

function newDoc(title: string): Doc {
  return new PDFDocument({
    size: 'LETTER',
    margins: { top: 72, bottom: 60, left: LEFT, right: 612 - RIGHT },
    info: { Title: title, Author: 'Fixture generator', CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
  });
}

function save(doc: Doc, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  return new Promise((resolve, reject) => {
    const out = createWriteStream(join(OUT, name));
    out.on('finish', () => resolve());
    out.on('error', reject);
    doc.pipe(out);
    doc.end();
  });
}

function footer(doc: Doc, page: number, total: number): void {
  const bottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0; // write inside the margin without triggering a new page
  doc.font('Helvetica').fontSize(8).text(`Page ${page} of ${total}`, LEFT, 760, { width: WIDTH, align: 'center', lineBreak: false });
  doc.page.margins.bottom = bottom;
}

function prose(doc: Doc, paragraphs: readonly string[], opts: { x?: number; width?: number; size?: number } = {}): void {
  doc.font('Helvetica').fontSize(opts.size ?? 11);
  for (const p of paragraphs) {
    doc.text(p, opts.x ?? LEFT, doc.y, { width: opts.width ?? WIDTH, align: 'justify' });
    doc.moveDown(0.8);
  }
}

function heading(doc: Doc, text: string, size: number): void {
  doc.font('Helvetica-Bold').fontSize(size).text(text, LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.5);
}

// Region column left-aligned; quarter columns right-aligned, like a real report.
const QUARTER_RIGHT_EDGES = [312, 388, 464, 540];
const ROW_HEIGHT = 16;

function tableRow(doc: Doc, cells: readonly string[], y: number, bold: boolean): void {
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
  doc.text(cells[0]!, LEFT, y, { lineBreak: false });
  cells.slice(1).forEach((c, i) => {
    doc.text(c, QUARTER_RIGHT_EDGES[i]! - doc.widthOfString(c), y, { lineBreak: false });
  });
}

function table(doc: Doc, rows: readonly string[][]): void {
  let y = doc.y;
  tableRow(doc, C.TABLE_HEADER, y, true);
  doc.moveTo(LEFT, y + 13).lineTo(RIGHT, y + 13).lineWidth(0.5).stroke();
  y += ROW_HEIGHT + 2;
  for (const r of rows) {
    tableRow(doc, r, y, false);
    y += ROW_HEIGHT;
  }
  doc.x = LEFT;
  doc.y = y + 10;
}

async function tableReport(): Promise<void> {
  const doc = newDoc('Annual Operations Report');
  heading(doc, C.INTRO_TITLE, 20);
  prose(doc, C.INTRO_PARAGRAPHS);
  footer(doc, 1, 3);

  doc.addPage();
  prose(doc, [C.TABLE_LEAD_IN]);
  heading(doc, C.TABLE_TITLE, 16);
  table(doc, C.TABLE_ROWS.slice(0, C.ROWS_ON_PAGE_2));
  footer(doc, 2, 3);

  doc.addPage();
  table(doc, C.TABLE_ROWS.slice(C.ROWS_ON_PAGE_2)); // header repeated on the continuation page
  doc.moveDown(1);
  heading(doc, C.CLOSING_TITLE, 14);
  prose(doc, C.CLOSING_PARAGRAPHS);
  footer(doc, 3, 3);
  await save(doc, 'table-report.pdf');
}

async function twoColumn(): Promise<void> {
  const doc = newDoc('Two column');
  doc.font('Helvetica-Bold').fontSize(18).text(C.TWO_COLUMN_TITLE, LEFT, 72, { width: WIDTH, align: 'center' });
  const top = doc.y + 16;
  doc.y = top;
  prose(doc, C.TWO_COLUMN_LEFT, { x: LEFT, width: 222, size: 10 });
  doc.y = top;
  prose(doc, C.TWO_COLUMN_RIGHT, { x: 318, width: 222, size: 10 });
  await save(doc, 'two-column.pdf');
}

async function blank(): Promise<void> {
  const doc = newDoc('Blank');
  // Shapes but no text, like a scan without OCR.
  doc.rect(100, 100, 400, 500).lineWidth(1).stroke();
  doc.addPage();
  doc.circle(306, 396, 120).fill('#cccccc');
  await save(doc, 'blank.pdf');
}

async function labels(): Promise<void> {
  const doc = newDoc('Labels');
  heading(doc, C.LABELS_TITLE, 16);
  prose(doc, [C.LABELS_INTRO]);
  doc.font('Helvetica').fontSize(11);
  for (const l of C.LABELS) doc.text(l, LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.8);
  prose(doc, [C.LABELS_OUTRO]);
  await save(doc, 'labels.pdf');
}

async function encrypted(): Promise<void> {
  const doc = new PDFDocument({
    size: 'LETTER',
    userPassword: 'fixture-only',
    ownerPassword: 'fixture-only-owner',
    info: { Title: 'Encrypted', CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
  });
  doc.font('Helvetica').fontSize(11).text('This text is behind a password.', LEFT, 72);
  await save(doc, 'encrypted.pdf');
}

/** A scan without OCR, except for a short page stamp the scanner added. */
async function stampedScan(): Promise<void> {
  const doc = newDoc('Stamped scan');
  doc.rect(100, 100, 400, 500).fill('#dddddd');
  footer(doc, 1, 2);
  doc.addPage();
  doc.rect(100, 100, 400, 500).fill('#dddddd');
  footer(doc, 2, 2);
  await save(doc, 'stamped-scan.pdf');
}

await tableReport();
await encrypted();
await stampedScan();
await twoColumn();
await blank();
await labels();
console.log(`fixtures written to ${OUT}`);
