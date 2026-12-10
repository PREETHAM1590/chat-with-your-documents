import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors';
import { verifyToken } from './jwt';

declare module 'express-serve-static-core' {
  interface Request {
    userId?: string;
  }
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  const token = typeof req.cookies?.session === 'string' ? req.cookies.session : undefined;
  const verified = token ? verifyToken(token) : null;
  if (!verified) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    return;
  }
  req.userId = verified.userId;
  next();
};
