import { authorizeRequestCapability, type StaffEnvironment } from "./staff-context.ts";

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}
interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<Array<{ success: boolean; meta?: { changes?: number } }>>;
}
export interface ChatEnvironment extends StaffEnvironment {
  DB: Database;
  CHAT_ROOMS?: DurableObjectNamespace;
  CHAT_TICKET_SECRET?: string;
}
interface StaffAccess {
  profileId: string;
  userId: string;
  branchId: string;
  sessionId?: string;
}
interface ChatMessage {
  id: string;
  conversation_id: string;
  branch_id: string;
  sender_profile_id: string;
  body: string;
  reply_to_message_id: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}
const json = (status: number, body: Record<string, unknown>, requestId: string): Response =>
  new Response(JSON.stringify({ ...body, request_id: requestId }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "x-request-id": requestId,
    },
  });
const fail = (status: number, code: string, requestId: string) =>
  json(status, { ok: false, error: { code } }, requestId);
const uuid = () => crypto.randomUUID();
const isoNow = () => new Date().toISOString();
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

async function readBody(request: Request, maxBytes = 8192): Promise<Record<string, unknown> | null> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}
function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
async function verifyHmac(secret: string, value: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
    );
    const decoded = fromBase64Url(signature);
    const buffer = new ArrayBuffer(decoded.length);
    new Uint8Array(buffer).set(decoded);
    return await crypto.subtle.verify("HMAC", key, buffer, new TextEncoder().encode(value));
  } catch { return false; }
}
async function signedToken(secret: string, payload: Record<string, unknown>): Promise<string> {
  const encoded = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return encoded + "." + await hmac(secret, "ticket:v1:" + encoded);
}
async function signInternal(secret: string, body: string): Promise<string> {
  return hmac(secret, "broadcast:v1:" + body);
}
async function accessFor(request: Request, env: ChatEnvironment, requestId: string):
Promise<{ access: StaffAccess } | { response: Response }> {
  const result = await authorizeRequestCapability(request, env, "chat.use");
  if (result.state !== "authorized") {
    const status = result.state === "unauthenticated" ? 401 :
      result.state === "auth_unavailable" ? 503 :
      result.state === "branch_required" ? 409 : 403;
    return { response: fail(status, result.state.toUpperCase(), requestId) };
  }
  return { access: {
    profileId: result.staff.profileId,
    userId: result.staff.userId,
    branchId: result.activeBranch.branchId,
    ...(result.staff.sessionId ? { sessionId: result.staff.sessionId } : {}),
  } };
}
async function rateAllowed(
  env: ChatEnvironment, access: StaffAccess, operation: string, maximum: number, windowSeconds: number,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - windowSeconds;
  const bucket = access.branchId + ":" + access.profileId + ":" + operation;
  try {
    const row = await env.DB.prepare(`
      INSERT INTO chat_rate_limit (bucket_key, window_started_at, hit_count, expires_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        hit_count = CASE WHEN chat_rate_limit.window_started_at <= ? THEN 1 ELSE chat_rate_limit.hit_count + 1 END,
        window_started_at = CASE WHEN chat_rate_limit.window_started_at <= ? THEN ? ELSE chat_rate_limit.window_started_at END,
        expires_at = CASE WHEN chat_rate_limit.window_started_at <= ? THEN ? ELSE chat_rate_limit.expires_at END
      RETURNING hit_count
    `).bind(bucket, now, now + windowSeconds, windowStart, windowStart, now, windowStart, now + windowSeconds)
      .first<{ hit_count: number }>();
    return !!row && row.hit_count <= maximum;
  } catch {
    return false;
  }
}
async function activeMember(
  env: ChatEnvironment, conversationId: string, access: StaffAccess,
): Promise<{ member_id: string; member_role: string; joined_at: string; history_policy: string; team_id: string | null } | null> {
  return env.DB.prepare(`
    SELECT cm.id AS member_id, cm.member_role, cm.joined_at, cc.history_policy, cc.team_id
    FROM chat_member cm
    JOIN chat_conversation cc ON cc.id = cm.conversation_id AND cc.branch_id = cm.branch_id
    JOIN staff_profile sp ON sp.id = cm.staff_profile_id AND sp.account_status = 'active'
    WHERE cm.conversation_id = ? AND cm.branch_id = ? AND cm.staff_profile_id = ?
      AND cm.left_at IS NULL AND cc.status = 'active'
      AND EXISTS (
        SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        JOIN role_capability rc ON rc.role_id = r.id
        JOIN capability cap ON cap.id = rc.capability_id AND cap.code = 'chat.use' AND cap.is_active = 1
        JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
        WHERE sra.staff_profile_id = sp.id AND sra.branch_id = cc.branch_id
          AND sra.revoked_at IS NULL AND sra.starts_at <= ?
          AND (sra.ends_at IS NULL OR sra.ends_at > ?)
      )
      AND (cc.team_id IS NULL OR EXISTS (
        SELECT 1 FROM staff_team_membership tm
        JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
        WHERE tm.staff_profile_id = sp.id AND tm.team_id = cc.team_id
          AND tm.branch_id = cc.branch_id AND tm.revoked_at IS NULL
          AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
      ))
    LIMIT 1
  `).bind(conversationId, access.branchId, access.profileId, isoNow(), isoNow(), isoNow(), isoNow())
    .first<{ member_id: string; member_role: string; joined_at: string; history_policy: string; team_id: string | null }>();
}
async function groupManager(
  env: ChatEnvironment, conversationId: string, access: StaffAccess,
): Promise<boolean> {
  const row = await env.DB.prepare(`
    SELECT 1 AS ok FROM chat_member cm
    JOIN chat_conversation cc ON cc.id = cm.conversation_id AND cc.branch_id = cm.branch_id
    WHERE cm.conversation_id = ? AND cm.branch_id = ? AND cm.staff_profile_id = ?
      AND cm.left_at IS NULL AND cm.member_role IN ('owner','admin')
      AND cc.conversation_type = 'group' AND cc.status = 'active'
  `).bind(conversationId, access.branchId, access.profileId).first<{ ok: number }>();
  return !!row;
}

function activeMemberWritePredicate(): string {
  return `
    EXISTS (
      SELECT 1 FROM chat_member gate_cm
      JOIN chat_conversation gate_cc
        ON gate_cc.id = gate_cm.conversation_id AND gate_cc.branch_id = gate_cm.branch_id
      JOIN staff_profile gate_sp
        ON gate_sp.id = gate_cm.staff_profile_id AND gate_sp.account_status = 'active'
      WHERE gate_cm.id = ? AND gate_cm.conversation_id = ?
        AND gate_cm.branch_id = ? AND gate_cm.staff_profile_id = ?
        AND gate_cm.left_at IS NULL AND gate_cc.status = 'active'
        AND EXISTS (
          SELECT 1 FROM staff_role_assignment sra
          JOIN role r ON r.id = sra.role_id AND r.is_active = 1
          JOIN role_capability rc ON rc.role_id = r.id
          JOIN capability cap ON cap.id = rc.capability_id
            AND cap.code = 'chat.use' AND cap.is_active = 1
          JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
          WHERE sra.staff_profile_id = gate_sp.id AND sra.branch_id = gate_cc.branch_id
            AND sra.revoked_at IS NULL AND sra.starts_at <= ?
            AND (sra.ends_at IS NULL OR sra.ends_at > ?)
        )
        AND (gate_cc.team_id IS NULL OR EXISTS (
          SELECT 1 FROM staff_team_membership tm
          JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
          WHERE tm.staff_profile_id = gate_sp.id AND tm.team_id = gate_cc.team_id
            AND tm.branch_id = gate_cc.branch_id AND tm.revoked_at IS NULL
            AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
        ))
    )`;
}
function activeMemberWriteBindings(
  memberId: string, conversationId: string, branchId: string, profileId: string, now: string,
): unknown[] {
  return [memberId, conversationId, branchId, profileId, now, now, now, now];
}
function groupManagerWritePredicate(): string {
  return `
    EXISTS (
      SELECT 1 FROM chat_member actor_cm
      JOIN chat_conversation actor_cc
        ON actor_cc.id = actor_cm.conversation_id AND actor_cc.branch_id = actor_cm.branch_id
      JOIN staff_profile actor_sp
        ON actor_sp.id = actor_cm.staff_profile_id AND actor_sp.account_status = 'active'
      WHERE actor_cm.conversation_id = ? AND actor_cm.branch_id = ?
        AND actor_cm.staff_profile_id = ? AND actor_cm.left_at IS NULL
        AND actor_cm.member_role IN ('owner','admin')
        AND actor_cc.conversation_type = 'group' AND actor_cc.status = 'active'
        AND EXISTS (
          SELECT 1 FROM staff_role_assignment use_sra
          JOIN role use_role ON use_role.id = use_sra.role_id AND use_role.is_active = 1
          JOIN role_capability use_rc ON use_rc.role_id = use_role.id
          JOIN capability use_cap ON use_cap.id = use_rc.capability_id
            AND use_cap.code = 'chat.use' AND use_cap.is_active = 1
          JOIN branch use_branch ON use_branch.id = use_sra.branch_id AND use_branch.is_active = 1
          WHERE use_sra.staff_profile_id = actor_sp.id AND use_sra.branch_id = actor_cc.branch_id
            AND use_sra.revoked_at IS NULL AND use_sra.starts_at <= ?
            AND (use_sra.ends_at IS NULL OR use_sra.ends_at > ?)
        )
        AND (actor_cc.team_id IS NULL OR EXISTS (
          SELECT 1 FROM staff_team_membership active_tm
          JOIN team active_team ON active_team.id = active_tm.team_id
            AND active_team.branch_id = active_tm.branch_id AND active_team.is_active = 1
          WHERE active_tm.staff_profile_id = actor_sp.id AND active_tm.team_id = actor_cc.team_id
            AND active_tm.branch_id = actor_cc.branch_id AND active_tm.revoked_at IS NULL
            AND active_tm.starts_at <= ? AND (active_tm.ends_at IS NULL OR active_tm.ends_at > ?)
        ))
        AND EXISTS (
          SELECT 1 FROM staff_role_assignment manage_sra
          JOIN role manage_role ON manage_role.id = manage_sra.role_id AND manage_role.is_active = 1
          JOIN role_capability manage_rc ON manage_rc.role_id = manage_role.id
          JOIN capability manage_cap ON manage_cap.id = manage_rc.capability_id
            AND manage_cap.code = 'chat.group.manage' AND manage_cap.is_active = 1
          JOIN branch manage_branch ON manage_branch.id = manage_sra.branch_id AND manage_branch.is_active = 1
          WHERE manage_sra.staff_profile_id = actor_sp.id
            AND manage_sra.branch_id = actor_cc.branch_id
            AND manage_sra.revoked_at IS NULL AND manage_sra.starts_at <= ?
            AND (manage_sra.ends_at IS NULL OR manage_sra.ends_at > ?)
            AND (
              manage_rc.scope_mode = 'branch'
              OR (manage_rc.scope_mode = 'team' AND actor_cc.team_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM staff_team_membership leader_tm
                  JOIN team leader_team ON leader_team.id = leader_tm.team_id
                    AND leader_team.branch_id = leader_tm.branch_id AND leader_team.is_active = 1
                  WHERE leader_tm.staff_profile_id = actor_sp.id
                    AND leader_tm.team_id = actor_cc.team_id
                    AND leader_tm.branch_id = actor_cc.branch_id
                    AND leader_tm.membership_role = 'leader'
                    AND leader_tm.revoked_at IS NULL
                    AND leader_tm.starts_at <= ? AND (leader_tm.ends_at IS NULL OR leader_tm.ends_at > ?)
                ))
            )
        )
    )`;
}
function groupManagerWriteBindings(
  conversationId: string, branchId: string, profileId: string, now: string,
): unknown[] {
  return [conversationId, branchId, profileId, now, now, now, now, now, now, now, now];
}
function groupCreateWritePredicate(): string {
  return `
    EXISTS (
      SELECT 1 FROM staff_profile creator
      WHERE creator.id = ? AND creator.account_status = 'active'
        AND EXISTS (
          SELECT 1 FROM staff_role_assignment create_sra
          JOIN role create_role ON create_role.id = create_sra.role_id AND create_role.is_active = 1
          JOIN role_capability create_rc ON create_rc.role_id = create_role.id
          JOIN capability create_cap ON create_cap.id = create_rc.capability_id
            AND create_cap.code = 'chat.group.create' AND create_cap.is_active = 1
          JOIN branch create_branch ON create_branch.id = create_sra.branch_id AND create_branch.is_active = 1
          WHERE create_sra.staff_profile_id = creator.id AND create_sra.branch_id = ?
            AND create_sra.revoked_at IS NULL AND create_sra.starts_at <= ?
            AND (create_sra.ends_at IS NULL OR create_sra.ends_at > ?)
            AND (
              create_rc.scope_mode = 'branch'
              OR (create_rc.scope_mode = 'team' AND ? IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM staff_team_membership leader_tm
                  JOIN team leader_team ON leader_team.id = leader_tm.team_id
                    AND leader_team.branch_id = leader_tm.branch_id AND leader_team.is_active = 1
                  WHERE leader_tm.staff_profile_id = creator.id AND leader_tm.team_id = ?
                    AND leader_tm.branch_id = create_sra.branch_id
                    AND leader_tm.membership_role = 'leader'
                    AND leader_tm.revoked_at IS NULL
                    AND leader_tm.starts_at <= ? AND (leader_tm.ends_at IS NULL OR leader_tm.ends_at > ?)
                ))
            )
        )
    )`;
}
function groupCreateWriteBindings(
  profileId: string, branchId: string, teamId: string | undefined, now: string,
): unknown[] {
  return [profileId, branchId, now, now, teamId ?? null, teamId ?? null, now, now];
}
async function broadcastCommittedMessage(env: ChatEnvironment, message: ChatMessage): Promise<void> {
  if (!env.CHAT_ROOMS || !env.CHAT_TICKET_SECRET) return;
  const body = JSON.stringify({ type: "message", conversation_id: message.conversation_id, message });
  const signature = await signInternal(env.CHAT_TICKET_SECRET, body);
  const id = env.CHAT_ROOMS.idFromName(message.conversation_id);
  await env.CHAT_ROOMS.get(id).fetch("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-internal-signature": signature },
    body,
  });
}
async function listChatPeople(request: Request, env: ChatEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const rows = await env.DB.prepare(`
    SELECT sp.id, sp.full_name
    FROM staff_profile sp
    WHERE sp.id <> ? AND sp.account_status = 'active'
      AND EXISTS (
        SELECT 1 FROM staff_profile actor
        JOIN staff_role_assignment actor_sra ON actor_sra.staff_profile_id = actor.id
        JOIN role actor_role ON actor_role.id = actor_sra.role_id AND actor_role.is_active = 1
        JOIN role_capability actor_rc ON actor_rc.role_id = actor_role.id
        JOIN capability actor_cap ON actor_cap.id = actor_rc.capability_id
          AND actor_cap.code = 'chat.use' AND actor_cap.is_active = 1
        JOIN branch actor_branch ON actor_branch.id = actor_sra.branch_id AND actor_branch.is_active = 1
        WHERE actor.id = ? AND actor.account_status = 'active'
          AND actor_sra.branch_id = ? AND actor_sra.revoked_at IS NULL
          AND actor_sra.starts_at <= ? AND (actor_sra.ends_at IS NULL OR actor_sra.ends_at > ?)
      )
      AND EXISTS (
        SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        JOIN role_capability rc ON rc.role_id = r.id
        JOIN capability cap ON cap.id = rc.capability_id
          AND cap.code = 'chat.use' AND cap.is_active = 1
        JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
        WHERE sra.staff_profile_id = sp.id AND sra.branch_id = ?
          AND sra.revoked_at IS NULL AND sra.starts_at <= ?
          AND (sra.ends_at IS NULL OR sra.ends_at > ?)
      )
    ORDER BY sp.full_name COLLATE NOCASE, sp.id
    LIMIT 100
  `).bind(auth.access.profileId, auth.access.profileId, auth.access.branchId,
    isoNow(), isoNow(), auth.access.branchId, isoNow(), isoNow())
    .all<{ id: string; full_name: string }>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId);
}

async function listConversations(request: Request, env: ChatEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const rows = await env.DB.prepare(`
    SELECT cc.id, cc.conversation_type, cc.title, cc.description, cc.team_id,
      cc.history_policy, cc.created_at, cc.updated_at, cc.last_message_at,
      cm.member_role, cm.joined_at,
      (SELECT GROUP_CONCAT(other_sp.full_name, ' · ')
       FROM chat_member other_cm
       JOIN staff_profile other_sp ON other_sp.id = other_cm.staff_profile_id
       WHERE other_cm.conversation_id = cc.id AND other_cm.branch_id = cc.branch_id
         AND other_cm.left_at IS NULL AND other_cm.staff_profile_id <> cm.staff_profile_id) AS participant_names,
      (SELECT COUNT(*) FROM chat_message_receipt mr
       WHERE mr.chat_member_id = cm.id AND mr.read_at IS NULL) AS unread_count,
      (SELECT COUNT(*) FROM chat_member members
       WHERE members.conversation_id = cc.id AND members.left_at IS NULL) AS member_count
    FROM chat_member cm
    JOIN chat_conversation cc ON cc.id = cm.conversation_id AND cc.branch_id = cm.branch_id
    JOIN staff_profile sp ON sp.id = cm.staff_profile_id AND sp.account_status = 'active'
    WHERE cm.staff_profile_id = ? AND cm.branch_id = ? AND cm.left_at IS NULL
      AND cc.status = 'active'
      AND EXISTS (
        SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        JOIN role_capability rc ON rc.role_id = r.id
        JOIN capability cap ON cap.id = rc.capability_id
          AND cap.code = 'chat.use' AND cap.is_active = 1
        JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
        WHERE sra.staff_profile_id = sp.id AND sra.branch_id = cc.branch_id
          AND sra.revoked_at IS NULL AND sra.starts_at <= ?
          AND (sra.ends_at IS NULL OR sra.ends_at > ?)
      )
      AND (cc.team_id IS NULL OR EXISTS (
        SELECT 1 FROM staff_team_membership tm
        JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
        WHERE tm.staff_profile_id = cm.staff_profile_id AND tm.team_id = cc.team_id
          AND tm.branch_id = cc.branch_id AND tm.revoked_at IS NULL
          AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
      ))
    ORDER BY COALESCE(cc.last_message_at, cc.created_at) DESC, cc.id DESC
    LIMIT 100
  `).bind(auth.access.profileId, auth.access.branchId, isoNow(), isoNow(), isoNow(), isoNow()).all<Record<string, unknown>>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId);
}
async function createDirect(request: Request, env: ChatEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  if (!await rateAllowed(env, auth.access, "direct_create", 20, 3600)) return fail(429, "CHAT_RATE_LIMITED", requestId);
  const body = await readBody(request, 2048);
  if (!body || Object.keys(body).some((key) => key !== "target_profile_id") ||
      !isId(body.target_profile_id) || body.target_profile_id === auth.access.profileId) {
    return fail(400, "INVALID_DIRECT_CONVERSATION", requestId);
  }
  const target = await env.DB.prepare(`
    SELECT sp.id FROM staff_profile sp
    WHERE sp.id = ? AND sp.account_status = 'active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        JOIN role_capability rc ON rc.role_id = r.id
        JOIN capability cap ON cap.id = rc.capability_id AND cap.code = 'chat.use' AND cap.is_active = 1
        JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
        WHERE sra.staff_profile_id = sp.id AND sra.branch_id = ?
          AND sra.revoked_at IS NULL AND sra.starts_at <= ?
          AND (sra.ends_at IS NULL OR sra.ends_at > ?))
  `).bind(body.target_profile_id, auth.access.branchId, isoNow(), isoNow())
    .first<{ id: string }>();
  if (!target) return fail(404, "STAFF_MEMBER_NOT_FOUND", requestId);
  const pairKey = JSON.stringify([auth.access.profileId, target.id].sort());
  const now = isoNow();

  const persistDirectMembers = async (conversationId: string, createConversation: boolean): Promise<boolean> => {
    const statements: Statement[] = [];
    if (createConversation) {
      statements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO chat_conversation
          (id, branch_id, conversation_type, history_policy, direct_pair_key, created_by, created_at, updated_at)
        SELECT ?, ?, 'direct', 'all_history', ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM staff_profile creator
          JOIN staff_role_assignment sra ON sra.staff_profile_id = creator.id
          JOIN role r ON r.id = sra.role_id AND r.is_active = 1
          JOIN role_capability rc ON rc.role_id = r.id
          JOIN capability cap ON cap.id = rc.capability_id
            AND cap.code = 'chat.use' AND cap.is_active = 1
          JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
          WHERE creator.id = ? AND creator.account_status = 'active'
            AND sra.branch_id = ? AND sra.revoked_at IS NULL
            AND sra.starts_at <= ? AND (sra.ends_at IS NULL OR sra.ends_at > ?)
        )
      `).bind(conversationId, auth.access.branchId, pairKey, auth.access.profileId, now, now,
        auth.access.profileId, auth.access.branchId, now, now));
    }
    statements.push(
      env.DB.prepare(`INSERT OR IGNORE INTO chat_member
        (id, conversation_id, branch_id, staff_profile_id, member_role, joined_at, added_by, created_at)
        VALUES (?, ?, ?, ?, 'owner', ?, ?, ?)`)
        .bind(uuid(), conversationId, auth.access.branchId, auth.access.profileId, now, auth.access.profileId, now),
      env.DB.prepare(`INSERT OR IGNORE INTO chat_member
        (id, conversation_id, branch_id, staff_profile_id, member_role, joined_at, added_by, created_at)
        VALUES (?, ?, ?, ?, 'member', ?, ?, ?)`)
        .bind(uuid(), conversationId, auth.access.branchId, target.id, now, auth.access.profileId, now),
      env.DB.prepare(`INSERT INTO chat_audit
        (id, branch_id, conversation_id, actor_profile_id, action, metadata, created_at)
        SELECT ?, ?, ?, ?, 'conversation_created', json_object('type','direct'), ?
        WHERE NOT EXISTS (SELECT 1 FROM chat_audit WHERE conversation_id = ? AND action = 'conversation_created')
          AND EXISTS (SELECT 1 FROM chat_member WHERE conversation_id = ? AND branch_id = ?
            AND staff_profile_id = ? AND left_at IS NULL)
          AND EXISTS (SELECT 1 FROM chat_member WHERE conversation_id = ? AND branch_id = ?
            AND staff_profile_id = ? AND left_at IS NULL)`)
        .bind(uuid(), auth.access.branchId, conversationId, auth.access.profileId, now,
          conversationId, conversationId, auth.access.branchId, auth.access.profileId,
          conversationId, auth.access.branchId, target.id),
    );
    const results = await env.DB.batch(statements);
    if (results.length !== statements.length || results.some((item) => !item.success)) {
      throw new Error("CHAT_DIRECT_BATCH_FAILED");
    }
    return !createConversation || (results[0]?.meta?.changes ?? 0) === 1;
  };

  try {
    const existing = await env.DB.prepare(`
      SELECT id FROM chat_conversation
      WHERE branch_id = ? AND direct_pair_key = ? AND conversation_type = 'direct' AND status = 'active'
      LIMIT 1
    `).bind(auth.access.branchId, pairKey).first<{ id: string }>();
    if (existing) {
      await persistDirectMembers(existing.id, false);
      return json(200, { ok: true, data: { id: existing.id, conversation_type: "direct" } }, requestId);
    }

    const newConversationId = uuid();
    const inserted = await persistDirectMembers(newConversationId, true);
    if (inserted) {
      return json(200, { ok: true, data: { id: newConversationId, conversation_type: "direct" } }, requestId);
    }

    // A concurrent request may have won the canonical pair-key insert. Reuse
    // that conversation and add the two current member intervals atomically.
    const canonical = await env.DB.prepare(`
      SELECT id FROM chat_conversation
      WHERE branch_id = ? AND direct_pair_key = ? AND conversation_type = 'direct' AND status = 'active'
      LIMIT 1
    `).bind(auth.access.branchId, pairKey).first<{ id: string }>();
    if (!canonical) return fail(409, "CHAT_CONVERSATION_CREATE_CONFLICT", requestId);
    await persistDirectMembers(canonical.id, false);
    return json(200, { ok: true, data: { id: canonical.id, conversation_type: "direct" } }, requestId);
  } catch {
    return fail(409, "CHAT_CONVERSATION_CREATE_CONFLICT", requestId);
  }
}
async function createGroup(request: Request, env: ChatEnvironment, requestId: string): Promise<Response> {
  const body = await readBody(request, 8192);
  if (!body || Object.keys(body).some((key) => !["title","description","team_id","member_profile_ids","history_policy"].includes(key)) ||
      typeof body.title !== "string" || body.title.trim().length < 2 || body.title.trim().length > 100 ||
      (body.description !== undefined && body.description !== null && (typeof body.description !== "string" || body.description.length > 500)) ||
      (body.team_id !== undefined && body.team_id !== null && !isId(body.team_id)) ||
      (body.history_policy !== undefined && !["from_joined_at","all_history"].includes(String(body.history_policy))) ||
      (body.member_profile_ids !== undefined && (!Array.isArray(body.member_profile_ids) || body.member_profile_ids.length > 49 || body.member_profile_ids.some((id) => !isId(id))))) {
    return fail(400, "INVALID_GROUP_CONVERSATION", requestId);
  }
  const teamId = typeof body.team_id === "string" ? body.team_id : undefined;
  const capability = await authorizeRequestCapability(request, env, "chat.group.create",
    { type: "chat_conversation", recordId: "new", ...(teamId ? { teamId } : {}) });
  if (capability.state !== "authorized") {
    const status = capability.state === "unauthenticated" ? 401 :
      capability.state === "auth_unavailable" ? 503 :
      capability.state === "branch_required" ? 409 : 403;
    return fail(status, capability.state.toUpperCase(), requestId);
  }
  const access: StaffAccess = {
    profileId: capability.staff.profileId, userId: capability.staff.userId,
    branchId: capability.activeBranch.branchId,
  };
  if (!await rateAllowed(env, access, "group_create", 5, 3600)) return fail(429, "CHAT_RATE_LIMITED", requestId);
  const ids = [...new Set([access.profileId, ...((body.member_profile_ids as string[] | undefined) ?? [])])];
  if (teamId) {
    const team = await env.DB.prepare("SELECT id FROM team WHERE id = ? AND branch_id = ? AND is_active = 1")
      .bind(teamId, access.branchId).first<{ id: string }>();
    if (!team) return fail(404, "TEAM_NOT_FOUND", requestId);
  }
  const placeholders = ids.map(() => "?").join(",");
  const members = await env.DB.prepare(`
    SELECT sp.id FROM staff_profile sp
    WHERE sp.id IN (${placeholders}) AND sp.account_status = 'active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id = sra.role_id AND r.is_active = 1
        JOIN role_capability rc ON rc.role_id = r.id
        JOIN capability cap ON cap.id = rc.capability_id AND cap.code = 'chat.use' AND cap.is_active = 1
        JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
        WHERE sra.staff_profile_id = sp.id AND sra.branch_id = ?
          AND sra.revoked_at IS NULL AND sra.starts_at <= ?
          AND (sra.ends_at IS NULL OR sra.ends_at > ?))
      ${teamId ? `AND EXISTS (SELECT 1 FROM staff_team_membership tm JOIN team t
        ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
        WHERE tm.staff_profile_id = sp.id AND tm.team_id = ? AND tm.branch_id = ?
          AND tm.revoked_at IS NULL AND tm.starts_at <= ?
          AND (tm.ends_at IS NULL OR tm.ends_at > ?))` : ""}
  `).bind(...ids, access.branchId, isoNow(), isoNow(),
    ...(teamId ? [teamId, access.branchId, isoNow(), isoNow()] : []))
    .all<{ id: string }>();
  if ((members.results ?? []).length !== ids.length) return fail(403, "GROUP_MEMBER_NOT_AUTHORIZED", requestId);
  const now = isoNow();
  const conversationId = uuid();
  const statements: Statement[] = [
    env.DB.prepare(`INSERT INTO chat_conversation
      (id, branch_id, team_id, conversation_type, title, description, history_policy, created_by, created_at, updated_at)
      SELECT ?, ?, ?, 'group', ?, ?, ?, ?, ?, ?
      WHERE ${groupCreateWritePredicate()}`)
      .bind(conversationId, access.branchId, teamId ?? null, body.title.trim(),
        typeof body.description === "string" ? body.description.trim() || null : null,
        body.history_policy === "all_history" ? "all_history" : "from_joined_at",
        access.profileId, now, now,
        ...groupCreateWriteBindings(access.profileId, access.branchId, teamId, now)),
  ];
  for (const memberId of ids) statements.push(env.DB.prepare(`INSERT INTO chat_member
    (id, conversation_id, branch_id, staff_profile_id, member_role, joined_at, added_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(uuid(), conversationId, access.branchId, memberId,
      memberId === access.profileId ? "owner" : "member", now, access.profileId, now));
  statements.push(env.DB.prepare(`INSERT INTO chat_audit
    (id, branch_id, conversation_id, actor_profile_id, action, metadata, created_at)
    VALUES (?, ?, ?, ?, 'conversation_created', json_object('type','group','member_count',?), ?)`)
    .bind(uuid(), access.branchId, conversationId, access.profileId, ids.length, now));
  try {
    const results = await env.DB.batch(statements);
    if (results.length !== statements.length || results.some((item) => !item.success) ||
        results.some((item) => (item.meta?.changes ?? 0) !== 1)) {
      throw new Error("CHAT_GROUP_BATCH_FAILED");
    }
  } catch {
    return fail(409, "GROUP_CREATE_CONFLICT", requestId);
  }
  return json(201, { ok: true, data: { id: conversationId, conversation_type: "group", title: body.title.trim(), member_count: ids.length } }, requestId);
}
async function listMessages(request: Request, env: ChatEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, conversationId, auth.access);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const url = new URL(request.url);
  const before = url.searchParams.get("before");
  const cursorId = url.searchParams.get("cursor_id");
  const limit = Number(url.searchParams.get("limit") ?? "50");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      [...url.searchParams.keys()].some((key) => !["before","cursor_id","limit"].includes(key)) ||
      (before !== null && (!/^\d{4}-\d{2}-\d{2}T/.test(before) || !isId(cursorId)))) {
    return fail(400, "INVALID_MESSAGE_CURSOR", requestId);
  }
  const cursorClause = before ? "AND (msg.created_at < ? OR (msg.created_at = ? AND msg.id < ?))" : "";
  const cursorValues = before ? [before, before, cursorId as string] : [];
  const joinClause = member.history_policy === "from_joined_at" ? "AND msg.created_at >= ?" : "";
  const joinValues = member.history_policy === "from_joined_at" ? [member.joined_at] : [];
  const rows = await env.DB.prepare(`
    SELECT msg.id, msg.conversation_id, msg.branch_id, msg.sender_profile_id, msg.body,
      msg.reply_to_message_id, msg.created_at, msg.edited_at, msg.deleted_at
    FROM chat_message msg
    WHERE msg.conversation_id = ? AND msg.branch_id = ?
      ${joinClause} ${cursorClause}
      AND ${activeMemberWritePredicate()}
    ORDER BY msg.created_at DESC, msg.id DESC LIMIT ?
  `).bind(conversationId, auth.access.branchId, ...joinValues, ...cursorValues,
    ...activeMemberWriteBindings(member.member_id, conversationId, auth.access.branchId, auth.access.profileId, isoNow()),
    limit).all<ChatMessage>();
  const currentMember = await activeMember(env, conversationId, auth.access);
  if (!currentMember || currentMember.member_id !== member.member_id) {
    return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  }
  const descending = rows.results ?? [];
  const oldest = descending[descending.length - 1];
  const hasMore = descending.length === limit;
  return json(200, {
    ok: true,
    data: descending.reverse(),
    has_more: hasMore,
    next_cursor: hasMore && oldest ? { before: oldest.created_at, cursor_id: oldest.id } : null,
  }, requestId);
}
async function sendMessage(request: Request, env: ChatEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, conversationId, auth.access);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  if (!await rateAllowed(env, auth.access, "message_send", 30, 60) ||
      !await rateAllowed(env, auth.access, "message_send:" + conversationId, 10, 60)) {
    return fail(429, "CHAT_RATE_LIMITED", requestId);
  }
  const body = await readBody(request, 8192);
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!body || Object.keys(body).some((key) => key !== "body" && key !== "reply_to_message_id") ||
      typeof body.body !== "string" || !body.body.trim() || body.body.length > 4000 ||
      idempotencyKey.length < 16 || idempotencyKey.length > 128 ||
      (body.reply_to_message_id !== undefined && body.reply_to_message_id !== null && !isId(body.reply_to_message_id))) {
    return fail(400, "INVALID_CHAT_MESSAGE", requestId);
  }
  const now = isoNow();
  const messageId = uuid();
  try {
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO chat_message
        (id, conversation_id, branch_id, sender_profile_id, client_request_id, message_type, body, reply_to_message_id, created_at)
        SELECT ?, ?, ?, ?, ?, 'text', ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM chat_member cm
          JOIN chat_conversation cc ON cc.id = cm.conversation_id AND cc.branch_id = cm.branch_id
          JOIN staff_profile sp ON sp.id = cm.staff_profile_id AND sp.account_status = 'active'
          WHERE cm.conversation_id = ? AND cm.branch_id = ? AND cm.staff_profile_id = ?
            AND cm.left_at IS NULL AND cc.status = 'active'
            AND EXISTS (
              SELECT 1 FROM staff_role_assignment sra
              JOIN role r ON r.id = sra.role_id AND r.is_active = 1
              JOIN role_capability rc ON rc.role_id = r.id
              JOIN capability cap ON cap.id = rc.capability_id AND cap.code = 'chat.use' AND cap.is_active = 1
              JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
              WHERE sra.staff_profile_id = sp.id AND sra.branch_id = cc.branch_id
                AND sra.revoked_at IS NULL AND sra.starts_at <= ?
                AND (sra.ends_at IS NULL OR sra.ends_at > ?)
            )
            AND (cc.team_id IS NULL OR EXISTS (
              SELECT 1 FROM staff_team_membership tm
              JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
              WHERE tm.staff_profile_id = sp.id AND tm.team_id = cc.team_id
                AND tm.branch_id = cc.branch_id AND tm.revoked_at IS NULL
                AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)
            ))
        )`)
        .bind(messageId, conversationId, auth.access.branchId, auth.access.profileId, idempotencyKey,
          body.body.trim(), body.reply_to_message_id ?? null, now, conversationId, auth.access.branchId, auth.access.profileId,
          now, now, now, now),
      env.DB.prepare(`UPDATE chat_conversation SET
        last_message_at = (SELECT MAX(created_at) FROM chat_message WHERE conversation_id = ? AND branch_id = ?),
        updated_at = ?
        WHERE id = ? AND branch_id = ? AND status = 'active'
          AND EXISTS (SELECT 1 FROM chat_message WHERE id = ? AND conversation_id = ? AND branch_id = ?)`)
        .bind(conversationId, auth.access.branchId, now, conversationId, auth.access.branchId, messageId, conversationId, auth.access.branchId),
      env.DB.prepare(`INSERT OR IGNORE INTO chat_message_receipt
        (message_id, chat_member_id, conversation_id, branch_id)
        SELECT msg.id, cm.id, cm.conversation_id, cm.branch_id
        FROM chat_message msg JOIN chat_member cm
          ON cm.conversation_id = msg.conversation_id AND cm.branch_id = msg.branch_id
        WHERE msg.conversation_id = ? AND msg.branch_id = ?
          AND msg.sender_profile_id = ? AND msg.client_request_id = ?
          AND cm.left_at IS NULL AND cm.staff_profile_id <> ?`)
        .bind(conversationId, auth.access.branchId, auth.access.profileId, idempotencyKey, auth.access.profileId),
    ]);
    if (results.some((item) => !item.success)) throw new Error("CHAT_MESSAGE_BATCH_FAILED");
    const message = await env.DB.prepare(`SELECT id, conversation_id, branch_id, sender_profile_id, body,
      reply_to_message_id, created_at, edited_at, deleted_at
      FROM chat_message WHERE conversation_id = ? AND branch_id = ? AND sender_profile_id = ?
        AND client_request_id = ? LIMIT 1`)
      .bind(conversationId, auth.access.branchId, auth.access.profileId, idempotencyKey).first<ChatMessage>();
    if (!message) return fail(409, "CHAT_MESSAGE_NOT_PERSISTED", requestId);
    const created = (results[0]?.meta?.changes ?? 0) === 1;
    if (created) {
      try { await broadcastCommittedMessage(env, message); } catch { /* D1 is authoritative; reconnect sync recovers. */ }
    }
    return json(created ? 201 : 200, { ok: true, data: message, delivery: "persisted" }, requestId);
  } catch {
    return fail(409, "CHAT_MESSAGE_REJECTED", requestId);
  }
}
async function markRead(request: Request, env: ChatEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, conversationId, auth.access);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const body = await readBody(request, 1024);
  if (!body || Object.keys(body).some((key) => key !== "message_id") || !isId(body.message_id)) {
    return fail(400, "INVALID_READ_CURSOR", requestId);
  }
  const target = await env.DB.prepare(`SELECT created_at FROM chat_message
    WHERE id = ? AND conversation_id = ? AND branch_id = ?
      AND ${activeMemberWritePredicate()}
    LIMIT 1`)
    .bind(body.message_id, conversationId, auth.access.branchId,
      ...activeMemberWriteBindings(member.member_id, conversationId, auth.access.branchId, auth.access.profileId, isoNow()))
    .first<{ created_at: string }>();
  if (!target) return fail(404, "MESSAGE_NOT_FOUND", requestId);
  const now = isoNow();
  await env.DB.prepare(`UPDATE chat_message_receipt SET delivered_at = COALESCE(delivered_at, ?), read_at = ?
    WHERE chat_member_id = ? AND conversation_id = ? AND branch_id = ? AND read_at IS NULL
      AND EXISTS (SELECT 1 FROM chat_message msg
        WHERE msg.id = chat_message_receipt.message_id
          AND (msg.created_at < ? OR (msg.created_at = ? AND msg.id <= ?)))
      AND ${activeMemberWritePredicate()}`)
    .bind(now, now, member.member_id, conversationId, auth.access.branchId,
      target.created_at, target.created_at, body.message_id,
      ...activeMemberWriteBindings(member.member_id, conversationId, auth.access.branchId, auth.access.profileId, now)).run();
  return json(200, { ok: true, data: { read_through_message_id: body.message_id, read_at: now } }, requestId);
}
async function manageMembers(
  request: Request, env: ChatEnvironment, conversationId: string, targetProfileId: string,
  action: "add" | "remove", requestId: string,
): Promise<Response> {
  const access = await accessFor(request, env, requestId);
  if ("response" in access) return access.response;
  const actorMember = await activeMember(env, conversationId, access.access);
  if (!actorMember || !await groupManager(env, conversationId, access.access)) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  if (!await rateAllowed(env, access.access, "membership_change", 20, 3600)) return fail(429, "CHAT_RATE_LIMITED", requestId);
  const permission = await authorizeRequestCapability(request, env, "chat.group.manage",
    { type: "chat_conversation", recordId: conversationId, ...(actorMember.team_id ? { teamId: actorMember.team_id } : {}) });
  if (permission.state !== "authorized") return fail(permission.state === "unauthenticated" ? 401 : 403, "GROUP_MANAGEMENT_NOT_AUTHORIZED", requestId);
  const target = await env.DB.prepare(`SELECT sp.id FROM staff_profile sp
    WHERE sp.id = ? AND sp.account_status = 'active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r ON r.id=sra.role_id AND r.is_active=1
        JOIN role_capability rc ON rc.role_id=r.id
        JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1
        WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL
          AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))`)
    .bind(targetProfileId, access.access.branchId, isoNow(), isoNow()).first<{ id: string }>();
  if (action === "add" && !target) return fail(404, "STAFF_MEMBER_NOT_FOUND", requestId);
  const now = isoNow();
  const actorGuard = groupManagerWriteBindings(conversationId, access.access.branchId, access.access.profileId, now);
  try {
    if (action === "add") {
      const conversation = await env.DB.prepare("SELECT team_id, history_policy FROM chat_conversation WHERE id=? AND branch_id=? AND status='active'")
        .bind(conversationId, access.access.branchId).first<{ team_id: string | null; history_policy: string }>();
      if (!conversation) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO chat_member
          (id, conversation_id, branch_id, staff_profile_id, member_role, joined_at, added_by, created_at)
          SELECT ?, ?, ?, ?, 'member', ?, ?, ?
          WHERE ${groupManagerWritePredicate()}`)
          .bind(uuid(), conversationId, access.access.branchId, targetProfileId, now, access.access.profileId, now,
            ...actorGuard),
        env.DB.prepare(`INSERT INTO chat_audit
          (id, branch_id, conversation_id, actor_profile_id, target_profile_id, action, metadata, created_at)
          SELECT ?, ?, ?, ?, ?, 'member_added', json_object('history_policy',?), ?
          WHERE EXISTS (SELECT 1 FROM chat_member WHERE conversation_id=? AND branch_id=?
            AND staff_profile_id=? AND left_at IS NULL)
            AND ${groupManagerWritePredicate()}`)
          .bind(uuid(), access.access.branchId, conversationId, access.access.profileId, targetProfileId,
            conversation.history_policy, now, conversationId, access.access.branchId, targetProfileId, ...actorGuard),
      ]);
      if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) !== 1 ||
          (results[1]?.meta?.changes ?? 0) !== 1) throw new Error("CHAT_MEMBER_ADD_AUDIT_FAILED");
    } else {
      if (!isId(targetProfileId)) return fail(400, "INVALID_MEMBER_ID", requestId);
      const results = await env.DB.batch([
        env.DB.prepare(`UPDATE chat_member SET left_at = ?
          WHERE conversation_id = ? AND branch_id = ? AND staff_profile_id = ? AND left_at IS NULL
            AND member_role <> 'owner' AND ${groupManagerWritePredicate()}`)
          .bind(now, conversationId, access.access.branchId, targetProfileId, ...actorGuard),
        env.DB.prepare(`INSERT INTO chat_audit
          (id, branch_id, conversation_id, actor_profile_id, target_profile_id, action, metadata, created_at)
          SELECT ?, ?, ?, ?, ?, 'member_removed', json_object('access_revoked',true), ?
          WHERE EXISTS (SELECT 1 FROM chat_member WHERE conversation_id=? AND branch_id=?
            AND staff_profile_id=? AND left_at=?)
            AND ${groupManagerWritePredicate()}`)
          .bind(uuid(), access.access.branchId, conversationId, access.access.profileId, targetProfileId,
            now, conversationId, access.access.branchId, targetProfileId, now, ...actorGuard),
      ]);
      if (results.some((result) => !result.success) || (results[0]?.meta?.changes ?? 0) !== 1 ||
          (results[1]?.meta?.changes ?? 0) !== 1) return fail(404, "ACTIVE_GROUP_MEMBER_NOT_FOUND", requestId);
    }
    return json(200, { ok: true, data: { conversation_id: conversationId, staff_profile_id: targetProfileId, action, changed_at: now } }, requestId);
  } catch {
    return fail(409, "GROUP_MEMBERSHIP_CHANGE_REJECTED", requestId);
  }
}
async function issueSocketTicket(request: Request, env: ChatEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  if (!env.CHAT_TICKET_SECRET || env.CHAT_TICKET_SECRET.length < 32 || !env.CHAT_ROOMS) {
    return fail(503, "CHAT_REALTIME_NOT_CONFIGURED", requestId);
  }
  if (!auth.access.sessionId) return fail(401, "CHAT_SESSION_BINDING_REQUIRED", requestId);
  if (!await activeMember(env, conversationId, auth.access)) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const now = Math.floor(Date.now() / 1000);
  const token = await signedToken(env.CHAT_TICKET_SECRET, {
    aud: "pcg-chat-room", conversation_id: conversationId, branch_id: auth.access.branchId,
    profile_id: auth.access.profileId, session_id: auth.access.sessionId, exp: now + 60, nonce: uuid(),
  });
  return json(200, { ok: true, data: { ticket: token, expires_in: 60 } }, requestId);
}
interface VerifiedSocketTicket {
  conversation_id: string;
  branch_id: string;
  profile_id: string;
  session_id: string;
}
async function verifySocketTicket(ticket: string, secret: string): Promise<VerifiedSocketTicket | null> {
  try {
    const [encoded, signature, extra] = ticket.split(".");
    if (!encoded || !signature || extra !== undefined ||
        !await verifyHmac(secret, "ticket:v1:" + encoded, signature)) return null;
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded))) as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    if (parsed.aud !== "pcg-chat-room" ||
        typeof parsed.conversation_id !== "string" || !isId(parsed.conversation_id) ||
        typeof parsed.branch_id !== "string" || !isId(parsed.branch_id) ||
        typeof parsed.profile_id !== "string" || !isId(parsed.profile_id) ||
        typeof parsed.session_id !== "string" || parsed.session_id.length < 8 || parsed.session_id.length > 128 ||
        typeof parsed.nonce !== "string" || parsed.nonce.length < 8 || parsed.nonce.length > 128 ||
        !Number.isInteger(parsed.exp) || (parsed.exp as number) <= now || (parsed.exp as number) > now + 65) return null;
    return {
      conversation_id: parsed.conversation_id,
      branch_id: parsed.branch_id,
      profile_id: parsed.profile_id,
      session_id: parsed.session_id,
    };
  } catch { return null; }
}
async function socketProxy(request: Request, env: ChatEnvironment, requestId: string): Promise<Response> {
  if (!env.CHAT_ROOMS || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail(426, "WEBSOCKET_UPGRADE_REQUIRED", requestId);
  const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
  if (!ticket || ticket.length > 2048) return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId);
  if (!env.CHAT_TICKET_SECRET || env.CHAT_TICKET_SECRET.length < 32) return fail(503, "CHAT_REALTIME_NOT_CONFIGURED", requestId);
  const verifiedTicket = await verifySocketTicket(ticket, env.CHAT_TICKET_SECRET);
  if (!verifiedTicket) return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId);
  const id = env.CHAT_ROOMS.idFromName(verifiedTicket.conversation_id);
  // Forward the original upgrade Request unchanged. Reconstructing a Request around
  // a WebSocket upgrade can discard runtime-specific upgrade state in local workerd.
  // The Durable Object accepts this exact route and validates the same signed ticket.
  return env.CHAT_ROOMS.get(id).fetch(request);
}
export async function handleChatRequest(request: Request, env: ChatEnvironment, requestId: string): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/v1/chat/socket" && request.method === "GET") return socketProxy(request, env, requestId);
  if (!url.pathname.startsWith("/api/v1/chat/") && url.pathname !== "/api/v1/chat") return null;
  if (url.pathname === "/api/v1/chat/people" && request.method === "GET") return listChatPeople(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations" && request.method === "GET") return listConversations(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations/direct" && request.method === "POST") return createDirect(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations/group" && request.method === "POST") return createGroup(request, env, requestId);
  const memberRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/members(?:\/([^/]+))?$/);
  if (memberRoute && (request.method === "POST" || request.method === "DELETE")) {
    let conversationId = ""; let profileId = "";
    try { conversationId = decodeURIComponent(memberRoute[1]); profileId = memberRoute[2] ? decodeURIComponent(memberRoute[2]) : ""; }
    catch { return fail(400, "INVALID_CHAT_MEMBER_ROUTE", requestId); }
    if (request.method === "POST") {
      const body = await readBody(request, 1024);
      if (!body || Object.keys(body).some((key) => key !== "staff_profile_id") || !isId(body.staff_profile_id)) return fail(400, "INVALID_CHAT_MEMBER", requestId);
      return manageMembers(request, env, conversationId, body.staff_profile_id, "add", requestId);
    }
    if (!profileId) return fail(400, "INVALID_CHAT_MEMBER", requestId);
    return manageMembers(request, env, conversationId, profileId, "remove", requestId);
  }
  const readRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/read$/);
  if (readRoute && request.method === "POST") {
    try { return markRead(request, env, decodeURIComponent(readRoute[1]), requestId); }
    catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
  }
  const ticketRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/socket-ticket$/);
  if (ticketRoute && request.method === "POST") {
    try { return issueSocketTicket(request, env, decodeURIComponent(ticketRoute[1]), requestId); }
    catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
  }
  const messageRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/messages$/);
  if (messageRoute) {
    let conversationId: string;
    try { conversationId = decodeURIComponent(messageRoute[1]); } catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
    if (request.method === "GET") return listMessages(request, env, conversationId, requestId);
    if (request.method === "POST") return sendMessage(request, env, conversationId, requestId);
  }
  return fail(404, "CHAT_ROUTE_NOT_FOUND", requestId);
}
