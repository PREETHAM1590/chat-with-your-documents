// Generates the three PDFs of the eval corpus (the .md/.txt files are checked in as-is).
// Run from apps/api: npx tsx eval/make-corpus.ts   (output is deterministic: fixed dates)
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'docs');
const FIXED = new Date('2026-01-01T00:00:00Z');
type Doc = PDFKit.PDFDocument;

const newDoc = (title: string): Doc =>
  new PDFDocument({
    size: 'LETTER',
    margins: { top: 72, bottom: 60, left: 72, right: 72 },
    info: { Title: title, Author: 'Eval corpus generator', CreationDate: FIXED, ModDate: FIXED },
  });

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

/** Numeric grid table, right-aligned numbers (same look as an exported spreadsheet). */
function grid(doc: Doc, header: string[], rows: string[][], rightEdges: number[]): void {
  let y = doc.y;
  const row = (cells: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
    doc.text(cells[0]!, 72, y, { lineBreak: false });
    cells.slice(1).forEach((c, i) => doc.text(c, rightEdges[i]! - doc.widthOfString(c), y, { lineBreak: false }));
    y += 16;
  };
  row(header, true);
  doc.moveTo(72, y - 2).lineTo(540, y - 2).lineWidth(0.5).stroke();
  for (const r of rows) row(r, false);
  doc.x = 72;
  doc.y = y + 10;
}

const fmt = (n: number) => n.toLocaleString('en-US');

async function acmeReport(): Promise<void> {
  const regions: [string, number[]][] = [
    ['North America', [4812, 5106, 5390, 6021]],
    ['EMEA', [3274, 3310, 3498, 3902]],
    ['APAC', [2145, 2388, 2611, 2975]],
    ['Latin America', [912, 987, 1044, 1203]],
  ];
  const totals = [0, 1, 2, 3].map((i) => regions.reduce((s, [, v]) => s + v[i]!, 0));
  const doc = newDoc('Acme Quarterly Report');
  doc.font('Helvetica-Bold').fontSize(18).text('Acme Corp Annual Operations Report', 72, 72);
  doc.moveDown(0.6).font('Helvetica').fontSize(11);
  doc.text(
    'This report summarises revenue performance by sales region for the fiscal year and the change in headcount across departments. All revenue figures are in thousands of US dollars.',
    { width: 468, align: 'justify' },
  );
  doc.moveDown(1).font('Helvetica-Bold').fontSize(13).text('Quarterly revenue by region (USD thousands)');
  doc.moveDown(0.5);
  grid(
    doc,
    ['Region', 'Q1', 'Q2', 'Q3', 'Q4'],
    [...regions.map(([n, v]) => [n, ...v.map(fmt)]), ['Total', ...totals.map(fmt)]],
    [330, 390, 450, 510].map((x) => x),
  );
  doc.font('Helvetica').fontSize(11).text(
    'North America remained the largest region in every quarter. Growth was strongest in APAC, where revenue rose steadily through the year.',
    72,
    doc.y,
    { width: 468, align: 'justify' },
  );
  doc.addPage();
  doc.font('Helvetica-Bold').fontSize(13).text('Headcount by department', 72, 72);
  doc.moveDown(0.5);
  grid(
    doc,
    ['Department', 'Start of year', 'Year-end headcount', 'Attrition %'],
    [
      ['Engineering', '142', '168', '6.1%'],
      ['Sales', '88', '97', '11.4%'],
      ['Support', '61', '64', '9.8%'],
      ['Finance', '19', '20', '3.2%'],
    ],
    [320, 430, 540].map((x) => x),
  );
  doc.font('Helvetica').fontSize(11).text(
    'Sales saw the highest turnover, which management attributes to the competitive hiring market. The company plans to open a second support centre next year.',
    72,
    doc.y,
    { width: 468, align: 'justify' },
  );
  await save(doc, 'acme-quarterly-report.pdf');
}

/** Office-export newsletter: running header + footer, title banner, two text columns, two pages. */
async function newsletter(): Promise<void> {
  const doc = newDoc('Facilities Newsletter');
  const chrome = (page: number) => {
    const b = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor('#666666');
    doc.text('Northstar Facilities Newsletter - Autumn edition', 72, 40, { width: 468, align: 'right', lineBreak: false });
    doc.text(`Page ${page} of 2`, 72, 760, { width: 468, align: 'center', lineBreak: false });
    doc.fillColor('black');
    doc.page.margins.bottom = b;
  };
  const colText = (paras: string[], x: number, y: number) => {
    doc.y = y;
    for (const p of paras) {
      doc.font('Helvetica').fontSize(10).text(p, x, doc.y, { width: 222, align: 'justify' });
      doc.moveDown(0.7);
    }
  };
  chrome(1);
  doc.font('Helvetica-Bold').fontSize(20).text('Facilities Newsletter', 72, 72, { width: 468, align: 'center' });
  const top = doc.y + 14;
  colText(
    [
      'Office move. The Amsterdam team will move to the new building on Harbour Street on 14 October. Moving boxes will be delivered to every desk on 7 October, and all boxes must be labelled with your name and new floor.',
      'Parking. The underground car park at the new building has 120 spaces. Spaces are allocated by lottery, and bicycle racks are available for everyone near the main entrance.',
      'Quiet floors. The fourth floor is a quiet zone where calls and meetings are not allowed. Use the booths on the third floor for private calls.',
    ],
    72,
    top,
  );
  colText(
    [
      'Cafeteria. The cafeteria is open from 8:00 to 15:30 on weekdays, with hot lunch served between 11:30 and 13:30. Coffee and snacks are available until it closes.',
      'Recycling. Please separate paper, plastic and glass. The bins in each kitchen are colour coded, and batteries must be handed in at reception instead of the general waste.',
      'Visitors. Guests must be registered at reception in advance and wear a visitor badge at all times. Visitors may not be left unaccompanied on any floor.',
    ],
    318,
    top,
  );
  doc.addPage();
  chrome(2);
  doc.font('Helvetica-Bold').fontSize(14).text('Sustainability corner', 72, 72);
  const t2 = doc.y + 10;
  colText(
    [
      'Energy. Lights on the empty floors switch off automatically after 20:00. The new building is heated with district heating and has solar panels on the roof.',
      'Water. Tap water is filtered and chilled on every floor, so single-use plastic bottles are no longer stocked in the kitchens.',
    ],
    72,
    t2,
  );
  colText(
    [
      'Commuting. Employees who cycle to work can claim 0.25 euros per kilometre. Public transport passes are reimbursed in full when bought through the finance portal.',
      'Feedback. Send suggestions for the next edition to the facilities mailbox.',
    ],
    318,
    t2,
  );
  await save(doc, 'facilities-newsletter.pdf');
}

/** Two-column risk register whose cells are full sentences, with ruled rows. */
async function riskRegister(): Promise<void> {
  const rows: [string, string][] = [
    [
      'The main freight supplier could fail to deliver during peak season.',
      'We keep a contract with a second freight supplier and hold four weeks of safety stock in the regional warehouse.',
    ],
    [
      'Customer data could be lost after a database failure.',
      'Backups run every night and are copied to a second region, and the restore procedure is tested once per quarter.',
    ],
    [
      'Key engineers could leave the company at the same time.',
      'Every critical system has two named owners, and knowledge is shared through written runbooks and pair rotations.',
    ],
    [
      'A change in exchange rates could reduce margins on European sales.',
      'Finance hedges at least 60 percent of expected euro revenue using forward contracts.',
    ],
    [
      'A cyber attack could take the order system offline.',
      'The order system sits behind a web application firewall, and an incident response retainer with an external firm is in place.',
    ],
    [
      'New regulation could delay the launch of the payments feature.',
      'Legal reviews upcoming rules every month, and the launch plan includes a buffer of six weeks.',
    ],
  ];
  const doc = newDoc('Project Risk Register');
  doc.font('Helvetica-Bold').fontSize(18).text('Project Risk Register', 72, 72);
  doc.moveDown(0.5).font('Helvetica').fontSize(11).text('The table below lists the main project risks and how each one is handled.', { width: 468 });
  doc.moveDown(1);
  const X = [72, 306];
  const W = 218;
  let y = doc.y;
  const drawRow = (a: string, b: string, bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
    const h = Math.max(doc.heightOfString(a, { width: W }), doc.heightOfString(b, { width: W })) + 10;
    doc.text(a, X[0]! + 4, y + 5, { width: W });
    doc.text(b, X[1]! + 4, y + 5, { width: W });
    doc.rect(X[0]!, y, 234, h).rect(X[1]!, y, 234, h).lineWidth(0.5).stroke();
    y += h;
  };
  drawRow('Risk', 'Mitigation', true);
  for (const [a, b] of rows) drawRow(a, b, false);
  await save(doc, 'risk-register.pdf');
}

await acmeReport();
await newsletter();
await riskRegister();
console.log('wrote PDFs to', OUT);
