import type { FollowUpTask, TeamRecord } from "../lib/cmi-api";

interface TeamLeaderOperationsProps {
  teams: TeamRecord[];
  tasks: FollowUpTask[];
  tasksHasMore: boolean;
  canReadTasks: boolean;
  timeZone: string;
  onOpenFollowUp: () => void;
}

function isActiveMember(member: TeamRecord["members"][number]): boolean {
  const now = Date.now();
  const starts = Date.parse(member.starts_at);
  const ends = member.ends_at ? Date.parse(member.ends_at) : Number.POSITIVE_INFINITY;
  return member.staff?.account_status === "active" &&
    Number.isFinite(starts) && starts <= now &&
    (!member.ends_at || (Number.isFinite(ends) && ends > now));
}

function isOpen(task: FollowUpTask): boolean {
  return task.status === "open" || task.status === "in_progress";
}

function isOverdue(task: FollowUpTask): boolean {
  return isOpen(task) && !!task.due_at && Date.parse(task.due_at) < Date.now();
}

function taskContactName(task: FollowUpTask): string {
  return task.preferred_name?.trim() ||
    [task.first_name, task.last_name].filter(Boolean).join(" ") ||
    "Visitor";
}

export function TeamLeaderOperations({
  teams,
  tasks,
  tasksHasMore,
  canReadTasks,
  timeZone,
  onOpenFollowUp,
}: TeamLeaderOperationsProps) {
  const ledTeams = teams.filter((team) =>
    team.is_active && team.members.some((member) =>
      member.membership_role === "leader" && isActiveMember(member)
    )
  );
  const teamIds = new Set(ledTeams.map((team) => team.id));
  const teamTasks = tasks.filter((task) => !!task.team_id && teamIds.has(task.team_id));
  const openTasks = teamTasks.filter(isOpen);
  const overdueTasks = openTasks.filter(isOverdue);
  const activeMembers = ledTeams.reduce((count, team) =>
    count + team.members.filter(isActiveMember).length, 0
  );

  return (
    <section className="cmi-panel" aria-labelledby="cmi-team-leader-operations-title" style={{ marginBottom: 20 }}>
      <div className="cmi-panel-heading">
        <div>
          <p className="cmi-eyebrow">TEAM LEADERSHIP</p>
          <h3 id="cmi-team-leader-operations-title">Your team operations</h3>
          <p>Team-scoped visibility into your active roster and team-assigned follow-up work.</p>
        </div>
        {canReadTasks && <button type="button" className="cmi-button cmi-button-secondary" onClick={onOpenFollowUp}>Open follow-up</button>}
      </div>

      {ledTeams.length === 0 ? (
        <p className="cmi-empty-row">You are not currently an active leader of a team in this branch. Ask a Coordinator or Admin/Pastor to review your team placement.</p>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(132px, 1fr))", gap: 10, marginBottom: 18 }}>
            {[
              { label: "Teams led", value: ledTeams.length },
              { label: "Active members", value: activeMembers },
              { label: "Open team tasks", value: canReadTasks ? openTasks.length : "—" },
              { label: "Overdue", value: canReadTasks ? overdueTasks.length : "—" },
            ].map((item) => (
              <div key={item.label} style={{ border: "1px solid var(--cmi-border, #dedede)", borderRadius: 12, padding: "12px 14px", minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 12, opacity: 0.72 }}>{item.label}</span>
                <strong style={{ display: "block", fontSize: 24, lineHeight: 1.25, marginTop: 5, fontVariantNumeric: "tabular-nums" }}>{item.value}</strong>
              </div>
            ))}
          </div>

          <div style={{ display: "grid", gap: 12 }}>
            {ledTeams.map((team) => {
              const members = team.members.filter(isActiveMember);
              const assignedTasks = teamTasks.filter((task) => task.team_id === team.id);
              const pending = assignedTasks.filter(isOpen);
              const overdue = pending.filter(isOverdue);
              const visibleTasks = [...pending].sort((a, b) => {
                const overdueOrder = Number(isOverdue(b)) - Number(isOverdue(a));
                if (overdueOrder) return overdueOrder;
                const aDue = a.due_at ? Date.parse(a.due_at) : Number.POSITIVE_INFINITY;
                const bDue = b.due_at ? Date.parse(b.due_at) : Number.POSITIVE_INFINITY;
                return aDue - bDue;
              }).slice(0, 3);
              return (
                <article key={team.id} style={{ border: "1px solid var(--cmi-border, #dedede)", borderRadius: 12, padding: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                    <div>
                      <strong style={{ fontSize: 15 }}>{team.name}</strong>
                      {team.description && <p style={{ margin: "4px 0 0", opacity: 0.75 }}>{team.description}</p>}
                    </div>
                    <span style={{ fontSize: 12, opacity: 0.72 }}>{members.length} active {members.length === 1 ? "member" : "members"}</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                    {members.map((member) => (
                      <span key={member.id} style={{ border: "1px solid var(--cmi-border, #dedede)", borderRadius: 999, padding: "5px 10px", fontSize: 12 }}>
                        {member.staff?.full_name ?? "Staff member"}{member.membership_role === "leader" ? " · Leader" : ""}
                      </span>
                    ))}
                    {members.length === 0 && <span style={{ fontSize: 13, opacity: 0.7 }}>No active members</span>}
                  </div>
                  {canReadTasks && (
                    <>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 13, fontSize: 12 }}>
                        <span><strong>{pending.length}</strong> open</span>
                        <span><strong>{overdue.length}</strong> overdue</span>
                        <span><strong>{assignedTasks.filter((task) => task.status === "completed").length}</strong> completed in loaded tasks</span>
                      </div>
                      <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                        {visibleTasks.map((task) => {
                          const due = task.due_at ? new Date(task.due_at) : null;
                          const dueLabel = !due ? "No due date" : Number.isNaN(due.getTime()) ? "Date unavailable" :
                            new Intl.DateTimeFormat("en-GH", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone }).format(due);
                          return (
                            <div key={task.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", borderTop: "1px solid var(--cmi-border, #dedede)", paddingTop: 9 }}>
                              <div style={{ minWidth: 0 }}>
                                <strong style={{ fontSize: 13 }}>{taskContactName(task)}</strong>
                                <span style={{ display: "block", fontSize: 12, opacity: 0.72 }}>{task.status === "in_progress" ? "In progress" : "Open"} · {dueLabel}</span>
                              </div>
                              {isOverdue(task) && <span style={{ fontSize: 11, fontWeight: 650, color: "var(--cmi-danger, #b42318)" }}>Overdue</span>}
                            </div>
                          );
                        })}
                        {visibleTasks.length === 0 && <span style={{ fontSize: 12, opacity: 0.7 }}>No open team-assigned tasks in the records currently loaded.</span>}
                      </div>
                    </>
                  )}
                </article>
              );
            })}
          </div>
          {canReadTasks && tasksHasMore && <p className="cmi-scope-note" style={{ marginTop: 12 }}>Task figures reflect the tasks currently loaded in this workspace. More records are available in Follow-up; totals here are not presented as full-period performance figures.</p>}
          {!canReadTasks && <p className="cmi-scope-note" style={{ marginTop: 12 }}>Your team roster is available. Follow-up task details require the corresponding team-scoped follow-up access grant.</p>}
        </>
      )}
    </section>
  );
}
