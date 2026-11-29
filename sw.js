// Synaphe PWA Service Worker
// Enables real native "Install App" on Android, Windows, macOS Chrome/Edge & iOS standalone launch.

const CACHE_NAME = 'synaphe-app-v2';
const SHELL_ASSETS = [
  '/app',
  '/static/manifest.json',
  '/static/synaphe-butterfly.png',
  '/static/icon-192.png',
  '/static/icon-512.png',
  '/static/apple-touch-icon.png',
  '/favicon.ico'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache API calls
  if (url.pathname.startsWith('/api/')) return;

  // Network-first with 6s timeout for HTML pages (resilient on slow school/cafe Wi-Fi)
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      new Promise((resolve) => {
        let settled = false;
        const fallback = () => caches.match(req).then((r) => r || caches.match('/app'));
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            fallback().then((cached) => { if (cached) resolve(cached); });
          }
        }, 6000);
        fetch(req)
          .then((res) => {
            clearTimeout(timer);
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
            if (!settled) { settled = true; resolve(res); }
          })
          .catch(() => {
            clearTimeout(timer);
            if (!settled) { settled = true; fallback().then(resolve); }
          });
      })
    );
    return;
  }

  // Cache-first for static icons/images
  if (url.pathname.startsWith('/static/')) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
  }
});
