import { pool } from './pool';
import { sql as init } from './migrations/001_init';
import { sql as indexes } from './migrations/002_indexes';
import { sql as chunksUniqueOrd } from './migrations/003_chunks_unique_ord';

export const migrations: { name: string; sql: string }[] = [
  { name: '001_init', sql: init },
  { name: '002_indexes', sql: indexes },
  { name: '003_chunks_unique_ord', sql: chunksUniqueOrd },
];

const LOCK_KEY = 727_001;

/** Idempotent; serialised across processes (api + worker) with an advisory lock. */
export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const m of migrations) {
      if (done.has(m.name)) continue;
      try {
        await client.query('BEGIN');
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [m.name]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}
