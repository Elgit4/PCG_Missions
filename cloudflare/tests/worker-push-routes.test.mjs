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
});
