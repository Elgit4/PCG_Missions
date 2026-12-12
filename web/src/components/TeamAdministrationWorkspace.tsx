import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  ChevronRight,
  Plus,
  RefreshCw,
  ShieldCheck,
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
    if (error.code === "TEAM_HAS_ACTIVE_MEMBERS") return "This team still has active members. Reassign or end their memberships before deactivating the team.";\n    if (error.code === "ACTIVE_ASSIGNMENTS_EXIST") return "This team still has active assignments. Reassign or revoke those assignments before deactivating it.";\n    if (error.code === "TEAM_MEMBER_ALREADY_ACTIVE") return "This staff member already belongs to this team.";
    if (error.code === "DUPLICATE_RECORD") return "A team or membership with these details already exists. Review the existing records and try again.";
  }
  return formatApplicationError(error, "We could not save the team change. Please try again.");
} 
function isLeader(staff: StaffDirectoryEntry | undefined): boolean {
  return !!staff?.roles.some((role) => role.code === "team_leader");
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
  const canReadStaff = hasCapability(session, "staff.directory.read", branchId);\n  // Team-scoped readers may see identities inside their own team without receiving\n  // the branch-wide staff directory. Membership mutations remain admin-only.\n  const canReadTeamMembers = canReadStaff || hasCapability(session, "team.read", branchId);

  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [staff, setStaff] = useState<StaffDirectoryEntry[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [showMemberForm, setShowMemberForm] = useState(false);
  const [confirmMemberId, setConfirmMemberId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadVersion = useRef(0);
  const mutationInFlight = useRef(false);

  const selectedTeam = teams.find((team) => team.id === selectedTeamId) ?? null;
  const activeStaff = useMemo(
    () => staff.filter((member) => member.account_status === "active"),
    [staff],
  );
  const staffById = useMemo(
    () => new Map(staff.map((member) => [member.id, member])),
    [staff],
  );

  const loadWorkspace = useCallback(async () => {
    const requestId = ++loadVersion.current;
    setLoading(true);
    setError("");
    try {
      const [teamResult, staffResult] = await Promise.all([
        canViewTeams ? api.listTeams(branchId) : Promise.resolve(null),
        canReadStaff ? (async () => {\n          const all: StaffDirectoryEntry[] = [];\n          const pageSize = 50;\n          for (let offset = 0; offset < 5000; offset += pageSize) {\n            const page = await api.listStaffDirectory(branchId, { limit: pageSize, offset });\n            all.push(...page.data);\n            if (page.data.length < pageSize) break;\n          }\n          return { data: all };\n        })() : Promise.resolve(null),
      ]);
      if (requestId !== loadVersion.current) return;
      if (teamResult) {
        setTeams(teamResult.data.teams);
        setSelectedTeamId((current) =>
          teamResult.data.teams.some((team) => team.id === current)
            ? current
            : teamResult.data.teams[0]?.id ?? null
        );
      } else {
        setTeams([]);
        setSelectedTeamId(null);
      }
      if (staffResult) setStaff(staffResult.data);
      else setStaff([]);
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
  }, [api, branchId, canReadStaff, canViewTeams, onSessionExpired]);

  useEffect(() => {
    void loadWorkspace();
    return () => { loadVersion.current += 1; };
  }, [loadWorkspace]);

  const completeMutation = async (successMessage: string, action: () => Promise<unknown>) => {
    if (mutationInFlight.current) return;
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
      setConfirmMemberId(null);
      await loadWorkspace();
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
      } else {
        setError(apiMessage(cause));
      }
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
    const nextActive = !team.is_active;
    await completeMutation(
      nextActive ? "Team reactivated." : "Team deactivated.",
      () => api.updateTeam(branchId, team.id, { is_active: nextActive }),
    );
  };

  const addMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageTeams || !canReadStaff || !selectedTeam || saving) return;
    const form = new FormData(event.currentTarget);
    const staffProfileId = String(form.get("staff_profile_id") ?? "");
    const membershipRole = String(form.get("membership_role") ?? "member") as "member" | "leader";
    await completeMutation("Staff member added to the team.", () =>
      api.addTeamMember(branchId, selectedTeam.id, {
        staff_profile_id: staffProfileId,
        membership_role: membershipRole,
      })
    );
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
                <div><strong>Teams</strong><small>{teams.length} team{teams.length === 1 ? "" : "s"}</small></div>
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
              {teams.map((team) => (
                <button
                  type="button"
                  key={team.id}
                  className={"cmi-structure-index-card" + (selectedTeamId === team.id ? " active" : "")}
                  onClick={() => { setSelectedTeamId(team.id); setShowTeamForm(false); setShowMemberForm(false); setConfirmMemberId(null); }}
                >
                  <span className="cmi-structure-index-icon"><Users size={17} /></span>
                  <span className="cmi-structure-index-copy"><strong>{team.name}</strong><small>{team.members.length} active member{team.members.length === 1 ? "" : "s"}</small></span>
                  <span className={"cmi-structure-dot" + (team.is_active ? " active" : "")} aria-label={team.is_active ? "Active" : "Inactive"} />
                  <ChevronRight size={15} />
                </button>
              ))}
              {!teams.length && !loading && <div className="cmi-structure-index-empty"><Users size={24} /><strong>No teams available</strong><span>{canManageTeams ? "Create your first team to begin assigning staff." : "No team is currently assigned to this workspace."}</span></div>}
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
                  <div className="cmi-structure-metrics">
                    <div><strong>{selectedTeam.member_count ?? selectedTeam.members.length}</strong><span>Active members</span></div>
                    <div><strong>{canReadTeamMembers ? selectedTeam.members.filter((member) => member.membership_role === "leader").length : "—"}</strong><span>{canReadTeamMembers ? "Team leaders" : "Member identities restricted"}</span></div>
                  </div>
                  <div className="cmi-structure-metrics" aria-label="Team operational readiness">\n                    <div><strong>{selectedTeam.has_eligible_contact_leader ? "Ready" : "Needs setup"}</strong><span>Contact assignment</span></div>\n                    <div><strong>{selectedTeam.has_eligible_followup_leader ? "Ready" : "Needs setup"}</strong><span>Follow-up assignment</span></div>\n                  </div>\n                  <div className="cmi-structure-action-row">
                    {canManageTeams && (
                      <>
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => beginTeamEdit(selectedTeam)} disabled={saving}><Users size={14} />Edit details</button>
                        <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void setTeamActive(selectedTeam)} disabled={saving}>
                          <Archive size={14} />{selectedTeam.is_active ? "Deactivate" : "Reactivate"}
                        </button>
                      </>
                    )}
                    {canManageTeams && canReadStaff && selectedTeam.is_active && (
                      <button type="button" className="cmi-button cmi-button-primary" onClick={() => setShowMemberForm((value) => !value)} disabled={saving}>
                        <UserRoundPlus size={14} />Add member
                      </button>
                    )}
                  </div>

                  {canManageTeams && showMemberForm && canReadStaff && (
                    <form className="cmi-structure-assignment-form" onSubmit={(event) => void addMember(event)}>
                      <div><strong>Add staff to team</strong><small>Only active staff with the required ministry assignment are eligible.</small></div>
                      <label>Staff member<select name="staff_profile_id" required defaultValue=""><option value="" disabled>Select a staff member</option>{activeStaff.filter((person) => !selectedTeam.members.some((member) => member.staff_profile_id === person.id)).map((person) => <option key={person.id} value={person.id}>{person.full_name} · {person.roles.map((role) => role.name).join(", ")}</option>)}</select></label>
                      <label>Team membership<select name="membership_role" defaultValue="member"><option value="member">Member</option><option value="leader" disabled={!activeStaff.some((person) => isLeader(person) && !selectedTeam.members.some((member) => member.staff_profile_id === person.id))}>Team Leader</option></select></label>
                      {!activeStaff.some((person) => isLeader(person) && !selectedTeam.members.some((member) => member.staff_profile_id === person.id)) && <p className="cmi-scope-note cmi-structure-leader-note">No eligible Team Leaders are available. Assign the Team Leader role to an active staff account first.</p>}
                      <div className="cmi-form-actions"><button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowMemberForm(false)} disabled={saving}>Cancel</button><button type="submit" className="cmi-button cmi-button-primary" disabled={saving || !activeStaff.some((person) => !selectedTeam.members.some((member) => member.staff_profile_id === person.id))}>{saving ? "Adding…" : "Add to team"}</button></div>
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
