/**
 * @platform/ai
 * Model router, versioned prompts and the prompt-to-patch pipeline (P4 S1). Server only: it holds the Anthropic key.
 * The credit ledger (S2) and rate limits (S3) wrap `proposeSiteEdit`; it must not be called without them in an app.
 */
export const PACKAGE_NAME = '@platform/ai' as const;

export {
  MAX_REPAIRS,
  MAX_REQUEST_CHARS,
  firstCallMaxCostUsd,
  proposeSiteEdit,
  type Attempt,
  type FailureCode,
  type ProposalOutcome,
  type ProposalResult,
  type ProposeInput,
} from './engine';
export type { EditScope } from './policy';
export { createAiProvider, type AiModel, type AiProvider } from './provider';
export { SITE_EDIT_PROMPT, promptFingerprint } from './prompts';
export {
  AI_TASKS,
  DEFAULT_AI_SETTINGS,
  aiSettingsSchema,
  costUsd,
  parseAiSettings,
  routeTask,
  type AiSettings,
  type AiTask,
  type Price,
  type Route,
  type TokenUsage,
} from './settings';
export type { WireForm } from './wire';
