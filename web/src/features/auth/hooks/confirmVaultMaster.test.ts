// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { clearUnauthorizedHandler, setUnauthorizedHandler } from '../../../core/api/client'
import { createVaultEnvelope, encodeBase64 } from '../../../crypto'
import { confirmVaultMaster } from './confirmVaultMaster'

vi.hoisted(() => {
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: { querySelector: () => null } },
    window: { configurable: true, value: {} },
  })
})

const master = 'fixture master password'
const vaultKey = new Uint8Array(32).fill(9)
const exportKey = new Uint8Array(64).fill(7)
const input = { master, username: 'fixture-user', userID: 'fixture-id', vaultKey, csrfToken: 'fixture-csrf', isCurrent: () => true }

function opaqueFixture() {
  const opaque = {
    registrationStart: vi.fn(), registrationFinish: vi.fn(),
    loginStart: vi.fn(() => ({ ok: true, value: { id: 'local-id', message: 'ke1' } })),
    loginFinish: vi.fn(() => ({ ok: true, value: { message: 'ke3', exportKey: encodeBase64(exportKey) } })),
    clear: vi.fn(),
  }
  window.passgenOpaque = opaque
  return opaque
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status })
}

afterEach(() => {
  delete window.passgenOpaque
  clearUnauthorizedHandler()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sends only proof messages and opens the existing vault envelope without replacing its keys', async () => {
  const opaque = opaqueFixture()
  const envelope = await createVaultEnvelope(exportKey, vaultKey)
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ transaction: 'server-id', message: 'ke2' }))
    .mockResolvedValueOnce(json({ user_id: input.userID, envelope, grant: 'a'.repeat(43) }))
  vi.stubGlobal('fetch', fetch)

  await expect(confirmVaultMaster(input)).resolves.toBe('a'.repeat(43))

  expect(opaque.loginStart).toHaveBeenCalledWith(master)
  expect(opaque.loginFinish).toHaveBeenCalledWith('local-id', 'ke2', input.username)
  expect(opaque.clear).toHaveBeenCalledWith('local-id')
  expect(fetch.mock.calls.map(([url, init]) => ({
    url, method: init?.method, credentials: init?.credentials, cache: init?.cache,
    csrf: new Headers(init?.headers).get('X-Csrf-Token'), body: JSON.parse(String(init?.body)),
  }))).toEqual([
    { url: '/api/auth/vault-import/start', method: 'POST', credentials: 'include', cache: 'no-store', csrf: input.csrfToken, body: { message: 'ke1' } },
    { url: '/api/auth/vault-import/finish', method: 'POST', credentials: 'include', cache: 'no-store', csrf: input.csrfToken, body: { transaction: 'server-id', message: 'ke3' } },
  ])
  expect(vaultKey).toEqual(new Uint8Array(32).fill(9))
})

it('does not release a grant if the envelope opens to a different vault key', async () => {
  const opaque = opaqueFixture()
  const envelope = await createVaultEnvelope(exportKey, new Uint8Array(32).fill(4))
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ transaction: 'server-id', message: 'ke2' }))
    .mockResolvedValueOnce(json({ user_id: input.userID, envelope, grant: 'a'.repeat(43) })))

  await expect(confirmVaultMaster(input)).rejects.toThrow('текущий мастер-пароль')
  expect(opaque.clear).toHaveBeenCalledWith('local-id')
  expect(vaultKey).toEqual(new Uint8Array(32).fill(9))
})

it('does not finish an exchange after the vault scope changes', async () => {
  const opaque = opaqueFixture()
  let release!: (response: Response) => void
  const start = new Promise<Response>((resolve) => { release = resolve })
  const fetch = vi.fn<typeof globalThis.fetch>(() => start)
  vi.stubGlobal('fetch', fetch)
  let current = true
  const pending = confirmVaultMaster({ ...input, isCurrent: () => current })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  current = false
  release(json({ transaction: 'server-id', message: 'ke2' }))

  await expect(pending).rejects.toThrow('Сеанс хранилища изменился')
  expect(fetch).toHaveBeenCalledOnce()
  expect(opaque.loginFinish).not.toHaveBeenCalled()
  expect(opaque.clear).toHaveBeenCalledWith('local-id')
})

it('does not invoke the global session clear handler on rejected proof', async () => {
  const opaque = opaqueFixture()
  const unauthorized = vi.fn()
  setUnauthorizedHandler(unauthorized)
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ transaction: 'server-id', message: 'ke2' }))
    .mockResolvedValueOnce(json({ error: 'invalid master fixture' }, 401)))

  await expect(confirmVaultMaster(input)).rejects.toThrow('invalid master fixture')
  expect(unauthorized).not.toHaveBeenCalled()
  expect(opaque.clear).toHaveBeenCalledWith('local-id')
})
