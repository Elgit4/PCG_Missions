import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(new URL("../migrations/0063_team_soft_delete.sql", import.meta.url), "utf8");
const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

describe("team soft-delete safety contract", () => {
  it("adds deletion metadata without destroying team rows or their foreign-key history", () => {
    expect(migration).toContain("ALTER TABLE team ADD COLUMN deleted_at TEXT");
    expect(migration).toContain("deleted_by_profile_id");
    expect(migration).toContain("team_deleted_record_immutable");
    expect(migration).toContain("TEAM_DELETED_RECORD_IMMUTABLE");
    expect(migration).not.toMatch(/DELETE\s+FROM\s+team\b/i);
  });

  it("blocks removal while any active ministry responsibility remains", () => {
    for (const code of [
      "TEAM_DELETE_HAS_ACTIVE_MEMBERS",
      "TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS",
      "TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS",
      "TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS",
    ]) expect(migration).toContain(code);
    expect(migration).toContain("event.status NOT IN ('cancelled','completed')");
    expect(migration).toContain("task.status IN ('open','in_progress')");
  });

  it("requires branch-scoped team management, exact name confirmation and a recorded reason", () => {
    expect(worker).toContain("async function handleTeamSoftDelete(");
    expect(worker).toContain('authorizeRequestCapability(request, env, "team.manage")');
    expect(worker).toContain("parsed.value.confirmation !== current.name");
    expect(worker).toContain("reason.length < 10 || reason.length > 500");
    expect(worker).toContain("'team.deleted'");
  });

  it("removes deleted teams from the directory and rejects later membership or metadata changes", () => {
    expect(worker).toContain("t.deleted_at IS NULL");
    expect(worker).toContain("TEAM_ALREADY_DELETED");
    expect(worker).toContain("teamDeleteMatch");
  });
});
