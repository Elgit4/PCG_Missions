import type { ChatEnvironment } from "./chat.ts";

interface Ticket {
  aud: string;
  conversation_id: string;
  branch_id: string;
  profile_id: string;
  session_id: string;
  exp: number;
  nonce: string;
}
interface SocketAttachment {
  conversationId: string;
  branchId: string;
  profileId: string;
  sessionId: string;
}
function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function verifyHmac(secret: string, value: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const decoded = base64UrlDecode(signature);
    const signatureBuffer = new ArrayBuffer(decoded.length);
    new Uint8Array(signatureBuffer).set(decoded);
    return await crypto.subtle.verify("HMAC", key, signatureBuffer, new TextEncoder().encode(value));
  } catch { return false; }
}
export class ChatRoom {
  private readonly typingAt = new WeakMap<WebSocket, number>();
  private readonly state: DurableObjectState;
  private readonly env: ChatEnvironment;
  constructor(state: DurableObjectState, env: ChatEnvironment) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if ((url.pathname === "/join" || url.pathname === "/api/v1/chat/socket") && request.method === "GET") return this.join(request);
    if (url.pathname === "/internal/broadcast" && request.method === "POST") return this.broadcast(request);
    return new Response("Not found", { status: 404 });
  }

  private async currentMember(ticket: Ticket): Promise<boolean> {
    const now = new Date().toISOString();
    const row = await this.env.DB.prepare(`
      SELECT 1 AS ok
      FROM chat_member cm
      JOIN chat_conversation cc ON cc.id=cm.conversation_id AND cc.branch_id=cm.branch_id
      JOIN staff_profile sp ON sp.id=cm.staff_profile_id
      JOIN session auth_session ON auth_session.id=? AND auth_session.userId=sp.auth_user_id
        AND auth_session.expiresAt>?
      WHERE cm.conversation_id=? AND cm.branch_id=? AND cm.staff_profile_id=?
        AND cm.left_at IS NULL AND cc.status='active' AND sp.account_status='active'
        AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r
          ON r.id=sra.role_id AND r.is_active=1
          JOIN role_capability rc ON rc.role_id=r.id
          JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1
          JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
          WHERE sra.staff_profile_id=sp.id AND sra.branch_id=cc.branch_id
            AND sra.revoked_at IS NULL AND sra.starts_at<=?
            AND (sra.ends_at IS NULL OR sra.ends_at>?))
        AND (cc.team_id IS NULL OR EXISTS (SELECT 1 FROM staff_team_membership tm
          JOIN team t ON t.id=tm.team_id AND t.branch_id=tm.branch_id AND t.is_active=1
          WHERE tm.staff_profile_id=sp.id AND tm.team_id=cc.team_id
            AND tm.branch_id=cc.branch_id AND tm.revoked_at IS NULL
            AND tm.starts_at<=? AND (tm.ends_at IS NULL OR tm.ends_at>?)))
      LIMIT 1
    `).bind(ticket.session_id,Date.now(),ticket.conversation_id,ticket.branch_id,ticket.profile_id,now,now,now,now)
      .first<{ok:number}>();
    return !!row;
  }

  private async join(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket" || !this.env.CHAT_TICKET_SECRET) {
      return new Response("Upgrade required", { status: 426 });
    }
    const token = new URL(request.url).searchParams.get("ticket") ?? "";
    const [encoded, signature, extra] = token.split(".");
    if (!encoded || !signature || extra !== undefined ||
        !await verifyHmac(this.env.CHAT_TICKET_SECRET, "ticket:v1:" + encoded, signature)) {
      return new Response("Unauthorized", { status: 401 });
    }
    let ticket: Ticket;
    try { ticket = JSON.parse(new TextDecoder().decode(base64UrlDecode(encoded))) as Ticket; }
    catch { return new Response("Unauthorized", { status: 401 }); }
    const now = Math.floor(Date.now() / 1000);
    if (ticket.aud !== "pcg-chat-room" || !ticket.nonce ||
        !ticket.conversation_id || !ticket.branch_id || !ticket.profile_id ||
        typeof ticket.session_id !== "string" || ticket.session_id.length < 8 || ticket.session_id.length > 128 ||
        !Number.isInteger(ticket.exp) || ticket.exp <= now || ticket.exp > now + 65 ||
        !await this.currentMember(ticket)) {
      return new Response("Unauthorized", { status: 401 });
    }
    const consumed = await this.state.storage.transaction(async (txn) => {
      const key = "ticket:" + ticket.nonce;
      const existingExpiry = await txn.get<number>(key);
      if (existingExpiry && existingExpiry > Date.now()) return false;
      await txn.put(key, Date.now() + 120_000);
      return true;
    });
    if (!consumed) return new Response("Unauthorized", { status: 401 });
    if (!(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now() + 120_000);
    const openSockets = this.state.getWebSockets();
    const sameStaffConnections = openSockets.filter((socket) => {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      return attachment?.profileId === ticket.profile_id && attachment.branchId === ticket.branch_id;
    }).length;
    if (openSockets.length >= 100 || sameStaffConnections >= 5) {
      return new Response("Connection limit reached", { status: 429 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      conversationId: ticket.conversation_id,
      branchId: ticket.branch_id,
      profileId: ticket.profile_id,
      sessionId: ticket.session_id,
    } as SocketAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async broadcast(request: Request): Promise<Response> {
    if (!this.env.CHAT_TICKET_SECRET) return new Response("Unavailable", { status: 503 });
    const body = await request.text();
    if (body.length > 12000 || !await verifyHmac(
      this.env.CHAT_TICKET_SECRET, "broadcast:v1:" + body, request.headers.get("x-chat-internal-signature") ?? "",
    )) return new Response("Unauthorized", { status: 401 });
    let event: { type?: string; conversation_id?: string; message?: Record<string, unknown> };
    try { event = JSON.parse(body) as typeof event; } catch { return new Response("Bad request", { status: 400 }); }
    const branchId = typeof event.message?.branch_id === "string" ? event.message.branch_id : "";
    if (event.type !== "message" || !event.conversation_id || !event.message || !branchId ||
        event.message.conversation_id !== event.conversation_id) return new Response("Bad request", { status: 400 });
    const now = new Date().toISOString();
    const active = await this.env.DB.prepare(`
      SELECT cm.staff_profile_id, cm.branch_id, auth_session.id AS session_id
      FROM chat_member cm JOIN staff_profile sp ON sp.id=cm.staff_profile_id
      JOIN chat_conversation cc ON cc.id=cm.conversation_id AND cc.branch_id=cm.branch_id
      JOIN session auth_session ON auth_session.userId=sp.auth_user_id AND auth_session.expiresAt>?
      WHERE cm.conversation_id=? AND cm.branch_id=? AND cm.left_at IS NULL AND cc.status='active'
        AND sp.account_status='active'
        AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r
          ON r.id=sra.role_id AND r.is_active=1
          JOIN role_capability rc ON rc.role_id=r.id
          JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1
          JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
          WHERE sra.staff_profile_id=sp.id AND sra.branch_id=cm.branch_id
            AND sra.revoked_at IS NULL AND sra.starts_at<=?
            AND (sra.ends_at IS NULL OR sra.ends_at>?))
        AND (cc.team_id IS NULL OR EXISTS (SELECT 1 FROM staff_team_membership tm
          JOIN team t ON t.id=tm.team_id AND t.branch_id=tm.branch_id AND t.is_active=1
          WHERE tm.staff_profile_id=sp.id AND tm.team_id=cc.team_id
            AND tm.branch_id=cc.branch_id AND tm.revoked_at IS NULL
            AND tm.starts_at<=? AND (tm.ends_at IS NULL OR tm.ends_at>?)))
    `).bind(Date.now(),event.conversation_id,branchId,now,now,now,now)
      .all<{staff_profile_id:string;branch_id:string;session_id:string}>();
    const allowed = new Set((active.results ?? [])
      .map((row) => row.staff_profile_id + ":" + row.branch_id + ":" + row.session_id));
    const payload = JSON.stringify({ type: "message", data: event.message });
    const delivered: Array<{ profileId: string; branchId: string }> = [];
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (!attachment || !allowed.has(attachment.profileId + ":" + attachment.branchId + ":" + attachment.sessionId) ||
          attachment.conversationId !== event.conversation_id) {
        try { socket.close(1008, "Membership revoked"); } catch { /* already closed */ }
        continue;
      }
      try {
        socket.send(payload);
        delivered.push({ profileId: attachment.profileId, branchId: attachment.branchId });
      } catch { try { socket.close(1011, "Delivery failed"); } catch { /* closed */ } }
    }
    if (delivered.length && typeof event.message.id === "string") {
      const deliveredAt = new Date().toISOString();
      await this.env.DB.batch(delivered.map((recipient) => this.env.DB.prepare(`
        UPDATE chat_message_receipt SET delivered_at = COALESCE(delivered_at, ?)
        WHERE message_id = ? AND conversation_id = ? AND branch_id = ?
          AND chat_member_id = (SELECT id FROM chat_member WHERE conversation_id = ?
            AND branch_id = ? AND staff_profile_id = ? AND left_at IS NULL LIMIT 1)
      `).bind(deliveredAt, event.message?.id, event.conversation_id, recipient.branchId,
        event.conversation_id, recipient.branchId, recipient.profileId)));
    }
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (!attachment || typeof message !== "string" || message.length > 512) {
      socket.close(1008, "Invalid event"); return;
    }
    let event: { type?: string; active?: boolean };
    try { event = JSON.parse(message) as typeof event; } catch { socket.close(1008, "Invalid event"); return; }
    if (event.type !== "typing" || typeof event.active !== "boolean") {
      socket.close(1008, "Unsupported event"); return;
    }
    const now = new Date().toISOString();
    const current = await this.currentMember({
      aud: "pcg-chat-room", conversation_id: attachment.conversationId,
      branch_id: attachment.branchId, profile_id: attachment.profileId,
      session_id: attachment.sessionId,
      exp: Math.floor(Date.now() / 1000) + 1, nonce: "live",
    });
    if (!current) { socket.close(1008, "Membership revoked"); return; }
    const currentTime = Date.now();
    const previousTime = this.typingAt.get(socket) ?? 0;
    if (currentTime - previousTime < 300) return;
    this.typingAt.set(socket, currentTime);
    // A socket can outlive a membership change. Rebuild the authorized recipient
    // set for every typing event; never trust the socket attachment as current access.
    const activeMembers = await this.env.DB.prepare(`
      SELECT cm.staff_profile_id, cm.branch_id, auth_session.id AS session_id
      FROM chat_member cm
      JOIN staff_profile sp ON sp.id = cm.staff_profile_id
      JOIN session auth_session ON auth_session.userId=sp.auth_user_id AND auth_session.expiresAt>?
      JOIN chat_conversation cc ON cc.id = cm.conversation_id AND cc.branch_id = cm.branch_id
      WHERE cm.conversation_id = ? AND cm.branch_id = ? AND cm.left_at IS NULL
        AND cc.status = 'active' AND sp.account_status = 'active'
        AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r
          ON r.id = sra.role_id AND r.is_active = 1
          JOIN role_capability rc ON rc.role_id = r.id
          JOIN capability cap ON cap.id = rc.capability_id
            AND cap.code = 'chat.use' AND cap.is_active = 1
          JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
          WHERE sra.staff_profile_id = sp.id AND sra.branch_id = cc.branch_id
            AND sra.revoked_at IS NULL AND sra.starts_at <= ?
            AND (sra.ends_at IS NULL OR sra.ends_at > ?))
        AND (cc.team_id IS NULL OR EXISTS (SELECT 1 FROM staff_team_membership tm
          JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
          WHERE tm.staff_profile_id = sp.id AND tm.team_id = cc.team_id
            AND tm.branch_id = cc.branch_id AND tm.revoked_at IS NULL
            AND tm.starts_at <= ? AND (tm.ends_at IS NULL OR tm.ends_at > ?)))
    `).bind(Date.now(),attachment.conversationId, attachment.branchId, now, now, now, now)
      .all<{ staff_profile_id: string; branch_id: string; session_id: string }>();
    const allowed = new Set((activeMembers.results ?? [])
      .map((member) => member.staff_profile_id + ":" + member.branch_id + ":" + member.session_id));
    const payload = JSON.stringify({ type: "typing", profile_id: attachment.profileId, active: event.active, at: now });
    for (const peer of this.state.getWebSockets()) {
      if (peer === socket) continue;
      const peerAttachment = peer.deserializeAttachment() as SocketAttachment | null;
      if (!peerAttachment || peerAttachment.conversationId !== attachment.conversationId ||
          peerAttachment.branchId !== attachment.branchId ||
          !allowed.has(peerAttachment.profileId + ":" + peerAttachment.branchId + ":" + peerAttachment.sessionId)) {
        if (peerAttachment?.conversationId === attachment.conversationId) {
          try { peer.close(1008, "Membership revoked"); } catch { /* already closed */ }
        }
        continue;
      }
      try { peer.send(payload); } catch { try { peer.close(1011, "Delivery failed"); } catch { /* closed */ } }
    }
  }

  async alarm(): Promise<void> {
    const entries = await this.state.storage.list<number>({ prefix: "ticket:" });
    const now = Date.now();
    let remaining = false;
    for (const [key, expiresAt] of entries) {
      if (expiresAt <= now) await this.state.storage.delete(key);
      else remaining = true;
    }
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      const valid = attachment ? await this.currentMember({
        aud: "pcg-chat-room",
        conversation_id: attachment.conversationId,
        branch_id: attachment.branchId,
        profile_id: attachment.profileId,
        session_id: attachment.sessionId,
        exp: Math.floor(now / 1000) + 1,
        nonce: "alarm",
      }) : false;
      if (!valid) {
        try { socket.close(1008, "Session or membership revoked"); } catch { /* already closed */ }
      }
    }
    if (remaining || this.state.getWebSockets().length > 0) {
      await this.state.storage.setAlarm(now + 120_000);
    }
  }

  webSocketClose(socket: WebSocket): void {
    try { socket.close(1000, "Closed"); } catch { /* already closed */ }
  }
  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "Socket error"); } catch { /* already closed */ }
  }
}
