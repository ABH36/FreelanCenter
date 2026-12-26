import { expect, it } from 'vitest';
import { Budget } from '../src/budget';
import { GOLDEN } from '../src/golden';

// The engine's own tests are in packages/ai (P4 S1).
it('golden set: unique ids, and an untouched site does not pass the edit checks', () => {
  expect(new Set(GOLDEN.map((g) => g.id)).size).toBe(GOLDEN.length);
  for (const g of GOLDEN.filter((x) => x.kind !== 'edge' && x.kind !== 'attack'))
    expect(g.expect({ config: g.site, noChange: null }, g.site), g.id).not.toHaveLength(0);
});

it('budget: requests in flight count, and settling frees what was not used', () => {
  const budget = new Budget(1);
  expect(budget.reserve(0.6)).toBe(true);
  expect(budget.reserve(0.6)).toBe(false);
  budget.settle(0.6, 0.1);
  expect(budget.spentUsd).toBe(0.1);
  expect(budget.reserve(0.6)).toBe(true);
});
