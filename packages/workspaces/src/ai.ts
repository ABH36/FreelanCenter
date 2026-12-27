/**
 * AI credits for members (P4 S2; FR-AI-04, FR-AI-06): the credits view, and the one way to run an AI request. The
 * request reserves credits in its own transaction, the model runs with no database transaction open, and a second
 * transaction settles the real cost. Every rule about money lives in the database functions of migration
 * p4_s2_ai_credits; prices and model ids come from there too, never from the browser.
 *
 * FR-AI-05 (P4 S3, ADR-015): a request first takes a token of the member's bucket, then a place. app.ai_reserve gives the
 * places (per workspace, for the platform, and none while the provider has a pause); until there is one, the request
 * asks again every second for a short time and holds nothing.
 *
 * `runSiteEdit` returns a proposal and applies nothing. The screens and the route come with S4.
 */
import type { AiModel, ProposalResult, ProposeInput } from '@platform/ai';
import { can } from '@platform/auth/rbac';
import type { TenantDatabase, Tx } from '@platform/db';
import type { Logger } from '@platform/logger';
import type { SiteConfig } from '@platform/schema';
import type { AiUserLimiter } from './ai-limits';
import { type UsageCount, addCredits, countUsage, monthStart, pickAiMonth } from './ai-usage';
import { WorkspaceError, type WorkspaceErrorCode, translate } from './errors';
import { createScopedRunner, memberActor, requireId } from './scoped';

/** 1 credit = 1,000 millicredits = USD 0.01. */
export const MILLICREDITS_PER_CREDIT = 1_000;
const MILLICREDITS_PER_USD = 100_000;
/** The most one request can hold (`c_maximum` in app.ai_reserve). */
export const AI_MAX_RESERVATION = 30_000;
const HISTORY_SIZE = 20;
const USAGE_PROJECTS = 20;
/** Must stay well under the 5 seconds after which app.ai_reserve forgets a waiting request. */
const QUEUE_POLL_MS = 1_000;

export type AiJobStatus = 'reserved' | 'succeeded' | 'failed' | 'expired';

export interface AiCreditsView {
  /** The platform switch: off means nobody can start an AI request. */
  enabled: boolean;
  /** Whole and part credits, as numbers of credits. */
  monthly: number;
  topup: number;
  held: number;
  monthlyGrant: number;
  requests: Array<{
    id: string;
    createdAt: Date;
    projectId: string;
    projectName: string;
    memberName: string | null;
    status: AiJobStatus;
    credits: number;
  }>;
  added: Array<{ id: string; createdAt: Date; kind: 'grant' | 'topup'; credits: number }>;
}

/** P4 S7 (FR-AI-11): one month of a workspace, in credits. What the requests cost us is not part of it. */
export interface AiUsageView {
  month: string;
  total: UsageCount;
  /** The projects that used most, then one line for the others. */
  projects: Array<UsageCount & { id: string; name: string }>;
  otherProjects: (UsageCount & { count: number }) | null;
  tasks: Array<UsageCount & { task: string }>;
}

export interface SiteEditRequest {
  workspaceId: unknown;
  projectId: unknown;
  /** One UUID per click: sending the same one again is refused, never charged twice. */
  requestId: unknown;
  /** The project's current draft, loaded by the caller through its own workspace scope. */
  site: SiteConfig;
  request: string;
  scope?: ProposeInput['scope'];
  signal?: AbortSignal;
}

export interface AiServiceDeps {
  db: TenantDatabase;
  logger?: Logger;
  /** The provider's model for an id; null while no key is configured. */
  model?: (modelId: string) => AiModel | null;
  /** The limit per member (FR-AI-05). */
  limiter: AiUserLimiter;
}

const REFUSALS: Record<string, WorkspaceErrorCode> = {
  duplicate: 'AI_DUPLICATE',
  key_mismatch: 'IDEMPOTENCY_MISMATCH',
  disabled: 'AI_DISABLED',
  model_changed: 'AI_DISABLED',
  no_project: 'NOT_FOUND',
  archived: 'ARCHIVED',
  insufficient: 'AI_NO_CREDITS',
  platform_limit: 'AI_PLATFORM_LIMIT',
  wait: 'AI_BUSY',
  cooling_down: 'AI_COOLING_DOWN',
  failure_limit: 'AI_FAILURE_LIMIT',
};

const credits = (millicredits: bigint | number) => Number(millicredits) / MILLICREDITS_PER_CREDIT;
/** Whole micro-USD, rounded up; the small term absorbs binary fractions such as 0.1 + 0.2. */
const micros = (usd: number) => Math.ceil(usd * 1e6 - 1e-6);

const addUp = (counts: UsageCount[]): UsageCount =>
  counts.reduce(
    (sum, c) => ({
      requests: sum.requests + c.requests,
      failed: sum.failed + c.failed,
      credits: addCredits(sum.credits, c.credits),
    }),
    { requests: 0, failed: 0, credits: 0 },
  );

export function createAiService(deps: AiServiceDeps) {
  const { db, logger } = deps;
  const { query, scopeFor } = createScopedRunner(db, logger);

  /** The router's settings with the models and prices of the database (FR-AI-06). */
  async function loadSettings(tx: Tx) {
    const { DEFAULT_AI_SETTINGS, parseAiSettings } = await import('@platform/ai');
    const rows = await tx.$queryRaw<
      Array<{
        tier: string;
        model_id: string;
        input_micros: number;
        cache_write_micros: number;
        cache_read_micros: number;
        output_micros: number;
      }>
    >`SELECT tier, model_id, input_micros, cache_write_micros, cache_read_micros, output_micros
        FROM app.ai_active_models()`;
    const models = Object.fromEntries(
      rows.map((r) => [
        r.tier,
        {
          id: r.model_id,
          price: {
            input: r.input_micros / 1e6,
            cacheWrite5m: r.cache_write_micros / 1e6,
            cacheRead: r.cache_read_micros / 1e6,
            output: r.output_micros / 1e6,
          },
        },
      ]),
    );
    return parseAiSettings({ models, tasks: DEFAULT_AI_SETTINGS.tasks });
  }

  /**
   * Three tries, then the nightly check closes the job. The member keeps the answer either way; in the second case the
   * workspace is not charged and the platform counts the highest possible cost.
   */
  async function settle<T>(run: (tx: Tx) => Promise<T>, transact: TenantTransaction, jobId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await transact(run);
      } catch (error) {
        if (attempt === 3) {
          logger?.error('ai.settle_failed', error, { jobId });
          return undefined;
        }
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    }
  }

  return {
    /** The AI credits page: what is left, the last requests and the last additions. */
    async credits(actorUserId: string, workspaceId: unknown): Promise<AiCreditsView> {
      return query(actorUserId, workspaceId, 'ai.use', async (tx) => {
        const [balance] = await tx.$queryRaw<
          Array<{ enabled: boolean; monthly: bigint; topup: bigint; held: bigint; monthly_grant: number }>
        >`SELECT enabled, monthly, topup, held, monthly_grant FROM app.ai_credit_balance()`;
        if (!balance) throw new WorkspaceError('FORBIDDEN');
        const jobs = await tx.aiJob.findMany({
          orderBy: { id: 'desc' },
          take: HISTORY_SIZE,
          select: {
            id: true,
            createdAt: true,
            userId: true,
            status: true,
            charged: true,
            project: { select: { id: true, name: true } },
          },
        });
        const added = await tx.aiCreditEntry.findMany({
          where: { entryType: { in: ['grant', 'topup'] } },
          orderBy: { id: 'desc' },
          take: HISTORY_SIZE,
          select: { id: true, createdAt: true, entryType: true, amount: true },
        });
        const members = jobs.length
          ? await tx.$queryRaw<Array<{ user_id: string; name: string }>>`
              SELECT user_id, name FROM app.workspace_members()`
          : [];
        const names = new Map(members.map((m) => [m.user_id, m.name]));
        return {
          enabled: balance.enabled,
          monthly: credits(balance.monthly),
          topup: credits(balance.topup),
          held: credits(balance.held),
          monthlyGrant: credits(balance.monthly_grant),
          requests: jobs.map((j) => ({
            id: j.id,
            createdAt: j.createdAt,
            projectId: j.project.id,
            projectName: j.project.name,
            memberName: names.get(j.userId) ?? null,
            status: j.status,
            credits: credits(j.charged),
          })),
          added: added.map((a) => ({
            id: a.id,
            createdAt: a.createdAt,
            kind: a.entryType === 'topup' ? 'topup' : 'grant',
            credits: credits(a.amount),
          })),
        };
      });
    },

    /** P4 S7: requests and credits of one month (`YYYY-MM`; anything else: the current one) by project and by task. */
    async usage(actorUserId: string, workspaceId: unknown, monthInput?: unknown): Promise<AiUsageView> {
      const month = pickAiMonth(monthInput);
      return query(actorUserId, workspaceId, 'ai.use', async (tx) => {
        const groups = await tx.aiJob.groupBy({
          by: ['projectId', 'task', 'status'],
          where: { period: new Date(monthStart(month)) },
          _count: { _all: true },
          _sum: { charged: true },
        });
        const rows = groups.map((g) => ({
          projectId: g.projectId,
          task: g.task,
          status: g.status,
          requests: g._count._all,
          charged: g._sum.charged ?? 0,
        }));
        const projects = countUsage(rows.map((r) => ({ ...r, key: r.projectId })));
        const shown = projects.slice(0, USAGE_PROJECTS);
        const others = projects.slice(USAGE_PROJECTS);
        const names = new Map(
          shown.length
            ? (
                await tx.project.findMany({
                  where: { id: { in: shown.map((s) => s.key) } },
                  select: { id: true, name: true },
                })
              ).map((s) => [s.id, s.name])
            : [],
        );
        return {
          month,
          total: addUp(projects),
          projects: shown.map(({ key, ...count }) => ({
            ...count,
            id: key,
            name: names.get(key) ?? 'Project',
          })),
          otherProjects: others.length ? { ...addUp(others), count: others.length } : null,
          tasks: countUsage(rows.map((r) => ({ ...r, key: r.task }))).map(({ key, ...count }) => ({
            ...count,
            task: key,
          })),
        };
      });
    },

    /** Runs one site-edit request: a validated proposal, "no change", or a typed failure. Nothing is applied. */
    async runSiteEdit(
      actorUserId: string,
      input: SiteEditRequest,
    ): Promise<{ jobId: string; result: ProposalResult }> {
      const scope = await scopeFor(actorUserId, input.workspaceId);
      if (!can(memberActor(scope), 'ai.use', { workspaceId: scope.workspaceId }))
        throw new WorkspaceError('FORBIDDEN');
      if (!scope.writable) throw new WorkspaceError('NOT_WRITABLE');
      const projectId = requireId(input.projectId);
      const requestId = requireId(input.requestId);
      const transact: TenantTransaction = (fn) => db.withTenant(scope, fn);

      const ai = await import('@platform/ai');
      const request = input.request.trim();
      if (request === '' || request.length > ai.MAX_REQUEST_CHARS)
        throw new WorkspaceError('INVALID_INPUT', {
          request: `Write what to change, in at most ${ai.MAX_REQUEST_CHARS} characters.`,
        });
      const { settings, limits } = await transact(async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ user_per_minute: number; queue_wait_seconds: number }>>`
          SELECT user_per_minute, queue_wait_seconds FROM app.ai_request_limits()`;
        if (!row) throw new Error('the AI settings row is missing');
        return { settings: await loadSettings(tx), limits: row };
      });
      const route = ai.routeTask('site-edit', settings);
      const model = deps.model?.(route.modelId) ?? null;
      if (!model) throw new WorkspaceError('AI_DISABLED');
      const engineInput = { route, site: input.site, request, scope: input.scope ?? null };
      const minimum = Math.ceil(ai.firstCallMaxCostUsd(engineInput) * MILLICREDITS_PER_USD);
      if (minimum > AI_MAX_RESERVATION) throw new WorkspaceError('AI_SITE_TOO_LARGE');

      const pause = await deps.limiter.take(actorUserId, limits.user_per_minute);
      if (pause > 0) throw new WorkspaceError('AI_RATE_LIMITED', {}, pause);

      const reserve = async () => {
        const [row] = await transact(
          (tx) => tx.$queryRaw<
            Array<{ outcome: string; job_id: string | null; reserved: number; retry_after: number | null }>
          >`
          SELECT outcome, job_id, reserved, retry_after
            FROM app.ai_reserve(${projectId}::uuid, ${requestId}::uuid, 'site-edit', ${route.modelId},
                                ${ai.SITE_EDIT_PROMPT.id}, ${ai.SITE_EDIT_PROMPT.version}::int, ${minimum}::int)`,
        ).catch(translate);
        return row;
      };
      const giveUpAt = Date.now() + limits.queue_wait_seconds * 1_000;
      let reservation = await reserve();
      while (reservation?.outcome === 'wait' && Date.now() + QUEUE_POLL_MS <= giveUpAt) {
        await new Promise((resolve) => setTimeout(resolve, QUEUE_POLL_MS));
        // Nothing is held yet: a member who left just loses the place in the line.
        input.signal?.throwIfAborted();
        reservation = await reserve();
      }
      const jobId = reservation?.job_id;
      if (!reservation || !jobId || reservation.outcome !== 'reserved') {
        const code = REFUSALS[reservation?.outcome ?? ''];
        if (!code) throw new Error('unexpected answer from app.ai_reserve');
        if (code === 'AI_PLATFORM_LIMIT')
          logger?.warn('ai.platform_limit', { workspaceId: scope.workspaceId });
        if (code === 'AI_FAILURE_LIMIT') logger?.warn('ai.failure_limit', { workspaceId: scope.workspaceId });
        throw new WorkspaceError(code, {}, reservation?.retry_after ?? undefined);
      }

      const maxCostUsd = reservation.reserved / MILLICREDITS_PER_USD;
      let result: ProposalResult;
      try {
        result = await ai.proposeSiteEdit({
          ...engineInput,
          model,
          maxCostUsd,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch (error) {
        // The engine returns failures; a throw is a bug, and what the calls cost is unknown.
        await settle(
          (tx) => tx.$queryRaw`
            SELECT changed FROM app.ai_settle(${jobId}::uuid, 'internal-error', 0::bigint,
                                              ${micros(maxCostUsd)}::bigint, 0, 0, 0, 0, 0)`,
          transact,
          jobId,
        );
        throw error;
      }
      const failure = result.status === 'failed' ? result.code : null;
      const retryAfter = result.status === 'failed' ? (result.retryAfterSeconds ?? null) : null;
      const [settled] =
        (await settle(
          (tx) => tx.$queryRaw<Array<{ paused: boolean }>>`
          SELECT paused FROM app.ai_settle(${jobId}::uuid, ${failure}, ${micros(result.costUsd)}::bigint,
            ${micros(result.unconfirmedCostUsd)}::bigint, ${result.usage.input}::int, ${result.usage.cacheWrite}::int,
            ${result.usage.cacheRead}::int, ${result.usage.output}::int, ${result.attempts.length}::int,
            ${retryAfter}::int)`,
          transact,
          jobId,
        )) ?? [];
      if (settled?.paused)
        logger?.error('ai.provider_paused', new Error('The AI provider keeps failing; AI has a pause'), {
          modelId: route.modelId,
          failure,
        });
      logger?.info('ai.request.settled', {
        workspaceId: scope.workspaceId,
        jobId,
        status: result.status,
        failure,
        durationMs: result.durationMs,
      });
      return { jobId, result };
    },
  };
}

type TenantTransaction = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export type AiService = ReturnType<typeof createAiService>;
