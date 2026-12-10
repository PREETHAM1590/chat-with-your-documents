import pg from 'pg';
import type { PoolClient } from 'pg';
import { config } from '../config';

let instance: pg.Pool | undefined;

function getPool(): pg.Pool {
  instance ??= new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
  return instance;
}

/**
 * Lazily-created pool so importing this module never connects or reads env.
 * `pool.end()` also resets it so tests can recreate it.
 */
export const pool: pg.Pool = new Proxy({} as pg.Pool, {
  get(_t, prop) {
    if (prop === 'end') {
      return async () => {
        const p = instance;
        instance = undefined;
        if (p) await p.end();
      };
    }
    const p = getPool();
    const v = Reflect.get(p, prop, p);
    return typeof v === 'function' ? v.bind(p) : v;
  },
});

export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await getPool().query(sql, params);
  return res.rows as T[];
}

export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection already broken; original error is more useful */
    }
    throw err;
  } finally {
    client.release();
  }
}
