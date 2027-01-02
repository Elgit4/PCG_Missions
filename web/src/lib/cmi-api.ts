
/**
 * PCG Missions browser API adapter.
 *
 * Browser requests use the same-origin Cloudflare Pages gateway and HttpOnly
 * Better Auth cookies. The Worker enforces D1 role/capability authorization.
 * The browser never receives Supabase credentials. Private event flyers are
 * stored in private EU Workers KV and served through Worker-signed URLs.
 */
export interface CmiApiConfig { apiUrl?: string; }
/** @deprecated Retained only for constructor compatibility; Cloudflare auth uses HttpOnly cookies. */
export type AccessTokenProvider = () => Promise<string | null>;
export interface ApiEnvelope<T> {
  data: T;
  request_id: string;
  /** Exact matching record count returned by paginated list endpoints. */
  total?: number;
  /** True when the Worker returned the original committed result for an idempotent retry. */
  idempotent_replay?: boolean;
  has_more?: boolean;
  next_cursor?: { before: string; cursor_id: string } | null;
}
export interface ApiErrorBody { error?: { code?: string; message?: string }; request_id?: string }

export class CmiApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, requestId: string | null) {
    super(message);
    this.name = "CmiApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export interface ChatConversationRecord {
  id: string;
  conversation_type: "direct" | "group";
  title: string | null;
  description: string | null;
  team_id: string | null;
  history_policy: "from_joined_at" | "all_history";
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
  member_role: "owner" | "admin" | "member";
  joined_at: string;
  unread_count: number;
  member_count: number;
  participant_names: string | null;
  participant_profile_ids?: string[];
  /** Latest message visible to the signed-in member, for the inbox preview. */
  last_message?: { body: string; sender_profile_id: string; deleted: boolean } | null;
}
export interface ChatPersonRecord {
  id: string;
  full_name: string;
}
export interface ChatMessageReaction {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  profile_id: string;
  emoji: string;
  created_at: string;
}
export interface ChatPinnedMessage {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  pinned_by: string;
  pinned_at: string;
}
export interface ChatSavedMessage {
  branch_id: string;
  conversation_id: string;
  message_id: string;
  profile_id: string;
  saved_at: string;
}
export interface ChatMessageRecord {
  id: string;
  conversation_id: string;
  branch_id: string;
  sender_profile_id: string;
  /** Server-assigned per-conversation order used to keep live and paginated history chronological. */
  sequence?: number;
  body: string;
  reply_to_message_id: string | null;
  /** The sender's idempotency key, used to reconcile a pending message with its saved copy. */
  client_request_id?: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  reactions?: ChatMessageReaction[];
}
export interface ChatSocketTicketResult {
  ticket: string;
  expires_in: number;
}
export interface ChatMessagePage {
  data: ChatMessageRecord[];
  has_more: boolean;
  next_cursor: { before: string; cursor_id: string } | null;
}

export interface StaffSession {
  user: { id: string; email: string | null };
  staff: {
    id: string;
    auth_user_id: string;
    full_name: string;
    email: string | null;
    account_status: "active";
  };
  branches: Array<{ id: string; name: string; timezone: string }>;
  roles: Array<{ code: string; name: string; branch_id: string }>;
  capabilities: Array<{ code: string; scope_mode: string; branch_id: string }>;
  must_change_password: boolean;
  password_setup_expires_at: string | null;
}

export interface StaffDirectoryRole {
  assignment_id: string;
  code: string;
  name: string;
  starts_at: string;
  ends_at: string | null;
}
export interface StaffDirectoryEntry {
  id: string;
  full_name: string;
  account_status: "active" | "inactive";
  /** True until the staff member completes the required first-login password change. */
  must_change_password?: boolean;
  roles: StaffDirectoryRole[];
}
export type StandardStaffRoleCode = "coordinator" | "team_leader" | "field_worker" | "follow_up_volunteer" | "prayer_intercessor";
export interface StaffRoleApprovalRequest {
  id: string;
  target_profile_id: string;
  target_name: string;
  assignment_id?: string;
  requested_by: string;
  requester_name: string;
  reason: string;
  requested_at: string;
}

export interface StaffAccountCreateInput {
  branch_id: string;
  full_name: string;
  email: string;
  role_code: "admin_pastor" | "coordinator" | "team_leader" | "field_worker" | "follow_up_volunteer" | "prayer_intercessor";
  reason: string;
}

export interface StaffPasswordResetRequest {
  id: string;
  target_profile_id: string;
  email: string;
  full_name: string;
  requested_at: string;
  expires_at: string;
  status: "pending" | "processing";
}

export interface EventDraftRecord {
  id: string;
  branch_id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  location: string | null;
  status: "draft" | "published" | "cancelled" | "completed";
  visibility: "private" | "staff" | "public";
  created_at: string;
  updated_at: string;
  flyer_mime_type?: "image/jpeg" | "image/png" | "image/webp" | null;
  flyer_size_bytes?: number | null;
  flyer_updated_at?: string | null;
}
export interface EventDraftCreateInput {
  branch_id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  location: string | null;
}
export type EventDraftPatchInput = Partial<Omit<EventDraftCreateInput, "branch_id">>;


export type EventStaffAssignmentRole = "owner" | "organizer" | "checkin" | "support";

export interface EventCheckinRecord {
  id: string;
  event_id: string;
  branch_id: string;
  attendee_name_snapshot: string | null;
  checked_in_at: string;
  source: "staff" | "event_workspace";
}
export interface EventAttendanceWorkspace {
  attendance: EventCheckinRecord[];
  total_count: number;
}
export interface EventAttendanceResult {
  checkin: EventCheckinRecord;
  replayed: boolean;
  response_status: number;
}
export interface EventAttendanceInput {
  idempotency_key: string;
  attendee_name: string;
}
export type EventTeamAssignmentRole = "organizer" | "ushering" | "support";
export interface EventStaffAssignmentInput {
  staff_auth_user_id: string;
  assignment_role: EventStaffAssignmentRole;
  starts_at: string;
  ends_at: string | null;
}
export interface EventTeamAssignmentInput {
  team_id: string;
  assignment_role: EventTeamAssignmentRole;
  starts_at: string;
  ends_at: string | null;
}
export interface EventStaffAssignmentRecord extends EventStaffAssignmentInput {
  id: string;
  event_id: string;
  branch_id: string;
  staff_name: string;
  revoked_at: string | null;
  created_at: string;
}
export interface EventTeamAssignmentRecord extends EventTeamAssignmentInput {
  id: string;
  event_id: string;
  branch_id: string;
  team_name: string;
  revoked_at: string | null;
  created_at: string;
}
export interface EventAssignmentWorkspace {
  staff_assignments: EventStaffAssignmentRecord[];
  team_assignments: EventTeamAssignmentRecord[];
  staff_candidates: { auth_user_id: string; full_name: string }[];
  team_candidates: { id: string; name: string }[];
}


export interface EventCloseoutRecord {
  id: string;
  event_id: string;
  branch_id: string;
  submitted_by: string;
  submitted_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  status: "draft" | "submitted" | "approved" | "returned";
  attendee_count: number | null;
  summary_notes: string | null;
}
export interface EventCloseoutHistoryRecord {
  id: string;
  actor_user_id: string;
  action: "submitted" | "approved" | "returned" | "reopened";
  details: Record<string, unknown>;
  created_at: string;
}
export interface EventCloseoutWorkspace {
  closeout: EventCloseoutRecord | null;
  history: EventCloseoutHistoryRecord[];
}
export interface EventCloseoutSubmissionResult {
  closeout: EventCloseoutRecord;
  replayed: boolean;
  response_status: number;
}

export interface AssignedPrayerRequestRecord {
  id: string;
  branch_id: string;
  request_text: string;
  status: "open" | "assigned" | "in_progress" | "answered" | "closed";
  sensitivity: "restricted" | "highly_restricted";
  expires_at: string | null;
  answered_at: string | null;
  created_at: string;
  updated_at: string;
  assignment_starts_at: string;
  assignment_ends_at: string | null;
}
export interface AssignedPrayerInbox {
  requests: AssignedPrayerRequestRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface StaffNotificationRecord {
  id: string;
  // Preserve older notification rows; Reports is not an active workspace or navigation target.
  category: "followup_assigned" | "event_assigned" | "report_reviewed" | "contact_report_submitted" | "system";
  title: string;
  body: string;
  // Historical ministry_report targets remain representable but resolve to no staff page.
  target_type: "followup_task" | "event" | "ministry_report" | "contact" | "contact_followup_report" | null;
  target_id: string | null;
  created_at: string;
  read_at: string | null;
}
export interface StaffPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface StaffNotificationInbox {
  notifications: StaffNotificationRecord[];
  unread_count: number;
}
export interface EventFlyerResult {
  object_path: string;
  mime_type: "image/jpeg" | "image/png" | "image/webp";
  size_bytes: number;
  signed_url: string;
  signed_url_expires_in: number;
}

export interface TeamMemberRecord {
  id: string;
  team_id: string;
  staff_profile_id: string;
  membership_role: "member" | "leader";
  starts_at: string;
  ends_at: string | null;
  created_at: string;
  staff: Pick<StaffDirectoryEntry, "id" | "full_name" | "account_status"> | null;
}
export interface TeamRecord {
  id: string;
  branch_id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  has_eligible_contact_leader?: boolean;
  has_eligible_followup_leader?: boolean;
  followup_workload?: {
    total: number;
    active: number;
    overdue: number;
    completed: number;
    in_progress: number;
    created_last_7_days: number;
    created_last_30_days: number;
    completed_last_7_days: number;
    completed_last_30_days: number;
  };
  created_at: string;
  updated_at: string;
  members: TeamMemberRecord[];
  member_count?: number;
}
export interface TeamWorkspaceData { teams: TeamRecord[] }
export interface TeamPlacementOption { id: string; name: string; description: string | null }
export interface TeamPlacementRequestState {
  id: string;
  status: "required" | "requested" | "reviewing" | "approved" | "rejected";
  requested_team_id: string | null;
  requested_team_name: string | null;
  request_reason: string | null;
  assigned_team_id: string | null;
  requested_at: string | null;
  reviewed_at: string | null;
  review_note: string | null;
}
export interface TeamPlacementState {
  status: "not_required" | "required" | "requested" | "reviewing" | "approved" | "rejected";
  branch_id: string;
  request: TeamPlacementRequestState | null;
  teams: TeamPlacementOption[];
}
export interface TeamPlacementReviewRecord {
  id: string;
  staff_profile_id: string;
  staff_name: string;
  requested_team_id: string | null;
  requested_team_name: string | null;
  proposed_team_name: string | null;
  request_reason: string;
  requested_at: string;
}
export interface TeamPlacementReviewData { requests: TeamPlacementReviewRecord[] }
export interface TeamCreateInput {
  branch_id: string;
  name: string;
  description: string | null;
}
export type TeamPatchInput = Partial<Pick<TeamCreateInput, "name" | "description">> & { is_active?: boolean };
export interface TeamMemberCreateInput {
  staff_profile_id: string;
  membership_role: "member" | "leader";
}
export interface TeamMemberRoleInput { membership_role: "member" | "leader" }
export type TeamMutationResult = Omit<TeamRecord, "members">;
export type TeamMembershipMutationResult = Omit<TeamMemberRecord, "staff">;

export interface SmsSandboxTestInput {
  recipient: string;
  message: string;
}
export interface SmsSandboxConnectionResult {
  connected: true;
  provider: "Arkesel";
  checked_at: string;
  message: string;
}
export interface SmsSandboxTestResult {
  accepted: true;
  provider: "Arkesel";
  mode: "sandbox";
  sender: string;
  provider_message_id: string | null;
  message: string;
}
export interface SmsSandboxDeliveryRecord {
  provider_message_id: string;
  recipient_masked: string;
  submitted_at: string;
  delivery_status: string | null;
  delivery_updated_at: string | null;
}
export interface SmsLiveSendResult { accepted: true; provider: "Arkesel"; mode: "live"; sender: string; provider_message_id: string; recipient_masked: string; message: string }
export interface SmsConsentMutationResult { contact_id: string; sms_consent_status: "opted_in" | "opted_out"; recorded_at: string }
export interface SmsLiveStatusResult { live_enabled: boolean; sender_id_configured: boolean; api_key_configured: boolean; api_key_accepted: boolean; sender_id_approved: boolean; callback_secret_configured: boolean }
export interface SmsLiveHistoryRecord { id: string; contact_id: string; recipient_masked: string; submitted_at: string; provider_message_id: string; delivery_status: string | null; delivery_updated_at: string | null }

export interface ContactCurrentAssignment {
  assignee_type: "staff" | "team";
  label: string;
  starts_at: string;
  assigned_to_me: boolean;
}

export interface ContactCurrentFollowUpAssignment {
  assignee_type: "staff" | "team";
  label: string;
  status: "open" | "in_progress";
  due_at: string | null;
  created_at: string | null;
  assigned_to_me: boolean;
}

export interface ContactAssignmentSummary {
  assignee_type: "staff" | "team" | "unassigned";
  assignee_label: string;
  contact_count: number;
  open_followup_count: number;
  completed_followup_count: number;
  overdue_followup_count: number;
}

export interface ContactRecord {
  id: string;
  branch_id: string;
  first_name: string;
  last_name: string | null;
  preferred_name?: string | null;
  phone_e164?: string | null;
  phone_display?: string | null;
  email_normalized?: string | null;
  age_range?: string | null;
  preferred_language?: string | null;
  contact_status: string;
  sms_consent_status?: "unknown" | "opted_in" | "opted_out";
  identity_redacted?: boolean;
  current_assignment?: ContactCurrentAssignment | null;
  current_followup_assignment?: ContactCurrentFollowUpAssignment | null;
  can_write_followup_report?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ContactCreateInput {
  branch_id: string;
  client_request_id: string;
  first_name: string;
  last_name?: string | null;
  preferred_name?: string | null;
  phone_e164?: string | null;
  phone_display?: string | null;
  email_normalized?: string | null;
  age_range?: string | null;
  preferred_language?: string | null;
  team_id?: string | null;
  source_metadata?: Record<string, unknown>;
}

export interface ContactUpdateInput {
  first_name?: string;
  last_name?: string | null;
  preferred_name?: string | null;
  age_range?: string | null;
  preferred_language?: string | null;
  phone_e164?: string | null;
  phone_display?: string | null;
  email_normalized?: string | null;
}

export interface ContactNote {
  id: string;
  body: string;
  author_name?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface ContactInteraction {
  id: string;
  interaction_type: "call" | "visit" | "message" | "meeting" | "other";
  occurred_at: string;
  outcome_code: string | null;
  summary: string | null;
  next_action_at: string | null;
  actor_name?: string | null;
  created_at: string;
}

export interface ContactAssignmentHistoryRecord {
  id: string;
  assignment_id: string;
  action: "assigned" | "ended" | "ended_early" | "deleted";
  reason: string;
  created_at: string;
  actor_name: string | null;
  assignee_type: "staff" | "team";
  assignee_name: string | null;
  team_name: string | null;
  /** 1 only for a currently active live assignment; deleted snapshots are never active. */
  assignment_is_active: number;
}

export interface ContactNoteCreateInput {
  body: string;
}

export interface ContactFollowUpReport {
  id: string;
  contact_id: string;
  interaction_type: "call" | "visit" | "message" | "meeting" | "other";
  outcome_code: "connected" | "no_answer" | "follow_up_required" | "visit_completed" | "not_interested" | "other";
  report_body: string;
  next_action: string | null;
  next_action_at: string | null;
  /** Task generated atomically when this report records a scheduled next action. */
  followup_task_id?: string | null;
  created_at: string;
  author_name: string;
  authored_by_me: number;
}

export interface ContactFollowUpReportCreateInput {
  interaction_type: ContactFollowUpReport["interaction_type"];
  outcome_code: ContactFollowUpReport["outcome_code"];
  report_body: string;
  next_action?: string | null;
  next_action_at?: string | null;
}



export interface ContactInteractionCreateInput {
  interaction_type: ContactInteraction["interaction_type"];
  occurred_at?: string | null;
  outcome_code?: string | null;
  summary?: string | null;
  next_action_at?: string | null;
}

export type ContactAssignmentInput =
  | { assignee_profile_id: string; team_id?: never; reason: string }
  | { team_id: string; assignee_profile_id?: never; reason: string };
export interface ContactAssignmentResult {
  assignment_id: string;
  assignee_profile_id: string | null;
  team_id: string | null;
  starts_at: string;
}

export interface FollowUpTask {
  id: string;
  branch_id: string;
  contact_id: string;
  assignee_user_id?: string | null;
  team_id?: string | null;
  priority: number;
  due_at: string | null;
  task_note: string | null;
  status: "open" | "in_progress" | "completed" | "cancelled";
  first_name?: string | null;
  last_name?: string | null;
  preferred_name?: string | null;
  assignee_name?: string | null;
  team_name?: string | null;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

interface TaskCreateBase {
  branch_id: string;
  contact_id: string;
  client_request_id: string;
  list_id?: string | null;
  priority: number;
  due_at?: string | null;
  task_note?: string | null;
}
export type TaskAssignmentTarget =
  | { assignee_user_id: string; assignee_profile_id?: never; team_id?: never }
  | { assignee_profile_id: string; assignee_user_id?: never; team_id?: never }
  | { team_id: string; assignee_user_id?: never; assignee_profile_id?: never };
export type TaskCreateInput = TaskCreateBase & TaskAssignmentTarget;
export type TaskReassignmentInput =
  | { assignee_profile_id: string; team_id?: never; reason: string }
  | { team_id: string; assignee_profile_id?: never; reason: string };
export interface TaskUpdateInput {
  priority?: number;
  due_at?: string | null;
  task_note?: string | null;
  status?: FollowUpTask["status"];
}
export interface CmiRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Branch scope sent as trusted request context, independently of route query parameters. */
  branchId?: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  authenticated?: boolean;
  idempotencyKey?: string;
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
function parseJson(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
}
function assertExactlyOneTaskTarget(
  input: { assignee_user_id?: unknown; assignee_profile_id?: unknown; team_id?: unknown },
): asserts input is TaskAssignmentTarget {
  const targets = [input.assignee_user_id, input.assignee_profile_id, input.team_id]
    .filter((value) => typeof value === "string" && value.trim().length > 0);
  if (targets.length !== 1) {
    throw new TypeError("Exactly one non-empty task assignment target is required.");
  }
}

function assertValidTaskReassignment(
  input: { assignee_profile_id?: unknown; team_id?: unknown; reason?: unknown },
): asserts input is TaskReassignmentInput {
  const hasAssignee = typeof input.assignee_profile_id === "string" && input.assignee_profile_id.trim().length > 0;
  const hasTeam = typeof input.team_id === "string" && input.team_id.trim().length > 0;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (hasAssignee === hasTeam || reason.length < 10 || reason.length > 500) {
    throw new TypeError("Exactly one task reassignment target and a reason of 10–500 characters are required.");
  }
}

function requestErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.replace(/[\r\n]+/g, " ").slice(0, 140);
    return message ? `${error.name}: ${message}` : error.name;
  }
  return "Unknown network error";
}

function workerApiPath(functionName: string, suffix: string, method: string): string | null {
  const verb = method.toUpperCase();
  if (functionName === "staff-session" && suffix === "") return "/api/v1/me";

  if (functionName === "pcg-chat") {
    if (suffix === "/people" && verb === "GET") return "/api/v1/chat/people";
    if (suffix === "/conversations" && verb === "GET") return "/api/v1/chat/conversations";
    if (suffix === "/conversations/direct" && verb === "POST") return "/api/v1/chat/conversations/direct";
    if (suffix === "/conversations/group" && verb === "POST") return "/api/v1/chat/conversations/group";
    const history = suffix.match(/^\/conversations\/([^/]+)\/messages$/);
    if (history && (verb === "GET" || verb === "POST")) return "/api/v1/chat/conversations/" + history[1] + "/messages";
    // Keep the rich-message adapter in parity with handleChatKvRequest.
    // These allowlisted paths ensure the browser never falls through to a
    // different service when using reactions, pins, saves, edits or forwards.
    const pins = suffix.match(/^\/conversations\/([^/]+)\/pins$/);
    if (pins && (verb === "GET" || verb === "POST")) {
      return "/api/v1/chat/conversations/" + pins[1] + "/pins";
    }
    const pinDelete = suffix.match(/^\/conversations\/([^/]+)\/pins\/([^/]+)$/);
    if (pinDelete && verb === "DELETE") {
      return "/api/v1/chat/conversations/" + pinDelete[1] + "/pins/" + pinDelete[2];
    }
    const saved = suffix.match(/^\/conversations\/([^/]+)\/saved$/);
    if (saved && verb === "GET") return "/api/v1/chat/conversations/" + saved[1] + "/saved";
    const forward = suffix.match(/^\/conversations\/([^/]+)\/forward$/);
    if (forward && verb === "POST") return "/api/v1/chat/conversations/" + forward[1] + "/forward";
    const messageAction = suffix.match(/^\/conversations\/([^/]+)\/messages\/([^/]+)(?:\/(reaction|save))?$/);
    if (messageAction) {
      const conversationId = messageAction[1];
      const messageId = messageAction[2];
      const action = messageAction[3];
      if (!action && (verb === "PATCH" || verb === "DELETE")) {
        return "/api/v1/chat/conversations/" + conversationId + "/messages/" + messageId;
      }
      if (action === "reaction" && verb === "POST") {
        return "/api/v1/chat/conversations/" + conversationId + "/messages/" + messageId + "/reaction";
      }
      if (action === "save" && (verb === "POST" || verb === "DELETE")) {
        return "/api/v1/chat/conversations/" + conversationId + "/messages/" + messageId + "/save";
      }
    }
    const read = suffix.match(/^\/conversations\/([^/]+)\/read$/);
    if (read && verb === "POST") return "/api/v1/chat/conversations/" + read[1] + "/read";
    const ticket = suffix.match(/^\/conversations\/([^/]+)\/socket-ticket$/);
    if (ticket && verb === "POST") return "/api/v1/chat/conversations/" + ticket[1] + "/socket-ticket";
    return null;
  }

  if (functionName === "sms-sandbox") {
    if (suffix === "/provider-check" && verb === "GET") return "/api/v1/sms/provider-check";
    if (suffix === "/sandbox-test" && verb === "POST") return "/api/v1/sms/sandbox-test";
    if (suffix === "/sandbox-deliveries" && verb === "GET") return "/api/v1/sms/sandbox-deliveries";
    return null;
  }
  if (functionName === "sms-live") {
    if (suffix === "/status" && verb === "GET") return "/api/v1/sms/live-status";
    if (suffix === "/history" && verb === "GET") return "/api/v1/sms/live-history";
    if (suffix === "/send" && verb === "POST") return "/api/v1/sms/live-send";
    const consentMatch = suffix.match(/^\/contacts\/([^/]+)\/consent$/);
    if (consentMatch && verb === "PATCH") return `/api/v1/contacts/${consentMatch[1]}/sms-consent`;
    return null;
  }

  if (functionName === "event-flyers") {
    const flyerMatch = suffix.match(/^\/events\/([^/]+)$/);
    if (flyerMatch && verb === "GET") return `/api/v1/events/${flyerMatch[1]}/flyer`;
    const removeMatch = suffix.match(/^\/events\/([^/]+)\/remove$/);
    if (removeMatch && verb === "POST") return `/api/v1/events/${removeMatch[1]}/flyer/remove`;
    return null;
  }

  if (functionName === "event-operations") {
    if (suffix === "/events" && (verb === "GET" || verb === "POST")) return "/api/v1/events";
    if (/^\/events\/[^/]+$/.test(suffix) && (verb === "GET" || verb === "PATCH")) return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/cancel$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/publish$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/attendance$/.test(suffix) && (verb === "GET" || verb === "POST")) return "/api/v1" + suffix;

    if (/^\/events\/[^/]+\/assignments$/.test(suffix) && verb === "GET") return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/(staff-assignments|team-assignments)$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/(staff-assignments|team-assignments)\/[^/]+\/revoke$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;


    if (/^\/events\/[^/]+\/closeout$/.test(suffix) && verb === "GET") return "/api/v1" + suffix;
    if (/^\/events\/[^/]+\/closeout\/(submit|review)$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    return null;
  }

  if (functionName === "pastoral-operations") {
    if (suffix === "/prayer/requests/assigned" && verb === "GET") return "/api/v1/pastoral/prayer/assigned";
    const prayerRead = suffix.match(/^\/prayer\/requests\/([^/]+)\/read$/);
    if (prayerRead && verb === "POST") return "/api/v1/pastoral/prayer/requests/" + prayerRead[1] + "/read";
    const careRead = suffix.match(/^\/care\/records\/([^/]+)\/read$/);
    if (careRead && verb === "POST") return "/api/v1/pastoral/care/records/" + careRead[1] + "/read";
    return null;
  }

  if (functionName === "staff-notifications") {
    if (suffix === "/notifications" && verb === "GET") return "/api/v1/notifications";
    if (suffix === "/notifications/read-all" && verb === "POST") return "/api/v1/notifications/read-all";
    if (suffix === "/push/public-key" && verb === "GET") return "/api/v1/notifications/push/public-key";
    if (suffix === "/push/subscriptions/status" && verb === "POST") return "/api/v1/notifications/push/subscriptions/status";
    if (suffix === "/push/subscriptions" && (verb === "POST" || verb === "DELETE")) return "/api/v1/notifications/push/subscriptions";
    if (/^\/notifications\/[^/]+\/read$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    return null;
  }

  if (functionName === "team-operations") {
    const handover = suffix.match(/^\/teams\/([^/]+)\/handover$/);
    if (handover && verb === "POST") return "/api/v1" + suffix;
    if (suffix === "/team-placement" && (verb === "GET" || verb === "POST")) return "/api/v1/team-placement";
    if (suffix === "/team-placement-requests" && verb === "GET") return "/api/v1/team-placement-requests";
    if (/^\/team-placement-requests\/[^/]+\/(approve|reject)$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (suffix === "/teams" && (verb === "GET" || verb === "POST")) return "/api/v1/teams";
    if (/^\/teams\/[^/]+$/.test(suffix) && (verb === "PATCH" || verb === "DELETE")) return "/api/v1" + suffix;
    if (/^\/teams\/[^/]+\/members$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (/^\/teams\/[^/]+\/members\/[^/]+$/.test(suffix) && verb === "PATCH") return "/api/v1" + suffix;
    if (/^\/teams\/[^/]+\/members\/[^/]+\/revoke$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    return null;
  }

  if (functionName === "staff-auth") {
    if (suffix === "/admin/staff" && verb === "POST") return "/api/v1/staff/accounts";
    if (suffix === "/admin/password-reset-requests" && verb === "GET") return "/api/v1/admin/password-reset-requests";
    const resetReview = suffix.match(/^\/admin\/password-reset-requests\/([^/]+)\/(approve|deny)$/);
    if (resetReview && verb === "POST") return `/api/v1/admin/password-reset-requests/${resetReview[1]}/${resetReview[2]}`;
    return null;
  }

  if (functionName === "staff-access-operations") {
    const deleteMatch = suffix.match(/^\/staff\/([^/]+)\/accounts$/);
    if (deleteMatch && verb === "DELETE") return `/api/v1/staff/${deleteMatch[1]}`;
    return null;
  }

  if (functionName === "staff-role-operations") {
    if (suffix === "/staff/roles" && verb === "POST") return "/api/v1/staff/roles";
    if (/^\/staff\/roles\/[^/]+$/.test(suffix) && verb === "DELETE") return "/api/v1" + suffix;
    if ((suffix === "/staff/role-elevations" || suffix === "/staff/role-revocations") && (verb === "GET" || verb === "POST")) {
      return "/api/v1" + suffix;
    }
    if (/^\/staff\/role-(elevations|revocations)\/[^/]+\/(approve|reject)$/.test(suffix) && verb === "POST") {
      return "/api/v1" + suffix;
    }
    return null;
  }

  if (functionName === "staff-operations") {
    if (suffix === "/contacts" && (verb === "GET" || verb === "POST")) return "/api/v1/contacts";
    if (suffix === "/contacts/assignment-summary" && verb === "GET") return "/api/v1/contacts/assignment-summary";
    if (/^\/contacts\/[^/]+$/.test(suffix) && (verb === "GET" || verb === "PATCH")) return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/assignment-history$/.test(suffix) && verb === "GET") return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/assignments\/[^/]+$/.test(suffix) && verb === "DELETE") return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/interactions$/.test(suffix) && (verb === "GET" || verb === "POST")) return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/reports$/.test(suffix) && (verb === "GET" || verb === "POST")) return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/notes$/.test(suffix) && (verb === "GET" || verb === "POST")) return "/api/v1" + suffix;
    if (/^\/contacts\/[^/]+\/assign$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
    if (suffix === "/staff" && verb === "GET") return "/api/v1/staff";
    if (suffix === "/followup/tasks" && (verb === "GET" || verb === "POST")) return "/api/v1/followup/tasks";
    if (suffix.startsWith("/followup/tasks/") && suffix.split("/").length === 4 && verb === "PATCH") return "/api/v1" + suffix;
    if (/^\/followup\/tasks\/[^/]+\/assign$/.test(suffix) && verb === "POST") return "/api/v1" + suffix;
  }

  if (functionName === "public-content") return "/api/v1/public-content";
  return null;
}

export class CmiApiClient {
  private readonly baseUrl: string;

  constructor(
    config: CmiApiConfig = {},
    /** @deprecated No bearer token is sent; the Worker authenticates the HttpOnly session cookie. */
    _getAccessToken: AccessTokenProvider = async () => null,
    private readonly fetcher: typeof fetch = fetch.bind(globalThis),
  ) {
    const configured = normalizeBaseUrl(config.apiUrl ?? "");
    this.baseUrl = configured || (typeof window !== "undefined" ? window.location.origin : "http://localhost");
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      throw new Error("The PCG Missions API URL must use HTTPS outside local development.");
    }
  }

  private async request<T>(
    functionName: string,
    path: string,
    options: CmiRequestOptions = {},
  ): Promise<ApiEnvelope<T>> {
    const suffix = path ? (path.startsWith("/") ? path : "/" + path) : "";
    const method = (options.method ?? "GET").toUpperCase();
    const workerPath = workerApiPath(functionName, suffix, method);
    if (!workerPath) {
      throw new CmiApiError(501, "CLOUDFLARE_ROUTE_NOT_MIGRATED",
        "This operation has no Cloudflare Worker route yet. No request was sent to another service.", null);
    }

    const url = new URL(workerPath, this.baseUrl);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
    }

    const headers = new Headers({ Accept: "application/json" });
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
    const bodyBranchId = options.body && typeof options.body === "object" && "branch_id" in options.body
      ? (options.body as { branch_id?: unknown }).branch_id
      : undefined;
    const branchId = options.branchId ?? options.query?.branch_id ?? bodyBranchId;
    if (branchId !== undefined && branchId !== null && branchId !== "") headers.set("X-Branch-Id", String(branchId));
    if (options.body !== undefined) headers.set("Content-Type", "application/json");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response: Response;
    try {
      response = await this.fetcher(url.toString(), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (error) {
      throw new CmiApiError(0, "NETWORK_ERROR", requestErrorDetail(error), null);
    } finally {
      clearTimeout(timeout);
    }

    const payload = parseJson(await response.text()) as (ApiEnvelope<T> & ApiErrorBody) | null;
    const requestId = payload?.request_id ?? response.headers.get("X-Request-Id");
    if (!response.ok) {
      throw new CmiApiError(
        response.status,
        payload?.error?.code ?? `HTTP_${response.status}`,
        payload?.error?.message ?? "The request could not be completed.",
        requestId ?? null,
      );
    }
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new CmiApiError(502, "INVALID_RESPONSE", "The server returned an unexpected response.", requestId ?? null);
    }
    return payload;
  }

  getStaffSession() { return this.request<StaffSession>("staff-session", ""); }

  listChatPeople(branchId: string) {
    return this.request<ChatPersonRecord[]>("pcg-chat", "/people", { branchId });
  }
  listChatConversations(branchId: string) {
    return this.request<ChatConversationRecord[]>("pcg-chat", "/conversations", { branchId });
  }
  createDirectChat(branchId: string, targetProfileId: string) {
    return this.request<{ id: string; conversation_type: "direct" }>("pcg-chat", "/conversations/direct", {
      method: "POST", branchId, body: { target_profile_id: targetProfileId },
    });
  }
  createGroupChat(branchId: string, input: {
    title: string; description?: string | null; team_id?: string | null;
    member_profile_ids: string[]; history_policy?: "from_joined_at" | "all_history";
  }) {
    return this.request<{ id: string; conversation_type: "group"; title: string; member_count: number }>(
      "pcg-chat", "/conversations/group", { method: "POST", branchId, body: input },
    );
  }
  listChatMessages(branchId: string, conversationId: string, options: {
    limit?: number; before?: string; cursor_id?: string;
  } = {}) {
    return this.request<ChatMessageRecord[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages", {
        branchId, query: options,
      });
  }
  sendChatMessage(branchId: string, conversationId: string, body: string, idempotencyKey: string, replyToMessageId?: string | null) {
    const content = body.trim();
    if (!content || Array.from(content).length > 4000) {
      throw new TypeError("Enter a message of 1–4,000 characters.");
    }
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
      throw new TypeError("A valid message request key is required.");
    }
    return this.request<ChatMessageRecord>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages", {
        method: "POST", branchId, idempotencyKey,
        body: { body: content, ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}) },
      });
  }
  toggleChatReaction(branchId: string, conversationId: string, messageId: string, emoji: string) {
    return this.request<ChatMessageReaction[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId) + "/reaction", {
        method: "POST", branchId, body: { emoji },
      });
  }
  listChatPins(branchId: string, conversationId: string) {
    return this.request<ChatPinnedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/pins", { branchId });
  }
  pinChatMessage(branchId: string, conversationId: string, messageId: string) {
    return this.request<ChatPinnedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/pins", {
        method: "POST", branchId, body: { message_id: messageId },
      });
  }
  unpinChatMessage(branchId: string, conversationId: string, messageId: string) {
    return this.request<ChatPinnedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/pins/" + encodeURIComponent(messageId), {
        method: "DELETE", branchId,
      });
  }
  listSavedChatMessages(branchId: string, conversationId: string) {
    return this.request<ChatSavedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/saved", { branchId });
  }
  saveChatMessage(branchId: string, conversationId: string, messageId: string) {
    return this.request<ChatSavedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId) + "/save", {
        method: "POST", branchId,
      });
  }
  unsaveChatMessage(branchId: string, conversationId: string, messageId: string) {
    return this.request<ChatSavedMessage[]>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId) + "/save", {
        method: "DELETE", branchId,
      });
  }
  editChatMessage(branchId: string, conversationId: string, messageId: string, body: string) {
    return this.request<ChatMessageRecord>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId), {
        method: "PATCH", branchId, body: { body },
      });
  }
  deleteChatMessage(branchId: string, conversationId: string, messageId: string) {
    return this.request<ChatMessageRecord>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId), {
        method: "DELETE", branchId,
      });
  }
  forwardChatMessage(branchId: string, conversationId: string, sourceConversationId: string, sourceMessageId: string, idempotencyKey: string) {
    return this.request<ChatMessageRecord>("pcg-chat",
      "/conversations/" + encodeURIComponent(conversationId) + "/forward", {
        method: "POST", branchId, idempotencyKey,
        body: { source_conversation_id: sourceConversationId, source_message_id: sourceMessageId },
      });
  }
  markChatRead(branchId: string, conversationId: string, messageId: string) {
    return this.request<{ read_through_message_id: string; read_at: string }>(
      "pcg-chat", "/conversations/" + encodeURIComponent(conversationId) + "/read", {
        method: "POST", branchId, body: { message_id: messageId },
      },
    );
  }
  issueChatSocketTicket(branchId: string, conversationId: string) {
    return this.request<ChatSocketTicketResult>(
      "pcg-chat", "/conversations/" + encodeURIComponent(conversationId) + "/socket-ticket", {
        method: "POST", branchId, body: {},
      },
    );
  }
  openChatSocket(ticket: string): WebSocket {
    if (!ticket || ticket.length > 2048) throw new TypeError("A valid chat connection ticket is required.");
    const url = new URL("/api/v1/chat/socket", this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("ticket", ticket);
    return new WebSocket(url.toString());
  }


  checkSmsSandboxConnection(branchId: string) {
    return this.request<SmsSandboxConnectionResult>("sms-sandbox", "/provider-check", {
      method: "GET",
      branchId,
    });
  }

  sendSmsSandboxTest(branchId: string, input: SmsSandboxTestInput) {
    const recipient = input.recipient.trim();
    const message = input.message.trim();
    if (!/^\+233\d{9}$/.test(recipient)) {
      throw new TypeError("Enter a Ghanaian mobile number in +233 format, for example +233241234567.");
    }
    if (!message || Array.from(message).length > 320) {
      throw new TypeError("Enter a message of 1–320 characters.");
    }
    return this.request<SmsSandboxTestResult>("sms-sandbox", "/sandbox-test", {
      method: "POST",
      branchId,
      body: { recipient, message },
    });
  }

  listSmsSandboxDeliveries(branchId: string, limit = 10) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new TypeError("Delivery history limit must be between 1 and 20.");
    }
    return this.request<SmsSandboxDeliveryRecord[]>("sms-sandbox", "/sandbox-deliveries", {
      method: "GET",
      branchId,
      query: { limit },
    });
  }

  getSmsLiveStatus(branchId: string) {
    return this.request<SmsLiveStatusResult>("sms-live", "/status", { method: "GET", branchId });
  }
  listSmsLiveHistory(branchId: string, limit = 10) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new TypeError("Live SMS history limit must be between 1 and 20.");
    return this.request<SmsLiveHistoryRecord[]>("sms-live", "/history", { method: "GET", branchId, query: { limit } });
  }
  sendSmsLive(branchId: string, contactId: string, message: string, idempotencyKey: string) {
    const normalizedMessage = message.trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(contactId) || !normalizedMessage || Array.from(normalizedMessage).length > 320) throw new TypeError("Choose a contact and enter a message of 1–320 characters.");
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) throw new TypeError("A valid SMS request key is required.");
    return this.request<SmsLiveSendResult>("sms-live", "/send", { method: "POST", branchId, idempotencyKey, body: { contact_id: contactId, message: normalizedMessage } });
  }
  recordSmsConsent(branchId: string, contactId: string, input: { status: "opted_in" | "opted_out"; source: "verbal" | "written" | "digital" | "import_verified" | "contact_request"; evidence_reference?: string }) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(contactId)) throw new TypeError("A valid contact is required.");
    return this.request<SmsConsentMutationResult>("sms-live", `/contacts/${encodeURIComponent(contactId)}/consent`, { method: "PATCH", branchId, body: input });
  }

  listContacts(branchId: string, options: { limit?: number; offset?: number; search?: string } = {}) {
    return this.request<ContactRecord[]>("staff-operations", "/contacts", {
      query: { branch_id: branchId, limit: options.limit ?? 25, offset: options.offset ?? 0, search: options.search },
    });
  }
  listContactAssignmentSummary(branchId: string) {
    return this.request<ContactAssignmentSummary[]>("staff-operations", "/contacts/assignment-summary", {
      query: { branch_id: branchId },
    });
  }
  getContact(branchId: string, contactId: string) {
    return this.request<ContactRecord>("staff-operations", `/contacts/${encodeURIComponent(contactId)}`, { query: { branch_id: branchId } });
  }
  createContact(input: ContactCreateInput) {
    if (input.team_id) {
      throw new TypeError("Team assignment is not part of the contact-capture operation.");
    }
    const body = {
      first_name: input.first_name,
      last_name: input.last_name,
      preferred_name: input.preferred_name,
      phone_e164: input.phone_e164,
      phone_display: input.phone_display,
      email: input.email_normalized,
      age_range: input.age_range,
      preferred_language: input.preferred_language,
      source_metadata: input.source_metadata,
    };
    return this.request<ContactRecord>("staff-operations", "/contacts", {
      method: "POST",
      query: { branch_id: input.branch_id },
      body,
      idempotencyKey: input.client_request_id,
    });
  }
  updateContact(branchId: string, contactId: string, input: ContactUpdateInput) {
    const body = {
      first_name: input.first_name,
      last_name: input.last_name,
      preferred_name: input.preferred_name,
      phone_e164: input.phone_e164,
      phone_display: input.phone_display,
      email: input.email_normalized,
      age_range: input.age_range,
      preferred_language: input.preferred_language,
    };
    const allowedBody = Object.fromEntries(
      Object.entries(body).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(allowedBody).length === 0) {
      throw new TypeError("Provide at least one supported contact field to update.");
    }
    return this.request<ContactRecord>("staff-operations", `/contacts/${encodeURIComponent(contactId)}`, {
      method: "PATCH", query: { branch_id: branchId }, body: allowedBody,
    });
  }

  listContactAssignmentHistory(branchId: string, contactId: string) {
    return this.request<ContactAssignmentHistoryRecord[]>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/assignment-history`,
      { query: { branch_id: branchId } },
    );
  }
  listContactNotes(branchId: string, contactId: string) {
    return this.request<ContactNote[]>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/notes`,
      { query: { branch_id: branchId } },
    );
  }
  createContactNote(branchId: string, contactId: string, input: ContactNoteCreateInput, idempotencyKey: string) {
    if (!/^[A-Za-z0-9:_-]{8,128}$/.test(idempotencyKey)) {
      throw new TypeError("A valid note idempotency key is required.");
    }
    return this.request<ContactNote>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/notes`,
      { method: "POST", query: { branch_id: branchId }, body: input, idempotencyKey },
    );
  }
  listContactInteractions(branchId: string, contactId: string) {
    return this.request<ContactInteraction[]>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/interactions`,
      { query: { branch_id: branchId } },
    );
  }
  createContactInteraction(
    branchId: string,
    contactId: string,
    input: ContactInteractionCreateInput,
    idempotencyKey: string,
  ) {
    if (!/^[A-Za-z0-9:_-]{8,128}$/.test(idempotencyKey)) {
      throw new TypeError("A valid interaction idempotency key is required.");
    }
    return this.request<ContactInteraction>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/interactions`,
      { method: "POST", query: { branch_id: branchId }, body: input, idempotencyKey },
    );
  }

  listContactFollowUpReports(branchId: string, contactId: string) {
    return this.request<ContactFollowUpReport[]>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/reports`,
      { query: { branch_id: branchId } },
    );
  }
  createContactFollowUpReport(
    branchId: string,
    contactId: string,
    input: ContactFollowUpReportCreateInput,
    idempotencyKey: string,
  ) {
    if (!/^[A-Za-z0-9:_-]{8,240}$/.test(idempotencyKey)) {
      throw new TypeError("A valid report idempotency key is required.");
    }
    return this.request<ContactFollowUpReport>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/reports`,
      { method: "POST", query: { branch_id: branchId }, body: input, idempotencyKey },
    );
  }

  assignContact(branchId: string, contactId: string, input: ContactAssignmentInput) {
    const reason = input.reason.trim();
    if (reason.length < 10 || reason.length > 500) {
      throw new TypeError("Choose exactly one active staff member or team and provide a reason of 10–500 characters.");
    }
    let body: { assignee_profile_id: string; reason: string } | { team_id: string; reason: string };
    if (typeof input.assignee_profile_id === "string" && input.assignee_profile_id.trim()) {
      body = { assignee_profile_id: input.assignee_profile_id.trim(), reason };
    } else if (typeof input.team_id === "string" && input.team_id.trim()) {
      body = { team_id: input.team_id.trim(), reason };
    } else {
      throw new TypeError("Choose exactly one active staff member or team.");
    }
    return this.request<ContactAssignmentResult>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/assign`,
      { method: "POST", query: { branch_id: branchId }, body },
    );
  }

  deleteContactAssignment(branchId: string, contactId: string, assignmentId: string, reason: string) {
    const normalizedReason = reason.trim();
    if (normalizedReason.length < 10 || normalizedReason.length > 500) {
      throw new TypeError("Provide a reason of 10–500 characters before permanently deleting this assignment.");
    }
    return this.request<{ deleted_assignment_id: string; unassigned_task_count: number | null; affected_historical_task_count: number | null }>(
      "staff-operations",
      `/contacts/${encodeURIComponent(contactId)}/assignments/${encodeURIComponent(assignmentId)}`,
      { method: "DELETE", query: { branch_id: branchId }, body: { reason: normalizedReason } },
    );
  }

  listFollowUpTasks(branchId: string, options: { limit?: number; offset?: number; status?: "all" | FollowUpTask["status"] } = {}) {
    return this.request<FollowUpTask[]>("staff-operations", "/followup/tasks", {
      branchId,
      query: { limit: options.limit ?? 25, offset: options.offset ?? 0, status: options.status },
    });
  }
  createFollowUpTask(input: TaskCreateInput) {
    assertExactlyOneTaskTarget(input);
    const { branch_id, client_request_id, ...body } = input;
    return this.request<FollowUpTask>("staff-operations", "/followup/tasks", {
      method: "POST",
      query: { branch_id },
      body,
      idempotencyKey: client_request_id,
    });
  }
  updateFollowUpTask(branchId: string, taskId: string, input: TaskUpdateInput) {
    return this.request<FollowUpTask>("staff-operations", `/followup/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH", query: { branch_id: branchId }, body: input,
    });
  }
  reassignFollowUpTask(branchId: string, taskId: string, input: TaskReassignmentInput) {
    assertValidTaskReassignment(input);
    return this.request<FollowUpTask>("staff-operations", `/followup/tasks/${encodeURIComponent(taskId)}/assign`, {
      method: "POST", query: { branch_id: branchId }, body: input,
    });
  }

  listStaffDirectory(branchId: string, options: { limit?: number; offset?: number; search?: string } = {}) {
    return this.request<StaffDirectoryEntry[]>("staff-operations", "/staff", {
      query: { branch_id: branchId, limit: options.limit ?? 25, offset: options.offset ?? 0, search: options.search },
    });
  }

  assignStaffRole(branchId: string, targetProfileId: string, roleCode: StandardStaffRoleCode, reason: string) {
    return this.request<{ id: string; target_profile_id: string; role_code: StandardStaffRoleCode; branch_id: string; starts_at: string; ends_at: string | null }>(
      "staff-role-operations", "/staff/roles", {
        method: "POST", branchId,
        body: { target_profile_id: targetProfileId, role_code: roleCode, starts_at: new Date().toISOString(), ends_at: null, reason },
      },
    );
  }
  revokeStaffRole(branchId: string, assignmentId: string, reason: string) {
    return this.request<{ revoked_assignment_id: string }>(
      "staff-role-operations", "/staff/roles/" + encodeURIComponent(assignmentId), {
        method: "DELETE", branchId, body: { reason },
      },
    );
  }
  listAdminElevationRequests(branchId: string) {
    return this.request<StaffRoleApprovalRequest[]>("staff-role-operations", "/staff/role-elevations", { branchId });
  }
  requestAdminElevation(branchId: string, targetProfileId: string, reason: string) {
    return this.request<{ id: string; target_profile_id: string; status: string }>(
      "staff-role-operations", "/staff/role-elevations", {
        method: "POST", branchId, body: { target_profile_id: targetProfileId, reason },
      },
    );
  }
  reviewAdminElevation(branchId: string, requestId: string, decision: "approve" | "reject", reason: string) {
    return this.request<{ elevation_request_id: string; assignment_id?: string; status: string }>(
      "staff-role-operations", "/staff/role-elevations/" + encodeURIComponent(requestId) + "/" + decision, {
        method: "POST", branchId, body: { review_reason: reason },
      },
    );
  }
  listAdminRevocationRequests(branchId: string) {
    return this.request<StaffRoleApprovalRequest[]>("staff-role-operations", "/staff/role-revocations", { branchId });
  }
  requestAdminRevocation(branchId: string, assignmentId: string, reason: string) {
    return this.request<{ id: string; assignment_id: string; status: string }>(
      "staff-role-operations", "/staff/role-revocations", {
        method: "POST", branchId, body: { assignment_id: assignmentId, reason },
      },
    );
  }
  reviewAdminRevocation(branchId: string, requestId: string, decision: "approve" | "reject", reason: string) {
    return this.request<{ revocation_request_id: string; status: string }>(
      "staff-role-operations", "/staff/role-revocations/" + encodeURIComponent(requestId) + "/" + decision, {
        method: "POST", branchId, body: { review_reason: reason },
      },
    );
  }

  createStaffAccount(input: StaffAccountCreateInput) {
    return this.request<{
      staff_profile_id: string;
      email: string;
      role_code: StaffAccountCreateInput["role_code"];
      account_created: true;
      email_sent: false;
      must_change_password: true;
      temporary_password: string;
      manual_handoff_required: true;
      password_expires_in_hours: number;
    }>("staff-auth", "/admin/staff", { method: "POST", body: input });
  }

  deleteStaffAccount(staffProfileId: string, branchId: string, reason: string) {
    return this.request<{
      staff_profile_id: string;
      account_deleted: true;
      credentials_removed: true;
      identity_anonymized: true;
      historical_references_preserved: true;
    }>(
      "staff-access-operations",
      `/staff/${encodeURIComponent(staffProfileId)}/accounts`,
      { method: "DELETE", query: { branch_id: branchId }, body: { reason } },
    );
  }

  listStaffPasswordResetRequests(branchId: string) {
    return this.request<StaffPasswordResetRequest[]>(
      "staff-auth",
      "/admin/password-reset-requests",
      { query: { branch_id: branchId } },
    );
  }
  approveStaffPasswordResetRequest(branchId: string, requestId: string, reason: string) {
    return this.request<{
      status: string;
      email: string;
      temporary_password_sent: boolean;
      must_change_password: boolean;
      temporary_password?: string;
      manual_handoff_required?: boolean;
    }>(
      "staff-auth",
      `/admin/password-reset-requests/${encodeURIComponent(requestId)}/approve`,
      { method: "POST", body: { branch_id: branchId, reason } },
    );
  }
  denyStaffPasswordResetRequest(branchId: string, requestId: string, reason: string) {
    return this.request<{ status: string }>(
      "staff-auth",
      `/admin/password-reset-requests/${encodeURIComponent(requestId)}/deny`,
      { method: "POST", body: { branch_id: branchId, reason } },
    );
  }
  listEventDrafts(branchId: string, options: { limit?: number; offset?: number } = {}) {
    return this.request<EventDraftRecord[]>("event-operations", "/events", {
      query: { branch_id: branchId, limit: options.limit ?? 50, offset: options.offset ?? 0 },
    });
  }
  createEventDraft(input: EventDraftCreateInput) {
    return this.request<EventDraftRecord>("event-operations", "/events", { method: "POST", body: input });
  }
  updateEventDraft(branchId: string, eventId: string, input: EventDraftPatchInput) {
    return this.request<EventDraftRecord>("event-operations", "/events/" + encodeURIComponent(eventId), {
      method: "PATCH", query: { branch_id: branchId }, body: input,
    });
  }
  publishEvent(branchId: string, eventId: string) {
    return this.request<EventDraftRecord>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/publish",
      { method: "POST", query: { branch_id: branchId } },
    );
  }

  cancelEventDraft(branchId: string, eventId: string) {
    return this.request<{ event_id: string; status: string }>("event-operations", "/events/" + encodeURIComponent(eventId) + "/cancel", {
      method: "POST", query: { branch_id: branchId },
    });
  }



  listAssignedPrayerRequests(
    branchId: string,
    options: { limit?: number; offset?: number } = {},
  ) {
    return this.request<AssignedPrayerInbox>(
      "pastoral-operations",
      "/prayer/requests/assigned",
      {
        branchId,
        query: {
          limit: options.limit ?? 25,
          offset: options.offset ?? 0,
        },
      },
    );
  }


  listEventAttendance(branchId: string, eventId: string) {
    return this.request<EventAttendanceWorkspace>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/attendance",
      { query: { branch_id: branchId } },
    );
  }
  recordEventAttendance(
    branchId: string,
    eventId: string,
    input: EventAttendanceInput,
  ) {
    return this.request<EventAttendanceResult>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/attendance",
      { method: "POST", query: { branch_id: branchId }, body: input },
    );
  }

  getEventCloseout(branchId: string, eventId: string) {
    return this.request<EventCloseoutWorkspace>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/closeout",
      { query: { branch_id: branchId } },
    );
  }
  submitEventCloseout(
    branchId: string,
    eventId: string,
    input: { idempotency_key: string; summary_notes: string | null },
  ) {
    return this.request<EventCloseoutSubmissionResult>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/closeout/submit",
      { method: "POST", query: { branch_id: branchId }, body: input },
    );
  }
  reviewEventCloseout(
    branchId: string,
    eventId: string,
    input: {
      idempotency_key: string;
      decision: "approved" | "returned";
      reason: string | null;
    },
  ) {
    return this.request<EventCloseoutSubmissionResult>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/closeout/review",
      { method: "POST", query: { branch_id: branchId }, body: input },
    );
  }

  getEventAssignments(branchId: string, eventId: string) {
    return this.request<EventAssignmentWorkspace>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/assignments",
      { query: { branch_id: branchId } },
    );
  }
  createEventStaffAssignment(branchId: string, eventId: string, input: EventStaffAssignmentInput) {
    return this.request<EventStaffAssignmentRecord>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/staff-assignments",
      { method: "POST", query: { branch_id: branchId }, body: input },
    );
  }
  createEventTeamAssignment(branchId: string, eventId: string, input: EventTeamAssignmentInput) {
    return this.request<EventTeamAssignmentRecord>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/team-assignments",
      { method: "POST", query: { branch_id: branchId }, body: input },
    );
  }
  revokeEventAssignment(branchId: string, eventId: string, kind: "staff" | "team", assignmentId: string) {
    const resource = kind === "staff" ? "staff-assignments" : "team-assignments";
    return this.request<{ id: string; revoked_at: string }>(
      "event-operations",
      "/events/" + encodeURIComponent(eventId) + "/" + resource + "/" +
        encodeURIComponent(assignmentId) + "/revoke",
      { method: "POST", query: { branch_id: branchId } },
    );
  }

  listStaffNotifications(branchId: string, limit = 30) {
    return this.request<StaffNotificationInbox>("staff-notifications", "/notifications", {
      query: { branch_id: branchId, limit },
    });
  }
  markStaffNotificationRead(branchId: string, notificationId: string) {
    return this.request<{ updated: boolean }>("staff-notifications", "/notifications/" + encodeURIComponent(notificationId) + "/read", {
      method: "POST", body: { branch_id: branchId },
    });
  }
  markAllStaffNotificationsRead(branchId: string) {
    return this.request<{ updated_count: number }>("staff-notifications", "/notifications/read-all", {
      method: "POST", body: { branch_id: branchId },
    });
  }
  getStaffPushPublicKey(branchId: string) {
    return this.request<{ public_key: string }>("staff-notifications", "/push/public-key", {
      query: { branch_id: branchId },
    });
  }
  checkStaffPushSubscription(branchId: string, endpoint: string) {
    return this.request<{ subscribed: boolean }>("staff-notifications", "/push/subscriptions/status", {
      method: "POST", body: { branch_id: branchId, endpoint },
    });
  }
  saveStaffPushSubscription(branchId: string, subscription: StaffPushSubscriptionInput) {
    return this.request<{ subscribed: boolean }>("staff-notifications", "/push/subscriptions", {
      method: "POST",
      body: { branch_id: branchId, endpoint: subscription.endpoint, keys: subscription.keys },
    });
  }
  removeStaffPushSubscription(branchId: string, endpoint: string) {
    return this.request<{ removed: boolean }>("staff-notifications", "/push/subscriptions", {
      method: "DELETE", body: { branch_id: branchId, endpoint },
    });
  }

  async uploadEventFlyer(branchId: string, eventId: string, file: File): Promise<ApiEnvelope<EventFlyerResult>> {
    const url = new URL("/api/v1/events/" + encodeURIComponent(eventId) + "/flyer", this.baseUrl);
    const headers = new Headers({ Accept: "application/json", "X-Branch-Id": branchId });
    const form = new FormData();
    form.set("file", file);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    let response: Response;
    try {
      response = await this.fetcher(url.toString(), {
        method: "POST", headers, body: form, credentials: "include", cache: "no-store", signal: controller.signal,
      });
    } catch (error) {
      throw new CmiApiError(0, "NETWORK_ERROR", requestErrorDetail(error), null);
    } finally {
      clearTimeout(timeout);
    }
    const payload = parseJson(await response.text()) as (ApiEnvelope<EventFlyerResult> & ApiErrorBody) | null;
    const requestId = payload?.request_id ?? response.headers.get("X-Request-Id");
    if (!response.ok) {
      throw new CmiApiError(response.status, payload?.error?.code ?? "EVENT_FLYER_UPLOAD_FAILED",
        payload?.error?.message ?? "The flyer upload could not be completed.", requestId ?? null);
    }
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new CmiApiError(502, "INVALID_RESPONSE", "The server returned an unexpected response.", requestId ?? null);
    }
    return payload;
  }
  getEventFlyerPreview(branchId: string, eventId: string) {
    return this.request<EventFlyerResult>("event-flyers", "/events/" + encodeURIComponent(eventId), {
      query: { branch_id: branchId },
    });
  }
  removeEventFlyer(branchId: string, eventId: string) {
    return this.request<{ removed: boolean }>("event-flyers", "/events/" + encodeURIComponent(eventId) + "/remove", {
      method: "POST", query: { branch_id: branchId },
    });
  }

  handoverTeam(branchId: string, teamId: string, input: { target_team_id: string; reason: string; confirm_end_memberships: true }) {
    return this.request<{
      id: string;
      deactivated: boolean;
      target_team_id: string;
      transferred: { contacts: number; followup_tasks: number; event_responsibilities: number };
      ended_memberships: number;
      completed_at: string;
    }>("team-operations", "/teams/" + encodeURIComponent(teamId) + "/handover", {
      method: "POST", query: { branch_id: branchId }, branchId, body: input,
    });
  }
  getTeamPlacementState(branchId: string) {
    return this.request<TeamPlacementState>("team-operations", "/team-placement", { branchId });
  }
  submitTeamPlacementRequest(branchId: string, input: { team_id?: string; requested_team_name?: string; reason: string }) {
    return this.request<{ id: string; status: "requested" }>("team-operations", "/team-placement", {
      method: "POST", branchId, body: input,
    });
  }
  listTeamPlacementRequests(branchId: string) {
    return this.request<TeamPlacementReviewData>("team-operations", "/team-placement-requests", {
      query: { branch_id: branchId }, branchId,
    });
  }
  reviewTeamPlacementRequest(branchId: string, requestId: string, decision: "approve" | "reject", review_note?: string) {
    return this.request<{ id: string; status: "approved" | "rejected"; assigned_team_id?: string; membership_id?: string }>(
      "team-operations", "/team-placement-requests/" + encodeURIComponent(requestId) + "/" + decision, {
        method: "POST", query: { branch_id: branchId }, branchId, body: { review_note: review_note ?? "" },
      },
    );
  }

  listTeams(branchId: string) {
    return this.request<TeamWorkspaceData>("team-operations", "/teams", {
      query: { branch_id: branchId },
    });
  }
  createTeam(input: TeamCreateInput) {
    return this.request<TeamMutationResult>("team-operations", "/teams", {
      method: "POST",
      body: input,
    });
  }
  updateTeam(branchId: string, teamId: string, input: TeamPatchInput) {
    return this.request<TeamMutationResult>("team-operations", "/teams/" + encodeURIComponent(teamId), {
      method: "PATCH",
      query: { branch_id: branchId },
      body: input,
    });
  }
  deleteTeam(branchId: string, teamId: string, input: { reason: string; confirmation: string }) {
    return this.request<{ id: string; deleted: true; deleted_at: string; historical_records_preserved: true }>(
      "team-operations", "/teams/" + encodeURIComponent(teamId), {
        method: "DELETE",
        query: { branch_id: branchId },
        body: input,
      },
    );
  }
  addTeamMember(branchId: string, teamId: string, input: TeamMemberCreateInput) {
    return this.request<TeamMembershipMutationResult>("team-operations", "/teams/" + encodeURIComponent(teamId) + "/members", {
      method: "POST",
      query: { branch_id: branchId },
      body: input,
    });
  }
  updateTeamMemberRole(branchId: string, teamId: string, membershipId: string, input: TeamMemberRoleInput) {
    return this.request<TeamMembershipMutationResult>("team-operations", "/teams/" + encodeURIComponent(teamId) + "/members/" + encodeURIComponent(membershipId), {
      method: "PATCH",
      query: { branch_id: branchId },
      body: input,
    });
  }
  revokeTeamMember(branchId: string, teamId: string, membershipId: string) {
    return this.request<TeamMembershipMutationResult>("team-operations", "/teams/" + encodeURIComponent(teamId) + "/members/" + encodeURIComponent(membershipId) + "/revoke", {
      method: "POST",
      query: { branch_id: branchId },
    });
  }

  readPrayerRequest(branchId: string, requestId: string, accessMode: "assigned" | "oversight", reasonCode?: string) {
    return this.request<unknown>("pastoral-operations", `/prayer/requests/${encodeURIComponent(requestId)}/read`, {
      method: "POST", body: { branch_id: branchId, access_mode: accessMode, ...(reasonCode ? { reason_code: reasonCode } : {}) },
    });
  }
  readCareRecord(branchId: string, recordId: string, accessMode: "assigned" | "oversight", reasonCode?: string) {
    return this.request<unknown>("pastoral-operations", `/care/records/${encodeURIComponent(recordId)}/read`, {
      method: "POST", body: { branch_id: branchId, access_mode: accessMode, ...(reasonCode ? { reason_code: reasonCode } : {}) },
    });
  }
  getPublicContent<T = unknown>(resource: string, query: Record<string, string | number | undefined> = {}) {
    return this.request<T>("public-content", "", { authenticated: false, query: { resource, ...query } });
  }
}

export function createConfiguredCmiApiClient(getAccessToken: AccessTokenProvider): CmiApiClient {
  return new CmiApiClient({}, getAccessToken);
}
