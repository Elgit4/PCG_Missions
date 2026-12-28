import {
  ArrowRight, ArrowUpRight, CalendarClock, CheckCircle2, ChevronDown, Clock3,
  ClipboardList, LockKeyhole, Plus, RefreshCw, ShieldCheck, Users,
} from "lucide-react";
import type { ContactAssignmentSummary, ContactRecord, FollowUpTask } from "../lib/cmi-api";

interface OverviewDashboardProps {
  staffName: string;
  branchTimeZone: string;
  contacts: ContactRecord[];
  recentContacts: ContactRecord[];
  recentContactsTotal: number;
  lastCheckedAt: number | null;
  isRefreshing: boolean;
  tasks: FollowUpTask[];
  assignmentProgress: ContactAssignmentSummary[];
  canViewAssignmentProgress: boolean;
  tasksHasMore: boolean;
  canReadContacts: boolean;
  canAssignContact: boolean;
  canCreateContacts: boolean;
  canReadTasks: boolean;
  canCreateTasks: boolean;
  canReadStaffDirectory: boolean;
  canManagePasswordResets: boolean;
  canAccessTeams: boolean;
  onOpenContacts: () => void;
  onOpenContact: (contact: ContactRecord) => void;
  onCreateContact: () => void;
  onOpenFollowUp: () => void;
  onCreateTask: () => void;
}

function contactName(contact: ContactRecord): string {
  return contact.preferred_name?.trim() ||
    [contact.first_name, contact.last_name].filter(Boolean).join(" ") || "Contact";
}

function formatDate(value: string | null, timeZone: string): string {
  if (!value) return "No due date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat("en-GH", {
      day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-GH", {
      day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
    }).format(date);
  }
}

function formatContactCreatedAt(value: string | undefined, timeZone: string): string {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat("en-GH", {
      day: "numeric", month: "short", year: "numeric",
      hour: "numeric", minute: "2-digit", timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-GH", {
      day: "numeric", month: "short", year: "numeric",
      hour: "numeric", minute: "2-digit",
    }).format(date);
  }
}

function isTaskOverdue(task: FollowUpTask, now: number): boolean {
  return (task.status === "open" || task.status === "in_progress") &&
    !!task.due_at && new Date(task.due_at).getTime() < now;
}

function taskPriorityLabel(priority: number): string {
  return ({
    1: "Urgent",
    2: "Normal",
    3: "Low",
    4: "Very low",
    5: "Minimal",
  } as Record<number, string>)[priority] ?? "Unspecified";
}

function formatCheckTime(value: number, timeZone: string): string {
  const date = new Date(value);
  try {
    return new Intl.DateTimeFormat("en-GH", {
      hour: "numeric", minute: "2-digit", timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-GH", {
      hour: "numeric", minute: "2-digit",
    }).format(date);
  }
}

function todayInTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GH", {
      weekday: "long", day: "numeric", month: "long", timeZone,
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat("en-GH", {
      weekday: "long", day: "numeric", month: "long",
    }).format(new Date());
  }
}

export function OverviewDashboard({
  staffName, branchTimeZone, contacts, recentContacts, recentContactsTotal, lastCheckedAt, isRefreshing, tasks, assignmentProgress, canViewAssignmentProgress, tasksHasMore,
  canReadContacts, canAssignContact, canCreateContacts, canReadTasks, canCreateTasks,
  canReadStaffDirectory, canManagePasswordResets, canAccessTeams,
  onOpenContacts, onOpenContact, onCreateContact, onOpenFollowUp, onCreateTask,
}: OverviewDashboardProps) {
  const firstName = staffName.trim().split(/\s+/)[0] || "there";
  const now = Date.now();
  const openTasks = tasks.filter((task) => task.status === "open" || task.status === "in_progress");
  const overdueTasks = openTasks.filter((task) => isTaskOverdue(task, now));
  const completedTasks = tasks.filter((task) => task.status === "completed");
  const contactMap = new Map(contacts.map((contact) => [contact.id, contact]));
  const unassignedContact = canReadContacts && canAssignContact ? recentContacts.find((contact) => !contact.current_assignment) ?? null : null;
  const priorityQueue = [...openTasks].sort((a, b) => {
    const overdueDifference = Number(isTaskOverdue(b, now)) - Number(isTaskOverdue(a, now));
    if (overdueDifference !== 0) return overdueDifference;
    const priorityDifference = a.priority - b.priority;
    if (priorityDifference !== 0) return priorityDifference;
    const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
    const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
    return aDue - bDue;
  }).slice(0, 5);
  const canCreateTaskFromOverview = canCreateTasks && canReadContacts && contacts.length > 0;
  const availableCount = [
    canReadContacts, canReadTasks, canReadStaffDirectory, canManagePasswordResets,
    canAccessTeams,
  ].filter(Boolean).length;

  return (
    <div className="cmi-dashboard">
      <section className="cmi-dashboard-hero" aria-labelledby="cmi-dashboard-title">
        <div className="cmi-dashboard-hero-copy">
          <p className="cmi-dashboard-eyebrow">{todayInTimeZone(branchTimeZone)}</p>
          <h2 id="cmi-dashboard-title">Welcome back, {firstName}</h2>
          <p>Your ministry workspace is ready. Here is what needs your attention today.</p>
          <p className="cmi-dashboard-data-status" role="status" aria-live="polite" aria-atomic="true">
            <RefreshCw size={13} className={isRefreshing ? "is-spinning" : undefined} aria-hidden="true" />
            <span>{isRefreshing
              ? "Refreshing workspace data…"
              : lastCheckedAt !== null
                ? `Last checked ${formatCheckTime(lastCheckedAt, branchTimeZone)}`
                : "Waiting for the first workspace check"}</span>
          </p>
        </div>
        <div className="cmi-dashboard-hero-meta">
          <span className="cmi-dashboard-branch-mark"><ShieldCheck size={19} /></span>
          <span><small>ACTIVE WORKSPACE</small><strong>PCG Missions</strong></span>
        </div>
      </section>

      {unassignedContact && (
        <section className="cmi-dashboard-unassigned" aria-label="Contact waiting for an owner">
          <div>
            <p className="cmi-dashboard-eyebrow">NEEDS AN OWNER</p>
            <strong>{contactName(unassignedContact)}</strong>
            <span>Waiting for someone to take responsibility for follow-up.</span>
          </div>
          <button type="button" onClick={() => onOpenContact(unassignedContact)}>Assign someone</button>
        </section>
      )}

      <section className="cmi-dashboard-metrics" aria-label="Workspace summary">
        {canReadContacts && (
          <article className="cmi-dashboard-metric">
            <span className="cmi-dashboard-metric-icon"><Users size={18} /></span>
            <div><small>CONTACTS IN YOUR SCOPE</small><strong>{recentContactsTotal}</strong><span>Exact total permitted by your current role</span></div>
            <button type="button" aria-label="Open contacts" onClick={onOpenContacts}><ArrowUpRight size={16} /></button>
          </article>
        )}
        {canReadTasks && (
          <>
            <article className="cmi-dashboard-metric">
              <span className="cmi-dashboard-metric-icon"><ClipboardList size={18} /></span>
              <div><small>OPEN FOLLOW-UPS</small><strong>{openTasks.length}</strong><span>{tasksHasMore ? "From the first 50 follow-up tasks" : "Across current follow-up tasks"}</span></div>
              <button type="button" aria-label="Open follow-up tasks" onClick={onOpenFollowUp}><ArrowUpRight size={16} /></button>
            </article>
            <article className={"cmi-dashboard-metric" + (overdueTasks.length ? " is-alert" : "")}>
              <span className="cmi-dashboard-metric-icon"><Clock3 size={18} /></span>
              <div><small>OVERDUE</small><strong>{overdueTasks.length}</strong><span>Open tasks past their due time</span></div>
              <button type="button" aria-label="Review follow-up tasks" onClick={onOpenFollowUp}><ArrowUpRight size={16} /></button>
            </article>
            <article className="cmi-dashboard-metric">
              <span className="cmi-dashboard-metric-icon"><CheckCircle2 size={18} /></span>
              <div><small>COMPLETED</small><strong>{completedTasks.length}</strong><span>Across current follow-up tasks</span></div>
              <button type="button" aria-label="View follow-up history" onClick={onOpenFollowUp}><ArrowUpRight size={16} /></button>
            </article>
          </>
        )}
      </section>

      <div className="cmi-dashboard-columns">
        <section className="cmi-dashboard-queue" aria-labelledby="cmi-dashboard-queue-title">
          <div className="cmi-dashboard-section-heading">
            <div>
              <p className="cmi-dashboard-eyebrow">PRIORITY WORK</p>
              <h3 id="cmi-dashboard-queue-title">Your follow-up queue</h3>
              <p>Start with overdue work, then what is due next.</p>
            </div>
            {canReadTasks && <button type="button" className="cmi-dashboard-link" onClick={onOpenFollowUp}>View all <ArrowRight size={15} /></button>}
          </div>

          {!canReadTasks ? (
            <div className="cmi-dashboard-empty">
              <span className="cmi-dashboard-empty-icon"><LockKeyhole size={19} /></span>
              <strong>Follow-up access is not granted</strong>
              <p>Your current role does not include access to follow-up tasks.</p>
            </div>
          ) : priorityQueue.length === 0 ? (
            <div className="cmi-dashboard-empty">
              <span className="cmi-dashboard-empty-icon is-positive"><CheckCircle2 size={20} /></span>
              <strong>You have no open follow-up tasks in the current list</strong>
              <p>When a follow-up is assigned to your workspace, it will appear here.</p>
              {canCreateTaskFromOverview && <button type="button" className="cmi-dashboard-secondary-action" onClick={onCreateTask}><Plus size={15} /> New follow-up</button>}
            </div>
          ) : (
            <div className="cmi-dashboard-task-list">
              {priorityQueue.map((task) => {
                const overdue = isTaskOverdue(task, now);
                const contact = canReadContacts ? contactMap.get(task.contact_id) : undefined;
                return (
                  <article className="cmi-dashboard-task" key={task.id}>
                    <span className={"cmi-dashboard-task-indicator" + (overdue ? " is-overdue" : "")} />
                    <div className="cmi-dashboard-task-copy">
                      <strong>{contact ? contactName(contact) : canReadContacts ? "Linked contact" : "Contact details are restricted"}</strong>
                      <span>{task.status === "in_progress" ? "In progress" : "Open"} · {taskPriorityLabel(task.priority)} priority</span>
                    </div>
                    <div className="cmi-dashboard-task-due">
                      <span className={overdue ? "is-overdue" : ""}>{overdue ? "Overdue" : "Due"}</span>
                      <strong>{formatDate(task.due_at, branchTimeZone)}</strong>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {canReadTasks && tasksHasMore && <p className="cmi-dashboard-preview-note">This queue shows the first 50 follow-up tasks. Open Follow-up to review the full list.</p>}
        </section>

        <aside className="cmi-dashboard-side">
          <section className="cmi-dashboard-quick-actions" aria-labelledby="cmi-dashboard-actions-title">
            <div className="cmi-dashboard-section-heading compact">
              <div><p className="cmi-dashboard-eyebrow">KEEP THINGS MOVING</p><h3 id="cmi-dashboard-actions-title">Quick actions</h3></div>
            </div>
            <div className="cmi-dashboard-actions-list">
              {canCreateContacts && (
                <button type="button" className="cmi-dashboard-action" onClick={onCreateContact}>
                  <span className="cmi-dashboard-action-icon"><Plus size={18} /></span>
                  <span><strong>Add contact</strong><small>Record a new visitor or contact</small></span>
                  <ArrowRight size={16} />
                </button>
              )}
              {canCreateTaskFromOverview && (
                <button type="button" className="cmi-dashboard-action" onClick={onCreateTask}>
                  <span className="cmi-dashboard-action-icon"><CalendarClock size={18} /></span>
                  <span><strong>New follow-up</strong><small>Schedule the next action</small></span>
                  <ArrowRight size={16} />
                </button>
              )}
              {canReadContacts && !canCreateContacts && (
                <button type="button" className="cmi-dashboard-action" onClick={onOpenContacts}>
                  <span className="cmi-dashboard-action-icon"><Users size={18} /></span>
                  <span><strong>Open contacts</strong><small>Review accessible contact records</small></span>
                  <ArrowRight size={16} />
                </button>
              )}
              {canReadTasks && !canCreateTaskFromOverview && (
                <button type="button" className="cmi-dashboard-action" onClick={onOpenFollowUp}>
                  <span className="cmi-dashboard-action-icon"><ClipboardList size={18} /></span>
                  <span><strong>Open follow-up</strong><small>Review your task list</small></span>
                  <ArrowRight size={16} />
                </button>
              )}
              {!canCreateContacts && !canReadContacts && !canReadTasks && <p className="cmi-dashboard-no-actions">No operational actions are currently available to your role.</p>}
            </div>
            {canCreateTasks && !canCreateTaskFromOverview && <p className="cmi-dashboard-action-hint">To create a follow-up, you need an accessible contact record first.</p>}
          </section>

          {canReadContacts && (
            <section className="cmi-dashboard-contact-activity" aria-labelledby="cmi-dashboard-contact-activity-title">
              <div className="cmi-dashboard-section-heading">
                <div>
                  <p className="cmi-dashboard-eyebrow">VISITOR ACTIVITY</p>
                  <h3 id="cmi-dashboard-contact-activity-title">Recent contacts</h3>
                  <p>Latest captures in your permitted scope.</p>
                </div>
                <button type="button" className="cmi-dashboard-link" onClick={onOpenContacts}>
                  All contacts <ArrowRight size={15} />
                </button>
              </div>
              {recentContacts.length > 0 ? (
                <>
                  <div className="cmi-dashboard-contact-activity-list">
                    {recentContacts.slice(0, 4).map((contact) => (
                      <article className="cmi-dashboard-contact-activity-item" key={contact.id}>
                        <span className="cmi-dashboard-contact-activity-icon"><Users size={15} /></span>
                        <div className="cmi-dashboard-contact-activity-copy">
                          <strong>{contactName(contact)}</strong>
                          <div className="cmi-dashboard-contact-activity-assignments">
                            <small>Contact owner · {contact.current_assignment?.label ?? "Unassigned"}</small>
                            <small>Follow-up · {canReadTasks ? contact.current_followup_assignment?.label ?? "Not assigned" : "Not available to your role"}</small>
                          </div>
                        </div>
                        <time dateTime={contact.created_at ?? undefined}>
                          {formatContactCreatedAt(contact.created_at, branchTimeZone)}
                        </time>
                      </article>
                    ))}
                  </div>
                  <p className="cmi-dashboard-contact-activity-note">
                    Showing the four newest records available to your role.
                  </p>
                </>
              ) : (
                <div className="cmi-dashboard-empty">
                  <strong>No contacts are visible yet</strong>
                  <p>New captures in your access scope will appear here.</p>
                  {canCreateContacts && (
                    <button type="button" className="cmi-dashboard-secondary-action" onClick={onCreateContact}>
                      <Plus size={15} /> Add contact
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          <details className="cmi-dashboard-access">
            <summary>
              <span className="cmi-dashboard-access-icon"><ShieldCheck size={17} /></span>
              <span><strong>Workspace access</strong><small>{availableCount} areas currently available</small></span>
              <ChevronDown size={17} />
            </summary>
            <div className="cmi-dashboard-access-content">
              <div><span>Contacts</span><strong>{canReadContacts ? "Available" : "Not granted"}</strong></div>
              <div><span>Follow-up tasks</span><strong>{canReadTasks ? "Available" : "Not granted"}</strong></div>
              <div><span>Staff directory</span><strong>{canReadStaffDirectory ? "Available" : "Not granted"}</strong></div>
              <div><span>Password-reset requests</span><strong>{canManagePasswordResets ? "Available" : "Not granted"}</strong></div>
              <div><span>Teams</span><strong>{canAccessTeams ? "Available" : "Not granted"}</strong></div>
              <p><LockKeyhole size={13} /> Data access is enforced by your active role grants and branch assignment.</p>
            </div>
          </details>
        </aside>
      </div>

      {canViewAssignmentProgress && (
        <section className="cmi-dashboard-assignment-progress" aria-labelledby="cmi-assignment-progress-title">
          <div className="cmi-dashboard-section-heading">
            <div>
              <p className="cmi-dashboard-eyebrow">TEAM ACCOUNTABILITY</p>
              <h3 id="cmi-assignment-progress-title">Contact assignments & follow-up progress</h3>
              <p>Contact ownership and follow-up workload are attributed separately to the responsible staff member or team.</p>
            </div>
            <button type="button" className="cmi-dashboard-link" onClick={onOpenContacts}>Manage contacts <ArrowRight size={15} /></button>
          </div>
          {assignmentProgress.length ? (
            <div className="cmi-dashboard-assignment-grid">
              {assignmentProgress.map((item) => (
                <article className="cmi-dashboard-assignment-card" key={item.assignee_type + ":" + item.assignee_label}>
                  <div className="cmi-dashboard-assignment-heading">
                    <strong>{item.assignee_label}</strong>
                    <span>{item.contact_count} {item.contact_count === 1 ? "owned contact" : "owned contacts"}</span>
                  </div>
                  <div className="cmi-dashboard-assignment-stats">
                    <span><strong>{item.open_followup_count}</strong><small>Open</small></span>
                    <span><strong>{item.completed_followup_count}</strong><small>Completed</small></span>
                    <span className={item.overdue_followup_count ? "is-alert" : ""}><strong>{item.overdue_followup_count}</strong><small>Overdue</small></span>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="cmi-dashboard-empty">
              <strong>No contact ownership or follow-up tasks to report yet</strong>
              <p>New contacts and their assigned follow-up progress will appear here.</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
