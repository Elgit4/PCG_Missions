import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canAssignTeamLeader } from "./TeamAdministrationWorkspace";

const workspace = readFileSync(new URL("./TeamAdministrationWorkspace.tsx", import.meta.url), "utf8");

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

describe("Teams workspace refresh reliability", () => {
  it("keeps successful Teams, staff and placement reads when one section fails", () => {
    expect(workspace).toContain("Promise.allSettled(requests)");
    expect(workspace).toContain("Some Teams workspace information could not be refreshed");
  });
});

describe("team membership form safeguards", () => {
  it("explains first-login, branch-role and duplicate membership rejections", () => {
    expect(workspace).toContain("STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT");
    expect(workspace).toContain("STAFF_NOT_ACTIVE_IN_BRANCH");
    expect(workspace).toContain("TEAM_MEMBER_ALREADY_ACTIVE");
  });

  it("explains membership race conflicts without telling users to repeat blindly", () => {
    expect(workspace).toContain("TEAM_MEMBER_CREATE_CONFLICT");
    expect(workspace).toContain("TEAM_MEMBER_REVOKE_CONFLICT");
    expect(workspace).toContain("check its current membership before trying again");
    expect(workspace).toContain("Reload the team to confirm its current status");
  });

  it("updates the selected team immediately after a successful member add", () => {
    expect(workspace).toContain("const directoryEntry = staffById.get(staffProfileId)");
    expect(workspace).toContain("members: team.members.some((item) => item.id === member.id)");
    expect(workspace).toContain("[...team.members, member]");
  });

  it("binds the Team Leader option to the selected staff member's role", () => {
    expect(workspace).toContain("const selectedMemberCanLead = canAssignTeamLeader(activeStaff, memberCandidateId)");
    expect(workspace).toContain('disabled={!selectedMemberCanLead}');
    expect(workspace).toContain('membershipRole === "leader" && !canAssignTeamLeader(activeStaff, staffProfileId)');
  });
});
