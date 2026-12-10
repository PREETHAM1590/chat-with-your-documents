import type { ErrorRequestHandler } from 'express';
import { logger } from './logger';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what = 'Resource'): AppError => new AppError(404, 'not_found', `${what} not found`);
export const badRequest = (msg: string): AppError => new AppError(400, 'bad_request', msg);

// Express identifies error middleware by arity (4 args), so `next` must stay.
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // body-parser and friends attach an HTTP status to client errors.
  const status = (err as { status?: unknown; statusCode?: unknown })?.status ?? (err as { statusCode?: unknown })?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const type = (err as { type?: unknown }).type;
    const code =
      type === 'entity.parse.failed' ? 'BAD_JSON' : status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 400 ? 'bad_request' : 'client_error';
    const message =
      code === 'BAD_JSON' ? 'Malformed JSON body' : status === 413 ? 'Request body too large' : 'Bad request';
    res.status(status).json({ error: { code, message } });
    return;
  }
  logger.error({ err, method: req.method, path: req.path }, 'unhandled error');
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong' } });
};
