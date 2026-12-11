import { Router } from 'express';
import type { RequestHandler, Response } from 'express';
import { LoginSchema, SignupSchema } from '@rag/shared';
import { config } from '../config';
import { AppError } from '../lib/errors';
import { parseBody } from '../lib/validate';
import { hashPassword, verifyPassword } from './password';
import { SESSION_MAX_AGE_MS, signToken } from './jwt';
import { requireAuth } from './middleware';
import { createUser, findUserByEmail, findUserById, toDTO } from './repo';

const cookieOpts = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.nodeEnv === 'production',
  path: '/',
});

export const clearSession = (res: Response) => res.clearCookie('session', cookieOpts());

const setSession = (res: Response, userId: string) =>
  res.cookie('session', signToken(userId), { ...cookieOpts(), maxAge: SESSION_MAX_AGE_MS });

const invalid = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');

// Real hash (computed once) used to equalise timing when the email is unknown.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword('timing-equaliser'));

export function authRouter(limiter?: RequestHandler): Router {
  const r = Router();
  const guard: RequestHandler = limiter ?? ((_req, _res, next) => next());

  r.post('/signup', guard, async (req, res) => {
    const { email, password } = parseBody(SignupSchema, req.body);
    const row = await createUser(email, await hashPassword(password));
    if (!row) throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    setSession(res, row.id);
    res.status(201).json({ user: toDTO(row) });
  });

  r.post('/login', guard, async (req, res) => {
    const { email, password } = parseBody(LoginSchema, req.body);
    const row = await findUserByEmail(email);
    const ok = await verifyPassword(password, row?.password_hash ?? (await getDummyHash()));
    if (!row || !ok) throw invalid();
    setSession(res, row.id);
    res.json({ user: toDTO(row) });
  });

  r.post('/logout', (_req, res) => {
    clearSession(res);
    res.status(204).end();
  });

  r.get('/me', requireAuth, async (req, res) => {
    const row = await findUserById(req.userId!);
    if (!row) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    res.json({ user: toDTO(row) });
  });

  return r;
}
