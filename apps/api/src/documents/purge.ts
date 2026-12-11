import { logger } from '../lib/logger';
import { removeFiles, removeUserDir } from './storage';

export type Dequeue = (versionIds: string[]) => Promise<void>;

/** Upper bound for dropping queued jobs: with Redis down the BullMQ call would otherwise never settle. */
export const DEQUEUE_TIMEOUT_MS = 2000;

function withTimeout<T>(run: () => Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Cleanup that must only happen AFTER the delete transaction committed: unlink the files and drop
 * queued ingest jobs. The database no longer references any of it, so a failure here is logged and
 * must not turn a successful delete into an error (a leftover file is orphaned disk, not data a
 * user can reach). Dropping jobs is time-bounded so a delete never hangs when Redis is down.
 * `userDir` additionally sweeps the user's whole directory (account deletion).
 */
export async function purgeAfterDelete(
  removed: { versionIds: string[]; paths: string[] },
  dequeue: Dequeue,
  userDir?: string,
  opts: { dequeueTimeoutMs?: number } = {},
): Promise<void> {
  const ms = opts.dequeueTimeoutMs ?? DEQUEUE_TIMEOUT_MS;
  const steps: [string, () => Promise<void>][] = [
    ['files', () => removeFiles(removed.paths)],
    ['jobs', () => (removed.versionIds.length > 0 ? withTimeout(() => dequeue(removed.versionIds), ms) : Promise.resolve())],
  ];
  if (userDir) steps.push(['user dir', () => removeUserDir(userDir)]);
  for (const [what, run] of steps) {
    try {
      await run();
    } catch (err) {
      logger.warn({ err, what }, 'post-delete cleanup failed');
    }
  }
}
