# ADR-015: Limits, queue and circuit breaker for AI requests

**Status:** Proposed (written with P4 S3; waits for the Owner's acceptance) · **Date:** 2026-12-27 · **SRS:** FR-AI-05, 8.4, R5 · **Related:** ADR-007 (Inngest), ADR-008 (Anthropic), ADR-013 (regions)

## Context

All workspaces share one Anthropic account. Its limits (lowest paid tier, read 2026-12-27: 4,000 requests, 2,000,000 input and 400,000 output tokens a minute for Claude Sonnet 5.6; a new account can start lower), its outages and our monthly budget hit everybody at once. FR-AI-05 asks for limits per user and per workspace, a global queue, backoff and a clear answer when AI is busy. A member waits for the answer in the editor, so the wait must be short and visible. Functions run at most 300 seconds on the current hosting plan.

## Options for places and turns

1. **Counters in Upstash.** Fast, but a second truth beside the credit ledger: a crash between the two leaves a place taken or a credit held.
2. **Every AI request as an Inngest job.** Durable and fair per key, but the free plan runs 5 steps at once for the whole product, and each member request would pay for the way through a queue and back to the browser.
3. **In Postgres, in the transaction that holds the credits.** A running request is the `ai_jobs` row that S2 already writes, so places and credits cannot disagree.

## Decision

- **Per member: a token bucket in Upstash** (5 a minute, one back every 12 seconds), as the SRS says. It stops quick repeats before they reach the credit functions. If Upstash fails, each instance keeps the same limit in its own memory and reports the outage.
- **Places in Postgres** (option 3): 3 requests at once per workspace, 10 on the platform. `app.ai_reserve` decides one request at a time under one lock, and takes place and credits together.
- **Turns:** the workspace with the fewest running requests is next; between equals, the one that has waited longest. A request asks again every second for at most 20 seconds and holds no credits meanwhile. Then the member reads that AI is busy and when to try again.
- **Circuit breaker per model in Postgres:** five provider failures in a row, or one refusal of our key or balance, pause the model for 30 seconds. Then one test request runs; a failure doubles the pause, up to 5 minutes. A `Retry-After` of the provider is respected within that. Failures that a single request can cause (a rejected request, a cancelled one, a timeout after a repair) do not count, so no customer can pause AI for the others.
- **Failed requests:** they are free for the workspace, so they are limited to $2 of real cost per workspace and day (India time).
- **Member requests run in the app; background AI (SEO after publish, S6) runs on Inngest** and goes through the same `app.ai_reserve`.
- All numbers are columns of `app.ai_settings`.

## Consequences

- No new vendor and no new cost. Upstash gets one command per AI request; the free plan has 500,000 a month.
- One lock for the platform is enough for this size: each decision takes milliseconds. It becomes a limit with hundreds of waiting requests.
- Waiting costs function time and one short transaction per second and request.
- Backoff inside a call stays with the AI SDK (two retries, S1). The breaker sees only the final result.
- Interactive and background requests are not yet told apart; S6 must keep places free for members.

## Evidence

`packages/db/test/integration/ai-limits.test.ts`, `packages/workspaces/test/integration/ai-limits.test.ts` (including 50 members at once) and `docs/reports/PHASE_4_S3_AI_LIMITS.md`. The provider is stubbed; behaviour against the real limits is on hold (DG-50).

## Revisit when

The real account's limits are known (before AI is switched on), plans get different limits (Phase 6), requests often wait, or the hosting plan changes.
