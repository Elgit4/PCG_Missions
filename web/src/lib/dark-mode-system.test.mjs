import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readText = (url) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");

const dark = readText(new URL("../dark-mode-black.css", import.meta.url), "utf8");
const staffLogin = readText(new URL("../components/StaffLogin.css", import.meta.url), "utf8");
const frontend = readText(new URL("../frontend-system.css", import.meta.url), "utf8");
const layout = readText(new URL("../workspace-layout-polish.css", import.meta.url), "utf8");
const visitor = readText(new URL("../components/PublicVisitorSite.css", import.meta.url), "utf8");
const production = readText(new URL("../../production.css", import.meta.url), "utf8");
const productionPolish = readText(new URL("../production-polish.css", import.meta.url), "utf8");
const loginSimplification = readText(new URL("../login-simplification.css", import.meta.url), "utf8");
const mobileStability = readText(new URL("../mobile-workspace-stability.css", import.meta.url), "utf8");

function rootTokens(css) {
  return css.match(/html\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
}

function token(block, name) {
  return block.match(new RegExp("--" + name + ":\\s*([^;]+);"))?.[1]?.trim() ?? null;
}

describe("unified dark-mode colour contract", () => {
  const root = rootTokens(dark);

  it("defines the approved canonical palette", () => {
    expect(token(root, "cmi-page")).toBe("#000000");
    expect(token(root, "cmi-surface")).toBe("#121212");
    expect(token(root, "cmi-text")).toBe("#F8FAFC");
    expect(token(root, "cmi-muted")).toBe("rgba(248, 250, 252, 0.65)");
    expect(token(root, "cmi-border")).toBe("rgba(255, 255, 255, 0.12)");
    expect(token(root, "cmi-primary")).toBe("#3B82F6");
    expect(token(root, "cmi-danger")).toBe("#EF4444");
    expect(token(root, "cmi-brand-accent")).toBe("var(--cmi-primary)");
    expect(token(root, "cmi-brand-soft")).toBe("var(--cmi-primary-soft)");
    expect(token(root, "cmi-loader-accent")).toBe("var(--cmi-primary)");
    expect(token(root, "cmi-red")).toBe("var(--cmi-danger)");
    expect(token(root, "cmi-control-border")).toBe("var(--cmi-border)");
    expect(token(root, "cmi-focus-ring")).toBe("rgba(59, 130, 246, 0.32)");
    expect(token(root, "cmi-shadow-soft")).toContain("rgb(0 0 0 / 22%)");
  });

  it("maps legacy neutral aliases to the canonical roles", () => {
    expect(token(root, "canvas")).toBe("var(--cmi-page)");
    expect(token(root, "paper")).toBe("var(--cmi-surface)");
    expect(token(root, "surface")).toBe("var(--cmi-surface)");
    expect(token(root, "surface-soft")).toBe("var(--cmi-surface)");
  });

  it("uses black foreground for blue primary actions", () => {
    const buttonRule = dark.match(/html\[data-theme="dark"\]\s*\.cmi-button-primary,[\s\S]*?\n\}/)?.[0] ?? "";
    expect(buttonRule).toContain("color: #000000");
    expect(buttonRule).not.toContain("color: #FFFFFF");
  });


  it("uses crimson only for destructive actions with an accessible foreground", () => {
    const dangerButton = dark.match(/html\[data-theme="dark"\]\s*\.cmi-button-danger,[\s\S]*?\n\}/)?.[0] ?? "";
    expect(dangerButton).toContain("background: #EF4444");
    expect(dangerButton).toContain("color: #000000");
  });

  it("uses only the black canvas and charcoal neutral surfaces", () => {
    expect(dark).not.toMatch(/#(?:090D16|111827|172554|191919|202f49|202f4b|202f52|263754|1c2d4d|0f172a)\b/i);
    expect(frontend).not.toMatch(/html\[data-theme="dark"\]\s*\{[\s\S]{0,600}--cmi-page:\s*#(?:090D16|111827|172554)/i);
    expect(layout).not.toMatch(/html\[data-theme="dark"\][\s\S]{0,900}(?:#202f(?:49|4b|52)|#102a56|#0b1f4d|linear-gradient)/i);
  });

  it("does not use class-substring selectors to assign dark surfaces", () => {
    expect(dark).not.toMatch(/\[class\*="(?:panel|card|modal|dialog|drawer|popover|dropdown|menu|table-wrap|form-section)/i);
  });


  it("maps legacy production dark overrides to the shared semantic palette", () => {
    const stylesheets = [production, productionPolish, loginSimplification, mobileStability];
    const darkRules = stylesheets.flatMap((stylesheet) =>
      [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((match) => /html\[data-theme=["']dark["']\]/.test(match[1]))
    );
    const darkStyles = darkRules.map((match) => match[2]).join("\n");
    expect(darkStyles).not.toMatch(/linear-gradient\(/i);
    expect(darkStyles).not.toMatch(/#(?!000000\b)[0-9a-f]{3,8}\b/i);
    const activeNavigation = darkRules.find((match) => /\.cmi-nav button\.active/.test(match[1]));
    expect(activeNavigation?.[2]).toContain("var(--cmi-primary)");
  });


  it("keeps staff navigation, tabs and primary actions blue rather than crimson", () => {
    const stylesheets = [production, productionPolish, loginSimplification, mobileStability];
    const darkRules = stylesheets.flatMap((stylesheet) =>
      [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((match) => /html\[data-theme=["']dark["']\]/.test(match[1]))
    );
    const brandSelectors = /cmi-nav button\.active|cmi-operations-tabs button\.active|cmi-structure-tabs button\.active|cmi-mobile-nav-items button\.active|cmi-mobile-more button\.active|cmi-structure-index-card\.active|cmi-button-primary|staff-login-aside-content h1 em/;
    const brandRules = darkRules.filter((match) => brandSelectors.test(match[1]));
    expect(brandRules.length).toBeGreaterThan(0);
    for (const rule of brandRules) {
      expect(rule[2]).not.toContain("var(--cmi-danger)");
    }
    const primaryButton = brandRules.find((rule) => /cmi-button-primary/.test(rule[1]));
    expect(primaryButton?.[2]).toContain("var(--cmi-primary)");
    expect(primaryButton?.[2]).toContain("#000000");
  });

  it("keeps the dark staff login primary action blue with black text and icons", () => {
    expect(dark).toContain(`html[data-theme="dark"] .staff-login-page-simple .staff-login-submit {
  background: var(--cmi-primary);
  border-color: var(--cmi-primary);
  color: #000000;
}`);
    expect(dark).toContain(`html[data-theme="dark"] .staff-login-page-simple .staff-login-submit svg {
  color: #000000;
}`);
    expect(dark).toContain(`html[data-theme="dark"] .staff-login-page-simple .staff-login-auth-form button[type="submit"] {
  background: var(--cmi-primary);
  border-color: var(--cmi-primary);
  color: #000000;
}`);
    expect(dark).toContain(`html[data-theme="dark"] .staff-login-page-simple .staff-login-auth-form button[type="submit"] svg {
  color: #000000;
}`);
  });

  it("keeps the actual StaffLogin dark submit action on the approved blue palette", () => {
    const darkLogin = staffLogin.split('html[data-theme="dark"] .pcg-auth{')[1]?.split("}")[0] ?? "";
    expect(token(darkLogin, "auth-primary")).toBe("#3B82F6");
    expect(token(darkLogin, "auth-primary-hover")).toBe("#60A5FA");
    expect(token(darkLogin, "auth-on-primary")).toBe("#000000");
    expect(darkLogin).not.toContain("#d7e7f7");
    expect(darkLogin).not.toContain("#10243a");
  });

  it("maps the public visitor dark palette to shared tokens", () => {
    const publicDark = visitor.match(/html\[data-theme="dark"\]\s+\.visitor-site\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(publicDark).toContain("--visitor-bg: var(--cmi-page)");
    expect(publicDark).toContain("--visitor-surface: var(--cmi-surface)");
    expect(publicDark).toContain("--visitor-ink: var(--cmi-text)");
    expect(publicDark).toContain("--visitor-brand: var(--cmi-primary)");
    expect(publicDark).toContain("--visitor-red: var(--cmi-danger)");
  });


  it("keeps public primary-action icons black on the blue fill", () => {
    const iconRule = visitor.match(/html\[data-theme="dark"\]\s*\.visitor-site \.visitor-header-cta svg,[\s\S]*?\n\}/)?.[0] ?? "";
    expect(iconRule).toContain("color: #000000");
    expect(iconRule).toContain(".visitor-primary-action svg");
  });

  it("uses blue, not crimson, for public visitor primary actions", () => {
    const publicDark = visitor.match(/html\[data-theme="dark"\]\s+\.visitor-site\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(publicDark).toContain("--visitor-brand: var(--cmi-primary)");
    expect(publicDark).not.toContain("--visitor-brand: #60A5FA");
    expect(publicDark).not.toContain("--visitor-red: #F87171");
  });
});
