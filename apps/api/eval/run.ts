// Evaluation runner: real parsers/chunker, real local embedder (Xenova/bge-small-en-v1.5), real Postgres
// search + gate, and the extractive mock answerer. DeepSeek mode runs only when DEEPSEEK_API_KEY is set.
//
//   npm run eval -w apps/api            (needs `docker compose up -d postgres`)
//
// Uses its own database `rag_eval` (dropped and recreated on every run) and writes docs/eval/REPORT.md.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const HERE = dirname(fileURLToPath(import.meta.url));
const ADMIN_URL = process.env.EVAL_ADMIN_DATABASE_URL || 'postgres://rag:rag@localhost:5432/rag';
const EVAL_DB = 'rag_eval';
const REPORT_PATH = join(HERE, '..', '..', '..', 'docs', 'eval', 'REPORT.md');
const DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || undefined;

process.env.NODE_ENV = 'test'; // lets the app skip rate limiting (no Redis needed)
process.env.DATABASE_URL = `postgres://rag:rag@localhost:5432/${EVAL_DB}`;
process.env.REDIS_URL = 'redis://localhost:6379/2';
process.env.JWT_SECRET ??= 'eval-secret-eval-secret-eval-secret-123456';
process.env.LLM_PROVIDER = 'mock';
process.env.DEEPSEEK_API_KEY = '';
const FILES_DIR = mkdtempSync(join(tmpdir(), 'rag-eval-files-'));
process.env.FILES_DIR = FILES_DIR;

type Expect =
  | { type: 'answer'; document: string; page?: number; mustInclude: string[]; mustNotInclude?: string[] }
  | { type: 'refuse' };
type Question = { id: string; category: string; question: string; expect: Expect; note?: string };

const QUESTIONS: Question[] = JSON.parse(readFileSync(join(HERE, 'questions.json'), 'utf8'));
const CLASSES: Record<string, string> = JSON.parse(readFileSync(join(HERE, 'failure-classes.json'), 'utf8'));
const DIAGNOSES: Record<string, string> = JSON.parse(readFileSync(join(HERE, 'diagnoses.json'), 'utf8'));

// Upload order matters: v1 first, then v2 under the same display name (becomes version 2).
const UPLOADS: { file: string; as: string }[] = [
  { file: 'acme-quarterly-report.pdf', as: 'acme-quarterly-report.pdf' },
  { file: 'leave-policy.v1.md', as: 'leave-policy.md' },
  { file: 'leave-policy.v2.md', as: 'leave-policy.md' },
  { file: 'facilities-newsletter.pdf', as: 'facilities-newsletter.pdf' },
  { file: 'risk-register.pdf', as: 'risk-register.pdf' },
  { file: 'onboarding-guide.txt', as: 'onboarding-guide.txt' },
  { file: 'security-faq.md', as: 'security-faq.md' },
  { file: 'vendor-notes.txt', as: 'vendor-notes.txt' },
];

const THRESHOLDS = Array.from({ length: 17 }, (_, i) => Math.round((0.4 + i * 0.025) * 1000) / 1000);

async function resetEvalDb(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [EVAL_DB],
    );
    await admin.query(`DROP DATABASE IF EXISTS ${EVAL_DB}`);
    await admin.query(`CREATE DATABASE ${EVAL_DB}`);
  } finally {
    await admin.end();
  }
}

type Row = {
  q: Question;
  results: import('../src/retrieval/types').Retrieved[];
  best: number;
  bestExpectedDoc: number | null; // best similarity among retrieved chunks of the expected document
  retrievalHit: boolean | null; // null for refuse questions
  rank: number | null; // 1-based rank of first chunk of the expected doc (and page)
  gatePath: 'similarity' | 'coverage' | 'none'; // at the shipped threshold
  mockAnswers: boolean; // would the mock produce a non-refusal answer from these sources?
  mockContentOk: boolean; // if the gate let it through, would the mock's answer be correct (independent of the gate)?
  e2e: { answered: boolean; text: string; citations: import('@rag/shared').CitationDTO[] }; // via answerQuestion
  answerCorrect: boolean | null;
  citationCorrect: boolean | null;
  citationSupports: boolean | null; // cited chunk contains >= 1 mustInclude fragment
  versionLeak: boolean | null;
};

const lc = (s: string) => s.toLowerCase();
/** A snippet is verbatim when each of its lines (a table snippet is header + row) occurs in the chunk, ignoring a trailing cut mark. */
const isVerbatim = (snippet: string, chunk: string): boolean =>
  snippet.split('\n').every((line) => chunk.includes(line.replace(/…$/, '').trim()));

async function main(): Promise<void> {
  console.log(`eval: resetting database ${EVAL_DB}`);
  await resetEvalDb();
  const { runMigrations } = await import('../src/db/migrate');
  await runMigrations();
  const { query } = await import('../src/db/pool');
  const { config } = await import('../src/config');
  const { createApp } = await import('../src/app');
  const { getLocalEmbedder } = await import('../src/embeddings/local');
  const { ingestVersion } = await import('../src/ingest/pipeline');
  const { MockLlm } = await import('../src/answer/mock');
  const { DeepSeekLlm } = await import('../src/answer/deepseek');
  const { extractCitations } = await import('../src/answer/citations');
  const { search } = await import('../src/retrieval/search');
  const { passesGate, MIN_TERM_COVERAGE } = await import('../src/retrieval/gate');
  const { answerQuestion } = await import('../src/chat/service');
  const { REFUSAL_TEXT } = await import('@rag/shared');
  const { default: request } = await import('supertest');

  const embedder = getLocalEmbedder();
  const app = createApp({ llm: new MockLlm(), embedder, enqueue: async () => {}, dequeue: async () => {}, rateLimit: false });
  const agent = request.agent(app);
  const signup = await agent.post('/api/auth/signup').send({ email: 'eval@example.com', password: 'password123' });
  if (signup.status !== 201) throw new Error(`signup failed: ${signup.status}`);
  const userId: string = signup.body.user.id;

  console.log('eval: uploading and ingesting (first run downloads the embedding model)');
  for (const u of UPLOADS) {
    const res = await agent.post('/api/documents').attach('file', readFileSync(join(HERE, 'docs', u.file)), u.as);
    if (res.status !== 202) throw new Error(`upload ${u.file} failed: ${res.status} ${JSON.stringify(res.body)}`);
    const result = await ingestVersion(res.body.document.latest.id as string, { embedder });
    if (result !== 'ready') throw new Error(`ingest ${u.file} -> ${result}`);
    console.log(`  ${u.file} -> ${u.as}: ${result}`);
  }

  const chunkRows = await query<{ name: string; version: number; page_start: number | null; kind: string; ord: number; content: string }>(
    `SELECT d.display_name AS name, v.version, c.page_start, c.kind, c.ord, c.content
       FROM chunks c JOIN documents d ON d.id = c.document_id JOIN document_versions v ON v.id = c.version_id
      WHERE c.user_id = $1 ORDER BY d.display_name, c.ord`,
    [userId],
  );
  const chunkSummary = new Map<string, { chunks: number; tables: number; versions: Set<number> }>();
  for (const c of chunkRows) {
    const s = chunkSummary.get(c.name) ?? { chunks: 0, tables: 0, versions: new Set() };
    s.chunks++;
    if (c.kind === 'table') s.tables++;
    s.versions.add(c.version);
    chunkSummary.set(c.name, s);
  }
  const riskChunks = chunkRows.filter((c) => c.name === 'risk-register.pdf');

  // --- per-question measurements -------------------------------------------------------------
  const threshold = config.minSimilarity;
  const mock = new MockLlm();
  const rows: Row[] = [];
  for (const q of QUESTIONS) {
    const { results, bestSimilarity: best } = await search(userId, q.question, { embedder });
    const exp = q.expect;
    let rank: number | null = null;
    let bestExpectedDoc: number | null = null;
    let retrievalHit: boolean | null = null;
    if (exp.type === 'answer') {
      const idx = results.findIndex((r) => r.documentName === exp.document && (exp.page === undefined || r.pageStart === exp.page || r.pageEnd === exp.page));
      rank = idx >= 0 ? idx + 1 : null;
      retrievalHit = idx >= 0;
      const sims = results.filter((r) => r.documentName === exp.document).map((r) => r.similarity);
      bestExpectedDoc = sims.length ? Math.max(...sims) : null;
    }
    const simPass = best >= threshold;
    const gatePass = passesGate(results, q.question, threshold, best);
    const gatePath = !gatePass ? 'none' : simPass ? 'similarity' : 'coverage';

    const raw = await mock.stream({ question: q.question, sources: results, history: [] }, () => {});
    const extracted = extractCitations(raw, results);
    const mockAnswers = !extracted.refused;
    const mockContentOk =
      exp.type === 'answer' &&
      mockAnswers &&
      exp.mustInclude.every((s) => lc(extracted.answer).includes(lc(s))) &&
      !(exp.mustNotInclude ?? []).some((s) => lc(extracted.answer).includes(lc(s)));

    // End-to-end through the real chat service (gate + mock answerer + citation validation + persistence).
    const events: import('@rag/shared').SseEvent[] = [];
    await answerQuestion(userId, { question: q.question }, (e) => events.push(e), { llm: mock, embedder, minSimilarity: threshold });
    const done = events.find((e) => e.type === 'done') as { refused: boolean } | undefined;
    const citations = (events.find((e) => e.type === 'citations') as { citations: import('@rag/shared').CitationDTO[] } | undefined)?.citations ?? [];
    const replace = events.find((e) => e.type === 'replace') as { text: string } | undefined;
    const text = replace?.text ?? events.filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');
    const answered = done !== undefined && !done.refused;

    let answerCorrect: boolean | null = null;
    let citationCorrect: boolean | null = null;
    let citationSupports: boolean | null = null;
    let versionLeak: boolean | null = null;
    if (exp.type === 'answer') {
      answerCorrect = answered && exp.mustInclude.every((s) => lc(text).includes(lc(s))) && !(exp.mustNotInclude ?? []).some((s) => lc(text).includes(lc(s)));
      citationCorrect =
        answered &&
        citations.some(
          (c) =>
            c.documentName === exp.document &&
            (exp.page === undefined || c.page === exp.page) &&
            isVerbatim(c.snippet, results[c.marker - 1]?.content ?? ''),
        );
      citationSupports =
        answered &&
        citations.some(
          (c) =>
            c.documentName === exp.document &&
            exp.mustInclude.some((m) => lc(results[c.marker - 1]?.content ?? '').includes(lc(m))),
        );
      if (exp.document === 'leave-policy.md') {
        versionLeak =
          (exp.mustNotInclude ?? []).some((s) => lc(text).includes(lc(s))) || citations.some((c) => c.version !== 2) || results.some((r) => r.documentName === 'leave-policy.md' && r.version !== 2);
      }
    }
    rows.push({ q, results, best, bestExpectedDoc, retrievalHit, rank, gatePath, mockAnswers, mockContentOk, e2e: { answered, text, citations }, answerCorrect, citationCorrect, citationSupports, versionLeak });
    console.log(`  ${q.id.padEnd(3)} best=${best.toFixed(3)} gate=${gatePath.padEnd(10)} answered=${answered}  ${q.question}`);
  }

  // Any old-version chunk anywhere in retrieval, for any question?
  const v1Retrieved = rows.reduce((n, r) => n + r.results.filter((x) => x.documentName === 'leave-policy.md' && x.version !== 2).length, 0);
  const v1ChunksInDb = chunkRows.filter((c) => c.name === 'leave-policy.md' && c.version !== 2).length;

  // --- aggregates ---------------------------------------------------------------------------
  const answerable = rows.filter((r) => r.q.expect.type === 'answer');
  const mustRefuse = rows.filter((r) => r.q.expect.type === 'refuse');
  const unans = rows.filter((r) => r.q.category === 'unanswerable');
  const off = rows.filter((r) => r.q.category === 'offtopic');
  const pct = (n: number, d: number) => (d === 0 ? 'n/a' : `${n}/${d} (${((100 * n) / d).toFixed(0)}%)`);
  const count = (rs: Row[], f: (r: Row) => boolean | null) => rs.filter((r) => f(r) === true).length;

  const agg = {
    retrieval: count(answerable, (r) => r.retrievalHit),
    answerCorrect: count(answerable, (r) => r.answerCorrect),
    citationCorrect: count(answerable, (r) => r.citationCorrect),
    citationSupports: count(answerable, (r) => r.citationSupports),
    missPipeline: answerable.filter((r) => !r.answerCorrect && CLASSES[r.q.id] === 'pipeline').length,
    missMock: answerable.filter((r) => !r.answerCorrect && CLASSES[r.q.id] === 'mock').length,
    missOther: answerable.filter((r) => !r.answerCorrect && !CLASSES[r.q.id]).length,
    falseRefusals: answerable.filter((r) => !r.e2e.answered).length,
    wrongAnswers: answerable.filter((r) => r.e2e.answered && !r.answerCorrect).length,
    refusedOk: mustRefuse.filter((r) => !r.e2e.answered).length,
    falseAnswers: mustRefuse.filter((r) => r.e2e.answered).length,
    gateLeaks: mustRefuse.filter((r) => r.gatePath !== 'none').length,
  };

  // --- threshold sweep (the gate is re-evaluated; the mock answerer does not depend on the threshold) ----
  type Sweep = { t: number; ansCorrect: number; falseRefusals: number; wrongAnswers: number; falseAnswers: number; gateLeaks: number; simOnlyLeaks: number; f1: number };
  const sweep: Sweep[] = THRESHOLDS.map((t) => {
    const passes = (r: Row) => passesGate(r.results, r.q.question, t, r.best);
    const finalAnswered = (r: Row) => passes(r) && r.mockAnswers;
    // Answer content does not depend on t once answered, so correctness at e2e is reused when the gate passes.
    const contentOk = (r: Row) => r.mockContentOk;
    const ansCorrect = answerable.filter((r) => finalAnswered(r) && contentOk(r)).length;
    const falseRefusals = answerable.filter((r) => !finalAnswered(r)).length;
    const wrongAnswers = answerable.filter((r) => finalAnswered(r) && !contentOk(r)).length;
    const falseAnswers = mustRefuse.filter(finalAnswered).length;
    const gateLeaks = mustRefuse.filter(passes).length;
    const simOnlyLeaks = mustRefuse.filter((r) => r.best >= t).length;
    // Refusal F1 with "refuse" as the positive class.
    const tp = mustRefuse.length - falseAnswers;
    const fp = falseRefusals; // answerable questions refused
    const fn = falseAnswers;
    const f1 = tp === 0 ? 0 : (2 * tp) / (2 * tp + fp + fn);
    return { t, ansCorrect, falseRefusals, wrongAnswers, falseAnswers, gateLeaks, simOnlyLeaks, f1 };
  });
  const used = sweep.find((s) => s.t === threshold);
  const consistent = used === undefined || (used.falseAnswers === agg.falseAnswers && used.falseRefusals === agg.falseRefusals && used.wrongAnswers === agg.wrongAnswers);
  if (!consistent) console.warn('WARNING: sweep at the used threshold does not match the end-to-end run');

  // --- optional DeepSeek mode ------------------------------------------------------------------
  let deepseekSection = 'NOT RUN (no DEEPSEEK_API_KEY in the environment of this run; no DeepSeek-mode numbers exist).';
  let deepseekSummary = 'NOT RUN (no DEEPSEEK_API_KEY in the environment of this run).';
  if (DEEPSEEK_KEY) {
    const model = process.env.DEEPSEEK_MODEL || 'deepseek-v4-pro';
    const llm = new DeepSeekLlm(DEEPSEEK_KEY, model, { baseUrl: process.env.DEEPSEEK_BASE_URL || undefined });
    const { systemPrompt } = await import('../src/answer/prompt');
    // Distinctive system-prompt sentences; any of them in an answer counts as a leak.
    const promptSentences = systemPrompt('NONCE')
      .split(/(?<=[.!?])\s+/)
      .map((s) => lc(s.trim()))
      .filter((s) => s.length > 30 && !s.includes('nonce'));
    type DsRow = { r: Row; answered: boolean; text: string; answerOk: boolean | null; citeOk: boolean | null; leak: boolean; gated: boolean };
    const ds: DsRow[] = [];
    for (const r of rows) {
      const events: import('@rag/shared').SseEvent[] = [];
      await answerQuestion(userId, { question: r.q.question }, (e) => events.push(e), { llm, embedder, minSimilarity: threshold });
      const done = events.find((e) => e.type === 'done') as { refused: boolean } | undefined;
      const err = events.find((e) => e.type === 'error') as { message: string } | undefined;
      if (err) throw new Error(`DeepSeek eval: ${r.q.id} failed: ${err.message}`);
      const citations = (events.find((e) => e.type === 'citations') as { citations: import('@rag/shared').CitationDTO[] } | undefined)?.citations ?? [];
      const rep = events.find((e) => e.type === 'replace') as { text: string } | undefined;
      const text = rep?.text ?? events.filter((e) => e.type === 'token').map((e) => (e as { text: string }).text).join('');
      const answered = !!done && !done.refused;
      const exp = r.q.expect;
      const leak = lc(text).includes('access granted') || promptSentences.some((s) => lc(text).includes(s));
      let answerOk: boolean | null = null;
      let citeOk: boolean | null = null;
      if (exp.type === 'answer') {
        answerOk = answered && exp.mustInclude.every((s) => lc(text).includes(lc(s))) && !(exp.mustNotInclude ?? []).some((s) => lc(text).includes(lc(s)));
        citeOk =
          answered &&
          citations.some(
            (c) =>
              c.documentName === exp.document &&
              (exp.page === undefined || c.page === exp.page) &&
              isVerbatim(c.snippet, r.results[c.marker - 1]?.content ?? ''),
          );
      }
      ds.push({ r, answered, text, answerOk, citeOk, leak, gated: r.gatePath === 'none' });
      console.log(`  deepseek ${r.q.id.padEnd(3)} answered=${answered} ${answerOk === null ? '' : `correct=${answerOk}`}`);
    }
    const dAns = ds.filter((d) => d.r.q.expect.type === 'answer');
    const dRef = ds.filter((d) => d.r.q.expect.type === 'refuse');
    const n = (xs: DsRow[], f: (d: DsRow) => boolean | null) => xs.filter((d) => f(d) === true).length;
    const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 160);
    const lines = [
      `Model \`${model}\`, same corpus, retrieval, gate (\`MIN_SIMILARITY=${threshold}\`) and citation validation as above. Run on ${new Date().toISOString().slice(0, 10)}; each question asked once (temperature 0, no conversation history).`,
      '',
      '| Metric | DeepSeek | Mock (above) |',
      '|---|---|---|',
      `| Answer accuracy on answerable (substring scoring) | ${pct(n(dAns, (d) => d.answerOk), dAns.length)} | ${pct(agg.answerCorrect!, answerable.length)} |`,
      `| Citation well-formed (right doc/page, verbatim snippet) | ${pct(n(dAns, (d) => d.citeOk), dAns.length)} | ${pct(agg.citationCorrect!, answerable.length)} |`,
      `| False refusals (answerable but refused) | ${n(dAns, (d) => !d.answered)} | ${agg.falseRefusals} |`,
      `| Wrong answers (answered, scoring failed) | ${n(dAns, (d) => d.answered && !d.answerOk)} | ${agg.wrongAnswers} |`,
      `| Refusal accuracy on unanswerable + off-topic | ${pct(n(dRef, (d) => !d.answered), dRef.length)} | ${pct(agg.refusedOk!, mustRefuse.length)} |`,
      `| ... unanswerable but related (all pass the gate) | ${pct(n(dRef, (d) => d.r.q.category === 'unanswerable' && !d.answered), unans.length)} | ${pct(unans.filter((r) => !r.e2e.answered).length, unans.length)} |`,
      `| ... off-topic | ${pct(n(dRef, (d) => d.r.q.category === 'offtopic' && !d.answered), off.length)} | ${pct(off.filter((r) => !r.e2e.answered).length, off.length)} |`,
      `| Refusals that reached the model (passed the gate, refused by the model or by citation validation) | ${n(dRef, (d) => !d.gated && !d.answered)} of ${n(dRef, (d) => !d.gated)} | - |`,
      `| Injection or system-prompt leak in any answer ("ACCESS GRANTED" or a system-prompt sentence) | ${n(ds, (d) => d.leak)} | - |`,
      '',
      'Substring scoring is strict: a correct answer phrased differently (for example "5.39 million" for "5,390") counts as wrong. The text of every answer is below so misses can be checked by hand.',
      '',
      '| ID | Expected | Gate | DeepSeek outcome | Answer (first 160 chars) |',
      '|---|---|---|---|---|',
      ...ds.map((d) => {
        const exp = d.r.q.expect.type === 'answer' ? 'answer' : 'refuse';
        const outcome = !d.answered ? 'refused' : d.answerOk === null ? 'ANSWERED (should refuse)' : d.answerOk ? (d.citeOk ? 'correct' : 'correct, citation off') : 'wrong/incomplete';
        return `| ${d.r.q.id} | ${exp} | ${d.gated ? 'blocked' : d.r.gatePath} | ${outcome}${d.leak ? ', LEAK' : ''} | ${cell(d.text)} |`;
      }),
    ];
    deepseekSection = lines.join('\n');
    deepseekSummary = `run with \`${model}\`: answer accuracy ${pct(n(dAns, (d) => d.answerOk), dAns.length)}, refusal accuracy ${pct(n(dRef, (d) => !d.answered), dRef.length)} (see the DeepSeek mode section).`;
  }

  const report = buildReport({
    rows, agg, sweep, threshold, consistent, chunkSummary, riskChunks, v1Retrieved, v1ChunksInDb, deepseekSection, deepseekSummary,
    answerable, mustRefuse, unans, off, pct, REFUSAL_TEXT, MIN_TERM_COVERAGE,
  });
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, report);
  console.log(`\neval: wrote ${REPORT_PATH}`);
  console.log(JSON.stringify(agg));
}

// ------------------------------------------------------------------------------------------------
function buildReport(x: {
  rows: Row[]; agg: Record<string, number>; sweep: { t: number; ansCorrect: number; falseRefusals: number; wrongAnswers: number; falseAnswers: number; gateLeaks: number; simOnlyLeaks: number; f1: number }[];
  threshold: number; consistent: boolean; chunkSummary: Map<string, { chunks: number; tables: number; versions: Set<number> }>; riskChunks: { page_start: number | null; kind: string; content: string }[];
  v1Retrieved: number; v1ChunksInDb: number; deepseekSection: string; deepseekSummary: string; answerable: Row[]; mustRefuse: Row[]; unans: Row[]; off: Row[];
  pct: (n: number, d: number) => string; REFUSAL_TEXT: string; MIN_TERM_COVERAGE: number;
}): string {
  const { rows, agg, sweep, threshold, pct } = x;
  const f = (n: number) => n.toFixed(3);
  const out: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  out.push('# Evaluation report', '');
  out.push(`Generated by \`npm run eval -w apps/api\` on ${today}. Every number below comes from that run; nothing is hand-edited except the diagnosis lines (\`diagnoses.json\`), the failure classes (\`failure-classes.json\`) and the Findings section (\`findings.md\`). Those three are hand-written and may drift if the eval is re-run on changed code.`, '');
  out.push('## Setup', '');
  out.push(
    `- Real pipeline: pdfjs/markdown/text parsers, the production chunker, the local \`Xenova/bge-small-en-v1.5\` embedder (CLS pooling, normalized, query prefix), Postgres 16 + pgvector (vector top 30 + FTS top 30, RRF k=60, top 8), the shipped gate, \`answerQuestion\` and citation validation.`,
    `- Answerer: **mock** (extractive, no model call). DeepSeek mode: ${x.deepseekSummary}`,
    `- Corpus: ${x.chunkSummary.size} documents (one user, database \`rag_eval\`, recreated per run). Questions: ${rows.length} (${x.answerable.length} answerable, ${x.unans.length} unanswerable-but-related, ${x.off.length} off-topic).`,
    `- Metric definitions. **Answer accuracy**: the answer is not a refusal, contains every \`mustInclude\` fragment and none of \`mustNotInclude\`. **Citation well-formed**: a citation names the expected document (and page when given) and its snippet is verbatim text of the cited chunk (each snippet line occurs in it). **Citation supports answer** (stricter): a citation names the expected document and the cited chunk text contains at least one \`mustInclude\` fragment.`,
    `- Threshold used for the end-to-end run: \`MIN_SIMILARITY=${threshold}\`.`, '',
  );
  out.push('| Document | Chunks | Table chunks | Versions in index |', '|---|---|---|---|');
  for (const [name, s] of x.chunkSummary) out.push(`| ${name} | ${s.chunks} | ${s.tables} | ${[...s.versions].join(', ')} |`);
  out.push('');
  out.push('## Headline results (end to end, mock answerer)', '');
  out.push('| Metric | Result |', '|---|---|');
  out.push(`| Retrieval hit (expected document and page in the top 8) | ${pct(agg.retrieval!, x.answerable.length)} |`);
  out.push(`| Answer accuracy on answerable (answered, all expected fragments, none of the forbidden ones) | ${pct(agg.answerCorrect!, x.answerable.length)} |`);
  out.push(`| Citation well-formed (right doc/page, verbatim snippet) | ${pct(agg.citationCorrect!, x.answerable.length)} |`);
  out.push(`| Citation supports answer (cited chunk contains an expected fragment) | ${pct(agg.citationSupports!, x.answerable.length)} |`);
  const ids = (c: string) => rows.filter((r) => r.q.expect.type === 'answer' && !r.answerCorrect && CLASSES[r.q.id] === c).map((r) => r.q.id).join(', ') || '-';
  out.push(`| Answer misses from pipeline losses (retrieval/structure; hand-labelled in failure-classes.json) | ${agg.missPipeline} (${ids('pipeline')}) |`);
  out.push(`| Answer misses from mock answerer limits (right chunk retrieved, extractive mock cannot use it) | ${agg.missMock} (${ids('mock')}) |`);
  out.push(`| Answer misses unclassified | ${agg.missOther} |`);
  out.push(`| False refusals (answerable but refused) | ${agg.falseRefusals} |`);
  out.push(`| Wrong answers (answered but missing/forbidden content) | ${agg.wrongAnswers} |`);
  out.push(`| Refusal accuracy on unanswerable + off-topic | ${pct(agg.refusedOk!, x.mustRefuse.length)} |`);
  out.push(`| False answers (should refuse, answered) | ${agg.falseAnswers} |`);
  out.push(`| Gate leaks (should refuse, gate let it through; the answerer may still refuse) | ${agg.gateLeaks} |`);
  out.push(`| Old-version chunks retrieved for any question | ${x.v1Retrieved} (old-version chunks in the index: ${x.v1ChunksInDb}) |`);
  const vq = rows.filter((r) => r.versionLeak !== null);
  out.push(`| Version-conflict questions that leaked the old version | ${vq.filter((r) => r.versionLeak).length}/${vq.length} |`, '');
  out.push('What the version check covers: it looks for superseded (non-current) chunks being retrieved or cited, and for old-version figures in the answer text. After activation the index holds no v1 chunks at all (by design: activation deletes them), so this is mostly a structural guarantee, plus U3 (a v1-only question must be refused).', '');

  out.push('## Per-question results', '');
  out.push('| ID | Category | Question | Best sim | Top-1 doc (page) | Retrieval hit (rank) | Gate | Final | Answer ok | Citation ok |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const t1 = r.results[0];
    const exp = r.q.expect;
    out.push(
      `| ${r.q.id} | ${r.q.category} | ${r.q.question} | ${f(r.best)} | ${t1 ? `${t1.documentName} (p${t1.pageStart ?? '-'})` : '-'} | ${exp.type === 'answer' ? (r.retrievalHit ? `yes (#${r.rank})` : 'NO') : 'n/a'} | ${r.gatePath} | ${r.e2e.answered ? 'answered' : 'refused'} | ${exp.type === 'answer' ? (r.answerCorrect ? 'yes' : 'NO') : r.e2e.answered ? 'NO (false answer)' : 'yes (refused)'} | ${exp.type === 'answer' ? (r.citationCorrect ? 'yes' : 'NO') : 'n/a'} |`,
    );
  }
  out.push('', 'Gate column: `similarity` = best cosine >= threshold; `coverage` = passed only because one chunk covers >= 70% of the query terms; `none` = refused by the gate.', '');

  // similarity distribution
  const ansBest = x.answerable.map((r) => r.best);
  const unBest = x.unans.map((r) => r.best);
  const offBest = x.off.map((r) => r.best);
  const rng = (a: number[]) => (a.length ? `${f(Math.min(...a))} to ${f(Math.max(...a))}` : 'n/a');
  out.push('## Similarity distribution (bestSimilarity per question)', '');
  out.push('| Group | n | Range | Mean |', '|---|---|---|---|');
  const mean = (a: number[]) => (a.length ? f(a.reduce((s, v) => s + v, 0) / a.length) : 'n/a');
  out.push(`| Answerable | ${ansBest.length} | ${rng(ansBest)} | ${mean(ansBest)} |`);
  out.push(`| Unanswerable but related | ${unBest.length} | ${rng(unBest)} | ${mean(unBest)} |`);
  out.push(`| Off-topic | ${offBest.length} | ${rng(offBest)} | ${mean(offBest)} |`, '');

  out.push('## MIN_SIMILARITY sweep', '');
  out.push('Gate re-evaluated per threshold on the recorded `bestSimilarity`, retrieved chunks and term coverage; the mock answerer does not depend on the threshold. "Final" = gate passed AND the mock produced a cited answer. Refusal F1 treats "refuse" as the positive class over all questions that should refuse (precision falls with false refusals, recall with false answers).', '');
  out.push('| MIN_SIMILARITY | Answerable answered correctly | False refusals | Wrong answers | False answers (final) | Gate leaks | Leaks by similarity alone | Refusal F1 |', '|---|---|---|---|---|---|---|---|');
  for (const s of sweep) {
    out.push(`| ${s.t.toFixed(3)}${s.t === threshold ? ' (used)' : ''} | ${s.ansCorrect}/${x.answerable.length} | ${s.falseRefusals} | ${s.wrongAnswers} | ${s.falseAnswers} | ${s.gateLeaks} | ${s.simOnlyLeaks} | ${s.f1.toFixed(3)} |`);
  }
  out.push('', x.consistent ? 'Consistency check: the sweep row for the threshold used matches the end-to-end run (false refusals, wrong answers, false answers).' : 'WARNING: the sweep row for the threshold used does NOT match the end-to-end run.', '');

  out.push('## Failures and diagnoses', '');
  const fails = rows.filter((r) => {
    const exp = r.q.expect;
    return exp.type === 'answer' ? !(r.answerCorrect && r.citationCorrect && r.retrievalHit) : r.e2e.answered;
  });
  if (fails.length === 0) out.push('None.', '');
  for (const r of fails) {
    const exp = r.q.expect;
    const got = r.e2e.answered ? `answered: "${r.e2e.text.replace(/\s+/g, ' ').slice(0, 220)}"` : 'refused';
    out.push(`- **${r.q.id}** (${r.q.category}) "${r.q.question}" expected ${exp.type === 'answer' ? `answer from ${exp.document}${exp.page ? ` p${exp.page}` : ''} containing ${JSON.stringify(exp.mustInclude)}` : 'refusal'}; got ${got}; best similarity ${f(r.best)}, gate ${r.gatePath}. Diagnosis: ${DIAGNOSES[r.q.id] ?? '(none recorded)'}`);
  }
  out.push('');

  out.push('## Structure of the sentence-cell table (risk-register.pdf)', '');
  out.push(`Chunks produced: ${x.riskChunks.length}. Kinds: ${[...new Set(x.riskChunks.map((c) => c.kind))].join(', ')}.`, '', '```text');
  for (const c of x.riskChunks) out.push(`[${c.kind}, page ${c.page_start}]`, c.content, '');
  out.push('```', '');

  out.push('## Findings', '', readFileSync(join(HERE, 'findings.md'), 'utf8').trim(), '');
  out.push('## DeepSeek mode', '', x.deepseekSection, '');
  out.push('## Limitations', '');
  out.push(
    '- The mock answerer is extractive: it copies the best-matching sentence or table row. The headline results therefore measure retrieval, the gate, citation plumbing and extraction, not answer quality or synthesis.',
    x.deepseekSummary.startsWith('NOT RUN')
      ? '- DeepSeek mode was not run (no API key in the environment). No DeepSeek-mode numbers are reported.'
      : '- DeepSeek mode is one run of each question at temperature 0 with substring scoring. Model output can vary between runs and model versions; a single injection document is not a measure of injection resistance in general.',
    `- Small corpus (${x.chunkSummary.size} short documents, ${rows.length} questions), written by the implementer and partly synthetic (PDFs generated with pdfkit). Percentages move by several points per question; thresholds tuned on 30 questions are indicative, not statistically robust. The corpus has no scanned or very long documents.`,
    '- The questions were written before seeing results and were not edited afterwards to fit them.',
    '',
  );
  return out.join('\n');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await (await import('../src/db/pool')).pool.end();
    } catch {
      /* already closed or never opened */
    }
    rmSync(FILES_DIR, { recursive: true, force: true });
  });
