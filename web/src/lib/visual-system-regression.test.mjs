import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const stylesheet = readFileSync(new URL('../../production.css', import.meta.url), 'utf8');
const darkStylesheet = readFileSync(new URL('../dark-mode-black.css', import.meta.url), 'utf8');
const productionPolish = readFileSync(new URL('../production-polish.css', import.meta.url), 'utf8');

describe('visual system regression contracts', () => {
  it('uses a valid focus-ring colour token rather than a box-shadow token as an outline colour', () => {
    expect(stylesheet).toContain('--cmi-focus-color:');
    expect(stylesheet).toMatch(/outline:\s*3px solid var\(--cmi-focus-color\)/);
  });

  it('styles all existing form families without resizing native choice and file controls', () => {
    for (const family of [
      '.cmi-form-grid', '.cmi-detail-form', '.cmi-structure-form',
      '.ministry-report-form', '.staff-login-auth-form',
    ]) expect(stylesheet).toContain(family);
    expect(stylesheet).toMatch(/input:not\(\[type=["']checkbox["']\]\):not\(\[type=["']radio["']\]\):not\(\[type=["']file["']\]\)/);
  });

  it('keeps touch targets and text usable on compact screens', () => {
    expect(stylesheet).toMatch(/min-height:\s*(44|4[6-9]|5\d)px/);
    expect(stylesheet).toMatch(/font-size:\s*(14|15|16)px/);
    expect(stylesheet).toMatch(/@media\s*\(max-width:\s*480px\)/);
  });

  it('keeps motion optional and respects reduced-motion preferences', () => {
    expect(stylesheet).toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it('keeps the actual sidebar layout toggle compact', () => {
    const sidebarToggle = stylesheet.split(".cmi-sidebar-layout-toggle {")[1]?.split("}")[0] ?? "";
    expect(sidebarToggle).toContain("width: 34px !important;");
    expect(sidebarToggle).toContain("min-height: 34px !important;");
  });

  it('uses the primary blue for selected structure tabs and reserves crimson for danger', () => {
    const selector = 'html[data-theme="dark"] .cmi-workspace .cmi-structure-tabs > button.active {';
    const start = productionPolish.indexOf(selector);
    const end = start < 0 ? -1 : productionPolish.indexOf("}", start);
    const activeTab = start < 0 || end < 0 ? "" : productionPolish.slice(start, end);
    expect(activeTab).toContain("border-color: var(--cmi-primary)");
    expect(activeTab).toContain("background-color: var(--cmi-primary-soft)");
    expect(activeTab).toContain("color: var(--cmi-primary)");
    expect(activeTab).not.toContain("--cmi-danger");
  });
});

function luminance(hex) {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function contrast(foreground, background) {
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function composite(foreground, background) {
  if (foreground.startsWith('#')) return foreground;
  const [, r, g, b, alpha] = foreground.match(/rgba?\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/) ?? [];
  if (r === undefined) throw new Error('Unsupported colour token: ' + foreground);
  const bg = [1, 3, 5].map((index) => parseInt(background.slice(index, index + 2), 16));
  const values = [Number(r), Number(g), Number(b)].map((channel, i) => Math.round(channel * Number(alpha) + bg[i] * (1 - Number(alpha))));
  return '#' + values.map((value) => value.toString(16).padStart(2, '0')).join('');
}

describe('semantic text contrast', () => {
  it('keeps secondary and subtle light-theme text at WCAG AA contrast', () => {
    const lightBlocks = [...stylesheet.matchAll(/:root\s*\{([\s\S]*?)\n\}/g)];
    const light = lightBlocks.at(-1)?.[1] ?? '';
    const subtle = light.match(/--cmi-subtle:\s*(#[0-9a-f]{6})/i)?.[1];
    const muted = light.match(/--cmi-muted:\s*(#[0-9a-f]{6})/i)?.[1];
    const accent = light.match(/--cmi-brand-accent:\s*(#[0-9a-f]{6})/i)?.[1];
    expect(subtle).toBeTruthy();
    expect(muted).toBeTruthy();
    expect(accent).toBeTruthy();
    expect(contrast(subtle, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(accent, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps dark-theme secondary text, blue actions and warning status readable', () => {
    const dark = darkStylesheet.match(/html\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const muted = dark.match(/--cmi-muted:\s*(rgba?\([^;]+\))/i)?.[1];
    const primary = dark.match(/--cmi-primary:\s*(#[0-9a-f]{6})/i)?.[1];
    const warning = dark.match(/--cmi-warning:\s*(#[0-9a-f]{6})/i)?.[1];
    expect(muted).toBeTruthy();
    expect(primary).toBe('#3B82F6');
    expect(warning).toBe('#FBBF24');
    const mutedOnBlack = composite(muted, '#000000');
    const mutedOnSurface = composite(muted, '#121212');
    expect(contrast(mutedOnBlack, '#000000')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mutedOnSurface, '#121212')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(primary, '#121212')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#000000', primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#000000', '#EF4444')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(warning, '#121212')).toBeGreaterThanOrEqual(4.5);
  });;
});
