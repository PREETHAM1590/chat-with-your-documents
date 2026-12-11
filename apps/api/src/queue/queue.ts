import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config';

let queue: Queue | undefined;
let conn: Redis | undefined;

/** Lazily created so importing never opens a Redis connection. */
export function ingestQueue(): Queue {
  if (!queue) {
    conn = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    queue = new Queue('ingest', { connection: conn });
  }
  return queue;
}

export async function enqueueIngest(versionId: string): Promise<void> {
  await ingestQueue().add(
    'ingest',
    { versionId },
    {
      jobId: versionId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
    },
  );
}

/** Drops queued/delayed jobs for deleted versions. A job that is already running cannot be removed; the worker skips it. */
export async function removeIngestJobs(versionIds: string[]): Promise<void> {
  const q = ingestQueue();
  await Promise.all(versionIds.map((id) => q.remove(id).catch(() => 0)));
}

export async function closeIngestQueue(): Promise<void> {
  await queue?.close();
  conn?.disconnect();
  queue = undefined;
  conn = undefined;
}
