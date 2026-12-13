import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./targeted-workspace-enhancements.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("./components/StaffNotificationCenter.tsx", import.meta.url), "utf8");
const contact = readFileSync(new URL("./components/ContactDetailDialog.tsx", import.meta.url), "utf8");
const chat = readFileSync(new URL("./components/ChatWorkspace.tsx", import.meta.url), "utf8");

describe("targeted workspace enhancements", () => {
  it("loads the focused polish after the existing mobile and theme layers", () => {
    const focused = entry.indexOf('import "./targeted-workspace-enhancements.css";');
    expect(focused).toBeGreaterThan(entry.indexOf('import "./mobile-first-final.css";'));
    expect(focused).toBeLessThan(entry.indexOf('import App from "./App";'));
  });

  it("styles the existing notification centre and compact mobile alert", () => {
    expect(notifications).toContain("cmi-notification-panel");
    expect(notifications).toContain("cmi-live-notification");
    expect(styles).toContain(".cmi-telegram-shell .cmi-notification-panel");
    expect(styles).toContain("z-index: 1399 !important;");
    expect(styles).toContain("overscroll-behavior: contain;");
  });

  it("enhances the existing contact record without changing its operations", () => {
    expect(contact).toContain("cmi-detail-facts");
    expect(contact).toContain("cmi-contact-responsibility");
    expect(contact).toContain("cmi-detail-timeline");
    expect(styles).toContain(".cmi-detail-dialog");
    expect(styles).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(styles).toContain("env(safe-area-inset-bottom, 0px)");
  });

  it("improves chat reading and mobile composition while preserving existing chat actions", () => {
    expect(chat).toContain("cmi-chat-thread-tools");
    expect(chat).toContain("cmi-chat-composer");
    expect(chat).toContain("cmi-chat-message-bubble");
    expect(styles).toContain("font-size: 14px;");
    expect(styles).toContain("grid-template-areas:");
    expect(styles).toContain("min-height: 44px;");
  });

  it("keeps the existing dark mode and reduced-motion accessibility contract", () => {
    expect(styles).toContain("html[data-theme=\"dark\"]");
    expect(styles).toContain("#000");
    expect(styles).toContain("#121212");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
