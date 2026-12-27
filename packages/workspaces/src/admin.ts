/**
 * Admin console v0 (P1 S8; FR-ADM-01 basic, FR-ADM-02 workspace, SEC-17). Platform staff list and search
 * workspaces and users, read the platform audit trail, and suspend or unsuspend a workspace with a reason.
 *
 * Authorization lives in the database: every call goes through an app_admin definer function that re-checks the
 * platform-admin grant, TOTP enrolment, the live session and a fresh TOTP step-up (`@platform/db/admin`). This
 * service validates input, turns database refusals into typed errors and dispatches the suspension's host-cache
 * invalidations after commit. The principal (user id + session id) always comes from the server-side session.
 */
import {
  type AdminAbuseStatus,
  type AdminDatabase,
  type AdminPrincipal,
  type AdminWorkspaceStatus,
} from '@platform/db/admin';
import { isUuid } from '@platform/db';
import { type Logger, getLogContext } from '@platform/logger';
import { capUse, monthStart, pickAiMonth, summarizeAiCost } from './ai-usage';
import { WorkspaceError, errorCodes } from './errors';
import type { Outbox } from './outbox';

export type { AdminPrincipal } from '@platform/db/admin';

export const ADMIN_PAGE_SIZE = 50;
/** P3 S10a (FR-ABU-01): a report older than this without a decision is past its review target. */
export const ABUSE_REPORT_SLA_HOURS = 24;
export const ADMIN_REASON = { min: 3, max: 500 } as const;
/** P4 S2: limits of the AI controls; the database checks the same values. */
export const AI_MAX_CAP_USD = 1_000;
export const AI_MAX_TOPUP = 1_000;
/** P4 S7: workspaces on one page of the AI cost list. */
export const AI_USAGE_PAGE_SIZE = 25;
const TOTP_CODE = /^\d{6}$/;
const ACTION_FILTER = /^[a-z][a-z0-9_.]{0,99}$/;

/** Checks a TOTP code for the signed-in admin (the dashboard passes Better Auth's verifier). */
export type TotpVerifier = (code: string) => Promise<boolean>;

export interface AdminServiceDeps {
  db: AdminDatabase;
  /** The dashboard's outbox: dispatches the suspension's `sites.hosts.changed.v1` rows after commit. */
  outbox: Outbox;
  logger?: Logger;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

const correlationId = () => getLogContext()?.correlationId ?? null;
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const wholeNumber = (value: unknown) => (/^\d{1,6}$/.test(text(value)) ? Number(text(value)) : null);
const cursorOf = (value: unknown) => (typeof value === 'string' && isUuid(value) ? value : null);

/** Database refusals of the admin functions as typed errors; anything else is rethrown. */
function translate(error: unknown): never {
  if (error instanceof WorkspaceError) throw error;
  const codes = errorCodes(error);
  if (codes.includes('42501')) throw new WorkspaceError('FORBIDDEN');
  if (codes.includes('22023')) throw new WorkspaceError('INVALID_INPUT');
  if (codes.includes('P0002')) throw new WorkspaceError('NOT_FOUND');
  throw error;
}

async function page<T extends { id: string }>(
  limit: number,
  load: (limit: number) => Promise<T[]>,
): Promise<Page<T>> {
  const rows = await load(limit + 1).catch(translate);
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

export function createAdminService(deps: AdminServiceDeps) {
  const { db, outbox, logger } = deps;

  return {
    /** The console guard: whether this session may use the console, its step-up and any lockout. */
    state(p: AdminPrincipal) {
      return db.consoleState(p);
    },

    /**
     * The console's TOTP step-up (SEC-17). The attempt is recorded before the code is checked, so a request that
     * dies half-way still counts towards the lockout (5 per 15 minutes). A malformed code starts no attempt.
     */
    async stepUp(p: AdminPrincipal, code: unknown, verify: TotpVerifier): Promise<{ until: Date }> {
      const value = text(code).replace(/\s+/g, '');
      if (!TOTP_CODE.test(value)) {
        throw new WorkspaceError('INVALID_INPUT', { code: 'Enter the 6-digit code from your app.' });
      }
      const attemptId = await db.beginStepUp(p, correlationId()).catch(translate);
      if (!attemptId) {
        logger?.warn('admin.step_up.locked', { userId: p.userId });
        throw new WorkspaceError('MFA_LOCKED');
      }
      // A verifier error leaves the attempt pending: it counts as a failure and the error propagates.
      const verified = await verify(value);
      const until = await db.finishStepUp(p, attemptId, verified, correlationId()).catch(translate);
      logger?.info('admin.step_up', { userId: p.userId, verified });
      if (!verified || !until) throw new WorkspaceError('MFA_CODE_INVALID');
      return { until };
    },

    /** Query: empty, a workspace id, or text (slug prefix / name substring). Searches are audited. */
    async listWorkspaces(
      p: AdminPrincipal,
      filters: { query?: unknown; status?: unknown; cursor?: unknown } = {},
    ) {
      const query = text(filters.query);
      if (query.length > 100) throw new WorkspaceError('INVALID_INPUT', { query: 'At most 100 characters.' });
      const status: AdminWorkspaceStatus | null =
        filters.status === 'active' || filters.status === 'suspended' ? filters.status : null;
      return page(ADMIN_PAGE_SIZE, (limit) =>
        db.listWorkspaces(
          p,
          { query: query || null, status, before: cursorOf(filters.cursor), limit },
          correlationId(),
        ),
      );
    },

    /** One workspace (audited as a view); null for a malformed or unknown id. */
    async getWorkspace(p: AdminPrincipal, workspaceId: unknown) {
      if (typeof workspaceId !== 'string' || !isUuid(workspaceId)) return null;
      return db.getWorkspace(p, workspaceId, correlationId()).catch(translate);
    },

    /** Query: empty, a user id, or one exact e-mail address; never a fragment (data minimisation). */
    async listUsers(p: AdminPrincipal, filters: { query?: unknown; cursor?: unknown } = {}) {
      const query = text(filters.query).toLowerCase();
      const byId: boolean = isUuid(query);
      if (query && !byId && !query.includes('@')) {
        throw new WorkspaceError('INVALID_INPUT', {
          query: 'Search by user id or the exact e-mail address.',
        });
      }
      if (query.length > 254) throw new WorkspaceError('INVALID_INPUT', { query: 'Too long.' });
      return page(ADMIN_PAGE_SIZE, (limit) =>
        db.listUsers(p, { query: query || null, before: cursorOf(filters.cursor), limit }, correlationId()),
      );
    },

    /** Platform audit rows and every admin-written row; malformed filters are dropped. */
    async listAudit(
      p: AdminPrincipal,
      filters: { action?: unknown; actorId?: unknown; cursor?: unknown } = {},
    ) {
      const action = text(filters.action);
      const actorId = text(filters.actorId);
      return page(ADMIN_PAGE_SIZE, (limit) =>
        db.listAudit(p, {
          action: ACTION_FILTER.test(action) ? action : null,
          actorId: isUuid(actorId) ? actorId : null,
          before: cursorOf(filters.cursor),
          limit,
        }),
      );
    },

    /**
     * FR-ADM-02 / FR-WS-04: suspend or unsuspend with a reason. The definer function changes the status, writes
     * the audit row and one `sites.hosts.changed.v1` outbox row per project in one transaction (S7 D12); the rows
     * are dispatched here after commit, and the outbox sweep re-emits any that are lost.
     */
    async setWorkspaceStatus(
      p: AdminPrincipal,
      input: { workspaceId: unknown; status: unknown; reason: unknown },
    ): Promise<{ changed: boolean }> {
      const reason = text(input.reason);
      const fieldErrors: Record<string, string> = {};
      if (reason.length < ADMIN_REASON.min || reason.length > ADMIN_REASON.max) {
        fieldErrors.reason = `Give a reason of ${ADMIN_REASON.min} to ${ADMIN_REASON.max} characters.`;
      }
      if (input.status !== 'active' && input.status !== 'suspended') fieldErrors.status = 'Choose a status.';
      if (Object.keys(fieldErrors).length) throw new WorkspaceError('INVALID_INPUT', fieldErrors);
      if (typeof input.workspaceId !== 'string' || !isUuid(input.workspaceId))
        throw new WorkspaceError('NOT_FOUND');
      const workspaceId = input.workspaceId;
      const status = input.status as AdminWorkspaceStatus;

      const { changed, outboxIds } = await db
        .setWorkspaceStatus(p, { workspaceId, status, reason }, correlationId())
        .catch(translate);
      logger?.info('admin.workspace.status_set', {
        userId: p.userId,
        workspaceId,
        status,
        changed,
        invalidations: outboxIds.length,
      });
      await outbox.dispatch(workspaceId, outboxIds);
      return { changed };
    },

    /** P3 S10a (FR-ABU-01): the abuse report queue, newest first; status 'open' (default), a closed one, or 'all'. */
    async listAbuseReports(p: AdminPrincipal, filters: { status?: unknown; cursor?: unknown } = {}) {
      const status: AdminAbuseStatus | null =
        filters.status === 'all'
          ? null
          : filters.status === 'dismissed' || filters.status === 'actioned'
            ? filters.status
            : 'open';
      return page(ADMIN_PAGE_SIZE, (limit) =>
        db.listAbuseReports(p, { status, before: cursorOf(filters.cursor), limit }, correlationId()),
      );
    },

    /** P3 S10a: closes an open report as dismissed or actioned, with a reason (audited in the database). */
    async resolveAbuseReport(
      p: AdminPrincipal,
      input: { reportId: unknown; status: unknown; note: unknown },
    ): Promise<{ changed: boolean }> {
      const note = text(input.note);
      const fieldErrors: Record<string, string> = {};
      if (note.length < ADMIN_REASON.min || note.length > ADMIN_REASON.max) {
        fieldErrors.note = `Give a reason of ${ADMIN_REASON.min} to ${ADMIN_REASON.max} characters.`;
      }
      if (input.status !== 'dismissed' && input.status !== 'actioned')
        fieldErrors.status = 'Choose a decision.';
      if (Object.keys(fieldErrors).length) throw new WorkspaceError('INVALID_INPUT', fieldErrors);
      if (typeof input.reportId !== 'string' || !isUuid(input.reportId))
        throw new WorkspaceError('NOT_FOUND');
      const reportId = input.reportId;
      const status = input.status as 'dismissed' | 'actioned';
      const changed = await db
        .resolveAbuseReport(p, { reportId, status, note }, correlationId())
        .catch(translate);
      logger?.info('admin.abuse_report.resolved', { userId: p.userId, reportId, status, changed });
      return { changed };
    },

    /** P4 S2 (FR-AI-04): the AI switch, the monthly cap and this month's use, in USD. */
    async aiSettings(p: AdminPrincipal) {
      const s = await db.aiSettings(p).catch(translate);
      return {
        enabled: s.enabled,
        monthlyCapUsd: s.monthlyCapMicros / 1e6,
        monthlyGrantCredits: s.monthlyGrant / 1_000,
        spentUsd: s.spentMicros / 1e6,
        reservedUsd: s.reservedMicros / 1e6,
        updatedAt: s.updatedAt,
        cap: capUse(s.spentMicros / 1e6, s.monthlyCapMicros / 1e6),
      };
    },

    /**
     * P4 S7 (FR-AI-11, FR-ADM-04): a month's cost, credits, failures and models, and its workspaces with the highest cost
     * first (audited as a view). An unknown month or page falls back to the current month and the first page.
     */
    async aiUsage(p: AdminPrincipal, input: { month?: unknown; page?: unknown } = {}) {
      const month = pickAiMonth(input.month);
      const period = monthStart(month);
      const asked =
        typeof input.page === 'string' && /^[1-9]\d{0,3}$/.test(input.page) ? Number(input.page) : 1;
      const [groups, rows, jobFailures] = await Promise.all([
        db.aiUsage(p, period),
        db.listAiUsage(
          p,
          { period, offset: (asked - 1) * AI_USAGE_PAGE_SIZE, limit: AI_USAGE_PAGE_SIZE + 1 },
          correlationId(),
        ),
        db.jobFailures(p),
      ]).catch(translate);
      return {
        month,
        page: asked,
        nextPage: rows.length > AI_USAGE_PAGE_SIZE ? asked + 1 : null,
        summary: summarizeAiCost(groups),
        workspaces: rows.slice(0, AI_USAGE_PAGE_SIZE).map((w) => ({
          id: w.workspaceId,
          name: w.name,
          slug: w.slug,
          requests: w.requests,
          failed: w.failed,
          credits: w.charged / 1_000,
          costUsd: w.costMicros / 1e6,
        })),
        jobFailures,
      };
    },

    /** P4 S3 (FR-AI-05): what runs and waits now, and whether a model has a pause. */
    async aiActivity(p: AdminPrincipal) {
      return db.aiActivity(p).catch(translate);
    },

    /** P4 S2: turns AI on or off for the platform and sets the monthly cap, with a reason (audited). */
    async setAiSettings(
      p: AdminPrincipal,
      input: { enabled: unknown; monthlyCapUsd: unknown; reason: unknown },
    ): Promise<{ changed: boolean }> {
      const reason = text(input.reason);
      const cap = wholeNumber(input.monthlyCapUsd);
      const fieldErrors: Record<string, string> = {};
      if (input.enabled !== 'on' && input.enabled !== 'off') fieldErrors.enabled = 'Choose on or off.';
      if (cap === null || cap > AI_MAX_CAP_USD)
        fieldErrors.monthlyCapUsd = `Give a whole number of dollars from 0 to ${AI_MAX_CAP_USD}.`;
      if (reason.length < ADMIN_REASON.min || reason.length > ADMIN_REASON.max)
        fieldErrors.reason = `Give a reason of ${ADMIN_REASON.min} to ${ADMIN_REASON.max} characters.`;
      if (cap === null || Object.keys(fieldErrors).length)
        throw new WorkspaceError('INVALID_INPUT', fieldErrors);
      const enabled = input.enabled === 'on';
      const changed = await db
        .setAiSettings(p, { enabled, monthlyCapMicros: cap * 1e6, reason }, correlationId())
        .catch(translate);
      logger?.info('admin.ai_settings.changed', {
        userId: p.userId,
        enabled,
        monthlyCapUsd: cap,
        changed,
      });
      return { changed };
    },

    /** P4 S2: a workspace's AI credits (audited as a view); null for a malformed or unknown id. */
    async aiCredits(p: AdminPrincipal, workspaceId: unknown) {
      if (typeof workspaceId !== 'string' || !isUuid(workspaceId)) return null;
      const c = await db.aiCredits(p, workspaceId, correlationId()).catch(translate);
      return c && { monthly: c.monthly / 1_000, topup: c.topup / 1_000, held: c.held / 1_000 };
    },

    /** P4 S2: adds credits that do not end with the month. `requestId` makes a form sent twice harmless. */
    async addAiCredits(
      p: AdminPrincipal,
      input: { workspaceId: unknown; credits: unknown; requestId: unknown; reason: unknown },
    ): Promise<{ added: boolean; credits: number }> {
      const reason = text(input.reason);
      const credits = wholeNumber(input.credits);
      const fieldErrors: Record<string, string> = {};
      if (credits === null || credits < 1 || credits > AI_MAX_TOPUP)
        fieldErrors.credits = `Give a whole number from 1 to ${AI_MAX_TOPUP}.`;
      if (reason.length < ADMIN_REASON.min || reason.length > ADMIN_REASON.max)
        fieldErrors.reason = `Give a reason of ${ADMIN_REASON.min} to ${ADMIN_REASON.max} characters.`;
      if (credits === null || Object.keys(fieldErrors).length)
        throw new WorkspaceError('INVALID_INPUT', fieldErrors);
      if (typeof input.workspaceId !== 'string' || !isUuid(input.workspaceId))
        throw new WorkspaceError('NOT_FOUND');
      if (typeof input.requestId !== 'string' || !isUuid(input.requestId))
        throw new WorkspaceError('INVALID_INPUT');
      const { workspaceId, requestId } = input as { workspaceId: string; requestId: string };
      const added = await db
        .addAiCredits(p, { workspaceId, credits, requestId, reason }, correlationId())
        .catch(translate);
      logger?.info('admin.ai_credits.added', { userId: p.userId, workspaceId, credits, added });
      return { added, credits };
    },
  };
}

export type AdminService = ReturnType<typeof createAdminService>;
