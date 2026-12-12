import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ChatRoom } from "../src/chat-room.ts";
import { ChatKvStore } from "../src/chat-kv-store.ts";
import { ChatCoordinator } from "../src/chat-coordinator.ts";

const secret = "pcg-chat-test-secret-with-at-least-32-characters";
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (prefix, body) => createHmac("sha256", secret).update(prefix + body).digest("base64url");
const signTicket = (payload) => {
  const encoded = encode(payload);
  return encoded + "." + sign("ticket:v1:", encoded);
};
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
const conversation = {
  id: "conversation-123", branch_id: "branch-123", conversation_type: "direct",
  title: null, description: null, team_id: null, history_policy: "all_history",
  status: "active", created_by: "profile-current", created_at: "2026-12-12T10:00:00.000Z",
  updated_at: "2026-12-12T10:00:00.000Z", last_message_at: null, last_sequence: 0,
};
const membership = (profileId, leftAt = null) => ({
  conversation_id: conversation.id, branch_id: conversation.branch_id, profile_id: profileId,
  member_role: profileId === "profile-current" ? "owner" : "member",
  joined_at: "2026-12-12T10:00:00.000Z", left_at: leftAt, added_by: "profile-current",
});
const makeSocket = (profileId, sessionId = "session-" + profileId + "-123456") => ({
  sent: [], closed: [],
  deserializeAttachment: () => ({
    conversationId: conversation.id, branchId: conversation.branch_id, profileId, sessionId,
  }),
  send(value) { this.sent.push(value); },
  close(code, reason) { this.closed.push({ code, reason }); },
});
async function makeRoom({ activeSessions = new Set(), sockets = [], seed = true } = {}) {
  const kv = new MemoryKV();
  const store = new ChatKvStore(kv);
  if (seed) await store.putConversation(conversation);
  const coordinatorValues = new Map();
  const coordinatorState = { storage: {
    get: async (key) => coordinatorValues.get(key),
    put: async (key, value) => coordinatorValues.set(key, value),
    delete: async (key) => coordinatorValues.delete(key),
    transaction: async (callback) => callback({
      get: async (key) => coordinatorValues.get(key),
      put: async (key, value) => coordinatorValues.set(key, value),
      delete: async (key) => coordinatorValues.delete(key),
    }),
  } };
  const coordinator = new ChatCoordinator(coordinatorState, { CHAT_DATA: kv, CHAT_TICKET_SECRET: secret });
  const calls = [];
  const stateValues = new Map();
  const state = {
    storage: {
      transaction: async (callback) => callback({
        get: async (key) => stateValues.get(key),
        put: async (key, value) => stateValues.set(key, value),
      }),
      getAlarm: async () => null,
      setAlarm: async () => undefined,
      list: async () => new Map(),
      delete: async () => undefined,
    },
    getWebSockets: () => sockets,
    acceptWebSocket: () => undefined,
  };
  const env = {
    CHAT_TICKET_SECRET: secret,
    CHAT_COORDINATORS: {
      idFromName: (name) => name,
      get: () => ({ fetch: (request) => coordinator.fetch(request) }),
    },
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return { first: async () => {
              calls.push({ sql, values });
              if (!sql.includes("JOIN session auth_session")) return { ok: 1 };
              return activeSessions.has(values[0]) ? { ok: 1 } : null;
            } };
          },
        };
      },
    },
  };
  async function command(payload) {
    const body = JSON.stringify({ ...payload, branch_id: conversation.branch_id });
    const signature = sign("coordinator:v1:", body);
    return coordinator.fetch(new Request("https://chat-coordinator.internal/internal/command", {
      method: "POST", headers: { "content-type": "application/json", "x-chat-coordinator-signature": signature }, body,
    }));
  }
  return { room: new ChatRoom(state, env), store, calls, command };
}
const ticket = (profileId = "profile-current", sessionId = "session-" + profileId + "-123456", exp = Math.floor(Date.now() / 1000) + 60) =>
  signTicket({ aud: "pcg-chat-room", conversation_id: conversation.id, branch_id: conversation.branch_id,
    profile_id: profileId, session_id: sessionId, exp, nonce: "nonce-" + profileId + "-" + exp });
const joinRequest = (value) => new Request("https://chat-room.internal/join" +
  (value ? "?ticket=" + encodeURIComponent(value) : ""), { headers: { Upgrade: "websocket" } });

test("rejects missing and unsigned socket tickets without reading membership", async () => {
  const { room, calls } = await makeRoom();
  assert.equal((await room.fetch(joinRequest(""))).status, 401);
  assert.equal((await room.fetch(joinRequest(encode({ aud: "pcg-chat-room" }) + ".invalid"))).status, 401);
  assert.equal(calls.length, 0);
});

test("rejects expired signed socket tickets before reading KV or D1 membership", async () => {
  const { room, calls } = await makeRoom();
  assert.equal((await room.fetch(joinRequest(ticket("profile-current", "session-profile-current-123456",
    Math.floor(Date.now() / 1000) - 1)))).status, 401);
  assert.equal(calls.length, 0);
});

test("rejects a signed ticket when the conversation or active KV membership is absent", async () => {
  const { room, calls } = await makeRoom({ seed: false });
  assert.equal((await room.fetch(joinRequest(ticket()))).status, 401);
  assert.equal(calls.length, 0);
});

test("checks the exact Better Auth session after confirming KV membership", async () => {
  const { room, store, calls } = await makeRoom();
  await store.putMember(membership("profile-current"));
  assert.equal((await room.fetch(joinRequest(ticket("profile-current", "session-revoked-123456")))).status, 401);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].sql.includes("auth_session.id=?"));
  assert.ok(calls[0].sql.includes("auth_session.userId=sp.auth_user_id"));
  assert.ok(calls[0].values.includes("session-revoked-123456"));
});

test("typing events exclude revoked KV memberships and revoked Better Auth sessions", async () => {
  const sender = makeSocket("profile-current");
  const activePeer = makeSocket("profile-active");
  const removedPeer = makeSocket("profile-removed");
  const stalePeer = makeSocket("profile-stale", "session-profile-stale-revoked-123456");
  const { room, store } = await makeRoom({ activeSessions: new Set([
    "session-profile-current-123456", "session-profile-active-123456",
  ]), sockets: [sender, activePeer, removedPeer, stalePeer] });
  await store.putMember(membership("profile-current"));
  await store.putMember(membership("profile-active"));
  await store.putMember(membership("profile-removed", "2026-12-12T11:00:00.000Z"));
  await store.putMember(membership("profile-stale"));
  await room.webSocketMessage(sender, JSON.stringify({ type: "typing", active: true }));
  assert.equal(activePeer.sent.length, 1);
  assert.equal(JSON.parse(activePeer.sent[0]).type, "typing");
  assert.deepEqual(removedPeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.deepEqual(stalePeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
});

test("message broadcasts require canonical KV persistence and each socket's exact session", async () => {
  const current = makeSocket("profile-current");
  const activePeer = makeSocket("profile-peer");
  const stalePeer = makeSocket("profile-peer", "session-peer-revoked-123456");
  const removed = makeSocket("profile-removed");
  const { room, store, command } = await makeRoom({ activeSessions: new Set([
    "session-profile-current-123456", "session-profile-peer-123456",
  ]), sockets: [current, activePeer, stalePeer, removed] });
  await store.putMember(membership("profile-current"));
  await store.putMember(membership("profile-peer"));
  await store.putMember(membership("profile-removed", "2026-12-12T11:00:00.000Z"));
  const message = {
    id: "message-123", conversation_id: conversation.id, branch_id: conversation.branch_id,
    sender_profile_id: "profile-current", client_request_id: "request-key-00000001",
    sequence: 1, body: "A persisted chat message", reply_to_message_id: null,
    created_at: "2026-12-12T11:00:00.000Z", edited_at: null, deleted_at: null,
  };
  const committed = await command({ action: "append_message", message: {
    conversation_id: conversation.id, branch_id: conversation.branch_id,
    sender_profile_id: "profile-current", client_request_id: message.client_request_id,
    body: message.body, reply_to_message_id: null,
  } });
  const committedPayload = await committed.json();
  assert.equal(committed.status, 200);
  const canonicalMessage = committedPayload.data.message;
  const body = JSON.stringify({ type: "message", conversation_id: conversation.id, message: canonicalMessage });
  const response = await room.fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-internal-signature": sign("broadcast:v1:", body) },
    body,
  }));
  assert.equal(response.status, 200);
  assert.equal(current.sent.length, 1);
  assert.equal(activePeer.sent.length, 1);
  assert.equal(stalePeer.sent.length, 0);
  assert.deepEqual(stalePeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(removed.sent.length, 0);
  assert.deepEqual(removed.closed, [{ code: 1008, reason: "Membership revoked" }]);
});

test("signed membership revocation closes only the matching participant sockets", async () => {
  const target = makeSocket("profile-removed");
  const peer = makeSocket("profile-active");
  const { room } = await makeRoom({ sockets: [target, peer] });
  const body = JSON.stringify({ conversation_id: conversation.id, branch_id: conversation.branch_id, profile_id: "profile-removed" });
  const response = await room.fetch(new Request("https://chat-room.internal/internal/revoke", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-revoke-signature": sign("revoke:v1:", body) },
    body,
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(target.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(peer.closed.length, 0);
});

test("rejects unsigned internal broadcast before checking KV or sessions", async () => {
  const { room, calls } = await makeRoom();
  const response = await room.fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-internal-signature": "invalid" },
    body: JSON.stringify({ type: "message", conversation_id: conversation.id, message: {} }),
  }));
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});
