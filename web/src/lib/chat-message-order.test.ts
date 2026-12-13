import { describe, expect, it } from "vitest";
import type { ChatMessageRecord } from "./cmi-api";
import { orderChatMessages } from "./chat-message-order";

function message(id: string, sequence: number | undefined, createdAt: string): ChatMessageRecord {
  return {
    id,
    conversation_id: "conversation-1",
    branch_id: "branch-1",
    sender_profile_id: "staff-1",
    sequence,
    body: id,
    reply_to_message_id: null,
    created_at: createdAt,
    edited_at: null,
    deleted_at: null,
  };
}

describe("chat message ordering", () => {
  it("orders concurrent and delayed socket arrivals by persisted coordinator sequence", () => {
    const input = [
      message("message-3", 3, "2026-12-13T09:00:02.000Z"),
      message("message-1", 1, "2026-12-13T09:00:03.000Z"),
      message("message-2", 2, "2026-12-13T09:00:01.000Z"),
    ];

    expect(orderChatMessages(input).map((item) => item.id)).toEqual([
      "message-1", "message-2", "message-3",
    ]);
  });

  it("uses timestamp and stable id ordering for legacy records without a sequence", () => {
    const input = [
      message("b", undefined, "2026-12-13T10:00:02.000Z"),
      message("z", undefined, "2026-12-13T10:00:01.000Z"),
      message("a", undefined, "2026-12-13T10:00:01.000Z"),
    ];

    expect(orderChatMessages(input).map((item) => item.id)).toEqual(["a", "z", "b"]);
  });
});
