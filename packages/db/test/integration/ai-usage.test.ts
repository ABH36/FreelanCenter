/**
 * P4 S7 (FR-AI-11, FR-ADM-04): the admin console's AI usage and cost. The month's totals agree with the platform month
 * and the credit ledger, workspaces come highest cost first, names are audited, and svc_definer can count failed jobs
 * without reading what failed. Each test uses a month of its own in the past, so other suites cannot change its figures.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { type AdminDatabase, type AdminPrincipal, createAdminDatabase } from '../../src/admin';
import type { TenantDatabase } from '../../src/client';
import { createSessionRow, enableAi, steppedUpAdmin } from '../../src/testing';
import { expectPgError, pool, seedWorkspace, tenantDb, urls, type SeededWorkspace } from './helpers';

const MODEL = 'claude-sonnet-5-6';
let db: TenantDatabase;
let auth: pg.Pool;
let migrator: pg.Pool;
let adminRole: pg.Pool;
let console_: AdminDatabase;
let admin: AdminPrincipal;
let A: SeededWorkspace;
let B: SeededWorkspace;

beforeAll(async () => {
  db = tenantDb();
  auth = pool(urls.auth, 2);
  migrator = pool(urls.migrator, 2);
  adminRole = pool(urls.admin, 2);
  console_ = createAdminDatabase({ connectionString: urls.admin });
  admin = await steppedUpAdmin({ auth, migrator, admin: adminRole });
  await enableAi(migrator);
  A = await seedWorkspace(db, auth);
  B = await seedWorkspace(db, auth);
});
afterAll(async () => {
  await Promise.all([console_.close(), db.disconnect()]);
  await Promise.all([auth.end(), migrator.end(), adminRole.end()]);
});

const oldMonth = () => `${randomInt(1000, 1900)}-${String(randomInt(1, 13)).padStart(2, '0')}-01`;

async function asOwner<T>(fn: (c: pg.PoolClient) => Promise<T>, keep = false): Promise<T> {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    const result = await fn(client);
    await client.query(keep ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
interface Job {
  status?: 'succeeded' | 'failed' | 'expired' | 'reserved';
  failure?: string;
  task?: string;
  model?: string;
  charged?: number;
  cost?: number;
  unconfirmed?: number;
}
const addJobs = (w: SeededWorkspace, period: string, jobs: Job[]) =>
  asOwner(async (c) => {
    for (const j of jobs)
      await c.query(
        `INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
           prompt_version, status, reserved, charged, cost_micros, unconfirmed_cost_micros, input_tokens,
           cache_write_tokens, cache_read_tokens, output_tokens, failure_code, settled_at)
         VALUES ($1, $2, $3, gen_random_uuid(), $4::date, $5, $6, 'site-edit', 1, $7::app.ai_job_status, 30000, $8, $9,
                 $10, 100, 20, 30, 40, $11, CASE WHEN $7 = 'reserved' THEN NULL ELSE now() END)`,
        [
          w.scope.workspaceId,
          w.projectId,
          w.ownerId,
          period,
          j.task ?? 'site-edit',
          j.model ?? MODEL,
          j.status ?? 'succeeded',
          j.charged ?? 0,
          j.cost ?? 0,
          j.unconfirmed ?? 0,
          j.failure ?? null,
        ],
      );
  }, true);

describe('a month of the platform', () => {
  it('comes in groups of model, task, result and reason, and only from that month', async () => {
    const period = oldMonth();
    const other = `${Number(period.slice(0, 4)) + 100}${period.slice(4)}`;
    await addJobs(A, period, [
      { charged: 1_000, cost: 9_500 },
      { charged: 2_000, cost: 20_000 },
      { status: 'failed', failure: 'timeout', cost: 5, unconfirmed: 7_000 },
      { status: 'reserved' },
    ]);
    await addJobs(B, period, [
      { charged: 500, cost: 4_000 },
      { task: 'seo', model: 'claude-haiku-5-5', charged: 10 },
    ]);
    await addJobs(B, other, [{ charged: 9_999, cost: 99_999 }]);
    const rows = await console_.aiUsage(admin, period);
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          modelId: MODEL,
          task: 'site-edit',
          status: 'succeeded',
          failureCode: null,
          requests: 3,
          charged: 3_500,
          costMicros: 33_500,
          unconfirmedCostMicros: 0,
          inputTokens: 300,
          cacheWriteTokens: 60,
          cacheReadTokens: 90,
          outputTokens: 120,
        },
        expect.objectContaining({ status: 'failed', failureCode: 'timeout', unconfirmedCostMicros: 7_000 }),
        expect.objectContaining({ status: 'reserved', requests: 1 }),
        expect.objectContaining({ task: 'seo', modelId: 'claude-haiku-5-5', charged: 10 }),
      ]),
    );
  });

  it('moves with the platform month and the credit ledger when a request settles', async () => {
    const total = async () => {
      const [{ spentMicros }, rows] = await Promise.all([
        console_.aiSettings(admin),
        console_.aiUsage(admin, await asOwner(async (c) => currentMonth(c))),
      ]);
      return {
        spentMicros,
        cost: rows.reduce((sum, r) => sum + r.costMicros + r.unconfirmedCostMicros, 0),
        charged: rows.reduce((sum, r) => sum + r.charged, 0),
      };
    };
    const before = await total();
    const reserve = () =>
      db.withTenant(A.scope, (tx) =>
        tx.$queryRawUnsafe<Array<{ job_id: string }>>(
          "SELECT job_id FROM app.ai_reserve($1::uuid, $2::uuid, 'site-edit', $3, 'site-edit', 1, 16000)",
          A.projectId,
          randomUUID(),
          MODEL,
        ),
      );
    const settle = (jobId: string, failure: string | null) =>
      db.withTenant(A.scope, (tx) =>
        tx.$queryRawUnsafe(
          'SELECT * FROM app.ai_settle($1::uuid, $2, 50000::bigint, 1000::bigint, 1, 2, 3, 4, 1)',
          jobId,
          failure,
        ),
      );
    await settle((await reserve())[0]!.job_id, null);
    await settle((await reserve())[0]!.job_id, 'invalid-answer');
    const after = await total();
    expect(after.cost - before.cost).toBe(102_000);
    expect(after.spentMicros - before.spentMicros).toBe(102_000);
    const ledger = await db.withTenant(A.scope, (tx) =>
      tx.aiCreditEntry.aggregate({ _sum: { amount: true }, where: { jobId: { not: null } } }),
    );
    expect(after.charged - before.charged).toBe(-ledger._sum.amount!);
  });
});
const currentMonth = async (c: pg.PoolClient) =>
  (await c.query<{ p: string }>('SELECT app.ai_current_period()::text AS p')).rows[0]!.p;

describe('its workspaces', () => {
  it('come highest cost first, in pages, and each view is audited without naming them', async () => {
    const period = oldMonth();
    await addJobs(A, period, [
      { charged: 1_000, cost: 1_000 },
      { status: 'failed', failure: 'timeout', cost: 0, unconfirmed: 90_000 },
      { status: 'expired', failure: 'interrupted' },
    ]);
    await addJobs(B, period, [{ charged: 5_000, cost: 50_000 }]);
    const correlationId = randomUUID();
    const list = (offset: number, limit: number) =>
      console_.listAiUsage(admin, { period, offset, limit }, correlationId);
    const all = await list(0, 25);
    expect(all).toMatchObject([
      { workspaceId: A.scope.workspaceId, requests: 3, failed: 2, charged: 1_000, costMicros: 91_000 },
      { workspaceId: B.scope.workspaceId, requests: 1, failed: 0, charged: 5_000, costMicros: 50_000 },
    ]);
    expect(await list(1, 1)).toEqual([all[1]]);
    expect(await list(2, 1)).toEqual([]);
    const audit = await asOwner((c) =>
      c.query(
        "SELECT workspace_id, metadata FROM app.audit_logs WHERE action = 'admin.ai_usage.viewed' AND correlation_id = $1 ORDER BY id",
        [correlationId],
      ),
    );
    expect(audit.rows).toEqual(
      [0, 1, 2].map((offset) => ({ workspace_id: null, metadata: { month: period.slice(0, 7), offset } })),
    );
  });

  it('stay fast with 30,000 requests of 300 workspaces in the month', async () => {
    // Rolled back: the rows never reach another test. svc_definer owns the functions, so it may call them here.
    const plan = await asOwner(async (c) => {
      const period = oldMonth();
      await c.query(
        `INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
           prompt_version, status, reserved, charged, cost_micros, settled_at)
         SELECT p.workspace_id, p.id, $1, gen_random_uuid(), $2::date, 'site-edit', $3, 'site-edit', 1, 'succeeded',
                30000, 100, 1000, now()
           FROM (SELECT DISTINCT ON (workspace_id) workspace_id, id FROM app.projects LIMIT 300) p,
                generate_series(1, 100)`,
        [A.ownerId, period, MODEL],
      );
      const { rows } = await c.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM app.ai_jobs WHERE period = $1::date',
        [period],
      );
      const started = performance.now();
      await c.query('SELECT * FROM app.admin_get_ai_usage($1, $2, $3::date)', [
        admin.userId,
        admin.sessionId,
        period,
      ]);
      const page = await c.query('SELECT * FROM app.admin_list_ai_usage($1, $2, $3::date, 0, 26, NULL)', [
        admin.userId,
        admin.sessionId,
        period,
      ]);
      return { jobs: rows[0]!.n, page: page.rowCount, ms: performance.now() - started };
    });
    expect(plan.jobs).toBeGreaterThanOrEqual(1_000);
    expect(plan.page).toBeGreaterThan(0);
    expect(plan.ms).toBeLessThan(1_500);
  });
});

describe('failed background jobs', () => {
  it('are counted per job for 7 days; what failed stays unreadable', async () => {
    const [recent, old] = [`suite-${randomUUID()}`, `suite-${randomUUID()}`];
    await db.withTenant(A.scope, async (tx) => {
      const add = (functionId: string, days: number) =>
        tx.jobDeadLetter.create({
          data: {
            workspaceId: A.scope.workspaceId,
            functionId,
            runId: 'run',
            error: 'suite failure',
            createdAt: new Date(Date.now() - days * 86_400_000),
          },
        });
      await add(recent, 1);
      await add(recent, 6);
      await add(recent, 8);
      await add(old, 8);
    });
    // The list holds the 50 jobs with most failures; the rows of earlier runs can push this one out.
    const rows = await console_.jobFailures(admin);
    const mine = rows.find((r) => r.functionId === recent);
    if (rows.length < 50) expect(mine).toMatchObject({ failures: 2 });
    expect(rows.some((r) => r.functionId === old)).toBe(false);
    for (const column of ['error', 'target_id', 'workspace_id', 'run_id'])
      await expectPgError(
        asOwner((c) => c.query(`SELECT ${column} FROM app.job_dead_letters LIMIT 1`)),
        '42501',
      );
  });
});

describe('who and what', () => {
  it('needs a step-up, and a month that starts on the 1st', async () => {
    const p = { userId: admin.userId, sessionId: await createSessionRow(auth, admin.userId) };
    const period = oldMonth();
    for (const call of [
      () => console_.aiUsage(p, period),
      () => console_.listAiUsage(p, { period, offset: 0, limit: 5 }, null),
      () => console_.jobFailures(p),
    ])
      await expectPgError(call(), '42501');
    const middle = period.replace(/01$/, '15');
    await expectPgError(console_.aiUsage(admin, middle), '22023');
    await expectPgError(console_.listAiUsage(admin, { period: middle, offset: 0, limit: 5 }, null), '22023');
  });
});
