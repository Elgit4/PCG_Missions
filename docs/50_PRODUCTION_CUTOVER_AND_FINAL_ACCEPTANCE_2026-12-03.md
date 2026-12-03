# PCG Missions — Production Cutover Plan and Final Product Acceptance

**Evidence date:** 3 December 2026 (UTC)  
**Target:** Cloudflare Pages + Workers + production D1 + private EU Workers KV  
**Release candidate:** unified dark-mode system PR [#259](https://github.com/Elgit4/PCG_Missions/pull/259)  
**Current decision:** **NO-GO — do not merge or deploy this candidate yet**

This document is the release control plan for the current product. It distinguishes source/CI checks, isolated acceptance, preview verification, production preflight and actual production deployment. A green unit-test suite, an existing production Worker, or a healthy public landing page does not independently prove that the whole release is ready.

## 1. Intended shipped product and runtime boundary

The shipped product remains a focused church missions and visitor follow-up workspace. The release must preserve the owner-approved retained scope in [the product simplification baseline](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md):

- Staff authentication, administrator-controlled staff account creation, first-login password replacement, account recovery, six-role authorization and audit history.
- Overview, contacts, notes/interaction history, contact responsibility, follow-up tasks, scheduling, handoff and workload visibility.
- Restricted prayer/care access with branch/assignment scope and auditable access.
- Staff-managed Events, public event discovery, staff-controlled attendance/check-in and closeout.
- Internal notifications, PWA installability and the public church profile/visitor surface.

Do not restore the retired standalone Calendar, Announcements, Sermons/Welcome-message manager, Ministry Reports, public Event Registration/RSVP or broad Service-Area workspace as part of this cutover. Keep only the minimum team/membership primitives required by assignment and event staffing.

Runtime boundaries are fixed:

| Layer | Required production responsibility |
|---|---|
| Cloudflare Pages | PWA/static frontend and same-origin API proxy |
| Cloudflare Worker | Better Auth, authentication lifecycle, authorization and application API |
| Cloudflare D1 | Production identity, staff, contacts, follow-up, event, prayer and audit data |
| Private EU Workers KV `EVENT_MEDIA` | Private event-flyer storage and signed media access |
| External communications | Remain disabled until separately verified and approved; no live SMS, email or push activation as a side effect of this release |

No Supabase runtime credentials or dependency may be reintroduced. Historical migration files and retained historical data are not runtime dependencies and must not be deleted as part of a routine release.

## 2. Read-only production baseline verified on 3 December 2026

| Check | Observed state | Release interpretation |
|---|---|---|
| Production D1 | Schema version 53; migration ledger 53; environment marker `production`; EU primary region | Schema marker and ledger are aligned |
| Role catalogue | All six required roles are configured | Role definitions exist; this is not proof that all six are assigned to staff |
| Active staff | 1 active staff profile | One credential-ready operator is present; additional real staff accounts must be onboarded through the normal audited flow |
| Admin/Pastor bootstrap | 1 credential-ready active Admin/Pastor | The production release preflight's owner requirement is currently satisfied |
| Effective assigned roles | 1 distinct role code | Do not describe all six roles as staffed or accepted in production |
| Active accounts without credentials | 0 | No active profile is missing its credential in this read-only check |
| Active profiles without an effective role | 0 | No roleless active profile was found in this check |
| Inactive-profile effective assignments | 0 | No active role assignment on an inactive profile was found |
| Expired first-login setups | 0 | No expired active first-login setup was found |
| Production Worker | `pcg-missions-api-production`; version `72bca1f2-8771-4c91-9f1d-0665b139ae42` was receiving 100% of traffic; deployment created 1 December 2026 | Existing Worker is live; it is not the new dark-mode frontend release |
| Worker schedule | Cron `*/15 * * * *` is attached | Schedule configuration is live; continue monitoring actual invocations |
| Worker observability | Enabled; persisted logs and traces; query-string redaction enabled | Keep log output aggregate and free of visitor/prayer payloads |
| Worker bindings | Production D1, Better Auth secret and private EU `EVENT_MEDIA` namespace are present | Secret values were not read or exposed |
| Pages | Production branch is `main`; recent commits that only changed docs/workflows were skipped by `path_config` | The exact currently serving Pages commit was not established by this audit; verify its successful deployment before/after cutover |

The live Admin/Pastor bootstrap and D1 schema are in a usable foundation state. The one assigned role code means role-specific production onboarding and real-user acceptance still need to be completed. Do not create dummy staff or assign a role to an invented identity merely to satisfy a checklist.

The newly reported staff login address was not found in either the production `staff_profile` or Better Auth `user` table during the read-only lookup. No account creation was attempted by this audit, and no temporary credential was generated.


### 2A. Pages deployment control verified

The Cloudflare Pages project currently has Git deployments enabled for production, with `main` as the production branch and `web/*` as the source path include. The latest verified successful production Pages deployment is:

- Deployment: `fd13d8c1-7705-4e0b-a383-cb16eb40c4dc`
- URL: https://fd13d8c1.pcg-missions.pages.dev
- Source commit: `77795bd8a458b375f1aaf8c22e984599f1c4b6f3`
- Created: 2 December 2026

The current candidate's Pages preview completed successfully at https://2effde9b.pcg-missions.pages.dev from commit `5f8e7da9818ea2233dd327ef249d3f1087cd4f04`, including the corrected dark selected-tab colour and staff validation UI. The paired preview Worker release completed in [run 47204904354](https://github.com/Elgit4/PCG_Missions/actions/runs/47204904354): Worker version `0ef66488-4b5c-418c-8f13-9541d9aac328`, schema 53, Pages+Functions alias https://migration-cloudflare-auth-co-ebot.pcg-missions.pages.dev, and verified health, session, anonymous boundaries, CORS and protected provider-check endpoint. The Worker runtime source is unchanged since that successful preview build. This is preview-only evidence, not production deployment.

Because `production_deployments_enabled=true`, merging a web-path change to `main` automatically triggers a Pages production deployment. The PR is frontend-only (no Worker route, D1 migration or secret changes), so compatibility with the existing production Worker must be preserved. Do not describe that automatic Pages deployment as a full Worker/data cutover.

## 3. Staff account creation: defect and corrective behaviour

Production telemetry recorded repeated `POST /api/v1/staff/accounts` HTTP 400 responses, but did not retain request bodies. The source inspection identified a deterministic Worker-side validation bug: the email regex in `cloudflare/src/index.ts` was double-escaped inside a regex literal (`\\\\s` and `\\\\.`). It therefore did not mean “non-whitespace” and “literal dot” as intended, and rejected ordinary valid login emails such as `nanaseiboateng15@gmail.com`. The generic frontend error mapping concealed the actual validation failure. This is the confirmed code defect that explains the report; the exact historical request body is still unavailable, so I cannot prove whether the trailing backslash shown in the message was part of the entered field.

The corrected release candidate now uses a dedicated server-side email validator and a matching frontend validator. It accepts conventional addresses such as `nanaseiboateng15@gmail.com`, trims and lowercases them consistently, enforces length/local-part/domain-label bounds, and rejects whitespace, malformed dot placement and a trailing backslash before any Better Auth identity is created.

The release candidate also:
1. Revalidates the normalized full name, login email, standard role and account-creation reason before acquiring the mutation lock or sending the request.
2. Enforces the Worker’s 10–500 character trimmed reason bound in the browser; invalid input never reaches the API.
3. Keeps Admin/Pastor excluded from direct role assignment and routes elevated access through the separate two-person approval path.
4. Maps known Worker error codes to safe, actionable staff-facing messages and preserves the request reference. Raw backend details remain hidden.
5. Adds Worker and frontend regression tests, plus isolated authenticated acceptance that provisions a synthetic staff account and verifies its Better Auth identity, active profile, assigned role, audit row and private temporary-credential handoff. A second negative test proves a trailing-backslash email is rejected without creating an identity.

The successful account-creation contract still explicitly reports `email_sent=false` and `manual_handoff_required=true`: the Admin/Pastor must hand the one-time temporary password to the staff member through a private channel. Do not promise an invitation email, paste a password into tickets/chats, or repeat a create request if its result is uncertain. Check the Staff directory first.

**Credential safety:** successful account creation returns a one-time temporary password for the administrator to hand to the staff member privately. The product currently states that no invitation email is sent. Do not promise email delivery, paste passwords into tickets/chats, or retry a successful create merely because a later list refresh fails. Check the Staff directory first if any request outcome is uncertain.

## 4. Ordered cutover phases

### Phase A — Freeze and identify the exact candidate

- [ ] Freeze application changes on the release branch while verification is underway.
- [ ] Record the exact PR head SHA and compare it with `main`; review the complete diff for unrelated changes.
- [ ] Confirm the manual-only D1 restore workflow remains manual-only. Never attach a push trigger to the expensive remote D1 rehearsal as a standing workaround.
- [ ] Confirm no production marker, secret mutation, data deletion, role assignment or external messaging activation is included in the candidate.
- [ ] Confirm the Pages build root is `web`, the build command is `npm run build`, and the output directory is `dist`.

### Phase B — Complete code and automated quality gates

- [ ] Run frontend dependency installation from the lockfile, TypeScript type-check, lint, unit tests and production build.
- [ ] Run Python visual-polish and product-scope regression checks.
- [ ] Run Worker type-check, Better Auth lifecycle tests, route tests and Wrangler validation for both preview and production environments.
- [ ] Run the full SQLite/D1 migration and authorization/security invariant suite.
- [ ] Verify the new normalized staff-account validator, error-code messages, dual-control restriction and request-reference handling.
- [ ] Verify theme bootstrap before first paint, all approved dark tokens, black text/icons on blue primary actions, crimson-only danger semantics and unchanged light-mode rules.
- [ ] Review all failures; do not waive a failing check by changing it to a warning or by editing the assertion to match an incorrect UI result.

### Phase C — Isolated database and browser acceptance

- [ ] Create a disposable EU D1 database and apply the full schema 53 migration chain.
- [ ] Verify the temporary D1 environment marker, migration ledger and write budget; capture a pre-acceptance Time Travel bookmark.
- [ ] Run the authenticated API acceptance suite against synthetic identities and fixtures only in that temporary database.
- [ ] Run the Playwright browser suite through a temporary Pages proxy and Worker, including dark/light staff sign-in, session refresh, sign-out, mobile/desktop layout, public `/visit`, primary button contrast and page-error checks.
- [ ] Verify branch boundaries, six-role capability allowlists, Admin/Pastor dual control, assigned-only prayer access, contact/follow-up lifecycle, event attendance/closeout, team assignment, notifications and account recovery.
- [ ] Restore the scratch D1 to the pre-acceptance bookmark. Verify schema/ledger and that all synthetic business/audit rows and post-bookmark probes are removed.
- [ ] Delete the scratch D1 and confirm the database is no longer listed.
- [ ] Retain the workflow logs and result artifacts as release evidence.

**Current result:** the current isolated run [47205456328](https://github.com/Elgit4/PCG_Missions/actions/runs/47205456328) applied schema 53, verified the D1 write budget and captured its bookmark. Its authenticated API/browser step is still running. The scratch D1 confirms successful synthetic staff-account provisioning and an account-creation audit; the browser result, Time Travel restore and scratch-database deletion are still pending. This is **not yet** a passed rehearsal. Do not merge until the complete run succeeds.

### Phase D — Pair and verify the preview release

- [ ] Deploy the preview Worker from the reviewed commit and verify it is bound to the preview D1 and preview `EVENT_MEDIA` namespace.
- [ ] Build/deploy a Cloudflare Pages preview from the same commit's `web/` tree; do not use a preview artifact from an older commit as evidence for the current candidate.
- [ ] Verify the preview Worker health response reports non-production and schema 53.
- [ ] Verify Pages same-origin API routing, Better Auth login/session cookie behaviour, anonymous `/api/v1/me` returns 401, public session hydration returns an empty session, and allowed-origin/CORS behaviour.
- [ ] Run staff and public visitor browser smoke tests against that exact preview pair.
- [ ] Confirm no production database, account, worker, secret or Pages alias was mutated by preview acceptance.

### Phase E — Production preflight and recovery readiness

- [ ] Run the exact read-only production roster preflight from the guarded release workflow. Require all six role definitions, one credential-ready active Admin/Pastor, credentials for every active staff account, no invalid first-login setup, and the already-reconciled state of previously audited inactive identities. Do not delete or anonymize staff identities during this release.
- [ ] Have the church confirm the real staff roster, names, emails, branch and approved role assignments. Create only genuine staff accounts through the audited Staff flow.

**Production identity-preservation evidence (read-only):** the six-role catalogue and one credential-ready active Admin/Pastor are present. All active staff have credentials; there are no active roleless profiles, assignments on inactive profiles or expired first-login setups. Two previously audited identities are already marked deleted, with two deletion-audit rows, one role-revocation audit, and no remaining credentials or sessions. The guarded release now verifies this state without executing the staff-cleanup SQL against production. Any additional staff deletion or anonymization requires separate explicit owner authorization.
- [ ] Complete the intended user's first-login temporary-password replacement and server-confirmed sign-out. Do not use production test users or synthetic visitors.
- [ ] Verify a current production Time Travel bookmark exists. Complete the guarded production-data clone/restore rehearsal against an isolated EU clone and compare the post-restore manifest to the original production manifest.
- [ ] Confirm there are no event-flyer references to an un-migrated external store and that private event media remains accessible through `EVENT_MEDIA`.
- [ ] Confirm the approved privacy notice, lawful purposes, retention/deletion schedule, pastoral-data access policy, data-controller contact and incident escalation procedure.
- [ ] Confirm email sender ownership/delivery before enabling email. Until verified, use the documented private manual credential handoff. Keep Arkesel live SMS, email and push disabled.

### Phase F — Owner-authorized production release

The guarded entry point is `.github/workflows/cloudflare-production-worker-deploy.yml`. The retired initial cutover wrapper is not a release mechanism.

- [ ] Merge only a reviewed PR whose required CI, isolated API/browser acceptance, Time Travel restore, scratch-database deletion and paired Pages preview have all passed.
- [ ] Review the guarded workflow's exact source branch, release-scope and authorization checks.
- [ ] Keep automatic production Pages deployments disabled during the cutover; preview deployments remain enabled. The guarded release deploys the Worker first and the matching Pages artifact second.
- [ ] Obtain explicit owner approval through the exact `DEPLOY-PRODUCTION` workflow input or the protected one-file `.github/production/DEPLOY-PRODUCTION-2026-12-03` authorization marker. Do not add the marker merely to start a rehearsal.
- [ ] Ensure the protected `production` GitHub environment approvals and Cloudflare Worker/Pages write credentials are available.
- [ ] Run the full guarded workflow: production roster check, isolated schema-53 restore rehearsal, production-data clone/restore rehearsal, pre-migration production manifest and Time Travel bookmark, forward-only pending migrations, post-migration marker/ledger check, production Worker deploy, Cloudflare-only binding check, secret inventory check, Cron check, production Pages deploy and endpoint smoke tests.
- [ ] Keep the production Pages and Worker release tied to the same approved commit SHA. The release workflow must report the Worker version receiving 100% traffic and the successful Pages deployment URL/ID.
- [ ] Never restore production data as a routine code rollback. Production D1 migrations are forward-only; use a documented data-recovery decision only if an actual data-integrity incident requires it.

### Phase G — Post-deploy final acceptance and monitoring

- [ ] Verify production Pages deployment is successful and its build commit matches the approved release.
- [ ] Verify production Worker health reports `environment=production`, schema 53 and ready Better Auth configuration; verify the production D1 and private EU media binding IDs.
- [ ] Verify anonymous authentication boundaries and CORS; complete an authorized Admin/Pastor sign-in, one real staff account onboarding, forced password replacement and server-confirmed sign-out.
- [ ] Verify dashboard, Contacts, Follow-up, Events, staff directory, password reset and internal notification flows using approved real staff accounts. Do not create synthetic contacts, prayer requests or events in production.
- [ ] Check the public church profile, public Events and visitor form at desktop/mobile widths and both themes.
- [ ] Check browser console errors, Pages asset MIME/404s, Worker exceptions, application HTTP 4xx/5xx rates, authentication failures, D1 errors and scheduled reminder invocation summaries.
- [ ] Verify the `*/15 * * * *` Cron schedule remains attached and observe at least one safe scheduled invocation before declaring reminders operational.
- [ ] Retain release SHA, Pages deployment ID/URL, Worker version/deployment ID, D1 migration manifest, recovery bookmark reference, acceptance run URLs and post-deploy health evidence.

## 5. Rollback and incident containment

1. **Frontend-only regression:** re-deploy the last known-good Pages artifact/commit using the protected Pages deployment path. Verify API origin still points to the production Worker.
2. **Worker regression:** route traffic back to the previously verified Worker version/deployment using Cloudflare's version/traffic deployment controls, then run direct Worker and same-origin Pages smoke checks.
3. **Migration issue:** do not attempt a destructive downgrade or routine Time Travel restore. Stop writes only if the incident requires it, preserve logs and the pre-release bookmark, assess compatibility, and prepare a separately reviewed forward fix. Restore production data only under an approved recovery incident plan.
4. **Authentication/roster issue:** disable the affected account through the audited access process; never rotate secrets or delete credentials merely to clear a checklist.
5. **External messaging:** keep SMS/email/push disabled while an incident is being investigated. No release should turn them on implicitly.

## 6. Current release gates

| Gate | State on 3 December 2026 |
|---|---|
| Production D1 schema/ledger and Worker binding | <span>Verified read-only</span> |
| Production Cron configuration | Verified attached; live invocation evidence still required |
| Production Admin/Pastor bootstrap | Verified ready |
| Six-role catalogue | Verified configured; only one effective role code currently staffed |
| Staff account create validation | Server and client validators now accept `nanaseiboateng15@gmail.com` with a trailing newline; regression tests added. Latest CI rerun on current head is in progress |
| Dark login primary action | Blue fill/black foreground implemented; browser harness uses semantic submit selector and DOM diagnostics. Selected structure tabs now use primary blue rather than danger crimson; latest preview build succeeded |
| Exact isolated schema-53 API/browser acceptance and Time Travel restore | [Run 47205456328](https://github.com/Elgit4/PCG_Missions/actions/runs/47205456328) is in progress. Synthetic staff provisioning, audit creation and authenticated API lifecycle records are present in the isolated D1; browser result, Time Travel restore and scratch-database deletion are pending |
| Current-code Pages preview | Successful Pages preview [2effde9b](https://2effde9b.pcg-missions.pages.dev) built from commit `5f8e7da9818ea2233dd327ef249d3f1087cd4f04`, paired to the successful preview Worker runtime |
| PR #259 merge | Blocked pending full required gates |
| Production Pages/Worker cutover | Not merged or performed yet. Automatic production Pages deployments have been disabled while preview deployments remain enabled; the guarded workflow will deploy Worker first and Pages second |
| Live SMS/email/push | Must remain disabled |

**Go/no-go rule:** do not mark this release shipped until every required gate above is evidenced by a successful run or an explicit documented owner exception. The current production service remains on its existing release while the new candidate is corrected and verified.
