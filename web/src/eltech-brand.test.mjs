import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(new URL("./components/StaffLogin.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("./components/StaffWorkspace.tsx", import.meta.url), "utf8");
const component = readFileSync(new URL("./components/ElTechWordmark.tsx", import.meta.url), "utf8");
const logo = readFileSync(new URL("../public/brand/eltech-wordmark.svg", import.meta.url), "utf8");
const styles = readFileSync(new URL("./eltech-brand.css", import.meta.url), "utf8");

describe("ElTech partner wordmark", () => {
  it("uses the supplied outlined lightning-E ELTECH artwork as a scalable vector asset", () => {
    expect(logo).toContain('viewBox="0 0 442 95"');
    expect(logo).toContain('fill-rule="evenodd"');
    expect(logo).toContain("M78 43");
    expect(logo).not.toContain("<image");
    expect(component).toContain('/brand/eltech-wordmark.svg');
    expect(component).toContain('alt="ElTech"');
  });

  it("keeps the PCG Missions sign-in identity and adds the wordmark as its partner attribution", () => {
    expect(login).toContain('className="pcg-auth-footer-attribution"');
    expect(login).toContain("PCG Missions · Powered by");
    expect(login).toContain('<ElTechWordmark className="pcg-auth-footer-wordmark" />');
    expect(login).not.toContain("Powered by ElTech");
  });

  it("keeps the PCG Missions sidebar identity and uses the white wordmark on its dark surface", () => {
    expect(workspace).toContain("PCG Missions · Staff operations");
    expect(workspace).toContain('className="cmi-sidebar-attribution-powered"');
    expect(workspace).toContain("<ElTechWordmark onDark />");
    expect(workspace).not.toContain("Powered by ElTech");
  });

  it("switches the sign-in wordmark for the selected theme and scales on mobile", () => {
    expect(styles).toContain('html[data-theme="dark"] .pcg-auth-footer-wordmark');
    expect(styles).toContain(".eltech-wordmark--on-dark");
    expect(styles).toContain("@media (max-width: 560px)");
    expect(styles).toContain("@media (max-width: 360px)");
    expect(styles).toContain(".eltech-wordmark {");
    expect(styles).toContain("width: 80px;");
    expect(styles).toContain("height: auto;");
    expect(styles).toContain(".cmi-sidebar-attribution-powered .eltech-wordmark");
  });
});
