# PCG Missions — production-readiness audit

**Audit date:** 13 December 2026  
**Repository:** Elgit4/PCG_Missions  
**Audit base:** main at 63faa696a5f25c63985a048ede6219abbc96e0e2 (includes merged PR #414)  
**Audit fix branch:** fix/web-push-subscription-state-verification  
**Scope:** Every retained, enabled end-user feature. Deliberately disabled and retired capabilities are excluded from activation or restoration.

## 1. Audit method

The review followed each retained workflow across five boundaries:

1. React route, workspace control and state transitions.
2. Typed client method, explicit Cloudflare route allowlist and same-origin Pages gateway.
3. Worker handler, authenticated actor resolution, branch/role/capability checks and record-level authorization.
4. D1 transaction/constraints, private KV and Durable Object lifecycle, idempotency and race behaviour.
5. Append-only audit or recipient notification effects, regression tests and authenticated browser acceptance.

A method existing in a TypeScript client is not treated as proof that a Worker route exists. A Worker unit test is not treated as proof of authenticated browser behaviour. Historical green checks are not treated as current unless their head SHA matches the code under review.

Production D1 was queried using aggregate-only SELECTs. No names, phone numbers, email addresses, message bodies, pastoral narratives, credentials or subscription endpoints were read. No staff, contacts, events, subscriptions or other production data were mutated.

## 2. Retained-feature audit matrix

| Retained feature | End-to-end boundary reviewed | Security/data-integrity requirements retained | Evidence / disposition |
|---|---|---|---|
| Sign-in and sessions | Login UI → same-origin Pages auth route → Better Auth Worker → D1 identity/session | HttpOnly session cookies; no browser service-role/bearer token; same-origin/CSRF boundary; expired, inactive, unprovisioned and branch-denied sessions fail closed | Existing auth/session tests, anonymous 401 and session-endpoint checks in guarded release |
| Staff provisioning and first login | Admin/Pastor staff workspace → typed API → Worker account lifecycle → D1 identity/role audit | Only authorized provisioning; fixed role codes; one-time credentials; forced password replacement; no credential exposure in public diagnostics; deletion/revocation/session invalidation | Authenticated staff workflow tests, six-role restore/acceptance gate and production owner preflight |
| Role, branch and scope enforcement | Staff workspace access gates → Worker actor resolution → capability and resource predicates | Six fixed roles; branch/team/assigned scopes enforced server-side; caller-supplied actor/role/scope is never trusted; Admin/Pastor elevation/revocation uses distinct approval | Authorization policy tests and production six-role restore rehearsal |
| Contacts | Contact capture/detail → API adapter → Worker → D1 contact, assignment, notes, interaction, reports | Identity projection limited by role and record scope; phone/email restrictions; idempotent capture; assignment reason/history; creator is not automatically a follow-up assignee; sensitive information excluded from ordinary notes | Contact activity and assignment tests; current contact assignment UI is capability-gated and server rechecked |
| Contact ownership and handoff | Contact detail → staff/team target picker → Worker assignment transaction → D1 current assignment/history/audit | Exactly one active assignment target; only active branch staff or eligible teams; a reason is required; deletion/revocation is audited; follow-up work is separate from capture ownership | Contact assignment regression tests and current Team/Staff UI path |
| Follow-up task lifecycle | Follow-up workspace → create/update/reassign → Worker → D1 task, events, due state and notifications | Exactly one staff or team owner; active task state and owner consistency; due dates and action schedules validated; assignment rights are narrower than branch administration; idempotent updates | Follow-up task D1 tests, reassignment tests, scheduler tests and 15-minute production Cron guard |
| Scheduled follow-up reminders | Production-only Worker scheduled handler → D1 due-work scan → in-app notifications | Scheduled code rechecks current owner, branch, role and task state; it does not send SMS, email or Web Push campaigns; duplicate reminder suppression is idempotent | Scheduler unit/security tests; guarded deployment verifies production Cron */15 * * * * |
| Prayer access | Prayer Intercessor inbox → restricted Worker read → D1 prayer data and access audit | Assigned/share-only reads; explicit purpose/reason where required; no broad Admin/Pastor narrative access by default; sensitive-read audit; no public prayer intake | Prayer access and sensitive-read security tests; production prayer table currently has no requests |
| Public church content | Visitor pages → public-content typed client → anonymous Worker projection → D1 published data | Public projection only; private staff drafts, contacts, credentials and sensitive records excluded; published state controls visibility | Public-content projection tests and anonymous browser acceptance |
| Public Events | Visitor event listing/detail → public projection → Worker/D1 | Only published public events are projected; draft/private/cancelled/expired events remain hidden; event times and branch scope preserved | Public-content and event route tests |
| Published event flyers | Public event card → same-origin event-bound URL → anonymous Worker validation → private EU KV | No KV object key or storage credential in public projection; event must still be published/public and valid; MIME/size and key association checked; withdrawal revokes access; recheck after KV read prevents stale delivery | PR #414 merged. Exact-head authenticated browser markers: PUBLIC_EVENT_FLYER_PUBLICATION_AND_ANONYMOUS_DELIVERY_PASSED, PUBLIC_EVENT_FLYER_WITHDRAWAL_AND_PROJECTION_REVOCATION_PASSED, BROWSER_PUBLIC_EVENT_FLYER_RENDERING_PASSED. |
| Private flyer management | Staff event workspace → authenticated Worker upload/remove/preview → private EU KV | Staff capability and event branch scope; constrained MIME/size; signed private preview; replacement/withdrawal cleanup; no public bucket or R2 | KV event-media tests and authenticated event acceptance |
| Event staffing, check-in and closeout | Event detail → staff/team assignment and staff check-in → Worker → D1 attendance/closeout/audit | Staff-only attendance actions; capacity/state/reason checks; no public attendee self-registration; no automatic contact creation from attendance; closeout review is separately authorized | Event route, D1 and full authenticated browser acceptance tests |
| Teams and memberships | Team workspace → create/update/membership/handover → Worker → D1 | Active branch teams; authorized leaders; active membership periods; assignment/handover preserves audit and revalidates transferred work | Team authorization, membership-overlap, handover and restore acceptance tests |
| In-app notifications | Notification centre → same-origin Worker → recipient-owned D1 inbox | Recipient ownership; read-state idempotency; generic message content; branch scoping; sensitive content is not copied into push payloads | Notification producer, unread/read and authenticated browser tests |
| Web Push | Browser Service Worker/PushManager → subscription API → D1 profile-owned endpoint → Worker sender | Explicit per-device opt-in; VAPID key encrypted at rest; endpoint allowlist; endpoint/key material not exposed in read APIs; generic payload only; 404/410 cleanup; no sender self-notification for Chat | A readiness defect was found: browser-local subscription state could be reported as enabled without a matching subscription for the authenticated staff profile. PR #417 adds a private boolean status endpoint, client/UI verification and regression coverage. Its current exact-head checks and browser acceptance must complete before release. |
| PCG Chat | Staff directory → direct/group conversation → typed client → Chat Worker API → KV coordinator/DO/WebSocket | Active branch membership; new joiners cannot replay prior group history; replies/reactions/pins/saves/read receipts/unread/notifications use the same history boundary; rejoin idempotency replay blocked; sender excluded from recipient notifications | PR #410 and #411 merged; PR #414 browser log includes BROWSER_PCG_CHAT_TWO_STAFF_LIVE_DELIVERY_AND_KV_HISTORY_PASSED, BROWSER_PCG_CHAT_PAGES_WORKER_DURABLE_OBJECT_WEBSOCKET_PASSED and recipient-notification/sender-exclusion marker |
| PWA and browser shell | Install prompt → manifest/service worker → static shell cache | Static shell/assets only; no operational API, contacts, messages, prayer, staff or auth responses cached offline; network required for private operations | Service-worker source audit, cache route tests, PWA/browser acceptance, security headers |
| Responsive and theme behaviour | Desktop/mobile navigation, light/dark theme, welcome dialog and keyboard/device safe areas | Accessible navigation and dialogs; high stacking context; reduced-motion support; no private content in static cache | Responsive/theme/welcome browser acceptance markers and visual-polish checks |

## 3. Corrected defects and changes

### 3.1 Rich Chat operations were not completely routed

The Chat UI exposed reactions, pins, saved messages, edit, delete and forward, and the KV Worker implemented them, but the typed workerApiPath allowlist only covered the earlier Chat endpoints. The client rejected these operations locally with CLOUDFLARE_ROUTE_NOT_MIGRATED.

PR #411 added explicit same-origin Worker mappings and route regression tests for each HTTP method/path combination. It preserved the fail-closed allowlist and did not add any alternate-service fallback. The change was merged and deployed in the preceding guarded Cloudflare release.

### 3.2 Public published Event flyers were missing from visitor projection

The master product specification includes public event flyer viewing, while the public Events projection originally omitted flyer delivery. PR #414 added an event-bound same-origin URL, anonymous Worker delivery backed by private KV, publish-state and visibility validation, withdrawal revocation, post-KV-read revalidation, safe response headers and visitor-browser acceptance. Flyer object keys and storage credentials are not part of the public response.

The first authenticated run also exposed a D1 affected-row edge case: meta.changes can report zero even when a conditional event update is persisted. Upload, publish and removal paths now verify the exact persisted event state before reporting success or conflict. Race tests ensure a concurrent flyer replacement is never deleted by an older removal request. Fixture cleanup no longer masks the primary assertion failure.

### 3.3 Web Push UI state could be stale across staff accounts

A browser's local PushManager subscription can survive a failed D1 save or a change of signed-in staff account. The UI previously interpreted any local subscription as proof that the current staff profile was subscribed. PR #417 adds an authenticated branch-checked Worker lookup that returns only a boolean for the caller's own profile and endpoint. The browser shows alerts as enabled only after permission is granted and D1 confirms profile ownership. A stale local subscription is offered for reconnection through the existing opt-in flow.

### 3.4 Acceptance workflow could produce an empty check on marker-only pushes

The local authenticated staff acceptance workflow's push.paths filter did not include the guarded production marker file. A release authorization push could therefore produce a zero-job workflow status instead of a meaningful acceptance result. The marker path is now included in the push filter; PR and manual triggers and all acceptance assertions remain intact.

## 4. Production data readiness snapshot

Read-only aggregate query against the production D1 database on 13 December 2026:

| Operational indicator | Current count |
|---|---:|
| Schema / environment | 62 / production |
| Active branches | 1 |
| Staff profiles / active staff | 11 / 4 |
| Active first-login password changes required | 0 |
| Active role assignments / distinct roles in use | 4 / 4 |
| Active teams / active team memberships | 1 / 0 |
| Live contact records / active contact assignments | 1 / 0 |
| Follow-up tasks total / active / completed / overdue | 2 / 0 / 2 / 0 |
| Published public events | 1 |
| Active event registrations / check-ins | 0 / 0 |
| Prayer requests | 0 |
| In-app notifications / unread | 21 / 3 |
| Saved Web Push subscriptions / encrypted VAPID records | 2 / 1 |

The active role set is Admin/Pastor, Coordinator, Field Worker and Team Leader. Follow-up Volunteer and Prayer Intercessor do not currently have active role assignments. The one active team has no current members, and the one live contact has not yet been assigned to follow-up. These are real-operating-roster conditions, not missing code paths: the assignment UI and authorization route are implemented. Do not create synthetic people or ministry records to inflate these counts. An authorized church Admin/Pastor must add the actual approved staff/team membership and explicitly assign the live contact to an eligible follow-up owner.

Audit tables contain staff access/account/deletion and event history records. No prayer or sensitive narrative data was read as part of this audit.

## 5. Explicitly disabled or retired capabilities — left disabled

The audit did not enable or restore live SMS/Arkesel dispatch, email campaigns or delivery automation, public visitor self-registration, public attendee RSVP/QR intake, offline operational-data capture/sync, broad sensitive exports, or retired standalone modules. Public events expose published information and flyers only. Event attendance remains a staff-controlled workflow. Web Push is a per-device opt-in for active authenticated staff, not a campaign or scheduled reminder channel.

## 6. Release acceptance and evidence

Release acceptance is SHA-bound. Every green check must match the final merged release candidate; earlier green results are not substituted for later revisions. Required gates include:

- CMI web CI and CMI frontend CI: TypeScript, lint, unit/component tests and production build.
- Cloudflare D1 Foundation: Worker type-check, auth integration tests, Wrangler preview/production dry runs, full SQLite migration/security checks.
- Authenticated local D1 API and two-staff browser acceptance for retained Chat and workspace flows.
- Preview Worker + Pages release and health/anonymous-boundary validation.
- Guarded production workflow: active Admin/Pastor owner preflight; full isolated schema-62 restore/six-role authenticated acceptance; separate production-data clone/recovery rehearsal; D1 write-budget check; forward-only production migrations; Worker binding/secret verification; Pages deploy; live health, session, anonymous-auth and CORS checks; production asset smoke test.

This document must be updated with the final merged SHA, successful exact-SHA checks, production Worker version, Pages deployment ID, production schema and post-deployment live endpoint/assets verification before the release is declared shipped.

## 7. Physical and governance verification boundaries

Automated Chromium acceptance covers the supported responsive browser layouts, but it is not a substitute for a real staff sign-in and install walkthrough on the church's actual iOS/Android devices. Real-world privacy notice, data-controller contact, retention policy and final pastoral/prayer-access governance must be approved by the church's authorized leadership. No such approvals or physical-device actions are represented as completed by this code audit.
