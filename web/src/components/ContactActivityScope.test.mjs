import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("./OverviewDashboard.tsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("./StaffNotificationCenter.tsx", import.meta.url), "utf8");
const worker = readFileSync(new URL("../../../cloudflare/src/index.ts", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const contactDetail = readFileSync(new URL("./ContactDetailDialog.tsx", import.meta.url), "utf8");
const apiClient = readFileSync(new URL("../lib/cmi-api.ts", import.meta.url), "utf8");
const reportMigration = readFileSync(new URL("../../../cloudflare/migrations/0054_contact_followup_reports.sql", import.meta.url), "utf8");

describe("role-scoped contact activity", () => {
  it("loads a recent-contact feed independently from Contacts search and pagination", () => {
    expect(workspace).toContain("api.listContacts(branchId, { limit: 5, offset: 0 })");
    expect(workspace).toContain("setRecentContacts(result.data)");
    expect(workspace).toContain("setRecentContactsTotal(result.total ?? result.data.length)");
    expect(workspace).toContain("recentContacts={recentContacts}");
    expect(workspace).toContain("recentContactsTotal={recentContactsTotal}");
  });

  it("shows exact totals, names, assignment labels and capture timestamps only to contact readers", () => {
    expect(overview).toContain("{canReadContacts && (");
    expect(overview).toContain("CONTACTS IN YOUR SCOPE");
    expect(overview).toContain("recentContacts.slice(0, 4)");
    expect(overview).toContain("contact.current_assignment?.label");
    expect(overview).toContain("contact.current_followup_assignment?.label");
    expect(overview).toContain("formatContactCreatedAt(contact.created_at, branchTimeZone)");
  });

  it("keeps the dashboard count independent from a typed Contacts search", () => {
    expect(workspace).toContain("recentContactResult");
    expect(workspace).toContain("recentContactResult.total ?? recentContactResult.data.length");
    expect(workspace).toContain("search: debouncedQuery || undefined");
  });
});

describe("new-contact device notifications", () => {
  it("creates generic branch-scoped notifications and sends Web Push to subscribed devices", () => {
    expect(worker).toContain("contact-capture:");
    expect(worker).toContain("FROM staff_push_subscription");
    expect(worker).toContain("sendWebPushNotification(device, pushPayload, vapid)");
  });

  it("requires per-device opt-in and stores a browser push subscription", () => {
    expect(notifications).toContain("Notification.requestPermission()");
    expect(notifications).toContain("registration.pushManager.subscribe");
    expect(notifications).toContain("api.saveStaffPushSubscription");
  });

  it("displays background push through the service worker and routes notification clicks", () => {
    expect(serviceWorker).toContain('self.addEventListener("push"');
    expect(serviceWorker).toContain('self.addEventListener("notificationclick"');
    expect(worker).toContain('url: "/"');
    expect(workspace).toContain('requestedView === "contacts"');
  });
});


describe("assigned-contact follow-up reports", () => {
  it("records immutable reports only for current contact assignees and limits reads to current contact scope", () => {
    expect(reportMigration).toContain("CREATE TABLE contact_followup_report");
    expect(reportMigration).toContain("contact_followup_report_no_update");
    expect(reportMigration).toContain("contact_followup_report_no_delete");
    expect(reportMigration).toContain("assignment_id TEXT NOT NULL");
    expect(reportMigration).toContain("idempotency_key TEXT NOT NULL UNIQUE");
    expect(reportMigration).toContain("contact_followup_report_authorize_insert");
    expect(worker).toContain("CONTACT_NOT_CURRENTLY_ASSIGNED_TO_YOU");
    expect(worker).toContain("isCurrentContactAssignee");
    expect(worker).toContain("contactScopePredicate");
    expect(worker).toContain("async function listContactFollowUpReports");
    expect(worker).toContain("async function createContactFollowUpReport");
    expect(worker).toContain("contact-followup-report:");
    expect(worker).toContain("request.headers.get(\"Idempotency-Key\")");
    expect(worker).toContain("currentAssignment.id");
    expect(worker).toContain("'contact_report_submitted'");
    expect(worker).toContain("'contact'");
    expect(worker).toContain("currentScopeSql");
  });

  it("provides a report form and a typed API path in the contact record", () => {
    expect(contactDetail).toContain("ASSIGNED CONTACT REPORTS");
    expect(contactDetail).toContain("Write report");
    expect(contactDetail).toContain("createFollowUpReport");
    expect(contactDetail).toContain("contact.can_write_followup_report");
    expect(contactDetail).toContain("followUpReportRequest");
    expect(contactDetail).toContain("followUpReportRequest.current.id");
    expect(apiClient).toContain("listContactFollowUpReports");
    expect(apiClient).toContain("createContactFollowUpReport");
    expect(apiClient).toContain("/reports");
  });

  it("fans out generic notifications only to staff whose current contact scope includes the record", () => {
    expect(worker).toContain("c.code = 'contacts.read'");
    expect(worker).toContain("recipientPredicate");
    expect(worker).toContain("New follow-up report");
    expect(worker).toContain("contact-followup-report:");
    expect(worker).toContain("staff_push_subscription");
    expect(worker).toContain("sendWebPushNotification(device, pushPayload, vapid)");
    expect(worker).not.toContain("report_body, next_action, next_action_at, report_id");
  });

  it("shows newly received notifications as pop-ups and supports opt-in native device push", () => {
    expect(notifications).toContain("const freshAlert = notifications.find");
    expect(notifications).toContain('item.category === "contact_report_submitted"');
    expect(notifications).toContain('item.target_type === "contact"');
    expect(notifications).toContain("onOpenContacts(item.target_id)");
    expect(notifications).toContain('item.title === "New chat message"');
    expect(notifications).toContain("onOpenChat()");
    expect(workspace).toContain('onOpenChat={() => { if (availablePages.includes("Chat")) setPage("Chat"); }}');
    expect(workspace).toContain('requestedView === "chat" && hasCapability(session, "chat.use", branchId)');
    expect(workspace).toContain("api.getContact(branchId, contactId)");
    expect(notifications).toContain("Notification.requestPermission()");
    expect(notifications).toContain("registration.pushManager.subscribe");
    expect(serviceWorker).toContain('self.addEventListener("push"');
    expect(serviceWorker).toContain('self.addEventListener("notificationclick"');
    expect(worker).toContain('url: "/?view=contacts&contact_id=" + encodeURIComponent(contactId)');
    expect(workspace).toContain('new URLSearchParams(window.location.search).get("contact_id")');
    expect(workspace).toContain("contactDeepLinkStarted.current");
  });
});


describe("notification polling resilience", () => {
  it("retains the last successful inbox snapshot and unread badge after a transient refresh failure", () => {
    const start = notifications.indexOf("const load = useCallback(async (quiet = false)");
    const end = notifications.indexOf("  }, [api, branchId, onSessionExpired]);", start);
    const loader = notifications.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(loader).toContain("if (!quiet) setError(");
    expect(loader).not.toContain("setItems([])");
    expect(loader).not.toContain("setUnread(0)");
  });

  it("keeps notification polling branch-scoped and foreground-only", () => {
    expect(notifications).toContain("api.listStaffNotifications(branchId, 30)");
    expect(notifications).toContain("if (document.visibilityState === \"visible\") void load(true)");
    expect(notifications).toContain("activeBranchId.current !== actionBranchId");
  });
});
