import { describe, expect, it } from "vitest";
import { canOpenStaffPage, getAvailableStaffPages, hasIdentityRead } from "./capabilities";
import type { StaffSession } from "./cmi-api";

const baseSession: StaffSession = {
  user: { id: "user-1", email: "staff@example.org" },
  staff: {
    id: "staff-1",
    auth_user_id: "user-1",
    full_name: "Staff member",
    email: "staff@example.org",
    account_status: "active",
  },
  branches: [{ id: "branch-a", name: "Main Branch", timezone: "Africa/Accra" }],
  roles: [{ code: "coordinator", name: "Coordinator", branch_id: "branch-a" }],
  capabilities: [],
  must_change_password: false,
  password_setup_expires_at: null,
};

describe("capability-driven staff navigation", () => {
  it("does not infer business access from role names when grants are empty", () => {
    expect(getAvailableStaffPages(baseSession, "branch-a")).toEqual(["Overview"]);
  });

  it("requires a branch ID for every branch-scoped capability check", () => {
    const session = {
      ...baseSession,
      capabilities: [{ code: "contact.read.scoped", scope_mode: "branch", branch_id: "branch-a" }],
    };
    expect(canOpenStaffPage(session, "Contacts")).toBe(false);
    expect(canOpenStaffPage(session, "Contacts", undefined)).toBe(false);
    expect(canOpenStaffPage(session, "Contacts", "branch-a")).toBe(true);
  });

  it("does not accept a grant from a different active branch", () => {
    const session = {
      ...baseSession,
      capabilities: [{ code: "contact.read.scoped", scope_mode: "branch", branch_id: "branch-b" }],
    };
    expect(canOpenStaffPage(session, "Contacts", "branch-a")).toBe(false);
    expect(canOpenStaffPage(session, "Contacts", "branch-b")).toBe(false);
  });

  it("requires the selected branch to exist in the current staff session", () => {
    expect(canOpenStaffPage(baseSession, "Overview", "branch-b")).toBe(false);
    expect(getAvailableStaffPages(baseSession)).toEqual([]);
  });

  it("opens Prayer only with its assigned-read capability and excludes ministry reports", () => {
    const assignedPrayerAccess = {
      ...baseSession,
      capabilities: [
        { code: "prayer.request.read.assigned", scope_mode: "assigned", branch_id: "branch-a" },
      ],
    };
    const broadReadOnly = {
      ...baseSession,
      capabilities: [
        { code: "prayer.request.read", scope_mode: "branch", branch_id: "branch-a" },
      ],
    };
    expect(canOpenStaffPage(assignedPrayerAccess, "Prayer", "branch-a")).toBe(true);
    expect(canOpenStaffPage(assignedPrayerAccess, "Prayer", "branch-b")).toBe(false);
    expect(canOpenStaffPage(broadReadOnly, "Prayer", "branch-a")).toBe(false);
    expect(canOpenStaffPage(assignedPrayerAccess, "Reports", "branch-a")).toBe(false);
    expect(getAvailableStaffPages(assignedPrayerAccess, "branch-a")).toContain("Prayer");
    expect(getAvailableStaffPages(assignedPrayerAccess, "branch-a")).not.toContain("Reports");
  });

  it("opens ministry reports only with the scoped read or review grants", () => {
    const ownReportAccess = {
      ...baseSession,
      capabilities: [
        { code: "report.read.scoped", scope_mode: "self", branch_id: "branch-a" },
      ],
    };
    const teamReportAccess = {
      ...baseSession,
      capabilities: [
        { code: "report.review.scoped", scope_mode: "team", branch_id: "branch-a" },
      ],
    };
    const branchReportAccess = {
      ...baseSession,
      capabilities: [
        { code: "report.review.scoped", scope_mode: "branch", branch_id: "branch-a" },
      ],
    };
    const submitOnly = {
      ...baseSession,
      capabilities: [
        { code: "report.submit.scoped", scope_mode: "self", branch_id: "branch-a" },
      ],
    };
    const prayerIntercessor = {
      ...baseSession,
      roles: [{ code: "prayer_intercessor", name: "Prayer Intercessor", branch_id: "branch-a" }],
      capabilities: [],
    };

    expect(canOpenStaffPage(ownReportAccess, "Reports", "branch-a")).toBe(false);
    expect(canOpenStaffPage(teamReportAccess, "Reports", "branch-a")).toBe(false);
    expect(canOpenStaffPage(branchReportAccess, "Reports", "branch-a")).toBe(false);
    expect(canOpenStaffPage(ownReportAccess, "Reports", "branch-b")).toBe(false);
    expect(canOpenStaffPage(submitOnly, "Reports", "branch-a")).toBe(false);
    expect(canOpenStaffPage(prayerIntercessor, "Reports", "branch-a")).toBe(false);
    expect(getAvailableStaffPages(ownReportAccess, "branch-a")).not.toContain("Reports");
  });

  it("opens Teams & Areas for read-only branch and team directory grants", () => {
    const coordinatorRead = {
      ...baseSession,
      capabilities: [
        { code: "team.read", scope_mode: "branch", branch_id: "branch-a" },
      ],
    };
    const teamLeaderRead = {
      ...baseSession,
      roles: [{ code: "team_leader", name: "Team Leader", branch_id: "branch-a" }],
      capabilities: [
        { code: "team.read", scope_mode: "team", branch_id: "branch-a" },
      ],
    };

    expect(canOpenStaffPage(coordinatorRead, "Teams & Areas", "branch-a")).toBe(true);
    expect(canOpenStaffPage(teamLeaderRead, "Teams & Areas", "branch-a")).toBe(true);
    expect(canOpenStaffPage(coordinatorRead, "Teams & Areas", "branch-b")).toBe(false);
    expect(getAvailableStaffPages(teamLeaderRead, "branch-a")).toContain("Teams & Areas");
  });

  it("shows Teams only with an explicit team management grant", () => {
    const noGrant = { ...baseSession, capabilities: [] };
    const teamGrant = { ...baseSession, capabilities: [{ code: "team.manage", scope_mode: "branch", branch_id: "branch-a" }] };
    const areaGrant = { ...baseSession, capabilities: [{ code: "area.manage", scope_mode: "branch", branch_id: "branch-a" }] };
    expect(canOpenStaffPage(noGrant, "Teams & Areas", "branch-a")).toBe(false);
    expect(canOpenStaffPage(teamGrant, "Teams & Areas", "branch-a")).toBe(true);
    expect(canOpenStaffPage(areaGrant, "Teams & Areas", "branch-a")).toBe(false);
    expect(canOpenStaffPage(teamGrant, "Teams & Areas", "branch-b")).toBe(false);
  });

  it("allows coordinator and Team Leader directory browsing without granting management controls", () => {
    const coordinatorReadOnly = {
      ...baseSession,
      roles: [{ code: "coordinator", name: "Coordinator", branch_id: "branch-a" }],
      capabilities: [
        { code: "team.read", scope_mode: "branch", branch_id: "branch-a" },
      ],
    };
    const teamLeaderReadOnly = {
      ...baseSession,
      roles: [{ code: "team_leader", name: "Team Leader", branch_id: "branch-a" }],
      capabilities: [
        { code: "team.read", scope_mode: "team", branch_id: "branch-a" },
      ],
    };
    const fieldWorker = {
      ...baseSession,
      roles: [{ code: "field_worker", name: "Field Worker", branch_id: "branch-a" }],
      capabilities: [],
    };

    expect(canOpenStaffPage(coordinatorReadOnly, "Teams & Areas", "branch-a")).toBe(true);
    expect(canOpenStaffPage(teamLeaderReadOnly, "Teams & Areas", "branch-a")).toBe(true);
    expect(canOpenStaffPage(fieldWorker, "Teams & Areas", "branch-a")).toBe(false);
    expect(canOpenStaffPage(teamLeaderReadOnly, "Teams & Areas", "branch-b")).toBe(false);
  });

  it("shows event drafts only with event read or management grants", () => {
    const noGrant = { ...baseSession, capabilities: [] };
    const readGrant = { ...baseSession, capabilities: [{ code: "event.read.scoped", scope_mode: "branch", branch_id: "branch-a" }] };
    const manageGrant = { ...baseSession, capabilities: [{ code: "event.manage.scoped", scope_mode: "branch", branch_id: "branch-a" }] };
    expect(canOpenStaffPage(noGrant, "Events", "branch-a")).toBe(false);
    expect(canOpenStaffPage(readGrant, "Events", "branch-a")).toBe(true);
    expect(canOpenStaffPage(manageGrant, "Events", "branch-a")).toBe(true);
  });

  it("excludes Calendar, Announcements and Content even when legacy grants exist", () => {
    const session = {
      ...baseSession,
      capabilities: [
        { code: "calendar.read.scoped", scope_mode: "branch", branch_id: "branch-a" },
        { code: "announcement.create.scoped", scope_mode: "branch", branch_id: "branch-a" },
        { code: "content.manage.draft", scope_mode: "branch", branch_id: "branch-a" },
      ],
    };
    expect(canOpenStaffPage(session, "Calendar", "branch-a")).toBe(false);
    expect(canOpenStaffPage(session, "Announcements", "branch-a")).toBe(false);
    expect(canOpenStaffPage(session, "Content", "branch-a")).toBe(false);
    expect(getAvailableStaffPages(session, "branch-a")).not.toContain("Calendar");
    expect(getAvailableStaffPages(session, "branch-a")).not.toContain("Announcements");
    expect(getAvailableStaffPages(session, "branch-a")).not.toContain("Content");
  });

  it("checks identity visibility separately from contact directory access", () => {
    const session = {
      ...baseSession,
      capabilities: [{ code: "contact.identity.read.scoped", scope_mode: "assigned", branch_id: "branch-a" }],
    };
    expect(hasIdentityRead(session, "branch-a")).toBe(true);
    expect(hasIdentityRead(session, "branch-b")).toBe(false);
  });

  it("does not open an inactive staff session", () => {
    const session = {
      ...baseSession,
      staff: { ...baseSession.staff, account_status: "inactive" as "active" },
    };
    expect(canOpenStaffPage(session, "Overview", "branch-a")).toBe(false);
  });
});
