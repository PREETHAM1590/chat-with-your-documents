import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setupTestDb, resetDb, makeUser } from '../helpers';

// saveFile is wrapped so a test can delete the account in the window between the (passed)
// auth check and the DB insert, which is exactly where a racing account deletion lands.
vi.mock('../../src/documents/storage', async (orig) => {
  const m = await orig<typeof import('../../src/documents/storage')>();
  return { ...m, saveFile: vi.fn(m.saveFile) };
});

import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';
import * as storage from '../../src/documents/storage';

const app = createApp({ llm: {} as never, embedder: {} as never, enqueue: vi.fn(async () => {}), rateLimit: false });

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

describe('upload racing account deletion', () => {
  it('returns 401 (not 500) and leaves no file behind', async () => {
    const { agent, user } = await makeUser(app);
    const real = (await vi.importActual<typeof import('../../src/documents/storage')>('../../src/documents/storage')).saveFile;
    vi.mocked(storage.saveFile).mockImplementationOnce(async (userId, buf) => {
      const rel = await real(userId, buf);
      await query('DELETE FROM users WHERE id = $1', [userId]); // account deleted after auth passed
      return rel;
    });
    const res = await agent.post('/api/documents').attach('file', Buffer.from('hello racing world'), 'race.txt');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    const dir = path.join(process.env.FILES_DIR!, user.id);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect(await query('SELECT 1 FROM documents')).toHaveLength(0);
  });
});
