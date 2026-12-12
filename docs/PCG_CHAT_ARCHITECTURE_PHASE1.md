# PCG Chat — Phase 1 Architecture and Security Foundation

**Status:** Phase 1 implementation in progress — architecture, D1 schema, authenticated Worker APIs and Durable Object room code are committed to the feature branch  
**Target runtime:** Cloudflare Pages + Cloudflare Workers + D1 + Durable Objects  
**Repository baseline:** `main`; D1 schema baseline documented as version 59  
**Initial audience:** provisioned, active PCG Missions staff only  
**Release posture:** no production schema, data, bindings, secrets, or deployments changed by this document

## 1. Decisions for the initial release

| Decision | Initial direction |
| --- | --- |
| Audience | Active, provisioned staff only; no public or member self-registration |
| Identity | Reuse the existing Better Auth cookie session and staff profile |
| Authorization | Existing six-role capability model plus mandatory conversation membership |
| Persistence | D1 is authoritative for conversations, membership, messages and receipts |
| Live transport | Durable Objects coordinate authenticated room WebSockets and fan-out; they are not the message database |
| Message confirmation | A message is confirmed only after the Worker has committed it to D1 |
| Offline recovery | D1 cursor synchronization after reconnect; client retry uses an idempotency key |
| File storage | R2 is the proposed private attachment store in a later phase; do not use EVENT_MEDIA KV for chat files |
| Encryption | HTTPS/WSS in transit and Cloudflare-managed encryption at rest; do not claim end-to-end encryption |
| Calls | Voice/video calls are explicitly out of the initial release |
| Channels | Defer channels until direct and group membership controls are proven |
| Notifications | In-app unread state first; push/desktop delivery is a later, separately gated capability |

## 2. Verified repository/runtime findings

- The default branch is `main`; the Cloudflare Worker source is under `cloudflare/`, and the React/Vite application is under `web/`.
- The current Worker resolves Better Auth sessions through `getAuthSession`, then resolves an active `staff_profile`, active role assignments, branch context and capability grants in `resolveStaffContext` / `authorizeRequestCapability`.
- `authorizeRequestCapability` requires an explicit active branch and capability. Its own contract warns handlers to repeat branch and record predicates in the actual SQL to avoid time-of-check/time-of-use gaps.
- The current six roles are `admin_pastor`, `coordinator`, `team_leader`, `field_worker`, `follow_up_volunteer`, and `prayer_intercessor`. The role-capability catalogue is the source for grants; role names alone must never authorize chat actions.
- The Worker now exports the `ChatRoom` Durable Object class. The feature branch binds it only in the isolated preview environment; production has no chat Durable Object binding.
- The inspected Worker package has Better Auth, Drizzle and bcrypt dependencies, but no separate chat service or Durable Object package abstraction.
- Repository search did not find existing `chat_conversations`, `DurableObject` or `WebSocket` implementation symbols. This is a new subsystem.
- The `main` branch migration baseline is `0059_align_contact_details_and_note_permissions.sql`; this feature branch adds `0060_pcg_chat_foundation.sql`. The migration runbook requires forward-only D1 migrations, isolated replay and guarded production release.
- `EVENT_MEDIA` is an existing private Workers KV namespace for event flyers. Its consistency and object-size characteristics make it unsuitable as the authoritative chat attachment store.

These are source/repository findings, not a fresh live Cloudflare inventory. The deployed Worker version, current D1 ledger and bindings must be read-only verified before any runtime rollout.

## 3. Security invariants

1. Every chat HTTP request and WebSocket upgrade must resolve the existing Better Auth session server-side. Never trust a profile ID, role, branch ID, member list or permission supplied by the browser.
2. The staff profile must be active, not expired from temporary-password setup, and have an active role assignment in the conversation's branch.
3. Every read, send, receipt update, edit, delete, pin, reaction, member change and attachment read must verify active membership on the server.
4. Every D1 query must constrain by both conversation ID and branch ID and must prove active membership in the same statement or transaction as the protected operation.
5. A guessed or changed conversation ID must not reveal whether another conversation exists; return a consistent not-found/denied response.
6. Direct conversations must be canonicalized to one unique unordered pair of staff profiles within a branch. Concurrent create requests must not create duplicate direct threads.
7. Group membership is invitation/management only. Users cannot self-add to a restricted group. A member change is audited and takes effect immediately for subsequent requests and socket frames.
8. Removed members cannot fetch future messages, synchronize new history, receive room broadcasts, or download attachments. Rejoining is a new membership interval with an explicit history policy.
9. Message bodies, attachment contents, visitor details and prayer/pastoral narratives must not appear in audit metadata, application logs, telemetry, or error messages.
10. Message edits/deletes are sender-owned by default. Moderation override, if introduced, requires a distinct capability, reason and immutable audit event.
11. D1 persistence precedes the sender's `sent` acknowledgement and any live broadcast. If persistence fails, the message remains pending/failed and is never broadcast as confirmed.
12. Use bounded request bodies, message-length limits, per-staff and per-conversation rate limits, strict origin checks, WebSocket connection limits and server-side heartbeat/expiry.
13. No public chat endpoints, anonymous room joins, public attachment URLs, or client-to-client trust.
14. Do not imply end-to-end encryption. The first release uses HTTPS/WSS and Cloudflare platform encryption at rest; E2EE is a separate product/architecture decision.

## 4. Proposed service boundaries

### Worker API — authentication, policy and durable writes

The Worker remains the policy enforcement point. It will:
- resolve Better Auth session and active staff/branch context;
- authorize a chat capability and verify current conversation membership;
- validate payload shape, content length, reply references and idempotency keys;
- persist messages and membership changes in D1;
- issue short-lived, audience-bound WebSocket join authorization only after membership validation;
- call the conversation Durable Object only after the authoritative D1 operation succeeds;
- return cursor-based history and synchronization results.

The Worker must not accept a Durable Object room ID as proof of authorization.

### Durable Objects — live room coordination only

Use one Durable Object instance per conversation, addressed by a server-derived opaque conversation key. The Worker binding is private to the application. The room object:
- accepts a WebSocket only with a short-lived, signed, single-purpose join ticket issued by the Worker;
- validates ticket expiry, audience, conversation ID and staff profile binding;
- tracks live sockets and ephemeral typing/presence state;
- fans out only events already committed to D1;
- removes closed, expired or revoked sockets and supports reconnect;
- does not store canonical message history or treat its in-memory state as durable;
- re-checks membership/revocation before sensitive fan-out or receives revocation events from the Worker.

D1 remains authoritative if a Durable Object restarts or a client disconnects. Room state is reconstructible.

### D1 — canonical records

D1 stores conversation metadata, membership intervals, messages, receipts/read cursors, idempotency keys, moderation/audit metadata and notification preferences. All timestamps use normalized UTC ISO-8601 text, matching the existing schema conventions.

### Attachments — later R2 integration

Do not put chat files in `EVENT_MEDIA`. A later attachment implementation should use private R2 objects, generated opaque object keys, MIME/size allowlists, content sniffing, malware scanning strategy, short-lived authorized download URLs, membership checks on every download, and audited deletion/retention. Attachment bytes must never be exposed through a public bucket.

## 5. Initial data model to implement

Migration `0060_pcg_chat_foundation.sql` is now added after schema 59. It is additive and forward-only; it creates the following tables:

- `chat_conversation`: ID, branch, type (`direct` or `group` initially), title/description for groups, optional linked team ID, creator, status, history policy, created/updated timestamps, last-message timestamp, and a canonical direct-pair key with a partial unique index.
- `chat_member`: conversation + branch + staff profile, membership role (`owner`, `admin`, `member`), join/leave timestamps and `added_by`. Use membership intervals; do not overwrite history on removal/rejoin.
- `chat_message`: ID, conversation + branch, sender profile, client idempotency key, plain-text body, optional same-conversation reply reference, created/edited/deleted timestamps and deletion actor. Add a unique sender/idempotency constraint and bounded body check.
- `chat_message_receipt`: message + recipient profile, delivered/read timestamps, unique per recipient/message. Receipt writes must require current membership.
- `chat_audit`: append-only metadata-only records for conversation creation, membership changes, moderation actions and administrative operations. No message body or private ministry narrative.
- `chat_rate_limit`: fixed-window request counters keyed by branch, staff profile and operation; no message content or contact information.
- `chat_mute` / `chat_saved_message`: user-scoped preference and saved-message records can be introduced with the relevant UI phase; they are not prerequisites for secure message persistence.

Use composite foreign keys or equivalent guards to ensure a message/reply/member cannot cross branch or conversation boundaries. Add indexes for active membership lookup, conversation list ordering, message cursor pagination, receipt lookup and audit chronology. Do not use offset pagination.

### Membership/history policy

- The default group history policy should be `from_joined_at`: a new member sees messages from their join time onward.
- A group administrator may choose `all_history` only at group creation or through an audited membership-policy change.
- A removed member loses all subsequent access immediately; historical rows remain retained according to the church-approved retention policy.
- Direct messages require both participants to have an active membership interval.

### Capability catalogue

Introduce distinct capabilities rather than role-name conditionals:
- `chat.use` — baseline access for all six active staff roles, scoped to an active branch; still requires membership for every conversation operation.
- `chat.group.create` — least-privilege group creation grant for Admin/Pastor, Coordinator and Team Leader.
- `chat.group.manage` — add/remove members and update group metadata; granted only to authorized group owners/admins and policy-approved supervisory roles.
- `chat.moderate` — reserved for explicitly approved moderation authority; not implicitly granted to all Admin/Pastor accounts.

The capability check is necessary but not sufficient. Conversation membership, branch equality and active staff status are mandatory additional predicates. For team-bound groups, active team membership is also required; Team Leader scope must be checked using the server-derived conversation team ID. Prayer Intercessor membership in a chat does not grant access to prayer request records; chat content and ministry record access remain separate authorization domains.

## 6. API and event contract

Proposed HTTP API (all under the existing same-origin `/api/v1/chat` namespace):
- `GET /conversations?cursor=...` — current member's conversation list only.
- `POST /conversations/direct` — create-or-return canonical direct conversation.
- `POST /conversations/group` — create group; require `chat.group.create`.
- `GET /conversations/:id/messages?before=...` — cursor history with membership predicate.
- `POST /conversations/:id/messages` — validate, persist, then broadcast; require idempotency key.
- `PATCH /messages/:id` and `DELETE /messages/:id` — sender ownership and policy checks.
- `POST /conversations/:id/members` / `DELETE /conversations/:id/members/:profileId` — authorized group management and audit.
- `POST /conversations/:id/socket-ticket` — issue short-lived one-use join ticket after fresh session + membership validation.

WebSocket event envelope should contain a version, event ID, conversation ID, event type and minimal payload. Message events carry the persisted message ID and safe display payload; never treat client-supplied sender identity or timestamps as authoritative. Typing and presence events are ephemeral, throttled and not persisted as messages.

## 7. Message lifecycle and delivery guarantees

1. Client creates a stable idempotency key and renders a local pending item.
2. Client sends the message over the authenticated Worker API.
3. Worker validates session, branch, active membership, content and idempotency key.
4. Worker commits the message to D1.
5. Worker acknowledges `sent` with the canonical server message ID.
6. Worker forwards the committed event to the conversation Durable Object.
7. Durable Object broadcasts to currently connected, authorized members.
8. Recipients persist/advance read cursors and synchronize from D1 after reconnect.

A lost broadcast is recovered by cursor synchronization. A lost HTTP response is recovered by retrying the same idempotency key. Duplicate retries return the original persisted message and do not create a second message.

## 8. Presence and privacy

Presence is ephemeral, with short leases and heartbeats. Do not update `staff_profile.last_active_at` for every typing event. Presence/last-seen visibility should be a user preference. Typing events are throttled and automatically expire. Do not expose precise activity or connection metadata to non-members.

## 9. Integration boundaries

Chat is not the system of record for contacts, follow-up tasks, assignments, events, announcements or prayer requests.
- A shared contact/task/event reference is a minimal typed reference, not a copied record or permission grant.
- Opening a reference re-enters the existing authorized Worker endpoint and existing record-level scope checks.
- No contact phone, email, pastoral note or prayer narrative is automatically copied into a group message.
- Assignment notifications remain official in-app assignment notifications; a chat notification may link to the record but cannot replace it.
- Chat membership must never widen access to linked ministry records.

## 10. Phase 1 implementation and acceptance gates

### Implemented in the feature branch

- [x] Architecture/security decision record and staff-only product constraints.
- [x] Forward-only D1 migration `0060_pcg_chat_foundation.sql` after schema 59.
- [x] Six-role `chat.use` grants; least-privilege group create/manage grants; no baseline `chat.moderate` grant.
- [x] Membership insertion guard requires active staff, an active role assignment, the explicit `chat.use` capability and current team membership for team-bound groups.
- [x] Authenticated Worker API reuses Better Auth and the existing active-branch capability resolver.
- [x] Direct conversation create-or-return with canonical unordered pair uniqueness.
- [x] Group creation with branch/team scope, approved member validation and history policy.
- [x] Conversation listing, cursor-based message history, text message persistence, idempotency keys and read-through receipts.
- [x] Group member add/remove with atomic D1 audit records and membership interval revocation.
- [x] Database-backed fixed-window API rate limiting.
- [x] D1 persistence occurs before Durable Object fan-out; D1 remains the recovery source.
- [x] Short-lived HMAC-signed, one-use WebSocket join tickets; Durable Object rechecks active role, chat capability, branch, team and membership.
- [x] Ephemeral typing events with throttling; delivery receipts are written only after a live socket send succeeds.
- [x] Durable Object binding configured only for the isolated preview environment; no production binding or secret configured.

### Implemented API routes

- `GET /api/v1/chat/conversations`
- `POST /api/v1/chat/conversations/direct`
- `POST /api/v1/chat/conversations/group`
- `GET /api/v1/chat/conversations/:id/messages`
- `POST /api/v1/chat/conversations/:id/messages`
- `POST /api/v1/chat/conversations/:id/read`
- `POST /api/v1/chat/conversations/:id/members`
- `DELETE /api/v1/chat/conversations/:id/members/:profileId`
- `POST /api/v1/chat/conversations/:id/socket-ticket`
- `GET /api/v1/chat/socket?ticket=...` (WebSocket upgrade)

The responsive desktop/mobile chat interface is implemented for direct and group text conversations, conversation search, unread counts, cursor-based history, read receipts, live message/typing events and reconnect state. Message edit/delete, reactions, pins, forwarding, attachment handling, channels, notification preferences and voice/video calls remain outside this phase.

### Remaining acceptance gates

- [ ] Verify current deployed main head, active migration ledger and preview D1 target using read-only/isolated checks.
- [x] Worker type-check, Better Auth regression, Wrangler preview/production bundle dry-runs, and full SQLite migration/security suite passed on the current validated head.
- [ ] Complete the authenticated multi-user API/browser acceptance run for direct/group creation, message idempotency, read receipts, non-member denial, branch isolation, member removal, capability revocation and final-role session revocation.
- [x] Add Durable Object regressions for signed/session-bound tickets, exact expiry, active membership, current Better Auth session, and revoked-session exclusion from typing and message fan-out.
- [ ] Add direct one-use ticket replay and cross-room/multiple-device integration coverage.
- [x] Verify that a failed D1 write never triggers a room broadcast.
- [ ] Verify full reconnect/cursor recovery and multiple-device behavior against a live local or preview Durable Object.
- [ ] Verify no message bodies, tickets, cookies or personal visitor data enter logs/audit records.
- [ ] Configure a dedicated preview-only `CHAT_TICKET_SECRET` and run isolated preview D1 migration replay plus authenticated Worker/Pages acceptance.
- [ ] Verify preview WebSocket reconnect and multiple-device behaviour.
- [ ] Keep the production D1 migration, production secret, production Durable Object binding and production deployment behind a separate explicit approval.

## 11. Current implementation status

The feature branch now contains the additive D1 schema and grants, Better Auth-protected Worker endpoints, a Durable Object room coordinator, a responsive staff Chat workspace, the Pages WebSocket gateway bridge, and session-bound realtime tickets. D1 remains the source of truth for message persistence and history.

The latest fully completed code validation is on commit `c31bb073bbbc6aeae5538db27ffe8ff8afa4656f`:
- Cloudflare D1 Foundation run [#3822](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601822) passed Worker type-check, Better Auth/session integration checks, Wrangler preview/production dry-run bundles, D1 schema/security invariants and **246/246 Worker tests**.
- CMI web CI [#3387](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601835), CMI frontend CI [#2005](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601850), and production workflow validation [#385](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601936) passed.
- Staff Temporary Credential Acceptance run [#502](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601832) is still running the authenticated local-D1 API and browser acceptance. Its full result is not yet known. The browser phase now includes a real Pages-to-Worker-to-Durable-Object WebSocket connection check and a browser message persistence assertion.

A prior authenticated run exposed an expected distinction in staff revocation behavior: removing the `chat.use` capability while the Better Auth session remains active must return 403; revoking the user's final active staff role triggers the existing database session-revocation rule and must return 401. The acceptance harness now tests these separately and signs in again after the role is restored.

No migration has been applied to remote preview or production D1. No preview Worker deployment or preview secret provisioning has occurred. The preview release workflow requires the dedicated GitHub Actions secret `CHAT_TICKET_SECRET_PREVIEW`; do not reuse a production secret. No production data, secrets, bindings, Durable Object configuration, Pages settings or deployments have been changed by this feature work.

## 12. Explicit non-goals for Phase 1

No production migration/deployment, no live Cloudflare binding edits, no R2 provisioning, no SMS/email/push enablement, no channels, no voice/video calls, no E2EE claim, no public/member accounts, and no integration that bypasses existing contact/follow-up authorization.


## Follow-up hardening — 12 December 2026

- Conversation listing now repeats active staff, active branch, active role assignment and active `chat.use` capability predicates in the actual D1 SELECT. This prevents conversation metadata from remaining visible after account or capability revocation between request authorization and list execution.
- Durable Object socket joins now reject tickets when `exp <= now`; the exact expiry second is no longer accepted.
- Added authenticated conversation-list query regression coverage and an exact-expiry Durable Object regression test.
- Cloudflare D1 Foundation run #3725 passed on commit `d0a74d28705fd5b2b0d3cc231a84bb76024e3d55`: type-check, Better Auth tests, Wrangler preview/production dry-run bundles, schema/security invariants and `npm test` (232 passed, 0 failed).
- Staff Temporary Credential Acceptance run #447 was still running at the time this note was written; it must be checked independently and is not represented as passed here.


## 13. Realtime and workspace follow-up — 12 December 2026

- The staff Chat interface is now part of the React workspace. Navigation is gated by the server-issued `chat.use` capability; group creation follows the branch/team scope of the user's `chat.group.create` grant.
- Each unsent message draft is keyed by conversation ID. In-flight sends and older-history page responses are discarded from the visible thread if the user switches conversations before the request completes.
- The Pages API route and API middleware now explicitly forward WebSocket upgrades for `GET /api/v1/chat/socket`, pass through the upstream WebSocket object on a successful 101 handshake, and fail closed when an upstream 101 has no WebSocket.
- WebSocket tickets now include the exact Better Auth session ID. The Worker validates the signature and session binding before resolving a Durable Object; the Durable Object checks that the same session row is still live when joining, on typing/broadcast recipient checks, and during its periodic socket sweep. Signing out or resetting a password therefore invalidates an already-open socket instead of relying on ticket expiry alone.
- Added regressions for session-bound ticket issuance, missing-session ticket rejection before room resolution, DO join after session revocation, exact-session typing and message fan-out, Pages gateway upgrades, and thread-local draft/async state.
- Cloudflare D1 Foundation run [#3822](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601822) passed Worker type-check, Better Auth/session integration checks, Wrangler preview/production bundle dry-runs, D1 schema/security invariants and **246/246 Worker tests**.
- CMI web CI [#3387](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601835), CMI frontend CI [#2005](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601850), and production workflow validation [#385](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601936) passed.
- Staff Temporary Credential Acceptance run [#502](https://github.com/Elgit4/PCG_Missions/actions/runs/48968601832) is still running its isolated local-D1 API/browser acceptance at the time this section was recorded. A separate validation step now configures an ephemeral local Durable Object and tests the real Pages-to-Worker-to-DO WebSocket handshake and a browser message write. This live browser check is not marked passed until the workflow completes.
- No remote preview or production D1 migration has been applied. No preview Worker has been deployed and no `CHAT_TICKET_SECRET_PREVIEW` secret has been provisioned. No production data, secrets, bindings, Durable Object configuration, Pages settings or deployment has been changed. Preview and production rollout remain separate approval gates.
