export type Extractor = (
  texts: string[],
  opts: { pooling: 'cls'; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

/**
 * Loads the ONNX feature-extraction pipeline. transformers.js does not read HF_HOME itself, so the
 * model cache location is applied here: the Docker image bakes the model into HF_HOME at build
 * time (prefetch.ts) and the runtime finds it there instead of downloading on the first request.
 */
export async function loadExtractor(model: string): Promise<Extractor> {
  const { pipeline, env } = await import('@huggingface/transformers');
  if (process.env.HF_HOME) env.cacheDir = process.env.HF_HOME;
  return (await pipeline('feature-extraction', model, { dtype: 'q8' })) as unknown as Extractor;
}
