import { describe, expect, it } from "vitest";
import { canAssignTeamLeader } from "./TeamAdministrationWorkspace";

describe("team leader membership eligibility", () => {
  const staff = [
    {
      id: "leader-1",
      full_name: "Eligible Leader",
      account_status: "active",
      roles: [{ assignment_id: "assignment-1", code: "team_leader", name: "Team Leader", starts_at: "2026-01-01T00:00:00.000Z", ends_at: null }],
    },
    {
      id: "worker-1",
      full_name: "Field Worker",
      account_status: "active",
      roles: [{ assignment_id: "assignment-2", code: "field_worker", name: "Field Worker", starts_at: "2026-01-01T00:00:00.000Z", ends_at: null }],
    },
  ];

  it("checks the selected staff member rather than the existence of any team leader", () => {
    expect(canAssignTeamLeader(staff, "leader-1")).toBe(true);
    expect(canAssignTeamLeader(staff, "worker-1")).toBe(false);
    expect(canAssignTeamLeader(staff, "missing")).toBe(false);
  });
});
