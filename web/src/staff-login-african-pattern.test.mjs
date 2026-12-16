import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(new URL("./components/StaffLogin.tsx", import.meta.url), "utf8");
const stylesheet = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");

describe("PCG Missions full-bleed staff login redesign", () => {
  it("uses the uploaded image as a full-page canvas and removes the old split composition", () => {
    expect(login).toContain('className="pcg-auth-content"');
    expect(login).not.toContain('className="pcg-auth-visual"');
    expect(login).not.toContain('className="pcg-auth-card"');
    expect(login).not.toContain('className="pcg-auth-globe"');
    expect(stylesheet).toContain('url("/login-background.webp.jpg")');
    expect(stylesheet).toContain("background-size: cover");
    expect(stylesheet).toContain(".pcg-auth-layout");
    expect(stylesheet).not.toContain(".pcg-auth-visual");
    expect(stylesheet).not.toContain(".pcg-auth-globe");
  });

  it("keeps sign-in and every account recovery control available", () => {
    expect(login).toContain('aria-label="Staff sign in"');
    expect(login).toContain('className="pcg-auth-form staff-login-auth-form"');
    expect(login).toContain("Forgot password?");
    expect(login).toContain("Send reset request");
    expect(login).toContain("Back to sign in");
    expect(login).toContain("Run connection diagnostics");
    expect(login).toContain("Visit public site");
  });

  it("preserves the approved dark palette and blue primary action", () => {
    expect(stylesheet).toContain('html[data-theme="dark"] .pcg-auth{');
    expect(stylesheet).toContain("--auth-bg: #000000");
    expect(stylesheet).toContain("--auth-primary: #3B82F6");
    expect(stylesheet).toContain("--auth-on-primary: #000000");
  });

  it("keeps the background image and form usable on small screens", () => {
    expect(stylesheet).toContain("@media (max-width: 700px)");
    expect(stylesheet).toContain("background-position: 58% center");
    expect(stylesheet).toContain("env(safe-area-inset-bottom)");
    expect(stylesheet).toContain(".pcg-auth-content { width: min(100%, 440px); }");
  });

  it("respects reduced-motion and high-contrast preferences", () => {
    expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
    expect(stylesheet).toContain("@media (forced-colors: active)");
  });
});
