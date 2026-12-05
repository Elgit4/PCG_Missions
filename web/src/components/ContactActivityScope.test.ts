import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("./OverviewDashboard.tsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("./StaffNotificationCenter.tsx", import.meta.url), "utf8");
const worker = readFileSync(new URL("../../../../cloudflare/src/index.ts", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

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
    expect(overview).toContain("recentContacts.slice(0, 5)");
    expect(overview).toContain("contact.current_assignment?.label");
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
  });
});
