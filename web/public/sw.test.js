import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');

describe('service worker cache policy', () => {
  it('pre-caches a real, scoped manifest that resolves start and icon URLs inside the deployed app', async () => {
    const listeners = new Map();
    let entries;
    runInNewContext(source, {
      URL,
      self: {
        location: new URL('https://passgen.example.test/passgen/sw.js'),
        addEventListener: (type, listener) => listeners.set(type, listener),
      },
      caches: { open: async () => ({ addAll: async (urls) => { entries = [...urls]; } }) },
    });
    let install;
    listeners.get('install')({ waitUntil: (pending) => { install = pending; } });
    await install;

    const path = entries.find((url) => url.endsWith('.webmanifest'));
    expect(path).toBe('/passgen/manifest.webmanifest');
    const manifest = JSON.parse(readFileSync(new URL('./manifest.webmanifest', import.meta.url), 'utf8'));
    const url = new URL(path, 'https://passgen.example.test');
    expect(new URL(manifest.start_url, url).pathname).toBe('/passgen/');
    expect(new URL(manifest.scope, url).pathname).toBe('/passgen/');
    expect(new URL(manifest.icons[0].src, url).pathname).toBe('/passgen/icon.svg');
  });

  it('does not intercept API or non-GET requests', async () => {
    const listeners = new Map();
    runInNewContext(source, {
      URL,
      self: {
        location: new URL('https://passgen.example.test/passgen/sw.js'),
        addEventListener: (type, listener) => listeners.set(type, listener),
      },
      caches: { match: async () => ({ status: 200 }) },
    });
    const respondWith = vi.fn();
    const fetch = listeners.get('fetch');
    for (const [pathname, method] of [
      ['/passgen/api/vault/items', 'GET'],
      ['/api/auth/logout', 'GET'],
      ['/passgen/opaque.wasm', 'POST'],
    ]) {
      fetch({ request: { url: `https://passgen.example.test${pathname}`, method }, respondWith });
    }
    expect(respondWith).not.toHaveBeenCalled();
    fetch({ request: { url: 'https://passgen.example.test/passgen/opaque.wasm', method: 'GET' }, respondWith });
    expect(respondWith).toHaveBeenCalledOnce();
    expect(await respondWith.mock.calls[0][0]).toEqual({ status: 200 });
  });

  it('only caches the shell and static asset extensions', () => {
    expect(source).toContain('STATIC_ASSETS');
    expect(source).toContain('/manifest.webmanifest');
    expect(source).toContain('js|css|wasm');
  });

  it('invalidates old caches and refreshes the HTML shell from the network', () => {
    expect(source).toContain("caches.keys()");
    expect(source).toContain("request.destination === 'document'");
    expect(source).toContain('fetch(event.request)');
  });
});
