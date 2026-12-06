import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");

describe("PCG Missions staff login card palette", () => {
  it("uses a warm ivory card and a restrained earthy light palette", () => {
    expect(css).toContain("--auth-bg: #f5f2ea");
    expect(css).toContain("--auth-surface: #fffdf7");
    expect(css).toContain("--auth-card-border: #e4d7c0");
    expect(css).toContain("--auth-crest-bg: #f2ead8");
    expect(css).toContain("--auth-primary: #274d38");
    expect(css).toContain("--auth-primary-hover: #1d402e");
    expect(css).toContain("--auth-link: #41664f");
  });

  it("visually separates the login card, crest and input controls", () => {
    expect(css).toMatch(/\.pcg-auth-card\s*\{[^}]*background:\s*var\(--auth-surface\)/s);
    expect(css).toMatch(/\.pcg-auth-crest\s*\{[^}]*background:\s*var\(--auth-crest-bg\)/s);
    expect(css).toMatch(/\.pcg-auth input\.pcg-auth-input\s*\{[^}]*background:\s*var\(--auth-control-bg\)/s);
    expect(css).toContain("0 22px 58px rgba(64, 49, 26, .13)");
  });

  it("uses separate accessible-looking success and error surfaces", () => {
    expect(css).toContain("--auth-error-bg: #faece9");
    expect(css).toContain("--auth-error-text: #842f32");
    expect(css).toContain("--auth-notice-bg: #eaf2e7");
    expect(css).toContain("--auth-notice-text: #285a3b");
  });

  it("retains the black-mode visual system while giving cards an earthy charcoal surface", () => {
    expect(css).toContain("html[data-theme=\"dark\"] .pcg-auth {");
    expect(css).toContain("--auth-bg: #090e0b");
    expect(css).toContain("--auth-surface: #151c17");
    expect(css).toContain("--auth-control-bg: #101712");
    expect(css).toContain("--auth-crest-bg: #202a21");
    expect(css).toContain("--auth-primary: #3B82F6");
    expect(css).toContain("--auth-on-primary: #000000");
    expect(css).toContain("html[data-theme=\"dark\"] .pcg-auth-card");
  });

  it("keeps the focus state visible and honours reduced motion", () => {
    expect(css).toContain("--auth-focus: #66876a");
    expect(css).toContain("--auth-focus: #a3c28e");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("transition: none");
  });
});
