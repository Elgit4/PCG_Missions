import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowLeft, Bookmark, Check, Clock3, Copy, Forward, Info, MessageCircle, MoreHorizontal, Pencil, Pin, Plus, RefreshCw, Reply, Search, Send, ShieldCheck, Smile, Trash2, Users, X } from "lucide-react";
import { CmiApiClient, CmiApiError, type ChatConversationRecord, type ChatMessageRecord, type ChatPersonRecord, type ChatPinnedMessage, type ChatSavedMessage, type TeamRecord } from "../lib/cmi-api";
import { ChatAvatar } from "./chat/ChatAvatar";
import { ChatText } from "./chat/ChatText";
import { conversationPreview, firstUnreadMessageId, isEmojiOnly, mergeLatestPage, sortConversationsByActivity } from "./chat/chat-format";
import "./chat/chat.css";

interface ChatWorkspaceProps {
  branchId: string;
  api: CmiApiClient;
  currentProfileId: string;
  canCreateGroup: boolean;
  groupCreateScope: "branch" | "team" | null;
  teams: TeamRecord[];
  onSessionExpired: () => void;
}
type SocketStatus = "connecting" | "connected" | "reconnecting" | "offline";
type ConversationFilter = "all" | "unread" | "groups";
type SidebarMode = "staff" | "chats";
type Inspector = "thread" | "pins" | "saved" | "forward" | "search" | "details";
interface PendingMessage {
  key: string;
  conversationId: string;
  body: string;
  replyToId: string | null;
  createdAt: string;
  failure: string | null;
}
const INSPECTOR_TITLES: Record<Inspector, string> = {
  thread: "Thread", pins: "Pinned messages", saved: "Saved messages", forward: "Forward message",
  search: "Search this conversation", details: "Conversation details",
};

const CHAT_EMOJI_OPTIONS = [
  { emoji: "👋", label: "Wave" },
  { emoji: "🙏", label: "Thank you" },
  { emoji: "❤️", label: "Love" },
  { emoji: "👍", label: "Thumbs up" },
  { emoji: "👏", label: "Applause" },
  { emoji: "😊", label: "Smile" },
  { emoji: "🙌", label: "Praise" },
  { emoji: "🤝", label: "Agreement" },
  { emoji: "🎉", label: "Celebration" },
  { emoji: "💪", label: "Strength" },
  { emoji: "✅", label: "Confirmed" },
  { emoji: "🔥", label: "Excellent" },
  { emoji: "💬", label: "Conversation" },
  { emoji: "🤗", label: "Hug" },
  { emoji: "🥰", label: "Warmth" },
  { emoji: "✨", label: "Shine" },
  { emoji: "🌱", label: "Growth" },
  { emoji: "📖", label: "Scripture" },
  { emoji: "🕊️", label: "Peace" },
  { emoji: "⛪", label: "Church" },
  { emoji: "🙏🏾", label: "Thank you (medium-dark skin tone)" },
  { emoji: "🙌🏾", label: "Praise (medium-dark skin tone)" },
  { emoji: "👏🏾", label: "Applause (medium-dark skin tone)" },
  { emoji: "❤️‍🔥", label: "Heart on fire" },
] as const;

export function insertEmojiAtSelection(
  value: string,
  emoji: string,
  selectionStart: number,
  selectionEnd: number,
  maximumLength = 4000,
): { value: string; cursor: number } | null {
  const start = Math.max(0, Math.min(value.length, selectionStart));
  const end = Math.max(start, Math.min(value.length, selectionEnd));
  const nextValue = value.slice(0, start) + emoji + value.slice(end);
  if (nextValue.length > maximumLength) return null;
  return { value: nextValue, cursor: start + emoji.length };
}

export function resolveChatSelection(
  preferredId: string | undefined,
  currentId: string | null,
  availableConversations: readonly Pick<ChatConversationRecord, "id">[],
): string | null {
  if (preferredId && availableConversations.some((item) => item.id === preferredId)) return preferredId;
  return currentId && availableConversations.some((item) => item.id === currentId) ? currentId : null;
}

export function sortChatMessagesChronologically(messages: ChatMessageRecord[]): ChatMessageRecord[] {
  return [...messages].sort((left, right) => {
    const leftSequence = typeof left.sequence === "number" && Number.isFinite(left.sequence) ? left.sequence : null;
    const rightSequence = typeof right.sequence === "number" && Number.isFinite(right.sequence) ? right.sequence : null;
    if (leftSequence !== null && rightSequence !== null && leftSequence !== rightSequence) {
      return leftSequence - rightSequence;
    }
    const timeDifference = Date.parse(left.created_at) - Date.parse(right.created_at);
    if (Number.isFinite(timeDifference) && timeDifference !== 0) return timeDifference;
    return left.id.localeCompare(right.id);
  });
}

function chatError(error: unknown): string {
  if (error instanceof CmiApiError) {
    if (error.status === 403) return "Your current role or ministry scope does not permit this chat action.";
    if (error.status === 404) return "This conversation is no longer available to your account.";
    if (error.status === 429) return "You are sending requests too quickly. Please pause and try again.";
    if (error.status === 503) return "The chat real-time service is not configured in this environment yet.";
  }
  return error instanceof Error ? error.message : "We could not complete that chat action.";
}
function conversationName(conversation: ChatConversationRecord): string {
  return conversation.conversation_type === "group"
    ? conversation.title?.trim() || "Untitled group"
    : conversation.participant_names?.trim() || "Private conversation";
}
function messageTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" :
    new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}
function messageDayLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(date);
}
function conversationTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toDateString() === new Date().toDateString()
    ? messageTime(value)
    : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(date);
}

export function ChatWorkspace({ branchId, api, currentProfileId, canCreateGroup, groupCreateScope, teams, onSessionExpired }: ChatWorkspaceProps) {
  const [conversations, setConversations] = useState<ChatConversationRecord[]>([]);
  const [conversationsLoadFailed, setConversationsLoadFailed] = useState(false);
  const [people, setPeople] = useState<ChatPersonRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("staff");
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [messagesLoadFailed, setMessagesLoadFailed] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = selectedId ? drafts[selectedId] ?? "" : "";
  const setDraft = useCallback((value: string) => {
    if (!selectedId) return;
    setDrafts((current) => ({ ...current, [selectedId]: value }));
  }, [selectedId]);
  const [conversationSearch, setConversationSearch] = useState("");
  const [directorySearch, setDirectorySearch] = useState("");
  const [openingPersonId, setOpeningPersonId] = useState<string | null>(null);
  const conversationSearchRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [conversationFilter, setConversationFilter] = useState<ConversationFilter>("all");
  const [peopleSearch, setPeopleSearch] = useState("");
  const [selectedPeople, setSelectedPeople] = useState<string[]>([]);
  const [groupTitle, setGroupTitle] = useState("");
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [messageCursor, setMessageCursor] = useState<{ before: string; cursor_id: string } | null>(null);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const sendQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [threadSearch, setThreadSearch] = useState("");
  const [unreadStartId, setUnreadStartId] = useState<string | null>(null);
  const [newBelow, setNewBelow] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [messageMenuId, setMessageMenuId] = useState<string | null>(null);
  const [activeMessageActionId, setActiveMessageActionId] = useState<string | null>(null);
  const [reactionPickerId, setReactionPickerId] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ChatMessageRecord | null>(null);
  const [threadRootId, setThreadRootId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [forwardingMessageId, setForwardingMessageId] = useState<string | null>(null);
  const [inspector, setInspector] = useState<Inspector | null>(null);
  const [pinnedMessages, setPinnedMessages] = useState<ChatPinnedMessage[]>([]);
  const [savedMessages, setSavedMessages] = useState<ChatSavedMessage[]>([]);
  const [interactionBusy, setInteractionBusy] = useState<string | null>(null);
  const [refreshingMessages, setRefreshingMessages] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [socketStatus, setSocketStatus] = useState<SocketStatus>("connecting");
  const [typingProfileId, setTypingProfileId] = useState<string | null>(null);
  const atBottomRef = useRef(true);
  const openedRef = useRef<string | null>(null);
  const lastSeenIdRef = useRef<string | null>(null);
  const messagesRef = useRef<ChatMessageRecord[]>([]);
  const messageCacheRef = useRef(new Map<string, ChatMessageRecord[]>());
  messagesRef.current = messages;
  useEffect(() => {
    if (selectedId && messages.length && messages.every((message) => message.conversation_id === selectedId)) {
      messageCacheRef.current.set(selectedId, messages);
    }
  }, [messages, selectedId]);
  const conversationsRef = useRef<ChatConversationRecord[]>([]);
  conversationsRef.current = conversations;
  const typingSentAtRef = useRef(0);
  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const messageActionTimerRef = useRef<number | undefined>(undefined);
  const longPressTriggeredRef = useRef(false);
  const prependScrollRef = useRef<{ height: number; top: number } | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const typingTimerRef = useRef<number | undefined>(undefined);
  const typingOffTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (messageActionTimerRef.current !== undefined) window.clearTimeout(messageActionTimerRef.current);
  }, []);

  const availableLeaderTeams = useMemo(() => {
    const now = Date.now();
    return teams.filter((team) => team.is_active && team.branch_id === branchId &&
      team.members.some((member) => {
        const startsAt = Date.parse(member.starts_at);
        const endsAt = member.ends_at ? Date.parse(member.ends_at) : Number.POSITIVE_INFINITY;
        return member.staff_profile_id === currentProfileId && member.membership_role === "leader" &&
          Number.isFinite(startsAt) && startsAt <= now &&
          (!member.ends_at || (Number.isFinite(endsAt) && endsAt > now));
      }));
  }, [teams, branchId, currentProfileId]);
  const selectedTeam = availableLeaderTeams.find((team) => team.id === selectedTeamId) ?? null;

  useEffect(() => {
    setEmojiPickerOpen(false);
    setMessageMenuId(null);
    setReactionPickerId(null);
    setReplyTarget(null);
    setThreadRootId(null);
    setEditingMessageId(null);
    setEditDraft("");
    setDeleteConfirmationId(null);
    setForwardingMessageId(null);
    setInspector(null);
    setThreadSearch("");
  }, [selectedId]);

  const selectedConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedId) ?? null,
    [conversations, selectedId],
  );
  const handleFailure = useCallback((cause: unknown) => {
    if (cause instanceof CmiApiError && cause.status === 401) {
      onSessionExpired();
      return;
    }
    setError(chatError(cause));
  }, [onSessionExpired]);

  const refreshConversations = useCallback(async (preferId?: string) => {
    const [conversationResult, peopleResult] = await Promise.allSettled([
      api.listChatConversations(branchId), api.listChatPeople(branchId),
    ]);
    if (conversationResult.status !== "fulfilled") {
      setConversationsLoadFailed(true);
      throw conversationResult.reason;
    }
    setConversations(conversationResult.value.data);
    setConversationsLoadFailed(false);
    setSelectedId((current) => resolveChatSelection(preferId, current, conversationResult.value.data));
    // The staff directory is optional metadata; its failure must not hide chat history.
    if (peopleResult.status === "fulfilled") setPeople(peopleResult.value.data);
  }, [api, branchId]);

  const refreshConversationList = useCallback(async (preferId?: string) => {
    const result = await api.listChatConversations(branchId);
    setConversations(result.data);
    setSelectedId((current) => resolveChatSelection(preferId, current, result.data));
  }, [api, branchId]);

  useEffect(() => {
    let active = true;
    setWorkspaceLoading(true);
    setError("");
    Promise.allSettled([api.listChatConversations(branchId), api.listChatPeople(branchId)])
      .then(([conversationResult, peopleResult]) => {
        if (!active) return;
        if (conversationResult.status === "fulfilled") {
          setConversations(conversationResult.value.data);
          setConversationsLoadFailed(false);
          setSelectedId((current) => resolveChatSelection(undefined, current, conversationResult.value.data));
        } else {
          // Keep any already-rendered inbox rows and unread counts; a failed fetch is not an empty inbox.
          setConversationsLoadFailed(true);
          handleFailure(conversationResult.reason);
        }
        if (peopleResult.status === "fulfilled") setPeople(peopleResult.value.data);
      })
      .finally(() => { if (active) setWorkspaceLoading(false); });
    return () => { active = false; };
  }, [api, branchId, handleFailure]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setMessagesLoading(false);
      return;
    }
    let active = true;
    const unreadAtOpen = conversationsRef.current.find((item) => item.id === selectedId)?.unread_count ?? 0;
    openedRef.current = null;
    lastSeenIdRef.current = null;
    atBottomRef.current = true;
    setAtBottom(true);
    setNewBelow(0);
    setUnreadStartId(null);
    setPinnedMessages([]);
    setSavedMessages([]);
    setMessages(messageCacheRef.current.get(selectedId) ?? []);
    setMessagesLoadFailed(false);
    setActiveMessageActionId(null);
    setMessageMenuId(null);
    setReactionPickerId(null);
    setHasMoreMessages(false);
    setMessageCursor(null);
    setMessagesLoading(true);
    Promise.allSettled([
      api.listChatMessages(branchId, selectedId, { limit: 60 }),
      api.listChatPins(branchId, selectedId),
      api.listSavedChatMessages(branchId, selectedId),
    ]).then(async ([messageResult, pinResult, savedResult]) => {
        if (!active) return;
        if (messageResult.status !== "fulfilled") throw messageResult.reason;
        const result = messageResult.value;
        if (pinResult.status === "fulfilled") setPinnedMessages(pinResult.value.data);
        if (savedResult.status === "fulfilled") setSavedMessages(savedResult.value.data);
        const history = sortChatMessagesChronologically(result.data);
        setUnreadStartId(firstUnreadMessageId(history, unreadAtOpen, currentProfileId));
        setMessages(history);
        messageCacheRef.current.set(selectedId, history);
        setMessagesLoadFailed(false);
        setHasMoreMessages(result.has_more === true);
        setMessageCursor(result.next_cursor ?? null);
        const lastMessage = result.data[result.data.length - 1];
        if (lastMessage) {
          void api.markChatRead(branchId, selectedId, lastMessage.id)
            .then(() => { if (active) return refreshConversationList(selectedId); })
            .catch((cause) => { if (active && cause instanceof CmiApiError && cause.status === 401) onSessionExpired(); });
        }
      })
      .catch((cause) => { if (active) { setMessagesLoadFailed(true); handleFailure(cause); } })
      .finally(() => { if (active) setMessagesLoading(false); });
    return () => { active = false; };
  }, [api, branchId, selectedId, currentProfileId, handleFailure, onSessionExpired, refreshConversationList]);

  useEffect(() => {
    if (!selectedId) {
      setSocketStatus("offline");
      return;
    }
    let active = true;
    let retryCount = 0;
    let connecting = false;
    setTypingProfileId(null);
    setSocketStatus("connecting");
    const connect = async () => {
      if (!active || connecting) return;
      connecting = true;
      try {
        const ticket = await api.issueChatSocketTicket(branchId, selectedId);
        if (!active) return;
        const socket = api.openChatSocket(ticket.data.ticket);
        socketRef.current = socket;
        socket.onopen = () => {
          if (!active) return;
          retryCount = 0;
          setSocketStatus("connected");
          // Anything sent while the socket was down is only in history.
          void api.listChatMessages(branchId, selectedId, { limit: 60 }).then((result) => {
            if (!active || openedRef.current !== selectedId) return;
            const merged = mergeLatestPage(messagesRef.current, result.data, result.has_more === true);
            if (!merged) {
              setHasMoreMessages(result.has_more === true);
              setMessageCursor(result.next_cursor ?? null);
            }
            setMessages(sortChatMessagesChronologically(merged ?? result.data));
          }).catch((cause) => { if (active && cause instanceof CmiApiError && cause.status === 401) onSessionExpired(); });
        };
        socket.onmessage = (event) => {
          if (!active || typeof event.data !== "string") return;
          try {
            const payload = JSON.parse(event.data) as {
              type?: string; data?: unknown; profile_id?: string; active?: boolean;
            };
            if (payload.type === "message" && payload.data && typeof payload.data === "object") {
              const incoming = payload.data as ChatMessageRecord;
              if (incoming.id && incoming.conversation_id === selectedId) {
                setMessages((current) => current.some((item) => item.id === incoming.id)
                  ? current : sortChatMessagesChronologically([...current, incoming]));
                if (incoming.client_request_id) {
                  setPending((current) => current.filter((item) => item.key !== incoming.client_request_id));
                }
                setTypingProfileId((current) => current === incoming.sender_profile_id ? null : current);
                if (document.visibilityState === "visible") void api.markChatRead(branchId, selectedId, incoming.id)
                  .then(() => refreshConversationList(selectedId))
                  .catch((cause) => { if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired(); });
              }
            } else if (payload.type === "message_update" && payload.data && typeof payload.data === "object") {
              const updated = payload.data as ChatMessageRecord;
              if (updated.id) {
                setMessages((current) => current.map((item) =>
                  item.id === updated.id ? { ...item, ...updated, ...(updated.deleted_at ? { reactions: [] } : {}) } : item));
                if (updated.deleted_at) {
                  setPinnedMessages((current) => current.filter((item) => item.message_id !== updated.id));
                }
              }
            } else if (payload.type === "reactions" && payload.data && typeof payload.data === "object") {
              const update = payload.data as { message_id?: string; reactions?: ChatMessageRecord["reactions"] };
              if (update.message_id) setMessages((current) => current.map((item) =>
                item.id === update.message_id ? { ...item, reactions: update.reactions ?? [] } : item));
            } else if (payload.type === "pins" && Array.isArray(payload.data)) {
              setPinnedMessages(payload.data as ChatPinnedMessage[]);
            } else if (payload.type === "typing" && typeof payload.profile_id === "string") {
              setTypingProfileId(payload.active ? payload.profile_id : null);
              if (typingTimerRef.current !== undefined) window.clearTimeout(typingTimerRef.current);
              if (payload.active) typingTimerRef.current = window.setTimeout(() => setTypingProfileId(null), 2200);
            }
          } catch {
            // Persistent message history is recovered from D1 after reconnect.
          }
        };
        socket.onerror = () => { try { socket.close(); } catch { /* already closed */ } };
        socket.onclose = () => {
          if (!active) return;
          socketRef.current = null;
          retryCount += 1;
          setSocketStatus("reconnecting");
          retryTimerRef.current = window.setTimeout(() => {
            connecting = false;
            void connect();
          }, Math.min(9000, 800 * retryCount));
        };
      } catch (cause) {
        if (active) {
          if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
          setSocketStatus("offline");
          retryCount += 1;
          retryTimerRef.current = window.setTimeout(() => {
            connecting = false;
            void connect();
          }, Math.min(10000, 1000 * retryCount));
        }
      } finally {
        connecting = false;
      }
    };
    void connect();
    return () => {
      active = false;
      if (retryTimerRef.current !== undefined) window.clearTimeout(retryTimerRef.current);
      if (typingTimerRef.current !== undefined) window.clearTimeout(typingTimerRef.current);
      if (typingOffTimerRef.current !== undefined) window.clearTimeout(typingOffTimerRef.current);
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) {
        socket.onclose = null;
        try { socket.close(1000, "Conversation changed"); } catch { /* already closed */ }
      }
    };
  }, [api, branchId, selectedId, refreshConversationList, onSessionExpired]);

  const scrollToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = messageScrollRef.current;
    if (!container) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: container.scrollHeight, behavior: reduced ? "auto" : behavior });
    setNewBelow(0);
  }, []);

  const pendingHere = useMemo(() => pending.filter((item) => item.conversationId === selectedId), [pending, selectedId]);

  useLayoutEffect(() => {
    const container = messageScrollRef.current;
    const previous = prependScrollRef.current;
    if (!container || messagesLoading) return;
    if (previous) {
      container.scrollTop = previous.top + (container.scrollHeight - previous.height);
      prependScrollRef.current = null;
      return;
    }
    const last = messages[messages.length - 1];
    if (openedRef.current !== selectedId) {
      if (!last || last.conversation_id !== selectedId) return;
      openedRef.current = selectedId;
      lastSeenIdRef.current = last.id;
      const divider = container.querySelector<HTMLElement>(".cmi-chat-unread-divider");
      container.scrollTop = divider ? divider.offsetTop - 12 : container.scrollHeight;
      return;
    }
    const arrived = Boolean(last && last.id !== lastSeenIdRef.current);
    lastSeenIdRef.current = last?.id ?? null;
    // Follow the conversation only for readers who are already at the end.
    if (atBottomRef.current) scrollToLatest();
    else if (arrived && last.sender_profile_id !== currentProfileId) setNewBelow((count) => count + 1);
  }, [messages, messagesLoading, selectedId, currentProfileId, scrollToLatest]);

  const failedCount = pendingHere.filter((item) => item.failure).length;
  useEffect(() => {
    if (pendingHere.length) scrollToLatest();
  }, [pendingHere.length, failedCount, scrollToLatest]);

  // Keep whatever a message opens (actions, reactions, menu) inside the view.
  useEffect(() => {
    if (!activeMessageActionId) return;
    const view = messageScrollRef.current;
    const opened = view?.querySelector(".cmi-chat-message-menu") ?? view?.querySelector(".cmi-chat-inline-reaction-picker")
      ?? view?.querySelector(".cmi-chat-message-actions");
    opened?.scrollIntoView({ block: "nearest" });
  }, [activeMessageActionId, messageMenuId, reactionPickerId]);

  // Read state follows attention: mark when the reader returns to the tab.
  useEffect(() => {
    const onVisible = () => {
      const latest = messagesRef.current[messagesRef.current.length - 1];
      const conversationId = selectedIdRef.current;
      if (document.visibilityState !== "visible" || !latest || latest.conversation_id !== conversationId) return;
      void api.markChatRead(branchId, conversationId, latest.id).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [api, branchId]);

  // The live socket covers the open thread; this keeps the rest of the inbox current.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshConversationList().catch((cause) => {
        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshConversationList, onSessionExpired]);

  const loadOlderMessages = async () => {
    const conversationId = selectedId;
    const cursor = messageCursor;
    const container = messageScrollRef.current;
    if (!conversationId || !cursor || !hasMoreMessages || loadingOlderMessages) return;
    if (container) prependScrollRef.current = { height: container.scrollHeight, top: container.scrollTop };
    setLoadingOlderMessages(true);
    try {
      const result = await api.listChatMessages(branchId, conversationId, {
        limit: 60, before: cursor.before, cursor_id: cursor.cursor_id,
      });
      if (selectedIdRef.current !== conversationId) {
        prependScrollRef.current = null;
        return;
      }
      if (!result.data.length) prependScrollRef.current = null;
      setMessages((current) => {
        const existing = new Set(current.map((message) => message.id));
        return sortChatMessagesChronologically([
          ...result.data.filter((message) => !existing.has(message.id)),
          ...current,
        ]);
      });
      setHasMoreMessages(result.has_more === true);
      setMessageCursor(result.next_cursor ?? null);
    } catch (cause) {
      if (selectedIdRef.current === conversationId) handleFailure(cause);
      prependScrollRef.current = null;
    } finally {
      setLoadingOlderMessages(false);
    }
  };

  const filteredConversations = useMemo(() => {
    const query = conversationSearch.trim().toLocaleLowerCase();
    return sortConversationsByActivity(conversations).filter((item) => {
      const matchesQuery = !query || conversationName(item).toLocaleLowerCase().includes(query);
      const matchesFilter = conversationFilter === "all" ||
        (conversationFilter === "unread" && item.unread_count > 0) ||
        (conversationFilter === "groups" && item.conversation_type === "group");
      return matchesQuery && matchesFilter;
    });
  }, [conversations, conversationSearch, conversationFilter]);
  const unreadConversationCount = useMemo(
    () => conversations.filter((item) => item.unread_count > 0).length,
    [conversations],
  );
  const filteredDirectoryPeople = useMemo(() => {
    const query = directorySearch.trim().toLocaleLowerCase();
    return people.filter((person) => person.full_name.toLocaleLowerCase().includes(query));
  }, [people, directorySearch]);

  const filteredPeople = useMemo(() => {
    const query = peopleSearch.trim().toLocaleLowerCase();
    const allowedTeamMembers = groupCreateScope === "team" && selectedTeamId
      ? new Set(selectedTeam?.members.filter((member) => {
          const startsAt = Date.parse(member.starts_at);
          const endsAt = member.ends_at ? Date.parse(member.ends_at) : Number.POSITIVE_INFINITY;
          return Number.isFinite(startsAt) && startsAt <= Date.now() &&
            (!member.ends_at || (Number.isFinite(endsAt) && endsAt > Date.now()));
        }).map((member) => member.staff_profile_id) ?? [])
      : null;
    return people.filter((person) => person.full_name.toLocaleLowerCase().includes(query) &&
      (!allowedTeamMembers || allowedTeamMembers.has(person.id)));
  }, [people, peopleSearch, groupCreateScope, selectedTeamId, selectedTeam]);

  const togglePerson = (profileId: string) => {
    setSelectedPeople((current) => current.includes(profileId)
      ? current.filter((id) => id !== profileId) : [...current, profileId]);
  };
  const openDirectConversation = async (profileId: string) => {
    if (openingPersonId || !profileId) return;
    setOpeningPersonId(profileId);
    setError("");
    try {
      const result = await api.createDirectChat(branchId, profileId);
      setSidebarMode("staff");
      await refreshConversations(result.data.id);
      setDirectorySearch("");
    } catch (cause) {
      handleFailure(cause);
    } finally {
      setOpeningPersonId(null);
    }
  };

  const createConversation = async () => {
    if (!selectedPeople.length) return;
    if (selectedPeople.length > 1 && !canCreateGroup) {
      setError("Your role can start direct conversations but cannot create group conversations.");
      return;
    }
    if (selectedPeople.length > 1 && groupTitle.trim().length < 2) {
      setError("Enter a group name with at least two characters.");
      return;
    }
    if (selectedPeople.length > 1 && groupCreateScope === "team" &&
        (!selectedTeamId || !availableLeaderTeams.some((team) => team.id === selectedTeamId))) {
      setError("Choose an active team you are authorized to lead before creating this group.");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const result = selectedPeople.length === 1
        ? await api.createDirectChat(branchId, selectedPeople[0])
        : await api.createGroupChat(branchId, {
            title: groupTitle.trim(), member_profile_ids: selectedPeople, history_policy: "from_joined_at",
            ...(groupCreateScope === "team" ? { team_id: selectedTeamId } : {}),
          });
      setNewChatOpen(false);
      setSelectedPeople([]);
      setGroupTitle("");
      setSelectedTeamId("");
      setPeopleSearch("");
      await refreshConversations(result.data.id);
    } catch (cause) { handleFailure(cause); }
    finally { setCreating(false); }
  };

  const sendMessage = async (event?: FormEvent) => {
    event?.preventDefault();
    const conversationId = selectedId;
    const content = draft.trim();
    if (!conversationId || !content) return;
    const item: PendingMessage = {
      key: crypto.randomUUID(), conversationId, body: content,
      replyToId: replyTarget?.id ?? null, createdAt: new Date().toISOString(), failure: null,
    };
    // The bubble appears at once and the composer stays ready for the next line.
    setDrafts((current) => ({ ...current, [conversationId]: "" }));
    setReplyTarget(null);
    setUnreadStartId(null);
    setError("");
    atBottomRef.current = true;
    typingSentAtRef.current = 0;
    setPending((current) => [...current, item]);
    composerRef.current?.focus();
    await deliver(item);
  };
  // Sends run one at a time to keep their order. A retry reuses the item's key,
  // so a write that already succeeded is returned instead of duplicated.
  const deliver = (item: PendingMessage) => {
    const { conversationId } = item;
    const attempt = sendQueueRef.current.then(async () => {
      let sent = false;
      try {
        const result = await api.sendChatMessage(branchId, conversationId, item.body, item.key, item.replyToId);
        sent = true;
        setPending((current) => current.filter((entry) => entry.key !== item.key));
        if (selectedIdRef.current === conversationId) {
          setMessages((current) => current.some((entry) => entry.id === result.data.id)
            ? current : sortChatMessagesChronologically([...current, result.data]));
        }
      } catch (cause) {
        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
        else setPending((current) => current.map((entry) => entry.key === item.key ? { ...entry, failure: chatError(cause) } : entry));
      }
      // The message is committed and rendered; refresh the inbox preview without blocking the queue.
      if (sent) void refreshConversationList().catch(handleFailure);
    });
    sendQueueRef.current = attempt;
    return attempt;
  };
  const retryMessage = (item: PendingMessage) => {
    const next = { ...item, failure: null };
    setPending((current) => current.map((entry) => entry.key === item.key ? next : entry));
    void deliver(next);
  };
  const cancelMessageLongPress = () => {
    if (messageActionTimerRef.current !== undefined) {
      window.clearTimeout(messageActionTimerRef.current);
      messageActionTimerRef.current = undefined;
    }
  };

  const beginMessageLongPress = (message: ChatMessageRecord, event: ReactPointerEvent<HTMLElement>) => {
    if (message.deleted_at || (event.pointerType === "mouse" && event.button !== 0)) return;
    cancelMessageLongPress();
    longPressTriggeredRef.current = false;
    messageActionTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      setActiveMessageActionId(message.id);
      setMessageMenuId(null);
      setReactionPickerId(null);
    }, 520);
  };

  const refreshSelectedMessages = async (conversationId: string) => {
    setRefreshingMessages(true);
    setMessagesLoadFailed(false);
    try {
      const [messageResult, pinResult, savedResult] = await Promise.allSettled([
        api.listChatMessages(branchId, conversationId, { limit: 60 }),
        api.listChatPins(branchId, conversationId),
        api.listSavedChatMessages(branchId, conversationId),
      ]);
      if (selectedIdRef.current !== conversationId) return;
      if (messageResult.status !== "fulfilled") throw messageResult.reason;
      const result = messageResult.value;
      const history = sortChatMessagesChronologically(result.data);
      setMessages(history);
      messageCacheRef.current.set(conversationId, history);
      if (pinResult.status === "fulfilled") setPinnedMessages(pinResult.value.data);
      if (savedResult.status === "fulfilled") setSavedMessages(savedResult.value.data);
      setHasMoreMessages(result.has_more === true);
      setMessageCursor(result.next_cursor ?? null);
      setMessagesLoadFailed(false);
    } catch (cause) {
      if (selectedIdRef.current === conversationId) setMessagesLoadFailed(true);
      handleFailure(cause);
    } finally { setRefreshingMessages(false); }
  };
  const toggleReaction = async (message: ChatMessageRecord, emoji: string) => {
    const conversationId = selectedId;
    if (!conversationId || interactionBusy) return;
    setInteractionBusy(message.id);
    setReactionPickerId(null);
    try {
      const result = await api.toggleChatReaction(branchId, conversationId, message.id, emoji);
      setMessages((current) => current.map((item) =>
        item.id === message.id ? { ...item, reactions: result.data } : item));
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const togglePin = async (message: ChatMessageRecord) => {
    const conversationId = selectedId;
    if (!conversationId || interactionBusy) return;
    setInteractionBusy(message.id);
    try {
      const isPinned = pinnedMessages.some((item) => item.message_id === message.id);
      const result = isPinned
        ? await api.unpinChatMessage(branchId, conversationId, message.id)
        : await api.pinChatMessage(branchId, conversationId, message.id);
      setPinnedMessages(result.data);
      setMessageMenuId(null);
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const toggleSaved = async (message: ChatMessageRecord) => {
    const conversationId = selectedId;
    if (!conversationId || interactionBusy) return;
    setInteractionBusy(message.id);
    try {
      const isSaved = savedMessages.some((item) => item.message_id === message.id);
      const result = isSaved
        ? await api.unsaveChatMessage(branchId, conversationId, message.id)
        : await api.saveChatMessage(branchId, conversationId, message.id);
      setSavedMessages(result.data);
      setMessageMenuId(null);
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const copyMessage = async (message: ChatMessageRecord) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
      await navigator.clipboard.writeText(message.body);
      setMessageMenuId(null);
    } catch { setError("Could not copy this message. Check clipboard permissions and try again."); }
  };

  const saveMessageEdit = async (message: ChatMessageRecord) => {
    const content = editDraft.trim();
    if (!content || Array.from(content).length > 4000 || interactionBusy) return;
    setInteractionBusy(message.id);
    try {
      const result = await api.editChatMessage(branchId, message.conversation_id, message.id, content);
      setMessages((current) => current.map((item) => item.id === message.id
        ? { ...item, ...result.data, reactions: [] } : item));
      setEditingMessageId(null);
      setEditDraft("");
      setMessageMenuId(null);
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const confirmDeleteMessage = async (message: ChatMessageRecord) => {
    if (interactionBusy) return;
    setInteractionBusy(message.id);
    try {
      const result = await api.deleteChatMessage(branchId, message.conversation_id, message.id);
      setMessages((current) => current.map((item) => item.id === message.id ? { ...item, ...result.data } : item));
      setPinnedMessages((current) => current.filter((item) => item.message_id !== message.id));
      setDeleteConfirmationId(null);
      setMessageMenuId(null);
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const forwardMessageTo = async (targetConversationId: string) => {
    const conversationId = selectedId;
    const messageId = forwardingMessageId;
    if (!conversationId || !messageId || interactionBusy) return;
    setInteractionBusy(messageId);
    try {
      await api.forwardChatMessage(branchId, targetConversationId, conversationId, messageId, crypto.randomUUID());
      await refreshConversationList(targetConversationId);
      setInspector(null);
      setForwardingMessageId(null);
      setMessageMenuId(null);
    } catch (cause) { handleFailure(cause); }
    finally { setInteractionBusy(null); }
  };

  const notifyTyping = () => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN && Date.now() - typingSentAtRef.current > 1200) {
      typingSentAtRef.current = Date.now();
      try { socket.send(JSON.stringify({ type: "typing", active: true })); } catch { /* best-effort ephemeral event */ }
    }
    if (typingOffTimerRef.current !== undefined) window.clearTimeout(typingOffTimerRef.current);
    typingOffTimerRef.current = window.setTimeout(() => {
      const current = socketRef.current;
      if (current?.readyState === WebSocket.OPEN) {
        try { current.send(JSON.stringify({ type: "typing", active: false })); } catch { /* best-effort ephemeral event */ }
      }
    }, 1500);
  };
  const insertEmoji = (emoji: string) => {
    const textarea = composerRef.current;
    const start = textarea?.selectionStart ?? draft.length;
    const end = textarea?.selectionEnd ?? draft.length;
    const next = insertEmojiAtSelection(draft, emoji, start, end, 4000);
    setEmojiPickerOpen(false);
    if (!next) {
      setError("This message is at the 4,000-character limit.");
      return;
    }
    setDraft(next.value);
    notifyTyping();
    window.requestAnimationFrame(() => {
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.cursor, next.cursor);
    });
  };
  const onDraftKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "ArrowUp" && !draft) {
      const own = [...messages].reverse().find((item) => item.sender_profile_id === currentProfileId && !item.deleted_at);
      if (own) { event.preventDefault(); setEditingMessageId(own.id); setEditDraft(own.body); }
      return;
    }
    // On touch keyboards Enter is a new line; the Send button sends.
    const touch = window.matchMedia?.("(pointer: coarse)").matches;
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !touch) {
      event.preventDefault();
      void sendMessage();
    }
  };
  const typingName = typingProfileId
    ? people.find((person) => person.id === typingProfileId)?.full_name ?? "A staff member" : null;

  useEffect(() => {
    const textarea = composerRef.current;
    if (!textarea) return;
    textarea.style.height = "0px";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 140)}px`;
    textarea.style.overflowY = textarea.scrollHeight > 140 ? "auto" : "hidden";
  }, [draft, selectedId]);

  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        conversationSearchRef.current?.focus();
      }
      if (event.key === "Escape") {
        setEmojiPickerOpen(false);
        setMessageMenuId(null);
        setReactionPickerId(null);
        setActiveMessageActionId(null);
        setDeleteConfirmationId(null);
        setInspector(null);
        setReplyTarget(null);
        setEditingMessageId(null);
      }
      if (event.key === "Escape" && newChatOpen) setNewChatOpen(false);
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [newChatOpen, emojiPickerOpen]);

  const nameFor = (profileId: string) => profileId === currentProfileId
    ? "You" : people.find((person) => person.id === profileId)?.full_name ?? "Staff member";
  const avatarSeed = (conversation: ChatConversationRecord) => conversation.conversation_type === "direct"
    ? conversation.participant_profile_ids?.find((id) => id !== currentProfileId) ?? conversation.id
    : conversation.id;
  const directPartnerIds = new Set(conversations.filter((item) => item.conversation_type === "direct")
    .flatMap((item) => item.participant_profile_ids ?? []));
  const jumpToMessage = (messageId: string) => {
    const row = messageScrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!row) {
      if (hasMoreMessages && !loadingOlderMessages) void loadOlderMessages();
      return;
    }
    // Side panels cover the thread on smaller screens, so get out of the way.
    if (window.matchMedia?.("(max-width: 1180px)").matches) setInspector(null);
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("is-highlighted");
    void row.offsetWidth;
    row.classList.add("is-highlighted");
  };
  const toggleInspector = (next: Inspector) => setInspector((current) => current === next ? null : next);
  const latestPin = [...pinnedMessages].sort((left, right) => right.pinned_at.localeCompare(left.pinned_at))[0];
  const latestPinMessage = latestPin ? messages.find((item) => item.id === latestPin.message_id) : undefined;
  const searchTerm = threadSearch.trim().toLocaleLowerCase();
  const searchHits = searchTerm
    ? messages.filter((item) => !item.deleted_at && item.body.toLocaleLowerCase().includes(searchTerm)).reverse() : [];
  const referenceList = (entries: Array<{ message_id: string; at: string }>, emptyText: string) => entries.length
    ? entries.map((entry) => {
      const found = messages.find((item) => item.id === entry.message_id);
      return <button type="button" key={entry.message_id} className="cmi-chat-inspector-message is-clickable"
        onClick={() => jumpToMessage(entry.message_id)}>
        <small>{found ? nameFor(found.sender_profile_id) : "Earlier message"}</small>
        <p>{found?.deleted_at ? "This message was removed." : found?.body ?? (hasMoreMessages ? "Tap to load earlier history" : "Message is outside the retained history")}</p>
        <time>{new Date(entry.at).toLocaleString()}</time>
      </button>;
    }) : <p className="cmi-chat-empty-small">{emptyText}</p>;

  return (
    <section className={"cmi-chat-workspace" + (selectedId ? " has-selected-thread" : "") + (inspector ? " has-inspector" : "")} aria-label="PCG Chat">
      <aside className="cmi-chat-sidebar">
        <div className="cmi-chat-sidebar-heading">
          <div>
            <h2>Messages</h2>
            <span className="cmi-chat-sidebar-subtitle">{unreadConversationCount ? `${unreadConversationCount} waiting for you` : "PCG Missions staff"}</span>
          </div>
          {canCreateGroup && <button type="button" className="cmi-chat-new-button" onClick={() => {
            setNewChatOpen((value) => !value); setError(""); setSelectedPeople([]);
            if (!newChatOpen && groupCreateScope === "team") setSelectedTeamId(availableLeaderTeams[0]?.id ?? "");
          }} aria-label={newChatOpen ? "Close group conversation builder" : "Create a group conversation"} title={newChatOpen ? "Close group builder" : "New group"}>
            {newChatOpen ? <X size={18} /> : <Plus size={18} />}<span>{newChatOpen ? "Close" : "New group"}</span>
          </button>}
        </div>
        <div className="cmi-chat-sidebar-tabs" role="tablist" aria-label="Chat navigation">
          <button type="button" role="tab" aria-selected={sidebarMode === "staff"}
            className={sidebarMode === "staff" ? "is-active" : ""}
            onClick={() => { setSidebarMode("staff"); setSelectedId(null); setNewChatOpen(false); }}>
            <Users size={15} /> Staff <span>{people.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={sidebarMode === "chats"}
            className={sidebarMode === "chats" ? "is-active" : ""}
            onClick={() => { setSidebarMode("chats"); setSelectedId(null); setNewChatOpen(false); }}>
            <MessageCircle size={15} /> Chats <span>{conversations.length}</span>
            {unreadConversationCount > 0 && <em>{unreadConversationCount > 99 ? "99+" : unreadConversationCount}</em>}
          </button>
        </div>
        {newChatOpen ? (
          <div className="cmi-chat-create-panel">
            <div className="cmi-chat-create-title"><strong>New conversation</strong><span>Select one person or several for a group.</span></div>
            <label className="cmi-chat-search"><Search size={16} />
              <input ref={conversationSearchRef} value={peopleSearch} onChange={(event) => setPeopleSearch(event.target.value)}
                placeholder="Find a staff member" aria-label="Find a staff member" />
            </label>
            {selectedPeople.length > 0 && (
              <div className="cmi-chat-chips">
                {selectedPeople.map((id) => <button type="button" key={id} onClick={() => togglePerson(id)}
                  aria-label={"Remove " + nameFor(id)}>{nameFor(id)}<X size={12} /></button>)}
              </div>
            )}
            {selectedPeople.length > 1 && canCreateGroup && (
              <>
                {groupCreateScope === "team" && (
                  <label className="cmi-chat-group-name"><span>Team scope</span>
                    <select value={selectedTeamId} onChange={(event) => setSelectedTeamId(event.target.value)}>
                      <option value="">Choose a team you lead</option>
                      {availableLeaderTeams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                    </select>
                  </label>
                )}
                <label className="cmi-chat-group-name"><span>Group name</span>
                  <input value={groupTitle} onChange={(event) => setGroupTitle(event.target.value)}
                    maxLength={100} placeholder="e.g. Welcome Team" />
                </label>
              </>
            )}
            <div className="cmi-chat-people-list">
              {filteredPeople.map((person) => {
                const checked = selectedPeople.includes(person.id);
                return <button type="button" key={person.id}
                  className={"cmi-chat-person-option" + (checked ? " is-selected" : "")}
                  onClick={() => togglePerson(person.id)} aria-pressed={checked}>
                  <ChatAvatar name={person.full_name} seed={person.id} size="sm" />
                  <span className="cmi-chat-person-name">{person.full_name}</span>
                  <span className="cmi-chat-check">{checked ? <Check size={14} /> : null}</span>
                </button>;
              })}
              {!filteredPeople.length && <p className="cmi-chat-empty-small">No matching staff members found.</p>}
            </div>
            <button type="button" className="cmi-chat-create-submit" onClick={() => void createConversation()}
              disabled={!selectedPeople.length || creating || (selectedPeople.length > 1 && !canCreateGroup) ||
                (selectedPeople.length > 1 && groupTitle.trim().length < 2) ||
                (selectedPeople.length > 1 && groupCreateScope === "team" &&
                  (!selectedTeamId || availableLeaderTeams.length === 0))}>
              {creating ? "Creating…" : selectedPeople.length > 1 ? "Create group" : "Open conversation"}
            </button>
            {!canCreateGroup && <p className="cmi-chat-scope-hint">Group creation is limited to authorized administrators, coordinators and team leaders.</p>}
            {canCreateGroup && groupCreateScope === "team" && availableLeaderTeams.length === 0 &&
              <p className="cmi-chat-scope-hint">No active team leadership assignment is available for group creation in this branch.</p>}
          </div>
        ) : sidebarMode === "staff" ? (
          <>
            <label className="cmi-chat-search"><Search size={16} />
              <input ref={conversationSearchRef} value={directorySearch} onChange={(event) => setDirectorySearch(event.target.value)}
                placeholder="Find a staff member" aria-label="Search staff directory" />
              {directorySearch && <button type="button" onClick={() => setDirectorySearch("")} aria-label="Clear staff search"><X size={14} /></button>}
            </label>
            <div className="cmi-chat-staff-list">
              {workspaceLoading ? (
                <div className="cmi-chat-loading-list">
                  {[1, 2, 3, 4, 5].map((item) => <div key={item}><i /><span><b /><em /></span></div>)}
                </div>
              ) : filteredDirectoryPeople.map((person, index) => {
                const letter = person.full_name.charAt(0).toLocaleUpperCase();
                const startsLetter = letter !== filteredDirectoryPeople[index - 1]?.full_name.charAt(0).toLocaleUpperCase();
                return <Fragment key={person.id}>
                  {startsLetter && <div className="cmi-chat-letter" aria-hidden="true">{letter}</div>}
                  <button type="button" className="cmi-chat-staff-person"
                    onClick={() => void openDirectConversation(person.id)}
                    disabled={openingPersonId !== null}
                    aria-label={"Open conversation with " + person.full_name}>
                    <ChatAvatar name={person.full_name} seed={person.id} />
                    <span className="cmi-chat-staff-person-copy">
                      <strong>{person.full_name}</strong>
                      <small>{openingPersonId === person.id ? "Opening…" : directPartnerIds.has(person.id) ? "Continue your conversation" : "Start a conversation"}</small>
                    </span>
                  </button>
                </Fragment>;
              })}
              {!workspaceLoading && filteredDirectoryPeople.length === 0 && (
                <div className="cmi-chat-empty-list"><Users size={22} />
                  <strong>{directorySearch ? "No matching staff" : "No other staff available"}</strong>
                  <p>{directorySearch ? "Try a different name." : "Active staff with Chat access in this branch will appear here."}</p>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <label className="cmi-chat-search"><Search size={16} />
              <input ref={conversationSearchRef} value={conversationSearch} onChange={(event) => setConversationSearch(event.target.value)}
                placeholder="Search conversations" aria-label="Search conversations" />
              {conversationSearch && <button type="button" onClick={() => setConversationSearch("")} aria-label="Clear search"><X size={14} /></button>}
              {!conversationSearch && <kbd className="cmi-chat-search-shortcut">Ctrl K</kbd>}
            </label>
            <div className="cmi-chat-filter-row" role="group" aria-label="Filter conversations">
              {([
                ["all", "All", conversations.length],
                ["unread", "Unread", unreadConversationCount],
                ["groups", "Groups", conversations.filter((item) => item.conversation_type === "group").length],
              ] as const).map(([value, label, count]) => (
                <button type="button" key={value} className={conversationFilter === value ? "is-active" : ""}
                  onClick={() => setConversationFilter(value)} aria-pressed={conversationFilter === value}>
                  {label}<span>{count}</span>
                </button>
              ))}
            </div>
            <p className="cmi-chat-inbox-summary">{conversations.length} {conversations.length === 1 ? "conversation" : "conversations"}, {unreadConversationCount} unread chats</p>
            <div className="cmi-chat-conversation-list">
              {workspaceLoading ? <div className="cmi-chat-loading-list">
                {[1, 2, 3, 4].map((item) => <div key={item}><i /><span><b /><em /></span></div>)}
              </div> : filteredConversations.map((conversation) => {
                const waiting = pending.filter((item) => item.conversationId === conversation.id);
                const unsent = selectedId === conversation.id ? "" : drafts[conversation.id]?.trim();
                return <button type="button" key={conversation.id} data-conversation-id={conversation.id}
                  className={"cmi-chat-conversation" + (selectedId === conversation.id ? " is-active" : "") + (conversation.unread_count > 0 ? " is-unread" : "")}
                  onClick={() => { setSidebarMode("chats"); setSelectedId(conversation.id); setError(""); }}>
                  <ChatAvatar name={conversationName(conversation)} seed={avatarSeed(conversation)} group={conversation.conversation_type === "group"} />
                  <span className="cmi-chat-conversation-copy">
                    <span className="cmi-chat-conversation-top"><strong>{conversationName(conversation)}</strong>
                      <time>{conversationTime(conversation.last_message_at || conversation.created_at)}</time></span>
                    <span className="cmi-chat-conversation-bottom">
                      {waiting.some((item) => item.failure) ? <span className="is-alert">Message not sent</span>
                        : unsent ? <span><b>Draft:</b> {unsent}</span>
                        : <span>{conversationPreview(conversation, currentProfileId, nameFor)}</span>}
                      {conversation.unread_count > 0 && <em aria-label={conversation.unread_count + " unread"}>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</em>}
                    </span>
                  </span>
                </button>;
              })}
              {!workspaceLoading && filteredConversations.length === 0 && (
                <div className="cmi-chat-empty-list"><MessageCircle size={22} />
                  <strong>{conversationsLoadFailed ? "Conversations temporarily unavailable" : conversationSearch ? "No matches" : conversationFilter === "unread" ? "You're all caught up" : conversationFilter === "groups" ? "No group conversations" : "No conversations yet"}</strong>
                  <p>{conversationsLoadFailed ? "Your chat inbox could not be refreshed. This does not mean your conversations or unread messages were deleted." : conversationSearch ? "Try another name." : conversationFilter === "unread" ? "New messages will appear here when someone reaches out." : conversationFilter === "groups" ? "Group conversations you belong to will appear here." : "Start a private conversation with a member of staff."}</p>
                  {conversationsLoadFailed ? <button type="button" onClick={() => { setWorkspaceLoading(true); void refreshConversations().catch(handleFailure).finally(() => setWorkspaceLoading(false)); }}>Try again</button> : !conversationSearch && conversationFilter === "all" && <button type="button" onClick={() => setSidebarMode("staff")}>Choose a colleague</button>}
                </div>
              )}
            </div>
          </>
        )}
        <div className="cmi-chat-sidebar-footer"><ShieldCheck size={14} /><span>Staff only, within your branch and role</span></div>
      </aside>

      <main className="cmi-chat-thread">
        {selectedConversation ? <>
          <header className="cmi-chat-thread-header">
            <button type="button" className="cmi-chat-back" onClick={() => setSelectedId(null)}
              aria-label="Back to conversations" title="Back to inbox"><ArrowLeft size={20} /></button>
            <button type="button" className="cmi-chat-thread-identity" onClick={() => toggleInspector("details")}
              aria-label={"Details for " + conversationName(selectedConversation)}>
              <ChatAvatar name={conversationName(selectedConversation)} seed={avatarSeed(selectedConversation)}
                group={selectedConversation.conversation_type === "group"} />
              <span className="cmi-chat-thread-heading">
                <strong>{conversationName(selectedConversation)}</strong>
                <span className="cmi-chat-thread-meta">
                  {typingName ? <span className="cmi-chat-thread-typing">{selectedConversation.conversation_type === "group" ? typingName.split(" ")[0] + " is typing…" : "typing…"}</span> : <>
                    <span className="cmi-chat-thread-kind">{selectedConversation.conversation_type === "group" ? "Group conversation" : "Direct message"}</span>
                    <span className="cmi-chat-thread-scope">{selectedConversation.conversation_type === "group" ? selectedConversation.member_count + " members" : "Staff-only"}</span>
                  </>}
                </span>
              </span>
            </button>
            <div className={"cmi-chat-connection is-" + socketStatus} title={"Live connection: " + socketStatus}
              aria-label={"Live connection: " + socketStatus} aria-live="polite">
              <i /><span>{socketStatus === "connected" ? "Live" : socketStatus === "connecting" ? "Connecting" : socketStatus === "reconnecting" ? "Reconnecting" : "Offline"}</span>
            </div>
            <div className="cmi-chat-thread-tools">
              <button type="button" className={"cmi-chat-icon-action" + (inspector === "search" ? " is-active" : "")}
                onClick={() => toggleInspector("search")} aria-label="Search this conversation"
                aria-expanded={inspector === "search"} title="Search"><Search size={18} /></button>
              <button type="button" className={"cmi-chat-icon-action cmi-chat-wide-action" + (inspector === "pins" ? " is-active" : "")}
                onClick={() => toggleInspector("pins")} aria-label="Pinned messages" aria-expanded={inspector === "pins"} title="Pinned messages">
                <Pin size={18} />{pinnedMessages.length > 0 && <span className="cmi-chat-tool-count">{pinnedMessages.length}</span>}
              </button>
              <button type="button" className={"cmi-chat-icon-action cmi-chat-wide-action" + (inspector === "saved" ? " is-active" : "")}
                onClick={() => toggleInspector("saved")} aria-label="Saved messages" aria-expanded={inspector === "saved"} title="Saved messages">
                <Bookmark size={18} />
              </button>
              <button type="button" className={"cmi-chat-icon-action cmi-chat-details-action" + (inspector === "details" ? " is-active" : "")}
                onClick={() => toggleInspector("details")} aria-label="Conversation details" aria-expanded={inspector === "details"} title="Details">
                <Info size={18} />
              </button>
            </div>
          </header>
          {socketStatus !== "connected" && socketStatus !== "connecting" &&
            <div className="cmi-chat-offline" role="status">Live updates are paused. Missed messages will load when the connection returns.</div>}
          {latestPin && !messagesLoading && (
            <button type="button" className="cmi-chat-pinned-strip" onClick={() => latestPinMessage ? jumpToMessage(latestPin.message_id) : setInspector("pins")}>
              <Pin size={14} />
              <span>{latestPinMessage?.body ?? "A pinned message from earlier in this conversation"}</span>
            </button>
          )}
          <div className="cmi-chat-message-scroll" ref={messageScrollRef} aria-label="Messages" role="log"
            onScroll={(event) => {
              const view = event.currentTarget;
              const near = view.scrollHeight - view.scrollTop - view.clientHeight < 90;
              atBottomRef.current = near;
              setAtBottom(near);
              if (near) setNewBelow(0);
            }}
            onClick={(event) => {
              const target = event.target;
              if (!(target instanceof Element)) return;
              const messageRow = target.closest("[data-message-id]");
              const clickedMessageId = messageRow?.getAttribute("data-message-id") ?? null;
              if (longPressTriggeredRef.current) {
                longPressTriggeredRef.current = false;
                if (clickedMessageId === activeMessageActionId) return;
              }
              if (clickedMessageId !== activeMessageActionId) setActiveMessageActionId(null);
              if (!target.closest(".cmi-chat-message-actions, .cmi-chat-message-menu, .cmi-chat-inline-reaction-picker")) {
                setMessageMenuId(null);
                setReactionPickerId(null);
              }
            }}>
            <div className="cmi-chat-message-column">
              {hasMoreMessages && !messagesLoading && (
                <button type="button" className="cmi-chat-load-older"
                  onClick={() => void loadOlderMessages()} disabled={loadingOlderMessages}>
                  {loadingOlderMessages ? "Loading earlier messages…" : "Load earlier messages"}
                </button>
              )}
              {messagesLoading && messages.length === 0 ? <div className="cmi-chat-message-loading" aria-label="Loading messages"><i /><i /><i /></div> : messages.length === 0 && !pendingHere.length ? (
                <div className="cmi-chat-no-messages">
                  <ChatAvatar name={conversationName(selectedConversation)} seed={avatarSeed(selectedConversation)}
                    group={selectedConversation.conversation_type === "group"} size="lg" />
                  <strong>{messagesLoadFailed ? "Messages are temporarily unavailable" : "No messages yet"}</strong>
                  <span>{messagesLoadFailed ? "Your conversation has not been cleared. Check your connection and try again." : "Say hello to start the conversation."}</span>
                  {messagesLoadFailed ? <button type="button" onClick={() => { if (selectedId) void refreshSelectedMessages(selectedId); }} disabled={refreshingMessages}>{refreshingMessages ? "Reconnecting…" : "Try again"}</button> : <button type="button" onClick={() => { setDraft("Hello 👋"); composerRef.current?.focus(); }}>Write “Hello 👋”</button>}
                </div>
              ) : messages.map((message, index) => {
                const ownMessage = message.sender_profile_id === currentProfileId;
                const senderName = nameFor(message.sender_profile_id);
                const previous = messages[index - 1];
                const startsNewDay = !previous ||
                  new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString();
                const elapsed = previous ? Date.parse(message.created_at) - Date.parse(previous.created_at) : Number.NaN;
                const grouped = Boolean(previous && !startsNewDay && message.id !== unreadStartId &&
                  previous.sender_profile_id === message.sender_profile_id &&
                  Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= 5 * 60 * 1000);
                const next = messages[index + 1];
                const endsGroup = !next || next.sender_profile_id !== message.sender_profile_id || next.id === unreadStartId ||
                  Date.parse(next.created_at) - Date.parse(message.created_at) > 5 * 60 * 1000 ||
                  new Date(next.created_at).toDateString() !== new Date(message.created_at).toDateString();
                const replyMessage = message.reply_to_message_id
                  ? messages.find((item) => item.id === message.reply_to_message_id) : null;
                const reactionGroups = Array.from(new Set((message.reactions ?? []).map((item) => item.emoji)))
                  .map((emoji) => ({ emoji, records: (message.reactions ?? []).filter((item) => item.emoji === emoji) }));
                const pinned = pinnedMessages.some((item) => item.message_id === message.id);
                const saved = savedMessages.some((item) => item.message_id === message.id);
                const replyCount = messages.filter((item) => item.reply_to_message_id === message.id).length;
                const canPin = selectedConversation.conversation_type === "direct" ||
                  selectedConversation.member_role === "owner" || selectedConversation.member_role === "admin";
                const jumbo = !message.deleted_at && !message.reply_to_message_id && isEmojiOnly(message.body);
                const showAuthor = !ownMessage && selectedConversation.conversation_type === "group";
                return <Fragment key={message.id}>
                  {startsNewDay && <div className="cmi-chat-day-divider"><span>{messageDayLabel(message.created_at)}</span></div>}
                  {message.id === unreadStartId && <div className="cmi-chat-unread-divider"><span>New messages</span></div>}
                  <article data-message-id={message.id}
                    tabIndex={0}
                    aria-label={`Message from ${senderName} at ${messageTime(message.created_at)}. Press Shift+F10 or the context-menu key for message actions.`}
                    onKeyDown={(event) => {
                      if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && !message.deleted_at) {
                        event.preventDefault();
                        setActiveMessageActionId(message.id);
                        setMessageMenuId(null);
                        setReactionPickerId(null);
                      }
                    }}
                    onPointerDown={(event) => beginMessageLongPress(message, event)}
                    onPointerUp={cancelMessageLongPress}
                    onPointerCancel={cancelMessageLongPress}
                    onPointerLeave={cancelMessageLongPress}
                    onContextMenu={(event) => {
                      if (!message.deleted_at) {
                        event.preventDefault();
                        setActiveMessageActionId(message.id);
                        setMessageMenuId(null);
                        setReactionPickerId(null);
                      }
                    }}
                    className={"cmi-chat-message-row" + (ownMessage ? " is-own" : "") + (grouped ? " is-grouped" : "") +
                      (endsGroup ? " ends-group" : "") + (showAuthor ? " has-author" : "") + (activeMessageActionId === message.id ? " has-message-actions" : "")}>
                    {showAuthor && (endsGroup
                      ? <ChatAvatar name={senderName} seed={message.sender_profile_id} size="sm" />
                      : <span className="cmi-chat-avatar-space" />)}
                    <div className="cmi-chat-message-content">
                      {editingMessageId === message.id ? (
                        <div className="cmi-chat-edit-form">
                          <textarea aria-label="Edit message" value={editDraft}
                            onChange={(event) => setEditDraft(event.target.value)} maxLength={4000} autoFocus />
                          <div>
                            <button type="button" onClick={() => { setEditingMessageId(null); setEditDraft(""); }}>Cancel</button>
                            <button type="button" className="is-primary" disabled={!editDraft.trim() || interactionBusy === message.id}
                              onClick={() => void saveMessageEdit(message)}>{interactionBusy === message.id ? "Saving…" : "Save edit"}</button>
                          </div>
                        </div>
                      ) : (
                        <div className={"cmi-chat-bubble" + (message.deleted_at ? " is-deleted" : "") + (jumbo ? " is-jumbo" : "")}>
                          {showAuthor && !grouped && <span className="cmi-chat-message-sender">{senderName}</span>}
                          {message.reply_to_message_id && (
                            <button type="button" className="cmi-chat-reply-reference"
                              onClick={() => jumpToMessage(message.reply_to_message_id as string)}
                              aria-label="Show the original message">
                              <b>{replyMessage ? nameFor(replyMessage.sender_profile_id) : "Earlier message"}</b>
                              <span>{replyMessage?.deleted_at ? "Original message was removed" : replyMessage?.body?.slice(0, 110) ?? "Load it from history"}</span>
                            </button>
                          )}
                          <p>{message.deleted_at ? "This message was removed." : <ChatText body={message.body} />}</p>
                          <span className="cmi-chat-message-meta">
                            {pinned && !message.deleted_at && <Pin size={11} aria-label="Pinned" />}
                            {saved && !message.deleted_at && <Bookmark size={11} aria-label="Saved" />}
                            {message.edited_at && !message.deleted_at && <span>edited</span>}
                            <time dateTime={message.created_at}>{messageTime(message.created_at)}</time>
                            {ownMessage && !message.deleted_at && <Check size={13} aria-label="Sent" />}
                          </span>
                        </div>
                      )}
                      {!message.deleted_at && (reactionGroups.length > 0 || replyCount > 0) && (
                        <div className="cmi-chat-reaction-list">
                          {reactionGroups.map(({ emoji, records }) => (
                            <button type="button" key={emoji}
                              className={"cmi-chat-reaction-chip" + (records.some((item) => item.profile_id === currentProfileId) ? " is-own" : "")}
                              aria-pressed={records.some((item) => item.profile_id === currentProfileId)}
                              onClick={() => void toggleReaction(message, emoji)}
                              title={records.map((item) => nameFor(item.profile_id)).join(", ")}>
                              <span>{emoji}</span><small>{records.length}</small>
                            </button>
                          ))}
                          {replyCount > 0 && (
                            <button type="button" className="cmi-chat-thread-count"
                              onClick={() => { setThreadRootId(message.id); setInspector("thread"); }}>
                              <Reply size={12} /> {replyCount} {replyCount === 1 ? "reply" : "replies"}
                            </button>
                          )}
                        </div>
                      )}
                      {!message.deleted_at && activeMessageActionId === message.id && (
                        <div className="cmi-chat-message-actions" role="toolbar" aria-label="Message actions">
                          <button type="button" onClick={() => { setReplyTarget(message); setActiveMessageActionId(null); composerRef.current?.focus(); }}
                            aria-label="Reply to message" title="Reply"><Reply size={16} /></button>
                          <button type="button" onClick={() => { setReactionPickerId((current) => current === message.id ? null : message.id); setMessageMenuId(null); }}
                            aria-label="Add a reaction" aria-expanded={reactionPickerId === message.id} title="React"><Smile size={16} /></button>
                          <button type="button" onClick={() => { setMessageMenuId((current) => current === message.id ? null : message.id); setReactionPickerId(null); }}
                            aria-label="More message actions" aria-expanded={messageMenuId === message.id} title="More"><MoreHorizontal size={17} /></button>
                        </div>
                      )}
                      {reactionPickerId === message.id && !message.deleted_at && (
                        <div className="cmi-chat-inline-reaction-picker" role="group" aria-label="Choose a reaction">
                          {CHAT_EMOJI_OPTIONS.slice(0, 12).map(({ emoji, label }) => (
                            <button type="button" key={label} onClick={() => void toggleReaction(message, emoji)}
                              aria-label={"React with " + label} title={label}>{emoji}</button>
                          ))}
                        </div>
                      )}
                      {messageMenuId === message.id && !message.deleted_at && (
                        <div className="cmi-chat-message-menu" role="group" aria-label="More message actions">
                          <button type="button" onClick={() => void copyMessage(message)}><Copy size={15} />Copy message</button>
                          <button type="button" onClick={() => void toggleSaved(message)}><Bookmark size={15} />{saved ? "Remove saved message" : "Save message"}</button>
                          {canPin && <button type="button" onClick={() => void togglePin(message)}><Pin size={15} />{pinned ? "Unpin message" : "Pin message"}</button>}
                          <button type="button" onClick={() => { setForwardingMessageId(message.id); setInspector("forward"); setMessageMenuId(null); }}><Forward size={15} />Forward message</button>
                          {ownMessage && <button type="button" onClick={() => { setEditingMessageId(message.id); setEditDraft(message.body); setMessageMenuId(null); }}><Pencil size={15} />Edit message</button>}
                          {ownMessage && (deleteConfirmationId === message.id ? (
                            <div className="cmi-chat-delete-confirm">
                              <span>Delete this message for everyone?</span>
                              <button type="button" onClick={() => setDeleteConfirmationId(null)}>Keep</button>
                              <button type="button" className="is-danger" disabled={interactionBusy === message.id}
                                onClick={() => void confirmDeleteMessage(message)}>{interactionBusy === message.id ? "Deleting…" : "Delete"}</button>
                            </div>
                          ) : <button type="button" className="is-danger" onClick={() => setDeleteConfirmationId(message.id)}><Trash2 size={15} />Delete message</button>)}
                        </div>
                      )}
                    </div>
                  </article>
                </Fragment>;
              })}
              {pendingHere.map((item) => (
                <div key={item.key} className={"cmi-chat-message-row is-own ends-group is-pending" + (item.failure ? " is-failed" : "")}>
                  <div className="cmi-chat-message-content">
                    <div className="cmi-chat-bubble">
                      <p><ChatText body={item.body} /></p>
                      <span className="cmi-chat-message-meta">
                        <time>{messageTime(item.createdAt)}</time>
                        {!item.failure && <Clock3 size={12} aria-label="Sending" />}
                      </span>
                    </div>
                    {item.failure && (
                      <div className="cmi-chat-send-failure" role="alert">
                        <span>Not sent. {item.failure}</span>
                        <button type="button" onClick={() => retryMessage(item)}>Try again</button>
                        <button type="button" onClick={() => setPending((current) => current.filter((entry) => entry.key !== item.key))}>Discard</button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {typingName && <div className="cmi-chat-typing" aria-label={typingName + " is typing"}><span /><span /><span /></div>}
            </div>
          </div>
          {inspector && (
            <aside className="cmi-chat-inspector" aria-label={INSPECTOR_TITLES[inspector]}>
              <header>
                <strong>{INSPECTOR_TITLES[inspector]}</strong>
                <button type="button" onClick={() => { setInspector(null); setForwardingMessageId(null); }}
                  aria-label="Close panel"><X size={18} /></button>
              </header>
              <div className="cmi-chat-inspector-content">
                {inspector === "thread" && (() => {
                  const root = messages.find((item) => item.id === threadRootId);
                  const replies = messages.filter((item) => item.reply_to_message_id === threadRootId);
                  return root ? <>
                    <div className="cmi-chat-inspector-message is-root">
                      <small>{nameFor(root.sender_profile_id)}</small>
                      <p>{root.deleted_at ? "This message was removed." : root.body}</p>
                      <time>{messageTime(root.created_at)}</time>
                    </div>
                    <div className="cmi-chat-inspector-subheading">{replies.length} {replies.length === 1 ? "reply" : "replies"} loaded</div>
                    {replies.map((reply) => (
                      <div key={reply.id} className="cmi-chat-inspector-message">
                        <small>{nameFor(reply.sender_profile_id)}</small>
                        <p>{reply.deleted_at ? "This message was removed." : reply.body}</p>
                        <time>{messageTime(reply.created_at)}</time>
                      </div>
                    ))}
                    <button type="button" className="cmi-chat-inspector-primary"
                      onClick={() => { setReplyTarget(root); setInspector(null); composerRef.current?.focus(); }}>
                      <Reply size={15} /> Reply to thread
                    </button>
                  </> : <>
                    <p className="cmi-chat-empty-small">This message is outside the recent history.</p>
                    <button type="button" className="cmi-chat-inspector-primary"
                      onClick={() => void loadOlderMessages()} disabled={!hasMoreMessages || loadingOlderMessages}>
                      {loadingOlderMessages ? "Loading earlier messages…" : hasMoreMessages ? "Load earlier messages" : "No earlier messages"}
                    </button>
                  </>;
                })()}
                {inspector === "pins" && referenceList(pinnedMessages.map((pin) => ({ message_id: pin.message_id, at: pin.pinned_at })), "No pinned messages yet. Pin one to keep it in view for everyone here.")}
                {inspector === "saved" && referenceList(savedMessages.map((entry) => ({ message_id: entry.message_id, at: entry.saved_at })), "Save a message to keep it easy to find later.")}
                {inspector === "search" && <>
                  <label className="cmi-chat-search"><Search size={16} />
                    <input autoFocus value={threadSearch} onChange={(event) => setThreadSearch(event.target.value)}
                      placeholder="Find words" aria-label="Find words in this conversation" />
                  </label>
                  {searchTerm && <p className="cmi-chat-inspector-subheading">{searchHits.length} {searchHits.length === 1 ? "match" : "matches"} in loaded messages</p>}
                  {searchTerm && referenceList(searchHits.map((item) => ({ message_id: item.id, at: item.created_at })), "Nothing in the loaded messages.")}
                  {hasMoreMessages && <button type="button" className="cmi-chat-inspector-primary"
                    onClick={() => void loadOlderMessages()} disabled={loadingOlderMessages}>
                    {loadingOlderMessages ? "Loading earlier messages…" : "Load earlier messages"}</button>}
                </>}
                {inspector === "details" && <>
                  <div className="cmi-chat-details-identity">
                    <ChatAvatar name={conversationName(selectedConversation)} seed={avatarSeed(selectedConversation)}
                      group={selectedConversation.conversation_type === "group"} size="lg" />
                    <strong>{conversationName(selectedConversation)}</strong>
                    {selectedConversation.description && <p>{selectedConversation.description}</p>}
                  </div>
                  <div className="cmi-chat-details-links">
                    <button type="button" onClick={() => setInspector("pins")}><Pin size={16} />Pinned messages<span>{pinnedMessages.length}</span></button>
                    <button type="button" onClick={() => setInspector("saved")}><Bookmark size={16} />Saved messages<span>{savedMessages.length}</span></button>
                  </div>
                  <p className="cmi-chat-inspector-subheading">{selectedConversation.member_count} members</p>
                  <ul className="cmi-chat-member-list">
                    {(selectedConversation.participant_profile_ids ?? []).map((id) => (
                      <li key={id}><ChatAvatar name={id === currentProfileId ? "You" : nameFor(id)} seed={id} size="sm" /><span>{nameFor(id)}</span></li>
                    ))}
                  </ul>
                  <button type="button" className="cmi-chat-inspector-primary" onClick={() => void refreshSelectedMessages(selectedConversation.id)}
                    disabled={refreshingMessages}>
                    <RefreshCw size={15} className={refreshingMessages ? "is-spinning" : undefined} />
                    {refreshingMessages ? "Refreshing…" : "Refresh messages"}
                  </button>
                </>}
                {inspector === "forward" && (
                  <>
                    <p className="cmi-chat-forward-note">Choose a conversation you belong to. Access is checked again before it is sent.</p>
                    {conversations.filter((item) => item.id !== selectedId).map((conversation) => (
                      <button key={conversation.id} type="button" className="cmi-chat-forward-target"
                        disabled={interactionBusy === forwardingMessageId}
                        onClick={() => void forwardMessageTo(conversation.id)}>
                        <ChatAvatar name={conversationName(conversation)} seed={avatarSeed(conversation)}
                          group={conversation.conversation_type === "group"} size="sm" />
                        <span>{conversationName(conversation)}</span><Forward size={14} />
                      </button>
                    ))}
                  </>
                )}
              </div>
            </aside>
          )}
          <form className="cmi-chat-composer" onSubmit={(event) => void sendMessage(event)} aria-label="Send a message">
            {!atBottom && !activeMessageActionId && (
              <button type="button" className="cmi-chat-jump" onClick={() => scrollToLatest()}>
                <ArrowDown size={16} />{newBelow > 0 ? `${newBelow} new` : "Latest"}
              </button>
            )}
            {replyTarget && (
              <div className="cmi-chat-reply-composer">
                <Reply size={16} />
                <span><strong>Replying to {replyTarget.sender_profile_id === currentProfileId ? "your message" : nameFor(replyTarget.sender_profile_id)}</strong>
                  <small>{replyTarget.body.slice(0, 100)}</small></span>
                <button type="button" onClick={() => setReplyTarget(null)} aria-label="Cancel reply"><X size={16} /></button>
              </div>
            )}
            <div className="cmi-chat-composer-bar">
              <div className="cmi-chat-emoji-anchor">
                <button type="button" className="cmi-chat-emoji-trigger"
                  onClick={() => setEmojiPickerOpen((open) => !open)}
                  aria-label="Insert emoji" aria-expanded={emojiPickerOpen}
                  aria-controls="cmi-chat-emoji-picker" title="Insert emoji">
                  <Smile size={21} />
                </button>
                {emojiPickerOpen && (
                  <div className="cmi-chat-emoji-picker" id="cmi-chat-emoji-picker" role="group" aria-label="Choose an emoji">
                    <div className="cmi-chat-emoji-grid">
                      {CHAT_EMOJI_OPTIONS.map(({ emoji, label }) => (
                        <button type="button" key={label} onClick={() => insertEmoji(emoji)}
                          aria-label={`Insert ${label} emoji`} title={label}>{emoji}</button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <textarea ref={composerRef} value={draft} onChange={(event) => { setDraft(event.target.value); notifyTyping(); }}
                onKeyDown={onDraftKeyDown} maxLength={4000} rows={1} placeholder="Write a message…"
                aria-label="Write a message" />
              <button type="submit" className="cmi-chat-send" disabled={!draft.trim()}><Send size={18} /><span>Send</span></button>
            </div>
            <div className="cmi-chat-composer-hint">
              <span>Enter to send, Shift + Enter for a new line. Right-click a message for actions.</span>
              {draft.length > 3500 && <small>{draft.length}/4000</small>}
            </div>
          </form>
        </> : <div className="cmi-chat-welcome">
          <div className="cmi-chat-welcome-weave" aria-hidden="true" />
          <h2>Select a colleague to start</h2>
          <p>Choose someone from the Staff list, or open Chats to pick up where you left off.</p>
          {canCreateGroup && <button type="button" onClick={() => {
            setSidebarMode("staff");
            setNewChatOpen(true);
            setSelectedPeople([]);
            if (groupCreateScope === "team") setSelectedTeamId(availableLeaderTeams[0]?.id ?? "");
          }}><Plus size={16} /> Create a group</button>}
        </div>}
        {error && <div className="cmi-chat-error" role="alert"><span>{error}</span><button type="button" onClick={() => setError("")} aria-label="Dismiss error"><X size={15} /></button></div>}
      </main>
    </section>
  );
}
