import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");

describe("PCG Missions staff login visual system", () => {
  it("uses a calm neutral light canvas and a distinct readable form surface", () => {
    expect(css).toContain("--auth-bg: #f4f6f9");
    expect(css).toContain("--auth-surface: #ffffff");
    expect(css).toContain("--auth-text: #142033");
    expect(css).toContain("--auth-primary: #245da8");
    expect(css).toContain("--auth-link: #245da8");
    expect(css).toMatch(/\.pcg-auth-card\s*\{[^}]*background:\s*var\(--auth-surface\)/s);
    expect(css).toContain("0 22px 60px rgba(13, 27, 46, .09)");
  });

  it("keeps errors, success notices and focus states distinct", () => {
    expect(css).toContain("--auth-error-bg: #fff0f1");
    expect(css).toContain("--auth-error-text: #982b3b");
    expect(css).toContain("--auth-notice-bg: #edf7f1");
    expect(css).toContain("--auth-notice-text: #17613f");
    expect(css).toContain("--auth-focus: #4b91e2");
  });

  it("uses the approved black and charcoal dark-mode palette with a blue primary action", () => {
    expect(css).toContain('html[data-theme="dark"] .pcg-auth {');
    expect(css).toContain("--auth-bg: #000000");
    expect(css).toContain("--auth-surface: #101010");
    expect(css).toContain("--auth-primary: #3b82f6");
    expect(css).toContain("--auth-on-primary: #000000");
    expect(css).toContain('html[data-theme="dark"] .pcg-auth-card');
  });

  it("retains reduced-motion and forced-colour support", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("transition: none");
  });
});
