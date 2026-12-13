import { type ChatMembershipRecord, type ChatPinnedMessageRecord, type ChatStoredMessage } from "./chat-kv-store.ts";

interface RoomEnvironment {
  DB: {
    prepare(sql: string): {
      bind(...values: unknown[]): { first<T = Record<string, unknown>>(): Promise<T | null> };
    };
  };
  CHAT_COORDINATORS: {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
  };
  CHAT_TICKET_SECRET?: string;
}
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
function decode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
async function verifyHmac(secret: string, value: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const bytes = decode(signature);
    const buffer = new ArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    return crypto.subtle.verify("HMAC", key, buffer, new TextEncoder().encode(value));
  } catch { return false; }
}
export class ChatRoom {
  private readonly typingAt = new WeakMap<WebSocket, number>();
  private readonly state: DurableObjectState;
  private readonly env: RoomEnvironment;
  constructor(state: DurableObjectState, env: RoomEnvironment) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if ((url.pathname === "/join" || url.pathname === "/api/v1/chat/socket") && request.method === "GET") return this.join(request);
    if (url.pathname === "/internal/broadcast" && request.method === "POST") return this.broadcast(request);
    if (url.pathname === "/internal/revoke" && request.method === "POST") return this.revoke(request);
    return new Response("Not found", { status: 404 });
  }

  private async coordinator(branchId: string, command: Record<string, unknown>): Promise<unknown> {
    if (!this.env.CHAT_TICKET_SECRET) throw new Error("CHAT_COORDINATOR_UNAVAILABLE");
    const body = JSON.stringify({ ...command, branch_id: branchId });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(this.env.CHAT_TICKET_SECRET),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("coordinator:v1:" + body));
    let binary = "";
    for (const byte of new Uint8Array(signed)) binary += String.fromCharCode(byte);
    const token = btoa(binary).split("+").join("-").split("/").join("_").replace(/=+$/g, "");
    const id = this.env.CHAT_COORDINATORS.idFromName("chat-branch:" + branchId);
    const response = await this.env.CHAT_COORDINATORS.get(id).fetch(new Request("https://chat-coordinator.internal/internal/command", {
      method: "POST", headers: { "content-type": "application/json", "x-chat-coordinator-signature": token },
      body,
    }));
    const result = await response.json() as { ok?: boolean; data?: unknown };
    if (!response.ok || result.ok !== true) throw new Error("CHAT_COORDINATOR_FAILED");
    return result.data;
  }

  private async currentMember(ticket: Ticket): Promise<boolean> {
    const conversation = await this.coordinator(ticket.branch_id, {
      action: "get_conversation", conversation_id: ticket.conversation_id,
    }) as { status?: string; team_id?: string | null } | null;
    if (!conversation || conversation.status !== "active") return false;
    const member = await this.coordinator(ticket.branch_id, {
      action: "get_member", conversation_id: ticket.conversation_id, profile_id: ticket.profile_id,
    }) as { left_at: string | null; branch_id: string; profile_id: string; conversation_id: string } | null;
    if (!member || member.left_at !== null || member.branch_id !== ticket.branch_id ||
        member.profile_id !== ticket.profile_id || member.conversation_id !== ticket.conversation_id) return false;
    const now = new Date().toISOString();
    const row = await this.env.DB.prepare(`
      SELECT 1 AS ok FROM staff_profile sp
      JOIN session auth_session ON auth_session.id=? AND auth_session.userId=sp.auth_user_id
        AND auth_session.expiresAt>?
      WHERE sp.id=? AND sp.account_status='active'
        AND EXISTS (SELECT 1 FROM staff_role_assignment sra JOIN role r
          ON r.id=sra.role_id AND r.is_active=1
          JOIN role_capability rc ON rc.role_id=r.id
          JOIN capability cap ON cap.id=rc.capability_id AND cap.code='chat.use' AND cap.is_active=1
          JOIN branch b ON b.id=sra.branch_id AND b.is_active=1
          WHERE sra.staff_profile_id=sp.id AND sra.branch_id=?
            AND sra.revoked_at IS NULL AND sra.starts_at<=?
            AND (sra.ends_at IS NULL OR sra.ends_at>?))
    `).bind(ticket.session_id, Date.now(), ticket.profile_id, ticket.branch_id, now, now)
      .first<{ ok: number }>();
    if (!row) return false;
    if (conversation.team_id) {
      const team = await this.env.DB.prepare(`
        SELECT 1 AS ok FROM staff_team_membership tm JOIN team t
          ON t.id=tm.team_id AND t.branch_id=tm.branch_id AND t.is_active=1
        WHERE tm.staff_profile_id=? AND tm.team_id=? AND tm.branch_id=?
          AND tm.revoked_at IS NULL AND tm.starts_at<=?
          AND (tm.ends_at IS NULL OR tm.ends_at>?) LIMIT 1
      `).bind(ticket.profile_id, conversation.team_id, ticket.branch_id, now, now).first<{ ok: number }>();
      if (!team) return false;
    }
    return true;
  }

  private canMemberReadMessage(
    member: ChatMembershipRecord,
    message: Pick<ChatStoredMessage, "sequence" | "created_at">,
  ): boolean {
    return Number.isInteger(member.joined_sequence) && (member.joined_sequence ?? 0) > 0
      ? message.sequence >= (member.joined_sequence ?? 0)
      : message.created_at >= member.joined_at;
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
    try { ticket = JSON.parse(new TextDecoder().decode(decode(encoded))) as Ticket; }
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
    const sockets = this.state.getWebSockets();
    const sameStaff = sockets.filter((socket) => {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      return attachment?.profileId === ticket.profile_id && attachment.branchId === ticket.branch_id;
    }).length;
    if (sockets.length >= 100 || sameStaff >= 5) return new Response("Connection limit reached", { status: 429 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      conversationId: ticket.conversation_id, branchId: ticket.branch_id,
      profileId: ticket.profile_id, sessionId: ticket.session_id,
    } as SocketAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async revoke(request: Request): Promise<Response> {
    if (!this.env.CHAT_TICKET_SECRET) return new Response("Unavailable", { status: 503 });
    const body = await request.text();
    if (body.length > 4000 || !await verifyHmac(
      this.env.CHAT_TICKET_SECRET, "revoke:v1:" + body,
      request.headers.get("x-chat-revoke-signature") ?? "",
    )) return new Response("Unauthorized", { status: 401 });
    let event: { conversation_id?: string; branch_id?: string; profile_id?: string };
    try { event = JSON.parse(body) as typeof event; } catch { return new Response("Bad request", { status: 400 }); }
    if (!event.conversation_id || !event.branch_id || !event.profile_id) return new Response("Bad request", { status: 400 });
    let closed = 0;
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (attachment?.conversationId === event.conversation_id &&
          attachment.branchId === event.branch_id && attachment.profileId === event.profile_id) {
        try { socket.close(1008, "Membership revoked"); closed += 1; } catch { /* already closed */ }
      }
    }
    return new Response(JSON.stringify({ ok: true, closed }), { headers: { "content-type": "application/json" } });
  }

  private async broadcast(request: Request): Promise<Response> {
    if (!this.env.CHAT_TICKET_SECRET) return new Response("Unavailable", { status: 503 });
    const body = await request.text();
    if (body.length > 12000 || !await verifyHmac(
      this.env.CHAT_TICKET_SECRET, "broadcast:v1:" + body,
      request.headers.get("x-chat-internal-signature") ?? "",
    )) return new Response("Unauthorized", { status: 401 });
    let event: { type?: string; conversation_id?: string; branch_id?: string; message?: ChatStoredMessage; data?: unknown };
    try { event = JSON.parse(body) as typeof event; } catch { return new Response("Bad request", { status: 400 }); }
    const supported = new Set(["message", "reactions", "pins", "message_update"]);
    const branchId = event.message?.branch_id ?? event.branch_id;
    if (!event.type || !supported.has(event.type) || !event.conversation_id ||
        typeof branchId !== "string" || branchId.length < 8) return new Response("Bad request", { status: 400 });
    let canonical: ChatStoredMessage | null = null;
    if (event.type === "message") {
      if (!event.message || event.message.conversation_id !== event.conversation_id ||
          !event.message.client_request_id) return new Response("Bad request", { status: 400 });
      canonical = await this.coordinator(branchId, {
        action: "get_message", conversation_id: event.conversation_id, message_id: event.message.id,
      }) as ChatStoredMessage | null;
      if (!canonical || canonical.id !== event.message.id) return new Response("Not committed", { status: 409 });
    } else if (event.data === undefined) {
      return new Response("Bad request", { status: 400 });
    }
    const members = await this.coordinator(branchId, {
      action: "list_members", conversation_id: event.conversation_id,
    }) as ChatMembershipRecord[];
    const activeMembers = new Map(members
      .filter((member) => member.left_at === null)
      .map((member) => [member.profile_id, member]));

    // Resolve event targets once, then filter each payload against the
    // receiving staff member's own history boundary.
    let updatedMessage: ChatStoredMessage | null = null;
    let reactionMessage: ChatStoredMessage | null = null;
    const pinMessages = new Map<string, ChatStoredMessage | null>();
    if (event.type === "message_update" && event.data && typeof event.data === "object") {
      const candidate = event.data as ChatStoredMessage;
      if (typeof candidate.id === "string") {
        updatedMessage = await this.coordinator(branchId, {
          action: "get_message", conversation_id: event.conversation_id, message_id: candidate.id,
        }) as ChatStoredMessage | null;
      }
    } else if (event.type === "reactions" && event.data && typeof event.data === "object") {
      const candidate = event.data as { message_id?: string };
      if (typeof candidate.message_id === "string") {
        reactionMessage = await this.coordinator(branchId, {
          action: "get_message", conversation_id: event.conversation_id, message_id: candidate.message_id,
        }) as ChatStoredMessage | null;
      }
    } else if (event.type === "pins" && Array.isArray(event.data)) {
      const pins = event.data as ChatPinnedMessageRecord[];
      await Promise.all(pins.map(async (pin) => {
        if (typeof pin.message_id !== "string" || pinMessages.has(pin.message_id)) return;
        const message = await this.coordinator(branchId, {
          action: "get_message", conversation_id: event.conversation_id, message_id: pin.message_id,
        }) as ChatStoredMessage | null;
        pinMessages.set(pin.message_id, message);
      }));
    }

    const delivered: SocketAttachment[] = [];
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      const member = attachment ? activeMembers.get(attachment.profileId) : undefined;
      if (!attachment || attachment.conversationId !== event.conversation_id ||
          attachment.branchId !== branchId || !member ||
          !await this.currentMember({
            aud: "pcg-chat-room", conversation_id: attachment.conversationId,
            branch_id: attachment.branchId, profile_id: attachment.profileId,
            session_id: attachment.sessionId, exp: Math.floor(Date.now() / 1000) + 1, nonce: "broadcast",
          })) {
        try { socket.close(1008, "Membership revoked"); } catch { /* closed */ }
        continue;
      }

      let recipientData: unknown = event.type === "message" ? canonical : event.data;
      if (event.type === "message" && canonical && !this.canMemberReadMessage(member, canonical)) continue;
      if (event.type === "message_update") {
        if (!updatedMessage || !this.canMemberReadMessage(member, updatedMessage)) continue;
        recipientData = updatedMessage;
      } else if (event.type === "reactions") {
        if (!reactionMessage || !this.canMemberReadMessage(member, reactionMessage)) continue;
      } else if (event.type === "pins") {
        const pins = (Array.isArray(event.data) ? event.data : []) as ChatPinnedMessageRecord[];
        recipientData = pins.filter((pin) => {
          const message = pinMessages.get(pin.message_id);
          return Boolean(message && this.canMemberReadMessage(member, message));
        });
      }

      const payload = JSON.stringify({ type: event.type, data: recipientData });
      try { socket.send(payload); delivered.push(attachment); }
      catch { try { socket.close(1011, "Delivery failed"); } catch { /* closed */ } }
    }
    if (canonical) {
      const deliveredAt = new Date().toISOString();
      await Promise.all(delivered.map((recipient) => this.coordinator(recipient.branchId, {
        action: "put_receipt",
        receipt: {
          conversation_id: event.conversation_id!, branch_id: recipient.branchId,
          message_id: canonical!.id, profile_id: recipient.profileId, delivered_at: deliveredAt, read_at: null,
        },
      })));
    }
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (!attachment || typeof message !== "string" || message.length > 512) { socket.close(1008, "Invalid event"); return; }
    let event: { type?: string; active?: boolean };
    try { event = JSON.parse(message) as typeof event; } catch { socket.close(1008, "Invalid event"); return; }
    if (event.type !== "typing" || typeof event.active !== "boolean") { socket.close(1008, "Unsupported event"); return; }
    const ticket: Ticket = {
      aud: "pcg-chat-room", conversation_id: attachment.conversationId, branch_id: attachment.branchId,
      profile_id: attachment.profileId, session_id: attachment.sessionId,
      exp: Math.floor(Date.now() / 1000) + 1, nonce: "typing",
    };
    if (!await this.currentMember(ticket)) { socket.close(1008, "Membership revoked"); return; }
    const currentTime = Date.now();
    if (currentTime - (this.typingAt.get(socket) ?? 0) < 300) return;
    this.typingAt.set(socket, currentTime);
    const members = await this.coordinator(attachment.branchId, {
      action: "list_members", conversation_id: attachment.conversationId,
    }) as ChatMembershipRecord[];
    const payload = JSON.stringify({ type: "typing", profile_id: attachment.profileId, active: event.active, at: new Date().toISOString() });
    for (const peer of this.state.getWebSockets()) {
      if (peer === socket) continue;
      const peerAttachment = peer.deserializeAttachment() as SocketAttachment | null;
      if (!peerAttachment || peerAttachment.conversationId !== attachment.conversationId ||
          peerAttachment.branchId !== attachment.branchId ||
          !members.some((member: ChatMembershipRecord) => member.profile_id === peerAttachment.profileId && member.left_at === null) ||
          !await this.currentMember({
            aud: "pcg-chat-room", conversation_id: peerAttachment.conversationId,
            branch_id: peerAttachment.branchId, profile_id: peerAttachment.profileId,
            session_id: peerAttachment.sessionId, exp: Math.floor(Date.now() / 1000) + 1, nonce: "typing-peer",
          })) {
        if (peerAttachment?.conversationId === attachment.conversationId) {
          try { peer.close(1008, "Membership revoked"); } catch { /* already closed */ }
        }
        continue;
      }
      try { peer.send(payload); } catch { try { peer.close(1011, "Delivery failed"); } catch { /* already closed */ } }
    }
  }

  async alarm(): Promise<void> {
    const entries = await this.state.storage.list<number>({ prefix: "ticket:" });
    const timestamp = Date.now();
    let remaining = false;
    for (const [key, expiresAt] of entries) {
      if (expiresAt <= timestamp) await this.state.storage.delete(key);
      else remaining = true;
    }
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      const valid = attachment ? await this.currentMember({
        aud: "pcg-chat-room", conversation_id: attachment.conversationId,
        branch_id: attachment.branchId, profile_id: attachment.profileId,
        session_id: attachment.sessionId, exp: Math.floor(timestamp / 1000) + 1, nonce: "alarm",
      }) : false;
      if (!valid) { try { socket.close(1008, "Session or membership revoked"); } catch { /* already closed */ } }
    }
    if (remaining || this.state.getWebSockets().length > 0) await this.state.storage.setAlarm(timestamp + 120_000);
  }
  webSocketClose(socket: WebSocket): void { try { socket.close(1000, "Closed"); } catch { /* already closed */ } }
  webSocketError(socket: WebSocket): void { try { socket.close(1011, "Socket error"); } catch { /* already closed */ } }
}
