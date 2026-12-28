# DG-49, category part: a site keeps its project's category

**Status:** approved by the Owner 2026-12-28; merged and deployed the same day (PR #149); production check passed. **Date:** 2026-12-28 · **Requirements:** FR-PRJ-01, FR-TPL-08, FR-SEO-02 · **Migration:** none · **Plan:** approved by the Owner 2026-12-28

This is the "category fix" of slice S5 in `docs/governance/PHASE_4_PLAN.md`. It needs no AI and costs nothing. The templates that are missing for some categories stay open in DG-49.

## 1. Defects corrected

1. **The template's category replaced the project's.** A salon that started from the gym template became a gym: Google got the wrong business type, and the WhatsApp button asked for a "free trial class".
2. **Two spellings of the same category.** Projects store `wedding_event` and `real_estate`; sites and templates use `wedding-event` and `real-estate`. A wedding project was therefore never offered the Wedding Royal template first.

## 2. What was built

- `siteCategory` (`packages/workspaces/src/categories.ts`) is the only place that turns a project's category into a site's. A test fails if a category is ever missing on either side.
- **A new site takes the project's category**, together with its name. A project without a category keeps the template's.
- **"Recommended for this project"** and the order of templates now work for wedding and real-estate projects, in the editor and on the Templates page.
- **Publish panel:** the warning `category` when the site and the project name different categories. It never blocks.

Decisions of the Owner (2026-12-28):

- The category is copied only when the site starts. A later change on the project does not change the site; the warning shows it. An approved site never changes unnoticed.
- The stored spelling stays as it is, so no live migration is needed.

Sites that already exist are not changed. Their category can be corrected in Business details.

## 3. Security review

No new query, route, permission or setting. The category comes from the project row that the same transaction already reads under the workspace's RLS, not from the browser. The result is validated as a SiteConfig as before.

## 4. Evidence (local, 2026-12-28)

| Check                                                       | Result                                 |
| ----------------------------------------------------------- | -------------------------------------- |
| sync-plan, lint, typecheck, unit tests, traceability, build | Pass                                   |
| Dependency audit (level high)                               | Pass; 3 moderate advisories, none high |
| Database verification / schema drift                        | 58 of 58 / none                        |
| Database integration                                        | 238 of 238, twice on the same database |
| Workspace services                                          | 434 of 434                             |
| Sign-in and accounts                                        | 213 of 213                             |
| Host routing / jobs with the Inngest executor               | 46 of 46 / 8 of 8                      |
| Tenant isolation                                            | 439 of 439                             |
| Isolation mutation check                                    | 15 of 15, second run                   |
| End-to-end in the browser                                   | 29 of 29, first run                    |

**First runs that failed:**

- Isolation mutation check: 12 of 15. The simulated AI cost of two days of local test runs had reached the test limit of USD 1,000 for the month, so the last test files could not start (303 of 439 tests did not run) and three mutations were not tested. After the local counter was reset, all 15 were caught and all 439 tests ran. The script had printed "suite green" for a suite that did not start; that is recorded as DG-58.
- Database integration: 237 of 238 while the build ran at the same time. A test of the pause after provider errors checks a time to within 5 seconds. Run alone, it passed.
- Database integration (236 of 238, twice) and workspace services (433 of 434), after the mutation check: the local cost counter had been reset by hand without the jobs it counts, and the nightly check of the AI records reported exactly that. The local test records were brought back in agreement; then all three runs passed, one after the other. No product code changed.

Not run locally: template quality (this slice changes no template or renderer); CI runs it.

## 5. After the merge

No migration, no setting, no Inngest change.

**Missed deployment.** Vercel built nothing for the merge `8258d3f`: no deployment and no commit status for either project, while CI on `main` passed. The "Production deploy check" workflow failed after 20 minutes, as intended. With the Owner's OK the two production deployments were created from Git through the Vercel API (dashboard `dpl_HCPtqkrbyeAJ3ptnKepN7NNzGBSp`, sites `dpl_G8xweW8Gy1dA4kWLWNsAUzeHSii8`). Both were ready at `8258d3f`, health answered 200, and the workflow then passed. This is the second time (DG-39 (a)); recorded as DG-59.

**Production check passed on 2026-12-28, all 10 steps**, on two new test projects and without publishing. The wedding project got Wedding Royal first and as the only recommended template. Started from Gym Bold, the wedding and the salon project kept their own category. The warning appeared as "Check" when the categories differed, also for Live, and went away when they agreed again. A later change on the project left the site's category as it was. An older project was unchanged.

Findings, corrected with this record:

1. **After saving, a list showed the old value until the page was reloaded.** "Saved." appeared, but the project's category went back to the one before. Saving again would have stored the old value. React puts a form back after its action, and a list does not follow the new value from the server. The same pattern was in the role of a member and in the AI switch of the admin console; all three are corrected. The browser test failed on the category before the correction and passes now; the other two use the same correction and have no test of their own.
2. **Two names for one category.** The editor said "Wedding event", the project page and the checks "Wedding / event". The editor now uses the same names.

Evidence for these corrections: lint, typecheck, unit tests and build pass; end-to-end 29 of 29 in the third run. The first run stopped at sign-up, before any test, because the Cloudflare check did not finish loading (DG-44). In the second run 18 passed, one failed and 10 did not run: the tests of another project were using the whole processor, and the editor opened after the 30-second limit. The database, isolation and service suites were not run again locally, because no service, query or migration changed; CI runs them.

Not changed: opening "Edit site" took about 7 seconds once, and the first start from a template 11.7 seconds; the second start took 1.2 seconds. The likely cause is the first use of a server after the new deployment; this was not measured. Recorded in DG-59.

## 6. Rollback

Revert the pull request. Sites made in between keep the right category.
