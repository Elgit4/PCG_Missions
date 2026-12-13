import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");
const lightPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente.svg", import.meta.url), "utf8");
const darkPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente-dark.svg", import.meta.url), "utf8");

describe("PCG Missions African-inspired staff login background", () => {
  it("uses the versioned Kente repeat as a decorative layer behind the login content", () => {
    expect(stylesheet).toContain(".pcg-auth::before");
    expect(stylesheet).toContain('background-image: url("/patterns/pcg-ghana-kente.svg?v=2")');
    expect(stylesheet).toMatch(/\.pcg-auth\s*\{[^}]*isolation:\s*isolate/s);
    expect(stylesheet).toMatch(/\.pcg-auth::before\s*\{[^}]*z-index:\s*-1/s);
    expect(stylesheet).toMatch(/\.pcg-auth::before\s*\{[^}]*pointer-events:\s*none/s);
  });

  it("keeps the enhanced light pattern visible and repeatable", () => {
    expect(stylesheet).toContain("background-repeat: repeat");
    expect(stylesheet).toContain("background-size: 240px 240px");
    expect(stylesheet).toMatch(/opacity:\s*\.84/);
    expect(lightPattern).toContain("Ghanaian Kente-inspired woven geometry");
    expect(lightPattern).toContain("#8F6B37");
    expect(lightPattern).toContain("#4D7058");
    expect(lightPattern).toContain("#A65349");
    expect(lightPattern).toContain('opacity=".52"');
  });

  it("provides a monochrome outline pattern for dark mode", () => {
    expect(stylesheet).toContain('background-image: url("/patterns/pcg-ghana-kente-dark.svg?v=2")');
    expect(stylesheet).toMatch(/html\[data-theme="dark"\] \.pcg-auth::before\s*\{[^}]*opacity:\s*\.76/s);
    expect(darkPattern).toContain("dark monochrome woven outline pattern");
    expect(darkPattern).toContain('stroke="#D0B98D"');
    expect(darkPattern).not.toContain("<path fill=");
  });

  it("respects reduced-transparency and forced-colors preferences", () => {
    expect(stylesheet).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(stylesheet).toMatch(/prefers-reduced-transparency: reduce\)[\s\S]*?opacity:\s*\.96/);
    expect(stylesheet).toContain("@media (forced-colors: active)");
    expect(stylesheet).toContain("background-image: none");
  });
});
