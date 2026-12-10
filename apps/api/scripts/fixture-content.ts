// Text written into the PDF fixtures by make-fixtures.ts. Tests import it so
// they can check the parser against exactly what the generator wrote.

export const TABLE_HEADER = ['Region', 'Q1', 'Q2', 'Q3', 'Q4'] as const;

const REGIONS = [
  'EMEA', 'APAC', 'LATAM', 'North America', 'Germany', 'France', 'United Kingdom', 'Spain',
  'Italy', 'Netherlands', 'Poland', 'Sweden', 'Norway', 'Denmark', 'Ireland', 'Portugal',
  'Japan', 'South Korea', 'India', 'Singapore', 'Australia', 'New Zealand', 'Indonesia', 'Vietnam',
  'Brazil', 'Mexico', 'Argentina', 'Chile', 'Colombia', 'Peru', 'Canada', 'United States',
  'South Africa', 'Nigeria', 'Kenya', 'Egypt', 'Morocco', 'Israel',
];

const fmt = (n: number): string => n.toLocaleString('en-US');

function quarterValues(i: number): number[] {
  if (i === 0) return [4812, 5034, 5377, 5921]; // EMEA: values pinned for the test
  const base = 900 + ((i * 7919) % 11_000);
  return [base, Math.round(base * 1.04), Math.round(base * 1.09), Math.round(base * 1.13)];
}

function buildRows(): string[][] {
  const values = REGIONS.map((_, i) => quarterValues(i));
  const rows = REGIONS.map((r, i) => [r, ...values[i]!.map(fmt)]);
  const totals = [0, 1, 2, 3].map((q) => values.reduce((s, v) => s + v[q]!, 0));
  rows.push(['Total', ...totals.map(fmt)]);
  // Growth versus the same quarter last year, as percentages.
  rows.push(['YoY growth', '4.2%', '5.1%', '-0.8%', '12.4%']);
  return rows;
}

/** 40 rows: 38 regions, a Total row and a YoY growth row with percentages. */
export const TABLE_ROWS: string[][] = buildRows();
export const ROWS_ON_PAGE_2 = 25;

export const INTRO_TITLE = 'Annual Operations Report';
export const INTRO_SENTENCE = 'This report summarises revenue performance across all sales regions for the fiscal year.';
export const INTRO_PARAGRAPHS = [
  `${INTRO_SENTENCE} It was prepared by the finance team for the board and covers every region where the company recorded sales during the year.`,
  'Figures are reported in thousands of US dollars and are unaudited. Regional totals may not add up exactly because of rounding, and currency effects have been removed using constant exchange rates throughout the period.',
  'Readers should treat the fourth quarter as provisional until the year-end close is complete. Any restatement will be published in the next edition of this report together with an explanation of the change.',
];
export const TABLE_LEAD_IN = 'The following table lists quarterly revenue for each region, followed by the company total and growth against the prior year.';
export const TABLE_TITLE = 'Quarterly revenue by region';
export const CLOSING_TITLE = 'Outlook';
export const CLOSING_PARAGRAPHS = [
  'Revenue grew in every quarter except the third, when demand in two of the largest markets softened. EMEA remained the largest region and finished the year with its strongest quarter on record.',
  'Next year the company expects growth of between 6% and 8%, driven mainly by APAC and North America. Investment in the LATAM sales organisation will continue at the current pace.',
];

export const TWO_COLUMN_TITLE = 'Field Notes on Coastal Erosion';
export const TWO_COLUMN_LEFT = [
  'Coastal erosion along the northern shore has accelerated over the past decade. Survey teams measured the cliff line at twelve fixed stations every spring and autumn.',
  'The fastest retreat was recorded near the old harbour wall, where the soft clay gives way quickly once the protective shingle is lost to winter storms.',
];
export const TWO_COLUMN_RIGHT = [
  'Planting marram grass on the dunes slowed the loss of sand at three stations. Volunteers maintained the fencing that keeps walkers away from the fragile slopes.',
  'The council will review the sea defence budget next year and decide whether to extend the rock armour beyond the harbour toward the caravan park.',
];

export const LABELS_TITLE = 'Employee Record';
export const LABELS_INTRO = 'The details below were confirmed by the human resources team during the onboarding review held last week.';
export const LABELS = [
  'Name: Alice Moreno',
  'Role: Data analyst',
  'Office: Lisbon',
  'Start date: 3 March 2024',
  'Manager: Priya Natarajan',
];
export const LABELS_OUTRO = 'Please report any corrections to the people operations mailbox within ten working days.';
