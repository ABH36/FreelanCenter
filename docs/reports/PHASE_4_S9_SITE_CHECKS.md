# Phase 4, slice S9 (part without AI): checks before publishing

**Status:** approved by the Owner 2026-12-27; merged and deployed the same day (PR #147); production check passed. **Date:** 2026-12-27 · **Requirements:** FR-SEO-04 (partly), FR-AI-09 (rule-based part) · **Migration:** none · **Plan:** `docs/governance/PHASE_4_PLAN.md` (approved by the Owner 2026-12-27)

The Publish panel now also tells a freelancer when the name, address or phone on a site does not fit its Business details, and when a text would hurt the business. It needs no AI, no key and no new service, and costs nothing.

## 1. Defects corrected

1. **A WhatsApp button could vanish without a word.** With a phone number but no WhatsApp number the check passed, and the site left every WhatsApp button out.
2. **A working call button held back Live.** With only a WhatsApp number the site's call buttons use that number, but the check asked for a phone number.
3. **The template's street address could go live.** Name, phone, WhatsApp and e-mail of the sample business were checked, the address was not.

A new test compares the check with the renderer for every button type and contact detail, so the two cannot drift apart again.

## 2. Checks

| Check              | Reports                                                                                               | Live               | Staging |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ------------------ | ------- |
| `demo-contact`     | now also the template's street address                                                                | blocks             | warns   |
| `broken-link`      | a WhatsApp or call button that the site would leave out                                               | blocks (see below) | warns   |
| `other-phone`      | a number in a text, link, menu or search text that is not in Business details                         | warns              | warns   |
| `other-name`       | the template's sample name in a text; the own name joined, split or one letter off                    | warns              | warns   |
| `other-address`    | another PIN code, after the word "PIN" or the business's own city or state                            | warns              | warns   |
| `business-details` | no phone number, or no street and city                                                                | warns              | warns   |
| `headline-length`  | more than 60 characters in the hero, 80 in a banner (about four lines on a phone)                     | warns              | warns   |
| `placeholder-text` | now also "lorem ipsum", "[your name]", "xxx" and the like                                             | warns              | warns   |
| `claim-risk`       | promises to prove: "100% guaranteed", "No. 1", "permanent cure", "pakka ilaaj", "सबसे अच्छा" and others | warns              | warns   |

Each line names the page and section. Hidden sections are skipped. A site that is already live does not change; the checks run at the next publish. Rollback runs no checks, as before.

**Different from the first plan (approved with the result, 2026-12-27):** the WhatsApp button in the menu and the floating one only warn when there is a phone number. The editor cannot change these two buttons, so blocking them would have kept a business without WhatsApp from ever going live.

**Small correction beside it:** "Years of experience" under a real figure is no longer called a sample text. The Wedding Royal template uses these words itself.

Decisions of the Owner (2026-12-27): another phone, name or PIN code only warns, because a second branch may be real; the Google Business Profile link comes later (DG-57).

## 3. What the checks do not find

- An address written differently: only the PIN code is compared.
- A landline without its area code, and toll-free numbers.
- The name in another script, or shortened ("Sharma" for "Sharma Fitness").
- Claims outside the word lists. Customers' own words in testimonials are not judged.
- Tone and style: the AI part of FR-AI-09, on hold (H3 in the plan).

## 4. Security review

- **Tenant isolation:** the checks are pure functions of the draft that `preflight` and `publish` already read in the workspace's own transaction. No new query, table, route or permission.
- **Enforcement:** the server runs the same function at publish; the browser's answer is not trusted.
- **Hostile text:** all patterns have bounded repetition; a test runs repeated text of 36,000 characters, the longest one text can be, through every check. The first version took up to 10 seconds there; it now takes well under a second.
- **Privacy:** a finding may quote a phone number or a few words that are on the site itself. It goes to the person who asked; warnings are only counted in the publish result, not logged or audited.

## 5. Evidence (local, 2026-12-27)

| Check                                         | Result                                 |
| --------------------------------------------- | -------------------------------------- |
| sync-plan, lint, typecheck, unit tests, build | Pass                                   |
| Dependency audit (level high)                 | Pass; 3 moderate advisories, none high |
| Database verification / schema drift          | 58 of 58 / none                        |
| Database integration                          | 238 of 238, twice on the same database |
| Workspace services, 116 tests new             | 427 of 427                             |
| Sign-in and accounts                          | 213 of 213                             |
| Host routing / jobs with the Inngest executor | 46 of 46 / 8 of 8                      |
| Tenant isolation                              | 439 of 439                             |
| Isolation mutation check                      | 15 of 15                               |
| End-to-end in the browser                     | 28 of 28, second run                   |

**First runs that failed:**

- CI of the pull request: the test with the longest hostile text took 1.4 seconds, limit 1 second. The cause was real: on Node 22 the phone check read the whole text again for every number it found. Local runs on Node 24 hid it. It now reads only the characters just before the number, measured on Node 22.
- End-to-end: 24 passed, 1 failed, 3 did not run. The bank-name test empties the WhatsApp number, and the page's WhatsApp buttons are now a second item to fix. The test puts the number back first; no product code changed.
- Database integration and workspace services: one test each (237 of 238, 426 of 427), while seven suites and the build ran at the same time. The workspace suite empties the AI waiting list that the database suite was reading, and one test ran into its 60-second limit. Run one after the other, both passed.

The sign-in, host routing, jobs and isolation suites ran before the last changes to `site-checks.ts` (speed only); the unit and publishing tests ran again after them.

Not run locally: template quality (this slice changes no template or renderer); CI runs it.

## 6. After the merge

No migration, no setting, no Inngest change.

**Production check passed on 2026-12-27, all 8 steps**, on a test project and without publishing. Another number, "No. 1" and unfinished text were reported as "Check". With the WhatsApp number removed, the five buttons in sections were "Must fix" for Live and "Check" for Staging, and the menu and floating buttons only "Check". The new address check found the template's street address on that project. The checks appeared in 0.8 to 1.3 seconds. Both changed fields were put back.

Finding, corrected with this record: without a WhatsApp number the line about the contact form still said that visitors can message on WhatsApp. It now names only the ways that work on the site.

## 7. Rollback

Revert the pull request; no data is affected.
