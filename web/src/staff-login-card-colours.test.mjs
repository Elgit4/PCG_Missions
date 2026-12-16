import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");

describe("PCG Missions full-bleed staff login visual system", () => {
  it("uses the uploaded page background with a dark contrast overlay and no form card", () => {
    expect(css).toContain("--auth-bg: #071321");
    expect(css).toContain('url("/login-background.webp.jpg")');
    expect(css).toContain("background-size: cover");
    expect(css).toContain("--auth-text: #f8fafc");
    expect(css).toContain("--auth-primary: #3b82f6");
    expect(css).not.toContain(".pcg-auth-card");
    expect(css).not.toContain("box-shadow: 0 22px 60px");
  });

  it("keeps errors, success notices and focus states distinct over the image", () => {
    expect(css).toContain("--auth-error-bg: rgba(83, 18, 30, .88)");
    expect(css).toContain("--auth-error-text: #ffe4e8");
    expect(css).toContain("--auth-notice-bg: rgba(19, 43, 69, .88)");
    expect(css).toContain("--auth-notice-text: #e5f0ff");
    expect(css).toContain("--auth-focus: #93c5fd");
  });

  it("uses the approved black and charcoal dark-mode palette with a blue primary action", () => {
    expect(css).toContain('html[data-theme="dark"] .pcg-auth{');
    expect(css).toContain("--auth-bg: #000000");
    expect(css).toContain("--auth-surface: rgba(0, 0, 0, .58)");
    expect(css).toContain("--auth-primary: #3B82F6");
    expect(css).toContain("--auth-on-primary: #000000");
    expect(css).not.toContain('html[data-theme="dark"] .pcg-auth-card');
  });

  it("retains reduced-motion and forced-colour support", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("transition: none");
  });
});
