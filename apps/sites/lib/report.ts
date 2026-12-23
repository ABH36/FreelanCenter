/**
 * P3 S10a (FR-ABU-01; plan approved by the Owner 2026-12-23): the "Report abuse" page of every hosted site.
 *
 *   GET  /_report[?page=/about]   the form (category, details, optional e-mail), or a result message from ?done=
 *   POST /_report                 files the report through app.submit_abuse_report, then 303 back (post/redirect/get)
 *
 * `/_report` can never be a tenant page: site paths start with a letter or digit. The page is the platform's, not
 * the site's: it shows no tenant content and only the host name the visitor is on.
 *
 * Abuse of the form itself: same-origin POST only, 8 KB body, a honeypot field, 5 reports per IP per hour and 20 per
 * host per hour (the S9c limiter: Upstash, per-instance memory when it is down), and the database's own cap of 30 per
 * host per hour. Cloudflare Turnstile is added when REPORT_TURNSTILE_SITE_KEY and REPORT_TURNSTILE_SECRET are set for
 * the sites project; the CSP then allows only Cloudflare's challenge origin. The visitor's IP is kept only as a keyed
 * hash; the IP is never sent to Cloudflare.
 */
import { createHash } from 'node:crypto';
import type { AbuseCategory, AbuseReportInput, AbuseReportResult } from '@platform/db/public';
import type { Logger } from '@platform/logger';
import { type RateLimiter, clientIp, escapeHtml, ipHash, sameOrigin } from './review';

export const REPORT_PATH = '/_report';

export const REPORT_LIMITS = { perIpPerHour: 5, perHostPerHour: 20, bodyBytes: 8_192 } as const;

const CATEGORIES: ReadonlyArray<readonly [AbuseCategory, string]> = [
  ['phishing', 'Phishing: it asks for passwords, bank or card details'],
  ['scam', 'Scam or fraud'],
  ['malware', 'Malware or a harmful download'],
  ['copyright', 'Copyright or trademark'],
  ['other', 'Something else'],
];

const DONE = {
  sent: 'Thank you. Your report was sent to the platform team, who review every report.',
  invalid: 'Please choose a reason and describe the problem in at least 10 characters.',
  slow: 'Too many reports were sent from here recently. Please try again later.',
  captcha: 'The security check did not pass. Please try again.',
  refused: 'This report could not be sent from this page. Open the report link on the website again.',
} as const;
type DoneCode = keyof typeof DONE;

export interface TurnstileSettings {
  siteKey: string;
  secret: string;
}

export interface ReportDeps {
  submit: (input: AbuseReportInput) => Promise<AbuseReportResult>;
  limiter: RateLimiter;
  /** Key for hashing the visitor's IP; null stores no IP hash. */
  ipKey: string | null;
  turnstile: TurnstileSettings | null;
  /** Checks a Turnstile token with Cloudflare (default: the siteverify endpoint). */
  verifyCaptcha?: (secret: string, token: string) => Promise<boolean>;
  logger: Logger;
}

interface Common {
  head: boolean;
  correlationId: string | undefined;
}

const STYLE =
  'html{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;' +
  'background:#f7f7f8;color:#1f2328}main{max-width:36rem;margin:0 auto;padding:2rem 1.25rem}h1{font-size:1.5rem;' +
  'margin:0 0 .5rem}p{margin:.5rem 0}label{display:block;font-weight:600;margin:1rem 0 .25rem}select,textarea,input' +
  '{box-sizing:border-box;width:100%;font:inherit;padding:.5rem;border:1px solid #8c959f;border-radius:6px;' +
  'background:#fff;color:#1f2328}textarea{min-height:8rem}button{margin-top:1rem;font:inherit;font-weight:600;' +
  'padding:.6rem 1.2rem;border:0;border-radius:6px;background:#1f2328;color:#fff;cursor:pointer}.notice{padding:' +
  '.75rem;border-radius:6px;background:#dafbe1}.notice.err{background:#ffebe9}.hint{color:#57606a;font-size:.9rem}' +
  '.hp{position:absolute;left:-10000px}@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}' +
  'select,textarea,input{background:#161b22;color:#e6edf3}.hint{color:#9da7b3}.notice{background:#1b4721}' +
  '.notice.err{background:#5a1e1e}button{background:#e6edf3;color:#0d1117}}';

const STYLE_HASH = `sha256-${createHash('sha256').update(STYLE).digest('base64')}`;
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

export function reportCsp(turnstile: boolean): string {
  return [
    "default-src 'none'",
    `style-src '${STYLE_HASH}'`,
    "img-src 'none'",
    ...(turnstile
      ? [`script-src ${TURNSTILE_ORIGIN}`, `frame-src ${TURNSTILE_ORIGIN}`, `connect-src ${TURNSTILE_ORIGIN}`]
      : []),
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function headers(common: Common, secure: boolean, turnstile: boolean): Headers {
  const csp = reportCsp(turnstile);
  const h = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': secure ? `${csp}; upgrade-insecure-requests` : csp,
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
  });
  if (common.correlationId) h.set('x-correlation-id', common.correlationId);
  return h;
}

/** A page path inside the site, or "/" (never another host). */
function pagePath(value: string | null): string {
  if (!value) return '/';
  const v = value.trim();
  return /^\/[A-Za-z0-9._~\-/]{0,299}$/.test(v) && !v.startsWith('//') ? v : '/';
}

export function renderReportPage(input: {
  hostname: string;
  page: string;
  done: DoneCode | null;
  turnstileSiteKey: string | null;
}): string {
  const e = escapeHtml;
  const ok = input.done === 'sent';
  const notice = input.done
    ? `<p class="notice${ok ? '' : ' err'}" role="${ok ? 'status' : 'alert'}">${e(DONE[input.done])}</p>`
    : '';
  const form = ok
    ? ''
    : `<form method="post" action="${REPORT_PATH}">
<input type="hidden" name="page" value="${e(input.page)}">
<label for="category">What is wrong with this website?</label>
<select id="category" name="category" required><option value="">Choose a reason</option>${CATEGORIES.map(
        ([value, label]) => `<option value="${value}">${e(label)}</option>`,
      ).join('')}</select>
<label for="details">Details</label>
<textarea id="details" name="details" required minlength="10" maxlength="2000" aria-describedby="details-hint"></textarea>
<p id="details-hint" class="hint">What you saw, and where on the website. At least 10 characters.</p>
<label for="email">Your e-mail (optional)</label>
<input id="email" name="email" type="email" maxlength="254" autocomplete="email" aria-describedby="email-hint">
<p id="email-hint" class="hint">Only if you want us to be able to reply. It is not shown to the website owner.</p>
<div class="hp" aria-hidden="true"><label for="website">Leave empty</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
${input.turnstileSiteKey ? `<div class="cf-turnstile" data-sitekey="${e(input.turnstileSiteKey)}"></div>` : ''}
<button type="submit">Send report</button>
</form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Report abuse</title><style>${STYLE}</style>${
    input.turnstileSiteKey && !ok
      ? `<script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>`
      : ''
  }</head><body><main>
<h1>Report abuse</h1>
<p>You are reporting <strong>${e(input.hostname)}</strong>${input.page !== '/' ? ` (page ${e(input.page)})` : ''}. The platform team reviews every report; the website owner does not see who sent it.</p>
${notice}
${form}
</main></body></html>`;
}

const DONE_CODES = new Set<string>(Object.keys(DONE));

/** GET /_report */
export function serveReportPage(
  request: Request,
  hostname: string,
  deps: Pick<ReportDeps, 'turnstile'>,
  common: Common & { secure: boolean },
): Response {
  const url = new URL(request.url);
  const done = url.searchParams.get('done');
  const html = renderReportPage({
    hostname,
    page: pagePath(url.searchParams.get('page')),
    done: done && DONE_CODES.has(done) ? (done as DoneCode) : null,
    turnstileSiteKey: deps.turnstile?.siteKey ?? null,
  });
  return new Response(common.head ? null : html, {
    status: 200,
    headers: headers(common, common.secure, Boolean(deps.turnstile)),
  });
}

async function siteverify(secret: string, token: string): Promise<boolean> {
  const response = await fetch(`${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ secret, response: token }).toString(),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) return false;
  const body = (await response.json()) as { success?: unknown };
  return body.success === true;
}

function back(done: DoneCode, page: string, common: Common): Response {
  const query = new URLSearchParams({ done, ...(page !== '/' ? { page } : {}) });
  const h = new Headers({
    location: `${REPORT_PATH}?${query.toString()}`,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
  });
  if (common.correlationId) h.set('x-correlation-id', common.correlationId);
  return new Response(null, { status: 303, headers: h });
}

const CATEGORY_SET = new Set<string>(CATEGORIES.map(([value]) => value));

/** POST /_report */
export async function serveReportPost(
  request: Request,
  hostname: string,
  deps: ReportDeps,
  common: Common & { origin: string },
): Promise<Response> {
  if (!sameOrigin(request, common.origin)) {
    deps.logger.warn('sites.report.cross_origin');
    return back('refused', '/', common);
  }
  const type = request.headers.get('content-type') ?? '';
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (!type.startsWith('application/x-www-form-urlencoded') || declared > REPORT_LIMITS.bodyBytes) {
    return back('invalid', '/', common);
  }
  const raw = await request.text();
  if (raw.length > REPORT_LIMITS.bodyBytes) return back('invalid', '/', common);
  const form = new URLSearchParams(raw);
  const page = pagePath(form.get('page'));
  // A bot that fills the hidden field is told it worked, and nothing is stored.
  if ((form.get('website') ?? '') !== '') return back('sent', page, common);

  const category = form.get('category') ?? '';
  const details = (form.get('details') ?? '').trim();
  const email = (form.get('email') ?? '').trim();
  if (!CATEGORY_SET.has(category) || details.length < 10 || details.length > 2000 || email.length > 254) {
    return back('invalid', page, common);
  }

  const hashed = deps.ipKey ? ipHash(deps.ipKey, clientIp(request)) : null;
  const allowed =
    (await deps.limiter.allow(`report:ip:${hashed ?? 'unknown'}`, REPORT_LIMITS.perIpPerHour, 3600)) &&
    (await deps.limiter.allow(`report:host:${hostname}`, REPORT_LIMITS.perHostPerHour, 3600));
  if (!allowed) return back('slow', page, common);

  if (deps.turnstile) {
    const token = form.get('cf-turnstile-response') ?? '';
    const verify = deps.verifyCaptcha ?? siteverify;
    const passed =
      token.length > 0 &&
      token.length <= 2048 &&
      (await verify(deps.turnstile.secret, token).catch(() => false));
    if (!passed) return back('captcha', page, common);
  }

  const result = await deps.submit({
    hostname,
    pagePath: page,
    category: category as AbuseCategory,
    details,
    reporterEmail: email === '' ? null : email,
    ipHash: hashed,
  });
  if (result === 'ok') deps.logger.info('sites.report.filed', { category });
  return back(result === 'ok' ? 'sent' : result === 'limited' ? 'slow' : 'invalid', page, common);
}
