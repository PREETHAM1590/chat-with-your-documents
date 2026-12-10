import jwt from 'jsonwebtoken';
import { config } from '../config';

export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function signToken(userId: string): string {
  return jwt.sign({}, config.jwtSecret, { algorithm: 'HS256', subject: userId, expiresIn: '7d' });
}

export function verifyToken(t: string): { userId: string } | null {
  try {
    const payload = jwt.verify(t, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload === 'string' || typeof payload.sub !== 'string') return null;
    return { userId: payload.sub };
  } catch {
    return null;
  }
}
