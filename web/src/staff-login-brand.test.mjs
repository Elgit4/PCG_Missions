import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const login = readFileSync(new URL('./components/StaffLogin.tsx', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('./components/StaffLogin.css', import.meta.url), 'utf8');

describe('PCG Missions standalone staff login composition', () => {
  it('keeps the PCG identity and authentication controls directly on the page', () => {
    expect(login).toContain('pcg-auth-crest');
    expect(login).toContain('src="/logo.svg"');
    expect(login).toContain('aria-label="Staff sign in"');
    expect(login).toContain('staff-login-simple-brand');
    expect(login).toContain('SECURE STAFF PORTAL');
    expect(login).toContain('Visit public site');
    expect(login).toContain('className="pcg-auth-content"');
    expect(login).not.toContain('className="pcg-auth-card"');
    expect(login).not.toContain('className="pcg-auth-visual"');
  });

  it('uses the uploaded photograph as the full-page background rather than a side panel', () => {
    expect(stylesheet).toContain('url("/login-background.webp.jpg")');
    expect(stylesheet).toContain('background-position: center center');
    expect(stylesheet).toContain('background-size: cover');
    expect(stylesheet).toContain('background-repeat: no-repeat');
    expect(stylesheet).toContain('.pcg-auth,');
    expect(stylesheet).toContain('.pcg-auth-layout');
    expect(stylesheet).not.toContain('.pcg-auth-card');
    expect(stylesheet).not.toContain('.pcg-auth-visual');
  });

  it('keeps the blue primary action and readable controls on the photographic canvas', () => {
    expect(stylesheet).toContain('--auth-primary: #3b82f6');
    expect(stylesheet).toContain('background: var(--auth-surface)');
    expect(stylesheet).toContain('backdrop-filter: blur(12px)');
    expect(stylesheet).toContain('color: #ffffff');
  });
});
