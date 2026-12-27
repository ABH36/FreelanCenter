/**
 * Direct database access for the E2E suite. Every connection is a local trust-auth login role on 127.0.0.1; the
 * check below is the guard that keeps this suite away from any live database.
 */
import pg from 'pg';
import { LOCAL_DATABASE_URLS, stepUp } from '@platform/db/testing';

export function assertLocalStack(): void {
  for (const key of ['DATABASE_URL', 'DATABASE_URL_AUTH', 'DIRECT_URL'] as const) {
    const value = process.env[key];
    if (value && !/@(127\.0\.0\.1|localhost):/.test(value)) {
      throw new Error(
        `${key} is set to a non-local database; the E2E suite only runs against the Docker stack`,
      );
    }
  }
}

export function pool(url: string): pg.Pool {
  assertLocalStack();
  return new pg.Pool({ connectionString: url, max: 2 });
}

export const authPool = (): pg.Pool => pool(LOCAL_DATABASE_URLS.auth);
export const appPool = (): pg.Pool => pool(LOCAL_DATABASE_URLS.app);

export async function userIdByEmail(auth: pg.Pool, email: string): Promise<string> {
  const { rows } = await auth.query<{ id: string }>('SELECT id FROM identity.users WHERE email = $1', [
    email,
  ]);
  const id = rows[0]?.id;
  if (!id) throw new Error('user not found');
  return id;
}

/** Runs `fn` in one app_user transaction with the same transaction-local context the product sets (SEC-01). */
export async function asTenant<T>(
  app: pg.Pool,
  workspaceId: string,
  userId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`,
      [workspaceId, userId],
    );
    const result = await fn(client);
    await client.query('ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** P4 S2: grants the local user the platform-admin role and records a verified step-up on every session it has. */
export async function makeSteppedUpAdmin(userId: string): Promise<void> {
  const auth = authPool();
  const migrator = pool(LOCAL_DATABASE_URLS.migrator);
  const admin = pool(LOCAL_DATABASE_URLS.admin);
  try {
    await auth.query('UPDATE identity.users SET two_factor_enabled = true WHERE id = $1', [userId]);
    await migrator.query('SELECT app.operator_grant_platform_admin($1, $2)', [userId, 'E2E admin']);
    const { rows } = await auth.query<{ id: string }>('SELECT id FROM identity.sessions WHERE user_id = $1', [
      userId,
    ]);
    for (const { id } of rows) await stepUp(admin, { userId, sessionId: id });
  } finally {
    await Promise.all([auth.end(), migrator.end(), admin.end()]);
  }
}

/**
 * P4 S7: AI requests of three months ago (the nightly check compares only this month and the last), so the usage pages
 * have figures while no model is connected: 12.5 credits for USD 0.11, and one failed request.
 * The failure costs a little more in every later run, so on a long-lived database the newest workspace stays on the first
 * page of the list.
 */
export async function addPastAiUsage(p: { workspaceId: string; projectId: string; userId: string }) {
  const migrator = pool(LOCAL_DATABASE_URLS.migrator);
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    await client.query(
      `INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
         prompt_version, status, reserved, charged, cost_micros, input_tokens, output_tokens, failure_code, settled_at)
       SELECT $1, $2, $3, gen_random_uuid(), (app.ai_current_period() - interval '3 months')::date, v.task,
              'claude-sonnet-5-6', 'site-edit', 1, v.status::app.ai_job_status, 30000, v.charged, v.cost, 1200, 340,
              v.failure, now()
         FROM (VALUES ('site-edit', 'succeeded', 12000, 105000, NULL), ('seo', 'succeeded', 500, 5000, NULL),
                      ('site-edit', 'failed', 0,
                       (extract(epoch FROM now()) / 1000)::int, 'timeout')) AS v (task, status, charged, cost, failure)`,
      [p.workspaceId, p.projectId, p.userId],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
    await migrator.end();
  }
}
