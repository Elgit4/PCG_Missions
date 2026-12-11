import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

const STAFF_ID = "20000000-0000-4000-8000-000000000001";
const AUTH_ID = "10000000-0000-4000-8000-000000000001";
const BRANCH_ID = "30000000-0000-4000-8000-000000000001";
const RESET_ID = "90000000-0000-4000-8000-000000000001";
const ADMIN_AUTH_ID = "10000000-0000-4000-8000-000000000002";
const EXPIRY = new Date(Date.now() + 60 * 60 * 1000).toISOString();

function result(changes = 1) {
  return { success: true, meta: { changes } };
}

function makeEnv(options = {}) {
  const statements = [];
  const batches = [];
  const profile = {
    id: STAFF_ID,
    auth_user_id: AUTH_ID,
    full_name: "Synthetic Staff",
    email: "staff@example.test",
    account_status: "active",
    must_change_password: options.mustChangePassword === false ? 0 : 1,
    password_setup_expires_at: options.expired ? "2020-01-01T00:00:00.000Z" : EXPIRY,
  };
  const reset = { id: RESET_ID };
  const DB = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          statements.push({ kind: "first", sql: this.sql, values: this.values });
          if (this.sql.includes("FROM app_meta")) return { schema_version: 44, environment: "non-production" };
          if (this.sql.includes("SELECT COUNT(*) AS count") && this.sql.includes("ip_fingerprint")) {
            return { count: options.rateLimited ? 5 : 0 };
          }
          if (this.sql.includes("SELECT COUNT(*) AS count") && this.sql.includes("target_profile_id")) {
            return { count: options.accountRateLimited ? 3 : 0 };
          }
          if (this.sql.includes("status IN ('pending','processing')") &&
              this.sql.includes("FROM staff_password_reset_request")) {
            return options.pendingRequest ? { id: "existing-pending-reset" } : null;
          }
          if (this.sql.includes("SELECT sp.id AS profile_id, sra.branch_id")) {
            return options.knownEmail === false ? null : { profile_id: STAFF_ID, branch_id: BRANCH_ID };
          }
          if (this.sql.includes("WHERE auth_user_id = ?")) return profile;
          if (this.sql.includes("SELECT id FROM staff_password_reset_request")) return reset;
          return null;
        },
        async all() {
          statements.push({ kind: "all", sql: this.sql, values: this.values });
          if (this.sql.includes("SELECT DISTINCT sp.auth_user_id")) return { results: [{ auth_user_id: ADMIN_AUTH_ID }] };
          if (this.sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) return { results: [] };
          if (this.sql.includes("SELECT DISTINCT r.id AS role_id")) return { results: [] };
          return { results: [] };
        },
        async run() {
          statements.push({ kind: "run", sql: this.sql, values: this.values });
          return result();
        },
      };
      return statement;
    },
    async batch(items) {
      batches.push(items.map((item) => ({ sql: item.sql, values: item.values })));
      const isPrimaryResetWrite = items.some((item) => item.sql.includes("INSERT INTO staff_password_reset_request"));
      const isNotificationWrite = items.some((item) => item.sql.includes("INSERT INTO staff_notification"));
      if (options.primaryFailure && isPrimaryResetWrite) throw new Error("synthetic primary write failure");
      if (options.concurrentAdmissionLost && isPrimaryResetWrite) return items.map(() => result(0));
      if (options.notificationFailure && isNotificationWrite) throw new Error("synthetic notification foreign key failure");
      return items.map(() => result());
    },
  };
  return {
    env: {
      DB,
      APP_ENV: "non-production",
      APP_ALLOWED_ORIGINS: "https://preview.example",
      BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
      BETTER_AUTH_URL: "https://worker.example",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
      __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
        ? { user: { id: AUTH_ID, email: "staff@example.test" } } : null,
    },
    statements,
    batches,
    profile,
    statements,
  };
}

function post(path, body, headers = {}) {
  return new Request("https://worker.example" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("public reset request is non-enumerating and persists a branch-scoped request for a known staff identity", async () => {
  const known = makeEnv();
  const unknown = makeEnv({ knownEmail: false });
  const knownResponse = await worker.fetch(post("/api/v1/auth/password-reset-requests", { email: " STAFF@EXAMPLE.TEST " }), known.env);
  const unknownResponse = await worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "unknown@example.test" }), unknown.env);
  const knownBody = await knownResponse.json();
  const unknownBody = await unknownResponse.json();

  assert.equal(knownResponse.status, 200);
  assert.equal(unknownResponse.status, 200);
  assert.equal(knownBody.ok, unknownBody.ok);
  assert.equal(knownBody.message, unknownBody.message);
  assert.notEqual(knownBody.request_id, unknownBody.request_id);
  assert.equal(knownBody.ok, true);
  assert.match(knownBody.message, /If this address belongs to an active staff account/);

  assert.equal(known.batches.length, 2);
  const primaryWrites = known.batches[0];
  assert.equal(primaryWrites.length, 2);
  assert.match(primaryWrites[0].sql, /INSERT INTO staff_password_reset_request/);
  assert.equal(primaryWrites[0].values[1], STAFF_ID);
  assert.equal(primaryWrites[0].values[2], BRANCH_ID);
  assert.equal(primaryWrites[0].values[3], "staff@example.test");
  assert.match(primaryWrites[1].sql, /INSERT INTO staff_password_reset_audit/);
  const notificationWrites = known.batches[1];
  assert.equal(notificationWrites.length, 1);
  assert.match(notificationWrites[0].sql, /INSERT INTO staff_notification/);
  assert.equal(notificationWrites[0].values[2], ADMIN_AUTH_ID);
  assert.equal(unknown.batches.length, 0);
});

test("password recovery keeps generic responses while suppressing per-account floods and duplicate pending requests", async () => {
  const unknown = makeEnv({ knownEmail: false });
  const known = makeEnv({ accountRateLimited: true });
  const alreadyPending = makeEnv({ pendingRequest: true });

  const [unknownResponse, limitedResponse, pendingResponse] = await Promise.all([
    worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "unknown@example.test" }), unknown.env),
    worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "staff@example.test" }), known.env),
    worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "staff@example.test" }), alreadyPending.env),
  ]);
  const [unknownBody, limitedBody, pendingBody] = await Promise.all([
    unknownResponse.json(), limitedResponse.json(), pendingResponse.json(),
  ]);

  assert.equal(unknownResponse.status, 200);
  assert.equal(limitedResponse.status, 200);
  assert.equal(pendingResponse.status, 200);
  assert.equal(limitedBody.message, unknownBody.message);
  assert.equal(pendingBody.message, unknownBody.message);
  assert.equal(known.batches.length, 0);
  assert.equal(alreadyPending.batches.length, 0);
});

test("concurrent cross-IP reset admission is resolved atomically by the D1 insert", async () => {
  const fixture = makeEnv({ concurrentAdmissionLost: true });
  const response = await worker.fetch(post(
    "/api/v1/auth/password-reset-requests",
    { email: "staff@example.test" },
    { "CF-Connecting-IP": "192.0.2.88" },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.message, "If this address belongs to an active staff account, an administrator will review the request.");
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.batches[0][0].sql.includes("WHERE NOT EXISTS"), true);
  assert.equal(fixture.batches[0][0].sql.includes("SELECT COUNT(*) FROM staff_password_reset_request recent"), true);
  assert.equal(fixture.batches[0][1].sql.includes("WHERE EXISTS"), true);
  assert.equal(fixture.statements.some((statement) => statement.sql.includes("INSERT INTO staff_notification")), false);
});

test("reset request remains accepted and audited when optional Admin/Pastor notification fails", async () => {
  const fixture = makeEnv({ notificationFailure: true });
  const response = await worker.fetch(post(
    "/api/v1/auth/password-reset-requests",
    { email: "staff@example.test" },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(fixture.batches.length, 2);
  assert.equal(fixture.batches[0].length, 2);
  assert.equal(fixture.batches[1].length, 1);
  const failureAudit = fixture.statements.find((statement) =>
    statement.kind === "run" && statement.sql.includes("'notification_failed'"));
  assert.ok(failureAudit, "a notification failure must be recorded in the reset audit trail");
  assert.equal(failureAudit.values[2], BRANCH_ID);
  assert.match(failureAudit.values[3], /internal_notification_write_failed/);
  assert.doesNotMatch(failureAudit.values[3], /staff@example\.test/);
});

test("primary reset-request persistence failure returns 503 and does not attempt notifications", async () => {
  const fixture = makeEnv({ primaryFailure: true });
  const response = await worker.fetch(post(
    "/api/v1/auth/password-reset-requests",
    { email: "staff@example.test" },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.equal(payload.error.code, "RESET_REQUEST_UNAVAILABLE");
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.batches[0].length, 2);
});

test("public reset request validates input and rate-limits without writing", async () => {
  const invalid = makeEnv();
  const invalidResponse = await worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "not-an-email" }), invalid.env);
  assert.equal(invalidResponse.status, 400);
  assert.equal((await invalidResponse.json()).error.code, "INVALID_RESET_REQUEST");
  assert.equal(invalid.batches.length, 0);

  const limited = makeEnv({ rateLimited: true });
  const limitedResponse = await worker.fetch(post("/api/v1/auth/password-reset-requests", { email: "staff@example.test" }), limited.env);
  assert.equal(limitedResponse.status, 429);
  assert.equal((await limitedResponse.json()).error.code, "RESET_REQUEST_RATE_LIMITED");
  assert.equal(limited.batches.length, 0);
});

test("forced password change updates the D1 credential and atomically clears the password gate", async () => {
  const fixture = makeEnv();

  const response = await worker.fetch(post(
    "/api/v1/auth/password/change",
    { password: "A-strong-New-Password-2026!" },
    { Cookie: "better-auth.session_token=synthetic-staff-session" },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(payload.data, { password_changed: true, must_change_password: false });
  assert.equal(fixture.batches.length, 2);
  const credentialWrites = fixture.batches[0];
  assert.equal(credentialWrites.length, 1);
  assert.equal(credentialWrites.length, 1);
  assert.match(credentialWrites[0].sql, /UPDATE account SET password=/);
  const profileWrites = fixture.batches[1];
  assert.match(profileWrites[0].sql, /UPDATE staff_profile/);
  assert.match(profileWrites[0].sql, /must_change_password = 0/);
  assert.match(profileWrites[1].sql, /INSERT INTO staff_password_reset_audit/);
  assert.match(profileWrites[2].sql, /UPDATE staff_password_reset_request SET status = 'completed'/);
});

test("expired temporary-password gate blocks password mutation", async () => {
  const fixture = makeEnv({ expired: true });

  const response = await worker.fetch(post(
    "/api/v1/auth/password/change",
    { password: "A-strong-New-Password-2026!" },
    { Cookie: "better-auth.session_token=synthetic-staff-session" },
  ), fixture.env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "PASSWORD_SETUP_EXPIRED");
  assert.equal(fixture.batches.length, 0);
});
