import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';

const web = fileURLToPath(new URL('..', import.meta.url));
const vite = join(web, 'node_modules/vite/bin/vite.js');

it('packages a freshly compiled module and its Go shim instead of the checked-in pair', () => {
  const root = mkdtempSync(join(tmpdir(), 'passgen-source-build-'));
  try {
    const frontend = join(root, 'web');
    const publicDir = join(frontend, 'public');
    mkdirSync(publicDir, { recursive: true });
    for (const name of ['src', 'node_modules']) symlinkSync(join(web, name), join(frontend, name), 'dir');
    copyFileSync(join(web, 'index.html'), join(frontend, 'index.html'));
    for (const name of ['sw.js', 'manifest.webmanifest', 'icon.svg']) {
      copyFileSync(join(web, 'public', name), join(publicDir, name));
    }
    const stale = {
      'opaque.wasm': Buffer.of(0, 97, 115, 109, 1, 0, 0, 0),
      'wasm_exec.js': Buffer.from('// stale Go shim'),
    };
    for (const [name, bytes] of Object.entries(stale)) writeFileSync(join(publicDir, name), bytes);

    const command = './cmd/opaque-wasm';
    mkdirSync(join(root, command), { recursive: true });
    writeFileSync(join(root, 'go.mod'), 'module example.test/source-build\n\ngo 1.27.1\n');
    writeFileSync(join(root, command, 'main.go'), 'package main\nfunc main() { println("built from source") }\n');
    const goEnv = { ...process.env, GOOS: 'js', GOARCH: 'wasm', CGO_ENABLED: '0' };
    const reference = join(root, 'reference.wasm');
    execFileSync('go', ['build', '-trimpath', '-o', reference, command], { cwd: root, env: goEnv });
    const goroot = execFileSync('go', ['env', 'GOROOT'], { cwd: root, env: goEnv, encoding: 'utf8' }).trim();
    const expected = {
      'opaque.wasm': readFileSync(reference),
      'wasm_exec.js': readFileSync(join(goroot, 'lib/wasm/wasm_exec.js')),
    };

    execFileSync(process.execPath, [vite, 'build', '--config', join(web, 'vite.config.ts'), '--logLevel', 'warn'], {
      cwd: frontend,
      env: { ...process.env, NODE_ENV: 'production', VITE_BASE_PATH: '/passgen/', VITE_COMMIT_SHA: 'source-fixture' },
    });
    const dist = join(frontend, 'dist');
    const { window } = new JSDOM(readFileSync(join(dist, 'index.html'), 'utf8'));
    try {
      const wasm = window.document.querySelector('meta[name=opaque-wasm]').content;
      const shim = window.document.querySelector('script:not([type=module])').getAttribute('src');
      expect(wasm).toMatch(/^\/passgen\/assets\/opaque-[0-9a-f]{24}\/opaque\.wasm$/);
      expect(shim).toBe(wasm.replace(/opaque\.wasm$/, 'wasm_exec.js'));
      for (const [name, url] of [['opaque.wasm', wasm], ['wasm_exec.js', shim]]) {
        expect(readFileSync(join(dist, url.slice('/passgen/'.length))).equals(expected[name]), url).toBe(true);
        expect(readFileSync(join(dist, name)).equals(expected[name]), name).toBe(true);
        expect(readFileSync(join(publicDir, name)).equals(stale[name]), name).toBe(true);
      }
    } finally {
      window.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
