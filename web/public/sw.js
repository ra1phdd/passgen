const BASE_PATH = new URL('.', self.location.href).pathname.replace(/\/$/, '');
const CACHE_PREFIX = `passgen-shell:${BASE_PATH}/:`;
const CACHE = `${CACHE_PREFIX}v3`;
const STATIC_ASSETS = [`${BASE_PATH}/`, `${BASE_PATH}/manifest.webmanifest`, `${BASE_PATH}/icon.svg`];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(STATIC_ASSETS)));
});
self.addEventListener('activate', event => event.waitUntil(
  caches.keys()
    .then(keys => Promise.all(
      keys
        .filter(key => (key.startsWith(CACHE_PREFIX) && key !== CACHE) || key === 'passgen-shell-v2' || key === 'passgen-shell-v1')
        .map(key => caches.delete(key))
    ))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const path = url.pathname.startsWith(`${BASE_PATH}/`) ? url.pathname.slice(BASE_PATH.length) : url.pathname;
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || path === '/api' || path.startsWith('/api/')) return;

  if (event.request.destination === 'document') {
    event.respondWith(
      fetch(event.request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => caches.match(event.request).then(cached => cached || Response.error()))
    );
    return;
  }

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
