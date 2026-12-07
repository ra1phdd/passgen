import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
export const origin = 'https://passgen.example.test';

export function worker(base, script = source, storage = new Map()) {
  const listeners = new Map();
  const url = (request) => new URL(request.url ?? request, origin).href;
  const fetch = vi.fn(async () => { throw new Error('offline'); });
  const claim = vi.fn(async () => {});
  function cache(name) {
    if (!storage.has(name)) storage.set(name, new Map());
    const entries = storage.get(name);
    return {
      async addAll(requests) {
        for (const request of requests) entries.set(url(request), await fetch(request));
      },
      async match(request) { return entries.get(url(request))?.clone(); },
      async put(request, response) { entries.set(url(request), response); },
      async delete(request) { return entries.delete(url(request)); },
    };
  }
  runInNewContext(script, {
    URL, Request, Response, fetch,
    self: {
      location: new URL(`${base}/sw.js`, origin),
      addEventListener: (type, listener) => listeners.set(type, listener),
      clients: { claim },
    },
    caches: {
      keys: async () => [...storage.keys()],
      open: async (name) => cache(name),
      delete: async (name) => storage.delete(name),
      async match(request) {
        for (const entries of storage.values()) {
          const response = entries.get(url(request));
          if (response) return response.clone();
        }
      },
    },
  });
  function dispatch(type, data) {
    const work = [];
    let response;
    listeners.get(type)({ ...data, waitUntil: (pending) => work.push(pending), respondWith: (reply) => { response = reply; } });
    return { response, async done() { const result = await response; await Promise.all(work); return result; } };
  }
  function request(path, { destination = '', ...options } = {}) {
    const request = new Request(url(path), options);
    Object.defineProperty(request, 'destination', { value: destination });
    return dispatch('fetch', { request });
  }
  return { fetch, claim, storage, cache, dispatch, request };
}
