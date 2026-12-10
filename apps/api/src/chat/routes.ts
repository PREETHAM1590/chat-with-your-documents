import { Router } from 'express';
import type { RequestHandler, Response } from 'express';
import { ChatRequestSchema, LLM_UNAVAILABLE_MESSAGE } from '@rag/shared';
import type { SseEvent } from '@rag/shared';
import { requireAuth } from '../auth/middleware';
import { config } from '../config';
import type { LlmClient } from '../answer/llm';
import type { Embedder } from '../embeddings/index';
import { notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { parseBody } from '../lib/validate';
import { deleteConversation, getConversation, listConversations } from './repo';
import { answerQuestion } from './service';

const HEARTBEAT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Public meta + authenticated chat and conversation routes. Mount at `/api`. */
export function chatRouter(deps: { llm: LlmClient; embedder: Embedder; chatLimiter?: RequestHandler; heartbeatMs?: number }): Router {
  const r = Router();
  const limiter: RequestHandler = deps.chatLimiter ?? ((_q, _s, next) => next());

  r.get('/meta', (_req, res) => {
    res.json({ llmProvider: deps.llm.name });
  });

  r.post('/chat', requireAuth, limiter, async (req, res) => {
    const body = parseBody(ChatRequestSchema, req.body);
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });

    let started = false;
    let beat: NodeJS.Timeout | undefined;
    const emit = (e: SseEvent) => {
      if (res.destroyed || res.writableEnded) return;
      if (!started) {
        started = true;
        startStream(res);
        // SSE comment line: keeps proxies from closing an idle stream while the model thinks.
        beat = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
        }, deps.heartbeatMs ?? HEARTBEAT_MS);
      }
      res.write(`data: ${JSON.stringify(e)}\n\n`);
      (res as Response & { flush?: () => void }).flush?.();
    };

    res.on('close', () => clearInterval(beat));
    try {
      await answerQuestion(req.userId!, body, emit, {
        llm: deps.llm,
        embedder: deps.embedder,
        minSimilarity: config.minSimilarity,
        signal: ac.signal,
      });
    } catch (err) {
      // Before the first event the normal error handler can still answer with JSON (400/404).
      if (!started) throw err;
      if (!ac.signal.aborted) {
        logger.error({ err }, 'chat failed mid-stream');
        emit({ type: 'error', message: LLM_UNAVAILABLE_MESSAGE });
      }
    }
    clearInterval(beat);
    if (started) res.end();
  });

  r.get('/conversations', requireAuth, async (req, res) => {
    res.json({ conversations: await listConversations(req.userId!) });
  });

  r.get('/conversations/:id', requireAuth, async (req, res) => {
    const id = String(req.params.id);
    const found = UUID.test(id) ? await getConversation(req.userId!, id) : null;
    if (!found) throw notFound('Conversation');
    res.json(found);
  });

  r.delete('/conversations/:id', requireAuth, async (req, res) => {
    const id = String(req.params.id);
    if (!UUID.test(id) || !(await deleteConversation(req.userId!, id))) throw notFound('Conversation');
    res.status(204).end();
  });

  return r;
}

function startStream(res: Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}
