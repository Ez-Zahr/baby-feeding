// Caches the app's own files so it opens offline. Network-first: when online
// you always get the latest version (and the cache is refreshed); when
// offline the cached copy is served. Requests to other origins (the MantleDB
// API) are not touched — the app keeps its own data cache in localStorage.
const CACHE = "app-v15";
const ASSETS = [
  "./", "index.html", "js/app.js", "js/store.js", "js/format.js", "css/style.css", "manifest.json",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  // cache: "reload" so a new version never pre-caches HTTP-cached old files.
  const fresh = ASSETS.map((u) => new Request(u, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // no-cache: always revalidate with the server (a cheap 304 when unchanged),
      // so an update never mixes fresh and HTTP-cached files.
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) {
        // Pages opened with ?s=... are stored under their plain path.
        const key = req.mode === "navigate" ? new URL("./", self.location).href : req;
        cache.put(key, res.clone());
      }
      return res;
    } catch (e) {
      const hit = req.mode === "navigate"
        ? await cache.match("./")
        : await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw e;
    }
  })());
});
