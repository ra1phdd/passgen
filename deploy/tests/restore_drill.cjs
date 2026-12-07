// Local fixture only: use a prebuilt image, a fresh volume, and newly generated keys.
const { chromium } = require(process.env.PASSGEN_PLAYWRIGHT_MODULE || 'playwright-core')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomUUID, createHmac, randomBytes } = require('node:crypto')
const assert = require('node:assert/strict')
const net = require('node:net')
const { performance } = require('node:perf_hooks')

const image = process.argv[2] || 'passgen-audit-remediation:local'
const prefix = process.argv[3] || ''
const name = 'passgen-browser-fixture-' + randomUUID().slice(0, 12)
const volume = name + '-db'
const restored = name + '-restored'
const transferVolume = name + '-transfer'
const helper = process.env.PASSGEN_RESTORE_HELPER || 'golang:1.27.2-bookworm'
let step = 'startup'
const fixturePassword = 'Fixture!BlueDragon-Ocean-4826'

function docker(args) {
  return execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 35000 }).trim()
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer().on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}
function currentOTP(uri) {
  const seed = new URL(uri).searchParams.get('secret').toUpperCase()
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, acc = 0
  const bytes = []
  for (const ch of seed.replace(/=+$/, '')) {
    acc = (acc << 5) | alphabet.indexOf(ch)
    bits += 5
    if (bits >= 8) { bits -= 8; bytes.push((acc >>> bits) & 255) }
  }
  const time = Buffer.alloc(8)
  time.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(time).digest()
  return String((digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function sampleVaultReads(client, url) {
  for (const concurrency of [1, 4]) {
    const latencies = []
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let i = 0; i < 8; i++) {
        const started = performance.now()
        const response = await client.get(url + '/api/vault/items?limit=64', { timeout: 5000 })
        assert.equal(response.status(), 200)
        const page = await response.json()
        assert.equal(page.items.length, 1)
        latencies.push(performance.now() - started)
        await response.dispose()
      }
    }))
    latencies.sort((a, b) => a - b)
    const percentile = fraction => latencies[Math.ceil(fraction * latencies.length) - 1].toFixed(1)
    console.log(`Vault read sample on restored fixture: concurrency=${concurrency}, n=${latencies.length}, p50=${percentile(0.5)}ms, p95=${percentile(0.95)}ms`)
  }
}

async function cleanup() {
  for (const args of [['rm', '-f', name], ['volume', 'rm', volume], ['volume', 'rm', restored], ['volume', 'rm', transferVolume]]) {
    try { docker(args) } catch {}
  }
}

async function run() {
  let browser
  const scratch = mkdtempSync(join(process.env.PASSGEN_DRILL_SCRATCH || tmpdir(), 'passgen-restore-'))
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const url = origin + prefix
  try {
    const opaque = execFileSync('go', ['run', './cmd/opaque-keygen'], { encoding: 'utf8', timeout: 35000 }).trim()
    writeFileSync(join(scratch, 'opaque'), opaque + '\n', { mode: 0o444 })
    writeFileSync(join(scratch, 'totp'), randomBytes(32).toString('hex') + '\n', { mode: 0o444 })
    docker(['volume', 'create', volume])
    const start = target => docker(['run', '--pull=never', '-d', '--name', name, '--mount', `type=volume,source=${target},target=/var/lib/passgen`,
      '-p', `127.0.0.1:${port}:8080`, '-e', `PASSGEN_PUBLIC_ORIGIN=${origin}`, '-e', 'PASSGEN_COOKIE_SECURE=false',
      '-e', 'PASSGEN_FRONTEND_ADDR=0.0.0.0:8080', '-e', 'PASSGEN_BACKEND_ADDR=127.0.0.1:8090',
      '-e', 'PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090', '-e', `PASSGEN_BASE_PATH=${prefix}`,
      '--mount', `type=bind,source=${join(scratch, 'opaque')},target=/run/keys/opaque,readonly`,
      '--mount', `type=bind,source=${join(scratch, 'totp')},target=/run/keys/totp,readonly`,
      '-e', 'PASSGEN_OPAQUE_SERVER_MATERIAL=file:///run/keys/opaque', '-e', 'PASSGEN_TOTP_ENCRYPTION_KEY=file:///run/keys/totp', '-e', 'PASSGEN_DATABASE_PATH=/var/lib/passgen/passgen.db', image])
    const waitReady = async () => {
      for (let attempt = 0; attempt < 45; attempt++) {
        try {
          const response = await fetch(url + '/api/ready', { signal: AbortSignal.timeout(1000) })
          if (response.status === 200) return
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      throw Error('readiness timed out')
    }
    start(volume)
    await waitReady()
    const logs = docker(['logs', name]).replace(/\x1b\[[0-9;]*m/g, '')
    const token = logs.match(/\bsetup_token\s*[=:]\s*["']?([A-Za-z0-9_-]{43})(?=\s|["']|$)/)?.[1]
    if (!token) throw Error('synthetic bootstrap token not found')
    browser = await chromium.launch({ executablePath: process.env.PASSGEN_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--disable-background-networking', '--disable-extensions', '--no-first-run'] })
    const context = await browser.newContext()
    await context.route('**/*', (route) => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    const page = await context.newPage()
    const statuses = []
    page.on('response', r => { const p = new URL(r.url()).pathname; if (p.includes('/api/')) statuses.push([r.request().method(), p, r.status()]) })
    try {
      step = 'bootstrap through shipped WASM'
      await page.goto(url + '/')
      await page.getByRole('heading', { name: 'Создайте администратора' }).waitFor({ timeout: 12000 })
      await page.locator('input[name=username]').fill('fixture-admin')
      await page.locator('input[name=password]').fill(fixturePassword)
      await page.locator('input[name=token]').fill(token)
      await page.getByRole('button', { name: 'Создать', exact: true }).click()
      await page.getByRole('heading', { name: 'Хранилище', exact: true }).waitFor({ timeout: 15000 })
      step = 'create and generate a vault record'
      await page.locator('button.create-button').click()
      const creation = page.getByRole('dialog', { name: 'Новая запись' })
      await creation.locator('[name=domain]').fill('example.test')
      await creation.locator('[name=account]').fill('fixture-account')
      const withRefresh = process.env.PASSGEN_DRILL_REFRESH_CREATE === '1'
      const commitBeforeRefresh = withRefresh && process.env.PASSGEN_DRILL_COMMIT_BEFORE_REFRESH === '1'
      let interruptedPayload
      let retriedPayload
      let failureInjected = false
      let interruptedStatus
      if (withRefresh) {
        // In the committed branch, keep the page from learning the result until reload.
        await page.route('**/api/vault/items?limit=64', (route) => commitBeforeRefresh && failureInjected
          ? route.abort('failed') : route.continue())
        await page.route('**/api/vault/items', async (route) => {
          if (route.request().method() !== 'POST') return route.continue()
          if (!failureInjected) {
            failureInjected = true
            interruptedPayload = route.request().postData()
            if (commitBeforeRefresh) {
              const accepted = await route.fetch()
              interruptedStatus = accepted.status()
              await accepted.dispose()
            }
            return route.abort('failed')
          }
          retriedPayload = route.request().postData()
          return route.continue()
        })
      }
      await creation.getByRole('button', { name: 'Создать', exact: true }).click()
      if (withRefresh) {
        step = 'recover encrypted creation after an actual browser reload'
        await creation.getByRole('alert').waitFor({ timeout: 12000 })
        assert(interruptedPayload, 'test did not intercept the first write')
        await page.unroute('**/api/vault/items?limit=64')
        await page.waitForFunction(() => window.name.startsWith('passgen-reload:'))
        await page.reload()
        await page.getByRole('heading', { name: 'Хранилище', exact: true }).waitFor({ state: 'attached', timeout: 12000 })
        if (commitBeforeRefresh) {
          assert.equal(interruptedStatus, 201, 'the first write must have committed before losing the response')
          await page.getByText('Предыдущая запись найдена в хранилище.', { exact: true }).waitFor({ timeout: 12000 })
          assert.equal(await page.getByRole('button', { name: 'Повторить отправку', exact: true }).count(), 0)
          assert.equal(retriedPayload, undefined, 'the committed record must be reconciled without a duplicate write')
        } else {
          await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && response.url() === url + '/api/vault/items'),
            page.getByRole('button', { name: 'Повторить отправку', exact: true }).click({ timeout: 12000 }),
          ])
          assert(retriedPayload && retriedPayload === interruptedPayload, 'the retried write must use exactly the same encrypted payload')
        }
        await page.unroute('**/api/vault/items')
        await page.getByRole('button', { name: /example\.test/ }).first().click({ timeout: 12000 })
      }
      step = 'read created vault entry'
      await page.getByRole('heading', { name: 'example.test', exact: true }).waitFor({ timeout: 12000 })
      step = 'generate or open automatic preview'
      const generate = page.getByRole('button', { name: 'Сгенерировать', exact: true })
      if (await generate.isVisible()) await generate.click()
      await page.getByRole('button', { name: 'Показать пароль' }).waitFor({ timeout: 12000 })
      step = 'enroll real TOTP and see recovery codes'
      await page.getByRole('button', { name: 'Настроить TOTP' }).click()
      const totp = page.getByRole('dialog')
      const uri = await totp.locator('.totp-uri code').textContent({ timeout: 12000 })
      await totp.locator('input[name=totp]').fill(currentOTP(uri))
      await totp.getByRole('button', { name: 'Завершить' }).waitFor({ timeout: 12000 })
      assert.equal(await totp.locator('.backup-codes li').count(), 10)
      await totp.getByRole('button', { name: 'Завершить' }).click()
      await page.getByRole('button', { name: 'Администрирование' }).click()
      await page.getByRole('dialog').waitFor({ timeout: 12000 })
      await page.getByRole('button', { name: 'Закрыть администрирование' }).click()
      const generated = await page.locator('.secret-reveal').textContent()
      assert(generated?.length, 'fixture generated an empty password')
      step = 'reload authenticated tab without master password or TOTP'
      await page.waitForFunction(() => window.name.startsWith('passgen-reload:'))
      const requestStart = statuses.length
      await page.reload()
      await page.getByRole('heading', { name: 'Хранилище', exact: true }).waitFor({ state: 'attached', timeout: 12000 })
      await page.getByRole('button', { name: /example\.test/ }).first().click({ timeout: 12000 })
      const resumed = await page.getByRole('button', { name: 'Показать пароль' }).textContent({ timeout: 12000 })
      assert.equal(resumed, generated, 'reload must preserve access to the same encrypted vault')
      assert(statuses.slice(requestStart).some(([m,p,s]) => m === 'POST' && p.endsWith('/session/wrap') && s === 200))
      assert(!statuses.slice(requestStart).some(([m,p]) => m === 'POST' && /\/(login\/|totp\/verify$)/.test(p)), 'reload must not perform sign-in again')
      console.log(`${prefix || '/'}: Docker + Chrome resumed vault after reload with no login or TOTP`)
      if (process.env.PASSGEN_DRILL_TRANSFER === '1') {
        // Server deletion must be observed even if this tab still shows the old row.
        step = 'download unencrypted JSON'
        const openTransfer = () => page.getByRole('button', { name: 'Импорт и экспорт', exact: true }).click()
        const transfer = page.getByRole('dialog', { name: 'Импорт и экспорт' })
        const closeTransfer = () => transfer.getByRole('button', { name: 'Закрыть импорт и экспорт' }).click()
        const download = async name => {
          const [event] = await Promise.all([page.waitForEvent('download', { timeout: 12_000 }), transfer.getByRole('button', { name, exact: true }).click({ timeout: 5_000 })])
          assert.equal(await event.failure(), null)
          return event
        }
        await openTransfer()
        await transfer.getByLabel('Формат', { exact: true }).selectOption('json')
        await transfer.getByText('Я понимаю риск открытого файла', { exact: true }).click()
        const exported = await download('Скачать пароли')
        assert(exported.suggestedFilename().endsWith('.json'))
        const checks = JSON.parse(readFileSync(await exported.path(), 'utf8'))
        assert(Array.isArray(checks) && checks.length === 1 && checks[0].password === generated, 'JSON must contain the same generated password')
        await exported.delete()
        step = 'download AES ZIP'
        await transfer.getByText('Защитить паролем (AES ZIP)', { exact: true }).click()
        await transfer.getByLabel('Пароль архива', { exact: true }).fill('Archive-fixture-passphrase')
        await transfer.getByLabel('Повторите пароль архива').fill('Archive-fixture-passphrase')
        const zip = await download('Скачать пароли')
        assert(zip.suggestedFilename().endsWith('.zip'))
        const zipBytes = readFileSync(await zip.path())
        assert(zipBytes.subarray(0, 4).equals(Buffer.from('504b0304', 'hex')) && (zipBytes.readUInt16LE(6) & 1) === 1)
        assert(!zipBytes.includes(Buffer.from(generated)), 'the ZIP must not contain the plaintext password')
        await zip.delete()
        step = 'download same-vault backup'
        await transfer.getByRole('button', { name: 'Копия .passgen', exact: true }).click()
        const backup = await download('Скачать .passgen')
        const backupFile = join(scratch, 'fixture.passgen')
        await backup.saveAs(backupFile)
        await backup.delete()
        await closeTransfer()

        step = 'remove a record from a disposable copy while the tab retains the old list'
        // Change only a stopped synthetic copy. Age the create receipt to model
        // a deletion whose retry-protection window has already expired.
        docker(['stop', '--timeout', '15', name])
        docker(['cp', `${name}:/var/lib/passgen/.`, join(scratch, 'transfer-source')])
        docker(['rm', name])
        const fixture = join(scratch, 'transfer.db')
        execFileSync('sqlite3', ['-batch', '-bail', join(scratch, 'transfer-source/passgen.db'), `.backup "${fixture}"`])
        execFileSync('sqlite3', ['-batch', '-bail', fixture, 'DELETE FROM vault_items; UPDATE vault_create_intents SET expires_at = 0;'])
        docker(['volume', 'create', transferVolume])
        docker(['run', '--pull=never', '--rm', '--network', 'none',
          '--mount', `type=bind,source=${fixture},target=/snapshot.db,readonly`,
          '--mount', `type=volume,source=${transferVolume},target=/data`, helper,
          'sh', '-ec', 'install -o 65532 -g 65532 -m 0700 -d /data; install -o 65532 -g 65532 -m 0600 /snapshot.db /data/passgen.db'])
        start(transferVolume)
        await waitReady()
        step = 'confirm master and restore encrypted record'
        await page.getByRole('button', { name: /example\.test/ }).first().waitFor({ timeout: 12000 })
        await openTransfer()
        await transfer.getByRole('button', { name: 'Импорт .passgen', exact: true }).click()
        await transfer.getByLabel('Файл .passgen').setInputFiles(backupFile)
        await transfer.getByLabel('Текущий мастер-пароль').fill(fixturePassword)
        await transfer.getByRole('button', { name: 'Восстановить записи' }).click()
        await transfer.getByRole('status').filter({ hasText: 'Добавлено: 1.' }).waitFor({ timeout: 12000 })
        await transfer.getByLabel('Текущий мастер-пароль').fill(fixturePassword)
        await transfer.getByRole('button', { name: 'Восстановить записи' }).click()
        await transfer.getByRole('status').filter({ hasText: 'Пропущено: 1.' }).waitFor({ timeout: 12000 })
        await closeTransfer()
        await page.getByRole('button', { name: /example\.test/ }).first().click({ timeout: 12000 })
        assert(await page.getByRole('button', { name: 'Показать пароль' }).textContent() === generated, 'import must preserve generated password')
        console.log(`${prefix || '/'}: Chromium exported JSON and AES ZIP, restored .passgen and skipped an exact re-import`)
      }
      step = 'capture stopped SQLite snapshot'
      const restoreStarted = performance.now()
      docker(['stop', '--timeout', '15', name])
      assert.equal(docker(['inspect', '--format', '{{.State.ExitCode}}', name]), '0')
      docker(['cp', `${name}:/var/lib/passgen/.`, join(scratch, 'source')])
      docker(['rm', name])
      const sqlite = (database, command) => execFileSync('sqlite3', ['-batch', '-bail', database, command], { encoding: 'utf8', timeout: 15000 }).trim()
      const backup = join(scratch, 'backup.db')
      sqlite(join(scratch, 'source/passgen.db'), `.backup "${backup}"`)
      assert.equal(sqlite(backup, 'PRAGMA integrity_check'), 'ok')
      assert.equal(sqlite(backup, 'PRAGMA foreign_key_check'), '')
      const counts = sqlite(backup, 'SELECT count(*) FROM users UNION ALL SELECT count(*) FROM vault_items UNION ALL SELECT count(*) FROM backup_codes')
      assert.equal(counts, '1\n1\n10')
      assert(Number(sqlite(backup, 'SELECT count(*) FROM sessions WHERE revoked_at IS NULL')) > 0)
      // Make a restore copy and invalidate sessions before bringing it online. The backup remains unchanged.
      const restoreCopy = join(scratch, 'restore.db')
      sqlite(backup, `.backup "${restoreCopy}"`)
      sqlite(restoreCopy, "UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE revoked_at IS NULL")
      assert.equal(sqlite(restoreCopy, 'PRAGMA integrity_check'), 'ok')
      assert.equal(sqlite(restoreCopy, 'SELECT count(*) FROM sessions WHERE revoked_at IS NULL'), '0')
      assert(Number(sqlite(backup, 'SELECT count(*) FROM sessions WHERE revoked_at IS NULL')) > 0)
      step = 'start restored volume and reject the pre-backup session'
      docker(['volume', 'create', restored])
      docker(['run', '--pull=never', '--rm', '--network', 'none',
        '--mount', `type=bind,source=${restoreCopy},target=/snapshot.db,readonly`,
        '--mount', `type=volume,source=${restored},target=/data`, helper,
        'sh', '-ec', 'install -o 65532 -g 65532 -m 0700 -d /data; install -o 65532 -g 65532 -m 0600 /snapshot.db /data/passgen.db'])
      start(restored)
      await waitReady()
      const oldSession = await page.request.get(url + '/api/me')
      assert.equal(oldSession.status(), 401)
      await page.reload()
      step = 'sign in with original OPAQUE and TOTP keys'
      await page.getByRole('heading', { name: 'Вход', exact: true }).waitFor({ timeout: 12000 })
      await page.locator('input[name=username]').fill('fixture-admin')
      await page.locator('input[name=password]').fill(fixturePassword)
      await page.getByRole('button', { name: 'Войти', exact: true }).click()
      await page.getByRole('heading', { name: 'Подтвердите вход' }).waitFor({ timeout: 12000 })
      await page.locator('input[name=totp]').fill(currentOTP(uri))
      await page.getByRole('heading', { name: 'Хранилище', exact: true }).waitFor({ timeout: 12000 })
      await page.getByRole('button', { name: /example\.test/ }).first().click({ timeout: 12000 })
      await page.locator('.secret-reveal').waitFor({ timeout: 12000 })
      assert((await page.locator('.secret-reveal').textContent()) === generated, 'restored record must derive the original password')
      const elapsed = ((performance.now() - restoreStarted) / 1000).toFixed(1)
      if (process.env.PASSGEN_DRILL_SAMPLE_READS === '1') {
        step = 'sample authenticated reads on the restored fixture'
        await sampleVaultReads(page.request, url)
      }
      await page.getByRole('button', { name: 'Выйти', exact: true }).click()
      await page.getByRole('heading', { name: 'Вход', exact: true }).waitFor({ timeout: 12000 })
      assert(interruptedStatus === 201 || statuses.some(([m,p,s]) => m === 'POST' && p.endsWith('/vault/items') && s === 201))
      assert(statuses.some(([m,p,s]) => m === 'POST' && p.endsWith('/totp/verify') && s === 200))
      console.log(`${prefix || '/'}: restore drill passed in ${elapsed}s: WAL-consistent SQLite backup, intact references, original OPAQUE/TOTP keys, prior session invalidated, restored record derives the same password`)
      if (withRefresh) console.log(`${prefix || '/'}: Chrome reload and ${commitBeforeRefresh ? 'reconciliation after a lost response' : 'exact encrypted create retry'} passed`)
    } catch (error) {
      console.error(`Browser phase: ${step}; route evidence: ${JSON.stringify(statuses)}; error type: ${error.constructor.name}`)
      process.exitCode = 1
    }
  } finally {
    if (browser) await browser.close()
    await cleanup()
    rmSync(scratch, { recursive: true, force: true })
  }
}
run().catch((e) => { console.error(`Fixture error in ${step}: ${e.constructor.name}; ${e.code || 'no diagnostic code'}`); process.exitCode = 1 })
