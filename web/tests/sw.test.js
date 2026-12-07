import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { worker, origin } from './sw-harness.js';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));

const html = (text, headers) => new Response(text, { headers: { 'Content-Type': 'text/html', ...headers } });

describe.each(['', '/passgen'])('service worker at %s', (base) => {
  const shell = `${base}/`;
  const scope = `passgen-shell:${shell}:`;

  it('pre-caches the shell and real manifest using URLs within its scope', async () => {
    const sw = worker(base);
    const assets = {
      [shell]: html('shell'),
      [`${base}/manifest.webmanifest`]: new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/manifest+json' } }),
      [`${base}/icon.svg`]: new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
    };
    sw.fetch.mockImplementation(async (request) => assets[new URL(request.url ?? request, origin).pathname].clone());
    await sw.dispatch('install').done();
    const entries = [...sw.storage.values()][0];
    expect([...entries.keys()].sort()).toEqual(Object.keys(assets).map((path) => origin + path).sort());
    const manifestURL = `${origin}${base}/manifest.webmanifest`;
    const saved = await entries.get(manifestURL).json();
    expect(new URL(saved.start_url, manifestURL).pathname).toBe(shell);
    expect(new URL(saved.scope, manifestURL).pathname).toBe(shell);
    expect(new URL(saved.icons[0].src, manifestURL).pathname).toBe(`${base}/icon.svg`);
  });

  it.each(['document', 'image'])('does not save a no-store %s response while installing', async (kind) => {
    const sw = worker(base);
    const protectedPath = kind === 'document' ? shell : `${base}/icon.svg`;
    sw.fetch.mockImplementation(async (request) => {
      const path = new URL(request.url ?? request, origin).pathname;
      const headers = path === protectedPath ? { 'Cache-Control': 'no-store' } : {};
      if (path === shell) return html('shell', headers);
      if (path.endsWith('.svg')) return new Response('<svg/>', { headers: { ...headers, 'Content-Type': 'image/svg+xml' } });
      return new Response('{}', { headers: { ...headers, 'Content-Type': 'application/manifest+json' } });
    });
    await sw.dispatch('install').done();
    expect([...sw.storage.values()][0].has(origin + protectedPath)).toBe(false);
  });

  it('removes only obsolete Passgen caches belonging to this scope before claiming clients', async () => {
    const sw = worker(base);
    const otherScope = base ? 'passgen-shell:/:v3' : 'passgen-shell:/passgen/:v3';
    for (const key of [`${scope}v3`, otherScope, 'passgen-shell-v1', 'passgen-shell-v2', 'unrelated']) sw.cache(key);
    const surviving = [otherScope, 'unrelated', ...(base ? ['passgen-shell-v1', 'passgen-shell-v2'] : [])];
    sw.claim.mockImplementation(async () => expect([...sw.storage.keys()].sort()).toEqual(surviving.sort()));
    await sw.dispatch('activate').done();
    expect(sw.claim).toHaveBeenCalledOnce();
  });

  it('serves the fresh shell first and uses only its own cached shell if offline', async () => {
    const sw = worker(base);
    await sw.cache('unrelated').put(shell, html('another application'));
    sw.fetch.mockResolvedValueOnce(html('new page'));
    expect(await (await sw.request(shell, { destination: 'document' }).done()).text()).toBe('new page');
    expect(await (await sw.request(shell, { destination: 'document' }).done()).text()).toBe('new page');
  });

  it('does not cache or replay a no-store shell response', async () => {
    const sw = worker(base);
    sw.fetch.mockResolvedValueOnce(html('previous page'));
    await sw.request(shell, { destination: 'document' }).done();
    sw.fetch.mockResolvedValueOnce(html('no-store page', { 'Cache-Control': 'max-age=0, No-Store' }));
    expect(await (await sw.request(shell, { destination: 'document' }).done()).text()).toBe('no-store page');
    expect((await sw.request(shell, { destination: 'document' }).done()).type).toBe('error');
  });

  it('does not intercept API, out-of-scope, variant or unlisted requests', () => {
    const sw = worker(base);
    sw.fetch.mockImplementation(async () => new Response('unexpected'));
    for (const [path, options] of [
      ['/api', { destination: 'document' }],
      ['/api/auth/logout', {}],
      [`${base}/api`, { destination: 'document' }],
      [`${base}/api/vault/items.js`, { destination: 'script' }],
      [`${base}/opaque.wasm`, { method: 'POST' }],
      [`${base}/assets/user-export.js`, { destination: 'script' }],
      [`${base}/settings`, { destination: 'document' }],
      [`${shell}?variant=1`, { destination: 'document' }],
      [shell, { destination: 'document', cache: 'no-store' }],
      [`${base}/icon.svg`, { headers: { Range: 'bytes=0-9' } }],
      ['https://other.example.test/icon.svg', { destination: 'image' }],
      ...(base ? [['/icon.svg', { destination: 'image' }]] : []),
    ]) {
      expect(sw.request(path, options).response, path).toBeUndefined();
    }
    expect(sw.fetch).not.toHaveBeenCalled();
  });

  it.each(['js', 'external JS', 'versioned WASM'])('only caches build-listed assets with matching MIME: %s', async (kind) => {
    const js = '/assets/index-ABCD1234.js';
    const wasm = '/assets/opaque-000000000000000000000001/opaque.wasm';
    const script = source.replace('/* release assets */ []', JSON.stringify([[js, 'script'], [wasm, 'wasm']]));
    const sw = worker(base, script);
    const path = kind === 'versioned WASM' ? wasm : js;
    sw.fetch.mockResolvedValueOnce(html('incorrect MIME'));
    const fresh = sw.request(base + path);
    expect(fresh.response).toBeDefined();
    expect(await (await fresh.done()).text()).toBe('incorrect MIME');
    const currentResponse = new Response('asset', { headers: {
      'Content-Type': kind === 'versioned WASM' ? 'application/wasm' : 'text/javascript',
    } });
    if (kind === 'external JS') Object.defineProperty(currentResponse, 'redirected', { value: true });
    sw.fetch.mockResolvedValueOnce(currentResponse);
    expect(await (await sw.request(base + path).done()).text()).toBe('asset');
    const offline = await sw.request(base + path).done();
    if (kind === 'external JS') expect(offline.type).toBe('error');
    else expect(await offline.text()).toBe('asset');
  });

  it.each(['wasm_exec.js', 'opaque.wasm'])('does not replay the legacy mutable %s URL from Cache Storage', async (file) => {
    const sw = worker(base);
    const path = `${base}/${file}`;
    await sw.cache(`${scope}v3`).put(path, new Response('stale'));
    sw.fetch.mockResolvedValueOnce(new Response('current'));
    expect(await (await sw.request(path).done()).text()).toBe('current');
    expect(sw.fetch).toHaveBeenCalledWith(expect.objectContaining({ url: `${origin}${path}` }), { cache: 'no-store' });
    await expect(sw.request(path).done()).rejects.toThrow('offline');
  });
});
