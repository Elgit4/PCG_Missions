import { describe, expect, it } from "vitest";
import { canAssignTeamLeader } from "./TeamAdministrationWorkspace";

describe("team leader membership eligibility", () => {
  const staff = [
    {
      id: "leader-1",
      full_name: "Eligible Leader",
      account_status: "active",
      roles: [{ code: "team_leader", name: "Team Leader" }],
    },
    {
      id: "worker-1",
      full_name: "Field Worker",
      account_status: "active",
      roles: [{ code: "field_worker", name: "Field Worker" }],
    },
  ];

  it("checks the selected staff member rather than the existence of any team leader", () => {
    expect(canAssignTeamLeader(staff, "leader-1")).toBe(true);
    expect(canAssignTeamLeader(staff, "worker-1")).toBe(false);
    expect(canAssignTeamLeader(staff, "missing")).toBe(false);
  });
});
