import { describe, expect, it } from 'vitest';
import { type AiCostRow, aiMonths, capUse, countUsage, pickAiMonth, summarizeAiCost } from './ai-usage';

const row = (over: Partial<AiCostRow> = {}): AiCostRow => ({
  modelId: 'claude-sonnet-5-6',
  task: 'site-edit',
  status: 'succeeded',
  failureCode: null,
  requests: 1,
  charged: 0,
  costMicros: 0,
  unconfirmedCostMicros: 0,
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  ...over,
});

describe('months', () => {
  it('change at midnight in India, and cross the year', () => {
    expect(aiMonths(new Date('2026-12-31T18:29:59Z'))[0]).toBe('2026-12');
    expect(aiMonths(new Date('2026-12-31T18:30:00Z'))).toEqual([
      '2027-01',
      '2026-12',
      '2026-11',
      '2026-10',
      '2026-09',
      '2026-08',
    ]);
  });
  it('take only a listed month from a link', () => {
    const now = new Date('2026-12-27T00:00:00Z');
    expect(pickAiMonth('2026-08', now)).toBe('2026-08');
    for (const bad of ['2026-06', '2027-01', "2026-12'", '', undefined, ['2026-08']])
      expect(pickAiMonth(bad, now)).toBe('2026-12');
  });
});

describe('countUsage', () => {
  it('adds up results, counts failed and interrupted ones, and puts the most credits first', () => {
    expect(
      countUsage([
        { key: 'a', status: 'succeeded', requests: 2, charged: 100 },
        { key: 'b', status: 'succeeded', requests: 1, charged: 900 },
        { key: 'a', status: 'failed', requests: 3, charged: 0 },
        { key: 'a', status: 'expired', requests: 1, charged: 0 },
        { key: 'a', status: 'reserved', requests: 1, charged: 0 },
        { key: 'a', status: 'succeeded', requests: 1, charged: 200 },
      ]),
    ).toEqual([
      { key: 'b', requests: 1, failed: 0, credits: 0.9 },
      { key: 'a', requests: 8, failed: 4, credits: 0.3 },
    ]);
  });
});

describe('summarizeAiCost', () => {
  it('is empty for a month without requests', () => {
    expect(summarizeAiCost([])).toMatchObject({
      requests: 0,
      costUsd: 0,
      creditsMinusCostUsd: 0,
      failures: [],
    });
  });
  it('counts unconfirmed calls as cost and keeps the cost of failures apart', () => {
    const s = summarizeAiCost([
      // 5 credits charged for USD 0.05: the credits cover the cost exactly.
      row({
        requests: 2,
        charged: 5_000,
        costMicros: 50_000,
        inputTokens: 10,
        cacheReadTokens: 5,
        outputTokens: 7,
      }),
      row({ status: 'failed', failureCode: 'timeout', costMicros: 1_000, unconfirmedCostMicros: 19_000 }),
      row({ status: 'expired', failureCode: 'interrupted', unconfirmedCostMicros: 300_000 }),
      row({ status: 'reserved', task: 'seo', modelId: 'claude-haiku-5-5' }),
    ]);
    expect(s).toMatchObject({
      requests: 5,
      failed: 2,
      running: 1,
      costUsd: 0.37,
      unconfirmedUsd: 0.319,
      failedCostUsd: 0.32,
      credits: 5,
      creditsUsd: 0.05,
      creditsMinusCostUsd: -0.32,
    });
    expect(s.failures).toEqual([
      { code: 'interrupted', requests: 1, costUsd: 0.3 },
      { code: 'timeout', requests: 1, costUsd: 0.02 },
    ]);
    expect(s.models).toEqual([
      expect.objectContaining({
        task: 'site-edit',
        requests: 4,
        inputTokens: 15,
        outputTokens: 7,
        costUsd: 0.37,
      }),
      expect.objectContaining({ task: 'seo', modelId: 'claude-haiku-5-5', requests: 1, costUsd: 0 }),
    ]);
  });
});

describe('capUse', () => {
  it.each([
    [0, 25, 0, 'ok'],
    [12.49, 25, 49, 'ok'],
    [12.5, 25, 50, 'half'],
    [20, 25, 80, 'high'],
    [25, 25, 100, 'full'],
    [0, 0, 0, 'ok'],
    [1, 0, 100, 'full'],
  ])('%d of %d is %d%% (%s)', (spent, cap, percent, level) => {
    expect(capUse(spent, cap)).toEqual({ percent, level });
  });
});
