import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker, { withSecurityHeaders } from "../src/index.ts";

test("security headers preserve the original Cloudflare WebSocket upgrade response", () => {
  const webSocket = { accept() {}, close() {} };
  const upgradeResponse = {
    status: 101,
    statusText: "Switching Protocols",
    headers: new Headers({ Upgrade: "websocket" }),
    webSocket,
  };
  const result = withSecurityHeaders(upgradeResponse, "https://preview.example");
  assert.equal(result, upgradeResponse);
  assert.equal(result.status, 101);
  assert.equal(result.webSocket, webSocket);
});

function fakeEnv(options = {}) {
  const calls = [];
  const row = Object.hasOwn(options, "meta") ? options.meta : { schema_version: 44, environment: "non-production" };
  const DB = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          calls.push(sql);
          if (sql.includes("FROM app_meta")) return row;
          return null;
        },
        async all() { return { results: [] }; },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
    },
    async batch() { return []; },
  };
  return {
    calls,
    env: {
      DB,
      APP_ENV: "non-production",
      BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
      BETTER_AUTH_URL: "https://worker.example",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
      APP_ALLOWED_ORIGINS: "https://preview.example, http://localhost:5173",
      BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
      BETTER_AUTH_URL: "https://worker.example",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
      __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
        ? { user: { id: AUTH_USER_ID, email: "staff@example.com" } } : null,
      SUPABASE_URL: "https://example.supabase.co",
    },
  };
}

test("health reports the migrated non-production D1 schema and request ID", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/health"), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.environment, "non-production");
  assert.equal(payload.schema_version, 44);
  assert.ok(payload.request_id);
  assert.equal(calls.length, 1);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
});

test("health fails closed if D1 is marked as production", async () => {
  const { env } = fakeEnv({ meta: { schema_version: 44, environment: "production" } });
  const response = await worker.fetch(new Request("https://worker.example/health"), env);
  const payload = await response.json();
  assert.equal(response.status, 503);
  assert.equal(payload.state, "database_not_initialized");
});

test("health accepts a production D1 marker only for a production Worker environment", async () => {
  const { env } = fakeEnv({ meta: { schema_version: 44, environment: "production" } });
  env.APP_ENV = "production";
  const response = await worker.fetch(new Request("https://worker.example/health"), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.environment, "production");
  assert.equal(payload.schema_version, 44);
});

test("health fails closed when the D1 metadata row is missing", async () => {
  const { env } = fakeEnv({ meta: null });
  const response = await worker.fetch(new Request("https://worker.example/health"), env);
  assert.equal(response.status, 503);
});

test("rejects an untrusted browser origin without reflecting it", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: "https://attacker.example" },
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "ORIGIN_NOT_ALLOWED");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(calls.length, 0);
});

test("allows the isolated loopback Pages origin only in non-production", async () => {
  const { env, calls } = fakeEnv();
  const loopbackOrigin = "http://127.0.0.1:8788";
  env.APP_ALLOWED_ORIGINS = `https://preview.example,${loopbackOrigin}`;
  env.BETTER_AUTH_TRUSTED_ORIGINS = `https://preview.example,${loopbackOrigin}`;

  const response = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: loopbackOrigin },
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), loopbackOrigin);
  assert.equal(calls.length, 1);

  env.APP_ENV = "production";
  const productionResponse = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: loopbackOrigin },
  }), env);
  assert.equal(productionResponse.status, 403);
  assert.equal((await productionResponse.json()).error.code, "ORIGIN_NOT_ALLOWED");
});

test("allows the exact dedicated Arkesel Pages preview origin in the configured preview allow-list", async () => {
  const { env, calls } = fakeEnv();
  const previewOrigin = "https://b2f748e7.pcg-missions.pages.dev";
  env.APP_ALLOWED_ORIGINS = `https://preview.example,${previewOrigin}`;
  env.BETTER_AUTH_TRUSTED_ORIGINS = `https://preview.example,${previewOrigin}`;

  const response = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: previewOrigin },
  }), env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), previewOrigin);
  assert.equal(calls.length, 1);
});

test("allows current and future deployment URLs only for the configured PCG Pages preview project", async () => {
  const { env, calls } = fakeEnv();
  env.APP_ALLOWED_ORIGINS = "https://preview.example,https://*.pcg-missions.pages.dev";
  env.BETTER_AUTH_TRUSTED_ORIGINS = "https://preview.example,https://*.pcg-missions.pages.dev";

  const deploymentOrigin = "https://2f610d1a.pcg-missions.pages.dev";
  const allowed = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: deploymentOrigin },
  }), env);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), deploymentOrigin);

  const attacker = await worker.fetch(new Request("https://worker.example/api/v1/health", {
    headers: { Origin: "https://pcg-missions.pages.dev.attacker.example" },
  }), env);
  assert.equal(attacker.status, 403);
  assert.equal((await attacker.json()).error.code, "ORIGIN_NOT_ALLOWED");
  assert.equal(calls.length, 1);
});

test("answers preflight only for configured origins and required headers", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts", {
    method: "OPTIONS",
    headers: {
      Origin: "https://preview.example",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type,x-branch-id",
    },
  }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://preview.example");
  assert.match(response.headers.get("Access-Control-Allow-Headers"), /Authorization/);
  assert.match(response.headers.get("Access-Control-Allow-Headers"), /Idempotency-Key/);
  assert.equal(calls.length, 0);
});

test("rejects protected staff context without a Better Auth cookie before querying D1", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/me"), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("direct staff account provisioning rejects anonymous requests before database access", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/staff/accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branch_id: "00000000-0000-4000-8000-000000000001",
      full_name: "Test Staff",
      email: "staff@example.test",
      role_code: "field_worker",
      reason: "Create a test staff account",
    }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("permanent staff account deletion rejects anonymous requests before database access", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/staff/20000000-0000-4000-8000-000000000002", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Approved permanent removal of this staff account" }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("legacy staff invitation endpoints are permanently disabled", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/staff/invitations/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ invitation_token: "x".repeat(43), password: "not-used" }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 410);
  assert.equal(payload.error.code, "STAFF_INVITATIONS_DISABLED");
  assert.equal(calls.length, 0);
});

test("team collection reads reject anonymous requests", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/teams?branch_id=00000000-0000-4000-8000-000000000001"), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("removed standalone module APIs return 404 before database access", async () => {
  const { env, calls } = fakeEnv();
  const paths = [
    "/api/v1/announcements",
    "/api/v1/content/sermons",
    "/api/v1/content/welcome-messages",
    "/api/v1/calendar/entries",
    "/api/v1/reports",
    "/api/v1/reports/events",
    "/api/v1/areas",
    "/api/v1/areas/50000000-0000-4000-8000-000000000001/coverage",
  ];

  for (const path of paths) {
    const response = await worker.fetch(new Request("https://worker.example" + path, {
      headers: { Cookie: "better-auth.session_token=verified-test-token" },
    }), env);
    const payload = await response.json();
    assert.equal(response.status, 404, path);
    assert.equal(payload.error.code, "ROUTE_NOT_FOUND", path);
  }
  assert.equal(calls.length, 0);
});

test("follow-up reassignment requires an authenticated staff session", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000002/assign",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assignee_profile_id: "20000000-0000-4000-8000-000000000002",
        reason: "Rebalance the follow-up workload",
      }),
    },
  ), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});



test("team creation requires a verified branch-scoped manager", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/teams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branch_id: "00000000-0000-4000-8000-000000000001", name: "Welcome", description: null }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("team membership writes require an authenticated branch-scoped manager", async () => {
  const { env, calls } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/teams/00000000-0000-4000-8000-000000000002/members?branch_id=00000000-0000-4000-8000-000000000001", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ staff_profile_id: "00000000-0000-4000-8000-000000000005", membership_role: "member" }),
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

const AUTH_USER_ID = "10000000-0000-4000-8000-000000000001";
const STAFF_PROFILE_ID = "20000000-0000-4000-8000-000000000001";
const BRANCH_ID = "30000000-0000-4000-8000-000000000001";
const OWN_TEAM_ID = "40000000-0000-4000-8000-000000000001";
const OTHER_TEAM_ID = "40000000-0000-4000-8000-000000000002";
const COVERED_STAFF_ID = "20000000-0000-4000-8000-000000000002";
const OTHER_STAFF_ID = "20000000-0000-4000-8000-000000000003";
const UNASSIGNED_STAFF_ID = "20000000-0000-4000-8000-000000000004";
const CONTACT_ID = "80000000-0000-4000-8000-000000000001";

function authorizedDirectoryEnv(roleCode, additionalCapabilities = []) {
  const calls = [];
  const teamRows = [
    { id: OWN_TEAM_ID, branch_id: BRANCH_ID, name: "Welcome Team", description: "Greets visitors", is_active: 1, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
    { id: OTHER_TEAM_ID, branch_id: BRANCH_ID, name: "Prayer Team", description: "Separate team", is_active: 1, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
  ];
  const membershipRows = [
    { id: "60000000-0000-4000-8000-000000000001", team_id: OWN_TEAM_ID, staff_profile_id: COVERED_STAFF_ID, membership_role: "member", starts_at: "2026-01-01T00:00:00.000Z", ends_at: null, created_at: "2026-01-01T00:00:00.000Z" },
    { id: "60000000-0000-4000-8000-000000000002", team_id: OTHER_TEAM_ID, staff_profile_id: OTHER_STAFF_ID, membership_role: "member", starts_at: "2026-01-01T00:00:00.000Z", ends_at: null, created_at: "2026-01-01T00:00:00.000Z" },
  ];
  const profiles = [
    { id: COVERED_STAFF_ID, full_name: "Assigned Worker", account_status: "active" },
    { id: OTHER_STAFF_ID, full_name: "Other Worker", account_status: "active" },
  ];
  const capabilityRows = roleCode === "admin_pastor"
    ? [
        ["team.read", "branch"],
        ["team.manage", "branch"],
        ["staff.directory.read", "branch"],
      ]
    : roleCode === "coordinator"
      ? [
          ["team.read", "branch"],
          ["staff.directory.read", "branch"], ["contacts.read", "branch"],
          ["contacts.interaction.create", "branch"],
          ["contact.note.read.scoped", "branch"],
        ]
      : roleCode === "team_leader"
        ? [["team.read", "team"], ["contacts.read", "team"]]
        : [];
  for (const grant of additionalCapabilities) {
    if (!capabilityRows.some(([code, scope]) => code === grant[0] && scope === grant[1])) {
      capabilityRows.push(grant);
    }
  }
  const staff = {
    id: STAFF_PROFILE_ID,
    auth_user_id: AUTH_USER_ID,
    full_name: "Test Staff",
    email: "staff@example.com",
    account_status: "active",
    must_change_password: 0,
    password_setup_expires_at: null,
  };
  let writes = 0;
  const batches = [];
  const resetRequest = { id: "90000000-0000-4000-8000-000000000002", target_profile_id: COVERED_STAFF_ID, branch_id: BRANCH_ID, status: "pending", expires_at: "2099-01-01T00:00:00.000Z", auth_user_id: "10000000-0000-4000-8000-000000000002", email: "reset-target@example.test", account_status: "active", deleted_at: null };
  let followupTaskStatus = "open";
  let activeFollowupWorkCount = 0;
  let followupTaskAssigneeUserId = AUTH_USER_ID;
  let followupTargetEligible = true;
  let followupTeamTargetEligible = true;
  let contactTargetEligible = true;
  let contactTeamTargetEligible = true;
  let eventRow = { id: "40000000-0000-4000-8000-000000000001", branch_id: BRANCH_ID, title: "Missions Conference", starts_at: "2026-12-01T09:00:00.000Z", ends_at: "2026-12-01T17:00:00.000Z", status: "draft", visibility: "private", registration_state: "closed", capacity: 100 };
  const noteRows = new Map();
  const interactionRows = new Map();
  let eventStaffAssignment = null;
  let eventTeamAssignment = null;

  const DB = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ kind: "first", sql: this.sql, values: this.values });
          if (this.sql.includes("SELECT req.id, req.target_profile_id") && this.sql.includes("FROM staff_password_reset_request")) return resetRequest;
          if (this.sql.includes("FROM contact_note") && this.sql.includes("client_request_id") &&
              this.sql.includes("hex(request_digest)")) {
            const [branchId, actorId, key] = this.values;
            return [...noteRows.values()].find((row) =>
              row.branch_id === branchId && row.author_user_id === actorId && row.client_request_id === key
            ) ? {
              id: [...noteRows.values()].find((row) =>
                row.branch_id === branchId && row.author_user_id === actorId && row.client_request_id === key
              ).id,
              digest_hex: Buffer.from([...noteRows.values()].find((row) =>
                row.branch_id === branchId && row.author_user_id === actorId && row.client_request_id === key
              ).request_digest).toString("hex"),
            } : null;
          }
          if (this.sql.includes("SELECT id FROM contact_note") && this.sql.includes("client_request_id")) {
            const [branchId, actorId, key] = this.values;
            return [...noteRows.values()].find((row) =>
              row.branch_id === branchId && row.author_user_id === actorId && row.client_request_id === key
            ) ? { id: [...noteRows.values()].find((row) =>
              row.branch_id === branchId && row.author_user_id === actorId && row.client_request_id === key
            ).id } : null;
          }
          if (this.sql.includes("FROM contact_note n") && this.sql.includes("SELECT n.id, n.body")) {
            const row = noteRows.get(this.values[0]);
            return row ? { id: row.id, body: row.body, created_at: row.created_at, updated_at: row.updated_at, author_name: "Coordinator" } : null;
          }
          if (this.sql.includes("FROM contact_interaction") && this.sql.includes("client_request_id") &&
              this.sql.includes("hex(request_digest)")) {
            const [branchId, actorId, key] = this.values;
            const row = [...interactionRows.values()].find((item) =>
              item.branch_id === branchId && item.actor_user_id === actorId && item.client_request_id === key
            );
            return row ? { id: row.id, digest_hex: Buffer.from(row.request_digest).toString("hex") } : null;
          }
          if (this.sql.includes("SELECT id FROM contact_interaction") && this.sql.includes("client_request_id")) {
            const [branchId, actorId, key] = this.values;
            const row = [...interactionRows.values()].find((item) =>
              item.branch_id === branchId && item.actor_user_id === actorId && item.client_request_id === key
            );
            return row ? { id: row.id } : null;
          }
          if (this.sql.includes("FROM contact_interaction i") && this.sql.includes("SELECT i.id, i.interaction_type")) {
            const row = interactionRows.get(this.values[0]);
            return row ? { id: row.id, interaction_type: row.interaction_type, occurred_at: row.occurred_at,
              outcome_code: row.outcome_code, summary: row.summary, next_action_at: row.next_action_at,
              created_at: row.created_at, actor_name: "Coordinator" } : null;
          }
          if (this.sql.includes("SELECT id,branch_id,title,starts_at,ends_at,status") && this.sql.includes("FROM event")) return eventRow;
          if (this.sql.includes("SELECT id,branch_id,title,description,starts_at,ends_at,timezone,location,status,visibility") && this.sql.includes("FROM event")) return eventRow;
          if (this.sql.includes("SELECT id,account_status FROM staff_profile")) return { id: STAFF_PROFILE_ID, account_status: "active" };
          if (this.sql.includes("SELECT sra.id FROM staff_role_assignment")) return { id: "active-role-assignment" };
          if (this.sql.includes("SELECT target_team.id") &&
              this.sql.includes("FROM team target_team") &&
              this.sql.includes("target_team.is_active = 1") &&
              !this.sql.includes("target_contact_read_capability.code = 'contacts.read'") &&
              !this.sql.includes("target_read_capability.code = 'followup.read'")) {
            return teamRows.some((team) =>
              team.id === this.values[0] &&
              team.branch_id === this.values[1] &&
              team.is_active === 1
            ) ? { id: this.values[0] } : null;
          }
          if (this.sql.includes("SELECT target_team.id") &&
              this.sql.includes("FROM team target_team") &&
              this.sql.includes("target_contact_read_capability.code = 'contacts.read'")) {
            return contactTeamTargetEligible ? { id: this.values[0] } : null;
          }
          if (this.sql.includes("SELECT target_team.id") &&
              this.sql.includes("FROM team target_team") &&
              this.sql.includes("target_read_capability.code = 'followup.read'")) {
            return followupTeamTargetEligible ? { id: this.values[0] } : null;
          }
          if (this.sql.includes("SELECT t.id, t.is_active, t.deleted_at, b.is_active AS branch_is_active") &&
              this.sql.includes("FROM team t") && this.sql.includes("JOIN branch b")) {
            return this.values[0] === OWN_TEAM_ID && this.values[1] === BRANCH_ID
              ? { id: OWN_TEAM_ID, is_active: 1, deleted_at: null, branch_is_active: 1 }
              : null;
          }
          if (this.sql.includes("SELECT sp.id, sp.must_change_password") && this.sql.includes("FROM staff_profile sp")) {
            const target = profiles.find((profile) => profile.id === this.values[0]);
            return target ? { id: target.id, must_change_password: 0 } : null;
          }
          if (this.sql.includes("SELECT 1 AS eligible") && this.sql.includes("active_role.code = 'team_leader'")) {
            return null;
          }
          if (this.sql.includes("SELECT id FROM staff_team_membership") && this.sql.includes("team_id = ?")) {
            return null;
          }
          if (this.sql.includes("SELECT id, name, is_active, deleted_at FROM team WHERE id")) {
            return this.values[0] === OWN_TEAM_ID && this.values[1] === BRANCH_ID
              ? { id: OWN_TEAM_ID, name: "Welcome Team", is_active: 1, deleted_at: null }
              : null;
          }
          if (this.sql.includes("FROM team WHERE id")) return [OWN_TEAM_ID, OTHER_TEAM_ID].includes(this.values[0]) ? { id: this.values[0] } : null;
          if (this.sql.includes("SELECT id,event_id,branch_id,starts_at,ends_at,revoked_at FROM event_staff_assignment")) return eventStaffAssignment;
          if (this.sql.includes("SELECT id,event_id,branch_id,starts_at,ends_at,revoked_at FROM event_team_assignment")) return eventTeamAssignment;
          if (this.sql.includes("SELECT id, branch_id, first_name") && this.sql.includes("FROM contact")) {
            return {
              id: CONTACT_ID,
              branch_id: BRANCH_ID,
              first_name: "Ama",
              last_name: "Mensah",
              preferred_name: null,
              contact_status: "active",
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
            };
          }
          if (this.sql.includes("FROM staff_profile") && this.sql.includes("WHERE auth_user_id = ?")) return staff;
          if (this.sql.includes("SELECT id FROM contact") && this.sql.includes("contact_status <> 'merged'")) {
            return this.values[0] === CONTACT_ID && this.values[1] === BRANCH_ID ? { id: CONTACT_ID } : null;
          }
          if (this.sql.includes("SELECT id FROM contact") && this.sql.includes("WHERE id = ? AND branch_id = ?")) {
            return this.values[0] === CONTACT_ID && this.values[1] === BRANCH_ID ? { id: CONTACT_ID } : null;
          }
          if (this.sql.includes("SELECT COUNT(*) AS count") && this.sql.includes("FROM followup_task_assignment_removal_audit")) {
            return { count: activeFollowupWorkCount };
          }
          if (this.sql.includes("AS unassigned_count") &&
              this.sql.includes("AS historical_count") &&
              this.sql.includes("FROM followup_task_assignment_removal_audit")) {
            return { unassigned_count: activeFollowupWorkCount, historical_count: 0 };
          }
          if (this.sql.includes("SELECT COUNT(*) AS count") && this.sql.includes("FROM followup_task")) {
            return { count: activeFollowupWorkCount };
          }
          if (this.sql.includes("SELECT ca.id, ca.contact_id, ca.branch_id") && this.sql.includes("FROM contact_assignment ca")) {
            return {
              id: "assignment-1",
              contact_id: CONTACT_ID,
              branch_id: BRANCH_ID,
              assignee_user_id: "10000000-0000-4000-8000-000000000003",
              team_id: null,
              assigned_by: AUTH_USER_ID,
              starts_at: "2026-11-20T09:00:00.000Z",
              ends_at: null,
              reason: "Missions leader assigned this contact to a field worker.",
              created_at: "2026-11-20T09:00:00.000Z",
              assignee_name: "Assigned Worker",
              team_name: null,
              assigned_by_name: "Test Staff",
            };
          }
          if (this.sql.includes("SELECT tm.team_id") &&
              this.sql.includes("FROM staff_team_membership tm") &&
              this.sql.includes("JOIN contact_assignment ca")) {
            return roleCode === "team_leader" ? { team_id: OWN_TEAM_ID } : null;
          }
          if (this.sql.includes("SELECT ca.team_id") && this.sql.includes("FROM contact_assignment ca")) {
            return roleCode === "team_leader" ? { team_id: OWN_TEAM_ID } : null;
          }
          if (this.sql.includes("SELECT ca.assignee_user_id") && this.sql.includes("FROM contact_assignment ca")) {
            return roleCode === "team_leader"
              ? { assignee_user_id: null, team_id: OWN_TEAM_ID, starts_at: "2026-11-20T09:00:00.000Z", assignee_name: null, assignee_status: null, team_name: "Welcome Team" }
              : { assignee_user_id: OTHER_STAFF_ID.replace("20000000", "10000000"), team_id: null, starts_at: "2026-11-20T09:00:00.000Z", assignee_name: "Assigned Worker", assignee_status: "active", team_name: null };
          }
          if (this.sql.includes("SELECT sp.id AS profile_id, sp.auth_user_id") && this.sql.includes("FROM staff_profile sp")) {
            return followupTargetEligible ? { profile_id: STAFF_PROFILE_ID, auth_user_id: AUTH_USER_ID } : null;
          }
          if (this.sql.includes("SELECT target_staff.id") && this.sql.includes("followup.read")) {
            return followupTargetEligible ? { id: STAFF_PROFILE_ID } : null;
          }
          if (this.sql.includes("SELECT sp.auth_user_id") &&
              this.sql.includes("FROM staff_profile sp") &&
              this.sql.includes("target_read_capability.code = 'contacts.read'")) {
            return contactTargetEligible ? { auth_user_id: AUTH_USER_ID } : null;
          }
          if (this.sql.includes("SELECT sp.auth_user_id") && this.sql.includes("FROM staff_profile sp")) {
            return { auth_user_id: "10000000-0000-4000-8000-000000000003" };
          }
          if (this.sql.includes("FROM followup_task") && this.sql.includes("SELECT id, status, team_id, assignee_user_id")) {
            return { id: "90000000-0000-4000-8000-000000000001", status: "open", team_id: null, assignee_user_id: followupTaskAssigneeUserId };
          }
          if (this.sql.includes("FROM followup_task") && this.sql.includes("SELECT id, branch_id, contact_id, assignee_user_id")) {
            return {
              id: "90000000-0000-4000-8000-000000000001",
              branch_id: BRANCH_ID,
              contact_id: CONTACT_ID,
              assignee_user_id: AUTH_USER_ID,
              team_id: null,
              priority: 2,
              due_at: null,
              status: followupTaskStatus,
              task_note: "Follow up with visitor",
              created_at: "2026-11-21T12:00:00.000Z",
              updated_at: "2026-11-21T12:30:00.000Z",
            };
          }
          if (this.sql.includes("FROM contact c") && this.sql.includes("SELECT c.id")) {
            return {
              id: CONTACT_ID,
              branch_id: BRANCH_ID,
              first_name: "Ama",
              last_name: "Mensah",
              preferred_name: null,
              phone_e164: this.values[0] === 1 ? "+233241234567" : null,
              phone_display: this.values[0] === 1 ? "024 123 4567" : null,
              email_normalized: this.values[0] === 1 ? "ama@example.com" : null,
              age_range: null,
              preferred_language: null,
              contact_status: "active",
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
              scoped_total: 1,
            };
          }
          if (this.sql.includes("FROM contact_interaction") &&
              (this.sql.includes("SELECT id, interaction_type") || this.sql.includes("SELECT i.id, i.interaction_type"))) {
            return {
              id: this.values[0],
              interaction_type: "call",
              occurred_at: "2026-11-21T12:00:00.000Z",
              outcome_code: "answered",
              summary: "Spoke with visitor",
              next_action_at: null,
              created_at: "2026-11-21T12:00:01.000Z",
              actor_name: "Coordinator",
            };
          }
          if (this.sql.includes("FROM contact_note n") && this.sql.includes("SELECT n.id, n.body")) {
            return {
              id: this.values[0],
              body: "Arranged a follow-up call.",
              created_at: "2026-12-07T12:01:00.000Z",
              updated_at: "2026-12-07T12:01:00.000Z",
              author_name: "Coordinator",
            };
          }
          if (this.sql.includes("SELECT id, hex(request_digest) AS digest_hex") && this.sql.includes("FROM followup_task")) {
            return null;
          }
          if (this.sql.includes("JOIN branch b") && this.sql.includes("JOIN role_capability rc")) {
            const requestedCapability = this.values[2];
            const grant = capabilityRows.find(([code]) => code === requestedCapability);
            return grant ? { scope_mode: grant[1], sensitivity: "restricted" } : null;
          }
          return null;
        },
        async all() {
          calls.push({ kind: "all", sql: this.sql, values: this.values });
          if (this.sql.includes("FROM staff_profile sp") && this.sql.includes("roles_json")) {
            return { results: [{
              id: UNASSIGNED_STAFF_ID,
              full_name: "Unassigned Worker",
              account_status: "active",
              last_active_at: null,
              must_change_password: 0,
              roles_json: "[]",
            }] };
          }
          if (this.sql.includes("COUNT(*) OVER() AS scoped_total") && this.sql.includes("FROM contact c")) {
            return { results: [{
              id: CONTACT_ID,
              branch_id: BRANCH_ID,
              first_name: "Ama",
              last_name: "Mensah",
              preferred_name: null,
              phone_e164: null,
              phone_display: null,
              email_normalized: null,
              age_range: null,
              preferred_language: null,
              contact_status: "active",
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
              scoped_total: 1,
              assignment_assignee_user_id: AUTH_USER_ID,
              assignment_team_id: null,
              assignment_starts_at: "2026-01-01T00:00:00.000Z",
              assignment_assignee_name: "Test Staff",
              assignment_assignee_status: "active",
              assignment_team_name: null,
            }] };
          }
          if (this.sql.includes("FROM contact c") && this.sql.includes("team_member.auth_user_id")) {
            return { results: [{
              id: CONTACT_ID,
              branch_id: BRANCH_ID,
              first_name: "Ama",
              last_name: "Mensah",
              contact_status: "active",
            }] };
          }
          if (this.sql.includes("FROM event_staff_assignment a")) return { results: eventStaffAssignment ? [eventStaffAssignment] : [] };
          if (this.sql.includes("FROM event_team_assignment a")) return { results: eventTeamAssignment ? [eventTeamAssignment] : [] };
          if (this.sql.includes("SELECT DISTINCT sp.auth_user_id") && this.sql.includes("contact.capture.create")) {
            return { results: [
              { auth_user_id: AUTH_USER_ID },
              { auth_user_id: "10000000-0000-4000-8000-000000000003" },
            ] };
          }
          if (this.sql.includes("SELECT DISTINCT sp.auth_user_id,sp.full_name")) return { results: [{ auth_user_id: AUTH_USER_ID, full_name: "Test Staff" }] };
          if (this.sql.includes("SELECT id,name FROM team WHERE branch_id")) return { results: [{ id: OWN_TEAM_ID, name: "Welcome Team" }] };
          if (this.sql.includes("SELECT DISTINCT b.id, b.name, b.timezone")) {
            return { results: [{ id: BRANCH_ID, name: "Main Branch", timezone: "Africa/Accra" }] };
          }
          if (this.sql.includes("SELECT DISTINCT r.id AS role_id")) {
            return { results: [{
              role_id: "role-" + roleCode,
              code: roleCode,
              name: roleCode,
              branch_id: BRANCH_ID,
            }] };
          }
          if (this.sql.includes("SELECT DISTINCT c.code, rc.scope_mode")) {
            return { results: capabilityRows.map(([code, scope_mode]) => ({ code, scope_mode, branch_id: BRANCH_ID })) };
          }
          if (this.sql.includes("role_code, c.code AS capability_code")) {
            return { results: capabilityRows.map(([capability_code, scope_mode]) => ({
              role_code: roleCode, capability_code, scope_mode, sensitivity: "restricted",
            })) };
          }
          if (this.sql.includes("FROM contact_assignment_audit audit")) {
            return { results: [{
              id: "assignment-audit-1",
              assignment_id: "assignment-1",
              action: "assigned",
              reason: "Missions leader assigned this contact to a field worker.",
              created_at: "2026-12-07T12:00:00.000Z",
              actor_name: "Coordinator",
              assignee_type: "staff",
              assignee_name: "Assigned Worker",
              team_name: null,
            }] };
          }
          if (this.sql.includes("FROM contact_note n")) {
            return { results: [{
              id: "contact-note-1",
              author_user_id: AUTH_USER_ID,
              author_name: "Coordinator",
              body: "Arranged a follow-up call.",
              visibility: "branch_scope",
              team_id: null,
              created_at: "2026-12-07T12:01:00.000Z",
              updated_at: "2026-12-07T12:01:00.000Z",
            }] };
          }
          if (this.sql.includes("FROM team t")) {
            // Eight SELECT-expression timestamps precede the team filter bindings:
            // four contact-leader eligibility checks and four follow-up-leader checks.
            const branchRead = this.values[9] === 1;
            return { results: branchRead ? teamRows : teamRows.filter((team) => team.id === OWN_TEAM_ID) };
          }
          if (this.sql.includes("FROM staff_team_membership stm")) {
            const branchRead = this.values[3] === 1;
            return { results: branchRead ? membershipRows : membershipRows.filter((membership) => membership.team_id === OWN_TEAM_ID) };
          }
          if (this.sql.includes("SELECT id, full_name, account_status")) {
            const requested = new Set(this.values.map(String));
            return { results: profiles.filter((profile) => requested.has(profile.id)) };
          }
          if (this.sql.includes("FROM contact_interaction i")) {
            return { results: [{
              id: "90000000-0000-4000-8000-000000000001",
              interaction_type: "call",
              occurred_at: "2026-11-21T12:00:00.000Z",
              outcome_code: "answered",
              summary: "Spoke with visitor",
              next_action_at: null,
              created_at: "2026-11-21T12:00:01.000Z",
              actor_name: "Coordinator",
            }] };
          }
          return { results: [] };
        },
        async run() {
          calls.push({ kind: "run", sql: this.sql, values: this.values });
          if (this.sql.includes("INSERT OR IGNORE INTO contact_note")) {
            const [id, author_user_id, body, visibility, team_id, created_at, updated_at, client_request_id,
              request_digest, contact_id, branch_id] = this.values;
            const existing = [...noteRows.values()].find((row) =>
              row.branch_id === branch_id && row.author_user_id === author_user_id && row.client_request_id === client_request_id
            );
            if (!existing) noteRows.set(id, { id, author_user_id, body, visibility, team_id, created_at, updated_at,
              client_request_id, request_digest, contact_id, branch_id });
          } else if (this.sql.includes("INSERT OR IGNORE INTO contact_interaction")) {
            const [id, actor_user_id, interaction_type, occurred_at, outcome_code, summary, next_action_at,
              created_at, client_request_id, request_digest, contact_id, branch_id] = this.values;
            const existing = [...interactionRows.values()].find((row) =>
              row.branch_id === branch_id && row.actor_user_id === actor_user_id && row.client_request_id === client_request_id
            );
            if (!existing) interactionRows.set(id, { id, actor_user_id, interaction_type, occurred_at, outcome_code,
              summary, next_action_at, created_at, client_request_id, request_digest, contact_id, branch_id });
          } else if (this.sql.includes("INSERT INTO event_staff_assignment")) {
            const [id,event_id,branch_id,staff_auth_user_id,assignment_role,assigned_by,starts_at,ends_at,created_at] = this.values;
            eventStaffAssignment = { id,event_id,branch_id,staff_auth_user_id,assignment_role,starts_at,ends_at,revoked_at:null,created_at };
          } else if (this.sql.includes("INSERT INTO event_team_assignment")) {
            const [id,event_id,branch_id,team_id,assignment_role,assigned_by,starts_at,ends_at,created_at] = this.values;
            eventTeamAssignment = { id,event_id,branch_id,team_id,assignment_role,starts_at,ends_at,revoked_at:null,created_at };
          } else if (this.sql.includes("UPDATE event_staff_assignment SET revoked_at")) {
            eventStaffAssignment = { ...eventStaffAssignment, revoked_at: this.values[0] };
          } else if (this.sql.includes("UPDATE event_team_assignment SET revoked_at")) {
            eventTeamAssignment = { ...eventTeamAssignment, revoked_at: this.values[0] };
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(statements) {
      batches.push(statements.map((statement) => ({ sql: statement.sql, values: statement.values })));
      writes += statements.length;
      if (statements.some((statement) => statement.sql.includes("UPDATE followup_task"))) {
        followupTaskStatus = "completed";
      }
      for (const statement of statements) {
        if (statement.sql.includes("INSERT INTO event_staff_assignment")) {
          const [id,event_id,branch_id,staff_auth_user_id,assignment_role,assigned_by,starts_at,ends_at,created_at] = statement.values;
          eventStaffAssignment = { id,event_id,branch_id,staff_auth_user_id,assignment_role,starts_at,ends_at,revoked_at:null,created_at };
        } else if (statement.sql.includes("INSERT INTO event_team_assignment")) {
          const [id,event_id,branch_id,team_id,assignment_role,assigned_by,starts_at,ends_at,created_at] = statement.values;
          eventTeamAssignment = { id,event_id,branch_id,team_id,assignment_role,starts_at,ends_at,revoked_at:null,created_at };
        }
      }
      calls.push({ kind: "batch", statements: statements.length });
      return statements.map((statement) => ({
        success: true,
        // Contact assignment writes fire audit triggers, so D1 reports
        // two changes for each assignment statement (record + audit row).
        meta: {
          changes: statement.sql.includes("INSERT INTO contact_assignment_deletion_audit") ||
            statement.sql.includes("DELETE FROM contact_assignment") ? 1 :
            statement.sql.includes("INSERT INTO followup_task") ? 1 :
            statement.sql.includes("contact_assignment") ? 2 : 1,
        },
      }));
    },
  };

  return {
    calls,
    batches,
    get writes() { return writes; },
    setFollowupTaskAssigneeUserId(value) { followupTaskAssigneeUserId = value; },
    setActiveFollowupWorkCount(value) { activeFollowupWorkCount = value; },
    setFollowupTargetEligible(value) { followupTargetEligible = value; },
    setFollowupTeamTargetEligible(value) { followupTeamTargetEligible = value; },
    setContactTargetEligible(value) { contactTargetEligible = value; },
    setContactTeamTargetEligible(value) { contactTeamTargetEligible = value; },
    clearTeamMemberships() { membershipRows.length = 0; },
    noteRows,
    interactionRows,
    // Expose the fixture row so event publication/flyer tests can model
    // persisted D1 state independently from affected-row metadata.
    get eventRow() { return eventRow; },
    env: {
      DB,
      APP_ENV: "non-production",
      APP_ALLOWED_ORIGINS: "https://preview.example, http://localhost:5173",
      BETTER_AUTH_SECRET: "integration-test-secret-that-is-long-enough-123456",
      BETTER_AUTH_URL: "https://worker.example",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://preview.example",
      __TEST_SESSION_RESOLVER: async (request) => request.headers.has("Cookie")
        ? { user: { id: AUTH_USER_ID, email: "staff@example.com" } }
        : null,
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "server-only-synthetic-secret",
    },
  };
}

function authenticatedDirectoryRequest(path) {
  return new Request("https://worker.example" + path, {
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
    },
  });
}

test("team membership mutations gate audit rows on successful writes and verify persisted state", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function handleTeamMembershipMutation");
  const end = source.indexOf("\nasync function ", start + 1);
  assert.ok(start >= 0 && end > start, "team membership handler must remain discoverable");
  const handler = source.slice(start, end);

  assert.match(handler, /AND t\.is_active = 1 AND b\.is_active = 1/);
  assert.match(handler, /'team\.member\.added'[\s\S]*?WHERE EXISTS \([\s\S]*?FROM staff_team_membership[\s\S]*?WHERE id = \?/);
  assert.match(handler, /'team\.member\.role_changed'[\s\S]*?WHERE changes\(\) = 1/);
  assert.match(handler, /'team\.member\.revoked'[\s\S]*?WHERE changes\(\) = 1/);
  assert.match(handler, /updated\?\.membership_role === membershipRole && audit/);
  assert.match(handler, /updated\?\.revoked_at && audit/);
  assert.match(handler, /STAFF_TEAM_MEMBERSHIP_OVERLAP/);
  assert.doesNotMatch(handler, /TEAM_MEMBER_UPDATE_AUDIT_INCONSISTENT/);
  assert.doesNotMatch(handler, /TEAM_MEMBER_REVOKE_AUDIT_INCONSISTENT/);
  assert.doesNotMatch(handler, /results\[0\]\?\.meta\?\.changes/);
  assert.doesNotMatch(handler, /results\[1\]\?\.meta\?\.changes/);
});

test("team membership rejects a non-leader as a team leader before any D1 write", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/teams/" + OWN_TEAM_ID + "/members?branch_id=" + BRANCH_ID,
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ staff_profile_id: COVERED_STAFF_ID, membership_role: "leader" }),
    },
  ), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 409);
  assert.equal(payload.error.code, "TEAM_LEADER_ROLE_REQUIRED");
  assert.equal(fixture.batches.length, 0);
});

test("Team Leader directory reads return only own-team data and omit staff identities", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader");
  const { env, calls } = fixture;

  const teamsResponse = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/teams?branch_id=" + BRANCH_ID),
    env,
  );
  const teamsPayload = await teamsResponse.json();
  assert.equal(teamsResponse.status, 200);
  assert.deepEqual(teamsPayload.data.teams.map((team) => team.id), [OWN_TEAM_ID]);
  assert.equal(teamsPayload.data.teams[0].member_count, 1);
  assert.deepEqual(teamsPayload.data.teams[0].members, []);
  assert.doesNotMatch(JSON.stringify(teamsPayload), /Assigned Worker|Other Worker/);

  const contactsResponse = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts?limit=50&offset=0"),
    fixture.env,
  );
  const contactsPayload = await contactsResponse.json();
  assert.equal(contactsResponse.status, 200);
  assert.ok(contactsPayload.data.some((contact) => contact.id === CONTACT_ID));
  const contactQuery = calls.find((call) => call.kind === "all" && call.sql.includes("FROM contact c") && call.sql.includes("team_member.auth_user_id"));
  assert.ok(contactQuery);
  assert.match(contactQuery.sql, /JOIN staff_profile team_member\s+ON team_member\.id = tm\.staff_profile_id/);
  assert.match(contactQuery.sql, /team_member\.auth_user_id = \?/);
  assert.ok(contactQuery.values.includes(AUTH_USER_ID));
});

test("Field Worker, Follow-up Volunteer and Prayer Intercessor cannot read the team directory", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });

  for (const roleCode of ["field_worker", "follow_up_volunteer", "prayer_intercessor"]) {
    const fixture = authorizedDirectoryEnv(roleCode);
    for (const resource of ["teams"]) {
      const response = await worker.fetch(
        authenticatedDirectoryRequest("/api/v1/" + resource + "?branch_id=" + BRANCH_ID),
        fixture.env,
      );
      const payload = await response.json();
      assert.equal(response.status, 403, roleCode + " must not read " + resource);
      assert.equal(payload.error.code, "CAPABILITY_DENIED");
    }
    assert.equal(
      fixture.calls.some((call) => call.kind === "all" && (
        call.sql.includes("FROM team t")
      )),
      false,
      roleCode + " must be denied before team-directory queries",
    );
  }
});

test("all five non-admin roles are denied team management routes", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });

  const mutations = [
    {
      path: "/api/v1/teams",
      body: { branch_id: BRANCH_ID, name: "Must Not Create", description: null },
    },
    {
      path: "/api/v1/teams/" + OWN_TEAM_ID + "/members?branch_id=" + BRANCH_ID,
      body: { staff_profile_id: COVERED_STAFF_ID, membership_role: "member" },
    },
  ];

  for (const roleCode of [
    "coordinator",
    "team_leader",
    "field_worker",
    "follow_up_volunteer",
    "prayer_intercessor",
  ]) {
    const fixture = authorizedDirectoryEnv(roleCode);
    for (const mutation of mutations) {
      const response = await worker.fetch(new Request("https://worker.example" + mutation.path, {
        method: "POST",
        headers: {
          Cookie: "better-auth.session_token=verified-test-token",
          "X-Branch-Id": BRANCH_ID,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(mutation.body),
      }), fixture.env);
      const payload = await response.json();
      assert.equal(response.status, 403, roleCode + " must not manage " + mutation.path);
      assert.equal(payload.error.code, "CAPABILITY_DENIED");
    }
    assert.equal(fixture.writes, 0, roleCode + " must not write team records");
    assert.equal(
      fixture.calls.some((call) => call.kind === "batch" || call.kind === "run"),
      false,
      roleCode + " must be denied before any D1 mutation",
    );
  }
});

test("Coordinator can read the branch directory and staff names, but cannot manage teams", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");

  const teamsResponse = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/teams?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const teamsPayload = await teamsResponse.json();
  assert.equal(teamsResponse.status, 200);
  assert.deepEqual(
    teamsPayload.data.teams.map((team) => team.id).sort(),
    [OWN_TEAM_ID, OTHER_TEAM_ID].sort(),
  );
  assert.ok(teamsPayload.data.teams.some((team) =>
    team.members.some((member) => member.staff?.full_name === "Assigned Worker")
  ));

  const createResponse = await worker.fetch(new Request("https://worker.example/api/v1/teams", {
    method: "POST",
    headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
    body: JSON.stringify({ branch_id: BRANCH_ID, name: "Must Not Create", description: null }),
  }), fixture.env);
  const createPayload = await createResponse.json();
  assert.equal(createResponse.status, 403);
  assert.equal(createPayload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.writes, 0);
});

test("Admin/Pastor with branch management grant can create a team and writes audit in the same D1 batch", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor");
  const response = await worker.fetch(new Request("https://worker.example/api/v1/teams", {
    method: "POST",
    headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
    body: JSON.stringify({ branch_id: BRANCH_ID, name: "New Team", description: "Managed by Admin/Pastor" }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 201);
  assert.equal(payload.data.name, "New Team");
  assert.equal(fixture.writes, 2);
});

test("Admin/Pastor soft-deletes an unused team with typed confirmation and immutable audit", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor");
  fixture.clearTeamMemberships();
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/teams/" + OWN_TEAM_ID + "?branch_id=" + BRANCH_ID,
    {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        reason: "Team closed after its work and active memberships were transferred.",
        confirmation: "Welcome Team",
      }),
    },
  ), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.deleted, true);
  assert.equal(payload.data.historical_records_preserved, true);
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.batches[0].length, 2);
  assert.match(fixture.batches[0][0].sql, /SET is_active = 0, deleted_at = \?, deleted_by_profile_id = \?/);
  assert.match(fixture.batches[0][1].sql, /'team\.deleted'/);
  assert.equal(JSON.parse(fixture.batches[0][1].values[4]).historical_records_preserved, true);
});

test("Coordinator cannot soft-delete a team even with branch directory read", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/teams/" + OWN_TEAM_ID + "?branch_id=" + BRANCH_ID,
    {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        reason: "This role does not have team management rights.",
        confirmation: "Welcome Team",
      }),
    },
  ), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.writes, 0);
  assert.equal(fixture.batches.length, 0);
});

test("Admin/Pastor updates a scoped contact identity and receives the authorised D1 projection", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["contacts.read", "branch"],
    ["contacts.update", "branch"],
    ["contacts.contact_details.read", "branch"],
    ["contact.identity.update.scoped", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID,
    {
      method: "PATCH",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        first_name: "Ama",
        email: "ama@example.com",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.id, CONTACT_ID);
  assert.equal(payload.data.first_name, "Ama");
  assert.equal(payload.data.identity_redacted, false);
  assert.ok(fixture.calls.some((call) =>
    call.kind === "run" && call.sql.includes("UPDATE contact SET")
  ));
  assert.equal(payload.contact_id, undefined);
});

test("Field Worker without contact-update capability cannot edit a contact", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [["contacts.create", "branch"]]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID,
    {
      method: "PATCH",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ first_name: "Must not be saved" }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(
    fixture.calls.some((call) => call.kind === "run" && call.sql.includes("UPDATE contact SET")),
    false,
  );
});

test("Field Worker creates a visitor contact through the idempotent D1 capture route", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["contacts.create", "assigned"],
    ["contact.identity.capture", "assigned"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "capture-request-123456",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      first_name: "Ama",
      last_name: "Mensah",
      phone_e164: "+233241234567",
      phone_display: "024 123 4567",
      email: "ama@example.com",
      source_metadata: { device_type: "web" },
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.first_name, "Ama");
  assert.equal(payload.data.branch_id, BRANCH_ID);
  assert.equal(payload.data.identity_redacted, true);
  assert.equal(payload.data.phone_e164, null);
  assert.equal(payload.contact_id, undefined);
  const captureBatch = fixture.calls.find((call) => call.kind === "batch");
  assert.equal(captureBatch?.statements, 2, "capture must persist contact and capture provenance only; assignment is a separate authorised action");
  const contactInsert = fixture.batches.flat().find((statement) => statement.sql.includes("INSERT INTO contact"));
  assert.ok(contactInsert?.sql.includes("phone_display"));
  assert.equal(contactInsert.values[5], "+233241234567");
  assert.equal(contactInsert.values[6], "024 123 4567");
});

test("contact capture rejects phone/email when the actor lacks the separate identity-capture grant", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [["contacts.create", "assigned"]]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "capture-no-identity-grant",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ first_name: "Ama", phone_e164: "+233241234567" }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CONTACT_IDENTITY_CAPTURE_FORBIDDEN");
  assert.equal(fixture.calls.some((call) => call.kind === "batch"), false);
});

test("Team Leader contact capture requires a team-scoped create grant and active leader membership", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader", [
    ["contacts.create", "team"],
    ["contact.identity.capture", "team"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "team-leader-contact-capture",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ first_name: "Ama", phone_e164: "0241234567" }),
  }), fixture.env);
  assert.equal(response.status, 201);
  const authorizationQuery = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("JOIN branch b") &&
    call.values[2] === "contacts.create"
  );
  assert.ok(authorizationQuery);
  assert.ok(authorizationQuery.sql.includes("r.code = 'team_leader'"));
  assert.ok(authorizationQuery.sql.includes("membership_role = 'leader'"));
  assert.ok(authorizationQuery.sql.includes("active_capture_team.is_active = 1"));
});

test("contact detail read permission alone cannot authorize phone/email updates", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.update", "branch"],
    ["contacts.contact_details.read", "branch"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts/" + CONTACT_ID, {
    method: "PATCH",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ phone_e164: "+233241234567" }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CONTACT_IDENTITY_UPDATE_FORBIDDEN");
  assert.equal(fixture.calls.some((call) => call.kind === "run" && call.sql.includes("UPDATE contact SET")), false);
});

test("Coordinator contact detail read uses the branch-scoped Worker projection and redacts restricted identity", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const { env } = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/" + CONTACT_ID + "?branch_id=" + BRANCH_ID),
    env,
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.id, CONTACT_ID);
  assert.equal(payload.data.branch_id, BRANCH_ID);
  assert.equal(payload.data.first_name, "Ama");
  assert.equal(payload.data.identity_redacted, true);
  assert.equal(payload.data.phone_e164, null);
  assert.equal(payload.data.phone_display, null);
  assert.equal(payload.data.email_normalized, null);
  assert.deepEqual(payload.data.current_assignment, {
    assignee_type: "staff",
    label: "Assigned Worker",
    starts_at: "2026-11-20T09:00:00.000Z",
    assigned_to_me: false,
  });
  assert.equal(payload.contact, undefined);
});

test("Coordinator with scoped identity-read receives both canonical and display phone values", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [["contacts.contact_details.read", "branch"]]);
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/" + CONTACT_ID + "?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.phone_e164, "+233241234567");
  assert.equal(payload.data.phone_display, "024 123 4567");
  assert.equal(payload.data.identity_redacted, false);
  const projection = fixture.calls.find((call) => call.kind === "first" &&
    call.sql.includes("FROM contact c") && call.sql.includes("SELECT c.id"));
  assert.ok(projection?.sql.includes("THEN c.phone_display ELSE NULL END AS phone_display"));
});

test("Team Leader sees the name of their own assigned team, but not a staff directory projection", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader");
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/" + CONTACT_ID + "?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(payload.data.current_assignment, {
    assignee_type: "team",
    label: "Welcome Team",
    starts_at: "2026-11-20T09:00:00.000Z",
    assigned_to_me: false,
  });
});

test("Field Worker receives a generic assignee label without staff directory permission", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [["contacts.read", "assigned"]]);
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/" + CONTACT_ID + "?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.current_assignment.label, "Assigned staff member");
  assert.equal(payload.data.current_assignment.assignee_type, "staff");
});

test("Coordinator lists scoped contact interaction history from D1", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/interactions",
    {
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
      },
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data[0]?.interaction_type, "call");
  assert.equal(payload.data[0]?.summary, "Spoke with visitor");
  const query = fixture.calls.find((call) =>
    call.kind === "all" && call.sql.includes("FROM contact_interaction i")
  );
  assert.ok(query);
  assert.equal(query.values[0], CONTACT_ID);
  assert.equal(query.values[1], BRANCH_ID);
  assert.match(query.sql, /c\.contact_status <> 'merged'/);
  assert.match(query.sql, /LIMIT 100/);
});

test("Prayer Intercessor cannot read visitor contact interaction history", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("prayer_intercessor");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/interactions",
    {
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
      },
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(
    fixture.calls.some((call) => call.kind === "all" && call.sql.includes("FROM contact_interaction i")),
    false,
  );
});

test("Coordinator can read contact assignment history with responsible actor and target labels", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(authenticatedDirectoryRequest(
    "/api/v1/contacts/" + CONTACT_ID + "/assignment-history",
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data[0].action, "assigned");
  assert.equal(payload.data[0].actor_name, "Coordinator");
  assert.equal(payload.data[0].assignee_name, "Assigned Worker");
  assert.ok(fixture.calls.some((call) =>
    call.kind === "all" && call.sql.includes("FROM contact_assignment_audit audit")
  ));
  assert.ok(fixture.calls.some((call) =>
    call.kind === "all" && call.sql.includes("LEFT JOIN contact_assignment_deletion_audit deletion")
  ));
});

test("Coordinator permanently deletes an active assignment in an audited D1 batch", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [["contacts.assign", "branch"]]);
  fixture.setActiveFollowupWorkCount(1);
  fixture.setActiveFollowupWorkCount(1);
  const reason = "Remove the obsolete contact responsibility after reviewing the handoff.";
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assignments/assignment-1",
    {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.deleted_assignment_id, "assignment-1");
  assert.equal(payload.data.unassigned_task_count, 1);
  assert.equal(fixture.batches.length, 1);
  const statements = fixture.batches[0];
  assert.ok(statements[0].sql.includes("INSERT INTO contact_assignment_deletion_audit"));
  assert.ok(statements[1].sql.includes("INSERT INTO followup_task_assignment_removal_audit"));
  assert.ok(statements[2].sql.includes("UPDATE followup_task"));
  assert.ok(statements[3].sql.includes("INSERT INTO followup_task_event"));
  assert.ok(statements[4].sql.includes("DELETE FROM contact_assignment"));
  assert.equal(statements[0].values.includes(reason), true);
  assert.equal(fixture.calls.some((call) =>
    call.kind === "run" && /DELETE FROM (contact|followup_task|contact_followup_report)/.test(call.sql)
  ), false);
});

test("Prayer Intercessor cannot permanently remove a contact assignment", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("prayer_intercessor");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assignments/assignment-1",
    {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason: "Remove an outdated assignment from the contact." }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.calls.some((call) =>
    call.kind === "run" && call.sql.includes("DELETE FROM contact_assignment")
  ), false);
});

test("Prayer Intercessor cannot read visitor contact assignment history", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("prayer_intercessor");
  const response = await worker.fetch(authenticatedDirectoryRequest(
    "/api/v1/contacts/" + CONTACT_ID + "/assignment-history",
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.calls.some((call) =>
    call.kind === "all" && call.sql.includes("FROM contact_assignment_audit audit")
  ), false);
});

test("Coordinator contact note and interaction history identify the recording staff member", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const notesResponse = await worker.fetch(authenticatedDirectoryRequest(
    "/api/v1/contacts/" + CONTACT_ID + "/notes",
  ), fixture.env);
  const notesPayload = await notesResponse.json();
  const interactionsResponse = await worker.fetch(authenticatedDirectoryRequest(
    "/api/v1/contacts/" + CONTACT_ID + "/interactions",
  ), fixture.env);
  const interactionsPayload = await interactionsResponse.json();

  assert.equal(notesResponse.status, 200);
  assert.equal(notesPayload.data[0].author_name, "Coordinator");
  assert.equal(interactionsResponse.status, 200);
  assert.equal(interactionsPayload.data[0].actor_name, "Coordinator");
});

test("Follow-up Volunteer cannot read contact-note history from contact-read permission alone", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  // The broader contact-read grant is intentionally present here to prove
  // that it does not substitute for the dedicated note-history permission.
  const fixture = authorizedDirectoryEnv("follow_up_volunteer", [
    ["contacts.read", "branch"],
  ]);
  const response = await worker.fetch(authenticatedDirectoryRequest(
    "/api/v1/contacts/" + CONTACT_ID + "/notes",
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.calls.some((call) =>
    (call.kind === "all" || call.kind === "first") && call.sql.includes("FROM contact_note n")
  ), false);
  assert.equal(fixture.writes, 0);
});

test("Coordinator creates a contact note idempotently and rejects a changed retry payload", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [["contacts.note.create", "branch"]]);
  const send = (body) => worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/notes",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
        "Idempotency-Key": "contact-note-request-001",
      },
      body: JSON.stringify({ body }),
    },
  ), fixture.env);
  const first = await send("Arranged a follow-up call.");
  const firstPayload = await first.json();
  const replay = await send("Arranged a follow-up call.");
  const replayPayload = await replay.json();
  const changed = await send("Changed note content after submission.");

  assert.equal(first.status, 201);
  assert.equal(firstPayload.idempotent_replay, false);
  assert.equal(firstPayload.data.author_name, "Coordinator");
  assert.equal(firstPayload.data.body, "Arranged a follow-up call.");
  assert.equal(replay.status, 200);
  assert.equal(replayPayload.idempotent_replay, true);
  assert.equal(replayPayload.data.id, firstPayload.data.id);
  assert.equal(fixture.noteRows.size, 1);
  const storedNote = [...fixture.noteRows.values()][0];
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(fixture.env.BETTER_AUTH_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedNoteDigest = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(JSON.stringify({
      branch_id: BRANCH_ID,
      contact_id: CONTACT_ID,
      author_user_id: AUTH_USER_ID,
      body: "Arranged a follow-up call.",
      visibility: "branch_scope",
      team_id: null,
    })),
  ));
  assert.deepEqual(Buffer.from(storedNote.request_digest), Buffer.from(expectedNoteDigest));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");
  assert.equal(fixture.calls.filter((call) => call.kind === "run" && call.sql.includes("INSERT OR IGNORE INTO contact_note")).length, 1);
});

test("Coordinator records a contact interaction idempotently and rejects a changed retry payload", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const send = (summary) => worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/interactions",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
        "Idempotency-Key": "contact-interaction-request-001",
      },
      body: JSON.stringify({
        interaction_type: "call",
        occurred_at: "2026-11-21T12:00:00.000Z",
        outcome_code: "answered",
        summary,
      }),
    },
  ), fixture.env);
  const first = await send("Spoke with visitor");
  const firstPayload = await first.json();
  const replay = await send("Spoke with visitor");
  const replayPayload = await replay.json();
  const changed = await send("Changed interaction summary after submit");

  assert.equal(first.status, 201);
  assert.equal(firstPayload.idempotent_replay, false);
  assert.equal(firstPayload.data.interaction_type, "call");
  assert.equal(firstPayload.data.outcome_code, "answered");
  assert.equal(firstPayload.data.actor_name, "Coordinator");
  assert.equal(replay.status, 200);
  assert.equal(replayPayload.idempotent_replay, true);
  assert.equal(replayPayload.data.id, firstPayload.data.id);
  assert.equal(fixture.interactionRows.size, 1);
  const storedInteraction = [...fixture.interactionRows.values()][0];
  const hmacKey = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(fixture.env.BETTER_AUTH_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const expectedInteractionDigest = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(JSON.stringify({
      branch_id: BRANCH_ID,
      contact_id: CONTACT_ID,
      actor_user_id: AUTH_USER_ID,
      interaction_type: "call",
      occurred_at: "2026-11-21T12:00:00.000Z",
      outcome_code: "answered",
      summary: "Spoke with visitor",
      next_action_at: null,
    })),
  ));
  assert.deepEqual(Buffer.from(storedInteraction.request_digest), Buffer.from(expectedInteractionDigest));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");
  assert.equal(fixture.calls.filter((call) => call.kind === "run" && call.sql.includes("INSERT OR IGNORE INTO contact_interaction")).length, 1);
});

test("Prayer Intercessor cannot write visitor contact interactions", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("prayer_intercessor");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/interactions",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        interaction_type: "call",
        summary: "Must not be stored",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(
    fixture.calls.some((call) => call.kind === "run" || call.kind === "batch"),
    false,
  );
});

test("Admin/Pastor can assign a contact to an active staff member and receives the standard data envelope", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [["contacts.assign", "branch"]]);
  const response = await worker.fetch(new Request(`https://worker.example/api/v1/contacts/${CONTACT_ID}/assign`, {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      assignee_profile_id: COVERED_STAFF_ID,
      reason: "Missions leader assigned this visitor for follow-up.",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.ok, true);
  assert.equal(payload.data.assignee_profile_id, COVERED_STAFF_ID);
  assert.equal(payload.data.team_id, null);
  assert.equal(payload.assignment_id, payload.data.assignment_id);
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.writes, 5);
  const assignmentSql = fixture.batches[0].map((statement) => statement.sql);
  assert.ok(assignmentSql.some((sql) => sql.includes("INSERT INTO contact_assignment")));
  assert.ok(assignmentSql.some((sql) => sql.includes("INSERT INTO followup_task_event")));
  assert.ok(assignmentSql.some((sql) => sql.includes("UPDATE followup_task")));
  assert.ok(assignmentSql.some((sql) => sql.includes("INSERT OR IGNORE INTO staff_notification")));
  assert.match(assignmentSql[0], /future_assignment\.starts_at > \?/);
  assert.match(assignmentSql[1], /competing_assignment\.ends_at IS NULL/);
});

test("Team Leader can assign a contact only within the leader's active team", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader", [["contacts.assign", "team"]]);
  fixture.setActiveFollowupWorkCount(1);
  const response = await worker.fetch(new Request(`https://worker.example/api/v1/contacts/${CONTACT_ID}/assign`, {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      team_id: OWN_TEAM_ID,
      reason: "Team Leader routes this visitor to the Welcome Team.",
    }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 201);
  assert.equal(payload.data.team_id, OWN_TEAM_ID);
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.writes, 5);
  const handoffSql = fixture.batches[0].map((statement) => statement.sql);
  assert.ok(handoffSql.some((sql) => sql.includes("INSERT INTO contact_assignment")));
  assert.ok(handoffSql.some((sql) => sql.includes("INSERT INTO followup_task_event")));
  assert.ok(handoffSql.some((sql) => sql.includes("UPDATE followup_task")));
  const assignmentWriteSql = handoffSql.find((sql) => sql.includes("INSERT INTO contact_assignment"));
  assert.ok(assignmentWriteSql);
  assert.match(assignmentWriteSql, /followup\.read/);
  assert.match(assignmentWriteSql, /followup\.update/);
  assert.match(assignmentWriteSql, /target_team_leader_membership/);
  assert.ok(handoffSql.some((sql) =>
    sql.includes("INSERT OR IGNORE INTO staff_notification") &&
    sql.includes("'An open follow-up task has moved to your team with the contact assignment.'")
  ));
});

test("Team Leader cannot assign a contact to a different branch team", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader", [["contacts.assign", "team"]]);
  const response = await worker.fetch(new Request(`https://worker.example/api/v1/contacts/${CONTACT_ID}/assign`, {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      team_id: OTHER_TEAM_ID,
      reason: "Attempted to transfer a visitor outside the leader's team.",
    }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "TEAM_OUTSIDE_SCOPE");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("staff without contacts.assign cannot reassign a contact", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(new Request(`https://worker.example/api/v1/contacts/${CONTACT_ID}/assign`, {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      assignee_profile_id: COVERED_STAFF_ID,
      reason: "Attempted assignment without the required grant.",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Field Worker cannot reassign a contact with an assigned-scope grant", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["contacts.read", "assigned"],
    ["contacts.assign", "assigned"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "A field worker cannot change contact responsibility.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CONTACT_ASSIGNMENT_MANAGEMENT_REQUIRED");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
  assert.equal(fixture.calls.some((call) =>
    call.kind === "run" && call.sql.includes("INSERT INTO contact_assignment")
  ), false);
});

test("execution-only roles cannot assign contacts or reassign tasks even with over-broad branch grants", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });

  for (const roleCode of ["field_worker", "follow_up_volunteer", "prayer_intercessor"]) {
    const fixture = authorizedDirectoryEnv(roleCode, [
      ["contacts.read", "branch"],
      ["contacts.assign", "branch"],
      ["followup.read", "branch"],
      ["followup.assign", "branch"],
      ["followup.task.read.scoped", "branch"],
      ["followup.task.update.scoped", "branch"],
    ]);
    const headers = {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    };
    const assignContactResponse = await worker.fetch(new Request(
      "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          assignee_profile_id: COVERED_STAFF_ID,
          reason: "Execution-only roles cannot manage contact responsibility.",
        }),
      },
    ), fixture.env);
    const deleteAssignmentResponse = await worker.fetch(new Request(
      "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assignments/assignment-1",
      {
        method: "DELETE",
        headers,
        body: JSON.stringify({ reason: "Execution-only roles cannot revoke contact responsibility." }),
      },
    ), fixture.env);
    const reassignTaskResponse = await worker.fetch(new Request(
      "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001/assign",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          assignee_profile_id: COVERED_STAFF_ID,
          reason: "Execution-only roles cannot transfer queue responsibility.",
        }),
      },
    ), fixture.env);

    assert.equal(assignContactResponse.status, 403, roleCode + " cannot assign a contact");
    assert.equal((await assignContactResponse.json()).error.code, "CONTACT_ASSIGNMENT_MANAGEMENT_REQUIRED");
    assert.equal(deleteAssignmentResponse.status, 403, roleCode + " cannot delete a contact assignment");
    assert.equal((await deleteAssignmentResponse.json()).error.code, "CONTACT_ASSIGNMENT_MANAGEMENT_REQUIRED");
    assert.equal(reassignTaskResponse.status, 403, roleCode + " cannot reassign a follow-up task");
    assert.equal((await reassignTaskResponse.json()).error.code, "FOLLOWUP_ASSIGNMENT_MANAGEMENT_REQUIRED");
    assert.equal(fixture.batches.length, 0);
    assert.equal(fixture.writes, 0);
    assert.equal(fixture.calls.some((call) =>
      call.kind === "run" || call.kind === "batch" ||
      call.sql?.includes("SELECT id, status, team_id, assignee_user_id")
    ), false);
  }
});

test("Field Worker can read and update assigned work but cannot manually create follow-up tasks", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["contacts.read", "assigned"],
    ["followup.task.read.scoped", "assigned"],
    ["followup.task.update.scoped", "assigned"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "field-worker-manual-create-denied",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      assignee_user_id: AUTH_USER_ID,
      priority: 2,
      task_note: "A field worker cannot create a new queue item.",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_CREATE_NOT_AUTHORIZED");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
  assert.equal(fixture.calls.some((call) => call.kind === "batch" || call.kind === "run"), false);
});

test("Follow-up Volunteer can read and update assigned work but cannot manually create follow-up tasks", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("follow_up_volunteer", [
    ["contacts.read", "assigned"],
    ["followup.task.read.scoped", "assigned"],
    ["followup.task.update.scoped", "assigned"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "followup-volunteer-manual-create-denied",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      assignee_user_id: AUTH_USER_ID,
      priority: 2,
      task_note: "A volunteer cannot create a new queue item.",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_CREATE_NOT_AUTHORIZED");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
  assert.equal(fixture.calls.some((call) => call.kind === "batch" || call.kind === "run"), false);
});

test("execution-only roles cannot manually create queue tasks even with over-broad branch grants", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });

  for (const roleCode of ["field_worker", "follow_up_volunteer", "prayer_intercessor"]) {
    const fixture = authorizedDirectoryEnv(roleCode, [
      ["contacts.read", "branch"],
      ["followup.task.create", "branch"],
      ["followup.assign", "branch"],
      ["followup.task.read.scoped", "branch"],
      ["followup.task.update.scoped", "branch"],
    ]);
    const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Idempotency-Key": roleCode + "-over-broad-create-denied",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contact_id: CONTACT_ID,
        assignee_user_id: AUTH_USER_ID,
        priority: 2,
        task_note: "A capability scope alone must not turn an execution role into a queue manager.",
      }),
    }), fixture.env);
    const payload = await response.json();

    assert.equal(response.status, 403, roleCode + " must not create manual follow-up queue work");
    assert.equal(payload.error.code, "FOLLOWUP_CREATE_NOT_AUTHORIZED");
    assert.equal(fixture.batches.length, 0);
    assert.equal(fixture.writes, 0);
    assert.equal(fixture.calls.some((call) => call.kind === "run" || call.kind === "batch"), false);
  }
});

test("Field Workers and Follow-up Volunteers cannot rewrite assigned task priority, deadline or instructions", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });

  for (const roleCode of ["field_worker", "follow_up_volunteer"]) {
    for (const update of [
      { priority: 5 },
      { due_at: "2026-12-12T10:00:00.000Z" },
      { task_note: "Replace supervisor instructions." },
    ]) {
      const fixture = authorizedDirectoryEnv(roleCode, [
        ["followup.read", "assigned"],
        ["followup.update", "assigned"],
      ]);
      const response = await worker.fetch(new Request(
        "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001",
        {
          method: "PATCH",
          headers: {
            Cookie: "better-auth.session_token=verified-test-token",
            "X-Branch-Id": BRANCH_ID,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(update),
        },
      ), fixture.env);
      const payload = await response.json();

      assert.equal(response.status, 403, roleCode + " must not manage task scheduling/details");
      assert.equal(payload.error.code, "FOLLOWUP_TASK_DETAILS_MANAGEMENT_REQUIRED");
      assert.equal(fixture.batches.length, 0);
      assert.equal(fixture.writes, 0);
      assert.equal(fixture.calls.some((call) => call.kind === "run" || call.kind === "batch"), false);
    }
  }
});

test("assigned-scope and legacy task-create grants cannot authorise manual task creation", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const grantCases = [
    [
      ["followup.task.create", "assigned"],
      ["followup.assign", "assigned"],
      ["followup.task.read.scoped", "assigned"],
      ["followup.task.update.scoped", "assigned"],
    ],
    [
      ["followup.create", "assigned"],
      ["followup.assign", "assigned"],
      ["followup.task.read.scoped", "assigned"],
      ["followup.task.update.scoped", "assigned"],
    ],
  ];
  for (const [index, grants] of grantCases.entries()) {
    const fixture = authorizedDirectoryEnv("field_worker", grants);
    const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Idempotency-Key": "assigned-scope-create-denied-" + index,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contact_id: CONTACT_ID,
        assignee_user_id: AUTH_USER_ID,
        priority: 2,
        task_note: "Assigned-scope and legacy grants do not manage the task queue.",
      }),
    }), fixture.env);
    const payload = await response.json();

    assert.equal(response.status, 403);
    assert.equal(payload.error.code, "FOLLOWUP_CREATE_NOT_AUTHORIZED");
    assert.equal(fixture.batches.length, 0);
    assert.equal(fixture.writes, 0);
    assert.equal(fixture.calls.some((call) => call.kind === "run" || call.kind === "batch"), false);
  }
});

test("Field Worker cannot reassign an assigned follow-up task with an assigned-scope grant", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["followup.read", "assigned"],
    ["followup.update", "assigned"],
    ["followup.assign", "assigned"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "An assigned worker cannot hand this task to another person.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_ASSIGNMENT_MANAGEMENT_REQUIRED");
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
  assert.equal(fixture.calls.some((call) =>
    call.kind === "run" && call.sql.includes("UPDATE followup_task")
  ), false);
});

test("Admin/Pastor cannot create a follow-up task assigned to active staff without follow-up read and update access", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["followup.read", "branch"],
    ["followup.task.create", "branch"],
    ["followup.assign", "branch"],
    ["followup.update", "branch"],
  ]);
  fixture.setFollowupTargetEligible(false);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "ineligible-task-target-123",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      assignee_profile_id: COVERED_STAFF_ID,
      priority: 2,
      task_note: "Follow up with visitor",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_ASSIGNEE_NOT_ELIGIBLE");
  const targetLookup = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("SELECT sp.id AS profile_id, sp.auth_user_id")
  );
  assert.ok(targetLookup);
  assert.match(targetLookup.sql, /target_read_capability.code = 'followup.read'/);
  assert.match(targetLookup.sql, /target_update_capability.code = 'followup.update'/);
  assert.match(targetLookup.sql, /target_update_grant.scope_mode = target_read_grant.scope_mode/);
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Admin/Pastor cannot create a team follow-up task without an eligible active Team Leader", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["followup.read", "branch"],
    ["followup.task.create", "branch"],
    ["followup.assign", "branch"],
    ["followup.update", "branch"],
  ]);
  fixture.setFollowupTeamTargetEligible(false);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "team-without-leader-task-123",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      team_id: OWN_TEAM_ID,
      priority: 2,
      task_note: "Follow up with visitor",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 409);
  assert.equal(payload.error.code, "FOLLOWUP_TEAM_NO_ELIGIBLE_LEADER");
  const teamLookup = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("SELECT target_team.id") && call.sql.includes("FROM team target_team")
  );
  assert.ok(teamLookup);
  assert.match(teamLookup.sql, /target_team_leader_membership.membership_role = 'leader'/);
  assert.match(teamLookup.sql, /target_read_capability.code = 'followup.read'/);
  assert.match(teamLookup.sql, /target_update_capability.code = 'followup.update'/);
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Admin/Pastor cannot hand off a follow-up task to staff without active follow-up read and update grants", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["followup.read", "branch"],
    ["followup.assign", "branch"],
    ["followup.update", "branch"],
  ]);
  fixture.setFollowupTargetEligible(false);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "Transfer this task to an authorised follow-up worker.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_ASSIGNEE_NOT_ELIGIBLE");
  const targetLookup = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("SELECT sp.id AS profile_id, sp.auth_user_id")
  );
  assert.ok(targetLookup);
  assert.match(targetLookup.sql, /target_read_capability.code = 'followup.read'/);
  assert.match(targetLookup.sql, /target_update_capability.code = 'followup.update'/);
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Team Leader can create a follow-up task only within the leader's active team scope", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("team_leader", [
    ["followup.read", "team"],
    ["followup.task.create", "team"],
    ["followup.assign", "team"],
    ["followup.update", "team"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "team-leader-create-own-team-001",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      team_id: OWN_TEAM_ID,
      priority: 2,
      task_note: "Coordinate the assigned Welcome Team follow-up.",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.branch_id, BRANCH_ID);
  assert.equal(payload.data.contact_id, CONTACT_ID);
  assert.equal(fixture.writes, 3);
  assert.ok(fixture.calls.some((call) =>
    call.kind === "first" &&
    call.sql.includes("JOIN contact_assignment ca") &&
    call.sql.includes("membership_role = 'leader'")
  ));
  assert.ok(fixture.batches[0].some((statement) =>
    statement.sql.includes("INSERT INTO followup_task") && statement.values.includes(OWN_TEAM_ID)
  ));
});

test("Admin/Pastor can create an idempotent branch-scoped follow-up task assigned by Auth user ID", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["followup.read", "branch"],
    ["followup.task.create", "branch"],
    ["followup.assign", "branch"],
    ["followup.update", "branch"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/followup/tasks", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "request-key-123456",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contact_id: CONTACT_ID,
      assignee_user_id: AUTH_USER_ID,
      priority: 2,
      due_at: null,
      task_note: "Follow up with visitor",
    }),
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.id, "90000000-0000-4000-8000-000000000001");
  assert.equal(payload.data.branch_id, BRANCH_ID);
  assert.equal(payload.data.contact_id, CONTACT_ID);
  assert.equal(payload.data.assignee_user_id, AUTH_USER_ID);
  assert.equal(payload.data.status, "open");
  assert.equal(fixture.writes, 3);
  assert.ok(fixture.calls.some((call) => call.kind === "batch" && call.statements === 3));
});

test("Admin/Pastor cannot start or complete a follow-up task assigned to another staff member", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["followup.read", "branch"],
    ["followup.task.create", "branch"],
    ["followup.assign", "branch"],
    ["followup.update", "branch"],
  ]);
  fixture.setFollowupTaskAssigneeUserId("10000000-0000-4000-8000-000000000002");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001",
    {
      method: "PATCH",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "completed" }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "FOLLOWUP_TASK_EXECUTION_NOT_ASSIGNED");
  assert.equal(fixture.writes, 0);
});

test("Prayer Intercessor cannot update follow-up tasks without the follow-up update grant", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("prayer_intercessor");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/followup/tasks/90000000-0000-4000-8000-000000000001",
    {
      method: "PATCH",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "completed" }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(fixture.writes, 0);
});

test("contact detail reads fail closed when no active branch is selected", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts/" + CONTACT_ID, {
    headers: { Cookie: "better-auth.session_token=verified-test-token" },
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 400);
  assert.equal(payload.error.code, "BRANCH_REQUIRED");
  assert.equal(
    fixture.calls.some((call) => call.sql.includes("SELECT id FROM contact WHERE id = ?")),
    false,
  );
});

test("returns a stable 404 envelope for an unimplemented route", async () => {
  const { env } = fakeEnv();
  const response = await worker.fetch(new Request("https://worker.example/api/v1/not-yet-implemented"), env);
  const payload = await response.json();
  assert.equal(response.status, 404);
  assert.equal(payload.error.code, "ROUTE_NOT_FOUND");
  assert.ok(payload.request_id);
});


test("event draft CRUD and flyer routes reject anonymous access before D1 writes", async () => {
  const { env, calls } = fakeEnv();
  const branch = "30000000-0000-4000-8000-000000000001";
  const event = "40000000-0000-4000-8000-000000000001";
  const requests = [
    new Request(`https://worker.example/api/v1/events?branch_id=${branch}`),
    new Request("https://worker.example/api/v1/events", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Branch-Id": branch },
      body: JSON.stringify({ branch_id: branch, title: "Outreach", starts_at: "2026-11-29T08:00:00Z", ends_at: "2026-11-29T10:00:00Z", timezone: "Africa/Accra" }),
    }),
    new Request(`https://worker.example/api/v1/events/${event}?branch_id=${branch}`),
    new Request(`https://worker.example/api/v1/events/${event}?branch_id=${branch}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Updated outreach" }),
    }),
    new Request(`https://worker.example/api/v1/events/${event}/cancel?branch_id=${branch}`, { method: "POST" }),
    new Request(`https://worker.example/api/v1/events/${event}/flyer?branch_id=${branch}`),
    new Request(`https://worker.example/api/v1/events/${event}/flyer?branch_id=${branch}`, { method: "POST" }),
  ];
  for (const request of requests) {
    const response = await worker.fetch(request, env);
    const payload = await response.json();
    assert.equal(response.status, 401);
    assert.equal(payload.error.code, "UNAUTHENTICATED");
  }
  assert.equal(calls.length, 0);
});

test("event registration, check-in and closeout routes reject anonymous access before D1 writes", async () => {
  const { env, calls } = fakeEnv();
  const branch = "30000000-0000-4000-8000-000000000001";
  const event = "40000000-0000-4000-8000-000000000001";
  const registration = "50000000-0000-4000-8000-000000000001";
  const requests = [
    new Request(`https://worker.example/api/v1/events/${event}/registrations?branch_id=${branch}`),
    new Request(`https://worker.example/api/v1/events/${event}/registrations`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Branch-Id": branch },
      body: JSON.stringify({ idempotency_key: "registration-key-123", attendee_name: "Test Attendee", attendee_phone: null }),
    }),
    new Request(`https://worker.example/api/v1/events/${event}/registrations/${registration}/check-in`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Branch-Id": branch },
      body: JSON.stringify({ idempotency_key: "checkin-key-123" }),
    }),
    new Request(`https://worker.example/api/v1/events/${event}/closeout?branch_id=${branch}`),
    new Request(`https://worker.example/api/v1/events/${event}/closeout/submit`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Branch-Id": branch },
      body: JSON.stringify({ idempotency_key: "closeout-key-123", summary_notes: null }),
    }),
  ];
  for (const request of requests) {
    const response = await worker.fetch(request, env);
    const payload = await response.json();
    assert.equal(response.status, 401);
    assert.equal(payload.error.code, "UNAUTHENTICATED");
  }
  assert.equal(calls.length, 0);
});


test("password change and admin reset endpoints reject anonymous requests before database access", async () => {
  const { env, calls } = fakeEnv();
  const change = await worker.fetch(new Request("https://worker.example/api/v1/auth/password/change", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "A-strong-New-Password-2026!" }),
  }), env);
  const changePayload = await change.json();
  assert.equal(change.status, 401);
  assert.equal(changePayload.error.code, "UNAUTHENTICATED");

  const list = await worker.fetch(new Request("https://worker.example/api/v1/admin/password-reset-requests?branch_id=30000000-0000-4000-8000-000000000001"), env);
  const listPayload = await list.json();
  assert.equal(list.status, 401);
  assert.equal(listPayload.error.code, "UNAUTHENTICATED");
  assert.equal(calls.length, 0);
});

test("Admin/Pastor can load event assignment workspace, assign staff and teams, and revoke assignments", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: AUTH_USER_ID, email: "staff@example.com" }),
  );
  const fixture = authorizedDirectoryEnv("admin_pastor", [["events.manage", "branch"]]);
  const eventId = "40000000-0000-4000-8000-000000000001";
  const workspace = await worker.fetch(authenticatedDirectoryRequest("/api/v1/events/" + eventId + "/assignments?branch_id=" + BRANCH_ID), fixture.env);
  assert.equal(workspace.status, 200);
  const workspaceBody = await workspace.json();
  assert.equal(workspaceBody.ok, true);
  assert.equal(workspaceBody.data.staff_candidates[0].auth_user_id, AUTH_USER_ID);
  assert.equal(workspaceBody.data.team_candidates[0].id, OWN_TEAM_ID);

  const staffStart = "2026-12-01T10:00:00.000Z";
  const staffEnd = "2026-12-01T12:00:00.000Z";
  const staffResponse = await worker.fetch(new Request(
    "https://worker.example/api/v1/events/" + eventId + "/staff-assignments?branch_id=" + BRANCH_ID,
    {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ staff_auth_user_id: AUTH_USER_ID, assignment_role: "checkin", starts_at: staffStart, ends_at: staffEnd }),
    },
  ), fixture.env);
  assert.equal(staffResponse.status, 201);
  const staffBody = await staffResponse.json();
  assert.equal(staffBody.data.staff_auth_user_id, AUTH_USER_ID);
  assert.equal(staffBody.data.assignment_role, "checkin");
  assert.equal(staffBody.data.ends_at, staffEnd);

  const teamResponse = await worker.fetch(new Request(
    "https://worker.example/api/v1/events/" + eventId + "/team-assignments?branch_id=" + BRANCH_ID,
    {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ team_id: OWN_TEAM_ID, assignment_role: "ushering", starts_at: staffStart, ends_at: staffEnd }),
    },
  ), fixture.env);
  assert.equal(teamResponse.status, 201);
  const teamBody = await teamResponse.json();
  assert.equal(teamBody.data.team_id, OWN_TEAM_ID);
  assert.equal(teamBody.data.assignment_role, "ushering");

  const revoke = await worker.fetch(new Request(
    "https://worker.example/api/v1/events/" + eventId + "/staff-assignments/" + staffBody.data.id + "/revoke?branch_id=" + BRANCH_ID,
    { method: "POST", headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), fixture.env);
  assert.equal(revoke.status, 200);
  const revokeBody = await revoke.json();
  assert.equal(revokeBody.already_revoked, false);
  assert.ok(revokeBody.data.revoked_at);
});

test("non-admin staff cannot manage event assignment workspace or create assignments", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: AUTH_USER_ID, email: "staff@example.com" }),
  );
  const fixture = authorizedDirectoryEnv("field_worker");
  const eventId = "40000000-0000-4000-8000-000000000001";
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/events/" + eventId + "/team-assignments?branch_id=" + BRANCH_ID,
    {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ team_id: OWN_TEAM_ID, assignment_role: "ushering", starts_at: "2026-12-01T10:00:00.000Z" }),
    },
  ), fixture.env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "CAPABILITY_DENIED");
});


test("Admin/Pastor approval rotates the D1 credential, revokes sessions and returns a one-time password", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["staff.password_reset.manage", "branch"]]);
  const resetId = "90000000-0000-4000-8000-000000000002";
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/admin/password-reset-requests/" + resetId + "/approve",
    {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=synthetic-admin-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ branch_id: BRANCH_ID, reason: "Verified the staff member through a direct call" }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.status, "approved");
  assert.equal(payload.data.temporary_password_sent, false);
  assert.equal(payload.data.manual_handoff_required, true);
  assert.equal(payload.data.must_change_password, true);
  assert.equal(payload.data.password_expires_in_hours, 24);
  assert.match(payload.data.temporary_password, /[A-Z]/);
  assert.match(payload.data.temporary_password, /[a-z]/);
  assert.match(payload.data.temporary_password, /[0-9]/);

  assert.equal(fixture.batches.length, 2);
  assert.match(fixture.batches[0][0].sql, /UPDATE account SET password=/);
  assert.match(fixture.batches[0][1].sql, /DELETE FROM session/);
  assert.match(fixture.batches[1][0].sql, /UPDATE staff_profile/);
  assert.match(fixture.batches[1][1].sql, /UPDATE staff_password_reset_request/);
  assert.match(fixture.batches[1][2].sql, /INSERT INTO staff_password_reset_audit/);
  assert.equal(JSON.stringify(fixture.batches).includes(payload.data.temporary_password), false);
});

test("Admin/Pastor denial records a reason without changing the D1 credential", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["staff.password_reset.manage", "branch"]]);
  const resetId = "90000000-0000-4000-8000-000000000002";
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/admin/password-reset-requests/" + resetId + "/deny",
    {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=synthetic-admin-token", "X-Branch-Id": BRANCH_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ branch_id: BRANCH_ID, reason: "The request could not be independently verified" }),
    },
  ), fixture.env);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { status: "denied" });
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.batches.flat().some((statement) => /UPDATE account SET password=/.test(statement.sql)), false);
  assert.match(fixture.batches[0][0].sql, /status = 'denied'/);
  assert.match(fixture.batches[0][1].sql, /INSERT INTO staff_password_reset_audit/);
  assert.match(fixture.batches[0][1].values.join(" "), /The request could not be independently verified/);
});


test("public password reset is non-enumerating and records only eligible active staff requests", async () => {
  const unknown = fakeEnv();
  const known = fakeEnv();
  unknown.env.SUPABASE_SERVICE_ROLE_KEY = "server-only-synthetic-secret";
  known.env.SUPABASE_SERVICE_ROLE_KEY = "server-only-synthetic-secret";
  const originalPrepare = known.env.DB.prepare.bind(known.env.DB);
  const writes = [];
  const originalBatch = known.env.DB.batch.bind(known.env.DB);
  known.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    statement.sql = sql;
    if (sql.includes("SELECT sp.id AS profile_id, sra.branch_id")) {
      statement.first = async () => ({ profile_id: "20000000-0000-4000-8000-000000000002", branch_id: "30000000-0000-4000-8000-000000000001" });
    }
    return statement;
  };
  known.env.DB.batch = async (statements) => {
    writes.push(...statements.map((statement) => ({ sql: statement.sql, values: statement.values })));
    const results = await originalBatch(statements);
    return results.length > 0
      ? results
      : statements.map(() => ({ success: true, meta: { changes: 1 } }));
  };
  const send = (env, email) => worker.fetch(new Request("https://worker.example/api/v1/auth/password-reset-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ email }),
  }), env);
  const unknownResponse = await send(unknown.env, "unknown@example.test");
  const knownResponse = await send(known.env, " STAFF@EXAMPLE.TEST ");
  const unknownBody = await unknownResponse.json();
  const knownBody = await knownResponse.json();
  assert.equal(unknownResponse.status, 200);
  assert.equal(knownResponse.status, 200);
  assert.equal(knownBody.ok, unknownBody.ok);
  assert.equal(knownBody.message, unknownBody.message);
  assert.notEqual(knownBody.request_id, unknownBody.request_id);
  assert.equal(JSON.stringify(knownBody).includes("staff@example.test"), false);
  assert.equal(writes.length, 2);
  assert.match(writes[0].sql, /INSERT INTO staff_password_reset_request/);
  assert.match(writes[1].sql, /INSERT INTO staff_password_reset_audit/);
  assert.equal(writes.some((write) => JSON.stringify(write.values ?? []).includes("STAFF@EXAMPLE.TEST")), false);
});

test("password change rotates the D1 credential before clearing the forced-change gate", async () => {
  const fixture = fakeEnv();
  fixture.env.__TEST_SESSION_RESOLVER = async () => ({ user: { id: AUTH_USER_ID, email: "staff@example.com" } });
  const originalPrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  const batches = [];
  fixture.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    statement.sql = sql;
    if (sql.includes("SELECT id, account_status, must_change_password, password_setup_expires_at")) {
      statement.first = async () => ({
        id: "20000000-0000-4000-8000-000000000002",
        account_status: "active",
        must_change_password: 1,
        password_setup_expires_at: "2099-01-01T00:00:00.000Z",
      });
    }
    return statement;
  };
  fixture.env.DB.batch = async (statements) => {
    batches.push(statements.map((statement) => ({ sql: statement.sql, values: statement.values })));
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/auth/password/change", {
    method: "POST",
    headers: { Cookie: "better-auth.session_token=synthetic-staff-token", "Content-Type": "application/json" },
    body: JSON.stringify({ password: "A-strong-New-Password-2026!" }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.password_changed, true);
  assert.equal(payload.data.must_change_password, false);
  assert.equal(batches.length, 2);
  assert.match(batches[0][0].sql, /UPDATE account SET password=/);
  assert.match(batches[1][0].sql, /SET must_change_password = 0/);
});

test("expired temporary-password gate blocks Better Auth credential mutation", async () => {
  const fixture = fakeEnv();
  fixture.env.__TEST_SESSION_RESOLVER = async () => ({ user: { id: AUTH_USER_ID, email: "staff@example.com" } });
  const originalPrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT id, account_status, must_change_password, password_setup_expires_at")) {
      statement.first = async () => ({
        id: "20000000-0000-4000-8000-000000000002",
        account_status: "active",
        must_change_password: 1,
        password_setup_expires_at: "2000-01-01T00:00:00.000Z",
      });
    }
    return statement;
  };
  const response = await worker.fetch(new Request("https://worker.example/api/v1/auth/password/change", {
    method: "POST",
    headers: { Cookie: "better-auth.session_token=synthetic-staff-token", "Content-Type": "application/json" },
    body: JSON.stringify({ password: "A-strong-New-Password-2026!" }),
  }), fixture.env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "PASSWORD_SETUP_EXPIRED");
  assert.equal(fixture.batches?.length ?? 0, 0);
});


test("staff role assignment and Admin/Pastor review endpoints enforce their capabilities", async () => {
  const fixture = authorizedDirectoryEnv("coordinator");
  const headers = {
    Cookie: "better-auth.session_token=verified-test-token",
    "X-Branch-Id": BRANCH_ID,
    "Content-Type": "application/json",
  };
  const assignment = await worker.fetch(new Request("https://worker.example/api/v1/staff/roles", {
    method: "POST",
    headers,
    body: JSON.stringify({
      target_profile_id: COVERED_STAFF_ID,
      role_code: "field_worker",
      starts_at: "2026-11-22T12:00:00.000Z",
      ends_at: null,
      reason: "The ministry appointment was approved.",
    }),
  }), fixture.env);
  const elevationList = await worker.fetch(new Request("https://worker.example/api/v1/staff/role-elevations", { headers }), fixture.env);
  const revocationList = await worker.fetch(new Request("https://worker.example/api/v1/staff/role-revocations", { headers }), fixture.env);

  for (const response of [assignment, elevationList, revocationList]) {
    const payload = await response.json();
    assert.equal(response.status, 403);
    assert.equal(payload.error.code, "CAPABILITY_DENIED");
  }
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});


test("staff directory includes branch-linked profiles with no role assignment and preserves branch isolation", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor");
  const response = await worker.fetch(new Request("https://worker.example/api/v1/staff?limit=50&offset=0", {
    headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID },
  }), fixture.env);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.data, [{
    id: UNASSIGNED_STAFF_ID,
    full_name: "Unassigned Worker",
    account_status: "active",
    must_change_password: false,
    roles: [],
  }]);
  const query = fixture.calls.find((call) => call.kind === "all" && call.sql.includes("FROM staff_profile sp") && call.sql.includes("roles_json"));
  assert.ok(query);
  assert.match(query.sql, /sp\.must_change_password/);
  assert.match(query.sql, /json_object\('assignment_id', sra2\.id/);
  const branchHistoryPredicate = query.sql.slice(query.sql.indexOf("WHERE ("));
  assert.match(branchHistoryPredicate, /sra\.branch_id = \?/);
  assert.match(branchHistoryPredicate, /FROM staff_access_audit saa/);
  assert.match(branchHistoryPredicate, /saa\.target_profile_id = sp\.id/);
  assert.match(branchHistoryPredicate, /saa\.branch_id = \?/);
  assert.doesNotMatch(branchHistoryPredicate, /sra\.revoked_at IS NULL/);
  assert.equal(query.values[4], BRANCH_ID, "the account-audit lookup must be restricted to the active branch");
});

test("Admin/Pastor role approval queues return the standard data envelope", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["staff.role.approve", "branch"]]);
  const headers = { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID };
  const elevations = await worker.fetch(new Request("https://worker.example/api/v1/staff/role-elevations", { headers }), fixture.env);
  const revocations = await worker.fetch(new Request("https://worker.example/api/v1/staff/role-revocations", { headers }), fixture.env);
  const elevationPayload = await elevations.json();
  const revocationPayload = await revocations.json();
  assert.equal(elevations.status, 200);
  assert.equal(revocations.status, 200);
  assert.deepEqual(elevationPayload.data, []);
  assert.deepEqual(revocationPayload.data, []);
});


test("Coordinator can assign a contact directly to an eligible branch-scoped field worker", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.assign", "branch"],
    ["contacts.read", "branch"],
    ["followup.read", "branch"],
    ["followup.update", "branch"],
  ]);
  fixture.setActiveFollowupWorkCount(1);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "Transfer visitor follow-up to an authorised field worker.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.assignee_profile_id, COVERED_STAFF_ID);
  const insert = fixture.batches.flat().find((statement) =>
    statement.sql.includes("INSERT INTO contact_assignment")
  );
  assert.ok(insert);
  assert.ok(insert.sql.includes("target_read_capability.code = 'contacts.read'"));
  assert.ok(insert.sql.includes("target_read_capability.code = 'followup.read'"));
  assert.ok(insert.sql.includes("target_update_capability.code = 'followup.update'"));
});

test("Coordinator can assign a contact to a team with an eligible Team Leader", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.assign", "branch"],
    ["contacts.read", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        team_id: OWN_TEAM_ID,
        reason: "Route visitor follow-up to a team with an eligible leader.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.team_id, OWN_TEAM_ID);
  const insert = fixture.batches.flat().find((statement) =>
    statement.sql.includes("INSERT INTO contact_assignment")
  );
  assert.ok(insert);
  assert.ok(insert.sql.includes("target_contact_read_capability.code = 'contacts.read'"));
});

test("Coordinator cannot assign a contact to active staff without scoped contacts.read access", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.assign", "branch"],
    ["contacts.read", "branch"],
  ]);
  fixture.setContactTargetEligible(false);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "Transfer visitor follow-up to an authorised field worker.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "ASSIGNEE_NOT_ELIGIBLE_FOR_CONTACTS");
  const targetLookup = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("SELECT sp.auth_user_id") &&
    call.sql.includes("target_read_capability.code = 'contacts.read'")
  );
  assert.ok(targetLookup);
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Coordinator cannot assign a contact to a team without an eligible active Team Leader", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.assign", "branch"],
    ["contacts.read", "branch"],
  ]);
  fixture.setContactTeamTargetEligible(false);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        team_id: OWN_TEAM_ID,
        reason: "Route visitor follow-up to an authorised team leader.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 409);
  assert.equal(payload.error.code, "TEAM_NO_ELIGIBLE_CONTACT_OWNER");
  const teamLookup = fixture.calls.find((call) =>
    call.kind === "first" && call.sql.includes("SELECT target_team.id") &&
    call.sql.includes("target_contact_read_capability.code = 'contacts.read'")
  );
  assert.ok(teamLookup);
  assert.equal(fixture.batches.length, 0);
  assert.equal(fixture.writes, 0);
});

test("Coordinator contact assignment inserts revalidate contact read permissions at the D1 boundary", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.assign", "branch"],
    ["contacts.read", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/assign",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        assignee_profile_id: COVERED_STAFF_ID,
        reason: "Transfer visitor follow-up to an authorised field worker.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  const insert = fixture.batches.flat().find((statement) =>
    statement.sql.includes("INSERT INTO contact_assignment")
  );
  assert.ok(insert);
  assert.ok(insert.sql.includes("target_read_capability.code = 'contacts.read'"));
  assert.ok(insert.sql.includes("target_read_grant.scope_mode IN ('branch', 'assigned')"));
});

test("Admin/Pastor can read branch-wide contact assignment progress when all required grants are present", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [
    ["contacts.read", "branch"],
    ["followup.read", "branch"],
    ["staff.directory.read", "branch"],
  ]);
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/assignment-summary?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(payload.data, []);
  const query = fixture.calls.find((call) => call.kind === "all" && call.sql.includes("WITH ranked_assignments"));
  assert.ok(query, "the summary must be calculated from branch-wide assignment and follow-up records");
  assert.match(query.sql, /c\.contact_status = 'active'/);
  assert.match(query.sql, /overdue_followup_count/);
  assert.equal(query.values[0], BRANCH_ID);
  assert.equal(query.values[3], BRANCH_ID);
});

test("non-admin staff cannot read the branch-wide contact assignment progress endpoint", async () => {
  const fixture = authorizedDirectoryEnv("coordinator", [
    ["contacts.read", "branch"],
    ["followup.read", "branch"],
    ["staff.directory.read", "branch"],
  ]);
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts/assignment-summary?branch_id=" + BRANCH_ID),
    fixture.env,
  );
  const payload = await response.json();
  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "ADMIN_PASTOR_REQUIRED");
  assert.equal(fixture.calls.some((call) => call.sql.includes("WITH ranked_assignments")), false);
});

test("contact capture notifies active branch staff with contact privileges without exposing visitor details", async () => {
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["contacts.create", "assigned"],
    ["contacts.read", "assigned"],
  ]);
  const response = await worker.fetch(new Request("https://worker.example/api/v1/contacts", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Idempotency-Key": "contact-capture-alert-test-1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ first_name: "Ama" }),
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 201);
  assert.equal(payload.data.first_name, "Ama");
  const recipientLookup = fixture.calls.find((call) =>
    call.kind === "all" && call.sql.includes("SELECT DISTINCT sp.auth_user_id") &&
    call.sql.includes("contact.capture.create")
  );
  assert.ok(recipientLookup, "recipients are selected from active branch contact grants");
  const notificationBatch = fixture.batches.find((batch) =>
    batch.some((statement) => statement.sql.includes("INSERT OR IGNORE INTO staff_notification") &&
      statement.sql.includes("'New contact added'"))
  );
  assert.ok(notificationBatch);
  assert.equal(notificationBatch.length, 2);
  assert.ok(notificationBatch.every((statement) => statement.sql.includes("'system'")));
  assert.ok(notificationBatch.every((statement) => statement.sql.includes("A new contact was captured in this branch")));
  assert.ok(notificationBatch.every((statement) => !statement.sql.includes("Ama")));
});

test("contact list returns exact counts limited to the reader's permission scope", async () => {
  const fixture = authorizedDirectoryEnv("field_worker", [
    ["contacts.read", "assigned"],
  ]);
  const response = await worker.fetch(
    authenticatedDirectoryRequest("/api/v1/contacts?limit=50&offset=0"),
    fixture.env,
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.total, 1);
  assert.equal(payload.data.length, 1);
});

test("Coordinator contact search matches normalized phone numbers as well as names", async () => {
  const { env, calls } = authorizedDirectoryEnv("coordinator", [
    ["contacts.read", "branch"],
    ["contacts.contact_details.read", "branch"],
    ["contacts.private_fields.read", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts?search=024%20123-4567",
    { headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), env);
  assert.equal(response.status, 200);
  const query = calls.find((call) => call.kind === "all" && call.sql.includes("FROM contact c") && call.sql.includes("SELECT c.id"));
  assert.ok(query);
  assert.match(query.sql, /COALESCE\(c\.phone_e164/);
  assert.match(query.sql, /COALESCE\(c\.phone_display/);
  assert.ok(query.values.includes("%0241234567%"));
  assert.ok(query.values.includes("%233241234567%"));
});

test("Coordinator with identity-read capability can search by email", async () => {
  const { env, calls } = authorizedDirectoryEnv("coordinator", [
    ["contacts.read", "branch"],
    ["contacts.contact_details.read", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts?search=ama%40example.com",
    { headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), env);
  assert.equal(response.status, 200);
  const query = calls.find((call) => call.kind === "all" && call.sql.includes("FROM contact c") && call.sql.includes("SELECT c.id"));
  assert.ok(query);
  assert.equal(query.values[13], 1, "email search must be enabled for contact identity-read");
  assert.ok(query.values.includes("%ama@example.com%"));
});

test("ordinary name searches keep the optional phone predicate valid without phone parameters", async () => {
  const { env, calls } = authorizedDirectoryEnv("coordinator", [
    ["contacts.read", "branch"],
  ]);
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts?search=Elvis",
    { headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), env);
  assert.equal(response.status, 200);
  const query = calls.find((call) => call.kind === "all" && call.sql.includes("FROM contact c") && call.sql.includes("SELECT c.id"));
  assert.ok(query);
  assert.match(query.sql, /0 = 1/);
});

test("Field Worker cannot discover contacts by hidden email or phone without identity-read capability", async () => {
  for (const search of ["hidden@example.test", "024 123-4567"]) {
    const { env, calls } = authorizedDirectoryEnv("field_worker", [
      ["contacts.read", "assigned"],
    ]);
    const response = await worker.fetch(new Request(
      "https://worker.example/api/v1/contacts?search=" + encodeURIComponent(search),
      { headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
    ), env);
    assert.equal(response.status, 200);
    const query = calls.find((call) => call.kind === "all" && call.sql.includes("FROM contact c") && call.sql.includes("SELECT c.id"));
    assert.ok(query);
    assert.match(query.sql, /OR \(\? = 1 AND COALESCE\(c\.email_normalized, ''\) LIKE \?\)/);
    assert.match(query.sql, /OR \(\? = 1 AND \(/);
    assert.equal(query.values[13], 0, "email search must be disabled without contact identity-read");
    assert.equal(query.values[15], 0, "phone search must be disabled without contact identity-read");
  }
});

test("anonymous public event flyer reads require a live published event and never expose its private KV key", async () => {
  const { env } = fakeEnv();
  const eventId = "40000000-0000-4000-8000-000000000001";
  const objectKey = `events/${BRANCH_ID}/${eventId}/60000000-0000-4000-8000-000000000001.png`;
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const state = {
    id: eventId,
    branch_id: BRANCH_ID,
    ends_at: "2099-12-31T23:59:59.000Z",
    status: "published",
    visibility: "public",
    flyer_key: objectKey,
    flyer_content_type: "image/png",
    flyer_size: bytes.byteLength,
  };
  const querySql = [];
  env.DB.prepare = (sql) => ({
    bind(...values) {
      return {
        async first() {
          querySql.push({ sql, values });
          if (sql.includes("SELECT id, branch_id, ends_at, flyer_key")) {
            return state.status === "published" && state.visibility === "public" &&
              state.ends_at >= values[1] ? { ...state } : null;
          }
          if (sql.includes("SELECT flyer_key, flyer_content_type, flyer_size FROM event")) {
            return state.status === "published" && state.visibility === "public" &&
              state.ends_at >= values[2]
              ? { flyer_key: state.flyer_key, flyer_content_type: state.flyer_content_type, flyer_size: state.flyer_size }
              : null;
          }
          return null;
        },
      };
    },
  });
  let requestedKey = null;
  env.EVENT_MEDIA = {
    async getWithMetadata(key) {
      requestedKey = key;
      return { value: bytes.buffer, metadata: { contentType: "image/png" } };
    },
  };

  const response = await worker.fetch(new Request(
    `https://worker.example/api/v1/public-events/${eventId}/flyer`,
  ), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.equal(requestedKey, objectKey);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  assert.equal(querySql.length, 2, "publication state must be rechecked after reading private KV");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");

  const head = await worker.fetch(new Request(
    `https://worker.example/api/v1/public-events/${eventId}/flyer`, { method: "HEAD" },
  ), env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("public event flyer is immediately unavailable after the event is private, unpublished, ended or has no flyer", async () => {
  const { env } = fakeEnv();
  const eventId = "40000000-0000-4000-8000-000000000002";
  const objectKey = `events/${BRANCH_ID}/${eventId}/60000000-0000-4000-8000-000000000002.png`;
  const state = {
    id: eventId, branch_id: BRANCH_ID, ends_at: "2099-12-31T23:59:59.000Z",
    status: "published", visibility: "public", flyer_key: objectKey,
    flyer_content_type: "image/png", flyer_size: 24,
  };
  env.DB.prepare = (sql) => ({
    bind(...values) {
      return { async first() {
        if (sql.includes("SELECT id, branch_id, ends_at, flyer_key")) {
          return state.status === "published" && state.visibility === "public" &&
            state.ends_at >= values[1] && state.flyer_key ? { ...state } : null;
        }
        if (sql.includes("SELECT flyer_key, flyer_content_type, flyer_size FROM event")) {
          return state.status === "published" && state.visibility === "public" &&
            state.ends_at >= values[2]
            ? { flyer_key: state.flyer_key, flyer_content_type: state.flyer_content_type, flyer_size: state.flyer_size }
            : null;
        }
        return null;
      } };
    },
  });
  let reads = 0;
  env.EVENT_MEDIA = { async getWithMetadata() { reads += 1; return { value: new Uint8Array(24).buffer, metadata: { contentType: "image/png" } }; } };

  const url = `https://worker.example/api/v1/public-events/${eventId}/flyer`;
  for (const patch of [
    { visibility: "private" },
    { visibility: "public", status: "draft" },
    { visibility: "public", status: "published", ends_at: "2000-01-01T00:00:00.000Z" },
    { visibility: "public", status: "published", ends_at: "2099-12-31T23:59:59.000Z", flyer_key: null },
  ]) {
    Object.assign(state, patch);
    const response = await worker.fetch(new Request(url), env);
    assert.equal(response.status, 404);
  }
  assert.equal(reads, 0, "private, draft, expired or flyer-less events must not reach KV");
});

test("public event flyer response is denied when its object is replaced during the KV read", async () => {
  const { env } = fakeEnv();
  const eventId = "40000000-0000-4000-8000-000000000003";
  const oldKey = `events/${BRANCH_ID}/${eventId}/60000000-0000-4000-8000-000000000003.png`;
  const newKey = `events/${BRANCH_ID}/${eventId}/60000000-0000-4000-8000-000000000004.png`;
  let currentKey = oldKey;
  const state = {
    id: eventId, branch_id: BRANCH_ID, ends_at: "2099-12-31T23:59:59.000Z",
    status: "published", visibility: "public", flyer_content_type: "image/png", flyer_size: 24,
  };
  let queries = 0;
  env.DB.prepare = (sql) => ({
    bind(...values) {
      return { async first() {
        queries += 1;
        if (sql.includes("SELECT id, branch_id, ends_at, flyer_key")) {
          return { ...state, flyer_key: currentKey };
        }
        if (sql.includes("SELECT flyer_key, flyer_content_type, flyer_size FROM event")) {
          return { flyer_key: currentKey, flyer_content_type: state.flyer_content_type, flyer_size: state.flyer_size };
        }
        return null;
      } };
    },
  });
  env.EVENT_MEDIA = {
    async getWithMetadata() {
      currentKey = newKey;
      return { value: new Uint8Array(24).buffer, metadata: { contentType: "image/png" } };
    },
  };

  const response = await worker.fetch(new Request(
    `https://worker.example/api/v1/public-events/${eventId}/flyer`,
  ), env);
  assert.equal(response.status, 404);
  assert.equal(queries, 2);
});


test("event publication confirms a persisted published state when D1 reports zero changed rows", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["events.manage", "branch"]]);
  const eventId = fixture.eventRow.id;
  fixture.eventRow.starts_at = "2099-12-30T09:00:00.000Z";
  fixture.eventRow.ends_at = "2099-12-30T17:00:00.000Z";
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);

  fixture.env.DB.prepare = (sql) => {
    if (sql.startsWith("UPDATE event SET status='published'")) {
      return {
        bind() { return this; },
        async run() {
          fixture.eventRow.status = "published";
          fixture.eventRow.visibility = "public";
          return { success: true, meta: { changes: 0 } };
        },
      };
    }
    return basePrepare(sql);
  };

  const response = await worker.fetch(new Request(
    `https://worker.example/api/v1/events/${eventId}/publish`,
    { method: "POST", headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.status, "published");
  assert.equal(payload.data.visibility, "public");
  assert.equal(fixture.eventRow.status, "published");
});

test("published public event flyer removal confirms persisted state when D1 reports zero changed rows", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["events.manage", "branch"]]);
  const eventId = "40000000-0000-4000-8000-000000000001";
  const objectKey = `events/${BRANCH_ID}/${eventId}/synthetic.png`;
  fixture.eventRow.status = "published";
  fixture.eventRow.visibility = "public";
  fixture.eventRow.starts_at = "2099-12-30T09:00:00.000Z";
  fixture.eventRow.ends_at = "2099-12-30T17:00:00.000Z";
  fixture.eventRow.flyer_key = objectKey;
  fixture.eventRow.flyer_content_type = "image/png";
  fixture.eventRow.flyer_size = 24;
  const deletedKeys = [];
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);

  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("SELECT flyer_key FROM event")) {
      return { bind() { return this; }, async first() { return { flyer_key: fixture.eventRow.flyer_key }; } };
    }
    if (sql.startsWith("UPDATE event SET flyer_key=NULL")) {
      return {
        bind(...values) { this.values = values; return this; },
        async run() {
          fixture.eventRow.flyer_key = null;
          fixture.eventRow.flyer_content_type = null;
          fixture.eventRow.flyer_size = null;
          return { success: true, meta: { changes: 0 } };
        },
      };
    }
    if (sql.includes("SELECT status,visibility,flyer_key,flyer_content_type,flyer_size FROM event")) {
      return { bind() { return this; }, async first() { return { ...fixture.eventRow }; } };
    }
    return basePrepare(sql);
  };
  fixture.env.EVENT_MEDIA = {
    async delete(key) { deletedKeys.push(key); },
    async put() {},
    async getWithMetadata() { return { value: null, metadata: null }; },
  };

  const response = await worker.fetch(new Request(
    `https://worker.example/api/v1/events/${eventId}/flyer/remove?branch_id=${BRANCH_ID}`,
    { method: "POST", headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.removed, true);
  assert.equal(fixture.eventRow.flyer_key, null);
  assert.deepEqual(deletedKeys, [objectKey]);
});


test("published event flyer removal preserves a concurrent replacement when D1 reports zero changed rows", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["events.manage", "branch"]]);
  const eventId = "40000000-0000-4000-8000-000000000001";
  const oldKey = `events/${BRANCH_ID}/${eventId}/old.png`;
  const replacementKey = `events/${BRANCH_ID}/${eventId}/replacement.png`;
  fixture.eventRow.status = "published";
  fixture.eventRow.visibility = "public";
  fixture.eventRow.starts_at = "2099-12-30T09:00:00.000Z";
  fixture.eventRow.ends_at = "2099-12-30T17:00:00.000Z";
  fixture.eventRow.flyer_key = oldKey;
  fixture.eventRow.flyer_content_type = "image/png";
  fixture.eventRow.flyer_size = 24;
  const deletedKeys = [];
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);

  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("SELECT flyer_key FROM event")) {
      return { bind() { return this; }, async first() { return { flyer_key: oldKey }; } };
    }
    if (sql.startsWith("UPDATE event SET flyer_key=NULL")) {
      return {
        bind() { return this; },
        async run() {
          // A replacement lands after the remove handler reads the old key.
          fixture.eventRow.flyer_key = replacementKey;
          return { success: true, meta: { changes: 0 } };
        },
      };
    }
    if (sql.includes("SELECT status,visibility,flyer_key,flyer_content_type,flyer_size FROM event")) {
      return { bind() { return this; }, async first() { return { ...fixture.eventRow }; } };
    }
    return basePrepare(sql);
  };
  fixture.env.EVENT_MEDIA = {
    async delete(key) { deletedKeys.push(key); },
    async put() {},
    async getWithMetadata() { return { value: null, metadata: null }; },
  };

  const response = await worker.fetch(new Request(
    `https://worker.example/api/v1/events/${eventId}/flyer/remove?branch_id=${BRANCH_ID}`,
    { method: "POST", headers: { Cookie: "better-auth.session_token=verified-test-token", "X-Branch-Id": BRANCH_ID } },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 409);
  assert.equal(payload.error.code, "EVENT_CHANGED");
  assert.equal(fixture.eventRow.flyer_key, replacementKey);
  assert.deepEqual(deletedKeys, []);
});


function smsSandboxRequest(body) {
  return new Request("https://worker.example/api/v1/sms/sandbox-test", {
    method: "POST",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function smsSandboxConnectionRequest() {
  return new Request("https://worker.example/api/v1/sms/provider-check", {
    method: "GET",
    headers: {
      Cookie: "better-auth.session_token=verified-test-token",
      "X-Branch-Id": BRANCH_ID,
    },
  });
}

test("Arkesel credential check validates the preview API key without sending SMS or exposing balance", async (t) => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "  synthetic-preview-sandbox-key  \n";
  let providerCalls = 0;
  let providerMethod = "";
  let providerApiKey = "";
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") {
      providerCalls += 1;
      providerMethod = init?.method ?? "GET";
      providerApiKey = new Headers(init?.headers).get("api-key") ?? "";
      assert.equal(url.pathname, "/api/v2/clients/balance-details");
      assert.equal(init?.body, undefined);
      return Response.json({
        status: "success",
        data: { sms_balance: 1234, main_balance: 12.5 },
      });
    }
    throw new Error("Unexpected outbound URL in Arkesel credential check: " + url.origin);
  });

  const response = await worker.fetch(smsSandboxConnectionRequest(), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.connected, true);
  assert.equal(payload.data.provider, "Arkesel");
  assert.equal(providerCalls, 1);
  assert.equal(providerMethod, "GET");
  assert.equal(providerApiKey, "synthetic-preview-sandbox-key");
  assert.deepEqual(Object.keys(payload.data).sort(), ["checked_at", "connected", "message", "provider"]);
  assert.equal(Object.keys(payload.data).some((key) => /balance/i.test(key)), false);
  assert.equal(JSON.stringify(payload).includes("1234"), false);
  assert.equal(JSON.stringify(payload).includes("synthetic-preview-sandbox-key"), false);
});

test("Arkesel credential check reports rejected keys without exposing provider details", async (t) => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") {
      return Response.json({ status: "error", message: "sensitive provider diagnostic" }, { status: 401 });
    }
    throw new Error("Unexpected outbound URL in Arkesel credential check: " + url.origin);
  });

  const response = await worker.fetch(smsSandboxConnectionRequest(), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 502);
  assert.equal(payload.error.code, "ARKESEL_API_KEY_REJECTED");
  assert.equal(JSON.stringify(payload).includes("sensitive provider diagnostic"), false);
  assert.equal(JSON.stringify(payload).includes("synthetic-preview-sandbox-key"), false);
});


async function signedArkeselCallbackRequest({
  smsId = "sandbox-message-reference-1",
  status = "DELIVERED",
  secret = "synthetic-preview-webhook-secret",
  timestamp = String(Math.floor(Date.now() / 1000)),
  callbackId = "callback-test-0001",
  signatureOverride,
} = {}) {
  const canonicalPayload = JSON.stringify({ sms_id: smsId, status });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(`${timestamp}.${canonicalPayload}`));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const url = new URL("https://worker.example/api/v1/webhooks/arkesel/sms-delivery");
  url.searchParams.set("sms_id", smsId);
  url.searchParams.set("status", status);
  return new Request(url, { method: "GET", headers: {
    "X-Arkesel-Webhook-Id": callbackId,
    "X-Arkesel-Webhook-Timestamp": timestamp,
    "X-Arkesel-Webhook-Signature": signatureOverride ?? `v1=${signature}`,
  }});
}

test("Coordinator submits one server-forced Arkesel sandbox message with masked immutable audit", async (t) => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "  synthetic-preview-sandbox-key  \n";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  const auditEvents = [];
  let providerPayload = null;
  let providerApiKey = null;
  let providerCalls = 0;
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("INSERT INTO sms_sandbox_test_rate_limit")) {
      return {
        bind() { return this; },
        async first() { return { attempt_count: 1 }; },
      };
    }
    if (sql.includes("INSERT INTO sms_sandbox_test_audit")) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          auditEvents.push(this.values);
          return { success: true, meta: { changes: 1 } };
        },
      };
    }
    return basePrepare(sql);
  };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") {
      providerCalls += 1;
      providerPayload = JSON.parse(String(init?.body));
      providerApiKey = new Headers(init?.headers).get("api-key");
      return Response.json({
        status: "success",
        data: [{ id: "sandbox-message-reference-1", recipient: "+233241234567" }],
      });
    }
    throw new Error("Unexpected outbound URL in SMS sandbox test: " + url.origin);
  });

  const response = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "PCG Missions sandbox verification",
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.accepted, true);
  assert.equal(payload.data.mode, "sandbox");
  assert.equal(payload.data.provider_message_id, "sandbox-message-reference-1");
  assert.equal(providerCalls, 1);
  assert.equal(providerApiKey, "synthetic-preview-sandbox-key");
  assert.deepEqual(providerPayload, {
    sender: "PCGMissions",
    message: "PCG Missions sandbox verification",
    recipients: ["+233241234567"],
    sandbox: true,
    callback_url: "https://worker.example/api/v1/webhooks/arkesel/sms-delivery",
  });
  assert.deepEqual(auditEvents.map((row) => row[3]), ["send_requested", "send_accepted"]);
  assert.equal(auditEvents[0][4], "+233241••••67");
  assert.equal(auditEvents.some((row) => row.includes("+233241234567")), false);
  assert.equal(auditEvents.some((row) => row.includes("PCG Missions sandbox verification")), false);
});


test("Arkesel sandbox send remains available without callback signing configured", async (t) => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  // Deliberately omit ARKESEL_WEBHOOK_SECRET: no callback URL should be registered.
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("INSERT INTO sms_sandbox_test_rate_limit")) {
      return { bind() { return this; }, async first() { return { attempt_count: 1 }; } };
    }
    if (sql.includes("INSERT INTO sms_sandbox_test_audit")) {
      return { bind() { return this; }, async run() { return { success: true, meta: { changes: 1 } }; } };
    }
    return basePrepare(sql);
  };
  let providerPayload = null;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") {
      providerPayload = JSON.parse(String(init?.body));
      return Response.json({
        status: "success",
        data: [{ id: "sandbox-message-no-callback", recipient: "+233241234567" }],
      });
    }
    throw new Error("Unexpected outbound URL in SMS sandbox test: " + url.origin);
  });

  const response = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "Sandbox test without callback signing",
  }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.accepted, true);
  assert.equal(providerPayload.sandbox, true);
  assert.equal(Object.hasOwn(providerPayload, "callback_url"), false);
});

test("Arkesel delivery callback verifies HMAC, scopes accepted IDs and deduplicates replays", async () => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.live.send", "branch"]]);
  fixture.env.APP_ENV = "production";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  const insertedRows = [];
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("FROM sms_live_send_audit") && sql.includes("provider_message_id = ?")) {
      return { values: [], bind(...values) { this.values = values; return this; },
        async first() { return this.values[0] === "sandbox-message-reference-1"
          ? { branch_id: BRANCH_ID, actor_profile_id: STAFF_PROFILE_ID, contact_id: CONTACT_ID,
              idempotency_key: "callback-test-idempotency", sender_id: "PCG", message_characters: 12,
              recipient_masked: "+233200••••01" } : null; } };
    }
    if (sql.includes("INSERT INTO sms_live_delivery_callback")) {
      return { values: [], bind(...values) { this.values = values; return this; },
        async run() {
          const [callbackId, fingerprint] = this.values;
          if (insertedRows.some(row => row.callback_id === callbackId || row.payload_fingerprint === fingerprint)) {
            return { success: true, meta: { changes: 0 } };
          }
          insertedRows.push({ callback_id: callbackId, payload_fingerprint: fingerprint, values: this.values });
          return { success: true, meta: { changes: 1 } };
        } };
    }
    if (sql.includes("SELECT payload_fingerprint FROM sms_live_delivery_callback")) {
      return { values: [], bind(...values) { this.values = values; return this; },
        async first() { return insertedRows.find(row =>
          row.callback_id === this.values[0] || row.payload_fingerprint === this.values[1]) ?? null; } };
    }
    if (sql.includes("INSERT INTO sms_live_send_audit")) {
      return { values: [], bind(...values) { this.values = values; return this; },
        async run() { return { success: true, meta: { changes: 1 } }; } };
    }
    return basePrepare(sql);
  };
  // Keep a replay on the same signed timestamp even if the calls cross a second boundary.
  const signedTimestamp = String(Math.floor(Date.now() / 1000));
  const first = await worker.fetch(await signedArkeselCallbackRequest({ timestamp: signedTimestamp }), fixture.env);
  const firstPayload = await first.json();
  assert.equal(first.status, 200);
  assert.equal(firstPayload.data.duplicate, false);
  assert.equal(insertedRows.length, 1);
  assert.equal(insertedRows[0].values[2], BRANCH_ID);
  assert.equal(insertedRows[0].values[3], STAFF_PROFILE_ID);
  assert.equal(insertedRows[0].values[4], "sandbox-message-reference-1");
  assert.equal(insertedRows[0].values[5], "DELIVERED");
  assert.equal(insertedRows[0].values.some(value =>
    typeof value === "string" && (value.includes("+233241234567") || value.includes("message body"))), false);
  const replay = await worker.fetch(await signedArkeselCallbackRequest({ callbackId: "replay-new-id", timestamp: signedTimestamp }), fixture.env);
  const replayPayload = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayPayload.data.duplicate, true);
  assert.equal(insertedRows.length, 1);
});

test("Arkesel callback rejects invalid signatures and stale timestamps without writing", async () => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  let callbackWrites = 0;
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("INSERT INTO sms_sandbox_delivery_callback")) callbackWrites += 1;
    return basePrepare(sql);
  };
  const invalid = await signedArkeselCallbackRequest({ signatureOverride: `v1=${"0".repeat(64)}` });
  const invalidResponse = await worker.fetch(invalid, fixture.env);
  assert.equal(invalidResponse.status, 401);
  assert.equal((await invalidResponse.json()).error.code, "INVALID_SMS_CALLBACK_SIGNATURE");
  const stale = await signedArkeselCallbackRequest({ timestamp: String(Math.floor(Date.now() / 1000) - 600) });
  const staleResponse = await worker.fetch(stale, fixture.env);
  assert.equal(staleResponse.status, 401);
  assert.equal(callbackWrites, 0);
});

test("Arkesel callback acknowledges and ignores valid unknown message IDs", async () => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  let callbackWrites = 0;
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("SELECT branch_id, actor_profile_id") && sql.includes("FROM sms_sandbox_test_audit")) {
      return { bind() { return this; }, async first() { return null; } };
    }
    if (sql.includes("INSERT INTO sms_sandbox_delivery_callback")) callbackWrites += 1;
    return basePrepare(sql);
  };
  const response = await worker.fetch(await signedArkeselCallbackRequest({ smsId: "unknown-message-id" }), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.ignored, true);
  assert.equal(callbackWrites, 0);
});

test("Arkesel production callback fails closed without a webhook secret", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["sms.sandbox.test", "branch"]]);
  fixture.env.APP_ENV = "production";
  const response = await worker.fetch(await signedArkeselCallbackRequest(), fixture.env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "SMS_CALLBACK_NOT_CONFIGURED");
});

test("SMS sandbox denies roles without the sandbox capability before calling Arkesel", async (t) => {
  const fixture = authorizedDirectoryEnv("field_worker", [["contacts.read", "assigned"]]);
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  let providerCalls = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") providerCalls += 1;
    return Response.json({ status: "success", data: [] });
  });

  const response = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "Not authorized",
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CAPABILITY_DENIED");
  assert.equal(providerCalls, 0);
});

test("SMS sandbox is unavailable in production even with a configured test key", async () => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["sms.sandbox.test", "branch"]]);
  fixture.env.APP_ENV = "production";
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  const response = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "Production must never use this route",
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 404);
  assert.equal(payload.error.code, "SMS_SANDBOX_DISABLED");
});

test("SMS sandbox rejects client-controlled live-send fields and invalid recipients", async (t) => {
  const fixture = authorizedDirectoryEnv("admin_pastor", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  let providerCalls = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") providerCalls += 1;
    return Response.json({ status: "success", data: [] });
  });

  const injected = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "Attempted live send",
    sandbox: false,
  }), fixture.env);
  const invalidNumber = await worker.fetch(smsSandboxRequest({
    recipient: "0241234567",
    message: "Invalid local format",
  }), fixture.env);

  assert.equal(injected.status, 400);
  assert.equal((await injected.json()).error.code, "INVALID_SMS_SANDBOX_BODY");
  assert.equal(invalidNumber.status, 400);
  assert.equal((await invalidNumber.json()).error.code, "INVALID_SMS_SANDBOX_INPUT");
  assert.equal(providerCalls, 0);
});

test("SMS sandbox enforces five attempts per 15 minutes and audits the rate-limit decision", async (t) => {
  const fixture = authorizedDirectoryEnv("coordinator", [["sms.sandbox.test", "branch"]]);
  fixture.env.ARKESEL_API_KEY = "synthetic-preview-sandbox-key";
  fixture.env.ARKESEL_WEBHOOK_SECRET = "synthetic-preview-webhook-secret";
  const auditEvents = [];
  let providerCalls = 0;
  const basePrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    if (sql.includes("INSERT INTO sms_sandbox_test_rate_limit")) {
      return { bind() { return this; }, async first() { return null; } };
    }
    if (sql.includes("INSERT INTO sms_sandbox_test_audit")) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          auditEvents.push(this.values);
          return { success: true, meta: { changes: 1 } };
        },
      };
    }
    return basePrepare(sql);
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
    }
    if (url.origin === "https://sms.arkesel.com") providerCalls += 1;
    return Response.json({ status: "success", data: [] });
  });

  const response = await worker.fetch(smsSandboxRequest({
    recipient: "+233241234567",
    message: "Rate limit check",
  }), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 429);
  assert.equal(payload.error.code, "SMS_SANDBOX_RATE_LIMITED");
  assert.equal(providerCalls, 0);
  assert.deepEqual(auditEvents.map((row) => row[3]), ["rate_limited"]);
});

test("contact assignment labels respect branch-scoped staff and team directory access", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(source, /bestScope\(grants\.filter\(\(grant\) => grant\.code === "staff\.directory\.read"\)\.map\(\(grant\) => grant\.scopeMode\)\) === "branch"/);
  assert.match(source, /bestScope\(grants\.filter\(\(grant\) => grant\.code === "team\.read"\)\.map\(\(grant\) => grant\.scopeMode\)\) === "branch"/);
  assert.match(source, /: assignedToMe \? "You" : "Assigned staff member"/);
});

test("editing an already completed follow-up task preserves its original completion timestamp", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const updateStart = source.indexOf("async function updateFollowupTask(");
  const updateEnd = source.indexOf("\nasync function ", updateStart + 20);
  const updateHandler = source.slice(updateStart, updateEnd);
  assert.match(updateHandler, /SELECT id, status, team_id, assignee_user_id, completed_at/);
  assert.match(updateHandler, /task\.status === "completed" \? task\.completed_at : now/);
});

test("contact directory includes the responsible assignee for the latest active follow-up task", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function listContacts(");
  const end = source.indexOf("\nasync function ", start + 20);
  const handler = source.slice(start, end);
  assert.match(handler, /LEFT JOIN followup_task current_ft/);
  assert.match(handler, /ft\.status IN \('open', 'in_progress'\)/);
  assert.match(handler, /followupScopePredicate\(followupReadScope, "ft"/);
  assert.match(handler, /CASE WHEN ft\.status = 'in_progress' THEN 0 ELSE 1 END/);
  assert.match(handler, /current_followup_assignment:/);
  assert.match(handler, /followup_assignee_name \|\| "Assigned staff member"/);
});

test("Follow-up Volunteer reads tasks assigned directly to them without a separate contact-owner assignment", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("follow_up_volunteer", [["followup.read", "assigned"]]);
  const response = await worker.fetch(authenticatedDirectoryRequest("/api/v1/followup/tasks?status=open"), fixture.env);
  assert.equal(response.status, 200);
  const taskQuery = fixture.calls.find((call) => call.kind === "all" && call.sql.includes("FROM followup_task ft") && call.sql.includes("JOIN contact c"));
  assert.ok(taskQuery);
  assert.match(taskQuery.sql, /ft\.assignee_user_id = \? AND NOT EXISTS \(/);
  assert.match(taskQuery.sql, /ca\.reason = 'Auto-assigned to the capturing staff member'/);
  assert.doesNotMatch(taskQuery.sql, /AND EXISTS \(\s*SELECT 1 FROM contact_assignment ca/);
  assert.ok(taskQuery.values.includes(AUTH_USER_ID));
});

test("Follow-up task assignment does not grant full contact-profile access", () => {
  const source = readFileSync(new URL("../src/authorization.ts", import.meta.url), "utf8");
  const start = source.indexOf("AND ? = 'contact'");
  const end = source.indexOf("OR (", start + 20);
  const contactScope = source.slice(start, end);
  assert.match(contactScope, /FROM contact_assignment ca/);
  assert.doesNotMatch(contactScope, /FROM followup_task ft/);
});

test("assigned follow-up task authorization does not require contact ownership", () => {
  const source = readFileSync(new URL("../src/authorization.ts", import.meta.url), "utf8");
  const start = source.indexOf("AND ? = 'followup_task'");
  const end = source.indexOf("OR (", start + 20);
  const taskScope = source.slice(start, end);
  assert.match(taskScope, /ft\.assignee_user_id = sp\.auth_user_id/);
  assert.match(taskScope, /AND NOT EXISTS \([\s\S]*?FROM contact_assignment ca/);
  assert.doesNotMatch(taskScope, /AND EXISTS \(\s*SELECT 1 FROM contact_assignment ca/);
});

test("follow-up idempotency race returns the complete task response envelope", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function createFollowupTask(");
  const end = source.indexOf("\nasync function updateFollowupTask(", start + 20);
  const handler = source.slice(start, end);
  assert.match(handler, /if \(raced && raced\.digest_hex\.toLowerCase\(\) === digestHex\)\s*\{\s*return respondWithTask\(raced\.id, 200, true\);/);
});

test("task creation and handoff revalidate that direct or team recipients can read and execute follow-up work", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const helperStart = source.indexOf("function followupStaffTargetEligibilitySql");
  const helperEnd = source.indexOf("\nfunction followupTeamTargetEligibilitySql", helperStart);
  const staffEligibility = source.slice(helperStart, helperEnd);
  assert.match(staffEligibility, /target_read_capability\.code = 'followup.read'/);
  assert.match(staffEligibility, /target_update_capability\.code = 'followup.update'/);
  assert.match(staffEligibility, /target_update_grant\.scope_mode = target_read_grant\.scope_mode/);

  const createStart = source.indexOf("async function createFollowupTask(");
  const createEnd = source.indexOf("\nasync function updateFollowupTask(", createStart);
  const createHandler = source.slice(createStart, createEnd);
  assert.match(createHandler, /followupStaffTargetEligibilitySql\("sp", "\?"\)/);
  assert.match(createHandler, /followupTeamTargetEligibilitySql\("target_team", "target_team\.branch_id"\)/);

  const handoffStart = source.indexOf("async function reassignFollowupTask(");
  const handoffEnd = source.indexOf("\nasync function listStaffAudit(", handoffStart);
  const handoffHandler = source.slice(handoffStart, handoffEnd);
  assert.match(handoffHandler, /followupStaffTargetEligibilitySql\("sp", "\?"\)/);
  assert.match(handoffHandler, /followupTeamTargetEligibilitySql\("target_team", "target_team\.branch_id"\)/);
});

test("overview assignment summary attributes follow-up counts to the actual task assignee", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function listContactAssignmentSummary(");
  const end = source.indexOf("\nasync function ", start + 30);
  const handler = source.slice(start, end);
  assert.match(handler, /owner_counts AS \(/);
  assert.match(handler, /task_progress AS \(\s*SELECT ft\.assignee_user_id, ft\.team_id/);
  assert.match(handler, /LEFT JOIN task_progress tasks/);
  assert.doesNotMatch(handler, /FROM contact_owners owners\s+LEFT JOIN followup_task ft/);
});


test("Coordinator can submit an assigned-contact follow-up report and notify only currently permitted readers", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  let recipientScopeChecks = 0;
  const originalPrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    const originalFirst = statement.first.bind(statement);
    const originalAll = statement.all.bind(statement);
    statement.first = async (...args) => {
      if (sql.includes("AS direct_contact_assignment")) {
        return { direct_contact_assignment: 1, team_contact_assignment: 0 };
      }
      if (sql.includes("SELECT ca.id, ca.assignee_user_id, ca.team_id FROM contact_assignment ca")) {
        return {
          id: "90000000-0000-4000-8000-000000000098",
          assignee_user_id: AUTH_USER_ID,
          team_id: null,
        };
      }
      if (sql.includes("FROM contact_followup_report r") && sql.includes("WHERE r.id = ?")) {
        return {
          id: statement.values[0],
          contact_id: CONTACT_ID,
          interaction_type: "visit",
          outcome_code: "follow_up_required",
          report_body: "Visited the contact and agreed on a second meeting.",
          next_action: "Call to confirm the meeting",
          next_action_at: "2026-12-10T09:00:00.000Z",
          followup_task_id: "90000000-0000-4000-8000-000000000088",
          created_at: "2026-12-07T12:00:00.000Z",
          author_name: "Test Staff",
          authored_by_me: 1,
        };
      }
      if (sql.includes("SELECT 1 AS visible FROM contact c")) {
        recipientScopeChecks += 1;
        // A Team Leader scope for a different team must not hide a valid
        // direct-assignment scope held by the same staff account.
        return recipientScopeChecks === 1 ? null : { visible: 1 };
      }
      return originalFirst(...args);
    };
    statement.all = async (...args) => {
      if (sql.includes("SELECT DISTINCT sp.auth_user_id, sp.id AS staff_profile_id, rc.scope_mode")) {
        return { results: [{
          auth_user_id: "10000000-0000-4000-8000-000000000003",
          staff_profile_id: OTHER_STAFF_ID,
          scope_mode: "team",
        }, {
          auth_user_id: "10000000-0000-4000-8000-000000000003",
          staff_profile_id: OTHER_STAFF_ID,
          scope_mode: "assigned",
        }] };
      }
      return originalAll(...args);
    };
    return statement;
  };

  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/reports",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
        "Idempotency-Key": "report-route-idempotency-1",
      },
      body: JSON.stringify({
        interaction_type: "visit",
        outcome_code: "follow_up_required",
        report_body: "Visited the contact and agreed on a second meeting.",
        next_action: "Call to confirm the meeting",
        next_action_at: "2026-12-10T09:00:00.000Z",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.data.contact_id, CONTACT_ID);
  assert.equal(payload.data.author_name, "Test Staff");
  assert.equal(recipientScopeChecks, 2, "every granted scope must be tested for a matching current contact assignment");
  const reportAndNoticeBatch = fixture.batches.find((batch) =>
    batch.some((statement) => statement.sql.includes("INSERT INTO contact_followup_report")) &&
    batch.some((statement) => statement.sql.includes("INSERT OR IGNORE INTO staff_notification"))
  );
  assert.ok(reportAndNoticeBatch, "report and durable recipient notification must be committed in one D1 batch");
  assert.equal(reportAndNoticeBatch.length, 5);
  const taskStatement = reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("INSERT INTO followup_task")
  );
  const taskEventStatement = reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("INSERT INTO followup_task_event")
  );
  assert.ok(taskStatement, "a promised next action must create an actionable follow-up task");
  assert.ok(taskEventStatement, "the generated task must have an immutable lifecycle event");
  assert.equal(taskStatement.values[1], AUTH_USER_ID, "the generated task inherits the current direct owner");
  assert.equal(taskStatement.values[4], "Call to confirm the meeting");
  assert.equal(taskStatement.values[3], "2026-12-10T09:00:00.000Z");
  assert.equal(JSON.parse(taskEventStatement.values[2]).source_report_id, payload.data.id);
  assert.equal(taskEventStatement.sql.includes("FROM followup_task task"), true,
    "the lifecycle event must only be inserted when the task row exists");
  assert.equal(payload.data.followup_task_id, "90000000-0000-4000-8000-000000000088");
  const reportStatement = reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("INSERT INTO contact_followup_report")
  );
  const reportAtomicityGuard = reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("NOT EXISTS (SELECT 1 FROM contact_followup_report WHERE id = ?)")
  );
  assert.ok(reportAtomicityGuard, "a generated task must roll back if its report does not commit");
  assert.ok(reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("INSERT OR IGNORE INTO staff_notification") &&
    statement.sql.includes("saved_report.id = ?")
  ), "report notifications must only be created after the report exists");
  const noticeStatement = reportAndNoticeBatch.find((statement) =>
    statement.sql.includes("INSERT OR IGNORE INTO staff_notification")
  );
  assert.equal(reportStatement.values[1], "90000000-0000-4000-8000-000000000098");
  assert.equal(reportStatement.values[8], "report-route-idempotency-1");
  assert.equal(noticeStatement.values[2], "10000000-0000-4000-8000-000000000003");
  assert.equal(noticeStatement.values[3], CONTACT_ID, "the alert targets the associated contact");
  assert.equal(noticeStatement.sql.includes("'contact_report_submitted'"), true);
  assert.equal(noticeStatement.sql.includes("'contact'"), true);
  assert.equal(noticeStatement.values.includes(payload.data.report_body), false);
  assert.equal(noticeStatement.values[7], CONTACT_ID, "the same contact ID is used for the write-time authorization predicate");
  assert.equal(noticeStatement.values.includes("team"), false, "the unrelated team scope is not retained");
  assert.equal(noticeStatement.values.includes("assigned"), true, "the valid direct assignment scope remains eligible");
  const pushSubscriptionQuery = fixture.calls.find((call) =>
    call.kind === "all" && call.sql.includes("SELECT DISTINCT push.id, push.endpoint")
  );
  assert.ok(pushSubscriptionQuery, "the report must resolve opted-in device subscriptions");
  assert.ok(
    pushSubscriptionQuery.sql.includes("substr(notification.idempotency_key, 1, length(?)) = ?"),
    "push delivery must be limited to notifications created for this report",
  );
  assert.ok(
    pushSubscriptionQuery.values.includes(`contact-followup-report:${payload.data.id}:`),
    "the push query must use this report's notification key prefix",
  );
});

test("follow-up report requires a scheduled next action for no-response and follow-up-required outcomes", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const cases = [
    {
      outcome_code: "follow_up_required",
      report_body: "A further contact attempt is required.",
    },
    {
      outcome_code: "no_answer",
      report_body: "The call was not answered and needs another attempt.",
      next_action: "Call again",
    },
  ];
  for (const [index, body] of cases.entries()) {
    const response = await worker.fetch(new Request(
      "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/reports",
      {
        method: "POST",
        headers: {
          Cookie: "better-auth.session_token=verified-test-token",
          "X-Branch-Id": BRANCH_ID,
          "Content-Type": "application/json",
          "Idempotency-Key": `invalid-next-action-${index}-key`,
        },
        body: JSON.stringify({
          interaction_type: "call",
          ...body,
        }),
      },
    ), fixture.env);
    const payload = await response.json();
    assert.equal(response.status, 400);
    assert.equal(payload.error.code, "INVALID_FOLLOWUP_REPORT_DETAILS");
  }
  assert.equal(fixture.batches.length, 0, "invalid next-action commitments must not write reports, tasks or notifications");
});

test("an identical follow-up report retry returns the original report without another D1 write", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const originalPrepare = fixture.env.DB.prepare.bind(fixture.env.DB);
  fixture.env.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    const originalFirst = statement.first.bind(statement);
    statement.first = async (...args) => {
      if (sql.includes("AS direct_contact_assignment")) {
        return { direct_contact_assignment: 1, team_contact_assignment: 0 };
      }
      if (sql.includes("WHERE r.idempotency_key=?")) {
        return {
          id: "90000000-0000-4000-8000-000000000099",
          contact_id: CONTACT_ID,
          author_user_id: AUTH_USER_ID,
          interaction_type: "visit",
          outcome_code: "follow_up_required",
          report_body: "Visited the contact and agreed on a second meeting.",
          next_action: "Call to confirm the meeting",
          next_action_at: "2026-12-10T09:00:00.000Z",
          followup_task_id: "90000000-0000-4000-8000-000000000088",
          created_at: "2026-12-07T12:00:00.000Z",
          author_name: "Test Staff",
        };
      }
      return originalFirst(...args);
    };
    return statement;
  };
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/reports",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
        "Idempotency-Key": "report-route-idempotency-1",
      },
      body: JSON.stringify({
        interaction_type: "visit",
        outcome_code: "follow_up_required",
        report_body: "Visited the contact and agreed on a second meeting.",
        next_action: "Call to confirm the meeting",
        next_action_at: "2026-12-10T09:00:00.000Z",
      }),
    },
  ), fixture.env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.idempotent_replay, true);
  assert.equal(payload.data.id, "90000000-0000-4000-8000-000000000099");
  assert.equal(payload.data.followup_task_id, "90000000-0000-4000-8000-000000000088");
  assert.equal(fixture.batches.length, 0, "a retried report must not append a second task, report or notifications");
});

test("a broad contact reader cannot submit a follow-up report unless the contact is currently assigned to them", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  const fixture = authorizedDirectoryEnv("coordinator");
  const response = await worker.fetch(new Request(
    "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/reports",
    {
      method: "POST",
      headers: {
        Cookie: "better-auth.session_token=verified-test-token",
        "X-Branch-Id": BRANCH_ID,
        "Content-Type": "application/json",
        "Idempotency-Key": "broad-reader-report-denial",
      },
      body: JSON.stringify({
        interaction_type: "call",
        outcome_code: "connected",
        report_body: "This update must not be saved without current assignment.",
      }),
    },
  ), fixture.env);
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.equal(payload.error.code, "CONTACT_NOT_CURRENTLY_ASSIGNED_TO_YOU");
  assert.equal(fixture.calls.some((call) =>
    call.kind === "run" && call.sql.includes("INSERT INTO contact_followup_report")
  ), false);
  assert.equal(fixture.batches.length, 0);
});

test("Prayer Intercessor cannot read or submit visitor follow-up reports", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({ id: AUTH_USER_ID, email: "staff@example.com" });
  });
  for (const method of ["GET", "POST"]) {
    const fixture = authorizedDirectoryEnv("prayer_intercessor");
    const response = await worker.fetch(new Request(
      "https://worker.example/api/v1/contacts/" + CONTACT_ID + "/reports",
      {
        method,
        headers: {
          Cookie: "better-auth.session_token=verified-test-token",
          "X-Branch-Id": BRANCH_ID,
          "Content-Type": "application/json",
        },
        body: method === "POST" ? JSON.stringify({
          interaction_type: "call",
          outcome_code: "connected",
          report_body: "This prayer-role account cannot submit visitor reports.",
        }) : undefined,
      },
    ), fixture.env);
    const payload = await response.json();

    assert.equal(response.status, 403);
    assert.equal(payload.error.code, "CAPABILITY_DENIED");
    assert.equal(fixture.calls.some((call) => call.sql.includes("contact_followup_report")), false);
    assert.equal(fixture.writes, 0);
    assert.equal(fixture.batches.length, 0);
  }
});


test("team directory exposes capability-derived eligible-owner flags without disclosing staff identity", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function listTeamOperationsCollection(");
  const end = source.indexOf("\nfunction isPlainObject(", start);
  const handler = source.slice(start, end);
  assert.ok(handler.includes('contactTeamTargetEligibilitySql("t", "t.branch_id")'));
  assert.ok(handler.includes('followupTeamTargetEligibilitySql("t", "t.branch_id")'));
  const contactEligibilityStart = source.indexOf("function contactTeamTargetEligibilitySql(");
  const contactEligibilityEnd = source.indexOf("\nasync function createFollowupTask(", contactEligibilityStart);
  assert.ok(contactEligibilityEnd > contactEligibilityStart);
  const contactEligibility = source.slice(contactEligibilityStart, contactEligibilityEnd);
  assert.ok(contactEligibility.includes("target_contact_read_grant.scope_mode = 'team'"));
  assert.ok(contactEligibility.includes("target_contact_role.code = 'team_leader'"));
  assert.ok(contactEligibility.includes("target_contact_leader_membership.team_id = ${teamAlias}.id"));
  assert.ok(handler.includes("has_eligible_contact_leader: Boolean(team.has_eligible_contact_leader)"));
  assert.ok(handler.includes("has_eligible_followup_leader: Boolean(team.has_eligible_followup_leader)"));
  assert.ok(handler.includes("now, now, now, now, now, now, now, now,"));
  assert.ok(handler.includes("branchId, branchRead ? 1 : 0, branchRead ? 1 : 0"));
});



test("team placement declines require review feedback at the Worker boundary", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function reviewTeamPlacementRequest(");
  const end = source.indexOf("\nasync function ", start + 10);
  const handler = source.slice(start, end);
  assert.ok(handler.includes('decision === "reject" && reviewNote.length < 10'));
  assert.ok(handler.includes("reviewNote.length > 500"));
  assert.ok(handler.includes("INVALID_REVIEW_NOTE"));
});

test("team workload is aggregated by explicit team assignment and isolated to the requested branch", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function listTeamOperationsCollection(");
  const end = source.indexOf("\nfunction isPlainObject(", start);
  const handler = source.slice(start, end);
  assert.ok(handler.includes("FROM followup_task"));
  assert.ok(handler.includes("WHERE branch_id = ? AND team_id IS NOT NULL"));
  assert.ok(handler.includes("GROUP BY team_id"));
  assert.ok(handler.includes("status IN ('open', 'in_progress')"));
  assert.ok(handler.includes("due_at < ?"));
  assert.ok(handler.includes("status = 'completed'"));
  assert.ok(handler.includes("created_last_7_days"));
  assert.ok(handler.includes("created_last_30_days"));
  assert.ok(handler.includes("completed_last_7_days"));
  assert.ok(handler.includes("completed_last_30_days"));
  assert.ok(handler.includes("created_at >= ?"));
  assert.ok(handler.includes("completed_at >= ?"));
  assert.ok(handler.includes("sevenDaysAgo"));
  assert.ok(handler.includes("thirtyDaysAgo"));
  assert.ok(handler.includes("followup_workload: workloadByTeam.get(String(team.id))"));
  assert.ok(!handler.includes("contact_id,"));
  assert.ok(!handler.includes("task_note"));
});

test("follow-up lifecycle records cancelled and reopened events; reassignment is guarded by prior owner state", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const updateStart = source.indexOf("async function updateFollowupTask(");
  const updateEnd = source.indexOf("\nasync function reassignFollowupTask(", updateStart);
  const updateHandler = source.slice(updateStart, updateEnd);
  assert.ok(updateHandler.includes('nextStatus === "cancelled" ? "cancelled"'));
  assert.ok(updateHandler.includes('(task.status === "completed" || task.status === "cancelled") && nextStatus === "open"'));
  assert.ok(updateHandler.includes("completed_at = ?"));

  const assignStart = source.indexOf("async function reassignFollowupTask(");
  const assignEnd = source.indexOf("\nasync function listStaffAudit(", assignStart);
  const assignHandler = source.slice(assignStart, assignEnd);
  assert.ok(assignHandler.includes('task.status !== "open" && task.status !== "in_progress"'));
  assert.match(assignHandler, /AND ft\.status = \?/);
  assert.match(assignHandler, /AND ft\.assignee_user_id IS \?/);
  assert.match(assignHandler, /AND ft\.team_id IS \?/);
});
