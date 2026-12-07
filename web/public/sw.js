const BASE_PATH = new URL('.', self.location.href).pathname.replace(/\/$/, '');
const CACHE_PREFIX = `passgen-shell:${BASE_PATH}/:`;
const RELEASE = /* release revision */ "dev";
const CACHE = `${CACHE_PREFIX}v4:${RELEASE}`;
const SHELL = `${BASE_PATH}/`;
const RELEASE_ASSETS = /* release assets */ [];
const STATIC_ASSETS = new Map([
  [`${BASE_PATH}/manifest.webmanifest`, 'manifest'],
  [`${BASE_PATH}/icon.svg`, 'svg'],
]);
const ASSETS = new Map([...STATIC_ASSETS, ...RELEASE_ASSETS.map(([path, kind]) => [`${BASE_PATH}${path}`, kind])]);
const LEGACY_OPAQUE = new Set([`${BASE_PATH}/opaque.wasm`, `${BASE_PATH}/wasm_exec.js`]);
const NON_CACHEABLE = /(?:^|,)\s*(?:no-store|private)\b/i;
const CONTENT_TYPES = {
  document: /^text\/html\b/i,
  manifest: /^application\/(?:manifest\+json|json)\b/i,
  svg: /^image\/svg\+xml\b/i,
  script: /^(?:text|application)\/(?:java|ecma)script\b/i,
  style: /^text\/css\b/i,
  font: /^(?:font\/(?:ttf|woff2?)|application\/(?:x-font-ttf|font-woff))\b/i,
  wasm: /^application\/wasm\b/i,
};

async function updateCache(cache, request, response, kind) {
  if (NON_CACHEABLE.test(response.headers.get('Cache-Control') ?? '')) {
    await cache.delete(request);
    return;
  }
  if (response.status !== 200 || response.redirected || response.type === 'opaque' ||
      !CONTENT_TYPES[kind].test(response.headers.get('Content-Type') ?? '')) return;
  const copy = response.clone();
  // An old worker may still control tabs after the server has switched releases.
  // Serve the new HTML online, but keep the offline shell tied to this worker's assets.
  if (kind === 'document' && RELEASE !== 'dev' &&
      !(await copy.clone().text()).includes(`<meta name="passgen-release" content="${RELEASE}">`)) return;
  await cache.put(request, copy);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Populate the versioned assets before publishing the offline shell. A
    // first install or a waiting update may never serve an online page.
    for (const [path, kind] of [...ASSETS, [SHELL, 'document']]) {
      const request = new Request(new URL(path, self.location.origin));
      const response = await fetch(request, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not pre-cache ${path}`);
      await updateCache(cache, request, response, kind);
    }
  })());
});

self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  const obsolete = keys.filter(key => (key.startsWith(CACHE_PREFIX) && key !== CACHE) ||
    (!BASE_PATH && (key === 'passgen-shell-v1' || key === 'passgen-shell-v2')));
  await Promise.all(obsolete.map(key => caches.delete(key)));
  await self.clients.claim();
})()));

async function serve(request, kind) {
  const mutable = kind === 'document';
  const cache = await caches.open(CACHE).catch(() => undefined);
  if (!mutable) {
    const cached = await cache?.match(request).catch(() => undefined);
    if (cached) return cached;
  }
  let response;
  try {
    response = await fetch(request, mutable ? { cache: 'no-store' } : undefined);
  } catch {
    if (!mutable) return Response.error();
    return await cache?.match(request).catch(() => undefined) ?? Response.error();
  }
  await (cache && updateCache(cache, request, response, kind).catch(() => undefined));
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
      request.cache === 'no-store' || request.headers.has('Authorization') || request.headers.has('Range')) return;

  if (LEGACY_OPAQUE.has(url.pathname)) {
    // Older pages still reference these mutable names. Never replay a cached copy.
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }
  const kind = request.destination === 'document'
    ? (url.pathname === SHELL ? 'document' : undefined)
    : ASSETS.get(url.pathname);
  if (kind) event.respondWith(serve(request, kind));
});
