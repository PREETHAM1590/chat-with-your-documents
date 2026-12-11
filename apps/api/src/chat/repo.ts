import type { CitationDTO, ConversationDTO, MessageDTO } from '@rag/shared';
import { REFUSAL_TEXT } from '@rag/shared';
import { query, withTx } from '../db/pool';

type ConvRow = { id: string; title: string; created_at: Date };
const toConv = (r: ConvRow): ConversationDTO => ({ id: r.id, title: r.title, createdAt: r.created_at.toISOString() });

/** Creates a conversation and its first user message in one transaction. */
export async function createConversationWithMessage(
  userId: string,
  title: string,
  content: string,
): Promise<{ conversationId: string }> {
  return withTx(async (c) => {
    const r = await c.query<{ id: string }>('INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id', [userId, title]);
    const conversationId = r.rows[0]!.id;
    await c.query(`INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($2, $1, 'user', $3)`, [userId, conversationId, content]);
    return { conversationId };
  });
}

/** The user's conversation, or null if it does not exist or belongs to someone else. */
export async function findConversation(userId: string, id: string): Promise<ConversationDTO | null> {
  const rows = await query<ConvRow>('SELECT id, title, created_at FROM conversations WHERE user_id = $1 AND id = $2', [userId, id]);
  return rows[0] ? toConv(rows[0]) : null;
}

export async function listConversations(userId: string): Promise<ConversationDTO[]> {
  const rows = await query<ConvRow>(
    'SELECT id, title, created_at FROM conversations WHERE user_id = $1 ORDER BY created_at DESC, id',
    [userId],
  );
  return rows.map(toConv);
}

export async function deleteConversation(userId: string, id: string): Promise<boolean> {
  const rows = await query('DELETE FROM conversations WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id]);
  return rows.length > 0;
}

export async function insertUserMessage(userId: string, conversationId: string, content: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($2, $1, 'user', $3) RETURNING id`,
    [userId, conversationId, content],
  );
  return rows[0]!.id;
}

/** Text of the most recent user question in the conversation (call before inserting the new one). */
export async function lastUserQuestion(userId: string, conversationId: string): Promise<string | null> {
  const rows = await query<{ content: string }>(
    `SELECT content FROM messages WHERE user_id = $1 AND conversation_id = $2 AND role = 'user'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [userId, conversationId],
  );
  return rows[0]?.content ?? null;
}

/**
 * The last `limit` usable turns, oldest first (call before inserting the new question).
 * Tombstoned messages and refusals are left out: they carry no content worth conditioning on.
 */
export async function recentHistory(
  userId: string,
  conversationId: string,
  limit: number,
): Promise<{ role: 'user' | 'assistant'; content: string }[]> {
  const rows = await query<{ role: 'user' | 'assistant'; content: string }>(
    `SELECT role, content FROM (
       SELECT role, content, created_at, id FROM messages
       WHERE user_id = $1 AND conversation_id = $2 AND removed_reason IS NULL AND NOT (role = 'assistant' AND refused)
       ORDER BY created_at DESC, id DESC LIMIT $3
     ) t ORDER BY created_at, id`,
    [userId, conversationId, limit],
  );
  return rows;
}

export type NewCitation = CitationDTO & { chunkId: string };

/**
 * Stores the assistant message and its citations atomically. A document can change while the model is
 * answering: activation of a newer version deletes the old chunks (the citation keeps its text with a null
 * `chunk_id`), and a delete removes the document itself (that citation is dropped). If every citation was
 * dropped, the answer is stored as the refusal. Returns what was actually stored.
 */
export async function saveAssistantMessage(
  userId: string,
  m: { id: string; conversationId: string; content: string; refused: boolean; citations: NewCitation[] },
): Promise<{ content: string; refused: boolean; citations: NewCitation[] }> {
  return withTx(async (c) => {
    const kept: NewCitation[] = [];
    for (const k of m.citations) {
      // Lock the version so a concurrent delete waits until this transaction ends.
      const alive = await c.query(
        `SELECT 1 FROM document_versions v JOIN documents d ON d.id = v.document_id AND d.user_id = $1
         WHERE v.id = $3 AND v.document_id = $2 AND v.user_id = $1 FOR KEY SHARE OF v, d`,
        [userId, k.documentId, k.versionId],
      );
      if (alive.rowCount) kept.push(k);
    }
    const dropped = m.citations.length > 0 && kept.length === 0;
    const content = dropped ? REFUSAL_TEXT : m.content;
    const refused = dropped ? true : m.refused;
    await c.query(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, refused) VALUES ($1, $3, $2, 'assistant', $4, $5)`,
      [m.id, userId, m.conversationId, content, refused],
    );
    for (const k of kept) {
      await c.query(
        `INSERT INTO citations (message_id, user_id, document_id, version_id, chunk_id, marker, version_number, document_name, page, snippet)
         VALUES ($1, $2, $3, $4, (SELECT id FROM chunks WHERE id = $5 AND user_id = $2), $6, $7, $8, $9, $10)`,
        [m.id, userId, k.documentId, k.versionId, k.chunkId, k.marker, k.version, k.documentName, k.page, k.snippet],
      );
    }
    return { content, refused, citations: kept };
  });
}

type MsgRow = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  refused: boolean;
  removed_reason: string | null;
  created_at: Date;
};
type CitRow = {
  message_id: string;
  document_id: string;
  version_id: string;
  version_number: number;
  document_name: string;
  marker: number;
  page: number | null;
  snippet: string;
  current_version_id: string | null;
};

export async function getConversation(
  userId: string,
  id: string,
): Promise<{ conversation: ConversationDTO; messages: MessageDTO[] } | null> {
  const conversation = await findConversation(userId, id);
  if (!conversation) return null;
  const msgs = await query<MsgRow>(
    `SELECT id, role, content, refused, removed_reason, created_at FROM messages
     WHERE user_id = $1 AND conversation_id = $2 ORDER BY created_at, id`,
    [userId, id],
  );
  const cits = await query<CitRow>(
    `SELECT c.message_id, c.document_id, c.version_id, c.version_number, c.document_name, c.marker, c.page, c.snippet,
            d.current_version_id
     FROM citations c
     JOIN messages m ON m.id = c.message_id AND m.user_id = $1 AND m.conversation_id = $2
     LEFT JOIN documents d ON d.id = c.document_id AND d.user_id = $1
     WHERE c.user_id = $1 ORDER BY c.marker`,
    [userId, id],
  );
  const byMessage = new Map<string, CitationDTO[]>();
  for (const r of cits) {
    const list = byMessage.get(r.message_id) ?? [];
    list.push({
      marker: r.marker,
      documentId: r.document_id,
      documentName: r.document_name,
      versionId: r.version_id,
      version: r.version_number,
      page: r.page,
      snippet: r.snippet,
      superseded: r.current_version_id !== r.version_id,
    });
    byMessage.set(r.message_id, list);
  }
  return {
    conversation,
    messages: msgs.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.removed_reason === null ? m.content : '',
      refused: m.refused,
      removedReason: m.removed_reason,
      citations: m.removed_reason === null ? (byMessage.get(m.id) ?? []) : [],
      createdAt: m.created_at.toISOString(),
    })),
  };
}
