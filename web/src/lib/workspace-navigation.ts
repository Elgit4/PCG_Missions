export const WORKSPACE_PAGES = [
  "Overview",
  "Contacts",
  "Follow-up",
  "Chat",
  "Events",
  "Teams",
  "Prayer",
  "Staff",
  "Access requests",
  "SMS sandbox",
  "SMS",
  "More",
] as const;

export type WorkspacePage = (typeof WORKSPACE_PAGES)[number];

export const WORKSPACE_PAGE_HISTORY_STATE_KEY = "__pcgMissionsWorkspacePage";

export interface WorkspacePageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isWorkspacePage(
  value: unknown,
  availablePages: readonly WorkspacePage[] = WORKSPACE_PAGES,
): value is WorkspacePage {
  return typeof value === "string" &&
    WORKSPACE_PAGES.includes(value as WorkspacePage) &&
    availablePages.includes(value as WorkspacePage);
}

export function getWorkspacePageStorage(): WorkspacePageStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function workspacePageStorageKey(staffId: string, branchId: string): string {
  return `pcg-missions:workspace-page:v1:${staffId}:${branchId}`;
}

export function readPersistedWorkspacePage(
  storage: Pick<WorkspacePageStorage, "getItem"> | null | undefined,
  key: string,
  availablePages: readonly WorkspacePage[],
): WorkspacePage | null {
  try {
    const value = storage?.getItem(key);
    return isWorkspacePage(value, availablePages) ? value : null;
  } catch {
    return null;
  }
}

export function persistWorkspacePage(
  storage: Pick<WorkspacePageStorage, "setItem"> | null | undefined,
  key: string,
  page: WorkspacePage,
): void {
  try {
    storage?.setItem(key, page);
  } catch {
    // Private-browsing and storage-restricted contexts must not block navigation.
  }
}

export function withWorkspacePageHistoryState(
  state: unknown,
  page: WorkspacePage,
): Record<string, unknown> {
  const existing = state && typeof state === "object" && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {};
  return { ...existing, [WORKSPACE_PAGE_HISTORY_STATE_KEY]: page };
}

export function workspacePageFromHistoryState(
  state: unknown,
  availablePages: readonly WorkspacePage[],
): WorkspacePage | null {
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  const page = (state as Record<string, unknown>)[WORKSPACE_PAGE_HISTORY_STATE_KEY];
  return isWorkspacePage(page, availablePages) ? page : null;
}
