import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowLeft, Check, Circle, MessageCircle, MoreHorizontal, Plus, RefreshCw, Search, Send, ShieldCheck, Users, X } from "lucide-react";
import { CmiApiClient, CmiApiError, type ChatConversationRecord, type ChatMessageRecord, type ChatPersonRecord, type TeamRecord } from "../lib/cmi-api";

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
function conversationTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toDateString() === new Date().toDateString()
    ? messageTime(value)
    : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(date);
}
function mergeMessages(current: ChatMessageRecord[], incoming: ChatMessageRecord[]): ChatMessageRecord[] {
  const records = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) records.set(message.id, message);
  return [...records.values()].sort((left, right) =>
    left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id));
}
function messagePosition(message: ChatMessageRecord): { after: string; cursor_id: string } {
  return { after: message.created_at, cursor_id: message.id };
}

export function ChatWorkspace({ branchId, api, currentProfileId, canCreateGroup, groupCreateScope, teams, onSessionExpired }: ChatWorkspaceProps) {
  const [conversations, setConversations] = useState<ChatConversationRecord[]>([]);
  const [people, setPeople] = useState<ChatPersonRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [draft, setDraft] = useState("");
  const [conversationSearch, setConversationSearch] = useState("");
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
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [socketStatus, setSocketStatus] = useState<SocketStatus>("connecting");
  const [typingProfileId, setTypingProfileId] = useState<string | null>(null);
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const prependScrollRef = useRef<{ height: number; top: number } | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const syncedMessageCursorRef = useRef<{ after: string; cursor_id: string } | null>(null);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const typingTimerRef = useRef<number | undefined>(undefined);
  const typingOffTimerRef = useRef<number | undefined>(undefined);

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
    setSelectedId((current) => preferId && conversationResult.data.some((item) => item.id === preferId)
      ? preferId
      : current && conversationResult.data.some((item) => item.id === current)
        ? current : conversationResult.data[0]?.id ?? null);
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
        setSelectedId((current) => current && conversationResult.data.some((item) => item.id === current)
          ? current : conversationResult.data[0]?.id ?? null);
      })
      .catch((cause) => { if (active) handleFailure(cause); })
      .finally(() => { if (active) setWorkspaceLoading(false); });
    return () => { active = false; };
  }, [api, branchId, handleFailure]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      syncedMessageCursorRef.current = null;
      setMessagesLoading(false);
      return;
    }
    let active = true;
    setMessages([]);
    syncedMessageCursorRef.current = null;
    setHasMoreMessages(false);
    setMessageCursor(null);
    setMessagesLoading(true);
    api.listChatMessages(branchId, selectedId, { limit: 60 })
      .then(async (result) => {
        if (!active) return;
        setMessages((current) => mergeMessages(current, result.data));
        const newest = result.data[result.data.length - 1];
        if (newest) {
          const currentCursor = syncedMessageCursorRef.current;
          const candidate = messagePosition(newest);
          if (!currentCursor || candidate.after! > (currentCursor.after ?? "") ||
              (candidate.after === currentCursor.after && candidate.cursor_id > currentCursor.cursor_id)) {
            syncedMessageCursorRef.current = candidate;
          }
        }
        setHasMoreMessages(result.has_more === true);
        setMessageCursor(result.next_cursor?.before
          ? { before: result.next_cursor.before, cursor_id: result.next_cursor.cursor_id }
          : null);
        const lastMessage = result.data[result.data.length - 1];
        if (lastMessage) {
          try {
            await api.markChatRead(branchId, selectedId, lastMessage.id);
            if (active) await refreshConversations(selectedId);
          } catch (cause) {
            if (active && cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
          }
        }
      })
      .catch((cause) => { if (active) handleFailure(cause); })
      .finally(() => { if (active) setMessagesLoading(false); });
    return () => { active = false; };
  }, [api, branchId, selectedId, handleFailure, onSessionExpired, refreshConversations]);

  useEffect(() => {
    if (!selectedId) {
      setSocketStatus("offline");
      return;
    }
    let active = true;
    let retryCount = 0;
    let connecting = false;
    setSocketStatus("connecting");
    const connect = async () => {
      if (!active || connecting) return;
      connecting = true;
      try {
        const ticket = await api.issueChatSocketTicket(branchId, selectedId);
        if (!active) return;
        const socket = api.openChatSocket(ticket.data.ticket);
        socketRef.current = socket;
        const synchronizeFromD1 = async () => {
          let cursor = syncedMessageCursorRef.current;
          let pageCount = 0;
          const recovered: ChatMessageRecord[] = [];
          try {
            if (!cursor?.after) {
              const latest = await api.listChatMessages(branchId, selectedId, { limit: 100 });
              if (!active) return;
              recovered.push(...latest.data);
              const newest = latest.data[latest.data.length - 1];
              if (newest) syncedMessageCursorRef.current = messagePosition(newest);
            } else {
              let hasMoreAfter = true;
              while (active && hasMoreAfter && pageCount < 100) {
                pageCount += 1;
                const page = await api.listChatMessages(branchId, selectedId, {
                  limit: 100, after: cursor.after, cursor_id: cursor.cursor_id,
                });
                if (!active) return;
                if (!page.data.length) break;
                recovered.push(...page.data);
                const newest = page.data[page.data.length - 1];
                const nextCursor = messagePosition(newest);
                if (nextCursor.after < cursor.after ||
                    (nextCursor.after === cursor.after && nextCursor.cursor_id <= cursor.cursor_id)) break;
                cursor = nextCursor;
                syncedMessageCursorRef.current = nextCursor;
                hasMoreAfter = page.has_more === true;
              }
            }
            if (!active || !recovered.length) return;
            setMessages((current) => mergeMessages(current, recovered));
            const newestRecovered = recovered[recovered.length - 1];
            await api.markChatRead(branchId, selectedId, newestRecovered.id);
            if (active) await refreshConversations(selectedId);
          } catch (cause) {
            if (active) handleFailure(cause);
          }
        };
        socket.onopen = () => {
          if (!active) return;
          retryCount = 0;
          setSocketStatus("connected");
          void synchronizeFromD1();
        };
        socket.onmessage = (event) => {
          if (!active || typeof event.data !== "string") return;
          try {
            const payload = JSON.parse(event.data) as {
              type?: string; data?: ChatMessageRecord; profile_id?: string; active?: boolean;
            };
            if (payload.type === "message" && payload.data?.id && payload.data.conversation_id === selectedId) {
              const incoming = payload.data;
              setMessages((current) => mergeMessages(current, [incoming]));
              void api.markChatRead(branchId, selectedId, incoming.id)
                .then(() => refreshConversations(selectedId))
                .catch((cause) => { if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired(); });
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
  }, [api, branchId, selectedId, refreshConversations, onSessionExpired]);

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
      if (selectedId !== conversationId) {
        prependScrollRef.current = null;
        return;
      }
      if (!result.data.length) prependScrollRef.current = null;
      setMessages((current) => {
        const existing = new Set(current.map((message) => message.id));
        return [...result.data.filter((message) => !existing.has(message.id)), ...current];
      });
      setHasMoreMessages(result.has_more === true);
      setMessageCursor(result.next_cursor?.before
        ? { before: result.next_cursor.before, cursor_id: result.next_cursor.cursor_id }
        : null);
    } catch (cause) {
      if (selectedId === conversationId) handleFailure(cause);
      prependScrollRef.current = null;
    } finally {
      setLoadingOlderMessages(false);
    }
  };

  const filteredConversations = useMemo(() => {
    const query = conversationSearch.trim().toLocaleLowerCase();
    if (!query) return conversations;
    return conversations.filter((item) => conversationName(item).toLocaleLowerCase().includes(query));
  }, [conversations, conversationSearch]);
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
    if (!selectedId || !draft.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      const result = await api.sendChatMessage(branchId, selectedId, draft.trim(), crypto.randomUUID());
      setMessages((current) => mergeMessages(current, [result.data]));
      setDraft("");
      await refreshConversations(selectedId);
    } catch (cause) { handleFailure(cause); }
    finally { setSending(false); }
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
  const onDraftKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  };
  const typingName = typingProfileId
    ? people.find((person) => person.id === typingProfileId)?.full_name ?? "A staff member" : null;

  return (
    <section className={"cmi-chat-workspace" + (selectedId ? " has-selected-thread" : "")} aria-label="PCG Chat">
      <aside className="cmi-chat-sidebar">
        <div className="cmi-chat-sidebar-heading">
          <div><p className="cmi-chat-eyebrow">STAFF COMMUNICATION</p><h2>Chat</h2><span>Private conversations for ministry teams</span></div>
          <button type="button" className="cmi-chat-new-button" onClick={() => {
            setNewChatOpen((value) => !value); setError(""); setSelectedPeople([]);
            if (!newChatOpen && groupCreateScope === "team") setSelectedTeamId(availableLeaderTeams[0]?.id ?? "");
          }} aria-label="Start a new conversation" title="New conversation">
            {newChatOpen ? <X size={18} /> : <Plus size={18} />}
          </button>
        </div>
        {newChatOpen ? (
          <div className="cmi-chat-create-panel">
            <div className="cmi-chat-create-title"><strong>New conversation</strong><span>Select one person or several for a group.</span></div>
            <label className="cmi-chat-search"><Search size={16} />
              <input value={peopleSearch} onChange={(event) => setPeopleSearch(event.target.value)}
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
        ) : (
          <>
            <label className="cmi-chat-search"><Search size={16} />
              <input value={conversationSearch} onChange={(event) => setConversationSearch(event.target.value)}
                placeholder="Search conversations" aria-label="Search conversations" />
              {conversationSearch && <button type="button" onClick={() => setConversationSearch("")} aria-label="Clear search"><X size={14} /></button>}
            </label>
            <div className="cmi-chat-conversation-list">
              {workspaceLoading ? <div className="cmi-chat-loading-list">
                {[1, 2, 3, 4].map((item) => <div key={item}><i /><span><b /><em /></span></div>)}
              </div> : filteredConversations.map((conversation) => (
                <button type="button" key={conversation.id}
                  className={"cmi-chat-conversation" + (selectedId === conversation.id ? " is-active" : "")}
                  onClick={() => { setSelectedId(conversation.id); setError(""); }}>
                  <span className={"cmi-chat-avatar" + (conversation.conversation_type === "group" ? " is-group" : "")}>
                    {conversation.conversation_type === "group" ? <Users size={18} /> : initials(conversationName(conversation))}
                  </span>
                  <span className="cmi-chat-conversation-copy">
                    <span className="cmi-chat-conversation-top"><strong>{conversationName(conversation)}</strong>
                      <time>{conversationTime(conversation.last_message_at || conversation.created_at)}</time></span>
                    <span className="cmi-chat-conversation-bottom">
                      <span>{conversation.conversation_type === "group" ? conversation.member_count + " members" : "Direct message"}</span>
                      {conversation.unread_count > 0 && <em>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</em>}
                    </span>
                  </span>
                </button>
              ))}
              {!workspaceLoading && filteredConversations.length === 0 && (
                <div className="cmi-chat-empty-list"><MessageCircle size={22} />
                  <strong>{conversationSearch ? "No matches" : "No conversations yet"}</strong>
                  <p>{conversationSearch ? "Try another name." : "Start a private conversation with a member of staff."}</p>
                  {!conversationSearch && <button type="button" onClick={() => setNewChatOpen(true)}>Start a conversation</button>}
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
            <button type="button" className="cmi-chat-back" onClick={() => setSelectedId(null)} aria-label="Back to conversations"><ArrowLeft size={18} /></button>
            <span className={"cmi-chat-avatar" + (selectedConversation.conversation_type === "group" ? " is-group" : "")}>
              {selectedConversation.conversation_type === "group" ? <Users size={18} /> : initials(conversationName(selectedConversation))}
            </span>
            <div className="cmi-chat-thread-heading"><strong>{conversationName(selectedConversation)}</strong>
              <span>{selectedConversation.conversation_type === "group" ? selectedConversation.member_count + " members" : "Private staff conversation"}</span></div>
            <div className={"cmi-chat-connection is-" + socketStatus} title={"Live connection: " + socketStatus}>
              <Circle size={8} fill="currentColor" /><span>{socketStatus === "connected" ? "Live" : socketStatus === "connecting" ? "Connecting" : socketStatus === "reconnecting" ? "Reconnecting" : "Offline"}</span>
            </div>
            <button type="button" className="cmi-chat-icon-action" onClick={() => {
              void api.listChatMessages(branchId, selectedConversation.id, { limit: 60 })
                .then((result) => {
                  setMessages((current) => mergeMessages(current, result.data));
                  const newest = result.data[result.data.length - 1];
                  if (newest) syncedMessageCursorRef.current = messagePosition(newest);
                  setHasMoreMessages(result.has_more === true);
                  setMessageCursor(result.next_cursor?.before
                    ? { before: result.next_cursor.before, cursor_id: result.next_cursor.cursor_id }
                    : null);
                }).catch(handleFailure);
            }} aria-label="Refresh messages" title="Refresh messages"><RefreshCw size={17} /></button>
            <button type="button" className="cmi-chat-icon-action" disabled aria-label="Conversation options unavailable" title="More options"><MoreHorizontal size={18} /></button>
          </header>
          <div className="cmi-chat-message-scroll" ref={messageScrollRef}>
            <div className="cmi-chat-thread-intro">
              <span className="cmi-chat-thread-intro-mark"><MessageCircle size={22} /></span>
              <strong>{conversationName(selectedConversation)}</strong>
              <p>{selectedConversation.conversation_type === "group"
                ? "A private space for coordinating ministry work."
                : "Messages here are visible only to active members of this conversation."}</p>
            </div>
            {hasMoreMessages && !messagesLoading && (
              <button type="button" className="cmi-chat-load-older"
                onClick={() => void loadOlderMessages()} disabled={loadingOlderMessages}>
                {loadingOlderMessages ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
            )}
            {messagesLoading ? <div className="cmi-chat-message-loading"><i /><i /><i /></div> :
              messages.map((message) => {
                const ownMessage = message.sender_profile_id === currentProfileId;
                const senderName = ownMessage ? "You" : people.find((person) => person.id === message.sender_profile_id)?.full_name || "Staff member";
                return <article key={message.id} className={"cmi-chat-message-row" + (ownMessage ? " is-own" : "")}>
                  {!ownMessage && <span className="cmi-chat-message-avatar">{initials(senderName)}</span>}
                  <div className="cmi-chat-message-content">
                    {!ownMessage && selectedConversation.conversation_type === "group" && <span className="cmi-chat-message-sender">{senderName}</span>}
                    <div className="cmi-chat-bubble"><p>{message.deleted_at ? "This message was removed." : message.body}</p></div>
                    <time>{messageTime(message.created_at)}{message.edited_at ? " · edited" : ""}</time>
                  </div>
                </article>;
              })}
            {typingName && <div className="cmi-chat-typing"><span /><span /><span /> {typingName} is typing</div>}
            <div ref={endOfMessagesRef} />
          </div>
          <form className="cmi-chat-composer" onSubmit={(event) => void sendMessage(event)}>
            <textarea value={draft} onChange={(event) => { setDraft(event.target.value); notifyTyping(); }}
              onKeyDown={onDraftKeyDown} maxLength={4000} rows={1} placeholder="Write a message…"
              aria-label="Write a message" disabled={sending} />
            <div className="cmi-chat-composer-footer">
              <span>Enter to send · Shift + Enter for a new line</span>
              <span className="cmi-chat-compose-actions"><small>{draft.length}/4000</small>
                <button type="submit" disabled={!draft.trim() || sending}><Send size={17} /><span>{sending ? "Sending…" : "Send"}</span></button>
              </span>
            </div>
          </form>
        </> : <div className="cmi-chat-welcome">
          <span className="cmi-chat-welcome-icon"><MessageCircle size={27} /></span>
          <h2>Keep ministry connected.</h2>
          <p>Choose a conversation or start a private message with another staff member.</p>
          <button type="button" onClick={() => setNewChatOpen(true)}><Plus size={16} /> New conversation</button>
        </div>}
        {error && <div className="cmi-chat-error" role="alert"><span>{error}</span><button type="button" onClick={() => setError("")} aria-label="Dismiss error"><X size={15} /></button></div>}
      </main>
    </section>
  );
}
