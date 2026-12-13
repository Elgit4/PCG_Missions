import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ChatCoordinator } from "../src/chat-coordinator.ts";

const secret = "pcg-chat-test-secret-with-at-least-32-characters";
class MemoryKV {
  values = new Map();
  staleMessageReads = false;
  staleMemberLists = false;
  async get(key) {
    if (this.staleMessageReads && key.includes(":message:")) return null;
    return this.values.get(key) ?? null;
  }
  async put(key, value) { this.values.set(key, value); }
  async list({ prefix = "", limit = 1000 } = {}) {
    let names = [...this.values.keys()].filter((key) => key.startsWith(prefix));
    // Simulate KV's eventual-consistency window for a just-added member.
    if (this.staleMemberLists && prefix.includes(":member:")) {
      names = names.filter((key) => !key.endsWith(":profile-0002"));
    }
    return { keys: names.sort().slice(0, limit).map((name) => ({ name })), list_complete: true };
  }
  async delete(key) { this.values.delete(key); }
}
function makeCoordinator() {
  const kv = new MemoryKV();
  const values = new Map();
  const state = { storage: {
    get: async (key) => values.get(key),
    put: async (key, value) => values.set(key, value),
    delete: async (key) => values.delete(key),
    transaction: async (callback) => callback({
      get: async (key) => values.get(key),
      put: async (key, value) => values.set(key, value),
      delete: async (key) => values.delete(key),
    }),
  } };
  const coordinator = new ChatCoordinator(state, { CHAT_DATA: kv, CHAT_TICKET_SECRET: secret });
  async function command(payload, signed = true) {
    const body = JSON.stringify({ ...payload, branch_id: "branch-0001" });
    const signature = createHmac("sha256", secret).update("coordinator:v1:" + body).digest("base64url");
    return coordinator.fetch(new Request("https://chat-coordinator.internal/internal/command", {
      method: "POST",
      headers: { "content-type": "application/json", ...(signed ? { "x-chat-coordinator-signature": signature } : {}) },
      body,
    }));
  }
  return { command, kv };
}
const conversation = {
  id: "conversation-0001", branch_id: "branch-0001", conversation_type: "direct",
  title: null, description: null, team_id: null, history_policy: "all_history",
  status: "active", created_by: "profile-0001", created_at: "2026-12-12T10:00:00.000Z",
  updated_at: "2026-12-12T10:00:00.000Z", last_message_at: null, last_sequence: 0,
};
const member = {
  conversation_id: conversation.id, branch_id: conversation.branch_id,
  profile_id: "profile-0001", member_role: "owner", joined_at: conversation.created_at,
  left_at: null, added_by: "profile-0001",
};
const append = (requestId, body = "Hello") => ({
  action: "append_message",
  message: {
    conversation_id: conversation.id, branch_id: conversation.branch_id,
    sender_profile_id: member.profile_id, client_request_id: requestId,
    body, reply_to_message_id: null,
  },
});
async function data(response) {
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.ok, true);
  return payload.data;
}

test("rejects unsigned commands before any KV write", async () => {
  const { command, kv } = makeCoordinator();
  const response = await command({ action: "put_conversation", conversation }, false);
  assert.equal(response.status, 401);
  assert.equal(kv.values.size, 0);
});

test("requires an active KV member before accepting a message", async () => {
  const { command, kv } = makeCoordinator();
  await data(await command({ action: "put_conversation", conversation }));
  const response = await command(append("request-key-00000001"));
  assert.equal(response.status, 409);
  assert.equal(kv.values.size, 1);
});

test("serializes concurrent messages, preserves idempotency and paginates ordered history", async () => {
  const { command, kv } = makeCoordinator();
  await data(await command({ action: "put_conversation", conversation }));
  await data(await command({ action: "put_member", member }));
  await data(await command({ action: "put_member", member: {
    ...member, profile_id: "profile-0002", member_role: "member",
  } }));
  const [firstResponse, secondResponse] = await Promise.all([
    command(append("request-key-00000001", "First")),
    command(append("request-key-00000002", "Second")),
  ]);
  const first = await data(firstResponse);
  const second = await data(secondResponse);
  assert.deepEqual([first.message.sequence, second.message.sequence].sort(), [1, 2]);

  // Simulate KV's documented eventual-consistency window immediately after
  // writes. Coordinator reads and idempotent retries must still see commits.
  kv.staleMessageReads = true;
  const retry = await data(await command(append("request-key-00000001", "Different body on retry")));
  assert.equal(retry.replayed, true);
  assert.equal(retry.message.id, first.message.id);
  assert.equal(retry.message.body, "First");
  const byId = await data(await command({
    action: "get_message", conversation_id: conversation.id, message_id: first.message.id,
  }));
  assert.equal(byId.body, "First");

  const history = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: "profile-0002", limit: 1,
  }));
  assert.equal(history.data.length, 1);
  assert.equal(history.has_more, true);
  const older = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: "profile-0002", limit: 1, cursor_id: history.data[0].id,
  }));
  assert.equal(older.data.length, 1);
  assert.equal(older.has_more, false);
  assert.notEqual(older.data[0].id, history.data[0].id);

  const unread = await data(await command({
    action: "unread_count", conversation_id: conversation.id, profile_id: "profile-0002",
  }));
  assert.equal(unread.unread_count, 2);
  const latest = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: "profile-0002", limit: 2,
  }));
  const read = await data(await command({
    action: "mark_read_through", conversation_id: conversation.id,
    profile_id: "profile-0002", message_id: latest.data[1].id,
    history_policy: "all_history",
  }));
  assert.equal(read.updated_receipts, 2);
  const afterRead = await data(await command({
    action: "unread_count", conversation_id: conversation.id, profile_id: "profile-0002",
  }));
  assert.equal(afterRead.unread_count, 0);
});

test("applies the per-staff message rate limit inside the serialized coordinator", async () => {
  const { command } = makeCoordinator();
  await data(await command({ action: "put_conversation", conversation }));
  await data(await command({ action: "put_member", member }));
  for (let index = 1; index <= 40; index += 1) {
    const requestId = "rate-request-" + String(index).padStart(4, "0");
    await data(await command(append(requestId, "Message " + index)));
  }
  const limited = await command(append("rate-request-0041", "Too many"));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "CHAT_RATE_LIMITED");
});


test("new members only read post-join messages, pins and unread counts", async () => {
  const { command, kv } = makeCoordinator();
  await data(await command({ action: "put_conversation", conversation }));
  await data(await command({ action: "put_member", member }));

  const beforeJoin = (await data(await command(append("history-before-join-0001", "Before join")))).message;
  await data(await command({
    action: "toggle_pin", conversation_id: conversation.id,
    message_id: beforeJoin.id, profile_id: member.profile_id, pinned: true,
  }));

  const lateMember = {
    ...member, profile_id: "profile-0002", member_role: "member",
    // The coordinator must calculate the boundary; it does not trust this value.
    joined_sequence: 1,
  };
  const added = await data(await command({ action: "put_member", member: lateMember }));
  assert.equal(added.joined_sequence, beforeJoin.sequence + 1);

  // Simulate a just-added KV member not yet appearing in list operations.
  // The strongly ordered Durable Object membership snapshot must be used by
  // list_members and unread fan-out until KV converges.
  kv.staleMemberLists = true;
  const immediateMembers = await data(await command({
    action: "list_members", conversation_id: conversation.id,
  }));
  assert.ok(immediateMembers.some((item) => item.profile_id === lateMember.profile_id));
  const immediateConversations = await data(await command({
    action: "list_conversations", profile_id: lateMember.profile_id,
  }));
  assert.deepEqual(immediateConversations.map((item) => item.conversation.id), [conversation.id]);

  const preJoinHistory = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: lateMember.profile_id, limit: 20,
  }));
  assert.deepEqual(preJoinHistory.data, []);
  assert.equal(preJoinHistory.has_more, false);

  const preJoinPins = await data(await command({
    action: "list_pins", conversation_id: conversation.id, profile_id: lateMember.profile_id,
  }));
  assert.deepEqual(preJoinPins, []);

  const hiddenReaction = await command({
    action: "toggle_reaction", conversation_id: conversation.id,
    message_id: beforeJoin.id, profile_id: lateMember.profile_id, emoji: "🙏",
  });
  assert.equal(hiddenReaction.status, 409);

  const hiddenSave = await command({
    action: "toggle_saved", conversation_id: conversation.id,
    message_id: beforeJoin.id, profile_id: lateMember.profile_id, saved: true,
  });
  assert.equal(hiddenSave.status, 409);

  const afterJoin = (await data(await command(append("history-after-join-0002", "After join")))).message;
  const visibleHistory = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: lateMember.profile_id, limit: 20,
  }));
  assert.deepEqual(visibleHistory.data.map((item) => item.id), [afterJoin.id]);

  const unread = await data(await command({
    action: "unread_count", conversation_id: conversation.id, profile_id: lateMember.profile_id,
  }));
  assert.equal(unread.unread_count, 1);
});

test("a rejoined member cannot replay or inspect any pre-rejoin message surface", async () => {
  const { command } = makeCoordinator();
  await data(await command({ action: "put_conversation", conversation }));
  await data(await command({ action: "put_member", member }));
  const secondMember = { ...member, profile_id: "profile-0002", member_role: "member" };
  await data(await command({ action: "put_member", member: secondMember }));

  const prior = (await data(await command(append("rejoin-history-key-0001", "Private before leaving")))).message;
  const fromOtherMember = (await data(await command({
    action: "append_message",
    message: {
      conversation_id: conversation.id, branch_id: conversation.branch_id,
      sender_profile_id: secondMember.profile_id, client_request_id: "rejoin-other-message-0001",
      body: "A message and receipt from before rejoining", reply_to_message_id: null,
    },
  }))).message;

  const read = await data(await command({
    action: "mark_read_through", conversation_id: conversation.id,
    profile_id: member.profile_id, message_id: fromOtherMember.id,
  }));
  assert.equal(read.updated_receipts, 1);
  await data(await command({
    action: "toggle_reaction", conversation_id: conversation.id,
    profile_id: member.profile_id, message_id: fromOtherMember.id, emoji: "🙏",
  }));
  await data(await command({
    action: "toggle_pin", conversation_id: conversation.id,
    profile_id: member.profile_id, message_id: fromOtherMember.id, pinned: true,
  }));
  await data(await command({
    action: "toggle_saved", conversation_id: conversation.id,
    profile_id: member.profile_id, message_id: fromOtherMember.id, saved: true,
  }));

  const departed = await data(await command({
    action: "put_member",
    member: { ...member, left_at: "2026-12-13T10:00:00.000Z" },
  }));
  assert.equal(departed.left_at, "2026-12-13T10:00:00.000Z");

  const rejoined = await data(await command({
    action: "put_member",
    member: { ...member, joined_at: "2026-12-13T10:01:00.000Z", left_at: null },
  }));
  assert.equal(rejoined.joined_sequence, fromOtherMember.sequence + 1);

  const replay = await command(append("rejoin-history-key-0001", "Attempted historical replay"));
  assert.equal(replay.status, 409);

  const hidden = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: member.profile_id, limit: 20,
  }));
  assert.deepEqual(hidden.data, []);

  for (const action of ["list_reactions", "list_pins", "list_saved"]) {
    const result = await data(await command({
      action, conversation_id: conversation.id, profile_id: member.profile_id,
    }));
    assert.deepEqual(result, [], action + " exposed a pre-rejoin record");
  }
  const hiddenReceipt = await command({
    action: "get_receipt", conversation_id: conversation.id,
    profile_id: member.profile_id, message_id: fromOtherMember.id,
  });
  assert.equal(hiddenReceipt.status, 409);

  const postRejoin = (await data(await command({
    action: "append_message",
    message: {
      conversation_id: conversation.id, branch_id: conversation.branch_id,
      sender_profile_id: secondMember.profile_id, client_request_id: "rejoin-after-message-0001",
      body: "Visible after rejoining", reply_to_message_id: null,
    },
  }))).message;
  const visible = await data(await command({
    action: "list_messages", conversation_id: conversation.id,
    profile_id: member.profile_id, limit: 20,
  }));
  assert.deepEqual(visible.data.map((item) => item.id), [postRejoin.id]);
  const postRejoinUnread = await data(await command({
    action: "unread_count", conversation_id: conversation.id, profile_id: member.profile_id,
  }));
  assert.equal(postRejoinUnread.unread_count, 1);
});
