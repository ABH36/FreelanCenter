/**
 * Row-factory registry (SEC-02). Every relation in a product schema must be classified here: either as a tenant
 * table with a factory and its expected app_user behaviour, or as a non-tenant relation with the reason it holds
 * no tenant data. `registry.test.ts` fails CI when a migration adds a relation that is in neither list, so a new
 * tenant table cannot ship without entering the matrix in `matrix.test.ts` and the IDOR harness.
 *
 * Adding a tenant table: add an entry to TENANT_TABLES (keep the expectations honest: they are asserted), then
 * run `pnpm --filter @platform/isolation-tests test:isolation`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Tx } from '@platform/db';

export interface FactoryContext {
  /** The workspace the rows belong to. In the cross-tenant INSERT check this is the victim's id. */
  workspaceId: string;
  /** An owner member of that workspace (a valid actor, recipient or inviter there). */
  ownerId: string;
  unique(prefix: string): string;
  /** Creates an identity user through app_auth (outside the tenant transaction). */
  createUser(): Promise<string>;
  /**
   * P3 S8a: runs fn in its own committed tenant transaction as the owner of ctx.workspaceId. For `late` tables,
   * whose parents must be committed before a visitor function can see them.
   */
  commit<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** P3 S8a: one statement as app_public (the visitor role of apps/sites). */
  visitor(sql: string, params: unknown[]): Promise<Array<Record<string, unknown>>>;
  /** P4 S3: one statement as svc_definer, for a row that exists only while a function's limits are reached. */
  definer(sql: string, params: unknown[]): Promise<Array<Record<string, unknown>>>;
}

/** Parent rows a factory needs, created in the context's workspace. */
export type Deps = Record<string, string>;

/** The subset of a Prisma model delegate the IDOR harness probes, keyed by primary key `id`. */
export interface IdDelegate {
  findUnique(args: { where: { id: string } }): Promise<unknown>;
  findFirst(args: { where: { id: string } }): Promise<unknown>;
  count(args: { where: { id: string } }): Promise<number>;
  updateMany(args: { where: { id: string }; data: Record<string, unknown> }): Promise<{ count: number }>;
  update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  deleteMany(args: { where: { id: string } }): Promise<{ count: number }>;
  delete(args: { where: { id: string } }): Promise<unknown>;
}

export interface TenantTableSpec {
  /** Column that carries the tenant key: `workspace_id`, or `id` for the workspace root itself. */
  tenantKey: 'workspace_id' | 'id';
  /** Only audit_logs: platform events have no workspace (and are invisible to app_user). */
  nullableTenantKey?: true;
  /** Creates the parents a row needs (in ctx.workspaceId). Runs in the caller's transaction. */
  prepare(tx: Tx, ctx: FactoryContext): Promise<Deps>;
  /** Inserts one row and returns its id. */
  insert(tx: Tx, ctx: FactoryContext, deps: Deps): Promise<string>;
  /** A SQL assignment inside app_user's UPDATE column grant, or 'denied' when app_user may not UPDATE. */
  update: string | 'denied';
  /** Whether app_user holds DELETE (soft-deleted and append-only tables do not). */
  delete: 'allowed' | 'denied';
  /** Prisma model and update payload for the IDOR harness. */
  prisma: { model(tx: Tx): IdDelegate; data: Record<string, unknown> };
  /**
   * P3 S8a: rows that only a visitor function writes (client review). Seeded after the workspace is committed;
   * `prepare` commits its own parents (ctx.commit) and may call ctx.visitor, so it ignores its `tx`.
   */
  late?: true;
  /** How the suite seeds a row app_user may never insert (only with `late`); `insert` is then expected to fail. */
  seed?(ctx: FactoryContext, deps: Deps): Promise<string>;
}

const delegate = (d: unknown) => d as IdDelegate;
const token = () => randomBytes(32).toString('hex');
const project = async (tx: Tx, ctx: FactoryContext) => ({
  projectId: (
    await tx.project.create({
      data: { workspaceId: ctx.workspaceId, name: 'Isolation parent', createdBy: ctx.ownerId },
      select: { id: true },
    })
  ).id,
});
const none = async (): Promise<Deps> => ({});
const reserveAiCredits = (ctx: FactoryContext, deps: Deps) =>
  ctx.commit(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ outcome: string; job_id: string | null }>>`
      SELECT outcome, job_id FROM app.ai_reserve(${deps.projectId!}::uuid, ${randomUUID()}::uuid, 'site-edit',
                                                 'claude-sonnet-5-6', 'site-edit', 1, 1000)`;
    if (!row?.job_id) throw new Error(`isolation: no AI credits reserved (${row?.outcome})`);
    return row.job_id;
  });

export const TENANT_TABLES = {
  workspaces: {
    tenantKey: 'id',
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.workspace.create({
          data: { id: ctx.workspaceId, name: 'Isolation', slug: ctx.unique('iso'), createdBy: ctx.ownerId },
          select: { id: true },
        })
      ).id,
    update: `name = 'tampered'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.workspace), data: { name: 'tampered' } },
  },
  memberships: {
    tenantKey: 'workspace_id',
    prepare: async (_tx, ctx) => ({ userId: await ctx.createUser() }),
    insert: async (tx, ctx, deps) =>
      (
        await tx.membership.create({
          data: {
            workspaceId: ctx.workspaceId,
            userId: deps.userId!,
            role: 'editor',
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    update: `role = 'viewer'`,
    delete: 'allowed',
    prisma: { model: (tx) => delegate(tx.membership), data: { role: 'viewer' } },
  },
  invitations: {
    tenantKey: 'workspace_id',
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.invitation.create({
          data: {
            workspaceId: ctx.workspaceId,
            email: `${ctx.unique('invitee')}@example.test`,
            role: 'editor',
            tokenHash: token(),
            expiresAt: new Date(Date.now() + 7 * 86_400_000),
            invitedBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    update: `revoked_at = now()`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.invitation), data: { revokedAt: new Date() } },
  },
  projects: {
    tenantKey: 'workspace_id',
    prepare: none,
    insert: async (tx, ctx) => (await project(tx, ctx)).projectId,
    update: `name = 'tampered'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.project), data: { name: 'tampered' } },
  },
  client_contacts: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.clientContact.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            name: 'Isolation client',
            email: 'client@example.test',
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    update: `name = 'tampered'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.clientContact), data: { name: 'tampered' } },
  },
  domains: {
    tenantKey: 'workspace_id',
    prepare: project,
    // S6: app_user has no INSERT on domains; the allocator is the only path and refuses a project outside the
    // context (42501), which the matrix's cross-tenant and actor-only INSERT checks rely on.
    insert: async (tx, ctx, deps) => {
      const rows = await tx.$queryRaw<Array<{ domain_id: string }>>`
        SELECT domain_id FROM app.allocate_platform_subdomain(${deps.projectId!}::uuid, ${ctx.unique('iso')})`;
      return rows[0]!.domain_id;
    },
    update: `deleted_at = now()`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.domain), data: { deletedAt: new Date() } },
  },
  templates: {
    tenantKey: 'workspace_id',
    // Platform built-ins have no workspace (workspace_id NULL) and are invisible to app_user; only the
    // catalogue functions expose them.
    nullableTenantKey: true,
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.template.create({
          data: {
            workspaceId: ctx.workspaceId,
            slug: ctx.unique('tpl').slice(0, 40),
            name: 'Isolation template',
            category: 'generic',
            description: 'Template seeded by the isolation suite.',
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    update: `name = 'tampered'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.template), data: { name: 'tampered' } },
  },
  template_versions: {
    tenantKey: 'workspace_id',
    nullableTenantKey: true,
    prepare: async (tx, ctx) => ({
      templateId: (
        await tx.template.create({
          data: {
            workspaceId: ctx.workspaceId,
            slug: ctx.unique('tplv').slice(0, 40),
            name: 'Isolation template',
            category: 'generic',
            description: 'Parent of an isolation template version.',
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    }),
    insert: async (tx, ctx, deps) =>
      (
        await tx.templateVersion.create({
          data: {
            workspaceId: ctx.workspaceId,
            templateId: deps.templateId!,
            version: 1,
            schemaVersion: '1.0',
            config: { schemaVersion: '1.0' },
            manifest: { fields: [] },
            contentHash: token().slice(0, 64),
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.templateVersion), data: { manifest: {} } },
  },
  template_preview_links: {
    tenantKey: 'workspace_id',
    prepare: async (tx, ctx) => ({
      templateId: (
        await tx.template.create({
          data: {
            workspaceId: ctx.workspaceId,
            slug: ctx.unique('lnk').slice(0, 40),
            name: 'Isolation template',
            category: 'generic',
            description: 'Template of an isolation preview link.',
            createdBy: ctx.ownerId,
          },
          select: { id: true },
        })
      ).id,
    }),
    insert: async (tx, ctx, deps) =>
      (
        await tx.templatePreviewLink.create({
          data: {
            workspaceId: ctx.workspaceId,
            templateId: deps.templateId!,
            createdBy: ctx.ownerId,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
          select: { id: true },
        })
      ).id,
    // Revoking is the only update there is; the matrix tries it across tenants (0 rows).
    update: `revoked_at = now(), revoked_by = created_by`,
    delete: 'denied',
    prisma: {
      model: (tx) => delegate(tx.templatePreviewLink),
      data: { revokedAt: new Date(), revokedBy: '01920000-0000-7000-8000-00000000f00d' },
    },
  },
  // P3 S1: the builder data model. The database sets revisions, actors and lock times (migration triggers).
  site_drafts: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.siteDraft.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            config: { schemaVersion: '1.0' },
            schemaVersion: '1.0',
          },
          select: { id: true },
        })
      ).id,
    // A save moves the revision by exactly one (site_drafts_guard).
    update: `config = config, revision = revision + 1`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.siteDraft), data: { config: {}, revision: 2 } },
  },
  change_sets: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.changeSet.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            source: 'manual',
            operations: [],
            baseRevision: 1,
          },
          select: { id: true },
        })
      ).id,
    // The only update there is: a decision on a proposed change (change_sets_guard).
    update: `status = 'rejected'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.changeSet), data: { status: 'rejected' } },
  },
  site_versions: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.siteVersion.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            kind: 'staging',
            config: { schemaVersion: '1.0' },
            schemaVersion: '1.0',
            checksum: token(),
            sourceDraftRevision: 1,
          },
          select: { id: true },
        })
      ).id,
    // Immutable (Q7): no UPDATE or DELETE grant, and triggers refuse it even for the owner.
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.siteVersion), data: { note: 'tampered' } },
  },
  site_pointers: {
    tenantKey: 'workspace_id',
    prepare: async (tx, ctx) => {
      const { projectId } = await project(tx, ctx);
      const version = await tx.siteVersion.create({
        data: {
          workspaceId: ctx.workspaceId,
          projectId,
          kind: 'staging',
          config: { schemaVersion: '1.0' },
          schemaVersion: '1.0',
          checksum: token(),
          sourceDraftRevision: 1,
        },
        select: { id: true },
      });
      return { projectId, siteVersionId: version.id };
    },
    insert: async (tx, ctx, deps) =>
      (
        await tx.sitePointer.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            kind: 'staging',
            siteVersionId: deps.siteVersionId!,
          },
          select: { id: true },
        })
      ).id,
    update: `site_version_id = site_version_id`,
    delete: 'denied',
    prisma: {
      model: (tx) => delegate(tx.sitePointer),
      data: { siteVersionId: '01920000-0000-7000-8000-00000000f00d' },
    },
  },
  project_edit_locks: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.projectEditLock.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            holderUserId: ctx.ownerId,
            expiresAt: new Date(Date.now() + 60_000),
          },
          select: { id: true },
        })
      ).id,
    // A renewal: the guard sets the holder to the actor and moves the times.
    update: `holder_user_id = holder_user_id`,
    delete: 'allowed',
    prisma: {
      model: (tx) => delegate(tx.projectEditLock),
      data: { holderUserId: '01920000-0000-7000-8000-00000000f00d' },
    },
  },
  // P3 S7a: staging links. The guard sets the author and the revocation actor and time; nobody deletes.
  staging_links: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.stagingLink.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
          select: { id: true },
        })
      ).id,
    // Revoking is the only update there is; the matrix tries it across tenants (0 rows).
    update: `revoked_at = now(), revoked_by = created_by`,
    delete: 'denied',
    prisma: {
      model: (tx) => delegate(tx.stagingLink),
      data: { revokedAt: new Date(), revokedBy: '01920000-0000-7000-8000-00000000f00d' },
    },
  },
  // P3 S6: the asset library. The guard sets the status, actors and times; there is no DELETE grant (hiding is
  // deleted_at).
  assets: {
    tenantKey: 'workspace_id',
    prepare: project,
    insert: async (tx, ctx, deps) =>
      (
        await tx.asset.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            fileName: 'matrix.jpg',
            declaredType: 'image/jpeg',
            declaredBytes: 100,
            storageToken: token().slice(0, 22),
          },
          select: { id: true },
        })
      ).id,
    update: `alt = 'matrix'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.asset), data: { alt: 'tampered' } },
  },
  audit_logs: {
    tenantKey: 'workspace_id',
    nullableTenantKey: true,
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actorType: 'user',
            actorId: ctx.ownerId,
            action: 'isolation.seeded',
            result: 'success',
          },
          select: { id: true },
        })
      ).id,
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.auditLog), data: { action: 'isolation.tampered' } },
  },
  notifications: {
    tenantKey: 'workspace_id',
    prepare: none,
    // Addressed to the owner (the acting user), so INSERT ... RETURNING passes the recipient SELECT policy.
    insert: async (tx, ctx) =>
      (
        await tx.notification.create({
          data: { workspaceId: ctx.workspaceId, userId: ctx.ownerId, type: 'isolation.seeded' },
          select: { id: true },
        })
      ).id,
    update: `read_at = now()`,
    delete: 'allowed',
    prisma: { model: (tx) => delegate(tx.notification), data: { readAt: new Date() } },
  },
  notification_preferences: {
    tenantKey: 'workspace_id',
    prepare: none,
    // The member's own choice (self_* policies); ctx.ownerId is the acting user.
    insert: async (tx, ctx) =>
      (
        await tx.notificationPreference.create({
          data: {
            workspaceId: ctx.workspaceId,
            userId: ctx.ownerId,
            category: `iso.c${randomBytes(4).toString('hex')}`,
          },
          select: { id: true },
        })
      ).id,
    update: `email = false`,
    delete: 'allowed',
    prisma: { model: (tx) => delegate(tx.notificationPreference), data: { email: false } },
  },
  outbox_events: {
    tenantKey: 'workspace_id',
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.outboxEvent.create({
          data: {
            workspaceId: ctx.workspaceId,
            event: 'isolation.seeded.v1',
            payload: { workspaceId: ctx.workspaceId },
          },
          select: { id: true },
        })
      ).id,
    update: `last_error = 'tampered'`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.outboxEvent), data: { lastError: 'tampered' } },
  },
  job_dead_letters: {
    tenantKey: 'workspace_id',
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.jobDeadLetter.create({
          data: { workspaceId: ctx.workspaceId, functionId: 'isolation-v1', runId: 'iso', error: 'seeded' },
          select: { id: true },
        })
      ).id,
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.jobDeadLetter), data: { error: 'tampered' } },
  },
  // P4 S2: AI credits. app.ai_reserve writes one job with its ledger entries; app_user holds SELECT only, so every
  // write the matrix tries is refused (42501).
  ai_jobs: {
    tenantKey: 'workspace_id',
    late: true,
    prepare: async (_tx, ctx) => ctx.commit((tx) => project(tx, ctx)),
    insert: async (tx, ctx, deps) =>
      (
        await tx.aiJob.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            userId: ctx.ownerId,
            idempotencyKey: randomUUID(),
            period: new Date('2026-12-01'),
            task: 'site-edit',
            modelId: 'claude-sonnet-5-6',
            promptId: 'site-edit',
            promptVersion: 1,
            reserved: 1,
          },
          select: { id: true },
        })
      ).id,
    seed: reserveAiCredits,
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.aiJob), data: { charged: 0 } },
  },
  ai_credit_ledger: {
    tenantKey: 'workspace_id',
    late: true,
    prepare: async (_tx, ctx) => ctx.commit((tx) => project(tx, ctx)),
    insert: async (tx, ctx) =>
      (
        await tx.aiCreditEntry.create({
          data: {
            workspaceId: ctx.workspaceId,
            entryType: 'topup',
            bucket: 'topup',
            period: new Date('2026-12-01'),
            amount: 1_000_000,
            idempotencyKey: ctx.unique('forged'),
          },
          select: { id: true },
        })
      ).id,
    seed: async (ctx, deps) => {
      const jobId = await reserveAiCredits(ctx, deps);
      return ctx.commit(
        async (tx) =>
          (await tx.aiCreditEntry.findFirstOrThrow({ where: { jobId }, select: { id: true } })).id,
      );
    },
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.aiCreditEntry), data: { amount: 1 } },
  },
  // P4 S3: a request waiting for a place. app.ai_reserve writes it when the limits are reached, which this suite's are
  // not. `seen_at` lies ahead, so the clean-up of old rows does not remove the victim while the suite runs.
  ai_queue: {
    tenantKey: 'workspace_id',
    late: true,
    prepare: none,
    insert: async (tx, ctx) =>
      (
        await tx.aiQueueEntry.create({
          data: { workspaceId: ctx.workspaceId, requestKey: randomUUID() },
          select: { id: true },
        })
      ).id,
    seed: async (ctx) =>
      String(
        (
          await ctx.definer(
            `INSERT INTO app.ai_queue (workspace_id, request_key, seen_at)
             VALUES ($1, gen_random_uuid(), now() + interval '10 minutes') RETURNING id`,
            [ctx.workspaceId],
          )
        )[0]!.id,
      ),
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.aiQueueEntry), data: { seenAt: new Date() } },
  },
  // P3 S8a: client review. A client comment exists only through app.add_review_comment (app_public); app_user
  // inserts member replies to one, which take their pin from the parent. The seeded row is such a reply.
  review_comments: {
    tenantKey: 'workspace_id',
    late: true,
    prepare: async (_tx, ctx) => {
      const deps = await reviewParents(ctx);
      await ctx.visitor(
        "SELECT app.add_review_comment($1::uuid, $2::uuid, NULL, NULL, 'Isolation client', NULL, 'Isolation comment', NULL) AS r",
        [deps.linkId, deps.versionId],
      );
      const parent = await ctx.commit((tx) =>
        tx.reviewComment.findFirstOrThrow({
          where: { stagingLinkId: deps.linkId!, authorKind: 'client' },
          select: { id: true },
        }),
      );
      return { ...deps, parentId: parent.id };
    },
    insert: async (tx, ctx, deps) =>
      (
        await tx.reviewComment.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            siteVersionId: deps.versionId!,
            stagingLinkId: deps.linkId!,
            authorKind: 'member',
            body: 'Isolation reply',
            parentId: deps.parentId!,
          },
          select: { id: true },
        })
      ).id,
    // Reopening is inside the UPDATE grant and valid on a reply (resolution is null there).
    update: `resolved_at = NULL`,
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.reviewComment), data: { resolvedAt: null } },
  },
  // P3 S8a: approvals. Only app.approve_review_version (app_public) writes one; app_user holds no INSERT, UPDATE or
  // DELETE, so every write the matrix tries is refused (42501).
  review_approvals: {
    tenantKey: 'workspace_id',
    late: true,
    prepare: async (_tx, ctx) => reviewParents(ctx),
    insert: async (tx, ctx, deps) =>
      (
        await tx.reviewApproval.create({
          data: {
            workspaceId: ctx.workspaceId,
            projectId: deps.projectId!,
            siteVersionId: deps.versionId!,
            stagingLinkId: deps.linkId!,
            approverName: 'Forged approval',
          },
          select: { id: true },
        })
      ).id,
    seed: async (ctx, deps) => {
      await ctx.visitor(
        "SELECT app.approve_review_version($1::uuid, $2::uuid, 'Isolation client', NULL, NULL) AS r",
        [deps.linkId, deps.versionId],
      );
      const row = await ctx.commit((tx) =>
        tx.reviewApproval.findFirstOrThrow({ where: { stagingLinkId: deps.linkId! }, select: { id: true } }),
      );
      return row.id;
    },
    update: 'denied',
    delete: 'denied',
    prisma: { model: (tx) => delegate(tx.reviewApproval), data: { approverName: 'tampered' } },
  },
} satisfies Record<string, TenantTableSpec>;

/** A project with a staging version on its pointer and an active review link, committed (P3 S8a). */
async function reviewParents(ctx: FactoryContext): Promise<Deps> {
  return ctx.commit(async (tx) => {
    const { projectId } = await project(tx, ctx);
    const version = await tx.siteVersion.create({
      data: {
        workspaceId: ctx.workspaceId,
        projectId,
        kind: 'staging',
        config: { schemaVersion: '1.0' },
        schemaVersion: '1.0',
        checksum: token(),
        sourceDraftRevision: 1,
      },
      select: { id: true },
    });
    await tx.sitePointer.create({
      data: { workspaceId: ctx.workspaceId, projectId, kind: 'staging', siteVersionId: version.id },
    });
    const link = await tx.stagingLink.create({
      data: { workspaceId: ctx.workspaceId, projectId, expiresAt: new Date(Date.now() + 86_400_000) },
      select: { id: true },
    });
    return { projectId, versionId: version.id, linkId: link.id };
  });
}

export type TableName = keyof typeof TENANT_TABLES;
export const TABLE_NAMES = Object.keys(TENANT_TABLES) as TableName[];
export const spec = (table: TableName): TenantTableSpec => TENANT_TABLES[table];

/**
 * Relations in product schemas that hold no tenant rows, each with the reason. `registry.test.ts` also proves
 * that app_user can read none of them.
 */
export const NON_TENANT_RELATIONS: Record<string, string> = {
  'app._prisma_migrations': 'Prisma migration ledger, private to migrator',
  'app.platform_settings':
    'per-environment platform settings (sites_domain); no app_user grant or policy; operator function only',
  'app.platform_admins':
    'platform role grants; no app_user grant or policy; written by operator definer functions',
  'app.admin_step_ups':
    'admin console step-ups (P1 S8), bound to a platform admin and a session; no application role has a grant or policy; written and read only by the app_admin definer functions',
  'app.abuse_reports':
    'P3 S10a abuse reports about hosted sites; a platform record (it keeps the reported workspace id for the admin queue, without a foreign key); no app_user or app_public grant or policy (db:verify asserts app_user is denied); filed by app.submit_abuse_report and read or closed only by the app_admin definer functions',
  'app.ai_settings':
    'P4 S2 platform AI switch, monthly cap and grant (one row); no app_user grant or policy; read inside the credit functions, changed only by app.admin_set_ai_settings',
  'app.ai_models':
    'P4 S2 model and prices per tier; no app_user grant or policy; read through app.ai_active_models, changed by a migration',
  'app.ai_breakers':
    'P4 S3 pause of a model after provider failures, for the whole platform; no app_user grant or policy; written by the credit functions, read by app.admin_get_ai_activity',
  'app.ai_platform_months':
    'P4 S2 platform AI spend per month, summed over all workspaces; no app_user grant or policy; written by the credit functions, read by app.admin_get_ai_settings',
  'identity.users': 'Better Auth (app_auth only); a user spans workspaces through memberships',
  'identity.sessions': 'Better Auth (app_auth only)',
  'identity.accounts': 'Better Auth (app_auth only)',
  'identity.verifications': 'Better Auth (app_auth only)',
  'identity.two_factors': 'Better Auth (app_auth only)',
  'identity.rate_limits': 'Better Auth (app_auth only)',
};
