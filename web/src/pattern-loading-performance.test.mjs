import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const loginStyles = readFileSync(new URL("./components/StaffLogin.css", import.meta.url), "utf8");
const overviewStyles = readFileSync(new URL("./overview-hero-kente.css", import.meta.url), "utf8");

const versionedPatterns = [
  "/patterns/pcg-ghana-kente.svg?v=1",
  "/patterns/pcg-ghana-kente-dark.svg?v=1",
  "/patterns/pcg-overview-kente-banner.svg?v=1",
  "/patterns/pcg-overview-kente-banner-dark.svg?v=1",
];

describe("PCG Missions decorative pattern loading", () => {
  it("preloads only the login pattern matching the theme selected before app startup", () => {
    expect(html).toContain('patternPreload.rel = "preload"');
    expect(html).toContain('patternPreload.as = "image"');
    expect(html).toContain('patternPreload.fetchPriority = "high"');
    expect(html).toContain('theme === "dark"');
    expect(html).toContain(versionedPatterns[0]);
    expect(html).toContain(versionedPatterns[1]);
  });

  it("uses versioned URLs consistently in login and overview styles", () => {
    expect(loginStyles).toContain('url("/patterns/pcg-ghana-kente.svg?v=1")');
    expect(loginStyles).toContain('url("/patterns/pcg-ghana-kente-dark.svg?v=1")');
    expect(overviewStyles).toContain('url("/patterns/pcg-overview-kente-banner.svg?v=1")');
    expect(overviewStyles).toContain('url("/patterns/pcg-overview-kente-banner-dark.svg?v=1")');
  });

  it("precaches the four small decorative assets for fast repeat and offline loads", () => {
    for (const asset of versionedPatterns) {
      expect(serviceWorker).toContain(`"${asset}"`);
    }
    expect(serviceWorker).toContain('const CACHE_NAME = "pcg-missions-shell-v10"');
  });

  it("serves cached patterns before attempting a network request", () => {
    const start = serviceWorker.indexOf('if (url.pathname.startsWith("/patterns/"))');
    const end = serviceWorker.indexOf('if (request.mode === "navigate")', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    const handler = serviceWorker.slice(start, end);
    expect(handler).toContain("cache.match(request)");
    expect(handler.indexOf("cache.match(request)")).toBeLessThan(handler.indexOf("fetch(request)"));
    expect(handler).toContain("cache.put(request, response.clone())");
  });

  it("gives versioned patterns long-lived immutable HTTP caching", () => {
    expect(headers).toContain("/patterns/*");
    expect(headers).toContain("Cache-Control: public, max-age=31536000, immutable");
  });
});
