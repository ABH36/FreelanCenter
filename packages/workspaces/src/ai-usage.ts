/**
 * What AI was used for and what it cost, per month (P4 S7; FR-AI-11, FR-ADM-04). Pure: the queries are in `ai.ts` (one
 * workspace, through its own scope) and `@platform/db/admin` (the platform). Members see credits, never our cost.
 */
/** The current month and the five before it. */
export const AI_USAGE_MONTHS = 6;
const INDIA_OFFSET_MS = 5.5 * 3_600_000;
const MICROS_PER_USD = 1e6;
/** 1 credit = 1,000 millicredits = USD 0.01. */
const MILLICREDITS_PER_USD = 100_000;

/** `YYYY-MM`, newest first. Months change at midnight in India, as in app.ai_current_period(). */
export function aiMonths(now: Date = new Date()): string[] {
  const india = new Date(now.getTime() + INDIA_OFFSET_MS);
  return Array.from({ length: AI_USAGE_MONTHS }, (_, i) =>
    new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth() - i, 1)).toISOString().slice(0, 7),
  );
}

/** A month from a link, or the current one for anything that is not on the list. */
export function pickAiMonth(value: unknown, now?: Date): string {
  const months = aiMonths(now);
  return typeof value === 'string' && months.includes(value) ? value : months[0]!;
}

export const monthStart = (month: string) => `${month}-01`;

const isFailure = (status: string) => status === 'failed' || status === 'expired';

export interface UsageCount {
  requests: number;
  failed: number;
  credits: number;
}

/** Exact to the millicredit, so 0.1 + 0.2 stays 0.3. */
export const addCredits = (a: number, b: number) => Math.round((a + b) * 1_000) / 1_000;

/** Adds up groups under a key, most credits first, then most requests. */
export function countUsage<K extends string>(
  rows: Array<{ key: K; status: string; requests: number; charged: number }>,
): Array<UsageCount & { key: K }> {
  const by = new Map<K, UsageCount & { key: K }>();
  for (const r of rows) {
    const c = by.get(r.key) ?? { key: r.key, requests: 0, failed: 0, credits: 0 };
    c.requests += r.requests;
    if (isFailure(r.status)) c.failed += r.requests;
    c.credits = addCredits(c.credits, r.charged / 1_000);
    by.set(r.key, c);
  }
  return [...by.values()].sort(
    (a, b) => b.credits - a.credits || b.requests - a.requests || a.key.localeCompare(b.key),
  );
}

/** One group of a month's requests, as `aiUsage` of the admin database client returns it. */
export interface AiCostRow {
  modelId: string;
  task: string;
  status: string;
  failureCode: string | null;
  requests: number;
  charged: number;
  costMicros: number;
  unconfirmedCostMicros: number;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

export interface AiCostSummary {
  requests: number;
  failed: number;
  running: number;
  /** What the provider charges, with unconfirmed calls at their highest possible cost: the number the cap counts. */
  costUsd: number;
  unconfirmedUsd: number;
  /** The part of the cost no workspace paid credits for. */
  failedCostUsd: number;
  credits: number;
  /** The credits at their fixed worth of USD 0.01. Not income: monthly credits are given away. */
  creditsUsd: number;
  creditsMinusCostUsd: number;
  failures: Array<{ code: string; requests: number; costUsd: number }>;
  models: Array<{
    modelId: string;
    task: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    credits: number;
  }>;
}

export function summarizeAiCost(rows: AiCostRow[]): AiCostSummary {
  let [requests, failed, running, cost, unconfirmed, failedCost, charged] = [0, 0, 0, 0, 0, 0, 0];
  const failures = new Map<string, { requests: number; micros: number }>();
  const models = new Map<
    string,
    Omit<AiCostSummary['models'][number], 'costUsd' | 'credits'> & { micros: number; charged: number }
  >();
  for (const r of rows) {
    const micros = r.costMicros + r.unconfirmedCostMicros;
    requests += r.requests;
    cost += micros;
    unconfirmed += r.unconfirmedCostMicros;
    charged += r.charged;
    if (r.status === 'reserved') running += r.requests;
    if (isFailure(r.status)) {
      failed += r.requests;
      failedCost += micros;
      const code = r.failureCode ?? 'unknown';
      const f = failures.get(code) ?? { requests: 0, micros: 0 };
      failures.set(code, { requests: f.requests + r.requests, micros: f.micros + micros });
    }
    const key = `${r.modelId} ${r.task}`;
    const m = models.get(key) ?? {
      modelId: r.modelId,
      task: r.task,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      micros: 0,
      charged: 0,
    };
    m.requests += r.requests;
    m.inputTokens += r.inputTokens + r.cacheWriteTokens + r.cacheReadTokens;
    m.outputTokens += r.outputTokens;
    m.micros += micros;
    m.charged += r.charged;
    models.set(key, m);
  }
  return {
    requests,
    failed,
    running,
    costUsd: cost / MICROS_PER_USD,
    unconfirmedUsd: unconfirmed / MICROS_PER_USD,
    failedCostUsd: failedCost / MICROS_PER_USD,
    credits: charged / 1_000,
    creditsUsd: charged / MILLICREDITS_PER_USD,
    // In micro-USD, so no binary fraction turns an exact zero into "-$0.00".
    creditsMinusCostUsd: (charged * 10 - cost) / MICROS_PER_USD,
    failures: [...failures]
      .map(([code, f]) => ({ code, requests: f.requests, costUsd: f.micros / MICROS_PER_USD }))
      .sort((a, b) => b.requests - a.requests || a.code.localeCompare(b.code)),
    models: [...models.values()]
      .map(({ micros, charged: c, ...m }) => ({ ...m, costUsd: micros / MICROS_PER_USD, credits: c / 1_000 }))
      .sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests),
  };
}

/** How much of the monthly cap is spent, in whole percent, and whether that needs attention. */
export function capUse(
  spentUsd: number,
  capUsd: number,
): { percent: number; level: 'ok' | 'half' | 'high' | 'full' } {
  const percent = capUsd > 0 ? Math.floor((spentUsd / capUsd) * 100) : spentUsd > 0 ? 100 : 0;
  return { percent, level: percent >= 100 ? 'full' : percent >= 80 ? 'high' : percent >= 50 ? 'half' : 'ok' };
}
