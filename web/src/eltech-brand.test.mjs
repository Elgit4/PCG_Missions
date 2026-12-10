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
    expect(workspace).toContain("<ElTechWordmark />");
    expect(workspace).not.toContain("<ElTechWordmark onDark />");
    expect(workspace).not.toContain("Powered by ElTech");
  });

  it("forces a visible dark mark on light surfaces and white on dark surfaces", () => {
    expect(styles).toContain(".pcg-auth .pcg-auth-footer .pcg-auth-footer-wordmark path");
    expect(styles).toContain("fill: #111827 !important;");
    expect(styles).toContain('html[data-theme="dark"] .pcg-auth .pcg-auth-footer .pcg-auth-footer-wordmark path');
    expect(styles).toContain("fill: #FFFFFF !important;");
    expect(styles).toContain(".cmi-sidebar-attribution-powered .eltech-wordmark path");
    expect(styles).toContain("html[data-theme=\"dark\"] .cmi-sidebar-attribution-powered .eltech-wordmark path");
    expect(styles).toContain(".eltech-wordmark--on-dark path");
  });

  it("uses compact dimensions across desktop, mobile and narrow phones", () => {
    expect(styles).toContain("width: 72px;");
    expect(styles).toContain("height: 16px;");
    expect(styles).toContain("width: 68px;");
    expect(styles).toContain("height: 15px;");
    expect(styles).toContain("width: 64px;");
    expect(styles).toContain("height: 14px;");
    expect(styles).toContain("@media (max-width: 560px)");
    expect(styles).toContain("@media (max-width: 360px)");
  });
});
