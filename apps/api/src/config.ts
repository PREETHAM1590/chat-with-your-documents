import { z } from 'zod';

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const opt = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema.optional());

/** Express 'trust proxy' value: hop count, or an address/range list. 'true' (trust everything) is rejected. */
const trustProxy = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .refine((v) => v !== 'true' && !/^-/.test(v), 'TRUST_PROXY must be a hop count or an address list')
    .transform((v): number | boolean | string => {
      if (v === 'false' || v === '0') return false;
      if (/^\d+$/.test(v)) return Number(v);
      return v;
    })
    .default(false),
);

/** The .env.example value (and anything like it) must never sign tokens in production. */
const PLACEHOLDER_SECRET = /^change-?me/i;

const EnvSchema = z.object({
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(4000)),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  DEEPSEEK_API_KEY: opt(z.string().min(1)),
  DEEPSEEK_MODEL: z.preprocess(emptyToUndefined, z.string().default('deepseek-v4-pro')),
  DEEPSEEK_BASE_URL: z.preprocess(emptyToUndefined, z.url().default('https://api.deepseek.com')),
  LLM_PROVIDER: opt(z.enum(['deepseek', 'mock'])),
  MAX_UPLOAD_MB: z.preprocess(emptyToUndefined, z.coerce.number().positive().default(25)),
  FILES_DIR: z.preprocess(emptyToUndefined, z.string().default('./data/files')),
  MIN_SIMILARITY: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(1).default(0.5)),
  EMBEDDING_MODEL: z.preprocess(emptyToUndefined, z.string().default('Xenova/bge-small-en-v1.5')),
  WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().default('http://localhost:3000')),
  TRUST_PROXY: trustProxy,
}).superRefine((e, ctx) => {
  if (e.NODE_ENV === 'production' && PLACEHOLDER_SECRET.test(e.JWT_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'placeholder secret not allowed in production' });
  }
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  deepseekApiKey?: string;
  deepseekModel: string;
  deepseekBaseUrl: string;
  llmProvider: 'deepseek' | 'mock';
  maxUploadBytes: number;
  filesDir: string;
  minSimilarity: number;
  embeddingModel: string;
  webOrigin: string;
  /** Value for Express 'trust proxy' (false = do not trust X-Forwarded-For). */
  trustProxy: number | boolean | string;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Variable names only, never values (they may be secrets).
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'env')))];
    throw new Error(`Invalid environment configuration. Check: ${names.join(', ')}`);
  }
  const e = parsed.data;
  const llmProvider = e.LLM_PROVIDER ?? (e.DEEPSEEK_API_KEY ? 'deepseek' : 'mock');
  if (llmProvider === 'deepseek' && !e.DEEPSEEK_API_KEY) {
    throw new Error('Invalid environment configuration. Check: DEEPSEEK_API_KEY (required when LLM_PROVIDER=deepseek)');
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    jwtSecret: e.JWT_SECRET,
    deepseekApiKey: e.DEEPSEEK_API_KEY,
    deepseekModel: e.DEEPSEEK_MODEL,
    deepseekBaseUrl: e.DEEPSEEK_BASE_URL,
    llmProvider,
    maxUploadBytes: Math.round(e.MAX_UPLOAD_MB * 1024 * 1024),
    filesDir: e.FILES_DIR,
    minSimilarity: e.MIN_SIMILARITY,
    embeddingModel: e.EMBEDDING_MODEL,
    webOrigin: e.WEB_ORIGIN,
    trustProxy: e.TRUST_PROXY,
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
