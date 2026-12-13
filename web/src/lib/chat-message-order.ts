import type { ChatMessageRecord } from "./cmi-api";

/**
 * Keep the rendered conversation in the exact order assigned by the
 * coordinator. WebSocket delivery and local optimistic updates can arrive
 * out of order even though persisted history is correctly sequenced.
 */
export function orderChatMessages(messages: readonly ChatMessageRecord[]): ChatMessageRecord[] {
  return [...messages].sort((a, b) => {
    const aSequence = typeof a.sequence === "number" && Number.isFinite(a.sequence)
      ? a.sequence : null;
    const bSequence = typeof b.sequence === "number" && Number.isFinite(b.sequence)
      ? b.sequence : null;

    if (aSequence !== null && bSequence !== null && aSequence !== bSequence) {
      return aSequence - bSequence;
    }

    const aTime = Date.parse(a.created_at);
    const bTime = Date.parse(b.created_at);
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
      return aTime - bTime;
    }
    return a.id.localeCompare(b.id);
  });
}
