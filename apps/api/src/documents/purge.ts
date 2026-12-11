import { logger } from '../lib/logger';
import { removeFiles, removeUserDir } from './storage';

export type Dequeue = (versionIds: string[]) => Promise<void>;

/**
 * Cleanup that must only happen AFTER the delete transaction committed: unlink the files and drop
 * queued ingest jobs. The database no longer references any of it, so a failure here is logged and
 * must not turn a successful delete into an error (a leftover file is orphaned disk, not data a
 * user can reach). `userDir` additionally sweeps the user's whole directory (account deletion).
 */
export async function purgeAfterDelete(
  removed: { versionIds: string[]; paths: string[] },
  dequeue: Dequeue,
  userDir?: string,
): Promise<void> {
  const steps: [string, () => Promise<void>][] = [
    ['files', () => removeFiles(removed.paths)],
    ['jobs', () => (removed.versionIds.length > 0 ? dequeue(removed.versionIds) : Promise.resolve())],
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
