/**
 * P4 S2 (FR-AI-04): the AI service against the local database, with the provider's answers stubbed at the HTTP level (no
 * key, no cost). One request reserves, runs and settles once, whatever the model does; refusals reach the member as
 * typed errors and never start a call. The credit rules themselves are in packages/db/test/integration/ai-credits.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createAiProvider } from '@platform/ai';
import { LOCAL_DATABASE_URLS, enableAi } from '@platform/db/testing';
import type { Logger } from '@platform/logger';
import type { SiteConfig } from '@platform/schema';
import { createAiService } from '../../src/ai';
import { createAiReconciler } from '../../src/ai-reconcile';
import { WorkspaceError } from '../../src/errors';
import { closeAll, db, projects, unique, workspaceWith } from '../harness';

const site = {
  schemaVersion: '1.0',
  business: {
    name: 'Gupta Sweets',
    category: 'generic',
    phone: '+919800000000',
    address: { line1: '1 Main Road', city: 'Indore', state: 'MP', postalCode: '452001', country: 'IN' },
  },
  theme: {
    colors: {
      primary: '#E11D2E',
      secondary: '#111827',
      accent: '#FACC15',
      background: '#0B0B0F',
      surface: '#15151C',
      text: '#F9FAFB',
    },
    typography: { heading: 'Poppins', body: 'Inter', scale: 'comfortable' },
    radius: 'lg',
    spacing: 'regular',
    buttons: { style: 'solid', shape: 'pill', hover: 'lift' },
    motion: { preset: 'subtle', reducedMotionRespected: true },
  },
  pages: [{ id: 'home', path: '/', title: 'Home', sections: [] }],
  navigation: { items: [{ label: 'Home', target: '/' }] },
  footer: { variant: 'simple', showPlatformBadge: true, floatingAction: 'none' },
  integrations: { analyticsId: null, metaPixelId: null, chatbot: { enabled: false } },
} as unknown as SiteConfig;

const migrator = new pg.Pool({ connectionString: LOCAL_DATABASE_URLS.migrator, max: 1 });
const NO_CHANGE = JSON.stringify({
  summary: 'Nothing to do',
  operations: [{ op: 'noChange', reason: 'The site already does this' }],
});

/** A service whose model answers with `text`, an HTTP status, or a function run at the time of the call. */
function aiWith(reply: { text?: string; status?: number; during?: () => Promise<void> }, logger?: Logger) {
  const calls: unknown[] = [];
  const provider = createAiProvider(
    { ANTHROPIC_API_KEY: 'suite-only-not-a-key' },
    {
      fetch: async (_url, init) => {
        calls.push(init?.body);
        await reply.during?.();
        if (reply.status)
          return Response.json(
            { type: 'error', error: { type: 'x', message: 'no' } },
            { status: reply.status },
          );
        return Response.json({
          id: 'msg',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-6',
          content: [{ type: 'text', text: reply.text ?? NO_CHANGE }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1_000, output_tokens: 300 },
        });
      },
    },
  );
  if (!provider.available) throw new Error('setup: no provider');
  const ai = createAiService({ db, model: (id) => provider.model(id), ...(logger ? { logger } : {}) });
  return { ai, calls };
}
/** 1,000 input tokens at $2 and 300 output tokens at $10 per million: USD 0.005, half a credit. */
const COST = 0.5;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof WorkspaceError) return e.code;
    throw e;
  }
  return 'OK';
};
async function setup(roles: Array<'admin' | 'editor' | 'viewer'> = []) {
  const ws = await workspaceWith(roles);
  const project = await projects.createProject(ws.owner.id, {
    workspaceId: ws.id,
    requestKey: randomUUID(),
    name: unique('AI project'),
  });
  const input = (over: Record<string, unknown> = {}) => ({
    workspaceId: ws.id,
    projectId: project.id,
    requestId: randomUUID(),
    site,
    request: 'Make the headline shorter',
    ...over,
  });
  return { ws, project, input };
}

beforeAll(async () => enableAi(migrator));
afterAll(async () => {
  await migrator.end();
  await closeAll();
});

describe('one request', () => {
  it('holds credits while the model runs, then charges the real cost and shows it', async () => {
    const { ws, project, input } = await setup();
    let during: Awaited<ReturnType<typeof ai.credits>> | undefined;
    const { ai, calls } = aiWith({
      during: async () => void (during = await ai.credits(ws.owner.id, ws.id)),
    });
    const { jobId, result } = await ai.runSiteEdit(ws.owner.id, input());
    expect(result).toMatchObject({ status: 'no-change', modelId: 'claude-sonnet-5-6' });
    expect(calls).toHaveLength(1);
    expect(during).toMatchObject({ monthly: 170, held: 30, requests: [{ status: 'reserved', credits: 0 }] });

    const after = await ai.credits(ws.owner.id, ws.id);
    expect(after).toMatchObject({ enabled: true, monthly: 200 - COST, topup: 0, held: 0, monthlyGrant: 200 });
    expect(after.requests).toEqual([
      expect.objectContaining({
        id: jobId,
        projectId: project.id,
        memberName: 'Suite User',
        status: 'succeeded',
        credits: COST,
      }),
    ]);
    expect(after.added).toEqual([expect.objectContaining({ kind: 'grant', credits: 200 })]);
    // The platform's own cost never reaches the member's view.
    expect(JSON.stringify(after)).not.toMatch(/cost|usd|micros/i);
  });

  it('the same click twice, also at the same time, calls the model once and is charged once', async () => {
    const { ws, input } = await setup();
    const { ai, calls } = aiWith({});
    const once = input();
    const codes = await Promise.all([1, 2, 3].map(() => codeOf(ai.runSiteEdit(ws.owner.id, once))));
    expect(codes.sort()).toEqual(['AI_DUPLICATE', 'AI_DUPLICATE', 'OK']);
    expect(await codeOf(ai.runSiteEdit(ws.owner.id, once))).toBe('AI_DUPLICATE');
    expect(calls).toHaveLength(1);
    expect((await ai.credits(ws.owner.id, ws.id)).monthly).toBe(200 - COST);
  });

  it('a provider failure is recorded and not charged', async () => {
    const { ws, input } = await setup();
    const { ai } = aiWith({ status: 400 });
    const { result } = await ai.runSiteEdit(ws.owner.id, input());
    expect(result).toMatchObject({ status: 'failed', code: 'provider-rejected' });
    expect(await ai.credits(ws.owner.id, ws.id)).toMatchObject({
      monthly: 200,
      held: 0,
      requests: [{ status: 'failed', credits: 0 }],
    });
  });

  it('an answer that stays invalid after the repairs is not charged; the platform keeps the real cost', async () => {
    const { ws, input } = await setup();
    const { ai, calls } = aiWith({ text: '{"nonsense":true}' });
    const { jobId, result } = await ai.runSiteEdit(ws.owner.id, input());
    expect(result).toMatchObject({ status: 'failed', code: 'invalid-answer' });
    expect((await ai.credits(ws.owner.id, ws.id)).monthly).toBe(200);
    const scope = (await db.resolveTenantScope(ws.owner.id, ws.id))!;
    const job = await db.withTenant(scope, (tx) => tx.aiJob.findUniqueOrThrow({ where: { id: jobId } }));
    expect(job).toMatchObject({ failureCode: 'invalid-answer', attempts: calls.length, charged: 0 });
    expect(Number(job.costMicros)).toBe(5_000 * calls.length);
  });

  it('writes no request text, site text or answer to the job, the ledger or the logs', async () => {
    const { ws, input } = await setup();
    const lines: unknown[] = [];
    const log = (...args: unknown[]) => void lines.push(args);
    const logger = { info: log, warn: log, error: log, debug: log, fatal: log } as unknown as Logger;
    const { ai } = aiWith({}, logger);
    await ai.runSiteEdit(ws.owner.id, input({ request: 'SECRET-REQUEST please' }));
    const scope = (await db.resolveTenantScope(ws.owner.id, ws.id))!;
    const rows = await db.withTenant(scope, async (tx) => [
      await tx.aiJob.findMany(),
      await tx.aiCreditEntry.findMany(),
    ]);
    const all = JSON.stringify([rows, lines], (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    expect(lines.length).toBeGreaterThan(0);
    expect(all).not.toMatch(/SECRET-REQUEST|Gupta|already does this/);
  });
});

describe('refusals', () => {
  it('reach the member as typed errors, and the model is never called', async () => {
    const { ws, project, input } = await setup(['viewer', 'editor']);
    const other = await setup();
    const { ai, calls } = aiWith({});
    const run = (over: Record<string, unknown>, actor = ws.owner.id) =>
      codeOf(ai.runSiteEdit(actor, input(over)));
    expect(await run({}, ws.members.viewer!.id)).toBe('FORBIDDEN');
    expect(await codeOf(ai.credits(ws.members.viewer!.id, ws.id))).toBe('FORBIDDEN');
    expect(await run({}, other.ws.owner.id)).toBe('NOT_FOUND');
    expect(await run({ projectId: other.project.id })).toBe('NOT_FOUND');
    expect(await run({ requestId: 'not-a-uuid' })).toBe('NOT_FOUND');
    expect(await run({ request: '   ' })).toBe('INVALID_INPUT');
    expect(await run({ request: 'x'.repeat(2_001) })).toBe('INVALID_INPUT');
    const huge = { ...site, business: { ...site.business, name: 'x'.repeat(300_000) } };
    expect(await run({ site: huge })).toBe('AI_SITE_TOO_LARGE');
    await projects.transitionProject(ws.owner.id, {
      workspaceId: ws.id,
      projectId: project.id,
      from: 'draft',
      to: 'archived',
    });
    expect(await run({})).toBe('ARCHIVED');
    expect(calls).toHaveLength(0);
    expect(await ai.credits(ws.owner.id, ws.id)).toMatchObject({ monthly: 200, held: 0, requests: [] });
  });

  it('without a connected model every request is refused and nothing is held', async () => {
    const { ws, input } = await setup();
    const ai = createAiService({ db });
    expect(await codeOf(ai.runSiteEdit(ws.owner.id, input()))).toBe('AI_DISABLED');
    expect((await ai.credits(ws.owner.id, ws.id)).requests).toEqual([]);
  });

  it('running out of credits stops the next request', async () => {
    const { ws, input } = await setup();
    const { ai, calls } = aiWith({});
    const scope = (await db.resolveTenantScope(ws.owner.id, ws.id))!;
    const { projectId } = input();
    for (let i = 0; i < 6; i++)
      await db.withTenant(
        scope,
        (tx) => tx.$queryRaw`
          SELECT outcome FROM app.ai_reserve(${projectId}::uuid, ${randomUUID()}::uuid, 'site-edit', 'claude-sonnet-5-6',
                                             'site-edit', 1, 30000)`,
      );
    // 20 credits are left, which covers this small site's first call; after it runs, one more reservation takes the rest.
    expect(await codeOf(ai.runSiteEdit(ws.owner.id, input()))).toBe('OK');
    await db.withTenant(
      scope,
      (tx) => tx.$queryRaw`
        SELECT outcome FROM app.ai_reserve(${projectId}::uuid, ${randomUUID()}::uuid, 'site-edit', 'claude-sonnet-5-6',
                                           'site-edit', 1, 1000)`,
    );
    expect(await codeOf(ai.runSiteEdit(ws.owner.id, input()))).toBe('AI_NO_CREDITS');
    expect(calls).toHaveLength(1);
  });
});

describe('when settling fails', () => {
  /** The real database, except that the first `failures` settle transactions are lost. */
  function flaky(failures: number) {
    let transactions = 0;
    return {
      ...db,
      withTenant: ((scope, fn) => {
        transactions += 1;
        // 1: settings, 2: reserve, 3 and later: settle.
        if (transactions > 2 && transactions <= 2 + failures)
          return Promise.reject(new Error('connection lost'));
        return db.withTenant(scope, fn);
      }) as typeof db.withTenant,
    };
  }
  const provider = createAiProvider(
    { ANTHROPIC_API_KEY: 'suite-only-not-a-key' },
    {
      fetch: async () =>
        Response.json({
          id: 'msg',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-6',
          content: [{ type: 'text', text: NO_CHANGE }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1_000, output_tokens: 300 },
        }),
    },
  );
  const model = (id: string) => (provider.available ? provider.model(id) : null);

  it('it tries again', async () => {
    const { ws, input } = await setup();
    const { result } = await createAiService({ db: flaky(2), model }).runSiteEdit(ws.owner.id, input());
    expect(result.status).toBe('no-change');
    expect(await createAiService({ db }).credits(ws.owner.id, ws.id)).toMatchObject({
      monthly: 200 - COST,
      held: 0,
    });
  });

  it('after three tries the member still gets the answer, and the job stays for the nightly check', async () => {
    const { ws, input } = await setup();
    const error = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn(), error } as unknown as Logger;
    const { jobId, result } = await createAiService({ db: flaky(3), model, logger }).runSiteEdit(
      ws.owner.id,
      input(),
    );
    expect(result.status).toBe('no-change');
    expect(error).toHaveBeenCalledWith('ai.settle_failed', expect.any(Error), { jobId });
    expect(await createAiService({ db }).credits(ws.owner.id, ws.id)).toMatchObject({ held: 30 });
  });
});

describe('the nightly check', () => {
  it('reports what the database counted, and raises an error log when records do not add up', async () => {
    const info = vi.fn();
    const error = vi.fn();
    const logger = { info, error } as unknown as Logger;
    const clean = await createAiReconciler({ db, logger }).reconcile();
    expect(clean).toMatchObject({ jobMismatches: 0, negativeBalances: 0, monthMismatches: 0 });
    expect(info).toHaveBeenCalledWith('ai.credits.reconciled', clean);
    const broken = {
      ...db,
      withSystem: async () =>
        [{ expired: 0, job_mismatches: 1n, negative_balances: 0n, month_mismatches: 0n }] as never,
    };
    await createAiReconciler({ db: broken, logger }).reconcile();
    expect(error).toHaveBeenCalledWith(
      'ai.credits.mismatch',
      expect.any(Error),
      expect.objectContaining({ jobMismatches: 1 }),
    );
  });
});
