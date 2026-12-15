import test from "node:test";
import assert from "node:assert/strict";
import { ChatCoordinator } from "../src/chat-coordinator.ts";
import { latestMessagePreview } from "../src/chat-kv-api.ts";

const secret = "pcg-chat-test-secret-with-at-least-32-characters";
const branch = "branch-0001";
const at = "2026-12-13T10:00:00.000Z";

function environment() {
  const kv = new Map();
  const values = new Map();
  const storage = {
    get: async (key) => values.get(key),
    put: async (key, value) => values.set(key, value),
    delete: async (key) => values.delete(key),
    transaction: async (callback) => callback(storage),
  };
  const CHAT_DATA = {
    get: async (key) => kv.get(key) ?? null,
    put: async (key, value) => kv.set(key, value),
    delete: async (key) => kv.delete(key),
    list: async ({ prefix = "" } = {}) => ({
      keys: [...kv.keys()].filter((key) => key.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true,
    }),
  };
  const coordinator = new ChatCoordinator({ storage }, { CHAT_DATA, CHAT_TICKET_SECRET: secret });
  return {
    CHAT_DATA, CHAT_TICKET_SECRET: secret, coordinator,
    CHAT_COORDINATORS: { idFromName: (name) => name, get: () => ({ fetch: (request) => coordinator.fetch(request) }) },
  };
}
async function run(env, command) {
  const { createHmac } = await import("node:crypto");
  const body = JSON.stringify({ ...command, branch_id: branch });
  const signature = createHmac("sha256", secret).update("coordinator:v1:" + body).digest("base64url");
  const response = await env.coordinator.fetch(new Request("https://chat-coordinator.internal/internal/command", {
    method: "POST", headers: { "content-type": "application/json", "x-chat-coordinator-signature": signature }, body,
  }));
  const payload = await response.json();
  assert.equal(payload.ok, true, JSON.stringify(payload));
  return payload.data;
}
const conversation = {
  id: "conversation-0001", branch_id: branch, conversation_type: "group", title: "Welcome", description: null,
  team_id: null, history_policy: "from_joined_at", status: "active", created_by: "profile-0001",
  created_at: at, updated_at: at, last_message_at: null, last_sequence: 0,
};
const member = (profileId) => ({
  conversation_id: conversation.id, branch_id: branch, profile_id: profileId, member_role: "member",
  joined_at: at, joined_sequence: 1, left_at: null, added_by: "profile-0001",
});
const send = (env, body) => run(env, { action: "append_message", message: {
  conversation_id: conversation.id, branch_id: branch, sender_profile_id: "profile-0001",
  client_request_id: "request-" + "x".repeat(16) + body.length, body, reply_to_message_id: null,
} });

test("inbox preview returns the newest visible message, trimmed", async () => {
  const env = environment();
  await run(env, { action: "put_conversation", conversation });
  const stored = await run(env, { action: "put_member", member: member("profile-0001") });
  assert.equal(await latestMessagePreview(env, branch, conversation, stored), null);
  await send(env, "first");
  await send(env, "🙏".repeat(200));
  const preview = await latestMessagePreview(env, branch, conversation, stored);
  assert.equal(Array.from(preview.body).length, 140);
  assert.equal(preview.sender_profile_id, "profile-0001");
});

test("a later joiner gets no preview of earlier history, and non-members get none", async () => {
  const env = environment();
  await run(env, { action: "put_conversation", conversation });
  await run(env, { action: "put_member", member: member("profile-0001") });
  await send(env, "before you joined");
  const late = await run(env, { action: "put_member", member: member("profile-0002") });
  assert.equal(await latestMessagePreview(env, branch, conversation, late), null);
  assert.equal(await latestMessagePreview(env, branch, conversation, member("profile-0009")), null);
});
