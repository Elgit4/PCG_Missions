import { describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_PAGE_HISTORY_STATE_KEY,
  persistWorkspacePage,
  readPersistedWorkspacePage,
  withWorkspacePageHistoryState,
  workspacePageFromHistoryState,
  workspacePageStorageKey,
} from "./workspace-navigation";

const pages = ["Overview", "Contacts", "Follow-up", "Chat"] as const;

describe("PCG Missions workspace navigation history", () => {
  it("round-trips in-app page state while preserving unrelated browser state", () => {
    const state = withWorkspacePageHistoryState({ scrollRestoration: "manual", marker: 7 }, "Contacts");
    expect(state).toEqual({
      scrollRestoration: "manual",
      marker: 7,
      [WORKSPACE_PAGE_HISTORY_STATE_KEY]: "Contacts",
    });
    expect(workspacePageFromHistoryState(state, pages)).toBe("Contacts");
  });

  it("does not restore a workspace page after its permission has been removed", () => {
    const state = withWorkspacePageHistoryState(null, "Chat");
    expect(workspacePageFromHistoryState(state, ["Overview", "Contacts"])).toBeNull();
    expect(readPersistedWorkspacePage(
      { getItem: () => "Chat" },
      "page-key",
      ["Overview", "Contacts"],
    )).toBeNull();
  });

  it("handles environments where session storage cannot be accessed", async () => {
    const originalWindow = globalThis.window;
    try {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: Object.defineProperty({}, "sessionStorage", {
          get() { throw new Error("storage unavailable"); },
        }),
      });
      const { getWorkspacePageStorage } = await import("./workspace-navigation");
      expect(getWorkspacePageStorage()).toBeNull();
    } finally {
      if (originalWindow === undefined) delete (globalThis as { window?: Window }).window;
      else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });

  it("scopes the remembered page to the signed-in staff member and branch", () => {
    expect(workspacePageStorageKey("staff-1", "branch-a"))
      .not.toBe(workspacePageStorageKey("staff-2", "branch-a"));
    expect(workspacePageStorageKey("staff-1", "branch-a"))
      .not.toBe(workspacePageStorageKey("staff-1", "branch-b"));
  });

  it("saves only the current page and tolerates storage restrictions", () => {
    const setItem = vi.fn();
    persistWorkspacePage({ setItem }, "page-key", "Follow-up");
    expect(setItem).toHaveBeenCalledWith("page-key", "Follow-up");
    expect(() => persistWorkspacePage({
      setItem: () => { throw new Error("storage unavailable"); },
    }, "page-key", "Overview")).not.toThrow();
    expect(readPersistedWorkspacePage({
      getItem: () => { throw new Error("storage unavailable"); },
    }, "page-key", pages)).toBeNull();
  });
});
