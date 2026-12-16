import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(new URL("./components/StaffLogin.tsx", import.meta.url), "utf8");
const stylesheet = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");

describe("PCG Missions globe-network staff login redesign", () => {
  it("replaces the repeating textile background with the ministry globe visual", () => {
    expect(login).toContain('className="pcg-auth-visual"');
    expect(login).toContain('className="pcg-auth-globe"');
    expect(login).toContain("ONE MISSION · MANY HANDS");
    expect(stylesheet).toContain(".pcg-auth-visual");
    expect(stylesheet).toContain(".pcg-auth-globe");
    expect(stylesheet).not.toContain("pcg-ghana-kente");
    expect(stylesheet).not.toContain(".pcg-auth::before");
  });

  it("keeps the sign-in form and account recovery controls in the left panel", () => {
    expect(login).toContain('aria-label="Staff sign in"');
    expect(login).toContain('className="pcg-auth-form staff-login-auth-form"');
    expect(login).toContain("Forgot password?");
    expect(login).toContain("Run connection diagnostics");
    expect(login).toContain("Visit public site");
  });

  it("preserves the dark workspace palette and readable blue primary action", () => {
    expect(stylesheet).toContain('html[data-theme="dark"] .pcg-auth{');
    expect(stylesheet).toContain("--auth-bg: #000000");
    expect(stylesheet).toContain("--auth-surface: #101010");
    expect(stylesheet).toContain("--auth-primary: #3B82F6");
    expect(stylesheet).toContain("--auth-on-primary: #000000");
  });

  it("keeps the globe visible above the form on mobile without covering controls", () => {
    expect(stylesheet).toMatch(/@media\s*\(max-width:\s*700px\)/);
    expect(stylesheet).toMatch(/\.pcg-auth-visual\s*\{[^}]*position:\s*absolute/s);
    expect(stylesheet).toMatch(/\.pcg-auth-globe\s*\{[^}]*width:\s*390px/s);
    expect(stylesheet).toMatch(/\.pcg-auth-center\s*\{[^}]*padding:\s*clamp\(185px/s);
  });

  it("respects reduced-motion and high-contrast preferences", () => {
    expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
    expect(stylesheet).toContain("@media (forced-colors: active)");
    expect(stylesheet).toContain(".pcg-auth-globe { display: none; }");
  });
});
