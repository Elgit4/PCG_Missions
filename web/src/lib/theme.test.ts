import { afterEach, describe, expect, it, vi } from "vitest";
import { getSystemTheme, resolveTheme, type Theme } from "./theme";

afterEach(() => vi.unstubAllGlobals());

describe("theme preference resolution", () => {
  it("uses an explicit saved light or dark preference", () => {
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(resolveTheme("light", "dark")).toBe("light");
  });

  it("follows the operating-system preference when no choice is saved", () => {
    expect(resolveTheme(null, "dark")).toBe("dark");
    expect(resolveTheme(null, "light")).toBe("light");
  });

  it("falls back to light for invalid stored values", () => {
    expect(resolveTheme("system" as Theme, "light")).toBe("light");
  });
});


describe("system theme detection", () => {
  it("uses the browser's dark preference when available", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(getSystemTheme()).toBe("dark");
  });

  it("falls back to light when matchMedia is unavailable", () => {
    vi.stubGlobal("window", {});
    expect(getSystemTheme()).toBe("light");
  });

  it("falls back to light when matchMedia throws", () => {
    vi.stubGlobal("window", { matchMedia: () => { throw new Error("Preference unavailable"); } });
    expect(getSystemTheme()).toBe("light");
  });
});
