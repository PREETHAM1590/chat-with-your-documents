'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { QUESTION_MAX_CHARS } from '@rag/shared';
import type { CitationDTO, ConversationDTO, MessageDTO, SseEvent } from '@rag/shared';
import { api, ApiError } from '../lib/api';
import { streamChat } from '../lib/sse';
import { CitationPanel } from './CitationPanel';
import { MessageView } from './MessageView';

type Draft = { text: string; citations: CitationDTO[]; refused: boolean };

export function ChatShell({ initialId }: { initialId?: string }) {
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>(initialId);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [citation, setCitation] = useState<CitationDTO | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = draft !== null;

  const loadList = useCallback(async () => {
    try {
      setConversations((await api<{ conversations: ConversationDTO[] }>('/conversations')).conversations);
    } catch {
      /* the list is a convenience; the thread still works */
    }
  }, []);

  const loadConversation = useCallback(async (id: string, keepError = false) => {
    try {
      const r = await api<{ conversation: ConversationDTO; messages: MessageDTO[] }>(`/conversations/${encodeURIComponent(id)}`);
      setMessages(r.messages);
      if (!keepError) setError(null);
    } catch (err) {
      setMessages([]);
      setError(err instanceof ApiError ? err.message : 'Could not load the conversation.');
    }
  }, []);

  useEffect(() => {
    void loadList();
    if (initialId) void loadConversation(initialId);
    return () => abort.current?.abort();
  }, [initialId, loadList, loadConversation]);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, draft]);

  function select(id: string | undefined) {
    if (busy) return;
    setActiveId(id);
    setCitation(null);
    setError(null);
    setMessages([]);
    window.history.pushState(null, '', id ? `/chat/${id}` : '/chat');
    if (id) void loadConversation(id);
  }

  async function remove(id: string) {
    try {
      await api(`/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (id === activeId) select(undefined);
      await loadList();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed.');
    }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setQuestion('');
    setError(null);
    setCitation(null);
    setStatus('Searching your documents…');
    setMessages((m) => [...m, { id: `local-${Date.now()}`, role: 'user', content: q, refused: false, removedReason: null, citations: [], createdAt: new Date().toISOString() }]);
    setDraft({ text: '', citations: [], refused: false });
    const ac = new AbortController();
    abort.current = ac;
    let convId = activeId;
    let failed = false;
    let final: Draft | null = null;
    const mirror: Draft = { text: '', citations: [], refused: false };
    const onEvent = (ev: SseEvent) => {
      switch (ev.type) {
        case 'meta':
          convId = ev.conversationId;
          setActiveId(ev.conversationId);
          window.history.replaceState(null, '', `/chat/${ev.conversationId}`);
          break;
        case 'token':
          setStatus('Answering…');
          mirror.text += ev.text;
          setDraft((d) => (d ? { ...d, text: d.text + ev.text } : d));
          break;
        case 'replace':
          mirror.text = ev.text;
          setDraft((d) => (d ? { ...d, text: ev.text } : d));
          break;
        case 'citations':
          mirror.citations = ev.citations;
          setDraft((d) => (d ? { ...d, citations: ev.citations } : d));
          break;
        case 'error':
          failed = true;
          setError(ev.message);
          break;
        case 'done':
          mirror.refused = ev.refused;
          setDraft((d) => (d ? { ...d, refused: ev.refused } : d));
          setStatus(ev.refused ? 'No answer found in your documents.' : 'Answer complete.');
          break;
      }
    };
    try {
      await streamChat({ question: q, conversationId: activeId }, onEvent, ac.signal);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        failed = true;
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
    }
    if (failed) setStatus('The answer failed.');
    // Keep what was streamed on screen (instead of flashing empty) until the saved thread is re-read.
    final = !failed && mirror.text ? mirror : null;
    if (final) {
      const f = final;
      setMessages((m) => [...m, { id: `local-a-${Date.now()}`, role: 'assistant', content: f.text, refused: f.refused, removedReason: null, citations: f.citations, createdAt: new Date().toISOString() }]);
    }
    setDraft(null);
    // Re-read the saved thread so ids, timestamps and the stored citations are what the server has.
    if (convId) await loadConversation(convId, failed);
    void loadList();
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="flex h-full">
      <nav aria-label="Conversations" className="hidden w-60 shrink-0 flex-col gap-2 overflow-y-auto border-r border-line bg-surface p-3 md:flex">
        <button type="button" className="btn" onClick={() => select(undefined)} disabled={busy}>
          New conversation
        </button>
        <ul className="space-y-1">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => select(c.id)}
                aria-current={c.id === activeId ? 'true' : undefined}
                disabled={busy}
                className={`min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-sm hover:bg-canvas ${c.id === activeId ? 'bg-canvas font-medium' : ''}`}
                title={c.title}
              >
                {c.title}
              </button>
              <button type="button" onClick={() => void remove(c.id)} disabled={busy} aria-label={`Delete conversation ${c.title}`} className="rounded px-1 text-xs text-muted hover:text-danger disabled:opacity-50">
                Delete
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-line bg-surface p-2 md:hidden">
          <label htmlFor="conversation-picker" className="sr-only">
            Conversation
          </label>
          <select id="conversation-picker" className="input" disabled={busy} value={activeId ?? ''} onChange={(e) => select(e.target.value || undefined)}>
            <option value="">New conversation</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {messages.length === 0 && !draft && (
            <p className="mx-auto mt-12 max-w-md text-center text-muted">Ask a question about your uploaded documents. Answers come only from your files, with citations.</p>
          )}
          {messages.map((m) => (
            <MessageView key={m.id} message={m} onOpenCitation={setCitation} />
          ))}
          {draft && (
            <MessageView
              message={{ role: 'assistant', content: draft.text, refused: draft.refused, removedReason: null, citations: draft.citations }}
              onOpenCitation={setCitation}
              streaming
            />
          )}
          <div ref={bottom} />
        </div>
        <p role="status" aria-live="polite" className="sr-only">
          {status}
        </p>
        {error && (
          <p role="alert" className="border-t border-line bg-surface px-4 py-2 text-sm text-danger">
            {error}
          </p>
        )}
        <form onSubmit={send} className="flex items-end gap-2 border-t border-line bg-surface p-3">
          <label htmlFor="question" className="sr-only">
            Your question
          </label>
          <textarea
            id="question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKey}
            rows={2}
            maxLength={QUESTION_MAX_CHARS}
            placeholder="Ask about your documents (Enter to send, Shift+Enter for a new line)"
            className="input resize-none"
          />
          <button type="submit" className="btn" disabled={busy || question.trim() === ''}>
            {busy ? 'Answering…' : 'Send'}
          </button>
        </form>
      </section>

      {citation && (
        <div className="w-80 shrink-0 overflow-y-auto">
          <CitationPanel citation={citation} onClose={() => setCitation(null)} />
        </div>
      )}
    </div>
  );
}
