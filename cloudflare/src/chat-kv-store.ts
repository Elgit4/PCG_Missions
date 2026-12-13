/**
 * KV-backed PCG Chat record store.
 *
 * All mutating calls are made by the branch-scoped ChatCoordinator Durable
 * Object. KV does not provide transactions or strong global consistency; the
 * coordinator serializes writes and owns sequence allocation/idempotency.
 * D1 is intentionally not used for chat records by this module.
 */
export interface ChatDataKV {
  get(key: string, type?: "text"): Promise<string | null>;
  put(key: string, value: string, options?: { metadata?: Record<string, unknown> }): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
    cursor?: string;
  }>;
  delete(key: string): Promise<void>;
}

export interface ChatConversationRecord {
  id: string;
  branch_id: string;
  conversation_type: "direct" | "group";
  title: string | null;
  description: string | null;
  team_id: string | null;
  history_policy: "from_joined_at" | "all_history";
  status: "active" | "archived";
  created_by: string;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
  last_sequence: number;
}

export interface ChatMembershipRecord {
  conversation_id: string;
  branch_id: string;
  profile_id: string;
  member_role: "owner" | "admin" | "member";
  joined_at: string;
  /** First message sequence this membership is allowed to read. */
  joined_sequence?: number;
  left_at: string | null;
  added_by: string;
}

export interface ChatStoredMessage {
  id: string;
  conversation_id: string;
  branch_id: string;
  sender_profile_id: string;
  client_request_id: string;
  sequence: number;
  body: string;
  reply_to_message_id: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

/** Shared history boundary used by API responses, coordinator actions and live delivery. */
export function canMemberReadChatMessage(
  member: Pick<ChatMembershipRecord, "joined_sequence" | "joined_at">,
  message: Pick<ChatStoredMessage, "sequence" | "created_at">,
): boolean {
  return Number.isInteger(member.joined_sequence) && (member.joined_sequence ?? 0) > 0
    ? message.sequence >= (member.joined_sequence ?? 0)
    : message.created_at >= member.joined_at;
}

export interface ChatReadReceipt {
  conversation_id: string;
  branch_id: string;
  message_id: string;
  profile_id: string;
  delivered_at: string | null;
  read_at: string | null;
}

export interface ChatReactionRecord {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  profile_id: string;
  emoji: string;
  created_at: string;
}

export interface ChatPinnedMessageRecord {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  pinned_by: string;
  pinned_at: string;
}

export interface ChatSavedMessageRecord {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  profile_id: string;
  saved_at: string;
}
export interface ChatAuditRecord {
  id: string;
  branch_id: string;
  conversation_id: string;
  actor_profile_id: string;
  target_profile_id: string | null;
  action: "conversation_created" | "member_added" | "member_removed";
  metadata: Record<string, unknown>;
  created_at: string;
}

const ROOT = "pcg-chat:v1";
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_JSON_BYTES = 24_000;

function assertId(value: string, label: string): void {
  if (!ID.test(value)) throw new TypeError("Invalid " + label);
}
function segment(value: string): string {
  return encodeURIComponent(value);
}
function prefix(branchId: string): string {
  assertId(branchId, "branch ID");
  return ROOT + ":branch:" + segment(branchId) + ":";
}
function parse<T>(value: string | null): T | null {
  if (value === null) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}
function serialize(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > MAX_JSON_BYTES) {
    throw new RangeError("Chat record exceeds the KV record size limit");
  }
  return encoded;
}
async function hashKey(value: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let binary = "";
  for (const byte of hash) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export class ChatKvStore {
  private readonly kv: ChatDataKV;
  constructor(kv: ChatDataKV) {
    this.kv = kv;
  }

  conversationKey(branchId: string, conversationId: string): string {
    assertId(conversationId, "conversation ID");
    return prefix(branchId) + "conversation:" + segment(conversationId);
  }
  memberKey(branchId: string, conversationId: string, profileId: string): string {
    assertId(conversationId, "conversation ID");
    assertId(profileId, "profile ID");
    return prefix(branchId) + "member:" + segment(conversationId) + ":" + segment(profileId);
  }
  messagePrefix(branchId: string, conversationId: string): string {
    assertId(conversationId, "conversation ID");
    return prefix(branchId) + "message:" + segment(conversationId) + ":";
  }
  async messageKey(branchId: string, conversationId: string, senderId: string, clientRequestId: string): Promise<string> {
    assertId(conversationId, "conversation ID");
    assertId(senderId, "sender profile ID");
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(clientRequestId)) throw new TypeError("Invalid idempotency key");
    return this.messagePrefix(branchId, conversationId) + await hashKey(senderId + ":" + clientRequestId);
  }

  async getConversation(branchId: string, conversationId: string): Promise<ChatConversationRecord | null> {
    return parse<ChatConversationRecord>(await this.kv.get(this.conversationKey(branchId, conversationId), "text"));
  }
  async putConversation(record: ChatConversationRecord): Promise<void> {
    if (record.branch_id.length === 0 || record.id.length === 0) throw new TypeError("Invalid conversation");
    await this.kv.put(this.conversationKey(record.branch_id, record.id), serialize(record));
  }
  async getMember(branchId: string, conversationId: string, profileId: string): Promise<ChatMembershipRecord | null> {
    return parse<ChatMembershipRecord>(await this.kv.get(this.memberKey(branchId, conversationId, profileId), "text"));
  }
  async putMember(record: ChatMembershipRecord): Promise<void> {
    await this.kv.put(this.memberKey(record.branch_id, record.conversation_id, record.profile_id), serialize(record));
  }
  async getMessageByKey(key: string): Promise<ChatStoredMessage | null> {
    if (!key.startsWith(ROOT + ":branch:")) throw new TypeError("Invalid chat message key");
    return parse<ChatStoredMessage>(await this.kv.get(key, "text"));
  }
  async getMessage(branchId: string, conversationId: string, senderId: string, clientRequestId: string): Promise<ChatStoredMessage | null> {
    const key = await this.messageKey(branchId, conversationId, senderId, clientRequestId);
    return this.getMessageByKey(key);
  }
  /**
   * One KV put is the canonical idempotent message write. Sequence allocation
   * and membership validation must happen in the serializing coordinator.
   */
  async putMessage(record: ChatStoredMessage): Promise<{ message: ChatStoredMessage; replayed: boolean }> {
    const key = await this.messageKey(record.branch_id, record.conversation_id, record.sender_profile_id, record.client_request_id);
    const existing = parse<ChatStoredMessage>(await this.kv.get(key, "text"));
    if (existing) return { message: existing, replayed: true };
    await this.kv.put(key, serialize(record), { metadata: { sequence: record.sequence, created_at: record.created_at } });
    return { message: record, replayed: false };
  }
  async listAllMessages(branchId: string, conversationId: string): Promise<ChatStoredMessage[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const listed = await this.kv.list({
        prefix: this.messagePrefix(branchId, conversationId), limit: 1000, ...(cursor ? { cursor } : {}),
      });
      names.push(...listed.keys.map(({ name }) => name));
      cursor = listed.list_complete ? undefined : listed.cursor;
    } while (cursor);
    const records = await Promise.all(names.map(async (name) =>
      parse<ChatStoredMessage>(await this.kv.get(name, "text"))));
    return records.filter((item): item is ChatStoredMessage => item !== null)
      .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
  }
  async listMessages(branchId: string, conversationId: string, limit = 60): Promise<ChatStoredMessage[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("Invalid page size");
    const records = await this.listAllMessages(branchId, conversationId);
    return records.slice(-limit);
  }
  async putAudit(record: ChatAuditRecord): Promise<void> {
    assertId(record.id, "audit ID");
    assertId(record.conversation_id, "conversation ID");
    assertId(record.actor_profile_id, "actor profile ID");
    if (record.target_profile_id !== null) assertId(record.target_profile_id, "target profile ID");
    const key = prefix(record.branch_id) + "audit:" + segment(record.conversation_id) + ":" + segment(record.created_at) + ":" + segment(record.id);
    await this.kv.put(key, serialize(record));
  }
  async getReceipt(branchId: string, conversationId: string, messageId: string, profileId: string): Promise<ChatReadReceipt | null> {
    assertId(conversationId, "conversation ID");
    assertId(messageId, "message ID");
    assertId(profileId, "profile ID");
    const key = prefix(branchId) + "receipt:" + segment(conversationId) +
      ":" + segment(messageId) + ":" + segment(profileId);
    return parse<ChatReadReceipt>(await this.kv.get(key, "text"));
  }
  async putReceipt(record: ChatReadReceipt): Promise<void> {
    assertId(record.message_id, "message ID");
    assertId(record.profile_id, "profile ID");
    const key = prefix(record.branch_id) + "receipt:" + segment(record.conversation_id) +
      ":" + segment(record.message_id) + ":" + segment(record.profile_id);
    await this.kv.put(key, serialize(record));
  }

  private async listRecords<T>(recordPrefix: string): Promise<T[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.kv.list({
        prefix: recordPrefix, limit: 1000, ...(cursor ? { cursor } : {}),
      });
      keys.push(...page.keys.map((item) => item.name));
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    const records = await Promise.all(keys.map(async (key) =>
      parse<T>(await this.kv.get(key, "text"))));
    return records.filter((record) => record !== null) as unknown as T[];
  }

  private async putRecord(key: string, record: unknown): Promise<void> {
    await this.kv.put(key, serialize(record));
  }

  async putMessageRecordByKey(key: string, record: ChatStoredMessage): Promise<void> {
    if (!key.startsWith(ROOT + ":branch:") || record.id.length === 0) {
      throw new TypeError("Invalid message record key");
    }
    await this.kv.put(key, serialize(record), {
      metadata: { sequence: record.sequence, created_at: record.created_at },
    });
  }

  reactionKey(branchId: string, conversationId: string, messageId: string, profileId: string): string {
    assertId(conversationId, "conversation ID");
    assertId(messageId, "message ID");
    assertId(profileId, "profile ID");
    return prefix(branchId) + "reaction:" + segment(conversationId) + ":" +
      segment(messageId) + ":" + segment(profileId);
  }

  async getReaction(branchId: string, conversationId: string, messageId: string, profileId: string): Promise<ChatReactionRecord | null> {
    return parse<ChatReactionRecord>(await this.kv.get(
      this.reactionKey(branchId, conversationId, messageId, profileId), "text"));
  }

  async putReaction(record: ChatReactionRecord): Promise<void> {
    await this.putRecord(this.reactionKey(record.branch_id, record.conversation_id,
      record.message_id, record.profile_id), record);
  }

  async deleteReaction(branchId: string, conversationId: string, messageId: string, profileId: string): Promise<void> {
    await this.kv.delete(this.reactionKey(branchId, conversationId, messageId, profileId));
  }

  async listReactions(branchId: string, conversationId: string): Promise<ChatReactionRecord[]> {
    assertId(conversationId, "conversation ID");
    return this.listRecords<ChatReactionRecord>(
      prefix(branchId) + "reaction:" + segment(conversationId) + ":");
  }

  private pinKey(branchId: string, conversationId: string, messageId: string): string {
    assertId(conversationId, "conversation ID");
    assertId(messageId, "message ID");
    return prefix(branchId) + "pin:" + segment(conversationId) + ":" + segment(messageId);
  }

  async putPin(record: ChatPinnedMessageRecord): Promise<void> {
    await this.putRecord(this.pinKey(record.branch_id, record.conversation_id, record.message_id), record);
  }

  async deletePin(branchId: string, conversationId: string, messageId: string): Promise<void> {
    await this.kv.delete(this.pinKey(branchId, conversationId, messageId));
  }

  async listPins(branchId: string, conversationId: string): Promise<ChatPinnedMessageRecord[]> {
    assertId(conversationId, "conversation ID");
    return this.listRecords<ChatPinnedMessageRecord>(
      prefix(branchId) + "pin:" + segment(conversationId) + ":");
  }

  private savedKey(branchId: string, conversationId: string, messageId: string, profileId: string): string {
    assertId(conversationId, "conversation ID");
    assertId(messageId, "message ID");
    assertId(profileId, "profile ID");
    return prefix(branchId) + "saved:" + segment(profileId) + ":" +
      segment(conversationId) + ":" + segment(messageId);
  }

  async putSaved(record: ChatSavedMessageRecord): Promise<void> {
    await this.putRecord(this.savedKey(record.branch_id, record.conversation_id,
      record.message_id, record.profile_id), record);
  }

  async deleteSaved(branchId: string, conversationId: string, messageId: string, profileId: string): Promise<void> {
    await this.kv.delete(this.savedKey(branchId, conversationId, messageId, profileId));
  }

  async listSaved(branchId: string, conversationId: string, profileId: string): Promise<ChatSavedMessageRecord[]> {
    assertId(conversationId, "conversation ID");
    assertId(profileId, "profile ID");
    return this.listRecords<ChatSavedMessageRecord>(
      prefix(branchId) + "saved:" + segment(profileId) + ":" + segment(conversationId) + ":");
  }

  async listMembers(branchId: string, conversationId?: string): Promise<ChatMembershipRecord[]> {
    const memberPrefix = prefix(branchId) + "member:" +
      (conversationId ? segment(conversationId) + ":" : "");
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const listed = await this.kv.list({ prefix: memberPrefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      names.push(...listed.keys.map(({ name }) => name));
      cursor = listed.list_complete ? undefined : listed.cursor;
    } while (cursor);
    const records = await Promise.all(names.map(async (name) =>
      parse<ChatMembershipRecord>(await this.kv.get(name, "text"))));
    return records.filter((item): item is ChatMembershipRecord =>
      item !== null && item.branch_id === branchId &&
      (!conversationId || item.conversation_id === conversationId));
  }

  async listConversationsForMember(branchId: string, profileId: string): Promise<Array<{
    conversation: ChatConversationRecord;
    member: ChatMembershipRecord;
  }>> {
    assertId(profileId, "profile ID");
    const memberships = (await this.listMembers(branchId))
      .filter((member) => member.profile_id === profileId && member.left_at === null);
    const rows = await Promise.all(memberships.map(async (member) => {
      const conversation = await this.getConversation(branchId, member.conversation_id);
      return conversation && conversation.status === "active" ? { conversation, member } : null;
    }));
    return rows.filter((item): item is { conversation: ChatConversationRecord; member: ChatMembershipRecord } =>
      item !== null).sort((a, b) =>
      (b.conversation.last_message_at ?? b.conversation.created_at)
        .localeCompare(a.conversation.last_message_at ?? a.conversation.created_at));
  }
}
