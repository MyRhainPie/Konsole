const CACHE_NAME = 'konsole-32bit-v7';

// Zero external CDNs: precache all local app assets and local jsQR.js using
// relative URLs resolved against registration scope (works on GitHub Pages
// subpaths like https://user.github.io/repo/ as well as root domains).
// Optional: to use a local pixel font offline, drop a single .woff2 file in
// the repo root (or /fonts/) and uncomment './fonts/pixel.woff2' below.
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './jsQR.js',
  './qr-cv.js',
  './qr-worker.js',
  './qr-scanner.js',
  './konsole.js',
  './konsole-core.js',
  './icon.svg',
  './pwa-192x192.png',
  './pwa-512x512.png',
  './pwa-maskable-512x512.png',
  './apple-touch-icon.png',
  // './fonts/pixel.woff2',
];

const BUILD_ASSETS = /* __PRECACHE_BUILD_ASSETS__ */ [];

const PRECACHE_PATHS = Array.from(new Set([...CORE_ASSETS, ...BUILD_ASSETS]));

function resolveScopeUrl(relativePath) {
  return new URL(relativePath, self.registration.scope).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_PATHS.map(async (path) => {
            const url = resolveScopeUrl(path);
            const response = await fetch(url, { credentials: 'same-origin' });
            if (response.ok && !response.redirected) {
              await cache.put(url, response);
            }
          })
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const indexUrl = resolveScopeUrl('./index.html');
  const rootUrl = resolveScopeUrl('./');

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !response.redirected) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(indexUrl, copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedIndex = await caches.match(indexUrl);
          if (cachedIndex) return cachedIndex;
          return caches.match(rootUrl);
        })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok && !response.redirected && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
