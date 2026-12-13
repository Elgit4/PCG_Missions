# PCG Missions — Production readiness baseline

> **Current verified technical release — 11 December 2026:** guarded production workflow [#48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, production Worker/Pages release checks and cleanup gates. Repository governance follow-up PR [#371](https://github.com/Elgit4/PCG_Missions/pull/371) was subsequently merged at `498e22f0e692d7fb82c1e8d4158394937730c03e`; its post-merge Worker typecheck and D1 foundation checks passed. PR #371 did not change Cloudflare infrastructure or production data.

> **Operational sign-off remains pending:** the 11 December read-only production snapshot showed two active staff profiles, one active branch, zero active teams, one contact, zero explicit contact assignments, zero active follow-up tasks and zero follow-up reports. Synthetic six-role acceptance is not proof of a real staff-led visitor journey. Live roster/team setup, real staff walkthroughs, fresh production Cron registration/execution verification, privacy governance and physical-device acceptance remain outstanding.

> **Release governance:** the independent frontend-only production workflow has been retired. Keep automatic Pages production deployments disabled and use only the guarded release path. GitHub branch protection for `main` still requires repository-owner configuration. Availability-monitor schedule reliability remains unresolved in [issue #274](https://github.com/Elgit4/PCG_Missions/issues/274).

> **Historical record:** checkpoints dated 4 December and earlier below are retained for traceability. They are not current production status where they conflict with the 11 December evidence or this summary.

**Current evidence date:** 11 December 2026 (UTC)  
**Status:** Technical release verified; operational sign-off pending.

## Live infrastructure verified

| Component | Verified production state |
|---|---|
| Application | https://pcg-missions.pages.dev |
| Cloudflare Pages project | `pcg-missions` |
| Pages production branch | `main` (automatic production deployments disabled) |
| Latest verified Pages release evidence | Guarded production workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the Worker/Pages release checks; this record does not independently state a Pages deployment ID |
| Pages API origin | `https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev` |
| API Worker | `pcg-missions-api-production`; Worker release checks passed in guarded workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054). Exact post-release version was not independently re-queried for this document update |
| Production D1 | `pcg-missions-production`; ID `2bbfb04f-9182-427d-b269-d050b8a9403f` |
| D1 jurisdiction / primary region | EU / EEUR |
| D1 schema | Schema 59; guarded release workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed schema-59 migration and release gates |
| D1 tables | 90, as reported by Cloudflare |
| Application environment marker | `production` |

**Historical infrastructure inventory — last independently queried 4 December 2026:** The resource IDs, Worker version and region details in this table are retained as operational references; re-query Cloudflare read-only before relying on mutable version or deployment details.

**Historical release evidence — 22 November 2026:** The initial Cloudflare production cutover workflow [45058057798](https://github.com/Elgit4/PCG_Missions/actions/runs/45058057798) completed successfully. Later frontend releases are tracked in the current checkpoint above.

## Historical release-control and preview update — 22 November 2026

- The Pages project now uses `main` as its production branch and has automatic production deployments disabled until the cutover is explicitly approved. Five queued production deployments from migration-branch commits were removed. The currently serving Pages deployment and production Worker were not redeployed.
- The Pages project environment contains only `PCG_MISSIONS_API_ORIGIN`; the browser uses Better Auth through same-origin Cloudflare API routes. Private event-flyer storage uses the EU Cloudflare KV namespace.
- Preview D1 is at schema 46 in the non-production environment, with six roles, 89 active capabilities and 140 role-capability grants. The preview Worker is deployed and passed the preview health and anonymous-boundary checks.
- The schema 46 preview release includes the canonical report and event capability repair. The positive D1 lifecycle regression covers report submit/review, event registration/check-in and event closeout submit/review.
- The isolated EU D1 Time Travel restore rehearsal passed: all 46 migrations were applied, a bookmark was captured, a post-bookmark probe was written, restore removed the probe while preserving schema 46 and the 46-row migration ledger, and the scratch database was deleted.
- Production D1 is schema 53 with 53 migration-ledger rows (read-only verified 4 December 2026). The guarded release workflow remains the only route for further production migration/deployment.

## Historical identity and authorization snapshot — 4 December 2026

A read-only production D1 query on 4 December 2026 found six staff profiles: two active and four inactive. Five role-assignment rows remained current by end-date, but only two assignments were attached to active profiles: Admin/Pastor and Field Worker. No active session rows were present at query time. These are historical aggregate counts only; do not use them as the current roster. No staff names, email addresses, password hashes or session tokens were inspected or published.

The 11 December release passed synthetic six-role authenticated acceptance. The live 11 December snapshot still showed only two active staff profiles and zero active teams, so real roster reconciliation and real staff walkthroughs remain necessary. Capability catalogue entries are not equivalent to granted permissions. The Worker remains authoritative for role, branch, team, assignment and sensitive-record scope.

The browser uses same-origin Pages API routes and HttpOnly session cookies. Better Auth, staff identity, authorization and application data are served by the Cloudflare Worker and D1. Anonymous `/api/v1/me` requests are expected to return HTTP 401; the public session endpoint returns HTTP 200 with an empty session when signed out.

These aggregate counts do not replace authenticated acceptance by staff members using each role.

## Historical business-data snapshot — 4 December 2026

A read-only production query on 4 December 2026 found one contact, zero follow-up tasks and zero Events. No record contents were read. These are historical aggregate counts, not the current dataset. The 11 December snapshot separately recorded one contact, zero explicit contact assignments, zero active follow-up tasks and zero follow-up reports. These counts do not prove that the church has completed a real visitor/follow-up journey. No synthetic visitor or pastoral data was inserted into production.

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
5. **Backup/restore:** guarded run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) exported production D1 into ephemeral runner storage, imported it into an isolated EU clone, compared manifests/referential integrity, applied the forward migration chain, rehearsed the owner-directed deletion and Time Travel restore, then deleted the clone and purged the export. This is a successful production-data clone/recovery rehearsal, not proof of an independently retained backup or a production restore. Establish an independently retained backup and keep the destructive production restore procedure under incident-owner approval.
6. **Privacy and governance:** approve the church's privacy notice, data-controller contact, lawful purposes, retention/deletion schedule, pastoral-record access policy and incident-response contact before importing real visitor or sensitive pastoral information.
7. **Security review:** complete authenticated negative tests across all six roles, branch isolation, team/assignee scope, sensitive prayer/care access, session expiry and rate limiting. Review MFA requirements and require stronger authentication for high-risk administrative access where supported.
8. **Monitoring:** keep production Pages/Worker health, authentication-boundary checks and release alerts active. Monitor application HTTP errors separately from Worker runtime exceptions. The guarded authenticated acceptance run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed isolated synthetic due-task reminder creation, replay/idempotency, reschedule, reassignment, inactive/revoked staff suppression and recipient inbox checks. Still re-query the deployed Worker's Cron registration and scheduled execution read-only; the latest separately recorded Cloudflare Cron inventory is dated 4 December. GitHub's separate availability-monitor schedule remains unreliable in issue #274.
9. **External service retirement:** verify that no production runtime, workflow or Pages configuration depends on Supabase. Historical migration scripts and archived documentation are not runtime dependencies.

A green deployment, healthy endpoint or populated capability catalogue alone is not sufficient to close these gates.

## Historical production API observations — 22 November 2026

The earlier telemetry snapshot recorded two HTTP 409 staff-account deactivation conflicts, two HTTP 400 Follow-up list responses before the branch-context correction, and one expected HTTP 401 unauthenticated staff-context response. These observations are retained for traceability and are not a current telemetry report. Re-run the current API/Worker telemetry review before treating any of those counts as present-day behaviour.

## Go-live rule

Keep live SMS and email delivery disabled. Web Push is an explicit, per-device opt-in for authenticated active staff; it is not a campaign or scheduled delivery channel. Automatic Pages production deployments remain disabled; the separate frontend-only production workflow has been retired. All production Worker, D1 and Pages releases must use the guarded production workflow with its protected environment and explicit owner authorization. Do not run destructive D1 restores, delete audit records or remove storage secrets as routine maintenance. The latest guarded release passed the schema-59 migration and authenticated acceptance gates; this does not close the live operational sign-off items above. See [OPERATIONS_RUNBOOK.md](./OPERATIONS_RUNBOOK.md).


## Current production-readiness addendum — 11 December 2026

This addendum supersedes older release-status statements above where they conflict with the latest verified release evidence.

- Guarded production release run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, production Worker/Pages release checks and cleanup gates.
- The production application remains Cloudflare Pages + Workers + D1 + private EU Workers KV. No Supabase or Vercel runtime dependency is supported.
- The live production roster and business dataset are not evidence of an operating ministry workflow: the 11 December read-only snapshot showed two active staff profiles, one active branch, zero active teams, one contact, zero explicit contact assignments, zero follow-up tasks and zero follow-up reports. Configure the real authorized roster and teams through the staff workspace; do not seed fake visitor or pastoral data into production.
- Automated six-role acceptance uses isolated synthetic accounts and does not replace real staff sign-in, device-based call/SMS handoff checks, a real follow-up walkthrough, or physical-device mobile acceptance.
- Live SMS and email delivery remain disabled. Web Push is available only for staff who explicitly opt in on a device, and the server verifies the subscription belongs to the current staff profile. Native device call/SMS handoff is not a server delivery receipt.
- The separate frontend-only production workflow has been retired. Production Pages deployment must remain part of the guarded release process; ordinary frontend changes must not independently deploy to production.
- GitHub branch protection could not be applied through the available repository connection. An owner must configure required pull requests/checks and prohibit force-pushes on main before final operational sign-off.
- Cloudflare infrastructure and production data were not changed by this repository-only remediation.

**Current decision:** technically deployed; operational sign-off remains pending until the live ministry roster/team setup, real staff acceptance, end-to-end follow-up, reminder verification, privacy governance and physical-device checks are completed.
