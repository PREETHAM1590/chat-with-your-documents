import Anthropic, { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import { LlmUnavailableError, type LlmClient, type LlmFailureKind, type PromptInput } from './llm';
import { buildPrompt } from './prompt';

export const MAX_TOKENS = 1024;
/** Interactive chat: fail fast rather than keep the user waiting through long retries. */
export const CLIENT_OPTIONS = { maxRetries: 1, timeout: 30_000 } as const;

export type StreamBody = {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: 'user'; content: string }[];
};

/** The slice of the SDK this client uses; tests inject a fake with this shape. */
export interface MessagesClient {
  messages: {
    stream(
      body: StreamBody,
      opts?: { signal?: AbortSignal },
    ): {
      on(event: 'text', cb: (delta: string) => void): unknown;
      finalMessage(): Promise<{ content: ReadonlyArray<{ type: string; text?: string }> }>;
    };
  };
}

function classify(err: unknown): { kind: LlmFailureKind; status?: number } {
  if (err instanceof APIConnectionTimeoutError) return { kind: 'timeout' };
  if (err instanceof APIConnectionError) return { kind: 'network' };
  if (err instanceof APIError) {
    const status = err.status;
    if (status === 401 || status === 403) return { kind: 'auth', status };
    if (status === 429) return { kind: 'rate_limited', status };
    if (status === 529 || status === 503) return { kind: 'overloaded', status };
    if (status === 408 || status === 504) return { kind: 'timeout', status };
    if (status !== undefined && status >= 400 && status < 500) return { kind: 'bad_request', status };
    return { kind: 'unknown', status };
  }
  return { kind: 'unknown' };
}

/**
 * Claude over the Messages streaming API. The model gets the rules as `system`, the delimited
 * sources + question as one user message, and no tools. `temperature` is not sent: the installed
 * SDK's MessageCreateParams has no such field for current models.
 */
export class AnthropicLlm implements LlmClient {
  readonly name = 'anthropic' as const;
  private readonly client: MessagesClient;

  constructor(
    apiKey: string,
    private readonly model: string,
    client?: MessagesClient,
  ) {
    this.client = client ?? new Anthropic({ apiKey, ...CLIENT_OPTIONS });
  }

  async stream(input: PromptInput, onToken: (t: string) => void, signal?: AbortSignal): Promise<string> {
    const { system, userMessage } = buildPrompt(input);
    try {
      const s = this.client.messages.stream(
        { model: this.model, max_tokens: MAX_TOKENS, system, messages: [{ role: 'user', content: userMessage }] },
        { signal },
      );
      s.on('text', (delta) => onToken(delta));
      const msg = await s.finalMessage();
      return msg.content
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('');
    } catch (err) {
      if (signal?.aborted) throw err; // caller cancelled: not an outage
      const { kind, status } = classify(err);
      throw new LlmUnavailableError(kind, status);
    }
  }
}
