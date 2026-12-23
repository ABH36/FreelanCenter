# 15 — Security, Privacy and Abuse Prevention

**Status:** Cross-cutting; P3 baseline, P8 launch gate. **SRS:** SEC-01..21, FR-ABU-01..06, FR-ONB-04, FR-LEAD-01/07.

## Outcome

Protect tenant data, client data, visitors and the public hosting platform throughout its lifecycle. Security is implemented in each feature, then independently verified before launch.

## Controls

- RLS plus server authorization for tenant separation; no service-role use in normal request paths.
- Input schemas, output encoding, CSP/security headers, CSRF/origin protections and safe redirects.
- Malware/file validation, rate limits/captcha, abuse reporting, blocklists and takedown workflow for public sites.
- Encryption in transit/at rest and envelope encryption for integrations; key rotation process.
- Data classification, purpose/retention/deletion/export with audit trail; no PII/secrets in logs.
- Dependency/supply-chain scanning, pinned CI actions, incident runbooks, backups and restore testing.

## Abuse baseline (P3 S9c, DG-37 (e); approved by the Owner 2026-11-29)

Every public or repeatable path, its limit, where the count lives and what happens when that store fails. "Fail closed" means the limit still holds.

| Path                                                                              | Limit                                                                                                                                           | Counted in                                   | When the store fails                                                                                       | Evidence                                                 |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Sign-in, sign-up, password reset, verification, 2FA, Google sign-in (Better Auth) | 3–10 per minute per endpoint and client IP (`RATE_LIMIT_RULES`); Turnstile on sign-up, password reset and verification e-mails; TOTP lockout    | Postgres (Better Auth `storage: 'database'`) | Fails closed (the request errors)                                                                          | `packages/auth` integration suite §5, captcha tests      |
| Client review comments and approvals (`/review/<key>/_review/…`)                  | 30 per link per hour, 10 per IP per minute; 16 KB body; honeypot; 300 comments per version; same-origin POST                                    | Upstash; the 300 cap in Postgres             | **S9c:** each instance keeps the same limits in memory; error log and Sentry warning at most once a minute | `apps/sites/lib/review.test.ts`                          |
| Review and preview link pages (`/s/`, `/p/`, `/review/`, `/preview/`)             | A forged or expired token never reaches the database; a clean path without its cookie answers 401 without a lookup; revocation answers cached   | —                                            | Revocation check fails closed (503)                                                                        | `staging.test.ts`, `preview.test.ts`                     |
| Image uploads and crops                                                           | **S9c:** 100 new images per workspace per hour; 200 per project; 10 MB, type sniffing, 40 MP decode cap                                         | Postgres                                     | Fails closed                                                                                               | `assets.test.ts` ("abuse baseline")                      |
| Workspaces, projects, invitations, preview links                                  | 5 / 100 / 50 per day; 100 preview links per person per day                                                                                      | Postgres                                     | Fails closed                                                                                               | workspace and template integration tests                 |
| Review links                                                                      | 10 active per project                                                                                                                           | Postgres                                     | Fails closed                                                                                               | publishing integration tests                             |
| Notification e-mails from client comments                                         | Grouped per link per 15 minutes                                                                                                                 | Postgres (outbox)                            | Sent later by the sweep                                                                                    | approval-gate integration tests                          |
| "Report abuse" form on every hosted site (`/_report`, P3 S10a)                    | 5 per IP and 20 per host per hour; 8 KB body; honeypot; same-origin POST; Turnstile when its keys are set; 30 per host per hour in the database | Upstash (memory fallback); Postgres          | App limits fall back to memory; the database cap fails closed                                              | `apps/sites/lib/report.test.ts`, `abuse-reports.test.ts` |
| Public sites and dashboard (volume)                                               | Vercel's platform DDoS mitigation                                                                                                               | Vercel                                       | —                                                                                                          | Runbook below                                            |

**Not in this baseline (gap register):** captcha on the review forms (with the client portal, P5), the abuse report link, its admin queue and the Safe-Browsing check (Phase 3, next slice S10), blocklists and full takedown (Phase 8), custom WAF rules (Vercel Pro, paid).

## Abuse reports (P3 S10a, FR-ABU-01; approved by the Owner 2026-12-23)

- Every live site's footer links `/_report?page=<path>`, a platform page on the same host (site paths can never start with `_`). It names the host, asks for a category (phishing, scam, malware, copyright, other), details (10–2000 characters) and an optional e-mail, and files the report through `app.submit_abuse_report` (app_public). The reported workspace never sees who reported.
- `app.abuse_reports` is a platform table: RLS forced, no tenant or visitor grant, workspace and project ids without foreign keys (a report outlives a deleted workspace).
- Admin console → "Abuse reports": open, actioned, dismissed or all, newest first; an open report older than 24 hours is marked. Closing needs a decision and a reason (3–500 characters); taking a site offline is the workspace's suspend control. Listing and closing are audited (`admin.abuse_reports.listed`, `admin.abuse_report.resolved`).

## Runbook: an attack or abuse on a public path

1. **See it:** Vercel → project → Observability or Logs (`vercel logs requests --project sites --query 'httpStatus:429'`), Sentry warnings such as `sites.review.rate_limit_store_down`.
2. **Challenge the traffic (free on every plan):** Vercel → the `sites` project → Firewall → "⋯" → "Enable Attack Mode" for 1, 6 or 24 hours. Browsers must pass a challenge; search engines, known webhooks and our own functions and crons pass. Non-browser clients that Vercel does not recognise may be blocked, so turn it on for the dashboard only if the dashboard itself is attacked, then check that background jobs (Inngest) still run. Blocked requests do not count toward usage.
3. **Close the door:** turn off the review or preview links being abused (Publish panel, Templates page). If many preview links leaked, rotate `PREVIEW_TOKEN_SECRET` (keep the old one as previous for a day if valid links must keep working).
4. **Abuse reports:** work the "Abuse reports" queue in the admin console within 24 hours; suspend the workspace when a report is confirmed, then close the report as actioned.
5. **Record it:** an incident note with times, paths, counts and actions, and a gap-register line for any control that was missing.

## Incident flow

```text
Detect/report → triage severity → contain (suspend/key revoke/feature flag)
→ preserve redacted evidence → notify required parties → remediate
→ verify → post-incident review and control update
```

## Evidence / gate

Threat model is updated per phase; security tests cover auth/RLS/IDOR/XSS/SSRF/upload/webhook replay/rate-limit bypass. Run external penetration test before launch (SEC-18), backup restore drill, privacy/legal review and abuse-response exercise. Read `SECURITY.md`, threat model, privacy inventory and data classification documents; none are substitutes for legal counsel.
