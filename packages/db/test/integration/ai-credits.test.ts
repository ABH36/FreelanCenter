/**
 * P4 S2 (FR-AI-04): AI credits against the local database. Money rules: a request reserves before it runs and settles
 * after; the same request is charged once; parallel requests cannot spend the same credits; a request that never
 * settles gives its credits back; monthly credits are spent first and end with the month (1st, India time); the
 * platform switch and monthly cap hold; the ledger only grows; nobody reaches another workspace's credits.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { type AdminDatabase, type AdminPrincipal, createAdminDatabase } from '../../src/admin';
import type { TenantDatabase, TenantScope } from '../../src/client';
import { createSessionRow, enableAi, steppedUpAdmin } from '../../src/testing';
import {
  createUser,
  expectPgError,
  pool,
  seedWorkspace,
  tenantDb,
  urls,
  type SeededWorkspace,
} from './helpers';

const MODEL = 'claude-sonnet-5-6';
const CREDIT = 1_000;

let db: TenantDatabase;
let auth: pg.Pool;
let migrator: pg.Pool;
let adminRole: pg.Pool;
let appUser: pg.Pool;
let console_: AdminDatabase;
let admin: AdminPrincipal;
let W: SeededWorkspace;

beforeAll(async () => {
  db = tenantDb();
  auth = pool(urls.auth, 2);
  migrator = pool(urls.migrator, 2);
  adminRole = pool(urls.admin, 2);
  appUser = pool(urls.app, 1);
  console_ = createAdminDatabase({ connectionString: urls.admin });
  admin = await steppedUpAdmin({ auth, migrator, admin: adminRole });
  await enableAi(migrator);
});
beforeEach(async () => {
  W = await seedWorkspace(db, auth);
});
afterAll(async () => {
  await Promise.all([console_.close(), db.disconnect()]);
  await Promise.all([auth.end(), migrator.end(), adminRole.end(), appUser.end()]);
});

interface Reservation {
  outcome: string;
  job_id: string | null;
  job_status: string | null;
  reserved: number;
}
const RESERVE = 'SELECT * FROM app.ai_reserve($1::uuid, $2::uuid, $3, $4, $5, 1, $6::integer)';
async function reserve(
  o: {
    scope?: TenantScope;
    projectId?: string;
    key?: string;
    model?: string;
    minimum?: number;
    task?: string;
  } = {},
): Promise<Reservation> {
  const [row] = await db.withTenant(o.scope ?? W.scope, (tx) =>
    tx.$queryRawUnsafe<Reservation[]>(
      RESERVE,
      o.projectId ?? W.projectId,
      o.key ?? randomUUID(),
      o.task ?? 'site-edit',
      o.model ?? MODEL,
      'site-edit',
      o.minimum ?? 16 * CREDIT,
    ),
  );
  return row!;
}
async function settle(
  jobId: string,
  o: { costMicros?: number; unconfirmed?: number; failure?: string | null; scope?: TenantScope } = {},
) {
  const rows = await db.withTenant(o.scope ?? W.scope, (tx) =>
    tx.$queryRawUnsafe<Array<{ changed: boolean; job_status: string; charged: number }>>(
      'SELECT * FROM app.ai_settle($1::uuid, $2, $3::bigint, $4::bigint, 1000, 200, 300, 400, 1)',
      jobId,
      o.failure ?? null,
      o.costMicros ?? 50_000,
      o.unconfirmed ?? 0,
    ),
  );
  return rows[0];
}
async function balance(scope: TenantScope = W.scope) {
  const [row] = await db.withTenant(scope, (tx) =>
    tx.$queryRawUnsafe<Array<{ enabled: boolean; monthly: bigint; topup: bigint; held: bigint }>>(
      'SELECT * FROM app.ai_credit_balance()',
    ),
  );
  return row ? { monthly: Number(row.monthly), topup: Number(row.topup), held: Number(row.held) } : undefined;
}
const topUp = (credits: number, requestId: string = randomUUID(), workspaceId = W.scope.workspaceId) =>
  console_.addAiCredits(admin, { workspaceId, credits, requestId, reason: 'test top-up' }, null);

/** A transaction as svc_definer that is always rolled back unless `keep`: how a test ages rows or moves the cap. */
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
const actAs = (c: pg.PoolClient, s: SeededWorkspace) =>
  c.query("SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)", [
    s.scope.workspaceId,
    s.ownerId,
  ]);
/**
 * As the owner of the tables (migrator) with the forced RLS and, on request, the append-only trigger lifted inside the
 * transaction: how a test makes time pass. No role of the product can do either.
 */
async function asTableOwner(sql: string[], o: { triggers?: 'off'; keep?: boolean } = {}) {
  const tables = ['ai_jobs', 'ai_credit_ledger', 'ai_platform_months'];
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    for (const t of tables) await client.query(`ALTER TABLE app.${t} NO FORCE ROW LEVEL SECURITY`);
    if (o.triggers) await client.query('ALTER TABLE app.ai_credit_ledger DISABLE TRIGGER USER');
    for (const statement of sql) await client.query(statement);
    if (o.triggers) await client.query('ALTER TABLE app.ai_credit_ledger ENABLE TRIGGER USER');
    for (const t of tables) await client.query(`ALTER TABLE app.${t} FORCE ROW LEVEL SECURITY`);
    await client.query(o.keep === false ? 'ROLLBACK' : 'COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
const age = (jobId: string, minutes: number) =>
  asTableOwner([
    `UPDATE app.ai_jobs SET created_at = created_at - interval '${minutes} minutes' WHERE id = '${jobId}'`,
  ]);
const month = async () =>
  asOwner(
    async (c) =>
      (
        await c.query<{ spent: string; held: string }>(
          'SELECT spent_micros AS spent, reserved_micros AS held FROM app.ai_platform_months WHERE period = app.ai_current_period()',
        )
      ).rows.map((r) => ({ spent: Number(r.spent), held: Number(r.held) }))[0] ?? { spent: 0, held: 0 },
  );
const reconcile = () =>
  db.withSystem(async (tx) => {
    const [row] = await tx.$queryRawUnsafe<
      Array<{
        expired: number;
        job_mismatches: bigint;
        negative_balances: bigint;
        month_mismatches: bigint;
      }>
    >('SELECT * FROM app.ai_reconcile()');
    return row!;
  });

describe('reserve and settle', () => {
  it('a new workspace has the 200 monthly credits; a request holds 30 and pays its real cost', async () => {
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 0, held: 0 });
    const before = await month();
    const r = await reserve();
    expect(r).toMatchObject({ outcome: 'reserved', job_status: 'reserved', reserved: 30 * CREDIT });
    expect(await balance()).toEqual({ monthly: 170 * CREDIT, topup: 0, held: 30 * CREDIT });
    expect((await month()).held - before.held).toBe(300_000);

    // USD 0.050001: rounded up to a whole millicredit.
    expect(await settle(r.job_id!, { costMicros: 50_001, unconfirmed: 7 })).toEqual({
      changed: true,
      job_status: 'succeeded',
      charged: 5_001,
      paused: false,
    });
    expect(await balance()).toEqual({ monthly: 200 * CREDIT - 5_001, topup: 0, held: 0 });
    const after = await month();
    expect({ spent: after.spent - before.spent, held: after.held - before.held }).toEqual({
      spent: 50_008,
      held: 0,
    });
  });

  it('settling again changes nothing', async () => {
    const r = await reserve();
    await settle(r.job_id!);
    const left = await balance();
    expect(await settle(r.job_id!, { costMicros: 200_000 })).toMatchObject({
      changed: false,
      charged: 5_000,
    });
    expect(await balance()).toEqual(left);
  });

  it('a failed request costs the workspace nothing; its real cost counts for the platform', async () => {
    const before = await month();
    const r = await reserve();
    expect(await settle(r.job_id!, { failure: 'invalid-answer', costMicros: 90_000 })).toMatchObject({
      job_status: 'failed',
      charged: 0,
    });
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 0, held: 0 });
    expect((await month()).spent - before.spent).toBe(90_000);
  });

  it('never charges more than was reserved', async () => {
    const r = await reserve();
    expect(await settle(r.job_id!, { costMicros: 900_000 })).toMatchObject({ charged: 30 * CREDIT });
  });

  it('spends monthly credits first, then topped-up ones, and gives each bucket back its own', async () => {
    await topUp(50);
    for (let i = 0; i < 6; i++) await settle((await reserve()).job_id!, { costMicros: 300_000 });
    expect(await balance()).toEqual({ monthly: 20 * CREDIT, topup: 50 * CREDIT, held: 0 });
    const split = await reserve();
    expect(await balance()).toEqual({ monthly: 0, topup: 40 * CREDIT, held: 30 * CREDIT });
    await settle(split.job_id!, { costMicros: 250_000 });
    expect(await balance()).toEqual({ monthly: 0, topup: 45 * CREDIT, held: 0 });
    const failed = await reserve();
    await settle(failed.job_id!, { failure: 'provider-unavailable', costMicros: 0 });
    expect(await balance()).toEqual({ monthly: 0, topup: 45 * CREDIT, held: 0 });
  });

  it('holds what is left when that covers the first call, and refuses below it', async () => {
    for (let i = 0; i < 6; i++) await settle((await reserve()).job_id!, { costMicros: 300_000 });
    expect(await reserve({ minimum: 20 * CREDIT + 1 })).toMatchObject({
      outcome: 'insufficient',
      job_id: null,
    });
    const last = await reserve({ minimum: 20 * CREDIT });
    expect(last).toMatchObject({ outcome: 'reserved', reserved: 20 * CREDIT });
    expect(await reserve({ minimum: 1 })).toMatchObject({ outcome: 'insufficient' });
  });
});

describe('the same request twice', () => {
  it('is one job and one reservation, also when both arrive together', async () => {
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => reserve({ key })));
    expect(results.map((r) => r.outcome).sort()).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
      'duplicate',
      'reserved',
    ]);
    expect(new Set(results.map((r) => r.job_id)).size).toBe(1);
    expect(await balance()).toEqual({ monthly: 170 * CREDIT, topup: 0, held: 30 * CREDIT });
    await settle(results[0]!.job_id!);
    expect(await reserve({ key })).toMatchObject({
      outcome: 'duplicate',
      job_status: 'succeeded',
      reserved: 0,
    });
  });

  it('a key used for something else is refused', async () => {
    const key = randomUUID();
    await reserve({ key });
    expect(await reserve({ key, task: 'seo' })).toMatchObject({ outcome: 'key_mismatch', job_id: null });
  });
});

it('parallel requests never spend more than the balance', async () => {
  const results = await Promise.all(Array.from({ length: 12 }, () => reserve({ minimum: 30 * CREDIT })));
  expect(results.filter((r) => r.outcome === 'reserved')).toHaveLength(6);
  expect(results.filter((r) => r.outcome === 'insufficient')).toHaveLength(6);
  expect(await balance()).toEqual({ monthly: 20 * CREDIT, topup: 0, held: 180 * CREDIT });
  await Promise.all(results.filter((r) => r.job_id).map((r) => settle(r.job_id!, { costMicros: 10_000 })));
  expect(await balance()).toEqual({ monthly: 194 * CREDIT, topup: 0, held: 0 });
});

describe('a request that never settles', () => {
  it('gives its credits back at the next request after 15 minutes; the platform assumes the worst cost', async () => {
    const lost = await reserve();
    await age(lost.job_id!, 14);
    await reserve();
    expect((await balance())!.held).toBe(60 * CREDIT);
    const before = await month();
    await age(lost.job_id!, 2);
    await reserve();
    expect((await balance())!.held).toBe(60 * CREDIT);
    expect((await month()).spent - before.spent).toBe(300_000);
    // The late answer of the lost request changes nothing.
    expect(await settle(lost.job_id!)).toEqual({
      changed: false,
      job_status: 'expired',
      charged: 0,
      paused: false,
    });
  });

  it('is closed by the nightly check, which then finds every record in order', async () => {
    // It closes the 100 oldest per night; other suites leave open requests in this database.
    while ((await reconcile()).expired > 0);
    const lost = await reserve();
    await age(lost.job_id!, 20);
    const result = await reconcile();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(result).toMatchObject({ job_mismatches: 0n, negative_balances: 0n, month_mismatches: 0n });
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 0, held: 0 });
  });

  it('the nightly check reports records that do not add up', async () => {
    const r = await reserve();
    await asOwner(async (c) => {
      await c.query(
        `INSERT INTO app.ai_credit_ledger (workspace_id, job_id, entry_type, bucket, period, amount, idempotency_key)
         VALUES ($1, $2, 'commit', 'topup', app.ai_current_period(), -5, 'forged')`,
        [W.scope.workspaceId, r.job_id],
      );
      await c.query('UPDATE app.ai_platform_months SET spent_micros = spent_micros + 1');
      const { rows } = await c.query('SELECT * FROM app.ai_reconcile()');
      expect(rows[0]).toMatchObject({ job_mismatches: '1', negative_balances: '1' });
      expect(Number(rows[0].month_mismatches)).toBeGreaterThanOrEqual(1);
    });
  });

  it('the nightly check runs only without a workspace and an actor', async () => {
    await expectPgError(
      db.withTenant(W.scope, (tx) => tx.$queryRawUnsafe('SELECT * FROM app.ai_reconcile()')),
      '42501',
    );
  });
});

describe('the month', () => {
  it('starts on the 1st in India: unused monthly credits end, topped-up credits stay', async () => {
    // Last month: a grant of 200 with 50 spent, and a top-up of 40 with 10 spent.
    await asOwner(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
                                  prompt_version, status, reserved, charged, settled_at)
         VALUES ($1, $2, $3, gen_random_uuid(), app.ai_current_period() - interval '1 month', 'site-edit', $4,
                 'site-edit', 1, 'succeeded', 60000, 60000, now()) RETURNING id`,
        [W.scope.workspaceId, W.projectId, W.ownerId, MODEL],
      );
      await c.query(
        `INSERT INTO app.ai_credit_ledger (workspace_id, job_id, entry_type, bucket, period, amount, idempotency_key)
         SELECT $1, v.job::uuid, v.t::app.ai_credit_entry, v.b::app.ai_credit_bucket,
                app.ai_current_period() - interval '1 month', v.a, v.k
           FROM (VALUES (NULL, 'grant', 'monthly', 200000, 'old:grant'), (NULL, 'topup', 'topup', 40000, 'old:topup'),
                        ($2, 'commit', 'monthly', -50000, 'old:1'), ($2, 'commit', 'topup', -10000, 'old:2'))
             AS v (job, t, b, a, k)`,
        [W.scope.workspaceId, rows[0]!.id],
      );
    }, true);
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 30 * CREDIT, held: 0 });
  });

  it('a request that crosses midnight settles in the month it was made', async () => {
    await topUp(10);
    const r = await reserve();
    // Move the reservation into last month, as if the month had changed since.
    await asTableOwner(
      [
        `UPDATE app.ai_platform_months m SET reserved_micros = reserved_micros - 300000
           FROM app.ai_jobs j WHERE j.id = '${r.job_id}' AND m.period = j.period`,
        `UPDATE app.ai_credit_ledger SET period = period - interval '1 month'
          WHERE job_id = '${r.job_id}' OR (workspace_id = '${W.scope.workspaceId}' AND entry_type = 'grant')`,
        `UPDATE app.ai_jobs SET period = period - interval '1 month' WHERE id = '${r.job_id}'`,
        `INSERT INTO app.ai_platform_months (period, reserved_micros)
           SELECT period, 300000 FROM app.ai_jobs WHERE id = '${r.job_id}'
           ON CONFLICT (period) DO UPDATE SET reserved_micros = app.ai_platform_months.reserved_micros + 300000`,
      ],
      { triggers: 'off' },
    );
    const now = await month();
    await settle(r.job_id!);
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 10 * CREDIT, held: 0 });
    expect(await month()).toEqual(now);
    expect(await reconcile()).toMatchObject({
      job_mismatches: 0n,
      negative_balances: 0n,
      month_mismatches: 0n,
    });
  });

  it('is computed in Asia/Kolkata', async () => {
    const { rows } = await asOwner((c) =>
      c.query("SELECT pg_get_functiondef('app.ai_current_period()'::regprocedure) AS def"),
    );
    expect(rows[0].def).toContain("timezone('Asia/Kolkata', pg_catalog.now())");
  });
});

describe('the platform switch and cap', () => {
  const tryReserve = async (c: pg.PoolClient) => {
    await actAs(c, W);
    return (
      await c.query<Reservation>(RESERVE, [W.projectId, randomUUID(), 'site-edit', MODEL, 'site-edit', 1_000])
    ).rows[0]!;
  };

  it('nothing is reserved while AI is off', async () => {
    await asOwner(async (c) => {
      await c.query('UPDATE app.ai_settings SET enabled = false');
      expect(await tryReserve(c)).toMatchObject({ outcome: 'disabled', job_id: null });
    });
  });

  it('a request that could pass the monthly cap is refused before it starts', async () => {
    await reserve();
    await asOwner(async (c) => {
      await c.query(
        `UPDATE app.ai_settings SET monthly_cap_micros =
           (SELECT spent_micros + reserved_micros + 300000 FROM app.ai_platform_months WHERE period = app.ai_current_period())`,
      );
      expect((await tryReserve(c)).outcome).toBe('reserved');
      expect((await tryReserve(c)).outcome).toBe('platform_limit');
    });
  });

  it('starts off with a cap of USD 25 and 200 credits a month', async () => {
    const { rows } = await asOwner((c) =>
      c.query(
        `SELECT column_name, column_default FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = 'ai_settings' AND column_name IN ('enabled', 'monthly_cap_micros', 'monthly_grant')
          ORDER BY 1`,
      ),
    );
    expect(rows.map((r) => r.column_default)).toEqual(['false', '25000000', '200000']);
  });
});

describe('who and what', () => {
  it('an unknown model, another workspace’s project and an archived project are refused', async () => {
    const other = await seedWorkspace(db, auth);
    expect(await reserve({ model: 'claude-unknown-1' })).toMatchObject({ outcome: 'model_changed' });
    expect(await reserve({ projectId: other.projectId })).toMatchObject({ outcome: 'no_project' });
    await db.withTenant(W.scope, (tx) =>
      tx.project.update({ where: { id: W.projectId }, data: { status: 'archived' }, select: { id: true } }),
    );
    expect(await reserve()).toMatchObject({ outcome: 'archived' });
    expect(await balance()).toEqual({ monthly: 200 * CREDIT, topup: 0, held: 0 });
  });

  it('a viewer sees no credits and reserves none; an editor may', async () => {
    const join = async (role: 'viewer' | 'editor') => {
      const userId = await createUser(auth);
      await db.withTenant(W.scope, (tx) =>
        tx.membership.create({ data: { workspaceId: W.scope.workspaceId, userId, role } }),
      );
      return (await db.resolveTenantScope(userId, W.scope.workspaceId))!;
    };
    const viewer = await join('viewer');
    expect(await balance(viewer)).toBeUndefined();
    await expectPgError(reserve({ scope: viewer }), '42501');
    expect(await db.withTenant(viewer, (tx) => tx.aiJob.count())).toBe(0);
    expect((await reserve({ scope: await join('editor') })).outcome).toBe('reserved');
  });

  it('a suspended workspace reserves nothing but still settles', async () => {
    const r = await reserve();
    await console_.setWorkspaceStatus(
      admin,
      { workspaceId: W.scope.workspaceId, status: 'suspended', reason: 'credit test' },
      null,
    );
    await expectPgError(reserve(), '42501');
    expect(await settle(r.job_id!)).toMatchObject({ changed: true, charged: 5_000 });
  });

  it('another workspace or another member cannot settle a request', async () => {
    const other = await seedWorkspace(db, auth);
    const r = await reserve();
    expect(await settle(r.job_id!, { scope: other.scope })).toBeUndefined();
    expect((await balance())!.held).toBe(30 * CREDIT);
  });

  it('no application role writes the tables, and nobody changes or removes a ledger entry', async () => {
    for (const sql of [
      'INSERT INTO app.ai_credit_ledger DEFAULT VALUES',
      'UPDATE app.ai_credit_ledger SET amount = 1',
      'UPDATE app.ai_jobs SET charged = 0',
      'DELETE FROM app.ai_jobs',
      'SELECT 1 FROM app.ai_settings',
      'SELECT 1 FROM app.ai_platform_months',
      'SELECT app.ai_available(gen_random_uuid())',
    ])
      await expect(appUser.query(sql), sql).rejects.toMatchObject({ code: '42501' });
    // Not even the owner of the table, past RLS.
    for (const sql of [
      `UPDATE app.ai_credit_ledger SET amount = 1 WHERE workspace_id = '${W.scope.workspaceId}'`,
      `DELETE FROM app.ai_credit_ledger WHERE workspace_id = '${W.scope.workspaceId}'`,
      'TRUNCATE app.ai_credit_ledger',
    ])
      await expect(asTableOwner([sql], { keep: false }), sql).rejects.toMatchObject({
        code: '42501',
        message: expect.stringContaining('append-only') as string,
      });
  });
});

describe('the admin console', () => {
  const audit = async (action: string, correlationId: string) =>
    asOwner(
      async (c) =>
        (
          await c.query<{ workspace_id: string | null; metadata: Record<string, unknown> }>(
            'SELECT workspace_id, metadata FROM app.audit_logs WHERE action = $1 AND correlation_id = $2',
            [action, correlationId],
          )
        ).rows,
    );

  it('adds credits once per request, with a reason, audited in the workspace', async () => {
    const requestId = randomUUID();
    const input = { workspaceId: W.scope.workspaceId, credits: 25, requestId, reason: ' goodwill ' };
    expect(await console_.addAiCredits(admin, input, requestId)).toBe(true);
    expect(await console_.addAiCredits(admin, input, requestId)).toBe(false);
    await expectPgError(console_.addAiCredits(admin, { ...input, credits: 26 }, null), '22023');
    expect(await console_.aiCredits(admin, W.scope.workspaceId, null)).toEqual({
      monthly: 200 * CREDIT,
      topup: 25 * CREDIT,
      held: 0,
      monthlyGrant: 200 * CREDIT,
    });
    expect(await audit('admin.ai_credits.added', requestId)).toEqual([
      { workspace_id: W.scope.workspaceId, metadata: { credits: 25, reason: 'goodwill' } },
    ]);
  });

  it('refuses amounts outside 1 to 1,000, a missing reason and an unknown workspace', async () => {
    for (const credits of [0, -5, 1_001]) await expectPgError(topUp(credits), '22023');
    await expectPgError(
      console_.addAiCredits(
        admin,
        { workspaceId: W.scope.workspaceId, credits: 1, requestId: randomUUID(), reason: ' x ' },
        null,
      ),
      '22023',
    );
    await expectPgError(topUp(1, randomUUID(), randomUUID()), 'P0002');
    expect(await console_.aiCredits(admin, randomUUID(), null)).toBeNull();
  });

  it('changes the switch and the cap with a reason, and records both values', async () => {
    const corr = randomUUID();
    const now = await console_.aiSettings(admin);
    expect(now).toMatchObject({ enabled: true, monthlyCapMicros: 1_000_000_000, monthlyGrant: 200 * CREDIT });
    const set = (monthlyCapMicros: number, reason = 'cap test') =>
      console_.setAiSettings(admin, { enabled: true, monthlyCapMicros, reason }, corr);
    expect(await set(1_000_000_000)).toBe(false);
    await expectPgError(set(1_000_000_001), '22023');
    await expectPgError(set(999_000_000, ''), '22023');
    expect(await set(999_000_000)).toBe(true);
    expect(await set(1_000_000_000)).toBe(true);
    const rows = await audit('admin.ai_settings.changed', corr);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.metadata.monthly_cap_micros === 999_000_000)).toEqual({
      workspace_id: null,
      metadata: {
        enabled: true,
        previous_enabled: true,
        monthly_cap_micros: 999_000_000,
        previous_monthly_cap_micros: 1_000_000_000,
        reason: 'cap test',
      },
    });
  });

  it('is closed to an admin without a step-up', async () => {
    const p = { userId: admin.userId, sessionId: await createSessionRow(auth, admin.userId) };
    await expectPgError(console_.aiSettings(p), '42501');
    await expectPgError(console_.aiCredits(p, W.scope.workspaceId, null), '42501');
  });
});
