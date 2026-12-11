import { randomUUID } from 'node:crypto';
import { LLM_UNAVAILABLE_MESSAGE, REFUSAL_TEXT } from '@rag/shared';
import type { SseEvent } from '@rag/shared';
import type { LlmClient } from '../answer/llm';
import { extractCitations } from '../answer/citations';
import { HISTORY_TURNS } from '../answer/prompt';
import type { Embedder } from '../embeddings/index';
import { notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { passesGate } from '../retrieval/gate';
import { search } from '../retrieval/search';
import { contentTerms } from '../retrieval/terms';
import { stemOverlap } from '../answer/stem';
import { createConversationWithMessage, findConversation, insertUserMessage, lastUserQuestion, recentHistory, saveAssistantMessage } from './repo';

export const TITLE_MAX = 80;
/** A question with fewer content terms than this is treated as a follow-up and searched together with the previous one. */
export const FOLLOW_UP_TERMS = 6;

/** Words that ask for more of the previous answer ("explain that"); they say nothing about the topic. */
const FOLLOW_UP_META_WORDS = new Set([
  'explain', 'elaborate', 'clarify', 'detail', 'details', 'expand', 'summarize', 'summarise', 'more', 'further', 'example', 'examples',
]);

export type ChatDeps = { llm: LlmClient; embedder: Embedder; minSimilarity: number; signal?: AbortSignal };

/**
 * Answers one question for `userId`: validates conversation ownership (404), stores the question,
 * retrieves, gates, asks the model, validates citations and stores the answer. Progress goes out
 * through `emit`. Nothing is emitted before the conversation is validated, so the caller can still
 * send a plain JSON error. If `deps.signal` aborts, the model call is cancelled and no assistant
 * message is stored.
 */
export async function answerQuestion(
  userId: string,
  req: { conversationId?: string; question: string },
  emit: (e: SseEvent) => void,
  deps: ChatDeps,
): Promise<void> {
  const { question } = req;
  let conversationId: string;
  let history: { role: 'user' | 'assistant'; content: string }[] = [];
  let previousQuestion: string | null = null;
  if (req.conversationId !== undefined) {
    const conv = await findConversation(userId, req.conversationId);
    if (!conv) throw notFound('Conversation');
    conversationId = conv.id;
    previousQuestion = await lastUserQuestion(userId, conv.id);
    history = await recentHistory(userId, conv.id, HISTORY_TURNS * 2);
    await insertUserMessage(userId, conversationId, question);
  } else {
    conversationId = (await createConversationWithMessage(userId, question.slice(0, TITLE_MAX), question)).conversationId;
  }

  const messageId = randomUUID();
  emit({ type: 'meta', conversationId, messageId });

  const ownTerms = contentTerms(question);
  const followUp = previousQuestion !== null && ownTerms.length < FOLLOW_UP_TERMS;
  const retrievalQuery = followUp ? `${previousQuestion} ${question}` : question;
  const { results, bestSimilarity } = await search(userId, retrievalQuery, { embedder: deps.embedder });
  if (deps.signal?.aborted) return;

  // A short follow-up is searched together with the previous question, which could let the old topic carry
  // an unrelated new one ("and the weather?"). So the follow-up's own words must also appear in the sources.
  const topicTerms = followUp ? ownTerms.filter((t) => !FOLLOW_UP_META_WORDS.has(t)) : [];
  const ownTermsGrounded =
    topicTerms.length === 0 || results.some((r) => stemOverlap(topicTerms, `${r.heading ?? ''} ${r.content}`) > 0);
  if (!ownTermsGrounded || !passesGate(results, retrievalQuery, deps.minSimilarity, bestSimilarity)) {
    await saveAssistantMessage(userId, { id: messageId, conversationId, content: REFUSAL_TEXT, refused: true, citations: [] });
    emit({ type: 'token', text: REFUSAL_TEXT });
    emit({ type: 'done', refused: true });
    return;
  }

  let raw: string;
  try {
    raw = await deps.llm.stream({ question, sources: results, history }, (text) => emit({ type: 'token', text }), deps.signal);
  } catch (err) {
    if (deps.signal?.aborted) return;
    logger.error({ err, userId }, 'answer model failed');
    emit({ type: 'error', message: LLM_UNAVAILABLE_MESSAGE });
    return;
  }
  if (deps.signal?.aborted) return;

  const extracted = extractCitations(raw, results);
  const stored = await saveAssistantMessage(userId, {
    id: messageId,
    conversationId,
    content: extracted.answer,
    refused: extracted.refused,
    citations: extracted.citations.map((c) => ({ ...c, chunkId: results[c.marker - 1]!.chunkId })),
  });
  // Stored text can differ from the streamed raw text: validation, or a document deleted mid-answer.
  if (stored.content !== raw) emit({ type: 'replace', text: stored.content });
  if (stored.citations.length > 0) {
    emit({ type: 'citations', citations: extracted.citations.filter((c) => stored.citations.some((k) => k.marker === c.marker)) });
  }
  emit({ type: 'done', refused: stored.refused });
}
