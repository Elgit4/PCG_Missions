import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/api/[[path]]";
import { onRequest as onApiMiddlewareRequest } from "../../functions/api/_middleware";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Cloudflare Pages same-origin API gateway", () => {
  it("forwards the session cookie and Origin, and returns every upstream Set-Cookie unchanged", async () => {
    const upstreamHeaders = new Headers({
      "content-type": "application/json",
      "cache-control": "private, no-store",
    });
    upstreamHeaders.append("set-cookie", "better-auth.session_token=opaque-session; Path=/; HttpOnly; Secure; SameSite=Lax");
    upstreamHeaders.append("set-cookie", "better-auth.session_token_expires_at=opaque-expiry; Path=/; HttpOnly; Secure; SameSite=Lax");

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: upstreamHeaders,
    }));
    vi.stubGlobal("fetch", fetchMock);

    const request = new Request("https://pcg-missions.pages.dev/api/auth/get-session", {
      method: "GET",
      headers: {
        cookie: "better-auth.session_token=opaque-session",
        origin: "https://pcg-missions.pages.dev",
        accept: "application/json",
        "user-agent": "PCG-Missions-Test",
        "cf-connecting-ip": "203.0.113.9",
      },
    });

    const response = await onRequest({
      request,
      env: { PCG_MISSIONS_API_ORIGIN: "https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev" },
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(target)).toBe("https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev/api/auth/get-session");
    const forwarded = new Headers(init.headers);
    expect(forwarded.get("cookie")).toBe("better-auth.session_token=opaque-session");
    expect(forwarded.get("origin")).toBe("https://pcg-missions.pages.dev");
    expect(forwarded.get("accept")).toBe("application/json");
    expect(forwarded.get("cf-connecting-ip")).toBe("203.0.113.9");
    expect(forwarded.get("x-request-id")).toBeTruthy();

    const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    const setCookies = typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : [response.headers.get("set-cookie") ?? ""];
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain("better-auth.session_token=opaque-session");
    expect(setCookies[0]).toContain("HttpOnly");
    expect(setCookies[1]).toContain("better-auth.session_token_expires_at=opaque-expiry");
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
  });

  it("forwards the trusted Cloudflare client IP through the live API middleware", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await onApiMiddlewareRequest({
      request: new Request("https://pcg-missions.pages.dev/api/v1/auth/password-reset-requests", {
        method: "POST",
        headers: {
          origin: "https://pcg-missions.pages.dev",
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.45",
        },
        body: JSON.stringify({ email: "qa@example.test" }),
      }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://pcg-missions-api-preview.pcg-missions-nonprod.workers.dev" },
      next: async () => new Response(null, { status: 404 }),
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new Headers(init.headers).get("cf-connecting-ip")).toBe("203.0.113.45");
  });

  it("rejects a cross-origin browser request before calling the API Worker", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await onRequest({
      request: new Request("https://pcg-missions.pages.dev/api/v1/me", {
        method: "GET",
        headers: { origin: "https://attacker.example" },
      }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://pcg-missions-api-production.pcg-missions-nonprod.workers.dev" },
    });

    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("ORIGIN_NOT_ALLOWED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when the Pages-to-Worker origin is missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await onRequest({
      request: new Request("https://pcg-missions.pages.dev/api/v1/me"),
      env: {},
    });

    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("WORKER_PROXY_NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});


describe("live Pages API middleware sign-out fallback", () => {
  function request(cookie = "better-auth.session_token=private-session-token"): Request {
    return new Request("https://pcg-missions.pages.dev/api/auth/sign-out", {
      method: "POST",
      headers: {
        Origin: "https://pcg-missions.pages.dev",
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: "{}",
    });
  }

  function context(req: Request) {
    return {
      request: req,
      env: { PCG_MISSIONS_API_ORIGIN: "https://pcg-missions-api-production.example.workers.dev" },
      next: async () => new Response(null, { status: 404 }),
    };
  }

  function cookies(response: Response): string[] {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    return typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
  }

  it("expires both current-browser session cookie names when Better Auth returns 503", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    )));

    const response = await onApiMiddlewareRequest(context(request()));
    const payload = await response.json() as {
      session_revoked: boolean;
      device_cookie_cleared: boolean;
      error: { code: string };
    };

    expect(response.status).toBe(202);
    expect(payload).toMatchObject({
      session_revoked: false,
      device_cookie_cleared: true,
      error: { code: "SESSION_REVOCATION_DEFERRED" },
    });
    const expired = cookies(response);
    expect(expired).toHaveLength(2);
    expect(expired[0]).toContain("__Secure-better-auth.session_token=;");
    expect(expired[1]).toContain("better-auth.session_token=;");
    for (const cookie of expired) {
      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Secure");
      expect(cookie).not.toContain("private-session-token");
    }
  });

  it("expires current-browser cookies when the upstream Worker cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Worker unavailable");
    }));

    const response = await onApiMiddlewareRequest(context(request("")));
    const payload = await response.json() as { session_revoked: boolean; device_cookie_cleared: boolean };
    expect(response.status).toBe(202);
    expect(payload).toMatchObject({ session_revoked: false, device_cookie_cleared: true });
    expect(cookies(response)).toHaveLength(2);
  });

  it("does not use the fallback for cross-origin requests", async () => {
    const req = new Request("https://pcg-missions.pages.dev/api/auth/sign-out", {
      method: "POST",
      headers: { Origin: "https://attacker.example" },
      body: "{}",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await onApiMiddlewareRequest(context(req));
    expect(response.status).toBe(403);
    expect(cookies(response)).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
