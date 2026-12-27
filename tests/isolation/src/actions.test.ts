/**
 * IDOR for dashboard server actions and page loaders (SEC-10), P1 S5. Two gates:
 * 1. completeness: every exported function of every `'use server'` module in apps/dashboard is registered in
 *    `actions.ts` (with its selectors, or the reason it has none);
 * 2. for every selector of every registered action and page loader, the IDOR property of `./idor`: another
 *    workspace's id gives exactly the outcome of an id that never existed, reads still work on the attacker's
 *    own id, and the victim workspace is unchanged.
 * The attacker is the owner of workspace A (the strongest role), so a refusal cannot come from a weak role.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInlineJobs } from '@platform/jobs';
import { createCaptureProvider, createMemoryStorage } from '@platform/providers';
import {
  type WorkspaceService,
  WorkspaceError,
  createAiService,
  createAiUserLimiter,
  createAssetService,
  createAuditService,
  createBuilderService,
  createInvitationEmailHandler,
  createNotificationService,
  createOutbox,
  createProjectService,
  createPublishingService,
  createReviewService,
  createTemplateService,
  createWorkspaceService,
  deriveInvitationKey,
} from '@platform/workspaces';
import { PAGE_LOADERS, SERVER_ACTIONS, type Selector } from './actions';
import { createPublicDatabase } from '@platform/db/public';
import { createUser, pool, tenantDb, unique, urls } from './fixtures';
import { probeIdor } from './idor';

const DASHBOARD = fileURLToPath(new URL('../../../apps/dashboard', import.meta.url));

const db = tenantDb();
const auth = pool(urls.auth, 2);
const invitationKey = deriveInvitationKey('isolation-suite-local-only-secret-0123456789');
const handler = createInvitationEmailHandler({
  db,
  email: createCaptureProvider(),
  invitationKey,
  baseURL: 'http://localhost:3000',
  appName: 'Platform',
});
const service: WorkspaceService = createWorkspaceService({
  db,
  // Mail is not under test here: deferred job work is dropped.
  jobs: createInlineJobs({ invitationEmail: handler }, () => {}).emitter,
  invitationKey,
  baseURL: 'http://localhost:3000',
});

// S6: mail is not under test here either; the outbox emits into the dropped inline transport. S7: so does the
// host-cache invalidation (without a handler its emits would fail and leave outbox rows pending for the sweep).
const s6Jobs = createInlineJobs(
  {
    invitationEmail: handler,
    notificationEmail: { deliver: async () => 'skipped', deadLetter: async () => undefined },
    hostCacheInvalidation: { invalidate: async () => ({ hosts: 0 }), deadLetter: async () => undefined },
  },
  () => {},
);
const projects = createProjectService({ db, outbox: createOutbox({ db, jobs: s6Jobs.emitter }) });
const notifications = createNotificationService({ db });
// P2 S6b: a template service with a preview secret that exists only in this suite.
const templates = createTemplateService({
  db,
  preview: {
    host: 'preview.sites.example.test',
    secret: 'isolation-suite-preview-secret-local-only-0123456789',
  },
});
let catalogTemplateId = '';
const audit = createAuditService({ db });
const ai = createAiService({ db, limiter: createAiUserLimiter(() => null) });
// P3 S3: the draft service behind the editor actions, and a catalogue template with a complete SiteConfig.
const builder = createBuilderService({ db });
// P3 S8a: client review; a client comment exists only through the visitor function (app_public).
const review = createReviewService({ db });
const visitor = createPublicDatabase({ connectionString: urls.public });
let draftTemplateId = '';
// P3 S6: the asset service on in-memory storage (the bucket is not under test; the database rules are).
const memory = createMemoryStorage();
const assets = createAssetService({ db, storage: () => memory });
// P3 S7a: publishing with staging links signed by a suite-only secret; live invalidation goes to the dropped transport.
const publishing = createPublishingService({
  db,
  outbox: createOutbox({ db, jobs: s6Jobs.emitter }),
  storage: () => memory,
  staging: {
    host: 'preview.sites.example.test',
    secret: 'isolation-suite-staging-secret-local-only-0123456789',
  },
});
/** A 1x1 PNG: the smallest real image the pipeline accepts. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const DRAFT_CONFIG = {
  schemaVersion: '1.0',
  business: {
    name: 'IDOR Studio',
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
};

type Selectors = Record<Selector, string>;
interface Tenant {
  ownerId: string;
  own: Selectors;
}
let A: Tenant;
let B: Tenant;

async function seed(): Promise<Tenant> {
  const ownerId = await createUser(auth);
  const { id, slug } = await service.createWorkspace(ownerId, { name: 'IDOR tenant', slug: unique('idor') });
  const editorId = await createUser(auth);
  const editorEmail = (
    await auth.query<{ email: string }>('SELECT email FROM identity.users WHERE id = $1', [editorId])
  ).rows[0]!.email;
  const invited = await service.createInvitation(ownerId, {
    workspaceId: id,
    email: editorEmail,
    role: 'editor',
  });
  const { url } = await service.invitationLink(ownerId, {
    workspaceId: id,
    invitationId: invited.invitationId,
  });
  await service.acceptInvitation(editorId, url.split('/invite/')[1]!);
  const open = await service.createInvitation(ownerId, {
    workspaceId: id,
    email: `${unique('idor-open')}@example.test`,
    role: 'viewer',
  });
  const members = await service.listMembers(ownerId, id);
  // S6: a project with a contact, submitted for review by the editor, so the owner holds a notification.
  const project = await projects.createProject(editorId, {
    workspaceId: id,
    requestKey: crypto.randomUUID(),
    name: 'IDOR project',
    contact: { name: 'IDOR client', email: 'client@example.test' },
  });
  await projects.transitionProject(editorId, {
    workspaceId: id,
    projectId: project.id,
    from: 'draft',
    to: 'in_review',
  });
  const inbox = await notifications.listNotifications(ownerId, id);
  // P3 S3: the project has a draft, so every editor probe reaches a real draft in its own workspace.
  await builder.createDraftFromTemplate(ownerId, {
    workspaceId: id,
    projectId: project.id,
    templateId: draftTemplateId,
  });
  // P3 S6: one ready image in the project's library.
  const started = await assets.requestUpload(ownerId, {
    workspaceId: id,
    projectId: project.id,
    fileName: 'idor.png',
    contentType: 'image/png',
    size: PNG.byteLength,
  });
  memory.uploads.set(started.upload.url.replace('memory://uploads/', ''), new Uint8Array(PNG));
  const image = await assets.finishUpload(ownerId, {
    workspaceId: id,
    projectId: project.id,
    assetId: started.assetId,
  });
  if (image.status !== 'ready') throw new Error('setup: the IDOR image was not processed');
  // P3 S7a: something on staging and a staging link to it.
  const staged = await publishing.publish(ownerId, {
    workspaceId: id,
    projectId: project.id,
    kind: 'staging',
    expectedRevision: 1,
    publishKey: crypto.randomUUID(),
  });
  const stagingLink = await publishing.createStagingLink(ownerId, { workspaceId: id, projectId: project.id });
  // P3 S8a: a client comment through that link.
  const said = await visitor.addReviewComment({
    linkId: stagingLink.id,
    versionId: staged.versionId,
    pageId: null,
    sectionId: null,
    name: 'IDOR client',
    email: null,
    body: 'IDOR comment',
    ipHash: null,
  });
  if (said !== 'ok') throw new Error(`setup: the IDOR comment was not recorded (${said})`);
  const comment = (await review.feedback(ownerId, { workspaceId: id, projectId: project.id })).comments[0]!;
  const link = await templates.createPreviewLink(ownerId, {
    workspaceId: id,
    templateId: catalogTemplateId,
    days: 1,
  });
  return {
    ownerId,
    own: {
      workspaceId: id,
      slug,
      membershipId: members.find((m) => m.userId === editorId)!.membershipId,
      invitationId: open.invitationId,
      projectId: project.id,
      notificationId: inbox.items[0]!.id,
      previewLinkId: link.id,
      assetId: image.id,
      stagingLinkId: stagingLink.id,
      siteVersionId: staged.versionId,
      reviewCommentId: comment.id,
    },
  };
}

beforeAll(async () => {
  // A published built-in, written the way the seed command writes it (operator function, migrator only).
  const migrator = pool(urls.migrator, 1);
  try {
    const { rows } = await migrator.query<{ template_id: string }>(
      `SELECT template_id FROM app.operator_publish_builtin_template($1, 'Isolation Template', 'generic', 'Template for the IDOR probes.', '1.0', '{"schemaVersion":"1.0"}'::jsonb, '{"fields":[]}'::jsonb, $2)`,
      [unique('idor-tpl').slice(0, 40), 'e'.repeat(64)],
    );
    catalogTemplateId = rows[0]!.template_id;
    const draftTemplate = await migrator.query<{ template_id: string }>(
      `SELECT template_id FROM app.operator_publish_builtin_template($1, 'Isolation Draft Template', 'generic', 'Template for the editor probes.', '1.0', $2::jsonb, '{"fields":[]}'::jsonb, $3)`,
      [unique('idor-draft').slice(0, 40), JSON.stringify(DRAFT_CONFIG), 'd'.repeat(64)],
    );
    draftTemplateId = draftTemplate.rows[0]!.template_id;
  } finally {
    await migrator.end();
  }
  A = await seed();
  B = await seed();
});
afterAll(async () => {
  await db.disconnect();
  await auth.end();
  await visitor.close();
});

/** How each service method is called with the selectors; typed failures become comparable values. */
const CALLS: Record<string, (actor: string, s: Selectors) => Promise<unknown>> = {
  renameWorkspace: (a, s) => service.renameWorkspace(a, { workspaceId: s.workspaceId, name: 'IDOR probe' }),
  setClientApprovalPolicy: (a, s) =>
    service.setClientApprovalPolicy(a, { workspaceId: s.workspaceId, required: true }),
  requestDeletion: (a, s) =>
    service.requestDeletion(a, { workspaceId: s.workspaceId, confirmSlug: 'idor-probe' }),
  cancelDeletion: (a, s) => service.cancelDeletion(a, { workspaceId: s.workspaceId }),
  changeMemberRole: (a, s) =>
    service.changeMemberRole(a, { workspaceId: s.workspaceId, membershipId: s.membershipId, role: 'viewer' }),
  removeMember: (a, s) =>
    service.removeMember(a, { workspaceId: s.workspaceId, membershipId: s.membershipId }),
  leaveWorkspace: (a, s) => service.leaveWorkspace(a, { workspaceId: s.workspaceId }),
  createInvitation: (a, s) =>
    service.createInvitation(a, {
      workspaceId: s.workspaceId,
      email: `${unique('probe')}@example.test`,
      role: 'viewer',
    }),
  revokeInvitation: (a, s) =>
    service.revokeInvitation(a, { workspaceId: s.workspaceId, invitationId: s.invitationId }),
  resendInvitation: (a, s) =>
    service.resendInvitation(a, { workspaceId: s.workspaceId, invitationId: s.invitationId }),
  invitationLink: (a, s) =>
    service.invitationLink(a, { workspaceId: s.workspaceId, invitationId: s.invitationId }),
  resolveBySlug: async (a, s) => {
    const ctx = await service.resolveBySlug(a, s.slug);
    return ctx && { id: ctx.id, role: ctx.role };
  },
  listMembers: (a, s) => service.listMembers(a, s.workspaceId),
  listInvitations: (a, s) => service.listInvitations(a, s.workspaceId),
  getOverview: (a, s) => service.getOverview(a, s.workspaceId),
  aiCredits: (a, s) => ai.credits(a, s.workspaceId),
  // P1 S6
  createProject: (a, s) =>
    projects.createProject(a, {
      workspaceId: s.workspaceId,
      requestKey: crypto.randomUUID(),
      name: 'IDOR probe',
    }),
  updateProject: (a, s) =>
    projects.updateProject(a, { workspaceId: s.workspaceId, projectId: s.projectId, name: 'IDOR probe' }),
  saveClientContact: (a, s) =>
    projects.saveClientContact(a, { workspaceId: s.workspaceId, projectId: s.projectId, name: 'IDOR probe' }),
  removeClientContact: (a, s) =>
    projects.removeClientContact(a, { workspaceId: s.workspaceId, projectId: s.projectId }),
  transitionProject: (a, s) =>
    projects.transitionProject(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      from: 'in_review',
      to: 'archived',
    }),
  duplicateProject: (a, s) =>
    projects.duplicateProject(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      requestKey: crypto.randomUUID(),
    }),
  markNotificationRead: (a, s) =>
    notifications.markNotificationRead(a, { workspaceId: s.workspaceId, notificationId: s.notificationId }),
  markAllNotificationsRead: (a, s) =>
    notifications.markAllNotificationsRead(a, { workspaceId: s.workspaceId }),
  savePreferences: (a, s) =>
    notifications.savePreferences(a, {
      workspaceId: s.workspaceId,
      preferences: { 'project.review': { inApp: false, email: false } },
    }),
  unreadCount: (a, s) => notifications.unreadCount(a, s.workspaceId),
  createPreviewLink: (a, s) =>
    templates.createPreviewLink(a, { workspaceId: s.workspaceId, templateId: catalogTemplateId, days: 1 }),
  revokePreviewLink: (a, s) =>
    templates.revokePreviewLink(a, { workspaceId: s.workspaceId, linkId: s.previewLinkId }),
  listPreviewLinks: (a, s) => templates.listPreviewLinks(a, s.workspaceId),
  demoLink: (a, s) => templates.demoLink(a, s.workspaceId, catalogTemplateId),
  catalog: (a, s) => templates.catalog(a, s.workspaceId),
  listProjects: (a, s) => projects.listProjects(a, s.workspaceId),
  getProject: (a, s) => projects.getProject(a, s.workspaceId, s.projectId),
  listNotifications: (a, s) => notifications.listNotifications(a, s.workspaceId),
  getPreferences: (a, s) => notifications.getPreferences(a, s.workspaceId),
  projectNames: async (a, s) =>
    Object.fromEntries(await projects.projectNames(a, s.workspaceId, [s.projectId])),
  listAuditLog: (a, s) => audit.listAuditLog(a, s.workspaceId),
  listDeadLetters: (a, s) => audit.listDeadLetters(a, s.workspaceId),
  exportAuditLog: (a, s) => audit.exportAuditLog(a, { workspaceId: s.workspaceId }),
  // P3 S3: the editor actions and loaders.
  createDraftFromTemplate: (a, s) =>
    builder.createDraftFromTemplate(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      templateId: draftTemplateId,
    }),
  getDraft: async (a, s) => {
    const d = await builder.getDraft(a, s.workspaceId, s.projectId);
    return { projectId: d.projectId, revision: d.revision };
  },
  applyChange: (a, s) =>
    builder.applyChange(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      changeId: crypto.randomUUID(),
      expectedRevision: 1,
      operations: [{ op: 'updateBusiness', value: { name: 'IDOR probe' } }],
    }),
  undo: (a, s) =>
    builder.undo(a, { workspaceId: s.workspaceId, projectId: s.projectId, expectedRevision: 1 }),
  redo: (a, s) =>
    builder.redo(a, { workspaceId: s.workspaceId, projectId: s.projectId, expectedRevision: 1 }),
  acquireLock: (a, s) => builder.acquireLock(a, { workspaceId: s.workspaceId, projectId: s.projectId }),
  takeOverLock: (a, s) => builder.takeOverLock(a, { workspaceId: s.workspaceId, projectId: s.projectId }),
  releaseLock: (a, s) => builder.releaseLock(a, { workspaceId: s.workspaceId, projectId: s.projectId }),
  // P3 S6: the asset library.
  requestUpload: async (a, s) => {
    const r = await assets.requestUpload(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      fileName: 'probe.png',
      contentType: 'image/png',
      size: 100,
    });
    return { created: Boolean(r.assetId) };
  },
  finishUpload: async (a, s) => {
    const v = await assets.finishUpload(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      assetId: s.assetId,
    });
    return { id: v.id, status: v.status };
  },
  listAssets: async (a, s) => (await assets.list(a, s.workspaceId, s.projectId)).map((v) => v.id),
  describeAsset: async (a, s) => {
    const v = await assets.describe(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      assetId: s.assetId,
      alt: 'IDOR probe',
    });
    return { id: v.id };
  },
  hideAsset: (a, s) =>
    assets.hide(a, { workspaceId: s.workspaceId, projectId: s.projectId, assetId: s.assetId }),
  cropAsset: async (a, s) => {
    const v = await assets.crop(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      assetId: s.assetId,
      aspect: '1:1',
      x: 50,
      y: 50,
    });
    return { created: Boolean(v.id) };
  },
  // P3 S7a: publishing. Reads return ids and numbers only; publish goes to staging (the probe workspace's own draft).
  publishingStatus: async (a, s) => {
    const st = await publishing.status(a, s.workspaceId, s.projectId);
    return { staging: st.staging?.id ?? null, links: st.stagingLinks.map((l) => l.id) };
  },
  preflight: async (a, s) => {
    const p = await publishing.preflight(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      kind: 'live',
    });
    return { revision: p.revision, rules: p.checks.map((c) => c.rule) };
  },
  publish: async (a, s) => {
    const r = await publishing.publish(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      kind: 'staging',
      expectedRevision: 1,
      publishKey: crypto.randomUUID(),
    });
    return { published: Boolean(r.versionId) };
  },
  createStagingLink: async (a, s) => {
    const l = await publishing.createStagingLink(a, { workspaceId: s.workspaceId, projectId: s.projectId });
    return { created: Boolean(l.id) };
  },
  // P3 S10c: the probe site has no brand name, so the own call answers NO_REVIEW_NEEDED; a foreign id stays NOT_FOUND.
  requestBrandReview: (a, s) =>
    publishing.requestBrandReview(a, { workspaceId: s.workspaceId, projectId: s.projectId }),
  revokeStagingLink: (a, s) =>
    publishing.revokeStagingLink(a, { workspaceId: s.workspaceId, linkId: s.stagingLinkId }),
  // P3 S7b. Reads return ids and a flag only. The own version is a staging one, so the own rollback answers
  // ROLLBACK_TARGET and the own restore LOCK_REQUIRED (the probe holds no lock): what matters is that a foreign id
  // never gets past NOT_FOUND.
  versionHistory: async (a, s) => {
    const h = await publishing.history(a, { workspaceId: s.workspaceId, projectId: s.projectId });
    return h.versions.map((v) => v.id);
  },
  compareVersions: async (a, s) => {
    const c = await publishing.compare(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      from: s.siteVersionId,
      to: s.siteVersionId,
    });
    return { same: c.diff.same };
  },
  getVersion: async (a, s) => ({ id: (await publishing.getVersion(a, s.workspaceId, s.siteVersionId)).id }),
  rollback: (a, s) =>
    publishing.rollback(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      versionId: s.siteVersionId,
      expectedLiveVersionId: s.siteVersionId,
    }),
  restoreVersion: (a, s) =>
    builder.restoreVersion(a, {
      workspaceId: s.workspaceId,
      projectId: s.projectId,
      versionId: s.siteVersionId,
      expectedRevision: 1,
      changeId: crypto.randomUUID(),
    }),
  // P3 S8a. The feedback probe returns comment ids only.
  reviewFeedback: async (a, s) =>
    (await review.feedback(a, { workspaceId: s.workspaceId, projectId: s.projectId })).comments.map(
      (c) => c.id,
    ),
  replyToComment: async (a, s) => {
    const r = await review.reply(a, {
      workspaceId: s.workspaceId,
      commentId: s.reviewCommentId,
      body: 'IDOR reply',
    });
    return { replied: Boolean(r.replyId) };
  },
  resolveComment: (a, s) =>
    review.setResolved(a, { workspaceId: s.workspaceId, commentId: s.reviewCommentId, resolved: true }),
  // Asks for both tenants' image ids: only the images of the selected project may come back.
  renderAssets: async (a, s) => [
    ...(await assets.renderAssets(a, s.workspaceId, s.projectId, [A.own.assetId, B.own.assetId])).keys(),
  ],
};
const READS = new Set([
  'listPreviewLinks',
  'demoLink',
  'invitationLink',
  'resolveBySlug',
  'listMembers',
  'listInvitations',
  'getOverview',
  'unreadCount',
  'listProjects',
  'getProject',
  'listNotifications',
  'getPreferences',
  'projectNames',
  'listAuditLog',
  'listDeadLetters',
  'getDraft',
  'listAssets',
  'renderAssets',
  'publishingStatus',
  'preflight',
  'versionHistory',
  'compareVersions',
  'getVersion',
]);

const call = (method: string) => async (actor: string, s: Selectors) => {
  try {
    return await CALLS[method]!(actor, s);
  } catch (error) {
    if (error instanceof WorkspaceError) return { error: error.code };
    throw error;
  }
};

/** B as its owner sees it: name, deletion state, members with roles, open invitations. */
async function victimState() {
  const ctx = (await service.resolveBySlug(B.ownerId, B.own.slug))!;
  return {
    name: ctx.name,
    deletion: ctx.deletionScheduledFor,
    members: (await service.listMembers(B.ownerId, B.own.workspaceId)).map((m) => [m.membershipId, m.role]),
    invitations: (await service.listInvitations(B.ownerId, B.own.workspaceId)).map((i) => i.id),
    // S6: B's projects (status, name, contact), B's owner's inbox and preferences.
    projects: (await projects.listProjects(B.ownerId, B.own.workspaceId, { status: 'all' })).items.map(
      (p) => [p.id, p.name, p.status, p.clientName],
    ),
    inbox: (await notifications.listNotifications(B.ownerId, B.own.workspaceId)).items.map((n) => [
      n.id,
      n.readAt,
    ]),
    preferences: await notifications.getPreferences(B.ownerId, B.own.workspaceId),
    // P2 S8b: B's preview links and whether each is still active.
    previewLinks: (await templates.listPreviewLinks(B.ownerId, B.own.workspaceId)).map((l) => [
      l.id,
      l.status,
    ]),
    // P3 S3: B's draft (revision and content) and who holds its edit lock.
    draft: await builder
      .getDraft(B.ownerId, B.own.workspaceId, B.own.projectId)
      .then((d) => [d.revision, d.config.business.name, d.lock?.holderUserId ?? null]),
    // P3 S6: B's library (ids, alt text, status).
    assets: (await assets.list(B.ownerId, B.own.workspaceId, B.own.projectId)).map((v) => [
      v.id,
      v.alt,
      v.status,
    ]),
    // P3 S7a: B's versions, pointers and active staging links.
    publishing: await publishing
      .status(B.ownerId, B.own.workspaceId, B.own.projectId)
      .then((st) => [
        st.staging?.id ?? null,
        st.live?.id ?? null,
        st.recent.map((v) => v.id),
        st.stagingLinks.map((l) => l.id),
      ]),
  };
}

function serverActionExports(): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.next') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name)) {
        const source = readFileSync(path, 'utf8');
        if (!/['"]use server['"]/.test(source)) continue;
        if (!/^\s*['"]use server['"]/.test(source)) {
          throw new Error(
            `${relative(DASHBOARD, path)}: inline 'use server' functions must move to a server module`,
          );
        }
        for (const m of source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)) {
          found.set(m[1]!, relative(DASHBOARD, path));
        }
        if (/export\s+(?:const|let|default)\b/.test(source.replace(/export\s+(?:type|interface)\b/g, ''))) {
          throw new Error(
            `${relative(DASHBOARD, path)}: export server actions as named async functions only`,
          );
        }
      }
    }
  };
  walk(DASHBOARD);
  return found;
}

describe('server-action registry (completeness)', () => {
  it('every exported server action in apps/dashboard is registered, and nothing stale is', () => {
    const exported = serverActionExports();
    expect(exported.size, 'no server actions found: the scan is broken').toBeGreaterThan(0);
    expect([...exported.keys()].sort()).toEqual(Object.keys(SERVER_ACTIONS).sort());
  });

  it('every registered service method has a probe call, and every no-selector entry gives a reason', () => {
    for (const [name, reg] of Object.entries({ ...SERVER_ACTIONS, ...PAGE_LOADERS })) {
      if ('selectors' in reg) {
        expect(CALLS[reg.service], name).toBeTypeOf('function');
        expect(reg.selectors.length, name).toBeGreaterThan(0);
      } else {
        expect(reg.noSelector.length, name).toBeGreaterThan(20);
      }
    }
  });
});

const probes = Object.entries({ ...SERVER_ACTIONS, ...PAGE_LOADERS }).flatMap(([name, reg]) =>
  'selectors' in reg ? reg.selectors.map((selector) => ({ name, method: reg.service, selector })) : [],
);

describe('IDOR: server actions and page loaders, owner of A against workspace B', () => {
  it.each(probes)('$name via $selector', async ({ method, selector }) => {
    const report = await probeIdor({
      resource: `${method}.${selector}`,
      attacker: A.ownerId,
      foreignId: B.own[selector],
      ownId: A.own[selector],
      missingId: selector === 'slug' ? unique('missing') : undefined,
      operations: [
        {
          name: method,
          kind: READS.has(method) ? 'read' : 'write',
          run: (actor, id) => call(method)(actor, { ...A.own, [selector]: id }),
        },
      ],
      victimState,
    });
    expect(report.violations).toEqual([]);
    // Every foreign probe ends as NOT_FOUND or an empty result, never as FORBIDDEN (which would confirm existence).
    for (const r of report.results) expect(JSON.stringify(r.foreign)).not.toContain('FORBIDDEN');
  });
});
