import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config';
import { logger } from './lib/logger';
import { pool } from './db/pool';
import { runMigrations } from './db/migrate';
import { getLocalEmbedder } from './embeddings/local';
import { handleFailedJob, ingestVersion } from './ingest/pipeline';

async function main(): Promise<void> {
  await runMigrations();
  const embedder = getLocalEmbedder();
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const worker = new Worker<{ versionId: string }>(
    'ingest',
    async (job) => {
      const result = await ingestVersion(job.data.versionId, { embedder });
      logger.info({ versionId: job.data.versionId, result }, 'ingest finished');
      return result;
    },
    { connection, concurrency: 2 },
  );
  worker.on('failed', (job, err) => {
    void handleFailedJob(job, err);
  });
  worker.on('error', (err) => logger.error({ err }, 'worker error'));
  logger.info('ingest worker started');

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'worker shutting down');
    try {
      await worker.close(); // waits for in-flight jobs
      connection.disconnect();
      await pool.end();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'fatal');
  process.exit(1);
});
