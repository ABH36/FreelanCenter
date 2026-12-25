# Phase 3, DG-48: fixes from the acceptance usability test

**Status:** built on `fix/dg-48-acceptance-fixes`; tests in section 5; **approved by the Owner 2026-12-25** ("yes i approve", with the OK to push and open the PR). **Date:** 2026-12-25 · **Requirements:** FR-PUB-04 (preflight), FR-BLD (business details editing), FR-PRJ-01 (draft from a template), FR-PUB-03 (client approval wording), SEC-09 (sign-up page) · **Modules:** 05, 06, 02 · **Gap:** DG-48 · **Plan:** approved by the Owner 2026-12-25 ("yes i approve DG-48 slice bna do okay").

## 1. What the usability test found (2026-12-25)

The Owner ran the Phase 3 usability test in production. B1 to B8 took 6 min 17 s, under the 15-minute target. The two failed parts depend on purchases already recorded as gaps: the verification e-mail for a new account (DG-10) and the Live address (DG-33). They are listed in section 7. Five findings are fixed here.

| #   | Finding                                                                                                  | Cause                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A phone number with spaces was refused with "Some fields need a fix…", but no field showed an error      | **Regression from S10c.** The `setBusiness` operation is checked as a whole, and its errors were named `0.value.whatsapp`. The editor only places errors named `business.*` next to a field. |
| 2   | The template's sample testimonials ("Sample" tag in the preview) went to Live without any check          | No preflight rule covered made-up people. The three built-in templates ship 3 sample testimonials, and the gym template also 3 sample team members.                                          |
| 3   | Choosing a template made the site "Iron Pulse Fitness", although the project was "Usability Test Studio" | The draft took the template's sample business name. The project record itself did not change.                                                                                                |
| 4   | The sign-up page said "Complete the security check above", but the check is below                        | Wrong copy                                                                                                                                                                                   |
| 5   | "Approved by the client (version 2)" for Live, while the client approved Staging version 1               | Correct (an approval covers the content, and version 2 has the same content), but unclear                                                                                                    |

## 2. What was built

1. **Field errors** (`packages/schema/src/patch.ts`, `builder.ts`): a refused operation names the field as it appears in the config. The service checks the operations before `applyPatch` does (`parseOperations`), and the first E2E run showed that its key was `operations.0.value.phone`, so both places now use the new `patchFieldPath`. `setBusiness` and `updateBusiness` give `business.<field>`, and `updateTheme` gives `theme.<field>`, so the editor shows the message at the field ("Digits only, optional leading +"). The editor (`editor.tsx`) also removes spaces, dashes, dots and brackets from the phone and WhatsApp numbers before saving, so "+91 98765 43210" is saved as "+919876543210".
2. **New preflight rule `demo-people`** (`packages/workspaces/src/preflight.ts`). It looks at every visible testimonials section and team section. It counts the testimonials whose quote matches one from the template or from an "Add section" sample (ignoring case and outer spaces), and the team members whose name matches in the same way. These people are made up. The check is **blocking for Live** and a **warning on Staging**, like the template's demo contact details. Message: "3 sample testimonials are still on the site. They are made up: replace them with real customers' words (with their permission), or hide the section." The `placeholder-text` warning no longer also reports these quotes and names.
3. **Business name from the project** (`builder.ts`, `createDraftFromTemplate`): a new draft starts with the project's name as the business name. If the schema refused that name, the template's name would stay. The template's sample phone, WhatsApp and e-mail stay until they are replaced, and `demo-contact` still asks for that. The template's name in the page search texts is still caught by `demo-seo`, and "Replace the sample name" now offers the project's name.
4. **Sign-up copy** (`components/turnstile.tsx`): "Complete the security check below to continue."
5. **Live approval wording** (`publish.tsx`): "Version 2 on Live has the content the client approved".

## 3. Decisions

- `demo-people` blocks Live (Owner, 2026-12-25). Made-up reviews and staff presented as real can mislead visitors and break fake-review rules.
- No migration and no new permission. Existing drafts keep their stored business name. Only new drafts start with the project's name.

## 4. Security review

- The path mapping in `applyPatch` only changes how a refused field is named. The validation is unchanged.
- The number clean-up runs in the browser before the save. The server still validates every number with the same schema.
- `demo-people` reads the draft and the template the draft came from, as `demo-contact` does. Its messages contain counts and section names, not the quotes or names themselves.

## 5. Tests and evidence

| Evidence                                                                                                                                                                                                                                       | Result                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Integration `builder.test.ts`: `applyChange` with `setBusiness` and phone "call me" is `INVALID_INPUT` with exactly `{ "business.phone": "Digits only, optional leading +" }`                                                                  | pass                                                                                                          |
| Unit `patch.test.ts`: a refused `setBusiness` field is `business.whatsapp` with "Digits only, optional leading +"; an `updateBusiness` field is `business.phone`; a theme field is `theme.colors.primary`                                      | pass                                                                                                          |
| Unit `preflight.unit.test.ts`: template testimonials and team members block Live and warn on Staging, with the message and where; an "Add section" sample counts and is reported once; real people, a changed quote and hidden sections pass   | pass                                                                                                          |
| Unit: on each of the three seeded templates (gym, taxi, wedding), a fresh draft gets one blocking `demo-people` check for every visible testimonials and team section                                                                          | pass                                                                                                          |
| Integration: a new draft is named after the project (builder and publishing tests updated); the demo-contact message no longer lists the name                                                                                                  | pass                                                                                                          |
| E2E (publishing test): "call me" as phone marks the field invalid with the message; "+91 98123-45678" saves as "+919812345678"; Live is blocked by "3 sample testimonials" and "3 sample team members"; hiding both sections lets Live through | pass (E2E 26/26; the first run failed at the phone step, which found the service-side key fixed in section 2) |

## 6. CI-equivalent (local, 2026-12-25)

Branch `fix/dg-48-acceptance-fixes` on `6fd4105`. `pnpm sync-plan:check`, `pnpm lint`, `pnpm typecheck` and `pnpm test` (15/15 tasks) pass. `pnpm build` passes. Workspaces integration 265/265, database integration 188/188, isolation 404/404, `db:verify` 53/53, E2E 26/26 (15.3 min).

## 7. Not fixed here (conditions and records)

- **New-account e-mail verification (Part A):** blocked by DG-10. Production sends through Resend's shared test sender, which delivers only to the Owner's own address and not to a plus-alias. A sending domain needs the domain (DG-33). A Phase 3 condition.
- **Live address (B9, and the site side of C1 and C2):** blocked by DG-33. Without the sites domain, the Live address does not resolve. The dashboard side passed: Live publish, one-click rollback ("Live now shows version 2 again"), and stored versions unchanged (C3). "Live reflects changes within seconds" is proven by the local E2E (host-cache invalidation) and is not yet proven in production. A Phase 3 condition.
- **Live without approval (C1):** by design. The project setting "require client approval" is off by default, and the panel states it.
- **No salon template:** product scope (three reference templates). Recorded as a gap for the template catalogue.
- **No link to open the Live site:** follows DG-33. The panel shows the address with "The live address will work once the sites domain is set up."

## 8. Cost

None.
