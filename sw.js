// Offline support. The app files are cached on install; at run time the network wins when it is
// reachable (so updates arrive immediately and files never mix versions), and the cache answers
// when it is not. opencv.js (11 MB, never changes) is served cache-first.
const CACHE = 'camscanner-v1';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/styles.css',
  'js/app.js', 'js/camera.js', 'js/editor.js', 'js/pdf.js', 'js/scanner.js', 'js/store.js', 'js/worker.js',
  'opencv.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    // Cache Storage is shared by every app on this origin (github.io/<user>): only ever touch our own old versions
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('camscanner-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const cacheFirst = url.pathname.endsWith('/opencv.js');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (cacheFirst && hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return hit || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }
  })());
});
