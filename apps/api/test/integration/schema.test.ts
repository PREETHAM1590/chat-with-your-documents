import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestDb, resetDb } from '../helpers';
import { pool, query } from '../../src/db/pool';
import { runMigrations } from '../../src/db/migrate';

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await pool.end();
});

const one = <T,>(rows: T[]): T => {
  if (!rows[0]) throw new Error('expected a row');
  return rows[0];
};

describe('schema', () => {
  it('migrations create all tables and the vector extension', async () => {
    const ext = await query<{ extname: string }>(`SELECT extname FROM pg_extension WHERE extname = 'vector'`);
    expect(ext).toHaveLength(1);
    const tables = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = tables.map((t) => t.table_name);
    for (const t of ['users', 'documents', 'document_versions', 'chunks', 'conversations', 'messages', 'citations']) {
      expect(names).toContain(t);
    }
  });

  it('running migrations twice is a no-op', async () => {
    await runMigrations();
    await runMigrations();
    const rows = await query<{ name: string }>(`SELECT name FROM schema_migrations`);
    expect(rows).toHaveLength(1);
  });

  it('deleting a user cascades to every table', async () => {
    const vec = `[${Array.from({ length: 384 }, () => 0.01).join(',')}]`;
    const u = one(await query<{ id: string }>(
      `INSERT INTO users(email, password_hash) VALUES ('a@example.com', 'x') RETURNING id`,
    ));
    const d = one(await query<{ id: string }>(
      `INSERT INTO documents(user_id, name_key, display_name) VALUES ($1, 'a.txt', 'a.txt') RETURNING id`,
      [u.id],
    ));
    const v = one(await query<{ id: string }>(
      `INSERT INTO document_versions(document_id, user_id, version, status, mime, size_bytes, sha256, storage_path)
       VALUES ($1, $2, 1, 'ready', 'text/plain', 3, 'abc', 'p') RETURNING id`,
      [d.id, u.id],
    ));
    await query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [v.id, d.id]);
    const c = one(await query<{ id: string }>(
      `INSERT INTO chunks(version_id, document_id, user_id, ord, kind, content, embedding)
       VALUES ($1, $2, $3, 0, 'text', 'hello world', $4::vector) RETURNING id`,
      [v.id, d.id, u.id, vec],
    ));
    const cv = one(await query<{ id: string }>(
      `INSERT INTO conversations(user_id, title) VALUES ($1, 't') RETURNING id`,
      [u.id],
    ));
    const m = one(await query<{ id: string }>(
      `INSERT INTO messages(conversation_id, user_id, role, content) VALUES ($1, $2, 'assistant', 'hi') RETURNING id`,
      [cv.id, u.id],
    ));
    await query(
      `INSERT INTO citations(message_id, user_id, document_id, version_id, chunk_id, marker, version_number, document_name, snippet)
       VALUES ($1, $2, $3, $4, $5, 1, 1, 'a.txt', 'hello')`,
      [m.id, u.id, d.id, v.id, c.id],
    );
    await query(`DELETE FROM users WHERE id = $1`, [u.id]);
    for (const t of ['users', 'documents', 'document_versions', 'chunks', 'conversations', 'messages', 'citations']) {
      const { n } = one(await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t}`));
      expect(n, t).toBe('0');
    }
  });
});
