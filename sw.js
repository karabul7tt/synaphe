// Synaphe PWA Service Worker
// Enables native "Install App" on Android, Windows, macOS Chrome/Edge & iOS standalone launch.

const CACHE_NAME = 'synaphe-app-v3';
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

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls or installer downloads
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/download/')) return;

  // Network-first with 6s timeout for HTML navigations (resilient on slow Wi-Fi / mobile)
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      new Promise((resolve) => {
        let settled = false;
        const done = (res) => {
          if (!settled) {
            settled = true;
            resolve(res);
          }
        };
        const fallback = () =>
          caches.match(req).then((r) => r || caches.match('/app')).then((cached) =>
            cached || new Response('Çevrimdışı — bağlantı kurulduğunda sayfayı yenileyin.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' }
            })
          );

        const timer = setTimeout(() => {
          caches.match(req).then((r) => r || caches.match('/app')).then((cached) => {
            if (cached) done(cached);
          });
        }, 6000);

        fetch(req)
          .then((res) => {
            clearTimeout(timer);
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
            }
            done(res);
          })
          .catch(() => {
            clearTimeout(timer);
            fallback().then(done);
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
