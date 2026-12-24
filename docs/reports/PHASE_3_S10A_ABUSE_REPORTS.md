# Phase 3, slice S10a: abuse reports (FR-ABU-01)

**Status:** built on `feat/p3-s10a-abuse-reports`; tests in section 5; **approved by the Owner 2026-12-23** ("S10a approve"); live migration applied 2026-12-23 before the merge, with the Owner's OK (section 8). **Date:** 2026-12-23 · **Requirements:** FR-ABU-01 (report-abuse link on every platform-hosted site; queue in admin; SLA-based takedown), SEC-17 (admin actions with step-up and audit), SEC-05 (no personal data in logs) · **Modules:** 15, 03, 06 · **Gap:** DG-45 · **Plan approved by the Owner 2026-12-23** ("s10 approve hai or tumari reccomedentation bhi sahi hai okay"): S10a before S10b. **Migration:** `20261223120000_p3_s10a_abuse_reports`.

## 1. Why

SRS §12 puts the abuse baseline in Phase 3, because public sites first go live in this phase. The baseline is a report-abuse link on every hosted site, a queue for platform admins, and takedown within a service level. The S9c review recorded it as the next slice.

## 2. What was built

| #   | Change                    | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **"Report abuse" link**   | `packages/blocks` footer: shown on every live site whatever the badge setting, `rel="nofollow"`, in English or Hindi with the site. It links `/_report?page=<path>`. Previews, staging and the editor do not show it.                                                                                                                                                                                                                                                                                                                                                                                    |
| 2   | **Report page**           | `apps/sites/lib/report.ts`: `GET /_report` shows a platform page (no tenant content, only the host name): category, details (10–2000 characters), optional e-mail. `POST /_report` files the report and redirects back with a result message. Served for any host the platform serves; unknown hosts get 404 (GET) or 405 (POST). `/_report` can never be a site page, because site paths start with a letter or digit.                                                                                                                                                                                  |
| 3   | **Form abuse controls**   | Same-origin POST, 8 KB body, honeypot, 5 reports per IP and 20 per host per hour (the S9c limiter, with memory fallback), Cloudflare Turnstile when `REPORT_TURNSTILE_SITE_KEY` and `REPORT_TURNSTILE_SECRET` are set (the CSP then allows only Cloudflare's challenge origin; the visitor's IP is never sent to Cloudflare). The IP is stored only as a keyed hash.                                                                                                                                                                                                                                     |
| 4   | **Database**              | Table `app.abuse_reports`: RLS forced; no tenant or visitor grant; the reported workspace and project as `reported_*` ids without foreign keys (not `workspace_id`: this is not tenant data), so a report outlives a deleted workspace. `app.submit_abuse_report` (app_public) validates the input, attaches the host's workspace and project, and caps 30 reports per host per hour under an advisory lock, so the cap holds even when the cache fails. `app.admin_list_abuse_reports` and `app.admin_resolve_abuse_report` (app_admin) require a step-up, mask the reporter's e-mail, and are audited. |
| 5   | **Admin queue**           | Admin console → "Abuse reports": open, actioned, dismissed or all, newest first. Open reports older than 24 hours (`ABUSE_REPORT_SLA_HOURS`) are marked. Each report shows its host, page, category, details, workspace link (to suspend), source and masked reporter. Closing needs a decision and a reason.                                                                                                                                                                                                                                                                                            |
| 6   | **Checks and registries** | `db:verify` (three new definer functions; `app_public` and `app_admin` function lists; `app_user` denied on the table), the isolation registry (non-tenant relation, admin probes for both console functions, the new server action), the data classification and the privacy inventory.                                                                                                                                                                                                                                                                                                                 |

## 3. Decisions

From the approved plan:

1. **S10a first, S10b (publish-time checks, FR-ABU-02) next.**
2. **Takedown uses the existing workspace suspension.** It is audited, takes every site of the workspace offline at once, and has a reason. Per-project takedown is part of the full ABU work in Phase 8.
3. **Reports are platform records.** The reported workspace never sees them or the reporter. The admin sees the reporter's e-mail masked.
4. **Turnstile is optional by configuration.** Without its keys the form still has its rate limits, honeypot and database cap. Setting the keys is a free Owner action (DG-45).

## 4. Security review

- **Visitor path:** the only new grant to `app_public` is `submit_abuse_report`. The function validates every field, refuses hosts and paths outside the allowed shapes, and caps per host. A direct read or insert by `app_public` or `app_user` is refused (tests).
- **Admin path:** both console functions call `app.admin_require`, so the caller must be an active platform admin with MFA, a live session and a step-up. A workspace owner and an admin without a step-up are refused (isolation probes). Closing a report is a compare-and-set from `open` with a required reason, audited against the reported workspace.
- **No open redirect:** the `page` value is accepted only as a path of the same site. The redirect target is always `/_report?…`.
- **CSP:** `default-src 'none'`, a hashed stylesheet, `form-action 'self'`. Script is allowed only from Cloudflare's challenge origin when Turnstile is on.
- **Privacy:** reporter e-mail and IP hash are personal data (classified, inventoried). Logs carry only the category.

## 5. Tests and evidence

| Suite                                                                                                                                                                                                                                                | Result  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `packages/db` `abuse-reports.test.ts` (new: filing, unknown host, invalid input, the 30-per-hour cap, no direct access, admin list/close/audit, step-up refusals)                                                                                    | 8/8     |
| `apps/sites` unit (13 new in `report.test.ts`: page, CSP, Turnstile, cross-site, honeypot, limits, captcha, database cap, footer link, unknown host)                                                                                                 | 121/121 |
| Visual regression baselines (CI Linux image, regenerated with `tests/quality/scripts/visual-baselines.sh`, now pinned to Playwright 1.65.2 like the project): every page is 63-66 px taller for the footer link, width unchanged; `check` mode 12/12 | 12/12   |
| `db:verify` (local)                                                                                                                                                                                                                                  | 53/53   |
| Database integration (full)                                                                                                                                                                                                                          | 188/188 |
| Workspaces integration                                                                                                                                                                                                                               | 246/246 |
| Isolation suite (new probes for the two admin functions)                                                                                                                                                                                             | 402/402 |
| E2E (the live site links the report page; a report is filed)                                                                                                                                                                                         | 25/25   |

## 6. CI-equivalent (local, 2026-12-23)

Branch `feat/p3-s10a-abuse-reports` on `7932b87`. `prettier --check` on every changed file (SQL and Prisma files are outside Prettier), `sync-plan:check`, `lint` (18 tasks), `typecheck` (18), `test` (15) and `build` (dashboard and sites) pass; `traceability` unchanged; local `db:verify` 53/53. Found and fixed during the run: the table first used `workspace_id`/`project_id`, which every isolation check reads as a tenant table (catalog, isolation, registry, `db:verify`); the columns are now `reported_workspace_id`/`reported_project_id`, and the local migration was rolled back and applied again (the live database never had the first version). The first E2E run hit the known cold-server sign-up flake (DG-44).

## 7. Cost

None for this slice. Cloudflare Turnstile is free. S10b's Google Web Risk check stays off until the Owner sets up a Google Cloud project: 100,000 lookups a month are free, then $0.50 per 1,000, and a billing account is likely needed.

## 8. Live migration (2026-12-23, Owner-approved, before the merge)

The Owner approved the live migration ("Live database migration: yes meri okay hai") and the slice ("S10a approve") on 2026-12-23. As with S8a and S8b, the migration ran **before** the merge, while production still served `main`. It only adds objects (two types, one table, three functions, grants), so the code on production kept working. The run was from the developer machine against the Supabase project as `migrator`. No secret, host name or user data was printed or stored.

| Step                                                     | Result                                                                                                                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only pre-check (read-only transaction, rolled back) | role `migrator`, not superuser, no BYPASSRLS, remote host; 16 migrations, none unfinished or rolled back, latest S8b; S10a not recorded; neither the table nor the types present                                          |
| `prisma migrate deploy` (`DB_TARGET=env`)                | applied `20261223120000_p3_s10a_abuse_reports`                                                                                                                                                                            |
| `db:verify --target env`                                 | **53 passed, 0 failed** (new: the three definer functions, `submit_abuse_report` the only new `app_public` function, the two admin functions for `app_admin` only, `app_public` and `app_user` denied on `abuse_reports`) |
| `test:live`                                              | two runs: 6 passed, 1 skipped (unchanged)                                                                                                                                                                                 |
| Post-check (read-only)                                   | 17 migrations, none unfinished, latest S10a; the table exists                                                                                                                                                             |

## 9. Production check (2026-12-24)

Merged in PR #126 (`e628a13`); deployed, health 200. The admin queue was checked in production together with S10b and S10c (`docs/reports/PHASE_3_S10C_BRAND_REVIEW.md`, section 9): the menu entry, the open filter with one system report, the "All" filter, and closing a report as dismissed with a reason all passed. A visitor report through a site's `/_report` page waits for a public domain (DG-33); it is covered by the E2E journey and `report.test.ts`.

## 10. Open items

- Owner actions (DG-45): the Turnstile keys for the `sites` project and the live migration OK.
- S10b (FR-ABU-02) follows.
