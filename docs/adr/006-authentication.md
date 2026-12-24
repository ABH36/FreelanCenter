# ADR-006: Authentication - Better Auth, self-managed

**Status:** Accepted (verified) - Owner ratified 2026-10-22 with the mandatory configuration below; evidence Spike F (automated suite + live Google round trip) · **Date:** 2026-09-21 · **SRS:** 6.1, D3

## Context

Needs: email+password with verification, Google OAuth, TOTP MFA, sessions with rotation, password reset, brute-force limits, multiple workspaces per user. A managed vendor (Clerk) charges per monthly active user, which is punishing for a B2B2C product with many small clients.

## Decision (working assumption)

**Better Auth**, storing users/sessions in our Postgres, with our own `Membership` tables (roles per workspace). Auth.js is the fallback. Clerk only if the Owner prefers speed over cost control.

## Verification (Spike F, DG-05)

Better Auth 1.7.12 + Prisma 7.10 (`adapter-pg`) through transaction-mode PgBouncer passed 36/36 tests on seven fresh-volume runs: verified-email sign-up, generic errors, hashed single-use expiring reset tokens, rotation and fixation resistance, log-out-all, TOTP with encrypted secrets and lockout, per-IP rate limits, Google authorization URL with state + PKCE and forged-state rejection, CSRF/origin checks, 40 + 120 concurrent auth operations with 0 errors, and the session -> membership bridge under RLS. Evidence: [docs/spikes/SPIKE_F_BETTER_AUTH.md](../spikes/SPIKE_F_BETTER_AUTH.md).

**Persistence pattern.** Identity tables are global and live in schema `identity`, readable only by a dedicated role `app_auth`; the tenant role `app_user` has no access to it. A signed-in user reaches workspaces through `membership`, which has a read-only `self_read` policy on a transaction-local `app.user_id` (NULLIF form) in addition to the workspace policy.

**Mandatory configuration** (each one closes a spike finding):

| Setting                                                                             | Reason                                                                                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `verification.storeIdentifier: 'hashed'`                                            | default stores reset tokens/OAuth state in plain text (F-1, FR-AUTH-04)                                      |
| `advanced.disableOriginCheck: false`                                                | default turns CSRF/origin checks off under test runners (F-2)                                                |
| `advanced.ipAddress` set to the deployment's trusted client-IP header               | an untrusted `x-forwarded-for` lets clients evade the rate limit (F-5)                                       |
| explicit `rateLimit.customRules` and `twoFactor.accountLockout`                     | defaults are generous (F-6)                                                                                  |
| `emailAndPassword.requireEmailVerification`, `revokeSessionsOnPasswordReset`        | FR-AUTH-01/04                                                                                                |
| `account.encryptOAuthTokens: true`, plus dropping `id_token` in the account hooks   | provider access/id tokens are otherwise stored in plain text (F-10); 1.7.12 never encrypts `id_token` (S4-6) |
| `telemetry.enabled: false`                                                          | no undeclared processor                                                                                      |
| plugin subpath imports only                                                         | the plugins barrel is very slow to load (F-8)                                                                |
| exact version pin (1.7.30 since DG-42); re-run Spike F on every Better Auth upgrade | two unsafe defaults (F-1, F-2) were only visible by testing                                                  |

## Still not verified

- ~~Mounting inside `apps/dashboard`~~: done in P1 S4 (`apps/dashboard/app/api/auth/[...all]/route.ts`), smoke-tested through a running Next 16.4.2 server; the product auth suite (successor of the Spike F suite) asserts every mandatory setting and runs 3x in CI. Evidence: `docs/reports/PHASE_1_S4_DASHBOARD_AUTH.md`.
- Session tokens are stored in plain text (F-3); accepted with the role split and expiry as controls.

## P1 S8 addition (pending Owner approval with the S8 report)

- **S8-1:** with a signed-in session, Better Auth 1.7.12's `/two-factor/verify-totp` and `/two-factor/verify-backup-code` apply no lockout and no attempt limit (only the `/two-factor/*` rate limit), so for a user who already has 2FA they are an online oracle for the current code. A `before` hook in `packages/auth/src/auth.ts` now refuses both over HTTP (403 `TWO_FACTOR_ALREADY_ENABLED`) when the session's user has 2FA on; enrolment (2FA not yet on) and the sign-in challenge (no session) are unchanged. Asserted in the product auth suite. Re-check on every Better Auth upgrade, like S4-6.
- **Google sign-in skipped the TOTP challenge** (the plugin's sign-in hook matches `/sign-in/email`, `/sign-in/username` and `/sign-in/phone-number` only); closed by the DG-22 addition below. The admin console keeps its own TOTP step-up per session (`verifySessionTotp`, a server-side `auth.api.verifyTOTP` call) with a database-enforced lockout, because "2FA is on" alone never proves a factor was used in this session. Payout and white-label MFA (P6/P7A) must use the same step-up rather than `requireMfa` alone.

## DG-22 addition: TOTP challenge after Google and after e-mail verification (Owner decision 2026-10-31)

Better Auth 1.7.12 issues a session on three paths its two-factor hook does not cover: the OAuth callback (`/callback/:id`), the ID-token form of `/sign-in/social`, and the auto sign-in after `/verify-email` (`autoSignInAfterVerification`). For a user with 2FA on, each handed out a full session without a code (S8-2). `packages/auth/src/sign-in-challenge.ts`, called first in the `hooks.after` middleware, applies the plugin's own hold to those paths:

- When the request created a session (`ctx.context.newSession`) for a user whose `twoFactorEnabled` is true, the session row is deleted before the response leaves, its cookies are not sent, and the plugin's challenge state is created: signed `two_factor` cookie (10 minutes), `2fa-<id>` verification row, `2fa-attempts-<id>` counter. The session exists only after `/two-factor/verify-totp` or `/verify-backup-code` succeeds.
- The response is replaced: a redirect (callback, verify-email with `callbackURL`) goes to `/two-factor?callbackURL=<same-origin path>`; the JSON forms return `{ twoFactorRedirect: true, twoFactorMethods: ["totp"] }`, like a password sign-in. A `callbackURL` that is not on the app origin becomes `/`.
- Verification is the plugin's own, so the attempt counter, the account lockout (5 wrong codes, 15 minutes), the `/two-factor/*` rate limit and the `auth.mfa.challenge_failed` rows apply unchanged; failed-challenge rows now carry the user id from the challenge cookie (before a session exists they had no actor). Issuing a challenge writes `auth.mfa.challenge_issued`. A trusted-device cookie is not honoured on these paths.
- **No conflict with S8-1.** The S8-1 `before` hook refuses the HTTP verify endpoints only when a session exists. A pending challenge has none, so the verify endpoints work for it and the oracle for the current code of a signed-in session stays closed. Users with 2FA off, account linking (`requireLocalEmailVerified`, `trustedProviders`) and the S4-6 `id_token` drop are untouched.
- The session row exists for the milliseconds of the request, as in the plugin's password flow (`auth.session.created` and `auth.session.revoked` are written for it); it cannot be avoided because the callback treats a missing session as an error and could not then issue a challenge.
- Evidence: `packages/auth/test/integration/google-2fa.test.ts` (product auth suite, 3x in CI; Google faked at `fetch` with a throw-away signing key), unit tests, and the live Google round trip in `docs/reports/PHASE_1_DG22_GOOGLE_TOTP.md`.
- **Re-check on every Better Auth upgrade**, like S4-6 and S8-1: (a) whether the plugin now covers the callback itself (then remove the hook), (b) the list of session-creating paths (`grep createSession` in the package; the hook lists `/callback/`, `/sign-in/social`, `/verify-email`; anything new such as magic link, email OTP or passkey must be added or must not be enabled), (c) that the product suite's DG-22 tests still pass.

## P3 addition: Better Auth 1.7.14 and versioned keys (Owner-approved 2026-11-14, PR #75)

- **Upgrade 1.7.12 → 1.7.14** (released 2026-10-26, past the SEC-13 two-week age; Dependabot #71). Spike F: 36/36 on four fresh-volume runs (`spikes/spike-f-better-auth/results/spike-f-results.json`). Product auth suite green, including the S8-1, S8-2/DG-22 and S4-6 tests. Re-checks required by this ADR:
  - (a) The two-factor plugin still challenges only `/sign-in/email|username|phone-number`, so the DG-22 hook stays.
  - (b) The same 18 files call `createSession` in both versions.
  - (c) The `/two-factor/verify-totp` and `/verify-backup-code` endpoints are unchanged. The only new TOTP behaviour reads secrets imported as `base32:` from other providers, which is not used here.
  - The other changed runtime files in our paths are refactors with no change in behaviour.
- **Versioned keys** (`BETTER_AUTH_SECRETS`, Better Auth's `secrets` option), optional, with `BETTER_AUTH_SECRET` kept as the required legacy key:
  - New ciphertext is labelled `$ba$<version>$`; unlabelled ciphertext still decrypts with the legacy key.
  - A key can therefore be rotated without breaking enrolled factors.
  - Mandatory: `loadAuthConfig` validates the variable strictly (format, unique versions, ≥ 32 characters, no key in error messages) and always passes it explicitly. Better Auth would otherwise read the environment variable unvalidated.
  - Evidence: unit tests, product auth suite section 9 (a factor survives two rotations, and a retired version cannot read its factors).
  - Runbook: module 01.
  - Reason: P3 S0 finding S0-1. A factor enrolled under one key was unreadable under another, and the only way out was a manual reset.

## P3 addition: Better Auth 1.7.30 (DG-42; plan and pin change approved by the Owner 2026-12-24, "yes i approve")

- **Upgrade 1.7.14 → 1.7.30** (released 2026-12-07, past the SEC-13 two-week age; Dependabot #118, which this replaces). Only the Better Auth packages changed in the lockfile (`@better-auth/*` 1.7.30, `@better-auth/utils` 0.5.2, `better-call` 1.4.6).
- **Release notes 1.7.15–1.7.30** (read in full): no breaking change, no new column or table for the core models, the two-factor plugin or the Prisma adapter, so **no migration**. Fixes in paths we use: email verification and change-email links bound to the account they were issued to, wildcard `trustedOrigins` matching (1.7.16), revoked sessions and cookies on revoke (1.7.16, 1.7.22, 1.7.28), two-factor enrolment keeping the session creation time (1.7.29), backup codes reading fresh user state (1.7.28), POST requests without a body on Next.js (1.7.27). The phone-number fix (GHSA-q747-mqgr-4gh7, 1.7.16) removes the DG-43 audit exception.
- **Spike F:** 36/36 on four fresh-volume runs (`spikes/spike-f-better-auth/results/spike-f-results.json`). Product auth suite: unit 163/163, integration 213/213 (pin, CSRF origin check, TOTP lockout, captcha, DG-22, S4-6, S8-1).
- **Re-checks required by this ADR, read in the 1.7.30 package:**
  - (a) The two-factor plugin still challenges only `/sign-in/email|username|phone-number`, so the DG-22 hook stays.
  - (b) Session-creating paths in the features we enable: email sign-in, Google (`/callback/` and the ID-token form of `/sign-in/social`), the sign-in after `/verify-email`, and the two-factor steps; the hook covers the three that bypass the plugin. The other session-creating files are plugins we do not enable (admin, anonymous, device authorization, email OTP, magic link, phone number, SIWE, username). The earlier count of 18 files could not be compared like for like (the search used then is not recorded); the list is recorded here instead.
  - (c) `/two-factor/verify-totp` and `/verify-backup-code` still apply the lockout and the attempt counter only during sign-in (`isSignIn`), so the S8-1 hook stays; `encryptOAuthTokens` still stores `id_token` in plain text, so the S4-6 hook stays.
- **Production check (2026-12-24, after PR #130, `83053c3`; deploy check passed, health 200):** by the Owner. Sign-out (protected pages ask to sign in again), sign-in with the TOTP challenge, the session surviving reloads, the admin step-up (the menu shows at once), a wrong step-up code refused with a clear message, and the Security page (2FA on): all **passed**. Not run in production: a new account's sign-up and e-mail verification link (no second address at hand); the local E2E journey covers it on every run (real sign-up and verification link, 26/26), and so does the product auth suite.

## Consequences

Owning auth means owning its security. The security review checklist in the plan covers token hashing, enumeration resistance, and lockout. Every Better Auth upgrade re-runs Spike F's suite (or its product successor) before merge.
