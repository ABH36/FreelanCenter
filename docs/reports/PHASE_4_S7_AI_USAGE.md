# Phase 4, slice S7: AI usage and cost

**Status:** approved by the Owner 2026-12-27; live migration applied; merged and deployed 2026-12-27 (PR #145); production check passed the same day. **Date:** 2026-12-27 · **Requirements:** FR-AI-11, FR-ADM-04 · **Migration:** `20261227180000_p4_s7_ai_usage` (additive) · **Plan:** `docs/governance/PHASE_4_PLAN.md` (approved by the Owner 2026-12-27)

**AI stays off on production and nothing was spent.** Until it is switched on, both pages show zeros there. S7 was taken before S4 to S6 because it needs no paid API credits.

## 1. What was built

- **Workspace, page "AI credits":** a "Usage" panel for this month and the five before it: requests, failed requests and credits by project (the 20 with most credits, then one line for the others) and by kind of request. Owners, admins and editors see it, viewers do not, as before. Our cost in dollars is never part of it.
- **Admin console, page "AI":**
  - share of the monthly cap that is spent, with a notice at 50%, 80% and 100%;
  - for each of the six months: credits used and their worth ($0.01 each), provider cost, credits minus cost, failed requests by reason with their cost, models and tasks with tokens, and workspaces by cost (25 a page);
  - background jobs that failed in the last 7 days.
- **Database:** three read functions for `app_admin` (`admin_get_ai_usage`, `admin_list_ai_usage`, `admin_get_job_failures`) and two indexes. No new table; no existing row changes.

## 2. Rules

- A request belongs to the month it was made in, India time, like the credits and the cap.
- Cost includes calls that got no answer, at their highest possible cost. This is the number the cap counts, so the page and the cap agree.
- "Credits minus cost" is not called profit: monthly credits are given away, and there is no payment before Phase 6.
- Decisions of the Owner (2026-12-27): no split by member; the name "Credits minus cost".

## 3. Security review

- **Tenant isolation:** the workspace figures come from `ai_jobs` through the workspace's own RLS transaction. An unknown month in the address falls back to the current one.
- **Admin:** all three functions need TOTP and a step-up, checked in the database. The list names workspaces, so each view is audited (`admin.ai_usage.viewed`, with month and position). The totals name nobody and are not audited, like the settings beside them.
- **Least privilege:** for the job failures `svc_definer` may read only the function name and the time of a dead letter, not the error, the target or the workspace.
- **Privacy:** no member and no text appears; request text is not stored at all.

## 4. Evidence (local, 2026-12-27)

| Check                                                          | Result                                 |
| -------------------------------------------------------------- | -------------------------------------- |
| sync-plan, lint, typecheck, unit tests, build                  | Pass                                   |
| Dependency audit (level high)                                  | Pass; 3 moderate advisories, none high |
| Database verification / schema drift                           | 58 of 58 / none                        |
| Database integration                                           | 238 of 238, twice on the same database |
| Workspace services                                             | 311 of 311                             |
| Sign-in and accounts                                           | 213 of 213                             |
| Host routing / jobs with the Inngest executor                  | 46 of 46 / 8 of 8                      |
| Tenant isolation                                               | 439 of 439                             |
| Isolation mutation check                                       | 15 of 15                               |
| End-to-end in the browser, with axe on both pages with figures | 28 of 28, second run                   |

**End-to-end, first run:** 27 of 28. The admin test looked for the form field "Reason" by its label, and the new table "Failed requests by reason" matched too. The test now asks for the text field; no product code changed.

**Database integration, earlier runs:** one failed because a new test left a refused call unhandled (test corrected). One failed in `outbox-sweep-order` directly after the mutation check, whose 16 isolation runs had left more than 800 pending events on this local database. After these were closed, two runs in a row passed and left 20 events each.

Not run locally: template quality (this slice changes no template or renderer); CI runs it.

What the new tests cover: groups, months and the year change in India time; totals against the platform month and the credit ledger; failed, interrupted and running requests; paging and audit; a missing step-up; viewer, other workspace; unreadable columns of failed jobs; 30,000 requests in one month.

## 5. Not in this slice (DG-56)

- Income and profit per workspace: needs billing (Phase 6).
- Comparison with the provider's bill: needs the key (DG-50).
- Cost of hosting, e-mail and storage, and alerts by e-mail for unusual cost (NFR-COST-01).
- Failures of jobs that belong to no workspace, and the number of waiting background events: only in the logs and in Inngest.

## 6. Before and after the merge

1. **Before the merge:** the live migration, with the Owner's OK. Done 2026-12-27: it was the only pending one. Afterwards no drift, verification 58 of 58, live tests 6 passed and 1 skipped, both production health checks ok. The version now on production ignores the new functions.
2. **After the deploy: production check passed on 2026-12-27, all 13 steps.** Both pages show the six months and zeros, AI is off, $0.00 of $25.00 spent, no failed background job in 7 days, no dollar amount on the workspace page, and one audit entry for each month viewed. "AI credits" opened in 1.3 seconds and the admin page in 3.8 seconds. No Inngest change.

Findings of the check, corrected with this record:

- Choosing a month scrolled the page to the top, away from the figures. It now keeps its place; the end-to-end test checks this.
- September read "Sept", the other months have three letters. It now reads "Sep".

## 7. Rollback

Revert the pull request; the functions then stay unused.
