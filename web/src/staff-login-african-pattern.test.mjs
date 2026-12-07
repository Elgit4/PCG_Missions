import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");
const lightPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente.svg", import.meta.url), "utf8");
const darkPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente-dark.svg", import.meta.url), "utf8");

describe("PCG Missions African-inspired staff login background", () => {
  it("uses the Kente-inspired repeat as a decorative layer behind the login content", () => {
    expect(stylesheet).toContain(".pcg-auth::before");
    expect(stylesheet).toContain('background-image: url("/patterns/pcg-ghana-kente.svg?v=1")');
    expect(stylesheet).toMatch(/\.pcg-auth\s*\{[^}]*isolation:\s*isolate/s);
    expect(stylesheet).toMatch(/\.pcg-auth::before\s*\{[^}]*z-index:\s*-1/s);
    expect(stylesheet).toMatch(/\.pcg-auth::before\s*\{[^}]*pointer-events:\s*none/s);
  });

  it("keeps the pattern restrained and repeatable", () => {
    expect(stylesheet).toContain("background-repeat: repeat");
    expect(stylesheet).toContain("background-size: 240px 240px");
    expect(stylesheet).toMatch(/opacity:\s*\.84/);
    expect(lightPattern).toContain("Kente-inspired geometric textile pattern");
    expect(lightPattern).toContain("#967346");
    expect(lightPattern).toContain("#4f7968");
    expect(lightPattern).toContain("#b46b62");
    expect(lightPattern).toContain('opacity=".26"');
    expect(lightPattern).toContain('opacity=".23"');
  });

  it("provides a separate low-contrast pattern for the black dark-mode canvas", () => {
    expect(stylesheet).toContain('background-image: url("/patterns/pcg-ghana-kente-dark.svg?v=1")');
    expect(stylesheet).toMatch(/html\[data-theme="dark"\] \.pcg-auth::before\s*\{[^}]*opacity:\s*\.76/s);
    expect(darkPattern).toContain("Kente-inspired geometric textile pattern");
    expect(darkPattern).toContain("#d0b47c");
    expect(darkPattern).toContain("#83aa96");
    expect(darkPattern).toContain("#d58d83");
    expect(darkPattern).toContain('opacity=".24"');
    expect(darkPattern).toContain('opacity=".21"');
  });

  it("respects reduced-transparency and forced-colors preferences", () => {
    expect(stylesheet).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(stylesheet).toMatch(/prefers-reduced-transparency: reduce\)[\s\S]*?opacity:\s*\.96/);
    expect(stylesheet).toContain("@media (forced-colors: active)");
    expect(stylesheet).toContain("background-image: none");
  });
});
