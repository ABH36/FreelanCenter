/**
 * Phase 1 audit checkpoint (SRS 12): a user signs up, verifies the e-mail, creates a workspace and a project and
 * reaches its unique subdomain; a second user's workspace cannot see, list or modify the first's data through the
 * UI, the API (forged workspace id in a server action, audit export) or direct database access as `app_user`.
 */
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import sharp from 'sharp';
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { SITES_DOMAIN, SITES_PORT } from '../playwright.config';
import {
  addPastAiUsage,
  appPool,
  asTenant,
  authPool,
  makeSteppedUpAdmin,
  userIdByEmail,
} from './local-stack';

const PASSWORD = 'E2e-Local-Pass-0123456789';
const run = randomUUID().slice(0, 8);

interface Actor {
  email: string;
  slug: string;
  workspaceId: string;
  userId: string;
  context: BrowserContext;
  page: Page;
}

/** Sign-up -> verification link from the dev mailbox -> (auto sign-in) -> first workspace. */
async function onboard(browser: Browser, label: string): Promise<Actor> {
  const email = `e2e-${label}-${run}@example.test`;
  const slug = `e2e-${label}-${run}`;
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto('/sign-up');
  await page.getByLabel('Full name').fill(`E2E ${label} ${run}`);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  // Cloudflare's always-pass test key hands out a token on its own; the submit button enables with it.
  const submit = page.getByRole('button', { name: 'Create account' });
  await expect(submit).toBeEnabled({ timeout: 60_000 });
  await submit.click();
  // DG-44: on a cold development server the first sign-up also compiles the auth route it calls.
  await expect(page.getByText(email)).toBeVisible({ timeout: 60_000 });

  // The capture inbox is per dev server; the link is the only way to verify (FR-AUTH-01).
  await page.goto('/dev/mailbox');
  const row = page
    .getByTestId('mail')
    .filter({ has: page.getByTestId('mail-to').filter({ hasText: email }) });
  const link = await row.first().getByTestId('mail-link').getAttribute('href');
  expect(link).toContain('/api/auth/verify-email');
  await page.goto(link as string);

  // Verified accounts are signed in on return; the first screen is the workspace creator.
  await expect(page.getByRole('heading', { name: 'Create your first workspace' })).toBeVisible();
  await page.getByLabel('Workspace name').fill(`Agency ${label} ${run}`);
  await page.getByLabel('Web address').fill(slug);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(`**/w/${slug}**`);

  const auth = authPool();
  const userId = await userIdByEmail(auth, email);
  // P3 S10b (FR-ABU-02): an account under 24 hours old publishes to Live at most 3 times; this journey publishes
  // more often, so its accounts are made older (the limit itself is covered by the workspaces suite).
  await auth.query("UPDATE identity.users SET created_at = now() - interval '2 days' WHERE id = $1", [
    userId,
  ]);
  await auth.end();
  await page.goto(`/w/${slug}/projects/new`);
  const workspaceId = await page.locator('input[name="workspaceId"]').first().inputValue();
  return { email, slug, workspaceId, userId, context, page };
}

test.describe.configure({ mode: 'serial' });

let a: Actor;
let b: Actor;
let projectName: string;
let projectId: string;
let hostname: string;

test.beforeAll(async ({ browser, request }) => {
  // Development servers compile a route on its first request and reload open pages while doing so. Warm the
  // routes the journey needs, so the sign-up form is not reloaded under the browser while it waits for its token.
  test.setTimeout(300_000);
  for (const path of ['/sign-up', '/sign-in', '/dev/mailbox', '/api/auth/ok']) await request.get(path);
  await request.get(`http://127.0.0.1:${SITES_PORT}/api/health`);
  // DG-44: a plain request does not load the page's scripts, so open the form once in a browser as well.
  const warm = await browser.newPage();
  await warm.goto('/sign-up', { timeout: 120_000 });
  await expect(warm.getByRole('button', { name: 'Create account' })).toBeEnabled({ timeout: 120_000 });
  await warm.close();
  a = await onboard(browser, 'a');
  b = await onboard(browser, 'b');
});

test.afterAll(async () => {
  await a?.context.close();
  await b?.context.close();
});

test('user A creates a project that gets a unique platform address', async () => {
  projectName = `Gym ${run}`;
  await a.page.goto(`/w/${a.slug}/projects/new`);
  await a.page.getByLabel('Business name').fill(projectName);
  await a.page.getByRole('button', { name: 'Create project' }).click();
  await a.page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);
  projectId = /\/projects\/([0-9a-f-]{36})$/.exec(a.page.url())?.[1] as string;
  hostname = (await a.page.getByTestId('project-address').innerText()).trim();
  expect(hostname.endsWith(`.${SITES_DOMAIN}`)).toBe(true);
});

test('the subdomain serves the placeholder; an unknown host does not', async ({ page }) => {
  // Plain DNS for *.localhost is not guaranteed in every runner; the Host header is what the app routes on.
  const visit = (host: string) =>
    page.request.get(`http://127.0.0.1:${SITES_PORT}/`, {
      headers: { host: `${host}:${SITES_PORT}` },
      maxRedirects: 0,
    });
  const known = await visit(hostname);
  expect(known.status()).toBe(200);
  expect(known.headers()['x-content-type-options']).toBe('nosniff');
  const unknown = await visit(`nobody-${run}.${SITES_DOMAIN}`);
  expect(unknown.status()).toBe(404);
  // The visitor page never names the workspace, the project or the tenant (data minimisation).
  const body = await known.text();
  expect(body).not.toContain(projectName);
  expect(body).not.toContain(a.slug);
});

test("UI: user B cannot open, list or search A's data", async () => {
  for (const path of [
    `/w/${a.slug}`,
    `/w/${a.slug}/projects`,
    `/w/${a.slug}/projects/${projectId}`,
    `/w/${a.slug}/projects/${projectId}/editor`,
    `/w/${a.slug}/members`,
    `/w/${a.slug}/audit`,
    `/w/${a.slug}/settings`,
  ]) {
    const response = await b.page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
  // B's own list holds nothing of A's, whatever B searches for.
  await b.page.goto(`/w/${b.slug}/projects?q=${encodeURIComponent(projectName)}`);
  await expect(b.page.getByText(projectName)).toHaveCount(0);
  // The same project id under B's own workspace is a missing id, not a forbidden one.
  const own = await b.page.goto(`/w/${b.slug}/projects/${projectId}`);
  expect(own?.status()).toBe(404);
  // No B page names A.
  await b.page.goto('/');
  await expect(b.page.getByText(a.slug)).toHaveCount(0);
});

test("API: B's requests with A's ids are refused and change nothing", async () => {
  const exported = await b.context.request.get(`/w/${a.slug}/audit/export`);
  expect(exported.status()).toBe(404);

  // A forged server action: B's own form, with the hidden workspace id swapped for A's (never trusted, SEC-01).
  await b.page.goto(`/w/${b.slug}/projects/new`);
  await b.page
    .locator('input[name="workspaceId"]')
    .first()
    .evaluate((el, id) => {
      (el as unknown as { value: string }).value = id;
    }, a.workspaceId);
  await b.page.getByLabel('Business name').fill(`Forged ${run}`);
  await b.page.getByRole('button', { name: 'Create project' }).click();
  await expect(b.page.getByRole('alert').first()).toBeVisible();
  expect(b.page.url()).not.toMatch(/\/projects\/[0-9a-f-]{36}$/);

  // A's data is unchanged: the project under its own name, and nothing the forgery tried to add.
  await a.page.goto(`/w/${a.slug}/projects`);
  await expect(a.page.getByText(projectName)).toBeVisible();
  await expect(a.page.getByText(`Forged ${run}`)).toHaveCount(0);
});

test("SQL: as app_user, B's context sees, changes and deletes nothing of A's", async () => {
  const app = appPool();
  try {
    // Honest context: B's workspace, B's id. A's project is invisible and immutable.
    await asTenant(app, b.workspaceId, b.userId, async (c) => {
      const seen = await c.query('SELECT count(*)::int AS n FROM app.projects WHERE id = $1', [projectId]);
      expect(seen.rows[0].n).toBe(0);
      const all = await c.query('SELECT workspace_id FROM app.projects');
      expect(all.rows.every((r: { workspace_id: string }) => r.workspace_id === b.workspaceId)).toBe(true);
      const upd = await c.query(`UPDATE app.projects SET name = 'pwned' WHERE id = $1`, [projectId]);
      expect(upd.rowCount).toBe(0);
      const ws = await c.query('SELECT count(*)::int AS n FROM app.workspaces WHERE id = $1', [
        a.workspaceId,
      ]);
      expect(ws.rows[0].n).toBe(0);
    });
    // app_user holds no DELETE on projects at all (soft delete only): refused by privilege, before any row is read.
    await expect(
      asTenant(app, a.workspaceId, a.userId, (c) =>
        c.query('DELETE FROM app.projects WHERE id = $1', [projectId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // The database boundary is the workspace id; membership is proven server-side before a TenantScope exists
    // (packages/db/src/client.ts), which the forged server action above exercises.
    // Control: A's own context does see the project, so the zeros above are isolation, not an empty table.
    await asTenant(app, a.workspaceId, a.userId, async (c) => {
      const seen = await c.query('SELECT name FROM app.projects WHERE id = $1', [projectId]);
      expect(seen.rows[0]?.name).toBe(projectName);
    });
  } finally {
    await app.end();
  }
});

test("A's audit log shows the events of the journey", async () => {
  await a.page.goto(`/w/${a.slug}/audit`);
  await expect(a.page.getByText(/project\.created/).first()).toBeVisible();
});

// P4 S2 (FR-AI-04): the owner sees the month's credits; another workspace's page does not exist for B.
test('A sees the AI credits of the workspace; B cannot open that page', async () => {
  await a.page.goto(`/w/${a.slug}`);
  await a.page.getByRole('link', { name: 'AI credits' }).click();
  await expect(a.page.getByRole('heading', { name: 'AI credits', level: 1 })).toBeVisible();
  await expect(a.page.getByTestId('ai-credits-available')).toHaveText('200 credits');
  await expect(a.page.getByText('No AI requests yet.')).toBeVisible();
  // P4 S7: the usage of a month, here an earlier one.
  const months = a.page.getByRole('navigation', { name: 'Month' });
  await expect(months.getByRole('link')).toHaveCount(6);
  await months.getByRole('link').nth(1).click();
  await expect(a.page).toHaveURL(/ai-credits\?month=\d{4}-\d{2}$/);
  await expect(months.getByRole('link').nth(1)).toHaveAttribute('aria-current', 'page');
  await expect(a.page.getByTestId('ai-usage')).toContainText('No AI requests in this month.');
  const foreign = await b.page.goto(`/w/${a.slug}/ai-credits`);
  expect(foreign?.status()).toBe(404);
});

// P2 S6b (FR-TPL-09): a freelancer makes a preview link in the dashboard and a prospect, with no account and no
// cookies, opens it on the preview host and clicks through the template.
test('A shares a template preview; a prospect opens it without signing in and stays inside the link', async ({
  browser,
}) => {
  await a.page.goto(`/w/${a.slug}/templates`);
  const card = a.page.locator('li', { has: a.page.getByRole('heading', { name: 'Gym Bold' }) });
  await card.getByLabel('Business name').fill('Sharma Fitness');
  await card.getByRole('button', { name: 'Create preview link' }).click();
  const link = await card.getByLabel('Preview link').inputValue();
  expect(link).toMatch(/^http:\/\/preview\.sites\.localhost:3001\/p\/v1\.[\w-]+\.[\w-]+$/);

  // The prospect: a brand-new browser context (no cookies, no session of A).
  const prospect = await browser.newContext();
  try {
    const page = await prospect.newPage();
    // Runs in the browser: collects Content-Security-Policy violations (a string, because this package has no DOM types).
    await page.addInitScript(
      "document.addEventListener('securitypolicyviolation', (e) => { (globalThis.__v ??= []).push(e.violatedDirective); });",
    );
    const res = await page.goto(link);
    expect(res?.status()).toBe(200);
    expect(res?.headers()['x-robots-tag']).toBe('noindex, nofollow');
    await expect(page.locator('.pb-banner')).toContainText('Website preview for "Sharma Fitness"');
    await expect(page.locator('.pb-brand').first()).toHaveText('Sharma Fitness');
    // P3 S9b (DG-37 (h)): the token left the address at once; in-site links stay inside the preview's clean path.
    await expect(page).toHaveURL(/\/preview\/[0-9a-f-]{36}$/);
    await page.getByRole('link', { name: 'Pricing' }).first().click();
    await expect(page).toHaveURL(/\/preview\/[0-9a-f-]{36}#pricing$/);
    // No Content-Security-Policy violation was reported while the page and the click ran.
    expect(await page.evaluate(() => (globalThis as unknown as { __v?: string[] }).__v ?? [])).toEqual([]);
    // Only the link cookie: HttpOnly, SameSite=Lax, limited to this one preview's path.
    const cookies = await prospect.cookies();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({ name: 'link', httpOnly: true, sameSite: 'Lax' });
    expect(cookies[0]?.path).toMatch(/^\/preview\/[0-9a-f-]{36}$/);

    // A one-character edit of the link is refused.
    const bad = await page.goto(link.replace(/(\/p\/.{12})./, '$1X'));
    expect(bad?.status()).toBe(404);
  } finally {
    await prospect.close();
  }
});

// P2 S8b (FR-TPL-09): the freelancer turns a link off; the prospect then sees it was withdrawn.
test('A turns a preview link off; the prospect sees it withdrawn, and a link that stays on keeps working', async ({
  browser,
}) => {
  await a.page.goto(`/w/${a.slug}/templates`);
  const card = a.page.locator('li', { has: a.page.getByRole('heading', { name: 'Taxi Quick' }) });
  const box = card.getByLabel('Preview link');
  const make = async (name: string) => {
    // The link box keeps showing the previous link until the new one arrives: wait for it to change.
    const before = (await box.count()) > 0 ? await box.inputValue() : '';
    await card.getByLabel('Business name').fill(name);
    await card.getByRole('button', { name: 'Create preview link' }).click();
    await expect(box).toBeVisible();
    await expect(box).not.toHaveValue(before);
    return await box.inputValue();
  };
  const toTurnOff = await make('Revoke Me Travels');
  const staysOn = await make('Keep Me Travels');

  // The list shows the links, newest first: the second row is the link made first.
  await expect(a.page.getByText('Active').first()).toBeVisible();
  const turnOffButtons = a.page.getByRole('button', { name: 'Turn off' });
  // Wait for the list to show all three links (the Gym link of the journey above and these two): until then a
  // click could land on a different row.
  await expect(turnOffButtons).toHaveCount(3);
  await turnOffButtons.nth(1).click(); // the older of the two: the first link made
  // An in-page confirmation (not the browser's confirm()): it names what will happen.
  const dialog = a.page.getByRole('dialog');
  await expect(dialog).toContainText('Turn off the link for Revoke Me Travels');
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  // Exact: the panel's footnote also contains the words "turned off", which would match at once.
  await expect(a.page.getByText('Turned off', { exact: true })).toHaveCount(1);

  const prospect = await browser.newContext();
  try {
    const page = await prospect.newPage();
    const gone = await page.goto(toTurnOff);
    expect(gone?.status()).toBe(410);
    await expect(page.getByRole('heading', { name: 'This preview link was withdrawn' })).toBeVisible();
    expect(await page.content()).not.toContain('Revoke Me Travels');
    const alive = await page.goto(staysOn);
    expect(alive?.status()).toBe(200);
    await expect(page.locator('.pb-brand').first()).toHaveText('Keep Me Travels');
  } finally {
    await prospect.close();
  }
});

test('the audit log names preview-link events, and the stored log holds neither the link nor the prospect', async () => {
  await a.page.goto(`/w/${a.slug}/audit`);
  await expect(a.page.getByText(/template\.preview_link\.created/).first()).toBeVisible();
  await expect(a.page.getByText(/template\.preview_link\.revoked/).first()).toBeVisible();
  // The page names the target for the people allowed to read it (joined from the workspace's own link list)...
  await expect(a.page.getByText(/link for Revoke Me Travels/).first()).toBeVisible();
  expect(await a.page.content()).not.toMatch(/\/p\/v1\./);
  // ...but the audit records themselves (the export) never contain the prospect or the link.
  const csv = await (await a.context.request.get(`/w/${a.slug}/audit/export`)).text();
  expect(csv).toContain('template.preview_link.revoked');
  expect(csv).not.toContain('Revoke Me Travels');
  expect(csv).not.toContain('Sharma Fitness');
  expect(csv).not.toMatch(/\/p\/v1\./);
});

// P3 S3 (FR-PRJ-01, FR-BLD-01/02/06): the editor. A starts the project's site from a template, edits the business name,
// sees it autosaved and in the live preview, and undoes it. The preview is rendered by the dashboard (Owner decision
// 2026-11-15) and may be framed by the dashboard only; no other dashboard page may be framed at all.
test('A starts the site from a template, edits it with autosave and live preview, and undoes the change', async () => {
  test.setTimeout(180_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}`);
  await page.getByRole('link', { name: 'Edit site' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a template' })).toBeVisible();
  await page.getByRole('button', { name: 'Start with Gym Bold' }).click();
  await page.waitForURL(/\/editor$/);
  await expect(page.getByRole('heading', { name: 'Business details', level: 2 })).toBeVisible();

  const preview = page.frameLocator('iframe[title="Site preview"]');
  await expect(preview.locator('h1').first()).toBeVisible();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const before = await name.inputValue();
  const renamed = `Pulse ${run}`;
  // The lock is taken on open; editing is enabled once the heartbeat confirms it.
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await name.fill(renamed);
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(preview.getByText(renamed).first()).toBeVisible();

  // Phone, tablet and desktop lay the site out at different widths, scaled to fit (extension check 2026-11-15).
  const frame = page.getByTestId('preview-frame');
  for (const [device, width] of [
    ['Phone', '390'],
    ['Tablet', '820'],
    ['Desktop', '1280'],
  ] as const) {
    await page.getByRole('button', { name: device }).click();
    await expect(frame).toHaveAttribute('data-device-width', width);
  }

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('save-status')).toHaveText(/^Undone/, { timeout: 30_000 });
  await expect(name).toHaveValue(before);
  await expect(preview.getByText(before).first()).toBeVisible();
});

// P3 S9a (DG-39 (b)): a deployment replaced the build while the editor was open. Every server action call then
// answers "not found" (as the new build does for the old page's action ids): the save must not hang on "Saving…";
// editing stops and the reload notice shows. After the reload the draft still has the saved content.
test('after a deployment, an open editor asks for a reload instead of failing to save silently', async () => {
  test.setTimeout(120_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  const before = await name.inputValue();

  const stale = async (route: Route) => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action'])
      return route.fulfill({ status: 404, headers: { 'x-nextjs-action-not-found': '1' }, body: '' });
    return route.fallback();
  };
  await page.route('**/*', stale);
  // Any server action can be the first to meet the new build: the edit's save, or one the editor makes by itself
  // (the lock renewal, or a re-render in the development server). In the second case editing has already stopped
  // and the field is disabled, so the edit is only attempted while the field still takes input (CI 2026-11-20).
  const edited = await name
    .fill(`Lost ${run}`, { timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  const notice = page.getByTestId('stale-build');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText('A new version of the dashboard is available');
  if (edited) await expect(page.getByTestId('save-status')).toHaveText('Not saved');
  await expect(page.getByTestId('save-status')).not.toHaveText('Saving…');
  await expect(name).toBeDisabled();

  await page.unroute('**/*', stale);
  await notice.getByRole('button', { name: 'Reload' }).click();
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId('stale-build')).toHaveCount(0);
  await expect(name).toHaveValue(before);
});

// P3 S9b (DG-39 (d)): the S9a production check saw a first click on "Publish" right after the editor loaded do
// nothing. Reproduced here in the full journey (CPU slowed 6x, clicked as soon as the button exists): a click before
// React hydrated the page was lost. The menu now stays disabled until the page is hydrated, so the click waits.
test('the editor menu answers the first click right after the page loads', async () => {
  test.setTimeout(60_000);
  const page = a.page;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  try {
    await page.goto(`/w/${a.slug}/projects/${projectId}/editor`, { waitUntil: 'commit' });
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Publish to', { exact: true })).toBeVisible({ timeout: 15_000 });
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
});

// P3 S9e (DG-40 (a)): the page settings save with a button. Text not saved yet says "Unsaved changes", is saved when
// another part opens (a refused save keeps the person there), and leaving the page asks first.
test('page settings: unsaved text is flagged, saved before another part opens, and leaving asks first', async () => {
  test.setTimeout(120_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  // Whether the page would ask before it is left (the browser shows its own "Leave site?" question).
  const asksBeforeLeaving = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      (globalThis as unknown as EventTarget).dispatchEvent(event);
      return event.defaultPrevented;
    });

  await nav.getByRole('button', { name: 'Home page settings' }).click();
  const title = page.getByRole('textbox', { name: 'Search title' });
  await expect(title).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText(/If left empty, the site shows: "/)).toBeVisible();
  const before = await title.inputValue();
  expect(await asksBeforeLeaving()).toBe(false);

  await title.fill(`Unsaved ${run}`);
  await expect(status).toHaveText('Unsaved changes');
  expect(await asksBeforeLeaving()).toBe(true);

  // Opening another part saves it first.
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(page.getByRole('heading', { name: 'Business details', level: 2 })).toBeVisible({
    timeout: 30_000,
  });
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  expect(await asksBeforeLeaving()).toBe(false);
  await nav.getByRole('button', { name: 'Home page settings' }).click();
  await expect(title).toHaveValue(`Unsaved ${run}`);

  // A text the server refuses is not saved and the page settings stay open.
  await title.fill('Bad <b> title');
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(title).toBeVisible();
  await expect(title).toHaveValue('Bad <b> title');
  await expect(status).toHaveText('Unsaved changes');
  const reason = page.getByRole('alert').filter({ hasText: /HTML markup is not allowed/ });
  await expect(reason).toBeVisible();

  // Back to the saved text: the reason goes and the status says so (S9e production check 2026-11-29: the box stayed
  // and the status was blank).
  await title.fill(`Unsaved ${run}`);
  await expect(reason).toHaveCount(0);
  await expect(status).toHaveText('All changes saved');

  // Then Undo restores the title from before this test.
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(page.getByRole('heading', { name: 'Business details', level: 2 })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Home page settings' }).click();
  await expect(title).toHaveValue(before);
});

// P3 S4 (FR-BLD-03): sections and pages. Every change is one validated, undoable change set.
test('A adds, duplicates, moves, hides and deletes a section, and adds, deletes and restores a page', async () => {
  test.setTimeout(240_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  const saved = () => expect(status).toHaveText(/all changes saved/i, { timeout: 30_000 });
  await expect(nav.getByRole('button', { name: /Add section to Home/ })).toBeEnabled({ timeout: 30_000 });

  // Add a FAQ section with placeholder content; it opens and shows in the preview. Gym Bold already has one.
  const faqs = nav.getByRole('button', { name: /^Faq/ });
  const existing = await faqs.count();
  await nav.getByRole('button', { name: /Add section to Home/ }).click();
  await nav.getByLabel('Block').selectOption({ label: 'Faq' });
  await nav.getByRole('button', { name: 'Add faq' }).click();
  await saved();
  // DG-64: with two sections of one kind on the page, the heading tells them apart, in the menu and above the form.
  await expect(page.getByRole('heading', { name: 'Faq (Questions)', level: 2, exact: true })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Faq (Questions before you join)', exact: true })).toHaveCount(
    1,
  );
  await expect(nav.getByRole('button', { name: 'Faq (Questions)', exact: true })).toHaveCount(1);
  const preview = page.frameLocator('iframe[title="Site preview"]');
  await expect(preview.getByText('A common question?').first()).toBeVisible();
  await expect(faqs).toHaveCount(existing + 1);

  // Duplicate, move up, hide, then delete the copy.
  await page.getByRole('button', { name: 'Duplicate section', exact: true }).click();
  await saved();
  await expect(faqs).toHaveCount(existing + 2);
  // The copy has the same heading, so both are numbered.
  await expect(page.getByRole('heading', { name: 'Faq 3', level: 2, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Move section up', exact: true }).click();
  await saved();
  await page.getByRole('button', { name: 'Hide section', exact: true }).click();
  await saved();
  await expect(nav.getByRole('button', { name: 'Faq 2 (hidden)', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete section', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, delete section' }).click();
  await saved();
  await expect(faqs).toHaveCount(existing + 1);
  await expect(nav.getByRole('button', { name: 'Faq (Questions)', exact: true })).toHaveCount(1);

  // Add a page: it is linked from the site navigation. Delete it, then undo the deletion.
  await nav.getByRole('button', { name: '+ Add page' }).click();
  await nav.getByLabel('New page name').fill('Offers');
  await nav.getByRole('button', { name: 'Add page', exact: true }).click();
  await saved();
  await expect(page.getByRole('heading', { name: 'Page: Offers' })).toBeVisible();
  await expect(preview.getByRole('link', { name: 'Offers' }).first()).toBeAttached();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, delete page' }).click();
  await saved();
  await expect(nav.getByRole('button', { name: /^Offers/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  await expect(nav.getByRole('button', { name: /^Offers/ })).toHaveCount(1);

  // The home page cannot be deleted.
  await nav.getByRole('button', { name: /^Home/ }).click();
  await expect(page.getByText('The home page cannot be deleted.')).toBeVisible();
});

// P3 S5 (FR-BLD-04): the theme editor. A palette passes contrast; a hard-to-read colour shows a warning but still saves.
test('A changes the theme with a palette, gets a contrast warning for a bad colour, and undoes both', async () => {
  test.setTimeout(180_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await expect(nav.getByRole('button', { name: 'Theme', exact: true })).toBeVisible();
  await nav.getByRole('button', { name: 'Theme', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Theme', level: 2 })).toBeVisible();
  const primary = page.getByRole('textbox', { name: /^Primary ·/ });
  await expect(primary).toBeEnabled({ timeout: 30_000 });
  const before = await primary.inputValue();

  await page.getByRole('button', { name: 'Deep blue' }).click();
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(primary).toHaveValue('#1D4ED8');
  await expect(page.getByText('All colour pairs are easy to read (WCAG AA).')).toBeVisible();

  // White text on the white background: warned, still saved.
  const text = page.getByRole('textbox', { name: /^Text ·/ });
  await text.fill('#FFFFFF');
  await expect(page.getByText('Hard to read for some visitors:')).toBeVisible();
  await expect(page.getByText(/text on background: 1:1/)).toBeVisible();
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });

  // It survives a reload, then two undos bring back the template's colours.
  await page.reload();
  await nav.getByRole('button', { name: 'Theme', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /^Text ·/ })).toHaveValue('#FFFFFF');
  await expect(page.getByRole('textbox', { name: /^Primary ·/ })).toBeEnabled({ timeout: 30_000 });
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  }
  await expect(page.getByRole('textbox', { name: /^Primary ·/ })).toHaveValue(before);
});

// P4 S8 (FR-AI-08 without AI): the theme's colours from a logo file, read in the browser and sent nowhere.
test('A takes the theme colours from a logo; nothing changes before the choice, and the file stays on the device', async () => {
  test.setTimeout(180_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await expect(nav.getByRole('button', { name: 'Theme', exact: true })).toBeEnabled({ timeout: 30_000 });
  await nav.getByRole('button', { name: 'Theme', exact: true }).click();
  const primary = page.getByRole('textbox', { name: /^Primary ·/ });
  await expect(primary).toBeEnabled({ timeout: 30_000 });
  const before = await primary.inputValue();
  const file = page.getByLabel(/^Choose (a|another) logo$/);
  const sets = page.getByRole('list', { name: 'Colour sets from your logo' });

  // Not a picture, and a format browsers do not all read: said plainly.
  await file.setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not a picture'),
  });
  await expect(page.getByRole('alert').filter({ hasText: 'could not be opened as a picture' })).toBeVisible();
  await file.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a PNG, JPEG or WebP file.' })).toBeVisible();
  await expect(sets).toHaveCount(0);

  // A yellow sign with a blue bar on white paper. Every request from here to the choice is watched.
  const bar = await sharp({ create: { width: 600, height: 80, channels: 3, background: '#1D4ED8' } })
    .png()
    .toBuffer();
  const logo = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#FFFFFF' } })
    .composite([
      {
        input: await sharp({ create: { width: 600, height: 200, channels: 3, background: '#FFD60A' } })
          .png()
          .toBuffer(),
        left: 100,
        top: 40,
      },
      { input: bar, left: 100, top: 260 },
    ])
    .png()
    .toBuffer();
  const sent: string[] = [];
  const watch = (r: { method(): string; url(): string; postDataBuffer(): Buffer | null }) => {
    if (r.method() !== 'GET' && (r.postDataBuffer()?.includes('sign.png') || /59090/.test(r.url())))
      sent.push(r.url());
  };
  page.on('request', watch);
  await file.setInputFiles({ name: 'sign.png', mimeType: 'image/png', buffer: logo });
  await expect(sets.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('img', { name: 'Your logo, sign.png' })).toBeVisible();
  await expect(page.getByText('#FFD60A', { exact: true })).toBeVisible();
  await expect(page.getByText('#1D4ED8', { exact: true })).toBeVisible();
  const white = sets.getByRole('listitem').filter({ hasText: 'White background' });
  await expect(white).toContainText('One logo colour is darker here than in the logo');
  await expect(primary).toHaveValue(before);
  const axe = await new AxeBuilder({ page })
    .exclude('iframe[title="Site preview"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  // Chosen with the keyboard: saved, shown in the preview, easy to read; Undo brings the old colours back.
  await sets.getByRole('button', { name: 'Use Dark background' }).focus();
  await page.keyboard.press('Enter');
  await expect(primary).toHaveValue('#FFD60A');
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(sets.getByRole('button', { name: 'Dark background is in use' })).toBeDisabled();
  await expect(page.getByText('All colour pairs are easy to read (WCAG AA).')).toBeVisible();
  const background = await page.getByRole('textbox', { name: /^Background ·/ }).inputValue();
  const rgb = [1, 3, 5].map((n) => Number.parseInt(background.slice(n, n + 2), 16)).join(', ');
  await expect(page.frameLocator('iframe[title="Site preview"]').locator('.pb-root').first()).toHaveCSS(
    'background-color',
    `rgb(${rgb})`,
    { timeout: 30_000 },
  );
  page.off('request', watch);
  expect(sent).toEqual([]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  await expect(primary).toHaveValue(before);
});

// P3 S6 (FR-BLD-05, SEC-08): the image library. A photo is uploaded straight to storage with a signed URL, checked and
// re-encoded by the server (WebP widths, no metadata), chosen as the logo and shown in the preview from the asset
// origin. A file that only pretends to be a photo is refused with the server's reason.
test('A uploads and crops a photo, uses it as the logo with alt text, and a fake photo is refused', async () => {
  test.setTimeout(180_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await nav.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Images', level: 2 })).toBeVisible();

  const photo = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: { r: 225, g: 29, b: 46 } },
  })
    .jpeg()
    .withExif({ IFD0: { Artist: 'E2E Owner' } })
    .toBuffer();
  const upload = page.getByLabel('Upload image');
  await upload.setInputFiles({ name: `pulse-logo-${run}.jpg`, mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByText(`pulse-logo-${run}.jpg is ready.`)).toBeVisible({ timeout: 60_000 });
  const library = page.getByRole('list', { name: 'Images in this project' });
  await expect(library.getByRole('listitem').filter({ hasText: `pulse-logo-${run}.jpg` })).toHaveCount(1);

  // S6 part 2: crop it to 16:9; the crop is a new image and the original stays.
  await library.getByRole('button', { name: `Crop pulse-logo-${run}.jpg` }).click();
  await library.getByLabel('Shape').selectOption('16:9');
  await library.getByRole('button', { name: 'Save as new image' }).click();
  await expect(library.getByText(`Saved as pulse-logo-${run} (16:9).webp.`)).toBeVisible({ timeout: 60_000 });
  await expect(library.getByRole('listitem').filter({ hasText: `pulse-logo-${run}` })).toHaveCount(2);

  // An SVG with a script, named and typed as a JPEG: the server sniffs it and refuses it.
  await upload.setInputFiles({
    name: 'not-a-photo.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  });
  await expect(page.getByRole('alert').filter({ hasText: 'Only JPEG, PNG and WebP' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(library.getByRole('listitem').filter({ hasText: 'not-a-photo.jpg' })).toHaveCount(0);

  // Choose it as the logo; the description starts from the file name and is edited.
  await nav.getByRole('button', { name: 'Business details' }).click();
  // Gym Bold ships a placeholder logo, so the field offers "Change image" (an empty one says "Choose image").
  const logoButton = page.getByRole('button', { name: /^(Choose|Change) image\s*:\s*Logo$/ });
  const alt = page.getByRole('textbox', { name: 'Describe the image for people who cannot see it' });
  const templateAlt = (await alt.count()) > 0 ? await alt.inputValue() : null;
  await expect(logoButton).toBeEnabled({ timeout: 30_000 });
  await logoButton.click();
  await page.getByRole('button', { name: `Use pulse-logo-${run}.jpg` }).click();
  await expect(alt).toHaveValue(`Pulse logo ${run}`);
  await alt.fill('Pulse Fitness logo');
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });

  // The preview shows the logo from the asset origin in pre-generated widths, with the alt text.
  const preview = page.frameLocator('iframe[title="Site preview"]');
  const logo = preview.getByRole('img', { name: 'Pulse Fitness logo' }).first();
  await expect(logo).toBeVisible({ timeout: 30_000 });
  const src = await logo.getAttribute('src');
  expect(src).toMatch(
    /^http:\/\/127\.0\.0\.1:59090\/assets\/ws\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{22}\/400\.webp$/,
  );
  const variant = await page.request.get(src!);
  expect(variant.headers()['content-type']).toBe('image/webp');
  expect((await variant.body()).includes('E2E Owner')).toBe(false);
  const csp = (await page.request.get(`/editor-preview/${a.slug}/${projectId}`)).headers()[
    'content-security-policy'
  ];
  expect(csp).toContain("img-src 'self' data: http://127.0.0.1:59090");

  // Undo brings back the template's logo (or no logo); the photo is no longer shown.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  if (templateAlt === null) await expect(alt).toHaveCount(0);
  else await expect(alt).toHaveValue(templateAlt);
  await expect(preview.getByRole('img', { name: 'Pulse Fitness logo' })).toHaveCount(0);
});

// P3 S7a (FR-PUB-01/02/04): publishing. Staging with warnings, a review link a client opens without an account, Live
// refused while the template's demo contact details are on the site, then Live after they are replaced: the
// subdomain serves the published version at once (host-cache invalidation) and the review link can be turned off.
test('A publishes to Staging, shares a review link, fixes the demo details, publishes Live and turns the link off', async () => {
  test.setTimeout(240_000);
  const page = a.page;
  const visit = async (url: string) => {
    const u = new URL(url);
    const send = (path: string, cookie?: string) =>
      page.request.get(`http://127.0.0.1:${SITES_PORT}${path}`, {
        headers: { host: `${u.hostname}:${SITES_PORT}`, ...(cookie ? { cookie } : {}) },
        maxRedirects: 0,
      });
    const first = await send(u.pathname);
    if (first.status() !== 303) return first;
    // P3 S9b (DG-37 (h)): the token path hands over to the clean path; the token travels in the link cookie.
    const location = first.headers()['location'] as string;
    expect(location).toMatch(/^\/review\/[0-9a-f-]{36}$/);
    return send(location, (first.headers()['set-cookie'] as string).split(';')[0]);
  };
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Publish', level: 2 })).toBeVisible();
  await expect(page.getByTestId('publish-live')).toHaveText('Not published yet');

  // Staging: the demo details are only a warning.
  const checks = page.getByRole('list', { name: 'Checks' });
  await expect(checks.getByText(/The template's sample/)).toBeVisible({ timeout: 30_000 });
  await expect(checks.getByText('Must fix:')).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish to Staging' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Published version 1 to Staging/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('publish-staging')).toHaveText(/^Version 1 · /);

  // A review link: no account, banner, noindex.
  await page.getByRole('button', { name: 'Create review link' }).click();
  const open = page.getByRole('link', { name: 'Open' }).first();
  await expect(open).toBeVisible({ timeout: 30_000 });
  const reviewUrl = (await open.getAttribute('href'))!;
  expect(reviewUrl).toMatch(/^http:\/\/preview\.sites\.localhost:3001\/s\/s1\./);
  const review = await visit(reviewUrl);
  expect(review.status()).toBe(200);
  expect(review.headers()['x-robots-tag']).toBe('noindex, nofollow');
  expect(await review.text()).toContain('This is not the live website.');

  // Live: the same demo details block it.
  // DG-47 (production check 2026-12-25): while the Live checks are on their way (held back here for 3 s), the
  // Staging list is not shown under the Live heading and "Publish to Live" stays disabled.
  const slowActions = async (route: Route) => {
    if (route.request().headers()['next-action']) await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.fallback();
  };
  await page.route('**/*', slowActions);
  await page.getByText('Live (public website)').click();
  await expect(page.getByRole('heading', { name: 'Checks before publishing to Live' })).toBeVisible();
  await expect(page.getByText('Checking…')).toBeVisible();
  await expect(checks).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  await page.unroute('**/*', slowActions);
  await expect(checks.getByText('Must fix:').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  // The greyed-out button says why (extension check 2026-11-16).
  await expect(page.getByTestId('publish-blocked-reason')).toHaveText(
    /^Fix the items? marked "Must fix" above to publish to Live\.$/,
  );

  // Replace the demo name and phone, then Live passes.
  await nav.getByRole('button', { name: 'Business details' }).click();
  const liveName = `Pulse Live ${run}`;
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await name.fill(liveName);
  // Optional fields are labelled "Phone(optional)" and so on.
  // DG-48 (usability test 2026-12-25): a refused number is named at its field; spaces and dashes are fine.
  const phone = page.getByRole('textbox', { name: 'Phone(optional)', exact: true });
  await phone.fill('call me');
  await expect(phone).toHaveAttribute('aria-invalid', 'true', { timeout: 30_000 });
  await expect(page.getByText('Digits only, optional leading +')).toBeVisible();
  await phone.fill('+91 98123-45678');
  await page.getByRole('textbox', { name: 'Whatsapp(optional)', exact: true }).fill('+91 98123 45679');
  await page.getByRole('textbox', { name: 'Email(optional)', exact: true }).fill(`owner-${run}@example.test`);
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(phone).toHaveValue('+919812345678');
  await expect(phone).not.toHaveAttribute('aria-invalid', 'true');

  // P4 S9 (FR-SEO-04): the template's street address blocks Live like its phone number does; another number in a
  // text is only a warning, with its place.
  const tagline = page.getByRole('textbox', { name: 'Tagline(optional)', exact: true });
  const taglineBefore = await tagline.inputValue();
  await tagline.fill('Call us on 98260 12345');
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(checks.getByText(/The template's sample street address is still on the site/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    checks.getByRole('listitem').filter({ hasText: /98260 12345, which is not in Business details/ }),
  ).toHaveText(/^Check: Business details\. /);
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(tagline).toBeEnabled({ timeout: 30_000 });
  await tagline.fill(taglineBefore);
  await page.getByRole('textbox', { name: 'Line1(optional)', exact: true }).fill('4 Palasia Square');
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });

  // P3 S9d (DG-40): the page search texts still name the template's sample business, which blocks Live.
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(checks.getByText(/still names the template's sample business/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  // One click in the page settings replaces it on every page (one undoable change).
  await nav.getByRole('button', { name: 'Home page settings' }).click();
  const sample = page.getByTestId('demo-seo');
  await expect(sample).toBeVisible();
  await sample.getByRole('button', { name: `Replace the sample name with "${liveName}"` }).click();
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(page.getByTestId('demo-seo')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Search title' })).toHaveValue(new RegExp(liveName));

  // DG-48 (usability test 2026-12-25): the template's made-up testimonials and team members block Live; hiding the
  // sections (or writing real ones) lets it through.
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(checks.getByText(/sample testimonials are still on the site/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(checks.getByText(/sample team members are still on the site/)).toBeVisible();
  // DG-62: so do its made-up figures and prices, as long as nothing in the list was changed.
  const figures = checks.getByRole('listitem').filter({ hasText: /4 sample figures are still on the site/ });
  const prices = checks.getByRole('listitem').filter({ hasText: /3 sample prices are still on the site/ });
  await expect(figures).toHaveText(/^Must fix: Home > Stats\. /);
  await expect(prices).toHaveText(/^Must fix: Home > Pricing\. /);
  await expect(checks.getByText(/which is not in Business details|sample street address/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  for (const part of [/^Testimonials/, /^Team/]) {
    await nav.getByRole('button', { name: part }).first().click();
    await page.getByRole('button', { name: 'Hide section', exact: true }).click();
    await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  }
  for (const [part, field, value] of [
    [/^Stats/, 'Value', '7+'],
    [/^Pricing/, 'Price', '₹1,800'],
  ] as const) {
    await nav.getByRole('button', { name: part }).first().click();
    const first = page.getByRole('textbox', { name: field, exact: true }).first();
    await expect(first).toBeEnabled({ timeout: 30_000 });
    await first.fill(value);
    await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  }

  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  // The rest of a list that was changed only warns: a price may be the same by chance.
  await expect(checks.getByText(/2 prices are the same as in the template/)).toBeVisible({ timeout: 30_000 });
  await expect(figures).toHaveCount(0);
  const publishLive = page.getByRole('button', { name: 'Publish to Live' });
  await expect(publishLive).toBeEnabled({ timeout: 30_000 });
  await page.getByLabel('Note for the history (optional)').fill('First launch');
  await publishLive.click();
  await expect(page.getByRole('status').filter({ hasText: /Published version 2 to Live/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('publish-live')).toHaveText(/^Version 2 · /);

  // The subdomain (placeholder before, cached) now serves the live version, cacheable by the CDN for 60 s.
  await expect
    .poll(async () => (await visit(`http://${hostname}/`)).text(), { timeout: 30_000 })
    .toContain(liveName);
  const live = await visit(`http://${hostname}/`);
  expect(live.status()).toBe(200);
  expect(live.headers()['cache-control']).toBe('public, max-age=0, s-maxage=60');
  // P3 S9d: the browser tab names the business, not the template's sample business.
  expect((await live.text()).match(/<title>([^<]*)<\/title>/)?.[1]).toContain(liveName);
  expect(live.headers()['x-robots-tag']).toBeUndefined();

  // P3 S10a (FR-ABU-01): every hosted site links the platform's report page, and a report is filed from it.
  expect(await live.text()).toContain('<a href="/_report?page=%2F" rel="nofollow">Report abuse</a>');
  const reportPage = await visit(`http://${hostname}/_report`);
  expect(reportPage.status()).toBe(200);
  expect(reportPage.headers()['content-security-policy']).toContain("form-action 'self'");
  expect(await reportPage.text()).toContain(`<strong>${hostname}</strong>`);
  const filed = await page.request.post(`http://127.0.0.1:${SITES_PORT}/_report`, {
    headers: {
      host: `${hostname}:${SITES_PORT}`,
      origin: `http://${hostname}:${SITES_PORT}`,
      // A test address per run: the per-IP limit (5 an hour) is shared with earlier local runs in Upstash.
      'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
    },
    form: { page: '/', category: 'other', details: `E2E report ${run}, please ignore`, email: '' },
    maxRedirects: 0,
  });
  expect(filed.status()).toBe(303);
  expect(filed.headers()['location']).toBe('/_report?done=sent');

  // Turning the review link off withdraws it at once.
  // Turning off asks once more (extension check 2026-11-16); "Keep the link" changes nothing.
  await page.getByRole('button', { name: 'Turn off' }).first().click();
  await page.getByRole('button', { name: 'Keep the link' }).click();
  expect((await visit(reviewUrl)).status()).toBe(200);
  await page.getByRole('button', { name: 'Turn off' }).first().click();
  await page.getByRole('button', { name: 'Turn off for good' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The review link was turned off.' })).toBeVisible();
  const withdrawn = await visit(reviewUrl);
  expect(withdrawn.status()).toBe(410);
  expect(await withdrawn.text()).toContain('This review link was withdrawn');
});

// P3 S7b (FR-PUB-03): a second Live version, the history with authors and notes, the diff and side-by-side preview of
// two versions, one-click rollback (the subdomain serves the older version at once) and "restore into the editor"
// as one change that Undo reverses.
test('A compares two live versions, rolls Live back, and restores an old version into the editor', async () => {
  test.setTimeout(240_000);
  const page = a.page;
  const visit = (path: string) =>
    page.request.get(`http://127.0.0.1:${SITES_PORT}${path}`, {
      headers: { host: `${hostname}:${SITES_PORT}` },
      maxRedirects: 0,
    });
  const firstName = `Pulse Live ${run}`;
  const secondName = `Pulse Second ${run}`;

  // Version 3 on Live, with another name.
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await nav.getByRole('button', { name: 'Business details' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await name.fill(secondName);
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  const publishLive = page.getByRole('button', { name: 'Publish to Live' });
  await expect(publishLive).toBeEnabled({ timeout: 30_000 });
  await page.getByLabel('Note for the history (optional)').fill('New name');
  await publishLive.click();
  await expect(page.getByRole('status').filter({ hasText: /Published version 3 to Live/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(async () => (await visit('/')).text(), { timeout: 30_000 }).toContain(secondName);

  // The history: newest first, who, the note, what is on Live and Staging now.
  await page.getByRole('link', { name: /^Version history/ }).click();
  await expect(page.getByRole('heading', { name: 'Version history', level: 1 })).toBeVisible();
  const v3 = page.getByTestId('version-3');
  const v2 = page.getByTestId('version-2');
  await expect(v3).toContainText('Now on Live');
  await expect(v3).toContainText('“New name”');
  await expect(v2).toContainText('“First launch”');
  await expect(page.getByTestId('version-1')).toContainText('Now on Staging');

  // Compare 2 with 3: the changed field in words, and both versions side by side.
  await v3.getByRole('link', { name: 'Compare with Version 2' }).click();
  const diff = page.getByTestId('diff-list');
  await expect(diff).toContainText('Business details > Name', { timeout: 30_000 });
  await expect(diff).toContainText(`${firstName} → ${secondName}`);
  await expect(page.locator('iframe[title="Version 2 preview"]')).toBeVisible();
  await expect(page.locator('iframe[title="Version 3 preview"]')).toBeVisible();
  const frameSrc = (await page.locator('iframe[title="Version 2 preview"]').getAttribute('src'))!;
  const stored = await page.request.get(frameSrc);
  expect(stored.status()).toBe(200);
  const csp = stored.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).not.toContain('script-src');
  expect(stored.headers()['x-robots-tag']).toContain('noindex');
  const storedHtml = await stored.text();
  expect(storedHtml).toContain(firstName);
  expect(storedHtml).not.toMatch(/<script/i);

  // Rollback: asks once, then Live serves version 2 again at once.
  await page.getByRole('link', { name: 'Close the comparison' }).click();
  await v2.getByRole('button', { name: 'Put back on Live' }).click();
  await v2.getByRole('button', { name: 'Cancel' }).click();
  await expect(v3).toContainText('Now on Live');
  await v2.getByRole('button', { name: 'Put back on Live' }).click();
  await v2.getByRole('button', { name: 'Put version 2 on Live' }).click();
  await expect(page.getByTestId('version-2')).toContainText('Now on Live', { timeout: 30_000 });
  // The page says what happened (extension check 2026-11-16: the row's message vanished with its button).
  await expect(page.getByRole('status').filter({ hasText: 'Live now shows version 2 again.' })).toBeVisible();
  // After the rollback version 3's previous version is the live one: one compare button, not two for the same pair.
  await expect(page.getByTestId('version-3').getByRole('link', { name: 'Compare with Live' })).toHaveCount(0);
  await expect.poll(async () => (await visit('/')).text(), { timeout: 30_000 }).toContain(firstName);

  // Phone width (extension check 2026-11-16 could not test it): the history and a comparison fit without sideways
  // scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('version-3').getByRole('link', { name: 'Compare with Version 2' }).click();
  await expect(page.getByTestId('diff-list')).toBeVisible({ timeout: 30_000 });
  // A string runs in the page (this package has no DOM types).
  const overflow = await page.evaluate<number>(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('link', { name: 'Close the comparison' }).click();

  // The audit log names versions by number, not by an id prefix that versions of one minute share.
  await page.goto(`/w/${a.slug}/audit`);
  await expect(page.getByRole('cell', { name: /^Site version 2$/ }).first()).toBeVisible();
  await page.goBack();

  // Restore version 2 into the editor; Undo brings the newer draft back.
  await page.getByTestId('version-2').getByRole('button', { name: 'Restore into the editor' }).click();
  await page.getByTestId('version-2').getByRole('button', { name: 'Restore version 2' }).click();
  await page.waitForURL(`**/projects/${projectId}/editor`, { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(name).toHaveValue(firstName, { timeout: 30_000 });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(status).toHaveText(/^Undone/, { timeout: 30_000 });
  await expect(name).toHaveValue(secondName);
  // Live was not touched by the restore or the undo.
  expect(await (await visit('/')).text()).toContain(firstName);
});

// P3 S8a (FR-PUB-05): client review. The client opens the review link in a fresh browser (no account), comments on a
// section from the link under it, approves the version; A sees both under Client feedback, replies and marks the
// comment done, and the client sees the reply. The review page runs no script and passes axe; a cross-site form
// is refused.
test('A gets a comment and an approval through the review link, replies, and the client sees the reply', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByRole('button', { name: 'Publish to Staging' }).click();
  const published = page.getByRole('status').filter({ hasText: /Published version \d+ to Staging/ });
  await expect(published).toBeVisible({ timeout: 30_000 });
  const stagingNumber = /version (\d+)/.exec((await published.textContent()) ?? '')![1]!;
  await expect(page.getByTestId('publish-approval')).toHaveText('Not approved yet', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Create review link' }).click();
  const open = page.getByRole('link', { name: 'Open' }).first();
  await expect(open).toBeVisible({ timeout: 30_000 });
  const reviewUrl = (await open.getAttribute('href'))!;

  const client = await browser.newContext();
  try {
    const c = await client.newPage();
    await c.addInitScript(
      "document.addEventListener('securitypolicyviolation', (e) => { (globalThis.__v ??= []).push(e.violatedDirective); });",
    );
    expect((await c.goto(reviewUrl))?.status()).toBe(200);
    // Every shown section ends with a link to comment on it; the first one opens the panel with it chosen.
    await c
      .getByRole('link', { name: /^Comment on this section/ })
      .first()
      .click();
    await expect(c).toHaveURL(/\/_review\?page=[\w-]+&section=[\w-]+#comment$/);
    await expect(c.getByRole('heading', { level: 1 })).toContainText('Review ');
    const where = c.getByLabel('Where');
    expect(await where.inputValue()).toMatch(/^s:[\w-]+:[\w-]+$/);

    const form = c.getByRole('region', { name: 'Leave a comment' });
    await form.getByLabel('Comment').fill(`Please make the phone number bigger ${run}`);
    await form.getByLabel('Your name').fill('Ramesh Client');
    await form.getByLabel('Your e-mail (optional)').fill(`ramesh-${run}@example.test`);
    await form.getByRole('button', { name: 'Send comment' }).click();
    await expect(c).toHaveURL(/\/_review\?done=comment#comments$/);
    await expect(c.getByRole('status')).toHaveText('Thank you, your comment was sent.');
    await expect(c.getByRole('region', { name: /^Comments/ })).toContainText(`phone number bigger ${run}`);

    const approve = c.getByRole('region', { name: 'Approve this version' });
    await approve.getByLabel('Your name').fill('Ramesh Client');
    await approve.getByLabel('I approve this version of the website').check();
    await approve.getByRole('button', { name: 'Approve' }).click();
    await expect(c.getByRole('status')).toHaveText('Thank you, your approval was recorded.');
    await expect(approve).toContainText('Approved by Ramesh Client on');

    // No script, no CSP violation, no cookie; the panel passes axe.
    expect(await c.evaluate(() => (globalThis as unknown as { __v?: string[] }).__v ?? [])).toEqual([]);
    // P3 S9b (DG-37 (h)): exactly one cookie, the link's: HttpOnly, SameSite=Lax, limited to this review link.
    const cookies = await client.cookies();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({ name: 'link', httpOnly: true, sameSite: 'Lax' });
    expect(cookies[0]?.path).toMatch(/^\/review\/[0-9a-f-]{36}$/);
    expect(await c.content()).not.toMatch(/<script/i);
    const axe = await new AxeBuilder({ page: c })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);

    // A form posted from another site is refused.
    const u = new URL(reviewUrl);
    // Node does not resolve *.localhost, so the request goes to 127.0.0.1 with the preview host (like visit() above).
    const forged = await c.request.post(`http://127.0.0.1:${SITES_PORT}${u.pathname}/_review/approve`, {
      headers: { origin: 'https://evil.example', host: `${u.hostname}:${SITES_PORT}` },
      form: { v: '00000000-0000-7000-8000-000000000000', name: 'x', confirm: 'yes' },
      maxRedirects: 0,
    });
    expect(forged.status()).toBe(403);

    // A: the menu counts the open comment; the panel shows it with the approval.
    await page.reload();
    await expect(nav.getByTestId('feedback-count')).toHaveText(/^1/, { timeout: 30_000 });
    await nav.getByRole('button', { name: /^Client feedback/ }).click();
    const panel = page.getByTestId('feedback-panel');
    await expect(panel.getByTestId('feedback-approvals')).toContainText(
      `Ramesh Client approved staging version ${stagingNumber}`,
    );
    const comment = panel.getByTestId('feedback-comment').filter({ hasText: `phone number bigger ${run}` });
    await expect(comment).toContainText(`ramesh-${run}@example.test`);
    await comment.getByLabel(/^Reply to Ramesh Client/).fill(`Done, the number is bigger now ${run}`);
    await comment.getByRole('button', { name: 'Send reply' }).click();
    await expect(page.getByText('Reply sent. The client sees it on the review page.')).toBeVisible({
      timeout: 30_000,
    });
    await comment.getByRole('button', { name: 'Mark done' }).click();
    await expect(panel.getByText('Every comment is done.')).toBeVisible({ timeout: 30_000 });
    await expect(nav.getByTestId('feedback-count')).toHaveCount(0);
    await panel.getByRole('button', { name: 'all' }).click();
    await expect(panel.getByTestId('feedback-comment').first()).toContainText('Done');
    // "Show in editor" opens the pinned section.
    await panel.getByRole('button', { name: 'Show in editor' }).first().click();
    await expect(nav.locator('[aria-current="true"]')).toHaveCount(1);

    // The client sees the reply and that the comment is done.
    await c.reload();
    const thread = c.getByRole('region', { name: /^Comments/ });
    await expect(thread).toContainText('Reply from');
    await expect(thread).toContainText(`the number is bigger now ${run}`);
    await expect(thread.locator('.badge')).toHaveText('Done');
  } finally {
    await client.close();
  }

  // The publish panel and the history name the approval; the audit log names the client's approval.
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('publish-approval')).toHaveText(/^Approved by Ramesh Client · /, {
    timeout: 30_000,
  });
  await page.goto(`/w/${a.slug}/projects/${projectId}/history`);
  await expect(page.getByTestId(`version-${stagingNumber}`).getByTestId('version-approved')).toHaveText(
    'Approved by Ramesh Client',
  );
  await page.goto(`/w/${a.slug}/audit`);
  await expect(page.getByText('Client approved a version').first()).toBeVisible();
  await expect(page.getByText('Client (review link)').first()).toBeVisible();
});

// P3 S8b (FR-PUB-06, FR-NOT-01): with "require client approval before Live" on, a change after the approval holds
// Live back until the client approves the new staging version; the approval reaches the inbox.
test('with client approval required, Live waits for the client to approve the changed site', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/settings`);
  const policy = page.getByRole('checkbox', { name: 'Require client approval before a site goes Live' });
  await policy.check();
  await page.locator('form', { has: policy }).getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByText('Saved. Live now needs the client to approve exactly the content first.'),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('client-approval-state')).toHaveText(/^On: /);

  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  // The draft is what the client approved in the previous journey.
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(page.getByTestId('publish-approval-gate')).toHaveText(
    'The client approved this content. It can go live.',
    { timeout: 30_000 },
  );

  // A change after the approval: Live is held back and says why.
  await nav.getByRole('button', { name: 'Business details' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await name.fill(`Pulse Approved ${run}`);
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(page.getByTestId('publish-approval-gate')).toHaveText(
    'Needs the client’s approval of this content',
    {
      timeout: 30_000,
    },
  );
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  await expect(page.getByTestId('publish-blocked-reason')).toContainText(
    'This workspace needs the client to approve this exact content before it goes live.',
  );

  // Staging is not held back; the client approves the new version through the review link.
  await page.getByText('Staging (review copy)').click();
  await page.getByRole('button', { name: 'Publish to Staging' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Published version \d+ to Staging/ })).toBeVisible({
    timeout: 30_000,
  });
  const reviewUrl = (await page.getByRole('link', { name: 'Open' }).first().getAttribute('href'))!;
  const client = await browser.newContext();
  try {
    const c = await client.newPage();
    expect((await c.goto(`${reviewUrl}/_review`))?.status()).toBe(200);
    const approve = c.getByRole('region', { name: 'Approve this version' });
    await approve.getByLabel('Your name').fill('Ramesh Client');
    await approve.getByLabel('I approve this version of the website').check();
    await approve.getByRole('button', { name: 'Approve' }).click();
    await expect(c.getByRole('status')).toHaveText('Thank you, your approval was recorded.');
  } finally {
    await client.close();
  }

  // Live is allowed again and publishes.
  await page.reload();
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  await expect(page.getByTestId('publish-approval-gate')).toHaveText(
    'The client approved this content. It can go live.',
    { timeout: 30_000 },
  );
  const publishLive = page.getByRole('button', { name: 'Publish to Live' });
  await expect(publishLive).toBeEnabled({ timeout: 30_000 });
  await publishLive.click();
  await expect(page.getByRole('status').filter({ hasText: /Published version \d+ to Live/ })).toBeVisible({
    timeout: 30_000,
  });

  // The approval is in the inbox (ids only; the name stays on the feedback tab); the switch is audited.
  await page.goto(`/w/${a.slug}/notifications`);
  await expect(page.getByText(/^The client approved the staging site of "/).first()).toBeVisible();
  await page.goto(`/w/${a.slug}/audit`);
  await expect(page.getByText('Client approval before Live changed').first()).toBeVisible();
  // P3 S8c: the row says which way the policy was switched.
  await expect(page.getByText('Switched on', { exact: true }).first()).toBeVisible();

  // Back to the default for the journeys after this one.
  await page.goto(`/w/${a.slug}/settings`);
  await policy.uncheck();
  await page.locator('form', { has: policy }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('client-approval-state')).toHaveText(/^Off: /, { timeout: 30_000 });
});

test("B cannot open A's version history or a stored version of A's site", async () => {
  const history = await b.page.goto(`/w/${a.slug}/projects/${projectId}/history`);
  expect(history?.status()).toBe(404);
  const app = appPool();
  const { rows } = await asTenant(app, a.workspaceId, a.userId, (c) =>
    c.query<{ id: string }>(`SELECT id FROM app.site_versions WHERE project_id = $1 LIMIT 1`, [projectId]),
  ).finally(() => app.end());
  const versionId = rows[0]!.id;
  expect((await b.page.request.get(`/version-preview/${a.slug}/${versionId}`)).status()).toBe(404);
  expect((await b.page.request.get(`/version-preview/${b.slug}/${versionId}`)).status()).toBe(404);
  expect((await a.page.request.get(`/version-preview/${a.slug}/${versionId}`)).status()).toBe(200);
});

test('the preview may be framed by the dashboard only and runs no script; the editor page cannot be framed', async () => {
  const editor = await a.page.request.get(`/w/${a.slug}/projects/${projectId}/editor`);
  expect(editor.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(editor.headers()['x-frame-options']).toBe('DENY');
  const preview = await a.page.request.get(`/editor-preview/${a.slug}/${projectId}`);
  expect(preview.status()).toBe(200);
  const csp = preview.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain('script-src');
  expect(csp).not.toContain("frame-ancestors 'none'");
  expect(preview.headers()['x-frame-options']).toBe('SAMEORIGIN');
  expect(preview.headers()['x-robots-tag']).toContain('noindex');
  expect(await preview.text()).not.toMatch(/<script/i);
});

test("B cannot open A's editor or A's draft preview", async () => {
  const editor = await b.page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  expect(editor?.status()).toBe(404);
  const preview = await b.page.request.get(`/editor-preview/${a.slug}/${projectId}`);
  expect(preview.status()).toBe(404);
  // Through B's own workspace slug, A's project id is not found either.
  const viaOwn = await b.page.request.get(`/editor-preview/${b.slug}/${projectId}`);
  expect(viaOwn.status()).toBe(404);
});

// P2 (NFR-A11Y-01: WCAG 2.1 AA for the dashboard and the reference templates): the dashboard pages a freelancer uses
// every day, signed in, with data on them.
// P3 S10c (FR-ABU-02; production check 2026-12-24): a bank name holds Live, and the disabled Live button cannot ask
// for the review, so the panel offers "Send for review"; the checks then say it is waiting. A business detail the
// person empties is removed, not brought back from the template.
test('a bank name holds Live until the platform team reviews it; "Send for review" asks once', async () => {
  test.setTimeout(180_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/${projectId}/editor`);
  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const status = page.getByTestId('save-status');
  await nav.getByRole('button', { name: 'Business details' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeEnabled({ timeout: 30_000 });
  const before = await name.inputValue();
  const whatsapp = page.getByRole('textbox', { name: 'Whatsapp(optional)', exact: true });
  const whatsappBefore = await whatsapp.inputValue();
  await name.fill(`HDFC Netbanking Help ${run}`);
  await whatsapp.fill('');
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });

  // The emptied field is gone from the stored draft (not kept from the template).
  const app = appPool();
  try {
    const stored = await asTenant(app, a.workspaceId, a.userId, (c) =>
      c.query<{ business: Record<string, unknown> }>(
        "SELECT config->'business' AS business FROM app.site_drafts WHERE project_id = $1",
        [projectId],
      ),
    );
    expect(stored.rows[0]!.business['name']).toBe(`HDFC Netbanking Help ${run}`);
    expect('whatsapp' in stored.rows[0]!.business).toBe(false);
  } finally {
    await app.end();
  }

  // DG-46: a reload keeps the edit lock; it is never given back and taken again. The development server runs the
  // lock effect twice on every page load (React Strict Mode: take, give back, take); the give-back names the expiry
  // it saw and must not remove the renewal after it. A lock removed and taken again would get a new acquired_at.
  const lockPool = appPool();
  const lockRow = async () => {
    const held = await asTenant(lockPool, a.workspaceId, a.userId, (c) =>
      c.query<{ holder: string; acquired: string }>(
        `SELECT holder_user_id AS holder, acquired_at::text AS acquired FROM app.project_edit_locks
          WHERE project_id = $1 AND expires_at > now()`,
        [projectId],
      ),
    );
    return held.rows;
  };
  try {
    const held = await lockRow();
    expect(held.map((r) => r.holder)).toEqual([a.userId]);
    await page.reload();
    await nav.getByRole('button', { name: 'Business details' }).click();
    await expect(name).toBeEnabled({ timeout: 30_000 });
    await expect(name).toHaveValue(`HDFC Netbanking Help ${run}`);
    await expect(page.getByText(/is editing this site/)).toHaveCount(0);
    // Both effect runs of the new page have renewed the lock and given back the first renewal by now.
    await page.waitForTimeout(5_000);
    expect(await lockRow()).toEqual(held);
  } finally {
    await lockPool.end();
  }

  // P4 S9: without a WhatsApp number the page's WhatsApp buttons are something to fix too, so put it back: from here
  // the bank name is all that holds Live.
  if (whatsappBefore) {
    await whatsapp.fill(whatsappBefore);
    await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
  }

  // DG-46: checks that cannot be loaded say so (no "Checking…" for good) and load again with "Try again".
  await page.context().setOffline(true);
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(
    page.getByText('The checks could not be loaded. Check your connection and try again.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Publish to Staging' })).toBeDisabled();
  await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('list', { name: 'Checks' })).toBeVisible({ timeout: 30_000 });
  await expect(
    page.getByText('The checks could not be loaded. Check your connection and try again.'),
  ).toHaveCount(0);

  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByText('Live (public website)').click();
  const checks = page.getByRole('list', { name: 'Checks' });
  await expect(checks.getByText(/uses "HDFC"/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Publish to Live' })).toBeDisabled();
  await expect(page.getByTestId('publish-blocked-reason')).toHaveText(
    'Live publishing waits for the review by the platform team (see the check above).',
  );
  await page.getByRole('button', { name: 'Send for review' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: /Sent to the platform team for review/ }),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(checks.getByText(/sent to the platform team for review/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send for review' })).toHaveCount(0);

  // Put the name back for the checks that follow.
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(name).toBeEnabled({ timeout: 30_000 });
  await name.fill(before);
  await expect(status).toHaveText('All changes saved', { timeout: 30_000 });
});

// DG-49: a wedding project was never offered the wedding template first (two spellings of the category), and a site
// took the category of the template it started from.
test('the template for the project’s category is recommended, and the site keeps that category', async () => {
  test.setTimeout(120_000);
  const page = a.page;
  await page.goto(`/w/${a.slug}/projects/new`);
  await page.getByLabel('Business name').fill(`Shaadi ${run}`);
  await page.getByLabel('Category').selectOption('wedding_event');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/);

  // Production check 2026-12-28: after "Saved." the list went back to the old category until a reload, and saving
  // again would have stored the old one.
  const projectCategory = page.getByLabel('Category');
  for (const value of ['salon', 'wedding_event']) {
    await projectCategory.selectOption(value);
    const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.ok());
    await page.getByRole('button', { name: 'Save details' }).click();
    await (await saved).finished();
    await expect(page.getByText('Saved.')).toBeVisible({ timeout: 30_000 });
    await expect(projectCategory).toHaveValue(value);
    if (value !== 'salon') continue;
    // DG-49: a salon is offered the salon template first.
    const editSite = page.getByRole('link', { name: 'Edit site' });
    await editSite.click();
    const first = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: /^Start with / }) });
    await expect(first.first()).toContainText('Salon Glow');
    await expect(first.first()).toContainText('Recommended for this project');
    await page.goBack();
    await expect(projectCategory).toHaveValue(value);
  }

  await page.getByRole('link', { name: 'Edit site' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a template' })).toBeVisible();
  const cards = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Start with / }) });
  await expect(cards.first()).toContainText('Wedding Royal');
  await expect(cards.filter({ hasText: 'Recommended for this project' })).toHaveCount(1);
  await expect(cards.first()).toContainText('Recommended for this project');

  // Another template may still be chosen; the site stays a wedding business.
  await page.getByRole('button', { name: 'Start with Gym Bold' }).click();
  await page.waitForURL(/\/editor$/);
  const category = page.getByRole('combobox', { name: 'Category' });
  await expect(category).toBeEnabled({ timeout: 30_000 });
  await expect(category).toHaveValue('wedding-event');
  await expect(category.locator('option:checked')).toHaveText('Wedding / event');

  const nav = page.getByRole('navigation', { name: 'Site parts' });
  const checks = page.getByRole('list', { name: 'Checks' });
  const mismatch = checks.getByText(/The site is set to "Gym", but the project is "Wedding \/ event"/);
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(checks).toBeVisible({ timeout: 30_000 });
  await expect(mismatch).toHaveCount(0);
  await nav.getByRole('button', { name: 'Business details' }).click();
  await expect(category).toBeEnabled({ timeout: 30_000 });
  await category.selectOption('gym');
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 30_000 });
  await nav.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(mismatch).toBeVisible({ timeout: 30_000 });
});

test('the dashboard pages pass axe (WCAG 2.1 A and AA)', async () => {
  // Eleven pages on a development server that compiles each on first use (P3 S3 added the editor).
  test.setTimeout(300_000);
  const pages = [
    `/w/${a.slug}`,
    `/w/${a.slug}/projects`,
    `/w/${a.slug}/projects/new`,
    `/w/${a.slug}/projects/${projectId}`,
    `/w/${a.slug}/projects/${projectId}/editor`,
    // P3 S7b: the version history (its comparison frames hold template content, excluded like the editor preview).
    `/w/${a.slug}/projects/${projectId}/history`,
    `/w/${a.slug}/templates`,
    `/w/${a.slug}/members`,
    `/w/${a.slug}/notifications`,
    `/w/${a.slug}/audit`,
    `/w/${a.slug}/settings`,
    `/settings/security`,
  ];
  const found: string[] = [];
  for (const path of pages) {
    await a.page.goto(path);
    await expect(a.page.locator('main, h1').first()).toBeVisible();
    // The editor's preview iframe holds template content, which tests/quality checks for every template and block
    // (a11y.spec.ts); here the dashboard's own UI is under test.
    const result = await new AxeBuilder({ page: a.page })
      .exclude('iframe[title="Site preview"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const v of result.violations) {
      found.push(
        `${path} ${v.id} (${v.impact}): ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
      );
    }
  }
  expect(found).toEqual([]);
});

test('the public pages pass axe: sign-in and sign-up', async ({ page }) => {
  const found: string[] = [];
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const v of result.violations) {
      found.push(
        `${path} ${v.id} (${v.impact}): ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
      );
    }
  }
  expect(found).toEqual([]);
});

// P4 S2 (FR-AI-04): B becomes a platform admin (the grant and the step-up are written in the local database; the TOTP
// check itself is covered by the auth and admin suites), adds credits to A's workspace and saves the AI settings.
test('a platform admin adds AI credits and changes the AI cap; the workspace and both audit logs show it', async () => {
  await makeSteppedUpAdmin(b.userId);
  await b.page.goto(`/admin/workspaces/${a.workspaceId}`);
  const state = b.page.getByTestId('admin-ai-credits');
  await expect(state).toContainText('200 credits left this month, 0 credits extra');
  await b.page.getByLabel('Credits to add').fill('50');
  await b.page.getByLabel('Reason').last().fill('E2E goodwill');
  await b.page.getByRole('button', { name: 'Add credits' }).first().click();
  await b.page.getByRole('dialog').getByRole('button', { name: 'Add credits' }).click();
  await expect(b.page.getByText('Added 50 AI credits.')).toBeVisible();
  await expect(state).toContainText('50 credits extra');

  await a.page.goto(`/w/${a.slug}/ai-credits`);
  await expect(a.page.getByTestId('ai-credits-available')).toHaveText('250 credits');
  await expect(a.page.getByTestId('ai-credits-added')).toContainText('+50 credits');
  await a.page.goto(`/w/${a.slug}/audit`);
  await expect(a.page.getByText('AI credits added').first()).toBeVisible();

  await b.page.goto('/admin/ai');
  await expect(b.page.getByTestId('ai-activity')).toContainText(
    /Running.*places.*Waiting.*claude-sonnet-5-6/,
  );
  // P4 S7: the same month on both sides: credits for the workspace, credits and cost for the platform.
  await addPastAiUsage({ workspaceId: a.workspaceId, projectId, userId: a.userId });
  const monthNav = b.page.getByRole('navigation', { name: 'Month' });
  const past = monthNav.getByRole('link').nth(3);
  const month = new URL((await past.getAttribute('href'))!, b.page.url()).search;
  await past.click();
  await expect(b.page).toHaveURL(new RegExp(`/admin/ai\\${month}$`));
  await expect(past).toHaveAttribute('aria-current', 'page');
  // Found in the production check: choosing a month jumped to the top, away from the figures.
  await expect(monthNav).toBeInViewport();
  await expect(b.page.getByTestId('ai-cost')).toContainText('Credits minus cost');
  await expect(b.page.getByRole('region', { name: 'AI cost by workspace' })).toContainText(a.slug);
  await expect(b.page.getByRole('region', { name: 'Failed requests by reason' })).toContainText(
    'Took too long',
  );
  await a.page.goto(`/w/${a.slug}/ai-credits${month}`);
  const usage = a.page.getByTestId('ai-usage');
  await expect(usage).toContainText('12.5 credits for 3 requests, 1 failed.');
  await expect(usage.getByRole('region', { name: 'AI usage by kind of request' })).toContainText(
    'Search text (SEO)',
  );
  await expect(usage).not.toContainText('$');

  const cap = b.page.getByLabel('Monthly cap in US dollars');
  const before = await cap.inputValue();
  for (const value of [before === '999' ? '998' : '999', before]) {
    await b.page.goto('/admin/ai');
    await cap.fill(value);
    await b.page.getByRole('textbox', { name: 'Reason' }).fill('E2E cap');
    await b.page.getByRole('button', { name: 'Save' }).click();
    await expect(b.page.getByText('Saved.')).toBeVisible();
  }
  await b.page.goto('/admin/audit');
  await expect(b.page.getByText('admin.ai_settings.changed').first()).toBeVisible();

  const found: string[] = [];
  for (const [page, path] of [
    [a.page, `/w/${a.slug}/ai-credits${month}`],
    [b.page, `/admin/ai${month}`],
    [b.page, `/admin/workspaces/${a.workspaceId}`],
  ] as const) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const v of result.violations) found.push(`${path} ${v.id} (${v.impact})`);
  }
  expect(found).toEqual([]);
});
