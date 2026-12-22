// Lets the workout pages (/workout/...) open in a gym with no signal. It keeps only the app's own files: the page and its
// scripts and styles. Answers from the server (/api/...) are never kept here, so nothing about a person is.
const CACHE = "workout-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const page = await fetch("/workout/", { cache: "no-store" });
      const html = await page.clone().text();
      await cache.put("/workout/", page);
      await cache.addAll([...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))]);
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    // The newest page when there's signal; the kept one when there isn't.
    event.respondWith(
      (async () => {
        try {
          const page = await fetch(request);
          if (page.ok) {
            const cache = await caches.open(CACHE);
            const html = await page.clone().text();
            const files = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
            event.waitUntil(
              (async () => {
                // The page is kept only with all of its files; files of older versions are let go.
                for (const file of files) if (!(await cache.match(file))) await cache.add(file);
                await cache.put("/workout/", new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
                for (const old of await cache.keys()) {
                  const path = new URL(old.url).pathname;
                  if (path.startsWith("/assets/") && !files.includes(path)) await cache.delete(old);
                }
              })().catch(() => undefined),
            );
          }
          return page;
        } catch (err) {
          const kept = await caches.match("/workout/");
          if (kept) return kept;
          throw err;
        }
      })(),
    );
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
  }
});
