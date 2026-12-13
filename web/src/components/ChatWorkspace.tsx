import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowLeft, Bookmark, Check, Circle, Copy, Forward, MessageCircle, MoreHorizontal, Pencil, Pin, Plus, RefreshCw, Reply, Search, Send, ShieldCheck, Smile, Trash2, Users, X } from "lucide-react";
import { CmiApiClient, CmiApiError, type ChatConversationRecord, type ChatMessageRecord, type ChatPersonRecord, type ChatPinnedMessage, type ChatSavedMessage, type TeamRecord } from "../lib/cmi-api";
import { orderChatMessages } from "../lib/chat-message-order";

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
function initials(value: string): string {
  return value.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "PC";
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
  const [people, setPeople] = useState<ChatPersonRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("staff");
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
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
  const [sending, setSending] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [messageActionsId, setMessageActionsId] = useState<string | null>(null);
  const [messageMenuId, setMessageMenuId] = useState<string | null>(null);
  const [reactionPickerId, setReactionPickerId] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ChatMessageRecord | null>(null);
  const [threadRootId, setThreadRootId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [forwardingMessageId, setForwardingMessageId] = useState<string | null>(null);
  const [inspector, setInspector] = useState<"thread" | "pins" | "saved" | "forward" | null>(null);
  const [pinnedMessages, setPinnedMessages] = useState<ChatPinnedMessage[]>([]);
  const [savedMessages, setSavedMessages] = useState<ChatSavedMessage[]>([]);
  const [interactionBusy, setInteractionBusy] = useState<string | null>(null);
  const [refreshingMessages, setRefreshingMessages] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [socketStatus, setSocketStatus] = useState<SocketStatus>("connecting");
  const [typingProfileId, setTypingProfileId] = useState<string | null>(null);
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const prependScrollRef = useRef<{ height: number; top: number } | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const typingTimerRef = useRef<number | undefined>(undefined);
  const typingOffTimerRef = useRef<number | undefined>(undefined);
  const messageLongPressTimerRef = useRef<number | null>(null);
  const messageLongPressStartRef = useRef<{ x: number; y: number } | null>(null);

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
    setMessageActionsId(null);
    setMessageMenuId(null);
    setReactionPickerId(null);
    setReplyTarget(null);
    setThreadRootId(null);
    setEditingMessageId(null);
    setEditDraft("");
    setDeleteConfirmationId(null);
    setForwardingMessageId(null);
    setInspector(null);
    return () => {
      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
      messageLongPressTimerRef.current = null;
      messageLongPressStartRef.current = null;
    };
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
    const [conversationResult, peopleResult] = await Promise.all([
      api.listChatConversations(branchId), api.listChatPeople(branchId),
    ]);
    setConversations(conversationResult.data);
    setPeople(peopleResult.data);
    setSelectedId((current) => resolveChatSelection(preferId, current, conversationResult.data));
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
    Promise.all([api.listChatConversations(branchId), api.listChatPeople(branchId)])
      .then(([conversationResult, peopleResult]) => {
        if (!active) return;
        setConversations(conversationResult.data);
        setPeople(peopleResult.data);
        setSelectedId((current) => resolveChatSelection(undefined, current, conversationResult.data));
      })
      .catch((cause) => { if (active) handleFailure(cause); })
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
    setMessages([]);
    setHasMoreMessages(false);
    setMessageCursor(null);
    setMessagesLoading(true);
    Promise.all([
      api.listChatMessages(branchId, selectedId, { limit: 60 }),
      api.listChatPins(branchId, selectedId),
      api.listSavedChatMessages(branchId, selectedId),
    ]).then(async ([result, pins, saved]) => {
        if (!active) return;
        setPinnedMessages(pins.data);
        setSavedMessages(saved.data);
        setMessages(orderChatMessages(result.data));
        setHasMoreMessages(result.has_more === true);
        setMessageCursor(result.next_cursor ?? null);
        const lastMessage = result.data[result.data.length - 1];
        if (lastMessage) {
          void api.markChatRead(branchId, selectedId, lastMessage.id)
            .then(() => { if (active) return refreshConversationList(selectedId); })
            .catch((cause) => { if (active && cause instanceof CmiApiError && cause.status === 401) onSessionExpired(); });
        }
      })
      .catch((cause) => { if (active) handleFailure(cause); })
      .finally(() => { if (active) setMessagesLoading(false); });
    return () => { active = false; };
  }, [api, branchId, selectedId, handleFailure, onSessionExpired, refreshConversationList]);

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
                setMessages((current) => orderChatMessages(
                  current.some((item) => item.id === incoming.id)
                    ? current
                    : [...current, incoming],
                ).slice(-200));
                void api.markChatRead(branchId, selectedId, incoming.id)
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

  useEffect(() => {
    const container = messageScrollRef.current;
    const previous = prependScrollRef.current;
    if (container && previous) {
      container.scrollTop = previous.top + (container.scrollHeight - previous.height);
      prependScrollRef.current = null;
    } else {
      endOfMessagesRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, selectedId]);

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
        return orderChatMessages([...result.data.filter((message) => !existing.has(message.id)), ...current]);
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
    return conversations.filter((item) => {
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
    if (!conversationId || !content || sending) return;
    setSending(true);
    setError("");
    let sent = false;
    try {
      const result = await api.sendChatMessage(
        branchId, conversationId, content, crypto.randomUUID(), replyTarget?.id ?? null,
      );
      sent = true;
      setDrafts((current) => ({ ...current, [conversationId]: "" }));
      setReplyTarget(null);
      if (selectedIdRef.current === conversationId) {
        setMessages((current) => orderChatMessages(
          current.some((item) => item.id === result.data.id)
            ? current
            : [...current, result.data],
        ));
      }
    } catch (cause) { handleFailure(cause); }
    finally { setSending(false); }
    // The message is committed and rendered; refresh the inbox preview without blocking the composer.
    if (sent) void refreshConversationList().catch(handleFailure);
  };
  const refreshSelectedMessages = async (conversationId: string) => {
    setRefreshingMessages(true);
    try {
      const [result, pins, saved] = await Promise.all([
        api.listChatMessages(branchId, conversationId, { limit: 60 }),
        api.listChatPins(branchId, conversationId),
        api.listSavedChatMessages(branchId, conversationId),
      ]);
      if (selectedIdRef.current !== conversationId) return;
      setMessages(orderChatMessages(result.data));
      setPinnedMessages(pins.data);
      setSavedMessages(saved.data);
      setHasMoreMessages(result.has_more === true);
      setMessageCursor(result.next_cursor ?? null);
    } catch (cause) { handleFailure(cause); }
    finally { setRefreshingMessages(false); }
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
    if (socket?.readyState === WebSocket.OPEN) {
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
    if (event.key === "Enter" && !event.shiftKey) {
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
    textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`;
    textarea.style.overflowY = textarea.scrollHeight > 120 ? "auto" : "hidden";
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
        setDeleteConfirmationId(null);
        setInspector(null);
        setReplyTarget(null);
      }
      if (event.key === "Escape" && newChatOpen) setNewChatOpen(false);
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [newChatOpen, emojiPickerOpen]);

  return (
    <section className={"cmi-chat-workspace" + (selectedId ? " has-selected-thread" : "")} aria-label="PCG Chat">
      <aside className="cmi-chat-sidebar">
        <div className="cmi-chat-sidebar-heading">
          <div className="cmi-chat-brand-lockup"><span className="cmi-chat-brand-mark"><MessageCircle size={18} /></span><span><p className="cmi-chat-eyebrow">PCG MISSIONS</p><h2>Messages</h2></span></div>
          <span className="cmi-chat-sidebar-subtitle">{sidebarMode === "staff" ? "Staff directory" : "Your conversations"}</span>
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
        {sidebarMode === "chats" && !newChatOpen && (
          <div className="cmi-chat-inbox-summary"><span>{conversations.length} {conversations.length === 1 ? "conversation" : "conversations"}</span><span>{unreadConversationCount} unread chats</span></div>
        )}
        {newChatOpen ? (
          <div className="cmi-chat-create-panel">
            <div className="cmi-chat-create-title"><strong>New conversation</strong><span>Select one person or several for a group.</span></div>
            <label className="cmi-chat-search"><Search size={16} />
              <input ref={conversationSearchRef} value={peopleSearch} onChange={(event) => setPeopleSearch(event.target.value)}
                placeholder="Find a staff member" aria-label="Find a staff member" />
            </label>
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
                  <span className="cmi-chat-avatar">{initials(person.full_name)}</span>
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
            <div className="cmi-chat-list-caption"><span>AVAILABLE STAFF</span><span>{filteredDirectoryPeople.length} shown</span></div>
            <div className="cmi-chat-staff-list">
              {workspaceLoading ? (
                <div className="cmi-chat-loading-list">
                  {[1, 2, 3, 4, 5].map((item) => <div key={item}><i /><span><b /><em /></span></div>)}
                </div>
              ) : filteredDirectoryPeople.map((person) => (
                <button type="button" key={person.id}
                  className="cmi-chat-staff-person"
                  onClick={() => void openDirectConversation(person.id)}
                  disabled={openingPersonId !== null}
                  aria-label={"Open conversation with " + person.full_name}>
                  <span className="cmi-chat-avatar">{initials(person.full_name)}</span>
                  <span className="cmi-chat-staff-person-copy">
                    <strong>{person.full_name}</strong>
                    <small>Available on Chat</small>
                  </span>
                  <span className="cmi-chat-staff-person-action">
                    {openingPersonId === person.id ? "Opening…" : <MessageCircle size={16} />}
                  </span>
                </button>
              ))}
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
                ["unread", "Unread", conversations.filter((item) => item.unread_count > 0).length],
                ["groups", "Groups", conversations.filter((item) => item.conversation_type === "group").length],
              ] as const).map(([value, label, count]) => (
                <button type="button" key={value} className={conversationFilter === value ? "is-active" : ""}
                  onClick={() => setConversationFilter(value)} aria-pressed={conversationFilter === value}>
                  {label}<span>{count}</span>
                </button>
              ))}
            </div>
            <div className="cmi-chat-list-caption"><span>INBOX</span><span>{filteredConversations.length} shown</span></div>
            <div className="cmi-chat-conversation-list">
              {workspaceLoading ? <div className="cmi-chat-loading-list">
                {[1, 2, 3, 4].map((item) => <div key={item}><i /><span><b /><em /></span></div>)}
              </div> : filteredConversations.map((conversation) => (
                <button type="button" key={conversation.id} data-conversation-id={conversation.id}
                  className={"cmi-chat-conversation" + (selectedId === conversation.id ? " is-active" : "")}
                  onClick={() => { setSidebarMode("chats"); setSelectedId(conversation.id); setError(""); }}>
                  <span className={"cmi-chat-avatar" + (conversation.conversation_type === "group" ? " is-group" : "")}>
                    {conversation.conversation_type === "group" ? <Users size={18} /> : initials(conversationName(conversation))}
                  </span>
                  <span className="cmi-chat-conversation-copy">
                    <span className="cmi-chat-conversation-top"><strong>{conversationName(conversation)}</strong>
                      <time>{conversationTime(conversation.last_message_at || conversation.created_at)}</time></span>
                    <span className="cmi-chat-conversation-bottom">
                      <span>{conversation.conversation_type === "group" ? "Group · " + conversation.member_count + " members" : "Direct message"}</span>
                      {conversation.unread_count > 0 && <em>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</em>}
                    </span>
                  </span>
                </button>
              ))}
              {!workspaceLoading && filteredConversations.length === 0 && (
                <div className="cmi-chat-empty-list"><MessageCircle size={22} />
                  <strong>{conversationSearch ? "No matches" : conversationFilter === "unread" ? "You're all caught up" : conversationFilter === "groups" ? "No group conversations" : "No conversations yet"}</strong>
                  <p>{conversationSearch ? "Try another name." : conversationFilter === "unread" ? "New messages will appear here when someone reaches out." : conversationFilter === "groups" ? "Group conversations you belong to will appear here." : "Start a private conversation with a member of staff."}</p>
                  {!conversationSearch && conversationFilter === "all" && <button type="button" onClick={() => setNewChatOpen(true)}>Start a conversation</button>}
                </div>
              )}
            </div>
          </>
        )}
        <div className="cmi-chat-sidebar-footer"><ShieldCheck size={15} /><span>Staff-only · Access follows active branch and role permissions</span></div>
      </aside>

      <main className="cmi-chat-thread">
        {selectedConversation ? <>
          <header className="cmi-chat-thread-header">
            <button type="button" className="cmi-chat-back" onClick={() => setSelectedId(null)}
              aria-label="Back to conversations" title="Back to inbox"><ArrowLeft size={18} /></button>
            <span className={"cmi-chat-avatar" + (selectedConversation.conversation_type === "group" ? " is-group" : "")}>
              {selectedConversation.conversation_type === "group" ? <Users size={18} /> : initials(conversationName(selectedConversation))}
            </span>
            <div className="cmi-chat-thread-heading">
              <strong>{conversationName(selectedConversation)}</strong>
              <span className="cmi-chat-thread-meta">
                <span className="cmi-chat-thread-kind">{selectedConversation.conversation_type === "group" ? "Group conversation" : "Direct message"}</span>
                <span className="cmi-chat-thread-meta-separator" aria-hidden="true">·</span>
                <span>{selectedConversation.conversation_type === "group" ? selectedConversation.member_count + " members" : "Staff-only"}</span>
              </span>
            </div>
            <div className="cmi-chat-thread-tools">
              <div className={"cmi-chat-connection is-" + socketStatus}
                title={"Live connection: " + socketStatus}
                aria-label={"Live connection: " + socketStatus} aria-live="polite">
                <Circle size={8} fill="currentColor" /><span>{socketStatus === "connected" ? "Live" : socketStatus === "connecting" ? "Connecting" : socketStatus === "reconnecting" ? "Reconnecting" : "Offline"}</span>
              </div>
              <button type="button" className={"cmi-chat-icon-action" + (inspector === "pins" ? " is-active" : "")}
                onClick={() => setInspector((current) => current === "pins" ? null : "pins")}
                aria-label="Pinned messages" aria-expanded={inspector === "pins"} title="Pinned messages">
                <Pin size={16} /><span className="cmi-chat-tool-count">{pinnedMessages.length}</span>
              </button>
              <button type="button" className={"cmi-chat-icon-action" + (inspector === "saved" ? " is-active" : "")}
                onClick={() => setInspector((current) => current === "saved" ? null : "saved")}
                aria-label="Saved messages" aria-expanded={inspector === "saved"} title="Saved messages">
                <Bookmark size={16} />
              </button>
              <button type="button" className="cmi-chat-icon-action" onClick={() => void refreshSelectedMessages(selectedConversation.id)}
                disabled={refreshingMessages} aria-label={refreshingMessages ? "Refreshing messages" : "Refresh messages"} title="Refresh messages">
                <RefreshCw size={16} className={refreshingMessages ? "is-spinning" : undefined} />
              </button>
            </div>
          </header>
          <div className="cmi-chat-message-scroll" ref={messageScrollRef} aria-label="Messages"
            onClick={(event) => {
              const target = event.target;
              if (!(target instanceof Element) ||
                  target.closest(".cmi-chat-message-actions, .cmi-chat-message-menu, .cmi-chat-inline-reaction-picker")) {
                return;
              }
              const messageRow = target.closest<HTMLElement>(".cmi-chat-message-row");
              const clickedMessageId = messageRow?.dataset.messageId ?? null;
              // A long press ends with a synthetic click on the same bubble.
              // Keep its newly opened action toolbar, but close another message's UI.
              if (clickedMessageId && (
                clickedMessageId === messageActionsId || clickedMessageId === messageMenuId
              )) return;
              setMessageActionsId(null);
              setMessageMenuId(null);
              setReactionPickerId(null);
            }}>
            {hasMoreMessages && !messagesLoading && (
              <button type="button" className="cmi-chat-load-older"
                onClick={() => void loadOlderMessages()} disabled={loadingOlderMessages}>
                {loadingOlderMessages ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
            )}
            {messagesLoading ? <div className="cmi-chat-message-loading"><i /><i /><i /></div> : messages.length === 0 ? (
              <div className="cmi-chat-no-messages"><MessageCircle size={24} /><strong>No messages yet</strong><span>Send the first message to start the conversation.</span></div>
            ) : messages.map((message, index) => {
                const ownMessage = message.sender_profile_id === currentProfileId;
                const senderName = ownMessage ? "You" : people.find((person) => person.id === message.sender_profile_id)?.full_name || "Staff member";
                const previous = messages[index - 1];
                const startsNewDay = !previous ||
                  new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString();
                const elapsed = previous
                  ? Date.parse(message.created_at) - Date.parse(previous.created_at)
                  : Number.NaN;
                const grouped = Boolean(previous && !startsNewDay &&
                  previous.sender_profile_id === message.sender_profile_id &&
                  Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= 5 * 60 * 1000);
                const replyMessage = message.reply_to_message_id
                  ? messages.find((item) => item.id === message.reply_to_message_id) : null;
                const reactionGroups = Array.from(new Set((message.reactions ?? []).map((item) => item.emoji)))
                  .map((emoji) => ({ emoji, records: (message.reactions ?? []).filter((item) => item.emoji === emoji) }));
                const pinned = pinnedMessages.some((item) => item.message_id === message.id);
                const saved = savedMessages.some((item) => item.message_id === message.id);
                const replyCount = messages.filter((item) => item.reply_to_message_id === message.id).length;
                const canPin = selectedConversation.conversation_type === "direct" ||
                  selectedConversation.member_role === "owner" || selectedConversation.member_role === "admin";
                return <Fragment key={message.id}>
                  {startsNewDay && <div className="cmi-chat-day-divider"><span>{messageDayLabel(message.created_at)}</span></div>}
                  <article data-message-id={message.id}
                    tabIndex={0}
                    aria-label={`Message from ${senderName} at ${messageTime(message.created_at)}. Press Shift+F10 or the context-menu key for message actions.`}
                    className={"cmi-chat-message-row" + (ownMessage ? " is-own" : "") + (grouped ? " is-grouped" : "")}
                    onKeyDown={(event) => {
                      if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && !message.deleted_at) {
                        event.preventDefault();
                        setMessageActionsId(message.id);
                        setMessageMenuId(null);
                        setReactionPickerId(null);
                      }
                    }}
                    onContextMenu={(event) => {
                      if (message.deleted_at) return;
                      event.preventDefault();
                      setMessageActionsId(message.id);
                      setMessageMenuId(null);
                      setReactionPickerId(null);
                    }}
                    onPointerDown={(event) => {
                      if (message.deleted_at || event.pointerType === "mouse" ||
                          (event.target instanceof Element && event.target.closest("button, a, input, textarea, select"))) return;
                      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
                      messageLongPressStartRef.current = { x: event.clientX, y: event.clientY };
                      messageLongPressTimerRef.current = window.setTimeout(() => {
                        setMessageActionsId(message.id);
                        setMessageMenuId(null);
                        setReactionPickerId(null);
                        messageLongPressTimerRef.current = null;
                        messageLongPressStartRef.current = null;
                      }, 500);
                    }}
                    onPointerMove={(event) => {
                      const start = messageLongPressStartRef.current;
                      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 10) return;
                      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
                      messageLongPressTimerRef.current = null;
                      messageLongPressStartRef.current = null;
                    }}
                    onPointerUp={() => {
                      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
                      messageLongPressTimerRef.current = null;
                      messageLongPressStartRef.current = null;
                    }}
                    onPointerLeave={() => {
                      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
                      messageLongPressTimerRef.current = null;
                      messageLongPressStartRef.current = null;
                    }}
                    onPointerCancel={() => {
                      if (messageLongPressTimerRef.current !== null) window.clearTimeout(messageLongPressTimerRef.current);
                      messageLongPressTimerRef.current = null;
                      messageLongPressStartRef.current = null;
                    }}>
                    {!ownMessage && !grouped && <span className="cmi-chat-message-avatar">{initials(senderName)}</span>}
                    <div className="cmi-chat-message-content">
                      {!ownMessage && !grouped && selectedConversation.conversation_type === "group" &&
                        <span className="cmi-chat-message-sender">{senderName}</span>}
                      {message.reply_to_message_id && (
                        <button type="button" className="cmi-chat-reply-reference"
                          onClick={() => { setThreadRootId(message.reply_to_message_id); setInspector("thread"); }}
                          aria-label="Open the original message thread">
                          <Reply size={12} /><span>{replyMessage?.deleted_at ? "Original message was removed" : replyMessage?.body?.slice(0, 110) ?? "Reply to an earlier message"}</span>
                        </button>
                      )}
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
                        <div className={"cmi-chat-bubble" + (message.deleted_at ? " is-deleted" : "")}>
                          <p>{message.deleted_at ? "This message was removed." : message.body}</p>
                        </div>
                      )}
                      {reactionGroups.length > 0 && !message.deleted_at && (
                        <div className="cmi-chat-reaction-list" aria-label="Message reactions">
                          {reactionGroups.map(({ emoji, records }) => (
                            <button type="button" key={emoji}
                              className={"cmi-chat-reaction-chip" + (records.some((item) => item.profile_id === currentProfileId) ? " is-own" : "")}
                              onClick={() => void toggleReaction(message, emoji)}
                              title={records.map((item) => people.find((person) => person.id === item.profile_id)?.full_name ?? "Staff member").join(", ")}>
                              <span>{emoji}</span><small>{records.length}</small>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="cmi-chat-message-meta">
                        <time>{messageTime(message.created_at)}{message.edited_at ? " · edited" : ""}</time>
                        {!message.deleted_at && (
                          <span className="cmi-chat-message-markers">
                            {pinned && <Pin size={11} aria-label="Pinned" />}
                            {saved && <Bookmark size={11} aria-label="Saved" />}
                          </span>
                        )}
                        {replyCount > 0 && (
                          <button type="button" className="cmi-chat-thread-count"
                            onClick={() => { setThreadRootId(message.id); setInspector("thread"); }}>
                            <Reply size={12} /> {replyCount} {replyCount === 1 ? "reply" : "replies"}
                          </button>
                        )}
                      </div>
                      {!message.deleted_at && messageActionsId === message.id && (
                        <div className="cmi-chat-message-actions" role="toolbar" aria-label="Message actions">
                          <button type="button" onClick={() => {
                            setReplyTarget(message);
                            setMessageActionsId(null);
                            composerRef.current?.focus();
                          }} aria-label="Reply to message" title="Reply"><Reply size={14} /></button>
                          <button type="button" onClick={() => {
                            setReactionPickerId((current) => current === message.id ? null : message.id);
                            setMessageActionsId(null);
                            setMessageMenuId(null);
                          }} aria-label="Add a reaction" aria-expanded={reactionPickerId === message.id} title="React"><Smile size={14} /></button>
                          <button type="button" onClick={() => {
                            setMessageMenuId(message.id);
                            setMessageActionsId(null);
                            setReactionPickerId(null);
                          }} aria-label="More message actions" aria-expanded={messageMenuId === message.id} title="More"><MoreHorizontal size={15} /></button>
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
                          <button type="button" onClick={() => void copyMessage(message)}><Copy size={14} />Copy message</button>
                          <button type="button" onClick={() => void toggleSaved(message)}><Bookmark size={14} />{saved ? "Remove saved message" : "Save message"}</button>
                          {canPin && <button type="button" onClick={() => void togglePin(message)}><Pin size={14} />{pinned ? "Unpin message" : "Pin message"}</button>}
                          <button type="button" onClick={() => { setForwardingMessageId(message.id); setInspector("forward"); setMessageMenuId(null); }}><Forward size={14} />Forward message</button>
                          {ownMessage && <button type="button" onClick={() => { setEditingMessageId(message.id); setEditDraft(message.body); setMessageMenuId(null); }}><Pencil size={14} />Edit message</button>}
                          {ownMessage && (deleteConfirmationId === message.id ? (
                            <div className="cmi-chat-delete-confirm">
                              <span>Delete this message for everyone?</span>
                              <button type="button" onClick={() => setDeleteConfirmationId(null)}>Keep</button>
                              <button type="button" className="is-danger" disabled={interactionBusy === message.id}
                                onClick={() => void confirmDeleteMessage(message)}>{interactionBusy === message.id ? "Deleting…" : "Delete"}</button>
                            </div>
                          ) : <button type="button" className="is-danger" onClick={() => setDeleteConfirmationId(message.id)}><Trash2 size={14} />Delete message</button>)}
                        </div>
                      )}
                    </div>
                  </article>
                </Fragment>;
              })}
            {typingName && <div className="cmi-chat-typing"><span /><span /><span /> {typingName} is typing</div>}
            <div ref={endOfMessagesRef} />
          </div>
          {inspector && (
            <aside className="cmi-chat-inspector" aria-label={
              inspector === "thread" ? "Message thread" : inspector === "pins" ? "Pinned messages" :
              inspector === "saved" ? "Saved messages" : "Forward message"
            }>
              <header>
                <div>
                  <strong>{inspector === "thread" ? "Thread" : inspector === "pins" ? "Pinned messages" :
                    inspector === "saved" ? "Saved messages" : "Forward to"}</strong>
                  <span>{inspector === "thread" ? "Replies stay connected to the original message" :
                    inspector === "pins" ? pinnedMessages.length + " pinned" :
                    inspector === "saved" ? savedMessages.length + " saved in this conversation" : "Choose a conversation you can access"}</span>
                </div>
                <button type="button" onClick={() => { setInspector(null); setForwardingMessageId(null); }}
                  aria-label="Close panel"><X size={17} /></button>
              </header>
              <div className="cmi-chat-inspector-content">
                {inspector === "thread" && (() => {
                  const root = messages.find((item) => item.id === threadRootId);
                  const replies = messages.filter((item) => item.reply_to_message_id === threadRootId);
                  return root ? <>
                    <div className="cmi-chat-inspector-message is-root">
                      <small>ORIGINAL MESSAGE</small>
                      <p>{root.deleted_at ? "This message was removed." : root.body}</p>
                      <time>{messageTime(root.created_at)}</time>
                    </div>
                    <div className="cmi-chat-inspector-subheading">{replies.length} replies loaded</div>
                    {replies.map((reply) => (
                      <div key={reply.id} className="cmi-chat-inspector-message">
                        <small>{reply.sender_profile_id === currentProfileId ? "You" :
                          people.find((person) => person.id === reply.sender_profile_id)?.full_name ?? "Staff member"}</small>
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
                {inspector === "pins" && (
                  pinnedMessages.length ? pinnedMessages.map((pin) => {
                    const pinnedMessage = messages.find((item) => item.id === pin.message_id);
                    return <button type="button" key={pin.message_id} className="cmi-chat-inspector-message is-clickable"
                      onClick={() => {
                        const target = document.querySelector('[data-message-id="' + pin.message_id + '"]');
                        if (target) {
                          setInspector(null);
                          target.scrollIntoView({ behavior: "smooth", block: "center" });
                        } else if (hasMoreMessages && !loadingOlderMessages) {
                          void loadOlderMessages();
                        }
                      }}>
                      <small><Pin size={11} /> PINNED MESSAGE</small>
                      <p>{pinnedMessage?.deleted_at ? "This message was removed." : pinnedMessage?.body ?? (hasMoreMessages ? "Tap to load earlier history" : "Message is outside the retained history")}</p>
                      <time>{new Date(pin.pinned_at).toLocaleString()}</time>
                    </button>;
                  }) : <p className="cmi-chat-empty-small">No pinned messages yet.</p>
                )}
                {inspector === "saved" && (
                  savedMessages.length ? savedMessages.map((saved) => {
                    const savedMessage = messages.find((item) => item.id === saved.message_id);
                    return <button type="button" key={saved.message_id} className="cmi-chat-inspector-message is-clickable"
                      onClick={() => {
                        const target = document.querySelector('[data-message-id="' + saved.message_id + '"]');
                        if (target) {
                          setInspector(null);
                          target.scrollIntoView({ behavior: "smooth", block: "center" });
                        } else if (hasMoreMessages && !loadingOlderMessages) {
                          void loadOlderMessages();
                        }
                      }}>
                      <small><Bookmark size={11} /> SAVED MESSAGE</small>
                      <p>{savedMessage?.deleted_at ? "This message was removed." : savedMessage?.body ?? (hasMoreMessages ? "Tap to load earlier history" : "Message is outside the retained history")}</p>
                      <time>{new Date(saved.saved_at).toLocaleString()}</time>
                    </button>;
                  }) : <p className="cmi-chat-empty-small">Save a message to keep it easy to find later.</p>
                )}
                {inspector === "forward" && (
                  <>
                    <p className="cmi-chat-forward-note">Forward this message to a conversation you already belong to. Access is checked again before it is sent.</p>
                    {conversations.filter((item) => item.id !== selectedId).map((conversation) => (
                      <button key={conversation.id} type="button" className="cmi-chat-forward-target"
                        disabled={interactionBusy === forwardingMessageId}
                        onClick={() => void forwardMessageTo(conversation.id)}>
                        <span className="cmi-chat-avatar">{conversation.conversation_type === "group" ? <Users size={16} /> : initials(conversationName(conversation))}</span>
                        <span>{conversationName(conversation)}</span><Forward size={14} />
                      </button>
                    ))}
                  </>
                )}
              </div>
            </aside>
          )}
          <form className="cmi-chat-composer" onSubmit={(event) => void sendMessage(event)} aria-label="Send a message">
            {replyTarget && (
              <div className="cmi-chat-reply-composer">
                <Reply size={15} />
                <span><strong>Replying to {replyTarget.sender_profile_id === currentProfileId ? "your message" :
                  people.find((person) => person.id === replyTarget.sender_profile_id)?.full_name ?? "staff member"}</strong>
                  <small>{replyTarget.body.slice(0, 100)}</small></span>
                <button type="button" onClick={() => setReplyTarget(null)} aria-label="Cancel reply"><X size={15} /></button>
              </div>
            )}
            <textarea ref={composerRef} value={draft} onChange={(event) => { setDraft(event.target.value); notifyTyping(); }}
              onKeyDown={onDraftKeyDown} maxLength={4000} rows={1} placeholder="Write a message…"
              aria-label="Write a message" disabled={sending} />
            <div className="cmi-chat-composer-footer">
              <span>Enter to send · Shift + Enter for a new line</span>
              <div className="cmi-chat-compose-actions"><small>{draft.length}/4000</small>
                <div className="cmi-chat-emoji-anchor">
                  <button type="button" className="cmi-chat-emoji-trigger"
                    onClick={() => setEmojiPickerOpen((open) => !open)}
                    aria-label="Insert emoji" aria-expanded={emojiPickerOpen}
                    aria-controls="cmi-chat-emoji-picker" title="Insert emoji">
                    <Smile size={19} />
                  </button>
                  {emojiPickerOpen && (
                    <div className="cmi-chat-emoji-picker" id="cmi-chat-emoji-picker"
                      role="group" aria-label="Choose an emoji">
                      <div className="cmi-chat-emoji-picker-heading">
                        <strong>Emoji</strong><span>For your message</span>
                      </div>
                      <div className="cmi-chat-emoji-grid">
                        {CHAT_EMOJI_OPTIONS.map(({ emoji, label }) => (
                          <button type="button" key={label}
                            onClick={() => insertEmoji(emoji)}
                            aria-label={`Insert ${label} emoji`} title={label}>
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => void sendMessage()} disabled={!draft.trim() || sending}><Send size={17} /><span>{sending ? "Sending…" : "Send"}</span></button>
              </div>
            </div>
          </form>
        </> : <div className="cmi-chat-welcome">
          <span className="cmi-chat-welcome-icon"><Users size={27} /></span>
          <h2>Select a colleague to start</h2>
          <p>The staff directory is open. Choose a colleague from the Staff list, or switch to Chats to return to an existing conversation.</p>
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
