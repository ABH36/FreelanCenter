# DG-64: leftover sample prices, and names that tell sections apart

**Status:** approved by the Owner 2026-12-31; production check after the merge. **Date:** 2026-12-30 · **Requirements:** FR-PUB-04, FR-BLD-03 · **Migration:** none · **Plan:** approved by the Owner 2026-12-30

The production check of DG-62 left two remarks. After the packages of a site were renamed and one price was changed, two sample prices ("₹14,999", "₹2,999") stayed without a notice. And three price lists on one page had the same name in the checks and in the editor's menu.

## 1. Leftover figures and prices

The check `demo-figures` (`packages/workspaces/src/sample-figures.ts`) now also names an amount that the same section of the template has, whatever its name and its place in the list are now.

| Situation in one list                                                 | Before      | Now     |
| --------------------------------------------------------------------- | ----------- | ------- |
| Nothing was changed (three entries or more)                           | Blocks Live | Same    |
| All names are new, all amounts are the template's, in the same order  | Blocks Live | Same    |
| New names, and some amounts were changed, removed or put in new order | Nothing     | Warning |
| Own amounts only                                                      | Nothing     | Nothing |

- **It never blocks.** What could go live before this change can still go live.
- **Only the section's own amounts count.** A price that equals one from another section of the template is not named.
- **Known cost:** a real price can equal a sample price by chance. The message says to leave it when it is right.
- **Known limit:** a copy made with "Duplicate section", and a section added by hand, are not recognised by this new part. The rules of DG-62 apply to them as before.

## 2. Section names

One function (`packages/schema/src/section-name.ts`) now names sections in the editor's menu and form title, in "Will be added after …", in the checks before publishing, at pinned client comments in the editor, and in the comparison of versions. It replaces three copies of the old rule and the editor's own wording.

- **One section of a kind on the page:** the name stays as it was, such as "Pricing".
- **More than one:** the heading follows, as in "Pricing (Skin and nails)". It is cut after 40 characters.
- **No heading, or the same one twice:** a number, as in "Pricing 2". Hidden sections are counted, so hiding one does not rename the others.
- The editor said "CTA banner" where the checks said "Call-to-action banner". Both now say "Call-to-action banner".

The client's review page keeps its own style ("Services: Our packages"), which already told sections apart.

## 3. Security review

No new route, permission, query, setting or stored data. Both parts are pure functions on data the server or the editor already has. A heading in a message is the member's own text; it is shown as text, never as HTML. The server still runs the checks again when publishing.

## 4. Evidence (local, 2026-12-30)

| Check                                         | Result                                 |
| --------------------------------------------- | -------------------------------------- |
| Lint, typecheck, unit tests (6 new), build    | Pass                                   |
| Traceability, plan mirror                     | Pass                                   |
| Dependency audit (level high)                 | Pass; 4 moderate advisories, none high |
| Database verification / schema drift          | 58 of 58 / none                        |
| Database integration                          | 240 of 240, twice on the same database |
| Workspace services                            | 447 of 447                             |
| Sign-in and accounts                          | 213 of 213                             |
| Host routing / jobs with the Inngest executor | 46 of 46 / 8 of 8                      |
| Isolation mutation check                      | 15 of 15; green before and after       |
| End-to-end in the browser                     | 30 of 30                               |

Each suite passed at its first run.

- **Unit tests** cover the leftover amounts (one changed, one removed, another order, another section) and that Live stays open; the names with headings, without, with the same one, and with a long Hindi one; and the six lists of Salon Glow, each now with its own name.
- **Browser test:** the journey that adds and duplicates a section now checks the names in the menu and above the form.
- **Changed expectation:** two cases of DG-62 that expected no message for a renamed list now expect the warning.
- **Dependency audit:** one advisory more than on 2026-12-29, with an unchanged lockfile. All four are in `minimatch` and `glob`, which come in through ESLint and the telemetry packages of Inngest.
- **Not run locally:** template quality, because no template or renderer changed; CI runs it.

## 5. After the merge

Production check by the Owner. No migration, no setting, no Inngest change.

## 6. Rollback

Revert the pull request. Nothing is stored.
