/**
 * Model router (FR-AI-06, ADR-008): models, prices and limits are configuration, chosen per task. From S2 the settings
 * come from the database; whatever the source, they pass `parseAiSettings`, so a bad row switches AI off instead of
 * calling an unpriced model.
 */
import { z } from 'zod';

export const AI_TASKS = ['site-edit', 'site-copy', 'seo', 'design-audit', 'extraction'] as const;
export type AiTask = (typeof AI_TASKS)[number];
const TIERS = ['heavy', 'light'] as const;

const usdPerMillion = z.number().positive().max(1000);
const priceSchema = z.strictObject({
  input: usdPerMillion,
  cacheWrite5m: usdPerMillion,
  cacheRead: usdPerMillion,
  output: usdPerMillion,
});
export type Price = z.infer<typeof priceSchema>;

const modelSchema = z.strictObject({
  id: z.string().regex(/^claude-[a-z0-9-]{3,60}$/),
  price: priceSchema,
});
const taskSchema = z.strictObject({
  tier: z.enum(TIERS),
  effort: z.enum(['low', 'medium', 'high']),
  maxOutputTokens: z.number().int().min(256).max(32_000),
  /** For the whole request, repairs included. Vercel ends a function after 300 s. */
  timeoutMs: z.number().int().min(1_000).max(240_000),
});
export const aiSettingsSchema = z.strictObject({
  models: z.strictObject({ heavy: modelSchema, light: modelSchema }),
  tasks: z.record(z.enum(AI_TASKS), taskSchema),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;

/** Prices per million tokens: https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-25). */
export const DEFAULT_AI_SETTINGS: AiSettings = {
  models: {
    heavy: {
      id: 'claude-sonnet-5-6',
      price: { input: 2, cacheWrite5m: 2.5, cacheRead: 0.1, output: 10 },
    },
    // For prompts up to 100,000 tokens; MAX_PROMPT_TOKENS keeps every request below that.
    light: {
      id: 'claude-haiku-5-5',
      price: { input: 0.1, cacheWrite5m: 0.125, cacheRead: 0.01, output: 0.5 },
    },
  },
  // Starting values. The live test (DG-07) has not run yet, so none of them is measured.
  tasks: {
    'site-edit': { tier: 'heavy', effort: 'medium', maxOutputTokens: 12_000, timeoutMs: 180_000 },
    'site-copy': { tier: 'heavy', effort: 'medium', maxOutputTokens: 12_000, timeoutMs: 180_000 },
    seo: { tier: 'light', effort: 'low', maxOutputTokens: 4_000, timeoutMs: 60_000 },
    'design-audit': { tier: 'light', effort: 'low', maxOutputTokens: 4_000, timeoutMs: 60_000 },
    extraction: { tier: 'light', effort: 'low', maxOutputTokens: 2_000, timeoutMs: 60_000 },
  },
};

/** Haiku 5.5 costs five times as much above this size. */
export const MAX_PROMPT_TOKENS = 100_000;

export function parseAiSettings(input: unknown): AiSettings {
  const parsed = aiSettingsSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const where = parsed.error.issues.map((i) => i.path.map(String).join('.') || '(root)');
  throw new Error(`AI settings are not valid: ${[...new Set(where)].join(', ')}`);
}

export type Route = z.infer<typeof taskSchema> & { modelId: string; price: Price };

export function routeTask(task: AiTask, settings: AiSettings = DEFAULT_AI_SETTINGS): Route {
  const limits = settings.tasks[task];
  const model = settings.models[limits.tier];
  return { ...limits, modelId: model.id, price: model.price };
}

export interface TokenUsage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}
export const zeroUsage = (): TokenUsage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });

export function costUsd(p: Price, u: TokenUsage): number {
  return (
    (u.input * p.input + u.cacheWrite * p.cacheWrite5m + u.cacheRead * p.cacheRead + u.output * p.output) /
    1e6
  );
}
