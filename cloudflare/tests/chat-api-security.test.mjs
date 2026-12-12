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


test("chat people directory rejects anonymous requests before D1 access", async () => {
  const { env, queries } = unauthenticatedEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/people"), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(queries.length, 0);
});

test("group member insertion and audit repeat the actor's live chat and manager grants in D1", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const targetId = "20000000-0000-4000-8000-000000000002";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  const statements = [];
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
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Manager",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) {
              return { member_id: "member-actor-0001", member_role: "owner",
                joined_at: "2026-12-01T00:00:00.000Z", history_policy: "all_history", team_id: null };
            }
            if (sql.includes("SELECT 1 AS ok FROM chat_member cm")) return { ok: 1 };
            if (sql.includes("RETURNING hit_count")) return { hit_count: 1 };
            if (sql.includes("SELECT sp.id FROM staff_profile sp")) return { id: targetId };
            if (sql.includes("SELECT team_id, history_policy")) {
              return { team_id: null, history_policy: "from_joined_at" };
            }
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-coordinator", code: "coordinator", name: "Coordinator", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [
                { code: "chat.use", scope_mode: "branch", branch_id: branchId },
                { code: "chat.group.manage", scope_mode: "branch", branch_id: branchId },
              ] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [
                { role_code: "coordinator", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" },
                { role_code: "coordinator", capability_code: "chat.group.manage", scope_mode: "branch", sensitivity: "restricted" },
              ] };
            }
            return { results: [] };
          },
        };
      },
      async batch(batchStatements) {
        statements.push(...batchStatements);
        return batchStatements.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId + "/members",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=synthetic-session",
        "X-Branch-Id": branchId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ staff_profile_id: targetId }),
    },
  ), env);
  assert.equal(response.status, 200);
  assert.equal(statements.length, 2);
  for (const statement of statements) {
    assert.ok(statement.sql.includes("actor_cm.member_role IN ('owner','admin')"));
    assert.ok(statement.sql.includes("manage_cap.code = 'chat.group.manage'"));
    assert.ok(statement.sql.includes("manage_rc.scope_mode = 'branch'"));
    assert.ok(statement.sql.includes("use_cap.code = 'chat.use'"));
    assert.ok(statement.sql.includes("manage_sra.revoked_at IS NULL"));
    assert.ok(statement.sql.includes("manage_sra.starts_at <= ?"));
    assert.ok(statement.sql.includes("(manage_sra.ends_at IS NULL OR manage_sra.ends_at > ?)"));
    assert.ok(statement.values.length >= 18);
  }
});


test("team-scoped group creation repeats the active leader grant in the D1 conversation insert", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const targetId = "20000000-0000-4000-8000-000000000002";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const teamId = "40000000-0000-4000-8000-000000000001";
  const statements = [];
  const env = {
    APP_ENV: "non-production",
    BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
    BETTER_AUTH_URL: "https://worker.example",
    BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
    APP_ALLOWED_ORIGINS: "https://preview.example",
    __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
      ? { user: { id: userId, email: "leader@example.com" } } : null,
    DB: {
      prepare(sql) {
        return {
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Team Leader",
                email: "leader@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "team", sensitivity: "restricted" };
            }
            if (sql.includes("RETURNING hit_count")) return { hit_count: 1 };
            if (sql.includes("SELECT id FROM team WHERE id = ?")) return { id: teamId };
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-team-leader", code: "team_leader", name: "Team Leader", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [
                { code: "chat.use", scope_mode: "branch", branch_id: branchId },
                { code: "chat.group.create", scope_mode: "team", branch_id: branchId },
              ] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [
                { role_code: "team_leader", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" },
                { role_code: "team_leader", capability_code: "chat.group.create", scope_mode: "team", sensitivity: "restricted" },
              ] };
            }
            if (sql.includes("SELECT sp.id FROM staff_profile sp")) {
              return { results: [{ id: profileId }, { id: targetId }] };
            }
            return { results: [] };
          },
        };
      },
      async batch(batchStatements) {
        statements.push(...batchStatements);
        return batchStatements.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    },
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/conversations/group", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=synthetic-session",
      "X-Branch-Id": branchId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      title: "Welcome Team",
      team_id: teamId,
      member_profile_ids: [targetId],
      history_policy: "from_joined_at",
    }),
  }), env);
  assert.equal(response.status, 201);
  assert.equal(statements.length, 4);
  const createConversation = statements[0];
  assert.ok(createConversation.sql.includes("INSERT INTO chat_conversation"));
  assert.ok(createConversation.sql.includes("WHERE " + String.fromCharCode(10) + "    EXISTS"));
  assert.ok(createConversation.sql.includes("create_cap.code = 'chat.group.create'"));
  assert.ok(createConversation.sql.includes("create_rc.scope_mode = 'branch'"));
  assert.ok(createConversation.sql.includes("create_rc.scope_mode = 'team'"));
  assert.ok(createConversation.sql.includes("leader_tm.membership_role = 'leader'"));
  assert.ok(createConversation.sql.includes("leader_team.is_active = 1"));
  assert.ok(createConversation.sql.includes("leader_tm.revoked_at IS NULL"));
  assert.ok(createConversation.sql.includes("leader_tm.starts_at <= ?"));
  assert.ok(createConversation.sql.includes("(leader_tm.ends_at IS NULL OR leader_tm.ends_at > ?)"));
  assert.deepEqual(createConversation.values.slice(-8), [
    profileId, branchId,
    createConversation.values[createConversation.values.length - 6],
    createConversation.values[createConversation.values.length - 5],
    teamId, teamId,
    createConversation.values[createConversation.values.length - 2],
    createConversation.values[createConversation.values.length - 1],
  ]);
  assert.equal(createConversation.values.at(-4), teamId);
  assert.equal(createConversation.values.at(-3), teamId);
  assert.equal(createConversation.values.at(-6), createConversation.values.at(-5));
  assert.equal(createConversation.values.at(-2), createConversation.values.at(-1));
  assert.ok(statements[1].sql.includes("INSERT INTO chat_member"));
  assert.ok(statements[2].sql.includes("INSERT INTO chat_member"));
  assert.ok(statements[3].sql.includes("INSERT INTO chat_audit"));
});


test("direct conversation and both member intervals are persisted in one guarded D1 batch", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const targetId = "20000000-0000-4000-8000-000000000002";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const batches = [];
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
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "ordinary" };
            }
            if (sql.includes("RETURNING hit_count")) return { hit_count: 1 };
            if (sql.includes("WHERE sp.id = ? AND sp.account_status = 'active'")) return { id: targetId };
            if (sql.includes("SELECT id FROM chat_conversation")) return null;
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "ordinary" }] };
            }
            return { results: [] };
          },
        };
      },
      async batch(statements) {
        batches.push(statements);
        return statements.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    },
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/conversations/direct", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=synthetic-session",
      "X-Branch-Id": branchId,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ target_profile_id: targetId }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 4);
  const [createConversation, actorMember, targetMember, audit] = batches[0];
  assert.ok(createConversation.sql.includes("INSERT OR IGNORE INTO chat_conversation"));
  assert.ok(createConversation.sql.includes("JOIN staff_role_assignment sra"));
  assert.ok(createConversation.sql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(createConversation.sql.includes("creator.account_status = 'active'"));
  assert.ok(actorMember.sql.includes("INSERT OR IGNORE INTO chat_member"));
  assert.ok(targetMember.sql.includes("INSERT OR IGNORE INTO chat_member"));
  assert.ok(audit.sql.includes("INSERT INTO chat_audit"));
  assert.equal(payload.data.conversation_type, "direct");
});


test("authenticated chat people listing limits its directory to active chat-enabled staff in the active branch", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  let peopleSql = "";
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
          sql, bind() { return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            if (sql.includes("SELECT sp.id, sp.full_name")) {
              peopleSql = sql;
              return { results: [{ id: "20000000-0000-4000-8000-000000000002", full_name: "Eligible Worker" }] };
            }
            return { results: [] };
          },
        };
      },
    },
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/chat/people", {
    headers: { Cookie: "better-auth.session_token=synthetic-session", "X-Branch-Id": branchId },
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data[0].full_name, "Eligible Worker");
  assert.ok(peopleSql.includes("sp.account_status = 'active'"));
  assert.ok(peopleSql.includes("actor.account_status = 'active'"));
  assert.ok(peopleSql.includes("actor_cap.code = 'chat.use' AND actor_cap.is_active = 1"));
  assert.ok(peopleSql.includes("actor_sra.revoked_at IS NULL"));
  assert.ok(peopleSql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(peopleSql.includes("sra.branch_id = ?"));
  assert.ok(peopleSql.includes("sra.revoked_at IS NULL"));
  assert.ok(peopleSql.includes("sra.starts_at <= ?"));
  assert.ok(peopleSql.includes("(sra.ends_at IS NULL OR sra.ends_at > ?)"));
  assert.ok(peopleSql.includes("JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1"));
});

test("message history repeats active membership, capability and team scope in the protected D1 read", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  let historySql = "";
  const member = {
    member_id: "member-actor-0001", member_role: "member",
    joined_at: "2026-12-01T00:00:00.000Z", history_policy: "from_joined_at", team_id: null,
  };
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
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) return member;
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            if (sql.includes("SELECT msg.id, msg.conversation_id")) {
              historySql = sql;
              return { results: [{
                id: "message-1", conversation_id: conversationId, branch_id: branchId,
                sender_profile_id: profileId, body: "History item", reply_to_message_id: null,
                created_at: "2026-12-11T10:00:00.000Z", edited_at: null, deleted_at: null,
              }] };
            }
            return { results: [] };
          },
        };
      },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId + "/messages",
    { headers: { Cookie: "better-auth.session_token=synthetic-session", "X-Branch-Id": branchId } },
  ), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.length, 1);
  assert.ok(historySql.includes("gate_cm.id = ?"));
  assert.ok(historySql.includes("gate_cm.left_at IS NULL AND gate_cc.status = 'active'"));
  assert.ok(historySql.includes("gate_sp.account_status = 'active'"));
  assert.ok(historySql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(historySql.includes("gate_cc.team_id IS NULL OR EXISTS"));
  assert.ok(historySql.includes("tm.revoked_at IS NULL"));
});


test("read-receipt updates repeat current membership and chat capability in the D1 write", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  const messageId = "80000000-0000-4000-8000-000000000001";
  const member = {
    member_id: "member-actor-0001", member_role: "member",
    joined_at: "2026-12-01T00:00:00.000Z", history_policy: "from_joined_at", team_id: null,
  };
  let targetQuerySql = "";
  let targetQueryValues = [];
  let receiptUpdateSql = "";
  let receiptUpdateValues = [];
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
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) return member;
            if (sql.includes("SELECT created_at FROM chat_message")) {
              targetQuerySql = sql;
              targetQueryValues = this.values;
              return { created_at: "2026-12-11T10:00:00.000Z" };
            }
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            return { results: [] };
          },
          async run() {
            if (sql.includes("UPDATE chat_message_receipt")) {
              receiptUpdateSql = sql;
              receiptUpdateValues = this.values;
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId + "/read",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=synthetic-session",
        "X-Branch-Id": branchId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message_id: messageId }),
    },
  ), env);
  assert.equal(response.status, 200);
  assert.ok(targetQuerySql.includes("gate_cm.id = ?"));
  assert.ok(targetQuerySql.includes("gate_sp.account_status = 'active'"));
  assert.ok(targetQuerySql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(targetQueryValues.includes(member.member_id));
  assert.ok(receiptUpdateSql.includes("gate_cm.id = ?"));
  assert.ok(receiptUpdateSql.includes("gate_cm.left_at IS NULL AND gate_cc.status = 'active'"));
  assert.ok(receiptUpdateSql.includes("gate_sp.account_status = 'active'"));
  assert.ok(receiptUpdateSql.includes("cap.code = 'chat.use' AND cap.is_active = 1"));
  assert.ok(receiptUpdateSql.includes("gate_cc.team_id IS NULL OR EXISTS"));
  assert.ok(receiptUpdateSql.includes("tm.revoked_at IS NULL"));
  assert.ok(receiptUpdateValues.includes(member.member_id));
  assert.ok(receiptUpdateValues.includes(profileId));
});

test("a failed D1 message write never resolves or broadcasts to a Durable Object room", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  const member = {
    member_id: "member-actor-0001", member_role: "member",
    joined_at: "2026-12-01T00:00:00.000Z", history_policy: "all_history", team_id: null,
  };
  let roomResolutions = 0;
  const env = {
    APP_ENV: "non-production",
    BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
    BETTER_AUTH_URL: "https://worker.example",
    BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
    APP_ALLOWED_ORIGINS: "https://preview.example",
    CHAT_TICKET_SECRET: "pcg-chat-test-secret-with-at-least-32-characters",
    CHAT_ROOMS: {
      idFromName() { roomResolutions += 1; throw new Error("Failed writes must not resolve a room"); },
      get() { throw new Error("Failed writes must not broadcast"); },
    },
    __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
      ? { user: { id: userId, email: "staff@example.com" } } : null,
    DB: {
      prepare(sql) {
        return {
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) return member;
            if (sql.includes("RETURNING hit_count")) return { hit_count: 1 };
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            return { results: [] };
          },
        };
      },
      async batch() { throw new Error("Simulated D1 write failure"); },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId + "/messages",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=synthetic-session",
        "X-Branch-Id": branchId,
        "Content-Type": "application/json",
        "Idempotency-Key": "failed-message-request-001",
      },
      body: JSON.stringify({ body: "This message must not broadcast." }),
    },
  ), env);
  assert.equal(response.status, 409);
  assert.equal(roomResolutions, 0);
});


test("message history supports stable forward cursors for reconnect catch-up", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  const cursorId = "80000000-0000-4000-8000-000000000001";
  const member = {
    member_id: "member-actor-0001", member_role: "member",
    joined_at: "2026-12-01T00:00:00.000Z", history_policy: "all_history", team_id: null,
  };
  const messages = [
    { id: "80000000-0000-4000-8000-000000000002", created_at: "2026-12-11T10:01:00.000Z" },
    { id: "80000000-0000-4000-8000-000000000003", created_at: "2026-12-11T10:02:00.000Z" },
    { id: "80000000-0000-4000-8000-000000000004", created_at: "2026-12-11T10:03:00.000Z" },
  ].map((message) => ({
    ...message, conversation_id: conversationId, branch_id: branchId,
    sender_profile_id: profileId, body: "Recovered message " + message.id,
    reply_to_message_id: null, edited_at: null, deleted_at: null,
  }));
  let historySql = "";
  let historyValues = [];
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
          sql, values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) return member;
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            if (sql.includes("SELECT msg.id, msg.conversation_id")) {
              historySql = sql;
              historyValues = this.values;
              return { results: messages };
            }
            return { results: [] };
          },
        };
      },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId +
      "/messages?limit=2&after=2026-12-11T10%3A00%3A00.000Z&cursor_id=" + cursorId,
    { headers: { Cookie: "better-auth.session_token=synthetic-session", "X-Branch-Id": branchId } },
  ), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(payload.data.map((item) => item.id), messages.slice(0, 2).map((item) => item.id));
  assert.equal(payload.has_more, true);
  assert.deepEqual(payload.next_cursor, {
    after: messages[1].created_at,
    cursor_id: messages[1].id,
  });
  assert.ok(historySql.includes("msg.created_at > ? OR (msg.created_at = ? AND msg.id > ?)"));
  assert.ok(historySql.includes("ORDER BY msg.created_at ASC, msg.id ASC LIMIT ?"));
  assert.deepEqual(historyValues.slice(-3), [
    "2026-12-11T10:00:00.000Z",
    "2026-12-11T10:00:00.000Z",
    cursorId,
  ].slice(0, 3));
  assert.equal(historyValues.at(-1), 3);
});

test("message history rejects simultaneous backward and forward cursors", async () => {
  const userId = "10000000-0000-4000-8000-000000000001";
  const profileId = "20000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const conversationId = "90000000-0000-4000-8000-000000000001";
  const member = {
    member_id: "member-actor-0001", member_role: "member",
    joined_at: "2026-12-01T00:00:00.000Z", history_policy: "all_history", team_id: null,
  };
  let historyQueries = 0;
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
          bind() { return this; },
          async first() {
            if (sql.includes("WHERE auth_user_id = ?")) {
              return { id: profileId, auth_user_id: userId, full_name: "Staff Member",
                email: "staff@example.com", account_status: "active",
                must_change_password: 0, password_setup_expires_at: null };
            }
            if (sql.includes("SELECT rc.scope_mode AS scope_mode")) {
              return { scope_mode: "branch", sensitivity: "restricted" };
            }
            if (sql.includes("SELECT cm.id AS member_id")) return member;
            return null;
          },
          async all() {
            if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
              return { results: [{ id: branchId, name: "Main Branch", timezone: "Africa/Accra" }] };
            }
            if (sql.includes("SELECT DISTINCT r.id AS role_id")) {
              return { results: [{ role_id: "role-field-worker", code: "field_worker", name: "Field Worker", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT c.code, rc.scope_mode, sra.branch_id")) {
              return { results: [{ code: "chat.use", scope_mode: "branch", branch_id: branchId }] };
            }
            if (sql.includes("SELECT DISTINCT r.code AS role_code")) {
              return { results: [{ role_code: "field_worker", capability_code: "chat.use", scope_mode: "branch", sensitivity: "restricted" }] };
            }
            if (sql.includes("SELECT msg.id, msg.conversation_id")) {
              historyQueries += 1;
              return { results: [] };
            }
            return { results: [] };
          },
        };
      },
    },
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/chat/conversations/" + conversationId +
      "/messages?before=2026-12-11T10%3A00%3A00.000Z&after=2026-12-11T10%3A00%3A00.000Z&cursor_id=80000000-0000-4000-8000-000000000001",
    { headers: { Cookie: "better-auth.session_token=synthetic-session", "X-Branch-Id": branchId } },
  ), env);
  const payload = await response.json();
  assert.equal(response.status, 400);
  assert.equal(payload.error.code, "INVALID_MESSAGE_CURSOR");
  assert.equal(historyQueries, 0);
});
