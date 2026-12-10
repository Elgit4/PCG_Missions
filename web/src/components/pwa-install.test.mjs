import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const button = readFileSync(new URL("./PwaInstallButton.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("./PwaInstallButton.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
const login = readFileSync(new URL("./StaffLogin.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");

describe("PCG Missions install experience", () => {
  it("captures the browser install prompt and marks the app installed", () => {
    expect(button).toContain('"beforeinstallprompt"');
    expect(button).toContain("event.preventDefault()");
    expect(button).toContain("installPrompt.prompt()");
    expect(button).toContain('"appinstalled"');
    expect(button).toContain('if (installed) return null');
  });

  it("provides device-specific manual installation instructions", () => {
    expect(button).toContain("Add to Home Screen");
    expect(button).toContain("Install PCG Missions");
    expect(button).toContain("getInstallHelp()");
    expect(button).toContain("Safari");
    expect(button).toContain("Chrome");
  });

  it("keeps installation separate from staff authentication and offline data", () => {
    expect(button).toContain("normal sign-in process");
    expect(button).toContain("does not create a separate staff account");
    expect(button).toContain("private ministry records for offline use");
    expect(login).toContain("{installAction}");
    expect(workspace).toContain("{installAction}");
  });

  it("exposes an accessible install control and dismissible instructions", () => {
    expect(button).toContain('aria-haspopup="dialog"');
    expect(button).toContain('aria-modal="true"');
    expect(button).toContain("aria-labelledby");
    expect(button).toContain("Close installation instructions");
    expect(styles).toContain(":focus-visible");
  });

  it("makes the install action available on sign-in and authenticated staff screens", () => {
    expect(app).toContain("PwaInstallButton");
    expect(app).toContain("const installAction = <PwaInstallButton />;");
    expect(app).toContain("installAction={installAction}");
  });
});


it('keeps PWA install controls and the help sheet usable within phone safe areas', () => {
  expect(styles).toContain('min-height: 44px');
  expect(styles).toContain('width: 44px');
  expect(styles).toContain('height: 44px');
  expect(styles).toContain('env(safe-area-inset-top');
  expect(styles).toContain('max-height: min(82dvh');
  expect(styles).toContain('overscroll-behavior: contain');
});
