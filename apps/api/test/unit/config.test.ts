import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/config';

const base = {
  DATABASE_URL: 'postgres://rag:rag@localhost:5432/rag',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it("defaults llmProvider to 'mock' when DEEPSEEK_API_KEY is unset", () => {
    expect(loadConfig({ ...base }).llmProvider).toBe('mock');
  });

  it("uses 'deepseek' when key present and LLM_PROVIDER unset", () => {
    const c = loadConfig({ ...base, DEEPSEEK_API_KEY: 'sk-test' });
    expect(c.llmProvider).toBe('deepseek');
    expect(c.deepseekApiKey).toBe('sk-test');
  });

  it('ignores the removed ANTHROPIC_* variables', () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-ant-old' });
    expect(c.llmProvider).toBe('mock');
    expect(c).not.toHaveProperty('anthropicApiKey');
  });

  it('LLM_PROVIDER=deepseek without a key names the variable, not a value', () => {
    expect(() => loadConfig({ ...base, LLM_PROVIDER: 'deepseek' })).toThrow(/DEEPSEEK_API_KEY/);
  });

  it('rejects the removed LLM_PROVIDER=anthropic', () => {
    expect(() => loadConfig({ ...base, LLM_PROVIDER: 'anthropic', DEEPSEEK_API_KEY: 'sk-test' })).toThrow(/LLM_PROVIDER/);
  });

  it('a bad DEEPSEEK_BASE_URL error names the variable, never the value', () => {
    let msg = '';
    try {
      loadConfig({ ...base, DEEPSEEK_API_KEY: 'sk-secret', DEEPSEEK_BASE_URL: 'not a url' });
    } catch (e) {
      msg = String((e as Error).message);
    }
    expect(msg).toMatch(/DEEPSEEK_BASE_URL/);
    expect(msg).not.toContain('not a url');
    expect(msg).not.toContain('sk-secret');
  });

  it('LLM_PROVIDER=mock wins over a present key', () => {
    const c = loadConfig({ ...base, DEEPSEEK_API_KEY: 'sk-test', LLM_PROVIDER: 'mock' });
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
      deepseekModel: 'deepseek-v4-pro',
      deepseekBaseUrl: 'https://api.deepseek.com',
      filesDir: './data/files',
      minSimilarity: 0.5,
      embeddingModel: 'Xenova/bge-small-en-v1.5',
    });
  });

  describe('TRUST_PROXY', () => {
    it('defaults to 0 hops (false): X-Forwarded-For is not trusted without opt-in', () => {
      expect(loadConfig({ ...base }).trustProxy).toBe(false);
      expect(loadConfig({ ...base, TRUST_PROXY: '' }).trustProxy).toBe(false);
      expect(loadConfig({ ...base, TRUST_PROXY: '0' }).trustProxy).toBe(false);
      expect(loadConfig({ ...base, TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    });

    it('parses a hop count as a number', () => {
      expect(loadConfig({ ...base, TRUST_PROXY: '1' }).trustProxy).toBe(1);
      expect(loadConfig({ ...base, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    });

    it('passes address lists / named ranges through as strings', () => {
      expect(loadConfig({ ...base, TRUST_PROXY: 'loopback, 10.0.0.0/8' }).trustProxy).toBe('loopback, 10.0.0.0/8');
    });

    it('rejects "true" (trusts every hop, so any client could spoof its IP) and negatives', () => {
      expect(() => loadConfig({ ...base, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
      expect(() => loadConfig({ ...base, TRUST_PROXY: '-1' })).toThrow(/TRUST_PROXY/);
    });
  });

  describe('JWT_SECRET placeholder', () => {
    const example = readFileSync(path.join(__dirname, '..', '..', '..', '..', '.env.example'), 'utf8');
    const placeholder = /^JWT_SECRET=(.*)$/m.exec(example)![1]!.trim();

    it('the .env.example placeholder is long enough to look valid...', () => {
      expect(placeholder.length).toBeGreaterThanOrEqual(32);
    });

    it('...but is rejected when NODE_ENV=production, without echoing it', () => {
      let msg = '';
      try {
        loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: placeholder });
      } catch (e) {
        msg = String((e as Error).message);
      }
      expect(msg).toMatch(/JWT_SECRET/);
      expect(msg).not.toContain(placeholder);
    });

    it('is tolerated outside production (local dev copies .env.example)', () => {
      expect(loadConfig({ ...base, NODE_ENV: 'development', JWT_SECRET: placeholder }).jwtSecret).toBe(placeholder);
    });

    it('a real random secret is accepted in production', () => {
      expect(loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'a1b2c3d4'.repeat(8) }).nodeEnv).toBe('production');
    });
  });
});
