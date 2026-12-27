/**
 * Prompt-to-Patch pipeline (FR-AI-01, FR-AI-03): request → untrusted answer → operations → policy → whole-config
 * validation → at most 2 repairs. It saves nothing and logs nothing: the caller stores a proposal, and only a member's
 * Accept changes the draft.
 */
import { applyPatch, type PatchOperation, type SiteConfig } from '@platform/schema';
import {
  APICallError,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  RetryError,
  type FinishReason,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { contactProblems, scopeProblems, type EditScope } from './policy';
import { SITE_EDIT_PROMPT, systemPrompt } from './prompts';
import type { AiModel } from './provider';
import { costUsd, MAX_PROMPT_TOKENS, zeroUsage, type Route, type TokenUsage } from './settings';
import { toOperations, wireSchema, type WireForm } from './wire';

export const MAX_REPAIRS = 2;
export const MAX_REQUEST_CHARS = 2_000;
const MAX_PROBLEM_CHARS = 4_000;

export type FailureCode =
  | 'invalid-request'
  | 'site-too-large'
  | 'cost-limit'
  | 'refused'
  | 'answer-too-long'
  | 'invalid-answer'
  | 'timeout'
  | 'cancelled'
  | 'rate-limited'
  | 'provider-unavailable'
  /** Our key or balance is refused: nobody's request can work until an operator looks. */
  | 'provider-rejected'
  /** The provider refuses this one request (too large, not accepted); others can still work. */
  | 'request-rejected';

export type ProposalOutcome =
  | { status: 'proposal'; operations: PatchOperation[]; config: SiteConfig; summary: string }
  | { status: 'no-change'; reason: string }
  | { status: 'failed'; code: FailureCode; retryAfterSeconds?: number };

export interface Attempt {
  outcome: 'ok' | 'invalid' | FailureCode;
  durationMs: number;
  /** Validator messages. They can quote the customer's site: never log them. */
  problems: string[];
}

export type ProposalResult = ProposalOutcome & {
  attempts: Attempt[];
  usage: TokenUsage;
  /** Measured cost of all attempts, failed ones included. */
  costUsd: number;
  /** Upper bound for calls that ended without a usage report (timeout, cancelled, connection lost). */
  unconfirmedCostUsd: number;
  durationMs: number;
  modelId: string;
  prompt: { id: string; version: number };
};

export interface ProposeInput {
  model: AiModel;
  route: Route;
  site: SiteConfig;
  request: string;
  scope?: EditScope;
  /** No call starts that could take the request past this amount. */
  maxCostUsd: number;
  signal?: AbortSignal;
  /** Which answer schema the model gets; the live test (DG-07) decides whether `json` replaces `typed`. */
  form?: WireForm;
}

/** `<` cannot appear in site text, but it can in a request: keep it from closing the data tag. */
const asData = (value: string) => value.replaceAll('<', '\\u003c');
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
/** Text of the model that a member reads (summary, reason). */
const plain = (value: string) => value.replace(CONTROL, '').replace(/[<>]/g, '').trim().slice(0, 300);

function firstMessage(site: SiteConfig, request: string, scope: EditScope): string {
  const limit = scope ? `\n<scope>${asData(JSON.stringify(scope.sectionIds))}</scope>` : '';
  return `<site>${asData(JSON.stringify(site))}</site>${limit}\n<request>${asData(request)}</request>`;
}

/** Two bytes per token is far more tokens than real text needs, so this is an upper bound. */
const maxTokens = (...parts: string[]) =>
  Math.ceil(parts.reduce((sum, part) => sum + Buffer.byteLength(part), 0) / 2);
const worstCost = (route: Route, promptTokens: number) =>
  costUsd(route.price, { ...zeroUsage(), cacheWrite: promptTokens, output: route.maxOutputTokens });

/** The most that one call without repairs can cost: the smallest `maxCostUsd` that lets a request start. */
export function firstCallMaxCostUsd(
  input: Pick<ProposeInput, 'route' | 'site' | 'request' | 'scope' | 'form'>,
): number {
  const form = input.form ?? 'typed';
  const content = firstMessage(input.site, input.request, input.scope ?? null);
  const messages = JSON.stringify([{ role: 'user', content }]);
  return worstCost(input.route, maxTokens(JSON.stringify(wireSchema(form)), systemPrompt(form), messages));
}

function readUsage(u: LanguageModelUsage | undefined): TokenUsage | null {
  if (u?.outputTokens === undefined) return null;
  return {
    input: u.inputTokenDetails?.noCacheTokens ?? u.inputTokens ?? 0,
    cacheRead: u.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWrite: u.inputTokenDetails?.cacheWriteTokens ?? 0,
    output: u.outputTokens,
  };
}

function retryAfter(headers: Record<string, string> | undefined): number | undefined {
  const seconds = Number(headers?.['retry-after']);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds), 3_600) : undefined;
}

/** `unconfirmedCalls`: calls (SDK retries included) that got no answer at all; an error answer costs nothing. */
function classifyError(error: unknown): {
  code: FailureCode;
  unconfirmedCalls: number;
  retryAfterSeconds?: number;
} {
  const causes: unknown[] = RetryError.isInstance(error) ? error.errors : [error];
  const cause = causes.at(-1);
  const unconfirmedCalls = causes.filter(
    (c) => !APICallError.isInstance(c) || c.statusCode === undefined,
  ).length;
  if (APICallError.isInstance(cause) && cause.statusCode !== undefined && cause.statusCode >= 400) {
    const { statusCode } = cause;
    const retryAfterSeconds = retryAfter(cause.responseHeaders);
    if (statusCode === 429) return { code: 'rate-limited', unconfirmedCalls, retryAfterSeconds };
    if (statusCode === 408 || statusCode >= 500)
      return { code: 'provider-unavailable', unconfirmedCalls, retryAfterSeconds };
    // 404: the model does not exist for our account.
    const code = [401, 402, 403, 404].includes(statusCode) ? 'provider-rejected' : 'request-rejected';
    return { code, unconfirmedCalls };
  }
  return { code: 'provider-unavailable', unconfirmedCalls };
}

/** Pure: the untrusted answer becomes a proposal only if every rule and the whole resulting config are valid. */
function judge(
  output: unknown,
  site: SiteConfig,
  request: string,
  scope: EditScope,
): ProposalOutcome | { problems: string[] } {
  if (output === undefined) return { problems: ['The answer was not valid JSON.'] };
  const converted = toOperations(output, site);
  if (!converted.ok) return { problems: converted.errors };
  const { operations } = converted;
  const summary = plain(converted.summary);
  if (operations.length === 0)
    return { status: 'no-change', reason: plain(converted.noChange ?? '') || summary };
  const outside = scopeProblems(operations, scope);
  if (outside.length > 0) return { problems: outside };
  const patched = applyPatch(site, operations);
  if (!patched.ok) return { problems: patched.issues.map((i) => `${i.path}: ${i.message}`) };
  const contacts = contactProblems(site, patched.config, request);
  if (contacts.length > 0) return { problems: contacts };
  if (JSON.stringify(patched.config) === JSON.stringify(site))
    return { status: 'no-change', reason: summary };
  return { status: 'proposal', operations, config: patched.config, summary };
}

export async function proposeSiteEdit(input: ProposeInput): Promise<ProposalResult> {
  const { route, site } = input;
  const started = performance.now();
  const form = input.form ?? 'typed';
  const scope = input.scope ?? null;
  const attempts: Attempt[] = [];
  const usage = zeroUsage();
  let unconfirmedCostUsd = 0;
  const end = (outcome: ProposalOutcome): ProposalResult => ({
    ...outcome,
    attempts,
    usage,
    costUsd: costUsd(route.price, usage),
    unconfirmedCostUsd,
    durationMs: Math.round(performance.now() - started),
    modelId: route.modelId,
    prompt: { id: SITE_EDIT_PROMPT.id, version: SITE_EDIT_PROMPT.version },
  });
  const fail = (code: FailureCode, retryAfterSeconds?: number) =>
    end({ status: 'failed', code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });

  const request = input.request.replace(CONTROL, ' ').trim();
  const sectionIds = new Set(site.pages.flatMap((page) => page.sections.map((s) => s.id)));
  if (
    request === '' ||
    request.length > MAX_REQUEST_CHARS ||
    (scope && (scope.sectionIds.length === 0 || scope.sectionIds.some((id) => !sectionIds.has(id))))
  )
    return fail('invalid-request');

  const schema = wireSchema(form);
  const schemaText = JSON.stringify(schema);
  const system = systemPrompt(form);
  const messages: ModelMessage[] = [{ role: 'user', content: firstMessage(site, request, scope) }];
  const deadline = AbortSignal.timeout(route.timeoutMs);
  const abortSignal = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline;

  for (let n = 0; n <= MAX_REPAIRS; n++) {
    const promptTokens = maxTokens(schemaText, system, JSON.stringify(messages));
    if (promptTokens > MAX_PROMPT_TOKENS) return fail(n === 0 ? 'site-too-large' : 'invalid-answer');
    const worst = worstCost(route, promptTokens);
    if (costUsd(route.price, usage) + unconfirmedCostUsd + worst > input.maxCostUsd)
      return fail('cost-limit');

    const t0 = performance.now();
    const record = (outcome: Attempt['outcome'], problems: string[] = []) =>
      attempts.push({ outcome, problems, durationMs: Math.round(performance.now() - t0) });
    const spend = (reported: LanguageModelUsage | undefined) => {
      const used = readUsage(reported);
      if (!used) unconfirmedCostUsd += worst;
      else for (const key of Object.keys(usage) as (keyof TokenUsage)[]) usage[key] += used[key];
    };

    let answer: { finish: FinishReason | undefined; text: string; output: unknown };
    try {
      const result = await generateText({
        model: input.model,
        maxRetries: 2,
        abortSignal,
        maxOutputTokens: route.maxOutputTokens,
        instructions: {
          role: 'system',
          content: system,
          providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
        },
        messages,
        // Our own validation judges the answer, so the SDK only parses JSON.
        output: Output.object({ schema: jsonSchema<unknown>(schema) }),
        providerOptions: { anthropic: { effort: route.effort, structuredOutputMode: 'outputFormat' } },
        // Prompts and answers are customer content.
        telemetry: { isEnabled: false },
      });
      spend(result.usage);
      const finish = result.finishReason;
      // `output` throws unless the answer stopped normally.
      answer = { finish, text: result.text, output: finish === 'stop' ? result.output : undefined };
    } catch (error) {
      if (NoObjectGeneratedError.isInstance(error)) {
        // Text that is not JSON, also when the answer was cut off or refused.
        spend(error.usage);
        answer = { finish: error.finishReason, text: error.text ?? '', output: undefined };
      } else if (abortSignal.aborted) {
        unconfirmedCostUsd += worst;
        const code = input.signal?.aborted ? 'cancelled' : 'timeout';
        record(code);
        return fail(code);
      } else {
        const { code, unconfirmedCalls, retryAfterSeconds } = classifyError(error);
        unconfirmedCostUsd += worst * unconfirmedCalls;
        record(code);
        return fail(code, retryAfterSeconds);
      }
    }

    if (answer.finish === 'content-filter' || answer.finish === 'length') {
      const code = answer.finish === 'length' ? 'answer-too-long' : 'refused';
      record(code);
      return fail(code);
    }
    if (answer.finish !== 'stop') {
      // Such as schema_enforcement_failed: the text is unusable, but the same question can work the next time.
      record('invalid');
      continue;
    }
    const judged = judge(answer.output, site, request, scope);
    if ('status' in judged) {
      record('ok');
      return end(judged);
    }
    const { problems } = judged;
    record('invalid', problems);
    if (answer.text) messages.push({ role: 'assistant', content: answer.text });
    messages.push({
      role: 'user',
      content: `Your answer was rejected:\n${asData(problems.join('\n').slice(0, MAX_PROBLEM_CHARS))}\nReturn the complete corrected answer.`,
    });
  }
  return fail('invalid-answer');
}
