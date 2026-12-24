const CACHE = 'app-grabacion-v3';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './src/app.js',
  './src/meter.js',
  './src/level.js',
  './src/limiter.js',
  './src/wav.js',
  './src/pcm-worklet.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          try {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          } catch {}
          return res;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
