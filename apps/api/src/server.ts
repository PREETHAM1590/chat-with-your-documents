import { config } from './config';
import { logger } from './lib/logger';
import { runMigrations } from './db/migrate';
import { createApp } from './app';
import { enqueueIngest } from './queue/queue';
import { getLocalEmbedder } from './embeddings/local';
import { AnthropicLlm } from './answer/anthropic';
import { MockLlm } from './answer/mock';
import type { LlmClient } from './answer/llm';
import type { AppDeps } from './app';

async function main(): Promise<void> {
  await runMigrations();
  const llm: LlmClient =
    config.llmProvider === 'anthropic' ? new AnthropicLlm(config.anthropicApiKey!, config.anthropicModel) : new MockLlm();
  logger.info(
    { llmProvider: llm.name, ...(llm.name === 'anthropic' ? { model: config.anthropicModel } : {}) },
    llm.name === 'mock' ? 'answer mode: mock (demo, extractive answers)' : 'answer mode: anthropic',
  );
  const deps: AppDeps = {
    llm,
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
