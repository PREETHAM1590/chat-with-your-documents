import { config } from './config';
import { logger } from './lib/logger';
import { runMigrations } from './db/migrate';
import { createApp } from './app';
import { enqueueIngest } from './queue/queue';
import { getLocalEmbedder } from './embeddings/local';
import type { AppDeps } from './app';

// The real llm is wired in by a later task.
const notWired = (what: string) => () => {
  throw new Error(`${what} is not wired yet`);
};

async function main(): Promise<void> {
  await runMigrations();
  const deps: AppDeps = {
    llm: { name: 'mock', stream: notWired('llm') as never },
    // Lazy: the model loads on the first embed call, not at server start.
    embedder: getLocalEmbedder(),
    enqueue: enqueueIngest,
  };
  createApp(deps).listen(config.port, () => logger.info({ port: config.port }, 'api listening'));
}

main().catch((err) => {
  logger.error({ err }, 'fatal');
  process.exit(1);
});
