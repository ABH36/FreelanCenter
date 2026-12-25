# Phase 3, DG-46: editor lock on reload and the Publish panel stuck on "Checking…"

**Status:** built on `fix/dg-46-editor-reload-lock`; tests in section 5; **approved by the Owner 2026-12-25**; merged as `7044055` (PR #132); production check passed 2026-12-25 (section 9); **DG-46 closed 2026-12-25** ("yes i approve", with the OK to push and open the PR). **Date:** 2026-12-25 · **Requirements:** FR-BLD-07 (one editor per project, the edit lock), FR-PUB-01/02 (preflight checks before publishing) · **Modules:** 05, 06 · **Gap:** DG-46 (due before Phase 3 acceptance) · **Plan:** step 1 of the Phase 3 acceptance plan, approved by the Owner 2026-12-24 ("yes").

## 1. What was wrong

DG-46 was seen once in the S10c E2E run: after a reload the editor took and gave back its edit lock in a loop, and the Publish panel stayed on "Checking…". The investigation found two separate weaknesses.

1. **A late release removed a newer lock.** `releaseLock` deleted the caller's lock whenever it arrived. The lock belongs to the person, not to the page, so a release sent by an older page load could remove the lock that a newer page had just renewed. The newer page then got `LOCK_REQUIRED` on save and showed "Someone else is editing this site right now". The development server makes this likely: React Strict Mode runs the lock effect twice on every page load (take, give back, take). A request log of the reproduction run showed exactly that sequence after a reload (`editLockAction`, `releaseEditLockAction`, `editLockAction`). Production runs the effect once, but a second tab, or navigating away and back, can produce the same order.
2. **A failed request left "Checking…" on screen for good.** The Publish panel set its checks only after three requests (status, preflight and client approvals) had all succeeded, one after another. If any of them failed (server error, lost connection), the error was never caught: no message, no checks, and the publish button stayed disabled with "Checking the site…". A second E2E run on 2026-12-24 hit this when a Next.js worker crashed on the laptop (Windows code `0xC0000142`) and the development server returned 500 for every action.

## 2. What was built

- **Service** (`packages/workspaces/src/builder.ts`): `releaseLock` accepts an optional `heldUntil`, the `expiresAt` the releasing page got from its last acquire or renewal. It deletes only the caller's lock with an expiry up to that time (plus one millisecond, because the database keeps microseconds and the page milliseconds). A lock renewed after it has a later expiry and is kept. Without `heldUntil` the old behaviour stays.
- **Editor** (`editor.tsx`): the lock effect remembers the expiry of its own last renewal. On leave it waits for the last renewal request to finish, then releases with that expiry. If this page never held the lock (someone else did, or the request failed), it sends no release.
- **Version restore** (`app/actions/publishing.ts`): the lock taken for a restore is released with its own expiry, so an editor page that renewed the lock meanwhile keeps it.
- **Publish panel** (`publish.tsx`): the three requests run together. Only the latest request draws the checks: a late answer for the other destination (Staging or Live) is dropped. A failed request shows "The checks could not be loaded. Check your connection and try again." with a **Try again** button, and the disabled publish button says "The checks could not be loaded (see above)."

## 3. Decisions

- **No migration.** The lock row already holds `expires_at`, which the database sets on every renewal (trigger `project_edit_locks_guard`). It works as a per-renewal token, so no new column is needed.
- **The lock stays per person.** Two tabs of the same person both count as "mine", as before. `heldUntil` only narrows what a release may delete; it never widens it.

## 4. Security review

- `heldUntil` is parsed as a `Date` (`z.date()`); any other value is `INVALID_INPUT`. It only adds a condition to the delete, which still requires `holder_user_id` = the signed-in actor and runs in the tenant transaction under RLS (policy `holder_delete`). A release can never remove another member's lock (integration test).
- No new action, permission, table or audit event. The isolation registry is unchanged (the existing `releaseEditLockAction` entry covers the extra field).
- The new error message shows no server detail.

## 5. Tests and evidence

| Evidence                                                                                                                                                                                                            | Result                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Integration `builder.test.ts`: a late release from an older page keeps the lock that a newer page renewed; the page's own release removes it                                                                        | pass                                                                                                                                                                                                                                                               |
| Integration: `heldUntil` must be a date; a release never removes another member's lock                                                                                                                              | pass                                                                                                                                                                                                                                                               |
| E2E (S10c test): after `page.reload()` the editor stays editable, shows the saved name, shows no "is editing" notice, and the lock row keeps its `acquired_at` (a lock removed and taken again would get a new one) | pass                                                                                                                                                                                                                                                               |
| E2E: Publish panel offline shows the error and a disabled publish button; back online, **Try again** loads the checks                                                                                               | pass                                                                                                                                                                                                                                                               |
| Negative control: E2E with the editor's release put back to the old, unconditional call                                                                                                                             | fails as expected: in the editor test the save is refused and the editor shows "Someone else is editing this site right now". In this control the release was sent after the first renewal, so the race happened on every run; the old code hit it only sometimes. |

## 6. CI-equivalent (local, 2026-12-25)

Branch `fix/dg-46-editor-reload-lock` on `65e67f2`. `pnpm sync-plan:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (15/15 tasks) and `pnpm build` pass. Database integration 188/188, workspaces integration 258/258 (two new), isolation 404/404, `db:verify` 53/53. E2E 26/26 (10.1 min).

## 7. Cost

None.

## 8. Live migration

None: no schema change.

## 9. Merge and production check (2026-12-25): passed

PR #132 was merged as `7044055` with the Owner's OK ("haa merge kr do okay"); all CI checks were green. The `production-deploy-check` workflow passed on `7044055`, the Vercel statuses of both projects are "success", and both health endpoints answer `"status":"ok"` with `"deploymentSurface":"production"`.

The Owner ran the production check with the Chrome extension on an existing Draft project and signed in himself. All 9 steps passed:

| Step | Check                                                                                         | Result |
| ---- | --------------------------------------------------------------------------------------------- | ------ |
| 1    | Open the project's editor                                                                     | PASS   |
| 2    | Editor ready, fields editable, no "is editing" notice                                         | PASS   |
| 3    | Reload: still editable, no notice                                                             | PASS   |
| 4    | Edit the tagline: "All changes saved"                                                         | PASS   |
| 5    | Reload: the edit is kept, still editable                                                      | PASS   |
| 6    | Publish: the Staging checks replace "Checking…" in about 1.5 s                                | PASS   |
| 7    | Switch to Live: checks shown in about 0.2 s (no publish button clicked)                       | PASS   |
| 8    | Undo the edit: "All changes saved"                                                            | PASS   |
| 9    | A second tab of the same editor opened and closed; the first tab still saves twice, no notice | PASS   |

No app error was shown; the console had only the known "[EXCEPTION] Object" entries. The tagline is back to its original text and nothing was published.

**Finding (DG-47).** In step 7 the Live list showed the demo-contact check as "Check:" (warning), and "Publish to Live" was enabled, while the rule blocks Live (`preflight.ts`: `blocking` for Live, `warning` for Staging; the file was not changed here, and the E2E checks the Live block). The most likely cause is older than this fix: the panel shows the heading for the newly chosen destination at once but keeps the previous destination's list until the new answer arrives, so at 0.2 s the Staging list was on screen. There is no safety gap, because `publish` runs the checks again on the server and refuses Live with `PREFLIGHT_BLOCKED`. It is misleading, so it is recorded as DG-47 and fixed in its own slice.

**DG-46 closed 2026-12-25** with the Owner's written OK ("yes dono kr do okay").
