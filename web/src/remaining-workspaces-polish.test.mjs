import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./remaining-workspaces-polish.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");

describe("remaining workspace refinement", () => {
  it("loads after the shared design system and before the React entry point", () => {
    const designSystem = entry.indexOf('import "./professional-design-system.css";');
    const refinement = entry.indexOf('import "./remaining-workspaces-polish.css";');
    const app = entry.indexOf('import App from "./App";');
    expect(designSystem).toBeGreaterThanOrEqual(0);
    expect(refinement).toBeGreaterThan(designSystem);
    expect(app).toBeGreaterThan(refinement);
  });

  it("covers the retained non-Chat, non-Overview workspaces", () => {
    for (const selector of [
      ".cmi-contact-open",
      ".cmi-followup-summary",
      ".cmi-operations-event-row",
      ".cmi-structure-grid",
      ".cmi-prayer-card",
      ".cmi-staff-accounts-panel",
      ".cmi-reset-card",
      ".cmi-sms-sandbox",
      ".cmi-sms-unavailable",
      ".cmi-detail-dialog",
    ]) {
      expect(styles).toContain(selector);
    }
    expect(styles).not.toContain(".cmi-chat-");
    expect(styles).not.toContain(".cmi-dashboard-");
  });

  it("keeps touch controls and compact filter navigation usable on phones", () => {
    expect(styles).toContain("min-height: 44px");
    expect(styles).toContain("overflow-x: auto");
    expect(styles).toContain("@media (max-width: 820px)");
    expect(styles).toContain("@media (max-width: 480px)");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("uses the shared light and dark theme tokens instead of hard-coded page palettes", () => {
    expect(styles).toContain("var(--cmi-panel)");
    expect(styles).toContain("var(--cmi-panel-soft)");
    expect(styles).toContain("var(--cmi-ink)");
    expect(styles).toContain("var(--cmi-primary)");
    expect(styles).toContain("var(--cmi-stroke)");
  });

  it("keeps the SMS live-unavailable state distinct from the controlled sandbox", () => {
    expect(styles).toContain(".cmi-sms-unavailable");
    expect(styles).toContain(".cmi-sms-sandbox");
    expect(styles).toContain(".cmi-sms-sandbox-notice");
  });
});
