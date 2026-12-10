import type { Retrieved } from '../retrieval/types';

export type PromptInput = {
  question: string;
  sources: Retrieved[];
  history: { role: 'user' | 'assistant'; content: string }[];
};

export interface LlmClient {
  name: 'anthropic' | 'mock';
  stream(input: PromptInput, onToken: (t: string) => void, signal?: AbortSignal): Promise<string>;
}
