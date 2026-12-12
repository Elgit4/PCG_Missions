# PCG Missions Chat — Architecture Decision Superseded

**Status:** Superseded for the live-chat implementation.

The original Phase 1 proposal described D1-backed chat records and a later R2 attachment phase. Those storage choices are no longer the approved direction.

The current owner-directed architecture is documented in [PCG Chat KV Architecture](./PCG_CHAT_KV_ARCHITECTURE.md):

- Dedicated EU Workers KV namespace `CHAT_DATA` for chat records.
- Durable Objects for serialized writes, idempotency coordination, realtime rooms and ephemeral presence.
- Existing D1 retained only for Better Auth, staff identity, role/capability checks, branch context and team authorization.
- No R2, no chat attachments, no Supabase and no production rollout without explicit approval.

Do not use the D1 migration, D1 chat tables or R2 proposal in the historical implementation notes below as a release plan. The KV migration is being implemented on the isolated `feat/pcg-chat-kv-live` branch. See the linked KV architecture decision for the active data model, consistency constraints and release gates.
