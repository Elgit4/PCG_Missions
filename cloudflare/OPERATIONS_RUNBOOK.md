# PCG Missions — Production operations runbook

> **Current release evidence — 11 December 2026:** guarded production workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, Worker/Pages release checks and cleanup gates. PR [#371](https://github.com/Elgit4/PCG_Missions/pull/371) subsequently retired the independent frontend-only production deployment workflow; its post-merge Worker typecheck and D1 foundation checks passed.

> **Operational limits:** live production still needs authorized team setup, real staff sign-in and visitor follow-up acceptance, fresh production Cron registration/execution verification (synthetic due-reminder creation/inbox acceptance already passed), privacy governance and physical-device testing. SMS and email delivery remain disabled. Web Push is opt-in per authenticated staff device and only sends recipient-scoped generic alerts to saved subscriptions. GitHub branch protection on `main` remains an owner action. Availability-monitor schedule delivery remains unreliable; track [issue #274](https://github.com/Elgit4/PCG_Missions/issues/274).

> **Historical evidence:** the 4 December checkpoint and older run references below are preserved for traceability. They must not be treated as current release status. Re-query mutable Cloudflare inventory (Worker version, deployments, bindings and Cron registration) read-only before using those historical values operationally.

**Applies to:** Cloudflare production  
**Current release evidence:** 11 December 2026 (UTC); mutable infrastructure inventory last independently documented 4 December 2026.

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

Cloudflare Pages is Git-integrated. The configured production branch is `main`; automatic production deployments remain **disabled**. The independent frontend-only production workflow has been retired. Production Pages deployments must occur only through the guarded production release workflow after the Worker/D1 gates pass. Do not re-enable automatic production deployments or deploy Pages separately to bypass a failed gate. Root directory is `web`; build command is `npm run build`; output directory is `dist`; Node.js is 22. Production `PCG_MISSIONS_API_ORIGIN` must remain exactly:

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

**Historical rehearsal description:** the earlier one-time restore workflow [46618512659](https://github.com/Elgit4/PCG_Missions/actions/runs/46618512659) used a schema-52 chain and is not the current release gate. The latest guarded production workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, authenticated six-role API/browser acceptance, restore rehearsal and cleanup gates.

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
- The 22 November profile-level finding below is historical and must not be used as the current roster state. The 11 December aggregate snapshot showed two active staff profiles; reconcile their current role and first-login state through the authorized Admin/Pastor workspace before operational use.
- **Historical recovery guidance for the 22 November finding:** the affected profile was to use **Forgot password?** on the sign-in screen. An Admin/Pastor reviews and approves the resulting request in **Access requests**, then privately hands over the one-time temporary credential shown by the application. The staff member must complete the forced password change before being assigned an operational role. Do not assume this describes the current 11 December roster.
- The 4 December snapshot recorded a Team Leader assignment on an inactive profile. Treat that as historical until a fresh authorized roster review confirms current status; never reactivate a profile solely to clear an audit checklist.
- Password-reset requests must be reviewed by an authorized administrator.
- Use an approved email provider only after delivery tests and sender/domain verification pass. Until then, use the application's guarded one-time manual handoff and deliver credentials privately.
- Verify the staff member completes the forced password change. Confirm that old sessions are revoked when the reset flow requires it.
- Never ask staff to send their password or session cookie to support.

## 9. Privacy and operational safeguards

- Use synthetic people and contact details in preview/testing.
- Do not load real visitor, prayer or care records before the church's privacy notice, lawful purposes, retention/deletion rules, data-controller contact and pastoral-access policy are approved.
- Prayer and care narratives are sensitive records. Do not use broad exports or screenshots for debugging; use request IDs and safe metadata.
- Keep SMS/Arkesel disabled. Scheduled processing may create staff-only in-app due reminders only; no scheduled due-reminder path may dispatch SMS, email or Web Push. Web Push from live notification producers remains opt-in and recipient-scoped.
- The retired PII-bound `pcg-test-account-reset.yml` workflow and its two hardcoded SQL scripts are removed. Production uses only the non-destructive owner-audited reconciliation: it deactivates eligible orphan profiles and revokes the specifically audited stale role while preserving profile/user identity, credentials and ministry history. Those email addresses remain reserved; any later identity anonymization or email release requires a separate explicit owner decision and review.
- The production Worker Cron inventory and telemetry statement in this paragraph is a **4 December historical observation**, not a fresh 11 December infrastructure check. The source `scheduled()` handler is intended to create generic, staff-only due-follow-up in-app reminders. The 11 December guarded release passed its release/restore gates, but the live dataset had zero active follow-up tasks; that does not prove notification creation, deduplication or inbox visibility for a due task. Re-run an isolated synthetic due-task acceptance covering recipient scope, duplicate invocation, reschedule, reassignment and revoked/inactive staff before signing off reminders. Do not change the production Cron binding as part of this documentation work. No scheduled path may dispatch SMS, email or push.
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

- [x] Guarded production release [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed schema-59 migration, six-role authenticated API/browser acceptance, restore rehearsal and cleanup gates.
- [x] Post-merge repository checks for PR #371 passed Worker typecheck/Better Auth tests/Wrangler validation and D1 schema/security invariants.
- [x] Independent frontend-only production workflow retired; automatic Pages production deployments remain disabled.
- [ ] Repository owner configures required pull requests/checks and prohibits force-pushes on `main`.
- [ ] Confirm current Cloudflare mutable inventory read-only before operational sign-off (deployed Worker version, Pages deployment, Cron registration and bindings); do not change production configuration during this check.
- [ ] Reconcile the live authorized staff roster, effective role assignments and active teams; confirm first-login/password-reset state privately.
- [ ] Complete a real staff sign-in, password-change, sign-out and visitor-to-assignment-to-follow-up walkthrough.
- [x] Isolated synthetic due-task acceptance passed in guarded run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054): reminder creation, duplicate replay, reschedule, reassignment, team recipients, inactive/revoked staff suppression and recipient-specific inbox visibility.
- [ ] Re-query the deployed production Worker's Cron registration and scheduled execution read-only; the last separately documented Cloudflare Cron inventory is from 4 December 2026.
- [ ] Resolve the GitHub availability-monitor cadence issue [#274](https://github.com/Elgit4/PCG_Missions/issues/274) only after reliable scheduled-run evidence is observed; current schedule delivery remains unreliable.
- [ ] Verify email sender/provider only if email delivery is explicitly approved; otherwise keep email delivery disabled and use the audited manual credential handoff.
- [ ] Privacy notice, lawful purposes, retention/deletion, data-controller contact and pastoral-access policy approved before real ministry data is entered.
- [ ] Physical Android/iOS acceptance covers login, responsive navigation, notifications, PWA install/update, call/SMS handoff and accessibility.
- [ ] Event media acceptance proves Worker-mediated flyer upload, HMAC-signed readback, expiry rejection, replacement and object deletion against the private EU KV namespace.
- [x] Announcement drafts remain private; scheduled public announcement publishing is not part of this release and must not be implied by the follow-up reminder Cron.
- [x] SMS and email automation remain disabled. Web Push is an explicit opt-in for authenticated staff devices, not an automated campaign channel.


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
