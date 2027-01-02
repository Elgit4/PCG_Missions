import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Activity, AlertTriangle, CalendarClock, CalendarDays, CheckCircle2, ClipboardList, HandHeart, KeyRound, LogOut, MessageCircle, MessageSquareText, MoreHorizontal, Network, PanelLeftClose, PanelLeftOpen, Phone, Plus, Search, ShieldCheck, Users, X, XCircle } from "lucide-react";
import { StaffNotificationCenter } from "./StaffNotificationCenter";
import { ElTechWordmark } from "./ElTechWordmark";
import { canOpenStaffPage, getAvailableStaffPages, hasCapability, hasIdentityCapture, hasIdentityRead } from "../lib/capabilities";
import type { ContactAssignmentSummary, ContactCreateInput, ContactRecord, FollowUpTask, StaffAccountCreateInput, StaffDirectoryEntry, StaffPasswordResetRequest, StaffRoleApprovalRequest, StaffSession, StandardStaffRoleCode, TaskCreateInput, TaskReassignmentInput, TeamRecord } from "../lib/cmi-api";
import { CmiApiClient, CmiApiError } from "../lib/cmi-api";
import { ThemeToggle } from "../lib/theme";
import { formatApplicationError } from "../lib/error-messages";
import { validateStaffAccountCreateInput } from "../lib/staff-account-validation";
import { branchLocalInputToIso } from "../lib/branch-time";
import { normalizeContactPhoneNumber } from "../lib/contact-phone";
import {
  getWorkspacePageStorage,
  persistWorkspacePage,
  readPersistedWorkspacePage,
  withWorkspacePageHistoryState,
  workspacePageFromHistoryState,
  workspacePageStorageKey,
  type WorkspacePage,
} from "../lib/workspace-navigation";

const OperationsWorkspace = lazy(async () => ({
  default: (await import("./OperationsWorkspace")).OperationsWorkspace,
}));
const TeamAdministrationWorkspace = lazy(async () => ({
  default: (await import("./TeamAdministrationWorkspace")).TeamAdministrationWorkspace,
}));
const PrayerRequestsWorkspace = lazy(async () => ({
  default: (await import("./PrayerRequestsWorkspace")).PrayerRequestsWorkspace,
}));
const ContactDetailDialog = lazy(async () => ({
  default: (await import("./ContactDetailDialog")).ContactDetailDialog,
}));
const OverviewDashboard = lazy(async () => ({
  default: (await import("./OverviewDashboard")).OverviewDashboard,
}));
const SmsSandboxWorkspace = lazy(async () => ({
  default: (await import("./SmsSandboxWorkspace")).SmsSandboxWorkspace,
}));
const SmsLiveWorkspace = lazy(async () => ({
  default: (await import("./SmsLiveWorkspace")).SmsLiveWorkspace,
}));
const ChatWorkspace = lazy(async () => ({
  default: (await import("./ChatWorkspace")).ChatWorkspace,
}));

type Page = WorkspacePage;
type TaskStatusFilter = "all" | "open" | "in_progress" | "completed" | "cancelled" | "overdue" | "today" | "upcoming" | "unscheduled";
interface StaffWorkspaceProps { api: CmiApiClient; session: StaffSession; onSignOut: () => Promise<void>; installAction?: ReactNode }

function messageFor(error: unknown): string {
  return formatApplicationError(error);
}
function displayName(contact: ContactRecord): string {
  return contact.preferred_name?.trim() || [contact.first_name, contact.last_name].filter(Boolean).join(" ");
}

const FOLLOWUP_TASK_ELIGIBLE_ROLE_CODES = new Set([
  "admin_pastor", "coordinator", "team_leader", "field_worker", "follow_up_volunteer",
]);

function isEligibleFollowupTaskStaff(member: StaffDirectoryEntry): boolean {
  const now = Date.now();
  return member.account_status === "active" && member.roles.some((role) => {
    const startsAt = Date.parse(role.starts_at);
    const endsAt = role.ends_at ? Date.parse(role.ends_at) : Number.POSITIVE_INFINITY;
    return FOLLOWUP_TASK_ELIGIBLE_ROLE_CODES.has(role.code) &&
      Number.isFinite(startsAt) && startsAt <= now &&
      (!role.ends_at || (Number.isFinite(endsAt) && endsAt > now));
  });
}

function isEligibleFollowupTaskTeam(team: TeamRecord): boolean {
  return team.is_active && team.has_eligible_followup_leader === true;
}
function formatDate(value: string | null, timeZone: string): string {
  if (!value) return "No due date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
}
function statusLabel(status: string): string {
  return status.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}
function priorityLabel(priority: number): string {
  return ({
    1: "Urgent",
    2: "Normal",
    3: "Low",
    4: "Very low",
    5: "Minimal",
  } as Record<number, string>)[priority] ?? "Unspecified";
}

function FeedbackMark({ success = false }: { success?: boolean }) {
  return (
    <span className={"cmi-feedback-art" + (success ? " is-success" : "")} aria-hidden="true">
      {success ? <CheckCircle2 size={23} strokeWidth={1.8} /> : <AlertTriangle size={23} strokeWidth={1.8} />}
    </span>
  );
}

function FeedbackMessage({ kind, message, onDismiss }: {
  kind: "error" | "success";
  message: string;
  onDismiss?: () => void;
}) {
  const success = kind === "success";
  return (
    <div className={"cmi-feedback-card " + (success ? "is-success" : "is-error")} role={success ? "status" : "alert"}>
      <FeedbackMark success={success} />
      <div className="cmi-feedback-copy">
        <strong>{success ? "All set" : "We couldn't complete that"}</strong>
        <p>{message}</p>
      </div>
      {onDismiss && (
        <button type="button" className="cmi-feedback-dismiss" onClick={onDismiss} aria-label="Dismiss message">
          <XCircle size={17} />
        </button>
      )}
    </div>
  );
}

function navigationIcon(item: Page, size = 18) {
  switch (item) {
    case "Overview": return <Activity size={size} strokeWidth={1.9} />;
    case "Contacts": return <Users size={size} strokeWidth={1.9} />;
    case "Follow-up": return <ClipboardList size={size} strokeWidth={1.9} />;
    case "Events": return <CalendarDays size={size} strokeWidth={1.9} />;
    case "Teams": return <Network size={size} strokeWidth={1.9} />;
    case "Prayer": return <HandHeart size={size} strokeWidth={1.9} />;
    case "Chat": return <MessageCircle size={size} strokeWidth={1.9} />;
    case "SMS sandbox": return <MessageSquareText size={size} strokeWidth={1.9} />;
    case "SMS": return <MessageSquareText size={size} strokeWidth={1.9} />;
    case "Staff": return <Users size={size} strokeWidth={1.9} />;
    case "Access requests": return <KeyRound size={size} strokeWidth={1.9} />;
  }
}

function navigationLabel(item: Page): string {
  if (item === "Follow-up") return "Follow-up tasks";
  if (item === "Prayer") return "Prayer requests";
  if (item === "Chat") return "PCG Chat";
  return item;
}
function isOverdue(task: FollowUpTask): boolean {
  return (task.status === "open" || task.status === "in_progress") &&
    !!task.due_at && new Date(task.due_at).getTime() < Date.now();
}

function isTaskAssignedToStaff(
  task: FollowUpTask,
  userId: string,
  profileId: string,
  teams: TeamRecord[],
): boolean {
  if (task.assignee_user_id === userId) return true;
  if (!task.team_id) return false;
  const now = Date.now();
  const team = teams.find((item) => item.id === task.team_id && item.is_active);
  return !!team?.members.some((member) =>
    member.staff_profile_id === profileId &&
    member.staff?.account_status === "active" &&
    new Date(member.starts_at).getTime() <= now &&
    (member.ends_at === null || new Date(member.ends_at).getTime() > now)
  );
}

function WorkspaceSkeleton({ page }: { page: Page }) {
  const isOverview = page === "Overview";
  const isTable = page === "Contacts" || page === "Staff" || page === "Follow-up" || page === "Access requests";
  return (
    <div className="cmi-loading-skeleton" role="status" aria-label={`Loading ${page.toLowerCase()} workspace`}>
      <span className="cmi-skeleton-sr">Loading workspace content</span>
      {isOverview ? (
        <>
          <div className="cmi-skeleton-welcome">
            <div className="cmi-skeleton-copy"><i className="cmi-skeleton-line short" /><i className="cmi-skeleton-line title" /><i className="cmi-skeleton-line medium" /></div>
            <i className="cmi-skeleton-mark" />
          </div>
          <div className="cmi-skeleton-stats">{[1, 2, 3, 4].map((item) => <div className="cmi-skeleton-stat" key={item}><i className="cmi-skeleton-line short" /><i className="cmi-skeleton-line number" /><i className="cmi-skeleton-line medium" /></div>)}</div>
          <div className="cmi-skeleton-grid">
            <div className="cmi-skeleton-panel"><i className="cmi-skeleton-line medium" /><i className="cmi-skeleton-line title" /><i className="cmi-skeleton-line long" /><i className="cmi-skeleton-line long" /><i className="cmi-skeleton-line medium" /></div>
            <div className="cmi-skeleton-panel"><i className="cmi-skeleton-line medium" /><i className="cmi-skeleton-line title" />{[1, 2, 3].map((item) => <i className="cmi-skeleton-row" key={item}><b /><span><i /><i /></span></i>)}</div>
          </div>
        </>
      ) : (
        <div className="cmi-skeleton-panel cmi-skeleton-page">
          <div className="cmi-skeleton-heading"><span><i className="cmi-skeleton-line short" /><i className="cmi-skeleton-line title" /><i className="cmi-skeleton-line medium" /></span><i className="cmi-skeleton-action" /></div>
          {isTable && <i className="cmi-skeleton-search" />}
          {Array.from({ length: isTable ? 5 : 3 }, (_, index) => <i className="cmi-skeleton-row" key={index}><b /><span><i /><i /></span><em /></i>)}
        </div>
      )}
    </div>
  );
}

export function StaffWorkspace({ api, session, onSignOut, installAction }: StaffWorkspaceProps) {
  const branchId = session.branches[0]?.id ?? "";
  const [page, setPageState] = useState<Page>(() => {
    if (typeof window !== "undefined") {
      const requestedView = new URLSearchParams(window.location.search).get("view");
      if (requestedView === "access-requests") return "Access requests";
      if (requestedView === "contacts" && hasCapability(session, "contacts.read", branchId)) return "Contacts";
      if (requestedView === "chat" && hasCapability(session, "chat.use", branchId)) return "Chat";
    }
    return "Overview";
  });
  const activePageRef = useRef<Page>(page);
  const pullStartY = useRef<number | null>(null);
  const navigationStorageKey = workspacePageStorageKey(session.staff.id, branchId);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactsTotal, setContactsTotal] = useState(0);
  const [recentContacts, setRecentContacts] = useState<ContactRecord[]>([]);
  const [recentContactsTotal, setRecentContactsTotal] = useState(0);
  const [assignmentProgress, setAssignmentProgress] = useState<ContactAssignmentSummary[]>([]);
  const [selectedContact, setSelectedContact] = useState<ContactRecord | null>(null);
  const [requestedContactId] = useState(() => typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("contact_id")?.trim() ?? ""
    : "");
  const [tasks, setTasks] = useState<FollowUpTask[]>([]);
  const [taskStatusFilter, setTaskStatusFilter] = useState<TaskStatusFilter>("all");
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);
  const [reassigningTaskId, setReassigningTaskId] = useState<string | null>(null);
  const [savingReassignmentId, setSavingReassignmentId] = useState<string | null>(null);
  const [resetRequests, setResetRequests] = useState<StaffPasswordResetRequest[]>([]);
  const [staffMembers, setStaffMembers] = useState<StaffDirectoryEntry[]>([]);
  const [staffDirectoryQuery, setStaffDirectoryQuery] = useState("");
  const [staffDirectoryStatus, setStaffDirectoryStatus] = useState<"all" | "active" | "other">("all");
  const [expandedStaffId, setExpandedStaffId] = useState<string | null>(null);
  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [showStaffForm, setShowStaffForm] = useState(false);
  const [credentialHandoff, setCredentialHandoff] = useState<{
    email: string;
    password: string;
    expiresInHours: number;
  } | null>(null);
  const [credentialCopied, setCredentialCopied] = useState(false);
  const [credentialCopyError, setCredentialCopyError] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [navigationQuery, setNavigationQuery] = useState("");
  const [staffDeleteEdit, setStaffDeleteEdit] = useState<{ profileId: string; fullName: string } | null>(null);
  const [staffDeleteReason, setStaffDeleteReason] = useState("");
  const [staffDeleteConfirmation, setStaffDeleteConfirmation] = useState("");
  const [roleAction, setRoleAction] = useState<{
    profileId: string;
    action: "assign" | "revoke" | "elevate" | "revoke_admin";
    assignmentId?: string;
    roleName?: string;
  } | null>(null);
  const [roleActionReason, setRoleActionReason] = useState("");
  const [roleActionCode, setRoleActionCode] = useState<StandardStaffRoleCode>("field_worker");
  const [elevationRequests, setElevationRequests] = useState<StaffRoleApprovalRequest[]>([]);
  const [revocationRequests, setRevocationRequests] = useState<StaffRoleApprovalRequest[]>([]);
  const [roleReviewReasons, setRoleReviewReasons] = useState<Record<string, string>>({});
  const [processingRoleRequestId, setProcessingRoleRequestId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [resetReasons, setResetReasons] = useState<Record<string, string>>({});
  const [processingResetId, setProcessingResetId] = useState<string | null>(null);
  const [contactsHasMore, setContactsHasMore] = useState(false);
  const [tasksHasMore, setTasksHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [workspaceRefreshVersion, setWorkspaceRefreshVersion] = useState(0);
  const [lastWorkspaceCheckAt, setLastWorkspaceCheckAt] = useState<number | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [query, setQuery] = useState("");
  const [contactOwnerFilter, setContactOwnerFilter] = useState<"all" | "unassigned" | "mine">("all");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [showContactForm, setShowContactForm] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskContactId, setTaskContactId] = useState("");
  const [taskContactQuery, setTaskContactQuery] = useState("");
  const [debouncedTaskContactQuery, setDebouncedTaskContactQuery] = useState("");
  const [taskContactResults, setTaskContactResults] = useState<ContactRecord[]>([]);
  const [taskContactLoading, setTaskContactLoading] = useState(false);
  const [taskContactError, setTaskContactError] = useState("");
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const contactRequestRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const contactDeepLinkStarted = useRef(false);
  const taskRequestRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const paginationVersion = useRef(0);
  const taskMutationInFlight = useRef(false);
  const staffMutationInFlight = useRef(false);
  const passwordResetReviewInFlight = useRef(false);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [query]);

  useEffect(() => {
    const timeout = window.setTimeout(
      () => setDebouncedTaskContactQuery(taskContactQuery.trim()),
      250,
    );
    return () => window.clearTimeout(timeout);
  }, [taskContactQuery]);




  const canReadContacts = canOpenStaffPage(session, "Contacts", branchId);
  const canReadTasks = canOpenStaffPage(session, "Follow-up", branchId);
  const canViewAssignmentProgress = session.roles.some((role) => role.code === "admin_pastor" && role.branch_id === branchId);
  const canCreateContacts = hasCapability(session, "contact.capture.create", branchId);
  const canUpdateContacts = hasCapability(session, "contact.update.scoped", branchId);
  const canUpdateContactIdentity = hasCapability(session, "contact.identity.update.scoped", branchId);
  const canUpdatePrivateFields = hasCapability(session, "contacts.private_fields.update", branchId);
  const canReadContactNotes = hasCapability(session, "contact.note.read.scoped", branchId);
  const canCreateContactNotes = hasCapability(session, "contact.note.create", branchId);
  const canRecordContactInteraction = hasCapability(session, "contact.interaction.record", branchId);
  const taskCreateGrant = session.capabilities.find((grant) =>
    grant.code === "followup.task.create" && grant.branch_id === branchId
  );
  // Hide queue-management entry points from execution-only roles even if a
  // stale or accidentally over-broad capability grant reaches the session.
  // The Worker independently enforces this role allowlist on every POST.
  const canManageTaskQueue = session.roles.some((role) =>
    role.branch_id === branchId &&
    ["admin_pastor", "coordinator", "team_leader"].includes(role.code)
  );
  const canCreateTasks = canManageTaskQueue && !!taskCreateGrant &&
    (taskCreateGrant.scope_mode === "branch" || taskCreateGrant.scope_mode === "team");
  const canUpdateTasks = hasCapability(session, "followup.task.update.scoped", branchId);
  const canManagePasswordResets = hasCapability(session, "staff.password_reset.manage", branchId);
  const canTestSmsSandbox = hasCapability(session, "sms.sandbox.test", branchId);
  const canSendSmsLive = hasCapability(session, "sms.live.send", branchId);
  const canManageSmsConsent = hasCapability(session, "sms.consent.manage", branchId);
  const canUseSmsLive = canSendSmsLive || canManageSmsConsent;
  const canReadStaffDirectory = hasCapability(session, "staff.directory.read", branchId);
  const canReadTeams = hasCapability(session, "team.read", branchId);
  const canAssignFollowUp = canManageTaskQueue && hasCapability(session, "followup.assign", branchId) &&
    (canReadStaffDirectory || canReadTeams);
  const followUpAssignGrant = session.capabilities.find((grant) => grant.code === "followup.assign" && grant.branch_id === branchId);
  const canSelfAssignTask = !!taskCreateGrant && taskCreateGrant.scope_mode === "branch" &&
    followUpAssignGrant?.scope_mode === "branch";
  const canAssignFollowUpToStaff = canAssignFollowUp && followUpAssignGrant?.scope_mode === "branch" && canReadStaffDirectory;
  const canAssignContacts = canManageTaskQueue && hasCapability(session, "contacts.assign", branchId) &&
    (canReadStaffDirectory || canReadTeams);
  const eligibleFollowupTeams = teams.filter(isEligibleFollowupTaskTeam);
  const canCreateTaskFromWorkspace = !!taskCreateGrant && !!followUpAssignGrant &&
    taskCreateGrant.scope_mode === followUpAssignGrant.scope_mode &&
    canAssignFollowUp && canReadContacts &&
    (taskCreateGrant.scope_mode === "branch" ||
      (taskCreateGrant.scope_mode === "team" && eligibleFollowupTeams.length > 0));
  const canAssignStaffRoles = hasCapability(session, "staff.role.assign", branchId);
  const canApproveStaffRoles = hasCapability(session, "staff.role.approve", branchId);
  const canManageStaffAccounts = hasCapability(session, "staff.account.manage", branchId);
  const canCreateStaffAccounts = hasCapability(session, "staff.account.manage", branchId) && hasCapability(session, "access.role.assign", branchId);
  useEffect(() => {
    if (
      !showTaskForm || !canReadContacts ||
      debouncedTaskContactQuery.length < 2
    ) {
      setTaskContactLoading(false);
      setTaskContactError("");
      if (!taskContactId) setTaskContactResults([]);
      return;
    }
    let active = true;
    setTaskContactLoading(true);
    setTaskContactError("");
    api.listContacts(branchId, {
      limit: 12,
      offset: 0,
      search: debouncedTaskContactQuery,
    }).then((result) => {
      if (active) setTaskContactResults(result.data);
    }).catch((error: unknown) => {
      if (!active) return;
      if (error instanceof CmiApiError && error.status === 401) {
        expireSession();
        return;
      }
      setTaskContactResults([]);
      setTaskContactError(messageFor(error));
    }).finally(() => {
      if (active) setTaskContactLoading(false);
    });
    return () => {
      active = false;
    };
  }, [
    api,
    branchId,
    canReadContacts,
    debouncedTaskContactQuery,
    showTaskForm,
    taskContactId,
  ]);

  const availablePages = useMemo(() => {
    const pages: Page[] = getAvailableStaffPages(session, branchId);
    if (canCreateContacts && !pages.includes("Contacts")) pages.push("Contacts");
    if (canReadStaffDirectory) pages.push("Staff");
    if (canManagePasswordResets) pages.push("Access requests");
    if (canTestSmsSandbox) pages.push("SMS sandbox");
    if (canUseSmsLive) pages.push("SMS");
    pages.push("More");
    return pages;
  }, [session, branchId, canCreateContacts, canManagePasswordResets, canReadStaffDirectory, canTestSmsSandbox, canUseSmsLive]);
  const navigationSections = [
    { label: "WORKSPACE", items: availablePages.filter((item) => ["Overview", "Contacts", "Follow-up"].includes(item)) },
    { label: "COMMUNICATION", items: availablePages.filter((item) => ["Chat"].includes(item)) },
    { label: "MINISTRY", items: availablePages.filter((item) => ["Events", "Prayer", "SMS sandbox", "SMS"].includes(item)) },
    { label: "ADMINISTRATION", items: availablePages.filter((item) => ["Teams", "Staff", "Access requests"].includes(item)) },
  ].filter((section) => section.items.length > 0);
  const filteredNavigationSections = navigationSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) =>
        !navigationQuery.trim() || navigationLabel(item).toLowerCase().includes(navigationQuery.trim().toLowerCase())
      ),
    }))
    .filter((section) => section.items.length > 0);
  const preferredMobilePages: Page[] = ["Overview", "Contacts", "Follow-up", "Chat", "Events"];
  const mobilePrimaryPages = [
    ...preferredMobilePages.filter((item) => availablePages.includes(item)),
    ...availablePages.filter((item) => item !== "More" && !preferredMobilePages.includes(item)),
  ].slice(0, 4);

  // Restore only a page this staff member can still open. A notification or
  // explicit workspace URL takes precedence over the previous in-app view.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hasDirectLaunchTarget = params.has("view") || params.has("contact_id");
    if (!hasDirectLaunchTarget) {
      const restoredPage = readPersistedWorkspacePage(
        getWorkspacePageStorage(),
        navigationStorageKey,
        availablePages,
      );
      if (restoredPage) {
        activePageRef.current = restoredPage;
        setPageState(restoredPage);
      }
    }

    if (!availablePages.includes(activePageRef.current)) {
      activePageRef.current = "Overview";
      setPageState("Overview");
    }

    window.history.replaceState(
      withWorkspacePageHistoryState(window.history.state, activePageRef.current),
      "",
      window.location.href,
    );
    persistWorkspacePage(getWorkspacePageStorage(), navigationStorageKey, activePageRef.current);
  }, [availablePages, navigationStorageKey]);

  const setPage = useCallback((nextPage: Page) => {
    if (!availablePages.includes(nextPage)) return;

    // Navigation is a page transition: close contact/task/staff overlays before
    // the next destination renders so sheets cannot stack across workspaces.
    setSelectedContact(null);
    setShowContactForm(false);
    setShowTaskForm(false);
    setTaskContactId("");
    setShowStaffForm(false);
    setExpandedStaffId(null);
    setStaffDeleteEdit(null);
    setStaffDeleteReason("");
    setStaffDeleteConfirmation("");
    setRoleAction(null);
    setCredentialHandoff(null);
    setCredentialCopied(false);
    setCredentialCopyError("");

    if (nextPage === activePageRef.current) {
      setPageState(nextPage);
      return;
    }

    activePageRef.current = nextPage;
    try {
      // Keep the URL stable; each in-app workspace change becomes a real
      // same-document history entry so Android/browser Back returns to the
      // previous PCG screen instead of immediately leaving the PWA.
      window.history.pushState(
        withWorkspacePageHistoryState(window.history.state, nextPage),
        "",
        window.location.href,
      );
    } catch {
      // The workspace remains usable when a browser restricts history writes.
    }
    persistWorkspacePage(getWorkspacePageStorage(), navigationStorageKey, nextPage);
    setPageState(nextPage);
  }, [availablePages, navigationStorageKey]);

  useEffect(() => {
    const handleWorkspacePopState = (event: PopStateEvent) => {
      const restoredPage = workspacePageFromHistoryState(event.state, availablePages);
      if (!restoredPage) return;
      activePageRef.current = restoredPage;
      persistWorkspacePage(getWorkspacePageStorage(), navigationStorageKey, restoredPage);
      setPageState(restoredPage);
    };

    window.addEventListener("popstate", handleWorkspacePopState);
    return () => window.removeEventListener("popstate", handleWorkspacePopState);
  }, [availablePages, navigationStorageKey]);

  useEffect(() => {
    const persistCurrentPage = () => {
      persistWorkspacePage(getWorkspacePageStorage(), navigationStorageKey, activePageRef.current);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") persistCurrentPage();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", persistCurrentPage);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", persistCurrentPage);
    };
  }, [navigationStorageKey]);

  const visibleStaffMembers = useMemo(() => {
    const query = staffDirectoryQuery.trim().toLocaleLowerCase();
    return staffMembers.filter((member) => {
      const matchesStatus = staffDirectoryStatus === "all" ||
        (staffDirectoryStatus === "active" ? member.account_status === "active" : member.account_status !== "active");
      if (!matchesStatus) return false;
      if (!query) return true;
      const searchable = [
        member.full_name,
        ...member.roles.map((role) => role.name),
        ...member.roles.map((role) => role.code),
      ].join(" ").toLocaleLowerCase();
      return searchable.includes(query);
    });
  }, [staffMembers, staffDirectoryQuery, staffDirectoryStatus]);
  const activeLoadedStaffCount = staffMembers.filter((member) => member.account_status === "active").length;
  const canCaptureIdentity = hasIdentityCapture(session, branchId);
  const canReadIdentity = hasIdentityRead(session, branchId);
  const activeBranch = session.branches.find((branch) => branch.id === branchId);
  const branchTimeZone = activeBranch?.timezone || "Africa/Accra";

  const expireSession = useCallback(() => {
    setContacts([]);
    setContactsTotal(0);
    setAssignmentProgress([]);
    setSelectedContact(null);
    setTasks([]);
    setContactsHasMore(false);
    setTasksHasMore(false);
    setResetRequests([]);
    setStaffMembers([]);
    setTeams([]);
    setShowStaffForm(false);
    setStaffDeleteEdit(null);
    setStaffDeleteReason("");
    setStaffDeleteConfirmation("");
    setResetReasons({});
    setLoadError("Your staff session has expired. Please sign in again.");
    setActionError("");
    void onSignOut();
  }, [onSignOut]);

  const handleActionError = useCallback((error: unknown) => {
    if (error instanceof CmiApiError && error.status === 401) {
      expireSession();
      return;
    }
    setActionError(messageFor(error));
  }, [expireSession]);

  // Native Web Push opens the authenticated Contacts view with a contact ID.
  // Re-resolve the record through the Worker rather than trusting any cached
  // notification payload or exposing contact details in the URL. The ref keeps
  // React Strict Mode's development effect replay from cancelling the first
  // request after the query string has been cleaned.
  useEffect(() => {
    if (!requestedContactId || contactDeepLinkStarted.current) return;
    contactDeepLinkStarted.current = true;

    const params = new URLSearchParams(window.location.search);
    params.delete("contact_id");
    const remainingQuery = params.toString();
    const cleanUrl = window.location.pathname +
      (remainingQuery ? "?" + remainingQuery : "") +
      window.location.hash;
    window.history.replaceState(window.history.state, "", cleanUrl);

    if (!canReadContacts) {
      setActionError("This contact is no longer available within your current access scope.");
      return;
    }

    setPage("Contacts");
    void api.getContact(branchId, requestedContactId).then((result) => {
      setSelectedContact(result.data);
    }).catch((error: unknown) => {
      if (error instanceof CmiApiError && error.status === 401) expireSession();
      else setActionError(messageFor(error));
    });
  }, [api, branchId, canReadContacts, expireSession, requestedContactId]);

  useEffect(() => {
    let current = true;
    paginationVersion.current += 1;
    setLoadingMore(false);
    if (!branchId) {
      setContacts([]); setContactsTotal(0); setRecentContacts([]); setRecentContactsTotal(0); setAssignmentProgress([]);
      setTasks([]); setResetRequests([]); setStaffMembers([]); setResetReasons({});
      setContactsHasMore(false); setTasksHasMore(false);
      setLoading(false); setLoadError(""); setLastWorkspaceCheckAt(null);
      return () => {
        current = false;
        paginationVersion.current += 1;
      };
    }
    setLoading(true); setLoadError("");
    const requests: Promise<void>[] = [];
    if (canReadContacts) {
      requests.push(api.listContacts(branchId, { limit: 50, offset: 0, search: debouncedQuery || undefined })
        .then((result) => {
          if (current) {
            setContacts(result.data);
            setContactsTotal(result.total ?? result.data.length);
            setContactsHasMore(result.data.length === 50);
          }
        })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setContacts([]);
      setContactsTotal(0);
      setContactsHasMore(false);
    }
    if (canReadContacts) {
      // This independent feed is not affected by Contacts search or pagination.
      requests.push(api.listContacts(branchId, { limit: 5, offset: 0 })
        .then((result) => {
          if (current) {
            setRecentContacts(result.data);
            setRecentContactsTotal(result.total ?? result.data.length);
          }
        })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else { setRecentContacts([]); setRecentContactsTotal(0); }
        }));
    } else {
      setRecentContacts([]);
      setRecentContactsTotal(0);
    }
    if (canReadTasks) {
      requests.push(api.listFollowUpTasks(branchId, { limit: 50, offset: 0, status: "all" })
        .then((result) => {
          if (current) {
            setTasks(result.data);
            setTasksHasMore(result.data.length === 50);
          }
        })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setTasks([]);
      setTasksHasMore(false);
    }
    if (canManagePasswordResets) {
      requests.push(api.listStaffPasswordResetRequests(branchId)
        .then((result) => { if (current) setResetRequests(result.data); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setResetRequests([]);
      setResetReasons({});
    }
    if (canApproveStaffRoles) {
      requests.push(api.listAdminElevationRequests(branchId)
        .then((result) => { if (current) setElevationRequests(result.data); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
      requests.push(api.listAdminRevocationRequests(branchId)
        .then((result) => { if (current) setRevocationRequests(result.data); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setElevationRequests([]);
      setRevocationRequests([]);
    }

    if (canViewAssignmentProgress && canReadContacts && canReadTasks && canReadStaffDirectory) {
      requests.push(api.listContactAssignmentSummary(branchId)
        .then((result) => { if (current) setAssignmentProgress(result.data); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setAssignmentProgress([]);
    }

    if (canReadStaffDirectory) {
      requests.push(api.listStaffDirectory(branchId, { limit: 50, offset: 0 })
        .then((result) => { if (current) setStaffMembers(result.data); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setStaffMembers([]);
    }
    if (canReadTeams) {
      requests.push(api.listTeams(branchId)
        .then((result) => { if (current) setTeams(result.data.teams); })
        .catch((error: unknown) => {
          if (!current) return;
          if (error instanceof CmiApiError && error.status === 401) expireSession();
          else setLoadError(messageFor(error));
        }));
    } else {
      setTeams([]);
    }

    void Promise.all(requests).finally(() => {
      if (current) {
        setLastWorkspaceCheckAt(Date.now());
        setLoading(false);
      }
    });
    return () => {
      current = false;
      paginationVersion.current += 1;
    };
  }, [api, branchId, canReadContacts, canReadTasks, canManagePasswordResets, canReadStaffDirectory, canReadTeams, canApproveStaffRoles, debouncedQuery, canViewAssignmentProgress, expireSession]);

  const unassignedContactsCount = contacts.filter((contact) => !contact.current_assignment).length;
  const mineContactsCount = contacts.filter((contact) => contact.current_assignment?.assigned_to_me).length;
  const visibleContacts = contacts.filter((contact) => {
    if (contactOwnerFilter === "unassigned") return !contact.current_assignment;
    if (contactOwnerFilter === "mine") return contact.current_assignment?.assigned_to_me === true;
    return true;
  });
  const contactById = useMemo(() => new Map(contacts.map((contact) => [contact.id, contact])), [contacts]);
  const openTasks = tasks.filter((task) => task.status === "open" || task.status === "in_progress");
  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: branchTimeZone }).format(new Date());
  const nowTimestamp = Date.now();
  const localTaskDay = (task: FollowUpTask) => task.due_at
    ? new Intl.DateTimeFormat("en-CA", { timeZone: branchTimeZone }).format(new Date(task.due_at))
    : null;
  const overdueTaskCount = openTasks.filter(isOverdue).length;
  const dueTodayTaskCount = openTasks.filter((task) =>
    !!task.due_at && !isOverdue(task) && localTaskDay(task) === todayKey
  ).length;
  const upcomingTaskCount = openTasks.filter((task) =>
    !!task.due_at && new Date(task.due_at).getTime() > nowTimestamp && localTaskDay(task) !== todayKey
  ).length;
  const unscheduledTaskCount = openTasks.filter((task) => !task.due_at).length;
  const completedTaskCount = tasks.filter((task) => task.status === "completed").length;
  const cancelledTaskCount = tasks.filter((task) => task.status === "cancelled").length;
  const filteredTasks = tasks.filter((task) => {
    const active = task.status === "open" || task.status === "in_progress";
    if (taskStatusFilter === "overdue") return active && isOverdue(task);
    if (taskStatusFilter === "today") return active && !!task.due_at && !isOverdue(task) && localTaskDay(task) === todayKey;
    if (taskStatusFilter === "upcoming") return active && !!task.due_at && new Date(task.due_at).getTime() > nowTimestamp && localTaskDay(task) !== todayKey;
    if (taskStatusFilter === "unscheduled") return active && !task.due_at;
    if (taskStatusFilter === "all") return active;
    return task.status === taskStatusFilter;
  }).sort((a, b) => {
    const overdueOrder = Number(isOverdue(b)) - Number(isOverdue(a));
    if (overdueOrder) return overdueOrder;
    const priorityOrder = a.priority - b.priority;
    if (priorityOrder) return priorityOrder;
    return (a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER) -
      (b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER);
  });

  const refresh = async () => {
    if (!branchId) return;
    paginationVersion.current += 1;
    setLoadingMore(false);
    setRefreshing(true); setActionError("");
    const requests = [
      canReadContacts ? api.listContacts(branchId, { limit: 50, offset: 0, search: debouncedQuery || undefined }) : Promise.resolve(null),
      canReadContacts ? api.listContacts(branchId, { limit: 5, offset: 0 }) : Promise.resolve(null),
      canReadTasks ? api.listFollowUpTasks(branchId, { limit: 50, offset: 0, status: "all" }) : Promise.resolve(null),
      canManagePasswordResets ? api.listStaffPasswordResetRequests(branchId) : Promise.resolve(null),
      canReadStaffDirectory ? api.listStaffDirectory(branchId, { limit: 50, offset: 0 }) : Promise.resolve(null),
      canApproveStaffRoles ? api.listAdminElevationRequests(branchId) : Promise.resolve(null),
      canApproveStaffRoles ? api.listAdminRevocationRequests(branchId) : Promise.resolve(null),
      canReadTeams ? api.listTeams(branchId) : Promise.resolve(null),
      canViewAssignmentProgress && canReadContacts && canReadTasks && canReadStaffDirectory ? api.listContactAssignmentSummary(branchId) : Promise.resolve(null),
    ] as const;
    try {
      const settled = await Promise.allSettled(requests);
      const contactResult = settled[0].status === "fulfilled" ? settled[0].value : null;
      const recentContactResult = settled[1].status === "fulfilled" ? settled[1].value : null;
      const taskResult = settled[2].status === "fulfilled" ? settled[2].value : null;
      const resetResult = settled[3].status === "fulfilled" ? settled[3].value : null;
      const staffResult = settled[4].status === "fulfilled" ? settled[4].value : null;
      const elevationResult = settled[5].status === "fulfilled" ? settled[5].value : null;
      const revocationResult = settled[6].status === "fulfilled" ? settled[6].value : null;
      const teamResult = settled[7].status === "fulfilled" ? settled[7].value : null;
      const assignmentResult = settled[8].status === "fulfilled" ? settled[8].value : null;
      if (contactResult) {
        setContacts(contactResult.data);
        setContactsTotal(contactResult.total ?? contactResult.data.length);
        setContactsHasMore(contactResult.data.length === 50);
      }
      if (recentContactResult) {
        setRecentContacts(recentContactResult.data);
        setRecentContactsTotal(recentContactResult.total ?? recentContactResult.data.length);
      }
      if (taskResult) {
        setTasks(taskResult.data);
        setTasksHasMore(taskResult.data.length === 50);
      }
      if (resetResult) setResetRequests(resetResult.data);
      if (staffResult) setStaffMembers(staffResult.data);
      if (teamResult) setTeams(teamResult.data.teams);
      if (assignmentResult) setAssignmentProgress(assignmentResult.data);
      if (elevationResult) setElevationRequests(elevationResult.data);
      if (revocationResult) setRevocationRequests(revocationResult.data);

      const failedReads = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected");
      const sessionFailure = failedReads.find((item) =>
        item.reason instanceof CmiApiError && item.reason.status === 401);
      if (sessionFailure) {
        handleActionError(sessionFailure.reason);
      } else if (failedReads.length > 0) {
        setActionError("Some workspace sections could not be refreshed. The sections that loaded have been updated; verify the affected section before repeating a change.");
      }
    } finally {
      setLastWorkspaceCheckAt(Date.now());
      setRefreshing(false);
    }
  };

  const createStaffAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      staffMutationInFlight.current || !canCreateStaffAccounts ||
      !branchId || saving
    ) return;
    const form = new FormData(event.currentTarget);
    const input: StaffAccountCreateInput = {
      branch_id: branchId,
      full_name: String(form.get("full_name") ?? "").trim(),
      email: String(form.get("email") ?? "").trim().toLowerCase(),
      role_code: String(form.get("role_code") ?? "field_worker") as StaffAccountCreateInput["role_code"],
      reason: String(form.get("reason") ?? "").trim(),
    };
    setActionError("");
    setActionNotice("");
    const validationError = validateStaffAccountCreateInput(input);
    if (validationError) {
      setActionError(validationError.message);
      return;
    }

    // Only lock the form after normalized values pass the same checks as the Worker.
    staffMutationInFlight.current = true;
    setSaving(true);
    try {
      const result = await api.createStaffAccount(input);
      setShowStaffForm(false);
      if (result.data.manual_handoff_required && result.data.temporary_password) {
        setCredentialCopied(false);
        setCredentialCopyError("");
        setCredentialHandoff({
          email: result.data.email,
          password: result.data.temporary_password,
          expiresInHours: result.data.password_expires_in_hours ?? 24,
        });
        setActionNotice(`Staff account created for ${result.data.email}. Share the one-time sign-in details privately; no invitation email was sent.`);
      } else {
        setActionNotice(`The staff account for ${result.data.email} was created, but the one-time credential was not returned. Do not create it again. Contact the system administrator before attempting another account creation.`);
      }
      // Credential delivery is the primary result. Directory refresh is secondary:
      // a failed refresh must never turn a successful create into an apparent failure.
      try {
        const directory = await api.listStaffDirectory(branchId, { limit: 50, offset: 0 });
        setStaffMembers(directory.data);
      } catch {
        setActionNotice((current) =>
          current + " The account was created, but the staff list could not update. Do not create the account again; verify its status before retrying.",
        );
      }
    } catch (error) {
      handleActionError(error);
      if (error instanceof CmiApiError && error.code === "STAFF_EMAIL_ALREADY_IN_USE") {
        setActionNotice(
          "No second account was created. Check the Staff list and recover the existing account through the Admin/Pastor-approved password reset process.",
        );
        try {
          const directory = await api.listStaffDirectory(branchId, { limit: 50, offset: 0 });
          setStaffMembers(directory.data);
        } catch {
          // Keep the duplicate-account recovery guidance visible if the refresh fails.
        }
      } else if (!(error instanceof CmiApiError) || error.status === 0 || error.status >= 500) {
        setActionNotice(
          "The create request may have reached the server even though its response was not received. Check the Staff list before retrying. If the account appears, use Forgot password and the Admin/Pastor Access requests approval flow to issue a fresh temporary password; do not create another account until its status is verified.",
        );
      } else {
        setActionNotice("");
      }
    }
    finally {
      staffMutationInFlight.current = false;
      setSaving(false);
    }
  };

  const deleteStaffAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = staffDeleteEdit;
    if (
      staffMutationInFlight.current || !target || !branchId ||
      !canManageStaffAccounts || saving
    ) return;
    const reason = staffDeleteReason.trim();
    if (reason.length < 10 || reason.length > 500) {
      setActionError("Provide an audit reason between 10 and 500 characters.");
      return;
    }
    if (staffDeleteConfirmation !== "DELETE") {
      setActionError("Type DELETE exactly to confirm permanent removal.");
      return;
    }
    staffMutationInFlight.current = true;
    setSaving(true); setActionError(""); setActionNotice("");
    try {
      await api.deleteStaffAccount(target.profileId, branchId, reason);
      setStaffMembers((members) => members.filter((member) => member.id !== target.profileId));
      setActionNotice(
        `${target.fullName} was deleted. Sign-in credentials and personal details were removed; ministry history remains anonymized.`,
      );
      setStaffDeleteEdit(null);
      setStaffDeleteReason("");
      setStaffDeleteConfirmation("");
    } catch (error) { handleActionError(error); }
    finally {
      staffMutationInFlight.current = false;
      setSaving(false);
    }
  };

  const submitStaffRoleAction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!roleAction || !branchId || !canAssignStaffRoles || staffMutationInFlight.current || saving) return;
    const reason = roleActionReason.trim();
    if (reason.length < 10 || reason.length > 500) {
      setActionError("Provide an audit reason between 10 and 500 characters.");
      return;
    }
    staffMutationInFlight.current = true;
    setSaving(true); setActionError(""); setActionNotice("");
    try {
      if (roleAction.action === "assign") {
        await api.assignStaffRole(branchId, roleAction.profileId, roleActionCode, reason);
        setActionNotice("Staff role assigned. The change is recorded in the access audit.");
      } else if (roleAction.action === "revoke" && roleAction.assignmentId) {
        await api.revokeStaffRole(branchId, roleAction.assignmentId, reason);
        setActionNotice("Staff role revoked. The change is recorded in the access audit.");
      } else if (roleAction.action === "elevate") {
        await api.requestAdminElevation(branchId, roleAction.profileId, reason);
        setActionNotice("Admin/Pastor elevation request submitted for independent review.");
      } else if (roleAction.action === "revoke_admin" && roleAction.assignmentId) {
        await api.requestAdminRevocation(branchId, roleAction.assignmentId, reason);
        setActionNotice("Admin/Pastor revocation request submitted for independent review.");
      }
      setRoleAction(null);
      setRoleActionReason("");
      // The mutation has committed at this point. Readbacks are independent:
      // one unavailable list must not block the other successful updates.
      const reads = [
        api.listStaffDirectory(branchId, { limit: 50, offset: 0 }),
        canApproveStaffRoles ? api.listAdminElevationRequests(branchId) : Promise.resolve(null),
        canApproveStaffRoles ? api.listAdminRevocationRequests(branchId) : Promise.resolve(null),
      ] as const;
      const settled = await Promise.allSettled(reads);
      const directory = settled[0].status === "fulfilled" ? settled[0].value : null;
      const elevations = settled[1].status === "fulfilled" ? settled[1].value : null;
      const revocations = settled[2].status === "fulfilled" ? settled[2].value : null;
      if (directory) setStaffMembers(directory.data);
      if (elevations) setElevationRequests(elevations.data);
      if (revocations) setRevocationRequests(revocations.data);
      const failedReads = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected");
      if (failedReads.length > 0) {
        setActionNotice((current) =>
          (current ? current + " " : "") +
          "The role change was saved, but one or more related lists could not update. Do not submit the role change again until its status is verified.",
        );
      }
    } catch (error) {
      handleActionError(error);
      if (error instanceof CmiApiError && (error.status === 0 || error.status >= 500)) {
        setActionNotice("The role change may have reached the server even though its response was not received. Check the Staff list and approval queue before retrying; do not submit another role change until the current status is verified.");
      }
    }
    finally {
      staffMutationInFlight.current = false;
      setSaving(false);
    }
  };

  const reviewStaffRoleRequest = async (
    kind: "elevation" | "revocation",
    request: StaffRoleApprovalRequest,
    decision: "approve" | "reject",
  ) => {
    if (!canApproveStaffRoles || !branchId || staffMutationInFlight.current || processingRoleRequestId) return;
    if (request.requested_by === session.staff.id) {
      setActionError("A different Admin/Pastor must review this request.");
      return;
    }
    const reason = (roleReviewReasons[request.id] ?? "").trim();
    if (reason.length < 10 || reason.length > 500) {
      setActionError("Enter a review reason between 10 and 500 characters.");
      return;
    }
    staffMutationInFlight.current = true;
    setProcessingRoleRequestId(request.id);
    setActionError(""); setActionNotice("");
    try {
      if (kind === "elevation") await api.reviewAdminElevation(branchId, request.id, decision, reason);
      else await api.reviewAdminRevocation(branchId, request.id, decision, reason);
      setActionNotice(decision === "approve"
        ? (kind === "elevation" ? "Admin/Pastor role elevation approved and applied." : "Admin/Pastor role revocation approved and applied.")
        : "The role request was rejected.");
      setRoleReviewReasons((current) => { const next = { ...current }; delete next[request.id]; return next; });
      // Keep approval outcome separate from list refresh so the reviewer is not
      // prompted to repeat an already-committed two-person decision.
      const reads = [
        api.listStaffDirectory(branchId, { limit: 50, offset: 0 }),
        api.listAdminElevationRequests(branchId),
        api.listAdminRevocationRequests(branchId),
      ] as const;
      const settled = await Promise.allSettled(reads);
      const directory = settled[0].status === "fulfilled" ? settled[0].value : null;
      const elevations = settled[1].status === "fulfilled" ? settled[1].value : null;
      const revocations = settled[2].status === "fulfilled" ? settled[2].value : null;
      if (directory) setStaffMembers(directory.data);
      if (elevations) setElevationRequests(elevations.data);
      if (revocations) setRevocationRequests(revocations.data);
      const failedReads = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected");
      if (failedReads.length > 0) {
        setActionNotice((current) =>
          current + " The decision was saved, but one or more approval lists could not update. Do not review the same request again until its status is verified.",
        );
      }
    } catch (error) {
      handleActionError(error);
      if (error instanceof CmiApiError && (error.status === 0 || error.status >= 500)) {
        setActionNotice("The review decision may have reached the server. Check the approval queue before retrying; do not submit another decision until the current status is verified.");
      }
    }
    finally {
      staffMutationInFlight.current = false;
      setProcessingRoleRequestId(null);
    }
  };

  const reviewPasswordReset = async (request: StaffPasswordResetRequest, action: "approve" | "deny") => {
    if (
      passwordResetReviewInFlight.current || !canManagePasswordResets ||
      !branchId || processingResetId
    ) return;
    const reason = (resetReasons[request.id] ?? "").trim();
    if (reason.length < 10 || reason.length > 300) {
      setActionError("Enter a review reason between 10 and 300 characters before taking action.");
      return;
    }
    passwordResetReviewInFlight.current = true;
    setProcessingResetId(request.id);
    setActionError("");
    try {
      if (action === "approve") {
        const result = await api.approveStaffPasswordResetRequest(branchId, request.id, reason);
        if (result.data.temporary_password_sent) {
          setCredentialHandoff(null);
          setActionNotice(`The temporary password was emailed to ${result.data.email}. The staff member must change it before accessing PCG Missions.`);
        } else if (result.data.manual_handoff_required && result.data.temporary_password) {
          setCredentialCopied(false);
          setCredentialCopyError("");
          setCredentialHandoff({
            email: result.data.email,
            password: result.data.temporary_password,
            expiresInHours: 24,
          });
          setActionNotice(`The reset was approved, but the email was not delivered to ${result.data.email}. Use the secure one-time handoff below; do not approve another reset for this request.`);
        } else {
          setActionNotice(`The reset was approved for ${result.data.email}, but no email or manual credential was delivered. Contact the system administrator before asking for another reset.`);
        }
      } else {
        await api.denyStaffPasswordResetRequest(branchId, request.id, reason);
        setActionNotice(`The password-reset request for ${request.email} was denied.`);
      }
      setResetRequests((current) => current.filter((item) => item.id !== request.id));
      setResetReasons((current) => {
        const next = { ...current };
        delete next[request.id];
        return next;
      });
    } catch (error) { handleActionError(error); }
    finally {
      passwordResetReviewInFlight.current = false;
      setProcessingResetId(null);
    }
  };

  const loadMoreContacts = async () => {
    if (!canReadContacts || !branchId || !contactsHasMore || loadingMore) return;
    const requestId = ++paginationVersion.current;
    setLoadingMore(true);
    try {
      const result = await api.listContacts(branchId, {
        limit: 50,
        offset: contacts.length,
        search: debouncedQuery || undefined,
      });
      if (requestId !== paginationVersion.current) return;
      setContacts((current) => [...current, ...result.data]);
      if (result.data.length > 0 && result.total !== undefined) setContactsTotal(result.total);
      setContactsHasMore(result.data.length === 50);
    } catch (error) {
      if (requestId !== paginationVersion.current) return;
      handleActionError(error);
    } finally {
      if (requestId === paginationVersion.current) setLoadingMore(false);
    }
  };

  const loadMoreTasks = async () => {
    if (!canReadTasks || !branchId || !tasksHasMore || loadingMore) return;
    const requestId = ++paginationVersion.current;
    setLoadingMore(true);
    try {
      const result = await api.listFollowUpTasks(branchId, { limit: 50, offset: tasks.length, status: "all" });
      if (requestId !== paginationVersion.current) return;
      setTasks((current) => [...current, ...result.data]);
      setTasksHasMore(result.data.length === 50);
    } catch (error) {
      if (requestId !== paginationVersion.current) return;
      handleActionError(error);
    } finally {
      if (requestId === paginationVersion.current) setLoadingMore(false);
    }
  };

  const createContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreateContacts || !branchId) return;
    const form = new FormData(event.currentTarget);
    const firstName = String(form.get("first_name") ?? "").trim();
    const lastName = String(form.get("last_name") ?? "").trim();
    const phoneInput = canCaptureIdentity ? String(form.get("phone") ?? "").trim() : "";
    const phone = phoneInput ? normalizeContactPhoneNumber(phoneInput) : null;
    const email = canCaptureIdentity ? String(form.get("email") ?? "").trim() : "";
    const ageRange = canUpdateContactIdentity ? String(form.get("age_range") ?? "").trim() : "";
    const language = canUpdateContactIdentity ? String(form.get("preferred_language") ?? "").trim() : "";
    if (!firstName) { setActionError("Enter the visitor's first name."); return; }
    if (phoneInput && !phone) {
      setActionError("Enter a Ghanaian number such as 024 123 4567, or an international number such as +233 24 123 4567.");
      return;
    }
    const contactPayload = {
      branch_id: branchId,
      first_name: firstName,
      last_name: lastName || null,
      preferred_name: String(form.get("preferred_name") ?? "").trim() || null,
      ...(canUpdateContactIdentity ? { preferred_language: language || null, age_range: ageRange || null } : {}),
      source_metadata: { device_type: "web" },
      ...(phone ? { phone_e164: phone, phone_display: phoneInput } : {}),
      ...(email ? { email_normalized: email.toLowerCase() } : {}),
    };
    const fingerprint = JSON.stringify(contactPayload);
    if (!contactRequestRef.current || contactRequestRef.current.fingerprint !== fingerprint) {
      contactRequestRef.current = { fingerprint, id: crypto.randomUUID() };
    }
    const input: ContactCreateInput = {
      ...contactPayload,
      client_request_id: contactRequestRef.current.id,
    };
    setSaving(true); setActionError("");
    try {
      const result = await api.createContact(input);
      setContacts((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)]);
      if (canReadContacts) {
        // A network retry can return the already-committed record. Keep the
        // visible list idempotent and never inflate capture totals on a replay.
        if (!result.idempotent_replay) {
          setContactsTotal((count) => count + 1);
          setRecentContactsTotal((count) => count + 1);
        }
        setRecentContacts((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)].slice(0, 5));
      }
      contactRequestRef.current = null;
      setShowContactForm(false); setPage("Contacts");
    } catch (error) { handleActionError(error); }
    finally { setSaving(false); }
  };

  const createTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreateTasks || !canCreateTaskFromWorkspace || !canReadContacts || !branchId) return;
    const form = new FormData(event.currentTarget);
    const contactId = taskContactId || String(form.get("contact_id") ?? "");
    const taskNote = String(form.get("task_note") ?? "").trim();
    const selectedTarget = String(form.get("task_assignment_target") ?? (canSelfAssignTask ? "self" : "")).trim();
    const rawPriority = Number(form.get("priority") ?? 2);
    const dueInput = String(form.get("due_at") ?? "");
    if (!contactId) {
      setActionError("Search for and select a contact before creating the follow-up.");
      return;
    }
    let assignment:
      | { assignee_user_id: string }
      | { assignee_profile_id: string }
      | { team_id: string };
    if (selectedTarget === "self" && canSelfAssignTask) {
      assignment = { assignee_user_id: session.user.id };
    } else if (selectedTarget.startsWith("staff:") && canAssignFollowUpToStaff) {
      const profileId = selectedTarget.slice("staff:".length);
      const target = staffMembers.find((member) => member.id === profileId && isEligibleFollowupTaskStaff(member));
      if (!target) { setActionError("Choose an active staff member in the current assignment scope."); return; }
      assignment = { assignee_profile_id: profileId };
    } else if (selectedTarget.startsWith("team:") && canAssignFollowUp) {
      const teamId = selectedTarget.slice("team:".length);
      if (!teams.some((team) => team.id === teamId && isEligibleFollowupTaskTeam(team))) {
        setActionError("Choose an active team with an eligible follow-up leader in the current assignment scope.");
        return;
      }
      assignment = { team_id: teamId };
    } else {
      setActionError("Choose an assignment target permitted by your current role.");
      return;
    }
    const dueAtIso = dueInput ? branchLocalInputToIso(dueInput, branchTimeZone) : null;
    if (dueInput && !dueAtIso) {
      setActionError("Enter a valid due date and time in the branch timezone shown below.");
      return;
    }
    const taskPayload = {
      branch_id: branchId,
      contact_id: contactId,
      priority: Number.isInteger(rawPriority) && rawPriority >= 1 && rawPriority <= 5 ? rawPriority : 2,
      task_note: taskNote || null,
      due_at: dueAtIso,
    };
    const fingerprint = JSON.stringify({ ...taskPayload, ...assignment });
    if (!taskRequestRef.current || taskRequestRef.current.fingerprint !== fingerprint) {
      taskRequestRef.current = { fingerprint, id: crypto.randomUUID() };
    }
    const clientRequestId = taskRequestRef.current.id;
    let input: TaskCreateInput;
    if ("assignee_user_id" in assignment) {
      input = { ...taskPayload, assignee_user_id: assignment.assignee_user_id, client_request_id: clientRequestId };
    } else if ("assignee_profile_id" in assignment) {
      input = { ...taskPayload, assignee_profile_id: assignment.assignee_profile_id, client_request_id: clientRequestId };
    } else {
      input = { ...taskPayload, team_id: assignment.team_id, client_request_id: clientRequestId };
    }
    setSaving(true); setActionError("");
    try {
      const result = await api.createFollowUpTask(input);
      setTasks((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)]);
      taskRequestRef.current = null;
      setShowTaskForm(false); setTaskContactId(""); setTaskContactQuery(""); setTaskContactResults([]); setPage("Follow-up");
    } catch (error) { handleActionError(error); }
    finally { setSaving(false); }
  };

  const reassignTask = async (task: FollowUpTask, event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAssignFollowUp || !branchId || savingReassignmentId) return;
    const form = new FormData(event.currentTarget);
    const target = String(form.get("target") ?? "").trim();
    const [targetType, targetId] = target.split(":", 2);
    const reason = String(form.get("reason") ?? "").trim();
    const validStaffTarget = targetType === "staff" && canAssignFollowUpToStaff &&
      staffMembers.some((member) => member.id === targetId && isEligibleFollowupTaskStaff(member));
    const validTeamTarget = targetType === "team" &&
      teams.some((team) => team.id === targetId && isEligibleFollowupTaskTeam(team));
    if ((!validStaffTarget && !validTeamTarget) || reason.length < 10 || reason.length > 500) {
      setActionError("Choose an active staff member or team in your authorised scope and provide a reason of 10–500 characters.");
      return;
    }
    setSavingReassignmentId(task.id);
    setActionError("");
    setActionNotice("");
    try {
      const input: TaskReassignmentInput = targetType === "staff"
        ? { assignee_profile_id: targetId, reason }
        : { team_id: targetId, reason };
      const result = await api.reassignFollowUpTask(branchId, task.id, input);
      setTasks((current) => current.map((item) => item.id === task.id ? result.data : item));
      setReassigningTaskId(null);
      setActionNotice("Follow-up responsibility transferred and recorded.");
    } catch (error) {
      if (error instanceof CmiApiError && (error.status === 409 || error.status === 0)) await refresh();
      handleActionError(error);
    } finally {
      setSavingReassignmentId(null);
    }
  };

  const updateTaskStatus = async (task: FollowUpTask, status: FollowUpTask["status"]) => {
    if (
      taskMutationInFlight.current || !canUpdateTasks || !branchId ||
      task.status === status ||
      !isTaskAssignedToStaff(task, session.user.id, session.staff.id, teams)
    ) return;
    taskMutationInFlight.current = true;
    setActionError("");
    setUpdatingTaskId(task.id);
    try {
      const result = await api.updateFollowUpTask(branchId, task.id, { status });
      setTasks((current) => current.map((item) => item.id === task.id ? result.data : item));
      setActionNotice(
        status === "completed" ? "Follow-up task completed."
          : status === "cancelled" ? "Follow-up task cancelled. Its history has been retained."
            : task.status === "completed" || task.status === "cancelled"
              ? "Follow-up task reopened and returned to the active queue."
              : "Follow-up task started.",
      );
    } catch (error) {
      if (error instanceof CmiApiError && (error.status === 409 || error.status === 0)) {
        await refresh();
      }
      handleActionError(error);
    } finally {
      taskMutationInFlight.current = false;
      setUpdatingTaskId(null);
    }
  };
  const signOut = async () => {
    setSigningOut(true);
    setActionError("");
    try {
      await onSignOut();
    } catch (cause) {
      setActionError(cause instanceof Error
        ? cause.message
        : "The secure service could not confirm sign-out. Your session may still be active; check your connection and retry.");
    } finally {
      setSigningOut(false);
    }
  };

  if (!activeBranch) return (
    <main className="cmi-no-branch">
      <div className="cmi-empty-icon"><ShieldCheck size={24} /></div>
      <h1>No active workspace access</h1>
      <p>Your staff account is authenticated, but no active ministry assignment is available. Contact an authorised church administrator.</p>
      {actionError && <FeedbackMessage kind="error" message={actionError} />}
      <button className="cmi-button cmi-button-secondary" onClick={() => void signOut()} disabled={signingOut}><LogOut size={16} />{signingOut ? "Signing out…" : "Sign out"}</button>
    </main>
  );

  return (
    <div className={"cmi-workspace cmi-telegram-shell" + (sidebarCollapsed ? " is-sidebar-collapsed" : "") + (page === "Chat" ? " is-chat-page" : "") + (page === "Overview" ? " is-overview-page" : "")}>
      <a className="cmi-skip-link" href="#cmi-content">Skip to content</a>
      <aside
        id="cmi-workspace-sidebar"
        className="cmi-sidebar cmi-telegram-sidebar"
        aria-label="PCG Missions workspace navigation"
      >
        <div className="cmi-brand">
          <img src="/logo.svg" alt="" />
          <span className="cmi-brand-copy"><strong>PCG MISSIONS</strong><small>MINISTRY WORKSPACE</small></span>
        </div>
        <div className="cmi-sidebar-tools">
          <button
            className="cmi-sidebar-layout-toggle"
            type="button"
            aria-label={sidebarCollapsed ? "Expand navigation sidebar" : "Collapse navigation sidebar"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="cmi-sidebar-navigation"
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <div className="cmi-sidebar-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter navigation"
              placeholder="Find a section"
              value={navigationQuery}
              onChange={(event) => setNavigationQuery(event.target.value)}
            />
            {navigationQuery && (
              <button
                type="button"
                className="cmi-sidebar-search-clear"
                aria-label="Clear navigation filter"
                onClick={() => setNavigationQuery("")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="cmi-sidebar-navigation" id="cmi-sidebar-navigation">
          {filteredNavigationSections.map((section) => (
            <section className="cmi-nav-section" key={section.label}>
              <div className="cmi-sidebar-label">{section.label}</div>
              <nav className="cmi-nav" aria-label={`${section.label.toLowerCase()} navigation`}>
                {section.items.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={page === item ? "active" : ""}
                    aria-current={page === item ? "page" : undefined}
                    aria-label={navigationLabel(item)}
                    title={navigationLabel(item)}
                    onClick={() => { setPage(item); setNavigationQuery(""); }}
                  >
                    {navigationIcon(item)}
                    <span className="cmi-nav-desktop-label">{navigationLabel(item)}</span>
                    {item === "Follow-up" && openTasks.length > 0 ? <em>{openTasks.length}</em> : null}
                  </button>
                ))}
              </nav>
            </section>
          ))}
          {filteredNavigationSections.length === 0 && (
            <div className="cmi-sidebar-no-results" role="status">No sections match “{navigationQuery.trim()}”.</div>
          )}
        </div>
        <div className="cmi-sidebar-bottom">
          <div className="cmi-access-note"><ShieldCheck size={16} /><span>Access is controlled by your active role grants and ministry assignment.</span></div>
          <div className="cmi-user-card">
            <div className="cmi-user-avatar">{session.staff.full_name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</div>
            <div><strong>{session.staff.full_name}</strong><small>{session.roles.filter((role) => role.branch_id === branchId).map((role) => role.name).join(" · ") || "Staff member"}</small></div>
            <button aria-label="Sign out" title="Sign out" onClick={() => void signOut()} disabled={signingOut}><LogOut size={16} /></button>
          </div>
          <div className="cmi-sidebar-attribution">
            <strong>PCG Missions · Staff operations</strong>
            <span className="cmi-sidebar-attribution-powered">
              <span>Powered by</span>
              <ElTechWordmark />
            </span>
          </div>
        </div>
      </aside>

      <nav className="cmi-mobile-nav" aria-label="Primary navigation">
        <div className="cmi-mobile-nav-items" style={{ gridTemplateColumns: `repeat(${mobilePrimaryPages.length + 1}, minmax(0, 1fr))` }}>
          {mobilePrimaryPages.map((item) => (
            <button key={item} type="button" className={page === item ? "active" : ""}
              aria-current={page === item ? "page" : undefined}
              onClick={() => setPage(item)}>
              {navigationIcon(item, 19)}<span>{item === "Overview" ? "Home" : item === "Contacts" ? "People" : item === "Follow-up" ? "Tasks" : item}</span>
            </button>
          ))}
          <button type="button" className={page === "More" ? "active" : ""}
            aria-current={page === "More" ? "page" : undefined}
            onClick={() => setPage("More")}>
            <MoreHorizontal size={20} strokeWidth={1.9} /><span>More</span>
          </button>
        </div>
      </nav>
      <main className="cmi-main">
        <header className="cmi-topbar">
          <div className="cmi-topbar-heading">
            <div className="cmi-topbar-brand-row">
              <div className="cmi-mobile-brand"><img src="/logo.svg" alt="" /><span><strong>PCG Missions</strong><small>STAFF WORKSPACE</small></span></div>
            </div>
            {page === "Overview" && (
              <>
                <span className="cmi-breadcrumb">PCG MISSIONS / STAFF WORKSPACE</span>
                <h1>Overview</h1>
              </>
            )}
          </div>
          <div className="cmi-topbar-actions">
            <div className="cmi-topbar-action-group cmi-topbar-action-group-activity" role="group" aria-label="Notifications">
              <StaffNotificationCenter key={`${page}:${workspaceRefreshVersion}`} api={api} branchId={branchId} onSessionExpired={expireSession}
                onOpenChat={() => { if (availablePages.includes("Chat")) setPage("Chat"); }}
                onOpenContacts={(contactId) => {
                  if (!availablePages.includes("Contacts")) return;
                  setPage("Contacts");
                  if (contactId) {
                    void api.getContact(branchId, contactId).then((result) => {
                      setSelectedContact(result.data);
                    }).catch((error) => {
                      if (error instanceof CmiApiError && error.status === 401) expireSession();
                      else setActionError(messageFor(error));
                    });
                  }
                }}
                onNavigate={(target) => {
                  const destination = target === "followup_task" ? "Follow-up" : target === "event" ? "Events" : null;
                  if (destination && availablePages.includes(destination)) setPage(destination);
                }} />
            </div>
            <div className="cmi-topbar-action-group cmi-topbar-action-group-display" role="group" aria-label="Display and app settings">
              {installAction}
              <ThemeToggle />
            </div>
          </div>
        </header>
        <section className="cmi-content" id="cmi-content" tabIndex={-1} aria-busy={loading || refreshing}
          onTouchStart={(event) => {
            const target = event.target;
            const startedInInteractiveRegion = target instanceof HTMLElement &&
              !!target.closest('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"], .cmi-contact-create-form');
            pullStartY.current = !startedInInteractiveRegion && window.scrollY <= 0 ? event.touches[0]?.clientY ?? null : null;
          }}
          onTouchEnd={(event) => {
            const startY = pullStartY.current;
            pullStartY.current = null;
            const endY = event.changedTouches[0]?.clientY;
            if (startY !== null && endY !== undefined && endY - startY >= 72 && window.scrollY <= 0 && !loading && !refreshing) {
              setWorkspaceRefreshVersion((version) => version + 1);
              void refresh();
            }
          }}
          onTouchCancel={() => { pullStartY.current = null; }}>
          <h2 className="cmi-sr-only">Workspace sections</h2>
          {refreshing && <p className="cmi-pull-refresh-status" role="status">Refreshing workspace…</p>}
          <Suspense fallback={<WorkspaceSkeleton page={page} />}>
          {loadError && <FeedbackMessage kind="error" message={loadError} />}
          {actionError && <FeedbackMessage kind="error" message={actionError} onDismiss={() => setActionError("")} />}
          {actionNotice && <FeedbackMessage kind="success" message={actionNotice} onDismiss={() => setActionNotice("")} />}
          {loading && <WorkspaceSkeleton page={page} /> }

          {page === "More" && (
            <section className="cmi-panel cmi-more-page" aria-labelledby="cmi-more-page-title">
              <div className="cmi-panel-heading"><div><p className="cmi-eyebrow">WORKSPACE & ACCOUNT</p><h3 id="cmi-more-page-title">More</h3><p>Additional ministry areas and account controls.</p></div></div>
              <div className="cmi-more-page-groups">
                {navigationSections.map((section) => {
                  const items = section.items.filter((item) => !mobilePrimaryPages.includes(item));
                  if (!items.length) return null;
                  return <section className="cmi-more-page-group" key={section.label} aria-label={section.label}>
                    <h4>{section.label}</h4><div>{items.map((item) => <button type="button" key={item} onClick={() => setPage(item)}>
                      {navigationIcon(item, 19)}<span>{navigationLabel(item)}</span>
                      {item === "Follow-up" && openTasks.length > 0 ? <em>{openTasks.length}</em> : null}
                    </button>)}</div>
                  </section>;
                })}
              </div>
              <button type="button" className="cmi-more-page-signout" onClick={() => void signOut()} disabled={signingOut}>
                <LogOut size={17} /><span>{signingOut ? "Signing out…" : "Sign out"}</span>
              </button>
            </section>
          )}

          {page === "Overview" && (
            <OverviewDashboard
              staffName={session.staff.full_name}
              branchTimeZone={branchTimeZone}
              contacts={contacts}
              recentContacts={recentContacts}
              recentContactsTotal={recentContactsTotal}
              lastCheckedAt={lastWorkspaceCheckAt}
              isRefreshing={loading || refreshing}
              tasks={tasks}
              assignmentProgress={assignmentProgress}
              canViewAssignmentProgress={canViewAssignmentProgress && canReadContacts && canReadTasks && canReadStaffDirectory}
              tasksHasMore={tasksHasMore}
              canReadContacts={canReadContacts}
              canAssignContact={canAssignContacts}
              canCreateContacts={canCreateContacts}
              canReadTasks={canReadTasks}
              canCreateTasks={canCreateTaskFromWorkspace}
              canReadStaffDirectory={canReadStaffDirectory}
              canManagePasswordResets={canManagePasswordResets}
              canAccessTeams={availablePages.includes("Teams")}
              onOpenContacts={() => setPage("Contacts")}
              onOpenContact={(contact) => setSelectedContact(contact)}
              onCreateContact={() => { setPage("Contacts"); setShowContactForm(true); }}
              onOpenFollowUp={() => setPage("Follow-up")}
              onCreateTask={() => { setPage("Follow-up"); setShowTaskForm(true); }}
            />
          )}

          {page === "Staff" && canReadStaffDirectory && <div className="cmi-panel cmi-staff-accounts-panel">
            <div className="cmi-panel-heading cmi-staff-accounts-heading">
              <div className="cmi-staff-accounts-heading-copy">
                <p className="cmi-eyebrow">TEAM & ACCESS</p>
                <div className="cmi-staff-accounts-title-row">
                  <h3>Staff accounts</h3>
                  {canCreateStaffAccounts && <button className="cmi-button cmi-button-primary" type="button" onClick={() => setShowStaffForm((value) => !value)}><Plus size={16} />Create staff account</button>}
                </div>
                <p>Review accounts, role access and controlled removal. Historical ministry records are retained when an account is deleted.</p>
              </div>
            </div>
            <div className="cmi-staff-directory-toolbar">
              <label className="cmi-staff-directory-search">
                <Search size={16} aria-hidden="true" />
                <input type="search" value={staffDirectoryQuery} onChange={(event) => setStaffDirectoryQuery(event.target.value)}
                  placeholder="Find a staff member" aria-label="Search loaded staff accounts" />
                {staffDirectoryQuery && <button type="button" onClick={() => setStaffDirectoryQuery("")} aria-label="Clear staff search"><X size={15} /></button>}
              </label>
              <div className="cmi-staff-directory-filters" role="group" aria-label="Filter staff by account status">
                <button type="button" className={staffDirectoryStatus === "all" ? "active" : ""} aria-pressed={staffDirectoryStatus === "all"}
                  onClick={() => setStaffDirectoryStatus("all")}>All <span>{staffMembers.length}</span></button>
                <button type="button" className={staffDirectoryStatus === "active" ? "active" : ""} aria-pressed={staffDirectoryStatus === "active"}
                  onClick={() => setStaffDirectoryStatus("active")}>Active <span>{activeLoadedStaffCount}</span></button>
                <button type="button" className={staffDirectoryStatus === "other" ? "active" : ""} aria-pressed={staffDirectoryStatus === "other"}
                  onClick={() => setStaffDirectoryStatus("other")}>Needs attention <span>{staffMembers.length - activeLoadedStaffCount}</span></button>
              </div>
              <p className="cmi-staff-directory-result-count">Showing {visibleStaffMembers.length} of {staffMembers.length} loaded staff accounts.</p>
            </div>
            {showStaffForm && canCreateStaffAccounts && <form className="cmi-form-grid" onSubmit={createStaffAccount}>
              <label>Full name<input name="full_name" required minLength={2} maxLength={180} autoComplete="name" /></label>
              <label>Login email address<input name="email" type="email" required maxLength={254} autoComplete="email" /><span>Used as the sign-in username. PCG Missions will not send an invitation email.</span></label>
              <label>Role<select name="role_code" defaultValue="field_worker">
                <option value="coordinator">Coordinator</option><option value="team_leader">Team Leader</option><option value="field_worker">Field Worker</option><option value="follow_up_volunteer">Follow-up Volunteer</option><option value="prayer_intercessor">Prayer Intercessor</option>
              </select><span>Admin/Pastor access follows the two-person approval process; request it after creating the staff account.</span></label>
              <label className="cmi-field-wide">Reason for account creation<textarea name="reason" required minLength={10} maxLength={500} rows={3} placeholder="Record the ministry appointment or authorisation (10–500 characters)." /></label>
              <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowStaffForm(false)}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Creating account…" : "Create account"}</button></div>
              <p className="cmi-field-wide cmi-scope-note">No email is sent. The administrator receives a one-time temporary password to share privately with the staff member. It expires after 24 hours and must be replaced at first sign-in. The administrator never sees or chooses the permanent password. Admin/Pastor access is granted separately through the two-person approval process.</p>
            </form>}
            <div className="cmi-staff-name-list">
              {visibleStaffMembers.map((member) => {
                const isExpanded = expandedStaffId === member.id;
                return (
                  <article className="cmi-staff-directory-entry" key={member.id}>
                    <button
                      type="button"
                      className="cmi-staff-name-trigger"
                      aria-expanded={isExpanded}
                      aria-controls={`staff-detail-${member.id}`}
                      aria-label={`${isExpanded ? "Hide actions for" : "Manage"} ${member.full_name}`}
                      onClick={() => {
                        if (isExpanded) {
                          setExpandedStaffId(null);
                          setRoleAction(null);
                          setRoleActionReason("");
                          setStaffDeleteEdit(null);
                          setStaffDeleteReason("");
                          setStaffDeleteConfirmation("");
                        } else {
                          setExpandedStaffId(member.id);
                          setRoleAction(null);
                          setRoleActionReason("");
                          setStaffDeleteEdit(null);
                          setStaffDeleteReason("");
                          setStaffDeleteConfirmation("");
                          setActionError("");
                        }
                      }}
                    >
                      <span className="cmi-staff-name-identity">
                        <strong>{member.full_name}</strong>
                        <small>
                          <span className={"cmi-staff-name-status " + (member.account_status === "active" ? "is-active" : "is-inactive")}>{member.account_status}</span>
                          <span className="cmi-staff-role-summary">{member.roles.length ? member.roles.map((role) => role.name).join(", ") : "No active roles"}</span>
                          {member.must_change_password && <span>First login pending</span>}
                        </small>
                      </span>
                      <span className="cmi-staff-name-toggle" aria-hidden="true">{isExpanded ? "−" : "+"}</span>
                    </button>

                    <div id={`staff-detail-${member.id}`} className="cmi-staff-detail-panel" hidden={!isExpanded}>
                        <div className="cmi-staff-detail-meta">
                          <div>
                            <span>Account status</span>
                            <strong className={member.account_status === "active" ? "is-active" : "is-inactive"}>
                              {member.account_status === "active" ? "Active" : "Inactive"}
                            </strong>
                          </div>
                          <div>
                            <span>Assigned roles</span>
                            <strong>{member.roles.length === 0 ? "None" : member.roles.map((role) => role.name).join(", ")}</strong>
                          </div>
                        </div>

                        {member.roles.length > 0 && (
                          <section className="cmi-staff-role-management" aria-label={`Assigned roles for ${member.full_name}`}>
                            <div className="cmi-staff-role-heading">
                              <strong>Role access</strong>
                              <span>{member.roles.length} {member.roles.length === 1 ? "role" : "roles"}</span>
                            </div>
                            <div className="cmi-staff-role-list">
                              {member.roles.map((role) => (
                                <div className="cmi-staff-role-item" key={role.assignment_id}>
                                  <span className="cmi-staff-role-name">{role.name}</span>
                                  {canAssignStaffRoles && member.id !== session.staff.id && member.account_status === "active" && (
                                    <button
                                      type="button"
                                      className="cmi-button cmi-button-secondary"
                                      onClick={() => {
                                        setRoleAction({ profileId: member.id, action: role.code === "admin_pastor" ? "revoke_admin" : "revoke", assignmentId: role.assignment_id, roleName: role.name });
                                        setRoleActionReason("");
                                        setStaffDeleteEdit(null);
                                        setActionError("");
                                      }}
                                    >
                                      {role.code === "admin_pastor" ? "Request removal" : "Remove role"}
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </section>
                        )}

                        {canAssignStaffRoles && member.id !== session.staff.id && member.account_status === "active" && (
                          <section className="cmi-staff-role-management" aria-label={`Manage roles for ${member.full_name}`}>
                            {member.roles.length === 0 && <p className="cmi-staff-no-roles">No active role is assigned to this account.</p>}
                            <div className="cmi-staff-role-actions">
                              <button
                                type="button"
                                className="cmi-button cmi-button-secondary"
                                onClick={() => {
                                  setRoleAction({ profileId: member.id, action: "assign" });
                                  setRoleActionReason("");
                                  setStaffDeleteEdit(null);
                                  setActionError("");
                                }}
                              >
                                Assign another role
                              </button>
                              {!member.roles.some((role) => role.code === "admin_pastor") && (
                                <button
                                  type="button"
                                  className="cmi-button cmi-button-secondary"
                                  onClick={() => {
                                    setRoleAction({ profileId: member.id, action: "elevate" });
                                    setRoleActionReason("");
                                    setStaffDeleteEdit(null);
                                    setActionError("");
                                  }}
                                >
                                  Request Admin/Pastor access
                                </button>
                              )}
                            </div>
                            {roleAction?.profileId === member.id && (
                              <form className="cmi-staff-status-form" onSubmit={submitStaffRoleAction}>
                                <strong className="cmi-staff-inline-form-title">
                                  {roleAction.action === "assign" ? "Assign a role" : roleAction.action === "revoke" ? "Remove " + roleAction.roleName : roleAction.action === "elevate" ? "Request Admin/Pastor access" : "Request Admin/Pastor role removal"}
                                </strong>
                                {roleAction.action === "assign" && (
                                  <label>Role
                                    <select value={roleActionCode} onChange={(event) => setRoleActionCode(event.target.value as StandardStaffRoleCode)}>
                                      <option value="coordinator">Coordinator</option><option value="team_leader">Team Leader</option><option value="field_worker">Field Worker</option><option value="follow_up_volunteer">Follow-up Volunteer</option><option value="prayer_intercessor">Prayer Intercessor</option>
                                    </select>
                                  </label>
                                )}
                                <label>{roleAction.action === "elevate" || roleAction.action === "revoke_admin" ? "Reason for two-person review" : "Audit reason"}
                                  <textarea value={roleActionReason} onChange={(event) => setRoleActionReason(event.target.value)} minLength={10} maxLength={500} rows={2} required placeholder="Record the appointment, authorisation or operational reason (10–500 characters)." />
                                </label>
                                <div className="cmi-form-actions">
                                  <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setRoleAction(null); setRoleActionReason(""); }}>Cancel</button>
                                  <button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving…" : "Confirm"}</button>
                                </div>
                              </form>
                            )}
                          </section>
                        )}

                        {member.id === session.staff.id && (
                          <p className="cmi-scope-note">This is your staff account. Role changes and account deletion must be handled through the authorised review process.</p>
                        )}

                        {canManageStaffAccounts && member.id !== session.staff.id && (
                          <div className="cmi-staff-detail-actions">
                            <button
                              type="button"
                              className="cmi-button cmi-button-secondary cmi-staff-delete-action"
                              onClick={() => {
                                setStaffDeleteEdit({ profileId: member.id, fullName: member.full_name });
                                setStaffDeleteReason("");
                                setStaffDeleteConfirmation("");
                                setRoleAction(null);
                                setRoleActionReason("");
                                setActionError("");
                              }}
                            >
                              Delete staff account
                            </button>
                          </div>
                        )}

                        {staffDeleteEdit?.profileId === member.id && (
                          <form className="cmi-staff-status-form" onSubmit={deleteStaffAccount}>
                            <p className="cmi-scope-note"><strong>Permanent deletion:</strong> removes this person's sign-in access, password credentials, email, phone number and pending notifications. Historical ministry and audit records remain under an anonymized staff reference. Reassign or close their active work before continuing. This cannot be undone.</p>
                            <label>Reason for permanent deletion<textarea value={staffDeleteReason} onChange={(event) => setStaffDeleteReason(event.target.value)} minLength={10} maxLength={500} rows={2} required placeholder="Record the authorised reason for deleting this staff account (10–500 characters)." /></label>
                            <label>Type DELETE to confirm<input value={staffDeleteConfirmation} onChange={(event) => setStaffDeleteConfirmation(event.target.value)} autoComplete="off" spellCheck={false} required /></label>
                            <div className="cmi-form-actions">
                              <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setStaffDeleteEdit(null); setStaffDeleteReason(""); setStaffDeleteConfirmation(""); }}>Cancel</button>
                              <button type="submit" className="cmi-button cmi-button-primary" disabled={saving || staffDeleteConfirmation !== "DELETE"}>{saving ? "Deleting…" : "Permanently delete account"}</button>
                            </div>
                          </form>
                        )}
                    </div>
                  </article>
                );
              })}
              {!staffMembers.length && !loading && <p className="cmi-empty-row">No staff accounts are available in this workspace yet.</p>}
              {staffMembers.length > 0 && !visibleStaffMembers.length && <p className="cmi-empty-row">No loaded staff accounts match these filters.</p>}
            </div>
            {canApproveStaffRoles && (elevationRequests.length > 0 || revocationRequests.length > 0) && <section className="cmi-panel cmi-staff-role-approvals">
              <div className="cmi-panel-heading"><div><p className="cmi-eyebrow">DUAL-CONTROL ACCESS</p><h3>Admin/Pastor role requests</h3><p>Every approval or rejection requires an independent reviewer and a recorded reason.</p></div></div>
              {elevationRequests.map((request) => <article className="cmi-task-row" key={request.id}>
                <div className="cmi-task-copy"><strong>Admin/Pastor access for {request.target_name}</strong><p>Requested by {request.requester_name} · {formatDate(request.requested_at, session.branches.find((branch) => branch.id === branchId)?.timezone ?? "Africa/Accra")}</p><small>{request.reason}</small></div>
                <label>Review reason<textarea value={roleReviewReasons[request.id] ?? ""} onChange={(event) => setRoleReviewReasons((current) => ({ ...current, [request.id]: event.target.value }))} minLength={10} maxLength={500} rows={2} /></label>
                {request.requested_by === session.staff.id ? <p className="cmi-scope-note">Another Admin/Pastor must review this request.</p> : <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" disabled={!!processingRoleRequestId} onClick={() => void reviewStaffRoleRequest("elevation", request, "reject")}>Reject</button><button type="button" className="cmi-button cmi-button-primary" disabled={!!processingRoleRequestId} onClick={() => void reviewStaffRoleRequest("elevation", request, "approve")}>Approve</button></div>}
              </article>)}
              {revocationRequests.map((request) => <article className="cmi-task-row" key={request.id}>
                <div className="cmi-task-copy"><strong>Remove Admin/Pastor access from {request.target_name}</strong><p>Requested by {request.requester_name} · {formatDate(request.requested_at, session.branches.find((branch) => branch.id === branchId)?.timezone ?? "Africa/Accra")}</p><small>{request.reason}</small></div>
                <label>Review reason<textarea value={roleReviewReasons[request.id] ?? ""} onChange={(event) => setRoleReviewReasons((current) => ({ ...current, [request.id]: event.target.value }))} minLength={10} maxLength={500} rows={2} /></label>
                {request.requested_by === session.staff.id ? <p className="cmi-scope-note">Another Admin/Pastor must review this request.</p> : <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" disabled={!!processingRoleRequestId} onClick={() => void reviewStaffRoleRequest("revocation", request, "reject")}>Reject</button><button type="button" className="cmi-button cmi-button-primary" disabled={!!processingRoleRequestId} onClick={() => void reviewStaffRoleRequest("revocation", request, "approve")}>Approve</button></div>}
              </article>)}
            </section>}
          </div>}

          {page === "Contacts" && (canReadContacts || canCreateContacts) && <div className="cmi-panel">
            <div className="cmi-panel-heading"><div><p className="cmi-eyebrow">PEOPLE & CONNECTION</p><h3>Contacts</h3><p>{canReadContacts ? `${contactsTotal.toLocaleString()} ${contactsTotal === 1 ? "contact" : "contacts"} in your current access scope` : "You can capture a new contact within your branch permissions."}</p></div>
              {canCreateContacts && <button className="cmi-button cmi-button-primary" onClick={() => setShowContactForm((value) => !value)}><Plus size={16} />Add contact</button>}
            </div>
            {canReadContacts && <label className="cmi-search"><Search size={16} /><input aria-label="Search contacts by first name" maxLength={80} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search contacts by first name" /></label>}
            {canReadContacts && <div className="cmi-contact-owner-filters" role="group" aria-label="Filter contacts by owner">
              <button type="button" className={contactOwnerFilter === "all" ? "active" : ""} aria-pressed={contactOwnerFilter === "all"} onClick={() => setContactOwnerFilter("all")}>All <span>{contacts.length}</span></button>
              <button type="button" className={contactOwnerFilter === "unassigned" ? "active" : ""} aria-pressed={contactOwnerFilter === "unassigned"} onClick={() => setContactOwnerFilter("unassigned")}>Unassigned <span>{unassignedContactsCount}</span></button>
              <button type="button" className={contactOwnerFilter === "mine" ? "active" : ""} aria-pressed={contactOwnerFilter === "mine"} onClick={() => setContactOwnerFilter("mine")}>Mine <span>{mineContactsCount}</span></button>
            </div>}
            {!canReadContacts && <p className="cmi-scope-note">You can capture new contacts, but your current access does not include browsing existing contact records.</p>}
            {showContactForm && canCreateContacts && (
              <>
                <button type="button" className="cmi-contact-sheet-backdrop" onClick={() => setShowContactForm(false)} aria-label="Close new contact form" />
                <form className="cmi-form-grid cmi-contact-create-form" onSubmit={createContact}>
              <div className="cmi-contact-sheet-heading"><strong>New contact</strong><button type="button" className="cmi-icon-button" onClick={() => setShowContactForm(false)} aria-label="Close new contact form"><X size={17} /></button></div>
              <label>First name<input name="first_name" required maxLength={120} autoComplete="given-name" /></label>
              <label>Last name <span>Optional</span><input name="last_name" maxLength={120} autoComplete="family-name" /></label>
              {canCaptureIdentity && <label>Phone number <span>Optional · Ghana or international format</span><input name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={32} placeholder="024 123 4567 or +233 24 123 4567" /></label>}
              <details className="cmi-contact-more-details">
                <summary>Add more details</summary>
                <div>
                  <label>Preferred name <span>Optional</span><input name="preferred_name" maxLength={120} /></label>
                  {canUpdateContactIdentity && <>
                    <label>Age range <span>Optional · restricted profile field</span><select name="age_range" defaultValue=""><option value="">Not recorded</option><option value="under_18">Under 18</option><option value="18_24">18–24</option><option value="25_34">25–34</option><option value="35_44">35–44</option><option value="45_54">45–54</option><option value="55_64">55–64</option><option value="65_plus">65+</option><option value="prefer_not_to_say">Prefer not to say</option></select></label>
                    <label>Preferred language <span>Optional · restricted profile field</span><select name="preferred_language" defaultValue=""><option value="">Not recorded</option><option value="en">English</option><option value="tw">Twi</option><option value="ga">Ga</option><option value="ee">Ewe</option><option value="dag">Dagbani</option><option value="other">Other</option></select></label>
                  </>}
                  {canCaptureIdentity && <label>Email address <span>Optional · restricted identity field</span><input name="email" type="email" autoComplete="email" maxLength={254} /></label>}
                </div>
              </details>
              <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowContactForm(false)}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving…" : "Save contact"}</button></div>
              <p className="cmi-field-wide cmi-scope-note">Identity fields are available only with the required permission. Add only information needed for ministry follow-up.</p>
                </form>
              </>
            )}
            {canReadContacts && <>
              <div className={"cmi-table-wrap" + (visibleContacts.length === 0 && !loading ? " has-contact-empty" : "")}>
                {visibleContacts.length > 0 && <table className="cmi-table cmi-contact-table"><caption className="cmi-sr-only">Contacts visible in your assigned ministry and access scope</caption><thead><tr><th scope="col">CONTACT</th><th scope="col">ASSIGNED TO</th><th scope="col">ADDED</th><th scope="col">STATUS</th><th scope="col">LANGUAGE</th><th scope="col">IDENTITY</th><th scope="col">ACTIONS</th></tr></thead><tbody>
                  {visibleContacts.map((contact) => <tr key={contact.id}><td data-label="Contact"><button type="button" className="cmi-contact-open" onClick={() => setSelectedContact(contact)} aria-label={"Open contact profile, notes and activity for " + displayName(contact)}><strong>{displayName(contact)}</strong><span>Open profile, notes & activity</span></button></td><td data-label="Assigned to"><span className="cmi-status">{contact.current_assignment?.label ?? contact.current_followup_assignment?.label ?? "Unassigned"}</span>{contact.current_assignment ? <small>Contact owner · Since {formatDate(contact.current_assignment.starts_at, branchTimeZone)}</small> : contact.current_followup_assignment ? <small>Open follow-up · {contact.current_followup_assignment.status === "in_progress" ? "In progress" : "Open"}</small> : <small>No active owner or open follow-up</small>}{contact.current_assignment && contact.current_followup_assignment && <small>Follow-up: {contact.current_followup_assignment.label} · {contact.current_followup_assignment.status === "in_progress" ? "In progress" : "Open"}</small>}</td><td data-label="Added">{formatDate(contact.created_at ?? null, branchTimeZone)}</td><td data-label="Status"><span className="cmi-status">{statusLabel(contact.contact_status)}</span></td><td data-label="Language">{contact.preferred_language || "Not recorded"}</td><td data-label="Identity">{canReadIdentity && !contact.identity_redacted ? (contact.phone_display || contact.phone_e164 || "Not recorded") : "Restricted"}</td><td data-label="Actions"><div className="cmi-contact-row-actions">
                    <button type="button" onClick={() => setSelectedContact(contact)} aria-label={"Open messaging options for " + displayName(contact)}><MessageCircle size={15} />Message</button>
                    {canReadIdentity && !contact.identity_redacted && contact.phone_e164 && <a href={"tel:" + contact.phone_e164} aria-label={"Call " + displayName(contact)}><Phone size={15} />Call</a>}
                  </div></td></tr>)}
                </tbody></table>}
                {!visibleContacts.length && !loading && <div className="cmi-contact-empty" role="status">
                  <strong>{query.trim() ? "No contacts match that search." : contactOwnerFilter !== "all" ? "No contacts match this owner filter." : "No contacts have been added yet."}</strong>
                  <span>{query.trim() ? "Clear the search or try another first name." : contactOwnerFilter !== "all" ? "Choose another owner filter to see more contacts." : "Add a contact to begin using profiles, notes, interaction history and follow-up tasks."}</span>
                  {canCreateContacts && !query.trim() && <button type="button" className="cmi-button cmi-button-primary" onClick={() => setShowContactForm(true)}><Plus size={14} />Add first contact</button>}
                </div>}
              </div>
              {contactsHasMore && <div className="cmi-load-more"><button className="cmi-button cmi-button-secondary" onClick={() => void loadMoreContacts()} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load more contacts"}</button></div>}
            </>}
          </div>}

          {page === "Follow-up" && canReadTasks && <div className="cmi-panel">
            <div className="cmi-panel-heading"><div><p className="cmi-eyebrow">CARE IN ACTION</p><h3>Follow-up tasks</h3><p>Review tasks by urgency, due date and completion.</p></div>
              {canCreateTaskFromWorkspace && <button className="cmi-button cmi-button-primary" onClick={() => {
                setTaskContactId("");
                setTaskContactQuery("");
                setTaskContactResults([]);
                setTaskContactError("");
                setShowTaskForm((value) => !value);
              }} disabled={!canReadContacts}><Plus size={16} />New task</button>}
              {canCreateTasks && canCreateTaskFromWorkspace && !canReadContacts && <div className="cmi-task-prerequisite" role="note">
                <span>Your current role cannot search the contact directory. Ask an authorised coordinator to grant the required contact access.</span>
              </div>}
              {canCreateTasks && !canCreateTaskFromWorkspace && <span className="cmi-scope-note">Task creation is granted, but no active assignment target is available in your current scope. Ask an authorised team leader to confirm team membership.</span>}
            </div>
            {showTaskForm && canCreateTasks && canCreateTaskFromWorkspace && <form className="cmi-form-grid" onSubmit={createTask}>
              <div className="cmi-field-wide cmi-task-contact-picker">
                <label htmlFor="cmi-task-contact-search">Contact</label>
                <input id="cmi-task-contact-search" type="search" role="combobox"
                  aria-autocomplete="list" aria-expanded={taskContactResults.length > 0}
                  aria-controls="cmi-task-contact-results" autoComplete="off"
                  placeholder="Search by name or permitted phone number"
                  value={taskContactQuery}
                  onChange={(change) => {
                    setTaskContactQuery(change.target.value);
                    setTaskContactId("");
                    setTaskContactResults([]);
                  }} />
                <input type="hidden" name="contact_id" value={taskContactId} />
                {taskContactLoading && <small role="status">Searching contacts…</small>}
                {taskContactError && <small className="cmi-form-error" role="alert">{taskContactError}</small>}
                {!taskContactLoading && taskContactQuery.trim().length < 2 && !taskContactId && <small>Enter at least two characters to search the authorised contact directory.</small>}
                {!taskContactLoading && debouncedTaskContactQuery.length >= 2 && !taskContactResults.length && !taskContactError && <small>No matching contacts were found in your current access scope.</small>}
                {taskContactResults.length > 0 && <div id="cmi-task-contact-results" className="cmi-task-contact-results" role="listbox" aria-label="Matching contacts">
                  {taskContactResults.map((contact) => <button type="button" role="option" aria-selected={taskContactId === contact.id} key={contact.id}
                    onClick={() => {
                      setTaskContactId(contact.id);
                      setTaskContactQuery(displayName(contact));
                      setTaskContactResults([contact]);
                      setTaskContactError("");
                    }}>
                    <strong>{displayName(contact)}</strong>
                    <span>{contact.phone_display || contact.phone_e164 || "No phone displayed"} · {contact.contact_status.replaceAll("_", " ")}</span>
                  </button>)}
                </div>}
                {taskContactId && <button type="button" className="cmi-button cmi-button-secondary"
                  onClick={() => { setTaskContactId(""); setTaskContactQuery(""); setTaskContactResults([]); }}>
                  Change selected contact
                </button>}
              </div>
              {canAssignFollowUp && <label>Assign responsibility<select name="task_assignment_target" defaultValue={canSelfAssignTask ? "self" : eligibleFollowupTeams[0] ? `team:${eligibleFollowupTeams[0].id}` : ""} required>
                {canSelfAssignTask && <option value="self">Keep responsibility with me</option>}
                {canAssignFollowUpToStaff && <optgroup label="Staff members">{staffMembers.filter(isEligibleFollowupTaskStaff).map((member) => <option key={`staff:${member.id}`} value={`staff:${member.id}`}>{member.full_name} · {member.roles.map((role) => role.name).join(", ")}</option>)}</optgroup>}
                <optgroup label="Teams">{eligibleFollowupTeams.map((team) => <option key={`team:${team.id}`} value={`team:${team.id}`}>{team.name}</option>)}</optgroup>
              </select></label>}
              {!canAssignFollowUp && <p className="cmi-field-wide cmi-scope-note">This task will be assigned to you within your current access scope.</p>}
              <label>Priority<select name="priority" defaultValue="2"><option value="1">Urgent</option><option value="2">Normal</option><option value="3">Low</option><option value="4">Very low</option><option value="5">Minimal</option></select></label>
              <label>Due date and time<input type="datetime-local" name="due_at" /><small>Times are interpreted in the branch timezone: {branchTimeZone}.</small></label>
              <label className="cmi-field-wide">Operational note <span>Do not enter pastoral narratives or sensitive identity data</span><textarea name="task_note" rows={3} maxLength={1000} /></label>
              <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setShowTaskForm(false); setTaskContactId(""); setTaskContactQuery(""); setTaskContactResults([]); }}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving…" : "Create task"}</button></div>
            </form>}
            <div className="cmi-followup-toolbar">
              <div className="cmi-operations-tabs cmi-followup-primary-filters" role="group" aria-label="Filter follow-up tasks">
                <button type="button" className={taskStatusFilter === "all" ? "active" : ""} aria-pressed={taskStatusFilter === "all"} onClick={() => setTaskStatusFilter("all")}>Open <span>{openTasks.length}</span></button>
                <button type="button" className={taskStatusFilter === "today" ? "active" : ""} aria-pressed={taskStatusFilter === "today"} onClick={() => setTaskStatusFilter("today")}>Today <span>{dueTodayTaskCount}</span></button>
                <button type="button" className={taskStatusFilter === "upcoming" ? "active" : ""} aria-pressed={taskStatusFilter === "upcoming"} onClick={() => setTaskStatusFilter("upcoming")}>Later <span>{upcomingTaskCount}</span></button>
                <button type="button" className={taskStatusFilter === "completed" ? "active" : ""} aria-pressed={taskStatusFilter === "completed"} onClick={() => setTaskStatusFilter("completed")}>Done <span>{completedTaskCount}</span></button>
              </div>
              <details className="cmi-followup-secondary-filters">
                <summary>More filters</summary>
                <div role="group" aria-label="Additional follow-up filters">
                  <button type="button" className={taskStatusFilter === "overdue" ? "active" : ""} aria-pressed={taskStatusFilter === "overdue"} onClick={() => setTaskStatusFilter("overdue")}>Needs attention <span>{overdueTaskCount}</span></button>
                  <button type="button" className={taskStatusFilter === "unscheduled" ? "active" : ""} aria-pressed={taskStatusFilter === "unscheduled"} onClick={() => setTaskStatusFilter("unscheduled")}>Unscheduled <span>{unscheduledTaskCount}</span></button>
                  <button type="button" className={taskStatusFilter === "open" ? "active" : ""} aria-pressed={taskStatusFilter === "open"} onClick={() => setTaskStatusFilter("open")}>Not started <span>{tasks.filter((task) => task.status === "open").length}</span></button>
                  <button type="button" className={taskStatusFilter === "in_progress" ? "active" : ""} aria-pressed={taskStatusFilter === "in_progress"} onClick={() => setTaskStatusFilter("in_progress")}>In progress <span>{tasks.filter((task) => task.status === "in_progress").length}</span></button>
                  <button type="button" className={taskStatusFilter === "cancelled" ? "active" : ""} aria-pressed={taskStatusFilter === "cancelled"} onClick={() => setTaskStatusFilter("cancelled")}>Cancelled <span>{cancelledTaskCount}</span></button>
                </div>
              </details>
              <span>{filteredTasks.length} shown</span>
            </div>
            <div className="cmi-task-list cmi-followup-task-list">{filteredTasks.map((task) => {
              const contact = contactById.get(task.contact_id);
              const taskContactName = task.preferred_name?.trim() ||
                [task.first_name, task.last_name].filter(Boolean).join(" ") ||
                (contact ? displayName(contact) : "Contact details restricted");
              const taskOwner = task.team_name
                ? "Team · " + task.team_name
                : task.assignee_name
                  ? "Assigned to " + task.assignee_name
                  : task.team_id
                    ? "Team assignment"
                    : task.assignee_user_id
                      ? "Assigned staff member"
                      : "Unassigned · management queue";
              return <article className="cmi-task-row cmi-followup-task-row" key={task.id}><div className="cmi-task-symbol"><CalendarClock size={18} /></div>
                <div className="cmi-task-copy"><strong>{taskContactName}</strong><p>{task.task_note || "No operational note"}</p><small>{formatDate(task.due_at, branchTimeZone)} · {priorityLabel(task.priority)} priority · {taskOwner}</small>{task.completed_at && <small>Completed {formatDate(task.completed_at, branchTimeZone)}</small>}</div>
                <span className={`cmi-task-status status-${isOverdue(task) ? "overdue" : task.status}`}>{isOverdue(task) ? "Overdue" : statusLabel(task.status)}</span>
                {canUpdateTasks && isTaskAssignedToStaff(task, session.user.id, session.staff.id, teams) && <div className="cmi-task-actions">
                  {(task.status === "open" || task.status === "in_progress") && <>
                    {task.status === "open" && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void updateTaskStatus(task, "in_progress")} disabled={updatingTaskId !== null}>{updatingTaskId === task.id ? "Saving…" : "Start"}</button>}
                    <button type="button" className="cmi-button cmi-button-primary" onClick={() => void updateTaskStatus(task, "completed")} disabled={updatingTaskId !== null}>{updatingTaskId === task.id ? "Saving…" : <><CheckCircle2 size={14} /> Complete</>}</button>
                    <button type="button" className="cmi-button cmi-button-secondary" onClick={() => {
                      if (window.confirm("Cancel this follow-up task? Its audit history will be retained, and you can reopen it later.")) {
                        void updateTaskStatus(task, "cancelled");
                      }
                    }} disabled={updatingTaskId !== null}>{updatingTaskId === task.id ? "Saving…" : "Cancel task"}</button>
                  </>}
                  {(task.status === "completed" || task.status === "cancelled") && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void updateTaskStatus(task, "open")} disabled={updatingTaskId !== null}>{updatingTaskId === task.id ? "Saving…" : "Reopen task"}</button>}
                </div>}
                {canAssignFollowUp && (task.status === "open" || task.status === "in_progress") && <div className="cmi-task-handoff">
                  <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setReassigningTaskId((current) => current === task.id ? null : task.id)} aria-expanded={reassigningTaskId === task.id}> {reassigningTaskId === task.id ? "Close handoff" : "Reassign"}</button>
                  {reassigningTaskId === task.id && <form className="cmi-form-grid" onSubmit={(event) => void reassignTask(task, event)}>
                    <label>New responsible staff member or team<select name="target" required defaultValue=""><option value="">Choose active staff or team</option>{canAssignFollowUpToStaff && staffMembers.some((member) => member.account_status === "active" && member.roles.length > 0) && <optgroup label="Staff">{staffMembers.filter(isEligibleFollowupTaskStaff).map((member) => <option key={member.id} value={`staff:${member.id}`}>{member.full_name} · {member.roles.map((role) => role.name).join(", ")}</option>)}</optgroup>}{eligibleFollowupTeams.length > 0 && <optgroup label="Teams">{eligibleFollowupTeams.map((team) => <option key={team.id} value={`team:${team.id}`}>{team.name}</option>)}</optgroup>}</select></label>
                    <label>Reason for handoff<textarea name="reason" required minLength={10} maxLength={500} rows={2} placeholder="Record why responsibility is changing (10–500 characters)." /></label>
                    <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => setReassigningTaskId(null)}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={savingReassignmentId === task.id || (!staffMembers.some(isEligibleFollowupTaskStaff) && eligibleFollowupTeams.length === 0)}>{savingReassignmentId === task.id ? "Transferring…" : "Confirm handoff"}</button></div>
                  </form>}
                </div>}
              </article>;
            })}{!filteredTasks.length && !loading && <p className="cmi-empty-row">{tasks.length ? "No tasks match this filter." : "No follow-up tasks are available in your current workspace."}</p>}</div>
            {tasksHasMore && <div className="cmi-load-more"><button className="cmi-button cmi-button-secondary" onClick={() => void loadMoreTasks()} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load more tasks"}</button></div>}
          </div>}

          {page === "Access requests" && canManagePasswordResets && <div className="cmi-panel">
            <div className="cmi-panel-heading">
              <div>
                <p className="cmi-eyebrow">ACCOUNT SECURITY</p>
                <h3>Password reset requests</h3>
                <p>Review staff requests and issue a one-time temporary password through a private handoff. The staff member must replace it at first sign-in.</p>
              </div>
              <span className="cmi-reset-count">{resetRequests.length} pending</span>
            </div>
            <div className="cmi-reset-list">
              {resetRequests.map((request) => (
                <article className="cmi-reset-card" key={request.id}>
                  <div className="cmi-reset-card-top">
                    <div className="cmi-reset-avatar"><KeyRound size={18} /></div>
                    <div className="cmi-reset-person">
                      <strong>{request.full_name}</strong>
                      <span>{request.email}</span>
                    </div>
                    <span className="cmi-task-status status-open">Pending</span>
                  </div>
                  <div className="cmi-reset-meta">
                    <span>Requested {formatDate(request.requested_at, branchTimeZone)}</span>
                    <span>Expires {formatDate(request.expires_at, branchTimeZone)}</span>
                  </div>
                  {request.target_profile_id === session.staff.id ? (
                    <p className="cmi-scope-note" role="status">
                      This is your own password-reset request. A different active Admin/Pastor must review it.
                    </p>
                  ) : (
                    <>
                      <label className="cmi-reset-reason">
                        <span>Review reason</span>
                        <textarea
                          rows={2}
                          maxLength={300}
                          value={resetReasons[request.id] ?? ""}
                          onChange={(event) => setResetReasons((current) => ({ ...current, [request.id]: event.target.value }))}
                          placeholder="Record how the request was verified (10–300 characters)"
                          disabled={processingResetId === request.id}
                        />
                      </label>
                      <div className="cmi-reset-actions">
                        <button
                          className="cmi-button cmi-button-secondary"
                          type="button"
                          onClick={() => void reviewPasswordReset(request, "deny")}
                          disabled={processingResetId !== null}
                        >
                          <XCircle size={15} /> Deny
                        </button>
                        <button
                          className="cmi-button cmi-button-primary"
                          type="button"
                          onClick={() => void reviewPasswordReset(request, "approve")}
                          disabled={processingResetId !== null}
                        >
                          <CheckCircle2 size={15} />
                          {processingResetId === request.id ? "Processing…" : "Approve & issue temporary password"}
                        </button>
                      </div>
                    </>
                  )}
                </article>
              ))}
              {!resetRequests.length && !loading && (
                <div className="cmi-reset-empty">
                  <ShieldCheck size={22} />
                  <strong>No pending password-reset requests</strong>
                  <p>Requests are saved to this secure approval queue. Notifications are only an alert; this list remains the source of truth for pending reviews.</p>
                </div>
              )}
            </div>
          </div>}

          {page === "Teams" && availablePages.includes("Teams") && <TeamAdministrationWorkspace key={branchId + ":teams:" + workspaceRefreshVersion} branchId={branchId} api={api} session={session} onSessionExpired={expireSession} />}
          {page === "Prayer" && availablePages.includes("Prayer") && <PrayerRequestsWorkspace key={branchId + ":prayer:" + workspaceRefreshVersion} branchId={branchId} timeZone={branchTimeZone} api={api} onSessionExpired={expireSession} />}
          {page === "Events" && availablePages.includes("Events") && <OperationsWorkspace key={branchId + ":events:" + workspaceRefreshVersion} branchId={branchId} timeZone={branchTimeZone} api={api} session={session} onSessionExpired={expireSession} />}
          {page === "SMS sandbox" && availablePages.includes("SMS sandbox") && <SmsSandboxWorkspace key={branchId + ":sms-sandbox:" + workspaceRefreshVersion} branchId={branchId} api={api} onSessionExpired={expireSession} />}
          {page === "SMS" && availablePages.includes("SMS") && <SmsLiveWorkspace key={branchId + ":sms-live:" + workspaceRefreshVersion} branchId={branchId} api={api} onSessionExpired={expireSession} canSend={canSendSmsLive} canManageConsent={canManageSmsConsent} />}
          {page === "Chat" && availablePages.includes("Chat") && <ChatWorkspace key={branchId + ":chat:" + workspaceRefreshVersion} branchId={branchId} api={api} currentProfileId={session.staff.id} canCreateGroup={session.capabilities.some((grant) => grant.code === "chat.group.create" && grant.branch_id === branchId)} groupCreateScope={session.capabilities.find((grant) => grant.code === "chat.group.create" && grant.branch_id === branchId)?.scope_mode === "team" ? "team" : "branch"} teams={teams} onSessionExpired={expireSession} />}
          {!canReadContacts && !canCreateContacts && page === "Contacts" && <div className="cmi-panel cmi-empty-state"><ShieldCheck size={24} /><h3>Contact access is not granted</h3><p>Your assigned role does not have permission to read contacts in your current scope.</p></div>}
          {!canReadTasks && page === "Follow-up" && <div className="cmi-panel cmi-empty-state"><ShieldCheck size={24} /><h3>Follow-up access is not granted</h3><p>Your assigned role does not have permission to read follow-up tasks in your current scope.</p></div>}
          {!availablePages.includes(page) && <div className="cmi-panel cmi-empty-state"><ShieldCheck size={24} /><h3>This section is unavailable</h3><p>Your session does not contain an active permission for this section.</p></div>}
          </Suspense>
        </section>

      </main>
      <Dialog.Root
        open={Boolean(credentialHandoff)}
        onOpenChange={(open) => {
          if (!open) {
            setCredentialHandoff(null);
            setCredentialCopied(false);
            setCredentialCopyError("");
          }
        }}
      >
        {credentialHandoff && (
          <Dialog.Portal>
            <Dialog.Overlay className="cmi-credential-backdrop" />
            <Dialog.Content
              className="cmi-credential-dialog"
              aria-describedby="cmi-credential-description"
            >
              <div className="cmi-credential-icon"><KeyRound size={22} /></div>
              <p className="cmi-eyebrow">ONE-TIME STAFF CREDENTIAL</p>
              <Dialog.Title asChild>
                <h2 id="cmi-credential-title">Temporary sign-in details</h2>
              </Dialog.Title>
              <Dialog.Description asChild>
                <p id="cmi-credential-description">
                  The account exists. Share this temporary password with the intended staff member through a private, verified channel. It expires in {credentialHandoff.expiresInHours} hours and must be changed immediately after first sign-in.
                </p>
              </Dialog.Description>
              <label className="cmi-credential-email">
                Staff login email
                <input value={credentialHandoff.email} readOnly />
              </label>
              <div className="cmi-credential-password">
                <span>Temporary password</span>
                <code>{credentialHandoff.password}</code>
              </div>
              <div className="cmi-credential-warning">
                Do not send this password in a group chat or leave it visible. Closing this panel clears it from the workspace.
              </div>
              {credentialCopyError && <p className="cmi-credential-copy-error" role="alert">{credentialCopyError}</p>}
              <div className="cmi-credential-actions">
                <button
                  className="cmi-button cmi-button-secondary"
                  type="button"
                  onClick={async () => {
                    setCredentialCopyError("");
                    try {
                      if (!navigator.clipboard?.writeText) throw new Error("CLIPBOARD_UNAVAILABLE");
                      await navigator.clipboard.writeText(credentialHandoff.password);
                      setCredentialCopied(true);
                    } catch {
                      setCredentialCopied(false);
                      setCredentialCopyError("Clipboard access is unavailable. Select the temporary password above and copy it manually.");
                    }
                  }}
                >
                  {credentialCopied ? "Copied" : "Copy temporary password"}
                </button>
                <button
                  className="cmi-button cmi-button-primary"
                  type="button"
                  onClick={() => {
                    setCredentialHandoff(null);
                    setCredentialCopied(false);
                    setCredentialCopyError("");
                  }}
                >
                  Close & clear credential
                </button>
              </div>
              {credentialCopied && <p className="cmi-credential-copy-success" role="status">Temporary password copied. Share it only through a private, verified channel.</p>}
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
      {selectedContact && <Suspense fallback={null}><ContactDetailDialog
        key={`${branchId}:${selectedContact.id}`}
        open={!!selectedContact}
        onOpenChange={(open) => { if (!open) setSelectedContact(null); }}
        branchId={branchId}
        timeZone={branchTimeZone}
        staffName={session.staff.full_name}
        contact={selectedContact}
        api={api}
        canReadIdentity={canReadIdentity}
        canUpdateContact={canUpdateContacts}
        canUpdateContactIdentity={canUpdateContactIdentity}
         canUpdatePrivateFields={canUpdatePrivateFields}
        canReadNotes={canReadContactNotes}
        canCreateNotes={canCreateContactNotes}
        canRecordInteraction={canRecordContactInteraction}
        canManageSmsConsent={canManageSmsConsent}
        canCreateFollowUp={canCreateTaskFromWorkspace}
        canAssignContact={canAssignContacts}
        staffMembers={staffMembers}
        teams={teams}
        onCreateFollowUp={(contact) => {
          setSelectedContact(null);
          setPage("Follow-up");
          setTaskContactId(contact.id);
          setTaskContactQuery(displayName(contact));
          setTaskContactResults([contact]);
          setShowTaskForm(true);
          setActionError("");
        }}
        onContactUpdated={(updatedContact) => {
          setContacts((current) => current.map((item) => item.id === updatedContact.id ? updatedContact : item));
          setSelectedContact(updatedContact);
        }}
        onSessionExpired={expireSession}
      /></Suspense>}
    </div>
  );
}
