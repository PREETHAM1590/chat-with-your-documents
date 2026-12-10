import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const ADMIN_URL = 'postgres://rag:rag@localhost:5432/rag';
const TEST_DB = 'rag_test';

// Set before any app module reads config (config is parsed lazily on first access).
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `postgres://rag:rag@localhost:5432/${TEST_DB}`;
process.env.REDIS_URL = 'redis://localhost:6379/1';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123456';
process.env.LLM_PROVIDER = 'mock';
/** The real key from the caller's environment (if any), kept only for the opt-in live Anthropic test. */
export const LIVE_ANTHROPIC_KEY: string | undefined = process.env.ANTHROPIC_API_KEY || undefined;
process.env.ANTHROPIC_API_KEY = '';
process.env.FILES_DIR = mkdtempSync(join(tmpdir(), 'rag-files-'));

/** Creates rag_test if missing, then runs migrations against it. */
export async function setupTestDb(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const r = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (r.rowCount === 0) await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } finally {
    await admin.end();
  }
  const { runMigrations } = await import('../src/db/migrate');
  await runMigrations();
  await repairTestDb();
}

/**
 * Idempotent self-heal for tests that temporarily alter rag_test (e.g. the forced-HNSW retrieval test):
 * a killed run must not leave the DB without its indexes/constraint or with planner settings changed.
 */
async function repairTestDb(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`ALTER DATABASE ${TEST_DB} RESET enable_seqscan`);
    await admin.query(`ALTER DATABASE ${TEST_DB} RESET enable_bitmapscan`);
  } finally {
    await admin.end();
  }
  const { pool } = await import('../src/db/pool');
  await pool.query('CREATE INDEX IF NOT EXISTS chunks_user_version_idx ON chunks (user_id, version_id)');
  await pool.query('CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks (version_id)');
  await pool.query('CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks (document_id)');
  await pool.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chunks_version_ord_key') THEN
      ALTER TABLE chunks ADD CONSTRAINT chunks_version_ord_key UNIQUE (version_id, ord);
    END IF;
  END $$`);
}

/** Truncates all data tables (keeps schema and schema_migrations). */
export async function resetDb(): Promise<void> {
  const { pool } = await import('../src/db/pool');
  await pool.query(
    'TRUNCATE users, documents, document_versions, chunks, conversations, messages, citations RESTART IDENTITY CASCADE',
  );
}

/** Signs up a user via the API and returns an agent carrying the session cookie. */
export async function makeUser(
  app: import('express').Express,
  email = `user-${Math.random().toString(36).slice(2, 10)}@example.com`,
) {
  const { default: request } = await import('supertest');
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password: 'password123' });
  if (res.status !== 201) throw new Error(`makeUser failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user as { id: string; email: string }, email, password: 'password123' };
}

/**
 * Uploads a file through the API and runs ingestion inline (no queue, no worker).
 * `agent` must belong to an app created with a no-op `enqueue` (e.g. `vi.fn(async () => {})`),
 * so the upload only creates the queued version. Pass `documentId` to upload a new version of
 * an existing document via `POST /api/documents/:id/versions`; otherwise `POST /api/documents`
 * (same filename => new version of the same document).
 * Returns the document and version ids and the result of `ingestVersion`.
 */
export async function uploadAndIngest(
  agent: import('supertest').Agent,
  filename: string,
  content: string | Buffer,
  opts: { documentId?: string; embedder?: import('../src/embeddings/index').Embedder } = {},
): Promise<{ documentId: string; versionId: string; result: 'ready' | 'failed' | 'skipped' | 'superseded' }> {
  const { documentId, versionId } = await uploadOnly(agent, filename, content, opts.documentId);
  const { ingestVersion } = await import('../src/ingest/pipeline');
  const { makeFakeEmbedder } = await import('./fakeEmbedder');
  const result = await ingestVersion(versionId, { embedder: opts.embedder ?? makeFakeEmbedder() });
  return { documentId, versionId, result };
}

/** Uploads a file (queued version, nothing ingested). Same agent/app requirements as `uploadAndIngest`. */
export async function uploadOnly(
  agent: import('supertest').Agent,
  filename: string,
  content: string | Buffer,
  documentId?: string,
): Promise<{ documentId: string; versionId: string }> {
  const url = documentId ? `/api/documents/${documentId}/versions` : '/api/documents';
  const res = await agent.post(url).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), filename);
  if (res.status !== 202) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { documentId: res.body.document.id as string, versionId: res.body.document.latest.id as string };
}
