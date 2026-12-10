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
}

/** Truncates all data tables (keeps schema and schema_migrations). */
export async function resetDb(): Promise<void> {
  const { pool } = await import('../src/db/pool');
  await pool.query(
    'TRUNCATE users, documents, document_versions, chunks, conversations, messages, citations RESTART IDENTITY CASCADE',
  );
}
