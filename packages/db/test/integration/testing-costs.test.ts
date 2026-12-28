/**
 * DG-58: the shared AI fixture gives back the simulated cost of old local requests before the month's cap is reached,
 * on both sides of the books, and refuses any database that is not local.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type pg from 'pg';
import type { TenantDatabase } from '../../src/client';
import { enableAi } from '../../src/testing';
import { pool, seedWorkspace, tenantDb, urls, type SeededWorkspace } from './helpers';

const HALF = 500_000_000;
let db: TenantDatabase;
let auth: pg.Pool;
let migrator: pg.Pool;
let W: SeededWorkspace;

beforeAll(async () => {
  db = tenantDb();
  auth = pool(urls.auth, 1);
  migrator = pool(urls.migrator, 2);
  await enableAi(migrator);
  W = await seedWorkspace(db, auth);
});
afterAll(async () => {
  await db.disconnect();
  await Promise.all([auth.end(), migrator.end()]);
});

async function asDefiner<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    const { rows } = await client.query<T>(sql, params);
    await client.query('COMMIT');
    return rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** A finished request with this cost, `ago` in the past, on the request and in the month row. */
async function finished(costMicros: number, ago: string): Promise<string> {
  const id = await db.withTenant(W.scope, async (tx) => {
    const [r] = await tx.$queryRawUnsafe<Array<{ job_id: string }>>(
      `SELECT job_id FROM app.ai_reserve($1::uuid, $2::uuid, 'site-edit', 'claude-sonnet-5-6', 'site-edit', 1, 1000)`,
      W.projectId,
      randomUUID(),
    );
    await tx.$queryRawUnsafe(
      `SELECT changed FROM app.ai_settle($1::uuid, NULL, $2::bigint, 0, 10, 0, 0, 10, 1)`,
      r!.job_id,
      costMicros,
    );
    return r!.job_id;
  });
  await asDefiner(`UPDATE app.ai_jobs SET settled_at = now() - $2::interval WHERE id = $1`, [id, ago]);
  return id;
}
const cost = async (id: string) =>
  Number(
    (await asDefiner<{ c: string }>('SELECT cost_micros AS c FROM app.ai_jobs WHERE id = $1', [id]))[0]!.c,
  );
/** The month row, and what the requests of the month add up to. */
async function month() {
  const [m] = await asDefiner<{ spent: string; jobs: string }>(
    `SELECT m.spent_micros AS spent,
            (SELECT sum(j.cost_micros + j.unconfirmed_cost_micros) FROM app.ai_jobs j WHERE j.period = m.period) AS jobs
       FROM app.ai_platform_months m WHERE m.period = app.ai_current_period()`,
  );
  return { spent: Number(m!.spent), jobs: Number(m!.jobs) };
}

it('keeps the cost below half of the cap, and gives back old cost above it', async () => {
  // Whatever earlier runs left stays below half here: `beforeAll` has just given it back.
  const old = await finished(1_000_000, '2 hours');
  const before = await month();
  expect(before.spent).toBeLessThan(HALF);
  await enableAi(migrator);
  expect(await cost(old)).toBe(1_000_000);
  expect(await month()).toEqual(before);

  const large = await finished(HALF, '2 hours');
  const recent = await finished(2_000_000, '10 minutes');
  const full = await month();
  expect(full.spent).toBeGreaterThanOrEqual(HALF);
  await enableAi(migrator);
  expect([await cost(old), await cost(large), await cost(recent)]).toEqual([0, 0, 2_000_000]);
  const after = await month();
  expect(after.spent).toBeLessThan(HALF);
  // The same amount on both sides: a difference that was there before would still be there.
  expect(after.spent - after.jobs).toBe(full.spent - full.jobs);
});

it('refuses a database that is not local', async () => {
  const queries: string[] = [];
  const client = {
    host: 'db.example.com',
    query: async (sql: string) => {
      queries.push(sql);
      return { rows: [] };
    },
    release: () => undefined,
  };
  await expect(enableAi({ connect: async () => client })).rejects.toThrow('local databases only');
  expect(queries.filter((q) => q !== 'ROLLBACK')).toEqual([]);
});
