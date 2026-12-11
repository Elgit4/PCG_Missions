# PCG Chat — Phase 1 Architecture and Security Foundation

**Status:** Phase 1 foundation in progress — architecture, D1 schema and migration gates committed to the feature branch  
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
- The Worker currently exports ordinary `fetch` and scheduled follow-up processing. The inspected Wrangler configuration has D1 and the private `EVENT_MEDIA` KV binding but no Durable Object binding or WebSocket room implementation.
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
- `chat_member`: conversation + branch + staff profile, membership role (`owner`, `admin`, `member`), join/leave timestamps, notification preference and last-read cursor. Use membership intervals; do not overwrite history on removal/rejoin.
- `chat_message`: ID, conversation + branch, sender profile, client idempotency key, plain-text body, optional same-conversation reply reference, created/edited/deleted timestamps and deletion actor. Add a unique sender/idempotency constraint and bounded body check.
- `chat_message_receipt`: message + recipient profile, delivered/read timestamps, unique per recipient/message. Receipt writes must require current membership.
- `chat_audit`: append-only metadata-only records for conversation creation, membership changes, moderation actions and administrative operations. No message body or private ministry narrative.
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

## 10. Phase 1 engineering and acceptance gates

Before Phase 2 UI/message rollout:
- [ ] Verify current main head, active migration ledger and preview D1 schema using read-only/isolated checks.
- [x] Add forward-only migration `0060_pcg_chat_foundation.sql` after 0059, including branch/team-bound group records; complete-chain SQLite and isolated preview replay are pending final CI.
- [x] Add chat capabilities and least-privilege role grants; migration tests assert the six-role grant matrix, with execution pending CI.
- [ ] Implement shared authorization helpers that derive staff identity from Better Auth and require active membership.
- [ ] Add Durable Object class/binding and short-lived join-ticket verification; keep it non-production until isolated acceptance passes.
- [ ] Add tests for anonymous access, inactive staff, expired password setup, missing branch, missing capability, cross-branch IDs, non-members, removed members, unauthorized member changes, direct-pair races and idempotency.
- [ ] Add tests that Durable Object fan-out cannot occur before successful D1 persistence and that reconnect history is sourced from D1.
- [ ] Verify no message bodies, tokens, cookies or personal visitor data enter logs/audit records.
- [ ] Validate preview Worker/Pages integration and mobile WebSocket reconnection before any production release.
- [ ] Obtain separate explicit approval for the guarded production migration/deployment workflow.

## 11. Current implementation status\n\nThe feature branch currently contains the architecture/security decision record, migration 0060, migration-chain and six-role grant tests, and schema-60 updates to the guarded preview/production release checks. These changes are source-only. No migration has been applied to preview or production D1, no Durable Object binding has been added to a deployed Worker, and no Cloudflare resource or production data has been changed.\n\n## 12. Explicit non-goals for Phase 1

No production migration/deployment, no live Cloudflare binding edits, no R2 provisioning, no SMS/email/push enablement, no channels, no voice/video calls, no E2EE claim, no public/member accounts, and no integration that bypasses existing contact/follow-up authorization.
