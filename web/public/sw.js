const CACHE_NAME = "pcg-missions-shell-v10";
const SHELL_URLS = ["/", "/offline.html", "/logo.svg", "/manifest.webmanifest", "/pwa-icon-192.svg", "/pwa-icon-maskable.svg", "/patterns/pcg-ghana-kente.svg?v=1", "/patterns/pcg-ghana-kente-dark.svg?v=1", "/patterns/pcg-overview-kente-banner.svg?v=1", "/patterns/pcg-overview-kente-banner-dark.svg?v=1"];
const API_PREFIXES = ["/api/", "/functions/v1/", "/auth/v1/", "/rest/v1/", "/storage/v1/"];

function hasExpectedAssetMimeType(request, response) {
  const contentType = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  switch (request.destination) {
    case "script":
      return contentType === "application/javascript"
        || contentType === "text/javascript"
        || contentType === "application/ecmascript"
        || contentType === "text/ecmascript"
        || contentType === "application/wasm";
    case "style":
      return contentType === "text/css";
    case "image":
      return contentType.startsWith("image/");
    case "font":
      return contentType.startsWith("font/");
    default:
      return false;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(SHELL_URLS.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("pcg-missions-") && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();

    // Existing tabs may still be running an older entry bundle whose hashed
    // lazy chunks were removed by the new Pages deployment. Reload each open
    // tab once when this worker activates so HTML and chunks come from one build.
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(windows.map((client) => client.navigate(client.url).catch(() => null)));
  })());
});


self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try {
      payload = event.data ? event.data.json() : {};
    } catch {
      payload = {};
    }
    const title = typeof payload.title === "string" ? payload.title.slice(0, 80) : "PCG Missions update";
    const body = typeof payload.body === "string"
      ? payload.body.slice(0, 180)
      : "There is a new update in your staff workspace.";
    const requestedUrl = typeof payload.url === "string" && payload.url.startsWith("/") && !payload.url.startsWith("//")
      ? payload.url
      : "/";
    const tag = typeof payload.tag === "string" ? payload.tag.slice(0, 100) : "pcg-missions-update";
    await self.registration.showNotification(title, {
      body,
      icon: "/pwa-icon-192.svg",
      badge: "/pwa-icon-192.svg",
      tag,
      renotify: false,
      data: { url: requestedUrl },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requestedUrl = event.notification.data && typeof event.notification.data.url === "string"
    ? event.notification.data.url
    : "/";
  const targetUrl = new URL(
    requestedUrl.startsWith("/") && !requestedUrl.startsWith("//") ? requestedUrl : "/",
    self.location.origin,
  );
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.navigate(targetUrl.href).catch(() => null);
      await client.focus();
      return;
    }
    await self.clients.openWindow(targetUrl.href);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;

  // Pattern URLs carry an explicit version. Serve cached artwork immediately;
  // bump the ?v= token when the artwork changes so old copies cannot persist.
  if (url.pathname.startsWith("/patterns/")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached && hasExpectedAssetMimeType(request, cached)) return cached;

      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic" && hasExpectedAssetMimeType(request, response)) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })());
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        return (await caches.match("/offline.html")) || Response.error();
      }
    })());
    return;
  }

  if (["script", "style", "image", "font"].includes(request.destination)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        // Revalidate hashed assets against the active Pages release first.
        // Cache-first can keep an obsolete JS chunk alive across deployments.
        const response = await fetch(request, { cache: "no-cache" });
        // Pages may return the SPA HTML fallback with status 200 for a missing
        // asset. Never cache or treat that response as a valid script/style.
        if (response.ok && response.type === "basic" && hasExpectedAssetMimeType(request, response)) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        const cached = await cache.match(request);
        if (cached && hasExpectedAssetMimeType(request, cached)) return cached;
        return Response.error();
      }
    })());
  }
});
