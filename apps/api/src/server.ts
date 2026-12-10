import { config } from './config';
import { logger } from './lib/logger';
import { runMigrations } from './db/migrate';
import { createApp } from './app';
import { enqueueIngest } from './queue/queue';
import type { AppDeps } from './app';

// Real llm/embedder/queue are wired in by later tasks.
const notWired = (what: string) => () => {
  throw new Error(`${what} is not wired yet`);
};

async function main(): Promise<void> {
  await runMigrations();
  const deps: AppDeps = {
    llm: { name: 'mock', stream: notWired('llm') as never },
    embedder: { dims: 384, embedDocuments: notWired('embedder') as never, embedQuery: notWired('embedder') as never },
    enqueue: enqueueIngest,
  };
  createApp(deps).listen(config.port, () => logger.info({ port: config.port }, 'api listening'));
}

main().catch((err) => {
  logger.error({ err }, 'fatal');
  process.exit(1);
});
