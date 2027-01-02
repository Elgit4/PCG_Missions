import { createAuth, getAuthSession, createBetterAuthUserWithStatements, deleteBetterAuthUser, updateBetterAuthUserPassword } from "./auth.ts";
import { authorizeRequestCapability, resolveStaffContext, type StaffEnvironment } from "./staff-context.ts";
import { readPublicContent, PublicContentRequestError } from "./public-content.ts";
import { digestArrayBuffer, digestBytesEqual } from "./event-idempotency.ts";
import { isValidStaffLoginEmail } from "./staff-account-validation.ts";
import { getLiveSmsStatus, listLiveSmsHistory, recordSmsConsent, receiveLiveSmsCallback, sendLiveSms } from "./sms-live.ts";
import { isValidPushKeyMaterial, isAllowedPushEndpoint, ensureWebPushVapidKeys, sendWebPushNotification } from "./web-push.ts";
import { handleChatKvRequest, type ChatKvEnvironment } from "./chat-kv-api.ts";
import type { ChatDataKV } from "./chat-kv-store.ts";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<Array<{ success: boolean; meta?: { changes?: number } }>>;
}

interface Env extends Omit<StaffEnvironment, "DB"> {
  DB: D1Database;
  APP_ENV?: string;
  APP_ALLOWED_ORIGINS?: string;
  ARKESEL_API_KEY?: string;
  ARKESEL_WEBHOOK_SECRET?: string;
  ARKESEL_SENDER_ID?: string;
  SMS_LIVE_ENABLED?: string;
  EVENT_MEDIA: {
    put(key: string, value: ArrayBuffer, options?: { metadata?: { contentType?: string } }): Promise<void>;
    getWithMetadata<T = unknown, M = unknown>(key: string, options?: { type?: "arrayBuffer" }): Promise<{ value: T | null; metadata: M | null }>;
    delete(key: string): Promise<void>;
  };
  BETTER_AUTH_SECRET: string;
  CHAT_ROOMS?: DurableObjectNamespace;
  CHAT_COORDINATORS?: DurableObjectNamespace;
  CHAT_DATA?: ChatDataKV;
  CHAT_TICKET_SECRET?: string;
}

function json(status: number, body: Record<string, unknown>, requestId: string, origin?: string): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "X-Request-Id": requestId,
  });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(JSON.stringify({ ...body, request_id: requestId }), { status, headers });
}

function allowedOrigins(env: Env): Set<string> {
  const values = [env.BETTER_AUTH_URL ?? "", ...(env.BETTER_AUTH_TRUSTED_ORIGINS ?? "").split(","), ...(env.APP_ALLOWED_ORIGINS ?? "").split(",")].map((value) => value.trim()).filter(Boolean);
  const origins = new Set<string>();
  for (const value of values) {
    try {
      const parsed = new URL(value);
      if ((parsed.protocol === "https:" || parsed.hostname === "localhost" || (env.APP_ENV !== "production" && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1")) && parsed.origin === value.replace(/\/$/, "")) origins.add(parsed.origin);
    } catch {
      // Ignore malformed configured origins; an empty allowlist fails closed.
    }
  }
  return origins;
}

function requestOriginAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const configured = allowedOrigins(env);
    if (configured.has(parsed.origin)) return true;

    // Cloudflare Pages creates a unique 8-character hostname for each preview
    // deployment. Permit only HTTPS subdomains of this one Pages project when
    // the preview environment explicitly configures the project wildcard.
    const suffix = ".pcg-missions.pages.dev";
    const label = parsed.hostname.endsWith(suffix)
      ? parsed.hostname.slice(0, -suffix.length)
      : "";
    return configured.has("https://*.pcg-missions.pages.dev") &&
      parsed.protocol === "https:" &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  } catch {
    return false;
  }
}

function authCorsHeaders(origin: string): Headers {
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Branch-Id, Idempotency-Key",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  });
}

export function withSecurityHeaders(response: Response, origin?: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.append("Vary", "Origin");
  }
  // A Durable Object WebSocket upgrade is represented by status 101 plus the
  // platform-only webSocket property. Reconstructing it from response.body
  // throws (and previously converted every Chat connection into a 503).
  if (response.status === 101) {
    const webSocket = (response as Response & { webSocket?: WebSocket | null }).webSocket;
    if (!webSocket) throw new Error("CHAT_WEBSOCKET_UPGRADE_MISSING_SOCKET");
    // Cloudflare's 101 response is a platform-owned upgrade response. The
    // standard Response constructor rejects status 101, even when webSocket
    // is supplied. Preserve the original response and its accepted socket.
    // Upgrade responses do not need the ordinary document security headers.
    return response;
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}


const STANDARD_ASSIGNABLE_ROLES = new Set([
  "coordinator",
  "team_leader",
  "field_worker",
  "follow_up_volunteer",
  "prayer_intercessor",
]);


type JsonBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 };

async function readJsonBody(request: Request, maxBytes = 8192): Promise<JsonBodyResult> {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return { ok: false, status: 413 };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, status: 400 };
  }
}

type StaffRoleRequest = {
  target_profile_id?: unknown;
  role_code?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  reason?: unknown;
};

function parseIsoTimestamp(value: unknown, fallback: string): string | null {
  if (value === undefined || value === null || value === "") return fallback;
  if (
    typeof value !== "string" ||
    value.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  return parsed.toISOString();
}

function mapCapabilityFailure(state: string, requestId: string, origin?: string): Response {
  const status = state === "unauthenticated" ? 401 :
    state === "auth_unavailable" ? 503 :
    state === "branch_required" ? 400 : 403;
  return json(status, {
    ok: false,
    error: { code: state.toUpperCase() },
  }, requestId, origin);
}

async function assignStaffRole(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.assign");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as StaffRoleRequest;

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }

  const allowedKeys = new Set(["target_profile_id", "role_code", "starts_at", "ends_at", "reason"]);
  if (Object.keys(payload).some((key) => !allowedKeys.has(key))) {
    return json(400, { ok: false, error: { code: "UNEXPECTED_FIELDS" } }, requestId, origin);
  }

  const targetProfileId = typeof payload.target_profile_id === "string" ? payload.target_profile_id.trim() : "";
  const roleCode = typeof payload.role_code === "string" ? payload.role_code : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  const now = new Date().toISOString();
  const startsAt = parseIsoTimestamp(payload.starts_at, now);
  const endsAt = payload.ends_at === undefined || payload.ends_at === null || payload.ends_at === ""
    ? null
    : parseIsoTimestamp(payload.ends_at, "");

  if (
    !targetProfileId || targetProfileId.length > 128 ||
    !STANDARD_ASSIGNABLE_ROLES.has(roleCode) ||
    targetProfileId === access.staff.profileId ||
    reason.length < 10 || reason.length > 500 ||
    !startsAt ||
    (payload.ends_at !== undefined && payload.ends_at !== null && payload.ends_at !== "" && !endsAt) ||
    (endsAt !== null && endsAt <= startsAt)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_ROLE_ASSIGNMENT" } }, requestId, origin);
  }

  const target = await env.DB.prepare(`
    SELECT id, account_status
    FROM staff_profile
    WHERE id = ?
      AND account_status IN ('invited', 'active')
    LIMIT 1
  `).bind(targetProfileId).first<{ id: string; account_status: string }>();

  if (!target) {
    return json(404, { ok: false, error: { code: "STAFF_PROFILE_NOT_FOUND" } }, requestId, origin);
  }

  const role = await env.DB.prepare(
    "SELECT id FROM role WHERE code = ? AND is_active = 1 LIMIT 1",
  ).bind(roleCode).first<{ id: string }>();

  if (!role) {
    return json(400, { ok: false, error: { code: "ROLE_NOT_AVAILABLE" } }, requestId, origin);
  }

  const assignmentId = crypto.randomUUID();
  const metadata = JSON.stringify({ role_code: roleCode, assignment_id: assignmentId });
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO staff_role_assignment
          (id, staff_profile_id, role_id, branch_id, assigned_by, starts_at, ends_at, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        assignmentId, target.id, role.id, access.activeBranch.branchId,
        access.staff.profileId, startsAt, endsAt, reason, now,
      ),
      env.DB.prepare(`
        INSERT INTO staff_access_audit
          (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
        VALUES (?, ?, ?, ?, 'role_assigned', ?, ?, ?)
      `).bind(
        crypto.randomUUID(), access.activeBranch.branchId, access.staff.profileId,
        target.id, reason, metadata, now,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[1]?.meta?.changes ?? 0) !== 1) {
      throw new Error("ROLE_ASSIGNMENT_BATCH_FAILED");
    }
  } catch {
    return json(409, { ok: false, error: { code: "ROLE_ASSIGNMENT_CONFLICT" } }, requestId, origin);
  }

  return json(201, { ok: true, data: { id: assignmentId, target_profile_id: target.id, role_code: roleCode, branch_id: access.activeBranch.branchId, starts_at: startsAt, ends_at: endsAt }, assignment: { id: assignmentId, target_profile_id: target.id, role_code: roleCode, branch_id: access.activeBranch.branchId, starts_at: startsAt, ends_at: endsAt } }, requestId, origin);
}

async function revokeStaffRole(
  request: Request,
  env: Env,
  assignmentId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.assign");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  if (!assignmentId || assignmentId.length > 128) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_ID" } }, requestId, origin);
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { reason?: unknown };

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (Object.keys(payload).some((key) => key !== "reason") || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_REVOCATION_REASON" } }, requestId, origin);
  }

  const existing = await env.DB.prepare(`
    SELECT sra.id, sra.staff_profile_id, r.code AS role_code
    FROM staff_role_assignment sra
    JOIN role r ON r.id = sra.role_id
    WHERE sra.id = ?
      AND sra.branch_id = ?
      AND sra.revoked_at IS NULL
    LIMIT 1
  `).bind(assignmentId, access.activeBranch.branchId).first<{
    id: string;
    staff_profile_id: string;
    role_code: string;
  }>();

  if (!existing) {
    return json(404, { ok: false, error: { code: "ROLE_ASSIGNMENT_NOT_FOUND" } }, requestId, origin);
  }
  if (existing.role_code === "admin_pastor") {
    return json(409, {
      ok: false,
      error: { code: "ADMIN_PASTOR_REVOCATION_REQUIRES_DUAL_CONTROL" },
    }, requestId, origin);
  }

  const now = new Date().toISOString();
  const metadata = JSON.stringify({ role_code: existing.role_code, assignment_id: existing.id });
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_role_assignment
        SET revoked_at = ?, revoked_by = ?, reason = ?
        WHERE id = ? AND branch_id = ? AND revoked_at IS NULL
      `).bind(now, access.staff.profileId, reason, existing.id, access.activeBranch.branchId),
      env.DB.prepare(`
        INSERT INTO staff_access_audit
          (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
        SELECT ?, ?, ?, ?, 'role_revoked', ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM staff_role_assignment a
          WHERE a.id = ? AND a.branch_id = ? AND a.revoked_at = ? AND a.revoked_by = ?
        )
      `).bind(
        crypto.randomUUID(), access.activeBranch.branchId, access.staff.profileId,
        existing.staff_profile_id, reason, metadata, now,
        existing.id, access.activeBranch.branchId, now, access.staff.profileId,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) < 1 ||
        (results[1]?.meta?.changes ?? 0) < 1) {
      return json(409, { ok: false, error: { code: "ROLE_ASSIGNMENT_CHANGED" } }, requestId, origin);
    }
  } catch {
    return json(409, { ok: false, error: { code: "ROLE_REVOCATION_CONFLICT" } }, requestId, origin);
  }

  return json(200, { ok: true, data: { revoked_assignment_id: existing.id }, revoked_assignment_id: existing.id }, requestId, origin);
}


async function listAdminElevationRequests(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.approve");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const rows = await env.DB.prepare(`
    SELECT req.id, req.target_profile_id, target.full_name AS target_name,
           req.requested_by, requester.full_name AS requester_name,
           req.reason, req.requested_at
    FROM staff_role_elevation_request req
    JOIN staff_profile target ON target.id = req.target_profile_id
    JOIN staff_profile requester ON requester.id = req.requested_by
    WHERE req.branch_id = ? AND req.status = 'pending'
    ORDER BY req.requested_at ASC
    LIMIT 100
  `).bind(access.activeBranch.branchId).all<{
    id: string;
    target_profile_id: string;
    target_name: string;
    requested_by: string;
    requester_name: string;
    reason: string;
    requested_at: string;
  }>();

  return json(200, {
    ok: true,
    data: rows.results ?? [],
    requests: rows.results ?? [],
  }, requestId, origin);
}

async function createAdminElevationRequest(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.assign");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { target_profile_id?: unknown; reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  if (Object.keys(payload).some((key) => key !== "target_profile_id" && key !== "reason")) {
    return json(400, { ok: false, error: { code: "UNEXPECTED_FIELDS" } }, requestId, origin);
  }

  const targetProfileId = typeof payload.target_profile_id === "string" ? payload.target_profile_id.trim() : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!targetProfileId || targetProfileId.length > 128 ||
      targetProfileId === access.staff.profileId ||
      reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_ELEVATION_REQUEST" } }, requestId, origin);
  }

  const target = await env.DB.prepare(`
    SELECT id FROM staff_profile
    WHERE id = ? AND account_status = 'active'
    LIMIT 1
  `).bind(targetProfileId).first<{ id: string }>();
  if (!target) {
    return json(404, { ok: false, error: { code: "ACTIVE_STAFF_PROFILE_NOT_FOUND" } }, requestId, origin);
  }

  const adminRole = await env.DB.prepare(
    "SELECT id FROM role WHERE code = 'admin_pastor' AND is_active = 1 LIMIT 1",
  ).first<{ id: string }>();
  if (!adminRole) {
    return json(503, { ok: false, error: { code: "ADMIN_PASTOR_ROLE_UNAVAILABLE" } }, requestId, origin);
  }

  const elevationId = crypto.randomUUID();
  const requestedAt = new Date().toISOString();
  try {
    const result = await env.DB.prepare(`
      INSERT INTO staff_role_elevation_request
        (id, branch_id, target_profile_id, role_id, requested_by, reason, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      elevationId, access.activeBranch.branchId, target.id, adminRole.id,
      access.staff.profileId, reason, requestedAt,
    ).run();

    if (!result.success || (result.meta?.changes ?? 0) < 1) {
      throw new Error("ELEVATION_REQUEST_NOT_CREATED");
    }
  } catch {
    return json(409, {
      ok: false,
      error: { code: "ELEVATION_REQUEST_CONFLICT", message: "A request may already be open for this staff member in this branch." },
    }, requestId, origin);
  }

  return json(201, {
    ok: true,
    data: { id: elevationId, target_profile_id: target.id, branch_id: access.activeBranch.branchId, status: "pending", requested_at: requestedAt },
    elevation_request: { id: elevationId, target_profile_id: target.id, branch_id: access.activeBranch.branchId, status: "pending", requested_at: requestedAt },
  }, requestId, origin);
}

async function reviewAdminElevationRequest(
  request: Request,
  env: Env,
  elevationId: string,
  decision: "approve" | "reject",
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.approve");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { review_reason?: unknown; ends_at?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  const allowedKeys = decision === "approve" ? new Set(["review_reason", "ends_at"]) : new Set(["review_reason"]);
  if (Object.keys(payload).some((key) => !allowedKeys.has(key))) {
    return json(400, { ok: false, error: { code: "UNEXPECTED_FIELDS" } }, requestId, origin);
  }

  const reviewReason = typeof payload.review_reason === "string" ? payload.review_reason.trim() : "";
  const now = new Date().toISOString();
  const endsAt = decision === "approve" && payload.ends_at !== undefined && payload.ends_at !== null && payload.ends_at !== ""
    ? parseIsoTimestamp(payload.ends_at, "")
    : null;
  if (
    !elevationId || elevationId.length > 128 ||
    reviewReason.length < 10 || reviewReason.length > 500 ||
    (decision === "approve" && payload.ends_at !== undefined && payload.ends_at !== null && payload.ends_at !== "" && !endsAt) ||
    (endsAt !== null && endsAt <= now)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_ELEVATION_REVIEW" } }, requestId, origin);
  }

  if (decision === "reject") {
    try {
      const result = await env.DB.prepare(`
        UPDATE staff_role_elevation_request
        SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND branch_id = ? AND status = 'pending'
      `).bind(
        access.staff.profileId, now, reviewReason, elevationId, access.activeBranch.branchId,
      ).run();
      if (!result.success || (result.meta?.changes ?? 0) < 1) {
        return json(409, { ok: false, error: { code: "ELEVATION_REQUEST_NOT_PENDING" } }, requestId, origin);
      }
    } catch {
      return json(409, { ok: false, error: { code: "ELEVATION_REVIEW_NOT_AUTHORIZED" } }, requestId, origin);
    }
    return json(200, { ok: true, data: { elevation_request_id: elevationId, status: "rejected" }, elevation_request_id: elevationId, status: "rejected" }, requestId, origin);
  }

  const assignmentId = crypto.randomUUID();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_role_elevation_request
        SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND branch_id = ? AND status = 'pending'
      `).bind(
        access.staff.profileId, now, reviewReason, elevationId, access.activeBranch.branchId,
      ),
      env.DB.prepare(`
        INSERT INTO staff_role_assignment
          (id, staff_profile_id, role_id, branch_id, assigned_by, starts_at, ends_at, reason, created_at)
        SELECT ?, req.target_profile_id, req.role_id, req.branch_id, ?,
               req.reviewed_at, ?, req.reason, ?
        FROM staff_role_elevation_request req
        WHERE req.id = ? AND req.branch_id = ?
          AND req.status = 'approved' AND req.reviewed_by = ?
          AND req.reviewed_at = ? AND req.review_reason = ?
      `).bind(
        assignmentId, access.staff.profileId, endsAt, now,
        elevationId, access.activeBranch.branchId, access.staff.profileId, now, reviewReason,
      ),
    ]);
    if (
      results.some((result) => !result.success) ||
      (results[0]?.meta?.changes ?? 0) < 1 ||
      (results[1]?.meta?.changes ?? 0) < 1
    ) {
      return json(409, { ok: false, error: { code: "ELEVATION_REQUEST_NOT_PENDING" } }, requestId, origin);
    }
  } catch {
    return json(409, {
      ok: false,
      error: { code: "ELEVATION_REVIEW_NOT_AUTHORIZED", message: "A distinct active Admin/Pastor reviewer is required." },
    }, requestId, origin);
  }

  return json(200, { ok: true, data: { elevation_request_id: elevationId, assignment_id: assignmentId, status: "applied" }, elevation_request_id: elevationId, assignment_id: assignmentId, status: "applied" }, requestId, origin);
}



async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(value: string, secret: string): Promise<string> {
  if (secret.length < 32) throw new Error("IDEMPOTENCY_DIGEST_KEY_UNAVAILABLE");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createTemporaryPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(36));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Pm!7Aa${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}`;
}

const STAFF_EMAIL_ALREADY_IN_USE_MESSAGE =
  "This login email already belongs to an account. Refresh the Staff list; do not create it again. Use the Admin/Pastor-approved password reset process to issue a new temporary password.";

async function staffEmailAlreadyInUse(env: Env, email: string): Promise<boolean> {
  const authIdentity = await env.DB.prepare(
    'SELECT id FROM "user" WHERE email = ? COLLATE NOCASE LIMIT 1',
  ).bind(email).first<{ id: string }>();
  if (authIdentity) return true;

  const staffProfile = await env.DB.prepare(
    "SELECT id FROM staff_profile WHERE email = ? COLLATE NOCASE AND deleted_at IS NULL LIMIT 1",
  ).bind(email).first<{ id: string }>();
  return staffProfile !== null;
}

function staffEmailAlreadyInUseResponse(requestId: string, origin?: string): Response {
  return json(409, {
    ok: false,
    error: { code: "STAFF_EMAIL_ALREADY_IN_USE", message: STAFF_EMAIL_ALREADY_IN_USE_MESSAGE },
  }, requestId, origin);
}


async function requestStaffPasswordReset(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { email?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "email") ||
      typeof payload.email !== "string" || payload.email.trim().length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(payload.email.trim())) {
    return json(400, { ok: false, error: { code: "INVALID_RESET_REQUEST" } }, requestId, origin);
  }
  if (!env.BETTER_AUTH_SECRET) {
    return json(503, { ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }, requestId, origin);
  }
  const email = payload.email.trim().toLowerCase();
  const clientIp = request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  const ipFingerprint = await sha256Hex(`${env.BETTER_AUTH_SECRET}:${clientIp}`);
  const emailFingerprint = await sha256Hex(`${env.BETTER_AUTH_SECRET}:${email}`);
  const now = new Date();
  const requestedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM staff_password_reset_request WHERE ip_fingerprint = ? AND requested_at > ?",
  ).bind(ipFingerprint, new Date(now.getTime() - 15 * 60 * 1000).toISOString())
    .first<{ count: number }>();
  if ((recent?.count ?? 0) >= 5) {
    return json(429, { ok: false, error: { code: "RESET_REQUEST_RATE_LIMITED", message: "Too many requests. Try again later." } }, requestId, origin);
  }

  const target = await env.DB.prepare(
    "SELECT sp.id AS profile_id, sra.branch_id FROM staff_profile sp " +
    "JOIN staff_role_assignment sra ON sra.staff_profile_id = sp.id " +
    "JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1 " +
    "WHERE lower(sp.email) = ? AND sp.account_status = 'active' " +
    "AND sra.revoked_at IS NULL AND sra.starts_at <= ? " +
    "AND (sra.ends_at IS NULL OR sra.ends_at > ?) " +
    "ORDER BY sra.starts_at DESC LIMIT 1",
  ).bind(email, requestedAt, requestedAt)
    .first<{ profile_id: string; branch_id: string }>();

  // Keep the response identical for unknown, inactive, throttled, and valid staff
  // addresses. The IP limit above is complemented by an account limit here so a
  // distributed caller cannot flood one staff member's Admin/Pastor queue.
  const genericResetResponse = () => json(200, {
    ok: true,
    message: "If this address belongs to an active staff account, an administrator will review the request.",
  }, requestId, origin);
  if (!target) return genericResetResponse();

  const accountWindowStart = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const [recentTargetRequests, activeTargetRequest] = await Promise.all([
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM staff_password_reset_request WHERE target_profile_id = ? AND requested_at > ?",
    ).bind(target.profile_id, accountWindowStart).first<{ count: number }>(),
    env.DB.prepare(
      "SELECT id FROM staff_password_reset_request WHERE target_profile_id = ? " +
      "AND status IN ('pending','processing') AND expires_at > ? ORDER BY requested_at DESC LIMIT 1",
    ).bind(target.profile_id, requestedAt).first<{ id: string }>(),
  ]);
  if ((recentTargetRequests?.count ?? 0) >= 3 || activeTargetRequest) {
    return genericResetResponse();
  }

  const requestIdValue = crypto.randomUUID();
  const adminRows = await env.DB.prepare(
    "SELECT DISTINCT sp.auth_user_id FROM staff_role_assignment sra " +
    "JOIN staff_profile sp ON sp.id = sra.staff_profile_id AND sp.account_status = 'active' " +
    "JOIN role r ON r.id = sra.role_id AND r.code = 'admin_pastor' AND r.is_active = 1 " +
    "WHERE sra.branch_id = ? AND sra.revoked_at IS NULL " +
    "AND sra.starts_at <= ? AND (sra.ends_at IS NULL OR sra.ends_at > ?)",
  ).bind(target.branch_id, requestedAt, requestedAt).all<{ auth_user_id: string }>();

  const requestStatements = [
    // Repeat the account throttle in the write itself. The earlier read is a
    // fast-path, not the concurrency boundary: two requests from different IPs
    // can otherwise both pass the read before either inserts.
    env.DB.prepare(
      "INSERT INTO staff_password_reset_request " +
      "(id, target_profile_id, branch_id, email_normalized, email_fingerprint, ip_fingerprint, status, requested_at, expires_at) " +
      "SELECT ?, ?, ?, ?, ?, ?, 'pending', ?, ? " +
      "WHERE NOT EXISTS (" +
      "  SELECT 1 FROM staff_password_reset_request active " +
      "  WHERE active.target_profile_id = ? AND active.status IN ('pending','processing') " +
      "    AND active.expires_at > ?" +
      ") AND (" +
      "  SELECT COUNT(*) FROM staff_password_reset_request recent " +
      "  WHERE recent.target_profile_id = ? AND recent.requested_at > ?" +
      ") < 3",
    ).bind(
      requestIdValue, target.profile_id, target.branch_id, email, emailFingerprint,
      ipFingerprint, requestedAt, expiresAt,
      target.profile_id, requestedAt, target.profile_id, accountWindowStart,
    ),
    env.DB.prepare(
      "INSERT INTO staff_password_reset_audit " +
      "(id, request_id, branch_id, actor_profile_id, event_type, metadata, created_at) " +
      "SELECT ?, ?, ?, NULL, 'requested', '{}', ? " +
      "WHERE EXISTS (SELECT 1 FROM staff_password_reset_request WHERE id = ? AND status = 'pending')",
    ).bind(crypto.randomUUID(), requestIdValue, target.branch_id, requestedAt, requestIdValue),
  ];
  try {
    const results = await env.DB.batch(requestStatements);
    if (results.length !== requestStatements.length ||
        results.some((result) => !result.success)) {
      throw new Error("RESET_REQUEST_WRITE_FAILED");
    }
    if ((results[0]?.meta?.changes ?? 0) === 0 &&
        (results[1]?.meta?.changes ?? 0) === 0) {
      // Another request won the account-level admission race. This is
      // intentionally indistinguishable from an unknown or throttled address.
      return genericResetResponse();
    }
    if ((results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[1]?.meta?.changes ?? 0) !== 1) {
      throw new Error("RESET_REQUEST_WRITE_FAILED");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    const errorType = message.includes("foreign key") ? "foreign_key" :
      message.includes("unique constraint") ? "unique_constraint" :
      message.includes("check constraint") ? "check_constraint" :
      message.includes("not null constraint") ? "not_null_constraint" :
      message.includes("no such table") ? "missing_table" : "database_error";
    console.error("staff_password_reset_persistence_failed", { request_id: requestId, stage: "request_and_audit", error_type: errorType });
    return json(503, { ok: false, error: { code: "RESET_REQUEST_UNAVAILABLE" } }, requestId, origin);
  }

  // The reset request and its audit record are the critical transaction. Internal
  // notifications are secondary: a notification constraint or recipient issue must
  // never roll back an otherwise valid request or tell the staff member it failed.
  const notificationStatements = (adminRows.results ?? []).map((admin) => env.DB.prepare(
    "INSERT INTO staff_notification " +
    "(id, branch_id, recipient_user_id, category, title, body, target_type, target_id, idempotency_key, created_at) " +
    "VALUES (?, ?, ?, 'system', 'Password reset request', " +
    "'A staff member has requested a password reset. Review it in Access requests.', NULL, NULL, ?, ?)",
  ).bind(crypto.randomUUID(), target.branch_id, admin.auth_user_id,
    `password-reset:${requestIdValue}:${admin.auth_user_id}`, requestedAt));
  if (notificationStatements.length > 0) {
    try {
      const results = await env.DB.batch(notificationStatements);
      if (results.length !== notificationStatements.length || results.some((result) => !result.success || (result.meta?.changes ?? 0) < 1)) {
        throw new Error("RESET_NOTIFICATION_WRITE_FAILED");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : "";
      const errorType = message.includes("foreign key") ? "foreign_key" :
        message.includes("unique constraint") ? "unique_constraint" :
        message.includes("check constraint") ? "check_constraint" :
        message.includes("not null constraint") ? "not_null_constraint" :
        message.includes("no such table") ? "missing_table" : "database_error";
      console.warn("staff_password_reset_notification_failed", {
        request_id: requestId, recipient_count: notificationStatements.length, error_type: errorType,
      });
      try {
        await env.DB.prepare(
          "INSERT INTO staff_password_reset_audit " +
          "(id, request_id, branch_id, actor_profile_id, event_type, metadata, created_at) " +
          "VALUES (?, ?, ?, NULL, 'notification_failed', ?, ?)",
        ).bind(crypto.randomUUID(), requestIdValue, target.branch_id,
          JSON.stringify({ reason: "internal_notification_write_failed", recipient_count: notificationStatements.length, error_type: errorType }), requestedAt).run();
      } catch {
        console.warn("staff_password_reset_notification_failure_audit_failed", { request_id: requestId });
      }
    }
  }
  return json(200, { ok: true, message: "If this address belongs to an active staff account, an administrator will review the request." }, requestId, origin);
}

async function listStaffPasswordResetRequests(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.password_reset.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!access.activeBranch.roles.includes("admin_pastor")) {
    return json(403, { ok: false, error: { code: "ADMIN_PASTOR_REQUIRED" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const rows = await env.DB.prepare(`
    SELECT req.id, req.target_profile_id, req.email_normalized AS email,
           sp.full_name, req.requested_at, req.expires_at, req.status
    FROM staff_password_reset_request req
    JOIN staff_profile sp ON sp.id = req.target_profile_id
    WHERE req.branch_id = ? AND req.status IN ('pending','processing')
      AND req.expires_at > ?
    ORDER BY req.requested_at ASC LIMIT 100
  `).bind(access.activeBranch.branchId, now).all<{
    id: string; target_profile_id: string; email: string; full_name: string;
    requested_at: string; expires_at: string; status: "pending" | "processing";
  }>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}

async function reviewStaffPasswordReset(
  request: Request, env: Env, resetId: string, decision: "approve" | "deny",
  requestId: string, origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.password_reset.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!access.activeBranch.roles.includes("admin_pastor")) {
    return json(403, { ok: false, error: { code: "ADMIN_PASTOR_REQUIRED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { branch_id?: unknown; reason?: unknown };
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (payload.branch_id !== access.activeBranch.branchId || reason.length < 10 || reason.length > 300) {
    return json(400, { ok: false, error: { code: "INVALID_RESET_REVIEW" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const reset = await env.DB.prepare(`
    SELECT req.id, req.target_profile_id, req.branch_id, req.status, req.expires_at,
           sp.auth_user_id, sp.email, sp.account_status, sp.deleted_at
    FROM staff_password_reset_request req
    JOIN staff_profile sp ON sp.id = req.target_profile_id
    WHERE req.id = ? AND req.branch_id = ? LIMIT 1
  `).bind(resetId, access.activeBranch.branchId).first<{
    id: string; target_profile_id: string; branch_id: string; status: string;
    expires_at: string; auth_user_id: string; email: string;
    account_status: string; deleted_at: string | null;
  }>();
  if (!reset || reset.status !== "pending" || reset.expires_at <= now) {
    return json(409, { ok: false, error: { code: "RESET_REQUEST_NOT_PENDING" } }, requestId, origin);
  }
  if (reset.account_status !== "active" || reset.deleted_at !== null) {
    return json(409, { ok: false, error: { code: "RESET_TARGET_NOT_ACTIVE" } }, requestId, origin);
  }
  // Password-reset approval and denial both require an independent Admin/Pastor.
  // Enforce this at the Worker boundary; hiding the buttons is not authorization.
  if (reset.auth_user_id === access.staff.userId) {
    return json(403, {
      ok: false,
      error: {
        code: "RESET_SELF_REVIEW_FORBIDDEN",
        message: "A different active Admin/Pastor must review this password-reset request.",
      },
    }, requestId, origin);
  }
  if (decision === "deny") {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_password_reset_request
        SET status = 'denied', reviewed_by_profile_id = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND branch_id = ? AND status = 'pending'
      `).bind(access.staff.profileId, now, reason, resetId, reset.branch_id),
      env.DB.prepare(`
        INSERT INTO staff_password_reset_audit
          (id, request_id, branch_id, actor_profile_id, event_type, metadata, created_at)
        SELECT ?, ?, ?, ?, 'denied', ?, ?
        WHERE EXISTS (
          SELECT 1 FROM staff_password_reset_request req
          WHERE req.id = ? AND req.branch_id = ? AND req.status = 'denied'
            AND req.reviewed_by_profile_id = ? AND req.reviewed_at = ? AND req.review_reason = ?
        )
      `).bind(
        crypto.randomUUID(), resetId, reset.branch_id, access.staff.profileId,
        JSON.stringify({ reason }), now,
        resetId, reset.branch_id, access.staff.profileId, now, reason,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[1]?.meta?.changes ?? 0) < 1) {
      return json(409, { ok: false, error: { code: "RESET_REQUEST_NOT_PENDING" } }, requestId, origin);
    }
    return json(200, { ok: true, data: { status: "denied" } }, requestId, origin);
  }

  const claim = await env.DB.prepare(`
    UPDATE staff_password_reset_request SET status = 'processing'
    WHERE id = ? AND branch_id = ? AND status = 'pending' AND expires_at > ?
  `).bind(resetId, reset.branch_id, now).run();
  if (!claim.success || (claim.meta?.changes ?? 0) !== 1) {
    return json(409, { ok: false, error: { code: "RESET_REQUEST_NOT_PENDING" } }, requestId, origin);
  }
  const temporaryPassword = createTemporaryPassword();
  try {
    await updateBetterAuthUserPassword(env, reset.auth_user_id, temporaryPassword, true);
  } catch {
    await env.DB.prepare(`
      UPDATE staff_password_reset_request SET status = 'pending'
      WHERE id = ? AND status = 'processing'
    `).bind(resetId).run();
    return json(503, { ok: false, error: { code: "AUTH_PASSWORD_RESET_FAILED" } }, requestId, origin);
  }
  const passwordExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_profile
        SET must_change_password = 1, password_setup_expires_at = ?, password_changed_at = NULL, updated_at = ?
        WHERE id = ? AND account_status = 'active'
      `).bind(passwordExpiresAt, now, reset.target_profile_id),
      env.DB.prepare(`
        UPDATE staff_password_reset_request
        SET status = 'approved', reviewed_by_profile_id = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND status = 'processing'
      `).bind(access.staff.profileId, now, reason, resetId),
      env.DB.prepare(`
        INSERT INTO staff_password_reset_audit
          (id, request_id, branch_id, actor_profile_id, event_type, metadata, created_at)
        SELECT ?, ?, ?, ?, 'approved', ?, ?
        WHERE EXISTS (
          SELECT 1 FROM staff_password_reset_request req
          WHERE req.id = ? AND req.branch_id = ? AND req.status = 'approved'
            AND req.reviewed_by_profile_id = ? AND req.reviewed_at = ? AND req.review_reason = ?
        )
      `).bind(
        crypto.randomUUID(), resetId, reset.branch_id, access.staff.profileId,
        JSON.stringify({ reason, credential_handoff: "one_time_manual", expires_in_hours: 24 }), now,
        resetId, reset.branch_id, access.staff.profileId, now, reason,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[1]?.meta?.changes ?? 0) !== 1 ||
        (results[2]?.meta?.changes ?? 0) < 1) {
      throw new Error("RESET_APPROVAL_COMMIT_FAILED");
    }
  } catch {
    // Do not expose a temporary credential unless the password gate and audit trail committed.
    try {
      await env.DB.batch([
        env.DB.prepare(`
          UPDATE staff_profile
          SET must_change_password = 1, password_setup_expires_at = ?, password_changed_at = NULL, updated_at = ?
          WHERE id = ? AND account_status = 'active'
        `).bind(passwordExpiresAt, now, reset.target_profile_id),
        env.DB.prepare(`
          UPDATE staff_password_reset_request SET status = 'pending'
          WHERE id = ? AND status = 'processing'
        `).bind(resetId),
      ]);
    } catch {
      // The credential is not disclosed; the request remains visible for Admin recovery.
    }
    return json(503, { ok: false, error: { code: "RESET_APPROVAL_COMMIT_FAILED" } }, requestId, origin);
  }
  return json(200, {
    ok: true,
    data: {
      status: "approved", email: reset.email, temporary_password: temporaryPassword,
      temporary_password_sent: false, manual_handoff_required: true,
      must_change_password: true, password_expires_in_hours: 24,
    },
  }, requestId, origin);
}

async function completeStaffPasswordChange(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  let authUserId: string;
  try {
    const authSession = await getAuthSession(env, request);
    if (!authSession?.user?.id) return json(401, { ok: false, error: { code: "UNAUTHENTICATED" } }, requestId, origin);
    authUserId = authSession.user.id;
  } catch {
    return json(503, { ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { password?: unknown };
  const password = typeof payload.password === "string" ? payload.password : "";
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "password") ||
      password.length < 12 || password.length > 128 ||
      !/[a-z]/.test(password) || !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return json(400, { ok: false, error: { code: "WEAK_PASSWORD", message: "Use 12–128 characters with uppercase and lowercase letters, a number and a symbol." } }, requestId, origin);
  }
  const profile = await env.DB.prepare(`
    SELECT id, account_status, must_change_password, password_setup_expires_at
    FROM staff_profile WHERE auth_user_id = ? LIMIT 1
  `).bind(authUserId).first<{
    id: string; account_status: string; must_change_password: number; password_setup_expires_at: string | null;
  }>();
  if (!profile || profile.account_status !== "active") {
    return json(403, { ok: false, error: { code: "STAFF_ACCOUNT_INACTIVE" } }, requestId, origin);
  }
  if (profile.must_change_password === 1) {
    const expiry = Date.parse(profile.password_setup_expires_at ?? "");
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return json(403, { ok: false, error: { code: "PASSWORD_SETUP_EXPIRED" } }, requestId, origin);
    }
  }
  try {
    await updateBetterAuthUserPassword(env, authUserId, password, false);
  } catch {
    return json(503, { ok: false, error: { code: "PASSWORD_CHANGE_FAILED" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const latestReset = await env.DB.prepare(`
    SELECT id FROM staff_password_reset_request
    WHERE target_profile_id = ? AND status = 'approved'
    ORDER BY reviewed_at DESC LIMIT 1
  `).bind(profile.id).first<{ id: string }>();
  const statements = [
    env.DB.prepare(`
      UPDATE staff_profile
      SET must_change_password = 0, password_setup_expires_at = NULL,
          password_changed_at = ?, updated_at = ?
      WHERE id = ? AND account_status = 'active'
    `).bind(now, now, profile.id),
  ];
  if (latestReset) {
    statements.push(env.DB.prepare(`
      INSERT INTO staff_password_reset_audit
        (id, request_id, branch_id, actor_profile_id, event_type, metadata, created_at)
      SELECT ?, ?, branch_id, ?, 'reset_completed', '{}', ?
      FROM staff_password_reset_request WHERE id = ?
    `).bind(crypto.randomUUID(), latestReset.id, profile.id, now, latestReset.id));
    statements.push(env.DB.prepare(`
      UPDATE staff_password_reset_request SET status = 'completed', completed_at = ?
      WHERE id = ? AND status = 'approved'
    `).bind(now, latestReset.id));
  }
  const results = await env.DB.batch(statements);
  if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) !== 1) {
    return json(503, { ok: false, error: { code: "PASSWORD_CHANGE_CONFIRMATION_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: { password_changed: true, must_change_password: false } }, requestId, origin);
}

async function createStaffAccount(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.account.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!access.activeBranch.roles.includes("admin_pastor")) {
    return json(403, { ok: false, error: { code: "ADMIN_PASTOR_REQUIRED" } }, requestId, origin);
  }
  const roleAccess = await authorizeRequestCapability(request, env, "staff.role.assign");
  if (roleAccess.state !== "authorized" || roleAccess.staff.profileId !== access.staff.profileId ||
      roleAccess.activeBranch.branchId !== access.activeBranch.branchId) {
    return json(403, { ok: false, error: { code: "STAFF_ROLE_ASSIGNMENT_NOT_AUTHORIZED" } }, requestId, origin);
  }

  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { branch_id?: unknown; full_name?: unknown; email?: unknown; role_code?: unknown; reason?: unknown };
  const allowed = new Set(["branch_id", "full_name", "email", "role_code", "reason"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_STAFF_ACCOUNT_BODY" } }, requestId, origin);
  }
  const branchId = typeof payload.branch_id === "string" ? payload.branch_id.trim() : access.activeBranch.branchId;
  const fullName = typeof payload.full_name === "string" ? payload.full_name.trim() : "";
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  const roleCode = typeof payload.role_code === "string" ? payload.role_code : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (branchId !== access.activeBranch.branchId) {
    return json(403, { ok: false, error: { code: "BRANCH_NOT_AUTHORIZED" } }, requestId, origin);
  }
  if (fullName.length < 2 || fullName.length > 180 ||
      !isValidStaffLoginEmail(email) || email.length > 254 ||
      !STANDARD_ASSIGNABLE_ROLES.has(roleCode) || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: roleCode === "admin_pastor" ? "ADMIN_PASTOR_REQUIRES_DUAL_CONTROL" : "INVALID_STAFF_ACCOUNT_DETAILS" } }, requestId, origin);
  }

  const role = await env.DB.prepare("SELECT id FROM role WHERE code = ? AND is_active = 1 LIMIT 1")
    .bind(roleCode).first<{ id: string }>();
  if (!role) return json(400, { ok: false, error: { code: "ROLE_NOT_AVAILABLE" } }, requestId, origin);

  // Prevent a duplicate identity from being misreported as a generic service outage.
  // The unique index on user.email remains the final race-condition guard.
  if (await staffEmailAlreadyInUse(env, email)) {
    return staffEmailAlreadyInUseResponse(requestId, origin);
  }

  const temporaryPassword = createTemporaryPassword();
  const profileId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();
  const passwordExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  try {
    await createBetterAuthUserWithStatements(
      env,
      { email, password: temporaryPassword, fullName },
      (userId) => [
        env.DB.prepare(`INSERT INTO staff_profile
          (id, auth_user_id, full_name, email, account_status, created_at, updated_at,
           must_change_password, password_setup_expires_at, password_changed_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?, 1, ?, NULL)`)
          .bind(profileId, userId, fullName, email, createdAt, createdAt, passwordExpiresAt),
        env.DB.prepare(`INSERT INTO staff_role_assignment
          (id, staff_profile_id, role_id, branch_id, assigned_by, starts_at, reason, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(assignmentId, profileId, role.id, branchId, access.staff.profileId, createdAt, reason, createdAt),
        env.DB.prepare(`INSERT INTO staff_team_placement_onboarding
          (id, staff_profile_id, branch_id, status, created_at, updated_at)
          VALUES (?, ?, ?, 'required', ?, ?)`)
          .bind(crypto.randomUUID(), profileId, branchId, createdAt, createdAt),
        env.DB.prepare(`INSERT INTO staff_access_audit
          (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
          VALUES (?, ?, ?, ?, 'account_created', ?, ?, ?)`)
          .bind(crypto.randomUUID(), branchId, access.staff.profileId, profileId, reason,
            JSON.stringify({ role_code: roleCode, provisioning_method: "admin_direct" }), createdAt),
      ],
    );
  } catch {
    // Identity and staff records share one D1 transaction. A failed batch leaves
    // no user, credential, profile, role assignment or creation audit behind.
    try {
      if (await staffEmailAlreadyInUse(env, email)) {
        return staffEmailAlreadyInUseResponse(requestId, origin);
      }
    } catch {
      // Keep the provisioning error generic if the diagnostic read is unavailable.
    }
    console.error("Staff account atomic provisioning failed", {
      request_id: requestId,
      stage: "atomic_identity_profile_role_audit_batch",
    });
    return json(503, { ok: false, error: { code: "STAFF_ACCOUNT_PROVISIONING_FAILED" } }, requestId, origin);
  }

  const data = {
    staff_profile_id: profileId,
    email,
    role_code: roleCode,
    account_created: true,
    must_change_password: true,
    temporary_password: temporaryPassword,
    email_sent: false,
    manual_handoff_required: true,
    password_expires_in_hours: 24,
  };
  return json(201, { ok: true, data }, requestId, origin);
}

async function listStaffDirectory(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.directory.read");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const url = new URL(request.url);
  const requestedBranchId = url.searchParams.get("branch_id");
  if (requestedBranchId !== null && requestedBranchId !== access.activeBranch.branchId) {
    return json(403, { ok: false, error: { code: "BRANCH_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  const rawOffset = url.searchParams.get("offset");
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  const search = (url.searchParams.get("search") ?? "").trim().slice(0, 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000 ||
      [...url.searchParams.keys()].some((key) => !["branch_id", "limit", "offset", "search"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_STAFF_DIRECTORY_QUERY" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const rows = await env.DB.prepare(`
    SELECT sp.id, sp.full_name, sp.account_status, sp.last_active_at, sp.must_change_password,
           (
             SELECT json_group_array(json_object('assignment_id', sra2.id, 'code', r2.code, 'name', r2.name, 'starts_at', sra2.starts_at, 'ends_at', sra2.ends_at))
             FROM staff_role_assignment sra2
             JOIN role r2 ON r2.id = sra2.role_id AND r2.is_active = 1
             WHERE sra2.staff_profile_id = sp.id
               AND sra2.branch_id = ?
               AND sra2.revoked_at IS NULL
               AND sra2.starts_at <= ?
               AND (sra2.ends_at IS NULL OR sra2.ends_at > ?)
           ) AS roles_json
    FROM staff_profile sp
    WHERE (
      EXISTS (
        SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        WHERE sra.staff_profile_id = sp.id
          AND sra.branch_id = ?
      )
      OR EXISTS (
        SELECT 1 FROM staff_access_audit saa
        WHERE saa.target_profile_id = sp.id
          AND saa.branch_id = ?
      )
    )
      AND sp.deleted_at IS NULL
      AND (? = '' OR sp.full_name LIKE ?)
    ORDER BY sp.full_name COLLATE NOCASE
    LIMIT ? OFFSET ?
  `).bind(
    access.activeBranch.branchId, now, now,
    access.activeBranch.branchId,
    access.activeBranch.branchId,
    search, search ? `%${search}%` : "",
    limit, offset,
  ).all<{
    id: string; full_name: string; account_status: string; last_active_at: string | null; must_change_password: number; roles_json: string | null;
  }>();
  const staff = (rows.results ?? []).map((row) => {
    let roles: Array<{ assignment_id: string; code: string; name: string; starts_at: string; ends_at: string | null }> = [];
    try { roles = JSON.parse(row.roles_json ?? "[]") as Array<{ assignment_id: string; code: string; name: string; starts_at: string; ends_at: string | null }>; }
    catch { roles = []; }
    return { id: row.id, full_name: row.full_name, account_status: row.account_status, must_change_password: Number(row.must_change_password) === 1, roles };
  });
  return json(200, { ok: true, data: staff }, requestId, origin);
}
async function deleteStaffAccount(
  request: Request,
  env: Env,
  targetProfileId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.account.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!targetProfileId || targetProfileId.length > 128 || targetProfileId === access.staff.profileId) {
    return json(400, { ok: false, error: { code: "INVALID_STAFF_TARGET" } }, requestId, origin);
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "reason")) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_ACCOUNT_DELETION_REASON" } }, requestId, origin);
  }

  const branchId = access.activeBranch.branchId;
  const now = new Date().toISOString();
  const target = await env.DB.prepare(`
    SELECT sp.id, sp.auth_user_id, sp.account_status, sp.deleted_at,
           COALESCE(sp.email, u.email) AS login_email
    FROM staff_profile sp
    JOIN "user" u ON u.id = sp.auth_user_id
    WHERE sp.id = ?
      AND (
        EXISTS (
          SELECT 1 FROM staff_role_assignment assignment
          WHERE assignment.staff_profile_id = sp.id AND assignment.branch_id = ?
        )
        OR EXISTS (
          SELECT 1 FROM staff_access_audit audit
          WHERE audit.target_profile_id = sp.id AND audit.branch_id = ?
        )
        OR EXISTS (
          SELECT 1 FROM staff_account_audit audit
          WHERE audit.target_profile_id = sp.id AND audit.branch_id = ?
        )
      )
    LIMIT 1
  `).bind(targetProfileId, branchId, branchId, branchId).first<{
    id: string; auth_user_id: string; account_status: string; deleted_at: string | null; login_email: string | null;
  }>();
  if (!target) {
    return json(404, { ok: false, error: { code: "STAFF_PROFILE_NOT_FOUND_IN_BRANCH" } }, requestId, origin);
  }
  if (target.deleted_at) {
    return json(409, { ok: false, error: { code: "STAFF_ACCOUNT_ALREADY_DELETED" } }, requestId, origin);
  }
  // Deletion is account-wide. A branch administrator must not remove an identity
  // that still has a live or scheduled role in a different branch.
  const responsibilities = await env.DB.prepare(`
    SELECT
      (SELECT COUNT(*) FROM followup_task
       WHERE assignee_user_id = ? AND status IN ('open','in_progress')) AS open_followup_tasks,
      (SELECT COUNT(*) FROM contact_assignment
       WHERE assignee_user_id = ? AND (ends_at IS NULL OR ends_at > ?)) AS active_contact_assignments,
      (SELECT COUNT(*) FROM event_staff_assignment
       WHERE staff_auth_user_id = ? AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > ?)) AS active_event_assignments,
      (SELECT COUNT(*) FROM prayer_assignment
       WHERE intercessor_user_id = ? AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > ?)) AS active_prayer_assignments,
      (SELECT COUNT(*) FROM care_assignment
       WHERE assignee_user_id = ? AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > ?)) AS active_care_assignments,
      (SELECT COUNT(*) FROM staff_record_share
       WHERE staff_profile_id = ? AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > ?)) AS active_sensitive_shares,
      (SELECT COUNT(*) FROM staff_role_assignment assignment
       JOIN branch other_branch ON other_branch.id = assignment.branch_id AND other_branch.is_active = 1
       WHERE assignment.staff_profile_id = ? AND assignment.branch_id <> ?
         AND assignment.revoked_at IS NULL
         AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)) AS active_other_branch_roles,
      (SELECT COUNT(*) FROM staff_team_membership
       WHERE staff_profile_id = ? AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > ?)) AS active_team_memberships
  `).bind(
    target.auth_user_id,
    target.auth_user_id, now,
    target.auth_user_id, now,
    target.auth_user_id, now,
    target.auth_user_id, now,
    target.id, now,
    target.id, branchId, now,
    target.id, now,
  ).first<{
    open_followup_tasks: number; active_contact_assignments: number; active_event_assignments: number;
    active_prayer_assignments: number; active_care_assignments: number; active_sensitive_shares: number;
    active_other_branch_roles: number; active_team_memberships: number;
  }>();
  if (!responsibilities) {
    return json(500, { ok: false, error: { code: "STAFF_ACCOUNT_DELETE_CHECK_FAILED" } }, requestId, origin);
  }
  if (Number(responsibilities.active_other_branch_roles) > 0) {
    return json(409, { ok: false, error: { code: "STAFF_ACTIVE_IN_OTHER_BRANCHES" } }, requestId, origin);
  }
  const activeWorkCount = Number(responsibilities.open_followup_tasks) +
    Number(responsibilities.active_contact_assignments) +
    Number(responsibilities.active_event_assignments) +
    Number(responsibilities.active_prayer_assignments) +
    Number(responsibilities.active_care_assignments) +
    Number(responsibilities.active_sensitive_shares);
  if (activeWorkCount > 0) {
    return json(409, { ok: false, error: { code: "STAFF_HAS_ACTIVE_RESPONSIBILITIES" } }, requestId, origin);
  }

  const roleAssignments = await env.DB.prepare(`
    SELECT assignment.id, assignment.starts_at, role.code AS role_code
    FROM staff_role_assignment assignment
    JOIN role ON role.id = assignment.role_id
    WHERE assignment.staff_profile_id = ?
      AND assignment.branch_id = ?
      AND assignment.revoked_at IS NULL
      AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
    ORDER BY assignment.starts_at, assignment.id
  `).bind(target.id, branchId, now).all<{
    id: string; starts_at: string; role_code: string;
  }>();
  if (!Array.isArray(roleAssignments.results)) {
    return json(500, { ok: false, error: { code: "STAFF_ACCOUNT_DELETE_CHECK_FAILED" } }, requestId, origin);
  }
  if ((roleAssignments.results ?? []).some((assignment) => assignment.role_code === "admin_pastor")) {
    return json(409, { ok: false, error: { code: "STAFF_ADMIN_ROLE_REVOCATION_REQUIRED" } }, requestId, origin);
  }

  const tombstoneEmail = `deleted+${crypto.randomUUID().replaceAll("-", "")}@deleted.invalid`;
  const metadata = {
    credentials_removed: true,
    sessions_revoked: true,
    identity_anonymized: true,
    historical_references_preserved: true,
    active_team_memberships_revoked: Number(responsibilities.active_team_memberships),
    active_role_assignments_revoked: (roleAssignments.results ?? []).length,
    historical_service_area_references_preserved: true,
  };
  const statements = [
    // Revoke live team memberships before account anonymization. Future-dated starts
    // use their own start timestamp to satisfy the database's temporal constraints.
    ...((roleAssignments.results ?? []).flatMap((assignment) => [
      env.DB.prepare(`
        UPDATE staff_role_assignment
        SET revoked_at = CASE WHEN starts_at > ? THEN starts_at ELSE ? END,
            revoked_by = ?,
            reason = ?
        WHERE id = ? AND branch_id = ? AND revoked_at IS NULL
      `).bind(now, now, access.staff.profileId, reason, assignment.id, branchId),
      env.DB.prepare(`
        INSERT INTO staff_access_audit
          (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
        SELECT ?, ?, ?, ?, 'role_revoked', ?, ?, ?
        WHERE changes() = 1
      `).bind(
        crypto.randomUUID(), branchId, access.staff.profileId, target.id, reason,
        JSON.stringify({ assignment_id: assignment.id, role_code: assignment.role_code, account_deleted: true }),
        now,
      ),
    ])),
    env.DB.prepare(`
      UPDATE staff_team_membership
      SET revoked_at = CASE WHEN starts_at > ? THEN starts_at ELSE ? END
      WHERE staff_profile_id = ? AND revoked_at IS NULL
        AND (ends_at IS NULL OR ends_at > ?)
    `).bind(now, now, target.id, now),
    env.DB.prepare(`
      UPDATE staff_password_reset_request
      SET target_profile_id = NULL, email_normalized = NULL,
          email_fingerprint = lower(hex(randomblob(32)))
      WHERE target_profile_id = ?
    `).bind(target.id),
    env.DB.prepare(`
      UPDATE staff_profile
      SET account_status = 'inactive',
          deactivated_at = ?,
          account_status_changed_by = ?,
          account_status_changed_branch_id = ?,
          account_status_reason = ?,
          deleted_at = ?,
          deleted_by_profile_id = ?,
          deletion_branch_id = ?,
          full_name = 'Deleted staff member',
          email = NULL,
          phone_e164 = NULL,
          last_active_at = NULL,
          must_change_password = 0,
          password_setup_expires_at = NULL,
          password_changed_at = NULL,
          updated_at = ?
      WHERE id = ? AND deleted_at IS NULL
    `).bind(
      now, access.staff.profileId, branchId, reason,
      now, access.staff.profileId, branchId, now, target.id,
    ),
    env.DB.prepare(`
      UPDATE staff_invitation
      SET email = ?, full_name = 'Deleted staff member', phone_e164 = NULL
      WHERE accepted_profile_id = ?
    `).bind(tombstoneEmail, target.id),
    env.DB.prepare("DELETE FROM staff_notification WHERE recipient_user_id = ?").bind(target.auth_user_id),
    env.DB.prepare("DELETE FROM staff_push_subscription WHERE staff_profile_id = ?").bind(target.id),
    env.DB.prepare("DELETE FROM verification WHERE lower(identifier) = lower(?)").bind(target.login_email ?? ""),
    env.DB.prepare("DELETE FROM session WHERE userId = ?").bind(target.auth_user_id),
    env.DB.prepare("DELETE FROM account WHERE userId = ?").bind(target.auth_user_id),
    env.DB.prepare(`
      UPDATE "user"
      SET name = 'Deleted staff member', email = ?, emailVerified = 0,
          image = NULL, updatedAt = ?
      WHERE id = ?
    `).bind(tombstoneEmail, Date.now(), target.auth_user_id),
    env.DB.prepare(`
      UPDATE staff_profile
      SET account_status = 'inactive',
          deactivated_at = ?,
          account_status_changed_by = ?,
          account_status_changed_branch_id = ?,
          account_status_reason = ?,
          deleted_at = ?,
          deleted_by_profile_id = ?,
          deletion_branch_id = ?,
          full_name = 'Deleted staff member',
          email = NULL,
          phone_e164 = NULL,
          last_active_at = NULL,
          must_change_password = 0,
          password_setup_expires_at = NULL,
          password_changed_at = NULL,
          updated_at = ?
      WHERE id = ? AND deleted_at IS NULL
    `).bind(
      now, access.staff.profileId, branchId, reason,
      now, access.staff.profileId, branchId, now, target.id,
    ),
    env.DB.prepare(`
      INSERT INTO staff_account_deletion_audit
        (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
      VALUES (?, ?, ?, ?, 'account_deleted', ?, ?, ?)
    `).bind(
      crypto.randomUUID(), branchId, access.staff.profileId, target.id, reason,
      JSON.stringify(metadata), now,
    ),
  ];

  try {
    const results = await env.DB.batch(statements);
    if (results.length !== statements.length || results.some((result) => !result.success)) {
      return json(409, { ok: false, error: { code: "STAFF_ACCOUNT_DELETE_BLOCKED" } }, requestId, origin);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS" } }, requestId, origin);
    }
    if (message.includes("TEAM_HAS_ACTIVE_FOLLOWUP_TASKS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS" } }, requestId, origin);
    }
    if (message.includes("TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS" } }, requestId, origin);
    }
    if (message.includes("CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN_PASTOR")) {
      return json(409, { ok: false, error: { code: "LAST_ACTIVE_ADMIN_PASTOR_CANNOT_BE_DELETED" } }, requestId, origin);
    }
    console.log("STAFF_ACCOUNT_DELETE_FAILED", JSON.stringify({
      profile_id: target.id,
      diagnostic: message.match(/STAFF_[A-Z_]+|CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN_PASTOR|FOREIGN KEY constraint failed|SQLITE_CONSTRAINT_[A-Z_]+|D1_ERROR/)?.[0] ?? "D1_BATCH_ERROR",
    }));
    return json(409, { ok: false, error: { code: "STAFF_ACCOUNT_DELETE_BLOCKED" } }, requestId, origin);
  }

  return json(200, {
    ok: true,
    data: {
      staff_profile_id: target.id,
      account_deleted: true,
      credentials_removed: true,
      identity_anonymized: true,
      historical_references_preserved: true,
    },
  }, requestId, origin);
}

async function listAdminRevocationRequests(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.approve");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const rows = await env.DB.prepare(`
    SELECT req.id, req.assignment_id, req.target_profile_id,
           target.full_name AS target_name, req.requested_by,
           requester.full_name AS requester_name, req.reason, req.requested_at
    FROM staff_role_revocation_request req
    JOIN staff_profile target ON target.id = req.target_profile_id
    JOIN staff_profile requester ON requester.id = req.requested_by
    WHERE req.branch_id = ? AND req.status = 'pending'
    ORDER BY req.requested_at ASC LIMIT 100
  `).bind(access.activeBranch.branchId).all<{
    id: string; assignment_id: string; target_profile_id: string; target_name: string;
    requested_by: string; requester_name: string; reason: string; requested_at: string;
  }>();
  return json(200, { ok: true, data: rows.results ?? [], requests: rows.results ?? [] }, requestId, origin);
}

async function createAdminRevocationRequest(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.assign");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { assignment_id?: unknown; reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "assignment_id" && key !== "reason")) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  const assignmentId = typeof payload.assignment_id === "string" ? payload.assignment_id.trim() : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!assignmentId || assignmentId.length > 128 || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_REVOCATION_REQUEST" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const assignment = await env.DB.prepare(`
    SELECT a.id, a.staff_profile_id, a.role_id
    FROM staff_role_assignment a JOIN role r ON r.id = a.role_id
    WHERE a.id = ? AND a.branch_id = ? AND r.code = 'admin_pastor'
      AND a.revoked_at IS NULL AND a.starts_at <= ?
      AND (a.ends_at IS NULL OR a.ends_at > ?)
  `).bind(assignmentId, access.activeBranch.branchId, now, now).first<{
    id: string; staff_profile_id: string; role_id: string;
  }>();
  if (!assignment) return json(404, { ok: false, error: { code: "ACTIVE_ADMIN_ASSIGNMENT_NOT_FOUND" } }, requestId, origin);

  const requestIdForRevocation = crypto.randomUUID();
  try {
    const result = await env.DB.prepare(`
      INSERT INTO staff_role_revocation_request
        (id, branch_id, assignment_id, target_profile_id, role_id, requested_by, reason, requested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      requestIdForRevocation, access.activeBranch.branchId, assignment.id,
      assignment.staff_profile_id, assignment.role_id, access.staff.profileId, reason, now,
    ).run();
    if (!result.success || (result.meta?.changes ?? 0) < 1) throw new Error("REVOCATION_REQUEST_NOT_CREATED");
  } catch {
    return json(409, { ok: false, error: { code: "REVOCATION_REQUEST_CONFLICT" } }, requestId, origin);
  }
  return json(201, { ok: true, data: { id: requestIdForRevocation, assignment_id: assignment.id, target_profile_id: assignment.staff_profile_id, branch_id: access.activeBranch.branchId, status: "pending", requested_at: now }, revocation_request: { id: requestIdForRevocation, assignment_id: assignment.id, target_profile_id: assignment.staff_profile_id, branch_id: access.activeBranch.branchId, status: "pending", requested_at: now } }, requestId, origin);
}

async function reviewAdminRevocationRequest(
  request: Request,
  env: Env,
  revocationId: string,
  decision: "approve" | "reject",
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.role.approve");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { review_reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "review_reason")) {
    return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
  }
  const reason = typeof payload.review_reason === "string" ? payload.review_reason.trim() : "";
  if (!revocationId || revocationId.length > 128 || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_REVOCATION_REVIEW" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  if (decision === "reject") {
    try {
      const result = await env.DB.prepare(`
        UPDATE staff_role_revocation_request
        SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND branch_id = ? AND status = 'pending'
      `).bind(access.staff.profileId, now, reason, revocationId, access.activeBranch.branchId).run();
      if (!result.success || (result.meta?.changes ?? 0) < 1) {
        return json(409, { ok: false, error: { code: "REVOCATION_REQUEST_NOT_PENDING" } }, requestId, origin);
      }
    } catch {
      return json(409, { ok: false, error: { code: "REVOCATION_REVIEW_NOT_AUTHORIZED" } }, requestId, origin);
    }
    return json(200, { ok: true, data: { revocation_request_id: revocationId, status: "rejected" }, revocation_request_id: revocationId, status: "rejected" }, requestId, origin);
  }

  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_role_revocation_request
        SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_reason = ?
        WHERE id = ? AND branch_id = ? AND status = 'pending'
      `).bind(access.staff.profileId, now, reason, revocationId, access.activeBranch.branchId),
      env.DB.prepare(`
        UPDATE staff_role_assignment
        SET revoked_at = ?, revoked_by = ?, revocation_request_id = ?, reason = ?
        WHERE id = (
          SELECT assignment_id FROM staff_role_revocation_request
          WHERE id = ? AND branch_id = ? AND status = 'approved'
            AND reviewed_by = ? AND reviewed_at = ?
        )
          AND branch_id = ? AND revoked_at IS NULL
      `).bind(
        now, access.staff.profileId, revocationId, reason,
        revocationId, access.activeBranch.branchId, access.staff.profileId, now, access.activeBranch.branchId,
      ),
      env.DB.prepare(`
        UPDATE staff_role_revocation_request SET status = 'applied'
        WHERE id = ? AND branch_id = ? AND status = 'approved'
          AND reviewed_by = ? AND reviewed_at = ?
          AND EXISTS (
            SELECT 1 FROM staff_role_assignment a
            WHERE a.id = staff_role_revocation_request.assignment_id
              AND a.branch_id = staff_role_revocation_request.branch_id
              AND a.revocation_request_id = staff_role_revocation_request.id
              AND a.revoked_at = ? AND a.revoked_by = ?
          )
      `).bind(
        revocationId, access.activeBranch.branchId, access.staff.profileId, now,
        now, access.staff.profileId,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) < 1 ||
        (results[1]?.meta?.changes ?? 0) < 1 ||
        (results[2]?.meta?.changes ?? 0) < 1) {
      return json(409, { ok: false, error: { code: "REVOCATION_REQUEST_NOT_APPLIED", message: "The request may be stale or the last-Admin/Pastor safeguard blocked removal." } }, requestId, origin);
    }
  } catch {
    return json(409, { ok: false, error: { code: "REVOCATION_REVIEW_NOT_AUTHORIZED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: { revocation_request_id: revocationId, status: "applied" }, revocation_request_id: revocationId, status: "applied" }, requestId, origin);
}



type ContactScopeMode = "branch" | "team" | "assigned";

function bestScope(scopes: string[]): ContactScopeMode | null {
  if (scopes.includes("branch")) return "branch";
  if (scopes.includes("team")) return "team";
  if (scopes.includes("assigned")) return "assigned";
  return null;
}

const OPERATIONAL_ASSIGNMENT_MANAGER_ROLES = new Set([
  "admin_pastor",
  "coordinator",
  "team_leader",
]);

function canManageOperationalAssignments(roles: readonly string[]): boolean {
  return roles.some((role) => OPERATIONAL_ASSIGNMENT_MANAGER_ROLES.has(role));
}

function contactScopePredicate(
  mode: ContactScopeMode | null, alias: string, staffUserId: string, branchId: string, now: string,
  includeFollowupTaskAssignments = false,
): { sql: string; values: unknown[] } {
  if (mode === "branch") return { sql: "1 = 1", values: [] };
  if (mode === "team") {
    const followupTaskScope = includeFollowupTaskAssignments ? `
      OR EXISTS (
        SELECT 1 FROM followup_task ft
        WHERE ft.contact_id = ${alias}.id AND ft.branch_id = ${alias}.branch_id
          AND ft.status IN ('open', 'in_progress')
          AND EXISTS (
            SELECT 1 FROM staff_profile leader_staff
            JOIN staff_team_membership leader ON leader.staff_profile_id = leader_staff.id
            JOIN team leader_team ON leader_team.id = leader.team_id
              AND leader_team.branch_id = leader.branch_id AND leader_team.is_active = 1
            WHERE leader_staff.auth_user_id = ? AND leader_staff.account_status = 'active'
              AND leader_staff.deactivated_at IS NULL AND leader.branch_id = ${alias}.branch_id
              AND leader.membership_role = 'leader' AND leader.revoked_at IS NULL
              AND leader.starts_at <= ? AND (leader.ends_at IS NULL OR leader.ends_at > ?)
              AND (leader.team_id = ft.team_id OR EXISTS (
                SELECT 1 FROM staff_profile assigned_staff
                JOIN staff_team_membership member ON member.staff_profile_id = assigned_staff.id
                JOIN team member_team ON member_team.id = member.team_id
                  AND member_team.branch_id = member.branch_id AND member_team.is_active = 1
                WHERE assigned_staff.auth_user_id = ft.assignee_user_id
                  AND assigned_staff.account_status = 'active' AND assigned_staff.deactivated_at IS NULL
                  AND member.team_id = leader.team_id AND member.branch_id = ${alias}.branch_id
                  AND member.revoked_at IS NULL AND member.starts_at <= ?
                  AND (member.ends_at IS NULL OR member.ends_at > ?)
              ) OR (
                ft.assignee_user_id IS NULL AND ft.team_id IS NULL
                AND EXISTS (
                  SELECT 1 FROM followup_task_assignment_removal_audit removal
                  WHERE removal.task_id = ft.id AND removal.branch_id = ft.branch_id
                    AND removal.unassigned_from_team_id = leader.team_id
                    AND removal.id = (SELECT latest.id FROM followup_task_assignment_removal_audit latest
                      WHERE latest.task_id = ft.id ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)
                )
              ))
          )
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment current_assignment
            WHERE current_assignment.contact_id = ft.contact_id
              AND current_assignment.branch_id = ft.branch_id
              AND current_assignment.starts_at <= ?
              AND (current_assignment.ends_at IS NULL OR current_assignment.ends_at > ?)
          )
      )` : "";
    const deletedAssignmentScope = `
      OR EXISTS (
        SELECT 1
        FROM contact_assignment_deletion_audit deletion
        JOIN staff_profile leader_staff ON leader_staff.auth_user_id = ?
        JOIN staff_team_membership leader
          ON leader.staff_profile_id = leader_staff.id
         AND leader.team_id = deletion.assignment_scope_team_id
         AND leader.branch_id = deletion.branch_id
        JOIN team active_team ON active_team.id = leader.team_id
          AND active_team.branch_id = leader.branch_id AND active_team.is_active = 1
        WHERE deletion.contact_id = ${alias}.id
          AND deletion.branch_id = ${alias}.branch_id
          AND leader_staff.account_status = 'active'
          AND leader_staff.deactivated_at IS NULL
          AND leader.membership_role = 'leader'
          AND leader.revoked_at IS NULL
          AND leader.starts_at <= ?
          AND (leader.ends_at IS NULL OR leader.ends_at > ?)
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment active_assignment
            WHERE active_assignment.contact_id = deletion.contact_id
              AND active_assignment.branch_id = deletion.branch_id
              AND active_assignment.starts_at <= ?
              AND (active_assignment.ends_at IS NULL OR active_assignment.ends_at > ?)
          )
      )`;
    return {
      sql: `(EXISTS (
        SELECT 1 FROM contact_assignment ca
        JOIN team active_team ON active_team.id = ca.team_id
          AND active_team.branch_id = ca.branch_id AND active_team.is_active = 1
        JOIN staff_team_membership tm ON tm.team_id = ca.team_id AND tm.branch_id = ca.branch_id
        JOIN staff_profile team_member ON team_member.id = tm.staff_profile_id
        WHERE ca.contact_id = ${alias}.id AND ca.branch_id = ${alias}.branch_id
          AND team_member.auth_user_id = ? AND team_member.account_status = 'active'
          AND team_member.deactivated_at IS NULL AND tm.membership_role = 'leader'
          AND tm.revoked_at IS NULL AND tm.starts_at <= ?
          AND (tm.ends_at IS NULL OR tm.ends_at > ?) AND ca.starts_at <= ?
          AND (ca.ends_at IS NULL OR ca.ends_at > ?)
      ) ${followupTaskScope} ${deletedAssignmentScope})`,
      values: [
        staffUserId, now, now, now, now,
        ...(includeFollowupTaskAssignments ? [staffUserId, now, now, now, now, now, now] : []),
        staffUserId, now, now, now, now,
      ],
    };
  }
  if (mode === "assigned") return {
    sql: `(EXISTS (
      SELECT 1 FROM contact_assignment ca
      WHERE ca.contact_id = ${alias}.id
        AND ca.branch_id = ${alias}.branch_id
        AND ca.assignee_user_id = ?
        AND ca.reason <> 'Auto-assigned to the capturing staff member'
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment_audit caa
          WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
            AND caa.reason = 'Auto-assigned to the capturing staff member'
        )
        AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
    ) ${includeFollowupTaskAssignments ? `OR EXISTS (
      SELECT 1 FROM followup_task ft
      WHERE ft.contact_id = ${alias}.id AND ft.branch_id = ${alias}.branch_id
        AND ft.assignee_user_id = ? AND ft.status IN ('open', 'in_progress')
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment active_assignment
          WHERE active_assignment.contact_id = ft.contact_id
            AND active_assignment.branch_id = ft.branch_id
            AND active_assignment.assignee_user_id IS NOT NULL
            AND active_assignment.assignee_user_id <> ?
            AND active_assignment.reason <> 'Auto-assigned to the capturing staff member'
            AND NOT EXISTS (
              SELECT 1 FROM contact_assignment_audit caa
              WHERE caa.assignment_id = active_assignment.id AND caa.action = 'assigned'
                AND caa.reason = 'Auto-assigned to the capturing staff member'
            )
            AND active_assignment.starts_at <= ?
            AND (active_assignment.ends_at IS NULL OR active_assignment.ends_at > ?)
        )
    )` : ""})`,
    values: [staffUserId, now, now, ...(includeFollowupTaskAssignments ? [staffUserId, staffUserId, now, now] : [])],
  };
  return { sql: "0 = 1", values: [] };
}

async function contactResourceContext(
  request: Request, env: Env, contactId: string,
): Promise<
  | { ok: true; context: Extract<Awaited<ReturnType<typeof resolveStaffContext>>, { state: "authenticated" }>; teamId?: string }
  | { ok: false; response: Response }
> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return { ok: false, response: mapCapabilityFailure(context.state, crypto.randomUUID(), request.headers.get("Origin") ?? undefined) };
  if (!context.activeBranch) return { ok: false, response: mapCapabilityFailure("branch_required", crypto.randomUUID(), request.headers.get("Origin") ?? undefined) };
  const contact = await env.DB.prepare(`
    SELECT id FROM contact WHERE id = ? AND branch_id = ? AND contact_status <> 'merged' LIMIT 1
  `).bind(contactId, context.activeBranch.branchId).first<{ id: string }>();
  if (!contact) return { ok: false, response: json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, crypto.randomUUID(), request.headers.get("Origin") ?? undefined) };
  const now = new Date().toISOString();
  const team = await env.DB.prepare(`
    SELECT ca.team_id FROM contact_assignment ca
    JOIN staff_team_membership tm ON tm.team_id = ca.team_id AND tm.branch_id = ca.branch_id
    WHERE ca.contact_id = ? AND ca.branch_id = ? AND tm.staff_profile_id = ?
      AND tm.membership_role = 'leader' AND tm.revoked_at IS NULL AND tm.starts_at <= ?
      AND (tm.ends_at IS NULL OR tm.ends_at > ?) AND ca.starts_at <= ?
      AND (ca.ends_at IS NULL OR ca.ends_at > ?) LIMIT 1
  `).bind(contactId, context.activeBranch.branchId, context.staff.profileId, now, now, now, now)
    .first<{ team_id: string }>();
  let teamId = team?.team_id;
  if (!teamId && context.activeBranch.roles.includes("team_leader")) {
    const deletionTeam = await env.DB.prepare(`
      SELECT deletion.assignment_scope_team_id AS team_id
      FROM contact_assignment_deletion_audit deletion
      JOIN team active_team ON active_team.id = deletion.assignment_scope_team_id
        AND active_team.branch_id = deletion.branch_id AND active_team.is_active = 1
      JOIN staff_team_membership leader
        ON leader.team_id = active_team.id AND leader.branch_id = active_team.branch_id
      WHERE deletion.contact_id = ? AND deletion.branch_id = ?
        AND leader.staff_profile_id = ? AND leader.membership_role = 'leader'
        AND leader.revoked_at IS NULL AND leader.starts_at <= ?
        AND (leader.ends_at IS NULL OR leader.ends_at > ?)
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment active_assignment
          WHERE active_assignment.contact_id = deletion.contact_id
            AND active_assignment.branch_id = deletion.branch_id
            AND active_assignment.starts_at <= ?
            AND (active_assignment.ends_at IS NULL OR active_assignment.ends_at > ?)
        )
      ORDER BY deletion.deleted_at DESC, deletion.id DESC
      LIMIT 1
    `).bind(contactId, context.activeBranch.branchId, context.staff.profileId, now, now, now, now)
      .first<{ team_id: string }>();
    teamId = deletionTeam?.team_id;
  }
  if (!teamId && context.activeBranch.roles.includes("team_leader")) {
    const taskTeam = await env.DB.prepare(`
      SELECT leader.team_id FROM staff_team_membership leader
      JOIN team active_team ON active_team.id = leader.team_id
        AND active_team.branch_id = leader.branch_id AND active_team.is_active = 1
      WHERE leader.staff_profile_id = ? AND leader.branch_id = ?
        AND leader.membership_role = 'leader' AND leader.revoked_at IS NULL
        AND leader.starts_at <= ? AND (leader.ends_at IS NULL OR leader.ends_at > ?)
        AND EXISTS (
          SELECT 1 FROM followup_task ft
          WHERE ft.contact_id = ? AND ft.branch_id = ? AND ft.status IN ('open', 'in_progress')
            AND (ft.team_id = leader.team_id OR EXISTS (
              SELECT 1 FROM staff_profile assigned_staff
              JOIN staff_team_membership member ON member.staff_profile_id = assigned_staff.id
              JOIN team member_team ON member_team.id = member.team_id
                AND member_team.branch_id = member.branch_id AND member_team.is_active = 1
              WHERE assigned_staff.auth_user_id = ft.assignee_user_id
                AND assigned_staff.account_status = 'active' AND assigned_staff.deactivated_at IS NULL
                AND member.team_id = leader.team_id AND member.branch_id = ft.branch_id
                AND member.revoked_at IS NULL AND member.starts_at <= ?
                AND (member.ends_at IS NULL OR member.ends_at > ?)
              ) OR (
              ft.assignee_user_id IS NULL AND ft.team_id IS NULL
              AND EXISTS (
                SELECT 1 FROM followup_task_assignment_removal_audit removal
                WHERE removal.task_id = ft.id AND removal.branch_id = ft.branch_id
                  AND removal.unassigned_from_team_id = leader.team_id
                  AND removal.id = (SELECT latest.id FROM followup_task_assignment_removal_audit latest
                    WHERE latest.task_id = ft.id ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)
              )
            ))
        )
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment current_assignment
          WHERE current_assignment.contact_id = ?
            AND current_assignment.branch_id = ?
            AND current_assignment.starts_at <= ?
            AND (current_assignment.ends_at IS NULL OR current_assignment.ends_at > ?)
        )
      ORDER BY leader.starts_at DESC, leader.team_id LIMIT 1
    `).bind(context.staff.profileId, context.activeBranch.branchId, now, now, contactId, context.activeBranch.branchId, now, now, contactId, context.activeBranch.branchId, now, now)
      .first<{ team_id: string }>();
    teamId = taskTeam?.team_id;
  }
  return { ok: true, context, teamId };
}

async function listContacts(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  const grants = context.activeBranch.capabilities;
  const readScope = bestScope(grants.filter((g) => g.code === "contacts.read").map((g) => g.scopeMode));
  if (!readScope) return json(403, { ok: false, error: { code: "CAPABILITY_DENIED" } }, requestId, origin);
  const detailScope = bestScope(grants.filter((g) => g.code === "contacts.contact_details.read").map((g) => g.scopeMode));
  const privateScope = bestScope(grants.filter((g) => g.code === "contacts.private_fields.read").map((g) => g.scopeMode));
  const canReadStaffAssignments = bestScope(grants.filter((grant) => grant.code === "staff.directory.read").map((grant) => grant.scopeMode)) === "branch";
  const canReadTeamAssignments = bestScope(grants.filter((grant) => grant.code === "team.read").map((grant) => grant.scopeMode)) === "branch";
  const followupReadScope = bestScope(grants.filter((grant) => grant.code === "followup.read").map((grant) => grant.scopeMode));
  const now = new Date().toISOString();
  const followupPredicate = followupReadScope
    ? followupScopePredicate(followupReadScope, "ft", context.staff.profileId, context.staff.userId, now)
    : null;
  const readPredicate = contactScopePredicate(readScope, "c", context.staff.userId, context.activeBranch.branchId, now, true);
  const detailPredicate = contactScopePredicate(detailScope, "c", context.staff.userId, context.activeBranch.branchId, now, true);
  const privatePredicate = contactScopePredicate(privateScope, "c", context.staff.userId, context.activeBranch.branchId, now);
  const url = new URL(request.url);
  const search = (url.searchParams.get("search") ?? "").trim().slice(0, 100);
  const searchPattern = search ? "%" + search + "%" : "%%";
  const phoneSearch = search.replace(/\D/g, "");
  const phoneSearchCandidates = new Set<string>();
  if (phoneSearch) phoneSearchCandidates.add(phoneSearch);
  // Ghanaian staff and visitors commonly enter a local 0-prefixed number while
  // the contact is stored in E.164 (+233). Match both representations.
  if (/^0\d{9}$/.test(phoneSearch)) phoneSearchCandidates.add("233" + phoneSearch.slice(1));
  if (/^233\d{9}$/.test(phoneSearch)) phoneSearchCandidates.add("0" + phoneSearch.slice(3));
  const phonePatterns = [...phoneSearchCandidates].map((candidate) => "%" + candidate + "%");
  const phoneMatchSql = phonePatterns.length
    ? phonePatterns.map(() =>
      "(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(c.phone_e164, ''), '+', ''), ' ', ''), '-', ''), '(', ''), ')', ''), '.', '') LIKE ? " +
      "OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(c.phone_display, ''), '+', ''), ' ', ''), '-', ''), '(', ''), ')', ''), '.', '') LIKE ?)"
    ).join(" OR ")
    : "0 = 1";
  const status = url.searchParams.get("status") ?? "active";
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  const rawOffset = url.searchParams.get("offset");
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  const requestedBranchId = url.searchParams.get("branch_id");
  if ((requestedBranchId !== null && requestedBranchId !== context.activeBranch.branchId) ||
      !["active", "archived", "all"].includes(status) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000 ||
      [...url.searchParams.keys()].some((key) => !["branch_id", "search", "status", "limit", "offset"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_QUERY" } }, requestId, origin);
  }
  const statusPredicate = status === "all" ? "1 = 1" : "c.contact_status = ?";
  const rows = await env.DB.prepare(`
    SELECT c.id, c.branch_id, c.first_name, c.last_name, c.preferred_name,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.phone_e164 ELSE NULL END AS phone_e164,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.phone_display ELSE NULL END AS phone_display,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.email_normalized ELSE NULL END AS email_normalized,
           CASE WHEN ? = 1 AND (${privatePredicate.sql}) THEN c.age_range ELSE NULL END AS age_range,
           CASE WHEN ? = 1 AND (${privatePredicate.sql}) THEN c.preferred_language ELSE NULL END AS preferred_language,
           c.contact_status,
           COALESCE((
             SELECT consent.action FROM contact_sms_consent_event consent
             WHERE consent.phone_e164_snapshot = c.phone_e164
             ORDER BY consent.rowid DESC LIMIT 1
           ), 'unknown') AS sms_consent_status,
           c.created_at, c.updated_at,
           COUNT(*) OVER() AS scoped_total,
           current_ca.assignee_user_id AS assignment_assignee_user_id,
           current_ca.team_id AS assignment_team_id,
           current_ca.starts_at AS assignment_starts_at,
           assigned_staff.full_name AS assignment_assignee_name,
           assigned_staff.account_status AS assignment_assignee_status,
           assigned_team.name AS assignment_team_name,
           current_ft.assignee_user_id AS followup_assignee_user_id,
           current_ft.team_id AS followup_team_id,
           current_ft.status AS followup_status,
           current_ft.due_at AS followup_due_at,
           current_ft.created_at AS followup_created_at,
           followup_staff.full_name AS followup_assignee_name,
           followup_team.name AS followup_team_name
    FROM contact c
    LEFT JOIN contact_assignment current_ca
      ON current_ca.id = (
        SELECT ca.id FROM contact_assignment ca
        WHERE ca.contact_id = c.id AND ca.branch_id = c.branch_id
          AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
          AND ca.reason <> 'Auto-assigned to the capturing staff member'
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment_audit caa
            WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
              AND caa.reason = 'Auto-assigned to the capturing staff member'
          )
        ORDER BY ca.starts_at DESC, ca.created_at DESC LIMIT 1
      )
    LEFT JOIN staff_profile assigned_staff
      ON assigned_staff.auth_user_id = current_ca.assignee_user_id
    LEFT JOIN team assigned_team
      ON assigned_team.id = current_ca.team_id AND assigned_team.branch_id = c.branch_id
    LEFT JOIN followup_task current_ft
      ON current_ft.id = (
        SELECT ft.id
        FROM followup_task ft
        WHERE ft.contact_id = c.id AND ft.branch_id = c.branch_id
          AND ft.status IN ('open', 'in_progress')
          AND (${followupPredicate?.sql ?? "0 = 1"})
        ORDER BY
          CASE WHEN ft.status = 'in_progress' THEN 0 ELSE 1 END,
          CASE WHEN ft.due_at IS NULL THEN 1 ELSE 0 END,
          ft.due_at ASC, ft.created_at DESC, ft.id DESC
        LIMIT 1
      )
    LEFT JOIN staff_profile followup_staff
      ON followup_staff.auth_user_id = current_ft.assignee_user_id
    LEFT JOIN team followup_team
      ON followup_team.id = current_ft.team_id AND followup_team.branch_id = c.branch_id
    WHERE c.branch_id = ?
      AND ${statusPredicate}
      AND (
        ? = '%%'
        OR c.first_name LIKE ?
        OR COALESCE(c.last_name, '') LIKE ?
        OR COALESCE(c.preferred_name, '') LIKE ?
        OR (? = 1 AND COALESCE(c.email_normalized, '') LIKE ?)
        OR (? = 1 AND (${phoneMatchSql}))
      )
      AND (${readPredicate.sql})
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ? OFFSET ?
  `).bind(
    detailScope ? 1 : 0, ...detailPredicate.values,
    detailScope ? 1 : 0, ...detailPredicate.values,
    detailScope ? 1 : 0, ...detailPredicate.values,
    privateScope ? 1 : 0, ...privatePredicate.values,
    privateScope ? 1 : 0, ...privatePredicate.values,
    now, now,
    ...(followupPredicate?.values ?? []),
    context.activeBranch.branchId,
    ...(status === "all" ? [] : [status]),
    searchPattern, searchPattern, searchPattern, searchPattern,
    detailScope ? 1 : 0, searchPattern,
    detailScope && phonePatterns.length ? 1 : 0,
    ...phonePatterns.flatMap((pattern) => [pattern, pattern]),
    ...readPredicate.values,
    limit, offset,
  ).all<{
    id: string; branch_id: string; first_name: string; last_name: string | null; preferred_name: string | null;
    phone_e164: string | null; phone_display: string | null; email_normalized: string | null;
    age_range: string | null; preferred_language: string | null;
    contact_status: string; sms_consent_status: "unknown" | "opted_in" | "opted_out"; created_at: string; updated_at: string; scoped_total: number;
    assignment_assignee_user_id: string | null; assignment_team_id: string | null;
    assignment_starts_at: string | null; assignment_assignee_name: string | null;
    assignment_assignee_status: string | null; assignment_team_name: string | null;
    followup_assignee_user_id: string | null; followup_team_id: string | null;
    followup_status: "open" | "in_progress" | null; followup_due_at: string | null;
    followup_created_at: string | null; followup_assignee_name: string | null;
    followup_team_name: string | null;
  }>();
  const total = rows.results?.[0]?.scoped_total ?? 0;
  const contacts = (rows.results ?? []).map((row) => {
    const assignedToMe = !!row.assignment_assignee_user_id && row.assignment_assignee_user_id === context.staff.userId;
    const isTeamAssignment = !!row.assignment_team_id;
    const assignmentLabel = !row.assignment_starts_at ? "Unassigned" : isTeamAssignment
      ? (canReadTeamAssignments ? row.assignment_team_name || "Assigned team" : "Assigned team")
      : canReadStaffAssignments
        ? (row.assignment_assignee_status === "active" ? row.assignment_assignee_name || "Assigned staff member" : "Inactive staff member")
        : assignedToMe ? "You" : "Assigned staff member";
    const { scoped_total: scopedTotal, assignment_assignee_user_id, assignment_team_id,
      assignment_starts_at, assignment_assignee_name, assignment_assignee_status,
      assignment_team_name, followup_assignee_user_id, followup_team_id, followup_status,
      followup_due_at, followup_created_at, followup_assignee_name, followup_team_name,
      ...contact } = row;
    void scopedTotal;
    void assignment_assignee_user_id;
    void assignment_team_id;
    void assignment_assignee_name;
    void assignment_assignee_status;
    void assignment_team_name;
    const assignmentStartsAt = assignment_starts_at;
    const followupAssignedToMe = !!followup_assignee_user_id && followup_assignee_user_id === context.staff.userId;
    const hasFollowupTeam = !!followup_team_id;
    const followupAssignmentLabel = !followup_status ? null : hasFollowupTeam
      ? (canReadTeamAssignments ? followup_team_name || "Assigned team" : "Assigned team")
      : canReadStaffAssignments
        ? followup_assignee_name || "Assigned staff member"
        : followupAssignedToMe ? "You" : "Assigned staff member";
    return { ...contact,
      current_assignment: assignmentStartsAt ? {
        assignee_type: isTeamAssignment ? "team" as const : "staff" as const,
        label: assignmentLabel, starts_at: assignmentStartsAt, assigned_to_me: assignedToMe,
      } : null,
      current_followup_assignment: followup_status && followupAssignmentLabel ? {
        assignee_type: hasFollowupTeam ? "team" as const : "staff" as const,
        label: followupAssignmentLabel,
        status: followup_status,
        due_at: followup_due_at,
        created_at: followup_created_at,
        assigned_to_me: followupAssignedToMe,
      } : null,
    };
  });
  return json(200, { ok: true, data: contacts, total }, requestId, origin);
}

async function listContactAssignmentSummary(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!context.activeBranch.roles.includes("admin_pastor")) {
    return json(403, { ok: false, error: { code: "ADMIN_PASTOR_REQUIRED" } }, requestId, origin);
  }
  const hasBranchGrant = (code: string) =>
    context.activeBranch?.capabilities.some((grant) => grant.code === code && grant.scopeMode === "branch") ?? false;
  if (
    !hasBranchGrant("contacts.read") ||
    !hasBranchGrant("followup.read") ||
    !hasBranchGrant("staff.directory.read")
  ) {
    return json(403, { ok: false, error: { code: "ASSIGNMENT_OVERVIEW_NOT_AUTHORIZED" } }, requestId, origin);
  }

  const branchId = context.activeBranch.branchId;
  const summaryUrl = new URL(request.url);
  const requestedBranchId = summaryUrl.searchParams.get("branch_id");
  if ((requestedBranchId !== null && requestedBranchId !== branchId) ||
      [...summaryUrl.searchParams.keys()].some((key) => key !== "branch_id")) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_SUMMARY_QUERY" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const rows = await env.DB.prepare(`
    WITH ranked_assignments AS (
      SELECT contact_id, assignee_user_id, team_id,
             ROW_NUMBER() OVER (
               PARTITION BY contact_id
               ORDER BY starts_at DESC, created_at DESC
             ) AS assignment_rank
      FROM contact_assignment ca
      WHERE ca.branch_id = ? AND ca.starts_at <= ?
        AND (ca.ends_at IS NULL OR ca.ends_at > ?)
        AND ca.reason <> 'Auto-assigned to the capturing staff member'
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment_audit caa
          WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
            AND caa.reason = 'Auto-assigned to the capturing staff member'
        )
    ),
    contact_owners AS (
      SELECT c.id AS contact_id, ra.assignee_user_id, ra.team_id
      FROM contact c
      LEFT JOIN ranked_assignments ra ON ra.contact_id = c.id AND ra.assignment_rank = 1
      WHERE c.branch_id = ? AND c.contact_status = 'active'
    ),
    owner_counts AS (
      SELECT assignee_user_id, team_id, COUNT(DISTINCT contact_id) AS contact_count
      FROM contact_owners
      GROUP BY assignee_user_id, team_id
    ),
    task_progress AS (
      SELECT ft.assignee_user_id, ft.team_id,
             SUM(CASE WHEN ft.status IN ('open','in_progress') THEN 1 ELSE 0 END) AS open_followup_count,
             SUM(CASE WHEN ft.status = 'completed' THEN 1 ELSE 0 END) AS completed_followup_count,
             SUM(CASE WHEN ft.status IN ('open','in_progress')
                       AND ft.due_at IS NOT NULL AND ft.due_at < ? THEN 1 ELSE 0 END) AS overdue_followup_count
      FROM followup_task ft
      JOIN contact c ON c.id = ft.contact_id AND c.branch_id = ft.branch_id
      WHERE ft.branch_id = ? AND c.contact_status = 'active'
        AND ft.status IN ('open', 'in_progress', 'completed')
      GROUP BY ft.assignee_user_id, ft.team_id
    ),
    progress_keys AS (
      SELECT assignee_user_id, team_id FROM owner_counts
      UNION
      SELECT assignee_user_id, team_id FROM task_progress
    ),
    progress AS (
      SELECT responsibility_keys.assignee_user_id, responsibility_keys.team_id,
             COALESCE(owners.contact_count, 0) AS contact_count,
             COALESCE(tasks.open_followup_count, 0) AS open_followup_count,
             COALESCE(tasks.completed_followup_count, 0) AS completed_followup_count,
             COALESCE(tasks.overdue_followup_count, 0) AS overdue_followup_count
      FROM progress_keys responsibility_keys
      LEFT JOIN owner_counts owners
        ON owners.assignee_user_id IS responsibility_keys.assignee_user_id AND owners.team_id IS responsibility_keys.team_id
      LEFT JOIN task_progress tasks
        ON tasks.assignee_user_id IS responsibility_keys.assignee_user_id AND tasks.team_id IS responsibility_keys.team_id
    )
    SELECT
      CASE WHEN progress.team_id IS NOT NULL THEN 'team'
           WHEN progress.assignee_user_id IS NOT NULL THEN 'staff'
           ELSE 'unassigned' END AS assignee_type,
      CASE WHEN progress.team_id IS NOT NULL THEN COALESCE(assigned_team.name, 'Assigned team')
           WHEN progress.assignee_user_id IS NOT NULL THEN
             CASE WHEN assigned_staff.account_status = 'active'
                  THEN COALESCE(assigned_staff.full_name, 'Staff member')
                  ELSE 'Inactive staff member' END
           ELSE 'Unassigned' END AS assignee_label,
      progress.contact_count, progress.open_followup_count,
      progress.completed_followup_count, progress.overdue_followup_count
    FROM progress
    LEFT JOIN staff_profile assigned_staff ON assigned_staff.auth_user_id = progress.assignee_user_id
    LEFT JOIN team assigned_team ON assigned_team.id = progress.team_id AND assigned_team.branch_id = ?
    ORDER BY progress.contact_count DESC, assignee_label COLLATE NOCASE
  `).bind(branchId, now, now, branchId, now, branchId, branchId).all<{
    assignee_type: "staff" | "team" | "unassigned";
    assignee_label: string;
    contact_count: number;
    open_followup_count: number;
    completed_followup_count: number;
    overdue_followup_count: number;
  }>();

  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}

function normalizeContactPhoneNumber(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, "");
  if (/^0\d{9}$/.test(compact)) return "+233" + compact.slice(1);
  if (/^233\d{9}$/.test(compact)) return "+" + compact;
  if (/^00[1-9]\d{7,14}$/.test(compact)) return "+" + compact.slice(2);
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  return null;
}

async function createContact(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "contacts.create");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return json(400, { ok: false, error: { code: "IDEMPOTENCY_KEY_REQUIRED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as {
    first_name?: unknown; last_name?: unknown; preferred_name?: unknown; phone_e164?: unknown;
    phone_display?: unknown; email?: unknown; age_range?: unknown; preferred_language?: unknown;
    source_metadata?: unknown;
  };
  const allowed = new Set(["first_name","last_name","preferred_name","phone_e164","phone_display","email","age_range","preferred_language","source_metadata"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_BODY" } }, requestId, origin);
  }
  const firstName = typeof payload.first_name === "string" ? payload.first_name.trim() : "";
  const lastName = typeof payload.last_name === "string" ? payload.last_name.trim() || null : null;
  const preferredName = typeof payload.preferred_name === "string" ? payload.preferred_name.trim() || null : null;
  const rawPhone = typeof payload.phone_e164 === "string" ? payload.phone_e164.trim() : "";
  const rawPhoneDisplay = typeof payload.phone_display === "string" ? payload.phone_display.trim() : "";
  const phoneInput = rawPhone || rawPhoneDisplay;
  const phone = phoneInput ? normalizeContactPhoneNumber(phoneInput) : null;
  const phoneDisplay = phone ? (rawPhoneDisplay || rawPhone || phone) : null;
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() || null : null;
  const ageRange = typeof payload.age_range === "string" ? payload.age_range.trim() || null : null;
  const preferredLanguage = typeof payload.preferred_language === "string" ? payload.preferred_language.trim() || null : null;
  const metadata = payload.source_metadata === undefined ? {} : payload.source_metadata;
  const metadataAllowed = new Set(["app_version","form_version","device_type","locale"]);
  if (
    firstName.length < 1 || firstName.length > 120 ||
    (lastName !== null && lastName.length > 120) ||
    (preferredName !== null && preferredName.length > 120) ||
    (payload.phone_e164 !== undefined && payload.phone_e164 !== null && typeof payload.phone_e164 !== "string") ||
    (payload.phone_display !== undefined && payload.phone_display !== null && typeof payload.phone_display !== "string") ||
    (phoneInput !== "" && phone === null) ||
    (phoneDisplay !== null && (phoneDisplay.length > 40 || normalizeContactPhoneNumber(phoneDisplay) !== phone)) ||
    (email !== null && (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254)) ||
    (ageRange !== null && ageRange.length > 50) ||
    (preferredLanguage !== null && preferredLanguage.length > 60) ||
    !metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
    Object.keys(metadata as Record<string, unknown>).length > 4 ||
    Object.keys(metadata as Record<string, unknown>).some((key) => !metadataAllowed.has(key)) ||
    Object.values(metadata as Record<string, unknown>).some((value) => typeof value !== "string" || value.length > 80)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_DETAILS" } }, requestId, origin);
  }

  if (phone !== null || email !== null) {
    const identityCapture = await authorizeRequestCapability(request, env, "contact.identity.capture");
    if (identityCapture.state !== "authorized" ||
        identityCapture.staff.profileId !== access.staff.profileId ||
        identityCapture.activeBranch.branchId !== access.activeBranch.branchId) {
      return json(403, { ok: false, error: { code: "CONTACT_IDENTITY_CAPTURE_FORBIDDEN" } }, requestId, origin);
    }
  }

  if (ageRange !== null || preferredLanguage !== null) {
    const privateWrite = await authorizeRequestCapability(request, env, "contacts.private_fields.update");
    if (privateWrite.state !== "authorized") {
      return json(403, { ok: false, error: { code: "PRIVATE_CONTACT_FIELDS_FORBIDDEN" } }, requestId, origin);
    }
  }

  const digestPayload = {
    first_name: firstName, last_name: lastName, preferred_name: preferredName,
    phone_e164: phone, phone_display: phoneDisplay, email, age_range: ageRange, preferred_language: preferredLanguage,
    source_metadata: metadata,
  };
  const digestHex = await sha256Hex(JSON.stringify(digestPayload));
  const respondWithContact = async (
    id: string,
    status: 200 | 201,
    idempotentReplay: boolean,
  ): Promise<Response> => {
    const contact = await env.DB.prepare(`
      SELECT id, branch_id, first_name, last_name, preferred_name,
             contact_status, created_at, updated_at
      FROM contact
      WHERE id = ? AND branch_id = ?
      LIMIT 1
    `).bind(id, access.activeBranch.branchId).first<{
      id: string;
      branch_id: string;
      first_name: string;
      last_name: string | null;
      preferred_name: string | null;
      contact_status: string;
      created_at: string;
      updated_at: string;
    }>();
    if (!contact) {
      return json(500, { ok: false, error: { code: "CONTACT_CAPTURE_READBACK_FAILED" } }, requestId, origin);
    }
    return json(status, {
      ok: true,
      data: {
        ...contact,
        phone_e164: null,
        phone_display: null,
        email_normalized: null,
        age_range: null,
        preferred_language: null,
        identity_redacted: true,
      },
      idempotent_replay: idempotentReplay,
    }, requestId, origin);
  };
  const existing = await env.DB.prepare(`
    SELECT contact_id, hex(request_digest) AS digest_hex
    FROM contact_capture
    WHERE branch_id = ? AND client_request_id = ?
    LIMIT 1
  `).bind(access.activeBranch.branchId, idempotencyKey).first<{ contact_id: string; digest_hex: string }>();
  if (existing) {
    if (existing.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithContact(existing.contact_id, 200, true);
  }

  const contactId = crypto.randomUUID();
  const captureId = crypto.randomUUID();
  const now = new Date().toISOString();
  const digestBytes = new Uint8Array(digestHex.match(/.{2}/g)!.map((pair) => parseInt(pair, 16)));
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO contact
          (id, branch_id, first_name, last_name, preferred_name, phone_e164, phone_display,
           email_normalized, age_range, preferred_language, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        contactId, access.activeBranch.branchId, firstName, lastName, preferredName,
        phone, phoneDisplay, email, ageRange, preferredLanguage, access.staff.userId, now, now,
      ),
      env.DB.prepare(`
        INSERT INTO contact_capture
          (id, contact_id, branch_id, captured_by, capture_source, service_area_id,
           client_request_id, digest_key_version, request_digest, captured_at, source_metadata, created_at)
        VALUES (?, ?, ?, ?, 'staff_manual', ?, ?, 1, ?, ?, ?, ?)
      `).bind(
        captureId, contactId, access.activeBranch.branchId, access.staff.userId,
        null, idempotencyKey, digestBytes, now, JSON.stringify(metadata), now,
      ),
    ]);
    if (results.length !== 2 || results.some((result) => !result.success) || results.some((result) => (result.meta?.changes ?? 0) < 1)) {
      throw new Error("CONTACT_CAPTURE_BATCH_FAILED");
    }
  } catch {
    const raced = await env.DB.prepare(`
      SELECT contact_id, hex(request_digest) AS digest_hex
      FROM contact_capture WHERE branch_id = ? AND client_request_id = ? LIMIT 1
    `).bind(access.activeBranch.branchId, idempotencyKey).first<{ contact_id: string; digest_hex: string }>();
    if (raced && raced.digest_hex.toLowerCase() === digestHex) {
      return respondWithContact(raced.contact_id, 200, true);
    }
    return json(409, { ok: false, error: { code: "CONTACT_CAPTURE_CONFLICT" } }, requestId, origin);
  }

  // Notify active branch staff with contact-related privileges. The message is
  // deliberately generic: recipients may not have record-level access to this
  // particular contact. The Contacts API remains the source of scoped details.
  try {
    const recipients = await env.DB.prepare(`
      SELECT DISTINCT sp.auth_user_id, sp.id AS staff_profile_id
      FROM staff_profile sp
      JOIN staff_role_assignment sra
        ON sra.staff_profile_id = sp.id AND sra.branch_id = ?
      JOIN role r ON r.id = sra.role_id AND r.is_active = 1
      JOIN role_capability rc ON rc.role_id = r.id
      JOIN capability c ON c.id = rc.capability_id AND c.is_active = 1
      WHERE sp.account_status = 'active'
        AND sra.revoked_at IS NULL
        AND sra.starts_at <= ?
        AND (sra.ends_at IS NULL OR sra.ends_at > ?)
        AND c.code IN ('contacts.read','contacts.create','contact.read.scoped','contact.capture.create')
    `).bind(access.activeBranch.branchId, now, now).all<{ auth_user_id: string; staff_profile_id: string }>();
    const notificationStatements = (recipients.results ?? []).map((recipient) =>
      env.DB.prepare(`
        INSERT OR IGNORE INTO staff_notification
          (id, branch_id, recipient_user_id, category, title, body,
           target_type, target_id, idempotency_key, created_at)
        VALUES (?, ?, ?, 'system', 'New contact added',
                'A new contact was captured in this branch. Open Contacts to review records available to your role.',
                NULL, NULL, ?, ?)
      `).bind(
        crypto.randomUUID(),
        access.activeBranch.branchId,
        recipient.auth_user_id,
        `contact-capture:${contactId}:${recipient.auth_user_id}`,
        now,
      ),
    );
    if (notificationStatements.length > 0) {
      await env.DB.batch(notificationStatements);
    }

    const profileIds = [...new Set((recipients.results ?? []).map((recipient) => recipient.staff_profile_id))];
    if (profileIds.length > 0) {
      try {
        const placeholders = profileIds.map(() => "?").join(",");
        const subscriptions = await env.DB.prepare(`
          SELECT id, endpoint, p256dh, auth_secret
          FROM staff_push_subscription
          WHERE staff_profile_id IN (${placeholders})
        `).bind(...profileIds).all<{
          id: string; endpoint: string; p256dh: string; auth_secret: string;
        }>();
        const devices = subscriptions.results ?? [];
        if (devices.length > 0) {
          const vapid = await ensureWebPushVapidKeys(env.DB, env.BETTER_AUTH_SECRET);
          const pushPayload = {
            title: "New contact added",
            body: "A new contact was captured in your branch. Open PCG Missions to review records available to your role.",
            url: "/",
            tag: "pcg-contact-" + contactId,
          };
          const deliveries = await Promise.allSettled(devices.map(async (device) => ({
            id: device.id,
            status: await sendWebPushNotification(device, pushPayload, vapid),
          })));
          for (const delivery of deliveries) {
            if (delivery.status === "fulfilled" &&
                (delivery.value.status === 404 || delivery.value.status === 410)) {
              await env.DB.prepare("DELETE FROM staff_push_subscription WHERE id = ?")
                .bind(delivery.value.id).run().catch(() => undefined);
            }
          }
        }
      } catch {
        console.warn("contact_capture_web_push_failed", {
          request_id: requestId,
          branch_id: access.activeBranch.branchId,
        });
      }
    }
  } catch {
    // Notification delivery is secondary to a committed contact capture.
    console.warn("contact_capture_notification_failed", {
      request_id: requestId,
      branch_id: access.activeBranch.branchId,
    });
  }

  return respondWithContact(contactId, 201, false);
}

async function getContact(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const scope = access.decision.scopeMode as ContactScopeMode;
  const now = new Date().toISOString();
  const predicate = contactScopePredicate(scope, "c", access.staff.userId, access.activeBranch.branchId, now, true);
  const details = await authorizeRequestCapability(request, env, "contacts.contact_details.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  const includeDetails = details.state === "authorized";
  const privateFields = await authorizeRequestCapability(request, env, "contacts.private_fields.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  const includePrivate = privateFields.state === "authorized";
  const privatePredicate = contactScopePredicate(
    includePrivate ? privateFields.decision.scopeMode as ContactScopeMode : null,
    "c", access.staff.userId, access.activeBranch.branchId, now,
  );
  const detailPredicate = contactScopePredicate(
    includeDetails ? details.decision.scopeMode as ContactScopeMode : null,
    "c", access.staff.userId, access.activeBranch.branchId, now, true,
  );
  const row = await env.DB.prepare(`
    SELECT c.id, c.branch_id, c.first_name, c.last_name, c.preferred_name,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.phone_e164 ELSE NULL END AS phone_e164,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.phone_display ELSE NULL END AS phone_display,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.email_normalized ELSE NULL END AS email_normalized,
           CASE WHEN ? = 1 AND (${privatePredicate.sql}) THEN c.age_range ELSE NULL END AS age_range,
           CASE WHEN ? = 1 AND (${privatePredicate.sql}) THEN c.preferred_language ELSE NULL END AS preferred_language,
           c.contact_status,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN COALESCE((
             SELECT consent.action FROM contact_sms_consent_event consent
             WHERE consent.phone_e164_snapshot = c.phone_e164
             ORDER BY consent.rowid DESC LIMIT 1
           ), 'unknown') ELSE 'unknown' END AS sms_consent_status,
           c.created_at, c.updated_at
    FROM contact c
    WHERE c.id = ? AND c.branch_id = ? AND (${predicate.sql})
    LIMIT 1
  `).bind(
    includeDetails ? 1 : 0, ...detailPredicate.values,
    includeDetails ? 1 : 0, ...detailPredicate.values,
    includeDetails ? 1 : 0, ...detailPredicate.values,
    includePrivate ? 1 : 0, ...privatePredicate.values,
    includePrivate ? 1 : 0, ...privatePredicate.values,
    includeDetails ? 1 : 0, ...detailPredicate.values,
    contactId, access.activeBranch.branchId, ...predicate.values,
  ).first<Record<string, unknown>>();
  if (!row) return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, requestId, origin);

  // Assignment labels are part of the contact workspace, but staff names and
  // team names remain gated by their own directory capabilities. Reapply the
  // contact record predicate inside this read to preserve assigned/team scope.
  const assignmentPredicate = contactScopePredicate(
    scope, "c", access.staff.userId, access.activeBranch.branchId, now,
  );
  const assignmentRow = await env.DB.prepare(`
    SELECT ca.assignee_user_id, ca.team_id, ca.starts_at,
           assigned_staff.full_name AS assignee_name,
           assigned_staff.account_status AS assignee_status,
           assigned_team.name AS team_name
    FROM contact_assignment ca
    JOIN contact c ON c.id = ca.contact_id AND c.branch_id = ca.branch_id
    LEFT JOIN staff_profile assigned_staff ON assigned_staff.auth_user_id = ca.assignee_user_id
    LEFT JOIN team assigned_team ON assigned_team.id = ca.team_id AND assigned_team.branch_id = ca.branch_id
    WHERE c.id = ? AND c.branch_id = ?
      AND (${assignmentPredicate.sql})
      AND ca.starts_at <= ?
      AND (ca.ends_at IS NULL OR ca.ends_at > ?)
      AND ca.reason <> 'Auto-assigned to the capturing staff member'
      AND NOT EXISTS (
        SELECT 1 FROM contact_assignment_audit caa
        WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
          AND caa.reason = 'Auto-assigned to the capturing staff member'
      )
    ORDER BY ca.starts_at DESC, ca.created_at DESC
    LIMIT 1
  `).bind(
    contactId, access.activeBranch.branchId, ...assignmentPredicate.values, now, now,
  ).first<{
    assignee_user_id: string | null;
    team_id: string | null;
    starts_at: string;
    assignee_name: string | null;
    assignee_status: string | null;
    team_name: string | null;
  }>();

  let currentAssignment: {
    assignee_type: "staff" | "team";
    label: string;
    starts_at: string;
    assigned_to_me: boolean;
  } | null = null;
  if (assignmentRow) {
    const assignmentResource = {
      type: "contact" as const,
      recordId: contactId,
      teamId: resource.teamId,
    };
    const [directoryAccess, teamAccess] = await Promise.all([
      authorizeRequestCapability(request, env, "staff.directory.read", assignmentResource),
      authorizeRequestCapability(request, env, "team.read", assignmentResource),
    ]);
    const assignedToMe = !!assignmentRow.assignee_user_id &&
      assignmentRow.assignee_user_id === access.staff.userId;
    const isTeamAssignment = !!assignmentRow.team_id;
    const label = isTeamAssignment
      ? (teamAccess.state === "authorized" ? assignmentRow.team_name || "Assigned team" : "Assigned team")
      : assignedToMe
      ? "You"
      : directoryAccess.state === "authorized"
      ? (assignmentRow.assignee_status === "active" ? assignmentRow.assignee_name || "Assigned staff member" : "Inactive staff member")
      : "Assigned staff member";
    currentAssignment = {
      assignee_type: isTeamAssignment ? "team" : "staff",
      label,
      starts_at: assignmentRow.starts_at,
      assigned_to_me: assignedToMe,
    };
  }

  const followupReadScope = bestScope(
    access.activeBranch.capabilities
      .filter((grant) => grant.code === "followup.read")
      .map((grant) => grant.scopeMode),
  );
  const followupPredicate = followupReadScope
    ? followupScopePredicate(followupReadScope, "ft", access.staff.profileId, access.staff.userId, now)
    : null;
  const followupAssignmentRow = followupPredicate
    ? await env.DB.prepare(`
        SELECT ft.assignee_user_id, ft.team_id, ft.status, ft.due_at, ft.created_at
        FROM followup_task ft
        WHERE ft.contact_id = ? AND ft.branch_id = ?
          AND ft.status IN ('open', 'in_progress')
          AND (${followupPredicate.sql})
        ORDER BY
          CASE WHEN ft.status = 'in_progress' THEN 0 ELSE 1 END,
          CASE WHEN ft.due_at IS NULL THEN 1 ELSE 0 END,
          ft.due_at ASC, ft.created_at DESC, ft.id DESC
        LIMIT 1
      `).bind(contactId, access.activeBranch.branchId, ...followupPredicate.values)
        .first<{
          assignee_user_id: string | null;
          team_id: string | null;
          status: "open" | "in_progress";
          due_at: string | null;
          created_at: string;
        }>()
    : null;
  const followupAssignedToMe = !!followupAssignmentRow?.assignee_user_id &&
    followupAssignmentRow.assignee_user_id === access.staff.userId;
  const currentFollowupAssignment = followupAssignmentRow ? {
    assignee_type: followupAssignmentRow.team_id ? "team" as const : "staff" as const,
    label: followupAssignmentRow.team_id
      ? "Assigned team"
      : followupAssignedToMe ? "You" : "Assigned staff member",
    status: followupAssignmentRow.status,
    due_at: followupAssignmentRow.due_at,
    created_at: followupAssignmentRow.created_at,
    assigned_to_me: followupAssignedToMe,
  } : null;

  const canWriteFollowUpReport = await isCurrentContactAssignee(
    env, contactId, access.activeBranch.branchId, access.staff.userId, access.staff.profileId, now,
  );

  return json(200, {
    ok: true,
    data: {
      ...row,
      identity_redacted: !includeDetails,
      current_assignment: currentAssignment,
      current_followup_assignment: currentFollowupAssignment,
      can_write_followup_report: canWriteFollowUpReport,
    },
  }, requestId, origin);
}

async function updateContact(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.update", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as Record<string, unknown>;
  const allowed = new Set(["first_name","last_name","preferred_name","phone_e164","phone_display","email","age_range","preferred_language","contact_status"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length === 0 || Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_UPDATE" } }, requestId, origin);
  }
  const values: Record<string, string | null> = {};
  const hasPrivateFields = Object.hasOwn(payload, "age_range") || Object.hasOwn(payload, "preferred_language");
  const hasContactDetails = Object.hasOwn(payload, "phone_e164") || Object.hasOwn(payload, "phone_display") || Object.hasOwn(payload, "email");
  let privateFieldAccess: Awaited<ReturnType<typeof authorizeRequestCapability>> | null = null;
  let detailFieldAccess: Awaited<ReturnType<typeof authorizeRequestCapability>> | null = null;
  if (hasPrivateFields) {
    privateFieldAccess = await authorizeRequestCapability(request, env, "contacts.private_fields.update", {
      type: "contact", recordId: contactId, teamId: resource.teamId,
    });
    if (privateFieldAccess.state !== "authorized") {
      return json(403, { ok: false, error: { code: "PRIVATE_CONTACT_FIELDS_FORBIDDEN" } }, requestId, origin);
    }
  }
  if (hasContactDetails) {
    detailFieldAccess = await authorizeRequestCapability(request, env, "contact.identity.update.scoped", {
      type: "contact", recordId: contactId, teamId: resource.teamId,
    });
    if (detailFieldAccess.state !== "authorized") {
      return json(403, { ok: false, error: { code: "CONTACT_IDENTITY_UPDATE_FORBIDDEN" } }, requestId, origin);
    }
  }

  const rawPhoneInput = Object.hasOwn(payload, "phone_e164")
    ? typeof payload.phone_e164 === "string" ? payload.phone_e164.trim() : payload.phone_e164 === null ? "" : "__invalid__"
    : undefined;
  const rawPhoneDisplayInput = Object.hasOwn(payload, "phone_display")
    ? typeof payload.phone_display === "string" ? payload.phone_display.trim() : payload.phone_display === null ? "" : "__invalid__"
    : undefined;
  const normalizedPhoneInput = rawPhoneInput === undefined
    ? undefined
    : rawPhoneInput ? normalizeContactPhoneNumber(rawPhoneInput) : null;
  const normalizedPhoneDisplay = rawPhoneDisplayInput === undefined
    ? undefined
    : rawPhoneDisplayInput ? normalizeContactPhoneNumber(rawPhoneDisplayInput) : null;
  if (
    (rawPhoneInput !== undefined && !!rawPhoneInput && !normalizedPhoneInput) ||
    (rawPhoneDisplayInput !== undefined && !!rawPhoneDisplayInput && !normalizedPhoneDisplay) ||
    (normalizedPhoneInput !== undefined && normalizedPhoneDisplay !== undefined &&
      normalizedPhoneInput !== normalizedPhoneDisplay) ||
    (rawPhoneDisplayInput !== undefined && rawPhoneDisplayInput.length > 40)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_PHONE" } }, requestId, origin);
  }
  const effectivePhone = normalizedPhoneInput !== undefined ? normalizedPhoneInput : normalizedPhoneDisplay ?? null;
  const effectivePhoneDisplay = rawPhoneDisplayInput !== undefined
    ? (rawPhoneDisplayInput || null)
    : effectivePhone;

  for (const [key, value] of Object.entries(payload)) {
    if (value !== null && typeof value !== "string") {
      return json(400, { ok: false, error: { code: "INVALID_CONTACT_UPDATE_VALUE" } }, requestId, origin);
    }
    const normalized = typeof value === "string" ? value.trim() : null;
    if (key === "phone_e164" || key === "phone_display") continue;
    if (key === "first_name" && (!normalized || normalized.length > 120)) {
      return json(400, { ok: false, error: { code: "INVALID_FIRST_NAME" } }, requestId, origin);
    }
    if (key === "last_name" && normalized !== null && normalized.length > 120) {
      return json(400, { ok: false, error: { code: "INVALID_LAST_NAME" } }, requestId, origin);
    }
    if (key === "preferred_name" && normalized !== null && normalized.length > 120) {
      return json(400, { ok: false, error: { code: "INVALID_PREFERRED_NAME" } }, requestId, origin);
    }
    if (key === "email" && normalized !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
      return json(400, { ok: false, error: { code: "INVALID_EMAIL" } }, requestId, origin);
    }
    if (key === "age_range" && normalized !== null && normalized.length > 50) {
      return json(400, { ok: false, error: { code: "INVALID_AGE_RANGE" } }, requestId, origin);
    }
    if (key === "preferred_language" && normalized !== null && normalized.length > 60) {
      return json(400, { ok: false, error: { code: "INVALID_LANGUAGE" } }, requestId, origin);
    }
    if (key === "contact_status" && normalized !== "active" && normalized !== "archived") {
      return json(400, { ok: false, error: { code: "INVALID_CONTACT_STATUS" } }, requestId, origin);
    }
    const column = key === "email" ? "email_normalized" : key;
    values[column] = key === "email" && normalized !== null ? normalized.toLowerCase() : normalized;
  }
  if (hasContactDetails && (rawPhoneInput !== undefined || rawPhoneDisplayInput !== undefined)) {
    values.phone_e164 = effectivePhone;
    values.phone_display = effectivePhoneDisplay;
  }
  const assignments = Object.keys(values).map((key) => `${key} = ?`);
  const now = new Date().toISOString();
  assignments.push("updated_at = ?");
  const predicate = contactScopePredicate(access.decision.scopeMode as ContactScopeMode, "contact", access.staff.userId, access.activeBranch.branchId, now);
  const additionalPredicates: string[] = [];
  const additionalValues: unknown[] = [];
  if (privateFieldAccess?.state === "authorized") {
    const privatePredicate = contactScopePredicate(
      privateFieldAccess.decision.scopeMode as ContactScopeMode, "contact",
      access.staff.userId, access.activeBranch.branchId, now,
    );
    additionalPredicates.push(privatePredicate.sql);
    additionalValues.push(...privatePredicate.values);
  }
  if (detailFieldAccess?.state === "authorized") {
    const detailPredicate = contactScopePredicate(
      detailFieldAccess.decision.scopeMode as ContactScopeMode, "contact",
      access.staff.userId, access.activeBranch.branchId, now,
    );
    additionalPredicates.push(detailPredicate.sql);
    additionalValues.push(...detailPredicate.values);
  }
  const result = await env.DB.prepare(`
    UPDATE contact SET ${assignments.join(", ")}
    WHERE id = ? AND branch_id = ? AND contact_status <> 'merged'
      AND (${predicate.sql})
      ${additionalPredicates.map((sql) => `AND (${sql})`).join(" ")}
  `).bind(
    ...Object.values(values), now, contactId, access.activeBranch.branchId,
    ...predicate.values, ...additionalValues,
  ).run();
  if (!result.success || (result.meta?.changes ?? 0) < 1) {
    return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND_OR_NOT_ACCESSIBLE" } }, requestId, origin);
  }
  return getContact(request, env, contactId, requestId, origin);
}


async function assignContact(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.assign", {
    type: "contact",
    recordId: contactId,
    teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!canManageOperationalAssignments(access.activeBranch.roles) ||
      (access.decision.scopeMode !== "branch" && access.decision.scopeMode !== "team")) {
    return json(403, {
      ok: false,
      error: { code: "CONTACT_ASSIGNMENT_MANAGEMENT_REQUIRED" },
    }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { assignee_profile_id?: unknown; team_id?: unknown; reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !["assignee_profile_id","team_id","reason"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_BODY" } }, requestId, origin);
  }
  const assigneeProfileId = typeof payload.assignee_profile_id === "string" ? payload.assignee_profile_id.trim() : "";
  const teamId = typeof payload.team_id === "string" ? payload.team_id.trim() : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!!assigneeProfileId === !!teamId || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_TARGET" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const scope = access.decision.scopeMode as ContactScopeMode;
  const contactPredicate = contactScopePredicate(
    scope, "c", access.staff.userId, access.activeBranch.branchId, now,
  );

  let assigneeUserId: string | null = null;
  let selectedTeamId: string | null = null;
  if (assigneeProfileId) {
    const teamTargetPredicate = scope === "team" ? `AND EXISTS (
      SELECT 1 FROM staff_team_membership tm
      WHERE tm.staff_profile_id = sp.id AND tm.team_id = ?
        AND tm.branch_id = ? AND tm.revoked_at IS NULL
        AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
    )` : "";
    const target = await env.DB.prepare(`
      SELECT sp.auth_user_id
      FROM staff_profile sp
      WHERE sp.id = ? AND sp.account_status = 'active'
        AND sp.deactivated_at IS NULL
        AND ${contactStaffTargetEligibilitySql("sp", "?")}
        ${teamTargetPredicate}
      LIMIT 1
    `).bind(
      assigneeProfileId, access.activeBranch.branchId, now, now,
      ...(scope === "team" ? [resource.teamId, access.activeBranch.branchId, now, now] : []),
    ).first<{ auth_user_id: string }>();
    if (!target) {
      return json(403, {
        ok: false,
        error: { code: scope === "team" ? "ASSIGNEE_OUTSIDE_TEAM" : "ASSIGNEE_NOT_ELIGIBLE_FOR_CONTACTS" },
      }, requestId, origin);
    }
    assigneeUserId = target.auth_user_id;
  } else {
    const targetTeam = await env.DB.prepare(`
      SELECT target_team.id
      FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ?
        AND target_team.is_active = 1
      LIMIT 1
    `).bind(teamId, access.activeBranch.branchId)
      .first<{ id: string }>();
    if (!targetTeam) {
      return json(409, { ok: false, error: { code: "TEAM_NOT_AVAILABLE" } }, requestId, origin);
    }
    // Enforce the actor's team boundary before checking target-team eligibility.
    // This keeps out-of-scope attempts consistently forbidden without leaking
    // whether another team currently has an eligible contact owner.
    if (scope === "team" && targetTeam.id !== resource.teamId) {
      return json(403, { ok: false, error: { code: "TEAM_OUTSIDE_SCOPE" } }, requestId, origin);
    }
    const eligibleTargetTeam = await env.DB.prepare(`
      SELECT target_team.id
      FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ?
        AND target_team.is_active = 1
        AND ${contactTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
      LIMIT 1
    `).bind(teamId, access.activeBranch.branchId, now, now, now, now)
      .first<{ id: string }>();
    if (!eligibleTargetTeam) {
      return json(409, { ok: false, error: { code: "TEAM_NO_ELIGIBLE_CONTACT_OWNER" } }, requestId, origin);
    }
    selectedTeamId = eligibleTargetTeam.id;
  }

  // Open operational work follows the contact's explicit responsibility. Reject a
  // handoff to a target who cannot read and update the work they would inherit.
  const activeFollowupWork = await env.DB.prepare(`
    SELECT COUNT(*) AS count
    FROM followup_task
    WHERE contact_id = ? AND branch_id = ? AND status IN ('open', 'in_progress')
  `).bind(contactId, access.activeBranch.branchId).first<{ count: number }>();
  if (Number(activeFollowupWork?.count ?? 0) > 0) {
    let canReceiveFollowupWork = false;
    if (assigneeUserId !== null) {
      const eligibleAssignee = await env.DB.prepare(`
        SELECT target_staff.id
        FROM staff_profile target_staff
        WHERE target_staff.auth_user_id = ?
          AND target_staff.account_status = 'active'
          AND target_staff.deactivated_at IS NULL
          AND ${followupStaffTargetEligibilitySql("target_staff", "?")}
        LIMIT 1
      `).bind(assigneeUserId, access.activeBranch.branchId, now, now, now, now)
        .first<{ id: string }>();
      canReceiveFollowupWork = !!eligibleAssignee;
    } else if (selectedTeamId !== null) {
      const eligibleTeam = await env.DB.prepare(`
        SELECT target_team.id
        FROM team target_team
        WHERE target_team.id = ? AND target_team.branch_id = ?
          AND target_team.is_active = 1
          AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
        LIMIT 1
      `).bind(selectedTeamId, access.activeBranch.branchId, now, now, now, now)
        .first<{ id: string }>();
      canReceiveFollowupWork = !!eligibleTeam;
    }
    if (!canReceiveFollowupWork) {
      return json(409, {
        ok: false,
        error: { code: "CONTACT_HANDOFF_TARGET_CANNOT_RECEIVE_OPEN_FOLLOWUP_WORK" },
      }, requestId, origin);
    }
  }

  const future = await env.DB.prepare(`
    SELECT id FROM contact_assignment
    WHERE contact_id = ? AND branch_id = ?
      AND starts_at > ?
      AND (ends_at IS NULL OR ends_at > ?)
    LIMIT 1
  `).bind(contactId, access.activeBranch.branchId, now, now).first<{ id: string }>();
  if (future) {
    return json(409, { ok: false, error: { code: "FUTURE_ASSIGNMENT_EXISTS" } }, requestId, origin);
  }

  const mustPreserveOpenFollowupAccess = Number(activeFollowupWork?.count ?? 0) > 0;
  const assignmentTargetPredicate = assigneeUserId !== null
    ? `EXISTS (
        SELECT 1 FROM staff_profile target
        WHERE target.auth_user_id = ?
          AND target.account_status = 'active'
          AND target.deactivated_at IS NULL
          AND ${contactStaffTargetEligibilitySql("target", "c.branch_id")}
          ${scope === "team" ? `AND EXISTS (
            SELECT 1 FROM staff_team_membership target_member
            WHERE target_member.staff_profile_id = target.id
              AND target_member.team_id = ?
              AND target_member.branch_id = c.branch_id
              AND target_member.revoked_at IS NULL
              AND target_member.starts_at <= ?
              AND (target_member.ends_at IS NULL OR target_member.ends_at > ?)
          )` : ""}
          ${mustPreserveOpenFollowupAccess
            ? `AND ${followupStaffTargetEligibilitySql("target", "c.branch_id")}`
            : ""}
      )`
    : `EXISTS (
        SELECT 1 FROM team target_team
        WHERE target_team.id = ? AND target_team.branch_id = c.branch_id
          AND target_team.is_active = 1
          AND ${contactTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
          ${scope === "team" ? "AND target_team.id = ?" : ""}
          ${mustPreserveOpenFollowupAccess
            ? `AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}`
            : ""}
      )`;
  const assignmentTargetValues = assigneeUserId !== null
    ? [
        ...(
          scope === "team"
            ? [assigneeUserId, now, now, resource.teamId, now, now]
            : [assigneeUserId, now, now]
        ),
        ...(mustPreserveOpenFollowupAccess ? [now, now, now, now] : []),
      ]
    : [
        ...(
          scope === "team"
            ? [selectedTeamId, now, now, now, now, resource.teamId]
            : [selectedTeamId, now, now, now, now]
        ),
        ...(mustPreserveOpenFollowupAccess ? [now, now, now, now] : []),
      ];

  const transitionAt = new Date(Date.now() + 1000).toISOString();
  const assignmentId = crypto.randomUUID();
  let batchSummary = { updateSuccess: false, updateChanges: -1, insertSuccess: false, insertChanges: -1 };
  try {
    const assignmentStatements: D1PreparedStatement[] = [
      env.DB.prepare(`
        UPDATE contact_assignment
        SET ends_at = ?, ended_by = ?, reason = ?
        WHERE contact_id = ? AND branch_id = ?
          AND starts_at <= ?
          AND (ends_at IS NULL OR ends_at > ?)
          AND EXISTS (
            SELECT 1 FROM contact c
            WHERE c.id = contact_assignment.contact_id
              AND c.branch_id = contact_assignment.branch_id
              AND c.contact_status = 'active'
              AND (${contactPredicate.sql})
              AND (${assignmentTargetPredicate})
              AND NOT EXISTS (
                SELECT 1 FROM contact_assignment future_assignment
                WHERE future_assignment.contact_id = c.id
                  AND future_assignment.branch_id = c.branch_id
                  AND future_assignment.starts_at > ?
                  AND (future_assignment.ends_at IS NULL OR future_assignment.ends_at > ?)
              )
          )
      `).bind(
        transitionAt, access.staff.userId, reason,
        contactId, access.activeBranch.branchId, now, transitionAt,
        ...contactPredicate.values, ...assignmentTargetValues, now, now,
      ),
      env.DB.prepare(`
        INSERT INTO contact_assignment
          (id, contact_id, branch_id, assignee_user_id, team_id, assigned_by, starts_at, reason, created_at)
        SELECT ?, c.id, c.branch_id, ?, ?, ?, ?, ?, ?
        FROM contact c
        WHERE c.id = ? AND c.branch_id = ? AND c.contact_status = 'active'
          AND (${contactPredicate.sql})
          AND (${assignmentTargetPredicate})
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment competing_assignment
            WHERE competing_assignment.contact_id = c.id
              AND competing_assignment.branch_id = c.branch_id
              AND (competing_assignment.ends_at IS NULL OR competing_assignment.ends_at > ?)
          )
      `).bind(
        assignmentId, assigneeUserId, selectedTeamId, access.staff.userId,
        transitionAt, reason, transitionAt, contactId, access.activeBranch.branchId,
        ...contactPredicate.values, ...assignmentTargetValues, transitionAt,
      ),
      // Record immutable reassignment events using the old task owner before
      // moving open work to the new contact owner/team.
      env.DB.prepare(`
        INSERT INTO followup_task_event
          (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
        SELECT lower(hex(randomblob(16))), ft.id, ?, 'reassigned', ft.status, ft.status,
               json_object(
                 'previous_assignee_user_id', ft.assignee_user_id,
                 'previous_team_id', ft.team_id,
                 'assignee_profile_id', ?,
                 'team_id', ?,
                 'reason', ?,
                 'source', 'contact_assignment_handoff'
               ), ?
        FROM followup_task ft
        WHERE ft.contact_id = ? AND ft.branch_id = ?
          AND ft.status IN ('open', 'in_progress')
          AND (ft.assignee_user_id IS NOT ? OR ft.team_id IS NOT ?)
          AND EXISTS (
            SELECT 1 FROM contact_assignment new_assignment
            WHERE new_assignment.id = ? AND new_assignment.contact_id = ft.contact_id
              AND new_assignment.branch_id = ft.branch_id
          )
      `).bind(
        access.staff.userId, assigneeProfileId || null, selectedTeamId, reason,
        transitionAt, contactId, access.activeBranch.branchId, assigneeUserId, selectedTeamId,
        assignmentId,
      ),
      env.DB.prepare(`
        UPDATE followup_task
        SET assignee_user_id = ?, team_id = ?, updated_at = ?
        WHERE contact_id = ? AND branch_id = ?
          AND status IN ('open', 'in_progress')
          AND (assignee_user_id IS NOT ? OR team_id IS NOT ?)
          AND EXISTS (
            SELECT 1 FROM contact_assignment new_assignment
            WHERE new_assignment.id = ? AND new_assignment.contact_id = followup_task.contact_id
              AND new_assignment.branch_id = followup_task.branch_id
          )
      `).bind(
        assigneeUserId, selectedTeamId, transitionAt, contactId,
        access.activeBranch.branchId, assigneeUserId, selectedTeamId, assignmentId,
      ),
    ];
    if (assigneeUserId !== null) {
      assignmentStatements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO staff_notification
          (id, branch_id, recipient_user_id, category, title, body,
           target_type, target_id, idempotency_key, created_at)
        SELECT lower(hex(randomblob(16))), ft.branch_id, ?, 'followup_assigned',
               'Follow-up task reassigned',
               'An open follow-up task has moved with the contact assignment.',
               'followup_task', ft.id, 'contact-assignment:' || ? || ':task:' || ft.id, ?
        FROM followup_task ft
        WHERE ft.contact_id = ? AND ft.branch_id = ?
          AND ft.status IN ('open', 'in_progress')
          AND ft.assignee_user_id = ? AND ft.updated_at = ?
          AND EXISTS (
            SELECT 1 FROM followup_task_event handoff_event
            WHERE handoff_event.task_id = ft.id
              AND handoff_event.actor_user_id = ?
              AND handoff_event.event_type = 'reassigned'
              AND handoff_event.created_at = ?
              AND json_extract(handoff_event.details, '$.source') = 'contact_assignment_handoff'
          )
          AND EXISTS (
            SELECT 1 FROM contact_assignment new_assignment
            WHERE new_assignment.id = ? AND new_assignment.contact_id = ft.contact_id
              AND new_assignment.branch_id = ft.branch_id
          )
      `).bind(
        assigneeUserId, assignmentId, transitionAt, contactId,
        access.activeBranch.branchId, assigneeUserId, transitionAt,
        access.staff.userId, transitionAt, assignmentId,
      ));
    } else if (selectedTeamId !== null && Number(activeFollowupWork?.count ?? 0) > 0) {
      assignmentStatements.push(contactHandoffTeamFollowupNotificationStatement(env, {
        contactId,
        branchId: access.activeBranch.branchId,
        teamId: selectedTeamId,
        assignmentId,
        actorUserId: access.staff.userId,
        timestamp: transitionAt,
      }));
    }
    const results = await env.DB.batch(assignmentStatements);
    batchSummary = {
      updateSuccess: results[0]?.success === true,
      updateChanges: results[0]?.meta?.changes ?? -1,
      insertSuccess: results[1]?.success === true,
      insertChanges: results[1]?.meta?.changes ?? -1,
    };
    if (results.some((result) => !result.success)) {
      throw new Error("CONTACT_ASSIGNMENT_SQL_FAILED");
    }
    // D1's meta.changes includes trigger side effects. A successful
    // assignment insert also writes its append-only audit row, so the
    // expected count is at least one, not exactly one.
    if (batchSummary.insertChanges < 1) {
      throw new Error("CONTACT_ASSIGNMENT_INSERT_NO_ROW");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const diagnostic = message.match(/CONTACT_ASSIGNMENT_[A-Z_]+|SQLITE_CONSTRAINT_[A-Z_]+|FOREIGN KEY constraint failed|UNIQUE constraint failed|CHECK constraint failed|D1_ERROR/)?.[0] ?? "D1_BATCH_ERROR";
    console.log("CONTACT_ASSIGNMENT_BATCH_FAILED", JSON.stringify({
      diagnostic,
      batchSummary,
      errorName: error instanceof Error ? error.name : typeof error,
    }));
    return json(409, { ok: false, error: { code: "CONTACT_ASSIGNMENT_CONFLICT" } }, requestId, origin);
  }
  const assignment = {
    assignment_id: assignmentId,
    assignee_profile_id: assigneeProfileId || null,
    team_id: selectedTeamId,
    starts_at: transitionAt,
  };
  return json(201, {
    ok: true,
    data: assignment,
    ...assignment,
  }, requestId, origin);
}

async function listContactAssignmentHistory(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const now = new Date().toISOString();
  const predicate = contactScopePredicate(
    access.decision.scopeMode as ContactScopeMode,
    "c",
    access.staff.userId,
    access.activeBranch.branchId,
    now,
    true,
  );
  const rows = await env.DB.prepare(`
    SELECT audit.id, audit.assignment_id, audit.action, audit.reason, audit.created_at,
           actor.full_name AS actor_name,
           COALESCE(deletion.assignee_type,
             CASE WHEN assignment.team_id IS NOT NULL THEN 'team' ELSE 'staff' END) AS assignee_type,
           COALESCE(deletion.assignee_name, assigned_staff.full_name) AS assignee_name,
           COALESCE(deletion.team_name, assigned_team.name) AS team_name,
           CASE WHEN assignment.id IS NOT NULL
                 AND assignment.starts_at <= ?
                 AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
                THEN 1 ELSE 0 END AS assignment_is_active
    FROM contact_assignment_audit audit
    LEFT JOIN contact_assignment assignment
      ON assignment.id = audit.assignment_id
      AND assignment.contact_id = audit.contact_id
      AND assignment.branch_id = audit.branch_id
    LEFT JOIN contact_assignment_deletion_audit deletion
      ON deletion.assignment_id = audit.assignment_id
      AND deletion.contact_id = audit.contact_id
      AND deletion.branch_id = audit.branch_id
    JOIN contact c ON c.id = audit.contact_id AND c.branch_id = audit.branch_id
    LEFT JOIN staff_profile actor ON actor.auth_user_id = audit.actor_user_id
    LEFT JOIN staff_profile assigned_staff
      ON assigned_staff.auth_user_id = COALESCE(assignment.assignee_user_id, deletion.assignee_user_id)
    LEFT JOIN team assigned_team
      ON assigned_team.id = COALESCE(assignment.team_id, deletion.team_id)
      AND assigned_team.branch_id = audit.branch_id
    WHERE audit.contact_id = ? AND audit.branch_id = ?
      AND c.contact_status <> 'merged'
      AND (assignment.id IS NOT NULL OR deletion.id IS NOT NULL)
      AND (${predicate.sql})
    UNION ALL
    SELECT deletion.id || ':deleted' AS id,
           deletion.assignment_id,
           'deleted' AS action,
           deletion.deletion_reason AS reason,
           deletion.deleted_at AS created_at,
           COALESCE(deletion.actor_name, actor.full_name) AS actor_name,
           deletion.assignee_type,
           deletion.assignee_name,
           deletion.team_name,
           0 AS assignment_is_active
    FROM contact_assignment_deletion_audit deletion
    JOIN contact c ON c.id = deletion.contact_id AND c.branch_id = deletion.branch_id
    LEFT JOIN staff_profile actor ON actor.auth_user_id = deletion.actor_user_id
    WHERE deletion.contact_id = ? AND deletion.branch_id = ?
      AND c.contact_status <> 'merged'
      AND (${predicate.sql})
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  `).bind(
    now, now,
    contactId, access.activeBranch.branchId, ...predicate.values,
    contactId, access.activeBranch.branchId, ...predicate.values,
  ).all<{
    id: string;
    assignment_id: string;
    action: "assigned" | "ended" | "ended_early" | "deleted";
    reason: string;
    created_at: string;
    actor_name: string | null;
    assignee_type: "staff" | "team";
    assignee_name: string | null;
    team_name: string | null;
    assignment_is_active: number;
  }>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}


async function deleteContactAssignment(
  request: Request,
  env: Env,
  contactId: string,
  assignmentId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.assign", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (!canManageOperationalAssignments(access.activeBranch.roles) ||
      (access.decision.scopeMode !== "branch" && access.decision.scopeMode !== "team")) {
    return json(403, { ok: false, error: { code: "CONTACT_ASSIGNMENT_MANAGEMENT_REQUIRED" } }, requestId, origin);
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { reason?: unknown };
  const reason = payload && typeof payload === "object" && !Array.isArray(payload) &&
    typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "reason") ||
      reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_DELETION_REASON" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const assignment = await env.DB.prepare(`
    SELECT ca.id, ca.contact_id, ca.branch_id, ca.assignee_user_id, ca.team_id,
           ca.assigned_by, ca.starts_at, ca.ends_at, ca.reason, ca.created_at,
           assignee.full_name AS assignee_name,
           assigned_team.name AS team_name,
           assigner.full_name AS assigned_by_name
    FROM contact_assignment ca
    LEFT JOIN staff_profile assignee ON assignee.auth_user_id = ca.assignee_user_id
    LEFT JOIN team assigned_team ON assigned_team.id = ca.team_id AND assigned_team.branch_id = ca.branch_id
    LEFT JOIN staff_profile assigner ON assigner.auth_user_id = ca.assigned_by
    WHERE ca.id = ? AND ca.contact_id = ? AND ca.branch_id = ?
      AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
    LIMIT 1
  `).bind(assignmentId, contactId, access.activeBranch.branchId, now, now)
    .first<{
      id: string; contact_id: string; branch_id: string; assignee_user_id: string | null;
      team_id: string | null; assigned_by: string; starts_at: string; ends_at: string | null;
      reason: string | null; created_at: string; assignee_name: string | null;
      team_name: string | null; assigned_by_name: string | null;
    }>();
  if (!assignment) {
    return json(409, { ok: false, error: { code: "ACTIVE_CONTACT_ASSIGNMENT_NOT_FOUND" } }, requestId, origin);
  }

  let assignmentScopeTeamId = assignment.team_id;
  if (!assignmentScopeTeamId && assignment.assignee_user_id) {
    const targetMembership = await env.DB.prepare(`
      SELECT tm.team_id
      FROM staff_team_membership tm
      JOIN staff_profile target ON target.id = tm.staff_profile_id
      JOIN team active_team ON active_team.id = tm.team_id
        AND active_team.branch_id = tm.branch_id AND active_team.is_active = 1
      WHERE target.auth_user_id = ? AND tm.branch_id = ?
        AND tm.revoked_at IS NULL AND tm.starts_at <= ?
        AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        AND (? IS NULL OR tm.team_id = ?)
      ORDER BY tm.starts_at DESC, tm.team_id
      LIMIT 1
    `).bind(
      assignment.assignee_user_id, access.activeBranch.branchId, now, now,
      access.decision.scopeMode === "team" ? resource.teamId ?? null : null,
      access.decision.scopeMode === "team" ? resource.teamId ?? null : null,
    )
      .first<{ team_id: string }>();
    assignmentScopeTeamId = targetMembership?.team_id ?? null;
  }
  if (access.decision.scopeMode === "team") {
    const withinTeam = assignment.team_id === resource.teamId ||
      (!!resource.teamId && assignmentScopeTeamId === resource.teamId);
    if (!withinTeam) {
      return json(403, { ok: false, error: { code: "CONTACT_ASSIGNMENT_OUTSIDE_TEAM_SCOPE" } }, requestId, origin);
    }
    assignmentScopeTeamId = resource.teamId ?? assignmentScopeTeamId;
  }
  const deletionId = crypto.randomUUID();
  const deletionEventAt = now;
  let batchSummary = {
    snapshotChanges: -1,
    taskAuditChanges: -1,
    taskUpdateChanges: -1,
    taskEventChanges: -1,
    assignmentDeleteChanges: -1,
  };
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO contact_assignment_deletion_audit (
          id, assignment_id, contact_id, branch_id, assignee_user_id, team_id,
          assignee_type, assignee_name, team_name, assigned_by_user_id,
          assigned_by_name, starts_at, ends_at, assignment_reason,
          assignment_created_at, assignment_scope_team_id, actor_user_id,
          actor_name, deletion_reason, deleted_at
        )
        SELECT ?, ca.id, ca.contact_id, ca.branch_id, ca.assignee_user_id, ca.team_id,
               CASE WHEN ca.team_id IS NOT NULL THEN 'team' ELSE 'staff' END,
               assignee.full_name, assigned_team.name, ca.assigned_by,
               assigner.full_name, ca.starts_at, ca.ends_at, ca.reason,
               ca.created_at, ?, ?, actor.full_name, ?, ?
        FROM contact_assignment ca
        JOIN staff_profile actor ON actor.auth_user_id = ?
        LEFT JOIN staff_profile assignee ON assignee.auth_user_id = ca.assignee_user_id
        LEFT JOIN team assigned_team ON assigned_team.id = ca.team_id
          AND assigned_team.branch_id = ca.branch_id
        LEFT JOIN staff_profile assigner ON assigner.auth_user_id = ca.assigned_by
        WHERE ca.id = ? AND ca.contact_id = ? AND ca.branch_id = ?
          AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment_deletion_audit existing
            WHERE existing.assignment_id = ca.id
          )
      `).bind(
        deletionId, assignmentScopeTeamId, access.staff.userId, reason, deletionEventAt,
        access.staff.userId, assignmentId, contactId, access.activeBranch.branchId, now, now,
      ),
      env.DB.prepare(`
        INSERT INTO followup_task_assignment_removal_audit (
          id, task_id, assignment_id, contact_id, branch_id,
          previous_assignee_user_id, previous_team_id, unassigned_from_team_id,
          previous_status, actor_user_id, reason, created_at
        )
        SELECT 'task-assignment-removed-' || lower(hex(randomblob(16))),
               task.id, deletion.assignment_id, task.contact_id, task.branch_id,
               task.assignee_user_id, task.team_id,
               COALESCE(
                 task.team_id,
                 (SELECT member.team_id
                  FROM staff_profile task_owner
                  JOIN staff_team_membership member ON member.staff_profile_id = task_owner.id
                  JOIN team active_team ON active_team.id = member.team_id
                    AND active_team.branch_id = member.branch_id AND active_team.is_active = 1
                  WHERE task_owner.auth_user_id = task.assignee_user_id
                    AND member.branch_id = task.branch_id AND member.revoked_at IS NULL
                    AND member.starts_at <= ? AND (member.ends_at IS NULL OR member.ends_at > ?)
                  ORDER BY member.starts_at DESC, member.team_id LIMIT 1),
                 deletion.assignment_scope_team_id
               ),
               task.status, deletion.actor_user_id, deletion.deletion_reason, deletion.deleted_at
        FROM followup_task task
        JOIN contact_assignment_deletion_audit deletion
          ON deletion.assignment_id = ? AND deletion.contact_id = task.contact_id
          AND deletion.branch_id = task.branch_id
        WHERE task.contact_id = ? AND task.branch_id = ?
          AND task.status IN ('open','in_progress','completed','cancelled')
          AND (task.assignee_user_id IS NOT NULL OR task.team_id IS NOT NULL)
      `).bind(now, now, assignmentId, contactId, access.activeBranch.branchId),
      env.DB.prepare(`
        UPDATE followup_task
        SET assignee_user_id = NULL, team_id = NULL, updated_at = ?
        WHERE contact_id = ? AND branch_id = ?
          AND status IN ('open','in_progress','completed','cancelled')
          AND (assignee_user_id IS NOT NULL OR team_id IS NOT NULL)
          AND EXISTS (
            SELECT 1 FROM followup_task_assignment_removal_audit removal
            WHERE removal.task_id = followup_task.id
              AND removal.assignment_id = ? AND removal.actor_user_id = ?
              AND removal.created_at = ?
          )
      `).bind(now, contactId, access.activeBranch.branchId, assignmentId, access.staff.userId, deletionEventAt),
      env.DB.prepare(`
        INSERT INTO followup_task_event (
          id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at
        )
        SELECT 'task-assignment-removal-event-' || lower(hex(randomblob(16))),
               removal.task_id, removal.actor_user_id, 'reassigned',
               removal.previous_status, removal.previous_status,
               json_object(
                 'assignment_removed', 1,
                 'assignment_id', removal.assignment_id,
                 'previous_assignee_user_id', removal.previous_assignee_user_id,
                 'previous_team_id', removal.previous_team_id,
                 'next_assignee_user_id', NULL,
                 'next_team_id', NULL,
                 'reason', removal.reason
               ),
               removal.created_at
        FROM followup_task_assignment_removal_audit removal
        WHERE removal.assignment_id = ? AND removal.actor_user_id = ?
          AND removal.created_at = ?
      `).bind(assignmentId, access.staff.userId, deletionEventAt),
      env.DB.prepare(`
        DELETE FROM contact_assignment
        WHERE id = ? AND contact_id = ? AND branch_id = ?
          AND EXISTS (
            SELECT 1 FROM contact_assignment_deletion_audit deletion
            WHERE deletion.assignment_id = contact_assignment.id
              AND deletion.actor_user_id = ? AND deletion.deleted_at = ?
          )
      `).bind(assignmentId, contactId, access.activeBranch.branchId, access.staff.userId, deletionEventAt),
    ]);
    batchSummary = {
      snapshotChanges: results[0]?.meta?.changes ?? -1,
      taskAuditChanges: results[1]?.meta?.changes ?? -1,
      taskUpdateChanges: results[2]?.meta?.changes ?? -1,
      taskEventChanges: results[3]?.meta?.changes ?? -1,
      assignmentDeleteChanges: results[4]?.meta?.changes ?? -1,
    };
    if (results.some((result) => !result.success) ||
        batchSummary.snapshotChanges !== 1 ||
        batchSummary.taskAuditChanges > batchSummary.taskUpdateChanges ||
        batchSummary.taskAuditChanges !== batchSummary.taskEventChanges ||
        batchSummary.assignmentDeleteChanges !== 1) {
      throw new Error("CONTACT_ASSIGNMENT_DELETE_BATCH_INCOMPLETE");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const diagnostic = message.match(/CONTACT_ASSIGNMENT_[A-Z_]+|FOLLOWUP_TASK_[A-Z_]+|SQLITE_CONSTRAINT_[A-Z_]+|FOREIGN KEY constraint failed|UNIQUE constraint failed|CHECK constraint failed|D1_ERROR|no such table|no such column/)?.[0] ?? "D1_BATCH_ERROR";
    console.log("CONTACT_ASSIGNMENT_DELETE_FAILED", JSON.stringify({
      diagnostic, batchSummary,
      errorName: error instanceof Error ? error.name : typeof error,
    }));
    return json(409, { ok: false, error: { code: "CONTACT_ASSIGNMENT_DELETE_CONFLICT" } }, requestId, origin);
  }

  // Only open/in-progress tasks are moved back into the actionable management
  // queue. Completed/cancelled task rows are also detached from the deleted
  // assignment, but they are historical records and must not inflate this count.
  let unassignedTaskCount: number | null = null;
  let affectedHistoricalTaskCount: number | null = null;
  try {
    const counts = await env.DB.prepare(
      "SELECT " +
      "COALESCE(SUM(CASE WHEN previous_status IN ('open','in_progress') THEN 1 ELSE 0 END), 0) AS unassigned_count, " +
      "COALESCE(SUM(CASE WHEN previous_status NOT IN ('open','in_progress') THEN 1 ELSE 0 END), 0) AS historical_count " +
      "FROM followup_task_assignment_removal_audit WHERE assignment_id = ? AND branch_id = ?",
    ).bind(assignmentId, access.activeBranch.branchId)
      .first<{ unassigned_count: number; historical_count: number }>();
    if (counts &&
        Number.isFinite(Number(counts.unassigned_count)) &&
        Number.isFinite(Number(counts.historical_count))) {
      unassignedTaskCount = Number(counts.unassigned_count);
      affectedHistoricalTaskCount = Number(counts.historical_count);
    }
  } catch {
    // The assignment deletion is already committed. Return null counts so the
    // UI can report that a refresh is required instead of inventing a breakdown.
  }
  return json(200, {
    ok: true,
    data: {
      deleted_assignment_id: assignmentId,
      unassigned_task_count: unassignedTaskCount,
      affected_historical_task_count: affectedHistoricalTaskCount,
    },
  }, requestId, origin);
}

async function isCurrentContactAssignee(
  env: Env, contactId: string, branchId: string, userId: string, profileId: string, now: string,
): Promise<boolean> {
  const row = await env.DB.prepare(`
    SELECT
      EXISTS (
        SELECT 1 FROM contact_assignment ca
        WHERE ca.contact_id = ? AND ca.branch_id = ? AND ca.assignee_user_id = ?
          AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
          AND ca.reason <> 'Auto-assigned to the capturing staff member'
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment_audit caa
            WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
              AND caa.reason = 'Auto-assigned to the capturing staff member'
          )
      ) AS direct_contact_assignment,
      EXISTS (
        SELECT 1 FROM contact_assignment ca
        JOIN staff_team_membership tm ON tm.team_id = ca.team_id AND tm.branch_id = ca.branch_id
        JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
        JOIN staff_role_assignment role_assignment
          ON role_assignment.staff_profile_id = tm.staff_profile_id
         AND role_assignment.branch_id = ca.branch_id
        JOIN role active_role
          ON active_role.id = role_assignment.role_id
         AND active_role.code = 'team_leader' AND active_role.is_active = 1
        WHERE ca.contact_id = ? AND ca.branch_id = ? AND ca.team_id IS NOT NULL
          AND tm.staff_profile_id = ? AND tm.membership_role = 'leader' AND tm.revoked_at IS NULL
          AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
          AND role_assignment.revoked_at IS NULL
          AND role_assignment.starts_at <= ? AND (role_assignment.ends_at IS NULL OR role_assignment.ends_at > ?)
          AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
          AND ca.reason <> 'Auto-assigned to the capturing staff member'
          AND NOT EXISTS (
            SELECT 1 FROM contact_assignment_audit caa
            WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
              AND caa.reason = 'Auto-assigned to the capturing staff member'
          )
      ) AS team_contact_assignment
  `).bind(
    contactId, branchId, userId, now, now,
    contactId, branchId, profileId, now, now, now, now, now, now,
  ).first<{ direct_contact_assignment: number; team_contact_assignment: number }>();
  return !!row && (
    Number(row.direct_contact_assignment) === 1 ||
    Number(row.team_contact_assignment) === 1
  );
}

async function listContactFollowUpReports(
  request: Request, env: Env, contactId: string, requestId: string, origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const now = new Date().toISOString();
  const predicate = contactScopePredicate(
    access.decision.scopeMode as ContactScopeMode, "c", access.staff.userId,
    access.activeBranch.branchId, now, true,
  );
  const rows = await env.DB.prepare(`
    SELECT r.id, r.contact_id, r.interaction_type, r.outcome_code, r.report_body,
           r.next_action, r.next_action_at,
           (SELECT linked_task.id FROM followup_task linked_task
            JOIN followup_task_event task_event
              ON task_event.task_id = linked_task.id AND task_event.event_type = 'created'
            WHERE linked_task.contact_id = r.contact_id
              AND linked_task.branch_id = r.branch_id
              AND json_extract(task_event.details, '$.source_report_id') = r.id
            LIMIT 1) AS followup_task_id,
           r.created_at, author.full_name AS author_name,
           CASE WHEN r.author_user_id = ? THEN 1 ELSE 0 END AS authored_by_me
    FROM contact_followup_report r
    JOIN contact c ON c.id = r.contact_id AND c.branch_id = r.branch_id
    JOIN staff_profile author ON author.auth_user_id = r.author_user_id
    WHERE r.contact_id = ? AND r.branch_id = ?
      AND c.contact_status <> 'merged'
      AND (${predicate.sql})
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 100
  `).bind(
    access.staff.userId, contactId, access.activeBranch.branchId, ...predicate.values,
  ).all();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}

async function createContactFollowUpReport(
  request: Request, env: Env, contactId: string, requestId: string, origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.interaction.create", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request, 8192);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as {
    interaction_type?: unknown; outcome_code?: unknown; report_body?: unknown;
    next_action?: unknown; next_action_at?: unknown;
  };
  const allowed = new Set(["interaction_type","outcome_code","report_body","next_action","next_action_at"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_REPORT_BODY" } }, requestId, origin);
  }
  const interactionType = typeof payload.interaction_type === "string" ? payload.interaction_type : "";
  const outcome = typeof payload.outcome_code === "string" ? payload.outcome_code : "";
  const reportBody = typeof payload.report_body === "string" ? payload.report_body.trim() : "";
  const nextAction = typeof payload.next_action === "string" ? payload.next_action.trim() || null : null;
  const nextActionAt = payload.next_action_at === undefined || payload.next_action_at === null || payload.next_action_at === ""
    ? null : parseIsoTimestamp(payload.next_action_at, "");
  if (
    !["call","visit","message","meeting","other"].includes(interactionType) ||
    !["connected","no_answer","follow_up_required","visit_completed","not_interested","other"].includes(outcome) ||
    reportBody.length < 20 || reportBody.length > 4000 ||
    (payload.next_action !== undefined && payload.next_action !== null && typeof payload.next_action !== "string") ||
    (nextAction !== null && nextAction.length > 500) ||
    (payload.next_action_at !== undefined && payload.next_action_at !== null && payload.next_action_at !== "" && !nextActionAt) ||
    ((nextAction === null) !== (nextActionAt === null)) ||
    ((outcome === "no_answer" || outcome === "follow_up_required") && nextAction === null)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_REPORT_DETAILS" } }, requestId, origin);
  }

  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9:_-]{8,240}$/.test(idempotencyKey)) {
    return json(400, { ok: false, error: { code: "IDEMPOTENCY_KEY_REQUIRED" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const assigned = await isCurrentContactAssignee(
    env, contactId, access.activeBranch.branchId, access.staff.userId, access.staff.profileId, now,
  );
  if (!assigned) {
    return json(403, { ok: false, error: { code: "CONTACT_NOT_CURRENTLY_ASSIGNED_TO_YOU" } }, requestId, origin);
  }

  const existing = await env.DB.prepare(
    "SELECT r.id, r.contact_id, r.author_user_id, r.interaction_type, r.outcome_code, " +
    "r.report_body, r.next_action, r.next_action_at, " +
    "(SELECT linked_task.id FROM followup_task linked_task " +
    " JOIN followup_task_event task_event ON task_event.task_id=linked_task.id AND task_event.event_type='created' " +
    " WHERE linked_task.contact_id=r.contact_id AND linked_task.branch_id=r.branch_id " +
    " AND json_extract(task_event.details, '$.source_report_id')=r.id LIMIT 1) AS followup_task_id, " +
    "r.created_at, author.full_name AS author_name " +
    "FROM contact_followup_report r JOIN staff_profile author ON author.auth_user_id=r.author_user_id " +
    "WHERE r.idempotency_key=? LIMIT 1"
  ).bind(idempotencyKey).first<{
    id: string; contact_id: string; author_user_id: string; interaction_type: string;
    outcome_code: string; report_body: string; next_action: string | null;
    next_action_at: string | null; created_at: string; author_name: string;
  }>();
  if (existing) {
    const sameRequest = existing.contact_id === contactId &&
      existing.author_user_id === access.staff.userId &&
      existing.interaction_type === interactionType &&
      existing.outcome_code === outcome &&
      existing.report_body === reportBody &&
      existing.next_action === nextAction &&
      existing.next_action_at === nextActionAt;
    if (!sameRequest) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return json(200, { ok: true, data: { ...existing, authored_by_me: 1 }, idempotent_replay: true }, requestId, origin);
  }

  const currentAssignment = await env.DB.prepare(
    "SELECT ca.id, ca.assignee_user_id, ca.team_id FROM contact_assignment ca " +
    "WHERE ca.contact_id=? AND ca.branch_id=? " +
    "AND ca.starts_at<=? AND (ca.ends_at IS NULL OR ca.ends_at>?) " +
    "AND ca.reason<>'Auto-assigned to the capturing staff member' " +
    "AND NOT EXISTS (SELECT 1 FROM contact_assignment_audit caa " +
    "  WHERE caa.assignment_id=ca.id AND caa.action='assigned' " +
    "  AND caa.reason='Auto-assigned to the capturing staff member') " +
    "AND (ca.assignee_user_id=? OR (ca.team_id=? AND EXISTS (" +
    "  SELECT 1 FROM staff_team_membership leader " +
    "  JOIN team active_team ON active_team.id=leader.team_id " +
    "    AND active_team.branch_id=leader.branch_id AND active_team.is_active=1 " +
    "  WHERE leader.staff_profile_id=? AND leader.team_id=ca.team_id " +
    "    AND leader.branch_id=ca.branch_id AND leader.membership_role='leader' " +
    "    AND leader.revoked_at IS NULL AND leader.starts_at<=? " +
    "    AND (leader.ends_at IS NULL OR leader.ends_at>?)" +
    "))) ORDER BY ca.starts_at DESC,ca.id DESC LIMIT 1"
  ).bind(
    contactId, access.activeBranch.branchId, now, now,
    access.staff.userId, resource.teamId ?? "", access.staff.profileId, now, now,
  ).first<{ id: string; assignee_user_id: string | null; team_id: string | null }>();
  if (!currentAssignment) {
    return json(403, { ok: false, error: { code: "CONTACT_NOT_CURRENTLY_ASSIGNED_TO_YOU" } }, requestId, origin);
  }

  const reportId = crypto.randomUUID();
  const followupTaskId = nextAction !== null && nextActionAt !== null ? crypto.randomUUID() : null;
  const followupTaskEventId = followupTaskId ? crypto.randomUUID() : null;
  const predicate = contactScopePredicate(
    access.decision.scopeMode as ContactScopeMode, "c", access.staff.userId,
    access.activeBranch.branchId, now, true,
  );

  // Resolve every recipient before writing. A recipient must have an active
  // contacts.read grant and pass the current record-level contact predicate.
  // Failure to resolve recipients aborts the submission instead of silently
  // saving a report without its required durable inbox notifications.
  let visibleRecipients: Array<{
    userId: string;
    profileId: string;
    scopeModes: ContactScopeMode[];
  }> = [];
  try {
    const candidates = await env.DB.prepare(`
      SELECT DISTINCT sp.auth_user_id, sp.id AS staff_profile_id, rc.scope_mode
      FROM staff_profile sp
      JOIN staff_role_assignment sra
        ON sra.staff_profile_id = sp.id AND sra.branch_id = ?
      JOIN role r ON r.id = sra.role_id AND r.is_active = 1
      JOIN role_capability rc ON rc.role_id = r.id
      JOIN capability c ON c.id = rc.capability_id AND c.code = 'contacts.read' AND c.is_active = 1
      JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
      WHERE sp.account_status = 'active' AND sp.deactivated_at IS NULL
        AND sra.revoked_at IS NULL AND sra.starts_at <= ?
        AND (sra.ends_at IS NULL OR sra.ends_at > ?)
    `).bind(access.activeBranch.branchId, now, now).all<{
      auth_user_id: string; staff_profile_id: string; scope_mode: string;
    }>();
    const byUser = new Map<string, { profileId: string; scopes: string[] }>();
    for (const candidate of candidates.results ?? []) {
      if (candidate.auth_user_id === access.staff.userId) continue;
      const existing = byUser.get(candidate.auth_user_id) ?? { profileId: candidate.staff_profile_id, scopes: [] };
      existing.scopes.push(candidate.scope_mode);
      byUser.set(candidate.auth_user_id, existing);
    }
    visibleRecipients = (await Promise.all([...byUser.entries()].map(async ([userId, candidate]) => {
      // A person can have more than one legitimate route to this record. Keep
      // every currently valid scope so a stale/revoked grant cannot suppress
      // another valid route during the notification write.
      const scopes = [...new Set(candidate.scopes)]
        .filter((scope): scope is ContactScopeMode =>
          scope === "branch" || scope === "team" || scope === "assigned");
      const visibleScopes: ContactScopeMode[] = [];
      for (const scope of scopes) {
        const recipientPredicate = contactScopePredicate(
          scope, "c", userId, access.activeBranch.branchId, now, true,
        );
        const visible = await env.DB.prepare(`
          SELECT 1 AS visible FROM contact c
          WHERE c.id = ? AND c.branch_id = ? AND c.contact_status <> 'merged'
            AND (${recipientPredicate.sql}) LIMIT 1
        `).bind(contactId, access.activeBranch.branchId, ...recipientPredicate.values)
          .first<{ visible: number }>();
        if (visible) visibleScopes.push(scope);
      }
      return visibleScopes.length
        ? { userId, profileId: candidate.profileId, scopeModes: visibleScopes }
        : null;
    }))).filter((recipient): recipient is {
      userId: string; profileId: string; scopeModes: ContactScopeMode[];
    } => recipient !== null);
  } catch {
    console.warn("contact_followup_report_recipient_resolution_failed", {
      request_id: requestId, branch_id: access.activeBranch.branchId,
    });
    return json(503, { ok: false, error: { code: "FOLLOWUP_REPORT_RECIPIENTS_UNAVAILABLE" } }, requestId, origin);
  }

  // The report and every durable recipient notification commit in one D1
  // batch. The schema-54 INSERT trigger independently rechecks assignment at
  // the actual write boundary, closing the authorization time-of-check gap.
  const taskStatements: D1PreparedStatement[] = followupTaskId && followupTaskEventId
    ? [
        env.DB.prepare(`
          INSERT INTO followup_task
            (id, list_id, contact_id, branch_id, assignee_user_id, team_id, priority,
             due_at, status, task_note, created_by, completed_at, created_at, updated_at)
          SELECT ?, NULL, c.id, c.branch_id, ?, ?, 2, ?, 'open', ?, ?, NULL, ?, ?
          FROM contact c
          JOIN contact_assignment ca
            ON ca.contact_id = c.id AND ca.branch_id = c.branch_id
          WHERE c.id = ? AND c.branch_id = ? AND c.contact_status = 'active'
            AND ca.id = ?
            AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?)
            AND ca.assignee_user_id IS ? AND ca.team_id IS ?
            AND COALESCE(ca.reason, '') <> 'Auto-assigned to the capturing staff member'
            AND NOT EXISTS (
              SELECT 1 FROM contact_assignment_audit caa
              WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
                AND caa.reason = 'Auto-assigned to the capturing staff member'
            )
            AND (
              ca.team_id IS NULL OR EXISTS (
                SELECT 1 FROM team target_team
                WHERE target_team.id = ca.team_id
                  AND target_team.branch_id = ca.branch_id
                  AND target_team.is_active = 1
                  AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
              )
            )
            AND (${predicate.sql})
        `).bind(
          followupTaskId, currentAssignment.assignee_user_id, currentAssignment.team_id,
          nextActionAt, nextAction, access.staff.userId, now, now,
          contactId, access.activeBranch.branchId, currentAssignment.id, now, now,
          currentAssignment.assignee_user_id, currentAssignment.team_id,
          // followupTeamTargetEligibilitySql contributes four temporal bind
          // parameters for active team leaders and their current role grants.
          now, now, now, now,
          ...predicate.values,
        ),
        env.DB.prepare(`
          INSERT INTO followup_task_event
            (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
          SELECT ?, task.id, ?, 'created', NULL, 'open', ?, ?
          FROM followup_task task
          WHERE task.id = ? AND task.contact_id = ? AND task.branch_id = ?
        `).bind(
          followupTaskEventId, access.staff.userId,
          JSON.stringify({
            source: 'contact_followup_report',
            source_report_id: reportId,
            contact_assignment_id: currentAssignment.id,
            priority: 2,
            due_at: nextActionAt,
          }),
          now, followupTaskId, contactId, access.activeBranch.branchId,
        ),
      ]
    : [];
  const insertStatement = env.DB.prepare(`
    INSERT INTO contact_followup_report
      (id, contact_id, branch_id, assignment_id, author_user_id, interaction_type, outcome_code,
       report_body, next_action, next_action_at, idempotency_key, created_at)
    SELECT ?, c.id, c.branch_id, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM contact c
    WHERE c.id = ? AND c.branch_id = ? AND c.contact_status <> 'merged'
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM followup_task generated_task
        WHERE generated_task.id = ? AND generated_task.contact_id = c.id
          AND generated_task.branch_id = c.branch_id
      ))
      AND (${predicate.sql})
  `).bind(
    reportId, currentAssignment.id, access.staff.userId, interactionType, outcome, reportBody,
    nextAction, nextActionAt, idempotencyKey, now, contactId, access.activeBranch.branchId,
    followupTaskId, followupTaskId,
    ...predicate.values,
  );
  const notificationStatements = visibleRecipients.map((recipient) => {
    const currentScopes = recipient.scopeModes.map((scopeMode) => ({
      scopeMode,
      predicate: contactScopePredicate(
        scopeMode,
        "c",
        recipient.userId,
        access.activeBranch.branchId,
        now,
        true,
      ),
    }));
    const currentScopeSql = currentScopes.map(({ scopeMode, predicate }) =>
      `(grant_row.scope_mode = ? AND (${predicate.sql}))`
    ).join(" OR ");
    const currentScopeValues = currentScopes.flatMap(({ scopeMode, predicate }) =>
      [scopeMode, ...predicate.values]
    );
    return env.DB.prepare(`
      INSERT OR IGNORE INTO staff_notification
        (id, branch_id, recipient_user_id, category, title, body,
         target_type, target_id, idempotency_key, created_at)
      SELECT ?, ?, ?, 'contact_report_submitted', 'New follow-up report',
             'A follow-up report is available in a contact you are permitted to access. Open PCG Missions to review it.',
             'contact', ?, ?, ?
      WHERE EXISTS (
        SELECT 1
        FROM staff_profile recipient
        JOIN staff_role_assignment role_assignment
          ON role_assignment.staff_profile_id = recipient.id
         AND role_assignment.branch_id = ?
        JOIN role active_role ON active_role.id = role_assignment.role_id AND active_role.is_active = 1
        JOIN role_capability grant_row ON grant_row.role_id = active_role.id
        JOIN capability read_capability
          ON read_capability.id = grant_row.capability_id
         AND read_capability.code = 'contacts.read'
         AND read_capability.is_active = 1
        JOIN contact c
          ON c.id = ? AND c.branch_id = ? AND c.contact_status <> 'merged'
        WHERE recipient.id = ? AND recipient.auth_user_id = ?
          AND recipient.account_status = 'active'
          AND recipient.deactivated_at IS NULL
          AND recipient.deleted_at IS NULL
          AND role_assignment.revoked_at IS NULL
          AND role_assignment.starts_at <= ?
          AND (role_assignment.ends_at IS NULL OR role_assignment.ends_at > ?)
          AND (${currentScopeSql})
      )
        AND EXISTS (
          SELECT 1 FROM contact_followup_report saved_report
          WHERE saved_report.id = ? AND saved_report.contact_id = ? AND saved_report.branch_id = ?
        )
    `).bind(
      crypto.randomUUID(),
      access.activeBranch.branchId,
      recipient.userId,
      contactId,
      `contact-followup-report:${reportId}:${recipient.userId}`,
      now,
      access.activeBranch.branchId,
      contactId,
      access.activeBranch.branchId,
      recipient.profileId,
      recipient.userId,
      now,
      now,
      ...currentScopeValues,
      reportId, contactId, access.activeBranch.branchId,
    );
  });
  const statements: D1PreparedStatement[] = [...taskStatements, insertStatement];
  // D1 batch transactions roll back on SQL errors. This guard deliberately
  // violates the task-event NOT NULL constraint only if a generated task
  // exists but its report did not commit, preventing an orphan task.
  if (followupTaskId) {
    statements.push(env.DB.prepare(`
      INSERT INTO followup_task_event
        (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
      SELECT ?, NULL, ?, 'created', NULL, 'open', '{}', ?
      WHERE ? IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM contact_followup_report WHERE id = ?)
    `).bind(
      crypto.randomUUID(), access.staff.userId, now, followupTaskId, reportId,
    ));
  }
  const reportStatementIndex = taskStatements.length;
  statements.push(...notificationStatements);
  if (followupTaskId && currentAssignment.team_id) {
    statements.push(followupTeamAssignmentNotificationStatement(env, {
      taskId: followupTaskId,
      branchId: access.activeBranch.branchId,
      teamId: currentAssignment.team_id,
      timestamp: now,
      idempotencyPrefix: `followup-report:${reportId}:task-team-assigned`,
      title: "New team follow-up task",
      body: "A next action from a contact report is ready for your team. Open Follow-up to review it.",
      sourceReportId: reportId,
    }));
  }
  let batchResults: Array<{ success: boolean; meta?: { changes?: number } }>;
  try {
    batchResults = await env.DB.batch(statements);
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : "";
    if (diagnostic.includes("CONTACT_FOLLOWUP_REPORT_NOT_AUTHORIZED")) {
      return json(403, { ok: false, error: { code: "CONTACT_NOT_CURRENTLY_ASSIGNED_TO_YOU" } }, requestId, origin);
    }
    console.warn("contact_followup_report_commit_failed", {
      request_id: requestId, branch_id: access.activeBranch.branchId,
      error_name: error instanceof Error ? error.name : typeof error,
      // D1 constraint identifiers are safe operational diagnostics; never log
      // bound values, report text, task notes, credentials or request bodies.
      error_message: diagnostic.slice(0, 240),
    });
    return json(409, { ok: false, error: { code: "CONTACT_FOLLOWUP_REPORT_COMMIT_FAILED" } }, requestId, origin);
  }
  if (batchResults.length !== statements.length ||
      batchResults.some((result) => !result.success) ||
      taskStatements.some((_, index) => (batchResults[index]?.meta?.changes ?? 0) !== 1) ||
      (batchResults[reportStatementIndex]?.meta?.changes ?? 0) !== 1) {
    return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND_OR_NOT_ACCESSIBLE" } }, requestId, origin);
  }

  const created = await env.DB.prepare(`
    SELECT r.id, r.contact_id, r.interaction_type, r.outcome_code, r.report_body,
           r.next_action, r.next_action_at,
           (SELECT linked_task.id FROM followup_task linked_task
            JOIN followup_task_event task_event
              ON task_event.task_id = linked_task.id AND task_event.event_type = 'created'
            WHERE linked_task.contact_id = r.contact_id
              AND linked_task.branch_id = r.branch_id
              AND json_extract(task_event.details, '$.source_report_id') = r.id
            LIMIT 1) AS followup_task_id,
           r.created_at, author.full_name AS author_name, 1 AS authored_by_me
    FROM contact_followup_report r
    JOIN staff_profile author ON author.auth_user_id = r.author_user_id
    WHERE r.id = ? AND r.contact_id = ? AND r.branch_id = ? LIMIT 1
  `).bind(reportId, contactId, access.activeBranch.branchId).first<Record<string, unknown>>();
  if (!created) return json(500, { ok: false, error: { code: "CONTACT_FOLLOWUP_REPORT_READBACK_FAILED" } }, requestId, origin);

  // Native browser/OS delivery is secondary to durable inbox rows. Only
  // opted-in subscriptions receive push; message contents remain generic.
  try {
    const subscriptions = await env.DB.prepare(`
      SELECT DISTINCT push.id, push.endpoint, push.p256dh, push.auth_secret
      FROM staff_notification notification
      JOIN staff_profile recipient ON recipient.auth_user_id = notification.recipient_user_id
      JOIN staff_push_subscription push ON push.staff_profile_id = recipient.id
      WHERE notification.branch_id = ?
        AND notification.category = 'contact_report_submitted'
        AND notification.target_type = 'contact'
        AND notification.target_id = ?
        AND substr(notification.idempotency_key, 1, length(?)) = ?
    `).bind(
      access.activeBranch.branchId,
      contactId,
      `contact-followup-report:${reportId}:`,
      `contact-followup-report:${reportId}:`,
    )
      .all<{ id: string; endpoint: string; p256dh: string; auth_secret: string }>();
    if ((subscriptions.results ?? []).length) {
        const vapid = await ensureWebPushVapidKeys(env.DB, env.BETTER_AUTH_SECRET);
        const pushPayload = {
          title: "New follow-up report",
          body: "A staff member submitted an update for a contact you are permitted to access. Open PCG Missions to review it.",
          url: "/?view=contacts&contact_id=" + encodeURIComponent(contactId),
          tag: "pcg-followup-report-" + reportId,
        };
        const deliveries = await Promise.allSettled((subscriptions.results ?? []).map(async (device) => ({
          id: device.id,
          status: await sendWebPushNotification(device, pushPayload, vapid),
        })));
        for (const delivery of deliveries) {
          if (delivery.status === "fulfilled" &&
              (delivery.value.status === 404 || delivery.value.status === 410)) {
            await env.DB.prepare("DELETE FROM staff_push_subscription WHERE id = ?")
              .bind(delivery.value.id).run().catch(() => undefined);
          }
        }
      }
  } catch {
    console.warn("contact_followup_report_web_push_failed", {
      request_id: requestId, branch_id: access.activeBranch.branchId, report_id: reportId,
    });
  }

  return json(201, { ok: true, data: created }, requestId, origin);
}

async function listContactInteractions(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const now = new Date().toISOString();
  const predicate = contactScopePredicate(
    access.decision.scopeMode as ContactScopeMode,
    "c",
    access.staff.userId,
    access.activeBranch.branchId,
    now,
    true,
  );
  const rows = await env.DB.prepare(`
    SELECT i.id, i.interaction_type, i.occurred_at, i.outcome_code,
           i.summary, i.next_action_at, i.created_at,
           actor.full_name AS actor_name
    FROM contact_interaction i
    JOIN contact c ON c.id = i.contact_id AND c.branch_id = i.branch_id
    JOIN staff_profile actor ON actor.auth_user_id = i.actor_user_id
    WHERE i.contact_id = ? AND i.branch_id = ?
      AND c.contact_status <> 'merged'
      AND (${predicate.sql})
    ORDER BY i.occurred_at DESC, i.id DESC
    LIMIT 100
  `).bind(
    contactId,
    access.activeBranch.branchId,
    ...predicate.values,
  ).all<{
    id: string;
    interaction_type: "call" | "visit" | "message" | "meeting" | "other";
    occurred_at: string;
    outcome_code: string | null;
    summary: string | null;
    next_action_at: string | null;
    created_at: string;
    actor_name: string;
  }>();

  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}


async function createContactInteraction(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.interaction.create", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(idempotencyKey)) {
    return json(400, { ok: false, error: { code: "IDEMPOTENCY_KEY_REQUIRED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as {
    interaction_type?: unknown; occurred_at?: unknown; outcome_code?: unknown;
    summary?: unknown; next_action_at?: unknown;
  };
  const allowed = new Set(["interaction_type","occurred_at","outcome_code","summary","next_action_at"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_INTERACTION_BODY" } }, requestId, origin);
  }
  const type = typeof payload.interaction_type === "string" ? payload.interaction_type : "";
  const occurredAt = payload.occurred_at === undefined ? new Date().toISOString() : parseIsoTimestamp(payload.occurred_at, "");
  const outcome = typeof payload.outcome_code === "string" ? payload.outcome_code.trim() || null : null;
  const summary = typeof payload.summary === "string" ? payload.summary.trim() || null : null;
  const nextActionAt = payload.next_action_at === undefined || payload.next_action_at === null || payload.next_action_at === ""
    ? null : parseIsoTimestamp(payload.next_action_at, "");
  if (
    !["call","visit","message","meeting","other"].includes(type) || !occurredAt ||
    (payload.outcome_code !== undefined && payload.outcome_code !== null && typeof payload.outcome_code !== "string") ||
    (outcome !== null && !/^[a-z][a-z0-9_]{1,59}$/.test(outcome)) ||
    (payload.summary !== undefined && payload.summary !== null && typeof payload.summary !== "string") ||
    (summary !== null && summary.length > 1000) ||
    (payload.next_action_at !== undefined && payload.next_action_at !== null && payload.next_action_at !== "" && !nextActionAt)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_INTERACTION_DETAILS" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const digestPayload = {
    branch_id: access.activeBranch.branchId,
    contact_id: contactId,
    actor_user_id: access.staff.userId,
    interaction_type: type,
    occurred_at: occurredAt,
    outcome_code: outcome,
    summary,
    next_action_at: nextActionAt,
  };
  const digestHex = await hmacSha256Hex(JSON.stringify(digestPayload), env.BETTER_AUTH_SECRET ?? "");
  const digestBytes = new Uint8Array(digestHex.match(/.{2}/g)!.map((pair) => parseInt(pair, 16)));
  const respondWithInteraction = async (id: string, status: 200 | 201, replay: boolean): Promise<Response> => {
    const created = await env.DB.prepare(`
      SELECT i.id, i.interaction_type, i.occurred_at, i.outcome_code,
             i.summary, i.next_action_at, i.created_at, actor.full_name AS actor_name
      FROM contact_interaction i
      JOIN staff_profile actor ON actor.auth_user_id = i.actor_user_id
      WHERE i.id = ? AND i.contact_id = ? AND i.branch_id = ? AND i.actor_user_id = ?
      LIMIT 1
    `).bind(id, contactId, access.activeBranch.branchId, access.staff.userId).first<{
      id: string; interaction_type: "call" | "visit" | "message" | "meeting" | "other";
      occurred_at: string; outcome_code: string | null; summary: string | null;
      next_action_at: string | null; created_at: string; actor_name: string;
    }>();
    if (!created) return json(500, { ok: false, error: { code: "CONTACT_INTERACTION_READBACK_FAILED" } }, requestId, origin);
    return json(status, { ok: true, data: created, idempotent_replay: replay }, requestId, origin);
  };
  const existing = await env.DB.prepare(
    "SELECT id, hex(request_digest) AS digest_hex FROM contact_interaction " +
    "WHERE branch_id = ? AND actor_user_id = ? AND client_request_id = ? LIMIT 1",
  ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey)
    .first<{ id: string; digest_hex: string }>();
  if (existing) {
    if (existing.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithInteraction(existing.id, 200, true);
  }
  const predicate = contactScopePredicate(
    access.decision.scopeMode as ContactScopeMode, "c", access.staff.userId, access.activeBranch.branchId, now, true,
  );
  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO contact_interaction
      (id, contact_id, branch_id, actor_user_id, interaction_type, occurred_at,
       outcome_code, summary, next_action_at, created_at, client_request_id, request_digest)
    SELECT ?, c.id, c.branch_id, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM contact c
    WHERE c.id = ? AND c.branch_id = ? AND c.contact_status <> 'merged'
      AND (${predicate.sql})
  `).bind(
    crypto.randomUUID(), access.staff.userId, type, occurredAt, outcome, summary,
    nextActionAt, now, idempotencyKey, digestBytes,
    contactId, access.activeBranch.branchId, ...predicate.values,
  ).run();
  if (!inserted.success) {
    return json(503, { ok: false, error: { code: "CONTACT_INTERACTION_SAVE_FAILED" } }, requestId, origin);
  }
  if ((inserted.meta?.changes ?? 0) === 1) {
    const created = await env.DB.prepare(
      "SELECT id FROM contact_interaction WHERE branch_id = ? AND actor_user_id = ? AND client_request_id = ? LIMIT 1",
    ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey).first<{ id: string }>();
    if (!created) return json(500, { ok: false, error: { code: "CONTACT_INTERACTION_READBACK_FAILED" } }, requestId, origin);
    return respondWithInteraction(created.id, 201, false);
  }
  const raced = await env.DB.prepare(
    "SELECT id, hex(request_digest) AS digest_hex FROM contact_interaction " +
    "WHERE branch_id = ? AND actor_user_id = ? AND client_request_id = ? LIMIT 1",
  ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey)
    .first<{ id: string; digest_hex: string }>();
  if (raced) {
    if (raced.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithInteraction(raced.id, 200, true);
  }
  return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND_OR_NOT_ACCESSIBLE" } }, requestId, origin);
}


async function listContactNotes(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.read", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  // Contact visibility does not automatically include note-history access.
  // Require the dedicated note-read grant so assigned task roles cannot browse
  // ordinary contact notes merely because they can view the contact projection.
  const noteAccess = await authorizeRequestCapability(request, env, "contact.note.read.scoped", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (noteAccess.state !== "authorized") return mapCapabilityFailure(noteAccess.state, requestId, origin);
  const now = new Date().toISOString();
  // The note-history grant is independently scoped. Never let a broader
  // contacts.read grant widen the contact predicate used for this sensitive read.
  const noteScope = noteAccess.decision.scopeMode as ContactScopeMode;
  const noteContactPredicate = contactScopePredicate(
    noteScope, "c", access.staff.userId, access.activeBranch.branchId, now,
  );
  const rows = await env.DB.prepare(`
    SELECT n.id, n.author_user_id, author.full_name AS author_name,
           n.body, n.visibility, n.team_id, n.created_at, n.updated_at
    FROM contact_note n
    JOIN contact c ON c.id = n.contact_id AND c.branch_id = n.branch_id
    JOIN staff_profile author ON author.auth_user_id = n.author_user_id
    WHERE n.contact_id = ? AND n.branch_id = ? AND (${noteContactPredicate.sql})
      AND (
        (n.visibility = 'author_only' AND n.author_user_id = ?)
        OR (n.visibility = 'branch_scope' AND ? = 'branch')
        OR (n.visibility = 'assigned_scope' AND EXISTS (
          SELECT 1 FROM contact_assignment ca
          WHERE ca.contact_id = n.contact_id AND ca.branch_id = n.branch_id
            AND ca.assignee_user_id = ? AND ca.starts_at <= ?
            AND (ca.ends_at IS NULL OR ca.ends_at > ?)
            AND ca.reason <> 'Auto-assigned to the capturing staff member'
            AND NOT EXISTS (
              SELECT 1 FROM contact_assignment_audit caa
              WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
                AND caa.reason = 'Auto-assigned to the capturing staff member'
            )
        ))
        OR (n.visibility = 'team_scope' AND EXISTS (
          SELECT 1 FROM staff_team_membership tm
          WHERE tm.team_id = n.team_id AND tm.branch_id = n.branch_id
            AND tm.staff_profile_id = ? AND tm.revoked_at IS NULL
            AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        ))
      )
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT 100
  `).bind(
    contactId, access.activeBranch.branchId,
    ...noteContactPredicate.values,
    access.staff.userId, noteScope,
    access.staff.userId, now, now,
    access.staff.profileId, now, now,
  ).all<{
    id: string; author_user_id: string; author_name: string; body: string;
    visibility: string; team_id: string | null; created_at: string; updated_at: string;
  }>();
  const notes = (rows.results ?? []).map(({ id, body, author_name, created_at, updated_at }) => ({
    id, body, author_name, created_at, updated_at,
  }));
  return json(200, { ok: true, data: notes }, requestId, origin);
}

async function createContactNote(
  request: Request,
  env: Env,
  contactId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const resource = await contactResourceContext(request, env, contactId);
  if (!resource.ok) return resource.response;
  const access = await authorizeRequestCapability(request, env, "contacts.note.create", {
    type: "contact", recordId: contactId, teamId: resource.teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(idempotencyKey)) {
    return json(400, { ok: false, error: { code: "IDEMPOTENCY_KEY_REQUIRED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { body?: unknown; visibility?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "body" && key !== "visibility")) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_NOTE_BODY" } }, requestId, origin);
  }
  const noteBody = typeof payload.body === "string" ? payload.body.trim() : "";
  const visibility = payload.visibility === undefined
    ? access.decision.scopeMode === "branch" ? "branch_scope"
      : access.decision.scopeMode === "team" ? "team_scope" : "assigned_scope"
    : payload.visibility;
  if (!noteBody || noteBody.length > 4000 ||
      !["author_only","assigned_scope","team_scope","branch_scope"].includes(String(visibility))) {
    return json(400, { ok: false, error: { code: "INVALID_CONTACT_NOTE_DETAILS" } }, requestId, origin);
  }
  const scope = access.decision.scopeMode ?? "";
  if (
    (visibility === "branch_scope" && scope !== "branch") ||
    (visibility === "team_scope" && (scope !== "team" || !resource.teamId)) ||
    (visibility === "assigned_scope" && scope !== "assigned") ||
    (visibility === "author_only" && !["branch","team","assigned"].includes(scope))
  ) {
    return json(403, { ok: false, error: { code: "NOTE_VISIBILITY_EXCEEDS_ACCESS_SCOPE" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const teamId = visibility === "team_scope" ? resource.teamId : null;
  const digestPayload = {
    branch_id: access.activeBranch.branchId,
    contact_id: contactId,
    author_user_id: access.staff.userId,
    body: noteBody,
    visibility,
    team_id: teamId,
  };
  const digestHex = await hmacSha256Hex(JSON.stringify(digestPayload), env.BETTER_AUTH_SECRET ?? "");
  const digestBytes = new Uint8Array(digestHex.match(/.{2}/g)!.map((pair) => parseInt(pair, 16)));
  const respondWithNote = async (id: string, status: 200 | 201, replay: boolean): Promise<Response> => {
    const created = await env.DB.prepare(`
      SELECT n.id, n.body, n.created_at, n.updated_at, author.full_name AS author_name
      FROM contact_note n
      JOIN staff_profile author ON author.auth_user_id = n.author_user_id
      WHERE n.id = ? AND n.contact_id = ? AND n.branch_id = ? AND n.author_user_id = ?
      LIMIT 1
    `).bind(id, contactId, access.activeBranch.branchId, access.staff.userId).first<{
      id: string; body: string; created_at: string; updated_at: string; author_name: string;
    }>();
    if (!created) return json(500, { ok: false, error: { code: "CONTACT_NOTE_READBACK_FAILED" } }, requestId, origin);
    return json(status, { ok: true, data: created, idempotent_replay: replay }, requestId, origin);
  };
  const existing = await env.DB.prepare(
    "SELECT id, hex(request_digest) AS digest_hex FROM contact_note " +
    "WHERE branch_id = ? AND author_user_id = ? AND client_request_id = ? LIMIT 1",
  ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey)
    .first<{ id: string; digest_hex: string }>();
  if (existing) {
    if (existing.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithNote(existing.id, 200, true);
  }
  const predicate = contactScopePredicate(
    scope as ContactScopeMode, "c", access.staff.userId, access.activeBranch.branchId, now, true,
  );
  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO contact_note
      (id, contact_id, branch_id, author_user_id, body, visibility, team_id,
       created_at, updated_at, client_request_id, request_digest)
    SELECT ?, c.id, c.branch_id, ?, ?, ?, ?, ?, ?, ?, ?
    FROM contact c
    WHERE c.id = ? AND c.branch_id = ? AND c.contact_status <> 'merged'
      AND (${predicate.sql})
  `).bind(
    crypto.randomUUID(), access.staff.userId, noteBody, visibility, teamId,
    now, now, idempotencyKey, digestBytes,
    contactId, access.activeBranch.branchId, ...predicate.values,
  ).run();
  if (!inserted.success) {
    return json(503, { ok: false, error: { code: "CONTACT_NOTE_SAVE_FAILED" } }, requestId, origin);
  }
  if ((inserted.meta?.changes ?? 0) === 1) {
    const created = await env.DB.prepare(
      "SELECT id FROM contact_note WHERE branch_id = ? AND author_user_id = ? AND client_request_id = ? LIMIT 1",
    ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey).first<{ id: string }>();
    if (!created) return json(500, { ok: false, error: { code: "CONTACT_NOTE_READBACK_FAILED" } }, requestId, origin);
    return respondWithNote(created.id, 201, false);
  }
  // A concurrent retry can lose the unique-key race. Return the committed note
  // only when its digest matches this exact request; otherwise reject the key.
  const raced = await env.DB.prepare(
    "SELECT id, hex(request_digest) AS digest_hex FROM contact_note " +
    "WHERE branch_id = ? AND author_user_id = ? AND client_request_id = ? LIMIT 1",
  ).bind(access.activeBranch.branchId, access.staff.userId, idempotencyKey)
    .first<{ id: string; digest_hex: string }>();
  if (raced) {
    if (raced.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithNote(raced.id, 200, true);
  }
  return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, requestId, origin);
}

type FollowupScopeMode = "branch" | "team" | "assigned";

function followupScopePredicate(
  mode: FollowupScopeMode | null,
  alias: string,
  staffProfileId: string,
  staffUserId: string,
  now: string,
): { sql: string; values: unknown[] } {
  if (mode === "branch") return { sql: "1 = 1", values: [] };
  if (mode === "assigned") return {
    // A task can be assigned without a contact owner. An automatic capture
    // assignment is not a grant, and an explicit contact handoff supersedes
    // the previous owner's task access.
    sql: `${alias}.assignee_user_id = ? AND NOT EXISTS (
      SELECT 1 FROM contact_assignment ca
      WHERE ca.contact_id = ${alias}.contact_id
        AND ca.branch_id = ${alias}.branch_id
        AND ca.assignee_user_id = ?
        AND ca.starts_at <= ?
        AND (ca.ends_at IS NULL OR ca.ends_at > ?)
        AND (
          ca.reason = 'Auto-assigned to the capturing staff member'
          OR EXISTS (
            SELECT 1 FROM contact_assignment_audit caa
            WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
              AND caa.reason = 'Auto-assigned to the capturing staff member'
          )
        )
    ) AND NOT EXISTS (
      SELECT 1 FROM contact_assignment ca
      WHERE ca.contact_id = ${alias}.contact_id
        AND ca.branch_id = ${alias}.branch_id
        AND ca.starts_at <= ?
        AND (ca.ends_at IS NULL OR ca.ends_at > ?)
        AND ca.reason <> 'Auto-assigned to the capturing staff member'
        AND NOT EXISTS (
          SELECT 1 FROM contact_assignment_audit caa
          WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
            AND caa.reason = 'Auto-assigned to the capturing staff member'
        )
        AND (
          (ca.assignee_user_id IS NOT NULL AND ca.assignee_user_id <> ?)
          OR (
            ca.team_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM staff_profile task_assignee
              JOIN staff_team_membership tm ON tm.staff_profile_id = task_assignee.id
              JOIN team active_team ON active_team.id = tm.team_id
                AND active_team.branch_id = tm.branch_id AND active_team.is_active = 1
              WHERE task_assignee.auth_user_id = ${alias}.assignee_user_id
                AND task_assignee.account_status = 'active'
                AND task_assignee.deactivated_at IS NULL
                AND tm.team_id = ca.team_id AND tm.branch_id = ${alias}.branch_id
                AND tm.revoked_at IS NULL
                AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
            )
          )
        )
    )`,
    values: [staffUserId, staffUserId, now, now, now, now, staffUserId, now, now],
  };
  if (mode === "team") return {
    sql: `EXISTS (
      SELECT 1
      FROM staff_team_membership leader
      WHERE leader.staff_profile_id = ?
        AND leader.branch_id = ${alias}.branch_id
        AND leader.membership_role = 'leader'
        AND leader.revoked_at IS NULL
        AND leader.starts_at <= ?
        AND (leader.ends_at IS NULL OR leader.ends_at > ?)
        AND (
          leader.team_id = ${alias}.team_id
          OR EXISTS (
            SELECT 1
            FROM staff_profile assigned_staff
            JOIN staff_team_membership member
              ON member.staff_profile_id = assigned_staff.id
            WHERE assigned_staff.auth_user_id = ${alias}.assignee_user_id
              AND assigned_staff.account_status = 'active'
              AND member.team_id = leader.team_id
              AND member.branch_id = ${alias}.branch_id
              AND member.revoked_at IS NULL
              AND member.starts_at <= ?
              AND (member.ends_at IS NULL OR member.ends_at > ?)
          )
          OR (
            ${alias}.assignee_user_id IS NULL AND ${alias}.team_id IS NULL
            AND ${alias}.status IN ('open','in_progress')
            AND NOT EXISTS (
              SELECT 1 FROM contact_assignment current_assignment
              WHERE current_assignment.contact_id = ${alias}.contact_id
                AND current_assignment.branch_id = ${alias}.branch_id
                AND current_assignment.starts_at <= ?
                AND (current_assignment.ends_at IS NULL OR current_assignment.ends_at > ?)
            )
            AND EXISTS (
              SELECT 1 FROM followup_task_assignment_removal_audit removal
              WHERE removal.task_id = ${alias}.id
                AND removal.branch_id = ${alias}.branch_id
                AND removal.previous_status IN ('open','in_progress')
                AND removal.unassigned_from_team_id = leader.team_id
                AND removal.id = (SELECT latest.id FROM followup_task_assignment_removal_audit latest
                  WHERE latest.task_id = ${alias}.id ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)
            )
          )
        )
    )`,
    values: [staffProfileId, now, now, now, now, now, now],
  };
  return { sql: "0 = 1", values: [] };
}

async function listFollowupTasks(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  const readScope = bestScope(context.activeBranch.capabilities
    .filter((grant) => grant.code === "followup.read")
    .map((grant) => grant.scopeMode));
  if (!readScope) return json(403, { ok: false, error: { code: "CAPABILITY_DENIED" } }, requestId, origin);
  const detailScope = bestScope(context.activeBranch.capabilities
    .filter((grant) => grant.code === "contacts.contact_details.read")
    .map((grant) => grant.scopeMode));
  const now = new Date().toISOString();
  const readPredicate = followupScopePredicate(readScope, "ft", context.staff.profileId, context.staff.userId, now);
  const detailPredicate = followupScopePredicate(detailScope, "ft", context.staff.profileId, context.staff.userId, now);
  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "open";
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  const rawOffset = url.searchParams.get("offset");
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!["open","in_progress","completed","cancelled","all"].includes(status) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000 ||
      [...url.searchParams.keys()].some((key) => !["status","limit","offset"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_QUERY" } }, requestId, origin);
  }
  const statusPredicate = status === "all" ? "1 = 1" : "ft.status = ?";
  const rows = await env.DB.prepare(`
    SELECT ft.id, ft.branch_id, ft.contact_id, c.first_name, c.last_name, c.preferred_name,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.phone_e164 ELSE NULL END AS phone_e164,
           CASE WHEN ? = 1 AND (${detailPredicate.sql}) THEN c.email_normalized ELSE NULL END AS email,
           ft.list_id, fl.title AS list_title, ft.assignee_user_id,
           assignee.full_name AS assignee_name, ft.team_id, t.name AS team_name,
           ft.priority, ft.due_at, ft.status, ft.task_note, ft.completed_at,
           ft.created_at, ft.updated_at
    FROM followup_task ft
    JOIN contact c ON c.id = ft.contact_id AND c.branch_id = ft.branch_id
    LEFT JOIN followup_list fl ON fl.id = ft.list_id AND fl.branch_id = ft.branch_id
    LEFT JOIN staff_profile assignee ON assignee.auth_user_id = ft.assignee_user_id
    LEFT JOIN team t ON t.id = ft.team_id AND t.branch_id = ft.branch_id
    WHERE ft.branch_id = ?
      AND ${statusPredicate}
      AND (${readPredicate.sql})
    ORDER BY CASE WHEN ft.due_at IS NULL THEN 1 ELSE 0 END, ft.due_at ASC, ft.created_at DESC
    LIMIT ? OFFSET ?
  `).bind(
    detailScope ? 1 : 0, ...detailPredicate.values,
    detailScope ? 1 : 0, ...detailPredicate.values,
    context.activeBranch.branchId,
    ...(status === "all" ? [] : [status]),
    ...readPredicate.values,
    limit, offset,
  ).all<Record<string, unknown>>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
}

function followupStaffTargetEligibilitySql(profileAlias: string, branchExpression: string): string {
  return `EXISTS (
    SELECT 1
    FROM staff_role_assignment target_assignment
    JOIN role target_role
      ON target_role.id = target_assignment.role_id
      AND target_role.is_active = 1
    JOIN role_capability target_read_grant
      ON target_read_grant.role_id = target_role.id
    JOIN capability target_read_capability
      ON target_read_capability.id = target_read_grant.capability_id
      AND target_read_capability.code = 'followup.read'
      AND target_read_capability.is_active = 1
    JOIN role_capability target_update_grant
      ON target_update_grant.role_id = target_role.id
      AND target_update_grant.scope_mode = target_read_grant.scope_mode
    JOIN capability target_update_capability
      ON target_update_capability.id = target_update_grant.capability_id
      AND target_update_capability.code = 'followup.update'
      AND target_update_capability.is_active = 1
    WHERE target_assignment.staff_profile_id = ${profileAlias}.id
      AND target_assignment.branch_id = ${branchExpression}
      AND target_assignment.revoked_at IS NULL
      AND target_assignment.starts_at <= ?
      AND (target_assignment.ends_at IS NULL OR target_assignment.ends_at > ?)
      AND (
        target_read_grant.scope_mode IN ('branch', 'assigned')
        OR (
          target_read_grant.scope_mode = 'team'
          AND target_role.code = 'team_leader'
          AND EXISTS (
            SELECT 1
            FROM staff_team_membership eligible_team_leader
            JOIN team eligible_team
              ON eligible_team.id = eligible_team_leader.team_id
              AND eligible_team.branch_id = eligible_team_leader.branch_id
              AND eligible_team.is_active = 1
            WHERE eligible_team_leader.staff_profile_id = ${profileAlias}.id
              AND eligible_team_leader.branch_id = target_assignment.branch_id
              AND eligible_team_leader.membership_role = 'leader'
              AND eligible_team_leader.revoked_at IS NULL
              AND eligible_team_leader.starts_at <= ?
              AND (eligible_team_leader.ends_at IS NULL OR eligible_team_leader.ends_at > ?)
          )
        )
      )
  )`;
}

function followupTeamTargetEligibilitySql(teamAlias: string, branchExpression: string): string {
  // Team-owned tasks must be readable and actionable by the people who receive
  // them. "Assigned" scope only grants access to individually assigned tasks,
  // so it is not a valid basis for choosing a team owner.
  return `EXISTS (
    SELECT 1
    FROM staff_team_membership target_team_leader_membership
    JOIN staff_profile target_team_leader
      ON target_team_leader.id = target_team_leader_membership.staff_profile_id
      AND target_team_leader.account_status = 'active'
      AND target_team_leader.deactivated_at IS NULL
    WHERE target_team_leader_membership.team_id = ${teamAlias}.id
      AND target_team_leader_membership.branch_id = ${branchExpression}
      AND target_team_leader_membership.membership_role = 'leader'
      AND target_team_leader_membership.revoked_at IS NULL
      AND target_team_leader_membership.starts_at <= ?
      AND (target_team_leader_membership.ends_at IS NULL OR target_team_leader_membership.ends_at > ?)
      AND EXISTS (
        SELECT 1
        FROM staff_role_assignment target_assignment
        JOIN role target_role
          ON target_role.id = target_assignment.role_id
          AND target_role.is_active = 1
        JOIN role_capability target_read_grant
          ON target_read_grant.role_id = target_role.id
        JOIN capability target_read_capability
          ON target_read_capability.id = target_read_grant.capability_id
          AND target_read_capability.code = 'followup.read'
          AND target_read_capability.is_active = 1
        JOIN role_capability target_update_grant
          ON target_update_grant.role_id = target_role.id
          AND target_update_grant.scope_mode = target_read_grant.scope_mode
        JOIN capability target_update_capability
          ON target_update_capability.id = target_update_grant.capability_id
          AND target_update_capability.code = 'followup.update'
          AND target_update_capability.is_active = 1
        WHERE target_assignment.staff_profile_id = target_team_leader.id
          AND target_assignment.branch_id = ${branchExpression}
          AND target_assignment.revoked_at IS NULL
          AND target_assignment.starts_at <= ?
          AND (target_assignment.ends_at IS NULL OR target_assignment.ends_at > ?)
          AND (
            target_read_grant.scope_mode = 'branch'
            OR (target_read_grant.scope_mode = 'team' AND target_role.code = 'team_leader')
          )
      )
  )`;
}

interface TeamFollowupNotificationInput {
  taskId: string;
  branchId: string;
  teamId: string;
  timestamp: string;
  idempotencyPrefix: string;
  title: string;
  body: string;
  /** When present, only notify after the originating report exists in the same D1 batch. */
  sourceReportId?: string;
}

/**
 * Notify each currently eligible team leader when an open task is assigned to
 * their team. Team members are deliberately excluded: only the leader role
 * with a matching followup.read + followup.update scope can act on team work.
 * The notification contains no contact name, notes, or other visitor data.
 */
function followupTeamAssignmentNotificationStatement(
  env: Env,
  input: TeamFollowupNotificationInput,
): D1PreparedStatement {
  return env.DB.prepare(`
    INSERT OR IGNORE INTO staff_notification
      (id, branch_id, recipient_user_id, category, title, body,
       target_type, target_id, idempotency_key, created_at)
    SELECT lower(hex(randomblob(16))), ft.branch_id, eligible_leader.auth_user_id,
           'followup_assigned', ?, ?, 'followup_task', ft.id,
           ? || ':' || eligible_leader.auth_user_id, ?
    FROM followup_task ft
    JOIN team assigned_team
      ON assigned_team.id = ft.team_id
      AND assigned_team.branch_id = ft.branch_id
      AND assigned_team.is_active = 1
    JOIN (
      SELECT DISTINCT leader.id, leader.auth_user_id, membership.team_id, membership.branch_id
      FROM staff_team_membership membership
      JOIN staff_profile leader
        ON leader.id = membership.staff_profile_id
        AND leader.account_status = 'active'
        AND leader.deactivated_at IS NULL
      WHERE membership.membership_role = 'leader'
        AND membership.revoked_at IS NULL
        AND membership.starts_at <= ?
        AND (membership.ends_at IS NULL OR membership.ends_at > ?)
        AND EXISTS (
          SELECT 1
          FROM staff_role_assignment role_assignment
          JOIN role active_role
            ON active_role.id = role_assignment.role_id
            AND active_role.is_active = 1
          JOIN role_capability read_grant
            ON read_grant.role_id = active_role.id
          JOIN capability read_capability
            ON read_capability.id = read_grant.capability_id
            AND read_capability.code = 'followup.read'
            AND read_capability.is_active = 1
          JOIN role_capability update_grant
            ON update_grant.role_id = active_role.id
            AND update_grant.scope_mode = read_grant.scope_mode
          JOIN capability update_capability
            ON update_capability.id = update_grant.capability_id
            AND update_capability.code = 'followup.update'
            AND update_capability.is_active = 1
          WHERE role_assignment.staff_profile_id = leader.id
            AND role_assignment.branch_id = membership.branch_id
            AND role_assignment.revoked_at IS NULL
            AND role_assignment.starts_at <= ?
            AND (role_assignment.ends_at IS NULL OR role_assignment.ends_at > ?)
            AND (
              read_grant.scope_mode = 'branch'
              OR (read_grant.scope_mode = 'team' AND active_role.code = 'team_leader')
            )
        )
    ) eligible_leader
      ON eligible_leader.team_id = ft.team_id
      AND eligible_leader.branch_id = ft.branch_id
    WHERE ft.id = ?
      AND ft.branch_id = ?
      AND ft.team_id = ?
      AND ft.assignee_user_id IS NULL
      AND ft.status IN ('open', 'in_progress')
      AND ft.updated_at = ?
      AND (
        ? IS NULL OR EXISTS (
          SELECT 1 FROM contact_followup_report source_report
          WHERE source_report.id = ? AND source_report.contact_id = ft.contact_id
            AND source_report.branch_id = ft.branch_id
        )
      )
  `).bind(
    input.title,
    input.body,
    input.idempotencyPrefix,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.taskId,
    input.branchId,
    input.teamId,
    input.timestamp,
    input.sourceReportId ?? null,
    input.sourceReportId ?? null,
  );
}

function contactHandoffTeamFollowupNotificationStatement(
  env: Env,
  input: {
    contactId: string;
    branchId: string;
    teamId: string;
    assignmentId: string;
    actorUserId: string;
    timestamp: string;
  },
): D1PreparedStatement {
  return env.DB.prepare(`
    INSERT OR IGNORE INTO staff_notification
      (id, branch_id, recipient_user_id, category, title, body,
       target_type, target_id, idempotency_key, created_at)
    SELECT lower(hex(randomblob(16))), ft.branch_id, eligible_leader.auth_user_id,
           'followup_assigned', 'Follow-up task assigned to your team',
           'An open follow-up task has moved to your team with the contact assignment.',
           'followup_task', ft.id,
           ? || ':' || ft.id || ':team:' || eligible_leader.auth_user_id, ?
    FROM followup_task ft
    JOIN (
      SELECT DISTINCT leader.id, leader.auth_user_id, membership.team_id, membership.branch_id
      FROM staff_team_membership membership
      JOIN staff_profile leader
        ON leader.id = membership.staff_profile_id
        AND leader.account_status = 'active'
        AND leader.deactivated_at IS NULL
      WHERE membership.membership_role = 'leader'
        AND membership.revoked_at IS NULL
        AND membership.starts_at <= ?
        AND (membership.ends_at IS NULL OR membership.ends_at > ?)
        AND EXISTS (
          SELECT 1
          FROM staff_role_assignment role_assignment
          JOIN role active_role
            ON active_role.id = role_assignment.role_id
            AND active_role.is_active = 1
          JOIN role_capability read_grant
            ON read_grant.role_id = active_role.id
          JOIN capability read_capability
            ON read_capability.id = read_grant.capability_id
            AND read_capability.code = 'followup.read'
            AND read_capability.is_active = 1
          JOIN role_capability update_grant
            ON update_grant.role_id = active_role.id
            AND update_grant.scope_mode = read_grant.scope_mode
          JOIN capability update_capability
            ON update_capability.id = update_grant.capability_id
            AND update_capability.code = 'followup.update'
            AND update_capability.is_active = 1
          WHERE role_assignment.staff_profile_id = leader.id
            AND role_assignment.branch_id = membership.branch_id
            AND role_assignment.revoked_at IS NULL
            AND role_assignment.starts_at <= ?
            AND (role_assignment.ends_at IS NULL OR role_assignment.ends_at > ?)
            AND (
              read_grant.scope_mode = 'branch'
              OR (read_grant.scope_mode = 'team' AND active_role.code = 'team_leader')
            )
        )
    ) eligible_leader
      ON eligible_leader.team_id = ft.team_id
      AND eligible_leader.branch_id = ft.branch_id
    WHERE ft.contact_id = ?
      AND ft.branch_id = ?
      AND ft.team_id = ?
      AND ft.assignee_user_id IS NULL
      AND ft.status IN ('open', 'in_progress')
      AND ft.updated_at = ?
      AND EXISTS (
        SELECT 1
        FROM followup_task_event handoff_event
        WHERE handoff_event.task_id = ft.id
          AND handoff_event.actor_user_id = ?
          AND handoff_event.event_type = 'reassigned'
          AND handoff_event.created_at = ?
          AND json_extract(handoff_event.details, '$.source') = 'contact_assignment_handoff'
      )
      AND EXISTS (
        SELECT 1
        FROM contact_assignment new_assignment
        WHERE new_assignment.id = ?
          AND new_assignment.contact_id = ft.contact_id
          AND new_assignment.branch_id = ft.branch_id
      )
  `).bind(
    `contact-assignment:${input.assignmentId}:task`,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.timestamp,
    input.contactId,
    input.branchId,
    input.teamId,
    input.timestamp,
    input.actorUserId,
    input.timestamp,
    input.assignmentId,
  );
}

function contactStaffTargetEligibilitySql(profileAlias: string, branchExpression: string): string {
  return `EXISTS (
    SELECT 1
    FROM staff_role_assignment target_assignment
    JOIN role target_role
      ON target_role.id = target_assignment.role_id
      AND target_role.is_active = 1
    JOIN role_capability target_read_grant
      ON target_read_grant.role_id = target_role.id
    JOIN capability target_read_capability
      ON target_read_capability.id = target_read_grant.capability_id
      AND target_read_capability.code = 'contacts.read'
      AND target_read_capability.is_active = 1
    WHERE target_assignment.staff_profile_id = ${profileAlias}.id
      AND target_assignment.branch_id = ${branchExpression}
      AND target_assignment.revoked_at IS NULL
      AND target_assignment.starts_at <= ?
      AND (target_assignment.ends_at IS NULL OR target_assignment.ends_at > ?)
      AND target_read_grant.scope_mode IN ('branch', 'assigned')
  )`;
}

function contactTeamTargetEligibilitySql(teamAlias: string, branchExpression: string): string {
  return `EXISTS (
    SELECT 1
    FROM staff_team_membership target_contact_leader_membership
    JOIN staff_profile target_contact_leader
      ON target_contact_leader.id = target_contact_leader_membership.staff_profile_id
      AND target_contact_leader.account_status = 'active'
      AND target_contact_leader.deactivated_at IS NULL
    WHERE target_contact_leader_membership.team_id = ${teamAlias}.id
      AND target_contact_leader_membership.branch_id = ${branchExpression}
      AND target_contact_leader_membership.membership_role = 'leader'
      AND target_contact_leader_membership.revoked_at IS NULL
      AND target_contact_leader_membership.starts_at <= ?
      AND (target_contact_leader_membership.ends_at IS NULL OR target_contact_leader_membership.ends_at > ?)
      AND EXISTS (
        SELECT 1
        FROM staff_role_assignment target_contact_role_assignment
        JOIN role target_contact_role
          ON target_contact_role.id = target_contact_role_assignment.role_id
          AND target_contact_role.is_active = 1
        JOIN role_capability target_contact_read_grant
          ON target_contact_read_grant.role_id = target_contact_role.id
        JOIN capability target_contact_read_capability
          ON target_contact_read_capability.id = target_contact_read_grant.capability_id
          AND target_contact_read_capability.code = 'contacts.read'
          AND target_contact_read_capability.is_active = 1
        WHERE target_contact_role_assignment.staff_profile_id = target_contact_leader.id
          AND target_contact_role_assignment.branch_id = ${branchExpression}
          AND target_contact_role_assignment.revoked_at IS NULL
          AND target_contact_role_assignment.starts_at <= ?
          AND (target_contact_role_assignment.ends_at IS NULL OR target_contact_role_assignment.ends_at > ?)
          AND (
            target_contact_read_grant.scope_mode IN ('branch', 'assigned')
            OR (
              target_contact_read_grant.scope_mode = 'team'
              AND target_contact_role.code = 'team_leader'
            )
          )
      )
  )`;
}

async function createFollowupTask(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  const createScope = bestScope(context.activeBranch.capabilities
    .filter((grant) => grant.code === "followup.task.create")
    .map((grant) => grant.scopeMode));
  const assignScope = bestScope(context.activeBranch.capabilities
    .filter((grant) => grant.code === "followup.assign")
    .map((grant) => grant.scopeMode));
  // Manual task creation is a queue-management privilege, not a consequence
  // of a broad or accidentally mis-scoped capability grant. Only these three
  // supervisory roles may create and allocate queue work in this branch.
  // Multi-role staff remain eligible when they hold one of these active roles.
  const canManageTaskQueue = canManageOperationalAssignments(context.activeBranch.roles);
  // The capability scopes must still agree: branch managers create/assign at
  // branch scope; Team Leaders create/assign only within their active team.
  const canManageAssignments = canManageTaskQueue && !!assignScope &&
    assignScope !== "assigned" && createScope === assignScope;
  if (!createScope || !canManageAssignments) {
    return json(403, { ok: false, error: { code: "FOLLOWUP_CREATE_NOT_AUTHORIZED" } }, requestId, origin);
  }

  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return json(400, { ok: false, error: { code: "IDEMPOTENCY_KEY_REQUIRED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as {
    contact_id?: unknown; assignee_user_id?: unknown; assignee_profile_id?: unknown; team_id?: unknown;
    list_id?: unknown; priority?: unknown; due_at?: unknown; task_note?: unknown;
  };
  const allowed = new Set(["contact_id","assignee_user_id","assignee_profile_id","team_id","list_id","priority","due_at","task_note"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_BODY" } }, requestId, origin);
  }
  const contactId = typeof payload.contact_id === "string" ? payload.contact_id.trim() : "";
  const assigneeAuthUserId = typeof payload.assignee_user_id === "string" ? payload.assignee_user_id.trim() : "";
  const requestedAssigneeProfileId = typeof payload.assignee_profile_id === "string" ? payload.assignee_profile_id.trim() : "";
  const requestedTeamId = typeof payload.team_id === "string" ? payload.team_id.trim() : "";
  const hasAssignmentTargets = Number(Boolean(assigneeAuthUserId)) +
    Number(Boolean(requestedAssigneeProfileId)) + Number(Boolean(requestedTeamId));
  const listId = typeof payload.list_id === "string" ? payload.list_id.trim() || null : null;
  const priority = payload.priority === undefined ? 3 : payload.priority;
  const dueAt = payload.due_at === undefined || payload.due_at === null || payload.due_at === ""
    ? null : parseIsoTimestamp(payload.due_at, "");
  const taskNote = typeof payload.task_note === "string" ? payload.task_note.trim() || null : null;
  if (
    !contactId || contactId.length > 128 ||
    hasAssignmentTargets !== 1 ||
    (payload.priority !== undefined && typeof payload.priority !== "number") ||
    !Number.isInteger(priority) || Number(priority) < 1 || Number(priority) > 5 ||
    (payload.list_id !== undefined && payload.list_id !== null && typeof payload.list_id !== "string") ||
    (payload.due_at !== undefined && payload.due_at !== null && payload.due_at !== "" && !dueAt) ||
    (payload.task_note !== undefined && payload.task_note !== null && typeof payload.task_note !== "string") ||
    (taskNote !== null && taskNote.length > 2000)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_DETAILS" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const contact = await env.DB.prepare(
    "SELECT id FROM contact WHERE id = ? AND branch_id = ? AND contact_status = 'active' LIMIT 1",
  ).bind(contactId, context.activeBranch.branchId).first<{ id: string }>();
  if (!contact) return json(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, requestId, origin);

  let teamIdForScope: string | null = null;
  if (createScope === "team" || assignScope === "team") {
    const team = await env.DB.prepare(`
      SELECT tm.team_id
      FROM staff_team_membership tm
      JOIN contact_assignment ca
        ON ca.team_id = tm.team_id AND ca.branch_id = tm.branch_id
      WHERE tm.staff_profile_id = ? AND tm.branch_id = ?
        AND tm.membership_role = 'leader' AND tm.revoked_at IS NULL
        AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        AND ca.contact_id = ? AND ca.starts_at <= ?
        AND (ca.ends_at IS NULL OR ca.ends_at > ?)
      LIMIT 1
    `).bind(
      context.staff.profileId, context.activeBranch.branchId,
      now, now, contactId, now, now,
    ).first<{ team_id: string }>();
    if (!team) return json(403, { ok: false, error: { code: "CONTACT_NOT_IN_LEADER_TEAM" } }, requestId, origin);
    teamIdForScope = team.team_id;
  }

  let assigneeUserId: string | null = null;
  let teamId: string | null = null;
  if (assigneeAuthUserId || requestedAssigneeProfileId) {
    const assigneeLookup = assigneeAuthUserId ? "sp.auth_user_id = ?" : "sp.id = ?";
    const assigneeLookupValue = assigneeAuthUserId || requestedAssigneeProfileId;
    const target = await env.DB.prepare(`
      SELECT sp.id AS profile_id, sp.auth_user_id
      FROM staff_profile sp
      WHERE ${assigneeLookup} AND sp.account_status = 'active'
        AND ${followupStaffTargetEligibilitySql("sp", "?")}
      LIMIT 1
    `).bind(assigneeLookupValue, context.activeBranch.branchId, now, now, now, now)
      .first<{ profile_id: string; auth_user_id: string }>();
    if (!target) {
      return json(403, { ok: false, error: { code: "FOLLOWUP_ASSIGNEE_NOT_ELIGIBLE" } }, requestId, origin);
    }
    assigneeUserId = target.auth_user_id;
    if (assignScope === "team") {
      const member = await env.DB.prepare(`
        SELECT 1 FROM staff_team_membership tm
        WHERE tm.team_id = ? AND tm.branch_id = ? AND tm.staff_profile_id = ?
          AND tm.revoked_at IS NULL AND tm.starts_at <= ?
          AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        LIMIT 1
      `).bind(teamIdForScope, context.activeBranch.branchId, target.profile_id, now, now).first();
      if (!member) return json(403, { ok: false, error: { code: "FOLLOWUP_ASSIGNEE_OUTSIDE_TEAM" } }, requestId, origin);
    }
  } else {
    const targetTeam = await env.DB.prepare(`
      SELECT target_team.id
      FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ?
        AND target_team.is_active = 1
        AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
      LIMIT 1
    `).bind(requestedTeamId, context.activeBranch.branchId, now, now, now, now)
      .first<{ id: string }>();
    if (!targetTeam) {
      return json(409, { ok: false, error: { code: "FOLLOWUP_TEAM_NO_ELIGIBLE_LEADER" } }, requestId, origin);
    }
    teamId = targetTeam.id;
    if (assignScope === "team" && teamId !== teamIdForScope) {
      return json(403, { ok: false, error: { code: "FOLLOWUP_TEAM_OUTSIDE_SCOPE" } }, requestId, origin);
    }
  }

  if (createScope === "team" && teamIdForScope === null) {
    return json(403, { ok: false, error: { code: "FOLLOWUP_TEAM_SCOPE_REQUIRED" } }, requestId, origin);
  }
  if (listId) {
    const list = await env.DB.prepare(
      "SELECT id, team_id FROM followup_list WHERE id = ? AND branch_id = ? AND status = 'active' LIMIT 1",
    ).bind(listId, context.activeBranch.branchId).first<{ id: string; team_id: string | null }>();
    if (!list || (assignScope === "team" && list.team_id !== null && list.team_id !== teamIdForScope)) {
      return json(400, { ok: false, error: { code: "FOLLOWUP_LIST_NOT_AVAILABLE" } }, requestId, origin);
    }
  }

  const digestPayload = {
    branch_id: context.activeBranch.branchId, contact_id: contactId,
    assignee_user_id: assigneeUserId, team_id: teamId, list_id: listId,
    priority, due_at: dueAt, task_note: taskNote,
  };
  const digestHex = await sha256Hex(JSON.stringify(digestPayload));
  const respondWithTask = async (id: string, status: 200 | 201, idempotentReplay: boolean): Promise<Response> => {
    const task = await env.DB.prepare(`
      SELECT id, branch_id, contact_id, assignee_user_id, team_id, priority,
             due_at, status, task_note, created_at, updated_at
      FROM followup_task
      WHERE id = ? AND branch_id = ?
      LIMIT 1
    `).bind(id, context.activeBranch!.branchId).first<{
      id: string; branch_id: string; contact_id: string; assignee_user_id: string | null;
      team_id: string | null; priority: number; due_at: string | null; status: "open" | "in_progress" | "completed" | "cancelled";
      task_note: string | null; created_at: string; updated_at: string;
    }>();
    if (!task) return json(500, { ok: false, error: { code: "FOLLOWUP_TASK_READBACK_FAILED" } }, requestId, origin);
    return json(status, { ok: true, data: task, idempotent_replay: idempotentReplay }, requestId, origin);
  };

  const existing = await env.DB.prepare(`
    SELECT id, hex(request_digest) AS digest_hex
    FROM followup_task
    WHERE branch_id = ? AND client_request_id = ? LIMIT 1
  `).bind(context.activeBranch.branchId, idempotencyKey).first<{ id: string; digest_hex: string }>();
  if (existing) {
    if (existing.digest_hex.toLowerCase() !== digestHex) {
      return json(409, { ok: false, error: { code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" } }, requestId, origin);
    }
    return respondWithTask(existing.id, 200, true);
  }

  const taskId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const digestBytes = new Uint8Array(digestHex.match(/.{2}/g)!.map((pair) => parseInt(pair, 16)));
  const contactPredicate = contactScopePredicate(
    createScope, "c", context.staff.userId, context.activeBranch.branchId, now,
  );
  const targetPredicate = assigneeUserId !== null
    ? `EXISTS (
        SELECT 1 FROM staff_profile target
        WHERE target.auth_user_id = ?
          AND target.account_status = 'active'
          AND target.deactivated_at IS NULL
          AND ${followupStaffTargetEligibilitySql("target", "c.branch_id")}
          ${assignScope === "team" ? `AND EXISTS (
            SELECT 1 FROM staff_team_membership target_member
            WHERE target_member.staff_profile_id = target.id
              AND target_member.team_id = ?
              AND target_member.branch_id = c.branch_id
              AND target_member.revoked_at IS NULL
              AND target_member.starts_at <= ?
              AND (target_member.ends_at IS NULL OR target_member.ends_at > ?)
          )` : ""}
      )`
    : `EXISTS (
        SELECT 1 FROM team target_team
        WHERE target_team.id = ? AND target_team.branch_id = c.branch_id
          AND target_team.is_active = 1
          AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
          ${assignScope === "team" ? "AND target_team.id = ?" : ""}
      )`;
  const targetValues = assigneeUserId !== null
    ? assignScope === "team"
      ? [assigneeUserId, now, now, now, now, teamIdForScope, now, now]
      : [assigneeUserId, now, now, now, now]
    : assignScope === "team"
      ? [teamId, now, now, now, now, teamIdForScope]
      : [teamId, now, now, now, now];
  const listScopeTeamId = teamId ?? teamIdForScope;
  const listPredicate = listId === null
    ? "1 = 1"
    : `EXISTS (
        SELECT 1 FROM followup_list target_list
        WHERE target_list.id = ? AND target_list.branch_id = c.branch_id
          AND target_list.status = 'active'
          AND (target_list.team_id IS NULL OR target_list.team_id = ?)
      )`;
  const listValues = listId === null ? [] : [listId, listScopeTeamId];
  const actorCapabilityPredicate = (code: string) => `EXISTS (
    SELECT 1
    FROM staff_profile actor
    JOIN staff_role_assignment actor_assignment ON actor_assignment.staff_profile_id = actor.id
    JOIN role actor_role ON actor_role.id = actor_assignment.role_id AND actor_role.is_active = 1
    JOIN role_capability actor_grant ON actor_grant.role_id = actor_role.id
    JOIN capability actor_capability ON actor_capability.id = actor_grant.capability_id
      AND actor_capability.is_active = 1 AND actor_capability.code = '${code}'
    WHERE actor.auth_user_id = ?
      AND actor.account_status = 'active'
      AND actor_assignment.branch_id = c.branch_id
      AND actor_assignment.revoked_at IS NULL
      AND actor_assignment.starts_at <= ?
      AND (actor_assignment.ends_at IS NULL OR actor_assignment.ends_at > ?)
      AND actor_grant.scope_mode = '${createScope}'
  )`;
  const assignmentCapabilityPredicate = actorCapabilityPredicate("followup.assign");
  const assignmentCapabilityValues = [context.staff.userId, now, now];
  try {
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(`
        INSERT INTO followup_task
          (id, list_id, contact_id, branch_id, assignee_user_id, team_id, priority,
           due_at, status, task_note, created_by, completed_at, created_at, updated_at,
           client_request_id, digest_key_version, request_digest)
        SELECT ?, ?, c.id, c.branch_id, ?, ?, ?, ?, 'open', ?, ?, NULL, ?, ?, ?, 1, ?
        FROM contact c
        WHERE c.id = ? AND c.branch_id = ? AND c.contact_status = 'active'
          AND (${contactPredicate.sql})
          AND (${targetPredicate})
          AND (${listPredicate})
          AND (${actorCapabilityPredicate("followup.task.create")})
          AND (${assignmentCapabilityPredicate})
      `).bind(
        taskId, listId, assigneeUserId, teamId, priority, dueAt, taskNote,
        context.staff.userId, now, now, idempotencyKey, digestBytes,
        contactId, context.activeBranch.branchId, ...contactPredicate.values,
        ...targetValues, ...listValues,
        context.staff.userId, now, now,
        ...assignmentCapabilityValues,
      ),
      env.DB.prepare(`
        INSERT INTO followup_task_event
          (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
        VALUES (?, ?, ?, 'created', NULL, 'open', ?, ?)
      `).bind(
        eventId, taskId, context.staff.userId,
        JSON.stringify({ priority, due_at: dueAt, list_id: listId, team_id: teamId }),
        now,
      ),
    ];
    let teamNotificationStatementIndex: number | null = null;
    if (assigneeUserId !== null) {
      statements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO staff_notification
          (id, branch_id, recipient_user_id, category, title, body, target_type, target_id, idempotency_key, created_at)
        SELECT ?, ?, ?, 'followup_assigned', 'New follow-up task',
               'A follow-up task has been assigned to you.', 'followup_task', ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM followup_task WHERE id = ? AND branch_id = ?)
      `).bind(
        crypto.randomUUID(), context.activeBranch.branchId, assigneeUserId,
        taskId, `followup-task:${taskId}:assigned:${assigneeUserId}`, now,
        taskId, context.activeBranch.branchId,
      ));
    } else if (teamId !== null) {
      teamNotificationStatementIndex = statements.length;
      statements.push(followupTeamAssignmentNotificationStatement(env, {
        taskId,
        branchId: context.activeBranch.branchId,
        teamId,
        timestamp: now,
        idempotencyPrefix: `followup-task:${taskId}:team-assigned`,
        title: "New team follow-up task",
        body: "A follow-up task has been assigned to your team. Open Follow-up to review it.",
      }));
    }
    const results = await env.DB.batch(statements);
    if (results.some((result) => !result.success) ||
        results.slice(0, 2).some((result) => (result.meta?.changes ?? 0) !== 1) ||
        (assigneeUserId !== null && (results[2]?.meta?.changes ?? 0) !== 1) ||
        (teamNotificationStatementIndex !== null &&
          (results[teamNotificationStatementIndex]?.meta?.changes ?? 0) < 1)) {
      throw new Error("FOLLOWUP_TASK_CREATE_FAILED");
    }
  } catch {
    const raced = await env.DB.prepare(`
      SELECT id, hex(request_digest) AS digest_hex
      FROM followup_task WHERE branch_id = ? AND client_request_id = ? LIMIT 1
    `).bind(context.activeBranch.branchId, idempotencyKey).first<{ id: string; digest_hex: string }>();
    if (raced && raced.digest_hex.toLowerCase() === digestHex) {
      return respondWithTask(raced.id, 200, true);
    }
    return json(409, { ok: false, error: { code: "FOLLOWUP_TASK_CREATE_CONFLICT" } }, requestId, origin);
  }
  return respondWithTask(taskId, 201, false);
}

async function updateFollowupTask(
  request: Request,
  env: Env,
  taskId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  const now = new Date().toISOString();
  const task = await env.DB.prepare(`
    SELECT id, status, team_id, assignee_user_id, completed_at
    FROM followup_task
    WHERE id = ? AND branch_id = ?
    LIMIT 1
  `).bind(taskId, context.activeBranch.branchId).first<{
    id: string; status: string; team_id: string | null; assignee_user_id: string | null; completed_at: string | null;
  }>();
  if (!task) return json(404, { ok: false, error: { code: "FOLLOWUP_TASK_NOT_FOUND" } }, requestId, origin);

  let teamId = task.team_id ?? undefined;
  if (!teamId && task.assignee_user_id) {
    const membership = await env.DB.prepare(`
      SELECT tm.team_id
      FROM staff_team_membership tm
      JOIN staff_profile assignee ON assignee.auth_user_id = ?
      JOIN staff_team_membership member
        ON member.staff_profile_id = assignee.id AND member.team_id = tm.team_id
      WHERE tm.staff_profile_id = ? AND tm.branch_id = ?
        AND tm.membership_role = 'leader' AND tm.revoked_at IS NULL
        AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        AND member.revoked_at IS NULL
        AND member.starts_at <= ? AND (member.ends_at IS NULL OR member.ends_at > ?)
      LIMIT 1
    `).bind(
      task.assignee_user_id, context.staff.profileId, context.activeBranch.branchId,
      now, now, now, now,
    ).first<{ team_id: string }>();
    teamId = membership?.team_id;
  }

  const access = await authorizeRequestCapability(request, env, "followup.update", {
    type: "followup_task", recordId: taskId, teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { status?: unknown; priority?: unknown; due_at?: unknown; task_note?: unknown };
  const allowed = new Set(["status","priority","due_at","task_note"]);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length === 0 || Object.keys(payload).some((key) => !allowed.has(key))) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_UPDATE" } }, requestId, origin);
  }
  // Assigned execution roles can update the work state, not rewrite the queue
  // manager's priority, deadline or task instructions.
  const managesTaskQueue = access.decision.scopeMode === "branch" || access.decision.scopeMode === "team";
  if (!managesTaskQueue &&
      (payload.priority !== undefined || payload.due_at !== undefined || payload.task_note !== undefined)) {
    return json(403, {
      ok: false,
      error: { code: "FOLLOWUP_TASK_DETAILS_MANAGEMENT_REQUIRED" },
    }, requestId, origin);
  }
  // Lifecycle transitions belong to the person currently responsible for the work.
  // Branch-level administrators may manage assignments/details, but must not start
  // or complete a task assigned to someone else.
  if (payload.status !== undefined && payload.status !== task.status) {
    let isCurrentAssignee = task.assignee_user_id === context.staff.userId;
    if (!isCurrentAssignee && task.team_id) {
      const membership = await env.DB.prepare(`
        SELECT tm.id
        FROM staff_team_membership tm
        JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
        WHERE tm.team_id = ? AND tm.staff_profile_id = ? AND tm.branch_id = ?
          AND tm.revoked_at IS NULL
          AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        LIMIT 1
      `).bind(task.team_id, context.staff.profileId, context.activeBranch.branchId, now, now)
        .first<{ id: string }>();
      isCurrentAssignee = !!membership;
    }
    if (!isCurrentAssignee) {
      return json(403, { ok: false, error: { code: "FOLLOWUP_TASK_EXECUTION_NOT_ASSIGNED" } }, requestId, origin);
    }
  }

  const nextStatus = payload.status === undefined ? task.status : payload.status;
  const transitions: Record<string, string[]> = {
    open: ["in_progress","completed","cancelled"],
    in_progress: ["open","completed","cancelled"],
    completed: ["open"],
    cancelled: ["open"],
  };
  if (typeof nextStatus !== "string" ||
      (nextStatus !== task.status && !(transitions[task.status] ?? []).includes(nextStatus))) {
    return json(409, { ok: false, error: { code: "INVALID_FOLLOWUP_STATUS_TRANSITION" } }, requestId, origin);
  }
  const priority = payload.priority === undefined ? undefined : payload.priority;
  if (priority !== undefined && (typeof priority !== "number" || !Number.isInteger(priority) || priority < 1 || priority > 5)) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_PRIORITY" } }, requestId, origin);
  }
  const dueAt = payload.due_at === undefined ? undefined :
    payload.due_at === null || payload.due_at === "" ? null : parseIsoTimestamp(payload.due_at, "");
  if (payload.due_at !== undefined && payload.due_at !== null && payload.due_at !== "" && !dueAt) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_DUE_DATE" } }, requestId, origin);
  }
  const taskNote = payload.task_note === undefined ? undefined :
    payload.task_note === null ? null : typeof payload.task_note === "string" ? payload.task_note.trim() || null : "";
  if (taskNote === "" || (taskNote !== undefined && taskNote !== null && taskNote.length > 2000)) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_NOTE" } }, requestId, origin);
  }

  const assignments: string[] = ["status = ?", "completed_at = ?", "updated_at = ?"];
  const values: unknown[] = [
    nextStatus,
    nextStatus === "completed" ? (task.status === "completed" ? task.completed_at : now) : null,
    now,
  ];
  if (priority !== undefined) { assignments.push("priority = ?"); values.push(priority); }
  if (dueAt !== undefined) { assignments.push("due_at = ?"); values.push(dueAt); }
  if (taskNote !== undefined) { assignments.push("task_note = ?"); values.push(taskNote); }

  const predicate = followupScopePredicate(
    access.decision.scopeMode as FollowupScopeMode, "ft",
    access.staff.profileId, access.staff.userId, now,
  );
  const eventType = nextStatus !== task.status
    ? nextStatus === "completed" ? "completed"
      : nextStatus === "cancelled" ? "cancelled"
        : (task.status === "completed" || task.status === "cancelled") && nextStatus === "open"
          ? "reopened"
          : "status_changed"
    : taskNote !== undefined ? "note_added" : "details_updated";
  const eventId = crypto.randomUUID();
  const details = JSON.stringify({
    status_changed: nextStatus !== task.status,
    priority_changed: priority !== undefined,
    due_date_changed: dueAt !== undefined,
    note_changed: taskNote !== undefined,
  });
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE followup_task AS ft
        SET ${assignments.join(", ")}
        WHERE ft.id = ? AND ft.branch_id = ? AND ft.status = ?
          AND (${predicate.sql})
      `).bind(
        ...values, taskId, access.activeBranch.branchId, task.status, ...predicate.values,
      ),
      env.DB.prepare(`
        INSERT INTO followup_task_event
          (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
        SELECT ?, ft.id, ?, ?, ?, ?, ?, ?
        FROM followup_task ft
        WHERE ft.id = ? AND ft.branch_id = ? AND changes() = 1
      `).bind(
        eventId, access.staff.userId, eventType, task.status, nextStatus, details, now,
        taskId, access.activeBranch.branchId,
      ),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) < 1 ||
        (results[1]?.meta?.changes ?? 0) !== 1) {
      return json(409, { ok: false, error: { code: "FOLLOWUP_TASK_CHANGED" } }, requestId, origin);
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "FOLLOWUP_TASK_UPDATE_CONFLICT", requestId, errorType: error instanceof Error ? error.name : "unknown" }));
    return json(409, { ok: false, error: { code: "FOLLOWUP_TASK_UPDATE_CONFLICT" } }, requestId, origin);
  }
  const updatedTask = await env.DB.prepare(`
    SELECT id, branch_id, contact_id, assignee_user_id, team_id, priority,
           due_at, status, task_note, created_at, updated_at
    FROM followup_task
    WHERE id = ? AND branch_id = ?
    LIMIT 1
  `).bind(taskId, access.activeBranch.branchId).first<Record<string, unknown>>();
  if (!updatedTask) {
    return json(500, { ok: false, error: { code: "FOLLOWUP_TASK_READBACK_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: updatedTask }, requestId, origin);
}


async function reassignFollowupTask(
  request: Request,
  env: Env,
  taskId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  // Reject execution-only roles before reading task details. Capability/scope
  // authorization still follows for supervisory roles.
  if (!canManageOperationalAssignments(context.activeBranch.roles)) {
    return json(403, { ok: false, error: { code: "FOLLOWUP_ASSIGNMENT_MANAGEMENT_REQUIRED" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const task = await env.DB.prepare(`
    SELECT id, status, team_id, assignee_user_id
    FROM followup_task WHERE id = ? AND branch_id = ? LIMIT 1
  `).bind(taskId, context.activeBranch.branchId).first<{
    id: string; status: string; team_id: string | null; assignee_user_id: string | null;
  }>();
  if (!task) return json(404, { ok: false, error: { code: "FOLLOWUP_TASK_NOT_FOUND" } }, requestId, origin);
  if (task.status !== "open" && task.status !== "in_progress") {
    return json(409, { ok: false, error: { code: "FOLLOWUP_TASK_NOT_ACTIVE" } }, requestId, origin);
  }

  let teamId = task.team_id ?? undefined;
  if (!teamId && task.assignee_user_id) {
    const membership = await env.DB.prepare(`
      SELECT tm.team_id
      FROM staff_team_membership tm
      JOIN staff_profile assignee ON assignee.auth_user_id = ?
      JOIN staff_team_membership member
        ON member.staff_profile_id = assignee.id AND member.team_id = tm.team_id
      WHERE tm.staff_profile_id = ? AND tm.branch_id = ?
        AND tm.membership_role = 'leader' AND tm.revoked_at IS NULL
        AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        AND member.revoked_at IS NULL
        AND member.starts_at <= ? AND (member.ends_at IS NULL OR member.ends_at > ?)
      LIMIT 1
    `).bind(
      task.assignee_user_id, context.staff.profileId, context.activeBranch.branchId,
      now, now, now, now,
    ).first<{ team_id: string }>();
    teamId = membership?.team_id;
  }
  if (!teamId && !task.assignee_user_id) {
    const removalScope = await env.DB.prepare(`
      SELECT unassigned_from_team_id AS team_id
      FROM followup_task_assignment_removal_audit
      WHERE task_id = ? AND branch_id = ?
        AND previous_status IN ('open','in_progress')
        AND unassigned_from_team_id IS NOT NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `).bind(taskId, context.activeBranch.branchId).first<{ team_id: string }>();
    teamId = removalScope?.team_id;
  }

  const access = await authorizeRequestCapability(request, env, "followup.assign", {
    type: "followup_task", recordId: taskId, teamId,
  });
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.decision.scopeMode !== "branch" && access.decision.scopeMode !== "team") {
    return json(403, {
      ok: false,
      error: { code: "FOLLOWUP_ASSIGNMENT_MANAGEMENT_REQUIRED" },
    }, requestId, origin);
  }

  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { assignee_profile_id?: unknown; team_id?: unknown; reason?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !["assignee_profile_id","team_id","reason"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_ASSIGNMENT_BODY" } }, requestId, origin);
  }
  const assigneeProfileId = typeof payload.assignee_profile_id === "string" ? payload.assignee_profile_id.trim() : "";
  const requestedTeamId = typeof payload.team_id === "string" ? payload.team_id.trim() : "";
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!!assigneeProfileId === !!requestedTeamId || reason.length < 10 || reason.length > 500) {
    return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_ASSIGNMENT_TARGET" } }, requestId, origin);
  }

  let nextAssignee: string | null = null;
  let nextTeam: string | null = null;
  const assignScope = access.decision.scopeMode;
  if (assigneeProfileId) {
    const target = await env.DB.prepare(`
      SELECT sp.id AS profile_id, sp.auth_user_id
      FROM staff_profile sp
      WHERE sp.id = ? AND sp.account_status = 'active'
        AND sp.deactivated_at IS NULL
        AND ${followupStaffTargetEligibilitySql("sp", "?")}
      LIMIT 1
    `).bind(assigneeProfileId, context.activeBranch.branchId, now, now, now, now)
      .first<{ profile_id: string; auth_user_id: string }>();
    if (!target) {
      return json(403, { ok: false, error: { code: "FOLLOWUP_ASSIGNEE_NOT_ELIGIBLE" } }, requestId, origin);
    }
    if (assignScope === "team") {
      const member = await env.DB.prepare(`
        SELECT 1 FROM staff_team_membership tm
        WHERE tm.staff_profile_id = ? AND tm.team_id = ? AND tm.branch_id = ?
          AND tm.revoked_at IS NULL AND tm.starts_at <= ?
          AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        LIMIT 1
      `).bind(assigneeProfileId, teamId, context.activeBranch.branchId, now, now).first();
      if (!member) return json(403, { ok: false, error: { code: "FOLLOWUP_ASSIGNEE_OUTSIDE_TEAM" } }, requestId, origin);
    }
    nextAssignee = target.auth_user_id;
  } else {
    const targetTeam = await env.DB.prepare(`
      SELECT target_team.id
      FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ?
        AND target_team.is_active = 1
        AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
      LIMIT 1
    `).bind(requestedTeamId, context.activeBranch.branchId, now, now, now, now)
      .first<{ id: string }>();
    if (!targetTeam) {
      return json(409, { ok: false, error: { code: "FOLLOWUP_TEAM_NO_ELIGIBLE_LEADER" } }, requestId, origin);
    }
    if (assignScope === "team" && targetTeam.id !== teamId) {
      return json(403, { ok: false, error: { code: "FOLLOWUP_TEAM_OUTSIDE_SCOPE" } }, requestId, origin);
    }
    nextTeam = targetTeam.id;
  }

  if (nextAssignee === task.assignee_user_id && nextTeam === task.team_id) {
    return json(409, { ok: false, error: { code: "FOLLOWUP_ASSIGNMENT_UNCHANGED" } }, requestId, origin);
  }
  const predicate = followupScopePredicate(
    access.decision.scopeMode as FollowupScopeMode, "ft",
    access.staff.profileId, access.staff.userId, now,
  );
  const targetPredicate = nextAssignee !== null
    ? `EXISTS (
        SELECT 1 FROM staff_profile target
        WHERE target.auth_user_id = ? AND target.account_status = 'active'
          AND target.deactivated_at IS NULL
          AND ${followupStaffTargetEligibilitySql("target", "ft.branch_id")}
          ${access.decision.scopeMode === "team" ? `AND EXISTS (
            SELECT 1 FROM staff_team_membership tm
            WHERE tm.staff_profile_id = target.id AND tm.team_id = ?
              AND tm.branch_id = ft.branch_id AND tm.revoked_at IS NULL
              AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
          )` : ""}
      )`
    : `EXISTS (
        SELECT 1 FROM team target_team
        WHERE target_team.id = ? AND target_team.branch_id = ft.branch_id
          AND target_team.is_active = 1
          AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
          ${access.decision.scopeMode === "team" ? "AND target_team.id = ?" : ""}
      )`;

  const targetValues = nextAssignee !== null
    ? access.decision.scopeMode === "team"
      ? [nextAssignee, now, now, now, now, teamId, now, now]
      : [nextAssignee, now, now, now, now]
    : access.decision.scopeMode === "team"
      ? [nextTeam, now, now, now, now, teamId]
      : [nextTeam, now, now, now, now];
  const eventId = crypto.randomUUID();
  const details = JSON.stringify({
    previous_assignee_user_id: task.assignee_user_id,
    previous_team_id: task.team_id,
    assignee_profile_id: assigneeProfileId || null,
    team_id: nextTeam,
    reason,
  });
  let batchSummary = {
    updateSuccess: false,
    updateChanges: -1,
    eventSuccess: false,
    eventChanges: -1,
    notificationSuccess: null as boolean | null,
    notificationChanges: -1,
  };
  let teamNotificationStatementIndex: number | null = null;
  try {
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(`
        UPDATE followup_task AS ft
        SET assignee_user_id = ?, team_id = ?, updated_at = ?
        WHERE ft.id = ? AND ft.branch_id = ? AND ft.status = ?
          AND ft.assignee_user_id IS ? AND ft.team_id IS ?
          AND (${predicate.sql})
          AND (${targetPredicate})
          AND EXISTS (
            SELECT 1
            FROM staff_profile actor
            JOIN staff_role_assignment actor_assignment ON actor_assignment.staff_profile_id = actor.id
            JOIN role actor_role ON actor_role.id = actor_assignment.role_id AND actor_role.is_active = 1
            JOIN role_capability actor_grant ON actor_grant.role_id = actor_role.id
            JOIN capability actor_capability ON actor_capability.id = actor_grant.capability_id
              AND actor_capability.code = 'followup.assign' AND actor_capability.is_active = 1
            WHERE actor.auth_user_id = ?
              AND actor.account_status = 'active'
              AND actor_assignment.branch_id = ft.branch_id
              AND actor_assignment.revoked_at IS NULL
              AND actor_assignment.starts_at <= ?
              AND (actor_assignment.ends_at IS NULL OR actor_assignment.ends_at > ?)
              AND actor_grant.scope_mode = '${access.decision.scopeMode}'
          )
      `).bind(
        nextAssignee, nextTeam, now, taskId, context.activeBranch.branchId,
        task.status, task.assignee_user_id, task.team_id,
        ...predicate.values, ...targetValues,
        access.staff.userId, now, now,
      ),
      env.DB.prepare(`
        INSERT INTO followup_task_event
          (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
        SELECT ?, ft.id, ?, 'reassigned', ?, ?, ?, ?
        FROM followup_task ft
        WHERE ft.id = ? AND ft.branch_id = ? AND changes() = 1
      `).bind(
        eventId, access.staff.userId, task.status, task.status, details, now,
        taskId, context.activeBranch.branchId,
      ),
    ];
    if (nextAssignee !== null) {
      statements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO staff_notification
          (id, branch_id, recipient_user_id, category, title, body, target_type, target_id, idempotency_key, created_at)
        SELECT ?, ?, ?, 'followup_assigned', 'Follow-up task reassigned',
               'A follow-up task has been assigned to you.', 'followup_task', ?, ?, ?
        FROM followup_task
        WHERE id = ? AND branch_id = ? AND assignee_user_id = ? AND changes() = 1
      `).bind(
        crypto.randomUUID(), context.activeBranch.branchId, nextAssignee,
        taskId, `followup-task:${taskId}:assignment:${eventId}`, now,
        taskId, context.activeBranch.branchId, nextAssignee,
      ));
    } else if (nextTeam !== null) {
      teamNotificationStatementIndex = statements.length;
      statements.push(followupTeamAssignmentNotificationStatement(env, {
        taskId,
        branchId: context.activeBranch.branchId,
        teamId: nextTeam,
        timestamp: now,
        idempotencyPrefix: `followup-task:${taskId}:assignment:${eventId}:team`,
        title: "Follow-up task reassigned to your team",
        body: "A follow-up task has been assigned to your team. Open Follow-up to review it.",
      }));
    }
    const results = await env.DB.batch(statements);
    batchSummary = {
      updateSuccess: results[0]?.success === true,
      updateChanges: results[0]?.meta?.changes ?? -1,
      eventSuccess: results[1]?.success === true,
      eventChanges: results[1]?.meta?.changes ?? -1,
      notificationSuccess: results[2] ? results[2].success === true : null,
      notificationChanges: results[2]?.meta?.changes ?? -1,
    };
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) < 1 ||
        batchSummary.eventChanges !== 1 ||
        (nextAssignee !== null && batchSummary.notificationChanges !== 1) ||
        (teamNotificationStatementIndex !== null && batchSummary.notificationChanges < 1)) {
      return json(409, { ok: false, error: { code: "FOLLOWUP_TASK_CHANGED" } }, requestId, origin);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const diagnostic = message.match(/FOLLOWUP_[A-Z_]+|SQLITE_CONSTRAINT_[A-Z_]+|FOREIGN KEY constraint failed|UNIQUE constraint failed|CHECK constraint failed|D1_ERROR|syntax error|no such column|no such table|wrong number of arguments/)?.[0] ?? "D1_BATCH_ERROR";
    console.log("FOLLOWUP_REASSIGNMENT_BATCH_FAILED", JSON.stringify({
      diagnostic,
      batchSummary,
      errorName: error instanceof Error ? error.name : typeof error,
    }));
    return json(409, { ok: false, error: { code: "FOLLOWUP_REASSIGNMENT_CONFLICT" } }, requestId, origin);
  }

  const updatedTask = await env.DB.prepare(`
    SELECT id, branch_id, contact_id, assignee_user_id, team_id, priority,
           due_at, status, task_note, created_at, updated_at
    FROM followup_task
    WHERE id = ? AND branch_id = ?
    LIMIT 1
  `).bind(taskId, context.activeBranch.branchId).first<Record<string, unknown>>();
  if (!updatedTask) {
    return json(500, { ok: false, error: { code: "FOLLOWUP_TASK_READBACK_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: updatedTask }, requestId, origin);
}

async function listStaffAudit(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "staff.audit.read");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      [...url.searchParams.keys()].some((key) => !["limit", "before", "before_id"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_AUDIT_QUERY" } }, requestId, origin);
  }
  const beforeValue = url.searchParams.get("before");
  const before = beforeValue === null ? new Date().toISOString() : parseIsoTimestamp(beforeValue, "");
  const beforeIdValue = url.searchParams.get("before_id");
  const beforeId = beforeIdValue === null && beforeValue === null ? "~".repeat(128) : beforeIdValue;
  if (!before || !beforeId || beforeId.length > 128 ||
      ((beforeValue === null) !== (beforeIdValue === null))) {
    return json(400, { ok: false, error: { code: "INVALID_AUDIT_CURSOR" } }, requestId, origin);
  }

  const rows = await env.DB.prepare(`
    SELECT * FROM (
      SELECT a.id AS event_id, 'staff_access' AS event_type,
             a.actor_profile_id, actor.full_name AS actor_name,
             a.target_profile_id, target.full_name AS target_name,
             a.action, a.reason, a.metadata, a.created_at
      FROM staff_access_audit a
      JOIN staff_profile actor ON actor.id = a.actor_profile_id
      JOIN staff_profile target ON target.id = a.target_profile_id
      WHERE a.branch_id = ? AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
      UNION ALL
      SELECT a.id, 'staff_account', a.actor_profile_id, actor.full_name,
             a.target_profile_id, target.full_name, a.action, a.reason, a.metadata, a.created_at
      FROM staff_account_audit a
      JOIN staff_profile actor ON actor.id = a.actor_profile_id
      JOIN staff_profile target ON target.id = a.target_profile_id
      WHERE a.branch_id = ? AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
      UNION ALL
      SELECT a.id, 'admin_elevation', a.actor_profile_id, actor.full_name,
             req.target_profile_id, target.full_name, a.action, a.reason,
             json_object('request_id', a.request_id), a.created_at
      FROM staff_role_elevation_audit a
      JOIN staff_role_elevation_request req ON req.id = a.request_id
      JOIN staff_profile actor ON actor.id = a.actor_profile_id
      JOIN staff_profile target ON target.id = req.target_profile_id
      WHERE a.branch_id = ? AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
      UNION ALL
      SELECT a.id, 'admin_revocation', a.actor_profile_id, actor.full_name,
             req.target_profile_id, target.full_name, a.action, a.reason,
             json_object('request_id', a.request_id), a.created_at
      FROM staff_role_revocation_audit a
      JOIN staff_role_revocation_request req ON req.id = a.request_id
      JOIN staff_profile actor ON actor.id = a.actor_profile_id
      JOIN staff_profile target ON target.id = req.target_profile_id
      WHERE a.branch_id = ? AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
      UNION ALL
      SELECT a.id, 'staff_account_deletion', a.actor_profile_id, actor.full_name,
             a.target_profile_id, target.full_name, a.action, a.reason, a.metadata, a.created_at
      FROM staff_account_deletion_audit a
      JOIN staff_profile actor ON actor.id = a.actor_profile_id
      JOIN staff_profile target ON target.id = a.target_profile_id
      WHERE a.branch_id = ? AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
    )
    ORDER BY created_at DESC, event_id DESC
    LIMIT ?
  `).bind(
    access.activeBranch.branchId, before, before, beforeId,
    access.activeBranch.branchId, before, before, beforeId,
    access.activeBranch.branchId, before, before, beforeId,
    access.activeBranch.branchId, before, before, beforeId,
    access.activeBranch.branchId, before, before, beforeId,
    limit,
  ).all<{
    event_id: string; event_type: string; actor_profile_id: string; actor_name: string;
    target_profile_id: string; target_name: string; action: string; reason: string;
    metadata: string; created_at: string;
  }>();
  const events = rows.results ?? [];
  return json(200, {
    ok: true,
    events,
    next_before: events.length === limit ? events[events.length - 1].created_at : null,
    next_before_id: events.length === limit ? events[events.length - 1].event_id : null,
  }, requestId, origin);
}


async function listTeamOperationsCollection(
  request: Request,
  env: Env,
  requestId: string,
  origin: string | undefined,
): Promise<Response> {
  const url = new URL(request.url);
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (
    branchIds.length !== 1 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  }

  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") {
    return mapCapabilityFailure(context.state, requestId, origin);
  }
  if (!context.activeBranch) {
    return mapCapabilityFailure("branch_required", requestId, origin);
  }
  if (context.activeBranch.branchId !== branchId) {
    return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  }

  const readCapability = "team.read";
  const grants = context.activeBranch.capabilities.filter((item) => item.code === readCapability);
  const branchRead = grants.some((item) => item.scopeMode === "branch");
  const teamRead = grants.some((item) => item.scopeMode === "team");
  if (!branchRead && !teamRead) {
    return mapCapabilityFailure("capability_denied", requestId, origin);
  }

  // Staff names are an independent, branch-scoped permission. Team Leaders can
  // inspect their own team directory without receiving the wider staff directory.
  const includeStaffNames = context.activeBranch.capabilities.some(
    (item) => item.code === "staff.directory.read" && item.scopeMode === "branch",
  );
  const now = new Date().toISOString();

  try {

      const teamsResult = await env.DB.prepare(`
        SELECT t.id, t.branch_id, t.name, t.description, t.is_active, t.created_at, t.updated_at,
               CASE WHEN ${contactTeamTargetEligibilitySql("t", "t.branch_id")} THEN 1 ELSE 0 END AS has_eligible_contact_leader,
               CASE WHEN ${followupTeamTargetEligibilitySql("t", "t.branch_id")} THEN 1 ELSE 0 END AS has_eligible_followup_leader
        FROM team t
        WHERE t.branch_id = ?
          AND t.deleted_at IS NULL
          AND (? = 1 OR t.is_active = 1)
          AND (
            ? = 1
            OR EXISTS (
              SELECT 1
              FROM staff_team_membership actor_membership
              WHERE actor_membership.team_id = t.id
                AND actor_membership.branch_id = t.branch_id
                AND actor_membership.staff_profile_id = ?
                AND actor_membership.membership_role = 'leader'
                AND actor_membership.starts_at <= ?
                AND actor_membership.revoked_at IS NULL
                AND (actor_membership.ends_at IS NULL OR actor_membership.ends_at > ?)
            )
          )
        ORDER BY t.is_active DESC, t.name ASC
      `).bind(
        now, now, now, now, now, now, now, now,
        branchId, branchRead ? 1 : 0, branchRead ? 1 : 0, context.staff.profileId, now, now,
      ).all<Record<string, unknown>>();
      const membershipsResult = await env.DB.prepare(`
        SELECT stm.id, stm.team_id, stm.staff_profile_id, stm.membership_role,
               stm.starts_at, stm.ends_at, stm.created_at
        FROM staff_team_membership stm
        WHERE stm.branch_id = ?
          AND stm.starts_at <= ?
          AND stm.revoked_at IS NULL
          AND (stm.ends_at IS NULL OR stm.ends_at > ?)
          AND EXISTS (
            SELECT 1
            FROM staff_profile active_member
            WHERE active_member.id = stm.staff_profile_id
              AND active_member.account_status = 'active'
              AND active_member.deactivated_at IS NULL
          )
          AND (
            ? = 1
            OR EXISTS (
              SELECT 1
              FROM staff_team_membership actor_membership
              JOIN team active_team
                ON active_team.id = actor_membership.team_id
               AND active_team.branch_id = actor_membership.branch_id
               AND active_team.is_active = 1
              WHERE actor_membership.team_id = stm.team_id
                AND actor_membership.branch_id = stm.branch_id
                AND actor_membership.staff_profile_id = ?
                AND actor_membership.membership_role = 'leader'
                AND actor_membership.starts_at <= ?
                AND actor_membership.revoked_at IS NULL
                AND (actor_membership.ends_at IS NULL OR actor_membership.ends_at > ?)
            )
          )
        ORDER BY stm.created_at ASC
      `).bind(branchId, now, now, branchRead ? 1 : 0, context.staff.profileId, now, now)
        .all<Record<string, unknown>>();
      const memberships = membershipsResult.results ?? [];
      const profileIds = includeStaffNames
        ? [...new Set(memberships.map((item) => String(item.staff_profile_id)))]
        : [];
      let profiles: Record<string, unknown>[] = [];
      if (profileIds.length) {
        const placeholders = profileIds.map(() => "?").join(", ");
        const result = await env.DB.prepare(`
          SELECT id, full_name, account_status
          FROM staff_profile
          WHERE id IN (${placeholders})
        `).bind(...profileIds).all<Record<string, unknown>>();
        profiles = result.results ?? [];
      }
      const profileById = new Map(profiles.map((profile) => [String(profile.id), profile]));
      // Aggregate only explicit team-owned follow-up work. This deliberately
      // excludes individually assigned tasks, and returns counts rather than
      // contact identities or task notes. The branch predicate is repeated here
      // so a team summary cannot absorb work from another branch.
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const workloadResult = await env.DB.prepare(`
        SELECT team_id,
               COUNT(*) AS total_count,
               SUM(CASE WHEN status IN ('open', 'in_progress') THEN 1 ELSE 0 END) AS active_count,
               SUM(CASE WHEN status IN ('open', 'in_progress') AND due_at IS NOT NULL AND due_at < ? THEN 1 ELSE 0 END) AS overdue_count,
               SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
               SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
               SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS created_last_7_days,
               SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS created_last_30_days,
               SUM(CASE WHEN status = 'completed' AND completed_at >= ? THEN 1 ELSE 0 END) AS completed_last_7_days,
               SUM(CASE WHEN status = 'completed' AND completed_at >= ? THEN 1 ELSE 0 END) AS completed_last_30_days
        FROM followup_task
        WHERE branch_id = ? AND team_id IS NOT NULL
        GROUP BY team_id
      `).bind(now, sevenDaysAgo, thirtyDaysAgo, sevenDaysAgo, thirtyDaysAgo, branchId).all<Record<string, unknown>>();
      const workloadByTeam = new Map((workloadResult.results ?? []).map((row) => [
        String(row.team_id),
        {
          total: Number(row.total_count ?? 0),
          active: Number(row.active_count ?? 0),
          overdue: Number(row.overdue_count ?? 0),
          completed: Number(row.completed_count ?? 0),
          in_progress: Number(row.in_progress_count ?? 0),
          created_last_7_days: Number(row.created_last_7_days ?? 0),
          created_last_30_days: Number(row.created_last_30_days ?? 0),
          completed_last_7_days: Number(row.completed_last_7_days ?? 0),
          completed_last_30_days: Number(row.completed_last_30_days ?? 0),
        },
      ]));
      const teams = (teamsResult.results ?? []).map((team) => {
        const teamMembers = memberships.filter((membership) => membership.team_id === team.id);
        return {
          ...team,
          is_active: Boolean(team.is_active),
          has_eligible_contact_leader: Boolean(team.has_eligible_contact_leader),
          has_eligible_followup_leader: Boolean(team.has_eligible_followup_leader),
          member_count: teamMembers.length,
          followup_workload: workloadByTeam.get(String(team.id)) ?? {
            total: 0, active: 0, overdue: 0, completed: 0, in_progress: 0,
            created_last_7_days: 0, created_last_30_days: 0,
            completed_last_7_days: 0, completed_last_30_days: 0,
          },
          members: includeStaffNames ? teamMembers.map((membership) => ({
            ...membership,
            staff: profileById.get(String(membership.staff_profile_id)) ?? null,
          })) : [],
        };
      });
      return json(200, { ok: true, data: { teams } }, requestId, origin);  } catch {
    return json(500, {
      ok: false,
      error: { code: "TEAM_LIST_FAILED" },
    }, requestId, origin);
  }
}


function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function isUuidValue(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseTeamName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length >= 2 && normalized.length <= 160 ? normalized : null;
}

function parseTeamDescription(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > 1000) return undefined;
  return value.trim() || null;
}

async function handleTeamMembershipMutation(
  request: Request,
  env: Env,
  requestId: string,
  origin: string | undefined,
): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean).slice(2);
  const teamMemberCreate = segments.length === 3 && segments[0] === "teams" && segments[2] === "members" && request.method === "POST";
  const teamMemberRoleUpdate = segments.length === 4 && segments[0] === "teams" && segments[2] === "members" && request.method === "PATCH";
  const teamMemberRevoke = segments.length === 5 && segments[0] === "teams" && segments[2] === "members" && segments[4] === "revoke" && request.method === "POST";
  if (!(teamMemberCreate || teamMemberRoleUpdate || teamMemberRevoke)) {
    return json(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, requestId, origin);
  }

  const parentId = segments[1] ?? "";
  const childId = teamMemberRoleUpdate || teamMemberRevoke ? segments[3] ?? "" : "";
  if (!isUuidValue(parentId) || (childId && !isUuidValue(childId))) {
    return json(400, { ok: false, error: { code: "INVALID_RESOURCE_ID" } }, requestId, origin);
  }
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (branchIds.length !== 1 || !isUuidValue(branchId)) {
    return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  }

  let body: Record<string, unknown> = {};
  if (!teamMemberRevoke) {
    const bodyResult = await readJsonBody(request);
    if (!bodyResult.ok) {
      return json(bodyResult.status, { ok: false, error: { code: bodyResult.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
    }
    if (!isPlainObject(bodyResult.value)) {
      return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
    }
    body = bodyResult.value;
    const allowed = teamMemberCreate ? ["staff_profile_id", "membership_role"] : ["membership_role"];
    if (Object.keys(body).length === 0 || Object.keys(body).some((key) => !allowed.includes(key))) {
      return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
    }
  }

  const capability = "team.manage";
  const access = await authorizeRequestCapability(request, env, capability);
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId) {
    return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const actorProfileId = access.staff.profileId;
  const staffProfileId = body.staff_profile_id;
  const membershipRole = body.membership_role ?? "member";
  if (teamMemberCreate && !isUuidValue(staffProfileId)) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "A valid staff profile is required." } }, requestId, origin);
  }
  if ((teamMemberCreate || teamMemberRoleUpdate) && membershipRole !== "member" && membershipRole !== "leader") {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "membership_role must be member or leader." } }, requestId, origin);
  }

  try {
    const parent = await env.DB.prepare(`
      SELECT t.id, t.is_active, t.deleted_at, b.is_active AS branch_is_active
      FROM team t
      JOIN branch b ON b.id = t.branch_id
      WHERE t.id = ? AND t.branch_id = ?
      LIMIT 1
    `).bind(parentId, branchId).first<{ id: string; is_active: number; deleted_at: string | null; branch_is_active: number }>();
    if (!parent) return json(404, { ok: false, error: { code: "TEAM_NOT_FOUND" } }, requestId, origin);
    if (parent.deleted_at !== null) return json(409, { ok: false, error: { code: "TEAM_ALREADY_DELETED" } }, requestId, origin);
    if (Number(parent.is_active) !== 1 || Number(parent.branch_is_active) !== 1) {
      return json(409, { ok: false, error: { code: "TEAM_NOT_ACTIVE" } }, requestId, origin);
    }

    if (teamMemberCreate) {
      const staff = await env.DB.prepare(`
        SELECT sp.id, sp.must_change_password
        FROM staff_profile sp
        WHERE sp.id = ?
          AND sp.account_status = 'active'
          AND sp.deactivated_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM staff_role_assignment assignment
            JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
            WHERE assignment.staff_profile_id = sp.id
              AND assignment.branch_id = ?
              AND assignment.revoked_at IS NULL
              AND assignment.starts_at <= ?
              AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
          )
        LIMIT 1
      `).bind(staffProfileId, branchId, now, now).first<{ id: string; must_change_password: number }>();
      if (!staff) return json(422, { ok: false, error: { code: "STAFF_NOT_ACTIVE_IN_BRANCH" } }, requestId, origin);
      if (Number(staff.must_change_password) !== 0) {
        return json(409, { ok: false, error: { code: "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT" } }, requestId, origin);
      }
      if (membershipRole === "leader") {
        const eligibleLeader = await env.DB.prepare(`
          SELECT 1 AS eligible
          FROM staff_role_assignment assignment
          JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
          WHERE assignment.staff_profile_id = ?
            AND assignment.branch_id = ?
            AND active_role.code = 'team_leader'
            AND assignment.revoked_at IS NULL
            AND assignment.starts_at <= ?
            AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
          LIMIT 1
        `).bind(staffProfileId, branchId, now, now).first<{ eligible: number }>();
        if (!eligibleLeader) {
          return json(409, { ok: false, error: { code: "TEAM_LEADER_ROLE_REQUIRED" } }, requestId, origin);
        }
      }
    }

    if (teamMemberCreate) {
      const duplicate = await env.DB.prepare(`
        SELECT id FROM staff_team_membership
        WHERE team_id = ? AND branch_id = ? AND staff_profile_id = ?
          AND revoked_at IS NULL AND (ends_at IS NULL OR ends_at > ?)
        LIMIT 1
      `).bind(parentId, branchId, staffProfileId, now).first<{ id: string }>();
      if (duplicate) return json(409, { ok: false, error: { code: "TEAM_MEMBER_ALREADY_ACTIVE" } }, requestId, origin);
      const id = crypto.randomUUID();
      const auditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO staff_team_membership (id, staff_profile_id, team_id, branch_id, membership_role, starts_at, ends_at, revoked_at, created_by, created_at)
          SELECT ?, sp.id, ?, ?, ?, ?, NULL, NULL, ?, ?
          FROM staff_profile sp
          WHERE sp.id = ? AND sp.account_status = 'active'
            AND sp.deactivated_at IS NULL AND sp.must_change_password = 0
            AND EXISTS (
              SELECT 1 FROM staff_role_assignment assignment
              JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
              WHERE assignment.staff_profile_id = sp.id AND assignment.branch_id = ?
                AND assignment.revoked_at IS NULL AND assignment.starts_at <= ?
                AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
            )
            AND EXISTS (
              SELECT 1
              FROM team t
              JOIN branch b ON b.id = t.branch_id
              WHERE t.id = ? AND t.branch_id = ?
                AND t.is_active = 1 AND b.is_active = 1
            )
        `).bind(id, parentId, branchId, membershipRole, now, actorProfileId, now,
          staffProfileId, branchId, now, now, parentId, branchId),
        env.DB.prepare(`
          INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
          SELECT ?, ?, ?, 'team_membership', ?, 'team.member.added', ?, ?
          WHERE EXISTS (
            SELECT 1 FROM staff_team_membership
            WHERE id = ? AND team_id = ? AND branch_id = ?
              AND staff_profile_id = ? AND created_by = ? AND revoked_at IS NULL
          )
        `).bind(auditId, branchId, actorProfileId, id,
          JSON.stringify({ team_id: parentId, staff_profile_id: staffProfileId, membership_role: membershipRole }), now,
          id, parentId, branchId, staffProfileId, actorProfileId),
      ]).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("STAFF_TEAM_MEMBERSHIP_OVERLAP")) return null;
        throw error;
      });
      if (!results) {
        return json(409, { ok: false, error: { code: "TEAM_MEMBER_ALREADY_ACTIVE" } }, requestId, origin);
      }
      if (results.some((result) => !result.success)) throw new Error("TEAM_MEMBER_CREATE_FAILED");
      const [persisted, audit] = await Promise.all([
        env.DB.prepare(`
          SELECT id, team_id, staff_profile_id, membership_role, starts_at, ends_at, created_at
          FROM staff_team_membership
          WHERE id = ? AND team_id = ? AND branch_id = ? AND staff_profile_id = ?
          LIMIT 1
        `).bind(id, parentId, branchId, staffProfileId).first<Record<string, unknown>>(),
        env.DB.prepare(`
          SELECT id FROM team_management_audit
          WHERE id = ? AND branch_id = ? AND target_type = 'team_membership'
            AND target_id = ? AND action = 'team.member.added'
          LIMIT 1
        `).bind(auditId, branchId, id).first<{ id: string }>(),
      ]);
      if (persisted && audit) {
        return json(201, { ok: true, data: persisted }, requestId, origin);
      }
      if (persisted || audit) throw new Error("TEAM_MEMBER_CREATE_AUDIT_INCONSISTENT");
      return json(409, { ok: false, error: { code: "TEAM_MEMBER_CREATE_CONFLICT" } }, requestId, origin);
    }

    if (teamMemberRoleUpdate) {
      const current = await env.DB.prepare(`
        SELECT id, staff_profile_id, membership_role
        FROM staff_team_membership
        WHERE id = ? AND team_id = ? AND branch_id = ? AND revoked_at IS NULL
          AND (ends_at IS NULL OR ends_at > ?)
        LIMIT 1
      `).bind(childId, parentId, branchId, now).first<{
        id: string; staff_profile_id: string; membership_role: string;
      }>();
      if (!current) return json(404, { ok: false, error: { code: "TEAM_MEMBERSHIP_NOT_FOUND" } }, requestId, origin);
      if (current.membership_role === membershipRole) {
        const unchanged = await env.DB.prepare(`
          SELECT id, team_id, staff_profile_id, membership_role, starts_at, ends_at, created_at
          FROM staff_team_membership WHERE id = ? LIMIT 1
        `).bind(childId).first<Record<string, unknown>>();
        return json(200, { ok: true, data: unchanged }, requestId, origin);
      }

      const eligibleStaff = await env.DB.prepare(`
        SELECT
          sp.account_status,
          sp.deactivated_at,
          sp.must_change_password,
          EXISTS (
            SELECT 1
            FROM staff_role_assignment assignment
            JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
            WHERE assignment.staff_profile_id = sp.id
              AND assignment.branch_id = ?
              AND assignment.revoked_at IS NULL
              AND assignment.starts_at <= ?
              AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
          ) AS active_branch_role,
          EXISTS (
            SELECT 1
            FROM staff_role_assignment assignment
            JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
            WHERE assignment.staff_profile_id = sp.id
              AND assignment.branch_id = ?
              AND active_role.code = 'team_leader'
              AND assignment.revoked_at IS NULL
              AND assignment.starts_at <= ?
              AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
          ) AS active_team_leader_role
        FROM staff_profile sp
        WHERE sp.id = ?
        LIMIT 1
      `).bind(branchId, now, now, branchId, now, now, current.staff_profile_id).first<{
        account_status: string; deactivated_at: string | null; must_change_password: number;
        active_branch_role: number; active_team_leader_role: number;
      }>();
      if (!eligibleStaff || eligibleStaff.account_status !== "active" ||
          eligibleStaff.deactivated_at !== null || Number(eligibleStaff.active_branch_role) !== 1) {
        return json(409, { ok: false, error: { code: "STAFF_NOT_ACTIVE_IN_BRANCH" } }, requestId, origin);
      }
      if (Number(eligibleStaff.must_change_password) !== 0) {
        return json(409, { ok: false, error: { code: "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT" } }, requestId, origin);
      }
      if (membershipRole === "leader" && Number(eligibleStaff.active_team_leader_role) !== 1) {
        return json(409, { ok: false, error: { code: "TEAM_LEADER_ROLE_REQUIRED" } }, requestId, origin);
      }

      // Repeat the role/branch eligibility check inside the conditional UPDATE so
      // a concurrent role revocation cannot promote this membership after the
      // preflight query. The audit insert is conditional on the UPDATE changing
      // exactly one row, avoiding a false audit event on a rejected transition.
      const leaderEligibility = membershipRole === "leader" ? `
        AND EXISTS (
          SELECT 1
          FROM staff_role_assignment assignment
          JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
          WHERE assignment.staff_profile_id = staff_team_membership.staff_profile_id
            AND assignment.branch_id = ?
            AND active_role.code = 'team_leader'
            AND assignment.revoked_at IS NULL
            AND assignment.starts_at <= ?
            AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
        )
      ` : "";
      const updateBindings: unknown[] = [
        membershipRole, childId, parentId, branchId, now, current.membership_role,
        current.staff_profile_id, branchId, now, now,
      ];
      if (membershipRole === "leader") updateBindings.push(branchId, now, now);
      const auditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE staff_team_membership
          SET membership_role = ?
          WHERE id = ? AND team_id = ? AND branch_id = ? AND revoked_at IS NULL
            AND (ends_at IS NULL OR ends_at > ?)
            AND membership_role = ?
            AND EXISTS (
              SELECT 1 FROM staff_profile sp
              WHERE sp.id = staff_team_membership.staff_profile_id
                AND sp.id = ? AND sp.account_status = 'active'
                AND sp.deactivated_at IS NULL AND sp.must_change_password = 0
                AND EXISTS (
                  SELECT 1
                  FROM staff_role_assignment assignment
                  JOIN role active_role ON active_role.id = assignment.role_id AND active_role.is_active = 1
                  WHERE assignment.staff_profile_id = sp.id
                    AND assignment.branch_id = ?
                    AND assignment.revoked_at IS NULL
                    AND assignment.starts_at <= ?
                    AND (assignment.ends_at IS NULL OR assignment.ends_at > ?)
                )
            )
            ${leaderEligibility}
        `).bind(...updateBindings),
        env.DB.prepare(`
          INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
          SELECT ?, ?, ?, 'team_membership', ?, 'team.member.role_changed', ?, ?
          WHERE changes() = 1
        `).bind(auditId, branchId, actorProfileId, childId,
          JSON.stringify({ team_id: parentId, staff_profile_id: current.staff_profile_id, from_role: current.membership_role, membership_role: membershipRole }), now),
      ]);
      if (results.some((result) => !result.success)) throw new Error("TEAM_MEMBER_UPDATE_FAILED");
      const [updated, audit] = await Promise.all([
        env.DB.prepare(`
          SELECT id, team_id, staff_profile_id, membership_role, starts_at, ends_at, created_at
          FROM staff_team_membership
          WHERE id = ? AND team_id = ? AND branch_id = ?
          LIMIT 1
        `).bind(childId, parentId, branchId).first<Record<string, unknown>>(),
        env.DB.prepare(`
          SELECT id FROM team_management_audit
          WHERE id = ? AND branch_id = ? AND target_type = 'team_membership'
            AND target_id = ? AND action = 'team.member.role_changed'
          LIMIT 1
        `).bind(auditId, branchId, childId).first<{ id: string }>(),
      ]);
      if (updated?.membership_role === membershipRole && audit) {
        return json(200, { ok: true, data: updated }, requestId, origin);
      }
      // Another request may have changed the membership after our preflight.
      // D1 batches are atomic, so a missing request-specific audit receipt is a
      // normal concurrency conflict rather than evidence that we should return 500.
      return json(409, { ok: false, error: { code: membershipRole === "leader" ? "TEAM_LEADER_ROLE_REQUIRED" : "TEAM_MEMBER_UPDATE_CONFLICT" } }, requestId, origin);
    }

    if (teamMemberRevoke) {
      const current = await env.DB.prepare(`
        SELECT id FROM staff_team_membership
        WHERE id = ? AND team_id = ? AND branch_id = ? AND revoked_at IS NULL
        LIMIT 1
      `).bind(childId, parentId, branchId).first<{ id: string }>();
      if (!current) return json(404, { ok: false, error: { code: "TEAM_MEMBERSHIP_NOT_FOUND" } }, requestId, origin);
      const auditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare("UPDATE staff_team_membership SET revoked_at = ? WHERE id = ? AND team_id = ? AND branch_id = ? AND revoked_at IS NULL")
          .bind(now, childId, parentId, branchId),
        env.DB.prepare(`
          INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
          SELECT ?, ?, ?, 'team_membership', ?, 'team.member.revoked', ?, ?
          WHERE changes() = 1
        `).bind(auditId, branchId, actorProfileId, childId, JSON.stringify({ team_id: parentId }), now),
      ]);
      if (results.some((result) => !result.success)) throw new Error("TEAM_MEMBER_REVOKE_FAILED");
      const [updated, audit] = await Promise.all([
        env.DB.prepare(`
          SELECT id, team_id, staff_profile_id, membership_role, starts_at, ends_at, revoked_at, created_at
          FROM staff_team_membership
          WHERE id = ? AND team_id = ? AND branch_id = ?
          LIMIT 1
        `).bind(childId, parentId, branchId).first<Record<string, unknown>>(),
        env.DB.prepare(`
          SELECT id FROM team_management_audit
          WHERE id = ? AND branch_id = ? AND target_type = 'team_membership'
            AND target_id = ? AND action = 'team.member.revoked'
          LIMIT 1
        `).bind(auditId, branchId, childId).first<{ id: string }>(),
      ]);
      if (updated?.revoked_at && audit) {
        return json(200, { ok: true, data: updated }, requestId, origin);
      }
      // A concurrent revoke may already have changed the row. Without this
      // request's audit receipt, report the current-state conflict, not success.
      return json(409, { ok: false, error: { code: "TEAM_MEMBER_REVOKE_CONFLICT" } }, requestId, origin);
    }

    return json(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, requestId, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const expectedRejections: Array<{ marker: string; code: string; status: number }> = [
      { marker: "TEAM_LEADER_ROLE_REQUIRED", code: "TEAM_LEADER_ROLE_REQUIRED", status: 409 },
      { marker: "STAFF_NOT_ACTIVE_IN_BRANCH", code: "STAFF_NOT_ACTIVE_IN_BRANCH", status: 422 },
      { marker: "ACTIVE_TEAM_NOT_FOUND", code: "TEAM_NOT_ACTIVE", status: 409 },
      { marker: "STAFF_TEAM_MEMBERSHIP_OVERLAP", code: "TEAM_MEMBER_ALREADY_ACTIVE", status: 409 },
    ];
    const rejection = expectedRejections.find((item) => message.includes(item.marker));
    if (rejection) {
      console.warn("TEAM_MEMBERSHIP_GUARD_REJECTED", JSON.stringify({
        requestId,
        code: rejection.code,
      }));
      return json(rejection.status, { ok: false, error: { code: rejection.code } }, requestId, origin);
    }
    const conflict = /UNIQUE|constraint/i.test(message);
    if (!conflict) {
      // Keep the response reference correlatable without logging SQL values,
      // staff identifiers, request bodies or database error details.
      console.error("TEAM_MEMBERSHIP_OPERATION_FAILED", JSON.stringify({
        requestId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      }));
    }
    return json(conflict ? 409 : 500, {
      ok: false,
      error: { code: conflict ? "TEAM_MEMBERSHIP_CONFLICT" : "TEAM_MEMBERSHIP_OPERATION_FAILED" },
    }, requestId, origin);
  }
}


async function handleStaffTeamPlacement(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (context.staff.mustChangePassword) return json(403, { ok: false, error: { code: "FIRST_LOGIN_PASSWORD_CHANGE_REQUIRED" } }, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  const branchId = context.activeBranch.branchId;

  if (request.method === "GET") {
    const state = await env.DB.prepare(`
      SELECT id, status, requested_team_id, requested_team_name, request_reason,
             assigned_team_id, requested_at, reviewed_at, review_note
      FROM staff_team_placement_onboarding WHERE staff_profile_id = ? AND branch_id = ? LIMIT 1
    `).bind(context.staff.profileId, branchId).first<Record<string, unknown>>();
    const teams = state && (state.status === "required" || state.status === "rejected")
      ? (await env.DB.prepare(`
          SELECT id, name, description FROM team
          WHERE branch_id = ? AND is_active = 1 ORDER BY name COLLATE NOCASE ASC
        `).bind(branchId).all<{ id: string; name: string; description: string | null }>()).results ?? []
      : [];
    return json(200, { ok: true, data: { status: state?.status ?? "not_required", branch_id: branchId, request: state ?? null, teams } }, requestId, origin);
  }
  if (request.method !== "POST") return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return json(parsed.status, { ok: false, error: { code: parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  if (!isPlainObject(parsed.value) || Object.keys(parsed.value).some((key) => !["team_id", "requested_team_name", "reason"].includes(key))) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
  }
  const body = parsed.value;
  const teamId = body.team_id === undefined || body.team_id === null || body.team_id === "" ? null : body.team_id;
  const rawName = body.requested_team_name === undefined || body.requested_team_name === null || body.requested_team_name === "" ? null : body.requested_team_name;
  const requestedTeamName = rawName === null ? null : parseTeamName(rawName);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if ((teamId === null) === (rawName === null) || (teamId !== null && !isUuidValue(teamId)) ||
      (rawName !== null && requestedTeamName === null) || reason.length < 10 || reason.length > 500) {
    return json(422, { ok: false, error: { code: "INVALID_TEAM_PLACEMENT_REQUEST" } }, requestId, origin);
  }
  if (teamId) {
    const team = await env.DB.prepare("SELECT id FROM team WHERE id = ? AND branch_id = ? AND is_active = 1 LIMIT 1")
      .bind(teamId, branchId).first<{ id: string }>();
    if (!team) return json(404, { ok: false, error: { code: "ACTIVE_TEAM_NOT_FOUND" } }, requestId, origin);
  }
  const current = await env.DB.prepare(`
    SELECT id, status FROM staff_team_placement_onboarding
    WHERE staff_profile_id = ? AND branch_id = ? LIMIT 1
  `).bind(context.staff.profileId, branchId).first<{ id: string; status: string }>();
  if (!current) return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_NOT_REQUIRED" } }, requestId, origin);
  if (!["required", "rejected"].includes(current.status)) return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_ALREADY_SUBMITTED" } }, requestId, origin);

  const now = new Date().toISOString();
  const auditId = crypto.randomUUID();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_team_placement_onboarding
        SET status = 'requested', requested_team_id = ?, requested_team_name = ?, request_reason = ?,
            assigned_team_id = NULL, requested_at = ?, reviewed_by = NULL, reviewed_at = NULL,
            review_note = NULL, updated_at = ?
        WHERE id = ? AND staff_profile_id = ? AND branch_id = ? AND status IN ('required','rejected')
      `).bind(teamId, requestedTeamName, reason, now, now, current.id, context.staff.profileId, branchId),
      env.DB.prepare(`
        INSERT INTO staff_team_placement_audit
          (id, request_id, branch_id, actor_profile_id, action, metadata, created_at)
        SELECT ?, ?, ?, ?, 'requested', ?, ?
        WHERE EXISTS (SELECT 1 FROM staff_team_placement_onboarding WHERE id = ? AND status = 'requested' AND requested_at = ?)
      `).bind(auditId, current.id, branchId, context.staff.profileId,
        JSON.stringify({ team_id: teamId, requested_team_name: requestedTeamName }), now, current.id, now),
    ]);
    if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) !== 1 || (results[1]?.meta?.changes ?? 0) !== 1) {
      return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_REQUEST_CONFLICT" } }, requestId, origin);
    }
  } catch {
    return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_REQUEST_CONFLICT" } }, requestId, origin);
  }
  return json(201, { ok: true, data: { id: current.id, status: "requested", requested_team_id: teamId, requested_team_name: requestedTeamName, requested_at: now } }, requestId, origin);
}

async function listTeamPlacementRequests(request: Request, env: Env, requestId: string, origin?: string): Promise<Response> {
  const url = new URL(request.url);
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (branchIds.length !== 1 || !isUuidValue(branchId)) return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "team.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId) return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  const rows = await env.DB.prepare(`
    SELECT p.id, p.staff_profile_id, staff.full_name AS staff_name, p.requested_team_id,
           requested_team.name AS requested_team_name, p.requested_team_name AS proposed_team_name,
           p.request_reason, p.requested_at
    FROM staff_team_placement_onboarding p
    JOIN staff_profile staff ON staff.id = p.staff_profile_id
    LEFT JOIN team requested_team ON requested_team.id = p.requested_team_id AND requested_team.branch_id = p.branch_id
    WHERE p.branch_id = ? AND p.status = 'requested'
      AND staff.account_status = 'active' AND staff.deactivated_at IS NULL
    ORDER BY p.requested_at ASC, p.id ASC LIMIT 100
  `).bind(branchId).all<Record<string, unknown>>();
  return json(200, { ok: true, data: { requests: rows.results ?? [] } }, requestId, origin);
}

async function reviewTeamPlacementRequest(
  request: Request, env: Env, placementId: string, decision: "approve" | "reject", requestId: string, origin?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (branchIds.length !== 1 || !isUuidValue(branchId) || !isUuidValue(placementId)) return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "team.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId) return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return json(parsed.status, { ok: false, error: { code: parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  if (!isPlainObject(parsed.value) || Object.keys(parsed.value).some((key) => key !== "review_note")) return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
  const reviewNote = typeof parsed.value.review_note === "string" ? parsed.value.review_note.trim() : "";
  if (reviewNote.length > 500 || (decision === "reject" && reviewNote.length < 10)) {
    return json(422, { ok: false, error: { code: "INVALID_REVIEW_NOTE", message: "A decline must include 10 to 500 characters of guidance for the staff member." } }, requestId, origin);
  }

  const placement = await env.DB.prepare(`
    SELECT p.id, p.staff_profile_id, p.requested_team_id, p.requested_team_name,
           staff.account_status, staff.must_change_password, staff.deactivated_at
    FROM staff_team_placement_onboarding p JOIN staff_profile staff ON staff.id = p.staff_profile_id
    WHERE p.id = ? AND p.branch_id = ? AND p.status = 'requested' LIMIT 1
  `).bind(placementId, branchId).first<Record<string, unknown>>();
  if (!placement) return json(404, { ok: false, error: { code: "TEAM_PLACEMENT_REQUEST_NOT_FOUND" } }, requestId, origin);
  if (placement.staff_profile_id === access.staff.profileId) return json(403, { ok: false, error: { code: "TEAM_PLACEMENT_SELF_REVIEW_NOT_ALLOWED" } }, requestId, origin);
  if (placement.account_status !== "active" || placement.deactivated_at !== null || Number(placement.must_change_password) !== 0) {
    return json(409, { ok: false, error: { code: "STAFF_NOT_READY_FOR_TEAM_PLACEMENT" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const auditId = crypto.randomUUID();
  if (decision === "reject") {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_team_placement_onboarding
        SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
        WHERE id = ? AND branch_id = ? AND status = 'requested'
      `).bind(access.staff.profileId, now, reviewNote || null, now, placementId, branchId),
      env.DB.prepare(`
        INSERT INTO staff_team_placement_audit (id, request_id, branch_id, actor_profile_id, action, metadata, created_at)
        SELECT ?, ?, ?, ?, 'rejected', ?, ?
        WHERE EXISTS (SELECT 1 FROM staff_team_placement_onboarding WHERE id = ? AND branch_id = ? AND status = 'rejected' AND reviewed_by = ? AND reviewed_at = ?)
      `).bind(auditId, placementId, branchId, access.staff.profileId,
        JSON.stringify({ review_note: reviewNote || null }), now, placementId, branchId, access.staff.profileId, now),
    ]);
    if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) !== 1 || (results[1]?.meta?.changes ?? 0) !== 1) {
      return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_REVIEW_CONFLICT" } }, requestId, origin);
    }
    return json(200, { ok: true, data: { id: placementId, status: "rejected" } }, requestId, origin);
  }

  let teamId = typeof placement.requested_team_id === "string" ? placement.requested_team_id : "";
  const createTeam = !teamId;
  const proposedName = createTeam ? parseTeamName(placement.requested_team_name) : null;
  if (createTeam && !proposedName) return json(409, { ok: false, error: { code: "INVALID_REQUESTED_TEAM_NAME" } }, requestId, origin);
  if (createTeam) {
    const duplicate = await env.DB.prepare("SELECT id FROM team WHERE branch_id = ? AND lower(name) = lower(?) LIMIT 1")
      .bind(branchId, proposedName).first<{ id: string }>();
    if (duplicate) return json(409, { ok: false, error: { code: "TEAM_NAME_ALREADY_EXISTS" } }, requestId, origin);
    teamId = crypto.randomUUID();
  } else {
    const team = await env.DB.prepare("SELECT id FROM team WHERE id = ? AND branch_id = ? AND is_active = 1 LIMIT 1")
      .bind(teamId, branchId).first<{ id: string }>();
    if (!team) return json(409, { ok: false, error: { code: "REQUESTED_TEAM_NO_LONGER_ACTIVE" } }, requestId, origin);
  }

  const membershipId = crypto.randomUUID();
  const statements = [
    env.DB.prepare(`
      UPDATE staff_team_placement_onboarding
      SET status = 'reviewing', reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ?
      WHERE id = ? AND branch_id = ? AND status = 'requested'
        AND EXISTS (
          SELECT 1 FROM staff_profile staff
          WHERE staff.id = staff_team_placement_onboarding.staff_profile_id
            AND staff.account_status = 'active' AND staff.deactivated_at IS NULL
            AND staff.must_change_password = 0
        )
    `).bind(access.staff.profileId, now, reviewNote || null, now, placementId, branchId),
  ];
  if (createTeam) {
    statements.push(env.DB.prepare(`
      INSERT INTO team (id, branch_id, name, description, is_active, created_at, updated_at)
      SELECT ?, ?, ?, NULL, 1, ?, ?
      WHERE EXISTS (SELECT 1 FROM staff_team_placement_onboarding WHERE id = ? AND branch_id = ? AND status = 'reviewing' AND reviewed_by = ?)
        AND NOT EXISTS (SELECT 1 FROM team existing WHERE existing.branch_id = ? AND lower(existing.name) = lower(?))
    `).bind(teamId, branchId, proposedName, now, now, placementId, branchId, access.staff.profileId, branchId, proposedName));
    statements.push(env.DB.prepare(`
      INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
      SELECT ?, ?, ?, 'team', ?, 'team.created', ?, ?
      WHERE EXISTS (SELECT 1 FROM team WHERE id = ? AND branch_id = ?)
    `).bind(crypto.randomUUID(), branchId, access.staff.profileId, teamId,
      JSON.stringify({ name: proposedName, source: "approved_staff_team_placement_request" }), now, teamId, branchId));
  }
  statements.push(env.DB.prepare(`
    INSERT INTO staff_team_membership
      (id, staff_profile_id, team_id, branch_id, membership_role, starts_at, ends_at, revoked_at, created_by, created_at)
    SELECT ?, p.staff_profile_id, ?, p.branch_id, 'member', ?, NULL, NULL, ?, ?
    FROM staff_team_placement_onboarding p JOIN staff_profile staff ON staff.id = p.staff_profile_id
    WHERE p.id = ? AND p.branch_id = ? AND p.status = 'reviewing' AND p.reviewed_by = ?
      AND staff.account_status = 'active' AND staff.must_change_password = 0 AND staff.deactivated_at IS NULL
  `).bind(membershipId, teamId, now, access.staff.profileId, now, placementId, branchId, access.staff.profileId));
  statements.push(env.DB.prepare(`
    INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
    SELECT ?, ?, ?, 'team_membership', ?, 'team.member.added', ?, ?
    WHERE EXISTS (SELECT 1 FROM staff_team_membership WHERE id = ? AND branch_id = ?)
  `).bind(crypto.randomUUID(), branchId, access.staff.profileId, membershipId,
    JSON.stringify({ team_id: teamId, staff_profile_id: placement.staff_profile_id, membership_role: "member", source: "approved_team_placement_request" }),
    now, membershipId, branchId));
  statements.push(env.DB.prepare(`
    UPDATE staff_team_placement_onboarding
    SET status = 'approved', assigned_team_id = ?, updated_at = ?
    WHERE id = ? AND branch_id = ? AND status = 'reviewing' AND reviewed_by = ?
      AND EXISTS (SELECT 1 FROM staff_team_membership WHERE id = ? AND team_id = ?)
  `).bind(teamId, now, placementId, branchId, access.staff.profileId, membershipId, teamId));
  statements.push(env.DB.prepare(`
    INSERT INTO staff_team_placement_audit (id, request_id, branch_id, actor_profile_id, action, metadata, created_at)
    SELECT ?, ?, ?, ?, 'approved', ?, ?
    WHERE EXISTS (SELECT 1 FROM staff_team_placement_onboarding WHERE id = ? AND branch_id = ? AND status = 'approved' AND assigned_team_id = ?)
  `).bind(auditId, placementId, branchId, access.staff.profileId,
    JSON.stringify({ team_id: teamId, membership_id: membershipId, created_team: createTeam }), now, placementId, branchId, teamId));

  try {
    const results = await env.DB.batch(statements);
    const membershipStatementIndex = createTeam ? 3 : 1;
    const finalStateIndex = statements.length - 2;
    const auditIndex = statements.length - 1;
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[membershipStatementIndex]?.meta?.changes ?? 0) !== 1 ||
        (results[finalStateIndex]?.meta?.changes ?? 0) !== 1 ||
        (results[auditIndex]?.meta?.changes ?? 0) !== 1) {
      return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_REVIEW_CONFLICT" } }, requestId, origin);
    }
  } catch {
    return json(409, { ok: false, error: { code: "TEAM_PLACEMENT_APPROVAL_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: { id: placementId, status: "approved", assigned_team_id: teamId, membership_id: membershipId } }, requestId, origin);
}


async function handleTeamHandover(
  request: Request, env: Env, sourceTeamId: string, requestId: string, origin?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (branchIds.length !== 1 || !isUuidValue(branchId) || !isUuidValue(sourceTeamId)) {
    return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  }
  const access = await authorizeRequestCapability(request, env, "team.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId || access.decision.scopeMode !== "branch") {
    return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return json(parsed.status, { ok: false, error: { code: parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  if (!isPlainObject(parsed.value) ||
      Object.keys(parsed.value).some((key) => !["target_team_id", "reason", "confirm_end_memberships"].includes(key))) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
  }
  const body = parsed.value;
  const targetTeamId = typeof body.target_team_id === "string" ? body.target_team_id.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!isUuidValue(targetTeamId) || targetTeamId === sourceTeamId ||
      reason.length < 10 || reason.length > 500 || body.confirm_end_memberships !== true) {
    return json(422, { ok: false, error: { code: "INVALID_TEAM_HANDOVER_CONFIRMATION" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const transitionAt = new Date(Date.now() + 1000).toISOString();
  const source = await env.DB.prepare("SELECT id, name FROM team WHERE id = ? AND branch_id = ? AND is_active = 1 LIMIT 1")
    .bind(sourceTeamId, branchId).first<{ id: string; name: string }>();
  if (!source) return json(404, { ok: false, error: { code: "ACTIVE_SOURCE_TEAM_NOT_FOUND" } }, requestId, origin);
  const target = await env.DB.prepare("SELECT id, name FROM team WHERE id = ? AND branch_id = ? AND is_active = 1 LIMIT 1")
    .bind(targetTeamId, branchId).first<{ id: string; name: string }>();
  if (!target) return json(404, { ok: false, error: { code: "ACTIVE_TARGET_TEAM_NOT_FOUND" } }, requestId, origin);

  const contactCounts = await env.DB.prepare(`
    SELECT
      SUM(CASE WHEN assignment.starts_at <= ? AND (assignment.ends_at IS NULL OR assignment.ends_at > ?) THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN assignment.starts_at > ? AND (assignment.ends_at IS NULL OR assignment.ends_at > assignment.starts_at) THEN 1 ELSE 0 END) AS future_count,
      SUM(CASE WHEN assignment.starts_at <= ? AND assignment.ends_at IS NOT NULL AND assignment.ends_at > ? THEN 1 ELSE 0 END) AS scheduled_end_count
    FROM contact_assignment assignment
    JOIN contact ON contact.id = assignment.contact_id AND contact.branch_id = assignment.branch_id
    WHERE assignment.team_id = ? AND assignment.branch_id = ? AND contact.contact_status = 'active'
  `).bind(now, transitionAt, now, now, now, sourceTeamId, branchId)
    .first<{ active_count: number; future_count: number; scheduled_end_count: number }>();
  const activeContacts = Number(contactCounts?.active_count ?? 0);
  if (Number(contactCounts?.future_count ?? 0) > 0) {
    return json(409, { ok: false, error: { code: "TEAM_HAS_FUTURE_CONTACT_ASSIGNMENTS", message: "Resolve scheduled contact assignments before handing over this team." } }, requestId, origin);
  }
  if (Number(contactCounts?.scheduled_end_count ?? 0) > 0) {
    return json(409, { ok: false, error: { code: "TEAM_CONTACT_ASSIGNMENTS_ALREADY_SCHEDULED_TO_END", message: "Wait for existing contact assignments to end before handing over this team." } }, requestId, origin);
  }

  // Only explicitly team-owned tasks move with the team. Individually
  // assigned tasks remain accountable to their named staff member even when
  // the related contact assignment changes teams.
  const taskCounts = await env.DB.prepare(`
    SELECT COUNT(*) AS count FROM followup_task task
    WHERE task.branch_id = ? AND task.team_id = ?
      AND task.status IN ('open','in_progress')
  `).bind(branchId, sourceTeamId).first<{ count: number }>();
  const activeTasks = Number(taskCounts?.count ?? 0);

  const eventCounts = await env.DB.prepare(`
    SELECT
      SUM(CASE WHEN assignment.starts_at <= ? AND (assignment.ends_at IS NULL OR assignment.ends_at > ?) THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN assignment.starts_at > ? AND (assignment.ends_at IS NULL OR assignment.ends_at > assignment.starts_at) THEN 1 ELSE 0 END) AS future_count,
      SUM(CASE WHEN assignment.starts_at <= ? AND assignment.ends_at > ? AND assignment.ends_at <= ? THEN 1 ELSE 0 END) AS ending_during_transition
    FROM event_team_assignment assignment
    JOIN event ON event.id = assignment.event_id AND event.branch_id = assignment.branch_id
    WHERE assignment.team_id = ? AND assignment.branch_id = ?
      AND assignment.revoked_at IS NULL AND event.status <> 'cancelled' AND event.ends_at > ?
  `).bind(now, transitionAt, now, now, now, transitionAt, sourceTeamId, branchId, now)
    .first<{ active_count: number; future_count: number; ending_during_transition: number }>();
  const activeEvents = Number(eventCounts?.active_count ?? 0);
  if (Number(eventCounts?.future_count ?? 0) > 0) {
    return json(409, { ok: false, error: { code: "TEAM_HAS_FUTURE_EVENT_ASSIGNMENTS", message: "Resolve scheduled event responsibilities before handing over this team." } }, requestId, origin);
  }
  if (Number(eventCounts?.ending_during_transition ?? 0) > 0) {
    return json(409, { ok: false, error: { code: "TEAM_EVENT_ASSIGNMENTS_ENDING", message: "Some event responsibilities are due to end now. Retry the handover after they expire." } }, requestId, origin);
  }

  if (activeContacts > 0) {
    const contactAccess = await authorizeRequestCapability(request, env, "contacts.assign");
    if (contactAccess.state !== "authorized" || contactAccess.activeBranch.branchId !== branchId ||
        contactAccess.decision.scopeMode !== "branch") {
      return json(403, { ok: false, error: { code: "BRANCH_CONTACT_ASSIGNMENT_PERMISSION_REQUIRED" } }, requestId, origin);
    }
    const eligible = await env.DB.prepare(`
      SELECT target_team.id FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ? AND target_team.is_active = 1
        AND ${contactTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
      LIMIT 1
    `).bind(targetTeamId, branchId, now, now, now, now).first<{ id: string }>();
    if (!eligible) return json(409, { ok: false, error: { code: "TARGET_TEAM_NOT_READY_FOR_CONTACTS" } }, requestId, origin);

    const conflicting = await env.DB.prepare(`
      SELECT 1 FROM contact_assignment source_assignment
      JOIN contact_assignment target_assignment
        ON target_assignment.contact_id = source_assignment.contact_id
       AND target_assignment.branch_id = source_assignment.branch_id
       AND target_assignment.team_id = ?
       AND (target_assignment.ends_at IS NULL OR target_assignment.ends_at > ?)
      WHERE source_assignment.team_id = ? AND source_assignment.branch_id = ?
        AND source_assignment.starts_at <= ? AND (source_assignment.ends_at IS NULL OR source_assignment.ends_at > ?)
      LIMIT 1
    `).bind(targetTeamId, now, sourceTeamId, branchId, now, now).first<{ 1: number }>();
    if (conflicting) return json(409, { ok: false, error: { code: "TARGET_TEAM_ALREADY_ASSIGNED_TO_CONTACT" } }, requestId, origin);
  }

  if (activeTasks > 0) {
    const followupAccess = await authorizeRequestCapability(request, env, "followup.assign");
    if (followupAccess.state !== "authorized" || followupAccess.activeBranch.branchId !== branchId ||
        followupAccess.decision.scopeMode !== "branch") {
      return json(403, { ok: false, error: { code: "BRANCH_FOLLOWUP_ASSIGNMENT_PERMISSION_REQUIRED" } }, requestId, origin);
    }
    const eligible = await env.DB.prepare(`
      SELECT target_team.id FROM team target_team
      WHERE target_team.id = ? AND target_team.branch_id = ? AND target_team.is_active = 1
        AND ${followupTeamTargetEligibilitySql("target_team", "target_team.branch_id")}
      LIMIT 1
    `).bind(targetTeamId, branchId, now, now, now, now).first<{ id: string }>();
    if (!eligible) return json(409, { ok: false, error: { code: "TARGET_TEAM_NOT_READY_FOR_FOLLOWUP" } }, requestId, origin);
  }

  if (activeEvents > 0) {
    const eventAccess = await authorizeRequestCapability(request, env, "events.manage");
    if (eventAccess.state !== "authorized" || eventAccess.activeBranch.branchId !== branchId ||
        eventAccess.decision.scopeMode !== "branch") {
      return json(403, { ok: false, error: { code: "BRANCH_EVENT_ASSIGNMENT_PERMISSION_REQUIRED" } }, requestId, origin);
    }
    const targetHasActiveMembers = await env.DB.prepare(`
      SELECT 1
      FROM staff_team_membership membership
      JOIN staff_profile staff ON staff.id = membership.staff_profile_id
      WHERE membership.team_id = ? AND membership.branch_id = ?
        AND membership.membership_role IN ('member','leader')
        AND membership.starts_at <= ? AND (membership.ends_at IS NULL OR membership.ends_at > ?)
        AND membership.revoked_at IS NULL
        AND staff.account_status = 'active' AND staff.deactivated_at IS NULL
      LIMIT 1
    `).bind(targetTeamId, branchId, now, now).first<{ 1: number }>();
    if (!targetHasActiveMembers) {
      return json(409, { ok: false, error: { code: "TARGET_TEAM_HAS_NO_ACTIVE_MEMBERS_FOR_EVENTS" } }, requestId, origin);
    }
  }

  const memberCounts = await env.DB.prepare(`
    SELECT COUNT(*) AS count FROM staff_team_membership
    WHERE team_id = ? AND branch_id = ? AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > ?)
  `).bind(sourceTeamId, branchId, now).first<{ count: number }>();
  const activeMembers = Number(memberCounts?.count ?? 0);

  const actorProfileId = access.staff.profileId;
  const actorUserId = access.staff.userId;
  const statements: D1PreparedStatement[] = [];
  if (activeContacts > 0) {
    statements.push(env.DB.prepare(`
      UPDATE contact_assignment
      SET ends_at = ?, ended_by = ?, reason = ?
      WHERE team_id = ? AND branch_id = ? AND starts_at <= ?
        AND ends_at IS NULL
        AND EXISTS (
          SELECT 1 FROM contact c WHERE c.id = contact_assignment.contact_id
            AND c.branch_id = contact_assignment.branch_id AND c.contact_status = 'active'
        )
    `).bind(transitionAt, actorUserId, reason, sourceTeamId, branchId, now));
    statements.push(env.DB.prepare(`
      INSERT INTO contact_assignment
        (id, contact_id, branch_id, assignee_user_id, team_id, assigned_by, starts_at, reason, created_at)
      SELECT lower(hex(randomblob(16))), old_assignment.contact_id, old_assignment.branch_id,
             NULL, ?, ?, ?, ?, ?
      FROM contact_assignment old_assignment
      JOIN contact c ON c.id = old_assignment.contact_id AND c.branch_id = old_assignment.branch_id
      WHERE old_assignment.team_id = ? AND old_assignment.branch_id = ?
        AND old_assignment.ends_at = ? AND old_assignment.ended_by = ?
        AND old_assignment.reason = ? AND c.contact_status = 'active'
    `).bind(targetTeamId, actorUserId, transitionAt, reason, now, sourceTeamId, branchId, transitionAt, actorUserId, reason));
  }

  if (activeTasks > 0) {
    statements.push(env.DB.prepare(`
      INSERT INTO followup_task_event
        (id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at)
      SELECT lower(hex(randomblob(16))), task.id, ?, 'reassigned', task.status, task.status,
             json_object(
               'previous_assignee_user_id', task.assignee_user_id,
               'previous_team_id', task.team_id,
               'team_id', ?,
               'handover_from_team_id', ?,
               'reason', ?,
               'source', 'team_handover'
             ), ?
      FROM followup_task task
      WHERE task.branch_id = ? AND task.team_id = ?
        AND task.status IN ('open','in_progress')
    `).bind(actorUserId, targetTeamId, sourceTeamId, reason, transitionAt,
      branchId, sourceTeamId));
    statements.push(env.DB.prepare(`
      UPDATE followup_task
      SET assignee_user_id = NULL, team_id = ?, updated_at = ?
      WHERE branch_id = ? AND team_id = ?
        AND status IN ('open','in_progress')
    `).bind(targetTeamId, transitionAt, branchId, sourceTeamId));
  }

  if (activeEvents > 0) {
    statements.push(env.DB.prepare(`
      UPDATE event_team_assignment
      SET revoked_at = CASE WHEN starts_at > ? THEN starts_at ELSE ? END
      WHERE team_id = ? AND branch_id = ? AND revoked_at IS NULL
        AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)
        AND event_id IN (
          SELECT id FROM event WHERE branch_id = ? AND status <> 'cancelled' AND ends_at > ?
        )
    `).bind(transitionAt, transitionAt, sourceTeamId, branchId, now, transitionAt, branchId, now));
    statements.push(env.DB.prepare(`
      INSERT INTO event_team_assignment
        (id, event_id, branch_id, team_id, assignment_role, assigned_by, starts_at, ends_at, revoked_at, created_at)
      SELECT lower(hex(randomblob(16))), old_assignment.event_id, old_assignment.branch_id,
             ?, old_assignment.assignment_role, ?, 
             CASE WHEN old_assignment.starts_at > ? THEN old_assignment.starts_at ELSE ? END,
             old_assignment.ends_at, NULL, ?
      FROM event_team_assignment old_assignment
      JOIN event ON event.id = old_assignment.event_id AND event.branch_id = old_assignment.branch_id
      WHERE old_assignment.team_id = ? AND old_assignment.branch_id = ?
        AND old_assignment.revoked_at = CASE WHEN old_assignment.starts_at > ? THEN old_assignment.starts_at ELSE ? END
        AND event.status <> 'cancelled' AND event.ends_at > ?
        AND (old_assignment.ends_at IS NULL OR old_assignment.ends_at >
          CASE WHEN old_assignment.starts_at > ? THEN old_assignment.starts_at ELSE ? END)
        AND NOT EXISTS (
          SELECT 1 FROM event_team_assignment existing
          WHERE existing.event_id = old_assignment.event_id AND existing.branch_id = old_assignment.branch_id
            AND existing.team_id = ? AND existing.assignment_role = old_assignment.assignment_role
            AND existing.revoked_at IS NULL
            AND existing.starts_at < COALESCE(old_assignment.ends_at, '9999-12-31T23:59:59.999Z')
            AND COALESCE(existing.ends_at, '9999-12-31T23:59:59.999Z') >
              CASE WHEN old_assignment.starts_at > ? THEN old_assignment.starts_at ELSE ? END
        )
    `).bind(targetTeamId, actorUserId, transitionAt, transitionAt, now, sourceTeamId, branchId,
      transitionAt, transitionAt, now, transitionAt, transitionAt, targetTeamId, transitionAt, transitionAt));
  }

  if (activeMembers > 0) {
    statements.push(env.DB.prepare(`
      UPDATE staff_team_membership
      SET revoked_at = CASE WHEN starts_at > ? THEN starts_at ELSE ? END
      WHERE team_id = ? AND branch_id = ? AND revoked_at IS NULL
        AND (ends_at IS NULL OR ends_at > ?)
    `).bind(transitionAt, transitionAt, sourceTeamId, branchId, now));
    statements.push(env.DB.prepare(`
      INSERT INTO team_management_audit
        (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
      SELECT lower(hex(randomblob(16))), ?, ?, 'team_membership', membership.id,
             'team.member.revoked', json_object('team_id', ?, 'source', 'team_handover'), ?
      FROM staff_team_membership membership
      WHERE membership.team_id = ? AND membership.branch_id = ?
        AND membership.revoked_at = CASE WHEN membership.starts_at > ? THEN membership.starts_at ELSE ? END
        AND (membership.ends_at IS NULL OR membership.ends_at > ?)
    `).bind(branchId, actorProfileId, sourceTeamId, transitionAt, sourceTeamId, branchId, transitionAt, transitionAt, now));
  }

  const teamAuditId = crypto.randomUUID();
  statements.push(env.DB.prepare(`
    INSERT INTO team_management_audit
      (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
    SELECT ?, ?, ?, 'team', ?, 'team.handover_deactivated',
           json_object('source', 'team_handover', 'target_team_id', ?, 'target_team_name', ?,
                       'reason', ?, 'contacts_transferred', ?,
                       'followup_tasks_transferred', ?, 'event_responsibilities_transferred', ?,
                       'memberships_ended', ?), ?
    WHERE EXISTS (SELECT 1 FROM team WHERE id = ? AND branch_id = ? AND is_active = 1)
  `).bind(teamAuditId, branchId, actorProfileId, sourceTeamId, targetTeamId, target.name,
    reason, activeContacts, activeTasks, activeEvents, activeMembers, transitionAt, sourceTeamId, branchId));
  statements.push(env.DB.prepare(`
    UPDATE team SET is_active = 0, updated_at = ?
    WHERE id = ? AND branch_id = ? AND is_active = 1
  `).bind(transitionAt, sourceTeamId, branchId));

  try {
    const results = await env.DB.batch(statements);
    const failedStatementIndex = results.findIndex((result) => !result.success);
    if (failedStatementIndex >= 0) {
      const failedResult = results[failedStatementIndex] as { error?: string };
      throw new Error(`TEAM_HANDOVER_BATCH_FAILED:${failedStatementIndex}:${failedResult.error ?? "unknown"}`);
    }
    const inactive = await env.DB.prepare("SELECT id FROM team WHERE id = ? AND branch_id = ? AND is_active = 0 LIMIT 1")
      .bind(sourceTeamId, branchId).first<{ id: string }>();
    const audit = await env.DB.prepare("SELECT id FROM team_management_audit WHERE id = ? AND branch_id = ? LIMIT 1")
      .bind(teamAuditId, branchId).first<{ id: string }>();
    if (!inactive || !audit) return json(409, { ok: false, error: { code: "TEAM_HANDOVER_NOT_COMPLETED" } }, requestId, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("TEAM_HAS_ACTIVE_MEMBERS")) return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_MEMBERS" } }, requestId, origin);
    if (message.includes("TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS")) return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS" } }, requestId, origin);
    if (message.includes("TEAM_HAS_ACTIVE_FOLLOWUP_TASKS")) return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS" } }, requestId, origin);
    if (message.includes("TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS")) return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS" } }, requestId, origin);
    if (message.includes("TEAM_HANDOVER_TARGET_NOT_ACTIVE")) return json(409, { ok: false, error: { code: "TEAM_HANDOVER_TARGET_NOT_ACTIVE", message: "The destination team was deactivated during handover. No changes were committed; choose another active team." } }, requestId, origin);
    if (message.includes("CONTACT_ASSIGNMENT_END_METADATA_REQUIRED") || message.includes("CONTACT_ASSIGNMENT_END_NOT_AUTHORIZED")) {
      return json(403, { ok: false, error: { code: "CONTACT_ASSIGNMENT_HANDOVER_NOT_AUTHORIZED" } }, requestId, origin);
    }
    const localAcceptanceRequest = ["127.0.0.1", "localhost"].includes(new URL(request.url).hostname);
    console.error(JSON.stringify({
      event: "TEAM_HANDOVER_FAILED",
      request_id: requestId,
      error_type: error instanceof Error ? error.name : "unknown",
      error_message: localAcceptanceRequest ? message.slice(0, 240) : undefined,
    }));
    return json(409, { ok: false, error: { code: "TEAM_HANDOVER_CONFLICT" } }, requestId, origin);
  }

  return json(200, {
    ok: true,
    data: {
      id: sourceTeamId, deactivated: true, target_team_id: targetTeamId,
      transferred: { contacts: activeContacts, followup_tasks: activeTasks, event_responsibilities: activeEvents },
      ended_memberships: activeMembers,
      completed_at: transitionAt,
    },
  }, requestId, origin);
}

async function handleTeamSoftDelete(
  request: Request,
  env: Env,
  teamId: string,
  requestId: string,
  origin: string | undefined,
): Promise<Response> {
  const url = new URL(request.url);
  const branchIds = url.searchParams.getAll("branch_id");
  const branchId = branchIds[0] ?? "";
  if (branchIds.length !== 1 || !isUuidValue(branchId) || !isUuidValue(teamId)) {
    return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  }

  const access = await authorizeRequestCapability(request, env, "team.manage");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId || access.decision.scopeMode !== "branch") {
    return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return json(parsed.status, { ok: false, error: { code: parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  if (!isPlainObject(parsed.value) ||
      Object.keys(parsed.value).some((key) => !["reason", "confirmation"].includes(key))) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);
  }
  const reason = typeof parsed.value.reason === "string" ? parsed.value.reason.trim() : "";
  if (reason.length < 10 || reason.length > 500) {
    return json(422, { ok: false, error: { code: "INVALID_DELETION_REASON" } }, requestId, origin);
  }

  const current = await env.DB.prepare(
    "SELECT id, name, is_active, deleted_at FROM team WHERE id = ? AND branch_id = ? LIMIT 1",
  ).bind(teamId, branchId).first<{ id: string; name: string; is_active: number; deleted_at: string | null }>();
  if (!current) return json(404, { ok: false, error: { code: "TEAM_NOT_FOUND" } }, requestId, origin);
  if (current.deleted_at) {
    return json(200, { ok: true, data: { id: teamId, deleted: true, already_deleted: true, deleted_at: current.deleted_at } }, requestId, origin);
  }
  if (parsed.value.confirmation !== current.name) {
    return json(422, { ok: false, error: { code: "TEAM_DELETE_CONFIRMATION_MISMATCH" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const actorProfileId = access.staff.profileId;
  const auditId = crypto.randomUUID();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE team
        SET is_active = 0, deleted_at = ?, deleted_by_profile_id = ?, updated_at = ?
        WHERE id = ? AND branch_id = ? AND deleted_at IS NULL
      `).bind(now, actorProfileId, now, teamId, branchId),
      env.DB.prepare(`
        INSERT INTO team_management_audit
          (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
        SELECT ?, ?, ?, 'team', ?, 'team.deleted', ?, ?
        WHERE EXISTS (
          SELECT 1 FROM team
          WHERE id = ? AND branch_id = ? AND deleted_at = ? AND deleted_by_profile_id = ?
        )
      `).bind(
        auditId, branchId, actorProfileId, teamId,
        JSON.stringify({ reason, deletion_mode: "soft_delete", historical_records_preserved: true }),
        now, teamId, branchId, now, actorProfileId,
      ),
    ]);
    if (results.some((item) => !item.success) ||
        (results[0]?.meta?.changes ?? 0) !== 1 ||
        (results[1]?.meta?.changes ?? 0) !== 1) {
      return json(409, { ok: false, error: { code: "TEAM_DELETE_CONFLICT" } }, requestId, origin);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("TEAM_DELETE_HAS_ACTIVE_MEMBERS") || message.includes("TEAM_HAS_ACTIVE_MEMBERS")) {
      return json(409, { ok: false, error: { code: "TEAM_DELETE_HAS_ACTIVE_MEMBERS" } }, requestId, origin);
    }
    if (message.includes("TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS") || message.includes("TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS" } }, requestId, origin);
    }
    if (message.includes("TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS") || message.includes("TEAM_HAS_ACTIVE_FOLLOWUP_TASKS")) {
      return json(409, { ok: false, error: { code: "TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS" } }, requestId, origin);
    }
    if (message.includes("TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS") || message.includes("TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS" } }, requestId, origin);
    }
    const localAcceptanceRequest = ["127.0.0.1", "localhost"].includes(url.hostname);
    console.error(JSON.stringify({
      event: "TEAM_SOFT_DELETE_FAILED",
      request_id: requestId,
      error_type: error instanceof Error ? error.name : "unknown",
      error_message: localAcceptanceRequest ? message.slice(0, 240) : undefined,
    }));
    return json(409, { ok: false, error: { code: "TEAM_DELETE_CONFLICT" } }, requestId, origin);
  }

  return json(200, {
    ok: true,
    data: { id: teamId, deleted: true, deleted_at: now, historical_records_preserved: true },
  }, requestId, origin);
}

async function handleTeamOperationsMutation(
  request: Request,
  env: Env,
  requestId: string,
  origin: string | undefined,
): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean).slice(2);
  const isCreate = segments.length === 1 && segments[0] === "teams" && request.method === "POST";
  const isUpdate = segments.length === 2 && segments[0] === "teams" && request.method === "PATCH";
  if (!isCreate && !isUpdate) {
    return json(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, requestId, origin);
  }

  const bodyResult = await readJsonBody(request);
  if (!bodyResult.ok) {
    return json(bodyResult.status, { ok: false, error: { code: bodyResult.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  if (!isPlainObject(bodyResult.value)) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required." } }, requestId, origin);
  }
  const body = bodyResult.value;
  const allowedKeys = isCreate ? ["branch_id", "name", "description"] : ["name", "description", "is_active"];
  if (Object.keys(body).length === 0 || Object.keys(body).some((key) => !allowedKeys.includes(key))) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "The request contains missing or unsupported fields." } }, requestId, origin);
  }

  const queryBranchIds = url.searchParams.getAll("branch_id");
  const branchId = isCreate ? body.branch_id : queryBranchIds[0];
  if (
    !isUuidValue(branchId) ||
    (isCreate && (url.search || Object.hasOwn(body, "branch_id") === false)) ||
    (isUpdate && queryBranchIds.length !== 1)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_QUERY" } }, requestId, origin);
  }

  const capability = "team.manage";
  const access = await authorizeRequestCapability(request, env, capability);
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  if (access.activeBranch.branchId !== branchId) {
    return json(403, { ok: false, error: { code: "BRANCH_SCOPE_MISMATCH" } }, requestId, origin);
  }

  const name = Object.hasOwn(body, "name") ? parseTeamName(body.name) : undefined;
  if (Object.hasOwn(body, "name") && name === null) {
    return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "Name must contain 2 to 160 characters." } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const actorProfileId = access.staff.profileId;
  const recordId = isCreate ? crypto.randomUUID() : segments[1];
  if (!isUuidValue(recordId)) {
    return json(400, { ok: false, error: { code: "INVALID_RESOURCE_ID" } }, requestId, origin);
  }

  try {
    if (isCreate) {
        const description = parseTeamDescription(body.description);
        if (description === undefined || name === undefined) {
          return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid team name or description." } }, requestId, origin);
        }
        const auditId = crypto.randomUUID();
        const results = await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO team (id, branch_id, name, description, is_active, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?)
          `).bind(recordId, branchId, name, description, now, now),
          env.DB.prepare(`
            INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
            VALUES (?, ?, ?, 'team', ?, 'team.created', ?, ?)
          `).bind(auditId, branchId, actorProfileId, recordId, JSON.stringify({ name }), now),
        ]);
        if (results.some((result) => !result.success)) throw new Error("TEAM_CREATE_FAILED");
        return json(201, { ok: true, data: { id: recordId, branch_id: branchId, name, description, is_active: true, created_at: now, updated_at: now } }, requestId, origin);
    }

    const table = "team";
    const current = await env.DB.prepare(`SELECT id, deleted_at FROM ${table} WHERE id = ? AND branch_id = ? LIMIT 1`)
      .bind(recordId, branchId).first<{ id: string; deleted_at: string | null }>();
    if (!current) return json(404, { ok: false, error: { code: "TEAM_NOT_FOUND" } }, requestId, origin);
    if (current.deleted_at) return json(409, { ok: false, error: { code: "TEAM_ALREADY_DELETED" } }, requestId, origin);

    const updates: Array<{ column: string; value: unknown }> = [];
    if (Object.hasOwn(body, "name")) {
      if (name === undefined || name === null) return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid name." } }, requestId, origin);
      updates.push({ column: "name", value: name });
    }
    if (Object.hasOwn(body, "description")) {
      const description = parseTeamDescription(body.description);
      if (description === undefined) return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid description." } }, requestId, origin);
      updates.push({ column: "description", value: description });
    }
    if (Object.hasOwn(body, "is_active")) {
      if (typeof body.is_active !== "boolean") return json(422, { ok: false, error: { code: "VALIDATION_ERROR", message: "is_active must be a boolean." } }, requestId, origin);
      updates.push({ column: "is_active", value: body.is_active ? 1 : 0 });
    }
    if (updates.length === 0) return json(422, { ok: false, error: { code: "VALIDATION_ERROR" } }, requestId, origin);

    const setClause = updates.map((item) => `${item.column} = ?`).join(", ");
    const values = updates.map((item) => item.value);
    const auditId = crypto.randomUUID();
    const targetType = "team";
    const action = "team.updated";
    const auditMetadata = JSON.stringify({ changed_fields: updates.map((item) => item.column) });
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE ${table} SET ${setClause}, updated_at = ? WHERE id = ? AND branch_id = ?`)
        .bind(...values, now, recordId, branchId),
      env.DB.prepare(`
        INSERT INTO team_management_audit (id, branch_id, actor_profile_id, target_type, target_id, action, metadata, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(auditId, branchId, actorProfileId, targetType, recordId, action, auditMetadata, now),
    ]);
    if (results.some((result) => !result.success)) throw new Error("TEAM_UPDATE_FAILED");

    const updated = await env.DB.prepare(`SELECT id, branch_id, name, description, is_active, created_at, updated_at FROM ${table} WHERE id = ? AND branch_id = ? LIMIT 1`)
      .bind(recordId, branchId).first<Record<string, unknown>>();
    if (!updated) return json(404, { ok: false, error: { code: "TEAM_NOT_FOUND" } }, requestId, origin);
    return json(200, { ok: true, data: { ...updated, is_active: Boolean(updated.is_active) } }, requestId, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS" } }, requestId, origin);
    }
    if (message.includes("TEAM_HAS_ACTIVE_FOLLOWUP_TASKS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS" } }, requestId, origin);
    }
    if (message.includes("TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS")) {
      return json(409, { ok: false, error: { code: "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS" } }, requestId, origin);
    }
    const conflict = message.includes("UNIQUE") || message.includes("constraint");
    return json(conflict ? 409 : 500, {
      ok: false,
      error: { code: conflict ? "TEAM_CONFLICT" : "TEAM_OPERATION_FAILED" },
    }, requestId, origin);
  }
}


async function eventOperationContext(request: Request, env: Env, branchId: string, eventId: string, requestId: string, origin?: string) {
  const context=await resolveStaffContext(request,env);
  if(context.state!=="authenticated") return {response:mapCapabilityFailure(context.state,requestId,origin)} as const;
  if(!context.activeBranch||context.activeBranch.branchId!==branchId) return {response:json(403,{ok:false,error:{code:"BRANCH_NOT_AUTHORIZED"}},requestId,origin)} as const;
  const event=await env.DB.prepare("SELECT id,branch_id,title,starts_at,ends_at,status,visibility FROM event WHERE id=? AND branch_id=?").bind(eventId,branchId).first<Record<string,unknown>>();
  if(!event) return {response:json(404,{ok:false,error:{code:"EVENT_NOT_FOUND"}},requestId,origin)} as const;
  return {context,event} as const;
}

function eventHasScopedGrant(
  context: Extract<Awaited<ReturnType<typeof resolveStaffContext>>, {state:"authenticated"}>,
  code: string,
  scopeMode: string,
): boolean {
  return !!context.activeBranch?.capabilities.some(grant => grant.code===code && grant.scopeMode===scopeMode);
}

async function eventAssignmentAllows(env:Env,context:Extract<Awaited<ReturnType<typeof resolveStaffContext>>,{state:"authenticated"}>,eventId:string,branchId:string,now:string):Promise<boolean>{
  const branchGrant=context.activeBranch?.capabilities.some(c=>
    c.code==="events.manage"&&c.scopeMode==="branch"
  );
  if(branchGrant) return true;
  const staffRoles=["owner","organizer","checkin"];
  const staffMarks=staffRoles.map(()=>"?").join(",");
  const staff=await env.DB.prepare(`SELECT 1 AS allowed FROM event_staff_assignment
    WHERE event_id=? AND branch_id=? AND staff_auth_user_id=? AND assignment_role IN (${staffMarks})
      AND revoked_at IS NULL AND starts_at<=? AND (ends_at IS NULL OR ends_at>?) LIMIT 1`)
    .bind(eventId,branchId,context.staff.userId,...staffRoles,now,now).first<{allowed:number}>();
  if(staff) return true;
  const teamRoles=["organizer","ushering"];
  const teamMarks=teamRoles.map(()=>"?").join(",");
  const team=await env.DB.prepare(`SELECT 1 AS allowed FROM event_team_assignment eta
    JOIN staff_team_membership stm ON stm.team_id=eta.team_id AND stm.branch_id=eta.branch_id
    WHERE eta.event_id=? AND eta.branch_id=? AND stm.staff_profile_id=?
      AND eta.assignment_role IN (${teamMarks}) AND eta.revoked_at IS NULL AND stm.revoked_at IS NULL
      AND eta.starts_at<=? AND (eta.ends_at IS NULL OR eta.ends_at>?)
      AND stm.starts_at<=? AND (stm.ends_at IS NULL OR stm.ends_at>?) LIMIT 1`)
    .bind(eventId,branchId,context.staff.profileId,...teamRoles,now,now,now,now).first<{allowed:number}>();
  return !!team;
}
async function eventDigest(value:unknown):Promise<Uint8Array>{
  const bytes=new TextEncoder().encode(JSON.stringify(value,Object.keys(value as object).sort()));
  return new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
}
async function eventReceiptReplay(env:Env,eventId:string,operation:string,key:string,digest:Uint8Array,requestId:string,origin?:string){
  const receipt=await env.DB.prepare("SELECT resource_type,resource_id,response_status,hex(request_digest) AS request_digest_hex FROM event_idempotency_receipt WHERE event_id=? AND operation=? AND idempotency_key=?")
    .bind(eventId,operation,key).first<{resource_type:string;resource_id:string;response_status:number;request_digest_hex:string}>();
  if(!receipt) return null;
  if(!digestBytesEqual(receipt.request_digest_hex,digest)) return json(409,{ok:false,error:{code:"IDEMPOTENCY_KEY_REUSED"}},requestId,origin);
  return receipt;
}
const EVENT_MEDIA_URL_TTL_SECONDS=900;
function base64Url(bytes:Uint8Array):string{
  let binary="";
  for(const byte of bytes) binary+=String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
async function eventMediaHmacKey(env:Env):Promise<CryptoKey>{
  if(!env.BETTER_AUTH_SECRET||env.BETTER_AUTH_SECRET.length<32) throw new Error("EVENT_MEDIA_SIGNING_UNAVAILABLE");
  return crypto.subtle.importKey("raw",new TextEncoder().encode(env.BETTER_AUTH_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}
async function signedEventMediaUrl(request:Request,env:Env,key:string):Promise<string>{
  const expires=Math.floor(Date.now()/1000)+EVENT_MEDIA_URL_TTL_SECONDS;
  const payload=key+"|"+expires;
  const signature=new Uint8Array(await crypto.subtle.sign("HMAC",await eventMediaHmacKey(env),new TextEncoder().encode(payload)));
  const url=new URL("/api/v1/event-media/"+encodeURIComponent(key),request.url);
  url.searchParams.set("expires",String(expires));
  url.searchParams.set("sig",base64Url(signature));
  return url.toString();
}
async function serveSignedEventMedia(request:Request,env:Env,requestId:string,origin?:string):Promise<Response>{
  if(request.method!=="GET"&&request.method!=="HEAD") return json(405,{ok:false,error:{code:"METHOD_NOT_ALLOWED"}},requestId,origin);
  const url=new URL(request.url);
  const encodedKey=url.pathname.slice("/api/v1/event-media/".length);
  let key:string;
  try{key=decodeURIComponent(encodedKey);}catch{return json(404,{ok:false,error:{code:"EVENT_MEDIA_NOT_FOUND"}},requestId,origin);}
  const expiresRaw=url.searchParams.get("expires")??"";
  const signatureRaw=url.searchParams.get("sig")??"";
  const expires=Number(expiresRaw);
  if(!/^events\/[A-Za-z0-9-]{1,64}\/[A-Za-z0-9-]{1,64}\/[A-Za-z0-9-]{1,80}\.(png|jpg|webp)$/.test(key)||
    !Number.isSafeInteger(expires)||expires<=Math.floor(Date.now()/1000)||expires>Math.floor(Date.now()/1000)+EVENT_MEDIA_URL_TTL_SECONDS+30||
    !/^[A-Za-z0-9_-]{43}$/.test(signatureRaw)||[...url.searchParams.keys()].some(k=>k!=="expires"&&k!=="sig")){
    return json(403,{ok:false,error:{code:"EVENT_MEDIA_URL_INVALID_OR_EXPIRED"}},requestId,origin);
  }
  const signature=Uint8Array.from(atob(signatureRaw.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));
  const valid=await crypto.subtle.verify("HMAC",await eventMediaHmacKey(env),signature,new TextEncoder().encode(key+"|"+expires));
  if(!valid) return json(403,{ok:false,error:{code:"EVENT_MEDIA_URL_INVALID_OR_EXPIRED"}},requestId,origin);
  const stored=await env.EVENT_MEDIA.getWithMetadata<ArrayBuffer,{contentType?:string}>(key,{type:"arrayBuffer"});
  if(!stored.value) return json(404,{ok:false,error:{code:"EVENT_MEDIA_NOT_FOUND"}},requestId,origin);
  const type=stored.metadata?.contentType;
  if(type!=="image/png"&&type!=="image/jpeg"&&type!=="image/webp") return json(415,{ok:false,error:{code:"EVENT_MEDIA_TYPE_INVALID"}},requestId,origin);
  const headers=new Headers({
    "Content-Type":type,
    "Content-Length":String(stored.value.byteLength),
    "Cache-Control":"private, no-store, max-age=0",
    "X-Content-Type-Options":"nosniff",
    "Content-Security-Policy":"default-src 'none'; sandbox",
    "Referrer-Policy":"no-referrer",
    "Content-Disposition":"inline",
  });
  return new Response(request.method==="HEAD"?null:stored.value,{status:200,headers});
}
async function handleEventFlyer(request:Request,env:Env,eventId:string,branchId:string,context:Extract<Awaited<ReturnType<typeof resolveStaffContext>>,{state:"authenticated"}>,requestId:string,origin?:string):Promise<Response>{
  const event=await env.DB.prepare("SELECT id,branch_id,status,visibility,flyer_key,flyer_content_type,flyer_size FROM event WHERE id=? AND branch_id=? LIMIT 1")
    .bind(eventId,branchId).first<{id:string;branch_id:string;status:string;visibility:string;flyer_key:string|null;flyer_content_type:string|null;flyer_size:number|null}>();
  if(!event) return json(404,{ok:false,error:{code:"EVENT_NOT_FOUND"}},requestId,origin);
  if(request.method==="GET"){
    if(!eventHasScopedGrant(context,"events.read","branch")&&!eventHasScopedGrant(context,"events.manage","branch"))
      return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    if(!event.flyer_key||!event.flyer_content_type) return json(404,{ok:false,error:{code:"EVENT_FLYER_NOT_FOUND"}},requestId,origin);
    try{
      const signedUrl=await signedEventMediaUrl(request,env,event.flyer_key);
      return json(200,{ok:true,data:{object_path:event.flyer_key,mime_type:event.flyer_content_type,size_bytes:event.flyer_size??0,signed_url:signedUrl,signed_url_expires_in:EVENT_MEDIA_URL_TTL_SECONDS}},requestId,origin);
    }catch{return json(503,{ok:false,error:{code:"EVENT_FLYER_SIGNING_FAILED"}},requestId,origin);}
  }
  if(request.method!=="POST") return json(405,{ok:false,error:{code:"METHOD_NOT_ALLOWED"}},requestId,origin);
  if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
  if(!((event.status==="draft"&&event.visibility==="private")||(event.status==="published"&&event.visibility==="public"))) return json(409,{ok:false,error:{code:"EVENT_NOT_EDITABLE"}},requestId,origin);
  const length=Number(request.headers.get("content-length")||0);
  if(length>5*1024*1024+65536) return json(413,{ok:false,error:{code:"EVENT_FLYER_TOO_LARGE"}},requestId,origin);
  let form:FormData;
  try{form=await request.formData();}catch{return json(400,{ok:false,error:{code:"INVALID_EVENT_FLYER_FORM"}},requestId,origin);}
  const file=form.get("file");
  if(!(file instanceof File)) return json(400,{ok:false,error:{code:"EVENT_FLYER_REQUIRED"}},requestId,origin);
  if(file.size<16||file.size>5*1024*1024) return json(413,{ok:false,error:{code:"EVENT_FLYER_SIZE_INVALID"}},requestId,origin);
  const bytes=await file.arrayBuffer(),v=new Uint8Array(bytes);
  const png=v.length>=8&&[137,80,78,71,13,10,26,10].every((n,i)=>v[i]===n);
  const jpeg=v.length>=3&&v[0]===255&&v[1]===216&&v[2]===255;
  const webp=v.length>=12&&String.fromCharCode(...v.slice(0,4))==="RIFF"&&String.fromCharCode(...v.slice(8,12))==="WEBP";
  const type=png?"image/png":jpeg?"image/jpeg":webp?"image/webp":"";
  if(!type||file.type!==type) return json(415,{ok:false,error:{code:"UNSUPPORTED_EVENT_FLYER_TYPE"}},requestId,origin);
  const ext=type==="image/png"?"png":type==="image/jpeg"?"jpg":"webp";
  const key="events/"+branchId+"/"+eventId+"/"+crypto.randomUUID()+"."+ext;
  try{await env.EVENT_MEDIA.put(key,bytes,{metadata:{contentType:type}});}
  catch{return json(503,{ok:false,error:{code:"EVENT_MEDIA_STORAGE_UNAVAILABLE"}},requestId,origin);}
  let signedUrl:string;
  try{signedUrl=await signedEventMediaUrl(request,env,key);}
  catch{await env.EVENT_MEDIA.delete(key).catch(()=>undefined);return json(503,{ok:false,error:{code:"EVENT_FLYER_SIGNING_FAILED"}},requestId,origin);}
  const now=new Date().toISOString();
  const updated=await env.DB.prepare("UPDATE event SET flyer_key=?,flyer_content_type=?,flyer_size=?,flyer_updated_at=?,last_modified_by=?,updated_at=? WHERE id=? AND branch_id=? AND status=? AND visibility=?")
    .bind(key,type,file.size,now,context.staff.userId,now,eventId,branchId,event.status,event.visibility).run();
  // D1's affected-row metadata can be zero even when the conditional update
  // has committed. Confirm the exact persisted object and event visibility
  // before either reporting a conflict or deleting the newly uploaded object.
  let uploadPersisted = updated.success && (updated.meta?.changes ?? 0) === 1;
  if (updated.success && !uploadPersisted) {
    const persisted = await env.DB.prepare(
      "SELECT status,visibility,flyer_key,flyer_content_type,flyer_size FROM event WHERE id=? AND branch_id=? LIMIT 1",
    ).bind(eventId,branchId).first<{
      status:string; visibility:string; flyer_key:string|null;
      flyer_content_type:string|null; flyer_size:number|null;
    }>();
    uploadPersisted = !!persisted && persisted.status===event.status &&
      persisted.visibility===event.visibility && persisted.flyer_key===key &&
      persisted.flyer_content_type===type && persisted.flyer_size===file.size;
  }
  if(!uploadPersisted){
    await env.EVENT_MEDIA.delete(key).catch(()=>undefined);
    return json(409,{ok:false,error:{code:"EVENT_CHANGED"}},requestId,origin);
  }
  if(event.flyer_key) await env.EVENT_MEDIA.delete(event.flyer_key).catch(()=>undefined);
  return json(200,{ok:true,data:{object_path:key,mime_type:type,size_bytes:file.size,signed_url:signedUrl,signed_url_expires_in:EVENT_MEDIA_URL_TTL_SECONDS}},requestId,origin);
}

async function servePublicEventFlyer(
  request: Request,
  env: Env,
  eventId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
  }
  if (!isUuidValue(eventId) || new URL(request.url).search) {
    return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  try {
    const event = await env.DB.prepare(
      "SELECT id, branch_id, ends_at, flyer_key, flyer_content_type, flyer_size " +
      "FROM event WHERE id = ? AND visibility = 'public' AND status = 'published' AND ends_at >= ? LIMIT 1",
    ).bind(eventId, now).first<{
      id: string;
      branch_id: string;
      ends_at: string;
      flyer_key: string | null;
      flyer_content_type: string | null;
      flyer_size: number | null;
    }>();
    if (!event?.flyer_key || !isUuidValue(event.branch_id) ||
        (event.flyer_content_type !== "image/png" &&
          event.flyer_content_type !== "image/jpeg" &&
          event.flyer_content_type !== "image/webp") ||
        !Number.isInteger(event.flyer_size) || (event.flyer_size ?? 0) < 16 ||
        (event.flyer_size ?? 0) > 5 * 1024 * 1024) {
      return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin);
    }

    const prefix = "events/" + event.branch_id + "/" + event.id + "/";
    const filename = event.flyer_key.startsWith(prefix) ? event.flyer_key.slice(prefix.length) : "";
    const filenameParts = filename.split(".");
    const expectedExtension = event.flyer_content_type === "image/png"
      ? "png" : event.flyer_content_type === "image/jpeg" ? "jpg" : "webp";
    if (filenameParts.length !== 2 || !isUuidValue(filenameParts[0]) ||
        filenameParts[1].toLowerCase() !== expectedExtension) {
      return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin);
    }

    const stored = await env.EVENT_MEDIA.getWithMetadata<ArrayBuffer, { contentType?: string }>(
      event.flyer_key, { type: "arrayBuffer" },
    );
    if (!stored.value || stored.metadata?.contentType !== event.flyer_content_type ||
        stored.value.byteLength !== event.flyer_size) {
      return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin);
    }

    // Revalidate publication and the exact object key after KV read. A flyer
    // withdrawn or replaced while this request is in flight is never returned.
    const current = await env.DB.prepare(
      "SELECT flyer_key, flyer_content_type, flyer_size FROM event " +
      "WHERE id = ? AND branch_id = ? AND visibility = 'public' " +
      "AND status = 'published' AND ends_at >= ? LIMIT 1",
    ).bind(eventId, event.branch_id, new Date().toISOString()).first<{
      flyer_key: string | null;
      flyer_content_type: string | null;
      flyer_size: number | null;
    }>();
    if (!current || current.flyer_key !== event.flyer_key ||
        current.flyer_content_type !== event.flyer_content_type ||
        current.flyer_size !== event.flyer_size) {
      return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin);
    }

    const headers = new Headers({
      "Content-Type": event.flyer_content_type,
      "Content-Length": String(stored.value.byteLength),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Referrer-Policy": "no-referrer",
      "Content-Disposition": "inline",
      "X-Request-Id": requestId,
    });
    return new Response(request.method === "HEAD" ? null : stored.value, { status: 200, headers });
  } catch {
    return json(503, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_UNAVAILABLE" } }, requestId, origin);
  }
}

const EVENT_RESPONSE_COLUMNS="id,branch_id,title,description,starts_at,ends_at,timezone,location,status,visibility,flyer_content_type AS flyer_mime_type,flyer_size AS flyer_size_bytes,flyer_updated_at,created_at,updated_at";
const EVENT_CLOSEOUT_RESPONSE_COLUMNS="id,event_id,branch_id,submitted_by,submitted_at,reviewed_by,reviewed_at,status,attendee_count,summary_notes";

function eventBranchId(request:Request,url:URL):string{
  return request.headers.get("x-branch-id")??url.searchParams.get("branch_id")??"";
}
function validEventFields(value:Record<string,unknown>,partial:boolean):{ok:true;values:Record<string,unknown>}|{ok:false}{
  const allowed=["title","description","starts_at","ends_at","timezone","location"];
  if(Object.keys(value).some(k=>!allowed.includes(k))||(!partial&&["title","starts_at","ends_at","timezone"].some(k=>!(k in value)))) return {ok:false};
  const values:Record<string,unknown>={};
  if("title" in value){if(typeof value.title!=="string"||value.title.trim().length<2||value.title.trim().length>180)return {ok:false};values.title=value.title.trim();}
  if("description" in value){if(value.description!==null&&typeof value.description!=="string")return {ok:false};if(typeof value.description==="string"&&value.description.length>8000)return {ok:false};values.description=value.description;}
  if("starts_at" in value){if(typeof value.starts_at!=="string"||!Number.isFinite(Date.parse(value.starts_at)))return {ok:false};values.starts_at=new Date(value.starts_at).toISOString();}
  if("ends_at" in value){if(typeof value.ends_at!=="string"||!Number.isFinite(Date.parse(value.ends_at)))return {ok:false};values.ends_at=new Date(value.ends_at).toISOString();}
  if("timezone" in value){if(typeof value.timezone!=="string"||value.timezone.trim().length<3||value.timezone.trim().length>64)return {ok:false};values.timezone=value.timezone.trim();}
  if("location" in value){if(value.location!==null&&typeof value.location!=="string")return {ok:false};if(typeof value.location==="string"&&value.location.length>240)return {ok:false};values.location=value.location;}
  const starts="starts_at" in values?String(values.starts_at):undefined,ends="ends_at" in values?String(values.ends_at):undefined;
  if(starts&&ends&&Date.parse(ends)<=Date.parse(starts))return {ok:false};
  return {ok:true,values};
}

async function handleEventCollection(request:Request,env:Env,requestId:string,origin?:string):Promise<Response>{
  const url=new URL(request.url),branchId=eventBranchId(request,url);
  const context=await resolveStaffContext(request,env);
  if(context.state!=="authenticated") return mapCapabilityFailure(context.state,requestId,origin);
  if(!isUuidValue(branchId)||context.activeBranch?.branchId!==branchId) return json(403,{ok:false,error:{code:"BRANCH_NOT_AUTHORIZED"}},requestId,origin);
  if(request.method==="GET"){
    if(!eventHasScopedGrant(context,"events.read","branch")&&!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit")||50)));
    const offset=Math.max(0,Number(url.searchParams.get("offset")||0));
    if(!Number.isInteger(limit)||!Number.isInteger(offset)) return json(400,{ok:false,error:{code:"INVALID_PAGINATION"}},requestId,origin);
    const rows=await env.DB.prepare("SELECT "+EVENT_RESPONSE_COLUMNS+" FROM event WHERE branch_id=? ORDER BY starts_at ASC,id ASC LIMIT ? OFFSET ?")
      .bind(branchId,limit,offset).all();
    return json(200,{ok:true,data:rows.results??[]},requestId,origin);
  }
  if(request.method!=="POST") return json(405,{ok:false,error:{code:"METHOD_NOT_ALLOWED"}},requestId,origin);
  if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
  const parsed=await readJsonBody(request,12*1024);
  if(!parsed.ok||!isPlainObject(parsed.value)) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_EVENT"}},requestId,origin);
  const payload={...parsed.value};
  if("branch_id" in payload){
    if(payload.branch_id!==branchId) return json(403,{ok:false,error:{code:"BRANCH_NOT_AUTHORIZED"}},requestId,origin);
    delete payload.branch_id;
  }
  const fields=validEventFields(payload,false);
  if(!fields.ok) return json(400,{ok:false,error:{code:"INVALID_EVENT"}},requestId,origin);
  const value=fields.values;
  if(Date.parse(String(value.ends_at))<=Date.parse(String(value.starts_at))) return json(400,{ok:false,error:{code:"INVALID_EVENT_TIME_RANGE"}},requestId,origin);
  const id=crypto.randomUUID(),now=new Date().toISOString();
  try{
    await env.DB.prepare("INSERT INTO event(id,branch_id,title,description,starts_at,ends_at,timezone,location,status,visibility,transport_enabled,created_by,last_modified_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?, 'draft','private',0,?,?,?,?)")
      .bind(id,branchId,value.title,value.description??null,value.starts_at,value.ends_at,value.timezone,value.location??null,context.staff.userId,context.staff.userId,now,now).run();
  }catch(error){
    console.error(JSON.stringify({event:"EVENT_CREATE_FAILED",requestId,error:error instanceof Error?error.message:"unknown"}));
    return json(409,{ok:false,error:{code:"EVENT_CREATE_FAILED"}},requestId,origin);
  }
  const event=await env.DB.prepare("SELECT "+EVENT_RESPONSE_COLUMNS+" FROM event WHERE id=? AND branch_id=?").bind(id,branchId).first<Record<string,unknown>>();
  if(!event) return json(500,{ok:false,error:{code:"EVENT_CREATE_FAILED"}},requestId,origin);
  return json(201,{ok:true,data:event},requestId,origin);
}

async function handleEventItem(request:Request,env:Env,eventId:string,requestId:string,origin?:string):Promise<Response>{
  const url=new URL(request.url),branchId=eventBranchId(request,url);
  if(!isUuidValue(eventId)||!isUuidValue(branchId)) return json(400,{ok:false,error:{code:"INVALID_EVENT_SCOPE"}},requestId,origin);
  const operation=await eventOperationContext(request,env,branchId,eventId,requestId,origin);
  if("response" in operation&&operation.response) return operation.response;
  const {context,event}=operation;
  if(request.method==="GET"){
    if(!eventHasScopedGrant(context,"events.read","branch")&&!eventHasScopedGrant(context,"events.manage","branch")) return json(404,{ok:false,error:{code:"EVENT_NOT_FOUND"}},requestId,origin);
    const row=await env.DB.prepare("SELECT "+EVENT_RESPONSE_COLUMNS+" FROM event WHERE id=? AND branch_id=?").bind(eventId,branchId).first<Record<string,unknown>>();
    return row?json(200,{ok:true,data:row},requestId,origin):json(404,{ok:false,error:{code:"EVENT_NOT_FOUND"}},requestId,origin);
  }
  if(request.method!=="PATCH") return json(405,{ok:false,error:{code:"METHOD_NOT_ALLOWED"}},requestId,origin);
  if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
  const editable=(event.status==="draft"&&event.visibility==="private")||(event.status==="published"&&event.visibility==="public");
  if(!editable||(event.status==="published"&&Date.parse(String(event.ends_at))<=Date.parse(new Date().toISOString()))) return json(409,{ok:false,error:{code:"EVENT_NOT_EDITABLE"}},requestId,origin);
  const parsed=await readJsonBody(request,12*1024);
  if(!parsed.ok||!isPlainObject(parsed.value)) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_EVENT"}},requestId,origin);
  const fields=validEventFields(parsed.value,true);
  if(!fields.ok||Object.keys(fields.values).length===0) return json(400,{ok:false,error:{code:"INVALID_EVENT"}},requestId,origin);
  const mergedStarts=String(fields.values.starts_at??(await env.DB.prepare("SELECT starts_at FROM event WHERE id=?").bind(eventId).first<{starts_at:string}>())?.starts_at??"");
  const mergedEnds=String(fields.values.ends_at??(await env.DB.prepare("SELECT ends_at FROM event WHERE id=?").bind(eventId).first<{ends_at:string}>())?.ends_at??"");
  if(Date.parse(mergedEnds)<=Date.parse(mergedStarts)) return json(400,{ok:false,error:{code:"INVALID_EVENT_TIME_RANGE"}},requestId,origin);
  const assignments=Object.keys(fields.values).map(key=>key+"=?");
  const values=Object.values(fields.values);
  const now=new Date().toISOString();
  assignments.push("last_modified_by=?");values.push(context.staff.userId);
  assignments.push("updated_at=?");values.push(now);
  const result=await env.DB.prepare("UPDATE event SET "+assignments.join(",")+" WHERE id=? AND branch_id=? AND status=? AND visibility=?")
    .bind(...values,eventId,branchId,event.status,event.visibility).run();
  if(!result.success||(result.meta?.changes??0)<1) return json(409,{ok:false,error:{code:"EVENT_CHANGED"}},requestId,origin);
  const row=await env.DB.prepare("SELECT "+EVENT_RESPONSE_COLUMNS+" FROM event WHERE id=? AND branch_id=?").bind(eventId,branchId).first<Record<string,unknown>>();
  return row?json(200,{ok:true,data:row},requestId,origin):json(404,{ok:false,error:{code:"EVENT_NOT_FOUND"}},requestId,origin);
}

async function handleEventWorkspaceOperations(request:Request,env:Env,requestId:string,origin?:string):Promise<Response>{
  const url=new URL(request.url), parts=url.pathname.split("/").filter(Boolean);
  const branchId=request.headers.get("x-branch-id")??url.searchParams.get("branch_id")??"";
  const eventId=parts[3]??"";
  if(!isUuidValue(branchId)||!isUuidValue(eventId)) return json(400,{ok:false,error:{code:"INVALID_EVENT_SCOPE"}},requestId,origin);
  const operation=await eventOperationContext(request,env,branchId,eventId,requestId,origin);
  if("response" in operation && operation.response) return operation.response;
  const {context,event}=operation;
  const now=new Date().toISOString();

  const isAssignmentWorkspace=parts.length===5&&parts[4]==="assignments";
  const assignmentKind=parts[4]==="staff-assignments"?"staff":parts[4]==="team-assignments"?"team":null;
  const isAssignmentCollection=parts.length===5&&assignmentKind!==null;
  const isAssignmentRevoke=parts.length===7&&assignmentKind!==null&&parts[6]==="revoke";
  const canManageAssignments=eventHasScopedGrant(context,"events.manage","branch");

  if(isAssignmentWorkspace&&request.method==="GET"){
    if(!canManageAssignments) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    const [staffRows,teamRows,staffCandidates,teamCandidates]=await Promise.all([
      env.DB.prepare("SELECT a.id,a.event_id,a.branch_id,a.staff_auth_user_id,a.assignment_role,a.starts_at,a.ends_at,a.revoked_at,a.created_at,sp.full_name AS staff_name FROM event_staff_assignment a LEFT JOIN staff_profile sp ON sp.auth_user_id=a.staff_auth_user_id WHERE a.event_id=? AND a.branch_id=? ORDER BY a.starts_at,a.id").bind(eventId,branchId).all(),
      env.DB.prepare("SELECT a.id,a.event_id,a.branch_id,a.team_id,a.assignment_role,a.starts_at,a.ends_at,a.revoked_at,a.created_at,t.name AS team_name FROM event_team_assignment a LEFT JOIN team t ON t.id=a.team_id AND t.branch_id=a.branch_id WHERE a.event_id=? AND a.branch_id=? ORDER BY a.starts_at,a.id").bind(eventId,branchId).all(),
      env.DB.prepare("SELECT DISTINCT sp.auth_user_id,sp.full_name FROM staff_profile sp JOIN staff_role_assignment sra ON sra.staff_profile_id=sp.id JOIN role r ON r.id=sra.role_id AND r.is_active=1 WHERE sra.branch_id=? AND sp.account_status='active' AND sra.revoked_at IS NULL AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?) ORDER BY sp.full_name COLLATE NOCASE LIMIT 200").bind(branchId,now,now).all(),
      env.DB.prepare("SELECT id,name FROM team WHERE branch_id=? AND is_active=1 ORDER BY name COLLATE NOCASE LIMIT 200").bind(branchId).all(),
    ]);
    return json(200,{ok:true,data:{
      staff_assignments:staffRows.results??[],
      team_assignments:teamRows.results??[],
      staff_candidates:staffCandidates.results??[],
      team_candidates:teamCandidates.results??[],
    }},requestId,origin);
  }

  if(isAssignmentCollection&&request.method==="POST"){
    if(!canManageAssignments) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    if(event.status==="cancelled"||event.status==="completed") return json(409,{ok:false,error:{code:"EVENT_NOT_ASSIGNABLE"}},requestId,origin);
    const parsed=await readJsonBody(request,8192);
    if(!parsed.ok||!isPlainObject(parsed.value)) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_ASSIGNMENT"}},requestId,origin);
    const payload=parsed.value;
    const allowedKeys=assignmentKind==="staff"?["staff_auth_user_id","assignment_role","starts_at","ends_at"]:["team_id","assignment_role","starts_at","ends_at"];
    if(Object.keys(payload).some(key=>!allowedKeys.includes(key))) return json(400,{ok:false,error:{code:"INVALID_ASSIGNMENT"}},requestId,origin);
    const targetId=assignmentKind==="staff"?payload.staff_auth_user_id:payload.team_id;
    const role=payload.assignment_role;
    const roles=assignmentKind==="staff"?["owner","organizer","checkin","support"]:["organizer","ushering","support"];
    if(!isUuidValue(targetId)||typeof role!=="string"||!roles.includes(role)||typeof payload.starts_at!=="string"||
       (payload.ends_at!==undefined&&payload.ends_at!==null&&typeof payload.ends_at!=="string")){
      return json(400,{ok:false,error:{code:"INVALID_ASSIGNMENT"}},requestId,origin);
    }
    const start=Date.parse(payload.starts_at);
    const eventStart=Date.parse(String(event.starts_at??""));
    const eventEnd=Date.parse(String(event.ends_at??""));
    const requestedEnd=payload.ends_at?Date.parse(String(payload.ends_at)):eventEnd;
    if(!Number.isFinite(start)||!Number.isFinite(eventStart)||!Number.isFinite(eventEnd)||
       !Number.isFinite(requestedEnd)||start<eventStart||start>=eventEnd||requestedEnd<=start||requestedEnd>eventEnd){
      return json(422,{ok:false,error:{code:"INVALID_ASSIGNMENT_WINDOW"}},requestId,origin);
    }
    const startsAt=new Date(start).toISOString(),endsAt=new Date(requestedEnd).toISOString();
    if(assignmentKind==="staff"){
      const profile=await env.DB.prepare("SELECT id,account_status FROM staff_profile WHERE auth_user_id=? LIMIT 1").bind(targetId).first<{id:string;account_status:string}>();
      if(!profile||profile.account_status!=="active") return json(422,{ok:false,error:{code:"STAFF_NOT_ASSIGNABLE"}},requestId,origin);
      const membership=await env.DB.prepare("SELECT sra.id FROM staff_role_assignment sra JOIN role r ON r.id=sra.role_id AND r.is_active=1 WHERE sra.staff_profile_id=? AND sra.branch_id=? AND sra.revoked_at IS NULL AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?) LIMIT 1")
        .bind(profile.id,branchId,startsAt,endsAt).first();
      if(!membership) return json(422,{ok:false,error:{code:"STAFF_NOT_IN_BRANCH"}},requestId,origin);
    }else{
      const team=await env.DB.prepare("SELECT id FROM team WHERE id=? AND branch_id=? AND is_active=1 LIMIT 1").bind(targetId,branchId).first();
      if(!team) return json(422,{ok:false,error:{code:"TEAM_NOT_ASSIGNABLE"}},requestId,origin);
    }
    const table=assignmentKind==="staff"?"event_staff_assignment":"event_team_assignment";
    const targetColumn=assignmentKind==="staff"?"staff_auth_user_id":"team_id";
    const overlapping=await env.DB.prepare("SELECT id FROM "+table+" WHERE event_id=? AND branch_id=? AND "+targetColumn+"=? AND assignment_role=? AND revoked_at IS NULL AND starts_at<? AND (ends_at IS NULL OR ends_at>?) LIMIT 1")
      .bind(eventId,branchId,targetId,role,endsAt,startsAt).first();
    if(overlapping) return json(409,{ok:false,error:{code:"ASSIGNMENT_CONFLICT"}},requestId,origin);
    const id=crypto.randomUUID();
    const statement=env.DB.prepare("INSERT INTO "+table+" (id,event_id,branch_id,"+targetColumn+",assignment_role,assigned_by,starts_at,ends_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(id,eventId,branchId,targetId,role,context.staff.userId,startsAt,endsAt,now);
    try{
      const statements:D1PreparedStatement[]=[statement];
      if(assignmentKind==="staff"){
        statements.push(env.DB.prepare(`
          INSERT OR IGNORE INTO staff_notification
            (id,branch_id,recipient_user_id,category,title,body,target_type,target_id,idempotency_key,created_at)
          SELECT ?,?,sp.auth_user_id,'event_assigned','Event assignment',
                 'You have been assigned to an event. Open your event workspace for details.',
                 'event',?,?,?
          FROM staff_profile sp
          JOIN event_staff_assignment a ON a.id=? AND a.branch_id=? AND a.staff_auth_user_id=sp.auth_user_id
          WHERE sp.auth_user_id=? AND sp.account_status='active'
        `).bind(
          crypto.randomUUID(),branchId,eventId,
          `event-assignment:${id}:${targetId}`,now,
          id,branchId,targetId
        ));
      }else{
        statements.push(env.DB.prepare(`
          INSERT OR IGNORE INTO staff_notification
            (id,branch_id,recipient_user_id,category,title,body,target_type,target_id,idempotency_key,created_at)
          SELECT lower(hex(randomblob(16))),?,sp.auth_user_id,'event_assigned','Team event assignment',
                 'Your team has been assigned to an event. Open your event workspace for details.',
                 'event',?, 'event-team-assignment:' || ? || ':' || sp.auth_user_id, ?
          FROM staff_team_membership stm
          JOIN staff_profile sp ON sp.id=stm.staff_profile_id AND sp.account_status='active'
          JOIN event_team_assignment a ON a.id=? AND a.branch_id=stm.branch_id AND a.team_id=stm.team_id
          WHERE stm.team_id=? AND stm.branch_id=? AND stm.revoked_at IS NULL
            AND stm.starts_at<=? AND (stm.ends_at IS NULL OR stm.ends_at>?)
        `).bind(branchId,eventId,id,now,id,targetId,branchId,now,now));
      }
      const results=await env.DB.batch(statements);
      if(results.some(result=>!result.success)||(results[0]?.meta?.changes??0)!==1)
        return json(409,{ok:false,error:{code:"ASSIGNMENT_CONFLICT"}},requestId,origin);
    }catch{
      return json(409,{ok:false,error:{code:"ASSIGNMENT_CONFLICT"}},requestId,origin);
    }
    return json(201,{ok:true,data:{
      id,event_id:eventId,branch_id:branchId,[targetColumn]:targetId,assignment_role:role,
      starts_at:startsAt,ends_at:endsAt,revoked_at:null,created_at:now,
    }},requestId,origin);
  }

  if(isAssignmentRevoke&&request.method==="POST"){
    if(!canManageAssignments) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    const assignmentId=parts[5];
    if(!isUuidValue(assignmentId)) return json(400,{ok:false,error:{code:"INVALID_ASSIGNMENT_ID"}},requestId,origin);
    const table=assignmentKind==="staff"?"event_staff_assignment":"event_team_assignment";
    const existing=await env.DB.prepare("SELECT id,event_id,branch_id,starts_at,ends_at,revoked_at FROM "+table+" WHERE id=? AND event_id=? AND branch_id=? LIMIT 1")
      .bind(assignmentId,eventId,branchId).first<Record<string,unknown>>();
    if(!existing) return json(404,{ok:false,error:{code:"ASSIGNMENT_NOT_FOUND"}},requestId,origin);
    if(existing.revoked_at) return json(200,{ok:true,data:existing,already_revoked:true},requestId,origin);
    const revokedAt=new Date(Math.max(Date.now(),Date.parse(String(existing.starts_at)))).toISOString();
    const result=await env.DB.prepare("UPDATE "+table+" SET revoked_at=? WHERE id=? AND event_id=? AND branch_id=? AND revoked_at IS NULL")
      .bind(revokedAt,assignmentId,eventId,branchId).run();
    if(!result.success||(result.meta?.changes??0)!==1) return json(409,{ok:false,error:{code:"ASSIGNMENT_CHANGED"}},requestId,origin);
    return json(200,{ok:true,data:{...existing,revoked_at:revokedAt},already_revoked:false},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="flyer"&&(request.method==="GET"||request.method==="POST")){
    return handleEventFlyer(request,env,eventId,branchId,context,requestId,origin);
  }
  if(parts.length===6&&parts[4]==="flyer"&&parts[5]==="remove"&&request.method==="POST"){
    if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    if(!((event.status==="draft"&&event.visibility==="private")||(event.status==="published"&&event.visibility==="public"))) return json(409,{ok:false,error:{code:"EVENT_NOT_EDITABLE"}},requestId,origin);
    const current=await env.DB.prepare("SELECT flyer_key FROM event WHERE id=? AND branch_id=?").bind(eventId,branchId).first<{flyer_key:string|null}>();
    if(!current?.flyer_key) return json(200,{ok:true,data:{removed:false}},requestId,origin);
    const now=new Date().toISOString();
    const result=await env.DB.prepare("UPDATE event SET flyer_key=NULL,flyer_content_type=NULL,flyer_size=NULL,flyer_updated_at=?,last_modified_by=?,updated_at=? WHERE id=? AND branch_id=? AND status=? AND visibility=? AND flyer_key=?")
      .bind(now,context.staff.userId,now,eventId,branchId,event.status,event.visibility,current.flyer_key).run();
    if(!result.success) return json(409,{ok:false,error:{code:"EVENT_CHANGED"}},requestId,origin);
    // A published public event is editable for flyer removal too. Validate
    // against the lifecycle state read for this request, not a draft-only
    // fallback, and never delete a concurrently replaced flyer.
    if((result.meta?.changes??0)!==1){
      const persisted=await env.DB.prepare(
        "SELECT status,visibility,flyer_key,flyer_content_type,flyer_size FROM event WHERE id=? AND branch_id=? LIMIT 1",
      ).bind(eventId,branchId).first<{
        status:string; visibility:string; flyer_key:string|null;
        flyer_content_type:string|null; flyer_size:number|null;
      }>();
      if(!persisted||persisted.status!==event.status||persisted.visibility!==event.visibility||
         persisted.flyer_key!==null||persisted.flyer_content_type!==null||persisted.flyer_size!==null){
        return json(409,{ok:false,error:{code:"EVENT_CHANGED"}},requestId,origin);
      }
    }
    await env.EVENT_MEDIA.delete(current.flyer_key).catch(()=>undefined);
    return json(200,{ok:true,data:{removed:true}},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="publish"&&request.method==="POST"){
    if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    if(event.status!=="draft"||event.visibility!=="private") return json(409,{ok:false,error:{code:"EVENT_NOT_PUBLISHABLE"}},requestId,origin);
    if(Date.parse(String(event.ends_at))<=Date.parse(now)) return json(409,{ok:false,error:{code:"EVENT_ALREADY_ENDED"}},requestId,origin);
    const result=await env.DB.prepare("UPDATE event SET status='published',visibility='public',last_modified_by=?,updated_at=? WHERE id=? AND branch_id=? AND status='draft' AND visibility='private' AND ends_at>?")
      .bind(context.staff.userId,now,eventId,branchId,now).run();
    if(!result.success) return json(409,{ok:false,error:{code:"EVENT_PUBLISH_CONFLICT"}},requestId,origin);
    // Verify the persisted lifecycle state when D1 reports no changed rows;
    // this also makes a concurrent identical publish safely idempotent.
    const published=await env.DB.prepare(
      "SELECT "+EVENT_RESPONSE_COLUMNS+" FROM event WHERE id=? AND branch_id=? AND status='published' AND visibility='public' AND ends_at>?",
    ).bind(eventId,branchId,now).first<Record<string,unknown>>();
    if(!published) return json(409,{ok:false,error:{code:"EVENT_PUBLISH_CONFLICT"}},requestId,origin);
    return json(200,{ok:true,data:published},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="cancel"&&request.method==="POST"){
    if(!eventHasScopedGrant(context,"events.manage","branch")) return json(403,{ok:false,error:{code:"CAPABILITY_DENIED"}},requestId,origin);
    if(event.status==="completed") return json(409,{ok:false,error:{code:"EVENT_ALREADY_COMPLETED"}},requestId,origin);
    if(event.status==="cancelled") return json(200,{ok:true,data:{event_id:eventId,status:"cancelled"}},requestId,origin);
    const result=await env.DB.prepare("UPDATE event SET status='cancelled',last_modified_by=?,updated_at=? WHERE id=? AND branch_id=? AND status IN ('draft','published')")
      .bind(context.staff.userId,now,eventId,branchId).run();
    if(!result.success||(result.meta?.changes??0)<1) return json(409,{ok:false,error:{code:"EVENT_CANCELLATION_CONFLICT"}},requestId,origin);
    return json(200,{ok:true,data:{event_id:eventId,status:"cancelled"}},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="attendance"&&request.method==="GET"){
    const allowed=await eventAssignmentAllows(env,context,eventId,branchId,now);
    if(!allowed) return json(403,{ok:false,error:{code:"EVENT_CHECKIN_NOT_AUTHORIZED"}},requestId,origin);
    const rows=await env.DB.prepare(`SELECT id,event_id,branch_id,attendee_name_snapshot,checked_in_at,source
      FROM event_checkin WHERE event_id=? AND branch_id=? ORDER BY checked_in_at DESC,id DESC LIMIT 200`)
      .bind(eventId,branchId).all();
    const total=await env.DB.prepare("SELECT COUNT(*) AS total FROM event_checkin WHERE event_id=? AND branch_id=?")
      .bind(eventId,branchId).first<{total:number}>();
    return json(200,{data:{attendance:rows.results??[],total_count:total?.total??0}},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="attendance"&&request.method==="POST"){
    const allowed=await eventAssignmentAllows(env,context,eventId,branchId,now);
    if(!allowed) return json(403,{ok:false,error:{code:"EVENT_CHECKIN_NOT_AUTHORIZED"}},requestId,origin);
    if(event.status!=="published"||Date.parse(String(event.ends_at))<=Date.parse(now)) return json(409,{ok:false,error:{code:"EVENT_NOT_OPEN_FOR_ATTENDANCE"}},requestId,origin);
    const parsed=await readJsonBody(request,2048);
    if(!parsed.ok||!isPlainObject(parsed.value)||Object.keys(parsed.value).some(k=>![ "idempotency_key","attendee_name" ].includes(k))) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_EVENT_ATTENDANCE"}},requestId,origin);
    const key=typeof parsed.value.idempotency_key==="string"?parsed.value.idempotency_key.trim():"";
    const name=typeof parsed.value.attendee_name==="string"?parsed.value.attendee_name.trim():"";
    if(key.length<8||key.length>128||name.length<2||name.length>180) return json(400,{ok:false,error:{code:"INVALID_EVENT_ATTENDANCE"}},requestId,origin);
    const digest=await eventDigest({attendee_name:name,operation:"direct_event_attendance"});
    const replay=await eventReceiptReplay(env,eventId,"event_checkin",key,digest,requestId,origin);
    if(replay instanceof Response) return replay;
    if(replay){
      const checkin=await env.DB.prepare("SELECT id,event_id,branch_id,attendee_name_snapshot,checked_in_at,source FROM event_checkin WHERE id=?")
        .bind(replay.resource_id).first();
      return json(200,{data:{checkin,replayed:true,response_status:replay.response_status}},requestId,origin);
    }
    const id=crypto.randomUUID();
    const statements=[
      env.DB.prepare("INSERT INTO event_checkin(id,event_id,branch_id,registration_id,contact_id,attendee_name_snapshot,checked_in_at,recorded_by,source,client_request_id) VALUES(?,?,?,NULL,NULL,?,?,?,'staff',?)")
        .bind(id,eventId,branchId,name,now,context.staff.userId,key),
      env.DB.prepare(`INSERT INTO event_idempotency_receipt(id,event_id,branch_id,operation,caller_class,actor_user_id,idempotency_key,digest_key_version,request_digest,resource_type,resource_id,response_status,created_at)
        VALUES(?,?,?,'event_checkin','staff',?,?,1,?,'event_checkin',?,201,?)`)
        .bind(crypto.randomUUID(),eventId,branchId,context.staff.userId,key,digestArrayBuffer(digest),id,now),
    ];
    try{
      const results=await env.DB.batch(statements);
      if(results.some(x=>!x.success)) throw new Error("EVENT_ATTENDANCE_WRITE_FAILED");
    }catch(error){
      const msg=error instanceof Error?error.message:"";
      if(msg.includes("EVENT_CHECKIN_NOT_AUTHORIZED")) return json(403,{ok:false,error:{code:"EVENT_CHECKIN_NOT_AUTHORIZED"}},requestId,origin);
      if(msg.includes("UNIQUE")) return json(409,{ok:false,error:{code:"ATTENDANCE_ALREADY_RECORDED"}},requestId,origin);
      throw error;
    }
    const checkin=await env.DB.prepare("SELECT id,event_id,branch_id,attendee_name_snapshot,checked_in_at,source FROM event_checkin WHERE id=?")
      .bind(id).first();
    return json(201,{data:{checkin,replayed:false,response_status:201}},requestId,origin);
  }

  if(parts.length===5&&parts[4]==="closeout"&&request.method==="GET"){
    const canRead=eventHasScopedGrant(context,"events.manage","branch")||eventHasScopedGrant(context,"event.closeout.submit","branch")||eventHasScopedGrant(context,"event.closeout.review","branch");
    if(!canRead) return json(403,{ok:false,error:{code:"EVENT_CLOSEOUT_READ_NOT_AUTHORIZED"}},requestId,origin);
    const closeout=await env.DB.prepare("SELECT "+EVENT_CLOSEOUT_RESPONSE_COLUMNS+" FROM event_closeout WHERE event_id=? AND branch_id=?").bind(eventId,branchId).first();
    const history=closeout?await env.DB.prepare("SELECT id,actor_user_id,action,details,created_at FROM event_closeout_event WHERE closeout_id=? ORDER BY created_at ASC").bind((closeout as Record<string,unknown>).id).all():{results:[]};
    const parsedHistory=(history.results??[]).map((row:Record<string,unknown>)=>({...row,details:typeof row.details==="string"?JSON.parse(row.details):row.details}));
    return json(200,{data:{closeout,history:parsedHistory}},requestId,origin);
  }

  if(parts.length===6&&parts[4]==="closeout"&&parts[5]==="submit"&&request.method==="POST"){
    if(!eventHasScopedGrant(context,"event.closeout.submit","branch")) return json(403,{ok:false,error:{code:"EVENT_CLOSEOUT_SUBMIT_NOT_AUTHORIZED"}},requestId,origin);
    const parsed=await readJsonBody(request,4096);
    if(!parsed.ok||!isPlainObject(parsed.value)||Object.keys(parsed.value).some(k=>!["idempotency_key","summary_notes"].includes(k))) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_CLOSEOUT"}},requestId,origin);
    const key=typeof parsed.value.idempotency_key==="string"?parsed.value.idempotency_key.trim():"";
    const notes=parsed.value.summary_notes===null?null:typeof parsed.value.summary_notes==="string"?parsed.value.summary_notes.trim():null;
    if(key.length<8||key.length>128||(notes!==null&&notes.length>2000)) return json(400,{ok:false,error:{code:"INVALID_CLOSEOUT"}},requestId,origin);
    const digest=await eventDigest({summary_notes:notes});
    const replay=await eventReceiptReplay(env,eventId,"closeout_submit",key,digest,requestId,origin);
    if(replay instanceof Response) return replay;
    if(replay){const closeout=await env.DB.prepare("SELECT "+EVENT_CLOSEOUT_RESPONSE_COLUMNS+" FROM event_closeout WHERE id=?").bind(replay.resource_id).first();return json(200,{data:{closeout,replayed:true,response_status:replay.response_status}},requestId,origin);}
    const counts=await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM event_checkin WHERE event_id=? AND branch_id=?) AS attendee_count,
      (SELECT COUNT(*) FROM event_checkin WHERE event_id=? AND branch_id=?) AS registration_count`)
      .bind(eventId,branchId,eventId,branchId).first<Record<string,number>>();
    const existing=await env.DB.prepare("SELECT id,status FROM event_closeout WHERE event_id=? AND branch_id=?").bind(eventId,branchId).first<{id:string;status:string}>();
    if(existing && existing.status!=="returned") return json(409,{ok:false,error:{code:"CLOSEOUT_ALREADY_SUBMITTED"}},requestId,origin);
    const closeoutId=existing?.id??crypto.randomUUID();
    const write=existing
      ? env.DB.prepare("UPDATE event_closeout SET submitted_by=?,submitted_at=?,reviewed_by=NULL,reviewed_at=NULL,status='submitted',attendee_count=?,registration_count=?,transport_seat_count=0,summary_notes=?,updated_at=? WHERE id=? AND status='returned'")
        .bind(context.staff.userId,now,counts?.attendee_count??0,counts?.registration_count??0,notes,now,closeoutId)
      : env.DB.prepare("INSERT INTO event_closeout(id,event_id,branch_id,submitted_by,submitted_at,status,attendee_count,registration_count,transport_seat_count,summary_notes,created_at,updated_at) VALUES(?,?,?,?,?,'submitted',?,?,0,?,?,?)")
        .bind(closeoutId,eventId,branchId,context.staff.userId,now,counts?.attendee_count??0,counts?.registration_count??0,notes,now,now);
    const statements=[
      write,
      env.DB.prepare("INSERT INTO event_closeout_event(id,closeout_id,actor_user_id,action,details,created_at) VALUES(?,?,?,'submitted',?,?)")
        .bind(crypto.randomUUID(),closeoutId,context.staff.userId,JSON.stringify({attendee_count:counts?.attendee_count??0,registration_count:counts?.registration_count??0}),now),
      env.DB.prepare(`INSERT INTO event_idempotency_receipt(id,event_id,branch_id,operation,caller_class,actor_user_id,idempotency_key,digest_key_version,request_digest,resource_type,resource_id,response_status,created_at)
        VALUES(?,?,?,'closeout_submit','staff',?,?,1,?,'event_closeout',?,201,?)`).bind(crypto.randomUUID(),eventId,branchId,context.staff.userId,key,digestArrayBuffer(digest),closeoutId,now),
    ];
    try{const results=await env.DB.batch(statements);if(results.some(x=>!x.success))throw new Error("CLOSEOUT_SUBMIT_FAILED");}
    catch(error){const msg=error instanceof Error?error.message:"";if(msg.includes("UNIQUE"))return json(409,{ok:false,error:{code:"CLOSEOUT_ALREADY_SUBMITTED"}},requestId,origin);if(msg.includes("EVENT_CLOSEOUT"))return json(403,{ok:false,error:{code:"EVENT_CLOSEOUT_SUBMIT_NOT_AUTHORIZED"}},requestId,origin);throw error;}
    const closeout=await env.DB.prepare("SELECT "+EVENT_CLOSEOUT_RESPONSE_COLUMNS+" FROM event_closeout WHERE id=?").bind(closeoutId).first();
    return json(201,{data:{closeout,replayed:false,response_status:201}},requestId,origin);
  }

  if(parts.length===6&&parts[4]==="closeout"&&parts[5]==="review"&&request.method==="POST"){
    if(!eventHasScopedGrant(context,"event.closeout.review","branch")) return json(403,{ok:false,error:{code:"EVENT_CLOSEOUT_REVIEW_NOT_AUTHORIZED"}},requestId,origin);
    const parsed=await readJsonBody(request,4096);
    if(!parsed.ok||!isPlainObject(parsed.value)||Object.keys(parsed.value).some(k=>!["idempotency_key","decision","reason"].includes(k))) return json(parsed.ok?400:parsed.status,{ok:false,error:{code:"INVALID_CLOSEOUT_REVIEW"}},requestId,origin);
    const key=typeof parsed.value.idempotency_key==="string"?parsed.value.idempotency_key.trim():"";
    const decision=parsed.value.decision;
    const reason=parsed.value.reason===null?null:typeof parsed.value.reason==="string"?parsed.value.reason.trim():null;
    if(key.length<8||key.length>128||!["approved","returned"].includes(String(decision))||(decision==="returned"&&(!reason||reason.length<10))||(reason!==null&&reason.length>2000)) return json(400,{ok:false,error:{code:"INVALID_CLOSEOUT_REVIEW"}},requestId,origin);
    const closeout=await env.DB.prepare("SELECT id,status FROM event_closeout WHERE event_id=? AND branch_id=?").bind(eventId,branchId).first<{id:string;status:string}>();
    if(!closeout) return json(404,{ok:false,error:{code:"CLOSEOUT_NOT_FOUND"}},requestId,origin);
    if(closeout.status!=="submitted") return json(409,{ok:false,error:{code:"CLOSEOUT_NOT_SUBMITTED"}},requestId,origin);
    const digest=await eventDigest({decision,reason});
    const replay=await eventReceiptReplay(env,eventId,"closeout_review",key,digest,requestId,origin);
    if(replay instanceof Response) return replay;
    if(replay){const record=await env.DB.prepare("SELECT "+EVENT_CLOSEOUT_RESPONSE_COLUMNS+" FROM event_closeout WHERE id=?").bind(closeout.id).first();return json(200,{data:{closeout:record,replayed:true,response_status:replay.response_status}},requestId,origin);}
    const action=decision==="approved"?"approved":"returned";
    const update=env.DB.prepare("UPDATE event_closeout SET status=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=? AND status='submitted'")
      .bind(decision,context.staff.userId,now,now,closeout.id);
    const audit=env.DB.prepare("INSERT INTO event_closeout_event(id,closeout_id,actor_user_id,action,details,created_at) VALUES(?,?,?,?,?,?)")
      .bind(crypto.randomUUID(),closeout.id,context.staff.userId,action,JSON.stringify({reason}),now);
    const receipt=env.DB.prepare(`INSERT INTO event_idempotency_receipt(id,event_id,branch_id,operation,caller_class,actor_user_id,idempotency_key,digest_key_version,request_digest,resource_type,resource_id,response_status,created_at)
      VALUES(?,?,?,'closeout_review','staff',?,?,1,?,'event_closeout',?,200,?)`).bind(crypto.randomUUID(),eventId,branchId,context.staff.userId,key,digestArrayBuffer(digest),closeout.id,now);
    try{const results=await env.DB.batch([update,audit,receipt]);if(results.some(x=>!x.success))throw new Error("CLOSEOUT_REVIEW_FAILED");}
    catch(error){const msg=error instanceof Error?error.message:"";if(msg.includes("EVENT_CLOSEOUT_EVENT_NOT_AUTHORIZED"))return json(403,{ok:false,error:{code:"EVENT_CLOSEOUT_REVIEW_NOT_AUTHORIZED"}},requestId,origin);throw error;}
    const record=await env.DB.prepare("SELECT "+EVENT_CLOSEOUT_RESPONSE_COLUMNS+" FROM event_closeout WHERE id=?").bind(closeout.id).first();
    return json(200,{data:{closeout:record,replayed:false,response_status:200}},requestId,origin);
  }
  return json(404,{ok:false,error:{code:"NOT_FOUND"}},requestId,origin);
}


const ARKESEL_SANDBOX_SENDER_ID = "PCGMissions";
const SMS_SANDBOX_RATE_WINDOW_MS = 15 * 60 * 1000;
const SMS_SANDBOX_RATE_LIMIT = 5;

type SmsSandboxAuditEvent =
  | "send_requested"
  | "send_accepted"
  | "send_rejected"
  | "send_error"
  | "rate_limited";

async function writeSmsSandboxAudit(
  env: Env,
  input: {
    branchId: string;
    actorProfileId: string;
    eventType: SmsSandboxAuditEvent;
    recipientMasked: string;
    messageCharacters: number;
    providerMessageId?: string | null;
    providerHttpStatus?: number | null;
    detailCode?: string | null;
  },
): Promise<boolean> {
  try {
    const result = await env.DB.prepare(`
      INSERT INTO sms_sandbox_test_audit
        (id, branch_id, actor_profile_id, event_type, recipient_masked,
         sender_id, message_characters, provider_message_id,
         provider_http_status, detail_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      input.branchId,
      input.actorProfileId,
      input.eventType,
      input.recipientMasked,
      ARKESEL_SANDBOX_SENDER_ID,
      input.messageCharacters,
      input.providerMessageId ?? null,
      input.providerHttpStatus ?? null,
      input.detailCode ?? null,
      new Date().toISOString(),
    ).run();
    return result.success && (result.meta?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

function maskSmsRecipient(recipient: string): string {
  return recipient.replace(/^(\+233\d{3})\d{4}(\d{2})$/, "$1••••$2");
}

async function sendArkeselSandboxTest(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  // This route intentionally does not exist as a production sending path.
  if (env.APP_ENV !== "non-production") {
    return json(404, { ok: false, error: { code: "SMS_SANDBOX_DISABLED" } }, requestId, origin);
  }

  const access = await authorizeRequestCapability(request, env, "sms.sandbox.test");
  if (access.state !== "authorized") {
    return mapCapabilityFailure(access.state, requestId, origin);
  }

  // Wrangler secrets can accidentally include pasted leading/trailing whitespace.
  // Normalize once so the provider receives only the credential bytes.
  const arkeselApiKey = env.ARKESEL_API_KEY?.trim() ?? "";
  if (arkeselApiKey.length < 8) {
    return json(503, { ok: false, error: { code: "SMS_SANDBOX_NOT_CONFIGURED", message: "The preview Arkesel sandbox API key must be configured." } }, requestId, origin);
  }
  // Callback signing is optional for a sandbox send. If no webhook secret exists,
  // omit callback_url rather than blocking the sandbox API test or provoking
  // unsigned callbacks that this handler correctly rejects.
  let callbackUrl: string | undefined;
  if ((env.ARKESEL_WEBHOOK_SECRET?.trim().length ?? 0) >= 16) {
    try {
      const callbackBase = new URL(env.BETTER_AUTH_URL ?? "");
      if (callbackBase.protocol !== "https:") throw new Error("HTTPS_REQUIRED");
      callbackUrl = new URL(ARKESEL_SMS_DELIVERY_CALLBACK_PATH, callbackBase).toString();
    } catch {
      return json(503, { ok: false, error: { code: "SMS_SANDBOX_CALLBACK_NOT_CONFIGURED" } }, requestId, origin);
    }
  }

  const body = await readJsonBody(request, 4096);
  if (!body.ok) {
    return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  }
  const payload = body.value as { recipient?: unknown; message?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "recipient" && key !== "message")) {
    return json(400, { ok: false, error: { code: "INVALID_SMS_SANDBOX_BODY" } }, requestId, origin);
  }

  const recipient = typeof payload.recipient === "string" ? payload.recipient.trim() : "";
  const message = typeof payload.message === "string" ? payload.message.trim() : "";
  const messageCharacters = Array.from(message).length;
  if (!/^\+233\d{9}$/.test(recipient) ||
      messageCharacters < 1 || messageCharacters > 320 ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(message)) {
    return json(400, {
      ok: false,
      error: { code: "INVALID_SMS_SANDBOX_INPUT", message: "Use a Ghanaian number in +233 format and a message of 1–320 characters." },
    }, requestId, origin);
  }

  const maskedRecipient = maskSmsRecipient(recipient);
  const now = new Date().toISOString();
  const windowFloor = new Date(Date.now() - SMS_SANDBOX_RATE_WINDOW_MS).toISOString();
  let rateLimit: { attempt_count: number } | null;
  try {
    rateLimit = await env.DB.prepare(`
      INSERT INTO sms_sandbox_test_rate_limit
        (branch_id, actor_profile_id, window_started_at, attempt_count, updated_at)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(branch_id, actor_profile_id) DO UPDATE SET
        window_started_at = CASE
          WHEN sms_sandbox_test_rate_limit.window_started_at <= ? THEN excluded.window_started_at
          ELSE sms_sandbox_test_rate_limit.window_started_at
        END,
        attempt_count = CASE
          WHEN sms_sandbox_test_rate_limit.window_started_at <= ? THEN 1
          ELSE sms_sandbox_test_rate_limit.attempt_count + 1
        END,
        updated_at = excluded.updated_at
      WHERE sms_sandbox_test_rate_limit.window_started_at <= ?
         OR sms_sandbox_test_rate_limit.attempt_count < ?
      RETURNING attempt_count
    `).bind(
      access.activeBranch.branchId, access.staff.profileId, now, now,
      windowFloor, windowFloor, windowFloor, SMS_SANDBOX_RATE_LIMIT,
    ).first<{ attempt_count: number }>();
  } catch {
    return json(503, { ok: false, error: { code: "SMS_SANDBOX_RATE_LIMIT_UNAVAILABLE" } }, requestId, origin);
  }

  if (!rateLimit) {
    const auditRecorded = await writeSmsSandboxAudit(env, {
      branchId: access.activeBranch.branchId,
      actorProfileId: access.staff.profileId,
      eventType: "rate_limited",
      recipientMasked: maskedRecipient,
      messageCharacters,
      detailCode: "five_attempts_per_fifteen_minutes",
    });
    return json(auditRecorded ? 429 : 503, {
      ok: false,
      error: { code: auditRecorded ? "SMS_SANDBOX_RATE_LIMITED" : "SMS_SANDBOX_AUDIT_UNAVAILABLE" },
    }, requestId, origin);
  }

  // Persist the attempt before leaving the Worker. If this audit write fails,
  // do not make an external provider request.
  const startAudited = await writeSmsSandboxAudit(env, {
    branchId: access.activeBranch.branchId,
    actorProfileId: access.staff.profileId,
    eventType: "send_requested",
    recipientMasked: maskedRecipient,
    messageCharacters,
    detailCode: "sandbox_forced_true",
  });
  if (!startAudited) {
    return json(503, { ok: false, error: { code: "SMS_SANDBOX_AUDIT_UNAVAILABLE" } }, requestId, origin);
  }

  let providerResponse: Response;
  let providerPayload: Record<string, unknown> | null = null;
  try {
    providerResponse = await fetch("https://sms.arkesel.com/api/v2/sms/send", {
      method: "POST",
      headers: {
        "api-key": arkeselApiKey,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify({
        sender: ARKESEL_SANDBOX_SENDER_ID,
        message,
        recipients: [recipient],
        sandbox: true,
        ...(callbackUrl ? { callback_url: callbackUrl } : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    const parsed: unknown = await providerResponse.json().catch(() => null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      providerPayload = parsed as Record<string, unknown>;
    }
  } catch {
    const audited = await writeSmsSandboxAudit(env, {
      branchId: access.activeBranch.branchId,
      actorProfileId: access.staff.profileId,
      eventType: "send_error",
      recipientMasked: maskedRecipient,
      messageCharacters,
      detailCode: "provider_unreachable_or_timeout",
    });
    return json(audited ? 502 : 503, {
      ok: false,
      error: { code: audited ? "SMS_SANDBOX_PROVIDER_UNAVAILABLE" : "SMS_SANDBOX_AUDIT_UNAVAILABLE" },
    }, requestId, origin);
  }

  const providerData = providerPayload?.data;
  const providerItems = Array.isArray(providerData)
    ? providerData
    : providerData && typeof providerData === "object" ? [providerData] : [];
  const messageId = providerItems
    .map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).id : null)
    .find((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 128) ?? null;
  const accepted = providerResponse.ok && providerPayload?.status === "success";
  const detailCode = accepted
    ? "provider_accepted_sandbox"
    : providerResponse.status === 401 ? "provider_auth_rejected"
    : providerResponse.status === 403 ? "provider_gateway_inactive"
    : providerResponse.status === 422 ? "provider_validation_rejected"
    : "provider_rejected";
  const outcomeAudited = await writeSmsSandboxAudit(env, {
    branchId: access.activeBranch.branchId,
    actorProfileId: access.staff.profileId,
    eventType: accepted ? "send_accepted" : "send_rejected",
    recipientMasked: maskedRecipient,
    messageCharacters,
    providerMessageId: messageId,
    providerHttpStatus: providerResponse.status,
    detailCode,
  });

  if (!outcomeAudited) {
    return json(503, {
      ok: false,
      error: {
        code: "SMS_SANDBOX_RESULT_AUDIT_FAILED",
        message: "The provider response was received but its audit result could not be saved. Do not repeat this test until the audit is checked.",
      },
    }, requestId, origin);
  }
  if (!accepted) {
    const publicCode = providerResponse.status === 401
      ? "ARKESEL_API_KEY_REJECTED"
      : providerResponse.status === 403
        ? "ARKESEL_GATEWAY_INACTIVE"
        : providerResponse.status === 422
          ? "ARKESEL_REQUEST_REJECTED"
          : "SMS_SANDBOX_PROVIDER_REJECTED";
    const publicMessage = providerResponse.status === 401
      ? "Arkesel rejected the API key. Verify that the preview secret contains the active SMS API key, without whitespace."
      : providerResponse.status === 403
        ? "Arkesel reports that the SMS gateway is inactive for this account."
        : providerResponse.status === 422
          ? "Arkesel rejected the sandbox request fields. Check sender ID approval and request validation."
          : "Arkesel did not accept the sandbox test request.";
    return json(502, {
      ok: false,
      error: { code: publicCode, message: publicMessage },
    }, requestId, origin);
  }

  return json(200, {
    ok: true,
    data: {
      accepted: true,
      provider: "Arkesel",
      mode: "sandbox",
      sender: ARKESEL_SANDBOX_SENDER_ID,
      provider_message_id: messageId,
      message: "Arkesel accepted the sandbox request. Sandbox messages are not delivered to mobile networks.",
    },
  }, requestId, origin);
}


const ARKESEL_SMS_DELIVERY_CALLBACK_PATH = "/api/v1/webhooks/arkesel/sms-delivery";

function constantTimeHexEquals(expected: string, candidate: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(candidate) || expected.length !== 64) return false;
  let difference = 0;
  const normalized = candidate.toLowerCase();
  for (let index = 0; index < 64; index += 1) {
    difference |= expected.charCodeAt(index) ^ normalized.charCodeAt(index);
  }
  return difference === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyArkeselSmsDeliverySignature(
  timestamp: string,
  signatureHeader: string,
  canonicalPayload: string,
  secret: string,
): Promise<boolean> {
  if (!/^\d{10}$/.test(timestamp)) return false;
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > 300) return false;

  const candidates = signatureHeader.split(",")
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3))
    .filter((part) => /^[a-f0-9]{64}$/i.test(part));
  if (candidates.length === 0) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedContent = `${timestamp}.${canonicalPayload}`;
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedContent));
  const expected = bytesToHex(new Uint8Array(signature));
  return candidates.some((candidate) => constantTimeHexEquals(expected, candidate));
}

async function receiveArkeselSmsDeliveryCallback(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  if (env.APP_ENV !== "non-production") {
    return json(404, { ok: false, error: { code: "SMS_CALLBACK_DISABLED" } }, requestId);
  }
  if (request.method !== "GET") {
    return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId);
  }
  const secret = env.ARKESEL_WEBHOOK_SECRET?.trim() ?? "";
  if (secret.length < 16) {
    return json(503, { ok: false, error: { code: "SMS_CALLBACK_NOT_CONFIGURED" } }, requestId);
  }

  const url = new URL(request.url);
  const smsIds = url.searchParams.getAll("sms_id");
  const statuses = url.searchParams.getAll("status");
  const queryKeys = Array.from(url.searchParams.keys());
  if (smsIds.length !== 1 || statuses.length !== 1 ||
      queryKeys.length !== 2 || queryKeys.some((key) => key !== "sms_id" && key !== "status")) {
    return json(400, { ok: false, error: { code: "INVALID_SMS_CALLBACK_QUERY" } }, requestId);
  }

  const providerMessageId = smsIds[0];
  const deliveryStatus = statuses[0];
  const callbackId = request.headers.get("X-Arkesel-Webhook-Id")?.trim() ?? "";
  const timestamp = request.headers.get("X-Arkesel-Webhook-Timestamp")?.trim() ?? "";
  const signatureHeader = request.headers.get("X-Arkesel-Webhook-Signature") ?? "";
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(providerMessageId) ||
      !/^[A-Z][A-Z0-9_]{0,39}$/.test(deliveryStatus) ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(callbackId) ||
      !/^\d{10}$/.test(timestamp)) {
    return json(400, { ok: false, error: { code: "INVALID_SMS_CALLBACK_FIELDS" } }, requestId);
  }

  // Arkesel signs alphabetically sorted query fields as compact JSON.
  const canonicalPayload = JSON.stringify({ sms_id: providerMessageId, status: deliveryStatus });
  let signatureValid = false;
  try {
    signatureValid = await verifyArkeselSmsDeliverySignature(timestamp, signatureHeader, canonicalPayload, secret);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return json(401, { ok: false, error: { code: "INVALID_SMS_CALLBACK_SIGNATURE" } }, requestId);
  }

  const signedContent = `${timestamp}.${canonicalPayload}`;
  let fingerprint: string;
  let originatingSend: { branch_id: string; actor_profile_id: string } | null;
  try {
    fingerprint = await sha256Hex(signedContent);
    originatingSend = await env.DB.prepare(`
      SELECT branch_id, actor_profile_id
      FROM sms_sandbox_test_audit
      WHERE provider_message_id = ? AND event_type = 'send_accepted'
      ORDER BY created_at DESC
      LIMIT 1
    `).bind(providerMessageId).first<{ branch_id: string; actor_profile_id: string }>();
  } catch {
    return json(503, { ok: false, error: { code: "SMS_CALLBACK_LOOKUP_UNAVAILABLE" } }, requestId);
  }
  if (!originatingSend) {
    return json(200, { ok: true, data: { received: true, ignored: true } }, requestId);
  }

  try {
    const inserted = await env.DB.prepare(`
      INSERT INTO sms_sandbox_delivery_callback
        (callback_id, payload_fingerprint, branch_id, actor_profile_id,
         provider_message_id, delivery_status, provider_timestamp, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `).bind(
      callbackId, fingerprint, originatingSend.branch_id, originatingSend.actor_profile_id,
      providerMessageId, deliveryStatus, Number(timestamp), new Date().toISOString(),
    ).run();
    if (inserted.success && (inserted.meta?.changes ?? 0) === 1) {
      return json(200, { ok: true, data: { received: true, duplicate: false } }, requestId);
    }

    const existing = await env.DB.prepare(`
      SELECT callback_id, payload_fingerprint
      FROM sms_sandbox_delivery_callback
      WHERE callback_id = ? OR payload_fingerprint = ?
      LIMIT 1
    `).bind(callbackId, fingerprint).first<{ callback_id: string; payload_fingerprint: string }>();
    if (existing?.payload_fingerprint === fingerprint) {
      return json(200, { ok: true, data: { received: true, duplicate: true } }, requestId);
    }
    return json(409, { ok: false, error: { code: "SMS_CALLBACK_ID_REUSED" } }, requestId);
  } catch {
    return json(503, { ok: false, error: { code: "SMS_CALLBACK_PERSISTENCE_UNAVAILABLE" } }, requestId);
  }
}

async function checkArkeselSandboxConnection(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  if (env.APP_ENV !== "non-production") {
    return json(404, { ok: false, error: { code: "SMS_SANDBOX_DISABLED" } }, requestId, origin);
  }
  if (request.method !== "GET") {
    return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
  }
  const access = await authorizeRequestCapability(request, env, "sms.sandbox.test");
  if (access.state !== "authorized") {
    return mapCapabilityFailure(access.state, requestId, origin);
  }

  const arkeselApiKey = env.ARKESEL_API_KEY?.trim() ?? "";
  if (arkeselApiKey.length < 8) {
    return json(503, { ok: false, error: { code: "SMS_SANDBOX_NOT_CONFIGURED" } }, requestId, origin);
  }

  let providerResponse: Response;
  let providerPayload: Record<string, unknown> | null = null;
  try {
    providerResponse = await fetch("https://sms.arkesel.com/api/v2/clients/balance-details", {
      method: "GET",
      headers: {
        "api-key": arkeselApiKey,
        "Accept": "application/json",
      },
      signal: AbortSignal.timeout(10000),
    });
    const parsed: unknown = await providerResponse.json().catch(() => null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      providerPayload = parsed as Record<string, unknown>;
    }
  } catch {
    return json(502, {
      ok: false,
      error: { code: "ARKESEL_PROVIDER_UNAVAILABLE", message: "Arkesel could not be reached. No SMS was sent." },
    }, requestId, origin);
  }

  if (providerResponse.status === 401) {
    return json(502, {
      ok: false,
      error: { code: "ARKESEL_API_KEY_REJECTED", message: "Arkesel rejected the preview API key. No SMS was sent." },
    }, requestId, origin);
  }
  if (providerResponse.status === 403) {
    return json(502, {
      ok: false,
      error: { code: "ARKESEL_API_KEY_FORBIDDEN", message: "Arkesel recognised the request but denied access to the account details endpoint. No SMS was sent." },
    }, requestId, origin);
  }
  if (!providerResponse.ok || providerPayload?.status !== "success") {
    return json(502, {
      ok: false,
      error: { code: "ARKESEL_PROVIDER_CHECK_FAILED", message: "Arkesel did not confirm the API connection. No SMS was sent." },
    }, requestId, origin);
  }

  return json(200, {
    ok: true,
    data: {
      connected: true,
      provider: "Arkesel",
      checked_at: new Date().toISOString(),
      message: "Arkesel accepted the preview API key. This read-only check sent no SMS. Arkesel's account-details endpoint returned balance data, which was not displayed or stored.",
    },
  }, requestId, origin);
}

async function listArkeselSandboxDeliveries(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  if (env.APP_ENV !== "non-production") {
    return json(404, { ok: false, error: { code: "SMS_SANDBOX_DISABLED" } }, requestId, origin);
  }
  const access = await authorizeRequestCapability(request, env, "sms.sandbox.test");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 10 : Number(rawLimit);
  if (Array.from(url.searchParams.keys()).some((key) => key !== "limit") ||
      url.searchParams.getAll("limit").length > 1 ||
      !Number.isInteger(limit) || limit < 1 || limit > 20) {
    return json(400, { ok: false, error: { code: "INVALID_SMS_DELIVERY_QUERY" } }, requestId, origin);
  }

  try {
    const rows = await env.DB.prepare(`
      SELECT a.provider_message_id, a.recipient_masked, a.created_at AS submitted_at,
        (SELECT c.delivery_status FROM sms_sandbox_delivery_callback c
         WHERE c.provider_message_id = a.provider_message_id
         ORDER BY c.received_at DESC, c.callback_id DESC LIMIT 1) AS delivery_status,
        (SELECT c.received_at FROM sms_sandbox_delivery_callback c
         WHERE c.provider_message_id = a.provider_message_id
         ORDER BY c.received_at DESC, c.callback_id DESC LIMIT 1) AS delivery_updated_at
      FROM sms_sandbox_test_audit a
      WHERE a.branch_id = ? AND a.event_type = 'send_accepted'
        AND a.provider_message_id IS NOT NULL
      ORDER BY a.created_at DESC
      LIMIT ?
    `).bind(access.activeBranch.branchId, limit).all<{
      provider_message_id: string; recipient_masked: string; submitted_at: string;
      delivery_status: string | null; delivery_updated_at: string | null;
    }>();
    return json(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
  } catch {
    return json(503, { ok: false, error: { code: "SMS_DELIVERY_HISTORY_UNAVAILABLE" } }, requestId, origin);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = crypto.randomUUID();
    const origin = request.headers.get("Origin") ?? undefined;

    if (!requestOriginAllowed(request, env)) {
      return json(403, {
        ok: false,
        error: { code: "ORIGIN_NOT_ALLOWED", message: "This request origin is not allowed." },
      }, requestId);
    }

    if (request.method === "OPTIONS") {
      if (!origin) return new Response(null, { status: 204 });
      return new Response(null, { status: 204, headers: authCorsHeaders(origin) });
    }

    if (url.pathname === "/api/v1/chat" || url.pathname.startsWith("/api/v1/chat/")) {
      try {
        const chatResponse = await handleChatKvRequest(request, env as unknown as ChatKvEnvironment, requestId);
        if (chatResponse) return withSecurityHeaders(chatResponse, origin);
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unknown chat request failure";
        console.error("CHAT_REQUEST_FAILED", JSON.stringify({
          requestId,
          path: url.pathname,
          errorName: error instanceof Error ? error.name : "UnknownError",
          detail: detail.replace(/ticket=[^&\\s]*/gi, "ticket=[redacted]").slice(0, 240),
        }));
        return json(503, { ok: false, error: { code: "CHAT_SERVICE_UNAVAILABLE" } }, requestId, origin);
      }
    }

    // Owner-directed product-scope retirement. These legacy module APIs are
    // deliberately unavailable while retained event, team and contact routes
    // continue through their normal authorization handlers.
    const retiredProductPrefixes = [
      "/api/v1/announcements",
      "/api/v1/content",
      "/api/v1/calendar",
      "/api/v1/reports",
      "/api/v1/areas",
    ];
    if (retiredProductPrefixes.some((prefix) =>
      url.pathname === prefix || url.pathname.startsWith(prefix + "/")
    )) {
      return json(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, requestId, origin);
    }

    const eventMediaPrefix="/api/v1/event-media/";
    if(url.pathname.startsWith(eventMediaPrefix)){
      return serveSignedEventMedia(request,env,requestId,origin);
    }

    const publicEventFlyerMatch = url.pathname.match(/^\/api\/v1\/public-events\/([^/]+)\/flyer$/);
    if (publicEventFlyerMatch) {
      let publicEventId: string;
      try { publicEventId = decodeURIComponent(publicEventFlyerMatch[1]); }
      catch { return json(404, { ok: false, error: { code: "PUBLIC_EVENT_FLYER_NOT_FOUND" } }, requestId, origin); }
      return servePublicEventFlyer(request, env, publicEventId, requestId, origin);
    }

    if (url.pathname === "/api/v1/public-content") {
      if (request.method !== "GET") {
        return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
      }
      try {
        return json(200, { data: await readPublicContent(env.DB, url) }, requestId, origin);
      } catch (error) {
        if (error instanceof PublicContentRequestError) {
          return json(error.status, { error: { code: "PUBLIC_CONTENT_REQUEST_INVALID", message: error.message } }, requestId, origin);
        }
        return json(503, { error: { code: "PUBLIC_CONTENT_UNAVAILABLE", message: "Public information is temporarily unavailable." } }, requestId, origin);
      }
    }

    // Better Auth owns staff login, sessions, sign-out and credential endpoints.
    if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
      if (request.method !== "GET" && request.method !== "POST") {
        return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
      }
      try {
        const authResponse = await createAuth(env).handler(request);
        if (authResponse.status >= 500 && env.APP_ENV !== "production") {
          const responseBody = await authResponse.clone().text();
          const diagnosticCode = /no such table|no such column|sqlite_error/i.test(responseBody)
            ? "D1_SCHEMA_ERROR"
            : /failed query: insert into ["']?rateLimit/i.test(responseBody)
              ? "D1_RATE_LIMIT_WRITE_FAILED"
              : `BETTER_AUTH_HTTP_${authResponse.status}`;
          console.error("BETTER_AUTH_HANDLER_RESPONSE_FAILED", diagnosticCode);
          return json(503, {
            ok: false,
            error: {
              code: "AUTH_SERVICE_UNAVAILABLE",
              diagnostic_code: diagnosticCode,
            },
          }, requestId, origin);
        }
        return withSecurityHeaders(authResponse, origin);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const causeMessage = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
        const diagnosticDetail = [message, causeMessage].filter(Boolean).join(" | ");
        const diagnosticCode = /7500|daily row write limit|free tier/i.test(diagnosticDetail)
          ? "D1_DAILY_WRITE_LIMIT"
          : /no such table|no such column|sqlite_error/i.test(diagnosticDetail)
            ? "D1_SCHEMA_ERROR"
            : /^[A-Z0-9_]+$/.test(message)
              ? message
              : error instanceof Error ? error.name : "AUTH_RUNTIME_ERROR";
        console.error("BETTER_AUTH_HANDLER_FAILED", diagnosticCode);
        return json(503, {
          ok: false,
          error: {
            code: "AUTH_SERVICE_UNAVAILABLE",
            ...(env.APP_ENV !== "production" ? { diagnostic_code: diagnosticCode } : {}),
          },
        }, requestId, origin);
      }
    }


function hasScopedGrant(
  context: Extract<Awaited<ReturnType<typeof resolveStaffContext>>, { state: "authenticated" }>,
  code: string,
  scopeMode: string,
): boolean {
  return !!context.activeBranch?.capabilities.some(
    (grant) => grant.code === code && grant.scopeMode === scopeMode,
  );
}


type NotificationActor = { actorUserId: string; profileId: string };

async function resolveNotificationActor(
  request: Request,
  env: Env,
  branchId: string,
  requestId: string,
  origin?: string,
): Promise<NotificationActor | Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") {
    return mapCapabilityFailure(context.state, requestId, origin);
  }
  if (!context.staff.branches.some((branch) => branch.id === branchId)) {
    return json(403, { ok: false, error: { code: "BRANCH_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const profile = await env.DB.prepare(
    "SELECT must_change_password FROM staff_profile WHERE id = ? LIMIT 1",
  ).bind(context.staff.profileId).first<{ must_change_password: number }>();
  if (!profile) {
    return json(403, { ok: false, error: { code: "STAFF_ACCOUNT_NOT_ACTIVE" } }, requestId, origin);
  }
  if (profile.must_change_password === 1) {
    return json(403, { ok: false, error: { code: "PASSWORD_CHANGE_REQUIRED" } }, requestId, origin);
  }
  return { actorUserId: context.staff.userId, profileId: context.staff.profileId };
}

async function listStaffNotifications(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const branchId = url.searchParams.get("branch_id") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId)) {
    return json(400, { ok: false, error: { code: "INVALID_BRANCH" } }, requestId, origin);
  }
  const actor = await resolveNotificationActor(request, env, branchId, requestId, origin);
  if (actor instanceof Response) return actor;
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit === null ? 30 : Number(rawLimit);
  const limit = Number.isInteger(parsedLimit) ? Math.max(1, Math.min(50, parsedLimit)) : 30;
  const [items, unread] = await Promise.all([
    env.DB.prepare(`
      SELECT id, category, title, body, target_type, target_id, created_at, read_at
      FROM staff_notification
      WHERE recipient_user_id = ? AND branch_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).bind(actor.actorUserId, branchId, limit).all<{
      id: string; category: string; title: string; body: string;
      target_type: string | null; target_id: string | null;
      created_at: string; read_at: string | null;
    }>(),
    env.DB.prepare(`
      SELECT COUNT(*) AS unread_count
      FROM staff_notification
      WHERE recipient_user_id = ? AND branch_id = ? AND read_at IS NULL
    `).bind(actor.actorUserId, branchId).first<{ unread_count: number }>(),
  ]);
  return json(200, {
    ok: true,
    data: { notifications: items.results ?? [], unread_count: unread?.unread_count ?? 0 },
  }, requestId, origin);
}

async function markStaffNotificationsRead(
  request: Request,
  env: Env,
  branchId: string,
  notificationId: string | null,
  requestId: string,
  origin?: string,
): Promise<Response> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId)) {
    return json(400, { ok: false, error: { code: "INVALID_BRANCH" } }, requestId, origin);
  }
  const actor = await resolveNotificationActor(request, env, branchId, requestId, origin);
  if (actor instanceof Response) return actor;
  const now = new Date().toISOString();
  if (notificationId === null) {
    const result = await env.DB.prepare(`
      UPDATE staff_notification
      SET read_at = ?
      WHERE recipient_user_id = ? AND branch_id = ? AND read_at IS NULL
    `).bind(now, actor.actorUserId, branchId).run();
    return json(200, {
      ok: true,
      data: { updated_count: result.meta?.changes ?? 0 },
    }, requestId, origin);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notificationId)) {
    return json(404, { ok: false, error: { code: "NOT_FOUND" } }, requestId, origin);
  }
  const result = await env.DB.prepare(`
    UPDATE staff_notification
    SET read_at = ?
    WHERE id = ? AND recipient_user_id = ? AND branch_id = ? AND read_at IS NULL
  `).bind(now, notificationId, actor.actorUserId, branchId).run();
  return json(200, {
    ok: true,
    data: { updated: (result.meta?.changes ?? 0) === 1 },
  }, requestId, origin);
}

async function getStaffPushPublicKey(
  request: Request, env: Env, requestId: string, origin?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const branchId = url.searchParams.get("branch_id") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId) ||
      [...url.searchParams.keys()].some((key) => key !== "branch_id")) {
    return json(400, { ok: false, error: { code: "INVALID_BRANCH" } }, requestId, origin);
  }
  const actor = await resolveNotificationActor(request, env, branchId, requestId, origin);
  if (actor instanceof Response) return actor;
  try {
    const vapid = await ensureWebPushVapidKeys(env.DB, env.BETTER_AUTH_SECRET);
    return json(200, { ok: true, data: { public_key: vapid.publicKey } }, requestId, origin);
  } catch {
    return json(503, { ok: false, error: { code: "WEB_PUSH_NOT_CONFIGURED" } }, requestId, origin);
  }
}

async function checkStaffPushSubscription(
  request: Request, env: Env, requestId: string, origin?: string,
): Promise<Response> {
  const body = await readJsonBody(request, 4096);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  if (!isPlainObject(body.value) ||
      Object.keys(body.value).some((key) => key !== "branch_id" && key !== "endpoint") ||
      typeof body.value.branch_id !== "string" || typeof body.value.endpoint !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.value.branch_id) ||
      body.value.endpoint.length > 2048 || !isAllowedPushEndpoint(body.value.endpoint)) {
    return json(400, { ok: false, error: { code: "INVALID_PUSH_SUBSCRIPTION" } }, requestId, origin);
  }
  const actor = await resolveNotificationActor(request, env, body.value.branch_id, requestId, origin);
  if (actor instanceof Response) return actor;
  try {
    // Return only a boolean for the current authenticated profile. Never
    // disclose endpoint ownership, encryption material or other devices.
    const row = await env.DB.prepare(
      "SELECT 1 AS subscribed FROM staff_push_subscription WHERE staff_profile_id = ? AND endpoint = ? LIMIT 1",
    ).bind(actor.profileId, body.value.endpoint).first<{ subscribed: number }>();
    return json(200, { ok: true, data: { subscribed: row?.subscribed === 1 } }, requestId, origin);
  } catch {
    return json(503, { ok: false, error: { code: "PUSH_SUBSCRIPTION_STATUS_UNAVAILABLE" } }, requestId, origin);
  }
}

async function manageStaffPushSubscription(
  request: Request, env: Env, requestId: string, origin?: string,
): Promise<Response> {
  const body = await readJsonBody(request, 8192);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  if (!isPlainObject(body.value)) return json(400, { ok: false, error: { code: "INVALID_PUSH_SUBSCRIPTION" } }, requestId, origin);
  const payload = body.value;
  const allowedKeys = request.method === "POST" ? ["branch_id", "endpoint", "keys"] : ["branch_id", "endpoint"];
  if (Object.keys(payload).some((key) => !allowedKeys.includes(key)) ||
      typeof payload.branch_id !== "string" || typeof payload.endpoint !== "string" ||
      !isAllowedPushEndpoint(payload.endpoint) || payload.endpoint.length > 2048) {
    return json(400, { ok: false, error: { code: "INVALID_PUSH_SUBSCRIPTION" } }, requestId, origin);
  }
  const actor = await resolveNotificationActor(request, env, payload.branch_id, requestId, origin);
  if (actor instanceof Response) return actor;
  try {
    if (request.method === "DELETE") {
      const result = await env.DB.prepare(`DELETE FROM staff_push_subscription WHERE staff_profile_id = ? AND endpoint = ?`).bind(actor.profileId, payload.endpoint).run();
      return json(200, { ok: true, data: { removed: (result.meta?.changes ?? 0) > 0 } }, requestId, origin);
    }
    if (!isPlainObject(payload.keys) ||
        Object.keys(payload.keys).some((key) => key !== "p256dh" && key !== "auth") ||
        typeof payload.keys.p256dh !== "string" || typeof payload.keys.auth !== "string" ||
        !isValidPushKeyMaterial(payload.keys.p256dh, payload.keys.auth)) {
      return json(400, { ok: false, error: { code: "INVALID_PUSH_SUBSCRIPTION_KEYS" } }, requestId, origin);
    }
    const now = new Date().toISOString();
    const result = await env.DB.prepare(`
      INSERT INTO staff_push_subscription
        (id, staff_profile_id, endpoint, p256dh, auth_secret, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET
        staff_profile_id = excluded.staff_profile_id, p256dh = excluded.p256dh,
        auth_secret = excluded.auth_secret, updated_at = excluded.updated_at
    `).bind(crypto.randomUUID(), actor.profileId, payload.endpoint, payload.keys.p256dh, payload.keys.auth, now, now).run();
    if (!result.success) throw new Error("PUSH_SUBSCRIPTION_WRITE_FAILED");
    return json(200, { ok: true, data: { subscribed: true } }, requestId, origin);
  } catch {
    return json(503, { ok: false, error: { code: "PUSH_SUBSCRIPTION_PERSISTENCE_FAILED" } }, requestId, origin);
  }
}

async function listPrayerQueue(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!hasScopedGrant(context, "prayer.request.share", "branch")) {
    return json(403, { ok: false, error: { code: "PRAYER_QUEUE_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  const rawOffset = url.searchParams.get("offset");
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000 ||
      [...url.searchParams.keys()].some((key) => key !== "limit" && key !== "offset")) {
    return json(400, { ok: false, error: { code: "INVALID_PRAYER_QUEUE_QUERY" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const actorAuthorized = `
    EXISTS (
      SELECT 1
      FROM staff_profile actor
      JOIN staff_role_assignment ra ON ra.staff_profile_id = actor.id
      JOIN role r ON r.id = ra.role_id AND r.is_active = 1
      JOIN role_capability rc ON rc.role_id = r.id
      JOIN capability cap ON cap.id = rc.capability_id AND cap.is_active = 1
      WHERE actor.id = ? AND actor.account_status = 'active'
        AND ra.branch_id = prayer_request.branch_id
        AND ra.revoked_at IS NULL AND ra.starts_at <= ?
        AND (ra.ends_at IS NULL OR ra.ends_at > ?)
        AND cap.code = 'prayer.request.share' AND rc.scope_mode = 'branch'
    )
  `;
  const batch = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO prayer_access_audit
        (id, prayer_request_id, branch_id, actor_user_id, action, reason, request_id, accessed_at, safe_metadata)
      SELECT 'prayer-queue-' || lower(hex(randomblob(16))), prayer_request.id,
             prayer_request.branch_id, ?, 'read',
             'Prayer queue metadata accessed for assignment', ?, ?,
             json_object('projection', 'metadata_only')
      FROM prayer_request
      WHERE prayer_request.branch_id = ?
        AND prayer_request.status IN ('open','assigned','in_progress')
        AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
        AND ${actorAuthorized}
      ORDER BY prayer_request.created_at ASC, prayer_request.id ASC
      LIMIT ?
    `).bind(
      context.staff.userId, requestId, now, context.activeBranch.branchId,
      now, context.staff.profileId, now, now, limit,
    ),
    env.DB.prepare(`
      INSERT INTO sensitive_record_access_audit
        (id, branch_id, actor_profile_id, record_type, record_id, action, purpose, share_reference, created_at)
      SELECT 'prayer-queue-meta-' || lower(hex(randomblob(16))),
             prayer_request.branch_id, ?, 'prayer_request', prayer_request.id,
             'read', 'Admin/Pastor accessed prayer queue metadata for assignment', NULL, ?
      FROM prayer_request
      WHERE prayer_request.branch_id = ?
        AND prayer_request.status IN ('open','assigned','in_progress')
        AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
        AND ${actorAuthorized}
      ORDER BY prayer_request.created_at ASC, prayer_request.id ASC
      LIMIT ?
    `).bind(
      context.staff.profileId, now, context.activeBranch.branchId, now,
      context.staff.profileId, now, now, limit,
    ),
    env.DB.prepare(`
      SELECT id, status, sensitivity, expires_at, created_at, updated_at
      FROM prayer_request
      WHERE branch_id = ?
        AND status IN ('open','assigned','in_progress')
        AND (expires_at IS NULL OR expires_at > ?)
        AND ${actorAuthorized}
      ORDER BY created_at ASC, id ASC
      LIMIT ?
    `).bind(
      context.activeBranch.branchId, now,
      context.staff.profileId, now, now, limit,
    ),
  ]);
  const rows = (batch[2] as unknown as {
    results?: Array<{ id: string; status: string; sensitivity: string; expires_at: string | null; created_at: string; updated_at: string }>;
  })?.results ?? [];
  if (!batch[0]?.success || !batch[1]?.success ||
      (batch[0]?.meta?.changes ?? 0) !== rows.length ||
      (batch[1]?.meta?.changes ?? 0) !== rows.length) {
    return json(503, { ok: false, error: { code: "PRAYER_QUEUE_AUDIT_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, requests: rows }, requestId, origin);
}

async function listAssignedPrayerRequests(
  request: Request,
  env: Env,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!hasScopedGrant(context, "prayer.request.read.assigned", "assigned")) {
    return json(403, { ok: false, error: { code: "PRAYER_ASSIGNMENT_READ_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  const rawOffset = url.searchParams.get("offset");
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000 ||
      [...url.searchParams.keys()].some((key) => key !== "limit" && key !== "offset")) {
    return json(400, { ok: false, error: { code: "INVALID_ASSIGNED_PRAYER_QUERY" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const activeAssignment = `
    prayer_assignment.intercessor_user_id = ?
    AND prayer_assignment.branch_id = prayer_request.branch_id
    AND prayer_assignment.revoked_at IS NULL
    AND prayer_assignment.starts_at <= ?
    AND (prayer_assignment.ends_at IS NULL OR prayer_assignment.ends_at > ?)
    AND EXISTS (
      SELECT 1
      FROM staff_role_assignment ra
      JOIN role r ON r.id = ra.role_id AND r.is_active = 1
      JOIN role_capability rc ON rc.role_id = r.id
      JOIN capability cap ON cap.id = rc.capability_id AND cap.is_active = 1
      WHERE ra.staff_profile_id = ?
        AND ra.branch_id = prayer_request.branch_id
        AND ra.revoked_at IS NULL
        AND ra.starts_at <= ?
        AND (ra.ends_at IS NULL OR ra.ends_at > ?)
        AND cap.code = 'prayer.request.read.assigned'
        AND rc.scope_mode = 'assigned'
    )
  `;
  const batch = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO prayer_access_audit
        (id, prayer_request_id, branch_id, actor_user_id, action, reason, request_id, accessed_at, safe_metadata)
      SELECT 'prayer-read-' || lower(hex(randomblob(16))), prayer_request.id,
             prayer_request.branch_id, ?, 'read',
             'Assigned intercessor read through active assignment', ?, ?,
             json_object('access_mode', 'assigned')
      FROM prayer_request
      JOIN prayer_assignment ON prayer_assignment.prayer_request_id = prayer_request.id
      WHERE prayer_request.branch_id = ?
        AND prayer_request.status IN ('assigned','in_progress','answered')
        AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
        AND ${activeAssignment}
      ORDER BY prayer_request.created_at DESC, prayer_request.id DESC
      LIMIT ? OFFSET ?
    `).bind(
      context.staff.userId, requestId, now, context.activeBranch.branchId, now,
      context.staff.userId, now, now, context.staff.profileId, now, now, limit, offset,
    ),
    env.DB.prepare(`
      INSERT INTO sensitive_record_access_audit
        (id, branch_id, actor_profile_id, record_type, record_id, action, purpose, share_reference, created_at)
      SELECT 'prayer-read-meta-' || lower(hex(randomblob(16))),
             prayer_request.branch_id, ?, 'prayer_request', prayer_request.id,
             'read', 'Assigned intercessor accessed narrative through active assignment',
             prayer_assignment.id, ?
      FROM prayer_request
      JOIN prayer_assignment ON prayer_assignment.prayer_request_id = prayer_request.id
            WHERE prayer_request.branch_id = ?
        AND prayer_request.status IN ('assigned','in_progress','answered')
        AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
        AND ${activeAssignment}
      ORDER BY prayer_request.created_at DESC, prayer_request.id DESC
      LIMIT ? OFFSET ?
    `).bind(
      context.staff.profileId, now, context.activeBranch.branchId, now,
      context.staff.userId, now, now, context.staff.profileId, now, now, limit, offset,
    ),
    env.DB.prepare(`
      SELECT prayer_request.id, prayer_request.request_text, prayer_request.status,
             prayer_request.sensitivity, prayer_request.expires_at,
             prayer_request.answered_at, prayer_request.created_at, prayer_request.updated_at,
             prayer_assignment.starts_at AS assignment_starts_at,
             prayer_assignment.ends_at AS assignment_ends_at
      FROM prayer_request
      JOIN prayer_assignment ON prayer_assignment.prayer_request_id = prayer_request.id
            WHERE prayer_request.branch_id = ?
        AND prayer_request.status IN ('assigned','in_progress','answered')
        AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
        AND ${activeAssignment}
      ORDER BY prayer_request.created_at DESC, prayer_request.id DESC
      LIMIT ? OFFSET ?
    `).bind(
      context.activeBranch.branchId, now,
      context.staff.userId, now, now, context.staff.profileId, now, now, limit, offset,
    ),
  ]);
  const rows = (batch[2] as unknown as {
    results?: Array<{ id: string; request_text: string; status: string; sensitivity: string; expires_at: string | null; answered_at: string | null; created_at: string; updated_at: string; assignment_starts_at: string; assignment_ends_at: string | null }>;
  })?.results ?? [];
  if (!batch[0]?.success || !batch[1]?.success ||
      (batch[0]?.meta?.changes ?? 0) !== rows.length ||
      (batch[1]?.meta?.changes ?? 0) !== rows.length) {
    return json(503, { ok: false, error: { code: "PRAYER_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const totalRow = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM prayer_request
    JOIN prayer_assignment ON prayer_assignment.prayer_request_id = prayer_request.id
    WHERE prayer_request.branch_id = ?
      AND prayer_request.status IN ('assigned','in_progress','answered')
      AND (prayer_request.expires_at IS NULL OR prayer_request.expires_at > ?)
      AND ${activeAssignment}
  `).bind(
    context.activeBranch.branchId, now,
    context.staff.userId, now, now, context.staff.profileId, now, now,
  ).first<{ total: number }>();
  return json(200, {
    ok: true,
    data: { requests: rows, total: totalRow?.total ?? 0, limit, offset },
  }, requestId, origin);
}

async function sharePrayerRequest(
  request: Request,
  env: Env,
  prayerRequestId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "prayer.request.share");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { staff_profile_id?: unknown; purpose?: unknown; starts_at?: unknown; ends_at?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => !["staff_profile_id","purpose","starts_at","ends_at"].includes(key))) {
    return json(400, { ok: false, error: { code: "INVALID_PRAYER_SHARE_BODY" } }, requestId, origin);
  }
  const recipientProfileId = typeof payload.staff_profile_id === "string" ? payload.staff_profile_id.trim() : "";
  const purpose = typeof payload.purpose === "string" ? payload.purpose.trim() : "";
  const now = new Date().toISOString();
  const startsAt = parseIsoTimestamp(payload.starts_at, now);
  const endsAt = payload.ends_at === undefined || payload.ends_at === null || payload.ends_at === ""
    ? null : parseIsoTimestamp(payload.ends_at, "");
  if (
    !recipientProfileId || recipientProfileId.length > 128 ||
    purpose.length < 10 || purpose.length > 300 ||
    !startsAt || startsAt < now ||
    (payload.ends_at !== undefined && payload.ends_at !== null && payload.ends_at !== "" && !endsAt) ||
    (endsAt !== null && endsAt <= startsAt)
  ) {
    return json(400, { ok: false, error: { code: "INVALID_PRAYER_SHARE_DETAILS" } }, requestId, origin);
  }
  const requestRow = await env.DB.prepare(`
    SELECT id FROM prayer_request
    WHERE id = ? AND branch_id = ? AND status IN ('open','assigned','in_progress')
      AND (expires_at IS NULL OR expires_at > ?)
    LIMIT 1
  `).bind(prayerRequestId, access.activeBranch.branchId, now).first<{ id: string }>();
  if (!requestRow) return json(404, { ok: false, error: { code: "PRAYER_REQUEST_NOT_AVAILABLE" } }, requestId, origin);
  const recipient = await env.DB.prepare(`
    SELECT sp.id, sp.auth_user_id
    FROM staff_profile sp
    JOIN staff_role_assignment ra ON ra.staff_profile_id = sp.id
    JOIN role r ON r.id = ra.role_id AND r.is_active = 1
    WHERE sp.id = ? AND sp.account_status = 'active'
      AND r.code = 'prayer_intercessor'
      AND ra.branch_id = ? AND ra.revoked_at IS NULL
      AND ra.starts_at <= ? AND (ra.ends_at IS NULL OR ra.ends_at > ?)
    LIMIT 1
  `).bind(recipientProfileId, access.activeBranch.branchId, now, now).first<{
    id: string; auth_user_id: string;
  }>();
  if (!recipient) return json(400, { ok: false, error: { code: "RECIPIENT_NOT_ACTIVE_INTERCESSOR" } }, requestId, origin);

  const shareId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO staff_record_share
          (id, branch_id, record_type, record_id, staff_profile_id, granted_by,
           purpose, starts_at, ends_at, created_at)
        SELECT ?, p.branch_id, 'prayer_request', p.id, ?, ?, ?, ?, ?, ?
        FROM prayer_request p
        WHERE p.id = ? AND p.branch_id = ?
          AND p.status IN ('open','assigned','in_progress')
          AND (p.expires_at IS NULL OR p.expires_at > ?)
      `).bind(
        shareId, recipient.id, access.staff.profileId, purpose, startsAt, endsAt, now,
        prayerRequestId, access.activeBranch.branchId, now,
      ),
      env.DB.prepare(`
        INSERT INTO prayer_assignment
          (id, prayer_request_id, branch_id, intercessor_user_id, assigned_by, starts_at, ends_at, created_at)
        SELECT ?, p.id, p.branch_id, ?, ?, ?, ?, ?
        FROM prayer_request p
        JOIN staff_record_share s
          ON s.record_type = 'prayer_request' AND s.record_id = p.id
         AND s.branch_id = p.branch_id AND s.staff_profile_id = ?
         AND s.revoked_at IS NULL
        WHERE p.id = ? AND p.branch_id = ?
      `).bind(
        assignmentId, recipient.auth_user_id, access.staff.userId,
        startsAt, endsAt, now, recipient.id, prayerRequestId, access.activeBranch.branchId,
      ),
      env.DB.prepare(`
        UPDATE prayer_request SET status = 'assigned', updated_at = ?
        WHERE id = ? AND branch_id = ? AND status = 'open'
      `).bind(now, prayerRequestId, access.activeBranch.branchId),
    ]);
    if (results.some((result) => !result.success) ||
        (results[0]?.meta?.changes ?? 0) < 1 ||
        (results[1]?.meta?.changes ?? 0) < 1) {
      throw new Error("PRAYER_SHARE_CREATE_FAILED");
    }
  } catch {
    return json(409, { ok: false, error: { code: "PRAYER_SHARE_CONFLICT" } }, requestId, origin);
  }
  return json(201, {
    ok: true,
    share_id: shareId,
    assignment_id: assignmentId,
    staff_profile_id: recipient.id,
    starts_at: startsAt,
    ends_at: endsAt,
  }, requestId, origin);
}

async function revokePrayerShare(
  request: Request,
  env: Env,
  prayerRequestId: string,
  shareId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const access = await authorizeRequestCapability(request, env, "prayer.request.share");
  if (access.state !== "authorized") return mapCapabilityFailure(access.state, requestId, origin);
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { reason?: unknown };
  const reason = payload && typeof payload === "object" && !Array.isArray(payload) &&
    typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "reason") ||
      reason.length < 10 || reason.length > 300) {
    return json(400, { ok: false, error: { code: "INVALID_PRAYER_SHARE_REVOCATION" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE staff_record_share
        SET revoked_at = ?, revoked_by = ?, revocation_reason = ?
        WHERE id = ? AND branch_id = ? AND record_type = 'prayer_request'
          AND record_id = ? AND revoked_at IS NULL
      `).bind(
        now, access.staff.profileId, reason, shareId,
        access.activeBranch.branchId, prayerRequestId,
      ),
      env.DB.prepare(`
        UPDATE prayer_assignment
        SET revoked_at = ?, revoked_by = ?, revocation_reason = ?
        WHERE prayer_request_id = ? AND branch_id = ?
          AND intercessor_user_id = (
            SELECT recipient.auth_user_id
            FROM staff_record_share s
            JOIN staff_profile recipient ON recipient.id = s.staff_profile_id
            WHERE s.id = ? AND s.revoked_at = ?
          )
          AND revoked_at IS NULL
      `).bind(
        now, access.staff.userId, reason, prayerRequestId, access.activeBranch.branchId, shareId, now,
      ),
    ]);
    if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) < 1) {
      return json(404, { ok: false, error: { code: "ACTIVE_PRAYER_SHARE_NOT_FOUND" } }, requestId, origin);
    }
  } catch {
    return json(409, { ok: false, error: { code: "PRAYER_SHARE_REVOCATION_CONFLICT" } }, requestId, origin);
  }
  return json(200, { ok: true, share_id: shareId, revoked_at: now }, requestId, origin);
}

async function updatePrayerRequestStatus(
  request: Request,
  env: Env,
  prayerRequestId: string,
  requestId: string,
  origin?: string,
): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!hasScopedGrant(context, "prayer.request.respond", "explicit_share")) {
    return json(403, { ok: false, error: { code: "PRAYER_RESPONSE_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return json(body.status, { ok: false, error: { code: body.status === 413 ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } }, requestId, origin);
  const payload = body.value as { status?: unknown };
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || typeof payload.status !== "string" ||
      !["in_progress","answered"].includes(payload.status)) {
    return json(400, { ok: false, error: { code: "INVALID_PRAYER_STATUS" } }, requestId, origin);
  }
  const nextStatus = payload.status;
  const now = new Date().toISOString();
  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE prayer_request
      SET status = ?, answered_at = CASE WHEN ? = 'answered' THEN ? ELSE NULL END,
          updated_at = ?
      WHERE id = ? AND branch_id = ?
        AND status IN ('open','assigned','in_progress')
        AND (expires_at IS NULL OR expires_at > ?)
        AND EXISTS (
          SELECT 1 FROM prayer_assignment pa
          WHERE pa.prayer_request_id = prayer_request.id
            AND pa.branch_id = prayer_request.branch_id
            AND pa.intercessor_user_id = ?
            AND pa.revoked_at IS NULL
            AND pa.starts_at <= ? AND (pa.ends_at IS NULL OR pa.ends_at > ?)
        )
        AND EXISTS (
          SELECT 1 FROM staff_record_share s
          WHERE s.record_type = 'prayer_request' AND s.record_id = prayer_request.id
            AND s.branch_id = prayer_request.branch_id
            AND s.staff_profile_id = ?
            AND s.revoked_at IS NULL
            AND s.starts_at <= ? AND (s.ends_at IS NULL OR s.ends_at > ?)
        )
        AND EXISTS (
          SELECT 1 FROM staff_role_assignment ra
          JOIN role r ON r.id = ra.role_id AND r.is_active = 1
          JOIN role_capability rc ON rc.role_id = r.id
          JOIN capability cap ON cap.id = rc.capability_id AND cap.is_active = 1
          JOIN staff_profile sp ON sp.id = ra.staff_profile_id
          WHERE sp.auth_user_id = ? AND sp.account_status = 'active'
            AND ra.branch_id = prayer_request.branch_id
            AND ra.revoked_at IS NULL AND ra.starts_at <= ?
            AND (ra.ends_at IS NULL OR ra.ends_at > ?)
            AND cap.code = 'prayer.request.respond' AND rc.scope_mode = 'explicit_share'
        )
    `).bind(
      nextStatus, nextStatus, now, now,
      prayerRequestId, context.activeBranch.branchId, now,
      context.staff.userId, now, now,
      context.staff.profileId, now, now,
      context.staff.userId, now, now,
    ),
    env.DB.prepare(`
      INSERT INTO prayer_access_audit
        (id, prayer_request_id, branch_id, actor_user_id, action, reason, request_id, accessed_at, safe_metadata)
      SELECT ?, prayer_request.id, prayer_request.branch_id, ?, 'update',
             'Assigned intercessor updated prayer status', ?, ?, ?
      FROM prayer_request
      WHERE prayer_request.id = ? AND prayer_request.branch_id = ?
        AND changes() = 1
    `).bind(
      crypto.randomUUID(), context.staff.userId, requestId, now,
      JSON.stringify({ status: nextStatus }),
      prayerRequestId, context.activeBranch.branchId,
    ),
    env.DB.prepare(`
      INSERT INTO sensitive_record_access_audit
        (id, branch_id, actor_profile_id, record_type, record_id, action, purpose, share_reference, created_at)
      SELECT 'prayer-status-' || lower(hex(randomblob(16))), p.branch_id, ?,
             'prayer_request', p.id, 'updated',
             'Assigned intercessor updated prayer request status', s.id, ?
      FROM prayer_request p
      JOIN staff_record_share s
        ON s.record_type = 'prayer_request' AND s.record_id = p.id
       AND s.branch_id = p.branch_id AND s.staff_profile_id = ?
      WHERE p.id = ? AND p.branch_id = ? AND p.status = ?
        AND changes() = 1
    `).bind(
      context.staff.profileId, now, context.staff.profileId,
      prayerRequestId, context.activeBranch.branchId, nextStatus,
    ),
  ]);
  if (results.some((result) => !result.success) ||
      (results[0]?.meta?.changes ?? 0) !== 1 ||
      (results[1]?.meta?.changes ?? 0) !== 1 ||
      (results[2]?.meta?.changes ?? 0) !== 1) {
    return json(404, { ok: false, error: { code: "ASSIGNED_PRAYER_REQUEST_NOT_FOUND" } }, requestId, origin);
  }
  return json(200, { ok: true, prayer_request_id: prayerRequestId, status: nextStatus }, requestId, origin);
}


async function readSensitivePrayerRequest(request: Request, env: Env, prayerRequestId: string, requestId: string, origin?: string): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!isUuidValue(prayerRequestId)) return json(400, { ok: false, error: { code: "INVALID_PRAYER_REQUEST_ID" } }, requestId, origin);
  const body = await readJsonBody(request, 4096);
  if (!body.ok || !isPlainObject(body.value)) return json(body.ok ? 400 : body.status, { ok: false, error: { code: "INVALID_PASTORAL_READ" } }, requestId, origin);
  const payload = body.value;
  if (Object.keys(payload).some((key) => !["branch_id", "access_mode", "reason_code"].includes(key)) ||
      payload.branch_id !== context.activeBranch.branchId ||
      (payload.access_mode !== "assigned" && payload.access_mode !== "oversight")) {
    return json(400, { ok: false, error: { code: "INVALID_PASTORAL_READ" } }, requestId, origin);
  }
  const accessMode = payload.access_mode;
  const reasonCode = payload.reason_code;
  const reasons = ["pastoral_review", "continuity_of_care", "safeguarding_concern", "complaint_review", "administrative_review"];
  if ((accessMode === "assigned" && reasonCode !== undefined && reasonCode !== null) ||
      (accessMode === "oversight" && (typeof reasonCode !== "string" || !reasons.includes(reasonCode)))) {
    return json(400, { ok: false, error: { code: "OVERSIGHT_REASON_REQUIRED" } }, requestId, origin);
  }
  const requiredCapability = accessMode === "oversight" ? "prayer.oversight.read" : "prayer.request.read.assigned";
  const requiredScope = accessMode === "oversight" ? "oversight" : "assigned";
  if (!context.activeBranch.capabilities.some((grant) => grant.code === requiredCapability && grant.scopeMode === requiredScope)) {
    return json(403, { ok: false, error: { code: "PASTORAL_READ_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const assignmentClause = accessMode === "assigned" ? `
    AND EXISTS (SELECT 1 FROM prayer_assignment pa
      WHERE pa.prayer_request_id = p.id AND pa.branch_id = p.branch_id
        AND pa.intercessor_user_id = ? AND pa.revoked_at IS NULL
        AND pa.starts_at <= ? AND (pa.ends_at IS NULL OR pa.ends_at > ?))
  ` : "";
  const assignmentValues = accessMode === "assigned" ? [context.staff.userId, now, now] : [];
  let batch;
  try {
    batch = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO prayer_access_audit
          (id, prayer_request_id, branch_id, actor_user_id, action, reason, request_id, safe_metadata, accessed_at)
        SELECT ?, p.id, p.branch_id, ?, ?, ?, ?, json_object('access_mode', ?), ?
        FROM prayer_request p
        WHERE p.id = ? AND p.branch_id = ? AND (p.expires_at IS NULL OR p.expires_at > ?)
          ${assignmentClause}
      `).bind(
        crypto.randomUUID(), context.staff.userId, accessMode === "oversight" ? "oversight" : "read",
        accessMode === "oversight" ? reasonCode : null, requestId, accessMode, now,
        prayerRequestId, context.activeBranch.branchId, now, ...assignmentValues,
      ),
      env.DB.prepare(`
        INSERT INTO sensitive_record_access_audit
          (id, branch_id, actor_profile_id, record_type, record_id, action, purpose, share_reference, created_at)
        SELECT ?, p.branch_id, ?, 'prayer_request', p.id, 'read', ?, NULL, ?
        FROM prayer_request p
        WHERE p.id = ? AND p.branch_id = ? AND (p.expires_at IS NULL OR p.expires_at > ?)
          ${assignmentClause}
      `).bind(
        crypto.randomUUID(), context.staff.profileId,
        accessMode === "oversight" ? "oversight:" + reasonCode : "assigned_prayer_read",
        now, prayerRequestId, context.activeBranch.branchId, now, ...assignmentValues,
      ),
      env.DB.prepare(`
        SELECT p.id, p.branch_id, p.request_text, p.status, p.sensitivity,
               p.expires_at, p.answered_at, p.created_at, p.updated_at
        FROM prayer_request p
        WHERE p.id = ? AND p.branch_id = ? AND (p.expires_at IS NULL OR p.expires_at > ?)
          ${assignmentClause}
        LIMIT 1
      `).bind(prayerRequestId, context.activeBranch.branchId, now, ...assignmentValues),
    ]);
  } catch {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const row = (batch[2] as { results?: Array<Record<string, unknown>> })?.results?.[0];
  if (!batch[0]?.success || !batch[1]?.success) {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const prayerAuditChanges = batch[0]?.meta?.changes ?? 0;
  const sensitiveAuditChanges = batch[1]?.meta?.changes ?? 0;
  if (!row && prayerAuditChanges === 0 && sensitiveAuditChanges === 0) {
    return json(404, { ok: false, error: { code: "PASTORAL_RECORD_NOT_FOUND" } }, requestId, origin);
  }
  if (prayerAuditChanges !== 1 || sensitiveAuditChanges !== 1 || !row) {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  return json(200, { ok: true, data: { request: row } }, requestId, origin);
}

async function readSensitiveCareRecord(request: Request, env: Env, careRecordId: string, requestId: string, origin?: string): Promise<Response> {
  const context = await resolveStaffContext(request, env);
  if (context.state !== "authenticated") return mapCapabilityFailure(context.state, requestId, origin);
  if (!context.activeBranch) return mapCapabilityFailure("branch_required", requestId, origin);
  if (!isUuidValue(careRecordId)) return json(400, { ok: false, error: { code: "INVALID_CARE_RECORD_ID" } }, requestId, origin);
  const body = await readJsonBody(request, 4096);
  if (!body.ok || !isPlainObject(body.value)) return json(body.ok ? 400 : body.status, { ok: false, error: { code: "INVALID_PASTORAL_READ" } }, requestId, origin);
  const payload = body.value;
  if (Object.keys(payload).some((key) => !["branch_id", "access_mode", "reason_code"].includes(key)) ||
      payload.branch_id !== context.activeBranch.branchId ||
      (payload.access_mode !== "assigned" && payload.access_mode !== "oversight")) {
    return json(400, { ok: false, error: { code: "INVALID_PASTORAL_READ" } }, requestId, origin);
  }
  const accessMode = payload.access_mode;
  const reasonCode = payload.reason_code;
  const reasons = ["pastoral_review", "continuity_of_care", "safeguarding_concern", "complaint_review", "administrative_review"];
  if ((accessMode === "assigned" && reasonCode !== undefined && reasonCode !== null) ||
      (accessMode === "oversight" && (typeof reasonCode !== "string" || !reasons.includes(reasonCode)))) {
    return json(400, { ok: false, error: { code: "OVERSIGHT_REASON_REQUIRED" } }, requestId, origin);
  }
  const requiredCapability = accessMode === "oversight" ? "care.oversight.read" : "care.record.read.assigned";
  const requiredScope = accessMode === "oversight" ? "oversight" : "assigned";
  if (!context.activeBranch.capabilities.some((grant) => grant.code === requiredCapability && grant.scopeMode === requiredScope)) {
    return json(403, { ok: false, error: { code: "PASTORAL_READ_NOT_AUTHORIZED" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const assignmentClause = accessMode === "assigned" ? `
    AND EXISTS (SELECT 1 FROM care_assignment ca
      WHERE ca.care_record_id = cr.id AND ca.branch_id = cr.branch_id
        AND ca.assignee_user_id = ? AND ca.revoked_at IS NULL
        AND ca.starts_at <= ? AND (ca.ends_at IS NULL OR ca.ends_at > ?))
  ` : "";
  const assignmentValues = accessMode === "assigned" ? [context.staff.userId, now, now] : [];
  let batch;
  try {
    batch = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO care_access_audit
          (id, care_record_id, branch_id, actor_user_id, action, reason, request_id, safe_metadata, accessed_at)
        SELECT ?, cr.id, cr.branch_id, ?, ?, ?, ?, json_object('access_mode', ?), ?
        FROM care_record cr WHERE cr.id = ? AND cr.branch_id = ? ${assignmentClause}
      `).bind(
        crypto.randomUUID(), context.staff.userId, accessMode === "oversight" ? "oversight" : "read",
        accessMode === "oversight" ? reasonCode : null, requestId, accessMode, now,
        careRecordId, context.activeBranch.branchId, ...assignmentValues,
      ),
      env.DB.prepare(`
        INSERT INTO sensitive_record_access_audit
          (id, branch_id, actor_profile_id, record_type, record_id, action, purpose, share_reference, created_at)
        SELECT ?, cr.branch_id, ?, 'pastoral_case', cr.id, 'read', ?, NULL, ?
        FROM care_record cr WHERE cr.id = ? AND cr.branch_id = ? ${assignmentClause}
      `).bind(
        crypto.randomUUID(), context.staff.profileId,
        accessMode === "oversight" ? "oversight:" + reasonCode : "assigned_care_read",
        now, careRecordId, context.activeBranch.branchId, ...assignmentValues,
      ),
      env.DB.prepare(`
        SELECT cr.id, cr.branch_id, cr.status, cr.reviewed_at, cr.created_at, cr.updated_at
        FROM care_record cr WHERE cr.id = ? AND cr.branch_id = ? ${assignmentClause} LIMIT 1
      `).bind(careRecordId, context.activeBranch.branchId, ...assignmentValues),
      env.DB.prepare(`
        SELECT ci.id, ci.interaction_type, ci.outcome_code, ci.restricted_note, ci.occurred_at
        FROM care_interaction ci JOIN care_record cr ON cr.id = ci.care_record_id
        WHERE ci.care_record_id = ? AND cr.branch_id = ? ${assignmentClause}
        ORDER BY ci.occurred_at DESC, ci.id DESC LIMIT 100
      `).bind(careRecordId, context.activeBranch.branchId, ...assignmentValues),
    ]);
  } catch {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const record = (batch[2] as { results?: Array<Record<string, unknown>> })?.results?.[0];
  if (!batch[0]?.success || !batch[1]?.success) {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const careAuditChanges = batch[0]?.meta?.changes ?? 0;
  const sensitiveAuditChanges = batch[1]?.meta?.changes ?? 0;
  if (!record && careAuditChanges === 0 && sensitiveAuditChanges === 0) {
    return json(404, { ok: false, error: { code: "PASTORAL_RECORD_NOT_FOUND" } }, requestId, origin);
  }
  if (careAuditChanges !== 1 || sensitiveAuditChanges !== 1 || !record) {
    return json(503, { ok: false, error: { code: "PASTORAL_READ_AUDIT_FAILED" } }, requestId, origin);
  }
  const interactions = (batch[3] as { results?: Array<Record<string, unknown>> })?.results ?? [];
  return json(200, { ok: true, data: { record, interactions } }, requestId, origin);
}



    if (url.pathname === "/api/v1/events" && (request.method === "GET" || request.method === "POST")) {
      return handleEventCollection(request, env, requestId, origin);
    }
    const eventItemRoute=url.pathname.match(/^\/api\/v1\/events\/([^/]+)$/);
    if(eventItemRoute&&(request.method==="GET"||request.method==="PATCH")){
      let eventId:string;
      try{eventId=decodeURIComponent(eventItemRoute[1]);}catch{return json(400,{ok:false,error:{code:"INVALID_EVENT_ID"}},requestId,origin);}
      return handleEventItem(request,env,eventId,requestId,origin);
    }
    if (url.pathname.startsWith("/api/v1/events/") && (request.method === "GET" || request.method === "POST")) {
      return handleEventWorkspaceOperations(request, env, requestId, origin);
    }

    if (url.pathname === "/api/v1/notifications/push/public-key" && request.method === "GET") {
      return getStaffPushPublicKey(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/notifications/push/subscriptions/status" && request.method === "POST") {
      return checkStaffPushSubscription(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/notifications/push/subscriptions" &&
        (request.method === "POST" || request.method === "DELETE")) {
      return manageStaffPushSubscription(request, env, requestId, origin);
    }

    if (url.pathname === "/api/v1/notifications" && request.method === "GET") {
      return listStaffNotifications(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/notifications/read-all" && request.method === "POST") {
      const body = await readJsonBody(request, 1024);
      if (!body.ok || !body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
        return json(body.ok ? 400 : body.status, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
      }
      const payload = body.value as Record<string, unknown>;
      if (Object.keys(payload).some((key) => key !== "branch_id") || typeof payload.branch_id !== "string") {
        return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
      }
      return markStaffNotificationsRead(request, env, payload.branch_id, null, requestId, origin);
    }
    const notificationReadParts = url.pathname.split("/").filter(Boolean);
    if (notificationReadParts.length === 5 && notificationReadParts[0] === "api" && notificationReadParts[1] === "v1" && notificationReadParts[2] === "notifications" && notificationReadParts[4] === "read" && request.method === "POST") {
      const body = await readJsonBody(request, 1024);
      if (!body.ok || !body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
        return json(body.ok ? 400 : body.status, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
      }
      const payload = body.value as Record<string, unknown>;
      if (Object.keys(payload).some((key) => key !== "branch_id") || typeof payload.branch_id !== "string") {
        return json(400, { ok: false, error: { code: "INVALID_REQUEST_BODY" } }, requestId, origin);
      }
      let notificationId: string;
      try { notificationId = decodeURIComponent(notificationReadParts[3]); }
      catch { return json(404, { ok: false, error: { code: "NOT_FOUND" } }, requestId, origin); }
      return markStaffNotificationsRead(request, env, payload.branch_id, notificationId, requestId, origin);
    }

    if (url.pathname === "/api/v1/pastoral/prayer/queue" && request.method === "GET") {
      return listPrayerQueue(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/pastoral/prayer/assigned" && request.method === "GET") {
      return listAssignedPrayerRequests(request, env, requestId, origin);
    }

    const pastoralPrayerReadMatch = url.pathname.match(/^\/api\/v1\/pastoral\/prayer\/requests\/([^/]+)\/read$/);
    if (pastoralPrayerReadMatch && request.method === "POST") {
      let prayerId: string;
      try { prayerId = decodeURIComponent(pastoralPrayerReadMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_PRAYER_REQUEST_ID" } }, requestId, origin); }
      return readSensitivePrayerRequest(request, env, prayerId, requestId, origin);
    }
    const pastoralCareReadMatch = url.pathname.match(/^\/api\/v1\/pastoral\/care\/records\/([^/]+)\/read$/);
    if (pastoralCareReadMatch && request.method === "POST") {
      let careRecordId: string;
      try { careRecordId = decodeURIComponent(pastoralCareReadMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CARE_RECORD_ID" } }, requestId, origin); }
      return readSensitiveCareRecord(request, env, careRecordId, requestId, origin);
    }
    const prayerShareRevokeMatch = url.pathname.match(/^\/api\/v1\/pastoral\/prayer\/requests\/([^/]+)\/shares\/([^/]+)\/revoke$/);
    if (prayerShareRevokeMatch && request.method === "POST") {
      let prayerId: string;
      let shareId: string;
      try {
        prayerId = decodeURIComponent(prayerShareRevokeMatch[1]);
        shareId = decodeURIComponent(prayerShareRevokeMatch[2]);
      } catch {
        return json(400, { ok: false, error: { code: "INVALID_PRAYER_SHARE_ID" } }, requestId, origin);
      }
      return revokePrayerShare(request, env, prayerId, shareId, requestId, origin);
    }
    const prayerShareMatch = url.pathname.match(/^\/api\/v1\/pastoral\/prayer\/requests\/([^/]+)\/shares$/);
    if (prayerShareMatch && request.method === "POST") {
      let prayerId: string;
      try { prayerId = decodeURIComponent(prayerShareMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_PRAYER_REQUEST_ID" } }, requestId, origin); }
      return sharePrayerRequest(request, env, prayerId, requestId, origin);
    }
    const prayerRequestMatch = url.pathname.match(/^\/api\/v1\/pastoral\/prayer\/requests\/([^/]+)$/);
    if (prayerRequestMatch && request.method === "PATCH") {
      let prayerId: string;
      try { prayerId = decodeURIComponent(prayerRequestMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_PRAYER_REQUEST_ID" } }, requestId, origin); }
      return updatePrayerRequestStatus(request, env, prayerId, requestId, origin);
    }


    if (url.pathname === ARKESEL_SMS_DELIVERY_CALLBACK_PATH) {
      return env.APP_ENV === "production" ? receiveLiveSmsCallback(request, env, requestId) : receiveArkeselSmsDeliveryCallback(request, env, requestId);
    }
    if (url.pathname === "/api/v1/sms/live-status" && request.method === "GET") return getLiveSmsStatus(request, env, requestId, origin);
    if (url.pathname === "/api/v1/sms/live-history" && request.method === "GET") return listLiveSmsHistory(request, env, requestId, origin);
    if (url.pathname === "/api/v1/sms/live-send") return sendLiveSms(request, env, requestId, origin);
    if (/^\/api\/v1\/contacts\/[A-Za-z0-9_-]{1,128}\/sms-consent$/.test(url.pathname)) return recordSmsConsent(request, env, requestId, origin);
    if (url.pathname === "/api/v1/sms/provider-check" && request.method === "GET") {
      return checkArkeselSandboxConnection(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/sms/sandbox-test" && request.method === "POST") {
      return sendArkeselSandboxTest(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/sms/sandbox-deliveries" && request.method === "GET") {
      return listArkeselSandboxDeliveries(request, env, requestId, origin);
    }

    if (url.pathname === "/api/v1/followup/tasks" && request.method === "GET") {
      return listFollowupTasks(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/followup/tasks" && request.method === "POST") {
      return createFollowupTask(request, env, requestId, origin);
    }
    const followupTaskAssignMatch = url.pathname.match(/^\/api\/v1\/followup\/tasks\/([^/]+)\/assign$/);
    if (followupTaskAssignMatch && request.method === "POST") {
      let taskId: string;
      try { taskId = decodeURIComponent(followupTaskAssignMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_TASK_ID" } }, requestId, origin); }
      return reassignFollowupTask(request, env, taskId, requestId, origin);
    }

    const followupTaskMatch = url.pathname.match(/^\/api\/v1\/followup\/tasks\/([^/]+)$/);
    if (followupTaskMatch && request.method === "PATCH") {
      let taskId: string;
      try { taskId = decodeURIComponent(followupTaskMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_FOLLOWUP_TASK_ID" } }, requestId, origin); }
      return updateFollowupTask(request, env, taskId, requestId, origin);
    }

    if (url.pathname === "/api/v1/contacts" && request.method === "GET") {
      return listContacts(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/contacts/assignment-summary" && request.method === "GET") {
      return listContactAssignmentSummary(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/contacts" && request.method === "POST") {
      return createContact(request, env, requestId, origin);
    }

    const contactAssignmentDeleteMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/assignments\/([^/]+)$/);
    if (contactAssignmentDeleteMatch && request.method === "DELETE") {
      let contactId: string;
      let assignmentId: string;
      try {
        contactId = decodeURIComponent(contactAssignmentDeleteMatch[1]);
        assignmentId = decodeURIComponent(contactAssignmentDeleteMatch[2]);
      } catch {
        return json(400, { ok: false, error: { code: "INVALID_CONTACT_ASSIGNMENT_ID" } }, requestId, origin);
      }
      return deleteContactAssignment(request, env, contactId, assignmentId, requestId, origin);
    }
    const contactAssignmentHistoryMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/assignment-history$/);
    if (contactAssignmentHistoryMatch && request.method === "GET") {
      let contactId: string;
      try { contactId = decodeURIComponent(contactAssignmentHistoryMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      return listContactAssignmentHistory(request, env, contactId, requestId, origin);
    }

    const contactNotesMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/notes$/);
    if (contactNotesMatch) {
      let contactId: string;
      try { contactId = decodeURIComponent(contactNotesMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      if (request.method === "GET") return listContactNotes(request, env, contactId, requestId, origin);
      if (request.method === "POST") return createContactNote(request, env, contactId, requestId, origin);
    }

    const contactMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)$/);
    if (contactMatch) {
      let contactId: string;
      try { contactId = decodeURIComponent(contactMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      if (request.method === "GET") return getContact(request, env, contactId, requestId, origin);
      if (request.method === "PATCH") return updateContact(request, env, contactId, requestId, origin);
    }
    const contactAssignMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/assign$/);
    if (contactAssignMatch && request.method === "POST") {
      let contactId: string;
      try { contactId = decodeURIComponent(contactAssignMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      return assignContact(request, env, contactId, requestId, origin);
    }

    const contactReportsMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/reports$/);
    if (contactReportsMatch && (request.method === "GET" || request.method === "POST")) {
      let contactId: string;
      try { contactId = decodeURIComponent(contactReportsMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      if (request.method === "GET") return listContactFollowUpReports(request, env, contactId, requestId, origin);
      return createContactFollowUpReport(request, env, contactId, requestId, origin);
    }

    const interactionMatch = url.pathname.match(/^\/api\/v1\/contacts\/([^/]+)\/interactions$/);
    if (interactionMatch && (request.method === "GET" || request.method === "POST")) {
      let contactId: string;
      try { contactId = decodeURIComponent(interactionMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_CONTACT_ID" } }, requestId, origin); }
      if (request.method === "GET") return listContactInteractions(request, env, contactId, requestId, origin);
      return createContactInteraction(request, env, contactId, requestId, origin);
    }


    if (url.pathname === "/api/v1/auth/password-reset-requests" && request.method === "POST") {
      return requestStaffPasswordReset(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/auth/password/change" && request.method === "POST") {
      return completeStaffPasswordChange(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/admin/password-reset-requests" && request.method === "GET") {
      return listStaffPasswordResetRequests(request, env, requestId, origin);
    }
    const passwordResetReviewMatch = url.pathname.match(/^\/api\/v1\/admin\/password-reset-requests\/([^/]+)\/(approve|deny)$/);
    if (passwordResetReviewMatch && request.method === "POST") {
      let resetId: string;
      try { resetId = decodeURIComponent(passwordResetReviewMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_RESET_REQUEST_ID" } }, requestId, origin); }
      return reviewStaffPasswordReset(request, env, resetId, passwordResetReviewMatch[2] as "approve" | "deny", requestId, origin);
    }

    if (url.pathname === "/api/v1/staff/invitations" ||
        url.pathname === "/api/v1/staff/invitations/accept" ||
        url.pathname.startsWith("/api/v1/staff/invitations/")) {
      return json(410, { ok: false, error: { code: "STAFF_INVITATIONS_DISABLED" } }, requestId, origin);
    }
    if (url.pathname === "/api/v1/staff/accounts" && request.method === "POST") {
      return createStaffAccount(request, env, requestId, origin);
    }

    if (url.pathname === "/api/v1/staff/audit" && request.method === "GET") {
      return listStaffAudit(request, env, requestId, origin);
    }

    if (url.pathname === "/api/v1/staff" && request.method === "GET") {
      return listStaffDirectory(request, env, requestId, origin);
    }

    const staffDeleteMatch = url.pathname.match(/^\/api\/v1\/staff\/([^/]+)$/);
    if (staffDeleteMatch && request.method === "DELETE") {
      let profileId: string;
      try { profileId = decodeURIComponent(staffDeleteMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_STAFF_TARGET" } }, requestId, origin); }
      return deleteStaffAccount(request, env, profileId, requestId, origin);
    }

    if (url.pathname === "/api/v1/staff/role-revocations" && request.method === "GET") {
      return listAdminRevocationRequests(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/staff/role-revocations" && request.method === "POST") {
      return createAdminRevocationRequest(request, env, requestId, origin);
    }

    const revocationReviewMatch = url.pathname.match(/^\/api\/v1\/staff\/role-revocations\/([^/]+)\/(approve|reject)$/);
    if (revocationReviewMatch && request.method === "POST") {
      let revocationId: string;
      try { revocationId = decodeURIComponent(revocationReviewMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_REVOCATION_REQUEST_ID" } }, requestId, origin); }
      return reviewAdminRevocationRequest(
        request, env, revocationId, revocationReviewMatch[2] as "approve" | "reject", requestId, origin,
      );
    }

    if (url.pathname === "/api/v1/staff/role-elevations" && request.method === "GET") {
      return listAdminElevationRequests(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/staff/role-elevations" && request.method === "POST") {
      return createAdminElevationRequest(request, env, requestId, origin);
    }

    const elevationReviewMatch = url.pathname.match(/^\/api\/v1\/staff\/role-elevations\/([^/]+)\/(approve|reject)$/);
    if (elevationReviewMatch && request.method === "POST") {
      let elevationId: string;
      try {
        elevationId = decodeURIComponent(elevationReviewMatch[1]);
      } catch {
        return json(400, { ok: false, error: { code: "INVALID_ELEVATION_REQUEST_ID" } }, requestId, origin);
      }
      return reviewAdminElevationRequest(
        request, env, elevationId, elevationReviewMatch[2] as "approve" | "reject", requestId, origin,
      );
    }

    if (url.pathname === "/api/v1/staff/roles" && request.method === "POST") {
      return assignStaffRole(request, env, requestId, origin);
    }

    const roleAssignmentMatch = url.pathname.match(/^\/api\/v1\/staff\/roles\/([^/]+)$/);
    if (roleAssignmentMatch && request.method === "DELETE") {
      let assignmentId: string;
      try {
        assignmentId = decodeURIComponent(roleAssignmentMatch[1]);
      } catch {
        return json(400, { ok: false, error: { code: "INVALID_ASSIGNMENT_ID" } }, requestId, origin);
      }
      return revokeStaffRole(request, env, assignmentId, requestId, origin);
    }

    if (url.pathname === "/api/v1/team-placement" && (request.method === "GET" || request.method === "POST")) {
      return handleStaffTeamPlacement(request, env, requestId, origin);
    }
    if (url.pathname === "/api/v1/team-placement-requests" && request.method === "GET") {
      return listTeamPlacementRequests(request, env, requestId, origin);
    }
    const placementReviewMatch = url.pathname.match(/^\/api\/v1\/team-placement-requests\/([^/]+)\/(approve|reject)$/);
    if (placementReviewMatch && request.method === "POST") {
      let placementId: string;
      try { placementId = decodeURIComponent(placementReviewMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_RESOURCE_ID" } }, requestId, origin); }
      return reviewTeamPlacementRequest(request, env, placementId, placementReviewMatch[2] as "approve" | "reject", requestId, origin);
    }

    const teamHandoverMatch = url.pathname.match(/^\/api\/v1\/teams\/([^/]+)\/handover$/);
    if (teamHandoverMatch && request.method === "POST") {
      let sourceTeamId: string;
      try { sourceTeamId = decodeURIComponent(teamHandoverMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_RESOURCE_ID" } }, requestId, origin); }
      return handleTeamHandover(request, env, sourceTeamId, requestId, origin);
    }

    if (url.pathname === "/api/v1/teams" && request.method === "GET") {
      return listTeamOperationsCollection(request, env, requestId, origin);
    }
    if (
      /^\/api\/v1\/teams(\/[^/]+)?$/.test(url.pathname) &&
      (request.method === "POST" || request.method === "PATCH")
    ) {
      return handleTeamOperationsMutation(request, env, requestId, origin);
    }
    const teamDeleteMatch = url.pathname.match(/^\/api\/v1\/teams\/([^/]+)$/);
    if (teamDeleteMatch && request.method === "DELETE") {
      let teamId: string;
      try { teamId = decodeURIComponent(teamDeleteMatch[1]); }
      catch { return json(400, { ok: false, error: { code: "INVALID_RESOURCE_ID" } }, requestId, origin); }
      return handleTeamSoftDelete(request, env, teamId, requestId, origin);
    }
    if (
      url.pathname.startsWith("/api/v1/teams/") &&
      (request.method === "POST" || request.method === "PATCH")
    ) {
      return handleTeamMembershipMutation(request, env, requestId, origin);
    }

    if (request.method !== "GET") {
      return json(405, {
        ok: false,
        error: { code: "METHOD_NOT_ALLOWED", message: "This endpoint is read-only." },
      }, requestId, origin);
    }

    if (url.pathname === "/health" || url.pathname === "/api/v1/health") {
      try {
        const result = await env.DB.prepare(
          "SELECT schema_version, environment FROM app_meta WHERE id = 1 LIMIT 1",
        ).first<{ schema_version: number; environment: string }>();

        const expectedEnvironment = env.APP_ENV;
        if (
          !result ||
          (expectedEnvironment !== "non-production" && expectedEnvironment !== "production") ||
          result.environment !== expectedEnvironment
        ) {
          return json(503, {
            ok: false,
            service: "pcg-missions-cloudflare-api",
            state: "database_not_initialized",
          }, requestId, origin);
        }

        let authConfiguration = "ready";
        if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
          authConfiguration = "AUTH_SECRET_MISSING_OR_TOO_SHORT";
        } else if (!env.BETTER_AUTH_URL) {
          authConfiguration = "AUTH_URL_MISSING";
        } else {
          try {
            new URL(env.BETTER_AUTH_URL);
            const configuredOrigins = [env.BETTER_AUTH_TRUSTED_ORIGINS ?? "", env.APP_ALLOWED_ORIGINS ?? ""]
              .flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
            for (const value of configuredOrigins) {
              const parsed = new URL(value);
              if (parsed.origin !== value.replace(/\/$/, "")) throw new Error("AUTH_TRUSTED_ORIGIN_MUST_BE_AN_ORIGIN");
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "";
            authConfiguration = /^[A-Z0-9_]+$/.test(message) ? message : "AUTH_URL_ORIGIN_INVALID";
          }
        }
        return json(200, {
          ok: true,
          service: "pcg-missions-cloudflare-api",
          state: "ready",
          environment: result.environment,
          schema_version: result.schema_version,
          auth_configuration: authConfiguration,
        }, requestId, origin);
      } catch {
        return json(503, {
          ok: false,
          service: "pcg-missions-cloudflare-api",
          state: "database_unavailable_or_migrations_missing",
        }, requestId, origin);
      }
    }

    if (url.pathname === "/api/v1/me") {
      try {
        const context = await resolveStaffContext(request, env);
        if (context.state === "unauthenticated") {
          return json(401, { ok: false, error: { code: "UNAUTHENTICATED" } }, requestId, origin);
        }
        if (context.state === "auth_unavailable") {
          return json(503, { ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }, requestId, origin);
        }
        if (context.state === "staff_not_provisioned") {
          return json(403, { ok: false, error: { code: "STAFF_NOT_PROVISIONED" } }, requestId, origin);
        }
        if (context.state === "staff_inactive") {
          return json(403, { ok: false, error: { code: "STAFF_ACCOUNT_INACTIVE" } }, requestId, origin);
        }
        if (context.state === "branch_not_authorized") {
          return json(403, { ok: false, error: { code: "BRANCH_NOT_AUTHORIZED" } }, requestId, origin);
        }
        if (context.state !== "authenticated") {
          return json(403, { ok: false, error: { code: "STAFF_CONTEXT_UNAVAILABLE" } }, requestId, origin);
        }
        if (context.staff.branches.length === 0 && !context.staff.mustChangePassword) {
          return json(403, { ok: false, error: { code: "NO_ACTIVE_BRANCH_ASSIGNMENT" } }, requestId, origin);
        }
        return json(200, {
          ok: true,
          data: {
            user: { id: context.staff.userId, email: context.staff.email || null },
            staff: {
              id: context.staff.profileId,
              auth_user_id: context.staff.userId,
              full_name: context.staff.fullName,
              email: context.staff.email || null,
              account_status: "active",
            },
            branches: context.staff.branches,
            roles: context.staff.roles,
            capabilities: context.staff.capabilities,
            must_change_password: context.staff.mustChangePassword,
            password_setup_expires_at: context.staff.passwordSetupExpiresAt,
          },
          active_branch: context.activeBranch,
          branch_selection_required: context.activeBranch === null && context.staff.branches.length > 0,
        }, requestId, origin);
      } catch {
        return json(503, {
          ok: false,
          error: { code: "STAFF_CONTEXT_UNAVAILABLE", message: "The staff session could not be verified." },
        }, requestId, origin);
      }
    }

    return json(404, {
      ok: false,
      error: { code: "ROUTE_NOT_FOUND", message: "This API route has not been implemented." },
    }, requestId, origin);
  },
};
