import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const [, , root, base] = process.argv;
const { window } = new JSDOM(readFileSync(join(root, 'dist/index.html'), 'utf8'), {
  url: `https://passgen.example.test${base}`,
});
const entry = window.document.querySelector('script[type=module]').getAttribute('src');
const registrations = [];
const requests = [];
console.log = console.error;
for (const name of ['window', 'document', 'navigator', 'sessionStorage', 'localStorage', 'MutationObserver']) {
  Object.defineProperty(globalThis, name, { value: name === 'window' ? window : window[name], configurable: true });
}
Object.defineProperty(window.navigator, 'serviceWorker', { value: {
  async register(url) { registrations.push(new URL(url, window.location.href).pathname); },
} });
const fetchFixture = async (target) => {
  const path = new URL(typeof target === 'string' || target instanceof URL ? target : target.url, window.location.href).pathname;
  requests.push(path);
  if (path.endsWith('/api/me')) return new Response(null, { status: 401 });
  return Response.json({ setup_required: false });
};
window.fetch = globalThis.fetch = fetchFixture;
window.Go = class {
  importObject = {};
  async run() { window.passgenOpaque = {}; }
};
WebAssembly.instantiateStreaming = window.WebAssembly.instantiateStreaming = async (response) => {
  await response;
  return { instance: {} };
};
try {
  await import(pathToFileURL(join(root, 'dist', entry.slice(base.length))).href);
  for (let attempt = 0; attempt < 100 && !requests.includes(`${base}api/setup/status`); attempt++) await delay(20);
  if (!requests.includes(`${base}api/setup/status`)) throw new Error('Built client did not reach setup status');
  process.stdout.write(JSON.stringify({ requests, registrations }));
} catch (error) {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  window.close();
}
