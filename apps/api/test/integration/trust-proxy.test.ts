import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { setupTestDb } from '../helpers';
import { pool } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';

const deps = { llm: {} as never, embedder: {} as never, enqueue: vi.fn(async () => {}) };

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  const redis = getRedis();
  const keys = await redis.keys('rl:auth:*');
  if (keys.length) await redis.del(...keys);
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

const login = (app: ReturnType<typeof createApp>, xff?: string) => {
  const r = request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'password123' });
  return xff ? r.set('X-Forwarded-For', xff) : r;
};

describe('per-IP auth limiter behind a proxy', () => {
  it('trustProxy=1: each forwarded client IP gets its own bucket (the limiter is not global)', async () => {
    const app = createApp({ ...deps, trustProxy: 1 });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await login(app, `203.0.113.${i + 1}`)).status);
    expect(statuses).not.toContain(429);
    // ...and one client IP still hits its own limit (10/min).
    const same: number[] = [];
    for (let i = 0; i < 12; i++) same.push((await login(app, '198.51.100.7')).status);
    expect(same.filter((s) => s === 429).length).toBe(2);
  });

  it('trustProxy off (default): X-Forwarded-For is ignored, so a client cannot dodge the limit by spoofing it', async () => {
    const app = createApp({ ...deps, trustProxy: false });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await login(app, `203.0.113.${i + 1}`)).status);
    expect(statuses.filter((s) => s === 429).length).toBe(2);
  });
});
