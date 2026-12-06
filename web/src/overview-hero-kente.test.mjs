import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const banner = readFileSync(new URL("../public/patterns/pcg-overview-kente-banner.svg", import.meta.url), "utf8");
const stylesheet = readFileSync(new URL("./overview-hero-kente.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");

describe("PCG Missions overview Kente banner", () => {
  it("uses a compact horizontal textile strip above the welcome content", () => {
    expect(stylesheet).toContain(".cmi-dashboard .cmi-dashboard-hero::before");
    expect(stylesheet).toContain('background-image: url("/patterns/pcg-overview-kente-banner.svg")');
    expect(stylesheet).toContain("background-repeat: repeat-x");
    expect(stylesheet).toContain("height: 64px");
    expect(stylesheet).toContain("padding-top: 94px");
    expect(stylesheet).toContain("background-size: auto 100%");
    expect(stylesheet).toContain("overflow: hidden");
    expect(stylesheet).toContain(".cmi-dashboard .cmi-dashboard-hero > *");
  });

  it("uses a professional Kente-inspired palette without purple", () => {
    for (const colour of ["#173B2F", "#174A40", "#203B49", "#8A3A32", "#1A554E", "#D7AD4B", "#F2E4BE", "#B84939"]) {
      expect(banner).toContain(colour);
    }
    expect(banner).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9/i);
    expect(banner).toContain("Kente-inspired horizontal textile band");
  });

  it("retains the smaller geometric diamond and woven-check details", () => {
    expect(banner).toContain("M60 14 94 48 60 82 26 48Z");
    expect(banner).toContain("M180 20 208 48 180 76 152 48Z");
    expect(banner).toContain("M300 14 334 48 300 82 266 48Z");
    expect(banner).toContain("M420 14 454 48 420 82 386 48Z");
    expect(banner).toContain("M122 8H238V88H122Z");
  });

  it("keeps the banner compact and responsive on phones", () => {
    expect(stylesheet).toContain("@media (max-width: 760px)");
    expect(stylesheet).toContain("@media (max-width: 480px)");
    expect(stylesheet).toContain("@media (max-width: 390px)");
    expect(stylesheet).toContain("height: 52px");
    expect(stylesheet).toContain("height: 46px");
    expect(stylesheet).toContain("padding: 70px 13px 16px");
  });

  it("loads after the existing desktop, mobile and dark-mode styles", () => {
    expect(entry).toContain('import "./overview-hero-kente.css";');
    expect(entry.indexOf('import "./overview-hero-kente.css";')).toBeGreaterThan(
      entry.indexOf('import "./dark-mode-contrast-mobile-final.css";'),
    );
  });
});
