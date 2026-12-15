import type { ChatConversationRecord, ChatMessageRecord } from "../../lib/cmi-api";

export type ChatTextToken = { kind: "text" | "link" | "bold" | "italic"; value: string };

/** Links, *bold* and _italic_. Only http(s) URLs ever become links. */
export function tokenizeChatText(body: string): ChatTextToken[] {
  const pattern = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]}'])|(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])|(?<![\w_])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w_])/g;
  const tokens: ChatTextToken[] = [];
  let last = 0;
  for (const match of body.matchAll(pattern)) {
    if (match.index > last) tokens.push({ kind: "text", value: body.slice(last, match.index) });
    if (match[1]) tokens.push({ kind: "link", value: match[1] });
    else if (match[2]) tokens.push({ kind: "bold", value: match[2] });
    else tokens.push({ kind: "italic", value: match[3] });
    last = match.index + match[0].length;
  }
  if (last < body.length) tokens.push({ kind: "text", value: body.slice(last) });
  return tokens;
}

/** One to three emoji and nothing else are shown large, without a bubble. */
export function isEmojiOnly(body: string): boolean {
  const compact = body.replace(/\s+/g, "");
  if (!compact) return false;
  const emoji = /^(?:\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*){1,3}$/u;
  return emoji.test(compact);
}

export function sortConversationsByActivity<T extends Pick<ChatConversationRecord, "created_at" | "last_message_at">>(items: readonly T[]): T[] {
  const activity = (item: T) => Date.parse(item.last_message_at || item.created_at) || 0;
  return [...items].sort((left, right) => activity(right) - activity(left));
}

export function conversationPreview(conversation: ChatConversationRecord, currentProfileId: string, nameFor: (profileId: string) => string): string {
  const last = conversation.last_message;
  if (!last) {
    return conversation.conversation_type === "group" ? `${conversation.member_count} members` : "No messages yet";
  }
  const own = last.sender_profile_id === currentProfileId;
  const author = own ? "You: " : conversation.conversation_type === "group" ? `${nameFor(last.sender_profile_id).split(" ")[0]}: ` : "";
  return author + (last.deleted ? "Message removed" : last.body.replace(/\s+/g, " "));
}

/** The first of the trailing unread messages written by other people. */
export function firstUnreadMessageId(messages: readonly ChatMessageRecord[], unreadCount: number, currentProfileId: string): string | null {
  let remaining = unreadCount;
  let first: string | null = null;
  for (let index = messages.length - 1; index >= 0 && remaining > 0; index -= 1) {
    if (messages[index].sender_profile_id === currentProfileId) continue;
    first = messages[index].id;
    remaining -= 1;
  }
  return first;
}

/**
 * Merges the latest server page into the loaded history after a (re)connect.
 * Returns null when the two do not overlap and history between them is missing,
 * so the caller should replace what it has with the latest page.
 */
export function mergeLatestPage(current: readonly ChatMessageRecord[], page: readonly ChatMessageRecord[], pageHasMore: boolean): ChatMessageRecord[] | null {
  if (!current.length) return [...page];
  const known = new Set(current.map((message) => message.id));
  if (pageHasMore && page.length && !page.some((message) => known.has(message.id))) return null;
  const fresh = new Map(page.map((message) => [message.id, message]));
  return [
    ...current.map((message) => fresh.get(message.id) ?? message),
    ...page.filter((message) => !known.has(message.id)),
  ];
}

const CLOTHS = [
  ["#1E3A8A", "#E0A100"], ["#14532D", "#E0A100"], ["#7C2D12", "#F2C14E"], ["#0F4C5C", "#F2C14E"],
  ["#1F2937", "#2E9E5B"], ["#831843", "#F2C14E"], ["#134E4A", "#E8743B"], ["#3F3A0B", "#D9A404"],
] as const;

/** A stable two-thread "cloth" for each person or group, so they are recognisable at a glance. */
export function clothFor(key: string): { ground: string; thread: string; weave: number } {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619) >>> 0;
  const [ground, thread] = CLOTHS[hash % CLOTHS.length];
  return { ground, thread, weave: (hash >>> 8) % 3 };
}
