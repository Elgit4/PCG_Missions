import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(
  readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"),
);
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const serviceWorker = readFileSync(
  new URL("../public/sw.js", import.meta.url),
  "utf8",
);
const entry = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const loginStyles = readFileSync(new URL("./login-simplification.css", import.meta.url), "utf8");
const mobileNavigation = readFileSync(new URL("./mobile-navigation-restoration.css", import.meta.url), "utf8");
const mobileUsability = readFileSync(new URL("./mobile-usability-final.css", import.meta.url), "utf8");
const mobileStability = readFileSync(new URL("./mobile-workspace-stability.css", import.meta.url), "utf8");
const mobileFinal = readFileSync(new URL("./mobile-first-final.css", import.meta.url), "utf8");
const viteConfig = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
const offlinePage = readFileSync(
  new URL("../public/offline.html", import.meta.url),
  "utf8",
);

describe("PCG Missions PWA installation contract", () => {
  it("defines a standalone, root-scoped staff workspace", () => {
    expect(manifest.name).toBe("PCG Missions");
    expect(manifest.short_name).toBe("PCG");
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("provides separate general and maskable crest icons", () => {
    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: "/pwa-icon-192.svg",
          sizes: "192x192",
          type: "image/svg+xml",
          purpose: "any",
        }),
        expect.objectContaining({
          src: "/pwa-icon-maskable.svg",
          sizes: "512x512",
          type: "image/svg+xml",
          purpose: "maskable",
        }),
      ]),
    );
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('name="theme-color"');
  });

  it("registers the service worker only in production and fails open to online use", () => {
    expect(entry).toContain('import.meta.env.PROD && "serviceWorker" in navigator');
    expect(entry).toContain('navigator.serviceWorker.register("/sw.js")');
    expect(entry).toContain(".catch(() =>");
  });
});

describe("PCG Missions offline privacy boundary", () => {
  it("does not intercept non-GET or cross-origin requests", () => {
    expect(serviceWorker).toContain('if (request.method !== "GET") return;');
    expect(serviceWorker).toContain(
      "if (url.origin !== self.location.origin || API_PREFIXES.some",
    );
  });

  it("explicitly bypasses same-origin API, Auth, database and storage routes", () => {
    for (const prefix of [
      '"/api/"',
      '"/functions/v1/"',
      '"/auth/v1/"',
      '"/rest/v1/"',
      '"/storage/v1/"',
    ]) {
      expect(serviceWorker).toContain(prefix);
    }
  });

  it("revalidates hashed assets before using an offline cached copy", () => {
    expect(serviceWorker).toContain(
      'const SHELL_URLS = ["/", "/offline.html", "/logo.svg", "/manifest.webmanifest", "/pwa-icon-192.svg", "/pwa-icon-maskable.svg", "/patterns/pcg-ghana-kente.svg?v=1", "/patterns/pcg-ghana-kente-dark.svg?v=1", "/patterns/pcg-overview-kente-banner.svg?v=1", "/patterns/pcg-overview-kente-banner-dark.svg?v=1"];',
    );
    expect(serviceWorker).toContain(
      '["script", "style", "image", "font"].includes(request.destination)',
    );
    expect(serviceWorker).toContain("fetch(request, { cache: \"no-cache\" })");
    expect(serviceWorker).toContain("const cached = await cache.match(request)");
    expect(serviceWorker).toContain("response.ok && response.type === \"basic\"");
    expect(serviceWorker).not.toMatch(/caches\.open\([^)]*\)\.put\(url/i);
  });


  it("forces already-open tabs onto the new asset manifest when a deployment activates", () => {
    expect(serviceWorker).toContain('const CACHE_NAME = "pcg-missions-shell-v10";');
    expect(serviceWorker).toContain('self.clients.matchAll({ type: "window", includeUncontrolled: true })');
    expect(serviceWorker).toContain("client.navigate(client.url)");
  });

  it("shows an offline notice without displaying staff or ministry records", () => {
    expect(offlinePage).toContain("PCG Missions needs an internet connection");
    expect(offlinePage).toContain("No staff or ministry data is available offline.");
    expect(serviceWorker).toContain('caches.match("/offline.html")');
  });
});

describe("PCG Missions mobile workspace navigation", () => {
  it("keeps the bottom navigation visible on phones", () => {
    expect(entry).toContain('import "./mobile-navigation-restoration.css";');
    expect(mobileNavigation).toContain(".cmi-telegram-shell .cmi-mobile-nav");
    expect(mobileNavigation).toContain("display: block !important;");
  });

  it("uses compact overview metrics and places mobile sign-out in the More menu", () => {
    expect(mobileNavigation).toContain("grid-template-columns: repeat(2, minmax(0, 1fr)) !important;");
    expect(mobileNavigation).toContain(".cmi-telegram-shell .cmi-mobile-more-signout");
    expect(mobileNavigation).toContain("display: flex;");
    expect(mobileNavigation).toContain(".cmi-telegram-shell .cmi-user-card > button");
  });
});

describe("PCG Missions production asset contract", () => {
  it("builds one release-safe JavaScript and CSS bundle", () => {
    expect(viteConfig).toContain("cssCodeSplit: false");
    expect(viteConfig).toContain("inlineDynamicImports: true");
  });
});

describe("PCG Missions desktop login layout", () => {
  it("keeps a single aligned login column with a balanced card on desktop", () => {
    expect(loginStyles).toContain("@media (min-width: 900px)");
    expect(loginStyles).toContain("width: min(100%, 500px)");
    expect(loginStyles).toContain("justify-content: flex-start");
    expect(loginStyles).toContain("padding: 32px 38px 30px");
  });

  it("adapts the login card to shorter desktop viewports without changing mobile rules", () => {
    expect(loginStyles).toContain("@media (min-width: 900px) and (max-height: 760px)");
    expect(loginStyles).toContain("@media (max-width: 560px)");
  });
});


describe("PCG Missions final mobile usability", () => {
  it("keeps the notification inbox visible while hiding only refresh on mobile", () => {
    expect(mobileStability).toContain(".cmi-topbar-actions > .cmi-icon-action");
    expect(mobileStability).toContain(".cmi-notification-center .cmi-notification-trigger");
    expect(mobileStability).not.toContain(".cmi-topbar-actions .cmi-notification-trigger {\n    display: none");
  });
  it("gives More menu sign-out a full-width, comfortable touch target", () => {
    expect(mobileUsability).toContain(".cmi-mobile-more > .cmi-mobile-more-signout");
    expect(mobileUsability).toContain("grid-column: 1 / -1");
    expect(mobileUsability).toContain("min-height: 48px");
  });
  it("keeps notifications inside the phone viewport and above the bottom bar", () => {
    expect(mobileUsability).toContain(".cmi-notification-panel");
    expect(mobileUsability).toContain("bottom: calc(78px + env(safe-area-inset-bottom))");
    expect(mobileUsability).toContain("z-index: 126 !important");
  });
  it("preserves safe-area spacing and horizontal table scrolling on small screens", () => {
    expect(mobileUsability).toContain("env(safe-area-inset-bottom)");
    expect(mobileUsability).toContain("overscroll-behavior-x: contain");
    expect(mobileUsability).toContain("font-size: 16px !important");
  });
});


describe("PCG Missions final mobile-first layout", () => {
  it("loads the final mobile layer after all earlier workspace styles", () => {
    expect(entry).toContain('import "./mobile-first-final.css";');
    expect(entry.indexOf('import "./mobile-first-final.css";')).toBeGreaterThan(entry.indexOf('import "./mobile-topbar-polish.css";'));
  });

  it("keeps the notification inbox within the viewport with an independently scrollable list", () => {
    expect(mobileFinal).toContain(".cmi-notification-panel");
    expect(mobileFinal).toContain("overflow-y: auto !important");
    expect(mobileFinal).toContain("env(safe-area-inset-bottom)");
    expect(mobileFinal).toContain(".cmi-notification-heading-actions button");
  });

  it("constrains incoming live alerts to a readable, dismissible mobile toast", () => {
    expect(mobileFinal).toContain(".cmi-live-notification");
    expect(mobileFinal).toContain("-webkit-line-clamp: 2");
    expect(mobileFinal).toContain(".cmi-live-notification-close");
    expect(mobileFinal).toContain("@media (max-width: 360px)");
  });

  it("keeps forms, controls, and data tables usable on narrow touch screens", () => {
    expect(mobileFinal).toContain("grid-template-columns: minmax(0,1fr) !important");
    expect(mobileFinal).toContain("font-size: 16px !important");
    expect(mobileFinal).toContain("overflow-x: auto !important");
    expect(mobileFinal).toContain("min-height: 44px");
  });
});
