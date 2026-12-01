import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/api/[[path]]";

const pageUrl = "https://pcg-missions.pages.dev/api/auth/sign-out";
const workerOrigin = "https://pcg-missions-api-production.example.workers.dev";
const sessionCookie = "__Secure-better-auth.session_token=private-session-token";

function makeRequest(path = "/api/auth/sign-out", cookie = sessionCookie): Request {
  return new Request("https://pcg-missions.pages.dev" + path, {
    method: "POST",
    headers: {
      Origin: "https://pcg-missions.pages.dev",
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: "{}",
  });
}

function makeContext(request: Request) {
  return {
    request,
    env: { PCG_MISSIONS_API_ORIGIN: workerOrigin },
  } as Parameters<typeof onRequest>[0];
}

function setCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  return typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Pages API gateway sign-out fallback", () => {
  it("clears only the current browser HttpOnly cookie when D1 returns a server error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    )));

    const response = await onRequest(makeContext(makeRequest()));
    const payload = await response.json() as {
      session_revoked: boolean;
      device_cookie_cleared: boolean;
      error: { code: string; message: string };
    };
    const cookies = setCookies(response);

    expect(response.status).toBe(202);
    expect(payload.session_revoked).toBe(false);
    expect(payload.device_cookie_cleared).toBe(true);
    expect(payload.error.code).toBe("SESSION_REVOCATION_DEFERRED");
    expect(payload.error.message).toContain("Other copies");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain("__Secure-better-auth.session_token=;");
    expect(cookies[0]).toContain("Max-Age=0");
    expect(cookies[0]).toContain("Path=/");
    expect(cookies[0]).toContain("HttpOnly");
    expect(cookies[0]).toContain("Secure");
    expect(cookies[0]).toContain("SameSite=Lax");
    expect(cookies[0]).not.toContain("private-session-token");
    expect(JSON.stringify(payload)).not.toContain("private-session-token");
  });

  it("clears the current browser cookie when the Worker connection fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Worker unavailable");
    }));

    const response = await onRequest(makeContext(makeRequest()));
    const payload = await response.json() as { session_revoked: boolean; device_cookie_cleared: boolean };

    expect(response.status).toBe(202);
    expect(payload).toMatchObject({ session_revoked: false, device_cookie_cleared: true });
    expect(setCookies(response)[0]).toContain("Max-Age=0");
  });

  it("does not claim sign-out when no recognized Better Auth cookie is present", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    )));

    const response = await onRequest(makeContext(makeRequest("/api/auth/sign-out", "theme=dark")));
    const payload = await response.json() as { error: { code: string } };

    expect(response.status).toBe(503);
    expect(payload.error.code).toBe("AUTH_SERVICE_UNAVAILABLE");
    expect(setCookies(response)).toHaveLength(0);
  });

  it("does not apply the fallback to other API routes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: { code: "API_UNAVAILABLE" } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    )));

    const response = await onRequest(makeContext(makeRequest("/api/v1/me")));
    expect(response.status).toBe(503);
    expect(setCookies(response)).toHaveLength(0);
  });

  it("preserves a successful server-side sign-out response and its cookie headers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ success: true }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": "better-auth.session_token=; Path=/; HttpOnly; SameSite=Lax; Secure",
        },
      },
    )));

    const response = await onRequest(makeContext(makeRequest()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(setCookies(response).join(";")).toContain("better-auth.session_token=");
  });
});
