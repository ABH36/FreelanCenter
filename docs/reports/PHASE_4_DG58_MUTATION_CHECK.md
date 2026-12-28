# DG-58: the mutation check says only what it has seen

**Status:** approved by the Owner 2026-12-28; DG-58 closed with the merge. **Date:** 2026-12-28 · **Requirements:** SEC-02 (evidence), NFR-MAINT-01 · **Migration:** none · **Plan:** approved by the Owner 2026-12-28

Test tooling only. Nothing in the product, the live database or the settings changes, and it costs nothing.

## 1. Defects corrected

1. **"Suite green" for a suite that did not start.** The mutation check puts one security defect at a time into the local database and expects the isolation tests to fail. It counted failed tests only. When the setup of a test file breaks, vitest marks its tests as skipped, so 303 of 439 tests that never ran counted as green.
2. **Local suites used up the test limit.** Every local run adds simulated AI cost to one month row. USD 1,000 is the highest cap the database takes; after two days of runs the row reached it and no suite could reserve credits. CI starts from an empty database and was not affected.

No false pass was recorded: a mutation counts as caught only when its named test ran and failed.

## 2. What was built

- `tests/isolation/scripts/report.ts` holds the rules, apart from the script, with unit tests that need no database:
  - **Green:** every test ran and passed, and after the last mutation at least as many ran as at the start.
  - **KILLED:** every named test failed. **SURVIVED:** the whole suite ran and a named test did not fail. **NOT TESTED** (new): a named test did not fail, but part of the suite did not run. The script prints which file did not run and why.
  - SURVIVED, NOT TESTED and a suite that is not green all end with exit code 1.
- `enableAi` (`packages/db/src/testing.ts`), the setup that all suites with AI credits share, gives simulated cost back once the month row reaches half of the cap. It takes only requests that ended over an hour ago, and takes the same amount from the requests and from the month row in one transaction. A real difference between the two therefore stays visible to `app.ai_reconcile`.
- `enableAi` now refuses to run on a database that is not local. Before, only its callers made sure of that.

## 3. Security review

No product code, role, policy, function or grant changes. The setup uses the column grants that `svc_definer` already has. `@platform/db/testing` is not imported by application code. The check became stricter; no mutation was removed or changed.

## 4. Evidence (local, 2026-12-28)

**Both defects provoked on the local database:**

- With the month row above the cap, the script stopped before the first mutation with exit code 1 and named the five files with 303 tests that did not run, each with the reason `platform_limit`. The same report judged as a mutation run gives NOT TESTED.
- With the month row at USD 999.90, the isolation suite started and passed, 439 of 439. The row was at USD 40.29 afterwards, and `app.ai_reconcile` found no difference.

**All suites, each at the first run:**

| Check                                                                | Result                                 |
| -------------------------------------------------------------------- | -------------------------------------- |
| sync-plan, lint, typecheck, unit tests (13 new), traceability, build | Pass                                   |
| Dependency audit (level high)                                        | Pass; 3 moderate advisories, none high |
| Database verification / schema drift                                 | 58 of 58 / none                        |
| Database integration, 2 new                                          | 240 of 240, twice on the same database |
| Workspace services                                                   | 434 of 434                             |
| Sign-in and accounts                                                 | 213 of 213                             |
| Host routing / jobs with the Inngest executor                        | 46 of 46 / 8 of 8                      |
| Tenant isolation (also the first run of the mutation check)          | 439 of 439                             |
| Isolation mutation check, new rules                                  | 15 of 15; green before and after       |
| End-to-end in the browser                                            | 29 of 29                               |

Not run locally: template quality (no template or renderer changes); CI runs it.

## 5. After the merge

No production check in the browser, because the product does not change. The deployment and the health of both apps are confirmed as after every merge.

## 6. Rollback

Revert the pull request.
