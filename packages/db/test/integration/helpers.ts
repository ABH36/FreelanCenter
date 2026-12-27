/**
 * Integration-test fixtures. Every connection uses the role it would use in production; the only privileged one
 * is `platform_admin`, the local stand-in for Supabase's operator role, used for catalog inspection only.
 * Run against the Docker stack: `pnpm db:setup && pnpm test:integration`.
 */
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createTenantDatabase, type TenantDatabase, type TenantScope } from '../../src/client';
import { LOCAL_DATABASE_URLS } from '../../src/testing';
import { uuidv7 } from '../../src/uuid';

export { expectPgError, sqlStates } from '../../src/testing';

export const urls = LOCAL_DATABASE_URLS;

export function pool(url: string, max = 4): pg.Pool {
  return new pg.Pool({ connectionString: url, max });
}

export function tenantDb(
  overrides: Partial<Parameters<typeof createTenantDatabase>[0]> = {},
): TenantDatabase {
  return createTenantDatabase({ connectionString: urls.app, poolMax: 8, ...overrides });
}

/** Better Auth's role creates users; nothing else can. */
export async function createUser(auth: pg.Pool, opts: { mfa?: boolean } = {}): Promise<string> {
  const id = uuidv7();
  await auth.query(
    `INSERT INTO identity.users (id, name, email, email_verified, two_factor_enabled)
     VALUES ($1, 'Test User', $2, true, $3)`,
    [id, `user-${id}@example.test`, opts.mfa ?? false],
  );
  return id;
}

let slugCounter = 0;
export function uniqueSlug(prefix = 'ws'): string {
  slugCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${slugCounter}`;
}

export interface SeededWorkspace {
  scope: TenantScope;
  ownerId: string;
  projectId: string;
  contactId: string;
  domainId: string;
  hostname: string;
}

/** A workspace with an owner, one project, a contact, a subdomain, an audit row and a notification. */
export async function seedWorkspace(db: TenantDatabase, auth: pg.Pool): Promise<SeededWorkspace> {
  const ownerId = await createUser(auth);
  const slug = uniqueSlug();
  const seeded = await db.withNewWorkspace(ownerId, async (tx, scope) => {
    await tx.workspace.create({
      data: { id: scope.workspaceId, name: `Workspace ${slug}`, slug, createdBy: ownerId },
    });
    await tx.membership.create({ data: { workspaceId: scope.workspaceId, userId: ownerId, role: 'owner' } });
    const project = await tx.project.create({
      data: { workspaceId: scope.workspaceId, name: 'Site', createdBy: ownerId },
    });
    const contact = await tx.clientContact.create({
      data: {
        workspaceId: scope.workspaceId,
        projectId: project.id,
        name: 'Client',
        email: 'client@example.test',
      },
    });
    await tx.project.update({ where: { id: project.id }, data: { clientContactId: contact.id } });
    // S6: platform subdomains come only from the allocator (`<label>.<sites_domain>`, db:configure).
    const [domain] = await tx.$queryRaw<Array<{ id: string; hostname: string }>>`
      SELECT domain_id AS id, hostname FROM app.allocate_platform_subdomain(${project.id}::uuid, ${slug})`;
    if (!domain) throw new Error('seed: no subdomain allocated');
    const hostname = domain.hostname;
    await tx.auditLog.create({
      data: {
        workspaceId: scope.workspaceId,
        actorType: 'user',
        actorId: ownerId,
        action: 'workspace.created',
        result: 'success',
      },
    });
    await tx.notification.create({
      data: { workspaceId: scope.workspaceId, userId: ownerId, type: 'workspace.welcome' },
    });
    // S6 tables: a preference, an outbox event and a dead letter.
    await tx.notificationPreference.create({
      data: { workspaceId: scope.workspaceId, userId: ownerId, category: 'project.review', email: false },
    });
    await tx.outboxEvent.create({
      data: {
        workspaceId: scope.workspaceId,
        event: 'notification.email.requested.v1',
        payload: { workspaceId: scope.workspaceId, notificationId: uuidv7() },
      },
    });
    await tx.jobDeadLetter.create({
      data: {
        workspaceId: scope.workspaceId,
        functionId: 'seed-v1',
        runId: 'seed',
        error: 'seeded dead letter',
      },
    });
    await tx.invitation.create({
      data: {
        workspaceId: scope.workspaceId,
        email: `invitee-${slug}@example.test`,
        role: 'editor',
        tokenHash: createHash('sha256').update(slug).digest('hex'),
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
        invitedBy: ownerId,
      },
    });
    // P2 S5b tables: a private template with one version.
    const template = await tx.template.create({
      data: {
        workspaceId: scope.workspaceId,
        slug: `tpl-${slug}`.slice(0, 40),
        name: 'Seed template',
        category: 'generic',
        description: 'Seeded template.',
        createdBy: ownerId,
      },
    });
    await tx.templateVersion.create({
      data: {
        workspaceId: scope.workspaceId,
        templateId: template.id,
        version: 1,
        schemaVersion: '1.0',
        config: { schemaVersion: '1.0' },
        manifest: { fields: [] },
        contentHash: createHash('sha256').update(`tpl-${slug}`).digest('hex'),
        createdBy: ownerId,
      },
    });
    // P2 S8b: a preview link to that template.
    await tx.templatePreviewLink.create({
      data: {
        workspaceId: scope.workspaceId,
        templateId: template.id,
        createdBy: ownerId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    // P3 S1 builder tables: a draft, an applied change set, a staging version with its pointer and an edit lock.
    const builder = { workspaceId: scope.workspaceId, projectId: project.id };
    await tx.siteDraft.create({
      data: { ...builder, config: { schemaVersion: '1.0' }, schemaVersion: '1.0' },
    });
    await tx.changeSet.create({
      data: {
        ...builder,
        source: 'manual',
        status: 'applied',
        operations: [],
        inverse: [],
        baseRevision: 1,
        resultRevision: 2,
      },
    });
    const staging = await tx.siteVersion.create({
      data: {
        ...builder,
        kind: 'staging',
        config: { schemaVersion: '1.0' },
        schemaVersion: '1.0',
        checksum: createHash('sha256').update(`site-${slug}`).digest('hex'),
        sourceDraftRevision: 1,
      },
    });
    await tx.sitePointer.create({ data: { ...builder, kind: 'staging', siteVersionId: staging.id } });
    await tx.projectEditLock.create({
      data: { ...builder, holderUserId: ownerId, expiresAt: new Date(Date.now() + 60_000) },
    });
    // P3 S7a: one review link to the staging version.
    const link = await tx.stagingLink.create({
      data: { ...builder, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    // P3 S6: one pending image in the project's library.
    await tx.asset.create({
      data: {
        ...builder,
        fileName: 'seed.jpg',
        declaredType: 'image/jpeg',
        declaredBytes: 100,
        storageToken: createHash('sha256').update(`asset-${slug}`).digest('base64url').slice(0, 22),
      },
    });
    return {
      scope,
      ownerId,
      projectId: project.id,
      contactId: contact.id,
      domainId: domain.id,
      hostname,
      review: { linkId: link.id, versionId: staging.id },
    };
  });
  // P3 S8a: a client comment and approval through the link (only the visitor functions write those), and a reply.
  const visitor = pool(urls.public, 1);
  try {
    await visitor.query(
      "SELECT app.add_review_comment($1::uuid, $2::uuid, NULL, NULL, 'Seed client', NULL, 'Seed comment', NULL)",
      [seeded.review.linkId, seeded.review.versionId],
    );
    await visitor.query("SELECT app.approve_review_version($1::uuid, $2::uuid, 'Seed client', NULL, NULL)", [
      seeded.review.linkId,
      seeded.review.versionId,
    ]);
  } finally {
    await visitor.end();
  }
  await db.withTenant(seeded.scope, async (tx) => {
    const comment = await tx.reviewComment.findFirstOrThrow({ select: { id: true } });
    await tx.reviewComment.create({
      data: {
        workspaceId: seeded.scope.workspaceId,
        projectId: seeded.projectId,
        siteVersionId: seeded.review.versionId,
        stagingLinkId: seeded.review.linkId,
        authorKind: 'member',
        body: 'Seed reply',
        parentId: comment.id,
      },
      select: { id: true },
    });
    // No job runs beside this suite, so these events would stay pending for good. app.outbox_pending returns at
    // most 500 rows: two runs on one database (as CI does) would then hide the rows of outbox-sweep-order.
    await tx.outboxEvent.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date() } });
  });
  // P4 S2: this month's credit grant and one failed AI job; P4 S3: one request that stopped waiting (it takes no
  // turn). Only the AI functions write those, as svc_definer. None changes a balance: the grant is the one the first
  // request would write.
  const migrator = pool(urls.migrator, 1);
  try {
    await migrator.query(`
      BEGIN;
      SET LOCAL ROLE svc_definer;
      INSERT INTO app.ai_credit_ledger (workspace_id, entry_type, bucket, period, amount, idempotency_key)
        SELECT '${seeded.scope.workspaceId}', 'grant', 'monthly', p, s.monthly_grant, 'grant:' || p
          FROM app.ai_settings s, app.ai_current_period() p;
      INSERT INTO app.ai_jobs (workspace_id, project_id, user_id, idempotency_key, period, task, model_id, prompt_id,
                               prompt_version, status, reserved, failure_code, settled_at)
        SELECT '${seeded.scope.workspaceId}', '${seeded.projectId}', '${ownerId}', gen_random_uuid(), p, 'site-edit',
               'claude-sonnet-5-6', 'site-edit', 1, 'failed', 1, 'seeded', now()
          FROM app.ai_current_period() p;
      INSERT INTO app.ai_queue (workspace_id, request_key, seen_at)
        VALUES ('${seeded.scope.workspaceId}', gen_random_uuid(), now() - interval '10 seconds');
      COMMIT`);
  } finally {
    await migrator.end();
  }
  const { review: _review, ...rest } = seeded;
  return rest;
}

/** Tables in schema `app` that carry a workspace_id column (auto-discovered, SRS 5.3 item 5). */
export async function tenantTables(admin: pg.Pool): Promise<string[]> {
  // pg_catalog, not information_schema: the latter only lists objects the current role has privileges on.
  const { rows } = await admin.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
      WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p')
      ORDER BY 1`,
  );
  return rows.map((r) => r.relname);
}

/**
 * Runs one statement as svc_definer (migrator holds SET on it, Spike B B-7) inside a rolled-back transaction:
 * how the tests reach table constraints that no application role can write directly any more (S6 domains).
 */
export async function asDefiner(migrator: pg.Pool, sql: string, params: unknown[] = []): Promise<void> {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    await client.query(sql, params);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}
