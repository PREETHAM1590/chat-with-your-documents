/**
 * Image-build step: downloads the embedding model into HF_HOME and runs one real embedding, so a
 * broken onnxruntime-node or a missing model fails the BUILD rather than the first upload.
 * Deliberately independent of config.ts (no database/secret env exists at build time).
 */
import { loadExtractor } from './model';

const model = process.env.EMBEDDING_MODEL || 'Xenova/bge-small-en-v1.5';

async function main(): Promise<void> {
  const t0 = Date.now();
  const run = await loadExtractor(model);
  const out = (await run(['prefetch smoke test'], { pooling: 'cls', normalize: true })).tolist()[0]!;
  const norm = Math.sqrt(out.reduce((a, b) => a + b * b, 0));
  if (out.length !== 384 || Math.abs(norm - 1) > 1e-3) {
    throw new Error(`unexpected embedding: dims=${out.length} norm=${norm}`);
  }
  console.log(`model ${model} ready in ${process.env.HF_HOME ?? 'default cache'} (dims=${out.length}, norm=${norm.toFixed(4)}, ${Date.now() - t0} ms)`);
}

main().catch((err) => {
  console.error('prefetch failed:', err);
  process.exit(1);
});
