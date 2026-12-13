import test from "node:test";
import assert from "node:assert/strict";
import { ChatKvStore, canMemberReadChatMessage } from "../src/chat-kv-store.ts";

class MemoryKV {
  values = new Map();
  async get(key) { return this.values.get(key) ?? null; }
  async put(key, value) { this.values.set(key, value); }
  async list({ prefix = "", limit = 1000 } = {}) {
    return { keys: [...this.values.keys()].filter((key) => key.startsWith(prefix))
      .sort().slice(0, limit).map((name) => ({ name })), list_complete: true };
  }
  async delete(key) { this.values.delete(key); }
}

const fixture = (sequence, requestId, body) => ({
  id: "message_" + String(sequence).padStart(4, "0"),
  conversation_id: "conversation_01",
  branch_id: "branch_0001",
  sender_profile_id: "profile_0001",
  client_request_id: requestId,
  sequence,
  body,
  reply_to_message_id: null,
  created_at: new Date(Date.UTC(2026, 11, 12, 10, sequence)).toISOString(),
  edited_at: null,
  deleted_at: null,
});

test("KV message writes are idempotent for the same sender and client request key", async () => {
  const store = new ChatKvStore(new MemoryKV());
  const first = await store.putMessage(fixture(1, "request-key-000001", "Hello"));
  const retry = await store.putMessage(fixture(2, "request-key-000001", "Duplicate"));
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(retry.message.id, first.message.id);
  assert.equal(retry.message.body, "Hello");
});

test("message history is ordered by coordinator sequence, not KV key order", async () => {
  const store = new ChatKvStore(new MemoryKV());
  await store.putMessage(fixture(3, "request-key-000003", "Third"));
  await store.putMessage(fixture(1, "request-key-000001", "First"));
  await store.putMessage(fixture(2, "request-key-000002", "Second"));
  const page = await store.listMessages("branch_0001", "conversation_01", 3);
  assert.deepEqual(page.map((message) => message.sequence), [1, 2, 3]);
  assert.deepEqual(page.map((message) => message.body), ["First", "Second", "Third"]);
});

test("branch and conversation prefixes isolate records", async () => {
  const kv = new MemoryKV();
  const store = new ChatKvStore(kv);
  await store.putConversation({
    id: "conversation_01", branch_id: "branch_0001", conversation_type: "direct",
    title: null, description: null, team_id: null, history_policy: "all_history",
    status: "active", created_by: "profile_0001", created_at: "2026-12-12T10:00:00.000Z",
    updated_at: "2026-12-12T10:00:00.000Z", last_message_at: null, last_sequence: 0,
  });
  assert.ok(await store.getConversation("branch_0001", "conversation_01"));
  assert.equal(await store.getConversation("branch_0002", "conversation_01"), null);
});

test("invalid identifiers and out-of-range history limits fail closed", async () => {
  const store = new ChatKvStore(new MemoryKV());
  await assert.rejects(() => store.getConversation("../branch", "conversation_01"), /Invalid branch ID/);
  await assert.rejects(() => store.listMessages("branch_0001", "conversation_01", 101), /Invalid page size/);
  await assert.rejects(() => store.putMessage(fixture(1, "short", "Hello")), /Invalid idempotency key/);
});


test("shared membership history boundary excludes pre-join messages from every delivery surface", () => {
  const member = {
    conversation_id: "conversation_01",
    branch_id: "branch_0001",
    profile_id: "profile_0002",
    member_role: "member",
    joined_at: "2026-12-12T10:00:00.000Z",
    joined_sequence: 4,
    left_at: null,
    added_by: "profile_0001",
  };
  assert.equal(canMemberReadChatMessage(member, {
    sequence: 3, created_at: "2026-12-12T10:03:00.000Z",
  }), false);
  assert.equal(canMemberReadChatMessage(member, {
    sequence: 4, created_at: "2026-12-12T09:59:00.000Z",
  }), true);

  const legacyMember = { ...member, joined_sequence: undefined };
  assert.equal(canMemberReadChatMessage(legacyMember, {
    sequence: 99, created_at: "2026-12-12T09:59:59.999Z",
  }), false);
  assert.equal(canMemberReadChatMessage(legacyMember, {
    sequence: 1, created_at: "2026-12-12T10:00:00.000Z",
  }), true);
});
