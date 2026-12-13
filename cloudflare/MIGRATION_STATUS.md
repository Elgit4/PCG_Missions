# PCG Missions — Cloudflare migration status

> **Current verified release — 11 December 2026:** guarded production workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed schema-59 migration, six-role authenticated API/browser acceptance, restore rehearsal, Worker/Pages release checks and cleanup. PR [#371](https://github.com/Elgit4/PCG_Missions/pull/371) retired the independent frontend-only production deployment workflow; its post-merge Worker typecheck and D1 foundation checks passed. PR [#372](https://github.com/Elgit4/PCG_Missions/pull/372) reconciled readiness documentation.

> **Current operational gaps:** live staff/team setup and a real visitor follow-up walkthrough remain unproven. The authenticated acceptance harness already exercises synthetic due-reminder creation, replay/idempotency, rescheduling, reassignment, team recipients, inactive/revoked staff suppression and recipient inbox visibility. A fresh read-only check of the deployed production Worker's Cron registration and scheduled execution is still required; the last separately recorded Cloudflare Cron inventory is dated 4 December. GitHub availability-monitor scheduling remains unreliable in [issue #274](https://github.com/Elgit4/PCG_Missions/issues/274). SMS and email delivery remain disabled. Web Push is an explicit, recipient-scoped opt-in for authenticated staff devices.

> **Historical archive:** the older migration-branch, schema-45/47/49/53 and pre-cutover status statements below are retained for traceability. They are not the current production status. See [PRODUCTION_READINESS.md](./PRODUCTION_READINESS.md) and [OPERATIONS_RUNBOOK.md](./OPERATIONS_RUNBOOK.md) for current release and operational gates.

> **Historical scope and migration-lineage update — 29 November 2026:** Document 49 retired or simplified standalone Calendar, Announcements, Sermons, separate Welcome-message management, Service-Area administration, standalone Ministry Reports and Event Registration. Public Events, Daily Word, digital resources, internal notifications, minimum Teams/membership primitives and staff event attendance/check-in/closeout remain. Migrations 0050/0051 provide the Arkesel sandbox and signed callbacks; migration 0052 retires 19 removed-module capabilities while preserving catalogue rows and historical role grants.

> **Historical checkpoint — 25 November 2026 (UTC): PR #191 merged the Cloudflare KV event-media replacement into `migration/cloudflare-auth-consolidation`. The private EU namespace `pcg-missions-event-media` is provisioned and its KV data-plane read/write/delete smoke test passed. Preview Worker deployment and health/anonymous-boundary checks passed on commit `7518bbaf88576e9939159ab9273819341cdc787d`; preview D1 is schema 49 with 49 migration records. Production remains untouched at schema 45; no production Worker deployment or migration was made. Production currently has zero event rows, so there are no existing production flyer objects to migrate. Full authenticated event-media acceptance and production cutover gates remain outstanding.\n\n> **Historical snapshot — 22 November 2026.** This file is retained for migration history and is not the current release status. As of 24 November, the main branch contains the schema-49 release candidate and the scheduled follow-up reminder processor; preview deployment of that candidate is in progress. Production remains on D1 schema 45 and Worker version 20. The latest guarded release rehearsal passed roster preflight but stopped at D1 error 7500 before production mutation. Use [OPERATIONS_RUNBOOK.md](./OPERATIONS_RUNBOOK.md) and [PRODUCTION_CUTOVER_READINESS_2026-11-24.md](../docs/PRODUCTION_CUTOVER_READINESS_2026-11-24.md) for current controls and blockers.


**Verified:** 22 November 2026 (UTC)  
**Branch:** `migration/cloudflare-auth-consolidation`  
**Status:** Cloudflare production baseline remains live. Preview target is schema 47 with the current Worker. Production schema and Worker have not received the schema 47 release.

## Target architecture

- Cloudflare Pages serves the PWA.
- Cloudflare Pages Functions forwards same-origin `/api/*` requests to the Cloudflare Worker.
- Cloudflare Worker owns Better Auth, session cookies, authorization and application API routes.
- Cloudflare D1 is the primary application and identity database.
- Event-flyer media now uses the private EU Cloudflare KV namespace `pcg-missions-event-media`.
- SMS/Arkesel remains disabled.

The browser auth client uses Better Auth through same-origin `/api/auth`. Pages environment configuration contains only the API-origin variable. The Worker uses the `EVENT_MEDIA` KV binding for private event-flyer storage and HMAC-signed 15-minute media URLs. No Supabase credentials or runtime endpoints are required.

## Merged work and current preview release

The following PRs are merged into the migration branch:

- [PR #116 — Reports, events and notification improvements](https://github.com/Elgit4/PCG_Missions/pull/116)
- [PR #117 — Event registration actor-schema regression coverage](https://github.com/Elgit4/PCG_Missions/pull/117)
- [PR #118 — Restore canonical ministry report and event capabilities](https://github.com/Elgit4/PCG_Missions/pull/118)

PR #118 corrected a live policy mismatch: the report Worker routes and D1 triggers used permission names that were absent from the active role grants. It restored the original least-privilege report matrix using canonical `report.*.scoped` capabilities, aligned event closeout checks to canonical `event.closeout.*` capabilities, and aligned the event check-in trigger with explicit event staff/team assignments.

### Preview resources

| Component | Verified state |
|---|---|
| Pages preview origin | `https://migration-cloudflare-auth-co.pcg-missions.pages.dev` |
| Preview API Worker | `pcg-missions-api-preview` |
| Preview API origin | `https://pcg-missions-api-preview.pcg-missions-nonprod.workers.dev` |
| Preview D1 | `pcg-missions-migration-test` |
| Preview D1 ID | `74074d53-1edc-4ad7-83e6-bb3333a6ab4f` |
| D1 schema / environment | **46 / non-production** |
| Roles / active capabilities / role grants | **6 / 89 / 140** |
| Staff profiles / Better Auth users / credential accounts | **3 / 3 / 3** |
| Active branches / events / ministry reports | **1 / 0 / 0** |

The preview Worker is deployed at 100% traffic on the current preview version. The release workflow applied schema 46, completed the schema/health checks, imported the three existing staff credential hashes into Better Auth, and deployed the updated Worker. Hash values were not exposed in logs.

### Automated validation

- Cloudflare D1 Foundation: **80 Python tests passed** on the schema 46 repair, including a positive D1 lifecycle regression.
- Worker type-check and Better Auth/Worker suite: **88 tests passed**.
- Frontend typecheck, lint, tests and production build: **passed**.
- Preview release: [run 45085474699](https://github.com/Elgit4/PCG_Missions/actions/runs/45085474699) — successful.
- D1 restore rehearsal: [run 45086089457](https://github.com/Elgit4/PCG_Missions/actions/runs/45086089457) — successful.

The positive D1 lifecycle test covers ministry report submission and approval, event registration and check-in, and event closeout submission and review. It verifies the associated append-only report review and event closeout audit histories. This is database/Worker regression coverage, not a substitute for authenticated browser acceptance with staff accounts.

## D1 backup and restore rehearsal

The restore-rehearsal workflow created a temporary EU D1 database, applied the complete 47-migration chain, verified schema 46 and all 47 migration-ledger entries, captured a Time Travel bookmark, wrote a probe record, restored to the bookmark, and verified that the schema and migration ledger remained while the post-bookmark probe disappeared. The temporary database was deleted after the test.

A current Time Travel bookmark is available on production D1. **A production-data restore has not been rehearsed**; do not treat the isolated scratch rehearsal as proof that recovery of production records has been tested.

## Production resources and release protection

| Component | Current production state |
|---|---|
| Public PWA | `https://pcg-missions.pages.dev` |
| Pages canonical deployment | Existing successful deployment from commit `de8d324902d59cfa00ea0f6296a215a98bc9611c`; unchanged by the schema 46 work |
| Pages production branch | `main` |
| Automatic Pages production deployments | **Disabled until explicit cutover approval** |
| Production API Worker | `pcg-missions-api-production`; existing deployed version unchanged |
| Production D1 | `pcg-missions-production` |
| Production D1 ID | `2bbfb04f-9182-427d-b269-d050b8a9403f` |
| D1 schema / environment | **45 / production** |
| Roles / active capabilities / role grants | **6 / 89 / 128** |
| Staff profiles / Better Auth users / credential accounts | **3 / 3 / 3** |
| Active branches / events / ministry reports | **1 / 0 / 0** |

A Pages configuration audit found that the migration branch had been set as the production branch, causing routine migration commits to queue production deployments. The project is now configured with `main` as its production branch and automatic production deployments disabled. Five queued production deployments were removed. The current canonical Pages deployment and production Worker were not redeployed.

The production D1 schema remains at 45. The schema 46 migration has been tested against the production environment marker in SQLite, and its guard accepts both production and non-production. **No schema 46 migration, Worker deployment, or data restore has been performed on production.**

## Remaining release gates

1. **Authenticated preview acceptance:** complete real sign-in, session restoration, password change and sign-out tests. Verify all six roles, branch isolation, team/assignee scope, sensitive prayer/care boundaries, contacts, follow-up, reports, event registration/check-in/closeout, notifications and staff administration. Use dedicated synthetic QA accounts and fixtures; do not create fake records in production.
2. **Staff account reconciliation:** production still has only one active staff profile with an effective role assignment (Admin/Pastor). An active profile without a role assignment has an expired first-login setup window; the existing Team Leader assignment belongs to an inactive profile. The church must authorize and reconcile these accounts before operational rollout.
3. **Recovery:** retain an independently recoverable production backup and rehearse the production recovery procedure in a safe clone before relying on the system for irreplaceable ministry records.
4. **Privacy and governance:** approve the church privacy notice, data-controller contact, lawful purposes, retention/deletion schedule, pastoral-record access policy and incident-response contact before importing real visitor or sensitive pastoral information.
5. **Security review:** complete authenticated negative tests across all six roles, branch isolation, team/assignee scope, session expiry, rate limiting and administrative access controls.
6. **Production cutover:** only after the above gates pass, explicitly approve the schema 46 production migration, production Worker deployment and Pages production release. Keep the production deployment controls disabled until that approval.

## Non-negotiable safeguards

- Keep SMS/Arkesel dispatch disabled.
- Keep public self-registration and public prayer intake disabled.
- Keep the `EVENT_MEDIA` KV namespace private; do not enable public bucket access or expose object keys without signed URLs.
- Do not send passwords, session cookies, service-role keys or private pastoral records through chat, logs or Git.
- Do not declare the product fully production-ready based only on green CI, a healthy endpoint or a populated capability catalogue.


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
