# Phase 4, slice S1: AI engine

**Status:** approved by the Owner, merged (PR #141, `bd86ea0`) and deployed on 2026-12-26; CI on main and the production deploy check passed. **Date:** 2026-12-26 · **Requirements:** FR-AI-01 (engine part), FR-AI-03, FR-AI-06 · **Migration:** none · **Plan:** `docs/governance/PHASE_4_PLAN.md`

**No real model has been called and nothing was spent** (Owner decision 2026-12-26, DG-07 and DG-50). Every result below comes from the real AI SDK with a stubbed network. It proves what our code does with an answer, not how good a model's answers are.

## 1. What was built (`packages/ai`)

| File          | Content                                                                                                                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.ts` | Model router. Each task (site edit, site copy, SEO, design audit, extraction) has a tier, effort, output limit and time limit; each tier has a model and its prices. Settings are data and are validated; S2 will load them from the database |
| `prompts.ts`  | The site-edit prompt with a version. `prompts.lock.json` holds a fingerprint of the prompt and the answer schema; a test fails when either changes without a new version                                                                      |
| `wire.ts`     | The answer schema for the model and its conversion to `PatchOperation[]` (from Spike H)                                                                                                                                                       |
| `policy.ts`   | Rules that a valid site cannot express: only the selected sections change; new links, phone numbers and e-mail addresses must come from the member's request                                                                                  |
| `engine.ts`   | `proposeSiteEdit`: request, answer, conversion, policy, whole-site validation with `applyPatch`, at most 2 repairs. Returns a proposal, "no change" or a failure code, with tokens and cost of every attempt                                  |
| `provider.ts` | Reads the key. Without a key AI is off                                                                                                                                                                                                        |

Spike H now runs this engine, so the paid test will measure the product code. Nothing in the apps calls the engine yet: users see no change.

Also in this slice: the E2E journey opens the sign-up form once before it starts and waits longer for the first sign-up (DG-44).

## 2. Security review

- **Untrusted answer:** it becomes a proposal only if the conversion, the policy and the whole resulting site are valid. The engine saves nothing; the draft changes only through the existing proposal and a member's Accept.
- **Injection:** site and request travel as labelled data, and `<` is escaped so text cannot close its label. The model has no tools and no database access. If planted text still steers it, code refuses a link, phone number or e-mail address that the member did not ask for. A `mailto:` link with a hidden `bcc` counts as such an address.
- **Invented people:** new testimonials and team members are refused in code.
- **Key:** read in one place, never returned or logged. The API address is fixed, so `ANTHROPIC_BASE_URL` cannot redirect customer text. A lint rule stops the `sites` app from importing the package.
- **Privacy:** SDK telemetry is off. The engine logs nothing. `attempts[].problems` can quote the site and must not be logged (stated in the code).
- **Cost:** a call starts only if its worst case fits `maxCostUsd`. Prompts above 100,000 tokens (upper-bound estimate) are refused. Calls without a usage report (timeout, lost connection) are reported as an upper bound for the ledger of S2.
- **Residual:** a web address written as plain text, not as a link, is not checked; the member sees it in the diff. After lost connections the SDK's own two retries can add up to two more calls beyond `maxCostUsd`. The engine has no rate limit or credit check: S2 and S3 add them, and it must not be offered to users before.

## 3. Evidence (local, 2026-12-26)

| Check                                                                                     | Result                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/ai` unit tests                                                                  | 76 of 76; coverage 98.9% statements, 89.6% branches (gate 80%, now part of `pnpm test`)                                                                                                                                                                                                     |
| Plan sync, lint, typecheck (37 tasks), unit tests (15 tasks), build (3 apps and packages) | pass                                                                                                                                                                                                                                                                                        |
| `pnpm audit --audit-level high`                                                           | pass (3 moderate)                                                                                                                                                                                                                                                                           |
| Isolation suite                                                                           | 404 of 404                                                                                                                                                                                                                                                                                  |
| Auth, workspaces, hosting integration                                                     | 213 of 213, 265 of 265, 46 of 46                                                                                                                                                                                                                                                            |
| `db:verify` (local), `db:drift`                                                           | 53 of 53; no drift                                                                                                                                                                                                                                                                          |
| E2E journey                                                                               | 26 of 26, first run after a dependency change                                                                                                                                                                                                                                               |
| **Database integration**                                                                  | **187 of 188.** `outbox-sweep-order.test.ts` cannot see its own rows because this computer's test database holds more than 500 pending rows from earlier runs (known, Phase 3 finding S0-8). It needs an empty database, as in CI; the local volume was not wiped. No database code changed |
| **`pnpm format:check`**                                                                   | **Fails locally** on 14 files that this slice does not touch. The files sampled have Windows line endings only in this checkout. All files of this slice pass                                                                                                                               |
| Not run                                                                                   | Job suite with the Inngest executor, isolation mutation check, template quality (axe, visual, Lighthouse): no related code changed; CI runs them on the pull request                                                                                                                        |

What the 76 tests cover: valid, broken, cut-off, refused and malicious answers; repair and its cost; planted instructions; invented phone numbers and e-mail addresses; section scope; provider errors 400, 401, 413, 429 and 529; timeout, cancel and lost connection; cost and size limits before any call; model settings; the missing key; and every block type in both answer schemas.

## 4. Not proven

Quality, validity rate, repair rate, speed, real cost, cache use and injection resistance of the real models; which answer schema works better; the task limits in `settings.ts` (starting values). All on hold: DG-07, DG-50.

## 5. Decisions and follow-ups

- Default models are Claude Sonnet 5.6 and Claude Haiku 5.5 (Owner, 2026-12-26). ADR-008 still names the older ones; its update waits for the live results.
- `@ai-sdk/anthropic` 4.0.119 does not know Sonnet 5.6 by name. Version 4.0.127 does and passes the 14-day release rule from 2027-01-04; take it before the live test.
- Prices proposed by the AI get their "confirm before Live" check in S4.

## 6. Rollback

Revert the pull request. No data, migration, setting or environment variable is involved.
