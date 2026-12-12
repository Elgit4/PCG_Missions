# PCG Missions Chat — KV Persistence Decision

**Status:** Implementation branch in progress  
**Scope:** Staff-only live text chat  
**Storage:** Dedicated EU Workers KV namespace for chat records; existing D1 remains the identity, staff-role, capability and branch source of truth.  
**Realtime:** Cloudflare Durable Objects.  
**Attachments:** Not supported in this release. No R2 binding or bucket.

## Non-negotiable boundaries

- Reuse the existing Better Auth session, staff profile, active role assignments, capability catalogue and branch resolver.
- Every operation must verify current staff status, active branch, `chat.use` and active conversation membership. Group operations additionally require the existing group capabilities and owner/admin policy.
- D1 remains authoritative for identity and authorization facts only. Chat conversation, membership, message, read-state, idempotency and chat-audit records must not be written to D1.
- Chat records must use a dedicated `CHAT_DATA` KV namespace. Never reuse `EVENT_MEDIA`, which is reserved for private event-flyer media.
- Durable Objects coordinate ordered writes, idempotency, live room membership, typing and fan-out. They are not an alternate public API and must not trust client-supplied identities.
- Do not use R2, Supabase, external messaging services, or production KV bindings for this work.
- No public self-registration, anonymous sockets, public chat URLs, attachments, voice/video calls or message content in logs.

## KV consistency and data model

Workers KV is eventually consistent across locations and does not provide multi-key transactions. Therefore it must not be treated as a relational database or used for read-modify-write counters from concurrent requests.

The implementation must:
1. Route every conversation mutation through a deterministic Durable Object coordinator before writing records to KV.
2. Use deterministic branch-scoped conversation identifiers for direct threads, derived from the branch and sorted pair of staff profile IDs, so concurrent direct-thread creation converges on one record.
3. Use immutable message keys containing a server-generated sequence and message ID; do not overwrite message bodies to implement retries.
4. Store idempotency records separately and have the Durable Object serialize the idempotency check, sequence allocation and KV write.
5. Store membership intervals and immutable metadata-only audit entries; removed members lose access immediately even if an edge KV replica is stale.
6. Keep a bounded Durable Object index/cache for immediate read-after-write behavior and use KV list/prefix reads for durable reconstruction and paginated history. Never expose KV keys or accept them from clients.
7. Fail closed when the coordinator or KV persistence is unavailable. A message is not acknowledged or broadcast until the KV write has succeeded.
8. Recover after a Durable Object restart by reconstructing its message index from paginated KV listings; test stale reads, retries, concurrent sends, pagination and restart recovery explicitly.
9. Keep unread counters, sequence allocation, message-index pointers and rate-limit buckets as non-content coordination metadata in the branch Durable Object's SQLite storage. Message bodies and canonical chat records remain in KV.
10. Enforce serialized per-staff rate limits: 40 messages per minute, 5 group creations per hour and 20 member additions per hour. Message bodies are limited to 4,000 Unicode code points.

The Durable Object is the serialization point for each branch's chat namespace. Conversation-level room objects remain responsible for WebSocket fan-out only. The branch coordinator must be used for conversation creation, membership mutation, message sequence/idempotency and authoritative read authorization. This avoids relying on KV's eventual list ordering for correctness.

## KV key layout

All keys are internal, versioned and branch-scoped:
- `pcg-chat:v1:branch:<branchId>:conversation:<conversationId>`
- `pcg-chat:v1:branch:<branchId>:conversation-index:<profileId>:<conversationId>`
- `pcg-chat:v1:branch:<branchId>:member:<conversationId>:<profileId>`
- `pcg-chat:v1:branch:<branchId>:message:<conversationId>:<zero-padded-sequence>:<messageId>`
- `pcg-chat:v1:branch:<branchId>:idempotency:<conversationId>:<profileId>:<clientRequestId>`
- `pcg-chat:v1:branch:<branchId>:receipt:<conversationId>:<messageId>:<profileId>`
- `pcg-chat:v1:branch:<branchId>:audit:<conversationId>:<timestamp>:<eventId>`

The API accepts opaque IDs, never arbitrary KV keys or prefixes. Validate IDs before constructing keys. Use KV metadata/expiration only for bounded ephemeral records; canonical conversation and message history must not expire silently.

## Message lifecycle

1. Browser creates a cryptographically random idempotency key and renders a pending message.
2. Worker resolves the Better Auth session and current staff/branch capability context.
3. Worker sends the validated operation to the branch coordinator; the client cannot select a Durable Object ID.
4. Coordinator revalidates membership and serializes idempotency check, sequence assignment and KV persistence.
5. Only after KV persistence succeeds does the Worker acknowledge the canonical message.
6. Worker forwards the committed event to the conversation room; the room sends only to currently authorized sockets.
7. Reconnect and history pagination recover from KV using the coordinator's ordered index.
8. A retry with the same idempotency key returns the original canonical message without duplicating it.

## Release controls

- The preview-only EU namespace is `CHAT_DATA`; production has no `CHAT_DATA` binding.
- The existing D1 schema and production data are not migrated or modified for chat.
- Keep production Durable Object and chat namespace bindings absent until the owner explicitly approves a guarded release.
- Preview acceptance must cover two real authorized staff sessions, direct/group messaging, duplicate retry, simultaneous sends, membership revocation, branch isolation, read receipts, socket reconnect, restart recovery and mobile browser behavior.


## Legacy preview database note

The existing non-production migration-test D1 database may retain tables created by an earlier D1 chat prototype. This branch does not read or write those legacy chat tables, and migration 0060 does not create them on a fresh schema. They are intentionally not dropped as part of this implementation; cleanup requires a separate data-retention review. Production data and schema have not been changed.


## Preview release trigger

The repository default-branch Cloudflare preview workflow is configured to run for `feat/pcg-chat-kv-live`. It deploys only the isolated non-production Worker and Pages preview; it does not deploy or mutate production resources.
