# DG-49: the salon template

**Status:** approved by the Owner 2026-12-29; live catalogue and production check after the merge. **Date:** 2026-12-29 · **Requirements:** FR-TPL-08, FR-TPL-10, FR-TPL-11 · **Migration:** none; one new template is written to the live catalogue after the merge, with an OK of its own · **Plan:** approved by the Owner 2026-12-29

A salon project had to start from the gym template. "Salon Glow" is the fourth built-in template and the first one for salons. It needs no AI, no key and no image storage, and costs nothing.

## 1. What was built

- **Salon Glow** (`packages/templates/src/salon.ts`), made only of existing blocks. Light blush with deep green buttons and a copper accent, for women's, men's and unisex salons. The font (Hind) also covers Hindi.
  - **Home:** headline with "Book on WhatsApp", key numbers, services with starting prices, about, packages, team, reviews, booking band, contact with map and hours.
  - **Services and prices:** three price tables (hair, skin and nails, make-up), questions, booking.
  - **Onboarding questions:** the common ones plus services, packages, three price lists, team, photos and reviews.
- **A booking message.** WhatsApp buttons of a site with the category Salon now start with "I would like to book an appointment for \_\_\_ on \_\_\_ at \_\_\_", in English or Hindi. Buttons of a package still name the package. This also applies to salon sites that exist already.
- **Recommended first.** A salon project gets Salon Glow as the first and recommended template. This rule existed already.

Decisions of the Owner (2026-12-29):

1. **The photo gallery is in the template but hidden.** Production has no image uploads yet (DG-35), and six empty boxes would be the first thing a visitor sees. For the same reason "about" and the team have no pictures. A photo section is turned on in the editor.
2. **The template goes to the live database after the merge and the deployment**, so that nobody can start from it before the new WhatsApp message is live.

The other three templates did not change: their part of the seed file is the same, byte for byte.

## 2. Not in this slice

- Templates for clinic, restaurant, coaching, real estate and distributor (DG-49 stays open). The launch needs at least ten (FR-TPL-10); this is the fourth.
- Photos given through the onboarding form (Phase 5) go into the hidden gallery; the section still has to be turned on. To be decided with the form.
- Golden AI prompts for salons (DG-52): with the paid credits.
- An appointment calendar. Booking is a WhatsApp message.

## 3. Security review

- A template is data: no code, script or link outside the site. It passes the same `templateSchema`, contrast check and renderer tests as the others.
- The phone numbers, e-mail address, people and reviews are invented. The checks before publishing already warn while the demo name is still in the search texts.
- The live step runs `db:seed-templates`, which only calls the operator function for built-in templates, in one transaction, with audit entries. Versions already in use are not touched.

## 4. Evidence (local, 2026-12-29)

| Check                                                                     | Result                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Lint, typecheck, unit tests, build                                        | Pass                                                                    |
| Traceability, plan mirror                                                 | Pass                                                                    |
| Dependency audit (level high)                                             | Pass; 3 moderate advisories, none high                                  |
| Database verification / schema drift                                      | 58 of 58 / none                                                         |
| Accessibility (axe), four templates, English and Hindi, phone and desktop | 152 of 152                                                              |
| Pictures of the pages                                                     | 16 of 16; the 12 of the other templates are unchanged, 4 are new        |
| Firefox and WebKit (Safari's engine)                                      | 17 of 17 in the second run; first run 15 passed, 2 failed (below)       |
| Lighthouse on a phone, Salon Glow                                         | Performance 100, accessibility 100, SEO 100, best practices 100         |
| Database integration                                                      | 240 of 240 in the second and third run; first run 239, 1 failed (below) |
| Workspace services                                                        | 436 of 436                                                              |
| Sign-in and accounts                                                      | 213 of 213                                                              |
| Host routing / jobs with the Inngest executor                             | 46 of 46 / 8 of 8                                                       |
| Isolation mutation check                                                  | 15 of 15; green before and after                                        |
| End-to-end in the browser                                                 | 30 of 30; one test extended with a salon project                        |

**Failures in first runs.**

- Firefox: the two Gym Bold tests, the first to start, passed the limit of 30 seconds during the accessibility scan. The Gym Bold template did not change, and the Salon Glow tests passed in the same run. In the second run all tests passed and took under a minute together. The likely cause is the load on the computer.
- Database: a test of AI usage met data that an earlier run had left in the same random month. Seen in the database: February 1268 holds data of two days. Not related to this change; recorded as DG-61.

**Checked by hand:** both pages on desktop and phone. The page "Services and prices" is not part of the accessibility suite, which opens the home page and a page with all blocks; it was scanned once in both languages at three widths, without a finding and without sideways scrolling. Corrected after looking: a package that cost more than its parts, double headings in the price tables, a lone number on phones and an icon.

## 5. After the merge

1. Check that both applications run the merge commit.
2. With the Owner's OK: write the template to the live catalogue. Expected: `salon-glow` version 1 written, the other three unchanged.
3. Production check by the Owner in Chrome.

## 6. Rollback

`app.operator_archive_builtin_template('salon-glow', reason)` takes the template out of the catalogue; sites made from it keep working. The WhatsApp message goes back with a revert of the pull request.
