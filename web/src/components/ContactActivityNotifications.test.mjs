import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("./OverviewDashboard.tsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("./StaffNotificationCenter.tsx", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

describe("role-scoped contact activity", () => {
  it("loads a separate recent-contact feed without carrying over the Contacts search", () => {
    expect(workspace).toContain("api.listContacts(branchId, { limit: 5, offset: 0 })");
    expect(workspace).toContain("setRecentContacts(result.data)");
    expect(workspace).toContain("setRecentContactsTotal(result.total ?? result.data.length)");
    expect(workspace).toContain("setRecentContacts([])");
    expect(workspace).toContain("recentContacts={recentContacts}");
    expect(workspace).toContain("recentContactsTotal={recentContactsTotal}");
  });

  it("only shows the count and recent contact names inside the contact-read capability gate", () => {
    expect(overview).toContain("{canReadContacts && (");
    expect(overview).toContain("Recently added contacts");
    expect(overview).toContain("recentContactsTotal");
    expect(overview).toContain("recentContacts.slice(0, 5)");
    expect(overview).toContain("contact.created_at");
    expect(overview).toContain("formatContactCreatedAt(contact.created_at, branchTimeZone)");
    expect(overview).toContain("Names and capture times for records visible to your current role and assignment scope.");
  });

  it("keeps per-contact identity and the exact total supplied by the scoped Worker query", () => {
    expect(workspace).toContain("setRecentContactsTotal(result.total ?? result.data.length)");
    expect(overview).toContain("active contacts visible in this workspace");
    expect(overview).not.toContain("branch-wide contact total");
  });
});

describe("new-contact pop-up notifications", () => {
  it("polls the authenticated inbox and refreshes immediately when the app becomes visible", () => {
    expect(notifications).toContain("api.listStaffNotifications(branchId, 30)");
    expect(notifications).toContain("window.setInterval");
    expect(notifications).toContain('document.addEventListener("visibilitychange", handleVisibilityChange)');
    expect(notifications).toContain("setLiveAlert(newestAlert)");
  });

  it("requests native notification permission only from an explicit settings action", () => {
    expect(notifications).toContain("const enableDeviceAlerts = async () =>");
    expect(notifications).toContain("Notification.requestPermission()");
    expect(notifications).toContain('onClick={() => void enableDeviceAlerts()}');
    expect(notifications).toContain("Enable pop-up alerts on this device");
  });

  it("uses the service-worker notification API where supported and retains a browser fallback", () => {
    expect(notifications).toContain("registration.showNotification");
    expect(notifications).toContain('new Notification("PCG Missions · New contact added", notificationOptions)');
    expect(notifications).toContain('role="status" aria-live="polite"');
  });

  it("routes a notification click back to Contacts in an existing or newly opened PWA", () => {
    expect(serviceWorker).toContain('self.addEventListener("notificationclick"');
    expect(serviceWorker).toContain('client.postMessage({ type: "PCG_OPEN_CONTACTS" })');
    expect(serviceWorker).toContain('"/?view=contacts"');
    expect(workspace).toContain("PCG_OPEN_CONTACTS");
    expect(workspace).toContain('requestedView === "contacts"');
  });
});
