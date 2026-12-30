# DG-62: sample figures and prices in the checks before publishing

**Status:** live since 2026-12-30 (pull request #158); production check passed. **Date:** 2026-12-29 · **Requirements:** FR-PUB-04 · **Migration:** none · **Plan:** approved by the Owner 2026-12-29

The checks before publishing named a template's sample contact details, search texts, team and reviews, but not its figures ("400+ Brides made ready") and prices ("Bridal ₹14,999"). A site could go live with invented figures and prices.

## 1. What was built

A new check `demo-figures` (`packages/workspaces/src/sample-figures.ts`, called by `runPreflight`). It covers key figures, price lists and packages, and the starting prices of services, on every visible section. It compares with the template the site started from, so it also covers templates added later.

| Situation                                                     | Staging | Live                                              |
| ------------------------------------------------------------- | ------- | ------------------------------------------------- |
| Nothing in a list of three or more was changed                | Warning | **Blocked**, like sample team members and reviews |
| Some entries are still the template's, or the list is shorter | Warning | Warning: they may be right                        |
| The business's own figures and prices, or a hidden section    | Nothing | Nothing                                           |

- **An entry is the sample** when its name and its amount are both the template's. "₹1,500", "Rs. 1500" and "1500/-" are the same amount.
- **A translated list is noticed too:** the names may be new, but when all amounts are the template's, in the same order, the list counts as untouched.

Decisions of the Owner (2026-12-29): an untouched list blocks Live and single entries only warn; claims in longer texts are not part of this slice.

## 2. Effect on sites that exist

A published site does not change. The next publish to Live can be stopped if the figures or prices were never changed; the message says where, and what to do. Going back to an earlier version in the history works as before, because it does not run these checks.

## 3. Not in this slice

- Claims in longer texts, such as "For over a decade" or "No joining fee for the first 50 sign-ups". Fixed rules cannot tell them safely from real ones. Recorded as DG-63, for the AI audit.
- The check uses the newest version of the template. If its prices change one day, a site made from an older version is no longer recognised. This was so for the other sample checks already.

## 4. Security review

No new route, permission, query or setting. The check is a pure function on data the server already reads; the server runs the same function again inside the publish transaction, so the browser cannot skip it. Messages name the section and a count, not the content.

## 5. Evidence (local, 2026-12-29)

| Check                                         | Result                                 |
| --------------------------------------------- | -------------------------------------- |
| Lint, typecheck, unit tests (10 new), build   | Pass                                   |
| Traceability, plan mirror                     | Pass                                   |
| Dependency audit (level high)                 | Pass; 3 moderate advisories, none high |
| Database verification / schema drift          | 58 of 58 / none                        |
| Database integration                          | 240 of 240, twice on the same database |
| Workspace services                            | 446 of 446                             |
| Sign-in and accounts                          | 213 of 213                             |
| Host routing / jobs with the Inngest executor | 46 of 46 / 8 of 8                      |
| Isolation mutation check                      | 15 of 15; green before and after       |
| End-to-end in the browser                     | 30 of 30                               |

Each suite passed at its first run.

- **All four templates** are in the unit tests: a fresh draft names every list, and Live waits.
- **Changed tests.** The browser test that publishes a site made from Gym Bold now meets the two new messages, changes one figure and one price, and then publishes with a warning. An older unit test, which fills in only the contact details of a template, leaves the new check out, as it does for sample team members and reviews.
- **Mutation check:** the computer slept for about twelve hours in the middle. In the mutation that was running, seven further tests failed besides the expected one; the run was not repeated, because the full suite was green afterwards.
- **Not run locally:** template quality, because no template or renderer changed; CI runs it.

## 6. After the merge

Merged on 2026-12-30 (#158, `b2cd86a`). Both apps run this commit on production and their health checks answer. No migration, no setting, no Inngest change.

**Production check passed on 2026-12-30, all 9 steps**, on a new project "Figures Check Salon" made from Salon Glow, without publishing. All six lists were named, as a warning for Staging and as "Must fix" for Live. One changed figure turned the block into a warning, and own figures removed it. New names with the old prices, and "Rs. 1699" for "₹1,699", still counted as the sample. A hidden section was not named, and was named again when shown. The checks appeared in under a second.

Two remarks, both recorded as DG-64:

1. **Leftover prices without a notice.** With new names and only the first price changed, the other two packages kept the template's prices (₹14,999 and ₹2,999) and nothing was said. The rule works as planned: a single entry counts as the sample only when its name is the template's too.
2. **Three lines with the same place.** The three price lists on "Services and prices" are all called "Services and prices > Pricing", so the reader cannot tell which list a line means.

## 7. Rollback

Revert the pull request. No data is stored by the check.
