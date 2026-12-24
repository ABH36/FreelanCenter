# Phase 3, slice S10b: publish-time anti-phishing checks (FR-ABU-02)

**Status:** built on `feat/p3-s10b-publish-checks`; tests in section 5; **approved by the Owner 2026-12-24** ("yes i approve S10b"); live migration applied 2026-12-24 before the merge, with the Owner's OK (section 8). **Date:** 2026-12-23 · **Requirements:** FR-ABU-02 (brand-name keyword blocklist, URL reputation check on publish, no password fields, rate limits on new-account publishing), FR-PUB-01/02 (publishing), SEC-05 (no personal data in logs) · **Modules:** 15, 06 · **Gap:** DG-45 · **Plan approved by the Owner 2026-12-23** ("okay plan approve hai or tumhari recommendation bhi sahi hai okay"). **Migration:** `20261224120000_p3_s10b_publish_checks`.

## 1. Why

SRS §12 puts the abuse baseline in Phase 3, because public sites first go live in this phase. S10a added the report link and the admin queue (FR-ABU-01). S10b adds the checks that stop the most common phishing shapes before a site reaches Live.

## 2. What was built

| #   | Change                    | Where                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Brand-name check**      | `packages/workspaces/src/brands.ts` and the preflight rule `brand-name`: the business name and each address label are compared, as whole words with case and punctuation ignored, with a list of bank, payment and government brands. Blocking for Live, a warning for Staging. The message names the brand and says that the platform team reviews it. "Sbinder Fitness" or "Bhim Sweets" are not held.                                          |
| 2   | **System report**         | A Live publish held by the brand check files one abuse report with `source = system` (category phishing). It is not repeated while that report is open. It is filed in its own transaction after the refused publish rolls back (`app.file_system_abuse_report`, for members with the publish capability). A platform admin who **dismisses** the report clears the project (`app.brand_review_cleared`); "actioned" leaves it held.              |
| 3   | **Link reputation**       | `packages/providers/src/url-reputation.ts`: before a Live publish, the site's outbound `http(s)` links (at most 50) go to Google Web Risk (`uris:search`; malware, social engineering, unwanted software). A listed link refuses the publish with a check that names it and files a system report. A timeout (5 s) or an error never blocks publishing; it is logged as a count. **Off** until `WEB_RISK_API_KEY` is set. Staging is not checked. |
| 4   | **No password fields**    | `packages/blocks/src/no-password.test.tsx`: every block and variant, with every lead form field on, and the full public page, render no password, card or one-time-code input; the input types are a fixed set; the site schema has no password-like property.                                                                                                                                                                                    |
| 5   | **New-account limit**     | `app.new_account_live_publish_allowed()`: an account under 24 hours old publishes to Live at most 3 times in that time (counted from the Live versions it created, in the database). The fourth gets `NEW_ACCOUNT_LIMIT` ("New accounts can publish to Live 3 times in their first 24 hours…"). Staging is not limited.                                                                                                                           |
| 6   | **Checks and registries** | `db:verify` and the catalog test list the three new definer functions (executable by `app_user` only); `svc_definer` gets `SELECT (created_by)` on `site_versions`. The dashboard wires the Web Risk provider. The E2E journey's accounts are made two days old, since it publishes to Live more than 3 times.                                                                                                                                    |

## 3. Decisions

From the approved plan:

1. **Only bank, payment and government brands are listed.** Everyday words that are also brands ("Apple", "Amazon") are left out, so a real shop is never held. During the build, "Bhim" was also taken out (a common personal name in India); the BHIM app is still caught by "UPI" and "NPCI".
2. **An admin's dismissal clears the project.** No new admin screen is needed: the S10a queue shows the system report, and the decision there is the review.
3. **Web Risk is built but off.** It needs a Google Cloud project and an API key. 100,000 lookups a month are free, then $0.50 per 1,000; a billing account is likely needed (DG-45).
4. **3 Live publishes in a new account's first 24 hours.**
5. **A test proves no block renders a password field.** Nothing in the product lets a tenant add one, so a test is the control.

## 4. Security review

- **No tenant bypass:** the brand and link checks run on the server inside `publishing.publish`; the browser sends only the project and revision. The brand check reads the stored draft and the project's own addresses through RLS.
- **Reports stay platform records:** `file_system_abuse_report` checks that the caller is a member of the project's workspace and writes only `source = system`; the tenant cannot read, change or close the report (S10a grants unchanged). `brand_review_cleared` returns only a yes or no.
- **New-account count cannot be dodged by retries:** it is counted in the database from `site_versions.created_by` in the publishing transaction; a replay of a finished publish is not a new publish.
- **Web Risk:** the key stays server side; only link URLs are sent (tenant content, no visitor or account data). An outage cannot be used to force a block, and a failure to check is logged without the URLs.
- **Logs:** counts and codes only; no business names, URLs or e-mails.

## 5. Tests and evidence

| Suite                                                                                                                                                          | Result  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `packages/workspaces` `publish-checks.test.ts` (new: brand hold and one report; dismissal clears; everyday names; new-account limit; fake Web Risk and replay) | 5/5     |
| `packages/workspaces` unit (new brand cases in `preflight.unit.test.ts`)                                                                                       | 116/116 |
| `packages/providers` `url-reputation.test.ts` (new)                                                                                                            | 4/4     |
| `packages/blocks` `no-password.test.tsx` (new)                                                                                                                 | 3/3     |
| `db:verify` (local)                                                                                                                                            | 53/53   |
| Workspaces integration (full)                                                                                                                                  | 253/253 |
| Database integration (full)                                                                                                                                    | 188/188 |
| Isolation suite (one test hung while the laptop slept; its file passed 123/123 on rerun)                                                                       | 402/402 |
| E2E (the journey publishes to Live more than 3 times with its accounts made older; third run, see section 6)                                                   | 25/25   |

## 6. CI-equivalent (local, 2026-12-23/24)

Branch `feat/p3-s10b-publish-checks` on `e628a13`. `prettier --check` on every changed file (SQL is outside Prettier), `sync-plan:check`, `lint` (18 tasks), `typecheck` (18), `test` (15) and `build` (3) pass; local `db:verify` 53/53. Found and fixed during the build: the test projects still had the template's own name and phone, so Live was blocked by the demo-contact check before the new checks ran; a retry of a finished Live publish would have run the link check again (now a replay first); "Bhim" was removed from the brand list. The first two E2E runs stopped at the P2 preview-link test (the link arrived after the 20 s wait; the second run took 3.1 hours while the laptop slept); the third run, on an idle machine, passed 25/25. That test and its page are unchanged by this slice.

## 7. Cost

None for this slice while Web Risk is off. Turning it on is an Owner choice: 100,000 lookups a month free, then $0.50 per 1,000 (each Live publish uses one lookup per outbound link, at most 50).

## 8. Live migration (2026-12-24, Owner-approved, before the merge)

The Owner approved the slice ("yes i approve S10b") and the live migration ("yes chala do okay") on 2026-12-24. As with S10a, the migration ran **before** the merge, while production still served `main`. It only adds three functions and one column grant, so the code on production kept working. The run was from the developer machine against the Supabase project as `migrator`. No secret, host name or user data was printed or stored.

| Step                                                     | Result                                                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only pre-check (read-only transaction, rolled back) | role `migrator`, not superuser, no BYPASSRLS, remote host; 17 migrations, none unfinished or rolled back, latest S10a; S10b not recorded; none of the three functions present |
| `prisma migrate deploy` (`DB_TARGET=env`)                | applied `20261224120000_p3_s10b_publish_checks`                                                                                                                               |
| `db:verify --target env`                                 | **53 passed, 0 failed** (the three new definer functions, executable by `app_user` only)                                                                                      |
| `test:live`                                              | two runs: 6 passed, 1 skipped (unchanged)                                                                                                                                     |
| Post-check (read-only)                                   | 18 migrations, none unfinished, latest S10b; the three functions exist                                                                                                        |

## 9. Production check (2026-12-24): failed, fixed in S10c

Merged in PR #127 (`50c82db`), production deploy check passed, health 200. The Owner's production check passed the brand check itself (blocking on Live, a warning on Staging) but **failed** the review path: the Publish panel disables "Publish to Live" on a blocking check, so no system report was filed and a dismissal could not clear anything. Nothing went live. The fix ("Send for review") and three smaller findings are in `docs/reports/PHASE_3_S10C_BRAND_REVIEW.md`.

## 10. Open items

- Owner: optionally the Web Risk key (DG-45); the Turnstile keys after a domain (DG-33).
- S10a's production check result is still to be recorded.
- Next: DG-42 (Better Auth upgrade, PR #118), then Phase 3 acceptance.
