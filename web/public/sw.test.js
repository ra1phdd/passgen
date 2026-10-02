import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');

describe('service worker cache policy', () => {
  it('does not intercept API or non-GET requests', () => {
    expect(source).toContain("event.request.method !== 'GET'");
    expect(source).toContain("url.pathname.startsWith('/api/')");
  });

  it('only caches the shell and static asset extensions', () => {
    expect(source).toContain('STATIC_ASSETS');
    expect(source).toContain('/index.html');
    expect(source).toContain('js|css|wasm');
  });
});
