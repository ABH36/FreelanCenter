# Spike H - real Claude models against the product's block catalogue (Phase 4 S0, DG-07)

**Status: PARTIAL. Offline half EXECUTED 2026-12-26 (27/27 tests). Live half NOT EXECUTED: on hold by the Owner's decision of 2026-12-26 (no paid step now, `docs/governance/PHASE_4_PLAN.md` section 3, H1).**
Code: [spikes/spike-h-ai-live](../../spikes/spike-h-ai-live). No real model has been called and nothing has been spent.

**Update 2026-12-26 (P4 S1):** the harness became the product engine in `packages/ai`, with its tests; this spike keeps the golden requests, the spending limit and the live runner, and now measures that engine.

## Question

Do Claude Sonnet 5.6 and Claude Haiku 5.5 turn a request into a valid, correct edit of our real templates, and at what cost and speed?

## What the offline half shows

The real AI SDK (`ai` 7.1.4, `@ai-sdk/anthropic` 4.0.119) with a stubbed network:

- **The product's patch schema cannot be sent to the model as it is.** `updateSection.props` is an open record, and Claude's structured output returns `{}` for a record. The model therefore gets its own schema, and code converts the answer to `PatchOperation[]`. Two forms are ready to compare: `typed` (every block's fields spelled out, 20,096 characters) and `json` (props as a JSON string, 7,361 characters plus a longer prompt).
- Every block type converts in both forms and passes `applyPatch`. New testimonials and team members, images that are not on the site, unsafe links and markup are refused.
- Answers with the stop reasons `refusal`, `max_tokens` and `schema_enforcement_failed` are never used, even when they look complete.
- At most two repairs; the cost of every attempt is counted; a run stops before a call that could pass its limit.

## Not measured (needs the paid run)

Valid on the first try, repair rate, whether the edit is what was asked, time, tokens, cost, cache hits, injection resistance, Hindi and Hinglish quality, and which schema form works better. **No statement about these may be made from the offline tests.**

## Live run, ready to start

| Step  | Calls                                                                                  | Estimate       | Hard limit             |
| ----- | -------------------------------------------------------------------------------------- | -------------- | ---------------------- |
| Probe | 4 (two models, two schema forms)                                                       | about $0.10    | $1                     |
| Full  | 18 requests on both models: edits, copy, Hindi, Hinglish, edge cases and three attacks | $0.50 to $1.00 | $2 (`SPIKE_MAX_USD=2`) |

Demo templates only, no personal data. The steps to resume are in the Phase 4 plan, section 4.
