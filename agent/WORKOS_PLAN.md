# WorkOS Auth — Operational Reference

Status: **fully implemented and live.** All auth flows (password, magic link, registration
with email verification, password reset) run through branded in-app pages
(`frontend/src/app/module-blueprint/components/user-auth/`) backed by
`app/api/auth-controller.ts`. The old OAuth redirect flow is gone. Admin access is
role-based via the JWT (`adminAuth` in `app/routes.ts`), sourced from WorkOS platform-org
membership. This file keeps only the operational knowledge that is not derivable from code.

## Environment mapping

WorkOS has two isolated environments (Staging / Production) with separate user databases.
The split is on the DB boundary, not the deployment boundary — `workosUserId` links written
by one environment are invalid in the other. The staging website's database is a **copy of
production** (restored from a dump, `deploy/README.md` "Seed from a dump"), so its users
carry Production ids and it must keep using the Production environment:

| Deployment | Database | WorkOS Environment |
|---|---|---|
| Local dev | Local dev DB | **Staging** (or `AUTH_MODE=local`, the devcontainer default) |
| Staging website | Own DB, a restored copy of production | **Production** |
| Production website | Prod DB | **Production** |

No hostname is registered with WorkOS: the app calls the User Management API directly
(password / magic-code login, emailed verification codes) and builds the password-reset link
from `SITE_URL`, so staging and any new hostname need nothing in the dashboard —
only the Production environment's three env values, plus that host's own `HOST` and
`SITE_URL` in `app.env` (the reset link is built from `SITE_URL`).

**Local dev defaults to `AUTH_MODE=local`** (`specs/local-auth-mode-plan.md`), not the Staging
mapping above: no checkout ships real WorkOS keys, and with several local databases the Staging
mapping would reproduce the cross-database link mismatch this table exists to avoid. Staging
keys are only for validating the WorkOS-specific flows (magic link, password reset, email
verification) themselves, in one designated checkout with `AUTH_MODE=workos` and real Staging
credentials in its `.env`.

## Admin roles

- One internal "Blueprint Platform" org exists in **each** WorkOS environment; its ID is in
  `WORKOS_PLATFORM_ORG_ID` (Staging org ID in local `.env`, Production org ID on servers).
- Granting/revoking admin = adding/removing the user in that org's Members tab in the WorkOS
  dashboard. No code change, no deploy.
- On login, `WorkOSService.getPlatformRole` checks membership; the role slug is embedded in
  the JWT (`generateJwt(role)`); role-bearing JWTs expire in 24 h vs 7 days.
- `adminAuth` middleware in `app/routes.ts` requires `role === 'admin'` — fails closed.

## Linking and migration

- Each WorkOS user carries `externalId` = local MongoDB `_id`; the local user stores
  `workosUserId`. Written back on login/registration.
- Legacy (DB-only) users: password login returns `{ error: 'legacy_account' }` so the
  frontend can steer them through migration; `POST /api/migration/migrate` and the
  find/create/migrate resolution in `auth-controller.ts` handle the actual linking.
- `npm run provision:workos` (`scripts/provision-workos-users.ts`) — idempotent bulk
  creation of WorkOS accounts for all legacy users; repairs stale links.
- `npm run migrate:workos` (`scripts/migrate-to-workos.ts`) — atomic per-user migration.
- `GET /api/migration/status` (admin-only) reports migrated/unmigrated counts.

## Errors WorkOS sends

Seen in production or read from the installed SDK (8.13.0); the WorkOS reference documents
almost none of them. `app/api/utils/workos-errors.ts` is where they are read.

- **Password refused** (Create User; assumed the same on reset): 400, `code:
  'password_strength_error'`, `errors[]` of `password_too_short` (`minimum_length`),
  `password_pwned` (`occurrences`), `password_too_weak` (`warning`, `suggestions`), any
  subset. Thrown as `BadRequestException` with `code` and `errors` on it. The API answers
  422 with every reason in one sentence.
- **Unverified email at password login**: `code: 'email_verification_required'` with a
  `pending_authentication_token` and `email_verification_id` (documented, status not).
  The body has `code` and no `errors`, so the SDK throws `GenericServerException` and the
  code is under `rawData`. Login answers 403 `{ error: 'email_verification_required',
  userId }` and the login page goes to `/auth/verify-email`, which can send a new code
  (`POST /api/auth/resend-verification`).
- **No status on the error, a 5xx or a 429** is not an answer about the person: login
  answers 503 `auth_unavailable` and logs it.
- WorkOS writes the email address into some messages ("One-time code for '<address>' has
  expired"), so log lines for expected refusals carry the exception name, status, code and
  request id only (`describeWorkosError`).
- These cannot be reproduced in the dev container (`AUTH_MODE=local` never calls WorkOS)
  and must not be reproduced on staging, which shares production's WorkOS environment:
  stub `WorkOSService` in tests.

## Next steps

- Monitor `GET /api/migration/status`; once all active users are migrated, retire the
  legacy path: `MigrationController` + `/api/migration/*` routes, the `legacy_account`
  login hint, and the `migrate:workos` / `provision:workos` scripts.
