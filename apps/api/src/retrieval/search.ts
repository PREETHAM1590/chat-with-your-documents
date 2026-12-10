import { query } from '../db/pool';
import type { Embedder } from '../embeddings/index';
import { contentTerms, termCoverage } from './terms';
import type { Retrieved } from './types';

const CANDIDATES = 30;
const RRF_K = 60;

type Row = {
  chunk_id: string;
  document_id: string;
  version_id: string;
  version: number;
  document_name: string;
  heading: string | null;
  content: string;
  kind: 'text' | 'table';
  page_start: number | null;
  page_end: number | null;
  similarity: number;
};

const COLUMNS = `c.id AS chunk_id, c.document_id, c.version_id, v.version, d.display_name AS document_name,
  c.heading, c.content, c.kind, c.page_start, c.page_end, (1 - (c.embedding <=> $2::vector))::float8 AS similarity`;

// Only way to reach chunks: owned by the user, in a document the user owns, at its current version.
const FROM = `FROM chunks c
  JOIN documents d ON d.id = c.document_id AND d.user_id = $1 AND d.current_version_id = c.version_id
  JOIN document_versions v ON v.id = c.version_id`;

/** User-scoped hybrid retrieval: vector top 30 + FTS top 30, fused with RRF (k=60), top `k` returned. */
export async function search(userId: string, q: string, deps: { embedder: Embedder }, k = 8): Promise<Retrieved[]> {
  const qvec = await deps.embedder.embedQuery(q);
  const lit = `[${qvec.join(',')}]`;

  const vectorRows = await query<Row>(
    `SELECT ${COLUMNS} ${FROM}
     WHERE c.user_id = $1
     ORDER BY c.embedding <=> $2::vector
     LIMIT ${CANDIDATES}`,
    [userId, lit],
  );
  const ftsRows = await query<Row>(
    `SELECT ${COLUMNS} ${FROM}, websearch_to_tsquery('english', $3) tsq
     WHERE c.user_id = $1 AND c.tsv @@ tsq
     ORDER BY ts_rank_cd(c.tsv, tsq) DESC, c.id
     LIMIT ${CANDIDATES}`,
    [userId, lit, q],
  );

  const fused = new Map<string, { row: Row; score: number }>();
  const add = (rows: Row[]) =>
    rows.forEach((row, i) => {
      const e = fused.get(row.chunk_id) ?? { row, score: 0 };
      e.score += 1 / (RRF_K + i + 1);
      fused.set(row.chunk_id, e);
    });
  add(vectorRows);
  add(ftsRows);

  const terms = contentTerms(q);
  return [...fused.values()]
    .sort((a, b) => b.score - a.score || a.row.chunk_id.localeCompare(b.row.chunk_id))
    .slice(0, k)
    .map(({ row, score }) => ({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      versionId: row.version_id,
      version: row.version,
      documentName: row.document_name,
      heading: row.heading,
      content: row.content,
      kind: row.kind,
      pageStart: row.page_start,
      pageEnd: row.page_end,
      similarity: row.similarity,
      termCoverage: termCoverage(terms, `${row.heading ?? ''} ${row.content}`),
      score,
    }));
}
