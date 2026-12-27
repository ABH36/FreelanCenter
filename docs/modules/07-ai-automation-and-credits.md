# 07 — AI Automation and Credits

**Status:** In progress (P4). S1 (engine) and S2 (credits, AI jobs, admin switch and cap) are merged; S3 (limits, queue, pauses) is built. All are tested with a stubbed model only and no member can start an AI request yet; live results are on hold (DG-07, DG-50). Plan: `docs/governance/PHASE_4_PLAN.md`. **SRS:** FR-AI-01..12; §8; SEC-07/12/17.

## Outcome

Use AI to accelerate structured website delivery without giving it direct authority over a customer site, data boundary or billing balance.

## Authoritative flow

```text
Authorized prompt + selected scope → rate/entitlement check → reserve credits
→ model router → untrusted PatchOperation[] → schema + policy validation
→ repair (max 2) or refund → diff preview → user accept/reject
→ optimistic draft apply + ChangeSet/audit → commit/refund ledger
```

The flow up to schema and policy validation is `proposeSiteEdit` in `packages/ai` (`docs/reports/PHASE_4_S1_AI_ENGINE.md`); it saves nothing. Models are configuration, not hard-coded identifiers. Light tasks and heavy creative tasks route separately. The model sees minimum necessary context; secrets, full cross-tenant data and instruction-bearing uploads are excluded. The output cannot persist unless it validates and a user accepts it.

## Credits, quality and automation

Credit ledger is append-only: reservation, commit or refund with idempotency key; never decrement a mutable balance after model use. The rules, tables and functions are in `docs/reports/PHASE_4_S2_AI_CREDITS.md`: every credit write goes through a fixed database function, and `createAiService().runSiteEdit` in `packages/workspaces` is the only caller of the engine. Limits per member, workspace and platform, fair turns and provider pauses are in ADR-015 and `docs/reports/PHASE_4_S3_AI_LIMITS.md`; the 429 response comes with the route in S4. Usage per project and task (members, in credits) and the cost of the platform (admins) are in `docs/reports/PHASE_4_S7_AI_USAGE.md`. Evals use fixed fixtures per template/category, schema-validity and regression metrics. Publish-time SEO suggestions are accepted-by-default patches, still editable/audited.

## Failure rules and evidence

Timeout, malformed response, failed repair, insufficient credits and duplicate request must not alter draft or overspend. Test prompt injection, cross-tenant leakage, patch path allowlist, idempotency, concurrent reservation and provider outage. Read SRS §8, ADR-008 and Spike C report before implementation.
