import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ChatRoom } from "../src/chat-room.ts";

const secret = "pcg-chat-test-secret-with-at-least-32-characters";
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const signTicket = (payload) => {
  const encoded = encode(payload);
  const signature = createHmac("sha256", secret).update("ticket:v1:" + encoded).digest("base64url");
  return encoded + "." + signature;
};
const makeRoom = ({ first = async () => null, all = async () => ({ results: [] }), sockets = [] } = {}) => {
  let dbCalls = 0;
  let lastFirstSql = "";
  let lastFirstValues = [];
  const state = {
    storage: {
      transaction: async (callback) => callback({
        get: async () => undefined,
        put: async () => undefined,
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
    DB: {
      prepare(sql) {
        dbCalls += 1;
        let values = [];
        return {
          bind(...nextValues) { values = nextValues; return this; },
          first: async () => {
            lastFirstSql = sql;
            lastFirstValues = values;
            return first(sql, values);
          },
          all: async () => all(sql, values),
          run: async () => ({ success: true, meta: { changes: 0 } }),
        };
      },
      batch: async () => [],
    },
  };
  return {
    room: new ChatRoom(state, env),
    getDbCalls: () => dbCalls,
    getLastFirst: () => ({ sql: lastFirstSql, values: lastFirstValues }),
  };
};
const joinRequest = (ticket) => new Request(
  "https://chat-room.internal/join" + (ticket ? "?ticket=" + encodeURIComponent(ticket) : ""),
  { headers: { Upgrade: "websocket" } },
);

test("rejects a missing or unsigned chat socket ticket before querying D1", async () => {
  const { room, getDbCalls } = makeRoom();
  const missing = await room.fetch(joinRequest(""));
  const unsigned = await room.fetch(joinRequest(encode({ aud: "pcg-chat-room" }) + ".invalid"));
  assert.equal(missing.status, 401);
  assert.equal(unsigned.status, 401);
  assert.equal(getDbCalls(), 0);
});

test("rejects an expired signed socket ticket before querying membership", async () => {
  const { room, getDbCalls } = makeRoom();
  const ticket = signTicket({
    aud: "pcg-chat-room", conversation_id: "conversation-123",
    branch_id: "branch-123", profile_id: "profile-123", session_id: "session-valid-123456",
    exp: Math.floor(Date.now() / 1000) - 1, nonce: "nonce-expired",
  });
  const response = await room.fetch(joinRequest(ticket));
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 0);
});

test("rejects a valid signed ticket when current D1 membership is absent", async () => {
  const { room, getDbCalls } = makeRoom({ first: async () => null });
  const ticket = signTicket({
    aud: "pcg-chat-room", conversation_id: "conversation-123",
    branch_id: "branch-123", profile_id: "profile-123", session_id: "session-valid-123456",
    exp: Math.floor(Date.now() / 1000) + 60, nonce: "nonce-no-member",
  });
  const response = await room.fetch(joinRequest(ticket));
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 1);
});

test("rejects an unsigned internal broadcast before reading conversation membership", async () => {
  const { room, getDbCalls } = makeRoom();
  const response = await room.fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-internal-signature": "invalid" },
    body: JSON.stringify({ type: "message", conversation_id: "conversation-123", message: { id: "message-123" } }),
  }));
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 0);
});


test("typing events exclude members with revoked memberships and sockets from revoked sessions", async () => {
  const makeSocket = (profileId, sessionId = "session-" + profileId + "-123456") => ({
    sent: [],
    closed: [],
    deserializeAttachment: () => ({
      conversationId: "conversation-123",
      branchId: "branch-123",
      profileId,
      sessionId,
    }),
    send(value) { this.sent.push(value); },
    close(code, reason) { this.closed.push({ code, reason }); },
  });
  const sender = makeSocket("profile-sender");
  const activePeer = makeSocket("profile-active");
  const removedPeer = makeSocket("profile-removed");
  const peerWithRevokedSession = makeSocket("profile-session-revoked");
  const { room } = makeRoom({
    first: async (sql, values) => {
      if (sql.includes("JOIN session auth_session")) {
        return values[0] === "session-profile-sender-123456" ? { ok: 1 } : null;
      }
      return { ok: 1 };
    },
    all: async () => ({ results: [
      { staff_profile_id: "profile-sender", branch_id: "branch-123", session_id: "session-profile-sender-123456" },
      { staff_profile_id: "profile-active", branch_id: "branch-123", session_id: "session-profile-active-123456" },
      // The profile still has another valid login, but this socket's older
      // session was revoked by sign-out/password reset and must not receive events.
      { staff_profile_id: "profile-session-revoked", branch_id: "branch-123", session_id: "session-new-after-reset-123456" },
    ] }),
    sockets: [sender, activePeer, removedPeer, peerWithRevokedSession],
  });

  await room.webSocketMessage(sender, JSON.stringify({ type: "typing", active: true }));

  assert.equal(activePeer.sent.length, 1);
  assert.equal(JSON.parse(activePeer.sent[0]).type, "typing");
  assert.equal(removedPeer.sent.length, 0);
  assert.deepEqual(removedPeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(peerWithRevokedSession.sent.length, 0);
  assert.deepEqual(peerWithRevokedSession.closed, [{ code: 1008, reason: "Membership revoked" }]);
});


test("rejects a signed socket ticket at the exact expiry second before querying membership", async () => {
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  try {
    const { room, getDbCalls } = makeRoom();
    const ticket = signTicket({
      aud: "pcg-chat-room", conversation_id: "conversation-123",
      branch_id: "branch-123", profile_id: "profile-123", session_id: "session-valid-123456",
      exp: 1_800_000_000, nonce: "nonce-exact-expiry",
    });
    const response = await room.fetch(joinRequest(ticket));
    assert.equal(response.status, 401);
    assert.equal(getDbCalls(), 0);
  } finally {
    Date.now = originalNow;
  }
});


test("socket join rejects a ticket after its exact Better Auth session is revoked", async () => {
  const { room, getDbCalls, getLastFirst } = makeRoom({
    first: async (sql) => sql.includes("JOIN session auth_session") ? null : { ok: 1 },
  });
  const ticket = signTicket({
    aud: "pcg-chat-room",
    conversation_id: "conversation-123",
    branch_id: "branch-123",
    profile_id: "profile-123",
    session_id: "session-revoked-123456",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce: "nonce-session-revoked",
  });
  const response = await room.fetch(joinRequest(ticket));
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 1);
  const query = getLastFirst();
  assert.ok(query.sql.includes("JOIN session auth_session"));
  assert.ok(query.sql.includes("auth_session.id=?"));
  assert.ok(query.sql.includes("auth_session.userId=sp.auth_user_id"));
  assert.ok(query.sql.includes("auth_session.expiresAt>?"));
  assert.ok(query.values.includes("session-revoked-123456"));
  assert.ok(query.values.some((value) => typeof value === "number" && value > 0));
});


test("message broadcasts are limited to the exact live Better Auth session", async () => {
  const makeSocket = (profileId, sessionId) => ({
    sent: [],
    closed: [],
    deserializeAttachment: () => ({
      conversationId: "conversation-123",
      branchId: "branch-123",
      profileId,
      sessionId,
    }),
    send(value) { this.sent.push(value); },
    close(code, reason) { this.closed.push({ code, reason }); },
  });
  const currentMember = makeSocket("profile-current", "session-current-123456");
  const activePeer = makeSocket("profile-peer", "session-peer-123456");
  const stalePeer = makeSocket("profile-peer", "session-peer-revoked-123456");
  const removedMember = makeSocket("profile-removed", "session-removed-123456");
  const { room } = makeRoom({
    all: async (sql) => sql.includes("auth_session.id AS session_id") ? ({ results: [
      { staff_profile_id: "profile-current", branch_id: "branch-123", session_id: "session-current-123456" },
      { staff_profile_id: "profile-peer", branch_id: "branch-123", session_id: "session-peer-123456" },
    ] }) : ({ results: [] }),
    sockets: [currentMember, activePeer, stalePeer, removedMember],
  });
  const body = JSON.stringify({
    type: "message",
    conversation_id: "conversation-123",
    message: {
      id: "message-123",
      conversation_id: "conversation-123",
      branch_id: "branch-123",
      sender_profile_id: "profile-current",
      body: "A persisted chat message",
    },
  });
  const signature = createHmac("sha256", secret)
    .update("broadcast:v1:" + body)
    .digest("base64url");
  const response = await room.fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-chat-internal-signature": signature,
    },
    body,
  }));

  assert.equal(response.status, 200);
  assert.equal(currentMember.sent.length, 1);
  assert.equal(activePeer.sent.length, 1);
  assert.equal(stalePeer.sent.length, 0);
  assert.deepEqual(stalePeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(removedMember.sent.length, 0);
  assert.deepEqual(removedMember.closed, [{ code: 1008, reason: "Membership revoked" }]);
});
test("Durable Object accepts the original Pages/Worker Chat socket route without request reconstruction", async () => {
  const { room, getDbCalls } = makeRoom();
  const request = new Request("https://pcg.example/api/v1/chat/socket", {
    headers: { Upgrade: "websocket" },
  });
  const response = await room.fetch(request);
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 0);
});
