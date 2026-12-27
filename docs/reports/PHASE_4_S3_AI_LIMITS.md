# Phase 4, slice S3: limits, queue and circuit breaker for AI

**Status:** approved by the Owner 2026-12-27; live migration applied; not merged yet. **Date:** 2026-12-27 · **Requirement:** FR-AI-05 · **Migration:** `20261227120000_p4_s3_ai_limits` · **Decision record:** ADR-015 (accepted 2026-12-27) · **Plan:** `docs/governance/PHASE_4_PLAN.md`

**No real model has been called and nothing was spent.** AI stays off on production, and members still have no screen to start a request (S4).

## 1. Rules (approved by the Owner 2026-12-27)

| Rule            | Behaviour                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Per member      | 5 requests a minute, across all workspaces; one more every 12 seconds                                                                                                                |
| Per workspace   | 3 requests at once                                                                                                                                                                   |
| Platform        | 10 requests at once                                                                                                                                                                  |
| Queue           | Up to 20 seconds of waiting; no credits are held. Then "AI is busy", with the seconds until the next try                                                                             |
| Turn            | The workspace with the fewest running requests, then the longest wait                                                                                                                |
| Pause           | After 5 provider failures in a row the model rests for 30 seconds. One test request follows; each failure doubles the rest, up to 5 minutes. A refused key or balance pauses at once |
| Failed requests | At most $2 of real cost per workspace and day (India time). Requests already running can go slightly over                                                                            |

The numbers are stored in the database and change through a reviewed migration.

## 2. What was built

- **Database:** limits in `ai_settings`; tables `ai_queue` (waiting requests) and `ai_breakers` (pauses). `ai_reserve` now also decides about places, `ai_settle` also tracks the provider. Both keep their parameters, so the version now on production works with the new database.
- **Service:** the member limit (`packages/workspaces/src/ai-limits.ts`) on a new atomic token bucket in the shared store, the wait for a place, and four new messages with the seconds to wait.
- **Engine:** a refusal of our key or balance (`provider-rejected`) is now separate from a refusal of one request (`request-rejected`). Only the first pauses AI.
- **Admin console, page "AI":** running and waiting requests and the state of each model.

## 3. Security review

- **Tenant isolation:** `ai_queue` has `workspace_id` and forced RLS; members can only read their own line. `ai_breakers` is a platform table that no tenant role can read.
- **No customer can stop AI for others:** failures that a request can cause by itself do not count for the pause, and a busy workspace cannot take all places.
- **Budget:** the residual risk of S2 (free failed requests using up the monthly cap) is now limited per workspace and day. Several workspaces of one person still add up; the monthly cap remains the last limit.
- **Store down:** the member limit continues in each instance's memory; the database limits do not depend on the store.
- **Privacy:** the shared store gets the member's id in a key for at most a minute. Logs name neither the member nor any text.

## 4. Evidence (local, 2026-12-27)

| Check                                         | Result                                                                                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sync-plan, lint, typecheck, unit tests, build | Pass                                                                                                                                                           |
| Dependency audit (level high)                 | Pass; 3 moderate advisories, none high                                                                                                                         |
| Database verification / schema drift          | 58 of 58 / none                                                                                                                                                |
| Database integration                          | 231 of 232. The one failure is `outbox-sweep-order`: old pending rows in this local database, known since S0 and not from this slice. CI uses a fresh database |
| Workspace services, with 50 members at once   | 292 of 292                                                                                                                                                     |
| Sign-in and accounts                          | 213 of 213                                                                                                                                                     |
| Host routing / jobs with the Inngest executor | 46 of 46 / 8 of 8                                                                                                                                              |
| Tenant isolation                              | 439 of 439                                                                                                                                                     |
| Isolation mutation check                      | 15 of 15                                                                                                                                                       |
| End-to-end in the browser, with axe           | 28 of 28, fourth run                                                                                                                                           |

**End-to-end, runs 1 to 3 failed:**

- **Runs 1 and 2** timed out at the same test (turning a preview link off). The local database held 466 leftover templates from the test suites, so the templates page was 3.9 MB and took 13 to 16 seconds. The leftovers were archived in the local database, which gives it the same catalogue as CI. The page itself is recorded as DG-55.
- **Run 3** passed 24 tests; then the computer went to sleep for 49 minutes in the middle of test 25.
- **Run 4**, without a code change, passed all 28.

**Workspace services, first run:** one older test (lost events are sent again) timed out behind a backlog of local test events. It passed after the backlog was worked off, and then the whole suite passed.

**Live database, 2026-12-27:** only this migration was pending; it was applied with the Owner's OK. Afterwards: no drift, verification 58 of 58, live tests 6 passed and 1 skipped, both production health checks ok.

Not run locally: template quality (this slice changes no template or renderer); CI runs it.

## 5. Not in this slice

- The route with HTTP 429 and `Retry-After`, and the screens: S4. The service already returns the seconds.
- Behaviour against the real provider limits: on hold (DG-50).
- Different limits per plan, a console form for the limits and places kept free for members: DG-54.

## 6. Before and after the merge

1. **Before the merge:** the live migration, with the Owner's OK. Done 2026-12-27.
2. After the deploy: production check of the admin page "AI". No Inngest change in this slice.

## 7. Rollback

Revert the pull request; the version before it works with the new database. To stop AI at once, use the switch in the admin console.
