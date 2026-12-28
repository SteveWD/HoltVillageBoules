/**
 * Minimal App-Shell Service Worker for offline resilience on the village green.
 * - NEVER caches `/api/*` requests (API data uses localStorage + ETag + WebSockets).
 * - Navigation requests: network-first with cached `/` app-shell fallback.
 * - Hashed static build assets (`/assets/*`): cache-first with background fill.
 */

const CACHE_NAME = "hvb-app-shell-v1";
const APP_SHELL_URLS = ["/"];

interface SwExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface SwFetchEvent extends SwExtendableEvent {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

interface SwScope {
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  location: Location;
  addEventListener(type: "install", listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: "activate", listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: SwFetchEvent) => void): void;
}

const sw = self as unknown as SwScope;

sw.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) {
    return;
  }

  // Never intercept or cache API or WebSocket endpoints
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // SPA navigation requests: stale-while-revalidate / network-first with offline `/` fallback
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((networkRes) => {
          if (networkRes.ok) {
            const copy = networkRes.clone();
            void caches
              .open(CACHE_NAME)
              .then((cache) => cache.put("/", copy));
          }
          return networkRes;
        })
        .catch(async () => {
          const cachedShell = await caches.match("/");
          if (cachedShell) {
            return cachedShell;
          }
          return new Response("Offline — please reconnect to load the bracket.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }),
    );
    return;
  }

  // Hashed static assets: cache-first
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(async (cached) => {
        if (cached) {
          return cached;
        }
        const networkRes = await fetch(request);
        if (networkRes.ok) {
          const copy = networkRes.clone();
          void caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, copy));
        }
        return networkRes;
      }),
    );
  }
});
