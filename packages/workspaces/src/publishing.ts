/**
 * P3 S7a: publishing (FR-PUB-01, FR-PUB-02, FR-PUB-04; module 06; design approved by the Owner 2026-11-15).
 *
 * A publish turns the draft, at the revision the person saw, into an immutable SiteVersion and moves the staging or
 * live pointer to it, in one RLS transaction with its audit row:
 *   1. replay: the same publish key (a UUID the browser makes per click) returns the version it already made;
 *   2. the draft row is locked (FOR UPDATE), so two publishes of one project never interleave and the database's
 *      version number (1, 2, 3 ...) is gap-free;
 *   3. the revision must be the one the person saw, otherwise DRAFT_CONFLICT (they publish what they checked);
 *   4. preflight (preflight.ts) runs on that exact config; a blocking check refuses with PREFLIGHT_BLOCKED;
 *   5. the image URLs the config uses are snapshotted into the version (`assets`), so a published site never
 *      depends on the asset library (hiding an image later does not break a live page);
 *   6. the checksum is SHA-256 over the canonical config and assets;
 *   7. live only: an outbox row makes apps/sites forget the project's cached host answers (decision 5: immediate
 *      invalidation; CDN purge comes with the sites domain, DG-33).
 * Roles (decision 4, Q15): staging = site.publish_staging (owner, admin, editor); live = site.publish (owner,
 * admin). The S1 RLS policies enforce the same rule underneath.
 *
 * Staging links (decision 1): a row in `staging_links` plus a signed token (`/s/<token>` on the preview host). The
 * token is stateless and can be minted again from the row (same claims), so the dashboard can show the link again
 * without storing it. Revoking is final.
 *
 * P3 S7b (FR-PUB-03, plan approved by the Owner 2026-11-16): `history` (paged list), `compare` (structured diff,
 * version-diff.ts), `getVersion` (stored content for the side-by-side preview) and `rollback` (Live pointer back to
 * an earlier live version; owners/admins; expected current live version; no preflight; host-cache invalidation).
 * "Restore into the draft" is builder.restoreVersion.
 *
 * P3 S8b (FR-PUB-06, plan approved by the Owner 2026-11-18): with the workspace policy on, a live publish needs a
 * client approval of a version with exactly the same checksum (APPROVAL_REQUIRED otherwise; the trigger
 * site_versions_approval_gate repeats the rule). Rollback is exempt: it moves the pointer to an existing version.
 *
 * P3 S8c (DG-37 (j), plan approved by the Owner 2026-11-18): a live publish by an owner or admin moves an Approved
 * project to Live in the same transaction (audited as project.status_changed, reason published_live; the creator
 * is notified as for a manual change). Creating a review link moves a Draft project to In review (S8b trigger);
 * the owners and admins other than the person who made the link get the "review requested" notice. `status`
 * says whether the latest approval covers the current draft.
 *
 * Audit rows carry ids, kind, number, revision and counts only, never content.
 */
import { createHash } from 'node:crypto';
import type { TenantDatabase, TenantScope, Tx } from '@platform/db';
import { STAGING_TOKEN, mintStagingToken, normalizeHost } from '@platform/hosting';
import type { Logger } from '@platform/logger';
import type { ObjectStorage, UrlReputation } from '@platform/providers';
import { type SiteConfig, parseSiteConfig } from '@platform/schema';
import { uuidv7 } from '@platform/db';
import { z } from 'zod';
import { assetIdsIn, variantKey } from './assets';
import { WorkspaceError } from './errors';
import type { ImageWidth } from './image';
import { OUTBOX_EVENTS, type Outbox } from './outbox';
import { brandTexts, findBrandName } from './brands';
import { type BrandReviewState, type PreflightCheck, type PublishKind, runPreflight } from './preflight';
import { notify } from './notifications';
import { createScopedRunner, parse, requireId, writeAudit } from './scoped';
import { type VersionDiff, diffConfigs } from './version-diff';

export const PUBLISH_LIMITS = {
  noteMax: 500,
  /** Approved decision 1. */
  stagingLinkDays: 14,
  /** Active staging links per project; older ones can be turned off. */
  activeStagingLinks: 10,
  /** Versions listed by `status`; the history page lists all. */
  recentVersions: 5,
  /** P3 S7b: versions per history page. */
  historyPage: 20,
} as const;

/** Where staging links point. Same secret as preview links (domain-separated in the token), same host. */
export interface StagingLinkSettings {
  host: string;
  secret: string;
  previousSecret?: string;
}

export interface PublishingServiceDeps {
  db: TenantDatabase;
  outbox: Outbox;
  logger?: Logger;
  /** The asset storage, for the image URLs a version snapshots; null when uploads are off (no images to snapshot). */
  storage?: () => ObjectStorage | null;
  /** null: staging links are not configured in this environment (no preview host or secret). */
  staging?: StagingLinkSettings | null;
  /** P3 S10b (FR-ABU-02): link reputation for Live publishing; null while it is off (no Web Risk key). */
  urlReputation?: () => UrlReputation | null;
  now?: () => Date;
}

/** P3 S10b: the links of a site that leave it (http and https), for the reputation check. */
export function externalLinks(config: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      if (/^https?:\/\//i.test(value) && value.length <= 2048) found.add(value);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(config);
  return [...found];
}

export type VersionAssets = Record<string, Partial<Record<ImageWidth, string>>>;

export interface VersionSummary {
  id: string;
  kind: PublishKind;
  number: number | null;
  note: string | null;
  sourceRevision: number;
  publishedAt: Date;
  publishedBy: string | null;
  publishedByName: string | null;
}

export interface StagingLinkView {
  id: string;
  url: string;
  createdAt: Date;
  expiresAt: Date;
  createdByName: string | null;
}

/** P3 S8b (FR-PUB-06): what the publishing panel shows about client approval. */
export interface ApprovalState {
  /** The workspace policy "require client approval before Live" is on. */
  required: boolean;
  /** The project's most recent client approval, if any. */
  latest: { number: number | null; approverName: string; approvedAt: Date } | null;
  /**
   * P3 S8c: the current staging version has exactly the content the draft would publish now, so an approval of
   * it covers the draft. Null when nothing is on staging.
   */
  stagingCoversDraft: boolean | null;
  /** With the policy on: a client approved exactly the content the draft would publish now. Null when off. */
  draftApproved: boolean | null;
  /**
   * P3 S9a (DG-39 (c)): a client approved exactly the content now on Live (the same checksum rule as the gate), so
   * the panel can say so instead of leaving an older approval to read as if it covered Live. Null when nothing is
   * live.
   */
  liveApproved: boolean | null;
}

export interface PublishingStatus {
  draftRevision: number;
  staging: VersionSummary | null;
  live: VersionSummary | null;
  /** The project's site addresses (the live site shows there once the sites domain exists, DG-11/DG-33). */
  hosts: string[];
  stagingLinks: StagingLinkView[];
  stagingLinksConfigured: boolean;
  recent: VersionSummary[];
  approval: ApprovalState;
}

export interface PublishResult {
  versionId: string;
  number: number | null;
  kind: PublishKind;
  /** True when this publish key had already published: nothing new was written. */
  replayed: boolean;
  warnings: number;
}

export interface HistoryVersion extends VersionSummary {
  /** This version is what Live or Staging shows now. */
  current: PublishKind | null;
}

export interface VersionHistory {
  versions: HistoryVersion[];
  /** Pass as `after` for the next (older) page; null on the last page. */
  next: string | null;
  liveVersionId: string | null;
  stagingVersionId: string | null;
}

export interface StoredVersion extends VersionSummary {
  projectId: string;
  config: SiteConfig;
  assets: VersionAssets;
}

export interface VersionComparison {
  from: VersionSummary;
  to: VersionSummary;
  diff: VersionDiff;
}

export interface RollbackResult {
  versionId: string;
  number: number | null;
  /** Live already showed this version: nothing was changed. */
  replayed: boolean;
}

const kindSchema = z.enum(['staging', 'live']);
const historyKindSchema = z.enum(['all', 'staging', 'live']);
const revisionSchema = z.number().int().min(1).max(2_147_483_646);
const keySchema = z.uuid();
const noteSchema = z
  .string()
  .trim()
  .max(PUBLISH_LIMITS.noteMax, `Keep the note under ${PUBLISH_LIMITS.noteMax} characters.`)
  .optional();

/** Key-order-independent JSON for the checksum: the same content always has the same checksum. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function versionChecksum(config: unknown, assets: unknown): string {
  return createHash('sha256').update(canonicalJson({ config, assets })).digest('hex');
}

/** The staging link URL for a row; the same row always gives the same URL. */
export function stagingLinkUrl(
  settings: StagingLinkSettings,
  row: { id: string; createdAt: Date; expiresAt: Date },
): string {
  const token = mintStagingToken(settings.secret, {
    linkId: row.id,
    expiresAt: row.expiresAt,
    now: row.createdAt,
  });
  const local = settings.host.endsWith('localhost');
  return `${local ? 'http' : 'https'}://${settings.host}${local ? ':3001' : ''}/s/${token}`;
}

/** The staging link settings of this environment (PREVIEW_HOST + PREVIEW_TOKEN_SECRET), or null. */
export function stagingSettingsFromEnv(env: Record<string, string | undefined>): StagingLinkSettings | null {
  const host = normalizeHost(env.PREVIEW_HOST);
  const secret = env.PREVIEW_TOKEN_SECRET;
  if (!host || !secret || secret.length < STAGING_TOKEN.minSecretLength) return null;
  const previous = env.PREVIEW_TOKEN_SECRET_PREVIOUS;
  return {
    host,
    secret,
    ...(previous && previous.length >= STAGING_TOKEN.minSecretLength ? { previousSecret: previous } : {}),
  };
}

export function createPublishingService(deps: PublishingServiceDeps) {
  const { command, query } = createScopedRunner(deps.db, deps.logger);
  const now = deps.now ?? (() => new Date());

  async function findProject(tx: Tx, projectId: unknown) {
    const id = requireId(projectId);
    const project = await tx.project.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, status: true, templateId: true, createdBy: true, category: true },
    });
    if (!project) throw new WorkspaceError('NOT_FOUND');
    return project;
  }

  /** P3 S10b: the project's platform addresses, for the brand-name check. */
  async function addressesOf(tx: Tx, projectId: string): Promise<string[]> {
    const rows = await tx.domain.findMany({
      where: { projectId, deletedAt: null },
      select: { hostname: true },
    });
    return rows.map((r) => r.hostname);
  }

  /** P3 S10c: where the platform's brand-name review of this project stands. */
  async function brandReviewOf(tx: Tx, projectId: string): Promise<BrandReviewState> {
    const rows = await tx.$queryRaw<{ state: string }[]>`
      SELECT app.brand_review_state(${projectId}::uuid) AS state`;
    const state = rows[0]?.state;
    return state === 'pending' || state === 'cleared' || state === 'held' ? state : 'none';
  }

  /** P3 S10b/S10c: what the platform's report says about a held brand name (for the admin queue). */
  function brandReportDetails(config: unknown, hostnames: string[]): string | null {
    const parsed = parseSiteConfig(config);
    if (!parsed.ok) return null;
    const brand = findBrandName(brandTexts(parsed.config.business.name, hostnames));
    if (!brand) return null;
    return `Brand-name check: the business name or web address uses "${brand.toUpperCase()}". Business name: ${
      parsed.config.business.name
    }. Addresses: ${hostnames.join(', ') || 'none'}.`.slice(0, 2000);
  }

  /** P3 S10b: files the platform's own report about a project (once while one is open), in its own transaction. */
  async function fileSystemReport(
    actorUserId: string,
    workspaceId: unknown,
    projectId: string,
    category: 'phishing' | 'malware',
    details: string,
  ): Promise<void> {
    await query(
      actorUserId,
      workspaceId,
      'site.publish',
      (tx) =>
        tx.$queryRaw`SELECT app.file_system_abuse_report(${projectId}::uuid, ${category}::app.abuse_category, ${details})`,
    );
  }

  /** The template's own config, to recognise its demo contact details; null when it is gone from the catalogue. */
  async function templateConfig(tx: Tx, templateId: string | null): Promise<unknown> {
    if (!templateId) return null;
    const rows = await tx.$queryRaw<{ config: unknown }[]>`
      SELECT config FROM app.catalog_template_for_draft(${templateId}::uuid)`;
    return rows[0]?.config ?? null;
  }

  async function snapshotAssets(tx: Tx, config: SiteConfig): Promise<VersionAssets> {
    const ids = [...assetIdsIn(config)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 500);
    const storage = deps.storage?.() ?? null;
    const out: VersionAssets = {};
    if (!storage || ids.length === 0) return out;
    const rows = await tx.asset.findMany({
      where: { id: { in: ids }, status: 'ready' },
      select: { id: true, workspaceId: true, storageToken: true, variantWidths: true },
    });
    for (const r of rows) {
      const urls: Partial<Record<ImageWidth, string>> = {};
      for (const w of r.variantWidths as ImageWidth[]) {
        urls[w] = storage.publicUrl(variantKey(r.workspaceId, r.id, r.storageToken, w));
      }
      out[r.id] = urls;
    }
    return out;
  }

  /** P3 S8b: the workspace policy (FR-PUB-06). The trigger site_versions_approval_gate enforces it as well. */
  async function approvalRequired(tx: Tx, scope: TenantScope): Promise<boolean> {
    const w = await tx.workspace.findUnique({
      where: { id: scope.workspaceId },
      select: { requireClientApproval: true },
    });
    return w?.requireClientApproval ?? false;
  }

  /** Whether a client approved a version of this project with exactly this content (any link, revoked or not). */
  async function contentApproved(tx: Tx, projectId: string, checksum: string): Promise<boolean> {
    const found = await tx.reviewApproval.findFirst({
      where: { projectId, siteVersion: { checksum } },
      select: { id: true },
    });
    return found !== null;
  }

  async function names(tx: Tx, ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))];
    if (unique.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ user_id: string; name: string | null }[]>`
      SELECT user_id, name FROM app.workspace_members() WHERE user_id = ANY(${unique}::uuid[])`;
    return new Map(rows.filter((r) => r.name).map((r) => [r.user_id, r.name as string]));
  }

  const versionSelect = {
    id: true,
    kind: true,
    number: true,
    note: true,
    sourceDraftRevision: true,
    createdAt: true,
    createdBy: true,
  } as const;

  type VersionRow = {
    id: string;
    kind: PublishKind;
    number: number | null;
    note: string | null;
    sourceDraftRevision: number;
    createdAt: Date;
    createdBy: string | null;
  };

  const summary = (row: VersionRow, who: Map<string, string>): VersionSummary => ({
    id: row.id,
    kind: row.kind,
    number: row.number,
    note: row.note,
    sourceRevision: row.sourceDraftRevision,
    publishedAt: row.createdAt,
    publishedBy: row.createdBy,
    publishedByName: row.createdBy ? (who.get(row.createdBy) ?? null) : null,
  });

  /**
   * P3 S8c: a live publish completes FR-PRJ-02's Approved -> Live. Only owners and admins may make that move
   * (projects_guard), and only with an active platform subdomain; otherwise the status is left as it is. Returns
   * the outbox ids of the creator's notice.
   */
  async function goLive(
    tx: Tx,
    scope: TenantScope,
    project: { id: string; status: string; createdBy: string | null },
  ): Promise<string[]> {
    if (project.status !== 'approved' || (scope.role !== 'owner' && scope.role !== 'admin')) return [];
    const subdomain = await tx.domain.count({
      where: { projectId: project.id, type: 'subdomain', status: 'active', deletedAt: null },
    });
    if (subdomain === 0) return [];
    const { count } = await tx.project.updateMany({
      where: { id: project.id, status: 'approved' },
      data: { status: 'live' },
    });
    if (count === 0) return [];
    await writeAudit(tx, scope, 'project.status_changed', {
      targetType: 'project',
      targetId: project.id,
      projectId: project.id,
      metadata: { from: 'approved', to: 'live', reason: 'published_live' },
    });
    return notify(tx, scope, {
      category: 'project.status',
      type: 'project.status_changed',
      recipients: project.createdBy ? [project.createdBy] : [],
      payload: { projectId: project.id, from: 'approved', to: 'live' },
    });
  }

  async function hostsChanged(tx: Tx, scope: TenantScope, projectId: string): Promise<string> {
    const id = uuidv7();
    await tx.outboxEvent.createMany({
      data: [
        {
          id,
          workspaceId: scope.workspaceId,
          event: OUTBOX_EVENTS.siteHostsChanged,
          payload: { workspaceId: scope.workspaceId, projectId },
        },
      ],
    });
    return id;
  }

  return {
    /** What publishing this kind would report now. Any member may look; nothing is written. */
    async preflight(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown; kind: unknown },
    ): Promise<{ revision: number; ok: boolean; checks: PreflightCheck[]; brandReview: BrandReviewState }> {
      const kind = parse(kindSchema, input.kind, 'kind');
      return query(actorUserId, input.workspaceId, 'projects.view', async (tx) => {
        const project = await findProject(tx, input.projectId);
        const draft = await tx.siteDraft.findFirst({
          where: { projectId: project.id },
          select: { revision: true, config: true },
        });
        if (!draft) throw new WorkspaceError('NO_DRAFT');
        const brandReview = await brandReviewOf(tx, project.id);
        const result = runPreflight({
          config: draft.config,
          kind,
          template: await templateConfig(tx, project.templateId),
          projectCategory: project.category,
          hostnames: await addressesOf(tx, project.id),
          brandReview,
        });
        return { revision: draft.revision, brandReview, ...result };
      });
    },

    /**
     * P3 S10c (FR-ABU-02): asks the platform team to review a brand name that holds Live publishing. Owners and
     * admins (`site.publish`). The server runs the brand check itself: a site it does not hold is NO_REVIEW_NEEDED,
     * a name the platform team held is BRAND_REVIEW_CLOSED. Files one system report (a repeat while it is open
     * changes nothing and is not audited again).
     */
    async requestBrandReview(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown },
    ): Promise<{ brandReview: 'pending'; requested: boolean }> {
      return command<{ brandReview: 'pending'; requested: boolean }>(
        actorUserId,
        input.workspaceId,
        { action: 'site.brand_review_requested', capability: 'site.publish' },
        async (tx) => {
          const project = await findProject(tx, input.projectId);
          if (project.status === 'archived') throw new WorkspaceError('ARCHIVED');
          const draft = await tx.siteDraft.findFirst({
            where: { projectId: project.id },
            select: { config: true },
          });
          if (!draft) throw new WorkspaceError('NO_DRAFT');
          const state = await brandReviewOf(tx, project.id);
          if (state === 'held') throw new WorkspaceError('BRAND_REVIEW_CLOSED');
          const details =
            state === 'cleared' ? null : brandReportDetails(draft.config, await addressesOf(tx, project.id));
          if (!details) throw new WorkspaceError('NO_REVIEW_NEEDED');
          const filed = await tx.$queryRaw<{ filed: boolean }[]>`
            SELECT app.file_system_abuse_report(${project.id}::uuid, 'phishing'::app.abuse_category, ${details}) AS filed`;
          const requested = filed[0]?.filed === true;
          return {
            result: { brandReview: 'pending', requested },
            audit: requested
              ? {
                  targetType: 'project',
                  targetId: project.id,
                  projectId: project.id,
                  metadata: { check: 'brand-name' },
                }
              : null,
          };
        },
      );
    },

    /** FR-PUB-01/02: publish the draft at `expectedRevision` to staging or live. */
    async publish(
      actorUserId: string,
      input: {
        workspaceId: unknown;
        projectId: unknown;
        kind: unknown;
        expectedRevision: unknown;
        publishKey: unknown;
        note?: unknown;
      },
    ): Promise<PublishResult> {
      const kind = parse(kindSchema, input.kind, 'kind');
      const expectedRevision = parse(revisionSchema, input.expectedRevision, 'expectedRevision');
      const publishKey = parse(keySchema, input.publishKey, 'publishKey');
      const note = parse(noteSchema, input.note ?? undefined, 'note') || null;

      // P3 S10b (FR-ABU-02): the links of a site going Live are checked against Google Web Risk when it is on. An
      // outage at Google never blocks publishing: unchecked links are logged.
      const reputation = kind === 'live' ? (deps.urlReputation?.() ?? null) : null;
      if (reputation) {
        const target = await query(actorUserId, input.workspaceId, 'site.publish', async (tx) => {
          const project = await findProject(tx, input.projectId);
          // A retry of a publish that already happened is answered by the replay below, not checked again.
          const replayed = await tx.siteVersion.findFirst({
            where: { projectId: project.id, publishKey },
            select: { id: true },
          });
          if (replayed) return { projectId: project.id, links: [] as string[] };
          const draft = await tx.siteDraft.findFirst({
            where: { projectId: project.id },
            select: { revision: true, config: true },
          });
          if (!draft) throw new WorkspaceError('NO_DRAFT');
          if (draft.revision !== expectedRevision) throw new WorkspaceError('DRAFT_CONFLICT');
          return { projectId: project.id, links: externalLinks(draft.config) };
        });
        if (target.links.length) {
          const verdict = await reputation.check(target.links);
          if (verdict.unchecked.length) {
            deps.logger?.warn('publishing.url_reputation.unchecked', { count: verdict.unchecked.length });
          }
          if (verdict.flagged.length) {
            const phishing = verdict.flagged.some((f) => f.threats.includes('SOCIAL_ENGINEERING'));
            await fileSystemReport(
              actorUserId,
              input.workspaceId,
              target.projectId,
              phishing ? 'phishing' : 'malware',
              `Live publishing was held: Google Web Risk lists ${verdict.flagged.length} of the site's links (${verdict.flagged
                .slice(0, 5)
                .map((f) => `${f.url} [${f.threats.join(', ')}]`)
                .join('; ')}).`.slice(0, 2000),
            );
            throw new WorkspaceError('PREFLIGHT_BLOCKED', {
              'check.0': `Links: ${verdict.flagged.length === 1 ? 'a link on this site is' : `${verdict.flagged.length} links on this site are`} listed as unsafe by Google (${verdict.flagged
                .slice(0, 3)
                .map((f) => f.url)
                .join(
                  ', ',
                )}). Remove or replace ${verdict.flagged.length === 1 ? 'it' : 'them'}; the platform team was told.`,
            });
          }
        }
      }

      /** Set when the brand-name check holds a Live publish: the system report is filed after the refusal. */
      let heldForBrand: { projectId: string; details: string } | null = null;
      const run = () =>
        command<PublishResult & { outboxIds: string[] }>(
          actorUserId,
          input.workspaceId,
          {
            action: kind === 'live' ? 'site.published_live' : 'site.published_staging',
            capability: kind === 'live' ? 'site.publish' : 'site.publish_staging',
          },
          async (tx, scope) => {
            const project = await findProject(tx, input.projectId);
            if (project.status === 'archived') throw new WorkspaceError('ARCHIVED');
            const replay = await tx.siteVersion.findFirst({
              where: { projectId: project.id, publishKey },
              select: { id: true, kind: true, number: true },
            });
            if (replay) {
              if (replay.kind !== kind) throw new WorkspaceError('IDEMPOTENCY_MISMATCH');
              return {
                result: {
                  versionId: replay.id,
                  number: replay.number,
                  kind,
                  replayed: true,
                  warnings: 0,
                  outboxIds: [],
                },
                audit: null,
              };
            }
            // Serialises publishes of this project (and orders them after any save in flight).
            const locked = await tx.$queryRaw<{ id: string; revision: number }[]>`
            SELECT id, revision FROM app.site_drafts
             WHERE workspace_id = ${scope.workspaceId}::uuid AND project_id = ${project.id}::uuid
             FOR UPDATE`;
            const draftRow = locked[0];
            if (!draftRow) throw new WorkspaceError('NO_DRAFT');
            if (draftRow.revision !== expectedRevision) throw new WorkspaceError('DRAFT_CONFLICT');
            const draft = await tx.siteDraft.findUniqueOrThrow({
              where: { id: draftRow.id },
              select: { config: true },
            });
            const parsed = parseSiteConfig(draft.config);
            const hostnames = await addressesOf(tx, project.id);
            const brandReview = await brandReviewOf(tx, project.id);
            const pre = runPreflight({
              config: draft.config,
              kind,
              template: await templateConfig(tx, project.templateId),
              projectCategory: project.category,
              hostnames,
              brandReview,
            });
            const brand = pre.checks.find((c) => c.rule === 'brand-name' && c.level === 'blocking');
            // Filed once (the database keeps one open report); not again after the platform team held the name.
            const details =
              brand && brandReview === 'none' ? brandReportDetails(draft.config, hostnames) : null;
            if (details && kind === 'live') heldForBrand = { projectId: project.id, details };
            if (!parsed.ok || !pre.ok) {
              const fields: Record<string, string> = {};
              pre.checks
                .filter((c) => c.level === 'blocking')
                .slice(0, 10)
                .forEach((c, i) => {
                  fields[`check.${i}`] = c.where ? `${c.where}: ${c.message}` : c.message;
                });
              throw new WorkspaceError('PREFLIGHT_BLOCKED', fields);
            }
            // P3 S10b (FR-ABU-02): a new account publishes to Live at most 3 times in its first 24 hours.
            if (kind === 'live') {
              const allowed = await tx.$queryRaw<{ ok: boolean }[]>`
              SELECT app.new_account_live_publish_allowed() AS ok`;
              if (allowed[0]?.ok !== true) throw new WorkspaceError('NEW_ACCOUNT_LIMIT');
            }
            const config = parsed.config;
            const assets = await snapshotAssets(tx, config);
            const checksum = versionChecksum(config, assets);
            // FR-PUB-06: with the policy on, Live takes only content a client approved (rollback is not a publish).
            if (
              kind === 'live' &&
              (await approvalRequired(tx, scope)) &&
              !(await contentApproved(tx, project.id, checksum))
            )
              throw new WorkspaceError('APPROVAL_REQUIRED');
            const version = await tx.siteVersion.create({
              data: {
                workspaceId: scope.workspaceId,
                projectId: project.id,
                kind,
                config,
                assets,
                schemaVersion: config.schemaVersion,
                checksum,
                sourceDraftRevision: expectedRevision,
                note,
                publishKey,
              },
              select: { id: true, number: true },
            });
            await tx.sitePointer.upsert({
              where: {
                workspaceId_projectId_kind: { workspaceId: scope.workspaceId, projectId: project.id, kind },
              },
              create: {
                workspaceId: scope.workspaceId,
                projectId: project.id,
                kind,
                siteVersionId: version.id,
              },
              update: { siteVersionId: version.id },
              select: { id: true },
            });
            const outboxIds = kind === 'live' ? [await hostsChanged(tx, scope, project.id)] : [];
            if (kind === 'live') outboxIds.push(...(await goLive(tx, scope, project)));
            const warnings = pre.checks.filter((c) => c.level === 'warning').length;
            return {
              result: {
                versionId: version.id,
                number: version.number,
                kind,
                replayed: false,
                warnings,
                outboxIds,
              },
              audit: {
                targetType: 'site_version',
                targetId: version.id,
                projectId: project.id,
                metadata: {
                  kind,
                  number: version.number,
                  draft_revision: expectedRevision,
                  warnings,
                  images: Object.keys(assets).length,
                  has_note: note !== null,
                },
              },
            };
          },
        );
      let outcome: Awaited<ReturnType<typeof run>>;
      try {
        outcome = await run();
      } catch (error) {
        // P3 S10b: a Live publish held by the brand-name check files the platform's report (its own transaction,
        // since the refused publish rolled back); a failure to file is logged, the refusal still stands.
        const held = heldForBrand as { projectId: string; details: string } | null;
        if (held && error instanceof WorkspaceError && error.code === 'PREFLIGHT_BLOCKED') {
          await fileSystemReport(
            actorUserId,
            input.workspaceId,
            held.projectId,
            'phishing',
            held.details,
          ).catch((fileError: unknown) => deps.logger?.error('publishing.brand_report_failed', fileError));
        }
        throw error;
      }
      if (outcome.outboxIds.length)
        await deps.outbox.dispatch(requireId(input.workspaceId), outcome.outboxIds);
      const { outboxIds: _ignored, ...result } = outcome;
      return result;
    },

    /** The publishing panel: current staging and live versions, addresses, staging links, the latest versions. */
    async status(actorUserId: string, workspaceId: unknown, projectId: unknown): Promise<PublishingStatus> {
      return query(actorUserId, workspaceId, 'projects.view', async (tx, scope) => {
        const project = await findProject(tx, projectId);
        const draft = await tx.siteDraft.findFirst({
          where: { projectId: project.id },
          select: { revision: true, config: true },
        });
        if (!draft) throw new WorkspaceError('NO_DRAFT');
        const pointers = await tx.sitePointer.findMany({
          where: { projectId: project.id },
          select: { kind: true, siteVersion: { select: versionSelect } },
        });
        const recent = (await tx.siteVersion.findMany({
          where: { projectId: project.id },
          orderBy: { createdAt: 'desc' },
          take: PUBLISH_LIMITS.recentVersions,
          select: versionSelect,
        })) as VersionRow[];
        const domains = await tx.domain.findMany({
          where: { projectId: project.id, deletedAt: null, status: 'active' },
          select: { hostname: true },
          orderBy: { createdAt: 'asc' },
        });
        const links = deps.staging
          ? await tx.stagingLink.findMany({
              where: { projectId: project.id, revokedAt: null, expiresAt: { gt: now() } },
              orderBy: { createdAt: 'desc' },
              take: PUBLISH_LIMITS.activeStagingLinks,
              select: { id: true, createdAt: true, expiresAt: true, createdBy: true },
            })
          : [];
        const pointed = pointers.map((p) => p.siteVersion as VersionRow);
        const who = await names(tx, [
          ...pointed.map((v) => v.createdBy),
          ...recent.map((v) => v.createdBy),
          ...links.map((l) => l.createdBy),
        ]);
        const of = (kind: PublishKind) => {
          const v = pointers.find((p) => p.kind === kind)?.siteVersion as VersionRow | undefined;
          return v ? summary(v, who) : null;
        };
        const staging = deps.staging;
        const required = await approvalRequired(tx, scope);
        const latest = await tx.reviewApproval.findFirst({
          where: { projectId: project.id },
          orderBy: { createdAt: 'desc' },
          select: { approverName: true, createdAt: true, siteVersion: { select: { number: true } } },
        });
        const stagingId = pointers.find((p) => p.kind === 'staging')?.siteVersion.id ?? null;
        const stagingVersion = stagingId
          ? await tx.siteVersion.findFirst({ where: { id: stagingId }, select: { checksum: true } })
          : null;
        const liveId = pointers.find((p) => p.kind === 'live')?.siteVersion.id ?? null;
        const liveVersion = liveId
          ? await tx.siteVersion.findFirst({ where: { id: liveId }, select: { checksum: true } })
          : null;
        const liveApproved = liveVersion ? await contentApproved(tx, project.id, liveVersion.checksum) : null;
        // The checksum the next publish would get: the same canonical config and image snapshot as publish.
        let draftChecksum: string | null = null;
        if (required || stagingVersion) {
          const parsed = parseSiteConfig(draft.config);
          draftChecksum = parsed.ok
            ? versionChecksum(parsed.config, await snapshotAssets(tx, parsed.config))
            : null;
        }
        const draftApproved = required
          ? draftChecksum !== null && (await contentApproved(tx, project.id, draftChecksum))
          : null;
        return {
          draftRevision: draft.revision,
          staging: of('staging'),
          live: of('live'),
          hosts: domains.map((d) => d.hostname),
          stagingLinks: staging
            ? links.map((l) => ({
                id: l.id,
                url: stagingLinkUrl(staging, l),
                createdAt: l.createdAt,
                expiresAt: l.expiresAt,
                createdByName: l.createdBy ? (who.get(l.createdBy) ?? null) : null,
              }))
            : [],
          stagingLinksConfigured: staging !== null && staging !== undefined,
          recent: recent.map((v) => summary(v, who)),
          approval: {
            required,
            latest: latest
              ? {
                  number: latest.siteVersion.number,
                  approverName: latest.approverName,
                  approvedAt: latest.createdAt,
                }
              : null,
            draftApproved,
            liveApproved,
            stagingCoversDraft: stagingVersion
              ? draftChecksum !== null && stagingVersion.checksum === draftChecksum
              : null,
          },
        };
      });
    },

    /**
     * P3 S7b (FR-PUB-03): the project's versions, newest first, `PUBLISH_LIMITS.historyPage` at a time. `after` is
     * the id of the last version of the previous page. Any member may read.
     */
    async history(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown; kind?: unknown; after?: unknown },
    ): Promise<VersionHistory> {
      const kind = parse(historyKindSchema, input.kind ?? 'all', 'kind');
      const after = input.after === undefined || input.after === null ? null : requireId(input.after);
      return query(actorUserId, input.workspaceId, 'projects.view', async (tx) => {
        const project = await findProject(tx, input.projectId);
        const pointers = await tx.sitePointer.findMany({
          where: { projectId: project.id },
          select: { kind: true, siteVersionId: true },
        });
        const where = { projectId: project.id, ...(kind === 'all' ? {} : { kind }) };
        if (after) {
          const cursor = await tx.siteVersion.findFirst({
            where: { ...where, id: after },
            select: { id: true },
          });
          if (!cursor) throw new WorkspaceError('NOT_FOUND');
        }
        const rows = (await tx.siteVersion.findMany({
          where,
          // Ids are UUID v7 (time ordered): the tie-breaker keeps pages stable for versions of the same instant.
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: PUBLISH_LIMITS.historyPage + 1,
          ...(after ? { cursor: { id: after }, skip: 1 } : {}),
          select: versionSelect,
        })) as VersionRow[];
        const page = rows.slice(0, PUBLISH_LIMITS.historyPage);
        const who = await names(
          tx,
          page.map((v) => v.createdBy),
        );
        const liveId = pointers.find((p) => p.kind === 'live')?.siteVersionId ?? null;
        const stagingId = pointers.find((p) => p.kind === 'staging')?.siteVersionId ?? null;
        return {
          versions: page.map((v) => ({
            ...summary(v, who),
            current: v.id === liveId ? 'live' : v.id === stagingId ? 'staging' : null,
          })),
          next: rows.length > PUBLISH_LIMITS.historyPage ? (page[page.length - 1]?.id ?? null) : null,
          liveVersionId: liveId,
          stagingVersionId: stagingId,
        };
      });
    },

    /**
     * One stored version with its content, for the side-by-side preview. The version id alone selects it; RLS keeps
     * it inside the caller's workspace and a deleted project's versions are not shown.
     */
    async getVersion(actorUserId: string, workspaceId: unknown, versionId: unknown): Promise<StoredVersion> {
      const id = requireId(versionId);
      return query(actorUserId, workspaceId, 'projects.view', async (tx) => {
        const row = await tx.siteVersion.findFirst({
          where: { id, project: { deletedAt: null } },
          select: { ...versionSelect, projectId: true, config: true, assets: true },
        });
        if (!row) throw new WorkspaceError('NOT_FOUND');
        const parsed = parseSiteConfig(row.config);
        if (!parsed.ok) throw new WorkspaceError('VERSION_UNREADABLE');
        const who = await names(tx, [row.createdBy]);
        return {
          ...summary(row as VersionRow, who),
          projectId: row.projectId,
          config: parsed.config,
          assets: (row.assets ?? {}) as VersionAssets,
        };
      });
    },

    /** FR-PUB-03 JSON diff: what changed from version `from` to version `to` of one project. */
    async compare(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown; from: unknown; to: unknown },
    ): Promise<VersionComparison> {
      const fromId = requireId(input.from);
      const toId = requireId(input.to);
      return query(actorUserId, input.workspaceId, 'projects.view', async (tx) => {
        const project = await findProject(tx, input.projectId);
        const rows = await tx.siteVersion.findMany({
          where: { projectId: project.id, id: { in: [fromId, toId] } },
          select: { ...versionSelect, config: true },
        });
        const from = rows.find((r) => r.id === fromId);
        const to = rows.find((r) => r.id === toId);
        if (!from || !to) throw new WorkspaceError('NOT_FOUND');
        const a = parseSiteConfig(from.config);
        const b = parseSiteConfig(to.config);
        if (!a.ok || !b.ok) throw new WorkspaceError('VERSION_UNREADABLE');
        const who = await names(tx, [from.createdBy, to.createdBy]);
        return {
          from: summary(from as VersionRow, who),
          to: summary(to as VersionRow, who),
          diff: diffConfigs(a.config, b.config),
        };
      });
    },

    /**
     * FR-PUB-03 one-click rollback: point Live at an earlier live version. Owners and admins only (site.publish).
     * `expectedLiveVersionId` is the live version the person saw: if Live moved since, LIVE_CHANGED. A retry after
     * success finds Live already on the target and changes nothing (no second audit row). No preflight: the version
     * passed it when it was published, and rollback is the way out of an emergency; it must still be a valid
     * SiteConfig today. Cache invalidation as for a live publish.
     */
    async rollback(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown; versionId: unknown; expectedLiveVersionId: unknown },
    ): Promise<RollbackResult> {
      const versionId = requireId(input.versionId);
      const expected = requireId(input.expectedLiveVersionId);
      const outcome = await command<RollbackResult & { outboxIds: string[] }>(
        actorUserId,
        input.workspaceId,
        { action: 'site.rolled_back', capability: 'site.publish' },
        async (tx, scope) => {
          const project = await findProject(tx, input.projectId);
          if (project.status === 'archived') throw new WorkspaceError('ARCHIVED');
          const target = await tx.siteVersion.findFirst({
            where: { id: versionId, projectId: project.id },
            select: { id: true, kind: true, number: true, config: true },
          });
          if (!target) throw new WorkspaceError('NOT_FOUND');
          if (target.kind !== 'live') throw new WorkspaceError('ROLLBACK_TARGET');
          // Serialises against another rollback or a live publish of this project.
          const [pointer] = await tx.$queryRaw<{ id: string; site_version_id: string }[]>`
            SELECT id, site_version_id FROM app.site_pointers
             WHERE workspace_id = ${scope.workspaceId}::uuid AND project_id = ${project.id}::uuid AND kind = 'live'
             FOR UPDATE`;
          if (!pointer) throw new WorkspaceError('NOT_PUBLISHED');
          if (pointer.site_version_id === target.id) {
            return {
              result: { versionId: target.id, number: target.number, replayed: true, outboxIds: [] },
              audit: null,
            };
          }
          if (pointer.site_version_id !== expected) throw new WorkspaceError('LIVE_CHANGED');
          if (!parseSiteConfig(target.config).ok) throw new WorkspaceError('VERSION_UNREADABLE');
          const previous = await tx.siteVersion.findUnique({
            where: { id: pointer.site_version_id },
            select: { number: true },
          });
          await tx.sitePointer.update({
            where: { id: pointer.id },
            data: { siteVersionId: target.id },
            select: { id: true },
          });
          const outboxIds = [await hostsChanged(tx, scope, project.id)];
          return {
            result: { versionId: target.id, number: target.number, replayed: false, outboxIds },
            audit: {
              targetType: 'site_version',
              targetId: target.id,
              projectId: project.id,
              metadata: {
                from_version: pointer.site_version_id,
                from_number: previous?.number ?? null,
                to_number: target.number,
              },
            },
          };
        },
      );
      if (outcome.outboxIds.length)
        await deps.outbox.dispatch(requireId(input.workspaceId), outcome.outboxIds);
      const { outboxIds: _ignored, ...result } = outcome;
      return result;
    },

    /** Decision 1: a 14-day link to the project's current staging version. Needs something on staging. */
    async createStagingLink(
      actorUserId: string,
      input: { workspaceId: unknown; projectId: unknown },
    ): Promise<StagingLinkView> {
      const settings = deps.staging;
      if (!settings) throw new WorkspaceError('STAGING_LINKS_NOT_CONFIGURED');
      const outcome = await command<StagingLinkView & { outboxIds: string[] }>(
        actorUserId,
        input.workspaceId,
        { action: 'staging_link.created', capability: 'site.publish_staging' },
        async (tx, scope) => {
          const project = await findProject(tx, input.projectId);
          if (project.status === 'archived') throw new WorkspaceError('ARCHIVED');
          const pointer = await tx.sitePointer.findFirst({
            where: { projectId: project.id, kind: 'staging' },
            select: { id: true },
          });
          if (!pointer) throw new WorkspaceError('NOT_PUBLISHED');
          const at = now();
          const active = await tx.stagingLink.count({
            where: { projectId: project.id, revokedAt: null, expiresAt: { gt: at } },
          });
          if (active >= PUBLISH_LIMITS.activeStagingLinks) throw new WorkspaceError('RATE_LIMITED');
          // Whole seconds: the token carries epoch seconds and must name the row's exact times.
          const createdAt = new Date(Math.floor(at.getTime() / 1000) * 1000);
          const expiresAt = new Date(createdAt.getTime() + PUBLISH_LIMITS.stagingLinkDays * 86_400_000);
          const row = await tx.stagingLink.create({
            data: { workspaceId: scope.workspaceId, projectId: project.id, createdAt, expiresAt },
            select: { id: true, createdAt: true, expiresAt: true },
          });
          // The S8b trigger moved a Draft project to In review: the approvers hear of it as for a manual request.
          let outboxIds: string[] = [];
          if (project.status === 'draft') {
            const after = await tx.project.findFirst({ where: { id: project.id }, select: { status: true } });
            if (after?.status === 'in_review') {
              const approvers = await tx.membership.findMany({
                where: { workspaceId: scope.workspaceId, role: { in: ['owner', 'admin'] } },
                select: { userId: true },
              });
              outboxIds = await notify(tx, scope, {
                category: 'project.review',
                type: 'project.review_requested',
                recipients: approvers.map((m) => m.userId),
                payload: { projectId: project.id, from: 'draft', to: 'in_review' },
              });
            }
          }
          return {
            result: { ...row, url: stagingLinkUrl(settings, row), createdByName: null, outboxIds },
            audit: {
              targetType: 'staging_link',
              targetId: row.id,
              projectId: project.id,
              metadata: { days: PUBLISH_LIMITS.stagingLinkDays },
            },
          };
        },
      );
      if (outcome.outboxIds.length)
        await deps.outbox.dispatch(requireId(input.workspaceId), outcome.outboxIds);
      const { outboxIds: _ignored, ...view } = outcome;
      return view;
    },

    /** Turns a staging link off for good. Allowed in a suspended workspace (protective). */
    async revokeStagingLink(
      actorUserId: string,
      input: { workspaceId: unknown; linkId: unknown },
    ): Promise<{ revoked: boolean }> {
      const linkId = requireId(input.linkId);
      return command<{ revoked: boolean }>(
        actorUserId,
        input.workspaceId,
        { action: 'staging_link.revoked', capability: 'site.publish_staging', requireWritable: false },
        async (tx, scope) => {
          const link = await tx.stagingLink.findFirst({
            where: { id: linkId },
            select: { id: true, projectId: true, revokedAt: true },
          });
          if (!link) throw new WorkspaceError('NOT_FOUND');
          if (link.revokedAt) return { result: { revoked: false }, audit: null };
          await tx.stagingLink.update({
            where: { id: link.id },
            data: { revokedAt: now(), revokedBy: scope.actorUserId },
            select: { id: true },
          });
          return {
            result: { revoked: true },
            audit: { targetType: 'staging_link', targetId: link.id, projectId: link.projectId },
          };
        },
      );
    },
  };
}

export type PublishingService = ReturnType<typeof createPublishingService>;
