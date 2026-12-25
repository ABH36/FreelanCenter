# Phase 3 report: Builder, Versioning, Staging and Publish (final audit report)

**Status:** all Phase 3 slices are merged and checked in production; **Phase 3 approved with conditions by the Owner on 2026-12-25** (section 9). Nothing in this report is marked "verified" without code, automated evidence and a production check. **Date:** 2026-12-25 · **Source of truth:** `SRS.md` §12, Phase 3 (scope BLD, PUB, ABU baseline, asset library) · **Acceptance plan:** approved by the Owner 2026-12-24 (steps 1 to 5) · **Main at writing:** `6773ec6`.

## 1. What Phase 3 delivers

A freelancer can start a project from a template and edit it in a schema-generated editor with a live preview. They can change the theme, copy, sections and pages without code, and every change saves with conflict detection, undo and redo. They can publish an immutable version to Staging, share a tokenised review link, receive the client's pinned comments and approval, publish to Live after preflight checks, and roll back to an earlier version in one click. Every hosted site carries a report-abuse link, platform admins work an abuse queue, and publishing runs anti-phishing checks.

| Slice                 | Delivered                                                                                                                 | PR               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| S0                    | Private technical go-live of the dashboard (auth, Turnstile, e-mail path, NFR-PERF-04 in region)                          | #69              |
| S1                    | Builder data model: drafts, change sets, edit lock, immutable site versions, pointers (RLS, definers)                     | #77              |
| S2                    | Draft service: revisions, optimistic concurrency, idempotent changes, undo/redo, lock                                     | #79              |
| S3                    | Editor: schema-generated forms, inline errors, live preview (phone/tablet/desktop), autosave                              | #82, #83         |
| S4                    | Sections and pages: add, remove, duplicate, hide, reorder, variants                                                       | #84              |
| S5                    | Theme editor: colours with contrast warnings, font allow-list, radius, buttons, motion                                    | #85              |
| S6                    | Asset library: signed upload, sniffing, re-encoding to WebP widths, EXIF strip, crop, alt text                            | #86 to #89       |
| S7a                   | Publishing: Staging and Live versions, preflight v1, review links, cache invalidation                                     | #90, #93         |
| S7b                   | Version history, visual/JSON diff, one-click rollback                                                                     | #94, #95         |
| S8a                   | Client Review Mode: pinned comments, Approve, recorded approval                                                           | #98 to #101      |
| S8b                   | Workspace policy "require client approval before Live"; lifecycle; notifications                                          | #102, #103       |
| S8c                   | Review polish; audit viewer entries                                                                                       | #104, #105       |
| S9a                   | Deploy safety: missed-deploy check, version-skew reload notice, one clock                                                 | #106, #107       |
| S9b                   | Review-link tokens moved out of URLs into a cookie hand-over                                                              | #108, #109       |
| S9c                   | Abuse baseline: rate limits that never fail open, hourly image limit, attack runbook                                      | #124             |
| S9d / S9e             | Page search titles and descriptions; "Replace the sample name"; page-settings saving                                      | #112 to #116     |
| S10a                  | Report-abuse link and form on every site; admin abuse queue with SLA marker                                               | #126             |
| S10b / S10c           | Anti-phishing on publish: brand-name check, URL reputation hook, no password fields, new-account limit; "Send for review" | #127 to #129     |
| DG-42 / DG-43         | Better Auth 1.7.30; dependency advisories                                                                                 | #130, #131, #135 |
| DG-46 / DG-47 / DG-48 | Acceptance fixes: edit lock on reload, checks per destination, usability-test findings                                    | #132 to #137     |

## 2. Requirement by requirement

| Requirement                                         | Status                                  | Evidence                                                                                                                                                                                                             |
| --------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-BLD-01 schema-generated forms, inline validation | Implemented                             | S3; DG-48 fixed the field errors of Business details (S10c regression); E2E                                                                                                                                          |
| FR-BLD-02 live preview, device toggles              | Implemented                             | S3 (phone, tablet, desktop); preview isolation in section 4                                                                                                                                                          |
| FR-BLD-03 sections and pages                        | Implemented                             | S4; E2E (duplicate, move, hide, delete)                                                                                                                                                                              |
| FR-BLD-04 theme editor                              | Implemented                             | S5; contrast warnings also in preflight                                                                                                                                                                              |
| FR-BLD-05 asset library                             | **Implemented, not live on production** | S6, proven locally and in CI against S3Mock; production uploads stay off until R2 is enabled (DG-35, DG-08; Owner decision 2026-11-15: no interim provider)                                                          |
| FR-BLD-06 autosave, concurrency, undo/redo          | Implemented                             | S2, S3, S9e; integration (conflict, idempotency, undo boundaries)                                                                                                                                                    |
| FR-BLD-07 single-editor lock                        | Implemented                             | S2; DG-46 made the release safe against late requests (production check 9/9)                                                                                                                                         |
| FR-BLD-08 (S) keyboard and tablet                   | Partly                                  | Every control is a button or field (S3, S4) and axe passes; the editor itself on a tablet was not separately tested                                                                                                  |
| FR-BLD-09 (C) co-editing                            | Out of v1 scope                         | —                                                                                                                                                                                                                    |
| FR-PUB-01 Staging                                   | Implemented, with a recorded deviation  | Immutable staging versions, `noindex`, no analytics, served through tokenised review links on the preview host (S7a, S9b). The `<project>-staging.<sites-domain>` address waits for the domain (DG-33).              |
| FR-PUB-02 Live, atomic pointer, cache invalidation  | Implemented                             | S7a; the E2E shows the subdomain serving the new version at once. **The public Live address is not reachable on production until the sites domain exists (DG-33).**                                                  |
| FR-PUB-03 history, diff, one-click rollback         | Implemented                             | S7b; production usability test C2 (rollback) and C3 (stored versions unchanged)                                                                                                                                      |
| FR-PUB-04 preflight                                 | Implemented                             | S7a, S9d, S10b, S10c, DG-48 (`demo-people`); section 4 lists the rules                                                                                                                                               |
| FR-PUB-05 Client Review Mode                        | Implemented                             | S8a; production usability test B7                                                                                                                                                                                    |
| FR-PUB-06 (S) workspace approval policy             | Implemented                             | S8b, S8c                                                                                                                                                                                                             |
| FR-PUB-07 (C) scheduled publish                     | Not built                               | Could-have                                                                                                                                                                                                           |
| FR-ABU-01 report link, admin queue, SLA             | Implemented (baseline)                  | S10a: link on every site, `/_report`, queue with a 24-hour SLA marker; full takedown tooling is Phase 8                                                                                                              |
| FR-ABU-02 anti-phishing                             | Implemented; keys pending               | S10b, S10c. The URL-reputation (Web Risk) check is off until the Owner adds the optional key; production Turnstile keys follow the domain (DG-45).                                                                   |
| SEC-19 edge WAF and rate-limit baseline             | **Baseline only**                       | S9c: rate limits that never fail open, an hourly image limit, a documented and free Vercel Attack Mode runbook. Custom WAF rules need Vercel Pro (paid), and edge rules on the sites domain need the domain (DG-33). |

## 3. SRS acceptance scenario, step by step

The Owner ran the scenario in production on 2026-12-25 (usability test; Chrome extension; DG-48 report section 1).

| Acceptance step                                 | Result                                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pick a template                                 | PASS (Gym Bold; no salon template exists, DG-49)                                                                                                                              |
| Customise theme, copy and sections without code | PASS (one hesitation: a phone number with spaces showed no field error; fixed in DG-48 and rechecked)                                                                         |
| Publish to Staging and share the link           | PASS                                                                                                                                                                          |
| Receive a pinned comment and an approval        | PASS                                                                                                                                                                          |
| Publish Live                                    | PASS from the dashboard ("Published version 2 to Live")                                                                                                                       |
| Roll back in one click                          | PASS from the dashboard ("Live now shows version 2 again")                                                                                                                    |
| Live site reflects changes within seconds       | **Not provable on production yet**: the Live address needs the domain (DG-33). Proven by the local E2E (the subdomain serves the new version at once, cache headers checked). |
| Previous versions remain immutable              | PASS (C3: the comparison shows the stored versions unchanged)                                                                                                                 |
| New user signs up and verifies the e-mail       | **Blocked**: the production e-mail path is Resend's shared test sender, which delivers only to the Owner's own address (DG-10, which needs the domain).                       |

## 4. Audit checklist

| Item                                      | Evidence                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrency correctness                   | Revision checks (`DRAFT_CONFLICT`), idempotent change ids, one undo stack per project (S2 integration); edit lock with heartbeat, take-over audit and late-release protection (DG-46: integration, an E2E reload step and a negative control).                                                                                                             |
| Immutability guarantees                   | Published site versions cannot be updated or deleted by any role (S1 triggers and grants, `catalog.test.ts`); restore and rollback create new change sets or move pointers only (S7b).                                                                                                                                                                     |
| Cache invalidation                        | The Live pointer switch invalidates the host cache; E2E shows the subdomain serving the new version at once with `s-maxage=60` (S7a). The CDN purge on a real host (publish and rollback) waits for the domain (S7a open item 3, DG-33).                                                                                                                   |
| Preview isolation (framing/CSP)           | The draft preview may be framed by the dashboard only and runs no script; the editor page cannot be framed; tenant pages carry no script (E2E "the preview may be framed by the dashboard only…"; S3, S8a).                                                                                                                                                |
| Upload security                           | Magic-byte sniffing, 10 MB and 40-megapixel caps, re-encoding, EXIF strip, random keys, an IDOR probe, an hourly limit (S6, S9c). Proven locally and in CI only (DG-35).                                                                                                                                                                                   |
| Preflight rule coverage                   | Rules: `schema`, `demo-contact`, `demo-seo`, `demo-people`, `brand-name`, `broken-link`, `form-destination`, `placeholder-text`, `alt-text`, `contrast`, `seo`, `mobile-overflow`, `empty-page`; blocking versus warning per destination; unit tests on all three seeded templates; Publish panel shows the checks of the chosen destination only (DG-47). |
| UX review: time-to-first-publish ≤ 15 min | **6 min 17 s** from creating the project to "Published version 2 to Live" (7 min 9 s to the B9 attempt), run by the Owner through the Chrome extension. The new-account part could not run (DG-10). Findings fixed in DG-48.                                                                                                                               |

## 5. Quality evidence (final, local, 2026-12-25, `fix/dg-48-acceptance-fixes`; CI green on every PR)

| Suite                                                 | Result                                 |
| ----------------------------------------------------- | -------------------------------------- |
| E2E journey (Playwright, 26 tests)                    | 26/26                                  |
| Workspaces integration                                | 265/265                                |
| Database integration                                  | 188/188                                |
| Tenant isolation (IDOR registry)                      | 404/404                                |
| `db:verify` local / live                              | 53/53 / 53/53 (19 migrations live)     |
| lint, typecheck, unit tests, build, `sync-plan:check` | pass                                   |
| `pnpm audit --audit-level high`                       | exit 0 (one recorded exception, DG-38) |

## 6. Findings of the whole phase

| Finding                                                                                                                                                          | Outcome                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| S10b production check failed (the disabled Live button could not ask for a brand review; admin menu after step-up; "All" filter audit; emptied fields came back) | Fixed in S10c; production check passed         |
| DG-46: a page reload could lose the edit lock; failed checks stayed on "Checking…"                                                                               | Fixed; production check 9/9                    |
| DG-47: the previous destination's checks stayed on screen after a switch                                                                                         | Fixed; production check 6/6 with a DOM monitor |
| DG-48: five usability-test findings, one a regression from S10c                                                                                                  | Fixed; production recheck passed               |
| DG-42 / DG-43: dependency advisories                                                                                                                             | Upgraded and closed                            |

## 7. Security review (phase level)

- Every new tenant table has `workspace_id` with forced RLS. Privileged reads and writes go through `svc_definer` functions, which `db:verify` and `catalog.test.ts` enumerate. Every server action is in the IDOR registry (404 probes).
- Review links are HMAC tokens with a closed claim set, handed over through a cookie so that they do not stay in URLs (S9b). Staging pages are `noindex`, `no-store` and `no-referrer`.
- Client input (comments, approvals, abuse reports) is rate-limited with limits that never fail open (S9c). AI and client submissions remain proposals until a member accepts them (S2 proposals).
- Publishing re-runs preflight on the server; the browser's view of the checks is advice only (DG-47). Anti-phishing checks and the new-account limit run in the publish transaction (S10b).
- Audit events cover publish, rollback, approvals, lock take-over, abuse actions and brand reviews, without content or tokens.
- No arbitrary template JavaScript and no raw script injection; published versions are immutable.

## 8. Proposed verdict and conditions

**Proposed verdict: Phase 3 approved with conditions**, the same shape as Phases 0 to 2. The builder, versioning, review and publishing flow works end to end in production up to the public Live address. Each remaining gap depends on a purchase or an outside key that the Owner has deliberately deferred, or is test or tooling work.

| Condition                                                                                                                        | Gap                  | Needed                                                            | When                                             |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| Public Live and staging addresses; proof that Live reflects changes within seconds in production; edge rules on the sites domain | DG-33, DG-11, SEC-19 | Buy the domain; Vercel Pro for custom WAF rules (paid, DG-34)     | Before agencies onboard / P7A                    |
| New-account e-mail verification in production                                                                                    | DG-10                | A verified sending domain (needs the domain)                      | With the domain                                  |
| Production image uploads                                                                                                         | DG-35, DG-08         | Enable R2 with a payment method and a billing alert               | Before public launch (Stage B)                   |
| Production Turnstile keys for the new hostnames; optional Web Risk key                                                           | DG-45                | Owner keys                                                        | After DG-33                                      |
| `picomatch` audit exception                                                                                                      | DG-38                | Upstream patched release                                          | When available                                   |
| E2E first test on a cold development server                                                                                      | DG-44                | Owner decision: warm-up, or run the journey on a production build | Test infrastructure; does not affect the product |
| More templates (salon first); template category replaces the project's                                                           | DG-49                | Owner priority                                                    | Before agencies onboard                          |
| FR-BLD-08 tablet editor check                                                                                                    | —                    | One tablet-width pass of the editor                               | Before agencies onboard                          |

Test data left in production: workspace "Usability Test" with the projects "Usability Test Studio" (Live version 2, review link active until 2027-01-08) and "Recheck Salon". They can be archived and the link turned off whenever the Owner wishes.

## 9. Owner decision (2026-12-25)

**Phase 3 approved with conditions** by the Owner on 2026-12-25 ("yes i approve pr khol do okay"), on this report as written. The conditions are those in section 8. Each stays open in the gap register until it is closed there with the Owner's written OK.

Step 5 of the acceptance plan (the final full suite) ran on the code of `main` `991bee0` (the DG-48 branch; after it only documents changed): the results are in section 5, and CI runs again on this report's PR.
