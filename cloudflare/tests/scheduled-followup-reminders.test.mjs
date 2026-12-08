import assert from "node:assert/strict";
import test from "node:test";
import { processDueFollowupReminders } from "../src/scheduled-followup-reminders.ts";

function createDatabase(dueTasks) {
  const prepared = [];
  let batches = 0;
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          this.values = values;
          return this;
        },
        async all() {
          return { results: dueTasks };
        },
        async run() {
          return { success: true, meta: { changes: 1 } };
        },
      };
      prepared.push(statement);
      return statement;
    },
    async batch(statements) {
      batches += 1;
      return statements.map(() => ({ success: true, meta: { changes: 1 } }));
    },
    get prepared() { return prepared; },
    get batches() { return batches; },
  };
  return db;
}

const scheduledAt = Date.parse("2026-11-24T12:00:00.000Z");

test("does not write when there are no due assigned follow-up tasks", async () => {
  const DB = createDatabase([]);
  const result = await processDueFollowupReminders({ DB }, scheduledAt);

  assert.deepEqual(result, { due_tasks_found: 0, notifications_created: 0 });
  assert.equal(DB.batches, 0);
  assert.equal(DB.prepared.length, 1);
  assert.match(DB.prepared[0].sql, /WITH task_recipients AS/);
  assert.match(DB.prepared[0].sql, /ft\.assignee_user_id AS recipient_user_id/);
  assert.match(DB.prepared[0].sql, /staff_team_membership/);
  assert.match(DB.prepared[0].sql, /tm\.membership_role = 'leader'/);
  assert.match(DB.prepared[0].sql, /team_leader\.code = 'team_leader'/);
  assert.match(DB.prepared[0].sql, /team_read_grant\.scope_mode = 'team'/);
  assert.match(DB.prepared[0].sql, /followup_read\.code = 'followup\.read'/);
  assert.match(DB.prepared[0].sql, /team_update_grant\.scope_mode = team_read_grant\.scope_mode/);
  assert.match(DB.prepared[0].sql, /followup_update\.code = 'followup\.update'/);
  assert.match(DB.prepared[0].sql, /assigned_team\.is_active = 1/);
  assert.match(DB.prepared[0].sql, /ft\.status IN \('open', 'in_progress'\)/);
  assert.match(DB.prepared[0].sql, /datetime\(ft\.due_at\) <= datetime\(\?\)/);
  assert.match(DB.prepared[0].sql, /recipient\.account_status = 'active'/);
  assert.match(DB.prepared[0].sql, /followup_read_grant\.scope_mode IN \('branch', 'team', 'assigned'\)/);
  assert.match(DB.prepared[0].sql, /followup_update_grant\.scope_mode = followup_read_grant\.scope_mode/);
  assert.match(DB.prepared[0].sql, /a\.revoked_at IS NULL/);
  assert.match(DB.prepared[0].sql, /FROM contact_assignment current_owner/);
  assert.match(DB.prepared[0].sql, /current_owner\.assignee_user_id <> ft\.assignee_user_id/);
  assert.match(DB.prepared[0].sql, /current_owner\.team_id <> ft\.team_id/);
  assert.match(DB.prepared[0].sql, /contact_assignment_audit current_owner_audit/);
  assert.match(DB.prepared[0].sql, /NOT EXISTS/);
  assert.deepEqual(DB.prepared[0].values, [
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
    "2026-11-24T12:00:00.000Z",
  ]);
});

test("creates generic recipient-scoped reminders with a due-time and assignee idempotency key", async () => {
  const task = {
    id: "task-123",
    branch_id: "branch-123",
    assignee_user_id: "user-123",
    recipient_user_id: "user-123",
    due_at: "2026-11-24T11:45:00.000Z",
  };
  const DB = createDatabase([task]);
  const result = await processDueFollowupReminders({ DB }, scheduledAt);

  assert.deepEqual(result, { due_tasks_found: 1, notifications_created: 1 });
  assert.equal(DB.batches, 1);
  assert.equal(DB.prepared.length, 2);

  const insert = DB.prepared[1];
  assert.match(insert.sql, /INSERT OR IGNORE INTO staff_notification/);
  assert.match(insert.sql, /'system', 'Follow-up due'/);
  assert.match(insert.sql, /'A follow-up task is due\. Open Follow-up to review it\.'/);
  assert.match(insert.sql, /'followup_task'/);
  assert.match(insert.sql, /WHERE EXISTS/);
  assert.match(insert.sql, /ft\.assignee_user_id = recipient\.auth_user_id/);
  assert.match(insert.sql, /staff_team_membership tm/);
  assert.match(insert.sql, /tm\.membership_role = 'leader'/);
  assert.match(insert.sql, /team_leader\.code = 'team_leader'/);
  assert.match(insert.sql, /team_read_grant\.scope_mode = 'team'/);
  assert.match(insert.sql, /ft\.due_at = \?/);
  assert.match(insert.sql, /a\.branch_id = ft\.branch_id/);
  assert.match(insert.sql, /followup_read_grant\.scope_mode IN \('branch', 'team', 'assigned'\)/);
  assert.match(insert.sql, /followup_update_grant\.scope_mode = followup_read_grant\.scope_mode/);
  assert.match(insert.sql, /followup_update\.code = 'followup\.update'/);
  assert.match(insert.sql, /team_update_grant\.scope_mode = team_read_grant\.scope_mode/);
  assert.match(insert.sql, /FROM contact_assignment current_owner/);
  assert.match(insert.sql, /contact_assignment_audit current_owner_audit/);
  assert.equal(insert.values[1], task.branch_id);
  assert.equal(insert.values[2], task.recipient_user_id);
  assert.equal(insert.values[3], task.id);
  assert.equal(insert.values[4], `followup-due:${task.id}:${task.due_at}:${task.recipient_user_id}`);
  assert.equal(insert.values[6], task.recipient_user_id);
  assert.equal(insert.values[7], task.id);
  assert.equal(insert.values[8], task.branch_id);
  assert.equal(insert.values[9], task.due_at);
});

test("sends a team-assigned reminder only to active team leaders who can read team tasks", async () => {
  const task = {
    id: "team-task-123",
    branch_id: "branch-123",
    due_at: "2026-11-24T11:45:00.000Z",
  };
  const DB = createDatabase([
    { ...task, recipient_user_id: "team-leader-1" },
    { ...task, recipient_user_id: "team-leader-2" },
  ]);
  const result = await processDueFollowupReminders({ DB }, scheduledAt);

  assert.deepEqual(result, { due_tasks_found: 1, notifications_created: 2 });
  assert.equal(DB.batches, 1);
  assert.equal(DB.prepared.length, 3);
  assert.equal(DB.prepared[1].values[2], "team-leader-1");
  assert.equal(DB.prepared[2].values[2], "team-leader-2");
  assert.equal(DB.prepared[1].values[4], "followup-due:team-task-123:2026-11-24T11:45:00.000Z:team-leader-1");
  assert.equal(DB.prepared[2].values[4], "followup-due:team-task-123:2026-11-24T11:45:00.000Z:team-leader-2");
});

test("rejects an invalid scheduled timestamp before querying D1", async () => {
  const DB = createDatabase([]);
  await assert.rejects(
    () => processDueFollowupReminders({ DB }, Number.NaN),
    /SCHEDULED_TIME_INVALID/,
  );
  assert.equal(DB.prepared.length, 0);
});

test("processes no more than the bounded 50-task batch per invocation", async () => {
  const tasks = Array.from({ length: 50 }, (_, index) => ({
    id: `task-${index}`,
    branch_id: "branch-123",
    assignee_user_id: "user-123",
    due_at: "2026-11-24T11:45:00.000Z",
  }));
  const DB = createDatabase(tasks);
  const result = await processDueFollowupReminders({ DB }, scheduledAt);

  assert.equal(result.due_tasks_found, 50);
  assert.equal(result.notifications_created, 50);
  assert.equal(DB.batches, 1);
  assert.equal(DB.prepared.length, 51);
});
