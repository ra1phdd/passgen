import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { worker } from './sw-harness.js';

const web = fileURLToPath(new URL('..', import.meta.url));
const vite = join(web, 'node_modules/vite/bin/vite.js');

async function withBuildFixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'passgen-web-build-'));
  try {
    for (const name of ['src', 'node_modules']) symlinkSync(join(web, name), join(root, name), 'dir');
    copyFileSync(join(web, 'index.html'), join(root, 'index.html'));
    cpSync(join(web, 'public'), join(root, 'public'), { recursive: true });
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('VITE_')) delete env[name];
    function build(overrides = {}) {
      execFileSync(process.execPath, [vite, 'build', '--config', join(web, 'vite.config.ts'), '--logLevel', 'warn'], {
        cwd: root,
        env: { ...env, ...overrides, NODE_ENV: 'production' },
        stdio: 'pipe',
      });
      const html = readFileSync(join(root, 'dist/index.html'), 'utf8');
      return new JSDOM(html).window.document;
    }
    await run({ root, build });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('builds the whole subpath from web/.env', () => withBuildFixture(async ({ root, build }) => {
  writeFileSync(join(root, '.env'), 'VITE_BASE_PATH=/passgen\n');
  const page = build();
  expect(page.querySelector('link[rel=manifest]').getAttribute('href')).toBe('/passgen/manifest.webmanifest');
  expect(page.querySelector('link[rel=icon]').getAttribute('href')).toBe('/passgen/icon.svg');
  expect(page.querySelector('meta[name=base-path]').content).toBe('/passgen');
  const entry = page.querySelector('script[type=module]').getAttribute('src');
  expect(entry).toMatch(/^\/passgen\/assets\/.+\.js$/);
  expect(readFileSync(join(root, 'dist', entry.slice('/passgen/'.length))).length).toBeGreaterThan(0);
  expect(page.querySelector('meta[name=opaque-wasm]').content.startsWith('/passgen/assets/opaque-')).toBe(true);

  const { requests, registrations } = await runEntry(root, '/passgen/');
  expect(requests).toContain('/passgen/api/setup/status');
  expect(registrations).toEqual(['/passgen/sw.js']);
}), 30_000);

async function runEntry(root, base) {
  const { window } = new JSDOM(readFileSync(join(root, 'dist/index.html'), 'utf8'), {
    url: `https://passgen.example.test${base}`, runScripts: 'outside-only',
  });
  const entry = window.document.querySelector('script[type=module]').getAttribute('src');
  const registrations = [];
  const requests = [];
  Object.defineProperty(window.navigator, 'serviceWorker', { value: {
    async register(url) { registrations.push(new URL(url, window.location.href).pathname); },
  } });
  // Exercise the real compiled entry, with HTTP and the WASM engine as local test boundaries.
  window.fetch = async (target) => {
    const path = new URL(target, window.location.href).pathname;
    requests.push(path);
    if (path.endsWith('/api/me')) return new Response(null, { status: 401 });
    return Response.json({ setup_required: false });
  };
  window.Go = class {
    importObject = {};
    async run() { window.passgenOpaque = {}; }
  };
  window.WebAssembly.instantiateStreaming = async (response) => {
    await response;
    return { instance: {} };
  };
  try {
    window.eval(readFileSync(join(root, 'dist', entry.slice(base.length)), 'utf8'));
    await expect.poll(() => requests).toContain(`${base}api/setup/status`);
    return { requests, registrations };
  } finally {
    window.close();
  }
}

it.each(['/', '/passgen/'])('requests the pinned WASM URL from the built client at %s', (base) => withBuildFixture(async ({ root, build }) => {
  const page = build({ VITE_BASE_PATH: base });
  const { requests } = await runEntry(root, base);
  expect(requests).toContain(page.querySelector('meta[name=opaque-wasm]').content);
  expect(requests).not.toContain(`${base}opaque.wasm`);
}), 30_000);

it('prefers the exported base path over web/.env', () => withBuildFixture(({ root, build }) => {
  writeFileSync(join(root, '.env'), 'VITE_BASE_PATH=/passgen\n');
  const page = build({ VITE_BASE_PATH: '/nested/app' });
  expect(page.querySelector('link[rel=manifest]').getAttribute('href')).toBe('/nested/app/manifest.webmanifest');
  expect(page.querySelector('meta[name=base-path]').content).toBe('/nested/app');
}), 30_000);

it('does not ship the service worker test or unlisted public files', () => withBuildFixture(({ root, build }) => {
  writeFileSync(join(root, 'public/unknown-public.js'), '// test-only fixture');
  build();
  expect(existsSync(join(root, 'dist/sw.test.js'))).toBe(false);
  expect(existsSync(join(root, 'dist/sw.js'))).toBe(true);
  expect(existsSync(join(root, 'dist/unknown-public.js'))).toBe(false);
}), 30_000);

it('renews the worker cache when a mutable public asset changes', () => withBuildFixture(({ root, build }) => {
  build();
  const firstWorker = readFileSync(join(root, 'dist/sw.js'), 'utf8');
  writeFileSync(join(root, 'public/icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  build();
  const secondWorker = readFileSync(join(root, 'dist/sw.js'), 'utf8');
  expect(secondWorker === firstWorker).toBe(false);
}), 30_000);

it.each(['/', '/passgen/'])('pins both OPAQUE files to the same content version at %s', (base) => withBuildFixture(({ root, build }) => {
  const readPair = () => {
    const page = build({ VITE_BASE_PATH: base });
    const shim = page.querySelector('script:not([type=module])').getAttribute('src');
    expect(shim).toMatch(/\/assets\/opaque-[0-9a-f]{24}\/wasm_exec\.js$/);
    const wasm = page.querySelector('meta[name=opaque-wasm]').content;
    expect(wasm).toBe(shim.replace(/wasm_exec\.js$/, 'opaque.wasm'));
    expect(shim.startsWith(`${base}assets/`)).toBe(true);
    for (const [url, name] of [[shim, 'wasm_exec.js'], [wasm, 'opaque.wasm']]) {
      expect(readFileSync(join(root, 'dist', url.slice(base.length))).equals(readFileSync(join(root, 'public', name)))).toBe(true);
    }
    return { shim, wasm };
  };
  const wasmPath = join(root, 'public/opaque.wasm');
  const previousBytes = readFileSync(wasmPath);
  const initial = readPair();
  writeFileSync(wasmPath, Buffer.concat([previousBytes, Buffer.of(1)]));
  const update = readPair();
  expect(update.shim).not.toBe(initial.shim);
  expect(update.wasm).not.toBe(initial.wasm);
  writeFileSync(wasmPath, previousBytes);
  expect(readPair()).toEqual(initial);
}), 30_000);

it.each(['/', '/passgen/'])('binds the installed worker cache to release assets at %s', async (base) => {
  await withBuildFixture(async ({ root, build }) => {
    const storage = new Map();
    const scope = base.slice(0, -1);
    async function release() {
      const page = build({ VITE_BASE_PATH: base });
      const script = readFileSync(join(root, 'dist/sw.js'), 'utf8');
      const sw = worker(scope, script, storage);
      const entries = {
        [page.querySelector('script[type=module]').getAttribute('src')]: 'text/javascript',
        [page.querySelector('link[rel=stylesheet]').getAttribute('href')]: 'text/css',
        [page.querySelector('script:not([type=module])').getAttribute('src')]: 'text/javascript',
        [page.querySelector('meta[name=opaque-wasm]').content]: 'application/wasm',
      };
      const css = page.querySelector('link[rel=stylesheet]').getAttribute('href');
      const styles = readFileSync(join(root, 'dist', css.slice(base.length)), 'utf8');
      for (const [, font] of styles.matchAll(/url\(["']?([^"'()]+\.ttf)["']?\)/g)) {
        entries[new URL(font, `https://passgen.example.test${css}`).pathname] = 'font/ttf';
      }
      expect(sw.request(Object.keys(entries)[0]).response).toBeDefined();
      sw.fetch.mockImplementation(async (request) => {
        const path = new URL(request.url).pathname;
        const contentType = entries[path] ?? {
          [base]: 'text/html',
          [`${base}icon.svg`]: 'image/svg+xml',
          [`${base}manifest.webmanifest`]: 'application/manifest+json',
        }[path];
        if (!contentType) throw new Error('not a release asset');
        const body = readFileSync(join(root, 'dist', path === base ? 'index.html' : path.slice(base.length)));
        return new Response(body, { headers: { 'Content-Type': contentType } });
      });
      await sw.dispatch('install').done();
      // A freshly installed or waiting worker must be usable offline before it
      // has served any controlled navigation or subresource requests.
      sw.fetch.mockRejectedValue(new Error('offline'));
      expect((await (await sw.request(base, { destination: 'document' }).done()).text())).toContain(page.querySelector('meta[name=passgen-release]').content);
      for (const path of Object.keys(entries)) {
        const response = await sw.request(path).done();
        expect(response.status, path).toBe(200);
        expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(join(root, 'dist', path.slice(base.length))))).toBe(true);
      }
      await sw.dispatch('activate').done();
      expect(sw.request(`${base}assets/unknown-ABCD1234.js`).response).toBeUndefined();
      return { sw, script, wasm: page.querySelector('meta[name=opaque-wasm]').content };
    }
    const wasmPath = join(root, 'public/opaque.wasm');
    const original = readFileSync(wasmPath);
    const initial = await release();
    const initialShell = readFileSync(join(root, 'dist/index.html'), 'utf8');
    const cachedInitialShell = await (await initial.sw.request(base, { destination: 'document' }).done()).text();
    expect(cachedInitialShell).toBe(initialShell);
    writeFileSync(wasmPath, Buffer.concat([original, Buffer.of(1)]));
    build({ VITE_BASE_PATH: base });
    const updatedShell = readFileSync(join(root, 'dist/index.html'), 'utf8');
    expect(updatedShell === initialShell).toBe(false);
    // The existing worker may still control tabs while its successor is waiting.
    initial.sw.fetch.mockResolvedValueOnce(new Response(updatedShell, { headers: { 'Content-Type': 'text/html' } }));
    expect(await (await initial.sw.request(base, { destination: 'document' }).done()).text()).toBe(updatedShell);
    expect(await (await initial.sw.request(base, { destination: 'document' }).done()).text()).toBe(cachedInitialShell);
    const update = await release();
    expect(update.script).not.toBe(initial.script);
    expect(update.wasm).not.toBe(initial.wasm);
    expect(update.sw.request(initial.wasm).response).toBeUndefined();
    expect(storage.size).toBe(1);
    writeFileSync(wasmPath, original);
    const rollback = await release();
    expect(rollback.script).toBe(initial.script);
    expect(rollback.wasm).toBe(initial.wasm);
    expect(rollback.sw.request(update.wasm).response).toBeUndefined();
    expect(storage.size).toBe(1);
  });
}, 30_000);
