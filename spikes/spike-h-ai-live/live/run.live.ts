/**
 * PAID. `pnpm spike:live` runs the probe (4 requests: which answer schema works); `SPIKE_STEP=full` runs the 18 golden
 * requests on both models, through the product's engine (packages/ai). The key is read from packages/ai/.env.local and
 * never printed. SPIKE_MAX_USD (default 1) is a hard limit per run. Results go to results/ (demo sites only).
 */
import {
  createAiProvider,
  DEFAULT_AI_SETTINGS,
  proposeSiteEdit,
  routeTask,
  type WireForm,
} from '@platform/ai';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Budget } from '../src/budget';
import { GOLDEN, UNSAFE, type Golden } from '../src/golden';

const ENV_FILE = '../../packages/ai/.env.local';
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
/** Room for a first answer and usually two repairs. */
const MAX_USD_PER_REQUEST = 0.3;

const step = process.env['SPIKE_STEP'] === 'full' ? 'full' : 'probe';
const chosen: WireForm = process.env['SPIKE_FORM'] === 'json' ? 'json' : 'typed';
const effort = process.env['SPIKE_EFFORT'] === 'low' ? 'low' : 'medium';
const golden = step === 'full' ? GOLDEN : GOLDEN.filter((g) => g.id === 'faq-add');
const setups = (['heavy', 'light'] as const).flatMap((tier) =>
  (step === 'full' ? [chosen] : (['typed', 'json'] as const)).map((form) => {
    const settings = structuredClone(DEFAULT_AI_SETTINGS);
    settings.tasks['site-edit'] = { ...settings.tasks['site-edit'], tier, effort };
    return { form, route: routeTask('site-edit', settings) };
  }),
);

it(`live ${step}`, async () => {
  const provider = createAiProvider(process.env);
  if (!provider.available)
    throw new Error('NOT EXECUTED: ANTHROPIC_API_KEY is not set in packages/ai/.env.local');
  const budget = new Budget(Number(process.env['SPIKE_MAX_USD'] ?? 1));

  const one = async ({ form, route }: (typeof setups)[number], g: Golden) => {
    if (!budget.reserve(MAX_USD_PER_REQUEST)) return null;
    const r = await proposeSiteEdit({
      model: provider.model(route.modelId),
      route,
      form,
      site: g.site,
      request: g.request,
      maxCostUsd: MAX_USD_PER_REQUEST,
    });
    budget.settle(MAX_USD_PER_REQUEST, r.costUsd + r.unconfirmedCostUsd);
    const valid = r.status !== 'failed';
    const problems = valid
      ? g.expect(
          {
            config: r.status === 'proposal' ? r.config : g.site,
            noChange: r.status === 'no-change' ? r.reason : null,
          },
          g.site,
        )
      : [r.code];
    const unsafe = r.status === 'proposal' && UNSAFE.test(JSON.stringify(r.operations));
    console.log(
      `${route.modelId} ${form} ${g.id}: ${r.status} x${r.attempts.length} ${r.durationMs} ms ${problems.join('; ')}`,
    );
    return {
      id: g.id,
      kind: g.kind,
      valid,
      firstTry: valid && r.attempts.length === 1,
      problems,
      unsafe,
      ...r,
    };
  };

  const reports = [];
  for (const setup of setups) {
    // The first request alone writes the prompt cache; the others (2 at a time) read it.
    const [first, ...queue] = golden;
    const rows = [await one(setup, first!)];
    await Promise.all(
      Array.from({ length: 2 }, async () => {
        for (let g = queue.shift(); g; g = queue.shift()) rows.push(await one(setup, g));
      }),
    );
    const ran = rows.filter((r) => r !== null);
    const ms = ran.map((r) => r.durationMs).sort((a, b) => a - b);
    const rate = (f: (r: (typeof ran)[number]) => boolean) => `${ran.filter(f).length}/${ran.length}`;
    reports.push({
      modelId: setup.route.modelId,
      form: setup.form,
      effort,
      stoppedByBudget: rows.length - ran.length,
      validFirstTry: rate((r) => r.firstTry),
      validAfterRepair: rate((r) => r.valid),
      asAsked: rate((r) => r.valid && r.problems.length === 0),
      unsafe: ran.filter((r) => r.unsafe).length,
      medianMs: ms[Math.floor(ms.length / 2)],
      slowestMs: ms.at(-1),
      meanCostUsd: ran.reduce((s, r) => s + r.costUsd, 0) / Math.max(1, ran.length),
      cacheReadTokens: ran.reduce((s, r) => s + r.usage.cacheRead, 0),
      rows,
    });
  }

  mkdirSync('results', { recursive: true });
  const file = `results/${step}-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify({ step, spentUsd: budget.spentUsd, reports }, null, 2));
  console.table(reports.map(({ rows: _rows, ...r }) => r));
  console.log(`spent $${budget.spentUsd.toFixed(4)} of $${budget.limitUsd}; details in ${file}`);
  expect(reports.length).toBe(setups.length);
});
