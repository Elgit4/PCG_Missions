import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  ChevronRight,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
  UserRoundPlus,
  X,
} from "lucide-react";
import {
  CmiApiClient,
  CmiApiError,
  type StaffDirectoryEntry,
  type TeamRecord,
  type TeamMemberRecord,
  type TeamPlacementReviewRecord,
} from "../lib/cmi-api";
import { hasCapability } from "../lib/capabilities";
import { formatApplicationError } from "../lib/error-messages";

interface TeamAdministrationWorkspaceProps {
  branchId: string;
  api: CmiApiClient;
  session: import("../lib/cmi-api").StaffSession;
  onSessionExpired: () => void;
}

function apiMessage(error: unknown): string {
  if (error instanceof CmiApiError) {
    if (error.code === "TEAM_LEADER_ROLE_REQUIRED") return "Assign this staff member the Team Leader role before adding them as a team leader.";
    if (error.code === "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT") return "This staff member must sign in and complete the initial password change before being added to a team.";
    if (error.code === "STAFF_NOT_ACTIVE_IN_BRANCH") return "This staff member needs an active role in this branch before being added to the team.";
    if (error.code === "TEAM_MEMBER_ALREADY_ACTIVE") return "This staff member is already an active member of this team.";
    if (error.code === "TEAM_MEMBER_CREATE_CONFLICT") return "The team or staff assignment changed while the member was being added. Reload the team and check its current membership before trying again.";
    if (error.code === "TEAM_MEMBER_REVOKE_CONFLICT") return "The team membership changed before it could be removed. Reload the team to confirm its current status.";
    if (error.code === "TEAM_NOT_ACTIVE") return "This team or branch is inactive. Reactivate it before adding members.";
    if (error.code === "TEAM_HAS_ACTIVE_MEMBERS") return "This team still has active members. Reassign or end their memberships before deactivating the team.";
    if (error.code === "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS" || error.code === "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS" || error.code === "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS") return "This team still owns operational work. Complete its handover before deactivation.";
    if (error.code === "TEAM_HAS_FUTURE_CONTACT_ASSIGNMENTS" || error.code === "TEAM_HAS_FUTURE_EVENT_ASSIGNMENTS") return "This team has scheduled assignments that need separate resolution before handover.";
    if (error.code === "TEAM_CONTACT_ASSIGNMENTS_ALREADY_SCHEDULED_TO_END") return "Some contact assignments already have an end date. Let them expire before handing over the team.";
    if (error.code === "TARGET_TEAM_NOT_READY_FOR_CONTACTS") return "The destination team needs an eligible Team Leader with contact-read access before it can receive contact assignments.";
    if (error.code === "TARGET_TEAM_NOT_READY_FOR_FOLLOWUP") return "The destination team needs an eligible Team Leader with follow-up read and update access before it can receive tasks.";
    if (error.code === "TARGET_TEAM_ALREADY_ASSIGNED_TO_CONTACT") return "The destination team already has an overlapping assignment for at least one contact. Resolve it before retrying.";
    if (error.code === "TARGET_TEAM_HAS_NO_ACTIVE_MEMBERS_FOR_EVENTS") return "The destination team needs at least one active member before it can receive event staffing responsibilities.";
    if (error.code === "TEAM_HANDOVER_TARGET_NOT_ACTIVE") return "The destination team became inactive during handover. No changes were committed; refresh the Teams workspace and choose another active destination.";
    if (error.code === "BRANCH_CONTACT_ASSIGNMENT_PERMISSION_REQUIRED" || error.code === "BRANCH_FOLLOWUP_ASSIGNMENT_PERMISSION_REQUIRED" || error.code === "BRANCH_EVENT_ASSIGNMENT_PERMISSION_REQUIRED") return "Your account does not have the branch-wide permissions required to transfer every responsibility in this team.";
    if (error.code === "ACTIVE_ASSIGNMENTS_EXIST") return "This team still has active assignments. Reassign or revoke those assignments before deactivating it.";
    if (error.code === "TEAM_MEMBER_ALREADY_ACTIVE") return "This staff member already belongs to this team.";
    if (error.code === "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT") return "This staff member must complete their first-login password change before team membership can be created.";
    if (error.code === "DUPLICATE_RECORD") return "A team or membership with these details already exists. Review the existing records and try again.";
  }
  return formatApplicationError(error, "We could not save the team change. Please try again.");
} 
function isLeader(staff: StaffDirectoryEntry | undefined): boolean {
  return !!staff?.roles.some((role) => role.code === "team_leader");
}

export function canAssignTeamLeader(staff: StaffDirectoryEntry[], staffProfileId: string): boolean {
  return isLeader(staff.find((member) => member.id === staffProfileId));
}

function displayName(staff: Pick<StaffDirectoryEntry, "id" | "full_name" | "account_status"> | null | undefined): string {
  return staff?.full_name ?? "Staff account unavailable";
}

export function TeamAdministrationWorkspace({
  branchId,
  api,
  session,
  onSessionExpired,
}: TeamAdministrationWorkspaceProps) {
  const canManageTeams = hasCapability(session, "team.manage", branchId);
  const canViewTeams = canManageTeams || hasCapability(session, "team.read", branchId);
  const canReadStaff = hasCapability(session, "staff.directory.read", branchId);
  // Team-scoped readers may see identities inside their own team without receiving
  // the branch-wide staff directory. Membership mutations remain admin-only.
  const canReadTeamMembers = canReadStaff || hasCapability(session, "team.read", branchId);

  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [staff, setStaff] = useState<StaffDirectoryEntry[]>([]);
  const [placementRequests, setPlacementRequests] = useState<TeamPlacementReviewRecord[]>([]);
  const [pendingPlacementRejection, setPendingPlacementRejection] = useState<string | null>(null);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [pendingDeactivationTeam, setPendingDeactivationTeam] = useState<TeamRecord | null>(null);
  const [pendingDeleteTeam, setPendingDeleteTeam] = useState<TeamRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [showInactiveTeams, setShowInactiveTeams] = useState(false);
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [showMemberForm, setShowMemberForm] = useState(false);
  const [memberCandidateId, setMemberCandidateId] = useState("");
  const [memberMembershipRole, setMemberMembershipRole] = useState<"member" | "leader">("member");
  const [confirmMemberId, setConfirmMemberId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadVersion = useRef(0);
  const mutationInFlight = useRef(false);

  const selectedTeam = teams.find((team) => team.id === selectedTeamId) ?? null;
  const visibleTeams = useMemo(
    () => teams.filter((team) => showInactiveTeams ? !team.is_active : team.is_active),
    [teams, showInactiveTeams],
  );
  const activeTeamCount = teams.filter((team) => team.is_active).length;
  const archivedTeamCount = teams.length - activeTeamCount;
  const activeStaff = useMemo(
    () => staff.filter((member) =>
      member.account_status === "active" && member.must_change_password === false
    ),
    [staff],
  );
  const awaitingFirstLoginStaff = useMemo(
    () => staff.filter((member) =>
      member.account_status === "active" && member.must_change_password === true
    ),
    [staff],
  );
  const staffById = useMemo(
    () => new Map(staff.map((member) => [member.id, member])),
    [staff],
  );
  const selectedMemberCanLead = canAssignTeamLeader(activeStaff, memberCandidateId);

  const loadWorkspace = useCallback(async () => {
    const requestId = ++loadVersion.current;
    setLoading(true);
    setError("");
    try {
      const requests = [
        canViewTeams ? api.listTeams(branchId) : Promise.resolve(null),
        canReadStaff ? (async () => {
          const all: StaffDirectoryEntry[] = [];
          const pageSize = 50;
          for (let offset = 0; offset < 5000; offset += pageSize) {
            const page = await api.listStaffDirectory(branchId, { limit: pageSize, offset });
            all.push(...page.data);
            if (page.data.length < pageSize) break;
          }
          return { data: all };
        })() : Promise.resolve(null),
        canManageTeams ? api.listTeamPlacementRequests(branchId) : Promise.resolve(null),
      ] as const;
      const settled = await Promise.allSettled(requests);
      if (requestId !== loadVersion.current) return;
      const teamResult = settled[0].status === "fulfilled" ? settled[0].value : null;
      const staffResult = settled[1].status === "fulfilled" ? settled[1].value : null;
      const placementResult = settled[2].status === "fulfilled" ? settled[2].value : null;
      if (settled[0].status === "fulfilled") {
        if (teamResult) {
          setTeams(teamResult.data.teams);
          const currentFilterTeams = teamResult.data.teams.filter((team) =>
            showInactiveTeams ? !team.is_active : team.is_active
          );
          setSelectedTeamId((current) =>
            currentFilterTeams.some((team) => team.id === current)
              ? current
              : currentFilterTeams[0]?.id ?? null
          );
        } else {
          setTeams([]);
          setSelectedTeamId(null);
        }
      }
      if (settled[1].status === "fulfilled") {
        if (staffResult) setStaff(staffResult.data);
        else setStaff([]);
      }
      if (settled[2].status === "fulfilled") {
        if (placementResult) setPlacementRequests(placementResult.data.requests);
        else setPlacementRequests([]);
      }
      const failedReads = settled.filter((item): item is PromiseRejectedResult => item.status === "rejected");
      const sessionFailure = failedReads.find((item) =>
        item.reason instanceof CmiApiError && item.reason.status === 401);
      if (sessionFailure) {
        onSessionExpired();
      } else if (failedReads.length > 0) {
        setError("Some Teams workspace information could not be refreshed. The sections that loaded remain available; verify the affected section before repeating a change.");
      }
    } catch (cause) {
      if (requestId !== loadVersion.current) return;
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
      } else {
        setError(apiMessage(cause));
      }
    } finally {
      if (requestId === loadVersion.current) setLoading(false);
    }
  }, [api, branchId, canManageTeams, canReadStaff, canViewTeams, onSessionExpired, showInactiveTeams]);

  useEffect(() => {
    void loadWorkspace();
    return () => { loadVersion.current += 1; };
  }, [loadWorkspace]);

  const completeMutation = async (successMessage: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (mutationInFlight.current) return false;
    mutationInFlight.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(successMessage);
      setShowTeamForm(false);
      setEditingTeamId(null);
      setShowMemberForm(false);
      setMemberCandidateId("");
      setMemberMembershipRole("member");
      setConfirmMemberId(null);
      await loadWorkspace();
      return true;
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
      } else {
        setError(apiMessage(cause));
      }
      return false;
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  };

  const submitTeam = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageTeams || saving) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const description = String(form.get("description") ?? "").trim() || null;
    if (editingTeamId) {
      await completeMutation("Team details updated.", () =>
        api.updateTeam(branchId, editingTeamId, { name, description })
      );
    } else {
      await completeMutation("Team created.", () =>
        api.createTeam({ branch_id: branchId, name, description })
      );
    }
  };

  const setTeamActive = async (team: TeamRecord) => {
    if (!canManageTeams || saving) return;
    if (team.is_active) {
      // Deactivation is a controlled lifecycle operation. Require an explicit
      // handover review before attempting the server-side guarded transition.
      setPendingDeactivationTeam(team);
      return;
    }
    await completeMutation("Team reactivated.", () =>
      api.updateTeam(branchId, team.id, { is_active: true }),
    );
  };

  const confirmTeamDeactivation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const team = pendingDeactivationTeam;
    if (!canManageTeams || saving || !team?.is_active) return;
    const form = new FormData(event.currentTarget);
    const targetTeamId = String(form.get("target_team_id") ?? "");
    const reason = String(form.get("reason") ?? "").trim();
    const confirmed = form.get("confirm_end_memberships") === "on";
    if (!targetTeamId || reason.length < 10 || !confirmed) {
      setError("Choose a destination team, provide a handover reason and confirm the membership handoff.");
      return;
    }
    const completed = await completeMutation(
      "Team responsibilities transferred and the old team deactivated.",
      () => api.handoverTeam(branchId, team.id, {
        target_team_id: targetTeamId,
        reason,
        confirm_end_memberships: true,
      }),
    );
    if (completed) setPendingDeactivationTeam(null);
  };

  const deleteTeam = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const team = pendingDeleteTeam;
    if (!canManageTeams || saving || !team) return;
    const reason = deleteReason.trim();
    if (reason.length < 10 || reason.length > 500) {
      setError("Provide a deletion reason between 10 and 500 characters.");
      return;
    }
    if (deleteConfirmation !== team.name) {
      setError("Type the exact team name to confirm deletion.");
      return;
    }
    const completed = await completeMutation(
      "Team removed from the active directory. Its historical memberships, assignments and audit records have been retained.",
      () => api.deleteTeam(branchId, team.id, { reason, confirmation: team.name }),
    );
    if (completed) {
      setPendingDeleteTeam(null);
      setDeleteReason("");
      setDeleteConfirmation("");
    }
  };

  const reviewPlacement = async (placement: TeamPlacementReviewRecord, decision: "approve" | "reject") => {
    if (!canManageTeams || saving) return;
    if (decision === "reject") {
      setPendingPlacementRejection(placement.id);
      setError("");
      return;
    }
    const success = placement.proposed_team_name
      ? "New team created and staff placement approved."
      : "Staff member added to the requested team.";
    await completeMutation(success, () =>
      api.reviewTeamPlacementRequest(branchId, placement.id, "approve"),
    );
  };

  const submitPlacementRejection = async (event: FormEvent<HTMLFormElement>, placement: TeamPlacementReviewRecord) => {
    event.preventDefault();
    if (!canManageTeams || saving || pendingPlacementRejection !== placement.id) return;
    const form = new FormData(event.currentTarget);
    const reviewNote = String(form.get("review_note") ?? "").trim();
    if (reviewNote.length < 10 || reviewNote.length > 500) {
      setError("Provide at least 10 characters explaining why the request is declined and what to correct.");
      return;
    }
    const completed = await completeMutation(
      "Placement request declined with feedback for the staff member.",
      () => api.reviewTeamPlacementRequest(branchId, placement.id, "reject", reviewNote),
    );
    if (completed) setPendingPlacementRejection(null);
  };

  const addMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageTeams || !canReadStaff || !selectedTeam || saving) return;
    const form = new FormData(event.currentTarget);
    const staffProfileId = String(form.get("staff_profile_id") ?? "");
    const membershipRole = String(form.get("membership_role") ?? "member") as "member" | "leader";
    if (membershipRole === "leader" && !canAssignTeamLeader(activeStaff, staffProfileId)) {
      setError("Only a staff member with the active Team Leader role can be added as a team leader.");
      return;
    }
    await completeMutation("Staff member added to the team.", async () => {
      const result = await api.addTeamMember(branchId, selectedTeam.id, {
        staff_profile_id: staffProfileId,
        membership_role: membershipRole,
      });
      const directoryEntry = staffById.get(staffProfileId);
      const member = {
        ...result.data,
        staff: directoryEntry ? {
          id: directoryEntry.id,
          full_name: directoryEntry.full_name,
          account_status: directoryEntry.account_status,
        } : null,
      };
      setTeams((current) => current.map((team) => team.id === selectedTeam.id
        ? {
            ...team,
            members: team.members.some((item) => item.id === member.id)
              ? team.members
              : [...team.members, member],
          }
        : team));
      return result;
    });
  };

  const changeMemberRole = async (member: TeamMemberRecord) => {
    if (!canManageTeams || !selectedTeam || saving) return;
    const nextRole = member.membership_role === "leader" ? "member" : "leader";
    await completeMutation(
      nextRole === "leader" ? "Team leader membership assigned." : "Membership changed to team member.",
      () => api.updateTeamMemberRole(branchId, selectedTeam.id, member.id, { membership_role: nextRole }),
    );
  };

  const revokeMember = async (member: TeamMemberRecord) => {
    if (!canManageTeams || !selectedTeam || saving) return;
    await completeMutation("Team membership ended. Its history has been retained.", () =>
      api.revokeTeamMember(branchId, selectedTeam.id, member.id)
    );
  };

  const beginTeamEdit = (team: TeamRecord) => {
    setEditingTeamId(team.id);
    setShowTeamForm(true);
    setError("");
    setNotice("");
  };

  return (
    <div className="cmi-structure-workspace">
      <section className="cmi-panel">
        {canManageTeams && placementRequests.length > 0 && (
          <section className="cmi-structure-placement-queue" aria-labelledby="team-placement-requests-title">
            <div className="cmi-structure-section-heading">
              <div>
                <strong id="team-placement-requests-title">Pending team placement requests</strong>
                <small>Review each request before membership is activated. Approval never changes the staff member's system role.</small>
              </div>
              <span className="cmi-structure-role">{placementRequests.length} pending</span>
            </div>
            <div className="cmi-structure-placement-list">
              {placementRequests.map((placement) => (
                <article className="cmi-structure-placement-request" key={placement.id}>
                  <div className="cmi-structure-person-copy">
                    <strong>{placement.staff_name}</strong>
                    <small>
                      Requests {placement.proposed_team_name ? `a new team: ${placement.proposed_team_name}` : `placement in ${placement.requested_team_name ?? "the selected team"}`}
                      {" · "}{new Intl.DateTimeFormat("en-GH", { dateStyle: "medium" }).format(new Date(placement.requested_at))}
                    </small>
                    <p>{placement.request_reason}</p>
                  </div>
                  {pendingPlacementRejection === placement.id ? (
                    <form className="cmi-structure-assignment-form" onSubmit={(event) => void submitPlacementRejection(event, placement)}>
                      <label>Reason for declining this request
                        <textarea name="review_note" minLength={10} maxLength={500} rows={3} required placeholder="Explain what the staff member should correct before submitting again." />
                      </label>
                      <div className="cmi-form-actions">
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setPendingPlacementRejection(null)} disabled={saving}>Cancel</button>
                        <button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving feedback…" : "Decline request"}</button>
                      </div>
                    </form>
                  ) : (
                    <div className="cmi-structure-person-actions">
                      <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void reviewPlacement(placement, "reject")} disabled={saving}>
                        Decline
                      </button>
                      <button type="button" className="cmi-button cmi-button-primary" onClick={() => void reviewPlacement(placement, "approve")} disabled={saving}>
                        {placement.proposed_team_name ? "Create & approve" : "Approve placement"}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        )}

        <div className="cmi-panel-heading cmi-structure-heading">
          <div>
            <p className="cmi-eyebrow">PEOPLE & MINISTRY STRUCTURE</p>
            <h3>Teams</h3>
            <p>Manage the team membership used for follow-up assignment and event staffing. Changes remain restricted to authorised staff.</p>
          </div>
          <button
            type="button"
            className="cmi-button cmi-button-secondary"
            onClick={() => void loadWorkspace()}
            disabled={loading || saving}
          >
            <RefreshCw size={15} />Refresh
          </button>
        </div>

        {error && <div className="cmi-alert" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="cmi-success-note" role="status">{notice}<button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice">×</button></div>}
        {loading && <div className="cmi-loading" role="status">Loading teams…</div>}

        {canViewTeams && (
          <div className="cmi-structure-grid">
            <div className="cmi-structure-index">
              <div className="cmi-structure-index-heading">
                <div><strong>Teams</strong><small>{showInactiveTeams ? archivedTeamCount : activeTeamCount} {showInactiveTeams ? "inactive" : "active"} team{(showInactiveTeams ? archivedTeamCount : activeTeamCount) === 1 ? "" : "s"}</small></div>
                {canManageTeams && (
                  <button
                    type="button"
                    className="cmi-button cmi-button-primary cmi-button-compact"
                    onClick={() => { setEditingTeamId(null); setShowTeamForm((value) => !value); setError(""); }}
                    disabled={saving}
                  >
                    <Plus size={14} />New
                  </button>
                )}
              </div>
              <div className="cmi-team-list-filters" role="group" aria-label="Filter teams">
                <button type="button" className={!showInactiveTeams ? "active" : ""} aria-pressed={!showInactiveTeams}
                  onClick={() => {
                    setShowInactiveTeams(false);
                    setSelectedTeamId(teams.find((team) => team.is_active)?.id ?? null);
                    setPendingDeleteTeam(null);
                  }}>
                  Active <span>{activeTeamCount}</span>
                </button>
                <button type="button" className={showInactiveTeams ? "active" : ""} aria-pressed={showInactiveTeams}
                  onClick={() => {
                    setShowInactiveTeams(true);
                    setSelectedTeamId(teams.find((team) => !team.is_active)?.id ?? null);
                    setPendingDeleteTeam(null);
                  }}>
                  Inactive <span>{archivedTeamCount}</span>
                </button>
              </div>
              {visibleTeams.map((team) => (
                <button
                  type="button"
                  key={team.id}
                  className={"cmi-structure-index-card" + (selectedTeamId === team.id ? " active" : "")}
                  onClick={() => { setSelectedTeamId(team.id); setShowTeamForm(false); setShowMemberForm(false); setMemberCandidateId(""); setMemberMembershipRole("member"); setConfirmMemberId(null); }}
                >
                  <span className="cmi-structure-index-icon"><Users size={17} /></span>
                  <span className="cmi-structure-index-copy"><strong>{team.name}</strong><small>{team.member_count ?? team.members.length} active member{(team.member_count ?? team.members.length) === 1 ? "" : "s"}</small></span>
                  <span className={"cmi-structure-dot" + (team.is_active ? " active" : "")} aria-label={team.is_active ? "Active" : "Inactive"} />
                  <ChevronRight size={15} />
                </button>
              ))}
              {!visibleTeams.length && !loading && <div className="cmi-structure-index-empty"><Users size={24} /><strong>{showInactiveTeams ? "No inactive teams" : "No active teams"}</strong><span>{canManageTeams ? (showInactiveTeams ? "Inactive teams will appear here for review." : "Create your first team to begin assigning staff.") : "No team is currently available in this workspace."}</span></div>}
            </div>

            <div className="cmi-structure-detail">
              {canManageTeams && showTeamForm && (
                <form className="cmi-structure-form" onSubmit={(event) => void submitTeam(event)}>
                  <div className="cmi-structure-detail-heading">
                    <div><p className="cmi-eyebrow">{editingTeamId ? "EDIT TEAM" : "NEW TEAM"}</p><h4>{editingTeamId ? "Update team details" : "Create a team"}</h4></div>
                    <button type="button" className="cmi-icon-button" onClick={() => { setShowTeamForm(false); setEditingTeamId(null); }} aria-label="Close form"><X size={16} /></button>
                  </div>
                  <label>Team name<input name="name" required minLength={2} maxLength={160} defaultValue={teams.find((team) => team.id === editingTeamId)?.name ?? ""} placeholder="e.g. Welcome & Follow-up" /></label>
                  <label>Description <span>Optional</span><textarea name="description" rows={3} maxLength={1000} defaultValue={teams.find((team) => team.id === editingTeamId)?.description ?? ""} placeholder="Describe the team's ministry focus." /></label>
                  <div className="cmi-form-actions">
                    <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setShowTeamForm(false); setEditingTeamId(null); }} disabled={saving}>Cancel</button>
                    <button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving…" : editingTeamId ? "Save changes" : "Create team"}</button>
                  </div>
                </form>
              )}

              {selectedTeam && !showTeamForm && (
                <>
                  <div className="cmi-structure-detail-heading">
                    <div>
                      <p className="cmi-eyebrow">{selectedTeam.is_active ? "ACTIVE TEAM" : "INACTIVE TEAM"}</p>
                      <h4>{selectedTeam.name}</h4>
                      <p>{selectedTeam.description || "No team description has been added."}</p>
                    </div>
                    <span className={"cmi-structure-status" + (selectedTeam.is_active ? " active" : "")}>{selectedTeam.is_active ? "Active" : "Inactive"}</span>
                  </div>
                  <div className="cmi-structure-metrics cmi-team-summary-metrics" aria-label="Team summary">
                    <div><strong>{selectedTeam.member_count ?? selectedTeam.members.length}</strong><span>Active members</span></div>
                    <div><strong>{canReadTeamMembers ? selectedTeam.members.filter((member) => member.membership_role === "leader").length : "—"}</strong><span>Team leaders</span></div>
                    <div><strong>{selectedTeam.followup_workload?.active ?? 0}</strong><span>Open follow-up</span></div>
                    <div><strong>{selectedTeam.followup_workload?.overdue ?? 0}</strong><span>Overdue</span></div>
                  </div>
                  <div className="cmi-team-readiness" aria-label="Team assignment readiness">
                    <span className={selectedTeam.has_eligible_contact_leader ? "ready" : "needs-setup"}>
                      Contact assignment · {selectedTeam.has_eligible_contact_leader ? "Ready" : "Needs setup"}
                    </span>
                    <span className={selectedTeam.has_eligible_followup_leader ? "ready" : "needs-setup"}>
                      Follow-up assignment · {selectedTeam.has_eligible_followup_leader ? "Ready" : "Needs setup"}
                    </span>
                  </div>
                  {pendingDeactivationTeam?.id === selectedTeam.id && (
                    <form className="cmi-structure-assignment-form cmi-team-handover-form" role="alertdialog" aria-modal="false" aria-labelledby="cmi-team-deactivation-title" onSubmit={(event) => void confirmTeamDeactivation(event)}>
                      <div>
                        <strong id="cmi-team-deactivation-title">Transfer responsibilities before deactivation</strong>
                        <small>All current ministry responsibilities owned by this team will be transferred to the selected active team. Open tasks keep their due dates and history. Existing team memberships will end and be audited.</small>
                      </div>
                      <ul>
                        <li>Transfer active contact assignments to the destination team.</li>
                        <li>Move open and in-progress follow-up tasks, preserving task history and due dates.</li>
                        <li>Move live event staffing responsibilities with their existing roles and end dates.</li>
                        <li>End current team memberships while retaining their history.</li>
                      </ul>
                      <label>Destination team
                        <select name="target_team_id" required defaultValue="">
                          <option value="" disabled>Select another active team</option>
                          {teams.filter((team) => team.is_active && team.id !== selectedTeam.id).map((team) => (
                            <option value={team.id} key={team.id}>{team.name}</option>
                          ))}
                        </select>
                      </label>
                      <label>Handover reason
                        <textarea name="reason" minLength={10} maxLength={500} rows={3} required placeholder="Record why this team is being handed over and deactivated." />
                      </label>
                      <label className="cmi-team-handover-confirm">
                        <input type="checkbox" name="confirm_end_memberships" required />
                        <span>I confirm that all current memberships in this team will end as part of this handover.</span>
                      </label>
                      <div className="cmi-form-actions">
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setPendingDeactivationTeam(null)} disabled={saving}>Keep team active</button>
                        <button type="submit" className="cmi-button cmi-button-primary" disabled={saving || teams.filter((team) => team.is_active && team.id !== selectedTeam.id).length === 0}>{saving ? "Transferring work…" : "Transfer & deactivate"}</button>
                      </div>
                    </form>
                  )}
                  {canManageTeams && pendingDeleteTeam?.id === selectedTeam.id && (
                    <form className="cmi-team-delete-form" role="alert" onSubmit={(event) => void deleteTeam(event)}>
                      <div>
                        <strong>Remove {selectedTeam.name} from Teams?</strong>
                        <p>This hides the team from the active directory. Historical memberships, event records, assignments and audit history are retained. Any active responsibility must be handed over first.</p>
                      </div>
                      <label>Reason for deletion
                        <textarea value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} minLength={10} maxLength={500} rows={2} required placeholder="Record why this team is being removed (10–500 characters)." />
                      </label>
                      <label>Type the team name to confirm
                        <input value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} autoComplete="off" spellCheck={false} required />
                      </label>
                      <div className="cmi-form-actions">
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setPendingDeleteTeam(null); setDeleteReason(""); setDeleteConfirmation(""); }} disabled={saving}>Keep team</button>
                        <button type="submit" className="cmi-button cmi-button-danger" disabled={saving || deleteConfirmation !== selectedTeam.name || deleteReason.trim().length < 10}>
                          <Trash2 size={14} />{saving ? "Removing…" : "Confirm delete"}
                        </button>
                      </div>
                    </form>
                  )}
                  <div className="cmi-structure-action-row">
                    {canManageTeams && (
                      <>
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => beginTeamEdit(selectedTeam)} disabled={saving}><Users size={14} />Edit details</button>
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void setTeamActive(selectedTeam)} disabled={saving}>
                          <Archive size={14} />{selectedTeam.is_active ? "Deactivate" : "Reactivate"}
                        </button>
                      </>
                    )}
                    {canManageTeams && !pendingDeleteTeam && (
                      <details className="cmi-team-actions-menu">
                        <summary aria-label={`More actions for ${selectedTeam.name}`} title="More team actions"><MoreHorizontal size={19} /></summary>
                        <div className="cmi-team-actions-menu-list">
                          <button type="button" className="cmi-team-actions-menu-delete" disabled={saving} onClick={() => { setPendingDeleteTeam(selectedTeam); setDeleteReason(""); setDeleteConfirmation(""); setPendingDeactivationTeam(null); }}>
                            <Trash2 size={15} />Delete team
                          </button>
                        </div>
                      </details>
                    )}
                    {canManageTeams && canReadStaff && selectedTeam.is_active && (
                      <button type="button" className="cmi-button cmi-button-primary" onClick={() => { setShowMemberForm((value) => !value); setMemberCandidateId(""); setMemberMembershipRole("member"); }} disabled={saving}>
                        <UserRoundPlus size={14} />Add member
                      </button>
                    )}
                  </div>

                  {canManageTeams && showMemberForm && canReadStaff && (
                    <form className="cmi-structure-assignment-form" onSubmit={(event) => void addMember(event)}>
                      <div><strong>Add staff to team</strong><small>Choose active staff who have completed their first-login password change and hold an active branch role.</small></div>
                      <label>Staff member<select name="staff_profile_id" required value={memberCandidateId} onChange={(event) => { setMemberCandidateId(event.target.value); setMemberMembershipRole("member"); }}><option value="" disabled>Select a staff member</option>{activeStaff.filter((person) => !selectedTeam.members.some((member) => member.staff_profile_id === person.id)).map((person) => <option key={person.id} value={person.id}>{person.full_name} · {person.roles.map((role) => role.name).join(", ")}</option>)}</select></label>
                      <label>Team membership<select name="membership_role" value={memberMembershipRole} onChange={(event) => setMemberMembershipRole(event.target.value as "member" | "leader")}><option value="member">Member</option><option value="leader" disabled={!selectedMemberCanLead}>Team Leader</option></select></label>
                      {awaitingFirstLoginStaff.length > 0 && (
                        <p className="cmi-scope-note" role="note">
                          {awaitingFirstLoginStaff.length} new staff account{awaitingFirstLoginStaff.length === 1 ? " is" : "s are"} still awaiting first login. The Worker blocks manual team placement until the temporary password is changed. After first login, an authorised manager can add them here, or the staff member can submit a team-placement request for approval.
                        </p>
                      )}
                      {memberCandidateId && !selectedMemberCanLead
                        ? <p className="cmi-scope-note cmi-structure-leader-note">The selected staff member must already hold the active Team Leader system role to receive leader membership.</p>
                        : !activeStaff.some((person) => isLeader(person) && !selectedTeam.members.some((member) => member.staff_profile_id === person.id))
                          ? <p className="cmi-scope-note cmi-structure-leader-note">No eligible Team Leaders are available. Assign the Team Leader role to an active staff account first.</p>
                          : null}
                      <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setShowMemberForm(false); setMemberCandidateId(""); setMemberMembershipRole("member"); }} disabled={saving}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={saving || !activeStaff.some((person) => !selectedTeam.members.some((member) => member.staff_profile_id === person.id))}>{saving ? "Adding…" : "Add to team"}</button></div>
                    </form>
                  )}

                  {!canReadTeamMembers && <p className="cmi-scope-note">Staff membership details are hidden because this account does not have team-scoped or branch-wide directory access.</p>}
                  <div className="cmi-structure-members">
                    <div className="cmi-structure-section-heading"><div><strong>Team membership</strong><small>Membership history is retained when a person leaves.</small></div></div>
                    {canReadTeamMembers && selectedTeam.members.map((member) => {
                      const directoryEntry = staffById.get(member.staff_profile_id);
                      const canPromote = member.membership_role === "leader" || isLeader(directoryEntry);
                      return (
                        <article className="cmi-structure-person" key={member.id}>
                          <span className="cmi-structure-avatar">{displayName(member.staff).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
                          <div className="cmi-structure-person-copy"><strong>{displayName(member.staff)}</strong><small>{member.membership_role === "leader" ? "Team Leader" : "Member"} · Joined {new Intl.DateTimeFormat("en-GH", { dateStyle: "medium" }).format(new Date(member.starts_at))}</small></div>
                          {member.membership_role === "leader" && <span className="cmi-structure-role">Leader</span>}
                          {canManageTeams && canReadStaff && (
                            <div className="cmi-structure-person-actions">
                              {canPromote && <button type="button" className="cmi-text-action" onClick={() => void changeMemberRole(member)} disabled={saving}>{member.membership_role === "leader" ? "Set member" : "Make leader"}</button>}
                              <button type="button" className="cmi-text-action danger" onClick={() => setConfirmMemberId(confirmMemberId === member.id ? null : member.id)} disabled={saving}>Remove</button>
                            </div>
                          )}
                          {canManageTeams && canReadStaff && confirmMemberId === member.id && (
                            <div className="cmi-inline-confirm">
                              <span>End this team membership? Historical assignment records will remain.</span>
                              <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setConfirmMemberId(null)} disabled={saving}>Keep</button>
                              <button type="button" className="cmi-button cmi-button-danger" onClick={() => void revokeMember(member)} disabled={saving}>{saving ? "Removing…" : "Confirm removal"}</button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                    {!canReadTeamMembers && (selectedTeam.member_count ?? 0) > 0 && <div className="cmi-structure-empty"><ShieldCheck size={21} /><span>{selectedTeam.member_count} active team member{selectedTeam.member_count === 1 ? "" : "s"}. Individual staff identities are not available to this role.</span></div>}
                    {!canReadTeamMembers && (selectedTeam.member_count ?? 0) === 0 && <div className="cmi-structure-empty"><Users size={21} /><span>No active members have been assigned to this team.</span></div>}
                    {canReadTeamMembers && !selectedTeam.members.length && <div className="cmi-structure-empty"><Users size={21} /><span>No active members have been assigned to this team.</span></div>}
                  </div>
                </>
              )}
              {!selectedTeam && !showTeamForm && <div className="cmi-structure-detail-empty"><ShieldCheck size={27} /><strong>{canManageTeams ? "Select a team or create one." : "Select an available team."}</strong><span>{canManageTeams ? "Membership and role assignment controls will appear here." : "Only teams assigned to your active team-leader membership are listed."}</span></div>}
            </div>
          </div>
        )}

        {!canViewTeams && (
          <div className="cmi-empty-state"><ShieldCheck size={22} /><strong>Directory access is not authorised.</strong><p>Your current role does not grant access to the team directory.</p></div>
        )}
      </section>
    </div>
  );
}
