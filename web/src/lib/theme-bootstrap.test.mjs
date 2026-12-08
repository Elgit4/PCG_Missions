import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

function runBootstrap({ saved = null, systemDark = false, storageThrows = false } = {}) {
  const script = html.match(/<script id="theme-bootstrap">([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Missing pre-paint theme bootstrap script");

  const meta = {
    "theme-color": { content: "initial" },
    "color-scheme": { content: "initial" },
  };
  const preloadedLinks = [];
  const document = {
    documentElement: { dataset: {}, style: {} },
    head: {
      appendChild(element) {
        preloadedLinks.push(element);
      },
    },
    createElement(tagName) {
      return { tagName };
    },
    querySelector(selector) {
      const name = selector.match(/name="([^"]+)"/)?.[1];
      return name ? meta[name] ?? null : null;
    },
  };
  const localStorage = {
    getItem() {
      if (storageThrows) throw new Error("Storage unavailable");
      return saved;
    },
  };
  const window = {
    localStorage,
    matchMedia: () => ({ matches: systemDark }),
  };

  vm.runInNewContext(script, { document, window });
  return { document, meta, preloadedLinks };
}

describe("pre-paint theme bootstrap", () => {
  it("appliesSavedDarkThemeBeforeTheApplicationModuleLoads", () => {
    const { document, meta } = runBootstrap({ saved: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(meta["theme-color"].content).toBe("#000000");
  });

  it("appliesSavedLightThemeBeforeTheApplicationModuleLoads", () => {
    const { document, meta } = runBootstrap({ saved: "light", systemDark: true });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(meta["theme-color"].content).toBe("#F8FAFC");
  });

  it("followsSystemThemeWhenNoPreferenceIsSaved", () => {
    expect(runBootstrap({ systemDark: true }).document.documentElement.dataset.theme).toBe("dark");
    expect(runBootstrap({ systemDark: false }).document.documentElement.dataset.theme).toBe("light");
  });

  it("fallsBackSafelyWhenLocalStorageIsUnavailable", () => {
    const { document } = runBootstrap({ systemDark: true, storageThrows: true });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("preloads the login pattern selected by the saved theme before app startup", () => {
    const dark = runBootstrap({ saved: "dark" });
    expect(dark.preloadedLinks).toHaveLength(1);
    expect(dark.preloadedLinks[0]).toMatchObject({
      tagName: "link",
      rel: "preload",
      as: "image",
      href: "/patterns/pcg-ghana-kente-dark.svg?v=1",
      fetchPriority: "high",
    });

    const light = runBootstrap({ saved: "light", systemDark: true });
    expect(light.preloadedLinks).toHaveLength(1);
    expect(light.preloadedLinks[0]).toMatchObject({
      tagName: "link",
      rel: "preload",
      as: "image",
      href: "/patterns/pcg-ghana-kente.svg?v=1",
      fetchPriority: "high",
    });
  });

  it("setsInitialThemeColorMetadata", () => {
    const { meta } = runBootstrap({ saved: "dark" });
    expect(meta["color-scheme"].content).toBe("dark");
    expect(meta["theme-color"].content).toBe("#000000");
  });
});
