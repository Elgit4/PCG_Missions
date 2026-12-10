import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const login = readFileSync(new URL("./components/StaffLogin.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("./components/StaffWorkspace.tsx", import.meta.url), "utf8");
const component = readFileSync(new URL("./components/ElTechWordmark.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("./eltech-brand.css", import.meta.url), "utf8");

describe("ElTech partner wordmark", () => {
  it("renders the supplied outlined lightning-E artwork as an inline scalable vector", () => {
    expect(component).toContain('viewBox="0 0 442 95"');
    expect(component).toContain("M78 43");
    expect(component).toContain('fill="currentColor"');
    expect(component).toContain('aria-label="ElTech"');
    expect(component).not.toContain("/brand/eltech-wordmark.svg");
    expect(component).not.toContain("<img");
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

  it("uses explicit light and dark foregrounds and readable responsive dimensions", () => {
    expect(styles).toContain("color: #111827;");
    expect(styles).toContain(".eltech-wordmark--on-dark");
    expect(styles).toContain("color: #F8FAFC;");
    expect(styles).toContain('html:not([data-theme="dark"]) .pcg-auth .pcg-auth-footer .pcg-auth-footer-wordmark');
    expect(styles).toContain('html[data-theme="dark"] .pcg-auth .pcg-auth-footer .pcg-auth-footer-wordmark');
    expect(styles).toContain("color: #111827 !important;");
    expect(styles).toContain("color: #F8FAFC !important;");
    expect(styles).toContain("The workspace sidebar is navy in both themes");
    expect(styles).toContain("width: 92px;");
    expect(styles).toContain("height: 20px;");
    expect(styles).toContain("@media (max-width: 560px)");
    expect(styles).toContain("@media (max-width: 360px)");
  });
});
