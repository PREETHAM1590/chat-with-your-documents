import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

// The preload patches http.Server before any server is created, exactly as `node --require` does.
const require = createRequire(import.meta.url);
const ENV_KEY = 'WEB_BEHIND_PROXY';

function get(port, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

async function withServer(fn) {
  const server = http.createServer((req, res) => res.end(String(req.headers['x-forwarded-for'])));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(server.address().port);
  } finally {
    server.close();
  }
}

test('overwrites a client-supplied X-Forwarded-For with the real socket peer (no spoofing)', async () => {
  delete process.env[ENV_KEY];
  require('../forward-client-ip.cjs');
  await withServer(async (port) => {
    assert.equal(await get(port, { 'X-Forwarded-For': '9.9.9.9' }), '127.0.0.1');
  });
});

test('sets X-Forwarded-For when the client sent none', async () => {
  await withServer(async (port) => {
    assert.equal(await get(port, {}), '127.0.0.1');
  });
});

test('appends the peer to an existing chain when WEB_BEHIND_PROXY=1 (a trusted proxy sits in front)', async () => {
  process.env[ENV_KEY] = '1';
  try {
    await withServer(async (port) => {
      assert.equal(await get(port, { 'X-Forwarded-For': '203.0.113.5' }), '203.0.113.5, 127.0.0.1');
    });
  } finally {
    delete process.env[ENV_KEY];
  }
});
