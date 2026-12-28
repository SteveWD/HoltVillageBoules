/**
 * Minimal App-Shell Service Worker for offline resilience on the village green.
 * - NEVER caches `/api/*` requests (API data uses localStorage + ETag + WebSockets).
 * - Install pre-caches `/` AND every `/assets/...` script/stylesheet referenced by `index.html`,
 *   so even a first-visit spectator who immediately loses signal can reload offline cleanly.
 * - Navigation requests: network-first with cached `/` app-shell fallback.
 * - Hashed static build assets (`/assets/*`): cache-first with safe offline fallback.
 */

const CACHE_NAME = "hvb-app-shell-v2";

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

function extractAssetUrlsFromHtml(html: string): string[] {
  const urls = new Set<string>();
  const regex = /(?:src|href)=["'](\/assets\/[^"']+)["']/g;
  let match: RegExpExecArray | null = regex.exec(html);
  while (match !== null) {
    urls.add(match[1]);
    match = regex.exec(html);
  }
  return Array.from(urls);
}

async function precacheAppShell(cache: Cache, htmlResponse?: Response): Promise<void> {
  const indexRes = htmlResponse ?? (await fetch("/", { cache: "no-cache" }));
  if (!indexRes.ok) {
    return;
  }

  const indexForCache = indexRes.clone();
  const html = await indexRes.text();
  await cache.put("/", indexForCache);

  const assetUrls = extractAssetUrlsFromHtml(html);
  if (assetUrls.length > 0) {
    await Promise.all(
      assetUrls.map(async (assetUrl) => {
        const existing = await cache.match(assetUrl);
        if (!existing) {
          await cache.add(assetUrl).catch(() => undefined);
        }
      }),
    );
  }
}

sw.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => precacheAppShell(cache))
      .catch(() => undefined)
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

  // SPA navigation requests: network-first with offline `/` fallback
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((networkRes) => {
          if (networkRes.ok) {
            const copy = networkRes.clone();
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) => precacheAppShell(cache, copy))
                .catch(() => undefined),
            );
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

  // Hashed static assets: cache-first with safe offline fallback
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(async (cached) => {
        if (cached) {
          return cached;
        }
        try {
          const networkRes = await fetch(request);
          if (networkRes.ok) {
            const copy = networkRes.clone();
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(request, copy))
                .catch(() => undefined),
            );
          }
          return networkRes;
        } catch {
          return new Response("Offline — asset unavailable.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      }),
    );
  }
});
