import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

function unauthenticatedEnv() {
  const queries = [];
  return {
    queries,
    env: {
      APP_ENV: "non-production",
      BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
      BETTER_AUTH_URL: "https://worker.example",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
      APP_ALLOWED_ORIGINS: "https://preview.example",
      __TEST_SESSION_RESOLVER: async () => null,
      DB: {
        prepare(sql) {
          queries.push(sql);
          return {
            bind() { return this; },
            async first() { return null; },
            async all() { return { results: [] }; },
            async run() { return { success: true, meta: { changes: 0 } }; },
          };
        },
        async batch() { throw new Error("Unauthenticated chat requests must not write"); },
      },
    },
  };
}

test("chat conversation listing rejects anonymous requests before D1 access", async () => {
  const { env, queries } = unauthenticatedEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/conversations"), env);
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(queries.length, 0);
});

test("direct chat creation rejects anonymous requests before D1 access", async () => {
  const { env, queries } = unauthenticatedEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/conversations/direct", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target_profile_id: "20000000-0000-4000-8000-000000000002" }),
  }), env);
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(queries.length, 0);
});

test("message history rejects anonymous requests before D1 access", async () => {
  const { env, queries } = unauthenticatedEnv();
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/90000000-0000-4000-8000-000000000001/messages",
  ), env);
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(queries.length, 0);
});

test("message sending rejects anonymous requests before D1 access", async () => {
  const { env, queries } = unauthenticatedEnv();
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/90000000-0000-4000-8000-000000000001/messages",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idempotency-key-123456" },
      body: JSON.stringify({ body: "A private staff message" }),
    },
  ), env);
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(queries.length, 0);
});

test("chat socket proxy rejects a missing ticket before accessing the room", async () => {
  const { env, queries } = unauthenticatedEnv();
  let roomCalls = 0;
  env.CHAT_ROOMS = {
    idFromName() { throw new Error("A missing ticket must not resolve a room"); },
    get() { roomCalls += 1; throw new Error("A missing ticket must not reach a room"); },
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/socket", {
    headers: { Upgrade: "websocket" },
  }), env);
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "CHAT_SOCKET_TICKET_INVALID");
  assert.equal(roomCalls, 0);
  assert.equal(queries.length, 0);
});
