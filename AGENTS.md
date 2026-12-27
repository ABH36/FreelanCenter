# AI and Contributor Operating Rules

## Source of truth

`SRS.md` is the frozen product-requirement source of truth. `DEVELOPMENT_PLAN.md` is a byte-identical mirror and must not be edited directly. Material requirement or architecture changes require an ADR and Owner approval.

Read [docs/governance/DOCUMENTATION_INDEX.md](docs/governance/DOCUMENTATION_INDEX.md) before planning or implementing work. Do not treat `docs/enterprise-enhancements/` as a specification: it is an untracked exploratory proposal set with claims that conflict with the actual Phase-0 implementation state.

## Current delivery state

Phases 0 to 3 are approved with conditions (Phase 3 on 2026-12-25; see `docs/reports/PHASE_3_REPORT.md`). Implemented and live: auth (ADR-006 mandatory configuration), workspaces and RBAC, projects, host routing, admin console, audit, the template engine and renderer, three reference templates (version 2 live), preview links, and the Phase 3 builder: schema-generated editor with live preview, theme editor, sections and pages, drafts with concurrency, undo/redo and edit lock, immutable site versions with Staging, Live, history and rollback, preflight, client review with pinned comments and approval, report-abuse link and admin queue, publish-time anti-phishing checks. Built but not live on production: image uploads (waiting for R2, DG-35). Waiting for the domain: the public Live and staging addresses, the sending domain for new-account e-mail and edge WAF rules (DG-33, DG-10, SEC-19). Phase 4 (AI Automation) is in progress: the AI engine, credits, limits and usage dashboards (S1 to S3, S7) are live with a stubbed model and AI switched off, and so are the publish checks that need no AI (part of S9); S4 and most later work wait for paid API credits (`docs/governance/PHASE_4_PLAN.md` says what does not). Product direction: this product serves local-business websites with lead capture; heavy apps (full e-commerce, ride-hailing) are a separate future product that will integrate through services, not features here. Open conditions and decisions are tracked in the gap register and the phase reports.

## Required implementation discipline

- Work on one module/requirement slice at a time and read the linked module contract, SRS requirements, ADRs and upstream contracts first.
- Every tenant-owned record has `workspace_id`; every normal tenant query/mutation runs in the transaction-scoped RLS pattern. Never trust a browser-provided workspace ID.
- Use server-side authorization, idempotency keys for retried external mutations, validated state transitions, structured redacted logging and audit events for sensitive actions.
- AI output, client submissions and template packages are untrusted proposals; validate and explicitly approve them before applying changes.
- Keep published SiteVersions immutable. Do not add arbitrary template JavaScript or raw script injection.
- Report requirement IDs, tests/evidence, security review, migrations/contracts and unresolved decisions in every handoff.

## Documentation updates

Update the target module document and traceability/phase evidence when implementation changes reality. Never mark a feature “implemented” without code, automated evidence and phase-report verification.
