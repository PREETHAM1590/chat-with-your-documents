import express from 'express';
import type { Express } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { config } from './config';
import { logger as defaultLogger } from './lib/logger';
import { errorHandler } from './lib/errors';
import { makeLimiter } from './lib/rateLimit';
import { authRouter } from './auth/routes';
import { documentsRouter } from './documents/routes';
import { accountRouter } from './account/routes';
import { removeIngestJobs } from './queue/queue';
import { chatRouter } from './chat/routes';
import type { LlmClient } from './answer/llm';
import type { Embedder } from './embeddings/index';

export type AppDeps = {
  llm: LlmClient;
  embedder: Embedder;
  enqueue: (versionId: string) => Promise<void>;
  /** Drops queued ingest jobs of deleted versions (default: the BullMQ queue). */
  dequeue?: (versionIds: string[]) => Promise<void>;
  /** Set false (only honoured when NODE_ENV=test) to skip rate limiting. */
  rateLimit?: boolean;
  /** Test hook: SSE heartbeat interval (default 15 s). */
  chatHeartbeatMs?: number;
  /** Overrides config.trustProxy (Express 'trust proxy'); used by tests. */
  trustProxy?: number | boolean | string;
  /** Test hook: capture log output. */
  logger?: import('pino').Logger;
};

export function createApp(deps: AppDeps): Express {
  const app = express();
  const limitsOn = !(config.nodeEnv === 'test' && deps.rateLimit === false);

  // Behind the web container's rewrite the peer is always the proxy; trusting its X-Forwarded-For hop
  // is what keeps the per-IP auth limiter per client instead of global.
  app.set('trust proxy', deps.trustProxy ?? config.trustProxy);
  app.use(helmet());
  app.use(pinoHttp({ logger: deps.logger ?? defaultLogger, autoLogging: { ignore: (req) => req.url === '/api/health' } }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  const authLimiter = limitsOn ? makeLimiter({ name: 'auth', windowMs: 60_000, limit: 10 }) : undefined;
  app.use('/api/auth', authRouter(authLimiter));

  // Keyed on req.userId, so it only works after requireAuth (the router applies it per upload route).
  const uploadLimiter = limitsOn
    ? makeLimiter({ name: 'upload', windowMs: 3_600_000, limit: 20, keyFn: (req) => req.userId ?? 'anon' })
    : undefined;
  const dequeue = deps.dequeue ?? removeIngestJobs;
  app.use('/api/documents', documentsRouter({ enqueue: deps.enqueue, dequeue, uploadLimiter }));
  app.use('/api/account', accountRouter({ dequeue }));

  const chatLimiter = limitsOn
    ? makeLimiter({ name: 'chat', windowMs: 60_000, limit: 30, keyFn: (req) => req.userId ?? 'anon' })
    : undefined;
  app.use('/api', chatRouter({ llm: deps.llm, embedder: deps.embedder, chatLimiter, heartbeatMs: deps.chatHeartbeatMs }));

  app.use(errorHandler);
  return app;
}
