import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./TeamAdministrationWorkspace.tsx", import.meta.url), "utf8");
const onboardingSource = readFileSync(new URL("./TeamPlacementOnboarding.tsx", import.meta.url), "utf8");

describe("team deactivation lifecycle safeguards", () => {
  it("requires a complete handover wizard before requesting deactivation", () => {
    expect(source).toContain("setPendingDeactivationTeam(team)");
    expect(source).toContain("Transfer responsibilities before deactivation");
    expect(source).toContain("Transfer & deactivate");
    expect(source).toContain("api.handoverTeam(branchId, team.id");
    expect(source).toContain("confirm_end_memberships: true");
  });

  it("makes every operational dependency visible and explicitly confirmed", () => {
    expect(source).toContain("Transfer active contact assignments");
    expect(source).toContain("open and in-progress follow-up tasks");
    expect(source).toContain("live event staffing responsibilities");
    expect(source).toContain("Existing team memberships will end");
    expect(source).toContain("confirm_end_memberships");
  });

  it("keeps reactivation separate from the handover transition", () => {
    expect(source).toContain('api.updateTeam(branchId, team.id, { is_active: true })');
    expect(source).toContain('api.handoverTeam(branchId, team.id');
    expect(source).not.toContain('api.updateTeam(branchId, team.id, { is_active: false })');
  });

  it("requires written feedback before declining a placement request", () => {
    expect(source).toContain("Reason for declining this request");
    expect(source).toContain('name="review_note" minLength={10} maxLength={500}');
    expect(source).toContain('api.reviewTeamPlacementRequest(branchId, placement.id, "reject", reviewNote)');
  });

  it("shows rejection feedback to staff before they resubmit placement", () => {
    expect(onboardingSource).toContain('setPreviousRequestRejected(result.data.status === "rejected")');
    expect(onboardingSource).toContain('setPreviousReviewNote(result.data.request?.review_note ?? "")');
    expect(onboardingSource).toContain("Feedback on your previous request");
  });
});

describe("team removal and compact directory contract", () => {
  it("uses an audited soft-delete API with a reason and exact team-name confirmation", () => {
    expect(source).toContain("api.deleteTeam(branchId, team.id, { reason, confirmation: team.name })");
    expect(source).toContain("Type the team name to confirm");
    expect(source).toContain("Historical memberships, event records, assignments and audit history are retained");
    expect(source).toContain("pendingDeleteTeam");
  });

  it("filters active and inactive teams and keeps the team detail summary compact", () => {
    expect(source).toContain("visibleTeams.map((team) =>");
    expect(source).toContain("setShowInactiveTeams(true)");
    expect(source).toContain("cmi-team-summary-metrics");
    expect(source).not.toContain("created_last_7_days");
    expect(source).not.toContain("completed_last_30_days");
  });
});
