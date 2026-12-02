import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const login = readFileSync(new URL('./components/StaffLogin.tsx', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('./login-simplification.css', import.meta.url), 'utf8');

describe('simplified PCG Missions staff sign-in', () => {
  it('removes the legacy split-screen marketing panel', () => {
    expect(login).not.toContain('staff-login-aside');
    expect(login).not.toContain('PEOPLE · CARE · COMMUNITY');
    expect(login).not.toContain('staff-login-service-list');
  });

  it('keeps a single branded staff access panel', () => {
    expect(login).toContain('staff-login-page-simple');
    expect(login).toContain('staff-login-simple-brand');
    expect(login).toContain('SECURE STAFF PORTAL');
    expect(login).toContain('Visit public site');
  });

  it('uses the restrained navy, neutral and PCG red palette', () => {
    expect(stylesheet).toMatch(/--login-ink:\s*#17243b/i);
    expect(stylesheet).toMatch(/--login-accent:\s*#c62836/i);
    expect(stylesheet).toMatch(/background:\s*var\(--login-ink\)/i);
  });

  it('keeps the sign-in panel responsive on narrow screens', () => {
    expect(stylesheet).toMatch(/@media\s*\(max-width:\s*560px\)/);
    expect(stylesheet).toMatch(/\.staff-login-page-simple/);
    expect(stylesheet).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(stylesheet).toMatch(/\.staff-login-page-simple \.staff-login-main\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
  });
});
