# Phase 3, slice S10c: brand review request and production-check fixes (FR-ABU-02 follow-up)

**Status:** built on `feat/p3-s10c-brand-review`; tests in section 5; **approved by the Owner 2026-12-24** ("yes i approve", answering the slice and the live migration together); live migration applied 2026-12-24 before the merge (section 8). **Date:** 2026-12-24 · **Requirements:** FR-ABU-02 (anti-phishing on publish), FR-ABU-01 (admin queue), FR-BLD (business details editing), SEC-17 (admin console) · **Modules:** 15, 06, 05 · **Gap:** DG-45 · **Plan approved by the Owner 2026-12-24** ("yes i approve"; the admin console stays unlinked from the dashboard). **Migration:** `20261225120000_p3_s10c_brand_review`.

## 1. Why: the S10b production check (2026-12-24)

The Owner's production check of S10b (merged in PR #127, `50c82db`) on a new test project:

| Step                                    | Result      | Finding                                                                                                                                                                     |
| --------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3. Brand check on Live and Staging      | PASS        | "Must fix" naming "SBI" on Live; the same text as a warning on Staging.                                                                                                     |
| 4. Publish to Live sends it for review  | FAIL        | The Publish panel disables "Publish to Live" on any blocking check, so the click never reached the server, and the server is where the report was filed. Nothing went live. |
| 5. One system report in the admin queue | FAIL        | No report (follows from step 4).                                                                                                                                            |
| 6. Dismiss                              | not reached | No report to dismiss.                                                                                                                                                       |
| 7. Dismissal clears the check           | FAIL        | Follows from step 4.                                                                                                                                                        |
| 8. Name restored, test project archived | done        |                                                                                                                                                                             |

Other findings: the admin console menu did not show after the step-up (only on a full page load); the queue's "All" filter was audited as `{"status":null}`; emptying a phone, WhatsApp or e-mail field brought back the template's sample value. The console has no link from the dashboard; that is on purpose and stays so (Owner decision).

The cause of step 4 was in the build, not in the server code: the S10b tests called the publishing service directly, so they never went through the disabled button.

## 2. What was built

| #   | Change                       | Where                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **"Send for review"**        | Publish panel, Live checks: shown to owners and admins when the brand-name check holds Live and no review was asked for. `requestBrandReviewAction` → `publishing.requestBrandReview` (`site.publish`): the server re-runs the brand check, files one system report and audits `site.brand_review_requested` once. A repeat while it waits changes nothing.                            |
| 2   | **Review state**             | `app.brand_review_state(project)` (new; app_user; one word: none, pending, cleared, held). `preflight` returns it as `brandReview`, and the check's text follows it ("use Send for review", "sent to the platform team", "did not clear it"). The greyed-out Live button says Live waits for the review. A held name cannot ask again (`BRAND_REVIEW_CLOSED`) and files no new report. |
| 3   | **Report details**           | The system report names the brand, the business name and the site's addresses, for the platform admin.                                                                                                                                                                                                                                                                                 |
| 4   | **Admin menu after step-up** | `adminStepUpAction` refreshes the admin layout before it redirects.                                                                                                                                                                                                                                                                                                                    |
| 5   | **"All" filter audit**       | `app.admin_list_abuse_reports` records `{"status":"all"}` (same function, signature, owner and grants).                                                                                                                                                                                                                                                                                |
| 6   | **Emptied business fields**  | New patch operation `setBusiness`: the whole business block, validated, so a field left empty is removed. The editor's Business details form uses it. `updateBusiness` still merges, for partial changes. `patch.schema.json` regenerated.                                                                                                                                             |
| 7   | **Registries**               | `db:verify` and the catalog test list the new definer function; the isolation registry has the new server action; the audit page names the new event.                                                                                                                                                                                                                                  |

## 3. Decisions

1. **An explicit button, not an enabled Live button.** Publishing to Live stays disabled while a check blocks it; asking for the review is its own action, so it is clear what happens.
2. **The admin console stays unlinked** from the dashboard (Owner, 2026-12-24).
3. **Emptied fields are removed with a new operation**, so the existing merge operation keeps its meaning for other callers (AI proposals later).

## 4. Security review

- `requestBrandReview` needs the Live publishing capability (owners and admins); editors get `FORBIDDEN`. Foreign ids end as `NOT_FOUND` (isolation probe).
- The browser sends only the project. The server decides whether a review is needed, from the stored draft and the project's own addresses.
- `brand_review_state` returns one word for a project of the caller's workspace; it reveals nothing about the report, the reporter or the admin.
- One open system report per project and category (S10b database rule), so the button cannot flood the queue.
- `setBusiness` is validated against the full business schema; it cannot add fields the schema does not have.

## 5. Tests and evidence

| Suite                                                                                                                                                            | Result  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `packages/workspaces` `publish-checks.test.ts` (3 new: request, repeat, editor refused, audit once, waiting text; no review needed and cleared; held stays held) | 8/8     |
| `packages/workspaces` unit (review-state texts in `preflight.unit.test.ts`)                                                                                      | 116/116 |
| `packages/schema` (`setBusiness` removes a field, keeps the block valid; `patch.schema.json` regenerated)                                                        | 82/82   |
| `packages/db` `abuse-reports.test.ts` (the "All" filter audited as `all`) and catalog (new definer function)                                                     | pass    |
| Database integration (full)                                                                                                                                      | 188/188 |
| Workspaces integration (full)                                                                                                                                    | 256/256 |
| Isolation (new server action probed)                                                                                                                             | 404/404 |
| `db:verify` (local)                                                                                                                                              | 53/53   |
| E2E (new: a bank name, "Send for review", the waiting text, the emptied WhatsApp field gone from the draft)                                                      | 26/26   |

## 6. CI-equivalent (local, 2026-12-24)

Branch `feat/p3-s10c-brand-review` on `50c82db`. `prettier --check` on every changed file (SQL is outside Prettier), `sync-plan:check`, `lint`, `typecheck`, `test` (15 tasks) and `build` (3) pass. Found and fixed during the build: replacing `admin_list_abuse_reports` needs its owner (the migration does it as `svc_definer`, as earlier migrations do). The first E2E run failed in the new test after a `page.reload()` of the editor: the edit lock was taken and given back in a loop and the Publish panel stayed on "Checking…", although the server answered correctly. That is recorded as DG-46; the test now checks the stored draft instead, and the second run passed 26/26.

## 7. Cost

None.

## 8. Live migration (2026-12-24, Owner-approved, before the merge)

As for S10a and S10b, the migration ran **before** the merge, while production still served `main` (`50c82db`). It adds one function and replaces one admin function with the same signature, owner and grants, so the code on production kept working. The run was from the developer machine as `migrator`. No secret, host name or user data was printed or stored.

| Step                                      | Result                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read-only pre-check (rolled back)         | role `migrator`, not superuser, no BYPASSRLS, remote host; 18 migrations, none unfinished or rolled back, latest S10b; S10c not recorded; `brand_review_state` absent; `admin_list_abuse_reports` owned by `svc_definer` |
| `prisma migrate deploy` (`DB_TARGET=env`) | applied `20261225120000_p3_s10c_brand_review`                                                                                                                                                                            |
| `db:verify --target env`                  | **53 passed, 0 failed**                                                                                                                                                                                                  |
| `test:live`                               | two runs: 6 passed, 1 skipped (unchanged)                                                                                                                                                                                |
| Post-check (read-only)                    | 19 migrations, none unfinished, latest S10c; the new function exists; the admin function is still owned by `svc_definer`                                                                                                 |

## 9. Production check (2026-12-24): passed

Merged in PR #128 (`b159472`); production deploy check passed, health 200. The Owner's check, on a new test project (archived afterwards; nothing was published to Live), covered S10a, S10b and S10c together:

| Step | Check                                                                                                                                                         | Result |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 3    | An emptied WhatsApp field stays empty after a reload; no WhatsApp link left in the preview                                                                    | PASS   |
| 4    | Live: "Must fix" naming "SBI" with "use Send for review"; the reason under the greyed-out button; the "Send for review" button                                | PASS   |
| 5    | "Send for review": the confirmation, the check now says it was sent, the button is gone                                                                       | PASS   |
| 6    | The same after a reload                                                                                                                                       | PASS   |
| 7    | Workspace audit log: "Sent for review by the platform team" (`site.brand_review_requested`)                                                                   | PASS   |
| 8    | Admin menu right after the step-up, without a reload                                                                                                          | PASS   |
| 9    | One open report: phishing, "Automatic check" (source system), details "Brand-name check … Business name: SBI Netbanking Help Desk. Addresses: …" (S10a queue) | PASS   |
| 10   | "All" filter audited as `{"status":"all"}`                                                                                                                    | PASS   |
| 11   | Dismissed with a reason; the report moves to Dismissed with the time and reason                                                                               | PASS   |
| 12   | The SBI check is gone from the Live checks                                                                                                                    | PASS   |

Notes from the check, no change needed: the queue names the source "Automatic check" and shows the site address with the workspace (the details name the business); a dismissal opens Live while the name still contains the brand, as decided (the platform team cleared it); the template's sample name in a page search title is its own blocking check, so the text under the button then asks to fix it. The console showed only the known extension entries.

## 10. Open items

- Next: DG-42 (Better Auth upgrade, plan approved 2026-12-24), then Phase 3 acceptance.
