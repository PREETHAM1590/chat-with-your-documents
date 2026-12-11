import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setupTestDb, resetDb, makeUser } from '../helpers';
import { pool, query } from '../../src/db/pool';
import { createApp } from '../../src/app';
import { getRedis } from '../../src/lib/redis';

process.env.MAX_UPLOAD_MB = '0.001'; // ~1 KB, read lazily by config

const enqueue = vi.fn(async (_id: string) => {});
const app = createApp({
  llm: {} as never,
  embedder: {} as never,
  enqueue,
  rateLimit: false,
});

beforeAll(async () => {
  await setupTestDb();
});
beforeEach(async () => {
  await resetDb();
  enqueue.mockClear();
});
afterAll(async () => {
  await getRedis().quit();
  await pool.end();
});

const up = (agent: request.Agent, name: string, content: Buffer | string, url = '/api/documents') =>
  agent.post(url).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), name);

describe('upload', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/documents');
    expect(res.status).toBe(401);
  });

  it('accepts txt: 202, queued, enqueued, stored under userId with opaque name', async () => {
    const { agent, user } = await makeUser(app);
    const res = await up(agent, 'notes.txt', 'hello world');
    expect(res.status).toBe(202);
    expect(res.body.unchanged).toBe(false);
    const d = res.body.document;
    expect(d.name).toBe('notes.txt');
    expect(d.latest.status).toBe('queued');
    expect(d.latest.version).toBe(1);
    expect(d.current).toBeNull();
    expect(enqueue).toHaveBeenCalledWith(d.latest.id);
    const dir = path.join(process.env.FILES_DIR!, user.id);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain('notes');
  });

  it('rejects .docx with 415 and exact message', async () => {
    const { agent } = await makeUser(app);
    const res = await up(agent, 'a.docx', 'x');
    expect(res.status).toBe(415);
    expect(res.body.error.message).toBe('Unsupported file type. Supported: PDF, TXT, MD.');
  });

  it('rejects fake pdf', async () => {
    const { agent } = await makeUser(app);
    const res = await up(agent, 'evil.pdf', Buffer.from('MZ\x90\x00binary'));
    expect(res.status).toBe(415);
  });

  it('rejects empty file with EMPTY_FILE', async () => {
    const { agent } = await makeUser(app);
    const res = await up(agent, 'e.txt', '');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('EMPTY_FILE');
  });

  it('rejects missing file field with 400', async () => {
    const { agent } = await makeUser(app);
    const res = await agent.post('/api/documents').field('x', 'y');
    expect(res.status).toBe(400);
  });

  it('rejects oversize with 413', async () => {
    const { agent } = await makeUser(app);
    const res = await up(agent, 'big.txt', 'a'.repeat(5000));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('same name (different case) becomes version 2 of the same document', async () => {
    const { agent } = await makeUser(app);
    const a = await up(agent, 'Report.txt', 'one');
    const b = await up(agent, 'report.TXT', 'two');
    expect(b.status).toBe(202);
    expect(b.body.document.id).toBe(a.body.document.id);
    expect(b.body.document.latest.version).toBe(2);
    expect(b.body.document.versions).toHaveLength(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('identical bytes -> unchanged, no new version, no extra file', async () => {
    const { agent, user } = await makeUser(app);
    await up(agent, 'same.txt', 'same bytes');
    const again = await up(agent, 'same.txt', 'same bytes');
    expect(again.status).toBe(200);
    expect(again.body.unchanged).toBe(true);
    expect(again.body.document.versions).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(readdirSync(path.join(process.env.FILES_DIR!, user.id))).toHaveLength(1);
  });

  it('explicit replace via /:id/versions', async () => {
    const { agent } = await makeUser(app);
    const a = await up(agent, 'doc.md', '# one');
    const r = await up(agent, 'other-name.md', '# two', `/api/documents/${a.body.document.id}/versions`);
    expect(r.status).toBe(202);
    expect(r.body.document.id).toBe(a.body.document.id);
    expect(r.body.document.latest.version).toBe(2);
    expect(r.body.document.name).toBe('doc.md');
  });
});

describe('enqueue failure', () => {
  it('503, version marked failed, same bytes can be retried', async () => {
    const { agent } = await makeUser(app);
    enqueue.mockRejectedValueOnce(new Error('redis down'));
    const res = await up(agent, 'r.txt', 'retry me');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('QUEUE_UNAVAILABLE');
    const rows = await query<{ status: string; error: string }>('SELECT status, error FROM document_versions');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('failed');
    expect(rows[0]!.error).toBe('Processing could not be started. Please upload again.');
    const again = await up(agent, 'r.txt', 'retry me');
    expect(again.status).toBe(202);
    expect(again.body.unchanged).toBe(false);
    expect(again.body.document.latest.version).toBe(2);
  });
});

describe('list / get / download / isolation', () => {
  it('lists and gets own documents; current reflects current_version_id', async () => {
    const { agent } = await makeUser(app);
    const a = await up(agent, 'x.txt', 'abc');
    const id = a.body.document.id as string;
    const vid = a.body.document.latest.id as string;
    await query('UPDATE document_versions SET status=$2, ready_at=now() WHERE id=$1', [vid, 'ready']);
    await query('UPDATE documents SET current_version_id=$2 WHERE id=$1', [id, vid]);
    const list = await agent.get('/api/documents');
    expect(list.status).toBe(200);
    expect(list.body.documents).toHaveLength(1);
    expect(list.body.documents[0].current.id).toBe(vid);
    const one = await agent.get(`/api/documents/${id}`);
    expect(one.body.document.current.status).toBe('ready');
    expect(one.body.document.current.readyAt).not.toBeNull();
  });

  it('download returns exact bytes with attachment + nosniff', async () => {
    const { agent } = await makeUser(app);
    const a = await up(agent, 'my file.txt', 'exact bytes é');
    const id = a.body.document.id as string;
    // download serves the current version; no current yet -> fall back to latest is not allowed
    const v = a.body.document.latest.id as string;
    await query('UPDATE documents SET current_version_id=$2 WHERE id=$1', [id, v]);
    const res = await agent.get(`/api/documents/${id}/file`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect((res.body as Buffer).toString('utf8')).toBe('exact bytes é');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''my%20file\.txt/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
  });

  it('isolation: other user sees nothing and gets 404 everywhere', async () => {
    const A = await makeUser(app);
    const B = await makeUser(app);
    const a = await up(A.agent, 'secret.txt', 'top secret');
    const id = a.body.document.id as string;
    await query('UPDATE documents SET current_version_id=$2 WHERE id=$1', [id, a.body.document.latest.id]);

    const list = await B.agent.get('/api/documents');
    expect(list.body.documents).toEqual([]);
    expect((await B.agent.get(`/api/documents/${id}`)).status).toBe(404);
    expect((await B.agent.get(`/api/documents/${id}/file`)).status).toBe(404);
    const before = enqueue.mock.calls.length;
    expect((await up(B.agent, 'x.txt', 'zzz', `/api/documents/${id}/versions`)).status).toBe(404);
    expect(enqueue.mock.calls.length).toBe(before);
    // B uploading the same name makes B's own document, not a version of A's
    const own = await up(B.agent, 'secret.txt', 'mine');
    expect(own.body.document.id).not.toBe(id);
    expect(own.body.document.latest.version).toBe(1);
  });

  it('bad uuid -> 404', async () => {
    const { agent } = await makeUser(app);
    expect((await agent.get('/api/documents/not-a-uuid')).status).toBe(404);
    expect((await agent.get('/api/documents/not-a-uuid/file')).status).toBe(404);
  });

  it('missing file on disk -> clean 404 without download headers', async () => {
    const { agent, user } = await makeUser(app);
    const a = await up(agent, 'gone.txt', 'bytes');
    await query('UPDATE documents SET current_version_id=$2 WHERE id=$1', [a.body.document.id, a.body.document.latest.id]);
    const dir = path.join(process.env.FILES_DIR!, user.id);
    for (const f of readdirSync(dir)) rmSync(path.join(dir, f));
    const res = await agent.get(`/api/documents/${a.body.document.id}/file`);
    expect(res.status).toBe(404);
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.body.error.code).toBe('not_found');
  });

  it('download 404 when no current version', async () => {
    const { agent } = await makeUser(app);
    const a = await up(agent, 'q.txt', 'queued only');
    expect((await agent.get(`/api/documents/${a.body.document.id}/file`)).status).toBe(404);
  });
});


describe('upload rate limit', () => {
  it('21st upload in an hour by one user is 429 with the error shape; another user is unaffected', async () => {
    const limited = createApp({ llm: {} as never, embedder: {} as never, enqueue, rateLimit: true });
    await getRedis().flushdb();
    const a = await makeUser(limited);
    let last = await up(a.agent, 'n0.txt', 'doc 0');
    for (let i = 1; i < 20; i++) {
      last = await up(a.agent, `n${i}.txt`, `doc ${i}`);
      expect(last.status).toBe(202);
    }
    const over = await up(a.agent, 'n20.txt', 'doc 20');
    expect(over.status).toBe(429);
    expect(over.body.error).toEqual({ code: expect.any(String), message: expect.any(String) });
    const b = await makeUser(limited);
    expect((await up(b.agent, 'b0.txt', 'other')).status).toBe(202);
    await getRedis().flushdb();
  });
});
