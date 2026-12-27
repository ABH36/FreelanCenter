/**
 * P4 S3 (FR-AI-05, ADR-015): the limits as a member meets them, with the provider stubbed at the HTTP level (no key, no
 * cost), the real database and the local Upstash emulator. The rules about places and pauses themselves are in
 * packages/db/test/integration/ai-limits.test.ts. The last test is the load test of the Phase 4 acceptance criteria.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createAiProvider } from '@platform/ai';
import { LOCAL_DATABASE_URLS, enableAi } from '@platform/db/testing';
import type { Logger } from '@platform/logger';
import { createMemoryStore } from '@platform/providers';
import { createAiService } from '../../src/ai';
import { createAiUserLimiter } from '../../src/ai-limits';
import { WorkspaceError } from '../../src/errors';
import { site } from '../ai-site';
import { closeAll, db, hostCache, projects, unique, workspaceWith } from '../harness';

const migrator = new pg.Pool({ connectionString: LOCAL_DATABASE_URLS.migrator, max: 1 });
async function asOwner(...sql: string[]) {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    for (const t of ['ai_jobs', 'ai_breakers'])
      await client.query(`ALTER TABLE app.${t} NO FORCE ROW LEVEL SECURITY`);
    for (const statement of sql) await client.query(statement);
    for (const t of ['ai_jobs', 'ai_breakers'])
      await client.query(`ALTER TABLE app.${t} FORCE ROW LEVEL SECURITY`);
    // svc_definer holds the columns of ai_settings and the queue.
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}
async function limits(o: { total: number; perWorkspace: number; wait: number }) {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    await client.query('DELETE FROM app.ai_queue');
    await client.query(
      `UPDATE app.ai_settings SET max_running = ${o.total}, max_running_per_workspace = ${o.perWorkspace},
              queue_wait_seconds = ${o.wait}`,
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

const unlimited = { take: () => Promise.resolve(0) };
/** A service whose provider answers after `ms`, with `status` or a "no change"; it records what ran at once. */
function aiWith(
  o: { ms?: number; status?: number; limiter?: ReturnType<typeof createAiUserLimiter>; logger?: Logger } = {},
) {
  const seen = { calls: 0, now: 0, most: 0 };
  const provider = createAiProvider(
    { ANTHROPIC_API_KEY: 'suite-only-not-a-key' },
    {
      fetch: async () => {
        seen.calls += 1;
        seen.now += 1;
        seen.most = Math.max(seen.most, seen.now);
        await new Promise((resolve) => setTimeout(resolve, o.ms ?? 0));
        seen.now -= 1;
        if (o.status)
          return Response.json({ type: 'error', error: { type: 'x', message: 'no' } }, { status: o.status });
        return Response.json({
          id: 'msg',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-6',
          content: [
            {
              type: 'text',
              text: JSON.stringify({ summary: 'Nothing', operations: [{ op: 'noChange', reason: 'Done' }] }),
            },
          ],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1_000, output_tokens: 300 },
        });
      },
    },
  );
  if (!provider.available) throw new Error('setup: no provider');
  const ai = createAiService({
    db,
    model: (id) => provider.model(id),
    limiter: o.limiter ?? unlimited,
    ...(o.logger ? { logger: o.logger } : {}),
  });
  return { ai, seen };
}
async function setup() {
  const ws = await workspaceWith([]);
  const project = await projects.createProject(ws.owner.id, {
    workspaceId: ws.id,
    requestKey: randomUUID(),
    name: unique('AI project'),
  });
  const input = (signal?: AbortSignal) => ({
    workspaceId: ws.id,
    projectId: project.id,
    requestId: randomUUID(),
    site,
    request: 'Make the headline shorter',
    ...(signal ? { signal } : {}),
  });
  return { ws, input };
}
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof WorkspaceError) return { code: e.code, after: e.retryAfterSeconds };
    throw e;
  }
  return { code: 'OK', after: undefined };
};

beforeAll(async () => enableAi(migrator));
beforeEach(async () => {
  await asOwner(
    `UPDATE app.ai_jobs SET created_at = created_at - interval '6 minutes'
      WHERE status = 'reserved' AND created_at > now() - interval '5 minutes'`,
    'DELETE FROM app.ai_breakers',
  );
  await limits({ total: 1000, perWorkspace: 1000, wait: 20 });
});
afterAll(async () => {
  await limits({ total: 1000, perWorkspace: 1000, wait: 20 });
  await asOwner('DELETE FROM app.ai_breakers');
  await migrator.end();
  await closeAll();
});

describe('a member', () => {
  it('starts 5 requests a minute, counted in the shared store; the next one is told when to come back', async () => {
    const { ws, input } = await setup();
    // Two instances of the app share the bucket.
    const one = aiWith({ limiter: createAiUserLimiter(() => hostCache) });
    const two = aiWith({ limiter: createAiUserLimiter(() => hostCache) });
    const results = await Promise.all(
      [one, two, one, two, one, two, one].map(({ ai }) => refusal(ai.runSiteEdit(ws.owner.id, input()))),
    );
    expect(results.filter((r) => r.code === 'OK')).toHaveLength(5);
    const refused = results.filter((r) => r.code === 'AI_RATE_LIMITED');
    expect(refused).toHaveLength(2);
    for (const r of refused) {
      expect(r.after).toBeGreaterThanOrEqual(1);
      expect(r.after).toBeLessThanOrEqual(12);
    }
    expect(one.seen.calls + two.seen.calls).toBe(5);
    expect((await one.ai.credits(ws.owner.id, ws.id)).requests).toHaveLength(5);
  });

  it('is still limited while the shared store is down, and the outage is reported once', async () => {
    const error = vi.fn();
    const limiter = createAiUserLimiter(
      () => {
        throw new Error('store down');
      },
      { error } as unknown as Logger,
    );
    const user = randomUUID();
    const waits = [];
    for (let i = 0; i < 7; i++) waits.push(await limiter.take(user, 5));
    expect(waits.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(waits[5]).toBeGreaterThan(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain(user);
  });

  it('gets a new request every 12 seconds, not five at the next full minute', async () => {
    let now = 0;
    const store = createMemoryStore({ now: () => now });
    const limiter = createAiUserLimiter(() => store);
    for (let i = 0; i < 5; i++) await limiter.take('u', 5);
    now += 12_000;
    expect([await limiter.take('u', 5), await limiter.take('u', 5)]).toEqual([0, 12]);
  });
});

describe('waiting for a place', () => {
  it('runs as soon as one is free, and otherwise ends with "busy" and nothing held', async () => {
    const { ws, input } = await setup();
    await limits({ total: 1, perWorkspace: 1, wait: 4 });
    const slow = aiWith({ ms: 1_500 });
    const both = await Promise.all([1, 2].map(() => refusal(slow.ai.runSiteEdit(ws.owner.id, input()))));
    expect(both.map((r) => r.code)).toEqual(['OK', 'OK']);
    expect(slow.seen.most).toBe(1);

    await limits({ total: 1, perWorkspace: 1, wait: 2 });
    const slower = aiWith({ ms: 4_000 });
    const first = slower.ai.runSiteEdit(ws.owner.id, input());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await refusal(slower.ai.runSiteEdit(ws.owner.id, input()))).toEqual({
      code: 'AI_BUSY',
      after: 10,
    });
    expect((await slower.ai.credits(ws.owner.id, ws.id)).held).toBe(30);
    await first;
    expect(slower.seen.calls).toBe(1);
  });

  it('a member who leaves while waiting starts nothing', async () => {
    const { ws, input } = await setup();
    await limits({ total: 1, perWorkspace: 1, wait: 10 });
    const { ai, seen } = aiWith({ ms: 2_500 });
    const first = ai.runSiteEdit(ws.owner.id, input());
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(ai.runSiteEdit(ws.owner.id, input(AbortSignal.timeout(500)))).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    await first;
    expect(seen.calls).toBe(1);
    expect((await ai.credits(ws.owner.id, ws.id)).requests).toHaveLength(1);
  });
});

it('a refused key pauses AI for everybody and raises one error; members hear when to try again', async () => {
  const a = await setup();
  const b = await setup();
  const error = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error } as unknown as Logger;
  const { ai, seen } = aiWith({ status: 401, logger });
  const { result } = await ai.runSiteEdit(a.ws.owner.id, a.input());
  expect(result).toMatchObject({ status: 'failed', code: 'provider-rejected' });
  expect(error).toHaveBeenCalledExactlyOnceWith('ai.provider_paused', expect.any(Error), {
    modelId: 'claude-sonnet-5-6',
    failure: 'provider-rejected',
  });
  const next = await refusal(ai.runSiteEdit(b.ws.owner.id, b.input()));
  expect(next.code).toBe('AI_COOLING_DOWN');
  expect(next.after).toBeGreaterThan(20);
  expect(seen.calls).toBe(1);
});

it('load: 50 members at once never pass the places or the credits, and a busy workspace does not starve others', async () => {
  await limits({ total: 10, perWorkspace: 3, wait: 20 });
  // One workspace sends 23 requests, nine others 3 each.
  const busy = await setup();
  const quiet = await Promise.all(Array.from({ length: 9 }, () => setup()));
  const { ai, seen } = aiWith({ ms: 400 });
  const started = Date.now();
  const run = async (w: Awaited<ReturnType<typeof setup>>) => {
    const r = await refusal(ai.runSiteEdit(w.ws.owner.id, w.input()));
    return { ...r, ms: Date.now() - started };
  };
  const [heavy, light] = await Promise.all([
    Promise.all(Array.from({ length: 23 }, () => run(busy))),
    Promise.all(quiet.flatMap((w) => [run(w), run(w), run(w)])),
  ]);
  const all = [...heavy, ...light];
  expect(all).toHaveLength(50);
  expect(seen.most).toBeLessThanOrEqual(10);
  // Everybody gets an answer: a result or "busy, come back".
  expect(all.filter((r) => r.code !== 'OK' && r.code !== 'AI_BUSY')).toEqual([]);
  expect(all.filter((r) => r.code === 'AI_BUSY').every((r) => r.after === 10)).toBe(true);
  expect(light.filter((r) => r.code !== 'OK')).toEqual([]);
  const last = (rows: typeof all) => Math.max(...rows.map((r) => r.ms));
  expect(last(light)).toBeLessThan(last(heavy));
  // Every charge is one finished request of half a credit; nothing stays held.
  for (const [w, rows] of [
    [busy, heavy] as const,
    ...quiet.map((w, i) => [w, light.slice(i * 3, i * 3 + 3)] as const),
  ]) {
    const view = await ai.credits(w.ws.owner.id, w.ws.id);
    expect(view).toMatchObject({ held: 0, monthly: 200 - 0.5 * rows.filter((r) => r.code === 'OK').length });
  }
  expect(seen.calls).toBe(all.filter((r) => r.code === 'OK').length);
});
