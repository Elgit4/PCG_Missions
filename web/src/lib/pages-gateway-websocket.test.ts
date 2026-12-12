import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/api/[[path]].ts";
import { onRequest as onRequestMiddleware } from "../../functions/api/_middleware.ts";

class GatewayTestResponse {
  body: BodyInit | null;
  status: number;
  statusText: string;
  headers: Headers;
  webSocket: WebSocket | null;

  constructor(body: BodyInit | null, init: ResponseInit & { webSocket?: WebSocket | null } = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? "";
    this.headers = new Headers(init.headers);
    this.webSocket = init.webSocket ?? null;
  }

  get ok() { return this.status >= 200 && this.status < 300; }
  getSetCookie() { return []; }
}

function pagesRequest(path: string, headers: Record<string, string> = {}) {
  return {
    method: "GET",
    url: "https://pcg.example" + path,
    headers: new Headers({ Origin: "https://pcg.example", ...headers }),
  } as Request;
}

describe("Cloudflare Pages API gateway WebSocket forwarding", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("forwards the authenticated Chat upgrade and returns the upstream WebSocket object", async () => {
    const webSocket = { accept: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    const upstreamResponse = new GatewayTestResponse(null, {
      status: 101,
      webSocket,
      headers: { "X-Request-ID": "worker-request-1" },
    });
    const upstreamFetch = vi.fn(async () => upstreamResponse);
    vi.stubGlobal("Response", GatewayTestResponse);
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await onRequest({
      request: pagesRequest("/api/v1/chat/socket?ticket=signed-ticket", {
        Upgrade: "websocket",
        Cookie: "better-auth.session_token=private-session",
        "Sec-WebSocket-Protocol": "pcg-chat-v1",
        "X-Untrusted-Header": "must-not-forward",
      }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://worker.example" },
    });

    expect(response).toBe(upstreamResponse);
    expect(response).toBe(upstreamResponse);
    expect(response.status).toBe(101);
    expect((response as unknown as { webSocket: WebSocket }).webSocket).toBe(webSocket);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    const [forwardedRequest] = upstreamFetch.mock.calls[0] as unknown as [Request];
    expect(forwardedRequest).toBeInstanceOf(Request);
    expect(forwardedRequest.url).toBe("https://worker.example/api/v1/chat/socket?ticket=signed-ticket");
    expect(forwardedRequest.method).toBe("GET");
    expect(forwardedRequest.headers.get("Upgrade")).toBe("websocket");
    expect(forwardedRequest.headers.get("Cookie")).toBe("better-auth.session_token=private-session");
    expect(forwardedRequest.headers.get("Origin")).toBe("https://pcg.example");
    expect(forwardedRequest.headers.get("Sec-WebSocket-Protocol")).toBe("pcg-chat-v1");
    expect(forwardedRequest.headers.get("X-Request-ID")).toBeTruthy();
    expect(forwardedRequest.headers.get("X-Untrusted-Header")).toBeNull();
  });

  it("does not proxy WebSocket upgrades on non-Chat paths", async () => {
    const upstreamFetch = vi.fn();
    vi.stubGlobal("Response", GatewayTestResponse);
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await onRequest({
      request: pagesRequest("/api/v1/contacts", { Upgrade: "websocket" }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://worker.example" },
    });

    expect(response.status).toBe(404);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it("preserves an upstream authentication denial instead of treating it as a failed upgrade", async () => {
    const upstreamFetch = vi.fn(async () => new GatewayTestResponse(
      JSON.stringify({ error: { code: "CHAT_SOCKET_TICKET_INVALID" } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    ));
    vi.stubGlobal("Response", GatewayTestResponse);
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await onRequest({
      request: pagesRequest("/api/v1/chat/socket?ticket=invalid", { Upgrade: "websocket" }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://worker.example" },
    });

    expect(response.status).toBe(401);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("preserves an upstream WebSocket handshake in the Pages API middleware too", async () => {
    const webSocket = { accept: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    const upstreamResponse = new GatewayTestResponse(null, { status: 101, webSocket });
    const upstreamFetch = vi.fn(async () => upstreamResponse);
    vi.stubGlobal("Response", GatewayTestResponse);
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await onRequestMiddleware({
      request: pagesRequest("/api/v1/chat/socket?ticket=middleware-ticket", { Upgrade: "websocket" }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://worker.example" },
      next: vi.fn(),
    });

    expect(response.status).toBe(101);
    expect((response as unknown as { webSocket: WebSocket }).webSocket).toBe(webSocket);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    const [forwardedRequest] = upstreamFetch.mock.calls[0] as unknown as [Request];
    expect(forwardedRequest).toBeInstanceOf(Request);
    expect(forwardedRequest.url).toBe("https://worker.example/api/v1/chat/socket?ticket=middleware-ticket");
    expect(forwardedRequest.headers.get("Upgrade")).toBe("websocket");
  });


  it("fails closed when the upstream signals 101 without returning a WebSocket", async () => {
    const upstreamFetch = vi.fn(async () => new GatewayTestResponse(null, { status: 101 }));
    vi.stubGlobal("Response", GatewayTestResponse);
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await onRequest({
      request: pagesRequest("/api/v1/chat/socket?ticket=invalid-upstream", { Upgrade: "websocket" }),
      env: { PCG_MISSIONS_API_ORIGIN: "https://worker.example" },
    });

    expect(response.status).toBe(502);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

});
