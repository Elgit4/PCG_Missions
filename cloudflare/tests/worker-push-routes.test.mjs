import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

function fakeEnv() {
  const DB = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() { return sql.includes("FROM app_meta") ? { schema_version: 44, environment: "non-production" } : null; },
        async all() { return { results: [] }; },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
    },
    async batch() { return []; },
  };
  return {
    DB,
    APP_ENV: "non-production",
    BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
    BETTER_AUTH_URL: "https://worker.example",
    BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
    APP_ALLOWED_ORIGINS: "https://preview.example, http://localhost:5173",
    __TEST_SESSION_RESOLVER: async () => null,
  };
}

test("Web Push key and subscription endpoints reject unauthenticated callers", async () => {
  const env = fakeEnv();
  const branchId = "11111111-1111-4111-8111-111111111111";
  const key = await worker.fetch(new Request(
    "https://worker.example/api/v1/notifications/push/public-key?branch_id=" + branchId,
  ), env);
  assert.equal(key.status, 401);
  const add = await worker.fetch(new Request(
    "https://worker.example/api/v1/notifications/push/subscriptions",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branch_id: branchId,
        endpoint: "https://fcm.googleapis.com/fcm/send/example",
        keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
      }),
    },
  ), env);
  assert.equal(add.status, 401);
  const remove = await worker.fetch(new Request(
    "https://worker.example/api/v1/notifications/push/subscriptions",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branch_id: branchId, endpoint: "https://fcm.googleapis.com/fcm/send/example" }),
    },
  ), env);
  assert.equal(remove.status, 401);
  const status = await worker.fetch(new Request(
    "https://worker.example/api/v1/notifications/push/subscriptions/status",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branch_id: branchId,
        endpoint: "https://fcm.googleapis.com/fcm/send/example",
      }),
    },
  ), env);
  assert.equal(status.status, 401);
});


const STAFF_USER_ID = "10000000-0000-4000-8000-000000000001";
const STAFF_PROFILE_ID = "20000000-0000-4000-8000-000000000001";
const BRANCH_ID = "30000000-0000-4000-8000-000000000001";

function authorizedPushEnv(ownedEndpoints = []) {
  const rows = new Set(ownedEndpoints.map((endpoint) => STAFF_PROFILE_ID + ":" + endpoint));
  const DB = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("SELECT id, auth_user_id, full_name, email, account_status")) {
            return { id: STAFF_PROFILE_ID, auth_user_id: STAFF_USER_ID, full_name: "Staff Member",
              email: "staff@example.test", account_status: "active", must_change_password: 0,
              password_setup_expires_at: null };
          }
          if (sql.includes("SELECT must_change_password FROM staff_profile")) return { must_change_password: 0 };
          if (sql.includes("FROM staff_push_subscription")) {
            return rows.has(this.values[0] + ":" + this.values[1]) ? { subscribed: 1 } : null;
          }
          return null;
        },
        async all() {
          if (sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
            return { results: [{ id: BRANCH_ID, name: "Main Branch", timezone: "Africa/Accra" }] };
          }
          return { results: [] };
        },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
    },
    async batch() { return []; },
  };
  return {
    ...fakeEnv(),
    DB,
    __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
      ? { user: { id: STAFF_USER_ID, email: "staff@example.test" }, session: { id: "test-session-001" } }
      : null,
  };
}

function pushStatusRequest(payload, authenticated = true) {
  return new Request("https://worker.example/api/v1/notifications/push/subscriptions/status", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authenticated ? { Cookie: "better-auth.session_token=synthetic-session", "X-Branch-Id": BRANCH_ID } : {}),
    },
    body: JSON.stringify(payload),
  });
}

test("push subscription status is private, profile-scoped and returns only a boolean", async () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/opaque-device-token";
  const env = authorizedPushEnv([endpoint]);

  const owned = await worker.fetch(pushStatusRequest({ branch_id: BRANCH_ID, endpoint }), env);
  assert.equal(owned.status, 200);
  assert.deepEqual((await owned.json()).data, { subscribed: true });

  const otherDevice = await worker.fetch(pushStatusRequest({
    branch_id: BRANCH_ID, endpoint: "https://fcm.googleapis.com/fcm/send/another-device",
  }), env);
  assert.equal(otherDevice.status, 200);
  assert.deepEqual((await otherDevice.json()).data, { subscribed: false });

  const disclosure = await worker.fetch(pushStatusRequest({
    branch_id: BRANCH_ID, endpoint,
  }), env);
  const payload = await disclosure.json();
  assert.deepEqual(Object.keys(payload.data).sort(), ["subscribed"]);
  assert.equal(JSON.stringify(payload).includes(endpoint), false);
});

test("push subscription status requires a valid owned branch and trusted provider endpoint", async () => {
  const env = authorizedPushEnv();
  const invalidBranch = await worker.fetch(pushStatusRequest({
    branch_id: "not-a-branch", endpoint: "https://fcm.googleapis.com/fcm/send/example",
  }), env);
  assert.equal(invalidBranch.status, 400);

  const untrustedEndpoint = await worker.fetch(pushStatusRequest({
    branch_id: BRANCH_ID, endpoint: "https://attacker.example/device",
  }), env);
  assert.equal(untrustedEndpoint.status, 400);

  const crossBranch = await worker.fetch(new Request(
    "https://worker.example/api/v1/notifications/push/subscriptions/status",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: "better-auth.session_token=synthetic-session",
      "X-Branch-Id": "40000000-0000-4000-8000-000000000001" },
      body: JSON.stringify({ branch_id: "40000000-0000-4000-8000-000000000001",
        endpoint: "https://fcm.googleapis.com/fcm/send/example" }) },
  ), env);
  assert.equal(crossBranch.status, 403);
});

