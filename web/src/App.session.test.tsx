// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
// @ts-expect-error The browser tsconfig does not include Node types.
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { createVaultEnvelope, encodeBase64, encryptVaultItem } from './crypto'
import { SESSION_CLEAR_STORAGE_KEY } from './session-state'
import { clearPendingVaultCreate, readPendingVaultCreate, savePendingVaultCreate } from './features/vault/hooks/pendingVaultCreate'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const localIdleMs = 15 * 60 * 1000
const rules = { length: 16, digits: true, symbols: true }
const user = { id: 'alice-id', username: 'alice', role: 'user', status: 'active', totp_enabled: false }
const domain = 'ordinary.example'
const itemId = 'record-id'
const pause = setTimeout
const pendingCreate = { id: '550e8400-e29b-41d4-a716-446655440000', nonce: 'A'.repeat(16), ciphertext: 'B'.repeat(22), version: 1 }
let root: Root | undefined
let container: HTMLDivElement
let fixture: Awaited<ReturnType<typeof makeFixture>>

function sessionDeadline(absolute = 8 * 60 * 60 * 1000, idle = localIdleMs, id = 'server-session') {
  const now = Date.now()
  return { id, server_time_ms: now, expires_at_ms: now + absolute, idle_expires_at_ms: now + idle, idle_timeout_ms: idle }
}

async function makeFixture() {
  const exportKey = new Uint8Array(32).fill(3)
  const vaultKey = new Uint8Array(32).fill(7)
  const envelope = await createVaultEnvelope(exportKey, vaultKey)
  const item = await encryptVaultItem(vaultKey, user.id, itemId, { domain, account: 'mail', rules })
  return { exportKey: encodeBase64(exportKey), envelope, item: { ...item, id: itemId, revision: 'r1' } }
}

function mockHTTP(currentUser = user, serve?: (path: string, method: string) => Promise<Response> | Response | undefined) {
  const requests = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET'
    const response = serve?.(path, method)
    if (response) return response
    if (path === '/api/me?touch=0') return Response.json({ user: currentUser, mfa_verified: true })
    if (path === '/api/auth/login/start') return Response.json({ transaction: 'server-flow', message: 'start-fixture' })
    if (path === '/api/auth/login/finish') {
      return Response.json({ user: currentUser, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true, session: sessionDeadline() })
    }
    if (path === '/api/vault/items?limit=64' && method === 'GET') return Response.json({ items: [fixture.item], next_cursor: '' })
    throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${path}`)
  })
  vi.stubGlobal('fetch', requests)
  return requests
}

// Real WebCrypto resolves on the host's queue, which is not driven by fake timers.
async function until(test: () => boolean) {
  for (let turn = 0; turn < 100 && !test(); turn++) {
    await act(async () => new Promise((resolve) => pause(resolve, 5)))
  }
  expect(test()).toBe(true)
}

async function mountApp() {
  root = createRoot(container)
  await act(async () => root?.render(<React.StrictMode><App /></React.StrictMode>))
}

async function submitMaster() {
  const field = container.querySelector<HTMLInputElement>('input[name="password"]')!
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    const name = container.querySelector<HTMLInputElement>('input[name="username"]')!
    if (!name.disabled) {
      setter?.call(name, user.username)
      name.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setter?.call(field, 'Fixture master password')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}

async function unlock() {
  await submitMaster()
  await until(() => Boolean(container.querySelector('.item-row')))
}

function button(name: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name)
}

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  // Avoid unrelated PWA/2FA reminders; the application still owns its toast provider.
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  container = document.body.appendChild(document.createElement('div'))
  fixture = await makeFixture()
})

afterEach(() => {
  clearPendingVaultCreate()
  act(() => root?.unmount())
  root = undefined
  container.remove()
  window.history.replaceState(null, '')
  window.name = ''
  window.sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'standalone')
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(window, 'passgenOpaque')
})

function mockOpaque() {
  window.passgenOpaque = {
    loginStart: () => ({ ok: true, value: { id: 'local-flow', message: 'opaque-start' } }),
    loginFinish: () => ({ ok: true, value: { exportKey: fixture.exportKey, message: 'opaque-finish' } }),
    registrationStart: vi.fn(),
    registrationFinish: vi.fn(),
    clear: vi.fn(),
  }
}

describe('local vault lifetime', () => {
  it('renews the confirmed idle deadline on visible, trusted input without polling activity', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const started = Date.now()
    let seen = started
    const requests = mockHTTP(user, (path, method) => {
      if (path === '/api/auth/session/activity' && method === 'POST') seen = Date.now()
      if (path === '/api/auth/session/activity' || path === '/api/auth/session') {
        return Response.json({ ...sessionDeadline(started + 3 * localIdleMs - Date.now(), seen + localIdleMs - Date.now()), idle_timeout_ms: localIdleMs })
      }
    })
    const addListener = vi.spyOn(window, 'addEventListener')
    const realInput = () => {
      const receive = [...addListener.mock.calls].reverse().find(([type, , options]) => type === 'pointerdown' && options === true)?.[1]
      if (typeof receive !== 'function') throw new Error('Missing capture listener')
      receive({ isTrusted: true } as Event)
    }
    mockOpaque()
    await mountApp()
    await unlock()
    const activity = () => requests.mock.calls.filter(([path]) => path === '/api/auth/session/activity')

    await act(async () => vi.advanceTimersByTimeAsync(localIdleMs / 2))
    act(() => window.dispatchEvent(new Event('pointerdown')))
    expect(activity()).toHaveLength(0)
    await act(async () => realInput())
    expect(activity()).toHaveLength(1)
    const init = activity()[0][1]
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ session_id: 'server-session' })

    await act(async () => vi.advanceTimersByTimeAsync(localIdleMs - 1))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(activity()).toHaveLength(1)
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
  })

  it('does not open a vault when login delivers its deadline after it has already elapsed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    let finishLogin!: () => void
    mockHTTP(user, (path) => {
      if (path === '/api/auth/login/finish') {
        const session = sessionDeadline(60_000, 2_000)
        return new Promise((resolve) => {
          finishLogin = () => resolve(Response.json({ user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true, session }))
        })
      }
    })
    mockOpaque()
    await mountApp()
    await submitMaster()
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    await act(async () => finishLogin())
    await until(() => Boolean(container.querySelector('[role="alert"]')))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('срок действия сеанса')
    expect(container.textContent).not.toContain(domain)
  })

  it('uses a visible status check to learn the newer stored idle deadline without extending the local idle cap', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/login/finish') {
        const session = { ...sessionDeadline(120_000, 10_000), idle_timeout_ms: 20_000 }
        return Response.json({ user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true, session })
      }
      if (path === '/api/auth/session') return Response.json(sessionDeadline(200_000, 20_000))
    })
    mockOpaque()
    await mountApp()
    await unlock()

    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(requests.mock.calls.filter(([path]) => path === '/api/auth/session')).toHaveLength(1)
    await act(async () => vi.advanceTimersByTimeAsync(14_999))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
  })

  it('uses the absolute deadline even when the last confirmed idle deadline is later', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    mockHTTP(user, (path) => {
      if (path === '/api/auth/login/finish') {
        return Response.json({ user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true, session: sessionDeadline(2_000, 10_000) })
      }
    })
    mockOpaque()
    await mountApp()
    await unlock()

    await act(async () => vi.advanceTimersByTimeAsync(1_999))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
  })

  it('locks at its confirmed deadline while an offline status check is still pending', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/session') return new Promise(() => {})
      if (path === '/api/auth/login/finish') {
        return Response.json({ user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true, session: sessionDeadline(10_000, 2_000) })
      }
    })
    mockOpaque()
    await mountApp()
    await unlock()

    await act(async () => window.dispatchEvent(new Event('focus')))
    const statusRequest = requests.mock.calls.find(([path]) => path === '/api/auth/session')?.[1]
    expect(statusRequest?.signal?.aborted).toBe(false)
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    expect(statusRequest?.signal?.aborted).toBe(true)
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.textContent).not.toContain(domain)
  })

  it('does not apply a late rejection from a status check to a replacement session', async () => {
    let rejectOldStatus!: (response: Response) => void
    const oldStatus = new Promise<Response>((resolve) => { rejectOldStatus = resolve })
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/session') return oldStatus
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    await act(async () => window.dispatchEvent(new Event('focus')))
    const statusRequest = requests.mock.calls.find(([path]) => path === '/api/auth/session')?.[1]
    expect(statusRequest?.signal?.aborted).toBe(false)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())
    await unlock()

    expect(statusRequest?.signal?.aborted).toBe(true)
    await act(async () => rejectOldStatus(Response.json({ error: 'sign in required' }, { status: 401 })))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
  })

  it('clears the open vault on focus when the current session is no longer active', async () => {
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/session') return Response.json({ error: 'sign in required' }, { status: 401 })
    })
    mockOpaque()
    await mountApp()
    await unlock()

    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(container.querySelector('h1')?.textContent).toBe('Вход')
    expect(container.textContent).not.toContain(domain)
    expect(requests.mock.calls.filter(([path]) => path === '/api/auth/session')).toHaveLength(1)
  })

  it('uses the server idle deadline even when its clock differs from the browser', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const serverTime = Date.UTC(2025, 0, 1)
    mockHTTP(user, (path) => {
      if (path === '/api/auth/login/finish') {
        return Response.json({
          user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', mfa_verified: true,
          session: { id: 'server-session', server_time_ms: serverTime, expires_at_ms: serverTime + 60_000,
            idle_expires_at_ms: serverTime + 2_000, idle_timeout_ms: 2_000 },
        })
      }
    })
    mockOpaque()
    await mountApp()
    await unlock()

    await act(async () => vi.advanceTimersByTimeAsync(1_999))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.textContent).not.toContain(domain)
  })

  it('can create records after reauthentication from an idle admin position', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const admin = { ...user, role: 'admin', totp_enabled: true }
    mockHTTP(admin, (path) => {
      if (path === '/api/admin/users') return Response.json({ users: [admin] })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Администрирование"]')!.click())
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(localIdleMs))
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    await unlock()

    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(button('Создать')?.disabled).toBe(false)
    expect(window.history.state?.passgenRoute?.type).not.toBe('admin')
  })

  it('blocks a late clipboard click when the background timer has not run yet', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const requests = mockHTTP()
    mockOpaque()
    await mountApp()
    await unlock()
    act(() => container.querySelector<HTMLButtonElement>('.item-row')!.click())
    await until(() => Boolean(container.querySelector('.secret-reveal')))
    const copy = container.querySelector<HTMLButtonElement>('[aria-label="Скопировать пароль"]')!
    const requestCount = requests.mock.calls.length

    vi.setSystemTime(Date.now() + localIdleMs)
    await act(async () => copy.click())

    expect(writeText).not.toHaveBeenCalled()
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(requests).toHaveBeenCalledTimes(requestCount)
  })

  it('removes the real password and its controls at the idle deadline with only non-touching checks', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/session') throw new TypeError('Failed to fetch')
    })
    mockOpaque()
    await mountApp()
    await unlock()
    act(() => container.querySelector<HTMLButtonElement>('.item-row')!.click())
    await until(() => Boolean(container.querySelector('.secret-reveal')))
    act(() => container.querySelector<HTMLButtonElement>('.secret-reveal')!.click())
    const visiblePassword = container.querySelector('.secret-reveal')!.textContent!
    expect(container.querySelector('.secret-reveal.revealed')).not.toBeNull()
    const requestCount = requests.mock.calls.length

    await act(async () => vi.advanceTimersByTimeAsync(localIdleMs))

    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.textContent).not.toContain(domain)
    expect(container.textContent).not.toContain(visiblePassword)
    expect(container.querySelector('button[aria-label="Скопировать пароль"]')).toBeNull()
    expect(button('Сгенерировать')).toBeUndefined()
    const checks = requests.mock.calls.slice(requestCount)
    expect(checks.length).toBeGreaterThan(0)
    expect(checks.every(([path, init]) => path === '/api/auth/session' && init?.method === undefined && init?.cache === 'no-store')).toBe(true)

    await unlock()
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(requests.mock.calls.filter(([path]) => path === '/api/auth/login/finish')).toHaveLength(2)
  })
})

describe('same-tab vault continuation', () => {
  function browserNavigation(type: PerformanceNavigationTiming['type']) {
    Object.defineProperty(window.performance, 'getEntriesByType', {
      configurable: true, value: () => [{ type }],
    })
  }

  it('opens only after the server authorizes the encrypted handoff after reload', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const member = { ...user, totp_enabled: true }
    const wrapKey = encodeBase64(new Uint8Array(32).fill(42))
    let resume = false
    let deliverWrappingAccess!: () => void
    const requests = mockHTTP(member, (path, method) => {
      if (path === '/api/auth/session/wrap' && method === 'POST') {
        const reply = () => Response.json({ user: member, mfa_verified: true, key: wrapKey, session: sessionDeadline() })
        if (!resume) return reply()
        return new Promise((resolve) => { deliverWrappingAccess = () => resolve(reply()) })
      }
    })
    const encryptions = vi.spyOn(webcrypto.subtle, 'encrypt')
    try {
      browserNavigation('navigate')
      mockOpaque()
      await mountApp()
      await unlock()
      await until(() => encryptions.mock.results.length === 1)
      await act(async () => { await encryptions.mock.results[0].value })
      act(() => window.dispatchEvent(new Event('pagehide')))
      expect(container.textContent).not.toContain(domain)
      expect(window.sessionStorage.length).toBe(1)
      const saved = window.sessionStorage.getItem(window.sessionStorage.key(0)!)!
      expect(saved).not.toContain(fixture.exportKey)
      expect(saved).not.toContain(encodeBase64(new Uint8Array(32).fill(7)))
      expect(saved).not.toContain(wrapKey)
      expect(saved).not.toContain(window.name.slice('passgen-reload:'.length))
      const { localUntil } = JSON.parse(saved)

      act(() => root?.unmount())
      await act(async () => vi.advanceTimersByTimeAsync(localIdleMs / 2))
      resume = true
      browserNavigation('reload')
      window.passgenOpaque!.loginStart = vi.fn()
      await mountApp()
      await until(() => Boolean(deliverWrappingAccess))
      expect(container.textContent).not.toContain(domain)
      await act(async () => deliverWrappingAccess())
      await until(() => Boolean(container.querySelector('.item-row')))
      expect(container.querySelector('.item-row')?.textContent).toContain(domain)
      expect(window.passgenOpaque!.loginStart).not.toHaveBeenCalled()
      expect(requests.mock.calls.filter(([path]) => path === '/api/auth/session/activity')).toHaveLength(0)
      expect(window.sessionStorage.length).toBe(0)
      await act(async () => vi.advanceTimersByTimeAsync(localUntil - Date.now() - 1))
      expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
      await act(async () => vi.advanceTimersByTimeAsync(1))
      expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    } finally {
      Reflect.deleteProperty(window.performance, 'getEntriesByType')
    }
  })
  it.each(['new document', 'missing tab marker', 'expired', 'tampered', 'revoked', 'different session', 'unverified MFA'] as const)(
    'falls back to a locked vault for %s', async (failure) => {
      const member = { ...user, totp_enabled: true }
      const wrapKey = encodeBase64(new Uint8Array(32).fill(42))
      let reloading = false
      const requests = mockHTTP(member, (path, method) => {
        if (path !== '/api/auth/session/wrap' || method !== 'POST') return
        if (reloading && failure === 'revoked') return new Response(null, { status: 401 })
        return Response.json({ user: member, key: wrapKey, mfa_verified: !(reloading && failure === 'unverified MFA'),
          session: sessionDeadline(undefined, undefined, reloading && failure === 'different session' ? 'replacement' : 'server-session') })
      })
      const encryptions = vi.spyOn(webcrypto.subtle, 'encrypt')
      try {
        browserNavigation('navigate')
        mockOpaque()
        await mountApp()
        await unlock()
        await until(() => encryptions.mock.results.length === 1)
        await act(async () => { await encryptions.mock.results[0].value })
        act(() => window.dispatchEvent(new Event('pagehide')))
        expect(window.sessionStorage.length).toBe(1)
        const key = window.sessionStorage.key(0)!
        const saved = JSON.parse(window.sessionStorage.getItem(key)!)
        if (failure === 'missing tab marker') window.name = ''
        if (failure === 'expired') window.sessionStorage.setItem(key, JSON.stringify({ ...saved, localUntil: Date.now() - 1 }))
        if (failure === 'tampered') window.sessionStorage.setItem(key, JSON.stringify({ ...saved, localUntil: saved.localUntil + 1000 }))

        act(() => root?.unmount())
        reloading = true
        browserNavigation(failure === 'new document' ? 'navigate' : 'reload')
        await mountApp()
        await until(() => container.querySelector('h1')?.textContent === 'Разблокируйте хранилище')
        expect(container.textContent).not.toContain(domain)
        const wrapCalls = requests.mock.calls.filter(([path]) => path === '/api/auth/session/wrap')
        expect(wrapCalls).toHaveLength(['new document', 'missing tab marker', 'expired'].includes(failure) ? 1 : 2)
        expect(window.sessionStorage.length).toBe(0)
      } finally {
        Reflect.deleteProperty(window.performance, 'getEntriesByType')
      }
    },
  )
})

describe('OPAQUE transaction cleanup', () => {
  it('discards a session discovery result that arrives after local cleanup', async () => {
    let deliverOldSession!: (response: Response) => void
    const oldSession = new Promise<Response>((resolve) => { deliverOldSession = resolve })
    let hasStaleLookup = true
    mockHTTP(user, (path) => {
      if (path === '/api/me?touch=0') {
        if (hasStaleLookup) return oldSession
        return Response.json({ error: 'sign in required' }, { status: 401 })
      }
      if (path === '/api/setup/status') return Response.json({ setup_required: false })
    })
    mockOpaque()
    await mountApp()
    expect(container.textContent).toContain('Проверяем состояние приложения')
    hasStaleLookup = false
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: SESSION_CLEAR_STORAGE_KEY, newValue: '1' })))
    await act(async () => deliverOldSession(Response.json({ user, mfa_verified: true })))

    await until(() => !container.textContent?.includes('Проверяем состояние приложения'))
    expect(container.querySelector('h1')?.textContent).toBe('Вход')
    expect(container.querySelector<HTMLInputElement>('input[name="username"]')?.disabled).toBe(false)
  })

  it('lets the user try again without waiting for a discarded login response', async () => {
    let deliverOldStart!: (response: Response) => void
    const oldStart = new Promise<Response>((resolve) => { deliverOldStart = resolve })
    let starts = 0
    let finishNewLogin!: (response: Response) => void
    const newLogin = new Promise<Response>((resolve) => { finishNewLogin = resolve })
    mockHTTP(user, (path) => {
      if (path === '/api/auth/login/start' && ++starts === 1) return oldStart
      if (path === '/api/auth/login/finish') return newLogin
    })
    mockOpaque()
    const opaque = window.passgenOpaque!
    opaque.loginStart = vi.fn()
      .mockReturnValueOnce({ ok: true, value: { id: 'discarded-flow', message: 'opaque-start' } })
      .mockReturnValueOnce({ ok: true, value: { id: 'new-flow', message: 'opaque-start' } })
    await mountApp()
    await submitMaster()
    expect(starts).toBe(1)

    act(() => window.dispatchEvent(new Event('pagehide')))
    expect(container.querySelector<HTMLInputElement>('input[name="password"]')?.disabled).toBe(false)
    await submitMaster()
    expect(starts).toBe(2)

    await act(async () => deliverOldStart(Response.json({ transaction: 'discarded-server-flow', message: 'start-fixture' })))
    expect(container.querySelector<HTMLInputElement>('input[name="password"]')?.disabled).toBe(true)
    await act(async () => finishNewLogin(Response.json({ user, envelope: fixture.envelope, csrf_token: 'csrf-fixture', session: sessionDeadline() })))
    await until(() => Boolean(container.querySelector('.item-row')))
    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(opaque.clear).toHaveBeenNthCalledWith(1, 'discarded-flow')
    expect(opaque.clear).toHaveBeenNthCalledWith(2, 'new-flow')
  })

  it('clears only the local WASM login ID after the server rejects login finish', async () => {
    const requests = mockHTTP(user, (path) => {
      if (path === '/api/auth/login/finish') return Response.json({ error: 'invalid credentials' }, { status: 401 })
    })
    mockOpaque()
    const opaque = window.passgenOpaque!
    await mountApp()
    await submitMaster()

    const finish = requests.mock.calls.find(([path]) => path === '/api/auth/login/finish')
    expect(JSON.parse(String(finish?.[1]?.body)).transaction).toBe('server-flow')
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(opaque.clear).toHaveBeenCalledExactlyOnceWith('local-flow')
  })
})

describe('persisted vault create and session lifecycle', () => {
  it('keeps the encrypted intent on pagehide, and removes it when startup proves there is no session', async () => {
    expect(savePendingVaultCreate(user.id, pendingCreate)).toBe(true)
    mockHTTP()
    mockOpaque()
    await mountApp()
    act(() => window.dispatchEvent(new Event('pagehide')))
    expect(readPendingVaultCreate(user.id)).toMatchObject({ request: pendingCreate })

    act(() => root?.unmount())
    mockHTTP(user, (path) => {
      if (path === '/api/me?touch=0') return new Response(null, { status: 401 })
      if (path === '/api/setup/status') return Response.json({ setup_required: false })
    })
    await mountApp()
    await until(() => container.querySelector('h1')?.textContent === 'Вход')
    expect(readPendingVaultCreate(user.id)).toBeNull()
  })

  it('removes the encrypted intent on explicit logout', async () => {
    mockHTTP(user, (path) => {
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    expect(savePendingVaultCreate(user.id, pendingCreate)).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())
    expect(readPendingVaultCreate(user.id)).toBeNull()
  })
})

const admin = { ...user, role: 'admin', totp_enabled: true }
const ownSession = {
  id: 'my-session', user_id: admin.id, username: admin.username, current: true,
  created_at: '2026-01-01T00:00:00Z', last_seen_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-01T08:00:00Z',
}

async function openSessions() {
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Администрирование"]')!.click())
  await act(async () => button('Сессии')!.click())
}

describe('current session revocation', () => {
  it('signs out immediately after a confirmed DELETE, without another GET or logout POST', async () => {
    let deleted = false
    const requests = mockHTTP(admin, (path, method) => {
      if (path === '/api/admin/users') return Response.json({ users: [admin] })
      if (path === '/api/admin/sessions' && !deleted) return Response.json({ sessions: [ownSession] })
      if (path === '/api/admin/sessions/my-session' && method === 'DELETE') {
        deleted = true
        return new Response(null, { status: 204 })
      }
      if (path === '/api/admin/sessions') throw new TypeError('Failed to fetch')
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mockOpaque()
    await mountApp()
    await unlock()
    await openSessions()
    const requestCount = requests.mock.calls.length

    await act(async () => button('Отозвать')!.click())

    expect(container.querySelector('h1')?.textContent).toBe('Вход')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.textContent).not.toContain(domain)
    expect(requests.mock.calls.slice(requestCount).map(([path, init]) => [path, init?.method])).toEqual([
      ['/api/admin/sessions/my-session', 'DELETE'],
    ])
  })

  it('keeps the vault and admin open when the self-revoke DELETE fails', async () => {
    const requests = mockHTTP(admin, (path, method) => {
      if (path === '/api/admin/users') return Response.json({ users: [admin] })
      if (path === '/api/admin/sessions') return Response.json({ sessions: [ownSession] })
      if (path === '/api/admin/sessions/my-session' && method === 'DELETE') return Response.json({ error: 'cannot revoke session' }, { status: 500 })
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mockOpaque()
    await mountApp()
    await unlock()
    await openSessions()
    await act(async () => button('Отозвать')!.click())

    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(container.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull()
    expect(requests.mock.calls.filter(([path]) => path === '/api/admin/sessions')).toHaveLength(1)
  })

  it('does not close a replacement session when the old self-revoke succeeds late', async () => {
    let succeed!: () => void
    const revocation = new Promise<Response>((resolve) => { succeed = () => resolve(new Response(null, { status: 204 })) })
    const requests = mockHTTP(admin, (path, method) => {
      if (path === '/api/admin/users') return Response.json({ users: [admin] })
      if (path === '/api/admin/sessions') return Response.json({ sessions: [ownSession] })
      if (path === '/api/admin/sessions/my-session' && method === 'DELETE') return revocation
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mockOpaque()
    await mountApp()
    await unlock()
    await openSessions()
    await act(async () => button('Отозвать')!.click())
    expect(requests.mock.calls.some(([path, init]) => path.endsWith(ownSession.id) && init?.method === 'DELETE')).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())
    await unlock()

    await act(async () => succeed())

    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(requests.mock.calls.filter(([path]) => path === '/api/admin/sessions')).toHaveLength(1)
  })
})

describe('session notifications', () => {
  async function beginDelete() {
    act(() => container.querySelector<HTMLButtonElement>('.item-row')!.click())
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Удалить запись"]')!.click())
    const dialog = container.querySelector('[role="dialog"]')!
    const confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === 'Удалить')!
    await act(async () => confirm.click())
  }

  it('removes previous-session domain metadata from both the page and the toast live region on logout', async () => {
    mockHTTP(user, (path, method) => {
      if (path === `/api/vault/items/${itemId}` && method === 'DELETE') return new Response(null, { status: 204 })
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    await beginDelete()
    expect(container.querySelector('.toast-container [role="status"]')?.textContent).toContain(domain)

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())

    expect(container.querySelector('h1')?.textContent).toBe('Вход')
    expect(container.textContent).not.toContain(domain)
    expect(container.querySelector('.toast-container')).toBeNull()
  })

  it('ignores a delayed HTTP 401 from the previous authenticated session', async () => {
    let rejectOldRequest!: (response: Response) => void
    const deletion = new Promise<Response>((resolve) => { rejectOldRequest = resolve })
    const requests = mockHTTP(user, (path, method) => {
      if (path === `/api/vault/items/${itemId}` && method === 'DELETE') return deletion
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    await beginDelete()
    expect(requests.mock.calls.some(([path, init]) => path.endsWith(itemId) && init?.method === 'DELETE')).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())
    await unlock()

    await act(async () => rejectOldRequest(Response.json({ error: 'sign in required' }, { status: 401 })))

    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(container.querySelector('.item-row')?.textContent).toContain(domain)
  })

  it('does not publish an old DELETE toast after unlocking a new session for the same account', async () => {
    let succeed!: () => void
    const deletion = new Promise<Response>((resolve) => { succeed = () => resolve(new Response(null, { status: 204 })) })
    const requests = mockHTTP(user, (path, method) => {
      if (path === `/api/vault/items/${itemId}` && method === 'DELETE') return deletion
      if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    })
    mockOpaque()
    await mountApp()
    await unlock()
    await beginDelete()
    expect(requests.mock.calls.some(([path, init]) => path.endsWith(itemId) && init?.method === 'DELETE')).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Выйти"]')!.click())
    await unlock()

    await act(async () => succeed())

    expect(container.querySelector('h1')?.textContent).toBe('Хранилище')
    expect(container.querySelector('.toast-container')?.textContent ?? '').not.toContain(domain)
  })
})
