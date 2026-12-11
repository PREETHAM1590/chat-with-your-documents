import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.FILES_DIR = mkdtempSync(join(tmpdir(), 'rag-purge-'));
process.env.DATABASE_URL ??= 'postgres://x:x@localhost:5432/x';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.JWT_SECRET ??= 'x'.repeat(32);

describe('purgeAfterDelete', () => {
  it('does not hang when the queue never answers (Redis down): bounded by the dequeue timeout', async () => {
    const { purgeAfterDelete } = await import('../../src/documents/purge');
    const never = () => new Promise<void>(() => {});
    const t0 = Date.now();
    await purgeAfterDelete({ versionIds: ['v1'], paths: [] }, never, undefined, { dequeueTimeoutMs: 80 });
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(70);
    expect(took).toBeLessThan(2000);
  });

  it('resolves immediately and does not wait for the timeout when dequeue succeeds', async () => {
    const { purgeAfterDelete } = await import('../../src/documents/purge');
    const dequeue = vi.fn(async () => {});
    const t0 = Date.now();
    await purgeAfterDelete({ versionIds: ['v1'], paths: [] }, dequeue, undefined, { dequeueTimeoutMs: 5000 });
    expect(dequeue).toHaveBeenCalledWith(['v1']);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
