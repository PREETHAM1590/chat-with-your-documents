import { LlmUnavailableError, type LlmClient, type LlmFailureKind, type PromptInput } from './llm';
import { buildPrompt } from './prompt';

export const MAX_TOKENS = 1024;
/** Interactive chat: give up on a silent upstream after 30 s (connect, then between chunks). */
export const TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 500;

export const DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** Incremental SSE parser: feed text pieces, get back the `data:` payloads of completed lines. */
export function parseSseLines(): { push(text: string): string[] } {
  let buf = '';
  return {
    push(text: string): string[] {
      buf += text;
      const lines = buf.split(/\r\n|\n|\r/);
      buf = lines.pop() ?? '';
      const out: string[] = [];
      for (const line of lines) {
        if (!line.startsWith('data:')) continue; // blank lines, `: keep-alive` comments, other fields
        out.push(line.slice(5).replace(/^ /, ''));
      }
      return out;
    },
  };
}

function classifyStatus(status: number): LlmFailureKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'overloaded';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'unknown';
}

/** Internal: one attempt failed. Never leaves this module; carries no upstream text. */
class AttemptFailure {
  constructor(
    readonly kind: LlmFailureKind,
    readonly status: number | undefined,
    readonly retryable: boolean,
  ) {}
}

export interface DeepSeekOptions {
  /** Defaults to https://api.deepseek.com. */
  baseUrl?: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
}

type DeltaChunk = { choices?: { delta?: { content?: unknown }; finish_reason?: string | null }[] };

/**
 * DeepSeek over its OpenAI-compatible streaming chat API. The model gets the rules as the system
 * message, the delimited sources + question as one user message, and no tools. Thinking is disabled
 * so tokens stream immediately and temperature applies; `reasoning_content` is never read.
 */
export class DeepSeekLlm implements LlmClient {
  readonly name = 'deepseek' as const;
  private readonly url: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    opts: DeepSeekOptions = {},
  ) {
    this.url = `${(opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
    this.fetchFn = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    this.retryDelayMs = opts.retryDelayMs ?? RETRY_DELAY_MS;
  }

  async stream(input: PromptInput, onToken: (t: string) => void, signal?: AbortSignal): Promise<string> {
    const { system, userMessage } = buildPrompt(input);
    const body = JSON.stringify({
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userMessage },
      ],
      stream: true,
      max_tokens: MAX_TOKENS,
      temperature: 0,
      thinking: { type: 'disabled' },
    });

    let started = false; // true once a token reached the caller: no retry after that
    const emit = (t: string) => {
      started = true;
      onToken(t);
    };

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.attempt(body, emit, signal);
      } catch (err) {
        if (signal?.aborted) throw err; // caller cancelled: not an outage
        if (err instanceof AttemptFailure) {
          if (err.retryable && !started && attempt === 0) {
            await this.sleep(signal);
            continue;
          }
          throw new LlmUnavailableError(err.kind, err.status);
        }
        throw new LlmUnavailableError('unknown');
      }
    }
  }

  private sleep(signal?: AbortSignal): Promise<void> {
    if (this.retryDelayMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, this.retryDelayMs);
      signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
  }

  private async attempt(body: string, emit: (t: string) => void, caller?: AbortSignal): Promise<string> {
    const ctl = new AbortController();
    const sig = caller ? AbortSignal.any([caller, ctl.signal]) : ctl.signal;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, this.timeoutMs);
    };
    // Network/timeout/abort failures all surface as thrown errors from fetch or the reader.
    const fail = (err: unknown): never => {
      if (caller?.aborted) throw err;
      if (timedOut) throw new AttemptFailure('timeout', undefined, true);
      if (err instanceof AttemptFailure) throw err;
      throw new AttemptFailure('network', undefined, true);
    };

    arm();
    try {
      let res: Response;
      try {
        res = await this.fetchFn(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
          body,
          signal: sig,
        });
      } catch (err) {
        return fail(err);
      }
      if (!res.ok) {
        void res.body?.cancel().catch(() => {}); // never read or keep upstream error text
        const status = res.status;
        return fail(new AttemptFailure(classifyStatus(status), status, status === 429 || status >= 500));
      }
      if (!res.body) return fail(new AttemptFailure('network', undefined, true));

      const reader = res.body.getReader();
      const onAbort = () => void reader.cancel().catch(() => {});
      sig.addEventListener('abort', onAbort, { once: true });
      const decoder = new TextDecoder();
      const parser = parseSseLines();
      let text = '';
      let finished = false;
      try {
        while (!finished) {
          arm();
          const { done, value } = await reader.read();
          if (sig.aborted) throw sig.reason ?? new Error('aborted');
          if (done) break;
          for (const data of parser.push(decoder.decode(value, { stream: true }))) {
            if (data.trim() === '[DONE]') {
              finished = true;
              break;
            }
            let chunk: DeltaChunk;
            try {
              chunk = JSON.parse(data) as DeltaChunk;
            } catch {
              continue;
            }
            const choice = chunk.choices?.[0];
            const delta = choice?.delta?.content; // reasoning_content is deliberately never read
            if (typeof delta === 'string' && delta !== '') {
              text += delta;
              emit(delta);
            }
            if (choice?.finish_reason) finished = true;
          }
        }
      } catch (err) {
        return fail(err);
      } finally {
        sig.removeEventListener('abort', onAbort);
        void reader.cancel().catch(() => {});
      }
      if (!finished) return fail(new AttemptFailure('network', undefined, true)); // cut off before the end
      return text;
    } finally {
      clearTimeout(timer);
    }
  }
}
