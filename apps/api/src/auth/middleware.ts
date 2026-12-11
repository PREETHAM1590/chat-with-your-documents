import type { RequestHandler } from 'express';
import { query } from '../db/pool';
import { AppError } from '../lib/errors';
import { verifyToken } from './jwt';

declare module 'express-serve-static-core' {
  interface Request {
    userId?: string;
  }
}

// The signed token alone is not enough: a deleted account's cookie must stop working at once,
// so the user row is checked on every authenticated request.
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = typeof req.cookies?.session === 'string' ? req.cookies.session : undefined;
  const verified = token ? verifyToken(token) : null;
  if (!verified) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    return;
  }
  const rows = await query('SELECT 1 FROM users WHERE id = $1', [verified.userId]);
  if (rows.length === 0) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    return;
  }
  req.userId = verified.userId;
  next();
};
