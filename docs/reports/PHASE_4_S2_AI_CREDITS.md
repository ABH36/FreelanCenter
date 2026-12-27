# Phase 4, slice S2: AI credits

**Status:** approved by the Owner on 2026-12-27; live migration applied; merged and deployed on 2026-12-27 (PR #142); production check passed on 2026-12-27. **Date:** 2026-12-26 · **Requirements:** FR-AI-04 (ledger, grants, top-ups, blocking), FR-AI-06 (models and prices as data) · **Migration:** `20261226180000_p4_s2_ai_credits` (additive) · **Plan:** `docs/governance/PHASE_4_PLAN.md`

**No real model has been called and nothing was spent.** AI stays off on production: the platform switch starts off and no provider key exists (DG-50). Members see their credits but cannot start an AI request yet; that screen is S4.

## 1. Rules (approved by the Owner 2026-12-26)

| Rule             | Behaviour                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit             | 1 credit = $0.01 of provider cost. Stored in thousandths of a credit                                                                                          |
| Monthly credits  | 200 per workspace, written at the first request of the month. A month starts on the 1st, India time. Unused ones end with the month                           |
| Extra credits    | Added by a platform admin, 1 to 1,000 at a time, with a reason. They stay until used, after the monthly ones                                                  |
| Holding          | A request holds up to 30 credits before the model is called. With fewer left it holds those, if they cover the first call; otherwise it is refused            |
| Charging         | A finished request pays its real cost, rounded up to a thousandth of a credit and never more than it held. "Nothing to change" is a finished request and pays |
| Failure          | A failed request costs the workspace nothing. Its real cost still counts for the platform                                                                     |
| Lost request     | After 15 minutes without a result the held credits come back, at the workspace's next request or in the nightly check. The platform counts the worst cost     |
| Same click twice | One charge. The second one is refused                                                                                                                         |
| Platform limits  | Switch (starts off) and a monthly cap ($25). A request that could pass the cap is refused before it starts                                                    |

## 2. What was built

- **Database:** `ai_credit_ledger` (append-only, also for the table owner), `ai_jobs`, `ai_models`, `ai_settings`, `ai_platform_months`; functions `ai_reserve`, `ai_settle`, `ai_credit_balance`, `ai_active_models`, `ai_reconcile` for the app and `admin_get_ai_settings`, `admin_set_ai_settings`, `admin_get_ai_credits`, `admin_add_ai_credits` for the console. The balance is always the sum of the ledger; no stored balance can drift.
- **Service** (`packages/workspaces/src/ai.ts`): the credits view, and `runSiteEdit`, the only way to call the engine: hold in one transaction, run with no transaction open, settle in another (three tries, then the nightly check).
- **Nightly check:** Inngest function `ai.credits.reconcile.v1`, 03:00 India time. It closes lost requests and compares ledger, jobs and platform totals. A difference is logged as an error and never repaired automatically.
- **Screens:** "AI credits" for owners, admins and editors; in the admin console the page "AI" (switch, cap, month's spend) and "AI credits" on a workspace. The workspace's audit log shows added credits.

## 3. Security review

- **Tenant isolation:** both tenant tables have `workspace_id`, forced RLS and composite foreign keys. Members can only read; every write goes through a function that takes the workspace and the member from the transaction context.
- **Nothing about money comes from the browser:** amounts, prices, model and limits come from the database. The browser sends only a request id.
- **Parallel requests:** one workspace is serialised by a lock, the platform cap by the month's row. All functions take locks in the same order, so they cannot block each other for good.
- **Admin:** each function checks admin role, TOTP and step-up in the database. Changes need a reason and are audited. A form sent twice adds once.
- **Privacy:** no request, site or answer text is stored or logged (tested). Members never see the platform's cost.
- **Residual:** failed requests are free for the customer but not for the platform, so somebody could use up the monthly cap. Rate limits come in S3, before any member can start a request. Added credits cannot be taken back yet (DG-53).

## 4. Evidence (local, 2026-12-26 and 27)

| Check                                                | Result                                                                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sync-plan, lint, typecheck, unit tests, build        | Pass                                                                                                                                                           |
| Dependency audit (level high)                        | Pass; 3 moderate advisories, none high                                                                                                                         |
| Database verification / schema drift                 | 57 of 57 / none                                                                                                                                                |
| Database integration                                 | 215 of 216. The one failure is `outbox-sweep-order`: old pending rows in this local database, known since S0 and not from this slice. CI uses a fresh database |
| of which AI credits                                  | 28 of 28                                                                                                                                                       |
| Workspace services                                   | 285 of 285                                                                                                                                                     |
| Sign-in and accounts                                 | 213 of 213                                                                                                                                                     |
| Host routing / jobs with the Inngest executor        | 46 of 46 / 8 of 8                                                                                                                                              |
| Tenant isolation                                     | 428 of 428                                                                                                                                                     |
| Isolation mutation check                             | 15 of 15, second run                                                                                                                                           |
| End-to-end in the browser, with axe on the new pages | 28 of 28, second run                                                                                                                                           |

**End-to-end, first run:** failed at the new credits page after 6 tests: the page was still rendering after 20 seconds on a cold development server while three other suites were running. Run alone, without a code change, all 28 passed.

**Mutation check, first run:** 14 of 15. With the right to write the credit ledger given to the tenant role on purpose, the isolation suite stayed green, because its INSERT check reads the row back and the read policy refused that. The real database never had this right (checked by the database suite and `db:verify`). The isolation suite now checks the missing INSERT right directly.

Not run locally: template quality (this slice changes no template or renderer) and the secret scan; CI runs both.

What the credit tests cover: hold, charge, refund and rounding; monthly before extra credits; parallel requests against one balance; the same request twice, also at the same moment; a lost request; month change; a request that crosses midnight; switch and cap; viewer, suspended workspace, other workspace, other member; direct writes; admin limits, repeats and audit; settling that fails once, twice and for good.

## 5. Before and after the merge

1. **Before the merge: done on 2026-12-27** with the Owner's OK. The live migration was the only pending one and only adds tables and functions. Afterwards: no schema drift, database verification 57 of 57, live read-only tests 6 passed and 1 skipped, both production health checks 200.
2. **After the deploy: done on 2026-12-27.** The Inngest app `platform-dashboard` was resynced once: 8 functions instead of 7, with `ai.credits.reconcile.v1` at 21:30 UTC.
3. **Production check through the browser: passed on 2026-12-27, all 11 steps.** AI off, $0.00 of $25.00 spent, 200 credits; one top-up of 10 credits; 210 credits available; the top-up in the platform and the workspace audit log.

Findings of the check:

- The workspace audit log shows when a platform admin looked at its AI credits. This is intended: every admin view of a workspace is recorded there. The entry had no proper name ("Admin ai credits viewed"); it now reads "AI credits viewed".
- The page "AI credits" took 7.1 seconds at the first opening. In the check of S3 on the same day it took 1.3 to 2.8 seconds, so nothing was changed.

## 6. Rollback

Revert the pull request; the new tables then stay unused. To stop AI at once without a deploy, use the switch in the admin console.
