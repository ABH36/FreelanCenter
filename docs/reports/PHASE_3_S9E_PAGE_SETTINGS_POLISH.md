# Phase 3, slice S9e: page settings polish from the S9d production check

**Status:** approved by the Owner 2026-11-29 ("okay i approve"); merged as PR #114 (`1f23571`); the production check found one follow-up, fixed in PR #116 (`3951fb3`); **step 7 passed on recheck 2026-11-29** (section 11). Closed. **Date:** 2026-11-28 · **Requirements:** FR-BLD-06 (edits are saved, nothing is lost silently), FR-BLD-01/02 · **Module:** 05 · **Gap:** DG-40 (a) · **Plan approved by the Owner 2026-11-28** ("S9e approve hai okay"). **Migration:** none; editor only, no server change.

## 1. Why

The S9d production check (report `PHASE_3_S9D_PAGE_SEO.md` section 9) found two problems. First, the page settings (page name, search title, search description) save with a button, not automatically, yet the status kept saying "All changes saved" while text was typed but not saved. Leaving the page then lost the text without warning. Second, the grey "left empty" example read like a second title.

## 2. What was built

| #   | Change                              | Where                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **"Unsaved changes"**               | `structure.tsx`: the rename form and the search-texts form register their save while their text differs from the saved page (`RegisterPending`, `usePendingEdit`). `editor.tsx` keeps the registry; while it is not empty the status reads "Unsaved changes" (not over "Saving…").                                                               |
| 2   | **Saved before another part opens** | `choose()` (every menu entry) first runs the waiting autosave as before, then saves each registered page-settings form. If the server refuses one (for example markup in a title), the reason shows and the page settings stay open. Without editing rights (no lock, or after a deployment) nothing is attempted, so the person is never stuck. |
| 3   | **"Leave site?"**                   | A `beforeunload` handler asks before the tab is closed or reloaded while anything is unsaved: an edit waiting for its autosave, a save in flight, or page-settings text. Not after a deployment, where the reload notice asks for a reload on purpose.                                                                                           |
| 4   | **Clearer hint**                    | Under "Search title": "If left empty, the site shows: "<the title the site makes>"". Under "Search description": "If left empty, the site shows the tagline." (when there is one).                                                                                                                                                               |

## 3. Decisions

From the approved plan:

1. **Keep the button** for page settings rather than saving them by themselves: a page name or a search title is a deliberate, short text, and every save of it reloads the draft. The status, the save on leaving the part, and the warning close the gap.
2. **A refused save keeps the person where the text is**, with the server's reason, instead of discarding it.
3. **No warning after a deployment**, so the reload the notice asks for is not blocked by a second question.

## 4. Security review

- No server change: every save is the existing validated `updatePage` patch with the lock, the revision check and the audit row.
- The warning is the browser's own `beforeunload` dialog; the page supplies no text to it.

## 5. Tests and evidence

| Suite                                                                                                                                          | Result |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| E2E (new: "Unsaved changes", the warning only while unsaved, saved when another part opens, a refused save stays, Undo restores; full journey) | 25/25  |
| Dashboard unit, lint, typecheck, build                                                                                                         | pass   |

The warning is checked by dispatching a cancelable `beforeunload` event in the page: it is cancelled only while something is unsaved. (A real "Leave site?" dialog needs a person's gesture and would block an automated run.)

## 6. CI-equivalent (local, 2026-11-28)

Branch `feat/p3-s9e-page-settings-polish` on `d4271cc`. `prettier --check` on every changed file, `sync-plan:check`, `lint` (18 tasks), `typecheck` (18), `test` (15) and `build` (dashboard and sites) pass; `traceability` unchanged. E2E 25/25 in 16.1 minutes (2026-11-28). No server or database code changed, so the integration and isolation suites were not affected (CI runs them on the pull request).

## 7. Cost

None.

## 8. Open items

None for DG-40. S9c (DG-37 (e), abuse baseline) follows; Dependabot PR #111 fails the database check and is looked at separately.

## 9. Production check (2026-11-29, Chrome extension, Owner-run)

PR #114 was merged as `1f23571` with the Owner's OK. The production deploy check (run 46178019029) passed for both projects, and health answered 200. On "S8b Check", every edit was undone afterwards; nothing was published, approved or commented.

| Step | Checked                                     | Result                                                                                                                |
| ---- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1    | Hint                                        | pass: "If left empty, the site shows: "S8b Check Gym - Strength training and coaching""                               |
| 2    | Unsaved search title                        | pass: "Unsaved changes"                                                                                               |
| 3    | Leave warning while unsaved                 | pass: `true`                                                                                                          |
| 4    | Another part opens → saved                  | pass: "All changes saved"; the title kept " test"                                                                     |
| 5    | Leave warning when nothing is unsaved       | pass: `false`                                                                                                         |
| 6    | Refused save                                | pass: page settings stayed open; "Unsaved changes"; "HTML markup is not allowed in text"                              |
| 7    | Back to the saved text after a refused save | **partly failed:** the red box stayed and the status went blank, also after opening another part, until the next Undo |
| 8    | Page name: unsaved, saved on leaving, Undo  | pass: "Unsaved changes" → "Homex", "All changes saved" → Undo "Home"                                                  |
| 9    | Console, speed, layout                      | pass (only the known extension entries); the red box pushed the left menu down by about 50 px                         |

## 10. Follow-up fix (2026-11-29)

- **Step 7:** a refused save leaves the status blank and its reason on screen. When the page-settings text is back to what is saved, nothing else waits and the status is still that blank, the editor now clears the reason and says "All changes saved". The check runs after the current effects (a microtask): a form re-registers on every keystroke, and the first version of this fix took that brief empty registry for "nothing unsaved" and hid the reason of a refused save (caught by the E2E test before any push).
- **Layout:** the editor's message box moved from above the menu into the form column, so a message never moves the menu under the pointer.
- **E2E:** the S9e test now checks that the reason disappears and the status reads "All changes saved" once the text is back to what is saved.

## 11. Recheck of step 7 (2026-11-29, Chrome extension, Owner-run)

After PR #116 was merged (`3951fb3`; deploy check run 46189566021 passed, health 200), step 7 was run again on "S8b Check".

| Check                                       | Result                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------- |
| "<b>" in the title, then "Business details" | pass: page settings stay open; "Unsaved changes"; "HTML markup is not allowed in text"  |
| "<b>" removed                               | pass: the red message disappears at once and the status reads "All changes saved"       |
| "Business details"                          | pass: opens; "All changes saved"; no old error; the leave-warning check returns `false` |
| Final title                                 | pass: "S8b Check Gym                                                                    | Gym and personal training" (nothing was saved) |
| Layout                                      | pass: the message shows in the form column above "Page: Home"; the menu no longer moves |
| Console                                     | pass: only the two known extension entries                                              |
