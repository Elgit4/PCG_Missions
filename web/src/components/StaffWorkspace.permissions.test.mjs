import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("./OverviewDashboard.tsx", import.meta.url), "utf8");
const worker = readFileSync(new URL("../../../cloudflare/src/index.ts", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../../../cloudflare/migrations/0058_restrict_manual_followup_task_creation.sql", import.meta.url),
  "utf8",
);

describe("follow-up task creation permissions", () => {
  it("shows manual task creation only for branch/team supervisory grants", () => {
    expect(workspace).toContain('grant.code === "followup.task.create"');
    expect(workspace).toContain('["admin_pastor", "coordinator", "team_leader"].includes(role.code)');
    expect(workspace).toContain("const canCreateTasks = canManageTaskQueue && !!taskCreateGrant");
    expect(workspace).toContain(
      'taskCreateGrant.scope_mode === "branch" || taskCreateGrant.scope_mode === "team"',
    );
    expect(workspace).not.toContain('taskCreateGrant.scope_mode === "assigned"');
    expect(workspace).toContain("taskCreateGrant.scope_mode === followUpAssignGrant.scope_mode");
    expect(workspace).toContain("canAssignFollowUp && canReadContacts");
    expect(workspace).toContain("taskCreateGrant.scope_mode === \"team\" && eligibleFollowupTeams.length > 0");
    expect(workspace).toContain("const canCreateTaskFromWorkspace = !!taskCreateGrant && !!followUpAssignGrant &&");
    expect(workspace).toContain("{canCreateTaskFromWorkspace && <button");
    expect(workspace).toContain("{showTaskForm && canCreateTasks && canCreateTaskFromWorkspace && <form");
    expect(workspace).toContain("canCreateFollowUp={canCreateTaskFromWorkspace}");
  });

  it("keeps Overview and contact-record task entry points behind the same permission", () => {
    expect(overview).toContain("canCreateTasks && canReadContacts && contacts.length > 0");
    expect(workspace).toContain("canCreateTasks={canCreateTaskFromWorkspace}");
    expect(workspace).toContain("!canCreateTaskFromWorkspace || !canReadContacts");
    expect(workspace).toContain("showTaskForm && canCreateTasks && canCreateTaskFromWorkspace");
    expect(overview).toContain("{canCreateTaskFromOverview && <button");
    expect(workspace).toContain("canCreateFollowUp={canCreateTaskFromWorkspace}");
  });

  it("requires matching supervisory create and assignment scope in the Worker", () => {
    const start = worker.indexOf("async function createFollowupTask(");
    const next = worker.indexOf("\nasync function ", start + 1);
    const handler = worker.slice(start, next);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(handler).toContain('grant.code === "followup.task.create"');
    expect(handler).toContain('assignScope !== "assigned" && createScope === assignScope');
    expect(handler).toContain('actorCapabilityPredicate("followup.task.create")');
    expect(handler).toContain('actorCapabilityPredicate("followup.assign")');
    expect(handler).toContain("FOLLOWUP_CREATE_NOT_AUTHORIZED");
    expect(handler).not.toContain("canSelfAssign");
  });

  it("keeps a report-generated next-action task separate from manual task creation", () => {
    const start = worker.indexOf("async function createContactFollowUpReport(");
    const next = worker.indexOf("\nasync function ", start + 1);
    const handler = worker.slice(start, next);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(handler).toContain('"contacts.interaction.create"');
    expect(handler).toContain("isCurrentContactAssignee");
    expect(handler).toContain("INSERT INTO followup_task");
    expect(handler).toContain("source_report_id");
  });

  it("removes task-create grants from execution-only roles and preserves supervisor scopes", () => {
    expect(migration).toContain("('field_worker','follow_up_volunteer','prayer_intercessor')");
    expect(migration).toContain("('followup.task.create','followup.create')");
    expect(migration).toContain("r.code = 'admin_pastor'");
    expect(migration).toContain("r.code = 'coordinator'");
    expect(migration).toContain("r.code = 'team_leader'");
    expect(migration).toContain("rc.scope_mode = 'branch'");
    expect(migration).toContain("rc.scope_mode = 'team'");
  });
});


it("keeps assigned staff out of contact reassignment and task reassignment controls", () => {
  expect(workspace).toContain("canAssignContacts = canManageTaskQueue && hasCapability(session, \"contacts.assign\", branchId)");
  expect(workspace).toContain("canAssignFollowUp = canManageTaskQueue && hasCapability(session, \"followup.assign\", branchId)");
  expect(worker).toContain("function canManageOperationalAssignments(roles: readonly string[]): boolean");
  const contactAssignStart = worker.indexOf("async function assignContact(");
  const contactAssignEnd = worker.indexOf("\\nasync function ", contactAssignStart + 1);
  expect(worker.slice(contactAssignStart, contactAssignEnd)).toContain("canManageOperationalAssignments(access.activeBranch.roles)");
  const contactDeleteStart = worker.indexOf("async function deleteContactAssignment(");
  const contactDeleteEnd = worker.indexOf("\\nasync function ", contactDeleteStart + 1);
  expect(worker.slice(contactDeleteStart, contactDeleteEnd)).toContain("canManageOperationalAssignments(access.activeBranch.roles)");
  const taskReassignStart = worker.indexOf("async function reassignFollowupTask(");
  const taskReassignEnd = worker.indexOf("\\nasync function ", taskReassignStart + 1);
  expect(worker.slice(taskReassignStart, taskReassignEnd)).toContain("canManageOperationalAssignments(context.activeBranch.roles)");
});
