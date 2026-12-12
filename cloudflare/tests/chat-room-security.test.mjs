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
  const preparedSql = [];
  const scheduledAlarms = [];
  const ticketStorage = new Map();
  const state = {
    storage: {
      transaction: async (callback) => callback({
        get: async (key) => ticketStorage.get(key),
        put: async (key, value) => { ticketStorage.set(key, value); },
      }),
      getAlarm: async () => null,
      setAlarm: async (value) => { scheduledAlarms.push(value); },
      list: async () => new Map(),
      delete: async () => undefined,
    },
    getWebSockets: () => sockets.filter((socket) => !socket.closed?.length),
    acceptWebSocket: () => undefined,
  };
  const env = {
    CHAT_TICKET_SECRET: secret,
    DB: {
      prepare: (sql) => {
        dbCalls += 1;
        preparedSql.push(sql);
        return {
          bind() { return this; },
          first,
          all,
          run: async () => ({ success: true, meta: { changes: 0 } }),
        };
      },
      batch: async () => [],
    },
  };
  return {
    room: new ChatRoom(state, env),
    getDbCalls: () => dbCalls,
    getPreparedSql: () => preparedSql,
    getScheduledAlarms: () => scheduledAlarms,
    hasStoredTicket: (nonce) => ticketStorage.has("ticket:" + nonce),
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
    branch_id: "branch-123", profile_id: "profile-123",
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
    branch_id: "branch-123", profile_id: "profile-123",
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


test("typing events are not delivered to sockets whose membership has been revoked", async () => {
  const makeSocket = (profileId) => ({
    sent: [],
    closed: [],
    deserializeAttachment: () => ({
      conversationId: "conversation-123",
      branchId: "branch-123",
      profileId,
    }),
    send(value) { this.sent.push(value); },
    close(code, reason) { this.closed.push({ code, reason }); },
  });
  const sender = makeSocket("profile-sender");
  const activePeer = makeSocket("profile-active");
  const removedPeer = makeSocket("profile-removed");
  const { room } = makeRoom({
    first: async () => ({ ok: 1 }),
    all: async () => ({ results: [
      { staff_profile_id: "profile-sender", branch_id: "branch-123" },
      { staff_profile_id: "profile-active", branch_id: "branch-123" },
    ] }),
    sockets: [sender, activePeer, removedPeer],
  });

  await room.webSocketMessage(sender, JSON.stringify({ type: "typing", active: true }));

  assert.equal(activePeer.sent.length, 1);
  assert.equal(JSON.parse(activePeer.sent[0]).type, "typing");
  assert.equal(removedPeer.sent.length, 0);
  assert.deepEqual(removedPeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
});


test("rejects a signed socket ticket at the exact expiry second before querying membership", async () => {
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  try {
    const { room, getDbCalls } = makeRoom();
    const ticket = signTicket({
      aud: "pcg-chat-room", conversation_id: "conversation-123",
      branch_id: "branch-123", profile_id: "profile-123",
      exp: 1_800_000_000, nonce: "nonce-exact-expiry",
    });
    const response = await room.fetch(joinRequest(ticket));
    assert.equal(response.status, 401);
    assert.equal(getDbCalls(), 0);
  } finally {
    Date.now = originalNow;
  }
});


test("a signed Durable Object join ticket can only be consumed once", async () => {
  const nonce = "nonce-single-use-123456";
  const { room, hasStoredTicket, getDbCalls } = makeRoom({ first: async () => ({ ok: 1 }) });
  const ticket = signTicket({
    aud: "pcg-chat-room",
    conversation_id: "conversation-123",
    branch_id: "branch-123",
    profile_id: "profile-123",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce,
  });

  // The local Node test runner does not implement the Cloudflare WebSocket
  // upgrade Response. The ticket is consumed before that runtime-specific step.
  await room.fetch(joinRequest(ticket)).catch(() => undefined);
  assert.equal(hasStoredTicket(nonce), true);
  assert.equal(getDbCalls(), 1);

  const replay = await room.fetch(joinRequest(ticket));
  assert.equal(replay.status, 401);
  assert.equal(getDbCalls(), 2);
});

test("room membership verification rechecks live account, branch, role, capability and team scope", async () => {
  const { room, getDbCalls, getPreparedSql } = makeRoom({ first: async () => null });
  const ticket = signTicket({
    aud: "pcg-chat-room",
    conversation_id: "conversation-123",
    branch_id: "branch-123",
    profile_id: "profile-123",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce: "nonce-live-policy-123456",
  });
  const response = await room.fetch(joinRequest(ticket));
  assert.equal(response.status, 401);
  assert.equal(getDbCalls(), 1);
  const membershipSql = getPreparedSql().find((sql) => sql.includes("FROM chat_member cm"));
  assert.ok(membershipSql);
  assert.ok(membershipSql.includes("sp.account_status='active'"));
  assert.ok(membershipSql.includes("cap.code='chat.use' AND cap.is_active=1"));
  assert.ok(membershipSql.includes("sra.revoked_at IS NULL"));
  assert.ok(membershipSql.includes("sra.starts_at<=?"));
  assert.ok(membershipSql.includes("(sra.ends_at IS NULL OR sra.ends_at>?)"));
  assert.ok(membershipSql.includes("JOIN branch b ON b.id=sra.branch_id AND b.is_active=1"));
  assert.ok(membershipSql.includes("cc.team_id IS NULL OR EXISTS"));
  assert.ok(membershipSql.includes("t.id=tm.team_id AND t.branch_id=tm.branch_id AND t.is_active=1"));
  assert.ok(membershipSql.includes("tm.revoked_at IS NULL"));
  assert.ok(membershipSql.includes("tm.starts_at<=?"));
  assert.ok(membershipSql.includes("(tm.ends_at IS NULL OR tm.ends_at>?)"));
});


test("broadcast delivers only to current members of the exact conversation room", async () => {
  const makeSocket = (profileId, conversationId = "conversation-123") => ({
    sent: [],
    closed: [],
    deserializeAttachment: () => ({
      conversationId, branchId: "branch-123", profileId,
    }),
    send(value) { this.sent.push(value); },
    close(code, reason) { this.closed.push({ code, reason }); },
  });
  const sender = makeSocket("profile-sender");
  const activePeer = makeSocket("profile-active");
  const removedPeer = makeSocket("profile-removed");
  const foreignRoomSocket = makeSocket("profile-active", "conversation-other");
  const { room, getPreparedSql } = makeRoom({
    all: async () => ({ results: [
      { staff_profile_id: "profile-sender", branch_id: "branch-123" },
      { staff_profile_id: "profile-active", branch_id: "branch-123" },
    ] }),
    sockets: [sender, activePeer, removedPeer, foreignRoomSocket],
  });
  const eventBody = JSON.stringify({
    type: "message",
    conversation_id: "conversation-123",
    message: {
      id: "message-123",
      conversation_id: "conversation-123",
      branch_id: "branch-123",
      sender_profile_id: "profile-sender",
      body: "A committed group message",
      created_at: "2026-12-12T10:00:00.000Z",
    },
  });
  const signature = createHmac("sha256", secret)
    .update("broadcast:v1:" + eventBody).digest("base64url");
  const response = await room.fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-chat-internal-signature": signature,
    },
    body: eventBody,
  }));

  assert.equal(response.status, 200);
  assert.equal(sender.sent.length, 1);
  assert.equal(activePeer.sent.length, 1);
  assert.equal(JSON.parse(activePeer.sent[0]).data.id, "message-123");
  assert.equal(removedPeer.sent.length, 0);
  assert.deepEqual(removedPeer.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(foreignRoomSocket.sent.length, 0);
  assert.deepEqual(foreignRoomSocket.closed, [{ code: 1008, reason: "Membership revoked" }]);
  const memberQuery = getPreparedSql().find((sql) => sql.includes("FROM chat_member cm"));
  assert.ok(memberQuery);
  assert.ok(memberQuery.includes("sp.account_status='active'"));
  assert.ok(memberQuery.includes("cap.code='chat.use' AND cap.is_active=1"));
  assert.ok(memberQuery.includes("tm.revoked_at IS NULL"));
  assert.ok(getPreparedSql().some((sql) => sql.includes("UPDATE chat_message_receipt")));
});


test("Durable Object alarm closes a revoked member's idle socket", async () => {
  const socket = {
    closed: [],
    deserializeAttachment: () => ({
      conversationId: "conversation-123",
      branchId: "branch-123",
      profileId: "profile-revoked",
    }),
    close(code, reason) { this.closed.push({ code, reason }); },
  };
  const { room, getDbCalls, getScheduledAlarms } = makeRoom({
    first: async () => null,
    sockets: [socket],
  });

  await room.alarm();

  assert.equal(getDbCalls(), 1);
  assert.deepEqual(socket.closed, [{ code: 1008, reason: "Membership revoked" }]);
  assert.equal(getScheduledAlarms().length, 0);
});

test("Durable Object alarm keeps an active socket under periodic authorization checks", async () => {
  const socket = {
    closed: [],
    deserializeAttachment: () => ({
      conversationId: "conversation-123",
      branchId: "branch-123",
      profileId: "profile-active",
    }),
    close(code, reason) { this.closed.push({ code, reason }); },
  };
  const { room, getDbCalls, getScheduledAlarms } = makeRoom({
    first: async () => ({ ok: 1 }),
    sockets: [socket],
  });

  const before = Date.now();
  await room.alarm();

  assert.equal(getDbCalls(), 1);
  assert.deepEqual(socket.closed, []);
  assert.equal(getScheduledAlarms().length, 1);
  assert.ok(getScheduledAlarms()[0] >= before + 60_000);
  assert.ok(getScheduledAlarms()[0] <= Date.now() + 60_000);
});
