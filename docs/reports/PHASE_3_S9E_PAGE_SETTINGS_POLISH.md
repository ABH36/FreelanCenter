# Phase 3, slice S9e: page settings polish from the S9d production check

**Status:** built on `feat/p3-s9e-page-settings-polish`; tests in section 5; **awaiting the Owner's approval**. **Date:** 2026-11-28 · **Requirements:** FR-BLD-06 (edits are saved, nothing is lost silently), FR-BLD-01/02 · **Module:** 05 · **Gap:** DG-40 (a) · **Plan approved by the Owner 2026-11-28** ("S9e approve hai okay"). **Migration:** none; editor only, no server change.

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
