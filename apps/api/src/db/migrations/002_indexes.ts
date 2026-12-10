// Lookup indexes for foreign keys used by activation (chunk deletes by version/document),
// delete cascades and message reads. citations(message_id) and citations(document_id)
// already exist from 001_init.
export const sql = /* sql */ `
CREATE INDEX IF NOT EXISTS chunks_version_idx ON chunks (version_id);
CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks (document_id);
CREATE INDEX IF NOT EXISTS citations_chunk_idx ON citations (chunk_id);
CREATE INDEX IF NOT EXISTS messages_conversation_id_idx ON messages (conversation_id);
`;
