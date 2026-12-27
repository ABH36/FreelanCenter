/**
 * Server-only workspace runtime (P1 S5, S6, S7): the app_user data layer, the job transport, the outbox, the
 * workspace, project, notification and audit services, and the host-cache invalidation for apps/sites.
 * Built lazily on first use, like the auth runtime, so `next build` needs no secrets.
 */
import 'server-only';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { after } from 'next/server';
import { cache } from 'react';
import { assertUrlRole, createTenantDatabase, onceUntilSuccess } from '@platform/db';
import { type Jobs, createJobs, loadJobsConfig } from '@platform/jobs';
import { getCorrelationIdFromHeaders, runWithContext } from '@platform/logger';
import {
  type KeyValueStore,
  type ObjectStorage,
  type UrlReputation,
  createKeyValueStore,
  createS3Storage,
  loadKeyValueConfig,
  loadObjectStorageConfig,
  loadUrlReputation,
} from '@platform/providers';
import {
  type AiService,
  type AssetService,
  type AuditService,
  type BuilderService,
  type NotificationService,
  type Outbox,
  type ProjectService,
  type PublishingService,
  type ReviewService,
  type TemplateService,
  type WorkspaceContext,
  type WorkspaceService,
  createAiReconciler,
  createAiService,
  createAiUserLimiter,
  createAssetService,
  createAuditService,
  createBuilderService,
  createHostCacheInvalidationHandler,
  createInvitationEmailHandler,
  createNotificationEmailHandler,
  createNotificationService,
  createOutbox,
  createProjectService,
  createPublishingService,
  createReviewService,
  createTemplateService,
  createWorkspaceService,
  previewSettingsFromEnv,
  stagingSettingsFromEnv,
  deriveInvitationKey,
} from '@platform/workspaces';
import { authRuntime, getSession, logger } from './auth';
import { instrument } from './perf';

/** Preference only (the last workspace opened); every request re-checks membership server-side (FR-AUTH-08). */
export const ACTIVE_WORKSPACE_COOKIE = 'active_workspace';
/** An invitation token kept across sign-in/sign-up (httpOnly, 1 h). Cleared once the invitation is answered. */
export const PENDING_INVITE_COOKIE = 'pending_invite';

interface WorkspaceRuntime {
  service: WorkspaceService;
  projects: ProjectService;
  templates: TemplateService;
  /** P3 S2: drafts, changes, undo/redo and the edit lock (module 05). */
  builder: BuilderService;
  /** P3 S6: the project asset library (uploads, variants). */
  assets: AssetService;
  /** P3 S7a: publishing, preflight and staging links (module 06). */
  publishing: PublishingService;
  /** P3 S8a: client review (feedback, replies, resolution). */
  review: ReviewService;
  notifications: NotificationService;
  audit: AuditService;
  /** P4 S2: AI credits. No model is connected yet, so an AI request is refused (S4 needs the key). */
  ai: AiService;
  jobs: Jobs;
  /** S8: the admin console dispatches its suspension invalidations through the same outbox. */
  outbox: Outbox;
  ready: () => Promise<void>;
}

const globalForWorkspaces = globalThis as unknown as { __platformWorkspaces?: WorkspaceRuntime };

function build(): WorkspaceRuntime {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  assertUrlRole('app', url);
  const { config, email } = authRuntime();
  const invitationKey = deriveInvitationKey(config.secret);
  const db = createTenantDatabase({ connectionString: url, poolMax: 5, logger });
  const handler = createInvitationEmailHandler({
    db,
    email,
    invitationKey,
    baseURL: config.baseURL,
    appName: config.appName,
    logger,
  });
  const notificationEmail = createNotificationEmailHandler({
    db,
    email,
    baseURL: config.baseURL,
    appName: config.appName,
    logger,
  });
  // S7: the same Upstash database apps/sites reads (Mumbai); required on deployments, optional locally. Built on
  // first use, so a missing variable fails the invalidation job (dead letter, owner-visible), not every page.
  let hostCache: KeyValueStore | null | undefined;
  const sharedStore = () =>
    hostCache === undefined ? (hostCache = createKeyValueStore(loadKeyValueConfig())) : hostCache;
  const hostCacheInvalidation = createHostCacheInvalidationHandler({
    db,
    cache: sharedStore,
    logger,
  });
  // The sweep needs the emitter and the emitter's transport needs the sweep: bind it late.
  let sweep = async () => ({ dispatched: 0, failed: 0 });
  const jobs = createJobs(
    loadJobsConfig(),
    {
      invitationEmail: handler,
      notificationEmail,
      outboxSweep: { sweep: () => sweep() },
      hostCacheInvalidation,
      aiReconcile: createAiReconciler({ db, logger }),
    },
    (task) => after(task),
  );
  // Dispatch after the response: a command never waits for Inngest; the sweep re-emits anything lost.
  const outbox = createOutbox({ db, jobs: jobs.emitter, logger, defer: (task) => after(task) });
  sweep = outbox.sweep;
  const service = createWorkspaceService({
    db,
    jobs: jobs.emitter,
    invitationKey,
    baseURL: config.baseURL,
    logger,
  });
  // One role check per process: tenant queries must never run as an owner or BYPASSRLS role. A failed check is
  // retried by the next request (S8-9).
  const ready = onceUntilSuccess(
    () => db.verifyRole('app_user'),
    (error) => logger.fatal('workspaces.db.role_check_failed', error),
  );
  const projects = createProjectService({ db, outbox, logger });
  const notifications = createNotificationService({ db, logger });
  const audit = createAuditService({ db, logger });
  const builder = createBuilderService({ db, logger });
  // P3 S6: R2 (ADR-009) when ASSET_* is set; off otherwise (the library says uploads are not set up). Built on first
  // use so a half-configured deployment fails the upload, not every page.
  let objectStorage: ObjectStorage | null | undefined;
  let urlReputation: UrlReputation | null | undefined;
  const assets = createAssetService({
    db,
    storage: () => {
      if (objectStorage === undefined) {
        const storageConfig = loadObjectStorageConfig(process.env);
        objectStorage = storageConfig ? createS3Storage(storageConfig) : null;
      }
      return objectStorage;
    },
    logger,
  });
  // P3 S7a: versions snapshot the same storage's image URLs; staging links use the preview host and secret.
  const publishing = createPublishingService({
    db,
    outbox,
    logger,
    storage: () => {
      if (objectStorage === undefined) {
        const storageConfig = loadObjectStorageConfig(process.env);
        objectStorage = storageConfig ? createS3Storage(storageConfig) : null;
      }
      return objectStorage;
    },
    staging: stagingSettingsFromEnv(process.env),
    // P3 S10b (FR-ABU-02): Google Web Risk link check before Live; off until WEB_RISK_API_KEY is set (DG-45).
    urlReputation: () => {
      if (urlReputation === undefined) urlReputation = loadUrlReputation(process.env);
      return urlReputation;
    },
  });
  // P2 S6b: preview links are signed with the secret apps/sites verifies with; off when not configured.
  const templates = createTemplateService({ db, preview: previewSettingsFromEnv(process.env), logger });
  // DG-28: measured requests (x-perf-request) log the time of each service call; others are untouched.
  return {
    service: instrument(logger, 'workspaces', service),
    projects: instrument(logger, 'projects', projects),
    templates: instrument(logger, 'templates', templates),
    builder: instrument(logger, 'builder', builder),
    assets: instrument(logger, 'assets', assets),
    publishing: instrument(logger, 'publishing', publishing),
    review: instrument(logger, 'review', createReviewService({ db, logger })),
    notifications: instrument(logger, 'notifications', notifications),
    audit: instrument(logger, 'audit', audit),
    ai: instrument(
      logger,
      'ai',
      createAiService({ db, logger, limiter: createAiUserLimiter(sharedStore, logger) }),
    ),
    jobs,
    outbox,
    ready,
  };
}

export function workspaceRuntime(): WorkspaceRuntime {
  globalForWorkspaces.__platformWorkspaces ??= build();
  return globalForWorkspaces.__platformWorkspaces;
}

export async function workspaces(): Promise<WorkspaceService> {
  const runtime = workspaceRuntime();
  await runtime.ready();
  return runtime.service;
}

async function ready(): Promise<WorkspaceRuntime> {
  const runtime = workspaceRuntime();
  await runtime.ready();
  return runtime;
}

export const projectService = async (): Promise<ProjectService> => (await ready()).projects;
export const templateService = async (): Promise<TemplateService> => (await ready()).templates;
export const builderService = async (): Promise<BuilderService> => (await ready()).builder;
export const assetService = async (): Promise<AssetService> => (await ready()).assets;
export const publishingService = async (): Promise<PublishingService> => (await ready()).publishing;
export const reviewService = async (): Promise<ReviewService> => (await ready()).review;
export const notificationService = async (): Promise<NotificationService> => (await ready()).notifications;
export const auditService = async (): Promise<AuditService> => (await ready()).audit;
export const aiService = async (): Promise<AiService> => (await ready()).ai;
export const workspaceOutbox = async (): Promise<Outbox> => (await ready()).outbox;

/** The signed-in, verified user's id, or a redirect to /sign-in. Never taken from client input. */
export async function requireUserId(): Promise<string> {
  const session = await getSession();
  if (!session?.user?.id || !session.user.emailVerified) redirect('/sign-in');
  return session.user.id;
}

/** Runs a server action inside a correlation-id log context, so its audit rows and logs line up. */
export async function withRequestContext<T>(fn: () => Promise<T>): Promise<T> {
  const correlationId = getCorrelationIdFromHeaders(await headers());
  return runWithContext({ correlationId, app: 'dashboard' }, fn);
}

/** The workspace behind `/w/<slug>` for this user; 404 for non-members and unknown slugs alike. */
export const currentWorkspace = cache(async (slug: string): Promise<WorkspaceContext> => {
  const userId = await requireUserId();
  const ctx = await (await workspaces()).resolveBySlug(userId, slug);
  if (!ctx) notFound();
  return ctx;
});

export const myWorkspaces = cache(async () => (await workspaces()).listMyWorkspaces(await requireUserId()));

export async function rememberWorkspace(slug: string) {
  (await cookies()).set(ACTIVE_WORKSPACE_COOKIE, slug, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 180,
  });
}
