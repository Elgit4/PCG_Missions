import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const palette = readFileSync(new URL('../brand-palette.css', import.meta.url), 'utf8');

describe('approved PCG Missions brand palette', () => {
  it('defines the approved light and dark brand colors', () => {
    for (const color of ['#1E3A8A', '#B91C1C', '#15803D', '#F8FAFC', '#FFFFFF', '#0F172A',
      '#60A5FA', '#F87171', '#4ADE80', '#090D16', '#111827', '#F8FAFC']) {
      expect(palette).toContain(color);
    }
    expect(palette).toContain('html[data-theme="dark"]');
  });

  it('uses blue for selected navigation and reserves crimson for destructive states', () => {
    expect(palette).toMatch(/\.cmi-nav button\.active[\s\S]*?box-shadow:[^;]*#B91C1C/);
    expect(palette).toContain('.cmi-button-danger');
    expect(palette).toContain('.cmi-task-status.status-overdue');
  });
});
