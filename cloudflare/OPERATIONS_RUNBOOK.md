# PCG Missions — Production operations runbook

> **Verified production checkpoint — 4 December 2026 (23:40 UTC):** Production D1 is schema 53 / 53 migration records (read-only query, EU primary region). Production Worker `pcg-missions-api-production` is version 27 and receives traffic. Cloudflare reports the production Cron trigger `*/15 * * * *`; preview has no registered Cron trigger. The Pages frontend release for PR #282 passed [run 47446475808](https://github.com/Elgit4/PCG_Missions/actions/runs/47446475808), including 227 tests across 33 files and production HTML/JS/API-proxy/Worker-health checks.
>
> **Outstanding release evidence:** guarded backend workflow [run 47416321111](https://github.com/Elgit4/PCG_Missions/actions/runs/47416321111) passed owner/roster preflight; isolated schema-53 migration, authenticated six-role API/browser acceptance, Time Travel restore verification and scratch-database cleanup remain in progress. Cloudflare telemetry query on 4 December found 96 successful production scheduled invocations in the preceding 24 hours, with no recorded handler failures. All 96 reported zero due tasks and zero notifications created, consistent with the current empty follow-up-task table. Execution is verified; notification creation, idempotency and inbox visibility still need an isolated synthetic due-task test. SMS, email and push remain disabled. Automatic Pages Git integration remains disabled. Production-data clone/restore and all production mutations remain subject to the guarded workflow and explicit owner authorization.

**Applies to:** Cloudflare production  
**Last verified:** 4 December 2026 (23:40 UTC), read-only D1, Worker version and Cron inventory plus GitHub Actions release evidence.

## 1. Production endpoints and resources

- Public PWA: `https://pcg-missions.pages.dev`
- Worker: `https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev`
- Production D1 name: `pcg-missions-production`
- Production D1 ID: `2bbfb04f-9182-427d-b269-d050b8a9403f`
- Cloudflare account ID: `1697f36d4227453d2e25cfb49b347e5f`
- Pages project: `pcg-missions`
- Pages production branch: `main`
- Automatic Pages production deployments: disabled until the explicit production cutover is approved

Never put API tokens, database credentials, user passwords, Better Auth secrets, storage keys or private visitor/pastoral data in Git, issues, workflow output or chat.

## 2. Current system architecture

Pages serves the web application. The Pages Function route `web/functions/api/[[path]].ts` forwards same-origin `/api/*` calls to the production Worker and preserves HttpOnly `Set-Cookie` headers. The Worker verifies the trusted origin, resolves Better Auth sessions, checks staff status, validates the active branch and enforces capabilities in server-side data handlers. D1 stores application data and Better Auth identity/session records.

Event media is stored in the private EU Workers KV namespace `pcg-missions-event-media`, bound to the Worker as `EVENT_MEDIA`. The Worker writes binary image values with MIME metadata and serves them only through 15-minute HMAC-signed URLs. KV is eventually consistent, has a 25 MiB per-value ceiling and a 1 GB free storage allowance; the current flyer upload limit is 5 MiB. Do not enable public access or expose the namespace directly. Monitor usage and keep the signed-read, replacement and deletion acceptance tests in the release gate. The Cloudflare application runtime does not require Supabase credentials or services.

## 3. Daily read-only health checks

Run these checks before diagnosing a user-reported outage:

```bash
curl -fsS https://pcg-missions.pages.dev/
curl -fsS https://pcg-missions.pages.dev/api/v1/health
curl -fsS https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev/health
curl -i https://pcg-missions.pages.dev/api/auth/get-session
curl -i https://pcg-missions.pages.dev/api/v1/me
```

Expected when signed out:
- Pages responds HTTP 200.
- API health responds HTTP 200 with `ok: true`, `environment: "production"` and the current schema version.
- Better Auth `get-session` responds HTTP 200 with an empty session.
- Staff context `/api/v1/me` responds HTTP 401 with `UNAUTHENTICATED`.

A 401 from the unauthenticated staff-context check is expected. It is not evidence of an outage.

## 4. Guarded production release workflow

Production releases must use `.github/workflows/cloudflare-production-worker-deploy.yml` (workflow name: **Cloudflare Production Worker Deploy**). The older `cloudflare-production-release.yml` and `cloudflare-production-release-trigger.yml` files are retired audit artifacts and intentionally fail if invoked; do not use them.

The active workflow has two authorized entry paths: (a) manual `workflow_dispatch` from `migration/cloudflare-auth-consolidation` or `main`, with the exact `DEPLOY-PRODUCTION` confirmation; or (b) a push to `main` that changes only `.github/production/DEPLOY-PRODUCTION` and whose contents are exactly `DEPLOY-PRODUCTION`. Do not create that marker commit until every prerequisite is green and the owner explicitly authorizes the production release. A marker push starts the full guarded pipeline; it is not a harmless preview trigger.

The pipeline orders its gates as follows:
1. Read-only production roster preflight (six-role catalogue, credential-ready active Admin/Pastor owner, active staff credentials, and narrowly owner-authorized cleanup candidates).
2. Full isolated D1 restore and six-role authenticated acceptance rehearsal.
3. Full production-data export into an ephemeral runner and import into an isolated EU D1 clone, manifest/foreign-key comparison, Time Travel restore probe, and cleanup.
4. Current-source CI/preview acceptance and production-target/environment checks.
5. Production D1 bookmark, forward-only migrations, schema/ledger verification and controlled write-budget probe.
6. Production Worker deployment, explicit Pages build/deploy, and direct plus same-origin health/session/CORS smoke tests.

The workflow is deliberately serial and protected by the GitHub `production` environment. Keep required reviewers and branch restrictions enabled. Do not bypass a failed job, manually apply migrations, or deploy Worker/Pages separately to get around a failed gate. The Pages Git integration's automatic production deployment remains disabled; the guarded workflow performs the explicit Pages deployment after all gates pass.

The workflow does not import credentials from Supabase. The one-time staff credential bridge was part of the earlier migration. Do not add `SUPABASE_SOURCE_DB_URL` back to routine Worker deployment requirements.

## 5. Pages deployment

Cloudflare Pages is Git-integrated. The configured production branch is `main`; automatic production deployments are currently **disabled**. The migration branch is a preview branch. The current canonical production Pages deployment remains unchanged. Do not re-enable automatic production deployments or create a production Pages deployment until the production cutover has explicit approval and the Worker/D1 release gates have passed. Root directory is `web`; build command is `npm run build`; output directory is `dist`; Node.js is 22. Production `PCG_MISSIONS_API_ORIGIN` must remain exactly:

`https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev`

For the current release candidate, the guarded preview workflow builds and tests the frontend, then deploys both `dist` and the Pages `functions/` gateway from the `web` project root to the non-production branch `migration-cloudflare-auth-co`. It smoke-tests the same-origin `/api/v1/health` route and the anonymous `/api/v1/me` boundary. Verify that the Pages deployment commit matches the preview Worker commit before declaring a preview release complete. Frontend-only changes must not require a Worker deployment.

## 6. Database migration rules

- D1 migrations are forward-only and live under `cloudflare/migrations/`.
- Never edit or reorder a migration already applied in production.
- Test the complete ordered migration chain against isolated SQLite and preview D1 before production.
- Keep schema changes backwards-compatible with the Worker version currently receiving traffic.
- The production Worker release workflow records the current Time Travel bookmark before applying migrations. Wrangler documents that `d1 migrations apply` captures a backup after applying; do not assume this removes the need for an independent recovery plan.
- Verify `app_meta.environment = 'production'`, schema version and migration ledger after every migration.
- Never perform Time Travel restore against production as a routine deployment action. Restore is destructive and requires an incident owner, a verified target bookmark, a written impact decision and an independently captured current-state bookmark.

### 6.1 D1 restore and authenticated acceptance rehearsal

The `One-time Cloudflare D1 Restore and Expanded Authenticated Acceptance` workflow creates a temporary EU D1 database, applies the full ordered schema-52 migration chain, verifies its write budget, captures a pre-acceptance Time Travel bookmark, runs the authenticated API and browser acceptance suite against synthetic fixtures, restores to the bookmark, verifies synthetic writes are gone and the schema/migration ledger are intact, then deletes the temporary database. The current run is [46618512659](https://github.com/Elgit4/PCG_Missions/actions/runs/46618512659); its authenticated acceptance, restore and cleanup steps must all complete successfully before the release gate is closed.

The rehearsal uses remote temporary D1 with Wrangler's local KV emulator bound to `EVENT_MEDIA`; synthetic flyer objects do not enter the shared private event-media namespace. This test is not a production-data clone/restore rehearsal. Production-data exports contain staff identity data, are written only to ephemeral runner storage and require explicit owner approval plus the protected production environment before execution. Never restore production as a routine operation.

## 7. Secret management

Production Worker secrets are set in Cloudflare Workers & Pages → `pcg-missions-api-production` → Settings → Variables and Secrets. Secret values must never be displayed, copied to logs or committed.

Required production secrets:
- `BETTER_AUTH_SECRET` — Better Auth secret and HMAC signing key for short-lived private event-media URLs.

Required non-secret Worker configuration values include:
- `APP_ENV=production`
- `APP_ALLOWED_ORIGINS=https://pcg-missions.pages.dev`
- `BETTER_AUTH_URL=https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev`
- `BETTER_AUTH_TRUSTED_ORIGINS=https://pcg-missions.pages.dev,https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev`
- `EVENT_MEDIA` — private Workers KV namespace binding configured in Wrangler; not a secret.

Do not create a secret in Pages. Never expose a secret through any `VITE_*` variable. Do not delete or rotate an authentication/storage secret without a coordinated migration and verified rollback plan.

## 8. User access and recovery

- Staff accounts are provisioned by authorized administrators; public self-sign-up remains disabled.
- Staff must change temporary passwords during first use.
- The 22 November 2026 production audit found one active profile with no effective role assignment and an expired first-login setup window. Do not extend the expired password window while retaining the old temporary password.
- For that profile, the staff member should use **Forgot password?** on the sign-in screen. An Admin/Pastor reviews and approves the resulting request in **Access requests**, then privately hands over the one-time temporary credential shown by the application. The staff member must complete the forced password change before being assigned an operational role.
- The Team Leader role assignment currently belongs to an inactive profile. Keep that profile inactive unless the church explicitly authorizes reactivation; its assignment does not give the inactive account access.
- Password-reset requests must be reviewed by an authorized administrator.
- Use an approved email provider only after delivery tests and sender/domain verification pass. Until then, use the application's guarded one-time manual handoff and deliver credentials privately.
- Verify the staff member completes the forced password change. Confirm that old sessions are revoked when the reset flow requires it.
- Never ask staff to send their password or session cookie to support.

## 9. Privacy and operational safeguards

- Use synthetic people and contact details in preview/testing.
- Do not load real visitor, prayer or care records before the church's privacy notice, lawful purposes, retention/deletion rules, data-controller contact and pastoral-access policy are approved.
- Prayer and care narratives are sensitive records. Do not use broad exports or screenshots for debugging; use request IDs and safe metadata.
- Keep SMS/Arkesel disabled. Scheduled processing may create staff-only in-app due reminders only; no scheduled path may dispatch SMS, email or push.
- The retired PII-bound `pcg-test-account-reset.yml` workflow and its two hardcoded SQL scripts are removed. Production uses only the non-destructive owner-audited reconciliation: it deactivates eligible orphan profiles and revokes the specifically audited stale role while preserving profile/user identity, credentials and ministry history. Those email addresses remain reserved; any later identity anonymization or email release requires a separate explicit owner decision and review.
- The production Worker has a registered `*/15 * * * *` Cron trigger (verified from Cloudflare on 4 December); preview has no Cron trigger. The source `scheduled()` handler is intended to create generic, staff-only due-follow-up in-app reminders. Telemetry now confirms successful handler execution every 15 minutes with no observed scheduled failures. The current production data has no follow-up tasks, so no reminder notifications were expected or created. Verify notification creation, idempotency and inbox visibility with synthetic due tasks in isolated preview before claiming end-to-end reminder delivery. No scheduled path may dispatch SMS, email or push.
- Keep Transport, public self-registration and offline staff data disabled until their separate security and operational acceptance gates pass.

## 10. Incident response

1. Record the time, affected user action, browser, request ID and exact error code. Never collect a password, session cookie or private narrative.
2. Check Pages deployment status, direct Worker `/health`, same-origin `/api/v1/health`, and Worker error telemetry.
3. Distinguish expected authorization responses (401/403/409) from gateway failures (502), unavailable dependencies (503) and input validation (400).
4. Use request ID/Ray ID and route/method to correlate logs. Do not print cookie/header values or submitted contact/prayer content.
5. Avoid retrying a mutating action blindly. Check idempotency outcome first to prevent duplicate records.
6. For a suspected data incident, stop the affected workflow, preserve logs and audit records, and escalate to the church's designated data-controller/incident contact.
7. For a database restore, follow the destructive-restore approval requirements in section 6. Do not improvise a bookmark.

## 11. Release checklist

- [ ] Preview Worker, D1 migrations, route tests and frontend CI pass on the exact release commit.
- [ ] Authenticated tests cover login, forced password replacement, reset, session expiry and sign-out.
- [ ] Six-role authorization, branch isolation and sensitive-record negative tests pass.
- [ ] Production environment protection and required reviewers are enabled.
- [ ] Production D1 bookmark captured and retained.
- [ ] Production migration is forward-only and backwards-compatible.
- [ ] Required production Worker secret names are present (values never printed).
- [ ] Worker deployment and direct health/auth/CORS checks pass.
- [ ] Pages deployment is on the reviewed commit; same-origin health/session checks pass.
- [ ] Email sender tested or manual handoff procedure confirmed.
- [ ] Privacy and retention approval recorded before real ministry data is entered.
- [ ] Scheduled follow-up reminders pass the authenticated D1 tests for due selection, current assignee/branch scope, duplicate invocation, reschedule, reassignment and inactive/revoked staff exclusion. After production deployment, verify the 15-minute Cron Trigger is present and observe a successful scheduled invocation. Until then, reminders are not live.
- [ ] Event media acceptance proves Worker-mediated flyer upload, HMAC-signed readback, expiry rejection, replacement and object deletion against the private EU KV namespace.
- [ ] Announcement drafts remain private; scheduled public announcement publishing is not part of this release and must not be implied by the follow-up reminder Cron.
- [ ] SMS remains disabled.


## Current production-readiness addendum — 11 December 2026

This addendum supersedes older release-status statements above where they conflict with the latest verified release evidence.

- Guarded production release run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, production Worker/Pages release checks and cleanup gates.
- The production application remains Cloudflare Pages + Workers + D1 + private EU Workers KV. No Supabase or Vercel runtime dependency is supported.
- The live production roster and business dataset are not evidence of an operating ministry workflow: the 11 December read-only snapshot showed two active staff profiles, one active branch, zero active teams, one contact, zero explicit contact assignments, zero follow-up tasks and zero follow-up reports. Configure the real authorized roster and teams through the staff workspace; do not seed fake visitor or pastoral data into production.
- Automated six-role acceptance uses isolated synthetic accounts and does not replace real staff sign-in, device-based call/SMS handoff checks, a real follow-up walkthrough, or physical-device mobile acceptance.
- SMS, email and push delivery remain disabled. Native device call/SMS handoff is not a server delivery receipt.
- The separate frontend-only production workflow has been retired. Production Pages deployment must remain part of the guarded release process; ordinary frontend changes must not independently deploy to production.
- GitHub branch protection could not be applied through the available repository connection. An owner must configure required pull requests/checks and prohibit force-pushes on main before final operational sign-off.
- Cloudflare infrastructure and production data were not changed by this repository-only remediation.

**Current decision:** technically deployed; operational sign-off remains pending until the live ministry roster/team setup, real staff acceptance, end-to-end follow-up, reminder verification, privacy governance and physical-device checks are completed.
