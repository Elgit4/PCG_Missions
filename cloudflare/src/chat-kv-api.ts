import { authorizeRequestCapability, type StaffEnvironment } from "./staff-context.ts";
import { ensureWebPushVapidKeys, sendWebPushNotification } from "./web-push.ts";
import { ChatKvStore, type ChatDataKV, type ChatConversationRecord, type ChatMembershipRecord, type ChatStoredMessage, type ChatAuditRecord, type ChatReactionRecord, type ChatPinnedMessageRecord, type ChatSavedMessageRecord, canMemberReadChatMessage } from "./chat-kv-store.ts";

interface CoordinatorNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
}
export interface ChatKvEnvironment extends Omit<StaffEnvironment, "DB"> {
  DB: StaffEnvironment["DB"];
  CHAT_DATA: ChatDataKV;
  CHAT_COORDINATORS: CoordinatorNamespace;
  CHAT_ROOMS?: CoordinatorNamespace;
  CHAT_TICKET_SECRET?: string;
}
interface Access {
  profileId: string;
  userId: string;
  branchId: string;
  sessionId?: string;
}
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const json = (status: number, body: Record<string, unknown>, requestId: string) =>
  new Response(JSON.stringify({ ...body, request_id: requestId }), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
  } });
const fail = (status: number, code: string, requestId: string) =>
  json(status, { ok: false, error: { code } }, requestId);
function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
async function body(request: Request, max = 8192): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > max) return null;
  try { const parsed: unknown = JSON.parse(text); return isObject(parsed) ? parsed : null; }
  catch { return null; }
}
function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
async function digestId(value: string): Promise<string> {
  return "direct_" + base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
async function accessFor(request: Request, env: ChatKvEnvironment, requestId: string):
Promise<{ access: Access } | { response: Response }> {
  const result = await authorizeRequestCapability(request, env, "chat.use");
  if (result.state !== "authorized") {
    const status = result.state === "unauthenticated" ? 401 :
      result.state === "auth_unavailable" ? 503 : result.state === "branch_required" ? 409 : 403;
    return { response: fail(status, result.state.toUpperCase(), requestId) };
  }
  return { access: {
    profileId: result.staff.profileId, userId: result.staff.userId,
    branchId: result.activeBranch.branchId,
    ...(result.staff.sessionId ? { sessionId: result.staff.sessionId } : {}),
  } };
}
async function coordinator(env: ChatKvEnvironment, branchId: string, command: Record<string, unknown>): Promise<unknown> {
  if (!env.CHAT_TICKET_SECRET || env.CHAT_TICKET_SECRET.length < 32) throw new Error("CHAT_COORDINATOR_NOT_CONFIGURED");
  const bodyText = JSON.stringify({ ...command, branch_id: branchId });
  const signature = await hmac(env.CHAT_TICKET_SECRET, "coordinator:v1:" + bodyText);
  const id = env.CHAT_COORDINATORS.idFromName("chat-branch:" + branchId);
  const response = await env.CHAT_COORDINATORS.get(id).fetch(new Request("https://chat-coordinator.internal/internal/command", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-coordinator-signature": signature },
    body: bodyText,
  }));
  const payload = await response.json() as { ok?: boolean; data?: unknown; error?: string };
  if (!response.ok || payload.ok !== true) throw new Error(response.status === 429 ? "CHAT_RATE_LIMITED" : payload.error ?? "CHAT_COORDINATOR_FAILED");
  return payload.data;
}
async function activeTeamMember(env: ChatKvEnvironment, access: Access, teamId: string): Promise<boolean> {
  const timestamp = now();
  const row = await env.DB.prepare(`
    SELECT 1 AS ok FROM staff_team_membership tm
    JOIN team t ON t.id=tm.team_id AND t.branch_id=tm.branch_id AND t.is_active=1
    WHERE tm.staff_profile_id=? AND tm.team_id=? AND tm.branch_id=?
      AND tm.revoked_at IS NULL AND tm.starts_at<=?
      AND (tm.ends_at IS NULL OR tm.ends_at>?) LIMIT 1
  `).bind(access.profileId, teamId, access.branchId, timestamp, timestamp).first<{ ok: number }>();
  return !!row;
}
async function activeMember(env: ChatKvEnvironment, access: Access, conversationId: string):
Promise<ChatMembershipRecord | null> {
  if (!isId(conversationId)) return null;
  const [member, conversation] = await Promise.all([
    coordinator(env, access.branchId, {
      action: "get_member", conversation_id: conversationId, profile_id: access.profileId,
    }) as Promise<ChatMembershipRecord | null>,
    coordinator(env, access.branchId, {
      action: "get_conversation", conversation_id: conversationId,
    }) as Promise<ChatConversationRecord | null>,
  ]);
  if (!member || member.left_at !== null || member.branch_id !== access.branchId ||
      member.profile_id !== access.profileId || member.conversation_id !== conversationId ||
      !conversation || conversation.branch_id !== access.branchId || conversation.status !== "active") return null;
  if (conversation.team_id && !await activeTeamMember(env, access, conversation.team_id)) return null;
  return member;
}

async function broadcastChatEvent(env: ChatKvEnvironment, branchId: string, conversationId: string, type: string, data: unknown): Promise<void> {
  if (!env.CHAT_ROOMS || !env.CHAT_TICKET_SECRET) return;
  const bodyText = JSON.stringify({ type, conversation_id: conversationId, branch_id: branchId, data });
  const signature = await hmac(env.CHAT_TICKET_SECRET, "broadcast:v1:" + bodyText);
  const id = env.CHAT_ROOMS.idFromName(conversationId);
  const response = await env.CHAT_ROOMS.get(id).fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chat-internal-signature": signature },
    body: bodyText,
  }));
  if (!response.ok) throw new Error("CHAT_BROADCAST_FAILED");
}

async function broadcast(env: ChatKvEnvironment, message: ChatStoredMessage): Promise<void> {
  if (!env.CHAT_ROOMS || !env.CHAT_TICKET_SECRET) return;
  const bodyText = JSON.stringify({ type: "message", conversation_id: message.conversation_id, message });
  const signature = await hmac(env.CHAT_TICKET_SECRET, "broadcast:v1:" + bodyText);
  const id = env.CHAT_ROOMS.idFromName(message.conversation_id);
  await env.CHAT_ROOMS.get(id).fetch(new Request("https://chat-room.internal/internal/broadcast", {
    method: "POST", headers: { "content-type": "application/json", "x-chat-internal-signature": signature },
    body: bodyText,
  }));
}
async function people(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const rows = await env.DB.prepare(`
    SELECT sp.id, sp.full_name FROM staff_profile sp
    WHERE sp.id <> ? AND sp.account_status = 'active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra
        JOIN role r ON r.id=sra.role_id AND r.is_active=1
        JOIN role_capability rc ON rc.role_id=r.id
        JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1
        JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
        WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL
          AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))
    ORDER BY sp.full_name COLLATE NOCASE, sp.id LIMIT 100
  `).bind(auth.access.profileId, auth.access.branchId, now(), now()).all<{ id: string; full_name: string }>();
  return json(200, { ok: true, data: rows.results ?? [] }, requestId);
}
/**
 * The newest message this member may read, trimmed for the inbox. The
 * coordinator applies the member's history boundary. A preview is optional, so
 * a failure here never takes down the conversation list.
 */
export async function latestMessagePreview(
  env: ChatKvEnvironment, branchId: string, conversation: ChatConversationRecord, member: ChatMembershipRecord,
): Promise<{ body: string; sender_profile_id: string; deleted: boolean } | null> {
  try {
    const page = await coordinator(env, branchId, {
      action: "list_messages", conversation_id: conversation.id, limit: 1, profile_id: member.profile_id,
    }) as { data: ChatStoredMessage[] };
    const message = page.data[0];
    if (!message || !canMemberReadChatMessage(member, message)) return null;
    const deleted = Boolean(message.deleted_at);
    return {
      body: deleted ? "" : Array.from(message.body).slice(0, 140).join(""),
      sender_profile_id: message.sender_profile_id,
      deleted,
    };
  } catch { return null; }
}
async function listConversations(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const records = await coordinator(env, auth.access.branchId, {
    action: "list_conversations", profile_id: auth.access.profileId,
  }) as Array<{ conversation: ChatConversationRecord; member: ChatMembershipRecord }>;
  const visibleRecords = await Promise.all(records.map(async (record) => {
    if (record.conversation.status !== "active" || record.conversation.branch_id !== auth.access.branchId) return false;
    return !record.conversation.team_id || activeTeamMember(env, auth.access, record.conversation.team_id);
  }));
  const result = await Promise.all(records.filter((_, index) => visibleRecords[index]).map(async ({ conversation, member }) => {
    const members = await coordinator(env, auth.access.branchId, {
      action: "list_members", conversation_id: conversation.id,
    }) as ChatMembershipRecord[];
    const otherIds = members.filter((item) => item.left_at === null && item.profile_id !== auth.access.profileId)
      .map((item) => item.profile_id);
    const names = otherIds.length ? await env.DB.prepare(
      `SELECT id, full_name FROM staff_profile WHERE id IN (${otherIds.map(() => "?").join(",")}) AND account_status='active'`,
    ).bind(...otherIds).all<{ id: string; full_name: string }>() : { results: [] as { id: string; full_name: string }[] };
    const unread = await coordinator(env, auth.access.branchId, {
      action: "unread_count", conversation_id: conversation.id, profile_id: auth.access.profileId,
    }) as { unread_count: number };
    const unreadCount = unread.unread_count;
    const lastMessage = await latestMessagePreview(env, auth.access.branchId, conversation, member);
    return {
      last_message: lastMessage,
      ...conversation, member_role: member.member_role, joined_at: member.joined_at,
      unread_count: unreadCount, member_count: members.filter((item) => item.left_at === null).length,
      participant_names: names.results?.map((item) => item.full_name).join(" · ") ?? null,
      participant_profile_ids: members.filter((item) => item.left_at === null).map((item) => item.profile_id),
    };
  }));
  return json(200, { ok: true, data: result }, requestId);
}
async function createDirect(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const input = await body(request, 2048);
  if (!input || Object.keys(input).some((key) => key !== "target_profile_id") ||
      !isId(input.target_profile_id) || input.target_profile_id === auth.access.profileId) {
    return fail(400, "INVALID_DIRECT_CONVERSATION", requestId);
  }
  const target = await env.DB.prepare(`
    SELECT sp.id FROM staff_profile sp
    WHERE sp.id=? AND sp.account_status='active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r ON r.id=sra.role_id AND r.is_active=1
        JOIN role_capability rc ON rc.role_id=r.id JOIN capability cap ON cap.id=rc.capability_id
        AND cap.code='chat.use' AND cap.is_active=1 JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
        WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL
          AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))
  `).bind(input.target_profile_id, auth.access.branchId, now(), now()).first<{ id: string }>();
  if (!target) return fail(404, "STAFF_MEMBER_NOT_FOUND", requestId);
  const members = [auth.access.profileId, target.id].sort();
  const conversationId = await digestId(auth.access.branchId + ":" + members.join(":"));
  const timestamp = now();
  const conversation: ChatConversationRecord = {
    id: conversationId, branch_id: auth.access.branchId, conversation_type: "direct",
    title: null, description: null, team_id: null, history_policy: "all_history",
    status: "active", created_by: auth.access.profileId, created_at: timestamp,
    updated_at: timestamp, last_message_at: null, last_sequence: 0,
  };
  const existingConversation = await coordinator(env, auth.access.branchId, {
    action: "get_conversation", conversation_id: conversationId,
  }) as ChatConversationRecord | null;
  if (!existingConversation) {
    try {
      await coordinator(env, auth.access.branchId, {
        action: "consume_rate", profile_id: auth.access.profileId, bucket: "direct_create", limit: 20, window_seconds: 3600,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "CHAT_RATE_LIMITED") return fail(429, "CHAT_RATE_LIMITED", requestId);
      throw error;
    }
  }
  if (!existingConversation) {
    await coordinator(env, auth.access.branchId, { action: "put_conversation", conversation });
  }
  for (const profileId of members) {
    const existing = await coordinator(env, auth.access.branchId, {
      action: "get_member", conversation_id: conversationId, profile_id: profileId,
    }) as ChatMembershipRecord | null;
    if (!existing || existing.left_at !== null) {
      const member: ChatMembershipRecord = {
        conversation_id: conversationId, branch_id: auth.access.branchId, profile_id: profileId,
        member_role: profileId === auth.access.profileId ? "owner" : "member",
        joined_at: timestamp, joined_sequence: 1, left_at: null, added_by: auth.access.profileId,
      };
      await coordinator(env, auth.access.branchId, { action: "put_member", member });
    }
  }
  if (!existingConversation) {
    const audit: ChatAuditRecord = {
      id: uuid(), branch_id: auth.access.branchId, conversation_id: conversationId,
      actor_profile_id: auth.access.profileId, target_profile_id: target.id,
      action: "conversation_created", metadata: { conversation_type: "direct" }, created_at: timestamp,
    };
    await coordinator(env, auth.access.branchId, { action: "put_audit", audit });
  }
  return json(200, { ok: true, data: { id: conversationId, conversation_type: "direct" } }, requestId);
}
async function createGroup(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response> {
  const input = await body(request, 8192);
  if (!input || Object.keys(input).some((key) => !["title","description","team_id","member_profile_ids","history_policy"].includes(key)) ||
      typeof input.title !== "string" || input.title.trim().length < 2 || input.title.trim().length > 100 ||
      (input.description !== undefined && input.description !== null &&
        (typeof input.description !== "string" || input.description.length > 500)) ||
      (input.team_id !== undefined && input.team_id !== null && !isId(input.team_id)) ||
      (input.history_policy !== undefined && !["from_joined_at","all_history"].includes(String(input.history_policy))) ||
      (input.member_profile_ids !== undefined && (!Array.isArray(input.member_profile_ids) ||
        input.member_profile_ids.length > 49 || input.member_profile_ids.some((id) => !isId(id))))) {
    return fail(400, "INVALID_GROUP_CONVERSATION", requestId);
  }
  const teamId = typeof input.team_id === "string" ? input.team_id : undefined;
  const capability = await authorizeRequestCapability(request, env, "chat.group.create",
    { type: "chat_conversation", recordId: "new", ...(teamId ? { teamId } : {}) });
  if (capability.state !== "authorized") return fail(capability.state === "unauthenticated" ? 401 : 403, "GROUP_CREATE_NOT_AUTHORIZED", requestId);
  const access: Access = {
    profileId: capability.staff.profileId, userId: capability.staff.userId,
    branchId: capability.activeBranch.branchId,
    ...(capability.staff.sessionId ? { sessionId: capability.staff.sessionId } : {}),
  };
  if (teamId) {
    const team = await env.DB.prepare("SELECT id FROM team WHERE id=? AND branch_id=? AND is_active=1")
      .bind(teamId, access.branchId).first<{ id: string }>();
    if (!team) return fail(404, "TEAM_NOT_FOUND", requestId);
  }
  const ids = [...new Set([access.profileId, ...((input.member_profile_ids as string[] | undefined) ?? [])])];
  const candidates = await env.DB.prepare(`
    SELECT sp.id FROM staff_profile sp
    WHERE sp.id IN (${ids.map(() => "?").join(",")}) AND sp.account_status='active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r ON r.id=sra.role_id AND r.is_active=1
        JOIN role_capability rc ON rc.role_id=r.id JOIN capability cap ON cap.id=rc.capability_id
        AND cap.code='chat.use' AND cap.is_active=1 JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
        WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL
          AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))
      ${teamId ? `AND EXISTS (SELECT 1 FROM staff_team_membership tm JOIN team t ON t.id=tm.team_id
        AND t.branch_id=tm.branch_id AND t.is_active=1 WHERE tm.staff_profile_id=sp.id AND tm.team_id=?
        AND tm.branch_id=? AND tm.revoked_at IS NULL AND tm.starts_at<=?
        AND (tm.ends_at IS NULL OR tm.ends_at>?))` : ""}
  `).bind(...ids, access.branchId, now(), now(), ...(teamId ? [teamId, access.branchId, now(), now()] : []))
    .all<{ id: string }>();
  if ((candidates.results ?? []).length !== ids.length) return fail(403, "GROUP_MEMBER_NOT_AUTHORIZED", requestId);
  try {
    await coordinator(env, access.branchId, {
      action: "consume_rate", profile_id: access.profileId, bucket: "group_create", limit: 5, window_seconds: 3600,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CHAT_RATE_LIMITED") return fail(429, "CHAT_RATE_LIMITED", requestId);
    throw error;
  }
  const timestamp = now();
  const conversationId = uuid();
  const conversation: ChatConversationRecord = {
    id: conversationId, branch_id: access.branchId, conversation_type: "group",
    title: input.title.trim(), description: typeof input.description === "string" ? input.description.trim() || null : null,
    team_id: teamId ?? null, history_policy: input.history_policy === "all_history" ? "all_history" : "from_joined_at",
    status: "active", created_by: access.profileId, created_at: timestamp, updated_at: timestamp,
    last_message_at: null, last_sequence: 0,
  };
  await coordinator(env, access.branchId, { action: "put_conversation", conversation });
  for (const profileId of ids) {
    const member: ChatMembershipRecord = {
      conversation_id: conversationId, branch_id: access.branchId, profile_id: profileId,
      member_role: profileId === access.profileId ? "owner" : "member",
      joined_at: timestamp, joined_sequence: 1, left_at: null, added_by: access.profileId,
    };
    await coordinator(env, access.branchId, { action: "put_member", member });
  }
  const audit: ChatAuditRecord = {
    id: uuid(), branch_id: access.branchId, conversation_id: conversationId,
    actor_profile_id: access.profileId, target_profile_id: null,
    action: "conversation_created", metadata: { conversation_type: "group", member_count: ids.length, team_id: teamId ?? null },
    created_at: timestamp,
  };
  await coordinator(env, access.branchId, { action: "put_audit", audit });
  return json(201, { ok: true, data: { id: conversationId, conversation_type: "group", title: conversation.title, member_count: ids.length } }, requestId);
}
async function listMessages(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const url = new URL(request.url);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const before = url.searchParams.get("before");
  const cursorId = url.searchParams.get("cursor_id");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      [...url.searchParams.keys()].some((key) => !["before","cursor_id","limit"].includes(key)) ||
      (before !== null && (!/^\d{4}-\d{2}-\d{2}T/.test(before) || !isId(cursorId)))) {
    return fail(400, "INVALID_MESSAGE_CURSOR", requestId);
  }
  const conversation = await coordinator(env, auth.access.branchId, {
    action: "get_conversation", conversation_id: conversationId,
  }) as ChatConversationRecord | null;
  if (!conversation) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const result = await coordinator(env, auth.access.branchId, {
    action: "list_messages", conversation_id: conversationId, limit,
    profile_id: auth.access.profileId, history_policy: conversation.history_policy,
    joined_at: member.joined_at, joined_sequence: member.joined_sequence,
    ...(before ? { before } : {}), ...(cursorId ? { cursor_id: cursorId } : {}),
  }) as { data: ChatStoredMessage[]; has_more: boolean; next_cursor: { before: string; cursor_id: string } | null };
  const page = result.data.filter((message) =>
    Number.isInteger(member.joined_sequence) && (member.joined_sequence ?? 0) > 0
      ? message.sequence >= (member.joined_sequence ?? 0)
      : message.created_at >= member.joined_at);
  const reactions = await coordinator(env, auth.access.branchId, {
    action: "list_reactions", conversation_id: conversationId, profile_id: auth.access.profileId,
  }) as ChatReactionRecord[];
  const byMessage = new Map<string, ChatReactionRecord[]>();
  for (const reaction of reactions) {
    const current = byMessage.get(reaction.message_id) ?? [];
    current.push(reaction);
    byMessage.set(reaction.message_id, current);
  }
  const enriched = page.map((message) => ({
    ...message, reactions: byMessage.get(message.id) ?? [],
  }));
  return json(200, {
    ok: true, data: enriched, has_more: result.has_more, next_cursor: result.next_cursor,
  }, requestId);
}
async function sendMessage(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  if (!await activeMember(env, auth.access, conversationId)) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const input = await body(request, 20_000);
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!input || Object.keys(input).some((key) => key !== "body" && key !== "reply_to_message_id") ||
      typeof input.body !== "string" || !input.body.trim() || Array.from(input.body).length > 4000 ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey) ||
      (input.reply_to_message_id !== undefined && input.reply_to_message_id !== null && !isId(input.reply_to_message_id))) {
    return fail(400, "INVALID_CHAT_MESSAGE", requestId);
  }
  if (input.reply_to_message_id) {
    const member = await activeMember(env, auth.access, conversationId);
    if (!member || !await messageVisibleToMember(
      env, auth.access, conversationId, member, String(input.reply_to_message_id),
    )) return fail(404, "MESSAGE_NOT_FOUND", requestId);
  }
  let result: { message: ChatStoredMessage; replayed: boolean };
  try {
    result = await coordinator(env, auth.access.branchId, {
      action: "append_message",
      message: {
        conversation_id: conversationId, branch_id: auth.access.branchId,
        sender_profile_id: auth.access.profileId, client_request_id: idempotencyKey,
        body: input.body.trim(), reply_to_message_id: (input.reply_to_message_id as string | null | undefined) ?? null,
      },
    }) as { message: ChatStoredMessage; replayed: boolean };
  } catch (error) {
    if (error instanceof Error && error.message === "CHAT_RATE_LIMITED") return fail(429, "CHAT_RATE_LIMITED", requestId);
    throw error;
  }
  if (!result.replayed) {
    try { await broadcast(env, result.message); } catch { /* history sync recovers after reconnect */ }
    try {
      const members = await coordinator(env, auth.access.branchId, {
        action: "list_members", conversation_id: conversationId,
      }) as ChatMembershipRecord[];
      const chatConversation = await coordinator(env, auth.access.branchId, {
        action: "get_conversation", conversation_id: conversationId,
      }) as ChatConversationRecord | null;
      const candidateMembers = members.filter((member) =>
        member.left_at === null && member.profile_id !== result.message.sender_profile_id &&
        canMemberReadChatMessage(member, result.message));
      const authorizedMembers = chatConversation?.team_id
        ? (await Promise.all(candidateMembers.map(async (member) => ({
            member,
            active: await activeTeamMember(env, {
              profileId: member.profile_id, userId: "", branchId: auth.access.branchId,
            }, chatConversation.team_id as string),
          })))).filter((entry) => entry.active).map((entry) => entry.member)
        : candidateMembers;
      const profileIds = [...new Set(authorizedMembers.map((member) => member.profile_id))];
      if (profileIds.length > 0) {
        const timestamp = now();
        const recipients = await env.DB.prepare(
          "SELECT DISTINCT sp.id AS staff_profile_id, sp.auth_user_id FROM staff_profile sp " +
          "WHERE sp.id IN (" + profileIds.map(() => "?").join(",") + ") AND sp.account_status='active' " +
          "AND EXISTS (SELECT 1 FROM staff_role_assignment sra " +
          "JOIN role r ON r.id=sra.role_id AND r.is_active=1 " +
          "JOIN role_capability rc ON rc.role_id=r.id " +
          "JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1 " +
          "JOIN branch b ON b.id=sra.branch_id AND b.is_active=1 " +
          "WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL " +
          "AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))",
        ).bind(...profileIds, auth.access.branchId, timestamp, timestamp)
          .all<{ staff_profile_id: string; auth_user_id: string }>();
        const eligible = recipients.results ?? [];
        const writes = eligible.map((recipient) => env.DB.prepare(
          "INSERT OR IGNORE INTO staff_notification " +
          "(id,branch_id,recipient_user_id,category,title,body,target_type,target_id,idempotency_key,created_at) " +
          "VALUES (?, ?, ?, 'system', 'New chat message', " +
          "'You have a new message in PCG Chat. Open Chat to view the conversation.', NULL, NULL, ?, ?)",
        ).bind(uuid(), auth.access.branchId, recipient.auth_user_id,
          "chat-message:" + result.message.id + ":" + recipient.auth_user_id, timestamp));
        if (writes.length > 0) {
          const saved = await env.DB.batch(writes);
          if (saved.length !== writes.length || saved.some((item) => !item.success)) {
            throw new Error("CHAT_NOTIFICATION_WRITE_FAILED");
          }
        }
        const eligibleProfiles = [...new Set(eligible.map((recipient) => recipient.staff_profile_id))];
        if (eligibleProfiles.length > 0) {
          const subscriptions = await env.DB.prepare(
            "SELECT id,endpoint,p256dh,auth_secret FROM staff_push_subscription " +
            "WHERE staff_profile_id IN (" + eligibleProfiles.map(() => "?").join(",") + ")",
          ).bind(...eligibleProfiles).all<{ id: string; endpoint: string; p256dh: string; auth_secret: string }>();
          const devices = subscriptions.results ?? [];
          if (devices.length > 0) {
            if (!env.BETTER_AUTH_SECRET) throw new Error("WEB_PUSH_KEY_ENCRYPTION_UNAVAILABLE");
            const vapid = await ensureWebPushVapidKeys(env.DB, env.BETTER_AUTH_SECRET);
            const payload = {
              title: "New chat message",
              body: "You have a new message in PCG Missions.",
              url: "/?view=chat",
              tag: "pcg-chat-" + conversationId,
            };
            const deliveries = await Promise.allSettled(devices.map(async (device) => ({
              id: device.id, status: await sendWebPushNotification(device, payload, vapid),
            })));
            for (const delivery of deliveries) {
              if (delivery.status === "fulfilled" &&
                  (delivery.value.status === 404 || delivery.value.status === 410)) {
                await env.DB.prepare("DELETE FROM staff_push_subscription WHERE id=?")
                  .bind(delivery.value.id).run().catch(() => undefined);
              }
            }
          }
        }
      }
    } catch {
      // Message persistence must not be rolled back by a secondary alert failure.
      console.warn("chat_message_notification_failed", {
        request_id: requestId, branch_id: auth.access.branchId,
        conversation_id: conversationId, message_id: result.message.id,
      });
    }
  }
  return json(result.replayed ? 200 : 201, { ok: true, data: result.message, delivery: "persisted" }, requestId);
}
async function markRead(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const input = await body(request, 1024);
  if (!input || Object.keys(input).some((key) => key !== "message_id") || !isId(input.message_id)) return fail(400, "INVALID_READ_CURSOR", requestId);
  const conversation = await coordinator(env, auth.access.branchId, {
    action: "get_conversation", conversation_id: conversationId,
  }) as ChatConversationRecord | null;
  if (!conversation) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const result = await coordinator(env, auth.access.branchId, {
    action: "mark_read_through", conversation_id: conversationId,
    message_id: input.message_id, profile_id: auth.access.profileId,
    history_policy: conversation.history_policy, joined_at: member.joined_at,
    joined_sequence: member.joined_sequence,
  }) as { read_through_message_id: string; read_at: string; updated_receipts: number };
  return json(200, { ok: true, data: result }, requestId);
}
async function revokeRoomSocket(env: ChatKvEnvironment, conversationId: string, branchId: string, profileId: string): Promise<void> {
  if (!env.CHAT_ROOMS || !env.CHAT_TICKET_SECRET) return;
  const bodyText = JSON.stringify({ conversation_id: conversationId, branch_id: branchId, profile_id: profileId });
  const signature = await hmac(env.CHAT_TICKET_SECRET, "revoke:v1:" + bodyText);
  const id = env.CHAT_ROOMS.idFromName(conversationId);
  await env.CHAT_ROOMS.get(id).fetch(new Request("https://chat-room.internal/internal/revoke", {
    method: "POST", headers: { "content-type": "application/json", "x-chat-revoke-signature": signature },
    body: bodyText,
  }));
}
async function manageMembers(
  request: Request, env: ChatKvEnvironment, conversationId: string, targetProfileId: string,
  action: "add" | "remove", requestId: string,
): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const actor = await activeMember(env, auth.access, conversationId);
  if (!actor) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const conversation = await coordinator(env, auth.access.branchId, {
    action: "get_conversation", conversation_id: conversationId,
  }) as ChatConversationRecord | null;
  if (!conversation || conversation.conversation_type !== "group" || !["owner","admin"].includes(actor.member_role)) {
    return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  }
  const permission = await authorizeRequestCapability(request, env, "chat.group.manage",
    { type: "chat_conversation", recordId: conversationId, ...(conversation.team_id ? { teamId: conversation.team_id } : {}) });
  if (permission.state !== "authorized") return fail(permission.state === "unauthenticated" ? 401 : 403, "GROUP_MANAGEMENT_NOT_AUTHORIZED", requestId);
  if (!isId(targetProfileId) || targetProfileId === auth.access.profileId && action === "remove") {
    return fail(400, "INVALID_CHAT_MEMBER", requestId);
  }
  const existing = await coordinator(env, auth.access.branchId, {
    action: "get_member", conversation_id: conversationId, profile_id: targetProfileId,
  }) as ChatMembershipRecord | null;
  if (action === "remove") {
    if (!existing || existing.left_at !== null || existing.member_role === "owner") {
      return fail(404, "ACTIVE_GROUP_MEMBER_NOT_FOUND", requestId);
    }
    const changedAt = now();
    const member: ChatMembershipRecord = { ...existing, left_at: changedAt };
    await coordinator(env, auth.access.branchId, { action: "put_member", member });
    const audit: ChatAuditRecord = {
      id: uuid(), branch_id: auth.access.branchId, conversation_id: conversationId,
      actor_profile_id: auth.access.profileId, target_profile_id: targetProfileId,
      action: "member_removed", metadata: { access_revoked: true }, created_at: changedAt,
    };
    await coordinator(env, auth.access.branchId, { action: "put_audit", audit });
    try { await revokeRoomSocket(env, conversationId, auth.access.branchId, targetProfileId); } catch { /* room revalidates membership on every event */ }
    return json(200, { ok: true, data: { conversation_id: conversationId, staff_profile_id: targetProfileId, action, changed_at: changedAt } }, requestId);
  }
  if (existing && existing.left_at === null) return fail(409, "MEMBER_ALREADY_ACTIVE", requestId);
  const target = await env.DB.prepare(`
    SELECT sp.id FROM staff_profile sp WHERE sp.id=? AND sp.account_status='active'
      AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r ON r.id=sra.role_id AND r.is_active=1
        JOIN role_capability rc ON rc.role_id=r.id JOIN capability cap ON cap.id=rc.capability_id
        AND cap.code='chat.use' AND cap.is_active=1 JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
        WHERE sra.staff_profile_id=sp.id AND sra.branch_id=? AND sra.revoked_at IS NULL
          AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?))
  `).bind(targetProfileId, auth.access.branchId, now(), now()).first<{ id: string }>();
  if (!target) return fail(404, "STAFF_MEMBER_NOT_FOUND", requestId);
  if (conversation.team_id) {
    const teamMember = await env.DB.prepare(`
      SELECT 1 AS ok FROM staff_team_membership tm JOIN team t ON t.id=tm.team_id
        AND t.branch_id=tm.branch_id AND t.is_active=1
      WHERE tm.staff_profile_id=? AND tm.team_id=? AND tm.branch_id=? AND tm.revoked_at IS NULL
        AND tm.starts_at<=? AND (tm.ends_at IS NULL OR tm.ends_at>?) LIMIT 1
    `).bind(targetProfileId, conversation.team_id, auth.access.branchId, now(), now()).first<{ ok: number }>();
    if (!teamMember) return fail(403, "GROUP_MEMBER_NOT_AUTHORIZED", requestId);
  }
  try {
    await coordinator(env, auth.access.branchId, {
      action: "consume_rate", profile_id: auth.access.profileId, bucket: "member_add", limit: 20, window_seconds: 3600,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CHAT_RATE_LIMITED") return fail(429, "CHAT_RATE_LIMITED", requestId);
    throw error;
  }
  const joinedAt = now();
  const member: ChatMembershipRecord = {
    conversation_id: conversationId, branch_id: auth.access.branchId, profile_id: targetProfileId,
    member_role: "member", joined_at: joinedAt,
    joined_sequence: conversation.last_sequence + 1, left_at: null, added_by: auth.access.profileId,
  };
  await coordinator(env, auth.access.branchId, { action: "put_member", member });
  const audit: ChatAuditRecord = {
    id: uuid(), branch_id: auth.access.branchId, conversation_id: conversationId,
    actor_profile_id: auth.access.profileId, target_profile_id: targetProfileId,
    action: "member_added", metadata: { history_policy: conversation.history_policy }, created_at: joinedAt,
  };
  await coordinator(env, auth.access.branchId, { action: "put_audit", audit });
  return json(200, { ok: true, data: { conversation_id: conversationId, staff_profile_id: targetProfileId, action, changed_at: joinedAt } }, requestId);
}


async function messageVisibleToMember(
  env: ChatKvEnvironment, access: Access, conversationId: string,
  member: ChatMembershipRecord, messageId: string,
): Promise<ChatStoredMessage | null> {
  const message = await coordinator(env, access.branchId, {
    action: "get_message", conversation_id: conversationId, message_id: messageId,
  }) as ChatStoredMessage | null;
  if (!message) return null;
  return canMemberReadChatMessage(member, message) ? message : null;
}

async function listPins(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const pins = await coordinator(env, auth.access.branchId, {
    action: "list_pins", conversation_id: conversationId, profile_id: auth.access.profileId,
  }) as ChatPinnedMessageRecord[];
  return json(200, { ok: true, data: pins }, requestId);
}

async function listSaved(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const saved = await coordinator(env, auth.access.branchId, {
    action: "list_saved", conversation_id: conversationId, profile_id: auth.access.profileId,
  }) as ChatSavedMessageRecord[];
  return json(200, { ok: true, data: saved }, requestId);
}

async function toggleReaction(request: Request, env: ChatKvEnvironment, conversationId: string, messageId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  if (!await messageVisibleToMember(env, auth.access, conversationId, member, messageId)) {
    return fail(404, "MESSAGE_NOT_FOUND", requestId);
  }
  const input = await body(request, 1024);
  if (!input || Object.keys(input).some((key) => key !== "emoji") || typeof input.emoji !== "string") {
    return fail(400, "INVALID_CHAT_REACTION", requestId);
  }
  const conversationReactions = await coordinator(env, auth.access.branchId, {
    action: "toggle_reaction", conversation_id: conversationId, message_id: messageId,
    profile_id: auth.access.profileId, emoji: input.emoji,
  }) as ChatReactionRecord[];
  const reactions = conversationReactions.filter((item) => item.message_id === messageId);
  try { await broadcastChatEvent(env, auth.access.branchId, conversationId, "reactions", { message_id: messageId, reactions }); }
  catch { /* history refresh recovers after reconnect */ }
  return json(200, { ok: true, data: reactions }, requestId);
}

async function togglePin(request: Request, env: ChatKvEnvironment, conversationId: string, messageId: string, pinned: boolean, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const conversation = await coordinator(env, auth.access.branchId, {
    action: "get_conversation", conversation_id: conversationId,
  }) as ChatConversationRecord | null;
  if (conversation?.conversation_type === "group" &&
      member.member_role !== "owner" && member.member_role !== "admin") {
    return fail(403, "CHAT_PIN_FORBIDDEN", requestId);
  }
  if (!await messageVisibleToMember(env, auth.access, conversationId, member, messageId)) {
    return fail(404, "MESSAGE_NOT_FOUND", requestId);
  }
  const pins = await coordinator(env, auth.access.branchId, {
    action: "toggle_pin", conversation_id: conversationId, message_id: messageId,
    profile_id: auth.access.profileId, pinned,
  }) as ChatPinnedMessageRecord[];
  try { await broadcastChatEvent(env, auth.access.branchId, conversationId, "pins", pins); }
  catch { /* history refresh recovers after reconnect */ }
  return json(200, { ok: true, data: pins }, requestId);
}

async function toggleSaved(request: Request, env: ChatKvEnvironment, conversationId: string, messageId: string, saved: boolean, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  if (!await messageVisibleToMember(env, auth.access, conversationId, member, messageId)) {
    return fail(404, "MESSAGE_NOT_FOUND", requestId);
  }
  const records = await coordinator(env, auth.access.branchId, {
    action: "toggle_saved", conversation_id: conversationId, message_id: messageId,
    profile_id: auth.access.profileId, saved,
  }) as ChatSavedMessageRecord[];
  return json(200, { ok: true, data: records }, requestId);
}

async function updateMessage(request: Request, env: ChatKvEnvironment, conversationId: string, messageId: string, remove: boolean, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const member = await activeMember(env, auth.access, conversationId);
  if (!member) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const target = await messageVisibleToMember(env, auth.access, conversationId, member, messageId);
  if (!target || target.deleted_at) return fail(404, "MESSAGE_NOT_FOUND", requestId);
  if (target.sender_profile_id !== auth.access.profileId) return fail(403, "CHAT_MESSAGE_FORBIDDEN", requestId);
  let input: Record<string, unknown> | null = {};
  if (!remove) input = await body(request, 8192);
  if (!input || Object.keys(input).some((key) => key !== "body") || (!remove && typeof input.body !== "string")) {
    return fail(400, "INVALID_CHAT_MESSAGE_UPDATE", requestId);
  }
  const message = await coordinator(env, auth.access.branchId, {
    action: remove ? "delete_message" : "edit_message",
    conversation_id: conversationId, message_id: messageId,
    profile_id: auth.access.profileId, ...(remove ? {} : { body: input.body }),
  }) as ChatStoredMessage;
  try { await broadcastChatEvent(env, auth.access.branchId, conversationId, "message_update", message); }
  catch { /* message history is authoritative */ }
  return json(200, { ok: true, data: message }, requestId);
}

async function forwardMessage(request: Request, env: ChatKvEnvironment, destinationConversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  const input = await body(request, 2048);
  if (!input || Object.keys(input).some((key) => key !== "source_conversation_id" && key !== "source_message_id") ||
      !isId(input.source_conversation_id) || !isId(input.source_message_id)) {
    return fail(400, "INVALID_FORWARDED_MESSAGE", requestId);
  }
  const destinationMember = await activeMember(env, auth.access, destinationConversationId);
  const sourceMember = await activeMember(env, auth.access, input.source_conversation_id);
  if (!destinationMember || !sourceMember) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const original = await messageVisibleToMember(
    env, auth.access, input.source_conversation_id, sourceMember, input.source_message_id,
  );
  if (!original) return fail(404, "MESSAGE_NOT_FOUND", requestId);
  if (original.deleted_at || !original.body) return fail(404, "MESSAGE_NOT_FOUND", requestId);
  const forwarded = "↪ Forwarded message\n" + original.body;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  const forwardedRequest = new Request(request.url, {
    method: "POST", headers, body: JSON.stringify({ body: forwarded }),
  });
  return sendMessage(forwardedRequest, env, destinationConversationId, requestId);
}

async function issueSocketTicket(request: Request, env: ChatKvEnvironment, conversationId: string, requestId: string): Promise<Response> {
  const auth = await accessFor(request, env, requestId);
  if ("response" in auth) return auth.response;
  if (!env.CHAT_TICKET_SECRET || env.CHAT_TICKET_SECRET.length < 32 || !env.CHAT_ROOMS) return fail(503, "CHAT_REALTIME_NOT_CONFIGURED", requestId);
  if (!auth.access.sessionId) return fail(401, "CHAT_SESSION_BINDING_REQUIRED", requestId);
  if (!await activeMember(env, auth.access, conversationId)) return fail(404, "CONVERSATION_NOT_FOUND", requestId);
  const encoded = base64Url(new TextEncoder().encode(JSON.stringify({
    aud: "pcg-chat-room", conversation_id: conversationId, branch_id: auth.access.branchId,
    profile_id: auth.access.profileId, session_id: auth.access.sessionId,
    exp: Math.floor(Date.now() / 1000) + 60, nonce: uuid(),
  })));
  return json(200, { ok: true, data: {
    ticket: encoded + "." + await hmac(env.CHAT_TICKET_SECRET, "ticket:v1:" + encoded), expires_in: 60,
  } }, requestId);
}
async function socketProxy(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response> {
  if (!env.CHAT_ROOMS || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail(426, "WEBSOCKET_UPGRADE_REQUIRED", requestId);
  const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
  if (!ticket || ticket.length > 2048 || !env.CHAT_TICKET_SECRET) return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId);
  const [encoded, signature, extra] = ticket.split(".");
  if (!encoded || !signature || extra !== undefined ||
      !await crypto.subtle.verify("HMAC",
        await crypto.subtle.importKey("raw", new TextEncoder().encode(env.CHAT_TICKET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]),
        Uint8Array.from(atob(signature.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - signature.length % 4) % 4)), (char) => char.charCodeAt(0)),
        new TextEncoder().encode("ticket:v1:" + encoded))) return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId);
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - encoded.length % 4) % 4)), (char) => char.charCodeAt(0)))) as Record<string, unknown>; }
  catch { return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId); }
  if (payload.aud !== "pcg-chat-room" || !isId(payload.conversation_id) || !isId(payload.branch_id)) return fail(401, "CHAT_SOCKET_TICKET_INVALID", requestId);
  const id = env.CHAT_ROOMS.idFromName(payload.conversation_id);
  return env.CHAT_ROOMS.get(id).fetch(request);
}

export async function handleChatKvRequest(request: Request, env: ChatKvEnvironment, requestId: string): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/v1/chat/socket" && request.method === "GET") return socketProxy(request, env, requestId);
  if (!url.pathname.startsWith("/api/v1/chat/") && url.pathname !== "/api/v1/chat") return null;
  if (url.pathname === "/api/v1/chat/people" && request.method === "GET") return people(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations" && request.method === "GET") return listConversations(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations/direct" && request.method === "POST") return createDirect(request, env, requestId);
  if (url.pathname === "/api/v1/chat/conversations/group" && request.method === "POST") return createGroup(request, env, requestId);
  const memberRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/members(?:\/([^/]+))?$/);
  if (memberRoute && (request.method === "POST" || request.method === "DELETE")) {
    let conversationId = ""; let profileId = "";
    try { conversationId = decodeURIComponent(memberRoute[1]); profileId = memberRoute[2] ? decodeURIComponent(memberRoute[2]) : ""; }
    catch { return fail(400, "INVALID_CHAT_MEMBER_ROUTE", requestId); }
    if (request.method === "POST") {
      const input = await body(request, 1024);
      if (!input || Object.keys(input).some((key) => key !== "staff_profile_id") || !isId(input.staff_profile_id)) return fail(400, "INVALID_CHAT_MEMBER", requestId);
      return manageMembers(request, env, conversationId, input.staff_profile_id, "add", requestId);
    }
    if (!profileId) return fail(400, "INVALID_CHAT_MEMBER", requestId);
    return manageMembers(request, env, conversationId, profileId, "remove", requestId);
  }
  const interactionRoute = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/(pins|saved|forward)$/);
  if (interactionRoute) {
    let conversationId = "";
    try { conversationId = decodeURIComponent(interactionRoute[1]); }
    catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
    if (interactionRoute[2] === "pins" && request.method === "GET") return listPins(request, env, conversationId, requestId);
    if (interactionRoute[2] === "pins" && request.method === "POST") {
      const input = await body(request, 1024);
      if (!input || Object.keys(input).some((key) => key !== "message_id") || !isId(input.message_id)) return fail(400, "INVALID_CHAT_PIN", requestId);
      return togglePin(request, env, conversationId, input.message_id, true, requestId);
    }
    if (interactionRoute[2] === "saved" && request.method === "GET") return listSaved(request, env, conversationId, requestId);
    if (interactionRoute[2] === "forward" && request.method === "POST") return forwardMessage(request, env, conversationId, requestId);
  }
  const pinDelete = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/pins\/([^/]+)$/);
  if (pinDelete && request.method === "DELETE") {
    try { return togglePin(request, env, decodeURIComponent(pinDelete[1]), decodeURIComponent(pinDelete[2]), false, requestId); }
    catch { return fail(400, "INVALID_CHAT_PIN", requestId); }
  }
  const messageAction = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/messages\/([^/]+)(?:\/(reaction|save))?$/);
  if (messageAction) {
    let conversationId = ""; let messageId = "";
    try { conversationId = decodeURIComponent(messageAction[1]); messageId = decodeURIComponent(messageAction[2]); }
    catch { return fail(400, "INVALID_CHAT_MESSAGE", requestId); }
    if (messageAction[3] === "reaction" && request.method === "POST") return toggleReaction(request, env, conversationId, messageId, requestId);
    if (messageAction[3] === "save" && request.method === "POST") return toggleSaved(request, env, conversationId, messageId, true, requestId);
    if (messageAction[3] === "save" && request.method === "DELETE") return toggleSaved(request, env, conversationId, messageId, false, requestId);
    if (!messageAction[3] && request.method === "PATCH") return updateMessage(request, env, conversationId, messageId, false, requestId);
    if (!messageAction[3] && request.method === "DELETE") return updateMessage(request, env, conversationId, messageId, true, requestId);
  }
  const read = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/read$/);
  if (read && request.method === "POST") {
    try { return markRead(request, env, decodeURIComponent(read[1]), requestId); }
    catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
  }
  const ticket = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/socket-ticket$/);
  if (ticket && request.method === "POST") {
    try { return issueSocketTicket(request, env, decodeURIComponent(ticket[1]), requestId); }
    catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
  }
  const messages = url.pathname.match(/^\/api\/v1\/chat\/conversations\/([^/]+)\/messages$/);
  if (messages) {
    let conversationId: string;
    try { conversationId = decodeURIComponent(messages[1]); } catch { return fail(400, "INVALID_CONVERSATION_ID", requestId); }
    if (request.method === "GET") return listMessages(request, env, conversationId, requestId);
    if (request.method === "POST") return sendMessage(request, env, conversationId, requestId);
  }
  return fail(404, "CHAT_ROUTE_NOT_FOUND", requestId);
}
