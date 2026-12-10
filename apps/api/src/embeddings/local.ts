import type { Embedder } from './index';
import { BATCH_SIZE, QUERY_PREFIX } from './index';
import { config } from '../config';

type Extractor = (
  texts: string[],
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

let extractor: Promise<Extractor> | undefined;

/**
 * Loads the ONNX pipeline on first use. The promise (not the result) is cached so concurrent
 * first calls share one load; a failed load is forgotten so the next call can retry.
 */
function loadExtractor(): Promise<Extractor> {
  extractor ??= (async () => {
    const { pipeline } = await import('@huggingface/transformers');
    return (await pipeline('feature-extraction', config.embeddingModel, { dtype: 'q8' })) as unknown as Extractor;
  })().catch((err: unknown) => {
    extractor = undefined;
    throw err;
  });
  return extractor;
}

async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const run = await loadExtractor();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const t = await run(texts.slice(i, i + BATCH_SIZE), { pooling: 'mean', normalize: true });
    out.push(...t.tolist());
  }
  return out;
}

let instance: Embedder | undefined;

/** Process-wide singleton. Creating it is free; the model loads on the first embed call. */
export function getLocalEmbedder(): Embedder {
  instance ??= {
    dims: 384,
    embedDocuments: (texts) => embed(texts),
    embedQuery: async (q) => (await embed([QUERY_PREFIX + q]))[0]!,
  };
  return instance;
}
