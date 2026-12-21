// Offline cache: app shell + library. Network first for the app files, cache as fallback.
const C = 'kadans-v1';
const FILES = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/model.js', 'js/graph.js', 'js/store.js', 'js/fit.js', 'js/zip.js', 'js/ble.js', 'js/ride.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && !e.request.url.includes('/data/')) { const cl = r.clone(); caches.open(C).then((c) => c.put(e.request, cl)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
