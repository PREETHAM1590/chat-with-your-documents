import { Redis } from 'ioredis';
import { config } from '../config';

let client: Redis | undefined;

/** Shared lazy ioredis client (db comes from REDIS_URL). */
export function getRedis(): Redis {
  client ??= new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  return client;
}
