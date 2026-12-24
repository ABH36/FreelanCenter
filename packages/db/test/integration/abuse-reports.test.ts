/**
 * P3 S10a (FR-ABU-01): abuse reports against the local database. A visitor files a report through
 * app.submit_abuse_report (app_public), with the database's own cap per host; no application role reads the table;
 * platform admins list (masked reporter address) and close reports through two step-up console functions, audited.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { type AdminDatabase, type AdminPrincipal, createAdminDatabase } from '../../src/admin';
import type { TenantDatabase } from '../../src/client';
import { type PublicDatabase, createPublicDatabase } from '../../src/public';
import { createSessionRow, steppedUpAdmin } from '../../src/testing';
import { uuidv7 } from '../../src/uuid';
import { createUser, pool, seedWorkspace, tenantDb, urls, type SeededWorkspace } from './helpers';

let db: TenantDatabase;
let auth: pg.Pool;
let migrator: pg.Pool;
let adminRole: pg.Pool;
let appUser: pg.Pool;
let visitorPool: pg.Pool;
let visitor: PublicDatabase;
let console_: AdminDatabase;
let admin: AdminPrincipal;
let A: SeededWorkspace;

beforeAll(async () => {
  db = tenantDb();
  auth = pool(urls.auth, 2);
  migrator = pool(urls.migrator, 1);
  adminRole = pool(urls.admin, 2);
  appUser = pool(urls.app, 1);
  visitorPool = pool(urls.public, 1);
  visitor = createPublicDatabase({ connectionString: urls.public });
  console_ = createAdminDatabase({ connectionString: urls.admin });
  A = await seedWorkspace(db, auth);
  admin = await steppedUpAdmin({ auth, migrator, admin: adminRole });
});
afterAll(async () => {
  await Promise.all([visitor.close(), console_.close(), db.disconnect()]);
  await Promise.all([auth.end(), migrator.end(), adminRole.end(), appUser.end(), visitorPool.end()]);
});

const host = () => `abuse-${uuidv7().slice(-12)}.example.test`;
const report = (over: Partial<Parameters<PublicDatabase['submitAbuseReport']>[0]> = {}) =>
  visitor.submitAbuseReport({
    hostname: A.hostname,
    pagePath: '/',
    category: 'phishing',
    details: 'This page asks for bank passwords.',
    reporterEmail: 'Reporter@Example.test',
    ipHash: 'a'.repeat(32),
    ...over,
  });

async function definerRows<R extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<R[]> {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE svc_definer');
    return (await client.query<R>(sql, params)).rows;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('filing a report (app_public)', () => {
  it('a report on a hosted site is attached to its workspace and project; the address is stored lower-case', async () => {
    expect(await report({ details: `Attached report ${uuidv7()}` })).toBe('ok');
    const [row] = await definerRows<{
      workspace_id: string;
      project_id: string;
      reporter_email: string;
      source: string;
      status: string;
    }>(
      'SELECT reported_workspace_id AS workspace_id, reported_project_id AS project_id, reporter_email, source, status FROM app.abuse_reports WHERE hostname = $1 ORDER BY id DESC LIMIT 1',
      [A.hostname],
    );
    expect(row).toMatchObject({
      workspace_id: A.scope.workspaceId,
      project_id: A.projectId,
      reporter_email: 'reporter@example.test',
      source: 'visitor',
      status: 'open',
    });
  });

  it('an unknown host is still recorded, without a workspace', async () => {
    const h = host();
    expect(await report({ hostname: h.toUpperCase(), reporterEmail: null })).toBe('ok');
    const rows = await definerRows<{ workspace_id: string | null }>(
      'SELECT reported_workspace_id AS workspace_id FROM app.abuse_reports WHERE hostname = $1',
      [h],
    );
    expect(rows).toEqual([{ workspace_id: null }]);
  });

  it('input outside the limits is refused without a row', async () => {
    for (const bad of [
      { details: 'too short' },
      { details: 'x'.repeat(2001) },
      { pagePath: 'no-slash' },
      { hostname: 'bad host!' },
      { reporterEmail: 'not-an-address' },
      { ipHash: 'not-a-hash' },
    ]) {
      expect(await report({ hostname: host(), ...bad }), JSON.stringify(bad)).toBe('invalid');
    }
  });

  it('the database caps one host at 30 reports an hour, whatever the app does', async () => {
    const h = host();
    const results = [];
    for (let i = 0; i < 31; i++) results.push(await report({ hostname: h }));
    expect(results.slice(0, 30).every((r) => r === 'ok')).toBe(true);
    expect(results[30]).toBe('limited');
  });

  it('no application role reads the table, and the visitor cannot write it directly', async () => {
    for (const p of [appUser, visitorPool]) {
      await expect(p.query('SELECT id FROM app.abuse_reports LIMIT 1')).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      visitorPool.query(
        "INSERT INTO app.abuse_reports (hostname, page_path, category, details) VALUES ('x.test', '/', 'other', 'direct insert attempt')",
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('the admin queue (app_admin, step-up)', () => {
  it('lists reports newest first with the reporter address masked, and audits the listing', async () => {
    const marker = `Queue report ${uuidv7()}`;
    expect(await report({ details: marker })).toBe('ok');
    const rows = await console_.listAbuseReports(
      admin,
      { status: 'open', before: null, limit: 100 },
      'corr-list',
    );
    const mine = rows.find((r) => r.details === marker);
    expect(mine).toMatchObject({
      hostname: A.hostname,
      workspaceId: A.scope.workspaceId,
      projectId: A.projectId,
      category: 'phishing',
      status: 'open',
      source: 'visitor',
    });
    expect(mine?.workspaceSlug).toBeTruthy();
    expect(mine?.reporterEmailMasked).not.toContain('reporter@');
    const audit = await definerRows<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM app.audit_logs WHERE actor_id = $1 AND action = 'admin.abuse_reports.listed' AND correlation_id = 'corr-list'",
      [admin.userId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toEqual({ status: 'open' });
    // P3 S10c: the "All" filter is recorded as such, not as null.
    await console_.listAbuseReports(admin, { status: null, before: null, limit: 5 }, 'corr-list-all');
    const all = await definerRows<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM app.audit_logs WHERE actor_id = $1 AND action = 'admin.abuse_reports.listed' AND correlation_id = 'corr-list-all'",
      [admin.userId],
    );
    expect(all.map((r) => r.metadata)).toEqual([{ status: 'all' }]);
  });

  it('closes an open report once, with a reason, audited against the reported workspace', async () => {
    const marker = `Resolve report ${uuidv7()}`;
    await report({ details: marker });
    const [row] = (
      await console_.listAbuseReports(admin, { status: 'open', before: null, limit: 100 }, null)
    ).filter((r) => r.details === marker);
    await expect(
      console_.resolveAbuseReport(admin, { reportId: row!.id, status: 'actioned', note: 'x' }, null),
    ).rejects.toMatchObject({ code: '22023' });
    expect(
      await console_.resolveAbuseReport(
        admin,
        { reportId: row!.id, status: 'actioned', note: 'Workspace suspended' },
        'corr-resolve',
      ),
    ).toBe(true);
    expect(
      await console_.resolveAbuseReport(
        admin,
        { reportId: row!.id, status: 'dismissed', note: 'Second try' },
        null,
      ),
    ).toBe(false);
    const [closed] = (
      await console_.listAbuseReports(admin, { status: 'actioned', before: null, limit: 100 }, null)
    ).filter((r) => r.id === row!.id);
    expect(closed).toMatchObject({
      status: 'actioned',
      resolvedBy: admin.userId,
      resolutionNote: 'Workspace suspended',
    });
    const audit = await definerRows<{ workspace_id: string; metadata: Record<string, unknown> }>(
      "SELECT workspace_id, metadata FROM app.audit_logs WHERE actor_id = $1 AND action = 'admin.abuse_report.resolved' AND correlation_id = 'corr-resolve'",
      [admin.userId],
    );
    expect(audit).toEqual([
      { workspace_id: A.scope.workspaceId, metadata: { status: 'actioned', reason: 'Workspace suspended' } },
    ]);
  });

  it('without a step-up (or as a non-admin) nothing is listed or closed', async () => {
    const userId = await createUser(auth, { mfa: true });
    await migrator.query('SELECT app.operator_grant_platform_admin($1, $2)', [userId, 'S10a test']);
    const noStepUp: AdminPrincipal = { userId, sessionId: await createSessionRow(auth, userId) };
    const stranger = await createUser(auth, { mfa: true });
    const notAdmin: AdminPrincipal = { userId: stranger, sessionId: await createSessionRow(auth, stranger) };
    for (const p of [noStepUp, notAdmin]) {
      await expect(
        console_.listAbuseReports(p, { status: null, before: null, limit: 5 }, null),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        console_.resolveAbuseReport(p, { reportId: uuidv7(), status: 'dismissed', note: 'nope' }, null),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });
});
