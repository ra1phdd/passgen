const CACHE = 'passgen-shell-v1';
const BASE_PATH = new URL('.', self.location.href).pathname.replace(/\/$/, '');
const STATIC_ASSETS = [`${BASE_PATH}/`, `${BASE_PATH}/index.html`, `${BASE_PATH}/manifest.webmanifest`, `${BASE_PATH}/icon.svg`];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(STATIC_ASSETS)));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const path = url.pathname.startsWith(`${BASE_PATH}/`) ? url.pathname.slice(BASE_PATH.length) : url.pathname;
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || path === '/api' || path.startsWith('/api/')) return;
  // Only cache static assets from the precache list
  const isStaticAsset = STATIC_ASSETS.includes(url.pathname) || path.match(/\.(js|css|wasm|woff2?|svg|png|jpg|jpeg|webp)$/);
  if (!isStaticAsset) return;
  event.respondWith(caches.match(event.request).then(cached => {
    if (cached) return cached;
    return fetch(event.request).then(response => {
      if (!response.ok) return response;
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => undefined);
      return response;
    });
  }));
});
