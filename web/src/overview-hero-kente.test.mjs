import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const banner = readFileSync(new URL("../public/patterns/pcg-overview-kente-banner.svg", import.meta.url), "utf8");
const darkBanner = readFileSync(new URL("../public/patterns/pcg-overview-kente-banner-dark.svg", import.meta.url), "utf8");
const stylesheet = readFileSync(new URL("./overview-hero-kente.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");

describe("PCG Missions overview Kente banner", () => {
  it("uses a compact horizontal textile strip above the welcome content", () => {
    expect(stylesheet).toContain(".cmi-dashboard .cmi-dashboard-hero::before");
    expect(stylesheet).toContain("background-repeat: repeat-x");
    expect(stylesheet).toContain("height: 58px");
    expect(stylesheet).toContain("padding-top: 88px");
    expect(stylesheet).toContain("background-size: auto 100%");
    expect(stylesheet).toContain("overflow: hidden");
    expect(stylesheet).toContain(".cmi-dashboard .cmi-dashboard-hero > *");
  });

  it("uses the warm Ghanaian Kente palette in light mode without purple", () => {
    for (const colour of ["#173B2F", "#174A40", "#203B49", "#8A3A32", "#1A554E", "#D7AD4B", "#F2E4BE", "#B84939"]) {
      expect(banner).toContain(colour);
    }
    expect(banner).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9/i);
    expect(banner).toContain("Kente-inspired horizontal textile band");
  });

  it("uses a restrained charcoal, forest, antique-gold and ivory palette in dark mode", () => {
    expect(stylesheet).toContain('html[data-theme="dark"]');
    expect(stylesheet).toContain('--cmi-overview-banner-art: url("/patterns/pcg-overview-kente-banner-dark.svg?v=1")');
    expect(stylesheet).toContain("--cmi-overview-banner-edge: #B49A67");
    expect(stylesheet).toContain("--cmi-overview-banner-shadow: 0 2px 0 #A98F5D");
    for (const colour of ["#111713", "#293B30", "#202D28", "#34362D", "#26372D", "#B49A67", "#D5CBB5", "#77745F"]) {
      expect(darkBanner).toContain(colour);
    }
    expect(darkBanner).toContain("M60 14 94 48 60 82 26 48Z");
    expect(darkBanner).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9|#f0c15a|#fff0d3|#e06a46|#176044|#174a5a|#74362d|#14574b/i);
  });

  it("retains the geometric diamond and woven-check details in both themes", () => {
    for (const artwork of [banner, darkBanner]) {
      expect(artwork).toContain("M60 14 94 48 60 82 26 48Z");
      expect(artwork).toContain("M180 20 208 48 180 76 152 48Z");
      expect(artwork).toContain("M300 14 334 48 300 82 266 48Z");
      expect(artwork).toContain("M420 14 454 48 420 82 386 48Z");
      expect(artwork).toContain("M122 8H238V88H122Z");
    }
  });


  it("renders both themes as outline-only artwork over their solid theme base", () => {
    for (const artwork of [banner, darkBanner]) {
      const foreground = artwork.replace(/<rect width="480" height="96" fill="#[0-9A-Fa-f]{6}"[^>]*>/, "");
      expect(foreground).not.toMatch(/fill="#[0-9A-Fa-f]{6}"/i);
      expect(foreground).toContain('fill="none"');
      expect(foreground).toContain('stroke-width="1.6"');
      expect(artwork).toMatch(/<rect width="480" height="96" fill="#[0-9A-Fa-f]{6}"[^>]*>/);
    }
  });

  it("keeps the banner compact and responsive on phones", () => {
    expect(stylesheet).toContain("@media (max-width: 760px)");
    expect(stylesheet).toContain("@media (max-width: 480px)");
    expect(stylesheet).toContain("@media (max-width: 390px)");
    expect(stylesheet).toContain("height: 46px");
    expect(stylesheet).toContain("height: 40px");
    expect(stylesheet).toContain("padding: 64px 13px 16px");
  });

  it("loads after the existing desktop, mobile and dark-mode styles", () => {
    expect(entry).toContain('import "./overview-hero-kente.css";');
    expect(entry.indexOf('import "./overview-hero-kente.css";')).toBeGreaterThan(
      entry.indexOf('import "./dark-mode-contrast-mobile-final.css";'),
    );
  });
});
