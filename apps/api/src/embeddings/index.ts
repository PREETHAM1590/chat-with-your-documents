export interface Embedder {
  dims: 384;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(q: string): Promise<number[]>;
}
