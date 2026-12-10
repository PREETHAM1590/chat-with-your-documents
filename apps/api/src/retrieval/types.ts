export type Retrieved = {
  chunkId: string;
  documentId: string;
  versionId: string;
  version: number;
  documentName: string;
  heading: string | null;
  content: string;
  kind: 'text' | 'table';
  pageStart: number | null;
  pageEnd: number | null;
  similarity: number;
  termCoverage: number;
  score: number;
};
