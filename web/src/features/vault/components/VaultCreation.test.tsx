// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { decryptVaultItem, encryptVaultItem } from '../../../core/crypto'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { VaultScreen } from './VaultScreen'

vi.mock('../../../shared/hooks/useNotifications', () => ({ useNotifications: vi.fn() }))
vi.mock('../../../core/crypto', () => ({
  encryptVaultItem: vi.fn().mockResolvedValue({ nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA', version: 1 }),
  decryptVaultItem: vi.fn().mockResolvedValue({ domain: 'example.test', account: 'fixture', rules: { length: 16, digits: true, symbols: true } }),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sealed = { nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA', version: 1 }
const refreshFixture = { domain: 'example.test', account: 'fixture' }
const refreshUser = { id: 'user-1', username: 'test', role: 'user', totp_enabled: true }

afterEach(() => window.sessionStorage.clear())

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function mountVault() {
  const container = document.body.appendChild(document.createElement('div'))
  const previous = window.history.state
  window.history.replaceState(null, '')
  const key = new Uint8Array(32).fill(9)
  let root: Root | undefined
  const unmount = () => { act(() => root?.unmount()); root = undefined }
  return {
    container,
    unmount,
    async mount({ user = refreshUser, isSessionCurrent }: { user?: typeof refreshUser; isSessionCurrent?: () => boolean } = {}) {
      root = createRoot(container)
      await act(async () => root?.render(<React.StrictMode><ToastProvider><VaultScreen
        user={user} vaultKey={key} csrfToken="fixture-csrf" onLogout={vi.fn()} onStartTOTP={vi.fn()}
        onOpenAdmin={vi.fn()} isSessionCurrent={isSessionCurrent}
      /></ToastProvider></React.StrictMode>))
    },
    async submit() {
      act(() => container.querySelector<HTMLButtonElement>('.create-button')!.click())
      const form = container.querySelector('form')!
      act(() => {
        for (const [name, value] of Object.entries(refreshFixture)) {
          const input = form.elements.namedItem(name) as HTMLInputElement
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      })
      await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    },
    button(text: string) {
      return [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)
    },
    cleanup() {
      unmount()
      container.remove()
      window.history.replaceState(previous, '')
      vi.unstubAllGlobals()
    },
  }
}

it('reconciles an in-flight create after a fresh mount if the server committed it', async () => {
  const crypto = await vi.importActual<typeof import('../../../core/crypto')>('../../../core/crypto')
  vi.mocked(encryptVaultItem).mockImplementationOnce(crypto.encryptVaultItem)
  vi.mocked(decryptVaultItem).mockImplementationOnce(crypto.decryptVaultItem)
  const writes: string[] = []
  const dispatched = deferred<void>()
  const old = deferred<Response>()
  let stored: { id: string; revision: string } | undefined
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    if (!init.method) return Promise.resolve(Response.json({ items: stored ? [stored] : [] }))
    writes.push(String(init.body))
    stored = { ...JSON.parse(writes[0]), revision: 'committed' }
    dispatched.resolve()
    return old.promise
  })
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  const { container } = view
  try {
    await view.mount()
    await view.submit()
    await act(async () => dispatched.promise)
    expect(writes).toHaveLength(1)
    const entries = Object.values(window.sessionStorage)
    expect(entries).toHaveLength(1)
    expect(JSON.parse(entries[0])).toEqual({ owner: 'user-1', expiresAt: expect.any(Number), request: JSON.parse(writes[0]) })
    expect(entries[0]).not.toMatch(/example\.test|fixture|rules|key/i)

    view.unmount()
    await view.mount()
    await act(async () => vi.waitFor(() => {
      expect(window.sessionStorage.length).toBe(0)
    }))
    expect(container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(container.textContent).toContain('Предыдущая запись найдена в хранилище')
    expect(container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(false)
    expect(window.sessionStorage.length).toBe(0)
    const calls = fetch.mock.calls.length
    await act(async () => old.reject(new TypeError('Failed to fetch')))
    expect(fetch).toHaveBeenCalledTimes(calls)
    expect(writes).toHaveLength(1)
    expect(window.sessionStorage.length).toBe(0)
  } finally {
    view.cleanup()
  }
})

it('waits for reconciliation after refresh, then explicitly retries the exact encrypted request', async () => {
  vi.mocked(encryptVaultItem).mockClear().mockResolvedValueOnce(sealed)
  const writes: string[] = []
  const old = deferred<Response>()
  const lastPage = deferred<Response>()
  let refreshed = false
  const fetch = vi.fn((url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      writes.push(String(init.body))
      return writes.length === 1 ? old.promise : Promise.resolve(Response.json({ revision: 'confirmed' }, { status: 201 }))
    }
    if (refreshed && url.includes('cursor=')) return lastPage.promise
    return Promise.resolve(Response.json({ items: [], ...(refreshed && { next_cursor: '17' }) }))
  })
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  try {
    await view.mount()
    await view.submit()
    view.unmount()
    refreshed = true
    await view.mount()
    expect(view.container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(true)
    expect(view.button('Повторить отправку')).toBeUndefined()
    await act(async () => lastPage.resolve(Response.json({ items: [] })))
    expect(view.container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(true)
    expect(view.button('Повторить отправку')).toBeDefined()
    expect(writes).toHaveLength(1)

    await act(async () => view.button('Повторить отправку')?.click())
    expect(writes).toEqual([writes[0], writes[0]])
    expect(vi.mocked(encryptVaultItem)).toHaveBeenCalledOnce()
    expect(view.container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(window.sessionStorage.length).toBe(0)
    await act(async () => old.reject(new TypeError('Failed to fetch')))
    expect(view.button('Повторить отправку')).toBeUndefined()
  } finally {
    view.cleanup()
  }
})

it.each(['expired', 'corrupt', 'cannot decrypt'])('does not replace a %s recovery with a new write before explicit review', async (failure) => {
  vi.mocked(encryptVaultItem).mockResolvedValueOnce(sealed)
  const old = deferred<Response>()
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method ? old.promise : Promise.resolve(Response.json({ items: [] })))
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  try {
    await view.mount()
    await view.submit()
    view.unmount()
    const slot = window.sessionStorage.key(0)!
    const journal = JSON.parse(window.sessionStorage.getItem(slot)!)
    if (failure === 'expired') {
      journal.expiresAt = Date.now()
      window.sessionStorage.setItem(slot, JSON.stringify(journal))
    } else if (failure === 'corrupt') {
      window.sessionStorage.setItem(slot, '{broken')
    } else {
      vi.mocked(decryptVaultItem).mockRejectedValueOnce(new Error('Cannot open sealed fixture'))
    }
    await view.mount()
    if (failure === 'cannot decrypt') await act(async () => view.button('Повторить отправку')?.click())
    expect(view.container.textContent).toContain('предыдущая запись могла сохраниться')
    expect(view.button('Повторить отправку')).toBeUndefined()
    expect(window.sessionStorage.getItem(slot)).toBe(JSON.stringify({ owner: refreshUser.id }))

    view.unmount()
    await view.mount()
    expect(view.container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(true)
    expect(view.button('Сбросить после проверки списка')).toBeDefined()
    await act(async () => view.button('Сбросить после проверки списка')?.click())
    expect(view.container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(false)
    expect(window.sessionStorage.getItem(slot)).toBeNull()
    await act(async () => old.reject(new TypeError('Failed to fetch')))
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1)
  } finally {
    view.cleanup()
  }
})

it.each(['before', 'after'])('ignores a stale create failure %s the next session starts', async (when) => {
  vi.mocked(encryptVaultItem).mockResolvedValueOnce(sealed).mockResolvedValueOnce(sealed)
  const old = deferred<Response>()
  const current = deferred<Response>()
  const writes: string[] = []
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    if (!init.method) return Promise.resolve(Response.json({ items: [] }))
    writes.push(String(init.body))
    return writes.length === 1 ? old.promise : current.promise
  })
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  let active = true
  try {
    await view.mount({ isSessionCurrent: () => active })
    await view.submit()
    active = false
    const rejectOld = () => act(async () => old.reject(new TypeError('Failed to fetch')))
    const before = fetch.mock.calls.length
    if (when === 'before') {
      await rejectOld()
      expect(fetch).toHaveBeenCalledTimes(before)
    }
    expect(view.container.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    expect(view.container.textContent).not.toContain('Запись создана')
    view.unmount()
    await view.mount({ user: { ...refreshUser, id: 'user-2' } })
    expect(window.sessionStorage.length).toBe(0)
    await view.submit()
    expect(writes).toHaveLength(2)
    expect(JSON.parse(writes[1]).id).not.toBe(JSON.parse(writes[0]).id)
    const after = fetch.mock.calls.length
    if (when === 'after') {
      await rejectOld()
      expect(fetch).toHaveBeenCalledTimes(after)
    }
    expect(Object.values(window.sessionStorage).map((value) => JSON.parse(value))).toEqual([
      { owner: 'user-2', expiresAt: expect.any(Number), request: JSON.parse(writes[1]) },
    ])
    await act(async () => current.resolve(Response.json({ revision: 'new-session' }, { status: 201 })))
    expect(view.container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(window.sessionStorage.length).toBe(0)
  } finally {
    view.cleanup()
  }
})

it('does not submit a create if the encrypted request cannot be stored before dispatch', async () => {
  const journal = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
  const fetch = vi.fn(() => Promise.resolve(Response.json({ items: [] })))
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  try {
    await view.mount()
    const reads = fetch.mock.calls.length
    await view.submit()
    expect(fetch).toHaveBeenCalledTimes(reads)
    expect(window.sessionStorage.length).toBe(0)
    expect(view.container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Запрос не отправлен')
  } finally {
    journal.mockRestore()
    view.cleanup()
  }
})

it('does not persist or send a payload exceeding the vault limit', async () => {
  vi.mocked(encryptVaultItem).mockResolvedValueOnce({ ...sealed, ciphertext: 'A'.repeat(5463) })
  const fetch = vi.fn((_url: string, init: RequestInit) => Promise.resolve(init.method
    ? Response.json({ revision: 'unexpected' }, { status: 201 })
    : Response.json({ items: [] })))
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  try {
    await view.mount()
    await view.submit()
    expect(fetch.mock.calls.some(([, init]) => init.method === 'POST')).toBe(false)
    expect(window.sessionStorage.length).toBe(0)
    expect(view.container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Запись слишком большая')
  } finally {
    view.cleanup()
  }
})

it('does not extend the pending request lifetime by retrying in the same mount', async () => {
  vi.mocked(encryptVaultItem).mockResolvedValueOnce(sealed)
  const fetch = vi.fn((_url: string, init: RequestInit) => init.method
    ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(Response.json({ items: [] })))
  vi.stubGlobal('fetch', fetch)
  const view = mountVault()
  const clock = vi.spyOn(Date, 'now')
  try {
    await view.mount()
    await view.submit()
    const form = view.container.querySelector('form')!
    const journal = JSON.parse(Object.values(window.sessionStorage)[0])
    clock.mockReturnValue(journal.expiresAt)
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1)
    expect(Object.values(window.sessionStorage)).toEqual([JSON.stringify({ owner: refreshUser.id })])
    expect(view.container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Не удалось восстановить отправку')
  } finally {
    clock.mockRestore()
    view.cleanup()
  }
})

it('keeps an uncertain creation visible across Back and retries the exact same request from a reopened form', async () => {
  const writes: string[] = []
  let rejectCreate!: (error: Error) => void
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    if (!init.method) return Promise.resolve(Response.json({ items: [] }))
    writes.push(String(init.body))
    if (writes.length === 1) return new Promise<Response>((_, reject) => { rejectCreate = reject })
    return Promise.resolve(Response.json({ revision: 'confirmed' }, { status: 201 }))
  })
  vi.stubGlobal('fetch', fetch)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const previous = window.history.state
  window.history.replaceState(null, '')
  const vaultKey = new Uint8Array([1])
  const back = () => new Promise<void>((resolve) => {
    window.addEventListener('popstate', () => resolve(), { once: true })
    window.history.back()
  })
  const submit = async () => {
    act(() => container.querySelector<HTMLButtonElement>('.create-button')!.click())
    const form = container.querySelector<HTMLFormElement>('form')!
    const fill = (name: string, value: string) => {
      const input = form.elements.namedItem(name) as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    act(() => { fill('domain', 'example.test'); fill('account', 'fixture') })
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  }
  try {
    await act(async () => root.render(
      <React.StrictMode>
        <ToastProvider>
          <VaultScreen
            user={{ id: 'user-1', username: 'fixture', role: 'user', totp_enabled: true }}
            vaultKey={vaultKey}
            csrfToken="fixture"
            onLogout={vi.fn()}
            onStartTOTP={vi.fn()}
            onOpenAdmin={vi.fn()}
          />
        </ToastProvider>
      </React.StrictMode>
    ))
    await submit()
    await act(back)
    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => rejectCreate(new TypeError('Failed to fetch')))
    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('false')
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('не удалось подтвердить')
    expect(container.textContent).not.toContain('Запись создана')

    await act(back)
    expect(container.querySelector('form')).toBeNull()
    expect(container.textContent).toContain('Создание записи не подтверждено')
    await submit()
    expect(writes).toEqual([writes[0], writes[0]])
    expect(container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(container.textContent).toContain('Запись создана')
  } finally {
    act(() => root.unmount())
    container.remove()
    window.history.replaceState(previous, '')
    vi.unstubAllGlobals()
  }
})

it('keeps initial read failure distinct from an empty vault until retry succeeds', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: 'cannot load vault' }, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ items: [] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen user={{ id: 'user-1', username: 'fixture', role: 'user', totp_enabled: true }}
          vaultKey={new Uint8Array([1])} csrfToken="fixture" onLogout={vi.fn()} onStartTOTP={vi.fn()} onOpenAdmin={vi.fn()} />
      </ToastProvider>
    ))
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Закрыть сообщение об ошибке"]')?.click())
    expect(container.textContent).toContain('Ошибка загрузки')
    expect(container.textContent).not.toContain('Пусто')
    expect(container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(true)
    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Повторить загрузку')
    expect(retry).toBeDefined()
    await act(async () => retry?.click())
    expect(container.textContent).toContain('Пусто')
    expect(container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(false)
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('keeps readable records searchable when one page contains unreadable records', async () => {
  const fixture = { nonce: 'fixture-nonce', ciphertext: 'fixture-ciphertext', revision: 'fixture-revision', version: 1 }
  const decrypt = vi.mocked(decryptVaultItem)
  decrypt.mockClear().mockImplementationOnce(async () => { throw new Error('unreadable') })
    .mockResolvedValueOnce({ domain: 'other.test', account: 42, rules: { length: 16, digits: true, symbols: true } } as never)
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: [
    { ...fixture, id: 'unsupported', version: 2 }, { ...fixture, id: 'bad-ciphertext' },
    { ...fixture, id: 'bad-schema' }, { ...fixture, id: 'readable' },
  ] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen user={{ id: 'user-1', username: 'fixture', role: 'user', totp_enabled: true }}
          vaultKey={new Uint8Array([1])} csrfToken="fixture" onLogout={vi.fn()} onStartTOTP={vi.fn()} onOpenAdmin={vi.fn()} />
      </ToastProvider>
    ))
    expect(container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(container.querySelector('.item-row')?.textContent).toContain('example.test')
    expect(container.textContent).toContain('Не удалось прочитать записей: 3')
    expect(container.querySelector<HTMLButtonElement>('.create-button')?.disabled).toBe(true)
    expect(decrypt.mock.calls.map((call) => call[2])).toEqual(['bad-ciphertext', 'bad-schema', 'readable'])
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('searches after the last page even when an intermediate page has no readable rows', async () => {
  const record = { id: 'later', nonce: 'fixture', ciphertext: 'fixture', revision: 'fixture', version: 1 }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: [], unreadable: 1, next_cursor: '17' }))
    .mockResolvedValueOnce(Response.json({ items: [record] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen user={{ id: 'user-1', username: 'fixture', role: 'user', totp_enabled: true }}
          vaultKey={new Uint8Array([1])} csrfToken="fixture" onLogout={vi.fn()} onStartTOTP={vi.fn()} onOpenAdmin={vi.fn()} />
      </ToastProvider>
    ))
    const search = container.querySelector<HTMLInputElement>('[aria-label="Поиск"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'example')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('.item-row')?.textContent).toContain('example.test')
    expect(container.textContent).toContain('Не удалось прочитать записей: 1')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/vault/items?limit=64', '/api/vault/items?limit=64&cursor=17'])
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('limits rendered rows without limiting search to visible records', async () => {
  const record = { nonce: 'fixture', ciphertext: 'fixture', revision: 'fixture', version: 1 }
  const first = Array.from({ length: 64 }, (_, n) => ({ ...record, id: `record-${n}` }))
  vi.mocked(decryptVaultItem).mockImplementation(async (_key, _user, id) => ({
    domain: id === 'last' ? 'zzz.test' : 'example.test', account: id, rules: { length: 16, digits: true, symbols: true },
  }))
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: first, next_cursor: '64' }))
    .mockResolvedValueOnce(Response.json({ items: [{ ...record, id: 'last' }] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  try {
    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen user={{ id: 'user-1', username: 'fixture', role: 'user', totp_enabled: true }}
          vaultKey={new Uint8Array([1])} csrfToken="fixture" onLogout={vi.fn()} onStartTOTP={vi.fn()} onOpenAdmin={vi.fn()} />
      </ToastProvider>
    ))
    expect(container.querySelectorAll('.item-row')).toHaveLength(64)
    const next = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Следующая страница')
    expect(next).toBeDefined()
    act(() => next?.click())
    expect(container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(container.querySelector('.item-row')?.textContent).toContain('zzz.test')
    const search = container.querySelector<HTMLInputElement>('[aria-label="Поиск"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'record-0')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelectorAll('.item-row')).toHaveLength(1)
    expect(container.querySelector('.item-row')?.textContent).toContain('record-0')
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.mocked(decryptVaultItem).mockResolvedValue({ domain: 'example.test', account: 'fixture', rules: { length: 16, digits: true, symbols: true } })
    vi.unstubAllGlobals()
  }
})
