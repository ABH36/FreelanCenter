# Phase 4, slice S8 (part without AI): theme colours from a logo

**Status:** approved by the Owner 2026-12-28; merged and deployed the same day (PR #154); production check done, no defect found, two points not checked there (section 5). **Date:** 2026-12-28 · **Requirements:** FR-AI-08 (deterministic part) · **Migration:** none · **Plan:** approved by the Owner 2026-12-28

A freelancer chooses the client's logo in the theme editor and gets three colour sets made from it. It needs no AI, no key and no image storage, and costs nothing.

## 1. What was built

- **Theme → Colours → "Colours from your logo".** A PNG, JPEG or WebP file up to 10 MB. The editor shows the logo, the colours found in it and three sets: white, soft and dark background.
- **A proposal, not a change.** Nothing changes until a set is chosen. Choosing one is a normal theme change: saved, previewed, undone and checked by the server like any other.
- **The file stays on the device.** The browser reads its pixels; it is not uploaded or kept. The feature therefore works on production without R2 (DG-35).
- **Fixed arithmetic** (`packages/ui/src/logo-colors.ts`), no DOM:
  - The transparent part, white, black and grey are left out. Similar colours count as one, so JPEG noise and soft edges add none. At most four colours are shown.
  - Every set passes the WCAG AA checks of the theme editor with every button style. A colour that does not is moved in lightness, and the set says that it is lighter or darker than in the logo.
  - A logo without a colour gets neutral sets, and the page says so.
- **Two rules for good-looking results**, added after looking at samples. Dark yellow looks olive, so yellow turns to amber. If the main colour would have to change a lot and a second logo colour fits, the second one gets the buttons: a yellow and blue logo has blue buttons on white, with an amber accent.

Decisions of the Owner (2026-12-28): the logo is read in the browser and not sent to the server; three sets are offered and the person chooses.

## 2. Not in this slice (DG-60)

- The AI fallback for logos the arithmetic does not read well: on hold with the paid credits (DG-50).
- Colours from a logo that is already in the image library, and one step that uses the file as logo and for the colours: with R2 (DG-35).

## 3. Security and privacy review

- No new route, server action, query, permission or setting. A chosen set goes through the existing `updateTheme` patch and its schema, under the edit lock.
- The logo is decoded by the browser's own picture decoder from a file the person chose. SVG is not accepted, so no markup is read. The file name is shown as text only.
- The browser test watches the requests from the choice of the file to the saved theme: none carries the file or goes to the image storage.

## 4. Evidence (local, 2026-12-28)

| Check                                                                | Result                                 |
| -------------------------------------------------------------------- | -------------------------------------- |
| sync-plan, lint, typecheck, unit tests (15 new), traceability, build | Pass                                   |
| Dependency audit (level high)                                        | Pass; 3 moderate advisories, none high |
| Database verification / schema drift                                 | 58 of 58 / none                        |
| Database integration                                                 | 240 of 240, twice on the same database |
| Workspace services                                                   | 434 of 434                             |
| Sign-in and accounts                                                 | 213 of 213                             |
| Host routing / jobs with the Inngest executor                        | 46 of 46 / 8 of 8                      |
| Tenant isolation (first run of the mutation check)                   | 439 of 439                             |
| Isolation mutation check                                             | 15 of 15; green before and after       |
| End-to-end in the browser, 1 new                                     | 30 of 30                               |

Each suite passed at its first complete run.

- **Contrast:** 36 hues, three strengths and five lightnesses, each with a second colour: every set passes every check with every button style.
- **Speed:** a picture in which every pixel has another colour takes at most 0.4 seconds on Node 22 with one core; real logos have far fewer colours.
- **Looks:** nine sample logos (taxi yellow, gold and maroon, salon pink, clinic green and others) were drawn with all three sets and looked at by eye.

Not run locally: template quality (no template or renderer changes); CI runs it. Not tested: Safari and Firefox; the browser functions used are standard in both.

## 5. After the merge

PR #154 was merged as `df9e5b9` on 2026-12-28. Both production deployments were made from that commit and health answered 200. No migration, no setting, no Inngest change.

**Production check on 2026-12-28**, 11 steps in Chrome on the test project "Category Check Salon", without publishing:

| Step                                                                                            | Result                             |
| ----------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1, 2: a category stays after saving; the editor says "Wedding / event" (corrections of #151)    | Pass                               |
| 3, 4: the text and the button; three sets for a logo, and the theme does not change by itself   | Pass                               |
| 5: "White background" chosen: colours, preview, saved, AA                                       | Pass                               |
| 6: "Dark background" was expected with a yellow main colour; it was a light blue                | Not as expected; no defect (below) |
| 7: two times undo gives the first colours back                                                  | Pass                               |
| 8, 9: neutral sets for a black and white logo; a clear message for a file that is not a picture | Pass                               |
| 10: a logo of the Owner                                                                         | In part: three sets, not previewed |
| 11: no request carries the file                                                                 | Pass                               |

**Step 6.** The check used a logo file made for it on the spot, not the prepared one, and the two have different main colours. In the prepared logo yellow covers 69% of the coloured area. In the other one blue came first. The main colour of the logo gets the buttons, and blue has to be lighter to read on a dark background, which the set says. The same code, run locally on a logo with more blue than yellow, gives exactly the colours seen on production (main colour `#4A7FFE`, accent `#FFD60A`); on the prepared logo it gives a yellow main colour (`#FFD60F`).

**Not checked on production:** a logo that is mainly yellow with the dark set (covered by a unit test and by the local run above), and how the sets of a real logo look in the preview.

**Remark, not changed:** on white, yellow as the accent becomes a dark amber (`#CC7B0C`) that does not look like the logo's yellow. This is the rule of section 1: yellow itself cannot be read on white, and the set says that the colour is darker.

## 6. Rollback

Revert the pull request. Sites keep the colours they have; they are normal theme colours.
