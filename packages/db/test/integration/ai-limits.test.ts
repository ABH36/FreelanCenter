/**
 * P4 S3 (FR-AI-05, ADR-015): places, turns and pauses of AI requests against the local database. At most so many run per
 * workspace and on the platform; the workspace with the fewest running requests is next; a waiting request holds
 * nothing; repeated provider failures pause a model and one test request decides when it works again; failed requests
 * of a workspace are limited per day.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { type AdminDatabase, type AdminPrincipal, createAdminDatabase } from '../../src/admin';
import type { TenantDatabase } from '../../src/client';
import { enableAi, steppedUpAdmin } from '../../src/testing';
import { createUser, pool, seedWorkspace, tenantDb, urls, type SeededWorkspace } from './helpers';

const MODEL = 'claude-sonnet-5-6';
const LIGHT = 'claude-haiku-5-5';
const TABLES = ['ai_jobs', 'ai_queue', 'ai_breakers', 'ai_settings'];

let db: TenantDatabase;
let auth: pg.Pool;
let migrator: pg.Pool;
let adminRole: pg.Pool;
let appUser: pg.Pool;
let console_: AdminDatabase;
let admin: AdminPrincipal;
let W: SeededWorkspace;

/** As the owner of the tables with the forced RLS lifted inside the transaction: how a test makes time pass. */
async function asTableOwner(...sql: string[]) {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    for (const t of TABLES) await client.query(`ALTER TABLE app.${t} NO FORCE ROW LEVEL SECURITY`);
    let rows: Array<Record<string, unknown>> = [];
    for (const statement of sql) ({ rows } = await client.query(statement));
    for (const t of TABLES) await client.query(`ALTER TABLE app.${t} FORCE ROW LEVEL SECURITY`);
    await client.query('COMMIT');
    return rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
const limits = (o: { total?: number; perWorkspace?: number; failureMicros?: number }) =>
  asTableOwner(
    `UPDATE app.ai_settings SET max_running = ${o.total ?? 1000}, max_running_per_workspace = ${o.perWorkspace ?? 1000},
            daily_failure_micros = ${o.failureMicros ?? 1_000_000_000}`,
  );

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
  // Requests other tests left open must not take places here.
  await asTableOwner(
    `UPDATE app.ai_jobs SET created_at = created_at - interval '6 minutes'
      WHERE status = 'reserved' AND created_at > now() - interval '5 minutes'`,
    'DELETE FROM app.ai_queue',
    'DELETE FROM app.ai_breakers',
  );
  W = await seedWorkspace(db, auth);
});
afterAll(async () => {
  await asTableOwner('DELETE FROM app.ai_queue', 'DELETE FROM app.ai_breakers');
  await enableAi(migrator);
  await Promise.all([console_.close(), db.disconnect()]);
  await Promise.all([auth.end(), migrator.end(), adminRole.end(), appUser.end()]);
});

interface Reservation {
  outcome: string;
  job_id: string | null;
  reserved: number;
  retry_after: number | null;
}
async function ask(w: SeededWorkspace = W, key: string = randomUUID(), model = MODEL): Promise<Reservation> {
  const [row] = await db.withTenant(w.scope, (tx) =>
    tx.$queryRawUnsafe<Reservation[]>(
      `SELECT * FROM app.ai_reserve($1::uuid, $2::uuid, 'site-edit', $3, 'site-edit', 1, 1000)`,
      w.projectId,
      key,
      model,
    ),
  );
  return row!;
}
interface End {
  failure?: string;
  micros?: number;
  attempts?: number;
  retryAfter?: number;
}
async function end(r: Reservation, o: End = {}, w: SeededWorkspace = W): Promise<boolean> {
  const [row] = await db.withTenant(w.scope, (tx) =>
    tx.$queryRawUnsafe<Array<{ paused: boolean }>>(
      'SELECT paused FROM app.ai_settle($1::uuid, $2, $3::bigint, 0, 0, 0, 0, 0, $4::integer, $5::integer)',
      r.job_id,
      o.failure ?? null,
      o.micros ?? 0,
      o.attempts ?? 1,
      o.retryAfter ?? null,
    ),
  );
  return row!.paused;
}
const held = async (w: SeededWorkspace = W) => {
  const [row] = await db.withTenant(w.scope, (tx) =>
    tx.$queryRawUnsafe<Array<{ held: bigint }>>('SELECT held FROM app.ai_credit_balance()'),
  );
  return Number(row!.held);
};

describe('places', () => {
  it('a workspace runs so many requests at once; the next one waits, holds nothing and gets the next place', async () => {
    await limits({ perWorkspace: 3 });
    const running = await Promise.all([ask(), ask(), ask()]);
    expect(running.map((r) => r.outcome)).toEqual(['reserved', 'reserved', 'reserved']);
    const key = randomUUID();
    expect(await ask(W, key)).toMatchObject({ outcome: 'wait', job_id: null, reserved: 0, retry_after: 10 });
    expect(await held()).toBe(90_000);
    // Another workspace is not affected.
    expect((await ask(await seedWorkspace(db, auth))).outcome).toBe('reserved');
    await end(running[0]!);
    expect((await ask(W, key)).outcome).toBe('reserved');
    expect((await ask(W, key)).outcome).toBe('duplicate');
  });

  it('the platform never runs more than its places, whatever arrives together', async () => {
    await limits({ total: 5, perWorkspace: 3 });
    const all = await Promise.all(Array.from({ length: 4 }, () => seedWorkspace(db, auth)));
    const results = await Promise.all(all.flatMap((w) => [1, 2, 3, 4, 5].map(() => ask(w))));
    expect(results.filter((r) => r.outcome === 'reserved')).toHaveLength(5);
    expect(results.filter((r) => r.outcome === 'wait')).toHaveLength(15);
  });

  it('the workspace with the fewest running requests is next, before older requests of a busy one', async () => {
    await limits({ total: 3, perWorkspace: 3 });
    const busy = await Promise.all([ask(), ask(), ask()]);
    const early = [randomUUID(), randomUUID()];
    for (const key of early) expect((await ask(W, key)).outcome).toBe('wait');
    const quiet = await seedWorkspace(db, auth);
    const late = randomUUID();
    expect((await ask(quiet, late)).outcome).toBe('wait');
    await end(busy[0]!);
    expect((await ask(W, early[0])).outcome).toBe('wait');
    expect((await ask(quiet, late)).outcome).toBe('reserved');
    // Now both would have two or more, so the older request of the busy workspace is next.
    await end(busy[1]!);
    expect((await ask(W, early[1])).outcome).toBe('wait');
    expect((await ask(W, early[0])).outcome).toBe('reserved');
  });

  it('a waiting request whose process is gone loses its turn after 5 seconds', async () => {
    await limits({ total: 1 });
    const first = await ask();
    const quiet = await seedWorkspace(db, auth);
    expect((await ask(quiet)).outcome).toBe('wait');
    await end(first);
    const key = randomUUID();
    expect((await ask(W, key)).outcome).toBe('wait');
    await asTableOwner(`UPDATE app.ai_queue SET seen_at = seen_at - interval '6 seconds'`);
    expect((await ask(W, key)).outcome).toBe('reserved');
  });

  it('a running request whose process is gone frees its place after 5 minutes; its credits stay held until 15', async () => {
    await limits({ perWorkspace: 1 });
    const lost = await ask();
    const key = randomUUID();
    expect((await ask(W, key)).outcome).toBe('wait');
    await asTableOwner(
      `UPDATE app.ai_jobs SET created_at = created_at - interval '6 minutes' WHERE id = '${lost.job_id}'`,
    );
    expect((await ask(W, key)).outcome).toBe('reserved');
    expect(await held()).toBe(60_000);
  });
});

describe('the pause of a model', () => {
  const fail = async (o: End = {}, w = W) => end(await ask(w), { failure: 'provider-unavailable', ...o }, w);
  const passes = (seconds: number) =>
    asTableOwner(`UPDATE app.ai_breakers SET open_until = open_until - interval '${seconds} seconds'`);
  beforeEach(() => limits({}));

  it('starts with the fifth failure in a row, for that model only and for every workspace', async () => {
    for (const failure of ['provider-unavailable', 'rate-limited', 'timeout', 'rate-limited'])
      expect(await fail({ failure })).toBe(false);
    expect((await ask()).outcome).toBe('reserved');
    expect(await fail()).toBe(true);
    const other = await ask(await seedWorkspace(db, auth));
    expect(other).toMatchObject({ outcome: 'cooling_down', job_id: null });
    expect(other.retry_after).toBeGreaterThan(25);
    expect(other.retry_after).toBeLessThanOrEqual(30);
    expect((await ask(W, randomUUID(), LIGHT)).outcome).toBe('reserved');
  });

  it('an answer in between starts the count again, also an unusable one', async () => {
    for (const between of [{}, { failure: 'invalid-answer' }, { failure: 'refused' }]) {
      for (let i = 0; i < 4; i++) await fail();
      expect(await end(await ask(), between)).toBe(false);
    }
    expect((await ask()).outcome).toBe('reserved');
  });

  it('what a request can cause by itself does not count', async () => {
    for (let i = 0; i < 4; i++) await fail();
    for (const own of [
      { failure: 'request-rejected' },
      { failure: 'cancelled' },
      { failure: 'internal-error' },
      { failure: 'timeout', attempts: 2 },
    ])
      expect(await fail(own)).toBe(false);
    expect((await ask()).outcome).toBe('reserved');
    expect(await fail()).toBe(true);
  });

  it('starts at once when our key or balance is refused', async () => {
    expect(await fail({ failure: 'provider-rejected' })).toBe(true);
    expect((await ask()).outcome).toBe('cooling_down');
  });

  it('then one test request runs: a good one ends the pause', async () => {
    const old = await ask();
    await fail({ failure: 'provider-rejected' });
    // The late result of an older request decides nothing.
    await end(old);
    expect((await ask()).outcome).toBe('cooling_down');
    await passes(31);
    const probes = await Promise.all([ask(), ask(), ask()]);
    expect(probes.map((r) => r.outcome).sort()).toEqual(['cooling_down', 'cooling_down', 'reserved']);
    await end(probes.find((r) => r.job_id)!);
    expect((await Promise.all([ask(), ask()])).map((r) => r.outcome)).toEqual(['reserved', 'reserved']);
  });

  it('a bad one doubles it up to 5 minutes; a cancelled one hands the test to the next', async () => {
    await fail({ failure: 'provider-rejected' });
    for (const longest of [60, 120, 240, 300, 300]) {
      await passes(301);
      expect(await end(await ask(), { failure: 'cancelled' })).toBe(false);
      expect(await fail()).toBe(true);
      const { retry_after } = await ask();
      expect(retry_after).toBeLessThanOrEqual(longest);
      expect(retry_after).toBeGreaterThan(longest - 5);
    }
  });

  it('lasts as long as the provider asks for, within 5 minutes', async () => {
    for (let i = 0; i < 4; i++) await fail();
    await fail({ failure: 'rate-limited', retryAfter: 90 });
    expect((await ask()).retry_after).toBeGreaterThan(85);
    await passes(301);
    await fail({ failure: 'rate-limited', retryAfter: 3_600 });
    expect((await ask()).retry_after).toBeLessThanOrEqual(300);
  });
});

describe('failed requests of a workspace', () => {
  it('may cost so much a day; then the workspace stops until midnight in India, and others go on', async () => {
    await limits({ failureMicros: 500_000 });
    await end(await ask(), { failure: 'invalid-answer', micros: 250_000 });
    // What a member pays for does not count.
    await end(await ask(), { micros: 290_000 });
    const last = await ask();
    expect(last.outcome).toBe('reserved');
    await end(last, { failure: 'invalid-answer', micros: 250_000 });
    const refused = await ask();
    expect(refused).toMatchObject({ outcome: 'failure_limit', job_id: null });
    const india = new Date(Date.now() + 5.5 * 3_600_000);
    const left = 86_400 - ((india.getTime() / 1000) % 86_400);
    expect(Math.abs(refused.retry_after! - left)).toBeLessThan(30);
    expect((await ask(await seedWorkspace(db, auth))).outcome).toBe('reserved');
    await asTableOwner(
      `UPDATE app.ai_jobs SET created_at = created_at - interval '1 day' WHERE workspace_id = '${W.scope.workspaceId}'`,
    );
    expect((await ask()).outcome).toBe('reserved');
  });
});

describe('who and what', () => {
  it('the limits start at 5 a minute, 10 and 3 places, 20 seconds and USD 2', async () => {
    const rows = await asTableOwner(
      `SELECT column_name AS name, column_default AS value FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'ai_settings'
          AND column_name ~ '^(user_|max_|queue_|daily_)' ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.value]))).toEqual({
      daily_failure_micros: '2000000',
      max_running: '10',
      max_running_per_workspace: '3',
      queue_wait_seconds: '20',
      user_per_minute: '5',
    });
  });

  it('members see their own line only, and no application role writes it or reads a pause', async () => {
    await limits({ perWorkspace: 1 });
    await ask();
    await ask();
    const other = await seedWorkspace(db, auth);
    const lines = (w: SeededWorkspace) => db.withTenant(w.scope, (tx) => tx.aiQueueEntry.count());
    // Each seeded workspace has one old row; W has the waiting request as well.
    expect([await lines(W), await lines(other)]).toEqual([2, 1]);
    const viewerId = await createUser(auth);
    await db.withTenant(W.scope, (tx) =>
      tx.membership.create({ data: { workspaceId: W.scope.workspaceId, userId: viewerId, role: 'viewer' } }),
    );
    const viewer = (await db.resolveTenantScope(viewerId, W.scope.workspaceId))!;
    expect(await db.withTenant(viewer, (tx) => tx.aiQueueEntry.count())).toBe(0);
    for (const sql of [
      'INSERT INTO app.ai_queue DEFAULT VALUES',
      'UPDATE app.ai_queue SET seen_at = now()',
      'DELETE FROM app.ai_queue',
      'SELECT 1 FROM app.ai_breakers',
      'SELECT * FROM app.ai_running()',
      "SELECT app.ai_track_provider('x', gen_random_uuid(), 'up', 0)",
    ])
      await expect(appUser.query(sql), sql).rejects.toMatchObject({ code: '42501' });
  });

  it('the admin console shows what runs, what waits and the pause', async () => {
    await limits({ total: 7, perWorkspace: 1 });
    await end(await ask(W, randomUUID(), LIGHT), { failure: 'provider-rejected' });
    await ask();
    await ask();
    const [heavy, light] = await console_.aiActivity(admin);
    expect(heavy).toEqual({
      tier: 'heavy',
      modelId: MODEL,
      running: 1,
      maxRunning: 7,
      waiting: 1,
      failures: 0,
      trips: 0,
      openUntil: null,
    });
    expect(light).toMatchObject({ modelId: LIGHT, running: 0, failures: 1, trips: 1 });
    expect(light!.openUntil!.getTime()).toBeGreaterThan(Date.now());
  });
});
