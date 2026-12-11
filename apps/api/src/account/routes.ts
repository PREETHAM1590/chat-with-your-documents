import { Router } from 'express';
import { DeleteAccountSchema } from '@rag/shared';
import { requireAuth } from '../auth/middleware';
import { clearSession } from '../auth/routes';
import { findUserById } from '../auth/repo';
import { purgeAfterDelete } from '../documents/purge';
import type { Dequeue } from '../documents/purge';
import { deleteAccount } from '../documents/repo';
import { AppError } from '../lib/errors';
import { parseBody } from '../lib/validate';

export function accountRouter(deps: { dequeue: Dequeue }): Router {
  const r = Router();
  r.use(requireAuth);

  // Deletes the signed-in user and everything they own. The caller must re-type their own email.
  r.delete('/', async (req, res) => {
    const userId = req.userId!;
    const { email } = parseBody(DeleteAccountSchema, req.body);
    const user = await findUserById(userId);
    if (!user || user.email.toLowerCase() !== email.toLowerCase()) {
      throw new AppError(400, 'CONFIRMATION_MISMATCH', 'The email does not match this account.');
    }
    const removed = await deleteAccount(userId);
    if (removed) await purgeAfterDelete(removed, deps.dequeue, userId);
    clearSession(res);
    res.status(204).end();
  });

  return r;
}
