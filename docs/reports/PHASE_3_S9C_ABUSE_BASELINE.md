# Phase 3, slice S9c: abuse baseline

**Status:** built on `feat/p3-s9c-abuse-baseline`; tests in section 5; **awaiting the Owner's approval**. **Date:** 2026-11-29 · **Requirements:** SEC-09 (abuse-resistant public paths), SEC-19 (rate limits), FR-ABU-01..06 (baseline part), FR-OBS-01 (alerting) · **Modules:** 15, 05, 06 · **Gap:** DG-37 (e) · **Plan approved by the Owner 2026-11-29** ("S9c plan yes i approve or haa tumre recommedation sahi hai okay"): new images limited to 100 per workspace per hour; review limits fall back to per-instance memory when Upstash is down. **Migration:** none.

## 1. Why

The S8a client review forms counted their limits in Upstash and let every request through when Upstash failed (DG-37 (e)). The S9 plan asked for one review of every public or repeatable path before agencies onboard: what limits it, where the count lives, and what happens when that store fails. That review found one more open path. Image uploads and crops had only a per-project total, and each image costs a full decode and four encodes on the server.

## 2. What was built

| #   | Change                       | Where                                                                                                                                                                                                                                                                                                                                                    |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Review limits never open** | `apps/sites/lib/rate-limit.ts`: when Upstash fails, each instance applies the same limits (30 per link per hour, 10 per IP per minute) in its own memory until Upstash answers again. The outage is reported as an error log line `sites.review.rate_limit_store_down` and a Sentry warning, at most once a minute per instance.                         |
| 2   | **Hourly image limit**       | `packages/workspaces/src/assets.ts`: `requestUpload` and `crop` refuse a new image once the workspace has made 100 in the last hour (`ASSET_LIMITS.perWorkspacePerHour`). The count is in Postgres under RLS, so the limit holds whatever else is down. New error `UPLOAD_RATE_LIMITED`: "You have uploaded many images recently. Try again in an hour." |
| 3   | **Abuse baseline table**     | Module 15: each path, its limit, the store that counts it, its behaviour when the store fails, and the test that proves it.                                                                                                                                                                                                                              |
| 4   | **Attack runbook**           | Module 15: how to see an attack, Vercel "Attack Mode" (free on every plan; checked in Vercel's documentation 2026-11-29), closing abused links, rotating the preview secret, and recording the incident.                                                                                                                                                 |
| 5   | **Threat model**             | Two rows: review-form spam while Upstash is down; upload floods.                                                                                                                                                                                                                                                                                         |

## 3. Decisions

From the approved plan:

1. **Per-instance memory, not refusal**, when Upstash is down. Real clients can still comment; spread across a few instances the limit is looser but never open; the database caps 300 comments per version.
2. **100 new images per workspace per hour**, counted in Postgres. A 200-image project needs two hours; uploads by members of other workspaces are unaffected.
3. **Left out, recorded in the gap register:**
   - captcha on the review forms (P5, with the client portal);
   - the abuse report link, its admin queue and the Safe-Browsing check: Phase 3 deliverables in SRS §12, planned as the next slice (S10); blocklists and full takedown are Phase 8 ("ABU full");
   - custom WAF rules (Vercel Pro, paid).

## 4. Security review

- The fallback never widens access. It only decides whether a request is counted, and a request that passes still meets every other check: token, same-origin, honeypot, body size and the database rules.
- The image limit is checked inside the same RLS transaction as the insert, so a member counts only their own workspace's images and cannot affect another's. The count and the insert are not one atomic step, so two exactly simultaneous requests can pass at the 100th image. That overshoot is bounded and acceptable for a cost limit.
- The alert and the log line carry only the error name and the event, with no IP, token or content (SEC-05).

## 5. Tests and evidence

| Suite                                                                                                             | Result  |
| ----------------------------------------------------------------------------------------------------------------- | ------- |
| `apps/sites` `review.test.ts` (the fail-open test is replaced: memory fallback, once-a-minute report, store back) | 24/24   |
| `assets.test.ts` integration (new: 100 per hour, 101st refused, another workspace unaffected)                     | 9/9     |
| Workspaces integration (full)                                                                                     | 246/246 |
| Isolation suite                                                                                                   | 402/402 |
| E2E                                                                                                               | 25/25   |

## 6. CI-equivalent (local, 2026-11-29)

Branch `feat/p3-s9c-abuse-baseline` on `fe14ad0`. `prettier --check` on every changed file, `sync-plan:check`, `lint` (18 tasks), `typecheck` (18), `test` (15) and `build` (dashboard and sites) pass; `traceability` unchanged. Workspaces integration 246/246 and isolation 402/402 (2026-11-29); E2E 25/25 in 13.5 minutes (2026-12-23). Earlier E2E runs did not count: Playwright 1.65.1 (PR #117) needed its browser downloaded, stale `vitest` 5.0.5 links in three packages had to be relinked, and one run hit the development server's first compile after the dependency update.

## 7. Cost

None. Vercel Attack Mode is free on every plan, and traffic it blocks does not count toward usage. Upstash stays on its free tier.

## 8. Open items

- `SENTRY_DSN_SITES` is set in Vercel Production for the sites project (checked 2026-11-29, name only), so the warning reaches Sentry; locally and in CI only the log line remains.
- The abuse report link, its admin queue and the Safe-Browsing check (Phase 3 in SRS §12) follow as S10.
- The items left out on purpose (section 3) stay in the gap register.
