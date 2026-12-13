import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const overview = readFileSync(new URL("./overview-page-polish.css", import.meta.url), "utf8");

describe("Overview page refinement", () => {
  it("loads the focused Overview refinement after the existing workspace styles", () => {
    expect(entry).toContain('import "./overview-page-polish.css";');
    expect(entry.indexOf('import "./targeted-workspace-enhancements.css";'))
      .toBeLessThan(entry.indexOf('import "./overview-page-polish.css";'));
  });

  it("keeps interactive Overview controls keyboard-visible and phone-sized", () => {
    expect(overview).toContain(".cmi-dashboard-metric > button:focus-visible");
    expect(overview).toContain(".cmi-dashboard-access > summary:focus-visible");
    expect(overview).toContain("min-height: 44px");
    expect(overview).toContain("grid-template-columns: minmax(0, 1fr) 44px");
    expect(overview).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("improves Overview text sizing without introducing a new dashboard layout", () => {
    expect(overview).toContain(".cmi-dashboard-contact-activity-copy small");
    expect(overview).toContain(".cmi-dashboard-assignment-stats small");
    expect(overview).toContain("font-size: 12px");
    expect(overview).not.toContain("cmi-dashboard-replacement");
  });
});
