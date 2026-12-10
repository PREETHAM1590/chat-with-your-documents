import { z } from 'zod';

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const opt = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema.optional());

const EnvSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(4000)),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  ANTHROPIC_API_KEY: opt(z.string().min(1)),
  ANTHROPIC_MODEL: z.preprocess(emptyToUndefined, z.string().default('claude-sonnet-5-5')),
  LLM_PROVIDER: opt(z.enum(['anthropic', 'mock'])),
  MAX_UPLOAD_MB: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(25)),
  FILES_DIR: z.preprocess(emptyToUndefined, z.string().default('./data/files')),
  MIN_SIMILARITY: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(1).default(0.5)),
  EMBEDDING_MODEL: z.preprocess(emptyToUndefined, z.string().default('Xenova/bge-small-en-v1.5')),
  WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:3000')),
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  anthropicApiKey?: string;
  anthropicModel: string;
  llmProvider: 'anthropic' | 'mock';
  maxUploadBytes: number;
  filesDir: string;
  minSimilarity: number;
  embeddingModel: string;
  webOrigin: string;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Variable names only, never values (they may be secrets).
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'env')))];
    throw new Error(`Invalid environment configuration. Check: ${names.join(', ')}`);
  }
  const e = parsed.data;
  const llmProvider = e.LLM_PROVIDER ?? (e.ANTHROPIC_API_KEY ? 'anthropic' : 'mock');
  if (llmProvider === 'anthropic' && !e.ANTHROPIC_API_KEY) {
    throw new Error('Invalid environment configuration. Check: ANTHROPIC_API_KEY (required when LLM_PROVIDER=anthropic)');
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    jwtSecret: e.JWT_SECRET,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    anthropicModel: e.ANTHROPIC_MODEL,
    llmProvider,
    maxUploadBytes: Math.round(e.MAX_UPLOAD_MB * 1024 * 1024),
    filesDir: e.FILES_DIR,
    minSimilarity: e.MIN_SIMILARITY,
    embeddingModel: e.EMBEDDING_MODEL,
    webOrigin: e.WEB_ORIGIN,
  };
}

let cached: Config | undefined;

/** Module singleton, parsed lazily from process.env on first access so importing this module never throws. */
export const config: Config = new Proxy({} as Config, {
  get(_t, prop) {
    cached ??= loadConfig(process.env);
    return cached[prop as keyof Config];
  },
  has(_t, prop) {
    cached ??= loadConfig(process.env);
    return prop in cached;
  },
  ownKeys() {
    cached ??= loadConfig(process.env);
    return Reflect.ownKeys(cached);
  },
  getOwnPropertyDescriptor(_t, prop) {
    cached ??= loadConfig(process.env);
    return Reflect.getOwnPropertyDescriptor(cached, prop);
  },
});
