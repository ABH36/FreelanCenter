/** The only place that holds the Anthropic key. No key (or a blank one) means AI is off; nothing else changes. */
import { createAnthropic } from '@ai-sdk/anthropic';
import type { LanguageModel } from 'ai';

/** Not a string: the AI SDK would send a bare model name to Vercel's paid AI Gateway instead of Anthropic. */
export type AiModel = Exclude<LanguageModel, string>;

export type AiProvider =
  { readonly available: false } | { readonly available: true; readonly model: (modelId: string) => AiModel };

export function createAiProvider(
  env: Record<string, string | undefined>,
  options: { fetch?: typeof fetch } = {},
): AiProvider {
  const apiKey = env['ANTHROPIC_API_KEY']?.trim();
  if (!apiKey) return { available: false };
  // A fixed address: ANTHROPIC_BASE_URL in the environment must not be able to redirect customer text.
  const anthropic = createAnthropic({ apiKey, baseURL: 'https://api.anthropic.com/v1', ...options });
  return { available: true, model: (modelId) => anthropic(modelId) };
}
