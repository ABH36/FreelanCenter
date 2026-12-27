# Phase 4 (AI Automation): approved plan and work on hold

**Status:** plan approved by the Owner 2026-12-26. **Scope:** FR-AI-01 to FR-AI-11, ADM-04, FR-SEO-04 (name, address, phone check). FR-AI-12 is out (COULD).

This file records the plan and the Owner's decisions. The requirements are in `SRS.md` §8 and §12; the contract is module 07.

## 1. Slices

One pull request each, in this order. Each slice follows the Owner's steps: plan, approval, build, full evidence, approval, live migration with its own OK before the merge, push after asking, merge on the Owner's OK, production check, docs.

| Slice | Content                                              | Requirement         | Migration | Status                                                                                           |
| ----- | ---------------------------------------------------- | ------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| S0    | Live test of the real models                         | DG-07, ADR-008      | No        | Offline half built; live half **on hold** (section 3)                                            |
| S1    | AI engine: router, prompts, validation, repair       | FR-AI-01, 03, 06    | No        | Built with a stubbed model; merged and deployed 2026-12-26 (PR #141)                             |
| S2    | Credit ledger, AI jobs, model table, platform limits | FR-AI-04            | Yes       | Built with a stubbed model; merged and deployed 2026-12-27 (PR #142)                             |
| S3    | Rate limits, queue, circuit breaker                  | FR-AI-05            | Yes       | Built with a stubbed model; merged and deployed 2026-12-27 (PR #143)                             |
| S4    | Prompt panel, diff, Accept and Reject                | FR-AI-01            | No        | **On hold**: needs S0 live and the production key                                                |
| S5    | Copy in English, Hindi and Hinglish; category fix    | FR-AI-02, DG-49     | No        | **On hold**: needs S4. The category fix needs no AI and can be taken alone                       |
| S6    | Autopilot SEO after publish                          | FR-AI-07            | Yes       | **On hold**: needs S4                                                                            |
| S7    | Usage and admin cost dashboards                      | FR-AI-11, ADM-04    | Yes       | Approved 2026-12-27, built before S4 (needs no paid credits); live migration applied; merge open |
| S8    | Theme colours from a logo                            | FR-AI-08            | No        | The deterministic part needs no AI; the AI fallback is **on hold**                               |
| S9    | AI design audit; name, address, phone check          | FR-AI-09, FR-SEO-04 | No        | The deterministic checks need no AI; the AI part is **on hold**                                  |
| S10   | Image suggestions                                    | FR-AI-10            | Yes       | **On hold**: needs R2 (DG-35, DG-51)                                                             |
| S11   | 90 golden prompts, margin analysis, phase report     | SRS §12             | No        | **On hold**: needs S0 live and S4 to S9                                                          |

## 2. Decisions (Owner, 2026-12-26)

- **Models:** Claude Sonnet 5.6 for heavy tasks, Claude Haiku 5.5 for light ones. ADR-008 still names the older defaults; its update comes to the Owner with the S0 live results.
- **Budget limits:** development $20 and production $25 a month, in two separate Claude Console workspaces, auto-reload off, e-mail alerts at 50% and 80%. These are limits, not fees.
- **Credits (beta):** 1 credit = $0.01 of provider cost, 200 per workspace per month. The selling price is decided after the margin analysis of S11. Until Phase 6 only a platform admin gives top-ups.
- **Credit rules (S2, approved 2026-12-26):** a request holds up to 30 credits ($0.30) and pays its real cost. A failed request costs the customer nothing; the platform counts its real cost. Monthly credits are spent first and end with the month; extra credits stay. A month starts on the 1st, India time. AI starts switched off, with a platform cap of $25 a month.
- **AI limits (S3, approved 2026-12-27):** 5 requests a minute per member; 3 at once per workspace and 10 on the platform; up to 20 seconds of waiting; at most $2 of failed requests per workspace and day.
- **AI-made prices** must be confirmed by a member before Live. The AI never writes testimonials or team members.
- **SEO suggestions** are ticked in advance and applied only when a member accepts.
- **Queue:** a member's request runs in the app; background work runs on Inngest. Limits, turns and pauses: ADR-015.
- **Paid evals** run on a developer's computer inside the budget, never in CI. CI fails when a prompt or model changes without new results (from S11, when the first results exist).
- **Keys:** development in `packages/ai/.env.local` (git-ignored); production only in the Vercel `dashboard` project, Production, marked Sensitive. Never in the `sites` project, in Preview (DG-30), in GitHub or in chat.
- **No paid step now (2026-12-26):** the Owner has a Claude Pro plan. It includes no API credits (only Max, Ultra and Team do), and a claude.ai sign-in may not power a product without Anthropic's approval. The Owner chose to spend nothing now, to build S1 to S3 with a stubbed model, and to keep the paid work on record here.

## 3. On hold because it needs money

Nothing below is closed or dropped. Prices are to be read again on the day of the decision.

### Phase 4

| #   | Work on hold                                                                                                               | What it needs                                                                                                             | Known cost (2026-12-26)                                                                  | What stays unproven until then                                                                                          | Take it up              | Gap   |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----- |
| H1  | S0 live test: probe (4 calls), then 18 requests on both models. The runner is ready                                        | Claude Console workspace `freelancenter-dev`, credits, a key in `packages/ai/.env.local`; the Owner's OK for the run      | One-time $5, the smallest purchase. Estimate for both runs $0.60 to $1.10, hard limit $3 | Whether the real models return valid answers in our schema, repair rate, time, cost, cache use, resistance to injection | Before S4 at the latest | DG-07 |
| H2  | ADR-008 update to the new default models                                                                                   | H1 results, then the Owner's OK                                                                                           | None                                                                                     | The ADR names older models                                                                                              | With H1                 | DG-07 |
| H3  | S4, S5, S6 and the AI parts of S8 and S9: tests with real answers                                                          | Development credits                                                                                                       | Part of the estimate of $30 to $60 for all Phase 4 tests, one time                       | Quality of edits, English, Hindi and Hinglish copy, SEO text, audits                                                    | With each slice         | DG-50 |
| H4  | AI switched on in production                                                                                               | Second Console workspace and its key in Vercel (`dashboard`, Production)                                                  | By use: estimate $4 to $5 a month for 100 requests, $25 for 600; limit $25               | No customer can use AI; without a key AI stays off and the editor works as today                                        | With S4                 | DG-50 |
| H5  | S11: 90 golden prompts (gym, taxi, wedding), at least 99% valid after repair, heavy edits p95 within 25 s, margin analysis | H1 and H3                                                                                                                 | In the $30 to $60 above                                                                  | The Phase 4 acceptance criteria. **Phase 4 cannot be accepted without this**                                            | End of Phase 4          | DG-50 |
| H6  | Golden prompts for the other categories (salon, clinic, restaurant, coaching, real estate, distributor)                    | H5 and templates for those categories (DG-49)                                                                             | Not estimated                                                                            | AI quality outside the three categories                                                                                 | Before launch           | DG-52 |
| H7  | S10 image suggestions                                                                                                      | Cloudflare R2, which asks for a payment method and a usage-billed subscription (DG-35); choice of a licensed image source | 10 GB a month free, then by use                                                          | FR-AI-10 (SHOULD)                                                                                                       | With DG-35              | DG-51 |

### Earlier phases, still on hold for the same reason

| Work on hold                                                                       | What it needs                                                      | Take it up                       | Gap   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------- | ----- |
| Public Live and staging addresses, edge WAF rules                                  | A registered domain (yearly fee)                                   | Before the public launch         | DG-33 |
| E-mail to new accounts (they cannot verify and sign up on production)              | A sending domain, so the same domain purchase                      | Before the first outside user    | DG-10 |
| Image uploads on production                                                        | Cloudflare R2 with a payment method                                | Before the public launch         | DG-35 |
| Commercial hosting                                                                 | Vercel Pro (monthly fee); the Hobby plan is for non-commercial use | Before the first paying customer | DG-34 |
| Report-form Turnstile keys                                                         | Free, but only after the domain                                    | After DG-33                      | DG-45 |
| Google Web Risk link check                                                         | A Google Cloud billing account; 100,000 lookups a month free       | Optional, before agencies        | DG-45 |
| Legal review of privacy, terms and sending content to an AI provider outside India | A lawyer                                                           | Before launch                    | DG-12 |

## 4. How to resume

1. At platform.claude.com create the workspace `freelancenter-dev`, buy credits, keep auto-reload off, set the workspace spend limit and the e-mail alerts.
2. Create a key in that workspace and save it after `ANTHROPIC_API_KEY=` in `packages/ai/.env.local`. Not in `apps/sites/.env.local`, not in chat.
3. State the cost and get the Owner's OK, then run `pnpm --filter @platform/spike-h-ai-live spike:live` (probe) and the same with `SPIKE_STEP=full SPIKE_MAX_USD=2`.
4. Write the results into `docs/spikes/SPIKE_H_AI_LIVE.md`, bring the ADR-008 update to the Owner and update DG-07.
