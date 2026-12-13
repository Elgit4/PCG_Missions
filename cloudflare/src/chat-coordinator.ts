import { ChatKvStore, type ChatDataKV, type ChatConversationRecord, type ChatMembershipRecord, type ChatStoredMessage, type ChatReadReceipt, type ChatAuditRecord, type ChatReactionRecord, type ChatPinnedMessageRecord, type ChatSavedMessageRecord } from "./chat-kv-store.ts";

interface CoordinatorEnvironment {
  CHAT_DATA: ChatDataKV;
  CHAT_TICKET_SECRET?: string;
}
interface Command {
  action: string;
  branch_id: string;
  conversation?: ChatConversationRecord;
  member?: ChatMembershipRecord;
  message?: Omit<ChatStoredMessage, "sequence" | "id" | "created_at" | "edited_at" | "deleted_at">;
  receipt?: ChatReadReceipt;
  audit?: ChatAuditRecord;
  conversation_id?: string;
  profile_id?: string;
  sender_profile_id?: string;
  client_request_id?: string;
  body?: string;
  reply_to_message_id?: string | null;
  limit?: number;
  before?: string | null;
  cursor_id?: string | null;
  message_id?: string;
  emoji?: string;
  pinned?: boolean;
  saved?: boolean;
  joined_at?: string;
  joined_sequence?: number;
  history_policy?: "from_joined_at" | "all_history";
  bucket?: string;
  window_seconds?: number;
}
const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  } });
async function verify(secret: string, body: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const normalized = signature.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const buffer = new ArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    return crypto.subtle.verify("HMAC", key, buffer, encoder.encode("coordinator:v1:" + body));
  } catch { return false; }
}
function validId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}
function validCommand(value: unknown): value is Command {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  return typeof command.action === "string" && validId(command.branch_id);
}

/**
 * One branch-scoped coordinator serializes chat mutations before they reach KV.
 * KV contains canonical chat records. Durable Object storage keeps read-through
 * indexes for messages and memberships so ordered writes remain visible during
 * KV eventual-consistency windows.
 */
export class ChatCoordinator {
  private readonly state: DurableObjectState;
  private readonly env: CoordinatorEnvironment;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(state: DurableObjectState, env: CoordinatorEnvironment) {
    this.state = state;
    this.env = env;
  }

  private async messageIndex(
    store: ChatKvStore, branchId: string, conversationId: string,
  ): Promise<Array<{ key: string; id: string; sequence: number; created_at: string }>> {
    const indexKey = "message-index:" + conversationId;
    let index = await this.state.storage.get<Array<{
      key: string; id: string; sequence: number; created_at: string;
    }>>(indexKey);
    if (!index) {
      const initial = await store.listAllMessages(branchId, conversationId);
      index = await Promise.all(initial.map(async (message) => ({
        key: await store.messageKey(branchId, conversationId, message.sender_profile_id, message.client_request_id),
        id: message.id,
        sequence: message.sequence,
        created_at: message.created_at,
      })));
      index.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
      await this.state.storage.put(indexKey, index);
    }
    return index;
  }

  /**
   * Membership writes are serialized here, not in KV. Keep a Durable Object
   * snapshot so an immediately following message/fan-out cannot miss a newly
   * added member while a KV list is still converging.
   */
  private async memberSnapshot(
    store: ChatKvStore, branchId: string, conversationId: string,
  ): Promise<ChatMembershipRecord[]> {
    const key = "member-index:" + conversationId;
    let members = await this.state.storage.get<ChatMembershipRecord[]>(key);
    if (members === undefined) {
      members = await store.listMembers(branchId, conversationId);
      await this.state.storage.put(key, members);
    }
    return members;
  }

  private async getMember(
    store: ChatKvStore, branchId: string, conversationId: string, profileId: string,
  ): Promise<ChatMembershipRecord | null> {
    return (await this.memberSnapshot(store, branchId, conversationId))
      .find((member) => member.profile_id === profileId) ?? null;
  }

  private async rememberMember(
    store: ChatKvStore,
    member: ChatMembershipRecord,
    currentMembers: ChatMembershipRecord[],
  ): Promise<void> {
    const next = [
      ...currentMembers.filter((item) => item.profile_id !== member.profile_id),
      member,
    ];
    await this.state.storage.put("member-index:" + member.conversation_id, next);

    // The staff conversation list is also read-after-write sensitive. Keep a
    // per-staff conversation index in the same ordered coordinator so a newly
    // added member can see the group immediately, even before KV list() converges.
    const indexKey = "member-conversations:" + member.profile_id;
    let conversationIds = await this.state.storage.get<string[]>(indexKey);
    if (conversationIds === undefined) {
      const memberships = await store.listMembers(member.branch_id);
      conversationIds = [...new Set(memberships
        .filter((item) => item.profile_id === member.profile_id && item.left_at === null)
        .map((item) => item.conversation_id))];
    }
    const indexed = new Set(conversationIds);
    if (member.left_at === null) indexed.add(member.conversation_id);
    else indexed.delete(member.conversation_id);
    await this.state.storage.put(indexKey, [...indexed]);
  }

  private async listConversationsForMember(
    store: ChatKvStore, branchId: string, profileId: string,
  ): Promise<Array<{ conversation: ChatConversationRecord; member: ChatMembershipRecord }>> {
    const indexKey = "member-conversations:" + profileId;
    let conversationIds = await this.state.storage.get<string[]>(indexKey);
    if (conversationIds === undefined) {
      const memberships = await store.listMembers(branchId);
      conversationIds = [...new Set(memberships
        .filter((member) => member.profile_id === profileId && member.left_at === null)
        .map((member) => member.conversation_id))];
      await this.state.storage.put(indexKey, conversationIds);
    }
    const rows = await Promise.all(conversationIds.map(async (conversationId) => {
      const member = await this.getMember(store, branchId, conversationId, profileId);
      if (!member || member.left_at !== null) return null;
      const conversation = await store.getConversation(branchId, conversationId);
      return conversation && conversation.status === "active"
        ? { conversation, member } : null;
    }));
    return rows.filter((item): item is { conversation: ChatConversationRecord; member: ChatMembershipRecord } =>
      item !== null).sort((a, b) =>
      (b.conversation.last_message_at ?? b.conversation.created_at)
        .localeCompare(a.conversation.last_message_at ?? a.conversation.created_at));
  }

  private canMemberReadMessage(
    member: ChatMembershipRecord,
    message: Pick<ChatStoredMessage, "sequence" | "created_at">,
  ): boolean {
    return Number.isInteger(member.joined_sequence) && (member.joined_sequence ?? 0) > 0
      ? message.sequence >= (member.joined_sequence ?? 0)
      : message.created_at >= member.joined_at;
  }

  private async visibleMessageIndex(
    store: ChatKvStore, branchId: string, conversationId: string, member: ChatMembershipRecord,
  ): Promise<Array<{ key: string; id: string; sequence: number; created_at: string }>> {
    const index = await this.messageIndex(store, branchId, conversationId);
    return index.filter((item) => this.canMemberReadMessage(member, item));
  }

  private async visibleMessage(
    store: ChatKvStore, branchId: string, conversationId: string,
    member: ChatMembershipRecord, messageId: string,
  ): Promise<ChatStoredMessage | null> {
    const index = await this.messageIndex(store, branchId, conversationId);
    const entry = index.find((item) => item.id === messageId);
    if (!entry || !this.canMemberReadMessage(member, entry)) return null;
    return await this.state.storage.get<ChatStoredMessage>(
      "message-record:" + conversationId + ":" + messageId,
    ) ?? await store.getMessageByKey(entry.key);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/internal/command") {
      return json(404, { error: "NOT_FOUND" });
    }
    if (!this.env.CHAT_TICKET_SECRET) return json(503, { error: "CHAT_COORDINATOR_UNAVAILABLE" });
    const body = await request.text();
    if (body.length > 12_000 || !await verify(
      this.env.CHAT_TICKET_SECRET, body, request.headers.get("x-chat-coordinator-signature") ?? "",
    )) return json(401, { error: "UNAUTHORIZED" });
    let command: unknown;
    try { command = JSON.parse(body); } catch { return json(400, { error: "INVALID_JSON" }); }
    if (!validCommand(command)) return json(400, { error: "INVALID_COMMAND" });

    // A single ordered queue prevents concurrent requests from allocating the
    // same sequence or racing the same sender idempotency key in this branch.
    const operation = this.queue.then(() => this.execute(command as Command));
    this.queue = operation.then(() => undefined, () => undefined);
    try { return json(200, { ok: true, data: await operation }); }
    catch (error) {
      if (error instanceof Error && error.message === "CHAT_RATE_LIMITED") return json(429, { error: "CHAT_RATE_LIMITED" });
      return json(409, { error: "CHAT_PERSISTENCE_FAILED" });
    }
  }

  private async incrementUnreadForMessage(
    store: ChatKvStore, branchId: string, conversationId: string, message: ChatStoredMessage,
  ): Promise<void> {
    const members = await this.memberSnapshot(store, branchId, conversationId);
    await this.state.storage.transaction(async (txn) => {
      for (const member of members) {
        if (member.left_at !== null || member.profile_id === message.sender_profile_id ||
            !this.canMemberReadMessage(member, message)) continue;
        const marker = "unread-applied:" + conversationId + ":" + message.id + ":" + member.profile_id;
        if (await txn.get<boolean>(marker)) continue;
        const key = "unread:" + conversationId + ":" + member.profile_id;
        const current = await txn.get<number>(key) ?? 0;
        await txn.put(key, current + 1);
        await txn.put(marker, true);
      }
    });
  }

  private async consumeRate(branchId: string, profileId: string, bucket: string, limit: number, windowSeconds: number): Promise<void> {
    if (!/^[a-z_]{3,32}$/.test(bucket) || !Number.isInteger(limit) || limit < 1 ||
        !Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86400) {
      throw new Error("Invalid rate policy");
    }
    const key = "rate:" + branchId + ":" + profileId + ":" + bucket;
    const timestamp = Date.now();
    const current = await this.state.storage.get<{ started_at: number; count: number }>(key);
    if (current && timestamp - current.started_at < windowSeconds * 1000 && current.count >= limit) {
      throw new Error("CHAT_RATE_LIMITED");
    }
    const next = current && timestamp - current.started_at < windowSeconds * 1000
      ? { started_at: current.started_at, count: current.count + 1 }
      : { started_at: timestamp, count: 1 };
    await this.state.storage.put(key, next);
  }

  private async rememberMessage(message: ChatStoredMessage, key: string): Promise<void> {
    // KV is eventually consistent. Keep the just-committed record in the
    // coordinator's durable storage so immediate history reads and retries
    // never depend on KV read-after-write visibility.
    await this.state.storage.put("message-record:" + message.conversation_id + ":" + message.id, message);
    await this.state.storage.put(
      "message-request:" + message.conversation_id + ":" + message.sender_profile_id + ":" + message.client_request_id,
      message,
    );
    const indexKey = "message-index:" + message.conversation_id;
    const index = await this.state.storage.get<Array<{ key: string; id: string; sequence: number; created_at: string }>>(indexKey) ?? [];
    if (!index.some((item) => item.id === message.id)) {
      index.push({ key, id: message.id, sequence: message.sequence, created_at: message.created_at });
      index.sort((a, b) => a.sequence - b.sequence);
      await this.state.storage.put(indexKey, index);
    }
  }

  private async reactionSnapshot(store: ChatKvStore, branchId: string, conversationId: string): Promise<ChatReactionRecord[]> {
    const key = "reaction-index:" + conversationId;
    const cached = await this.state.storage.get<ChatReactionRecord[]>(key);
    if (cached !== undefined) return cached;
    const records = await store.listReactions(branchId, conversationId);
    await this.state.storage.put(key, records);
    return records;
  }

  private async pinSnapshot(store: ChatKvStore, branchId: string, conversationId: string): Promise<ChatPinnedMessageRecord[]> {
    const key = "pin-index:" + conversationId;
    const cached = await this.state.storage.get<ChatPinnedMessageRecord[]>(key);
    if (cached !== undefined) return cached;
    const records = await store.listPins(branchId, conversationId);
    await this.state.storage.put(key, records);
    return records;
  }

  private async savedSnapshot(store: ChatKvStore, branchId: string, conversationId: string, profileId: string): Promise<ChatSavedMessageRecord[]> {
    const key = "saved-index:" + conversationId + ":" + profileId;
    const cached = await this.state.storage.get<ChatSavedMessageRecord[]>(key);
    if (cached !== undefined) return cached;
    const records = await store.listSaved(branchId, conversationId, profileId);
    await this.state.storage.put(key, records);
    return records;
  }

  private async execute(command: Command): Promise<unknown> {
    const store = new ChatKvStore(this.env.CHAT_DATA);
    const branchId = command.branch_id;
    if (command.action === "consume_rate" && validId(command.profile_id) &&
        typeof command.bucket === "string" && typeof command.limit === "number" &&
        typeof command.window_seconds === "number") {
      await this.consumeRate(branchId, command.profile_id, command.bucket, command.limit, command.window_seconds);
      return { allowed: true };
    }
    if (command.action === "put_conversation" && command.conversation) {
      if (command.conversation.branch_id !== branchId) throw new Error("Branch mismatch");
      const existing = await store.getConversation(branchId, command.conversation.id);
      if (existing) return existing;
      await store.putConversation(command.conversation);
      await this.state.storage.put("sequence:" + command.conversation.id, command.conversation.last_sequence);
      return command.conversation;
    }
    if (command.action === "get_conversation" && validId(command.conversation_id)) {
      return store.getConversation(branchId, command.conversation_id);
    }
    if (command.action === "list_conversations" && validId(command.profile_id)) {
      return this.listConversationsForMember(store, branchId, command.profile_id);
    }
    if (command.action === "list_members" && validId(command.conversation_id)) {
      return this.memberSnapshot(store, branchId, command.conversation_id);
    }
    if (command.action === "put_member" && command.member) {
      if (command.member.branch_id !== branchId) throw new Error("Branch mismatch");
      const conversation = await store.getConversation(branchId, command.member.conversation_id);
      if (!conversation || conversation.status !== "active") throw new Error("Conversation unavailable");
      const members = await this.memberSnapshot(store, branchId, command.member.conversation_id);
      const previous = members.find((item) => item.profile_id === command.member!.profile_id) ?? null;
      const isNewMembership = command.member.left_at === null && (!previous || previous.left_at !== null);
      let memberToStore = command.member;
      if (isNewMembership) {
        const sequence = Math.max(
          await this.state.storage.get<number>("sequence:" + command.member.conversation_id) ?? 0,
          conversation.last_sequence,
        );
        memberToStore = { ...command.member, joined_sequence: sequence + 1 };
      } else if (previous && previous.left_at === null && command.member.left_at === null) {
        // Repeated "add member" calls must not silently reset an existing
        // member's history floor or make older messages disappear.
        memberToStore = {
          ...command.member,
          joined_at: previous.joined_at,
          joined_sequence: previous.joined_sequence,
        };
      }
      await store.putMember(memberToStore);
      await this.rememberMember(store, memberToStore, members);
      const unreadKey = "unread:" + command.member.conversation_id + ":" + command.member.profile_id;
      if (memberToStore.left_at !== null) {
        await this.state.storage.delete(unreadKey);
      } else if (isNewMembership) {
        await this.state.storage.put(unreadKey, 0);
      }
      return memberToStore;
    }
    if (command.action === "get_member" && validId(command.conversation_id) && validId(command.profile_id)) {
      return this.getMember(store, branchId, command.conversation_id, command.profile_id);
    }
    if (command.action === "append_message" && command.message) {
      const input = command.message;
      if (input.branch_id !== branchId || !validId(input.conversation_id) ||
          !validId(input.sender_profile_id) || !/^[A-Za-z0-9._:-]{16,128}$/.test(input.client_request_id) ||
          typeof input.body !== "string" || input.body.trim().length < 1 || Array.from(input.body).length > 4000) {
        throw new Error("Invalid message");
      }
      const conversation = await store.getConversation(branchId, input.conversation_id);
      if (!conversation || conversation.status !== "active") throw new Error("Conversation unavailable");
      const member = await this.getMember(store, branchId, input.conversation_id, input.sender_profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const cachedRequest = await this.state.storage.get<ChatStoredMessage>(
        "message-request:" + input.conversation_id + ":" + input.sender_profile_id + ":" + input.client_request_id,
      );
      const existing = cachedRequest ?? await store.getMessage(branchId, input.conversation_id, input.sender_profile_id, input.client_request_id);
      if (existing) {
        // A replay key from an earlier membership must not bypass the current
        // member's history boundary after they leave and later rejoin.
        if (!this.canMemberReadMessage(member, existing)) {
          throw new Error("CHAT_MESSAGE_HISTORY_FORBIDDEN");
        }
        const existingKey = await store.messageKey(branchId, input.conversation_id, input.sender_profile_id, input.client_request_id);
        await this.rememberMessage(existing, existingKey);
        const currentSequence = await this.state.storage.get<number>("sequence:" + input.conversation_id) ?? conversation.last_sequence;
        if (existing.sequence > currentSequence) await this.state.storage.put("sequence:" + input.conversation_id, existing.sequence);
        if (existing.sequence > conversation.last_sequence) await store.putConversation({
          ...conversation, last_sequence: existing.sequence, last_message_at: existing.created_at, updated_at: existing.created_at,
        });
        await this.incrementUnreadForMessage(store, branchId, input.conversation_id, existing);
        return { message: existing, replayed: true };
      }
      if (input.reply_to_message_id) {
        const replyTarget = await this.visibleMessage(
          store, branchId, input.conversation_id, member, input.reply_to_message_id,
        );
        if (!replyTarget || replyTarget.deleted_at) throw new Error("Reply target unavailable");
      }
      await this.consumeRate(branchId, input.sender_profile_id, "message_send", 40, 60);
      const now = new Date().toISOString();
      const currentSequence = await this.state.storage.get<number>("sequence:" + input.conversation_id) ?? conversation.last_sequence;
      const result = await store.putMessage({
        ...input,
        id: crypto.randomUUID(),
        sequence: currentSequence + 1,
        created_at: now,
        edited_at: null,
        deleted_at: null,
      });
      const messageKey = await store.messageKey(branchId, input.conversation_id, input.sender_profile_id, input.client_request_id);
      await this.rememberMessage(result.message, messageKey);
      if (result.replayed) return { message: result.message, replayed: true };
      await this.state.storage.put("sequence:" + input.conversation_id, result.message.sequence);
      await store.putConversation({
        ...conversation,
        last_sequence: result.message.sequence,
        last_message_at: now,
        updated_at: now,
      });
      await this.incrementUnreadForMessage(store, branchId, input.conversation_id, result.message);
      return { message: result.message, replayed: false };
    }
    if (command.action === "get_message" && validId(command.conversation_id) && validId(command.message_id)) {
      const index = await this.messageIndex(store, branchId, command.conversation_id);
      const found = index.find((item) => item.id === command.message_id);
      if (!found) return null;
      return await this.state.storage.get<ChatStoredMessage>(
        "message-record:" + command.conversation_id + ":" + command.message_id,
      ) ?? await store.getMessageByKey(found.key);
    }
    if (command.action === "list_messages" && validId(command.conversation_id)) {
      const conversation = await store.getConversation(branchId, command.conversation_id);
      if (!conversation || conversation.status !== "active") throw new Error("Conversation unavailable");
      const index = await this.messageIndex(store, branchId, command.conversation_id);
      const member = validId(command.profile_id)
        ? await this.getMember(store, branchId, command.conversation_id, command.profile_id) : null;
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const visibleIndex = index.filter((item) => this.canMemberReadMessage(member, item));
      const limit = command.limit ?? 60;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid page size");
      let end = visibleIndex.length;
      if (command.cursor_id) {
        const cursorIndex = visibleIndex.findIndex((item) => item.id === command.cursor_id);
        if (cursorIndex < 0) throw new Error("Invalid message cursor");
        end = cursorIndex;
      } else if (command.before) {
        const cursorIndex = visibleIndex.findIndex((item) => item.created_at === command.before && item.id === command.cursor_id);
        if (cursorIndex >= 0) end = cursorIndex;
      }
      const start = Math.max(0, end - limit);
      const selected = visibleIndex.slice(start, end);
      const data = (await Promise.all(selected.map(async (item) =>
        await this.state.storage.get<ChatStoredMessage>("message-record:" + command.conversation_id + ":" + item.id)
          ?? await store.getMessageByKey(item.key))))
        .filter((item): item is ChatStoredMessage => item !== null);
      return {
        data,
        has_more: start > 0,
        next_cursor: start > 0 && selected[0]
          ? { before: selected[0].created_at, cursor_id: selected[0].id } : null,
      };
    }
    if (command.action === "unread_count" && validId(command.conversation_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const visibleIndex = await this.visibleMessageIndex(store, branchId, command.conversation_id, member);
      const unreadKey = "unread:" + command.conversation_id + ":" + command.profile_id;
      const cached = await this.state.storage.get<number>(unreadKey);
      if (cached !== undefined) return { unread_count: cached };
      let unread = 0;
      for (const item of visibleIndex) {
        const message = await this.state.storage.get<ChatStoredMessage>(
          "message-record:" + command.conversation_id + ":" + item.id,
        ) ?? await store.getMessageByKey(item.key);
        if (!message || message.sender_profile_id === command.profile_id) continue;
        const receipt = await store.getReceipt(branchId, command.conversation_id, message.id, command.profile_id);
        if (!receipt?.read_at) unread += 1;
      }
      await this.state.storage.put(unreadKey, unread);
      return { unread_count: unread };
    }
    if (command.action === "get_receipt" && validId(command.conversation_id) &&
        validId(command.message_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const visibleMessage = await this.visibleMessage(
        store, branchId, command.conversation_id, member, command.message_id,
      );
      if (!visibleMessage) throw new Error("Message unavailable");
      return store.getReceipt(branchId, command.conversation_id, command.message_id, command.profile_id);
    }
    if (command.action === "mark_read_through" && validId(command.conversation_id) &&
        validId(command.message_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const visibleIndex = await this.visibleMessageIndex(store, branchId, command.conversation_id, member);
      const targetIndex = visibleIndex.findIndex((item) => item.id === command.message_id);
      if (targetIndex < 0) throw new Error("Message not found");
      const readAt = new Date().toISOString();
      let changed = 0;
      for (const item of visibleIndex.slice(0, targetIndex + 1)) {
        const message = await this.state.storage.get<ChatStoredMessage>(
          "message-record:" + command.conversation_id + ":" + item.id,
        ) ?? await store.getMessageByKey(item.key);
        if (!message || message.sender_profile_id === command.profile_id) continue;
        const previousReceipt = await store.getReceipt(branchId, command.conversation_id, message.id, command.profile_id);
        await store.putReceipt({
          conversation_id: command.conversation_id, branch_id: branchId,
          message_id: message.id, profile_id: command.profile_id,
          delivered_at: previousReceipt?.delivered_at ?? readAt, read_at: readAt,
        });
        if (!previousReceipt?.read_at) changed += 1;
      }
      const unreadKey = "unread:" + command.conversation_id + ":" + command.profile_id;
      await this.state.storage.transaction(async (txn) => {
        const current = await txn.get<number>(unreadKey) ?? 0;
        await txn.put(unreadKey, Math.max(0, current - changed));
      });
      return { read_through_message_id: command.message_id, read_at: readAt, updated_receipts: changed };
    }
    if (command.action === "list_reactions" && validId(command.conversation_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const [reactions, visible] = await Promise.all([
        this.reactionSnapshot(store, branchId, command.conversation_id),
        this.visibleMessageIndex(store, branchId, command.conversation_id, member),
      ]);
      const visibleIds = new Set(visible.map((item) => item.id));
      return reactions.filter((item) => visibleIds.has(item.message_id));
    }
    if (command.action === "toggle_reaction" && validId(command.conversation_id) &&
        validId(command.message_id) && validId(command.profile_id) && typeof command.emoji === "string") {
      const allowed = new Set(["👋", "🙏", "❤️", "👍", "👏", "😊", "🙌", "🤝", "🎉", "💪", "✅", "🔥"]);
      if (!allowed.has(command.emoji)) throw new Error("Unsupported reaction");
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const message = await this.visibleMessage(
        store, branchId, command.conversation_id, member, command.message_id,
      );
      if (!message || message.deleted_at) throw new Error("CHAT_MESSAGE_HISTORY_FORBIDDEN");
      await this.consumeRate(branchId, command.profile_id, "reaction_change", 90, 60);
      const current = await this.reactionSnapshot(store, branchId, command.conversation_id);
      const previous = current.find((item) =>
        item.message_id === command.message_id && item.profile_id === command.profile_id);
      let next: ChatReactionRecord[];
      if (previous?.emoji === command.emoji) {
        await store.deleteReaction(branchId, command.conversation_id, command.message_id, command.profile_id);
        next = current.filter((item) =>
          !(item.message_id === command.message_id && item.profile_id === command.profile_id));
      } else {
        const record: ChatReactionRecord = {
          branch_id: branchId, conversation_id: command.conversation_id,
          message_id: command.message_id, profile_id: command.profile_id,
          emoji: command.emoji, created_at: new Date().toISOString(),
        };
        await store.putReaction(record);
        next = [
          ...current.filter((item) =>
            !(item.message_id === command.message_id && item.profile_id === command.profile_id)),
          record,
        ];
      }
      await this.state.storage.put("reaction-index:" + command.conversation_id, next);
      return next.filter((item) => item.message_id === command.message_id);
    }
    if (command.action === "list_pins" && validId(command.conversation_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const [pins, visible] = await Promise.all([
        this.pinSnapshot(store, branchId, command.conversation_id),
        this.visibleMessageIndex(store, branchId, command.conversation_id, member),
      ]);
      const visibleIds = new Set(visible.map((item) => item.id));
      return pins.filter((item) => visibleIds.has(item.message_id));
    }
    if (command.action === "toggle_pin" && validId(command.conversation_id) &&
        validId(command.message_id) && validId(command.profile_id) && typeof command.pinned === "boolean") {
      const [member, conversation] = await Promise.all([
        this.getMember(store, branchId, command.conversation_id, command.profile_id),
        store.getConversation(branchId, command.conversation_id),
      ]);
      if (!member || member.left_at !== null || !conversation) throw new Error("Membership required");
      if (conversation.conversation_type === "group" && member.member_role !== "owner" && member.member_role !== "admin") {
        throw new Error("Pin management requires group administration");
      }
      const message = await this.visibleMessage(
        store, branchId, command.conversation_id, member, command.message_id,
      );
      if (!message || message.deleted_at) throw new Error("CHAT_MESSAGE_HISTORY_FORBIDDEN");
      await this.consumeRate(branchId, command.profile_id, "pin_change", 30, 60);
      const currentPins = await this.pinSnapshot(store, branchId, command.conversation_id);
      const existingPin = currentPins.find((item) => item.message_id === command.message_id);
      let nextPins: ChatPinnedMessageRecord[];
      if (command.pinned) {
        if (!existingPin && currentPins.length >= 50) throw new Error("Conversation pin limit reached");
        const record: ChatPinnedMessageRecord = {
          branch_id: branchId, conversation_id: command.conversation_id,
          message_id: command.message_id, pinned_by: command.profile_id,
          pinned_at: existingPin?.pinned_at ?? new Date().toISOString(),
        };
        await store.putPin(record);
        nextPins = [...currentPins.filter((item) => item.message_id !== command.message_id), record];
      } else {
        await store.deletePin(branchId, command.conversation_id, command.message_id);
        nextPins = currentPins.filter((item) => item.message_id !== command.message_id);
      }
      await this.state.storage.put("pin-index:" + command.conversation_id, nextPins);
      return nextPins;
    }
    if (command.action === "list_saved" && validId(command.conversation_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const [saved, visible] = await Promise.all([
        this.savedSnapshot(store, branchId, command.conversation_id, command.profile_id),
        this.visibleMessageIndex(store, branchId, command.conversation_id, member),
      ]);
      const visibleIds = new Set(visible.map((item) => item.id));
      return saved.filter((item) => visibleIds.has(item.message_id));
    }
    if (command.action === "toggle_saved" && validId(command.conversation_id) &&
        validId(command.message_id) && validId(command.profile_id) && typeof command.saved === "boolean") {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const message = await this.visibleMessage(
        store, branchId, command.conversation_id, member, command.message_id,
      );
      if (!message || message.deleted_at) throw new Error("CHAT_MESSAGE_HISTORY_FORBIDDEN");
      await this.consumeRate(branchId, command.profile_id, "message_save", 60, 60);
      const currentSaved = await this.savedSnapshot(store, branchId, command.conversation_id, command.profile_id);
      let nextSaved: ChatSavedMessageRecord[];
      if (command.saved) {
        const existing = currentSaved.find((item) => item.message_id === command.message_id);
        const record: ChatSavedMessageRecord = existing ?? {
          branch_id: branchId, conversation_id: command.conversation_id,
          message_id: command.message_id, profile_id: command.profile_id,
          saved_at: new Date().toISOString(),
        };
        await store.putSaved(record);
        nextSaved = [...currentSaved.filter((item) => item.message_id !== command.message_id), record];
      } else {
        await store.deleteSaved(branchId, command.conversation_id, command.message_id, command.profile_id);
        nextSaved = currentSaved.filter((item) => item.message_id !== command.message_id);
      }
      await this.state.storage.put("saved-index:" + command.conversation_id + ":" + command.profile_id, nextSaved);
      return nextSaved;
    }
    if ((command.action === "edit_message" || command.action === "delete_message") &&
        validId(command.conversation_id) && validId(command.message_id) && validId(command.profile_id)) {
      const member = await this.getMember(store, branchId, command.conversation_id, command.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      const original = await this.visibleMessage(
        store, branchId, command.conversation_id, member, command.message_id,
      );
      if (!original || original.deleted_at) throw new Error("CHAT_MESSAGE_HISTORY_FORBIDDEN");
      if (original.sender_profile_id !== command.profile_id) throw new Error("CHAT_MESSAGE_FORBIDDEN");
      const found = (await this.messageIndex(store, branchId, command.conversation_id))
        .find((item) => item.id === command.message_id);
      if (!found) throw new Error("Message unavailable");
      const editedAt = new Date().toISOString();
      let updated: ChatStoredMessage;
      if (command.action === "edit_message") {
        if (typeof command.body !== "string" || !command.body.trim() || Array.from(command.body).length > 4000) {
          throw new Error("Invalid edited message");
        }
        await this.consumeRate(branchId, command.profile_id, "message_edit", 30, 60);
        updated = { ...original, body: command.body.trim(), edited_at: editedAt };
      } else {
        await this.consumeRate(branchId, command.profile_id, "message_delete", 20, 60);
        updated = { ...original, body: "", deleted_at: editedAt, edited_at: null };
        await store.deletePin(branchId, command.conversation_id, command.message_id);
        const pins = await this.pinSnapshot(store, branchId, command.conversation_id);
        await this.state.storage.put("pin-index:" + command.conversation_id,
          pins.filter((pin) => pin.message_id !== command.message_id));
        const reactions = await this.reactionSnapshot(store, branchId, command.conversation_id);
        const removedReactions = reactions.filter((reaction) => reaction.message_id === command.message_id);
        await Promise.all(removedReactions.map((reaction) =>
          store.deleteReaction(branchId, command.conversation_id!, command.message_id!, reaction.profile_id)));
        await this.state.storage.put("reaction-index:" + command.conversation_id,
          reactions.filter((reaction) => reaction.message_id !== command.message_id));
      }
      await store.putMessageRecordByKey(found.key, updated);
      await this.state.storage.put("message-record:" + command.conversation_id + ":" + command.message_id, updated);
      return updated;
    }
    if (command.action === "put_audit" && command.audit) {
      if (command.audit.branch_id !== branchId) throw new Error("Branch mismatch");
      const conversation = await store.getConversation(branchId, command.audit.conversation_id);
      if (!conversation) throw new Error("Conversation unavailable");
      await store.putAudit(command.audit);
      return command.audit;
    }
    if (command.action === "put_receipt" && command.receipt) {
      const receipt = command.receipt;
      if (receipt.branch_id !== branchId) throw new Error("Branch mismatch");
      const member = await this.getMember(store, branchId, receipt.conversation_id, receipt.profile_id);
      if (!member || member.left_at !== null) throw new Error("Membership required");
      await store.putReceipt(receipt);
      return receipt;
    }
    throw new Error("Unsupported command");
  }
}
