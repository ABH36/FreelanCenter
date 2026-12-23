/**
 * P3 S10a (FR-ABU-01): the "Report abuse" page of hosted sites. Real renderer, resolver and form handling; the
 * database function is a stub that records what it was given.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AbuseReportInput, AbuseReportResult } from '@platform/db/public';
import { type HostResolution, createHostResolver } from '@platform/hosting';
import { createMemoryStore } from '@platform/providers';
import { createRateLimiter } from './rate-limit';
import { REPORT_LIMITS, type ReportDeps, reportCsp, serveReportPage, serveReportPost } from './report';
import { serveHost, servePost } from './serve';
import { createVersionSiteSource } from './site-source';

const HOST = 'gym.sites.example.test';
const ORIGIN = `https://${HOST}`;
const KEY = 'k'.repeat(40);
const W = '01920000-0000-7000-8000-000000000001';
const P = '01920000-0000-7000-8000-000000000002';
const V = '01920000-0000-7000-8000-000000000003';
const logger = { debug() {}, info() {}, warn() {}, error() {}, fatal() {} } as never;
const common = { head: false, correlationId: undefined };

const gym = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../../packages/templates/seed/builtin-templates.json', import.meta.url)),
      'utf8',
    ),
  ) as { templates: { slug: string; config: unknown }[] }
).templates.find((t) => t.slug === 'gym-bold')!.config;

function deps(over: Partial<ReportDeps> & { result?: AbuseReportResult } = {}) {
  const filed: AbuseReportInput[] = [];
  const d: ReportDeps = {
    submit: async (input) => {
      filed.push(input);
      return over.result ?? 'ok';
    },
    limiter: createRateLimiter(createMemoryStore(), logger),
    ipKey: KEY,
    turnstile: null,
    logger,
    ...over,
  };
  return { d, filed };
}

const post = (body: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/_report`, {
    method: 'POST',
    headers: {
      host: HOST,
      origin: ORIGIN,
      'content-type': 'application/x-www-form-urlencoded',
      'x-forwarded-for': '203.0.113.9',
      ...headers,
    },
    body: new URLSearchParams(body).toString(),
  });

const good = { page: '/about', category: 'phishing', details: 'It asks for my bank password.', email: '' };

describe('the report page (GET)', () => {
  it('shows the host, the form and a script-free strict CSP; never the site content', async () => {
    const res = serveReportPage(
      new Request(`${ORIGIN}/_report?page=/about`),
      HOST,
      { turnstile: null },
      {
        ...common,
        secure: true,
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain('script-src');
    const html = await res.text();
    expect(html).toContain(`<strong>${HOST}</strong>`);
    expect(html).toContain('(page /about)');
    expect(html).toContain('<form method="post" action="/_report">');
    expect(html).not.toContain('<script');
  });

  it('with Turnstile configured, loads only Cloudflare challenge script and allows only that origin', async () => {
    const res = serveReportPage(
      new Request(`${ORIGIN}/_report`),
      HOST,
      { turnstile: { siteKey: 'site-key', secret: 's' } },
      { ...common, secure: true },
    );
    const html = await res.text();
    expect(html).toContain(
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer>',
    );
    expect(html).toContain('data-sitekey="site-key"');
    expect(res.headers.get('content-security-policy')).toContain(
      'script-src https://challenges.cloudflare.com',
    );
    expect(reportCsp(true)).not.toContain("'unsafe-inline'");
  });

  it('a ?page that is not a path of this site falls back to "/"; ?done shows a message without the form', async () => {
    const res = serveReportPage(
      new Request(`${ORIGIN}/_report?page=//evil.example&done=sent`),
      HOST,
      { turnstile: null },
      { ...common, secure: true },
    );
    const html = await res.text();
    expect(html).not.toContain('evil.example');
    expect(html).toContain('Thank you. Your report was sent');
    expect(html).not.toContain('<form');
  });
});

describe('filing a report (POST)', () => {
  it('files the report with a hashed IP and redirects to the thank-you message', async () => {
    const { d, filed } = deps();
    const res = await serveReportPost(post({ ...good, email: 'me@example.test' }), HOST, d, {
      ...common,
      origin: ORIGIN,
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/_report?done=sent&page=%2Fabout');
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({
      hostname: HOST,
      pagePath: '/about',
      category: 'phishing',
      details: 'It asks for my bank password.',
      reporterEmail: 'me@example.test',
    });
    expect(filed[0]!.ipHash).toMatch(/^[0-9a-f]{32}$/);
    expect(filed[0]!.ipHash).not.toContain('203.0.113.9');
  });

  it('refuses a cross-site post, a wrong body and out-of-range input without filing', async () => {
    const { d, filed } = deps();
    const c = { ...common, origin: ORIGIN };
    expect(
      (await serveReportPost(post(good, { origin: 'https://evil.example' }), HOST, d, c)).headers.get(
        'location',
      ),
    ).toBe('/_report?done=refused');
    for (const bad of [
      { ...good, category: 'nope' },
      { ...good, details: 'short' },
      { ...good, details: 'x'.repeat(2001) },
    ]) {
      expect((await serveReportPost(post(bad), HOST, d, c)).headers.get('location')).toContain(
        'done=invalid',
      );
    }
    const json = new Request(`${ORIGIN}/_report`, {
      method: 'POST',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await serveReportPost(json, HOST, d, c)).headers.get('location')).toContain('done=invalid');
    expect(filed).toEqual([]);
  });

  it('a bot that fills the hidden field is thanked and nothing is filed', async () => {
    const { d, filed } = deps();
    const res = await serveReportPost(post({ ...good, website: 'http://spam' }), HOST, d, {
      ...common,
      origin: ORIGIN,
    });
    expect(res.headers.get('location')).toContain('done=sent');
    expect(filed).toEqual([]);
  });

  it(`allows ${REPORT_LIMITS.perIpPerHour} reports per IP an hour, then asks to wait`, async () => {
    const { d, filed } = deps();
    const c = { ...common, origin: ORIGIN };
    for (let i = 0; i < REPORT_LIMITS.perIpPerHour; i++) await serveReportPost(post(good), HOST, d, c);
    const res = await serveReportPost(post(good), HOST, d, c);
    expect(res.headers.get('location')).toContain('done=slow');
    expect(filed).toHaveLength(REPORT_LIMITS.perIpPerHour);
  });

  it('with Turnstile, a missing or failed check files nothing; a passed one files', async () => {
    const tokens: string[] = [];
    const { d, filed } = deps({
      turnstile: { siteKey: 'site', secret: 'secret' },
      verifyCaptcha: async (_secret, token) => {
        tokens.push(token);
        return token === 'good-token';
      },
    });
    const c = { ...common, origin: ORIGIN };
    expect((await serveReportPost(post(good), HOST, d, c)).headers.get('location')).toContain('done=captcha');
    expect(
      (await serveReportPost(post({ ...good, 'cf-turnstile-response': 'bad' }), HOST, d, c)).headers.get(
        'location',
      ),
    ).toContain('done=captcha');
    expect(
      (
        await serveReportPost(post({ ...good, 'cf-turnstile-response': 'good-token' }), HOST, d, c)
      ).headers.get('location'),
    ).toContain('done=sent');
    expect(tokens).toEqual(['bad', 'good-token']);
    expect(filed).toHaveLength(1);
  });

  it('the database cap answers "try later"', async () => {
    const { d } = deps({ result: 'limited' });
    const res = await serveReportPost(post(good), HOST, d, { ...common, origin: ORIGIN });
    expect(res.headers.get('location')).toContain('done=slow');
  });
});

describe('on a hosted site (serveHost / servePost)', () => {
  function site(resolution: HostResolution) {
    const resolver = createHostResolver({ cache: createMemoryStore(), lookup: async () => resolution });
    const { d, filed } = deps();
    const all = {
      resolver: async () => resolver,
      logger,
      source: createVersionSiteSource(async () => ({ config: gym, assets: {}, publishedAt: new Date() })),
      report: async () => d,
    };
    return { all, filed };
  }
  const live: HostResolution = { outcome: 'live', workspaceId: W, projectId: P, siteVersionId: V };

  it('every page of a live site links the report page for that page', async () => {
    const { all } = site(live);
    const html = await (await serveHost(new Request(`${ORIGIN}/`, { headers: { host: HOST } }), all)).text();
    expect(html).toContain('<a href="/_report?page=%2F" rel="nofollow">Report abuse</a>');
  });

  it('the report page works on a hosted host and is a 404 on an unknown host', async () => {
    const { all } = site(live);
    const page = await serveHost(new Request(`${ORIGIN}/_report`, { headers: { host: HOST } }), all);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Report abuse');
    const unknown = site({ outcome: 'unknown' }).all;
    expect(
      (await serveHost(new Request(`${ORIGIN}/_report`, { headers: { host: HOST } }), unknown)).status,
    ).toBe(404);
  });

  it('a report POST on a hosted host is filed; on an unknown host it is 405', async () => {
    const { all, filed } = site({ outcome: 'placeholder', workspaceId: W, projectId: P });
    const res = await servePost(post(good), all);
    expect(res.status).toBe(303);
    expect(filed).toHaveLength(1);
    const unknown = site({ outcome: 'unknown' });
    expect((await servePost(post(good), unknown.all)).status).toBe(405);
    expect(unknown.filed).toEqual([]);
  });
});
