import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");
const navigation = readFileSync(new URL("../lib/workspace-navigation.ts", import.meta.url), "utf8");
const kenteStyles = readFileSync(new URL("../overview-hero-kente.css", import.meta.url), "utf8");
const appEntry = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");

describe("Android and mobile workspace return behaviour", () => {
  it("adds same-document history entries for in-app navigation and restores them on Back", () => {
    expect(workspace).toContain("window.history.pushState(");
    expect(workspace).toContain('window.addEventListener("popstate", handleWorkspacePopState)');
    expect(workspace).toContain("workspacePageFromHistoryState(event.state, availablePages)");
    expect(workspace).toContain("setPageState(restoredPage)");
    expect(workspace).toContain('window.history.replaceState(');
    expect(workspace).toContain('window.location.href');
  });

  it("remembers only the current page across backgrounding and a restarted PWA", () => {
    expect(workspace).toContain('document.addEventListener("visibilitychange", handleVisibilityChange)');
    expect(workspace).toContain('window.addEventListener("pagehide", persistCurrentPage)');
    expect(workspace).toContain("readPersistedWorkspacePage(");
    expect(navigation).toContain("window.localStorage");
    expect(navigation).toContain('pcg-missions:workspace-page:v1:');
    expect(navigation).toContain("storage?.setItem(key, page)");
  });

  it("keeps restored navigation inside the current staff member's available pages", () => {
    expect(workspace).toContain("availablePages.includes(activePageRef.current)");
    expect(workspace).toContain("if (!availablePages.includes(nextPage)) return;");
    expect(navigation).toContain("isWorkspacePage(value, availablePages)");
  });
});

describe("Overview pattern design preservation", () => {
  it("retains the Kente banner stylesheet and separate light/dark artwork", () => {
    expect(appEntry).toContain('import "./overview-hero-kente.css";');
    expect(kenteStyles).toContain('pcg-overview-kente-banner.svg?v=1');
    expect(kenteStyles).toContain('pcg-overview-kente-banner-dark.svg?v=1');
    expect(kenteStyles).toContain("background-repeat: repeat-x");
    expect(kenteStyles).toContain("background-size: auto 100%");
  });
});
