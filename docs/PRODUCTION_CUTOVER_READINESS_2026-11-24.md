# PCG Missions — Production cutover readiness checkpoint

**Checkpoint:** 28 November 2026 (UTC)  
**Release decision:** HOLD — do not deploy or mutate production until all gates below pass.

This document records verified repository/workflow evidence for the current release candidate. It is not a claim that production cutover has completed.

## Verified state — 28 November 2026

| Area | Current evidence | Decision |
|---|---|---|
| Release-candidate PR | PR #211 merged into `migration/cloudflare-auth-consolidation` as `18ef26b69b8ff471c8e8783520188b9bd05f7ad5`; it has not been merged into `main`. | Merged to migration branch |
| Frontend / Worker / D1 foundation | Frontend typecheck, lint, unit tests and production build passed; Worker typecheck/Better Auth tests and SQLite schema/security invariants passed on commit `ccf23bb`. Post-squash CI is rerunning on the merge commit. | Passed; post-merge rerun in progress |
| Authenticated schema-49 rehearsal | [Run 46155739332](https://github.com/Elgit4/PCG_Missions/actions/runs/46155739332) passed authenticated API/browser acceptance, including six-role boundaries, branch isolation, password reset, server-confirmed logout, private event-media upload/read/delete, notifications, team/service-area operations and scheduled-reminder idempotency. It restored to its pre-acceptance Time Travel bookmark and deleted the scratch D1 database. | Passed |
| Isolated media handling | The rehearsal binds `EVENT_MEDIA` to Wrangler's local KV emulator while D1 remains remote; no Cloudflare KV write token is required and the shared media namespace is not used by synthetic test data. | Passed |
| Production D1 | Read-only Cloudflare query on 28 November confirms environment `production`, schema version 45, 45 migration ledger entries, one church, one branch, three staff profiles, three Auth users, zero contacts/follow-ups/events/reports/prayer requests. | Unchanged; migrations 46–49 pending |
| Production Worker / Pages | Read-only Worker deployment history shows the production Worker has not been redeployed by this fix; latest listed deployment remains 22 November. Pages automatic production deployments remain disabled. | Unchanged; no production deploy |
| Production-data clone/restore | Not run. The workflow exports production identity data to ephemeral runner storage and therefore needs explicit owner approval and the protected production environment gate. | Pending approval |
| Scheduled reminders | Candidate Worker has a `scheduled()` handler and production-only 15-minute Cron configuration for staff-only in-app reminders. It is not live until guarded production deployment and a successful scheduled invocation. | Implemented in candidate; not live |
| Email / SMS / push | No verified email provider handoff; Arkesel/SMS, email and push delivery remain disabled. Password recovery uses an explicit manual private handoff. | Deferred by design |

The isolated schema-49 API/browser restore rehearsal is complete and passed. Earlier failures were resolved: the mobile Overview assertion now targets the real workspace heading and active Home item, and the Better Auth sign-out request includes an explicit JSON body. The current merge commit has a fresh post-merge workflow rerun; production D1, Worker and Pages have not been changed by this work.

## Release gates still outstanding

### A. Full isolated schema and authenticated acceptance rehearsal

This gate passed on 28 November 2026 in [run 46155739332](https://github.com/Elgit4/PCG_Missions/actions/runs/46155739332). The workflow applied all 49 migrations to a temporary EU D1 database, verified the write budget, captured a pre-acceptance bookmark, and ran the authenticated API and browser suite. It passed mobile and desktop browser checks, Better Auth login/session refresh/password reset/forced change/server sign-out, all six roles and capability boundaries, branch isolation, contacts/follow-ups, notification recipient/read isolation, report review lifecycle, event registration/check-in/closeout, private flyer storage lifecycle, prayer assignment/sensitive-read audit, team/service-area administration, content/calendar and scheduled reminder idempotency. The workflow restored to its exact pre-acceptance bookmark, verified synthetic rows were removed and deleted the temporary database.

The rehearsal uses remote temporary D1 but local Wrangler KV emulation for `EVENT_MEDIA`. It never writes synthetic media into the shared private event-media namespace.

### B. Repeat the production-data recovery rehearsal

The workflow must export the production database only to ephemeral runner storage, clone it to a temporary EU D1 database, compare schema/migration markers and ministry row-count manifests, run foreign-key checks, verify Time Travel restore, and delete the clone and temporary export. Do not upload the SQL export as an artifact or restore production as part of a routine release.

### C. Complete the guarded production release

Only after A and B pass:
1. Reconfirm production roster preflight and current-source Foundation, web CI and preview release evidence.
2. Capture and retain the production D1 Time Travel bookmark.
3. Apply only the reviewed forward-only migrations 46–49.
4. Verify production schema version 49, migration ledger, role catalogue, identity records and key domain tables.
5. Apply only the narrowly owner-authorized staff reconciliation already encoded in the reviewed release workflow.
6. Deploy the Worker and Pages from the same reviewed commit through the guarded workflow.
7. Verify direct Worker health, same-origin Pages API health, Better Auth session boundary, unauthenticated staff boundary, CORS, and authenticated production smoke tests.

Do not enable automatic Pages production deployment or bypass a failed job.

### D. Scheduled follow-up reminders — implemented in candidate, not live in production

The Cloudflare candidate now implements a Worker `scheduled()` handler and a production-only `*/15 * * * *` Cron configuration. The handler processes bounded batches (up to 50 eligible tasks) and creates generic staff-only in-app notifications. It rechecks the current assignee, active staff profile, active role assignment and branch scope. Its deduplication is scoped to the task, due instant and recipient; rescheduling or reassignment can produce a new reminder, while completed/cancelled tasks and revoked/inactive assignees are excluded.

The authenticated D1 rehearsal exercises duplicate invocations, rescheduling, reassignment, revoked/inactive-assignee suppression and recipient scoping. It does not send SMS, email, push or visitor notifications. The production Cron is not active until the guarded production Worker deployment. After deployment, verify the 15-minute trigger exists and observe a successful scheduled invocation before describing reminders as live.

Keep scheduling in UTC and apply the church locale only for display. A follow-up due date must not be interpreted as permission to contact a visitor.

### E. Cloudflare runtime and media boundary

The application runtime is Cloudflare Pages, Workers, D1 and private EU Workers KV. Event-flyer objects use the `pcg-missions-event-media` namespace through the `EVENT_MEDIA` binding; the Worker mediates upload/read/delete and issues short-lived HMAC-signed URLs. The acceptance workflow uses local Wrangler KV emulation for synthetic flyer data, while the application integration tests verify the same object lifecycle against a Worker binding.

The browser and Worker do not use Supabase Auth, PostgREST, Edge Functions or Realtime. Do not reintroduce Supabase as an application dependency. Do not introduce R2 as a release prerequisite: the current media path is Workers KV.

### F. Approve operational privacy and data-governance controls before real ministry data

The operations runbook currently requires approval of the church's privacy notice, lawful purposes, retention/deletion rules, data-controller contact and pastoral-access policy before real visitor, prayer or care records are entered. These are launch controls, not merely technical deployment checks. Record the church's approval and operational owner before opening registration to real visitors. Preview acceptance must continue to use synthetic people and contact details.

## Non-production resource cleanup note

A separate D1 database named `pcg-missions-restore-rehearsal` remains in the Cloudflare account. Read-only inspection found schema version 43, one branch, three staff profiles, and no contacts, follow-up tasks, ministry reports or events. It is not bound to any of the currently listed application Worker scripts and is not referenced by the current per-run rehearsal workflow. Its staff-profile records have not been classified as synthetic, so it has deliberately **not** been deleted. Treat this as a post-cutover cleanup item: confirm data provenance and retention with the owner, then remove the database only if it is confirmed disposable and unreferenced.

## Staff identity retention policy

The legacy manually triggered PII-bound test-login reset workflow and its hardcoded preflight/anonymization SQL have been retired. The guarded production release uses only the non-destructive owner-audited reconciliation, preserving staff profile/user IDs, credentials and ministry history while deactivating eligible orphan accounts and revoking the specifically audited stale role. The original email addresses remain reserved on those retained identity records. Any future anonymization, credential deletion or email release requires a separate explicit owner decision and review.

## Guardrails

- No production D1 writes, migration or deployment until production-data recovery approval, governance controls and exact guarded release authorization are satisfied.
- No billing-plan upgrade without explicit owner authorization.
- No direct production migration or deployment outside the guarded workflow.
- No automatic Pages deployment enablement.
- No SMS activation or outbound SMS dispatch.
- No production-data export retained in workflow artifacts or chat.
- Do not run the production-data clone/export workflow without explicit owner approval: it reads real staff identity data into ephemeral runner storage even when ministry-domain tables are empty.
- Keep real visitor, prayer and care data out of preview acceptance.
