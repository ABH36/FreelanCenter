/** USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-25). */
export interface Price {
  input: number;
  cacheWrite5m: number;
  cacheRead: number;
  output: number;
}
export const PRICES: Record<string, Price> = {
  'claude-sonnet-5-6': { input: 2, cacheWrite5m: 2.5, cacheRead: 0.1, output: 10 },
  // Prompts up to 100,000 tokens.
  'claude-haiku-5-5': { input: 0.1, cacheWrite5m: 0.125, cacheRead: 0.01, output: 0.5 },
};

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}
export const zeroUsage = (): Usage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });

function priceOf(model: string): Price {
  const price = PRICES[model];
  if (!price) throw new Error(`No price for ${model}: add it before spending money on it.`);
  return price;
}
export function costUsd(model: string, u: Usage): number {
  const p = priceOf(model);
  return (
    (u.input * p.input + u.cacheWrite * p.cacheWrite5m + u.cacheRead * p.cacheRead + u.output * p.output) /
    1e6
  );
}

/** Stops the run BEFORE a call that could pass the limit: each attempt reserves its worst case first. */
export class Budget {
  private spent = 0;
  private reserved = 0;
  constructor(readonly limitUsd: number) {}
  get spentUsd() {
    return this.spent;
  }
  reserve(model: string, maxInputTokens: number, maxOutputTokens: number): number {
    const worst = costUsd(model, { ...zeroUsage(), cacheWrite: maxInputTokens, output: maxOutputTokens });
    if (this.spent + this.reserved + worst > this.limitUsd) throw new BudgetError(this.limitUsd);
    this.reserved += worst;
    return worst;
  }
  settle(reservation: number, actualUsd: number) {
    this.reserved -= reservation;
    this.spent += actualUsd;
  }
}
export class BudgetError extends Error {
  constructor(limitUsd: number) {
    super(`Stopped before passing the $${limitUsd} limit of this run.`);
    this.name = 'BudgetError';
  }
}
