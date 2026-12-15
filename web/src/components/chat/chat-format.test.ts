import { describe, expect, it } from "vitest";
import type { ChatConversationRecord, ChatMessageRecord } from "../../lib/cmi-api";
import { clothFor, conversationPreview, firstUnreadMessageId, isEmojiOnly, mergeLatestPage, sortConversationsByActivity, tokenizeChatText } from "./chat-format";

const message = (id: string, sender = "them"): ChatMessageRecord => ({
  id, conversation_id: "c", branch_id: "b", sender_profile_id: sender, body: id,
  reply_to_message_id: null, created_at: "2026-12-13T10:00:00.000Z", edited_at: null, deleted_at: null,
});

describe("chat text", () => {
  it("links only web addresses and leaves trailing punctuation outside them", () => {
    expect(tokenizeChatText("See https://example.org/a_b. javascript:alert(1)")).toEqual([
      { kind: "text", value: "See " }, { kind: "link", value: "https://example.org/a_b" },
      { kind: "text", value: ". javascript:alert(1)" },
    ]);
  });
  it("formats bold and italic without touching arithmetic or identifiers", () => {
    expect(tokenizeChatText("*Sunday* at _9am_").map((token) => token.kind)).toEqual(["bold", "text", "italic"]);
    expect(tokenizeChatText("2 * 3 * 4 and staff_profile_id")).toEqual([{ kind: "text", value: "2 * 3 * 4 and staff_profile_id" }]);
  });
  it("recognises a short emoji-only message", () => {
    expect(isEmojiOnly("🙏🏾")).toBe(true);
    expect(isEmojiOnly("🎉 🎉")).toBe(true);
    expect(isEmojiOnly("Amen 🙏")).toBe(false);
    expect(isEmojiOnly("123")).toBe(false);
  });
});

describe("chat inbox and history", () => {
  it("orders conversations by latest activity", () => {
    expect(sortConversationsByActivity([
      { created_at: "2026-12-01T00:00:00Z", last_message_at: null },
      { created_at: "2026-11-01T00:00:00Z", last_message_at: "2026-12-10T00:00:00Z" },
    ])[0].last_message_at).toBe("2026-12-10T00:00:00Z");
  });
  it("names the author in previews and hides removed text", () => {
    const conversation = { conversation_type: "group", member_count: 3,
      last_message: { body: "secret", sender_profile_id: "ama", deleted: true } } as ChatConversationRecord;
    expect(conversationPreview(conversation, "me", () => "Ama Mensah")).toBe("Ama: Message removed");
  });
  it("places the unread marker before the first unread message from others", () => {
    const list = [message("a"), message("b"), message("mine", "me"), message("c")];
    expect(firstUnreadMessageId(list, 2, "me")).toBe("b");
    expect(firstUnreadMessageId(list, 0, "me")).toBeNull();
  });
  it("back-fills missed messages and reports a gap", () => {
    expect(mergeLatestPage([message("a")], [message("a"), message("b")], true)?.map((item) => item.id)).toEqual(["a", "b"]);
    expect(mergeLatestPage([message("a")], [message("y"), message("z")], true)).toBeNull();
  });
  it("gives each person the same cloth every time", () => {
    expect(clothFor("staff-1")).toEqual(clothFor("staff-1"));
  });
});
