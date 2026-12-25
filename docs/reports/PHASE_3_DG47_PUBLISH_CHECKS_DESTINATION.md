# Phase 3, DG-47: Publish checks belong to the destination they were made for

**Status:** built on `fix/dg-47-publish-checks-destination`; tests in section 4; **approved by the Owner 2026-12-25** ("yes i approve", with the OK to push and open the PR). **Date:** 2026-12-25 · **Requirements:** FR-PUB-01/02 (preflight checks before publishing) · **Modules:** 05, 06 · **Gap:** DG-47 (found in the DG-46 production check; fix approved by the Owner 2026-12-25, "yes dono kr do okay").

## 1. What was wrong

The DG-46 production check (2026-12-25, step 7) chose Live in the Publish panel. The list then showed the demo-contact check as "Check:" (the Staging level), and "Publish to Live" was enabled. The rule itself is unchanged: `preflight.ts` makes it `blocking` for Live and `warning` for Staging.

The panel stored the checks without the destination they were made for. After a switch, the heading changed to Live at once, but the Staging list stayed on screen until the Live answer arrived. This behaviour is older than DG-46. There was no safety gap: `publish` runs the checks again on the server and refuses Live with `PREFLIGHT_BLOCKED`. It was misleading, though, and a click in that moment ended in an error.

## 2. What was built

In `publish.tsx`, the stored checks now include their destination, and the panel shows them only when that destination is the one chosen. Until the chosen destination's checks arrive, the panel shows "Checking…" and the publish button stays disabled with "Checking the site…".

There is no server, schema, permission or audit change, and no migration.

## 3. Security review

This is a display-only change. Server-side preflight on publish is unchanged.

## 4. Tests and evidence

| Evidence                                                                                                                                                                                                                                                                         | Result                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| E2E (publishing test): every server action is held back for 3 s, then Live is chosen. Before the Live checks arrive, the heading reads Live, "Checking…" is shown, no checks list is on screen and "Publish to Live" is disabled. After that, the Live "Must fix" checks appear. | pass                                                                                                                                 |
| Negative control: the same E2E with the checks shown regardless of destination (the old behaviour)                                                                                                                                                                               | fails as expected at the new step: `getByText('Checking…')` not found, because the Staging list was on screen under the Live heading |

## 5. CI-equivalent (local, 2026-12-25)

Branch `fix/dg-47-publish-checks-destination` on `7044055`. `pnpm sync-plan:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass. E2E 26/26 (9.5 min). `pnpm test` 15/15 tasks. The database, workspaces and isolation suites were not run again: the change is client-only, and CI runs them on the PR.

## 6. Cost

None.

## 7. Open items

- Production check after the merge: in Publish, switch between Staging and Live several times. Each time, the list under the heading matches the destination, and on Live the demo details show as "Must fix" with "Publish to Live" disabled.
- DG-47 closes with the Owner's written OK after that check.
