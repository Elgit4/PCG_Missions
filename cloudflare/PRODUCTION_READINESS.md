# PCG Missions — Production readiness baseline

> **Verified production release — 5 December 2026:** guarded workflow [#47527896901](https://github.com/Elgit4/PCG_Missions/actions/runs/47527896901) completed successfully. It passed production roster preflight; schema-53 isolated six-role authenticated API/browser acceptance; Time Travel restore and scratch database deletion; production-data clone, migration and recovery rehearsal; forward-only production migrations; Worker and Pages deployment; and direct Worker/Pages health, authentication-boundary, Better Auth session and CORS checks. The release retained production staff identities and verified the production D1 schema at 53. The deployed Worker reported `environment=production`, `schema_version=53` and `auth_configuration=ready`. SMS, email and push remain disabled.

> **Operational limitation:** isolated six-role acceptance proves the tested authorization and workflow paths using synthetic accounts; it does not establish that the live church roster currently has an active, credential-ready person assigned to every role, nor does it replace a real staff sign-in walkthrough. Keep the live roster and first-login state under the Admin/Pastor's normal account-management process.

> **Historical checkpoint — 4 December 2026 (23:40 UTC):** the frontend-only Pages release and earlier backend acceptance attempts described below are retained as audit history. Their pending/in-progress wording has been superseded by the successful 5 December guarded release above.

> **Verified production checkpoint — 4 December 2026 (23:40 UTC):** Read-only Cloudflare D1 queries confirm production schema 53 / 53 migration records in the EU primary region. Production Worker `pcg-missions-api-production` is version 27 and receives traffic. The production Cron trigger `*/15 * * * *` is registered; preview D1 is also schema 53 / 53 and preview has no Cron trigger. The frontend-only Pages release for PR [#282](https://github.com/Elgit4/PCG_Missions/pull/282) completed successfully in [run 47446475808](https://github.com/Elgit4/PCG_Missions/actions/runs/47446475808): 227 tests across 33 files, type-check, lint, build and production HTML/JavaScript/API-proxy/Worker-health checks all passed.

> **Still not fully certified:** guarded backend workflow [run 47416321111](https://github.com/Elgit4/PCG_Missions/actions/runs/47416321111) passed owner/roster preflight, but its isolated schema-53 migration, authenticated six-role API/browser acceptance, Time Travel restore verification and scratch-database cleanup are still in progress. Cloudflare telemetry confirms 96 successful production scheduled invocations in the preceding 24 hours, with no recorded handler failures. All reported zero due tasks and zero notifications created because production currently has no follow-up tasks. Handler execution is verified; end-to-end notification creation and inbox visibility still require a synthetic due-task acceptance test in isolated preview. SMS, email and push remain disabled. Do not treat a successful frontend deploy or schema count as proof of full production readiness.

> **Historical checkpoint — 25 November 2026 (UTC):** The Cloudflare-only event-media path was merged and deployed to preview. Production D1 was then schema 45. The old 22 November snapshots below are retained for audit history only and must not be used as current production state.

**Current evidence date:** 4 December 2026 (UTC)  
**Status:** Frontend release verified; backend end-to-end acceptance and operational proof remain in progress.

## Live infrastructure verified

| Component | Verified production state |
|---|---|
| Application | https://pcg-missions.pages.dev |
| Cloudflare Pages project | `pcg-missions` |
| Pages production branch | `main` (automatic production deployments disabled) |
| Latest verified Pages deployment | Frontend-only production workflow [47446475808](https://github.com/Elgit4/PCG_Missions/actions/runs/47446475808) succeeded after PR #282; HTML, JavaScript bundles, same-origin API proxy and Worker health checks passed |
| Pages API origin | `https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev` |
| API Worker | `pcg-missions-api-production`; version 27 is the latest listed version and receives production traffic |
| Production D1 | `pcg-missions-production`; ID `2bbfb04f-9182-427d-b269-d050b8a9403f` |
| D1 jurisdiction / primary region | EU / EEUR |
| D1 schema | 53; 53 migration ledger entries (read-only verified 4 Dec 2026) |
| D1 tables | 90, as reported by Cloudflare |
| Application environment marker | `production` |

**Historical release evidence — 22 November 2026:** The initial Cloudflare production cutover workflow [45058057798](https://github.com/Elgit4/PCG_Missions/actions/runs/45058057798) completed successfully. Later frontend releases are tracked in the current checkpoint above.

## Historical release-control and preview update — 22 November 2026

- The Pages project now uses `main` as its production branch and has automatic production deployments disabled until the cutover is explicitly approved. Five queued production deployments from migration-branch commits were removed. The currently serving Pages deployment and production Worker were not redeployed.
- The Pages project environment contains only `PCG_MISSIONS_API_ORIGIN`; the browser uses Better Auth through same-origin Cloudflare API routes. Private event-flyer storage uses the EU Cloudflare KV namespace.
- Preview D1 is at schema 46 in the non-production environment, with six roles, 89 active capabilities and 140 role-capability grants. The preview Worker is deployed and passed the preview health and anonymous-boundary checks.
- The schema 46 preview release includes the canonical report and event capability repair. The positive D1 lifecycle regression covers report submit/review, event registration/check-in and event closeout submit/review.
- The isolated EU D1 Time Travel restore rehearsal passed: all 46 migrations were applied, a bookmark was captured, a post-bookmark probe was written, restore removed the probe while preserving schema 46 and the 46-row migration ledger, and the scratch database was deleted.
- Production D1 is schema 53 with 53 migration-ledger rows (read-only verified 4 December 2026). The guarded release workflow remains the only route for further production migration/deployment.

## Identity and authorization baseline

A read-only production D1 query on 4 December 2026 found six staff profiles: two active and four inactive. Five role-assignment rows remain current by end-date, but only two assignments are attached to active profiles: Admin/Pastor and Field Worker. No active session rows were present at query time. These are aggregate counts only; no staff names, email addresses, password hashes or session tokens were inspected or published.

The six-role catalogue is present, but the production roster does not currently demonstrate active operational use of all six roles. Capability catalogue entries are not equivalent to granted permissions. The Worker remains authoritative for role, branch, team, assignment and sensitive-record scope. The guarded acceptance run must prove all six role boundaries with synthetic accounts before the backend release can be certified.

The browser uses same-origin Pages API routes and HttpOnly session cookies. Better Auth, staff identity, authorization and application data are served by the Cloudflare Worker and D1. Anonymous `/api/v1/me` requests are expected to return HTTP 401; the public session endpoint returns HTTP 200 with an empty session when signed out.

These aggregate counts do not replace authenticated acceptance by staff members using each role.

## Business data state

A read-only production query on 4 December 2026 found one contact, zero follow-up tasks and zero Events. No record contents were read. These counts describe the current operational dataset only; they do not prove the complete contact/follow-up/event workflows have passed authenticated acceptance. No synthetic visitor or pastoral data was inserted into production.

## Runtime boundaries

- Cloudflare Pages serves the PWA.
- Cloudflare Workers owns Better Auth, authorization and the application API.
- Cloudflare D1 is the application and identity database.
- Event-flyer storage uses the private EU Workers KV namespace `pcg-missions-event-media` through the `EVENT_MEDIA` binding. The Worker issues 15-minute HMAC-signed URLs; no Supabase runtime credentials are required.
- The application runtime is Cloudflare-only: Pages, Workers, D1 and private Workers KV. SMS remains disabled.
- SMS/Arkesel dispatch remains disabled and must not be enabled by routine deployment.
- Public self-registration, public prayer intake, Transport, offline staff access and unapproved publishing/delivery workflows remain disabled.

## Release-readiness assessment

### Verified

- Production Pages deployment and API routing are live.
- Production Worker is deployed and attached to the production D1 database; the 15-minute scheduled handler had 96 successful invocations in the preceding 24 hours with no observed handler failures. No due tasks existed, so notification creation/delivery remains untested.
- D1 environment marker, migration ledger, EU jurisdiction and primary region are verified.
- Better Auth production configuration and secret bindings are present on the Worker; the private event-storage key is present as a Worker secret.
- The initial cutover workflow passed production health, anonymous-auth boundary, session endpoint and CORS checks.
- The latest frontend checks and production deployment completed successfully.
- Worker telemetry showed no failed Worker executions during the 30-minute runtime-error query at the time of this audit.

### Still required before declaring the whole product fully production-ready

1. **Staff account reconciliation:** the live audit found only one active staff profile with an effective role assignment (Admin/Pastor). A separate active profile has no active role assignment and has an expired forced-password-change window; the existing Team Leader assignment belongs to an inactive profile. Have the intended staff member request a password reset from the sign-in screen, approve it through the Admin/Pastor Access requests workspace, deliver the one-time credential privately, and confirm the forced password change. Then assign or reinstate only the role that the church has authorized. Do not reactivate the inactive Team Leader profile merely to clear this checklist.
2. **Authenticated acceptance:** complete a real login, password-change and sign-out walkthrough using intended staff accounts, then verify live Contacts, Follow-up and Staff operations. Run acceptance for all six roles using dedicated test accounts and synthetic fixtures in preview; do not create fake records in production.
3. **Email delivery:** invitation delivery and password-reset notifications do not yet have a verified production email sender. The safe fallback is an authorized manual one-time credential handoff. Never tell staff an email was sent unless the provider confirms delivery.
4. **Recovery operations:** run an administrator reset and forced password-change acceptance with an authorized account; verify session revocation and audit history.
5. **Backup/restore:** the isolated EU schema 46 D1 Time Travel restore rehearsal passed and the production database has a current bookmark. A production-data restore has not been rehearsed. Establish an independently retained backup and test the recovery procedure against a safe production clone before relying on the system for irreplaceable ministry records.
6. **Privacy and governance:** approve the church's privacy notice, data-controller contact, lawful purposes, retention/deletion schedule, pastoral-record access policy and incident-response contact before importing real visitor or sensitive pastoral information.
7. **Security review:** complete authenticated negative tests across all six roles, branch isolation, team/assignee scope, sensitive prayer/care access, session expiry and rate limiting. Review MFA requirements and require stronger authentication for high-risk administrative access where supported.
8. **Monitoring:** keep production Pages/Worker health, authentication-boundary checks and release alerts active. Monitor application HTTP errors separately from Worker runtime exceptions. The scheduled handler is executing successfully; add an isolated synthetic due-task test to prove notification creation, deduplication and recipient inbox visibility.
9. **External service retirement:** verify that no production runtime, workflow or Pages configuration depends on Supabase. Historical migration scripts and archived documentation are not runtime dependencies.

A green deployment, healthy endpoint or populated capability catalogue alone is not sufficient to close these gates.

## Historical production API observations — 22 November 2026

The earlier telemetry snapshot recorded two HTTP 409 staff-account deactivation conflicts, two HTTP 400 Follow-up list responses before the branch-context correction, and one expected HTTP 401 unauthenticated staff-context response. These observations are retained for traceability and are not a current telemetry report. Re-run the current API/Worker telemetry review before treating any of those counts as present-day behaviour.

## Go-live rule

Keep SMS, email and push disabled. Automatic Pages Git integration remains disabled; reviewed frontend-only changes may ship only through the dedicated frontend workflow with its complete checks and post-deploy verification. Worker releases, D1 migrations, production-data clone/restore and any production secret or credential changes must use the guarded production workflow and explicit owner authorization. Do not run destructive D1 restores, delete audit records or remove storage secrets as routine maintenance. Production D1 is schema 53 with 53 migration-ledger rows (read-only verified 4 December 2026). See [OPERATIONS_RUNBOOK.md](./OPERATIONS_RUNBOOK.md).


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
