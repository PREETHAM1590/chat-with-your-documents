import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import type { Request } from 'express';
import { getRedis } from './redis';

export function makeLimiter(opts: { name: string; windowMs: number; limit: number; keyFn?: (req: Request) => string }) {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: opts.keyFn ? (req) => opts.keyFn!(req) : (req) => ipKeyGenerator(req.ip ?? 'unknown'),
    store: new RedisStore({
      prefix: `rl:${opts.name}:`,
      sendCommand: (...args: string[]) => getRedis().call(args[0]!, ...args.slice(1)) as never,
    }),
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' } });
    },
  });
}
