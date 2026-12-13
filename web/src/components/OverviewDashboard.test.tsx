import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OverviewDashboard } from "./OverviewDashboard";

const baseProps = {
  staffName: "Ama Mensah",
  branchTimeZone: "Africa/Accra",
  contacts: [],
  recentContacts: [],
  recentContactsTotal: 0,
  tasks: [],
  assignmentProgress: [],
  canViewAssignmentProgress: false,
  tasksHasMore: false,
  canReadContacts: true,
  canCreateContacts: true,
  canReadTasks: true,
  canCreateTasks: true,
  canReadStaffDirectory: false,
  canManagePasswordResets: false,
  canAccessTeams: false,
  onOpenContacts: vi.fn(),
  onCreateContact: vi.fn(),
  onOpenFollowUp: vi.fn(),
  onCreateTask: vi.fn(),
};

describe("OverviewDashboard", () => {
  it("renders the operational hierarchy instead of a permanent getting-started tutorial", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, baseProps));
    expect(html).toContain("Welcome back,");
    expect(html).toContain("Ama");
    expect(html).toContain("Your ministry workspace is ready.");
    expect(html).toContain("ACTIVE WORKSPACE");
    const heroStart = html.indexOf('<section class="cmi-dashboard-hero"');
    const heroEnd = html.indexOf("</section>", heroStart);
    const hero = html.slice(heroStart, heroEnd + "</section>".length);
    expect(hero).toContain("PCG Missions");
    expect(hero).not.toContain("<img");
    expect(html).toContain("Your follow-up queue");
    expect(html).toContain("Quick actions");
    expect(html).not.toContain("GETTING STARTED");
    expect(html).not.toContain("Build your branch contact workflow");
  });

  it("does not expose create actions without the matching capabilities", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canCreateContacts: false,
      canCreateTasks: false,
    }));
    expect(html).not.toContain("Add contact");
    expect(html).not.toContain("New follow-up");
    expect(html).toContain("Your follow-up queue");
  });

  it("identifies contact and task figures as loaded previews when further records may exist", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      tasksHasMore: true,
      contacts: Array.from({ length: 50 }, (_, index) => ({
        id: `contact-${index}`,
        branch_id: "branch-1",
        first_name: `Contact ${index}`,
        last_name: "Person",
      })) as never[],
    }));
    expect(html).toContain("CONTACTS IN YOUR SCOPE");
    expect(html).toContain("first 50 loaded task records");
    expect(html).not.toContain("Branch total");
  });

  it("shows the exact contact-view count and the newest accessible captures with their dates", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      recentContactsTotal: 7,
      recentContacts: [
        {
          id: "contact-new",
          branch_id: "branch-1",
          first_name: "New",
          last_name: "Visitor",
          contact_status: "active",
          created_at: "2026-12-04T10:30:00.000Z",
        },
        {
          id: "contact-older",
          branch_id: "branch-1",
          first_name: "Earlier",
          last_name: "Visitor",
          contact_status: "active",
          created_at: "2026-12-03T09:15:00.000Z",
        },
      ],
    }));
    expect(html).toContain("CONTACTS IN YOUR SCOPE");
    expect(html).toContain("Recently added contacts");
    expect(html).toContain("New Visitor");
    expect(html).toContain("Earlier Visitor");
    expect(html).toContain("Unassigned");
    expect(html).toContain('dateTime="2026-12-04T10:30:00.000Z"');
    expect(html).toContain("Exact total permitted by your current role");
    expect(html).toContain("current role and assignment scope");
  });

  it("distinguishes unavailable access from an accessible but empty task queue", () => {
    const noAccess = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canReadTasks: false,
      canCreateTasks: false,
    }));
    const empty = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canReadTasks: true,
      tasks: [],
    }));
    expect(noAccess).toContain("Follow-up access is not granted");
    expect(empty).toContain("You have no open follow-up tasks in the loaded records");
  });

  it("ranks urgent follow-up work ahead of lower-priority items and labels priority clearly", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      contacts: [
        { id: "low-contact", branch_id: "branch-1", first_name: "Low", last_name: "Priority", contact_status: "active" },
        { id: "urgent-contact", branch_id: "branch-1", first_name: "Urgent", last_name: "Priority", contact_status: "active" },
      ],
      tasks: [
        { id: "low-task", branch_id: "branch-1", contact_id: "low-contact", priority: 5, due_at: "2026-12-10T10:00:00.000Z", task_note: null, status: "open" },
        { id: "urgent-task", branch_id: "branch-1", contact_id: "urgent-contact", priority: 1, due_at: "2026-12-10T10:00:00.000Z", task_note: null, status: "open" },
      ],
    }));
    expect(html.indexOf("Urgent Priority")).toBeLessThan(html.indexOf("Low Priority"));
    expect(html).toContain("Urgent priority");
    expect(html).toContain("Minimal priority");
  });

  it("does not reveal contact names in task previews when contact access is not granted", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canReadContacts: false,
      contacts: [{
        id: "contact-1",
        branch_id: "branch-1",
        first_name: "Private",
        last_name: "Contact",
      }] as never[],
      tasks: [{
        id: "task-1",
        branch_id: "branch-1",
        contact_id: "contact-1",
        priority: 2,
        due_at: null,
        task_note: "Sensitive note",
        status: "open",
      }],
    }));
    expect(html).not.toContain("Private Contact");
    expect(html).not.toContain("Recently added contacts");
    expect(html).not.toContain("CONTACTS IN YOUR SCOPE");
    expect(html).not.toContain("Sensitive note");
    expect(html).toContain("Contact details are restricted");
  });

  it("renders branch-wide contact assignment and follow-up progress when the admin view is granted", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canViewAssignmentProgress: true,
      assignmentProgress: [
        {
          assignee_type: "staff",
          assignee_label: "Nana Osei",
          contact_count: 3,
          open_followup_count: 2,
          completed_followup_count: 4,
          overdue_followup_count: 1,
        },
        {
          assignee_type: "team",
          assignee_label: "Welcome Team",
          contact_count: 5,
          open_followup_count: 3,
          completed_followup_count: 7,
          overdue_followup_count: 0,
        },
        {
          assignee_type: "staff",
          assignee_label: "Task Assignee",
          contact_count: 0,
          open_followup_count: 2,
          completed_followup_count: 0,
          overdue_followup_count: 1,
        },
      ],
    }));

    expect(html).toContain("Contact assignments &amp; follow-up progress");
    expect(html).toContain("Contact ownership and follow-up workload are attributed separately");
    expect(html).toContain("Nana Osei");
    expect(html).toContain("Welcome Team");
    expect(html).toContain("3 owned contacts");
    expect(html).toContain("0 owned contacts");
    expect(html).toContain("Task Assignee");
    expect(html).toContain("7");
    expect(html).toContain("Overdue");
    expect(html).toContain("Manage contacts");
  });

  it("does not render branch-wide assignment progress when the view is not granted", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      canViewAssignmentProgress: false,
      assignmentProgress: [{
        assignee_type: "staff",
        assignee_label: "Restricted assignment",
        contact_count: 9,
        open_followup_count: 4,
        completed_followup_count: 3,
        overdue_followup_count: 2,
      }],
    }));

    expect(html).not.toContain("Contact assignments &amp; follow-up progress");
    expect(html).not.toContain("Restricted assignment");
    expect(html).not.toContain("Branch-wide ownership");
  });


  it("uses names carried by task records when the contact is outside the first contacts page", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      contacts: [],
      tasks: [
        {
          id: "task-preferred",
          branch_id: "branch-1",
          contact_id: "contact-outside-page",
          preferred_name: "Esi",
          first_name: "Esi",
          last_name: "Owusu",
          priority: 2,
          due_at: null,
          task_note: null,
          status: "open",
        },
        {
          id: "task-full-name",
          branch_id: "branch-1",
          contact_id: "another-contact-outside-page",
          first_name: "Kwame",
          last_name: "Boateng",
          priority: 3,
          due_at: "2026-12-20T10:00:00.000Z",
          task_note: null,
          status: "open",
        },
      ],
    }));

    expect(html).toContain("Esi");
    expect(html).toContain("Kwame Boateng");
    expect(html).not.toContain("Linked contact");
    expect(html).toContain("Unscheduled");
    expect(html).toContain("No due date");
  });

  it("qualifies overdue and completed figures when more than the first 50 tasks exist", () => {
    const html = renderToStaticMarkup(createElement(OverviewDashboard, {
      ...baseProps,
      tasksHasMore: true,
      tasks: [
        {
          id: "task-overdue",
          branch_id: "branch-1",
          contact_id: "contact-1",
          first_name: "Past",
          last_name: "Due",
          priority: 1,
          due_at: "2020-01-01T10:00:00.000Z",
          task_note: null,
          status: "open",
        },
        {
          id: "task-completed",
          branch_id: "branch-1",
          contact_id: "contact-2",
          first_name: "Done",
          last_name: "Task",
          priority: 2,
          due_at: "2026-12-01T10:00:00.000Z",
          task_note: null,
          status: "completed",
        },
      ],
    }));

    expect(html).toContain("Within the first 50 loaded tasks");
    expect(html).toContain("In the first 50 loaded tasks");
    expect(html).not.toContain("Branch total");
  });

});
