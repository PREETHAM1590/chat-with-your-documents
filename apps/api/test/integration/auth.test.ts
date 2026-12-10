import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { setupTestDb, resetDb, makeUser } from '../helpers';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import type { AppDeps } from '../../src/app';
import pino from 'pino';
import jwt from 'jsonwebtoken';
import { Writable } from 'node:stream';
import { loggerOptions } from '../../src/lib/logger';
import { getRedis } from '../../src/lib/redis';
import { signToken } from '../../src/auth/jwt';

const deps = (rateLimit: boolean): AppDeps => ({
  llm: {} as AppDeps['llm'],
  embedder: {} as AppDeps['embedder'],
  enqueue: async () => {},
  rateLimit,
});
const app = createApp(deps(false));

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

const creds = { email: 'a@example.com', password: 'password123' };

describe('auth', () => {
  it('health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('signup sets httpOnly session cookie and returns no hash', async () => {
    const res = await request(app).post('/api/auth/signup').send(creds);
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(creds.email);
    expect(JSON.stringify(res.body)).not.toMatch(/hash|password/i);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('session='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
  });

  it('stores a bcrypt hash, not the password', async () => {
    await request(app).post('/api/auth/signup').send(creds);
    const [row] = await query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(row!.password_hash.startsWith('$2')).toBe(true);
    expect(row!.password_hash).not.toBe(creds.password);
  });

  it('duplicate email (different case) -> 409 EMAIL_TAKEN', async () => {
    await request(app).post('/api/auth/signup').send(creds);
    const res = await request(app).post('/api/auth/signup').send({ ...creds, email: 'A@Example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('invalid email / short password -> 400 error shape', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email: 'nope', password: 'password123' });
    expect(res.status).toBe(400);
    expect(typeof res.body.error.code).toBe('string');
    expect(typeof res.body.error.message).toBe('string');
    const res2 = await request(app).post('/api/auth/signup').send({ email: 'b@example.com', password: 'short' });
    expect(res2.status).toBe(400);
  });

  it('login: wrong password and unknown email give identical 401', async () => {
    await request(app).post('/api/auth/signup').send(creds);
    const bad = await request(app).post('/api/auth/login').send({ ...creds, password: 'wrongwrong' });
    const unknown = await request(app).post('/api/auth/login').send({ email: 'x@example.com', password: 'password123' });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(bad.body).toEqual(unknown.body);
    const ok = await request(app).post('/api/auth/login').send(creds);
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe(creds.email);
  });

  it('/me with cookie, without, and tampered', async () => {
    const { agent, user } = await makeUser(app);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(user.id);
    const none = await request(app).get('/api/auth/me');
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe('UNAUTHENTICATED');
    const token = signToken(user.id);
    const tampered = await request(app).get('/api/auth/me').set('Cookie', `session=${token.slice(0, -2)}xx`);
    expect(tampered.status).toBe(401);
  });

  it('token signed with another secret -> 401', async () => {
    const { user } = await makeUser(app);
    const forged = jwt.sign({}, 'a-completely-different-secret-0123456789', { algorithm: 'HS256', subject: user.id });
    const res = await request(app).get('/api/auth/me').set('Cookie', `session=${forged}`);
    expect(res.status).toBe(401);
  });

  it('never logs the session token or password', async () => {
    const lines: string[] = [];
    const sink = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
    const logged = createApp({ ...deps(false), logger: pino({ ...loggerOptions, level: 'info' }, sink) });
    const s = await request(logged).post('/api/auth/signup').send(creds);
    const l = await request(logged).post('/api/auth/login').send(creds);
    expect(lines.length).toBeGreaterThan(0);
    for (const res of [s, l]) {
      const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('session='))!;
      const token = cookie.split(';')[0]!.slice('session='.length);
      expect(token.length).toBeGreaterThan(20);
      expect(lines.join('')).not.toContain(token);
    }
    expect(lines.join('')).not.toContain(creds.password);
  });

  it('logout clears the session', async () => {
    const { agent } = await makeUser(app);
    const out = await agent.post('/api/auth/logout');
    expect(out.status).toBe(204);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(401);
  });

  it('malformed JSON -> 400 with error shape, oversized -> 413', async () => {
    const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": ');
    expect(res.status).toBe(400);
    expect(typeof res.body.error.code).toBe('string');
    expect(typeof res.body.error.message).toBe('string');
    const big = await request(app).post('/api/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(200_000) });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBeTruthy();
  });
});

describe('rate limit', () => {
  it('11th login attempt in a minute -> 429', async () => {
    const limited = createApp(deps(true));
    // clear any leftover counters from prior runs
    const { default: Redis } = await import('ioredis');
    const r = new Redis(process.env.REDIS_URL!);
    const keys = await r.keys('rl:*');
    if (keys.length) await r.del(...keys);
    await r.quit();

    let last = 0;
    for (let i = 0; i < 11; i++) {
      const res = await request(limited).post('/api/auth/login').send({ email: 'z@example.com', password: 'password123' });
      last = res.status;
      if (i < 10) expect(res.status).toBe(401);
    }
    expect(last).toBe(429);
  });
});
