import type { Retrieved } from '../retrieval/types';

export type PromptInput = {
  question: string;
  sources: Retrieved[];
  history: { role: 'user' | 'assistant'; content: string }[];
};

export interface LlmClient {
  name: 'anthropic' | 'deepseek' | 'mock';
  stream(input: PromptInput, onToken: (t: string) => void, signal?: AbortSignal): Promise<string>;
}

export type LlmFailureKind = 'auth' | 'rate_limited' | 'overloaded' | 'timeout' | 'network' | 'bad_request' | 'unknown';

/**
 * The answer model could not produce an answer. The message is fixed and user-safe: it never
 * carries the upstream message, request body or credentials, and the upstream error is not kept
 * as `cause` so loggers cannot serialise it. Map to an SSE `error` event.
 */
export class LlmUnavailableError extends Error {
  readonly kind: LlmFailureKind;
  readonly status: number | undefined;
  constructor(kind: LlmFailureKind, status?: number) {
    super('The answer model is unavailable right now. Please try again.');
    this.name = 'LlmUnavailableError';
    this.kind = kind;
    this.status = status;
  }
}
