import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const migration = readFileSync(new URL("../migrations/0063_team_soft_delete.sql", import.meta.url), "utf8");
const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

describe("team soft-delete safety contract", () => {
  it("adds deletion metadata without destroying team rows or their foreign-key history", () => {
    assert.match(migration, /ALTER TABLE team ADD COLUMN deleted_at TEXT/);
    assert.match(migration, /deleted_by_profile_id/);
    assert.match(migration, /team_deleted_record_immutable/);
    assert.match(migration, /TEAM_DELETED_RECORD_IMMUTABLE/);
    assert.doesNotMatch(migration, /DELETE\s+FROM\s+team\b/i);
  });

  it("blocks removal while any active ministry responsibility remains", () => {
    for (const code of [
      "TEAM_DELETE_HAS_ACTIVE_MEMBERS",
      "TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS",
      "TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS",
      "TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS",
    ]) assert.ok(migration.includes(code), `Missing deletion guard: ${code}`);
    assert.ok(migration.includes("event.status NOT IN ('cancelled','completed')"));
    assert.ok(migration.includes("task.status IN ('open','in_progress')"));
    assert.ok(migration.includes("FROM staff_team_membership"));
    assert.ok(migration.includes("FROM contact_assignment"));
  });

  it("requires branch-scoped team management, exact name confirmation and a recorded reason", () => {
    assert.ok(worker.includes("async function handleTeamSoftDelete("));
    assert.ok(worker.includes('authorizeRequestCapability(request, env, "team.manage")'));
    assert.ok(worker.includes("parsed.value.confirmation !== current.name"));
    assert.ok(worker.includes("reason.length < 10 || reason.length > 500"));
    assert.ok(worker.includes("'team.deleted'"));
  });

  it("removes deleted teams from the directory and rejects later membership or metadata changes", () => {
    assert.ok(worker.includes("t.deleted_at IS NULL"));
    assert.ok(worker.includes("TEAM_ALREADY_DELETED"));
    assert.ok(worker.includes("teamDeleteMatch"));
  });
});
