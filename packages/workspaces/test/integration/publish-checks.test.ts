/**
 * P3 S10b (FR-ABU-02; plan approved by the Owner 2026-12-23): publish-time anti-phishing checks against the local
 * database. A bank, payment or government brand in the business name holds Live publishing and files one system
 * abuse report; a platform admin's dismissal clears the project. A new account publishes to Live at most 3 times in
 * its first 24 hours. Links listed by Google Web Risk (a fake provider here) hold Live publishing and file a report.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { uuidv7 } from '@platform/db';
import { LOCAL_DATABASE_URLS } from '@platform/db/testing';
import type { UrlReputation } from '@platform/providers';
import { createBuilderService } from '../../src/builder';
import { WorkspaceError } from '../../src/errors';
import { createPublishingService, externalLinks } from '../../src/publishing';
import { auth, closeAll, db, outbox, projects, unique, workspaceWith } from '../harness';

const builder = createBuilderService({ db });
const publishing = createPublishingService({ db, outbox });
let migrator: pg.Pool;
let templateId: string;

// The template's own contact details are not the demo values the preflight looks for (another name and phone).
const config = {
  schemaVersion: '1.0',
  business: { name: 'Fit Studio Template', category: 'gym', phone: '+919811100000' },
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
  pages: [
    {
      id: 'home',
      path: '/',
      title: 'Home',
      seo: { title: 'Gym in Indore', description: 'Gym in Indore' },
      sections: [
        {
          id: 's1',
          type: 'services',
          variant: 'cards-3',
          visible: true,
          props: { items: [{ title: 'Personal training', description: 'One to one' }] },
        },
      ],
    },
  ],
  navigation: { items: [{ label: 'Home', target: '/' }] },
  footer: { variant: 'simple', showPlatformBadge: true, floatingAction: 'none' },
  integrations: { analyticsId: null, metaPixelId: null, chatbot: { enabled: false } },
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof WorkspaceError ? e.code : `other:${String(e)}`;
  }
};

beforeAll(async () => {
  migrator = new pg.Pool({ connectionString: LOCAL_DATABASE_URLS.migrator, max: 2 });
  templateId = (
    await migrator.query<{ template_id: string }>(
      `SELECT template_id FROM app.operator_publish_builtin_template($1, $2, 'gym', 'Publish checks suite.', '1.0', $3::jsonb, '{"fields":[]}'::jsonb, $4)`,
      [
        unique('chk').slice(0, 40),
        'Publish checks suite',
        JSON.stringify(config),
        uuidv7().replace(/-/g, '').padEnd(64, '0'),
      ],
    )
  ).rows[0]!.template_id;
});
afterAll(async () => {
  await migrator.end();
  await closeAll();
});

async function project(service = publishing) {
  const ws = await workspaceWith(['editor']);
  const editor = ws.members.editor!.id;
  const { id: projectId } = await projects.createProject(ws.owner.id, {
    workspaceId: ws.id,
    requestKey: uuidv7(),
    name: unique('Checks'),
    category: 'gym',
  });
  await builder.createDraftFromTemplate(editor, { workspaceId: ws.id, projectId, templateId });
  await builder.acquireLock(editor, { workspaceId: ws.id, projectId });
  const at = <T extends object>(input: T) => ({ workspaceId: ws.id, projectId, ...input });
  const change = async (value: Record<string, unknown>) => {
    const { revision } = await builder.getDraft(editor, ws.id, projectId);
    await builder.applyChange(editor, {
      ...at({}),
      expectedRevision: revision,
      changeId: uuidv7(),
      operations: [{ op: 'updateBusiness', value }],
    });
  };
  // The owner's own details, so the demo-contact checks do not hold Live publishing.
  await change({
    name: 'Verma Fitness Club',
    phone: '+919877776666',
    whatsapp: '+919877776666',
    email: 'hi@verma.test',
  });
  const publishLive = async (actor = ws.owner.id) => {
    const { revision } = await builder.getDraft(editor, ws.id, projectId);
    return service.publish(actor, {
      ...at({ kind: 'live' }),
      expectedRevision: revision,
      publishKey: uuidv7(),
    });
  };
  return { ws, editor, projectId, at, change, publishLive };
}

/** Rows as the definer sees them (the table has no tenant grant). */
async function reportsFor(projectId: string) {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE svc_definer');
    return (
      await client.query<{ id: string; category: string; status: string; source: string; details: string }>(
        'SELECT id, category, status, source, details FROM app.abuse_reports WHERE reported_project_id = $1 ORDER BY id',
        [projectId],
      )
    ).rows;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** What app.admin_resolve_abuse_report does (that function and its step-up are covered by the db suite). */
async function dismiss(reportId: string, status: 'dismissed' | 'actioned' = 'dismissed') {
  const client = await migrator.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE svc_definer');
    await client.query(
      "UPDATE app.abuse_reports SET status = $3::app.abuse_status, resolved_by = $2, resolved_at = now(), resolution_note = 'Reviewed by the platform team' WHERE id = $1",
      [reportId, uuidv7(), status],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

describe('brand-name check', () => {
  it('a bank name holds Live (one system report, however often it is tried) and only warns for Staging', async () => {
    const p = await project();
    await p.change({ name: 'SBI Netbanking Help Desk' });
    const live = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(live.checks.find((c) => c.rule === 'brand-name')).toMatchObject({ level: 'blocking' });
    expect(live.checks.find((c) => c.rule === 'brand-name')!.message).toContain('"SBI"');
    const staging = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'staging' }));
    expect(staging.checks.find((c) => c.rule === 'brand-name')?.level).toBe('warning');

    expect(await code(p.publishLive())).toBe('PREFLIGHT_BLOCKED');
    expect(await code(p.publishLive())).toBe('PREFLIGHT_BLOCKED');
    const reports = await reportsFor(p.projectId);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ category: 'phishing', status: 'open', source: 'system' });
    expect(reports[0]!.details).toContain('Brand-name check');
    expect(reports[0]!.details).toContain('SBI Netbanking Help Desk');
  });

  it("a platform admin's dismissal clears the project, and Live publishing goes through", async () => {
    const p = await project();
    await p.change({ name: 'HDFC Agency Services' });
    expect(await code(p.publishLive())).toBe('PREFLIGHT_BLOCKED');
    const [report] = await reportsFor(p.projectId);
    await dismiss(report!.id);
    const live = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(live.checks.some((c) => c.rule === 'brand-name')).toBe(false);
    expect((await p.publishLive()).kind).toBe('live');
  });

  it('an everyday name that only contains the letters is not held', async () => {
    const p = await project();
    await p.change({ name: 'Sbinder Fitness Upiter' });
    const live = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(live.checks.some((c) => c.rule === 'brand-name')).toBe(false);
  });
});

describe('brand review request (P3 S10c)', () => {
  it('"Send for review" files one report and audits it once; the checks then say it is waiting', async () => {
    const p = await project();
    await p.change({ name: 'Paytm KYC Update Centre' });
    const before = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(before.brandReview).toBe('none');
    expect(before.checks.find((c) => c.rule === 'brand-name')!.message).toContain('Send for review');
    // Editors cannot ask (Live is for owners and admins).
    expect(await code(publishing.requestBrandReview(p.editor, p.at({})))).toBe('FORBIDDEN');
    expect(await publishing.requestBrandReview(p.ws.owner.id, p.at({}))).toEqual({
      brandReview: 'pending',
      requested: true,
    });
    expect(await publishing.requestBrandReview(p.ws.owner.id, p.at({}))).toEqual({
      brandReview: 'pending',
      requested: false,
    });
    const reports = await reportsFor(p.projectId);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ category: 'phishing', status: 'open', source: 'system' });
    const scope = (await db.resolveTenantScope(p.ws.owner.id, p.ws.id))!;
    const audited = await db.withTenant(scope, (tx) =>
      tx.auditLog.findMany({ where: { projectId: p.projectId, action: 'site.brand_review_requested' } }),
    );
    expect(audited).toHaveLength(1);
    const after = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(after.brandReview).toBe('pending');
    expect(after.checks.find((c) => c.rule === 'brand-name')).toMatchObject({ level: 'blocking' });
    expect(after.checks.find((c) => c.rule === 'brand-name')!.message).toContain('sent to the platform team');
    // A Live attempt while it waits files nothing more.
    expect(await code(p.publishLive())).toBe('PREFLIGHT_BLOCKED');
    expect(await reportsFor(p.projectId)).toHaveLength(1);
  });

  it('a site without a held name needs no review; a cleared one neither', async () => {
    const p = await project();
    expect(await code(publishing.requestBrandReview(p.ws.owner.id, p.at({})))).toBe('NO_REVIEW_NEEDED');
    await p.change({ name: 'ICICI Loan Desk' });
    await publishing.requestBrandReview(p.ws.owner.id, p.at({}));
    await dismiss((await reportsFor(p.projectId))[0]!.id);
    expect((await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }))).brandReview).toBe('cleared');
    expect(await code(publishing.requestBrandReview(p.ws.owner.id, p.at({})))).toBe('NO_REVIEW_NEEDED');
    expect((await p.publishLive()).kind).toBe('live');
  });

  it('a name the platform team held stays held: no new request, no new report on publishing', async () => {
    const p = await project();
    await p.change({ name: 'UIDAI Aadhaar Seva Kendra' });
    await publishing.requestBrandReview(p.ws.owner.id, p.at({}));
    await dismiss((await reportsFor(p.projectId))[0]!.id, 'actioned');
    const live = await publishing.preflight(p.ws.owner.id, p.at({ kind: 'live' }));
    expect(live.brandReview).toBe('held');
    expect(live.checks.find((c) => c.rule === 'brand-name')!.message).toContain('did not clear it');
    expect(await code(publishing.requestBrandReview(p.ws.owner.id, p.at({})))).toBe('BRAND_REVIEW_CLOSED');
    expect(await code(p.publishLive())).toBe('PREFLIGHT_BLOCKED');
    expect(await reportsFor(p.projectId)).toHaveLength(1);
  });
});

describe('new-account limit', () => {
  it('an account under 24 hours old publishes to Live 3 times, then waits; an older account is not limited', async () => {
    const p = await project();
    await auth.query('UPDATE identity.users SET created_at = now() WHERE id = $1', [p.ws.owner.id]);
    for (let i = 0; i < 3; i++) {
      await p.change({ phone: `+91982000000${i}` });
      expect((await p.publishLive()).kind).toBe('live');
    }
    await p.change({ phone: '+919820000009' });
    expect(await code(p.publishLive())).toBe('NEW_ACCOUNT_LIMIT');
    await auth.query("UPDATE identity.users SET created_at = now() - interval '2 days' WHERE id = $1", [
      p.ws.owner.id,
    ]);
    expect((await p.publishLive()).kind).toBe('live');
  });
});

describe('link reputation (Google Web Risk, a fake provider)', () => {
  const flagging: UrlReputation = {
    async check(urls) {
      return {
        flagged: urls
          .filter((u) => u.includes('bad.example'))
          .map((url) => ({ url, threats: ['SOCIAL_ENGINEERING'] })),
        unchecked: [],
      };
    },
  };

  it('a listed link holds Live and files a report; staging is not checked; without the provider nothing is checked', async () => {
    const withRisk = createPublishingService({ db, outbox, urlReputation: () => flagging });
    const p = await project(withRisk);
    await p.change({ social: { facebook: 'https://bad.example/login' } });
    expect(externalLinks((await builder.getDraft(p.editor, p.ws.id, p.projectId)).config)).toContain(
      'https://bad.example/login',
    );
    let error: unknown = null;
    try {
      await p.publishLive();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as WorkspaceError).code).toBe('PREFLIGHT_BLOCKED');
    expect(Object.values((error as WorkspaceError).fieldErrors)[0]).toContain('https://bad.example/login');
    const reports = await reportsFor(p.projectId);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ category: 'phishing', source: 'system' });
    // The default service (provider off) publishes the same draft.
    const { revision } = await builder.getDraft(p.editor, p.ws.id, p.projectId);
    const request = { ...p.at({ kind: 'live' as const }), expectedRevision: revision, publishKey: uuidv7() };
    expect((await publishing.publish(p.ws.owner.id, request)).kind).toBe('live');
    // A retry of that publish through the checking service is a replay: not checked again, no second report.
    expect((await withRisk.publish(p.ws.owner.id, request)).replayed).toBe(true);
    expect(await reportsFor(p.projectId)).toHaveLength(1);
  });
});
