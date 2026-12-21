// Lets the app open with no connection, so a victim can still reach the SOS
// card and send it by text. Network first, so an online user always gets the
// current build; the cache is only the fallback. The API is never cached:
// stale requests or someone else's data are worse than an honest error.
// shortcut: old hashed bundles are never evicted; rename CACHE to clear them if it grows.
const CACHE = 'disasteraid-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Every page is the same index.html, so one copy serves any route offline.
  const key = req.mode === 'navigate' ? '/' : req;
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then(c => c.put(key, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(key)) ?? Response.error()),
  );
});
