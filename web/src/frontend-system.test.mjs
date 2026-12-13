import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./frontend-system.css", import.meta.url), "utf8");
const polishCss = readFileSync(new URL("./production-polish.css", import.meta.url), "utf8");
const darkCss = readFileSync(new URL("./dark-mode-black.css", import.meta.url), "utf8");
const layoutCss = readFileSync(new URL("./workspace-layout-polish.css", import.meta.url), "utf8");
const publicCss = readFileSync(new URL("./components/PublicVisitorSite.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const finalUiCss = readFileSync(new URL("./dark-mode-contrast-mobile-final.css", import.meta.url), "utf8");
const mobileMetricsCss = readFileSync(new URL("./mobile-overview-metrics.css", import.meta.url), "utf8");
const designCss = readFileSync(new URL("./professional-design-system.css", import.meta.url), "utf8");
const lightPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente.svg", import.meta.url), "utf8");
const darkPattern = readFileSync(new URL("../public/patterns/pcg-ghana-kente-dark.svg", import.meta.url), "utf8");

function token(block, name) {
  return block.match(new RegExp("--" + name + ":\\s*(#[0-9a-f]{6}|rgba?\\([^;]+\\))", "i"))?.[1] ?? null;
}

function luminance(hex) {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrast(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function composite(foreground, background) {
  if (foreground.startsWith("#")) return foreground;
  const [, r, g, b, alpha] = foreground.match(/rgba?\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/) ?? [];
  if (r === undefined) throw new Error("Unsupported colour token: " + foreground);
  const bg = [1, 3, 5].map((index) => parseInt(background.slice(index, index + 2), 16));
  const values = [Number(r), Number(g), Number(b)].map((channel, i) => Math.round(channel * Number(alpha) + bg[i] * (1 - Number(alpha))));
  return "#" + values.map((value) => value.toString(16).padStart(2, "0")).join("");
}

// Preview-only stylesheet precedence verification for the restored workspace layer.
describe("PCG frontend system", () => {
  const light = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const dark = darkCss.match(/html\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

  it("provides the shared font stack, responsive staff shell and touch-sized controls", () => {
    expect(css).toContain('"Inter Variable"');
    expect(css).not.toContain('"DM Sans Variable"');
    expect(css).not.toContain('"Bricolage Grotesque Variable"');
    expect(css).toContain("grid-template-columns: 264px minmax(0, 1fr)");
    expect(css).toContain("@media (max-width: 760px)");
    expect(css).toMatch(/min-height:\s*44px/);
  });

  it("defines the shared copy token only in the canonical frontend system", () => {
    expect(token(light, "cmi-copy")).toBe("#42536a");
    expect(polishCss).not.toMatch(/--cmi-copy\\s*:/);
  });

  it("keeps light-mode normal and secondary copy at WCAG AA contrast", () => {
    const ink = token(light, "cmi-ink");
    const copy = token(light, "cmi-copy");
    const copySoft = token(light, "cmi-copy-soft");
    expect(ink).toBeTruthy();
    expect(copy).toBeTruthy();
    expect(copySoft).toBeTruthy();
    expect(contrast(ink, "#ffffff")).toBeGreaterThanOrEqual(7);
    expect(contrast(copy, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(copySoft, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps dark-mode normal and secondary copy at WCAG AA contrast", () => {
    const ink = token(dark, "cmi-text");
    const copy = token(dark, "cmi-text");
    const copySoft = token(dark, "cmi-muted");
    expect(ink).toBe("#F8FAFC");
    expect(copy).toBe("#F8FAFC");
    expect(copySoft).toBe("rgba(248, 250, 252, 0.65)");
    expect(contrast(ink, "#000000")).toBeGreaterThanOrEqual(7);
    expect(contrast(copy, "#121212")).toBeGreaterThanOrEqual(7);
    const secondaryOnBlack = composite(copySoft, "#000000");
    const secondaryOnSurface = composite(copySoft, "#121212");
    expect(contrast(secondaryOnBlack, "#000000")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(secondaryOnSurface, "#121212")).toBeGreaterThanOrEqual(4.5);
  });

  it("uses the PCG blue and red identity without the green patch palette", () => {
    expect(token(light, "cmi-brand")).toBe("#1e3a8a");
    expect(token(light, "cmi-positive")).toBe("#15803D");
    expect(token(light, "cmi-accent")).toBe("#B91C1C");
    expect(css).not.toContain("#173f38");
    expect(css).not.toContain("#9cc8ad");
    expect(css).not.toContain("rgb(23 63 56");
    expect(css).not.toContain("rgb(23 37 30");
    expect(css).not.toContain("rgb(24 45 35");
  });

  it("loads the self-hosted Inter font and applies PCG identity to the visitor site", () => {
    expect(entry).toContain('@fontsource-variable/inter');
    expect(css).not.toContain('"Inter"');
    expect(publicCss).not.toContain('"Inter"');
    expect(publicCss).toContain('"Inter Variable"');
    expect(publicCss).toContain("--visitor-brand: #1e3a8a");
    expect(publicCss).toContain("--visitor-red: #B91C1C");
    expect(publicCss).toContain(".visitor-quick-strip");
    expect(publicCss).not.toContain("#123a35");
    expect(publicCss).not.toContain("#17352e");
    expect(publicCss).not.toContain("rgb(18 58 53");
    expect(publicCss).not.toContain("rgb(4 20 15");
    expect(publicCss).toContain("--visitor-brand: #1e3a8a");
  });

  it("loads a final layout layer after the shared component theme", () => {
    expect(entry.indexOf('import "./frontend-system.css";')).toBeLessThan(entry.indexOf('import "./workspace-layout-polish.css";'));
    expect(entry).toContain('import "./workspace-layout-polish.css";');
  });

  it("keeps the dashboard hero calm, flat and aligned to the shared palette", () => {
    const heroStart = layoutCss.indexOf(".cmi-dashboard-hero {");
    const heroEnd = layoutCss.indexOf("}", heroStart);
    const hero = heroStart >= 0 && heroEnd >= 0 ? layoutCss.slice(heroStart, heroEnd) : "";
    expect(hero).toContain("background: var(--cmi-panel)");
    expect(hero).toContain("border-left: 4px solid var(--cmi-brand)");
    expect(hero).not.toContain("gradient(");
    expect(layoutCss).toContain("background: var(--cmi-panel-soft); color: var(--cmi-brand)");
  });

  it("aligns the overview and retained page layouts without restoring removed modules", () => {
    expect(layoutCss).toContain(".cmi-dashboard-hero {");
    expect(layoutCss).toContain(".cmi-dashboard-metrics {");
    expect(layoutCss).toContain(".cmi-dashboard-columns {");
    expect(layoutCss).toContain(".cmi-structure-grid {");
    expect(layoutCss).toContain(".cmi-operations-workspace {");
    expect(layoutCss).toContain(".cmi-prayer-workspace {");
    expect(layoutCss).toContain(".cmi-table-wrap");
    expect(layoutCss).toContain("grid-template-columns: minmax(380px, .88fr) minmax(500px, 1.12fr)");
    expect(layoutCss).toContain(".staff-login-aside-content h1");
    expect(layoutCss).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9/i);
  });


  it("keeps overview assignment progress visible on dark surfaces", () => {
    expect(darkCss).toContain('html[data-theme="dark"] .cmi-dashboard-assignment-progress');
    expect(darkCss).toContain('html[data-theme="dark"] .cmi-dashboard-assignment-card');
    expect(darkCss).toContain('background: #1A1A1A !important');
    expect(darkCss).toContain('color: #F8FAFC !important');
    expect(darkCss).toContain('color: rgba(248, 250, 252, 0.72) !important');
    expect(darkCss).toContain('color: #EF4444 !important');
    expect(contrast("#F8FAFC", "#1A1A1A")).toBeGreaterThanOrEqual(7);
    expect(contrast(composite("rgba(248, 250, 252, 0.72)", "#1A1A1A"), "#1A1A1A")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#EF4444", "#1A1A1A")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the patch-referenced login information panel accessible at small screens", () => {
    expect(layoutCss).toContain(".staff-login-service-list > div");
    expect(layoutCss).toContain(".staff-login-aside-foot");
    expect(layoutCss).toContain("@media (max-width: 760px)");
    expect(layoutCss).toContain(".staff-login-aside { display: none; }");
  });

  it("does not introduce purple palette values or force a single color scheme", () => {
    expect(css).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9/i);
    expect(css).toContain('color-scheme: light');
    expect(darkCss).toContain('color-scheme: dark');
  });

  it("keeps dark-mode contact and report card text readable and centres the card groups", () => {
    expect(finalUiCss).toContain('html[data-theme="dark"] .cmi-content :is(');
    expect(finalUiCss).toContain('.cmi-contact-open, .cmi-contact-empty, .ministry-report-card');
    expect(finalUiCss).toContain('.cmi-contact-open strong, .ministry-report-card h4');
    expect(finalUiCss).toContain('color: #F8FAFC !important');
    expect(finalUiCss).toContain('grid-template-columns: repeat(auto-fit, minmax(min(100%, 390px), 520px))');
    expect(finalUiCss).toContain('justify-content: center');
    expect(finalUiCss).toContain('.cmi-contact-empty');
  });

  it("keeps report forms and cards aligned on narrow mobile screens", () => {
    expect(finalUiCss).toContain('@media (max-width: 760px)');
    expect(finalUiCss).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(finalUiCss).toContain('min-height: 44px');
    expect(entry).toContain('import "./dark-mode-contrast-mobile-final.css";');
    expect(entry.indexOf('import "./dark-mode-contrast-mobile-final.css";')).toBeGreaterThan(entry.indexOf('import "./mobile-more-menu-polish.css";'));
  });


  it("keeps Overview metric arrows in a separate row from text on mobile", () => {
    expect(entry).toContain('import "./mobile-overview-metrics.css";');
    expect(entry.indexOf('import "./mobile-overview-metrics.css";')).toBeGreaterThan(
      entry.indexOf('import "./mobile-navigation-restoration.css";'),
    );
    expect(mobileMetricsCss).toContain("@media (max-width: 820px)");
    expect(mobileMetricsCss).toContain("grid-template-columns: minmax(0, 1fr) 32px");
    expect(mobileMetricsCss).toContain("grid-row: 1");
    expect(mobileMetricsCss).toContain("grid-row: 2");
    expect(mobileMetricsCss).toContain("position: static !important");
    expect(mobileMetricsCss).toContain("overflow-wrap: anywhere");
    expect(mobileMetricsCss).toContain("@media (max-width: 360px)");
  });

  it("respects reduced-motion settings and visible keyboard focus", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain(":focus-visible");
  });
  
  it("loads the iOS-inspired workspace layer after the professional token foundation", () => {
    expect(entry).toContain('import "./professional-design-system.css";');
    expect(entry.indexOf('import "./professional-design-system.css";')).toBeLessThan(
      entry.indexOf('import "./ui-refresh.css";'),
    );
    expect(entry.indexOf('import "./ui-refresh.css";')).toBeLessThan(
      entry.indexOf('import App from "./App";'),
    );
  });

  it("uses one restrained blue/neutral palette in both workspace themes", () => {
    expect(designCss).toContain("--cmi-page: #F7F8FA;");
    expect(designCss).toContain("--cmi-primary: #3B82F6;");
    expect(designCss).toContain("--cmi-page: #000000;");
    expect(designCss).toContain("--cmi-panel: #121212;");
    expect(designCss).toContain("--cmi-danger: #EF4444;");
    expect(designCss).toContain(".cmi-telegram-shell .cmi-nav button.active");
    expect(designCss).not.toMatch(/purple|violet|#7c3aed|#8b5cf6|#6d28d9/i);
  });

  it("keeps the login Kente backdrop visible while preserving monochrome dark-mode artwork", () => {
    expect(designCss).toContain("opacity: 0.68 !important;");
    expect(designCss).toContain("background-size: 204px 204px;");
    expect(designCss).toContain("opacity: 0.56 !important;");
    expect(designCss).toContain("filter: grayscale(1) contrast(1.12);");
    expect(designCss).toContain("height: 8px;");
    expect(designCss).toContain("linear-gradient(90deg, #8D493E 0%, #B3924F 25%, #526C55 50%, #B3924F 75%, #8D493E 100%)");
    expect(designCss).toContain("linear-gradient(90deg, rgba(208,185,141,.14), rgba(208,185,141,.025), rgba(208,185,141,.14))");
    expect(lightPattern).toContain("opacity=\".52\"");
    expect(darkPattern).not.toContain("<path fill=");
    expect(darkPattern).toContain("stroke=\"#D0B98D\"");
  });

  it("preserves compact phone notifications and accessible form controls", () => {
    expect(designCss).toContain("max-height: min(68svh, 560px)");
    expect(designCss).toContain("env(safe-area-inset-top, 0px)");
    expect(designCss).toContain('input:not([type="checkbox"]):not([type="radio"])');
    expect(designCss).toContain("@media (max-width: 420px)");
    expect(designCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("keeps primary action and body text at WCAG AA contrast", () => {
    expect(contrast("#FFFFFF", "#2563EB")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#344054", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#475467", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#F8FAFC", "#121212")).toBeGreaterThanOrEqual(7);
  });

});
