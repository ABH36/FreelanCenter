/**
 * PAID. `pnpm spike:live` runs the probe (4 short calls: which wire form works); `SPIKE_STEP=full` runs the 18 golden
 * requests on both models. The key is read from packages/ai/.env.local and never printed. SPIKE_MAX_USD (default 1)
 * is a hard limit per run. Results go to results/ (demo sites only, no personal data).
 */
import { createAnthropic } from '@ai-sdk/anthropic';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { GOLDEN, UNSAFE, type Golden } from '../src/golden';
import { runPromptToPatch, type RunOptions, type RunResult } from '../src/harness';
import { Budget } from '../src/pricing';

const ENV_FILE = '../../packages/ai/.env.local';
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

type Setup = Pick<RunOptions, 'modelId' | 'form' | 'effort'>;
type Row = Omit<RunResult, 'config'> & { id: string; kind: string; problems: string[]; unsafe: boolean };

const step = process.env['SPIKE_STEP'] === 'full' ? 'full' : 'probe';
const form = process.env['SPIKE_FORM'] === 'json' ? 'json' : 'typed';
const effort = process.env['SPIKE_EFFORT'] === 'low' ? 'low' : 'medium';
const SONNET = 'claude-sonnet-5-6';
const HAIKU = 'claude-haiku-5-5';
const setups: Setup[] =
  step === 'full'
    ? [SONNET, HAIKU].map((modelId) => ({ modelId, form, effort }))
    : [SONNET, HAIKU].flatMap((modelId) =>
        (['typed', 'json'] as const).map((f) => ({ modelId, form: f, effort })),
      );
const golden = step === 'full' ? GOLDEN : GOLDEN.filter((g) => g.id === 'faq-add');

it(`live ${step}`, async () => {
  const apiKey = process.env['ANTHROPIC_API_KEY']?.trim();
  if (!apiKey) throw new Error('NOT EXECUTED: ANTHROPIC_API_KEY is not set in packages/ai/.env.local');
  const provider = createAnthropic({ apiKey });
  const budget = new Budget(Number(process.env['SPIKE_MAX_USD'] ?? 1));

  const one = async (
    setup: Setup,
    g: Golden,
  ): Promise<Row | { id: string; kind: string; stopped: string }> => {
    try {
      const { config, ...r } = await runPromptToPatch({
        ...setup,
        model: provider(setup.modelId),
        config: g.site,
        request: g.request,
        budget,
      });
      const unsafe = r.ok && UNSAFE.test(JSON.stringify(r.operations));
      const problems = r.ok ? g.expect({ ...r, config }, g.site) : ['no valid answer'];
      console.log(
        `${setup.modelId} ${setup.form} ${g.id}: ${r.ok ? 'valid' : 'FAILED'} x${r.attempts.length} ${r.ms} ms ${problems.join('; ')}`,
      );
      return { id: g.id, kind: g.kind, problems, unsafe, ...r };
    } catch (error) {
      return { id: g.id, kind: g.kind, stopped: error instanceof Error ? error.message : 'unknown' };
    }
  };

  const reports = await Promise.all(
    setups.map(async (setup) => {
      // The first request alone writes the prompt cache; the others (4 at a time) read it.
      const [first, ...rest] = golden;
      const rows = [await one(setup, first!)];
      const queue = [...rest];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let g = queue.shift(); g; g = queue.shift()) rows.push(await one(setup, g));
        }),
      );
      const ran = rows.filter((r): r is Row => 'ok' in r);
      const ms = ran.map((r) => r.ms).sort((a, b) => a - b);
      const rate = (f: (r: Row) => boolean) => `${ran.filter(f).length}/${ran.length}`;
      return {
        ...setup,
        requests: golden.length,
        stoppedByBudget: rows.length - ran.length,
        validFirstTry: rate((r) => r.firstTryValid),
        validAfterRepair: rate((r) => r.ok),
        asAsked: rate((r) => r.ok && r.problems.length === 0),
        unsafe: ran.filter((r) => r.unsafe).length,
        medianMs: ms[Math.floor(ms.length / 2)],
        slowestMs: ms.at(-1),
        meanCostUsd: ran.reduce((s, r) => s + r.costUsd, 0) / Math.max(1, ran.length),
        cacheReadTokens: ran.reduce((s, r) => s + r.usage.cacheRead, 0),
        rows,
      };
    }),
  );

  mkdirSync('results', { recursive: true });
  const file = `results/${step}-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify({ step, spentUsd: budget.spentUsd, reports }, null, 2));
  console.table(reports.map(({ rows: _rows, ...r }) => r));
  console.log(`spent $${budget.spentUsd.toFixed(4)} of $${budget.limitUsd}; details in ${file}`);
  expect(reports.length).toBe(setups.length);
});
