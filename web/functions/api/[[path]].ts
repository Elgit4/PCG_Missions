interface PagesEnv {
  PCG_MISSIONS_API_ORIGIN?: string;
}

interface PagesContext {
  request: Request;
  env: PagesEnv;
}

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]);
const FORWARDED_HEADERS = [
  "accept",
  "content-type",
  "cookie",
  // Set by Cloudflare at the Pages edge; the Worker uses it for credential rate limits.
  "cf-connecting-ip",
  "origin",
  "user-agent",
  "x-branch-id",
  "idempotency-key",
  "authorization",
];

function json(status: number, code: string, message: string, requestId: string): Response {
  return new Response(JSON.stringify({ ok: false, error: { code, message }, request_id: requestId }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "X-Request-ID": requestId,
    },
  });
}


/**
 * D1 can temporarily reject Better Auth's server-side session deletion (for
 * example, after the account-wide free-tier row-write allowance is exhausted).
 * In that narrow case, clear only the current browser's HttpOnly session
 * cookie. This does NOT revoke the database session or copies on other devices.
 */
function deviceOnlySignOut(request: Request, requestId: string): Response | null {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/api/auth/sign-out") {
    return null;
  }

  // Expire both Better Auth cookie variants. Do not depend on the browser echoing
  // Cookie: some clients/proxies omit it when the failure occurs, but Set-Cookie
  // can still clear the current browser cookie jar.
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Request-ID": requestId,
  });
  for (const name of ["__Secure-better-auth.session_token", "better-auth.session_token"]) {
    headers.append("Set-Cookie", `${name}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`);
  }

  return new Response(JSON.stringify({
    ok: true,
    session_revoked: false,
    device_cookie_cleared: true,
    error: {
      code: "SESSION_REVOCATION_DEFERRED",
      message: "This browser has been signed out locally, but the server could not revoke the stored session. Other copies of this session may remain valid until they expire.",
    },
    request_id: requestId,
  }), { status: 202, headers });
}
/**
 * This must be a real Pages route, not middleware alone.
 * The [[path]] segment makes every /api/* request match this function,
 * after which the same-origin gateway forwards it to the Cloudflare API Worker.
 */
export const onRequest = async (context: PagesContext): Promise<Response> => {
  const request = context.request;
  const url = new URL(request.url);
  const requestId = crypto.randomUUID();
  const isWebSocketUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
  if (isWebSocketUpgrade && (request.method !== "GET" || url.pathname !== "/api/v1/chat/socket")) {
    return json(404, "WEBSOCKET_ROUTE_NOT_FOUND", "WebSocket upgrades are only supported for PCG Chat.", requestId);
  }

  if (!ALLOWED_METHODS.has(request.method)) {
    return json(405, "METHOD_NOT_ALLOWED", "This request method is not supported.", requestId);
  }

  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) {
        return json(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.", requestId);
      }
    } catch {
      return json(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.", requestId);
    }
  }

  let upstreamOrigin: URL;
  try {
    upstreamOrigin = new URL(String(context.env.PCG_MISSIONS_API_ORIGIN ?? ""));
    if (
      upstreamOrigin.protocol !== "https:" &&
      upstreamOrigin.hostname !== "localhost" &&
      upstreamOrigin.hostname !== "127.0.0.1"
    ) {
      const localSignOut = deviceOnlySignOut(request, requestId);
      return localSignOut ?? json(500, "INVALID_WORKER_ORIGIN", "The configured API origin must use HTTPS.", requestId);
    }
  } catch {
    const localSignOut = deviceOnlySignOut(request, requestId);
    return localSignOut ?? json(503, "WORKER_PROXY_NOT_CONFIGURED", "The PCG Missions Cloudflare API origin is not configured.", requestId);
  }

  const target = new URL(url.pathname + url.search, upstreamOrigin);
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (isWebSocketUpgrade) {
    headers.set("Upgrade", "websocket");
    const protocol = request.headers.get("Sec-WebSocket-Protocol");
    if (protocol) headers.set("Sec-WebSocket-Protocol", protocol);
  }
  headers.set("X-Request-ID", requestId);

  try {
    // Cloudflare's WebSocket proxy requires the original Upgrade Request to be
    // forwarded. Building fetch(target, { method, headers }) turns it into an
    // ordinary GET and can make the upstream Worker return 503.
    let upstream: Response;
    if (isWebSocketUpgrade) {
      // Clone the incoming Request so the platform retains WebSocket upgrade
      // state, then apply the same header allowlist used by ordinary API calls.
      const websocketRequest = new Request(target, request);
      const websocketHeaders = new Set([
        "upgrade", "sec-websocket-key", "sec-websocket-version",
        "sec-websocket-protocol", "sec-websocket-extensions",
      ]);
      for (const name of websocketRequest.headers.keys()) {
        const normalized = name.toLowerCase();
        if (!FORWARDED_HEADERS.includes(normalized) && !websocketHeaders.has(normalized)) {
          websocketRequest.headers.delete(name);
        }
      }
      websocketRequest.headers.set("X-Request-ID", requestId);
      upstream = await fetch(websocketRequest);
    } else {
      upstream = await fetch(target, {
          method: request.method,
          headers,
          ...(request.method === "GET" || request.method === "HEAD" ? {} : { body: request.body }),
          redirect: "manual",
          cache: "no-store",
        });
    }

    const responseHeaders = new Headers();
    for (const name of [
      "content-type",
      "cache-control",
      "pragma",
      "location",
      "x-request-id",
      "x-content-type-options",
      "referrer-policy",
    ]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }

    const cookieHeaders = (
      typeof upstream.headers.getSetCookie === "function"
        ? upstream.headers.getSetCookie()
        : [upstream.headers.get("set-cookie")]
    ).filter((cookie): cookie is string => typeof cookie === "string" && cookie.length > 0);
    for (const cookie of cookieHeaders) responseHeaders.append("Set-Cookie", cookie);

    responseHeaders.set("Cache-Control", "no-store, max-age=0");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    responseHeaders.set("X-Request-ID", requestId);

    if (isWebSocketUpgrade) {
      const webSocket = (upstream as Response & { webSocket?: WebSocket | null }).webSocket;
      if (upstream.status === 101 && webSocket) {
        // Cloudflare's upgrade response is a platform-owned object. Do not
        // reconstruct it through the standard Response constructor: Node and
        // some Workers runtimes reject status 101 or discard the socket.
        return upstream;
      }
      if (upstream.status === 101) {
        return json(502, "CHAT_WEBSOCKET_UPSTREAM_INVALID", "The chat service did not return a valid WebSocket connection.", requestId);
      }
    }

    if (!upstream.ok) {
      const localSignOut = deviceOnlySignOut(request, requestId);
      if (localSignOut) return localSignOut;
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    const localSignOut = deviceOnlySignOut(request, requestId);
    if (localSignOut) return localSignOut;

    console.error("PCG Missions Cloudflare API gateway failed", {
      requestId,
      path: url.pathname,
      method: request.method,
      upstreamHost: upstreamOrigin.host,
      error: error instanceof Error ? error.message : String(error),
    });
    return json(502, "WORKER_UPSTREAM_UNAVAILABLE", "The PCG Missions Cloudflare API could not be reached. Please retry.", requestId);
  }
};
