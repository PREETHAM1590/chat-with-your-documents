export interface Embedder {
  dims: 384;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(q: string): Promise<number[]>;
}

/** bge query instruction; applied only to queries, never to document chunks. */
export const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

/** Texts per model call; the ingest pipeline also reports progress at this granularity. */
export const BATCH_SIZE = 32;
