import { logger } from '../lib/logger';
import { pool } from './pool';
import { runMigrations } from './migrate';

// One-shot: `node dist/migrate.js` (also run by server/worker on start; idempotent and lock-serialised).
runMigrations()
  .then(() => logger.info('migrations up to date'))
  .catch((err) => {
    logger.error({ err }, 'migration failed');
    process.exitCode = 1;
  })
  .finally(() => pool.end());
