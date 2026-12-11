# PCG Missions Follow-up Operating Model

**Status:** implementation baseline for the follow-up workflow realignment  
**Scope:** visitor/contact follow-up only; this does not reopen retired standalone Ministry Reports, Calendar, Announcements or public visitor registration.

## 1. Operating objective

Every active visitor contact that requires ministry follow-up must have a clear accountable owner, a current next action, an actionable due time when a next action is promised, and a traceable history. The system must make unfinished work visible without overstating counts or exposing records outside the user's current scope.

The contact is the ministry record. Follow-up tasks are actionable commitments against that contact. Contact-linked follow-up reports are immutable records of what happened. A report's promised next action must become a task, not remain a date and sentence that the reminder engine cannot execute.

## 2. Canonical lifecycle

1. **Captured** — Welcome Team or another permitted capture role records the visitor. Capture creates provenance and may create a non-authoritative capture assignment for visibility; it does not grant the creator follow-up ownership.
2. **Awaiting assignment** — a permitted Coordinator, Team Leader or other assignment authority reviews the contact and assigns responsibility to one eligible staff member or one active team. A contact is not considered actively owned merely because its creator captured it.
3. **Assigned / ready** — the current owner has a clear first action and a due time. Tasks must be owned by exactly one staff member or one team.
4. **In progress** — the current assignee begins work. Only the current responsible staff member or an eligible member of the assigned team can change the task's operational status.
5. **Outcome recorded** — the assignee submits an immutable report describing the interaction method, outcome and ordinary operational progress. No prayer requests, pastoral-care narratives, credentials or other sensitive content belong in a general follow-up report or task note.
6. **Next action scheduled** — when a report promises another action, the Worker creates a linked, open follow-up task in the same D1 batch as the report and its durable notifications. It inherits the exact current contact owner (direct staff or team), uses the stated action as its task note and the stated instant as its due time.
7. **Completed / closed** — a task is completed only when its action has been carried out. A contact is not automatically closed merely because one task was completed; it may have several future actions. Reopening a completed task is explicit and audited. Cancellation is terminal and must not be used as a substitute for completion.

## 3. Required business rules

- Exactly one active owner per task: direct assignee XOR team.
- The contact's current explicit assignment is authoritative. On handoff, active tasks move with the contact; former owners lose access and reminder eligibility.
- Capture auto-assignment never authorizes reports or follow-up task ownership.
- A direct assignee may submit reports only while currently assigned. A Team Leader may submit only while an active leader of the currently assigned team and within current branch/team scope.
- A report next action and due instant are a pair: both are present or both absent. `no_answer` and `follow_up_required` outcomes require a concrete next action and due instant.
- A promised next action creates exactly one task. The report, task, task-created event and durable notifications commit atomically. Idempotent retries return the original report/task and never create duplicates.
- Team-generated next-action tasks notify eligible active Team Leaders who have both follow-up read and update capability. Direct next-action tasks stay with the current direct assignee; no reassignment is implied.
- Reminder generation is idempotent per task, due instant and eligible recipient. It rechecks active assignment, role, branch, team membership and update permission at write time.
- The production Worker is configured for a 15-minute reminder Cron. The last separately documented live Cron registration check is dated 4 December 2026; re-verify the deployed production binding and observe scheduled execution before relying on current runtime cadence. A due alert is scheduled for the next Cron pass, not guaranteed at the exact due second; the in-app inbox remains durable.
- Overdue is a derived condition, not a stored task status: an open or in-progress task is overdue only when its due instant is earlier than the current time in the branch's configured timezone.
- Completed and cancelled tasks never receive due reminders. Rescheduling or handoff changes reminder identity and eligibility.
- Notifications are generic and recipient-scoped. In-app inbox is the durable record; device push is best-effort and only to opted-in devices. No SMS/email automation is enabled by this workflow.
- Prayer Intercessors do not receive ordinary contact, task or report access. Restricted prayer/care information never enters this workflow.

## 4. Standard operational output

The Follow-up workspace should present, in this order:

1. **Needs attention** — overdue open/in-progress tasks.
2. **Due today** — tasks due during the active branch's local calendar day and not already overdue.
3. **Upcoming** — scheduled open/in-progress tasks ordered by due instant.
4. **Unscheduled** — open/in-progress tasks with no due instant; these are visible work, not silently omitted.
5. **In progress** — work already started.
6. **Completed** — completed history.
7. **Cancelled** — cancelled history, separate from successful completion.

Each task row should identify the contact (only when permitted), action/note, responsible staff/team, priority, due time in branch timezone, current state and completion time where relevant. Task counts must state whether they cover the currently loaded page or the full server-side result set. Never label a partial page count as a branch-wide total.

## 5. Role and scope boundaries

- **Admin/Pastor:** branch-scoped oversight of assignment, workload and progress; not a blanket bypass of record-level access or sensitive prayer/care controls.
- **Coordinator:** assignment and operational oversight only within granted branch scope.
- **Team Leader:** team-scoped assignment/oversight and report submission only for contacts currently assigned to the leader's active team.
- **Field Worker:** can capture contacts within authorized branch scope; can act on follow-up only after explicitly assigned.
- **Follow-up Volunteer:** can act on explicitly assigned work within their grants; cannot claim unassigned contacts.
- **Prayer Intercessor:** prayer-only scope; no general visitor follow-up access.

The Worker and D1 guards are authoritative. Frontend filtering is usability, not security.

## 6. Operational measures

Use clearly defined denominators and time windows:
- New contacts captured in period.
- Contacts awaiting explicit assignment.
- Active contacts with at least one open task.
- Open tasks, in-progress tasks, overdue tasks, due today and unscheduled tasks.
- First-attempt timeliness: contacts with a first recorded report within the configured service target divided by contacts assigned in the same cohort.
- Follow-up completion: tasks completed within the period divided by tasks due in the period.
- Reassignment/handoff count and age of currently overdue work.

Do not infer successful contact from task completion. A completed task means the action was performed; the report outcome records whether the visitor was reached and what happened. Do not present performance rankings until cohort, denominator, scope and date-window semantics are implemented and reviewed.

## 7. Release acceptance

The realigned workflow is not releasable until tests prove:
- direct assignee and eligible Team Leader positive paths;
- creator-without-assignment, stale former owner, wrong-team member, cross-branch user and Prayer Intercessor negative paths;
- paired next-action validation and mandatory scheduling for no-answer/follow-up-required outcomes;
- one report creates exactly one linked task and one task lifecycle event;
- idempotent report retries return the same task without duplicate task/report/notification writes;
- report/task creation is atomic when the assignment changes during the write;
- team and direct assignment notifications reach only eligible current recipients;
- reminders stop after completion, cancellation, reassignment or loss of permission;
- due/overdue boundaries use branch timezone and are stable at day transitions;
- the UI clearly distinguishes report history from actionable tasks and accurately labels partial counts;
- all six roles pass authenticated browser acceptance and the isolated D1 restore rehearsal.

## 8. Implementation sequence

1. Couple report next actions to durable follow-up tasks (this first implementation slice).
2. Standardize the Follow-up workspace into actionable queues and explicit partial/full count semantics.
3. Align handoff, task completion/reopening, reminder delivery and notification navigation against one lifecycle contract.
4. Add cohort-correct operational metrics and acceptance coverage.
5. Ship only through the guarded Cloudflare release process after full authenticated acceptance and restore verification.
