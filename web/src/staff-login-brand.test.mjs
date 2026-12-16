import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const login = readFileSync(new URL('./components/StaffLogin.tsx', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('./components/StaffLogin.css', import.meta.url), 'utf8');

describe('PCG Missions staff login identity and composition', () => {
  it('keeps the PCG crest and staff sign-in controls in the left-side panel', () => {
    expect(login).toContain('pcg-auth-crest');
    expect(login).toContain('src="/logo.svg"');
    expect(login).toContain('aria-label="Staff sign in"');
    expect(login).toContain('staff-login-simple-brand');
    expect(login).toContain('SECURE STAFF PORTAL');
    expect(login).toContain('Visit public site');
  });

  it('pairs the form with the globe network visual on desktop', () => {
    expect(login).toContain('className="pcg-auth-visual"');
    expect(login).toContain('className="pcg-auth-globe"');
    expect(login).toContain('ONE MISSION · MANY HANDS');
    expect(stylesheet).toContain('url("/login-background.webp.jpg") center center / cover no-repeat');
    expect(stylesheet).toContain('grid-template-columns: minmax(410px, .82fr) minmax(0, 1.18fr)');
  });

  it('uses the neutral light theme and the black, charcoal and blue dark theme', () => {
    expect(stylesheet).toContain('--auth-bg: #f4f6f9');
    expect(stylesheet).toContain('--auth-surface: #ffffff');
    expect(stylesheet).toContain('--auth-primary: #245da8');
    expect(stylesheet).toContain('--auth-bg: #000000');
    expect(stylesheet).toContain('--auth-surface: #101010');
    expect(stylesheet).toContain('--auth-primary: #3b82f6');
  });

  it('keeps the globe visible above a usable form on narrow screens', () => {
    expect(stylesheet).toContain('@media (max-width: 700px)');
    expect(stylesheet).toContain('height: 330px');
    expect(stylesheet).toContain('padding: clamp(185px, 34vh, 270px) 0 20px');
  });
});
