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


test("authenticated conversation listing repeats active staff and chat capability predicates in its D1 query", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  let listingSql = "";
  const env = {
    APP_ENV: "non-production",
    BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
    BETTER_AUTH_URL: "https://worker.example",
    BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
    APP_ALLOWED_ORIGINS: "https://preview.example",
    __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
      ? { user: { id: userId, email: "staff@example.com" } } : null,
    DB: {
      prepare(sql) {
        return {
          sql,
          values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return {
                id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null,
              };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "ordinary" };
            }
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-1", code: "coordinator", name: "Coordinator", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "coordinator", capability_code: "chat.use", scope_mode: "branch", sensitivity: "ordinary" }] };
            }
            if (sql.includes("SELECT cc.id, cc.conversation_type")) {
              listingSql = sql;
              return { results: [] };
            }
            return { results: [] };
          },
          async run() { return { success: true, meta: { changes: 0 } }; },
        };
      },
      async batch() { throw new Error("Conversation listing must not write"); },
    },
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/conversations", {
    headers: {
      Cookie: "better-auth.session_token=synthetic-session",
      "X-Branch-Id": branchId,
    },
  }), env);
  assert.equal(response.status, 200);
  assert.ok(listingSql.includes("JOIN staff_profile sp ON sp.id = cm.staff_profile_id AND sp.account_status = 'active'"));
  assert.ok(listingSql.includes("JOIN role r ON r.id = sra.role_id AND r.is_active = 1"));
  assert.ok(listingSql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(listingSql.includes("sra.revoked_at IS NULL"));
  assert.ok(listingSql.includes("sra.starts_at <= ?"));
  assert.ok(listingSql.includes("(sra.ends_at IS NULL OR sra.ends_at > ?)"));
  assert.ok(listingSql.includes("JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1"));
});


test("chat socket proxy rejects an unsigned forged ticket before Durable Object resolution", async () => {
  const { env, queries } = unauthenticatedEnv();
  let roomResolutions = 0;
  env.CHAT_TICKET_SECRET = "pcg-chat-test-secret-with-at-least-32-characters";
  env.CHAT_ROOMS = {
    idFromName() { roomResolutions += 1; throw new Error("Unsigned tickets must not resolve a room"); },
    get() { throw new Error("Unsigned tickets must not reach a room"); },
  };
  const payload = Buffer.from(JSON.stringify({
    aud: "pcg-chat-room",
    conversation_id: "90000000-0000-4000-8000-000000000001",
    branch_id: "30000000-0000-4000-8000-000000000001",
    profile_id: "20000000-0000-4000-8000-000000000001",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce: "forged-ticket-nonce",
  })).toString("base64url");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/socket?ticket=" + payload + ".unsigned",
    { headers: { Upgrade: "websocket" } },
  ), env);
  const body = await response.json();
  assert.equal(response.status, 401);
  assert.equal(body.error.code, "CHAT_SOCKET_TICKET_INVALID");
  assert.equal(roomResolutions, 0);
  assert.equal(queries.length, 0);
});
