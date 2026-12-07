// Runs installed-PWA tests on loopback with isolated Chrome profiles and synthetic builds.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {tmpdir} = require('node:os');
const {appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {extname, join} = require('node:path');
const {chromium} = require(process.env.PASSGEN_PLAYWRIGHT_MODULE || 'playwright-core');
const chrome = process.env.PASSGEN_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const web = join(__dirname, '../../web');
const run = mkdtempSync(join(process.env.PASSGEN_DRILL_SCRATCH || tmpdir(), 'passgen-pwa-rollout-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITE_')));
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";
const types = {'.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.wasm':'application/wasm','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const emit = (event, data = {}) => {
  const line = JSON.stringify({event, ...data});
  appendFileSync(join(run, 'evidence.jsonl'), `${line}\n`);
  console.log(line);
};
function build(base, release) {
  const root = join(run, `${base === '/' ? 'root' : 'passgen'}-${release}`);
  mkdirSync(root);
  for (const name of ['src','node_modules']) symlinkSync(join(web,name), join(root,name), 'dir');
  for (const name of ['index.html']) copyFileSync(join(web,name),join(root,name));
  mkdirSync(join(root,'public'));
  for (const name of ['icon.svg','manifest.webmanifest','opaque.wasm','sw.js','wasm_exec.js']) copyFileSync(join(web,'public',name),join(root,'public',name));
  if (release === 'b') appendFileSync(join(root,'public','wasm_exec.js'),'\n// synthetic release B marker\n');
  writeFileSync(join(root,'.env'),`VITE_BASE_PATH=${base}\nVITE_COMMIT_SHA=local-${release === 'b' ? 'b' : 'a'}\n`);
  execFileSync(process.execPath,[join(web,'node_modules/vite/bin/vite.js'),'build','--config',join(web,'vite.config.ts'),'--logLevel','warn'],{cwd:root,env:{...env,NODE_ENV:'production'},stdio:'pipe'});
  const dist = join(root,'dist');
  const html = readFileSync(join(dist,'index.html'),'utf8');
  const id = html.match(/<meta name="passgen-release" content="([^"\s]+)">/)[1];
  const wasm = html.match(/<meta name="opaque-wasm" content="([^"\s]+)"/)[1];
  const shim = html.match(/<script src="([^"\s]+\/wasm_exec\.js)"/)[1];
  const entry = html.match(/<script type="module"[^>]+src="([^"\s]+)"/)[1];
  const css = html.match(/<link rel="stylesheet"[^>]+href="([^"\s]+)"/)[1];
  const digests = Object.fromEntries([shim,wasm,entry,css].map(url => [url,sha(readFileSync(join(dist,url.slice(base.length))))]));
  assert.equal(wasm, shim.replace(/wasm_exec\.js$/, 'opaque.wasm'));
  return {dist,id,wasm,shim,entry,css,digests,worker:sha(readFileSync(join(dist,'sw.js')))};
}
async function snapshot(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const content = {};
    for (const name of (await caches.keys()).sort()) {
      const cache = await caches.open(name);
      content[name] = {};
      for (const req of await cache.keys()) {
        const path = new URL(req.url).pathname;
        const res = await cache.match(req);
        const body = await res.arrayBuffer();
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',body))].map(b => b.toString(16).padStart(2,'0')).join('');
        const shell = res.headers.get('content-type')?.startsWith('text/html') ? new DOMParser().parseFromString(new TextDecoder().decode(body),'text/html').querySelector('meta[name=passgen-release]')?.content : undefined;
        content[name][path] = {digest, ...(shell ? {shell} : {})};
      }
    }
    return {standalone:matchMedia('(display-mode: standalone)').matches, release:document.querySelector('meta[name=passgen-release]')?.content, opaqueReady:!!window.passgenOpaque, rendered:!!document.querySelector('#root')?.textContent.trim(), scope:reg?.scope, active:reg?.active?.state, waiting:reg?.waiting?.state, controller:navigator.serviceWorker.controller?.scriptURL, caches:content};
  });
}
async function controlled(page, expected) {
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.waitForFunction(id => document.querySelector('meta[name=passgen-release]')?.content === id, expected.id);
  await page.waitForFunction(() => !!window.passgenOpaque && !!document.querySelector('#root')?.textContent.trim(), null, {timeout: 7_000});
}
function verify(body, {expectedPage, expectedCache, base, origin, sibling, standalone, waiting}) {
  assert.equal(body.standalone, standalone);
  assert.equal(body.opaqueReady, true);
  assert.equal(body.rendered, true);
  assert.equal(body.scope, `${origin}${base}`);
  assert.equal(body.controller, `${origin}${base}sw.js`);
  assert.equal(body.active,'activated');
  assert.equal(body.waiting,waiting ? 'installed' : undefined);
  assert.equal(body.release,expectedPage.id);
  const cacheKey = `passgen-shell:${base}:v4:${expectedCache.id}`;
  assert.deepEqual(Object.keys(body.caches).sort(),[cacheKey,sibling,...(waiting ? [`passgen-shell:${base}:v4:${waiting.id}`] : [])].sort());
  const own = body.caches[cacheKey];
  assert.equal(own[base]?.shell, expectedCache.id);
  for (const [asset,digest] of Object.entries(expectedCache.digests)) assert.equal(own[asset]?.digest,digest,`missing/mismatched cached ${asset} in ${cacheKey}`);
  for (const key of Object.keys(own)) assert(!key.startsWith(`${base}api/`) && key !== `${base}opaque.wasm` && key !== `${base}wasm_exec.js`, `ineligible URL cached: ${key}`);
  assert.equal(body.caches[sibling]['/sibling-sentinel']?.digest,sha('scope canary'));
}
async function check(base) {
  const a = build(base,'a');
  const b = build(base,'b');
  const rollback = build(base,'rollback');
  assert.notEqual(a.id,b.id); assert.notEqual(a.worker,b.worker); assert.notEqual(a.wasm,b.wasm); assert.notEqual(a.shim,b.shim);
  assert.equal(a.id,rollback.id); assert.equal(a.worker,rollback.worker); assert.deepEqual(a.digests,rollback.digests);
  assert.equal(a.digests[a.wasm],b.digests[b.wasm]);
  assert.notEqual(a.digests[a.shim],b.digests[b.shim]);
  let release = a;
  let offline = false;
  const hits = [];
  const server = createServer((req,res) => {
    const pathname = new URL(req.url,'http://127.0.0.1').pathname;
    hits.push({path:pathname,offline,release:release.id,method:req.method});
    if (offline) { req.socket.destroy(); return; }
    res.setHeader('content-security-policy',csp);
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('cache-control','no-cache');
    if (pathname.startsWith(`${base}api/`)) {
      res.setHeader('content-type','application/json');
      res.setHeader('cache-control','no-store');
      if (pathname === `${base}api/setup/status` && req.method === 'GET') res.end(JSON.stringify({setup_required:false}));
      else { res.statusCode = 401; res.end('{}'); }
      return;
    }
    if (!pathname.startsWith(base)) {res.statusCode = 404; res.end(); return;}
    const name = pathname === base ? 'index.html' : pathname.slice(base.length);
    try {
      const body = readFileSync(join(release.dist,name));
      res.setHeader('content-type',types[extname(name)] || 'application/octet-stream');
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const manifestId = `${origin}${base}`;
  const sibling = base === '/' ? 'passgen-shell:/passgen/:canary' : 'passgen-shell:/:canary';
  const profile = join(run,base === '/' ? 'chrome-root' : 'chrome-passgen');
  const context = await chromium.launchPersistentContext(profile,{executablePath:chrome,headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server','--no-first-run','--disable-sync','--disable-component-update']});
  const control = context.pages()[0];
  const master = await context.newCDPSession(control);
  const versions = new Map();
  master.on('ServiceWorker.workerVersionUpdated',({versions: updates}) => {
    for (const version of updates) {
      versions.set(version.versionId,version);
      if (version.scriptURL === `${origin}${base}sw.js`) emit('worker-lifecycle',{base,status:version.status,versionId:version.versionId,controlled:version.controlledClients?.length ?? 0});
    }
  });
  await master.send('ServiceWorker.enable');
  let installed = false;
  const stages = [];
  const log = (label, body, extra={}) => {
    emit(label,{base, ...body, ...extra});
    stages.push(label);
  };
  function setRelease(next) {release=next; log('origin-release',{id:next.id,workerSHA256:next.worker});}
  async function launch() {
    const next = context.waitForEvent('page');
    const {targetId} = await master.send('PWA.launch',{manifestId});
    const app = await next;
    await app.waitForURL(manifestId);
    assert(await app.evaluate(() => matchMedia('(display-mode: standalone)').matches));
    return {app,targetId};
  }
  async function report(page,label,expectedPage,expectedCache,opts={}) {
    const state = await snapshot(page);
    log(label,state,opts.targetId ? {targetId:opts.targetId} : {});
    verify(state,{expectedPage,expectedCache,origin,base,sibling,standalone:opts.standalone ?? true,waiting:opts.waiting});
  }
  async function offlineNavigation({app,label,expected,waiting,targetId}) {
    const start = hits.length;
    offline = true;
    try {
      const navigation = await app.goto(manifestId);
      assert.equal(navigation?.status(),200);
      assert.equal(navigation?.fromServiceWorker(),true);
      await controlled(app,expected);
      assert(hits.slice(start).some(hit => hit.path === base && hit.offline));
      assert(!hits.slice(start).some(hit => Object.keys(expected.digests).includes(hit.path)),'offline release assets escaped to network');
      await report(app,label,expected,expected,{waiting,targetId});
    } finally { offline = false; }
  }
  async function rollover(from, to, phase) {
    const {app,targetId} = await launch();
    await controlled(app,from);
    setRelease(to);
    await app.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await app.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state === 'installed');
    const online = await app.goto(manifestId);
    assert.equal(online?.fromServiceWorker(),true);
    await controlled(app,to);
    await report(app,`${phase}-waiting-new-html-online`,to,from,{waiting:to,targetId});
    await offlineNavigation({app,label:`${phase}-waiting-old-html-offline`,expected:from,waiting:to,targetId});
    const waiting = [...versions.values()].find(version => version.scriptURL === `${origin}${base}sw.js` && version.status === 'installed');
    assert(waiting,'CDP did not see the waiting worker');
    const activated = new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error(`Worker ${waiting.versionId} did not activate after closing its last client`)),10_000);
      master.on('ServiceWorker.workerVersionUpdated',({versions}) => {
        if (versions.some(version => version.versionId === waiting.versionId && version.status === 'activated')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await app.close();
    // Do not open a new client before the browser finishes changing controllers.
    await activated;
    const before = hits.length;
    offline = true;
    try {
      const ready = await launch();
      await controlled(ready.app,to);
      await report(ready.app,`${phase}-activated-first-launch-offline`,to,to,{targetId:ready.targetId});
      assert(hits.slice(before).some(hit => hit.path === base && hit.offline));
      assert(!hits.slice(before).some(hit => Object.keys(to.digests).includes(hit.path)));
      await ready.app.close();
    } finally {offline = false;}
  }
  try {
    setRelease(a);
    const tab = await context.newPage();
    const inspect = await context.newCDPSession(tab);
    await tab.goto(manifestId);
    await controlled(tab,a);
    const {manifest} = await inspect.send('Page.getAppManifest');
    const {installabilityErrors} = await inspect.send('Page.getInstallabilityErrors');
    assert.deepEqual(installabilityErrors,[]);
    assert.equal(manifest.id,manifestId); assert.equal(manifest.startUrl,manifestId); assert.equal(manifest.scope,manifestId);
    await tab.evaluate(async sibling => (await caches.open(sibling)).put('/sibling-sentinel',new Response('scope canary')),sibling);
    await inspect.send('PWA.install',{manifestId});
    installed = true;
    const os = await master.send('PWA.getOsAppState',{manifestId});
    log('installed',{manifestId,manifest,installabilityErrors,os,profile});
    await master.send('PWA.changeAppUserSettings',{manifestId,displayMode:'standalone'});
    const landing = await snapshot(tab);
    log('activated-after-first-navigation',landing);
    await tab.close();
    // A user can install without first doing a second online, controlled navigation.
    offline = true;
    try {
      const first = await launch();
      try { await controlled(first.app,a); }
      catch (error) { log('first-installed-launch-offline-failed',await snapshot(first.app)); throw error; }
      await report(first.app,'first-installed-launch-offline',a,a,{targetId:first.targetId});
      await first.app.close();
    } finally { offline=false; }
    await rollover(a,b,'rollout');
    await rollover(b,rollback,'rollback');
    log('scope-passed',{stages});
  } finally {
    writeFileSync(join(run,base === '/' ? 'root-origin.json' : 'passgen-origin.json'),JSON.stringify(hits,null,2));
    if (installed) await master.send('PWA.uninstall',{manifestId}).catch(e => console.error(e));
    await context.close();
    server.close();
  }
}
(async () => {
  emit('run',{run,chrome:execFileSync(chrome,['--version'],{encoding:'utf8'}).trim()});
  const failures = [];
  for (const base of ['/', '/passgen/']) {
    try { await check(base); }
    catch (error) {emit('failure',{base,message:String(error),stack:error.stack}); failures.push(base);}
  }
  assert.deepEqual(failures,[]);
  emit('pass',{run});
})().catch(err => {console.error(err); process.exitCode = 1;});
