// The local server prepends the public shell file list and build digest.
// Never serve cached documents to a login page, team workspace or API.
const prefix = "veritas-personal-shell-";
const cacheName = prefix + revision;
const board = "/?personal";
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await cache.addAll(
        [board, ...assets].map(
          (path) =>
            new Request(path, {
              credentials: "omit",
              cache: "no-store",
              redirect: "error",
            }),
        ),
      );
      // Activate the complete shell before a cold offline restart can mix builds.
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName)
          await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request,
    url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = url.pathname + url.search;
  const navigation = request.mode === "navigate";
  if (navigation ? path !== board : !assets.includes(path)) return;
  event.respondWith(
    (async () => {
      try {
        return await fetch(request);
      } catch (error) {
        const saved = await (await caches.open(cacheName)).match(path);
        if (!saved) throw error;
        if (!navigation) return saved;
        const html = (await saved.text()).replace(
          '<html lang="en">',
          '<html lang="en" data-personal-offline>',
        );
        const headers = new Headers(saved.headers);
        headers.delete("content-length");
        headers.delete("content-encoding");
        return new Response(html, { headers });
      }
    })(),
  );
});
