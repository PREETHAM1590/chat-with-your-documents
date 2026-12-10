import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';

const base = {
  DATABASE_URL: 'postgres://rag:rag@localhost:5432/rag',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it("defaults llmProvider to 'mock' when ANTHROPIC_API_KEY is unset", () => {
    expect(loadConfig({ ...base }).llmProvider).toBe('mock');
  });

  it("uses 'anthropic' when key present and LLM_PROVIDER unset", () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-test' });
    expect(c.llmProvider).toBe('anthropic');
    expect(c.anthropicApiKey).toBe('sk-test');
  });

  it('LLM_PROVIDER=mock wins over a present key', () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-test', LLM_PROVIDER: 'mock' });
    expect(c.llmProvider).toBe('mock');
  });

  it('rejects JWT_SECRET shorter than 32 chars without echoing the value', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short-secret' })).toThrow(/JWT_SECRET/);
    try {
      loadConfig({ ...base, JWT_SECRET: 'short-secret' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('short-secret');
    }
  });

  it('maxUploadBytes = MAX_UPLOAD_MB * 1024 * 1024, default 25 MB', () => {
    expect(loadConfig({ ...base }).maxUploadBytes).toBe(25 * 1024 * 1024);
    expect(loadConfig({ ...base, MAX_UPLOAD_MB: '5' }).maxUploadBytes).toBe(5 * 1024 * 1024);
  });

  it('applies documented defaults', () => {
    const c = loadConfig({ ...base });
    expect(c).toMatchObject({
      port: 4000,
      anthropicModel: 'claude-sonnet-5-5',
      filesDir: './data/files',
      minSimilarity: 0.5,
      embeddingModel: 'Xenova/bge-small-en-v1.5',
    });
  });
});
