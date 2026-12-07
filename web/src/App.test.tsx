// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'

const state = vi.hoisted(() => ({
  auth: {
    user: { id: 'user-1', username: 'alex', role: 'user', status: 'active', totp_enabled: false } as
      | { id: string; username: string; role: string; status: string; totp_enabled: boolean }
      | null,
    vaultKey: null as Uint8Array | null,
    vaultLocked: true,
    mfaVerified: false,
    challenge: '',
    mode: 'login' as 'login' | 'register' | 'setup',
    loading: false,
    startup: 'ready' as 'loading' | 'ready' | 'error',
    retryStartup: vi.fn(),
    opaqueError: false,
    retryOpaque: vi.fn(),
    error: '',
    username: 'alex',
    master: '',
    invite: '',
    totp: '',
    csrf: 'csrf',
    setMode: vi.fn(),
    setUsername: vi.fn(),
    setMaster: vi.fn(),
    setInvite: vi.fn(),
    setTotp: vi.fn(),
    cancelChallenge: vi.fn(),
    markTotpEnabled: vi.fn(),
    isSessionCurrent: vi.fn(() => true),
    setError: vi.fn(),
    submitLogin: vi.fn((event: React.FormEvent) => event.preventDefault()),
    submitTotp: vi.fn((event: React.FormEvent) => event.preventDefault()),
    logout: vi.fn(),
  },
  setup: vi.fn(),
  confirm: vi.fn(),
}))

const totpFixture = { enrollment_id: 'enrollment-fixture', qr_data: 'qr-fixture', uri: 'uri-fixture', secret: 'setup-fixture', backup_codes: ['recovery-fixture'] }

vi.mock('./features/auth/hooks/useAuthFlow', () => ({ useAuthFlow: () => state.auth }))
vi.mock('./core/api', () => ({ totpAPI: { setup: state.setup, confirm: state.confirm } }))
vi.mock('./features/vault/components/VaultScreen', () => ({
  VaultScreen: ({ onStartTOTP, totpSetupLoading, onOpenAdmin, onLogout }: {
    onStartTOTP: () => void; totpSetupLoading: boolean; onOpenAdmin: () => void; onLogout: () => void
  }) => (
    <div>VAULT
      <button disabled={totpSetupLoading} onClick={onStartTOTP}>Set up</button>
      <button onClick={onOpenAdmin}>Administration</button>
      <button onClick={onLogout}>Logout</button>
    </div>
  ),
}))
vi.mock('./features/totp/components', () => ({ TotpSetupModal: ({ setup, confirmed, onConfirm, onClose }: {
  setup: typeof totpFixture; confirmed: boolean; onConfirm: React.FormEventHandler; onClose: () => void
}) => (
  <div role="dialog">
    TOTP SETUP
    <output>{confirmed ? setup.backup_codes.join(',') : setup.secret}</output>
    <form onSubmit={onConfirm}><button type="submit">Confirm setup</button></form>
    <button type="button" onClick={onClose}>Close setup</button>
  </div>
) }))
vi.mock('./features/admin/components', () => ({ AdminModal: ({ onIssuingInvitation }: { onIssuingInvitation?: (pending: boolean) => void }) => (
  <div role="dialog">ADMIN<button onClick={() => onIssuingInvitation?.(true)}>Issue invitation</button></div>
) }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

beforeEach(() => {
  state.setup.mockReset().mockResolvedValue(totpFixture)
  state.confirm.mockReset().mockResolvedValue({ enabled: true, mfa_verified: true, csrf_token: 'rotated-csrf' })
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  state.auth.user = { id: 'user-1', username: 'alex', role: 'user', status: 'active', totp_enabled: false }
  state.auth.vaultKey = null
  state.auth.vaultLocked = true
  state.auth.mfaVerified = false
  state.auth.csrf = 'csrf'
  state.auth.challenge = ''
  state.auth.mode = 'login'
  state.auth.startup = 'ready'
  state.auth.opaqueError = false
  state.auth.loading = false
  state.auth.setError.mockClear()
  state.auth.markTotpEnabled.mockClear()
  state.auth.isSessionCurrent.mockReturnValue(true)
  state.auth.logout.mockReset()
  window.history.replaceState(null, '', window.location.href)
  state.auth.setMode.mockReset()
  state.auth.setMode.mockImplementation((mode: 'login' | 'register' | 'setup') => { state.auth.mode = mode })
})

describe('App restored authentication state', () => {
  it('shows an unlock form instead of a blank screen when the session has no in-memory vault key', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<App />))

    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.querySelector('input[name="password"]')).not.toBeNull()
    expect(container.textContent).toContain('Разблокировать')
  })

  it('shows a TOTP challenge even when an existing user still has no vault key', () => {
    state.auth.challenge = 'challenge-1'
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<App />))

    expect(container.querySelector('h1')?.textContent).toBe('Подтвердите вход')
    expect(container.querySelector('#totp')).not.toBeNull()
  })

  it('updates TOTP state without reloading and losing the in-memory vault key', async () => {
    state.auth.vaultKey = new Uint8Array([1])
    state.auth.markTotpEnabled.mockImplementationOnce((confirmation) => { state.auth.csrf = confirmation.csrf_token })
    const { container } = renderApp()
    await startSetup(container)
    await confirmSetup(container)

    expect(state.confirm).toHaveBeenCalledWith(totpFixture.enrollment_id, '', 'csrf')
    expect(state.auth.markTotpEnabled).toHaveBeenCalledWith({ enabled: true, mfa_verified: true, csrf_token: 'rotated-csrf' })
    expect(container.textContent).toContain('recovery-fixture')
    expect(container.textContent).toContain('VAULT')
  })

  it('records auth mode changes in browser history and restores them on Back', () => {
    state.auth.user = null
    state.auth.mode = 'login'
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<App />))
    expect(container.querySelector('h1')?.textContent).toBe('Вход')
    const modeButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('Есть приглашение'))
    expect(modeButton).not.toBeUndefined()
    act(() => modeButton?.click())

    expect(state.auth.setMode).toHaveBeenCalledWith('register')
    expect(window.history.state?.passgenRoute).toEqual({ type: 'auth', mode: 'register' })

    window.history.replaceState({ passgenRoute: { type: 'auth', mode: 'login' } }, '', window.location.href)
    act(() => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(state.auth.setMode).toHaveBeenCalledWith('login')
  })

  it('clears a TOTP challenge when browser Back returns to the login state', () => {
    state.auth.user = null
    state.auth.challenge = 'challenge-1'
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<App />))
    expect(window.history.state?.passgenRoute).toEqual({ type: 'challenge' })

    window.history.replaceState({ passgenRoute: { type: 'auth', mode: 'login' } }, '', window.location.href)
    act(() => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(state.auth.cancelChallenge).toHaveBeenCalledOnce()
    expect(state.auth.setMode).toHaveBeenCalledWith('login')
  })

  function renderApp() {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<App />))
    return { container, root }
  }

  const startSetup = (container: HTMLElement) => act(async () => container.querySelector<HTMLButtonElement>('button')!.click())

  const confirmSetup = (container: HTMLElement) => act(async () => {
    container.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })

  it('does not render a login form while discovering the startup state', () => {
    state.auth.user = null
    state.auth.startup = 'loading'
    const { container } = renderApp()
    expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain('Проверяем')
    expect(container.querySelector('form')).toBeNull()
  })

  it('offers to retry a failed startup check', () => {
    state.auth.startup = 'error'
    const { container } = renderApp()
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    act(() => container.querySelector('button')!.click())
    expect(state.auth.retryStartup).toHaveBeenCalledOnce()
  })

  it('offers to retry a failed OPAQUE module load', () => {
    state.auth.user = null
    state.auth.opaqueError = true
    const { container } = renderApp()
    expect(container.querySelector('[role="alert"]')?.textContent ?? '').toContain('Модуль')
    act(() => container.querySelector('button')!.click())
    expect(state.auth.retryOpaque).toHaveBeenCalledOnce()
  })

  it('offers logout while the session is locked', () => {
    const { container } = renderApp()
    const logout = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Сменить аккаунт')
    expect(logout).toBeDefined()
    act(() => logout?.click())
    expect(state.auth.logout).toHaveBeenCalledOnce()
  })

  it('does not show an error for a duplicate logout click', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    let finishLogout!: (value: string) => void
    state.auth.logout.mockImplementationOnce(() => new Promise((resolve) => { finishLogout = resolve })).mockResolvedValueOnce('ignored')
    const { container } = renderApp()
    const logout = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Logout')!
    await act(async () => { logout.click(); logout.click() })
    expect(container.textContent).not.toContain('Не удалось завершить сеанс')
    await act(async () => finishLogout('signed-out'))
    expect(container.textContent).not.toContain('Не удалось завершить сеанс')
  })

  it('explains why a forward entry cannot resume a discarded challenge', () => {
    state.auth.user = null
    renderApp()
    window.history.replaceState({ passgenRoute: { type: 'challenge' } }, '')
    act(() => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(state.auth.setError).toHaveBeenLastCalledWith(expect.stringContaining('снова введите мастер-пароль'))
    expect(window.history.state?.passgenRoute).toEqual({ type: 'auth', mode: 'login' })
  })

  it('does not open a stale admin position for an ordinary unlocked account', () => {
    state.auth.vaultKey = new Uint8Array([9])
    const { container } = renderApp()
    window.history.replaceState({ passgenRoute: { type: 'admin', tab: 'invitations' } }, '')
    act(() => window.dispatchEvent(new PopStateEvent('popstate')))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('does not open administration when the current session has no MFA proof', () => {
    state.auth.user = { id: 'user-1', username: 'alex', role: 'admin', status: 'active', totp_enabled: true }
    state.auth.vaultKey = new Uint8Array([9])
    const { container } = renderApp()
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('can open administration after reloading an existing admin entry without overwriting its tab', () => {
    state.auth.mfaVerified = true
    state.auth.user = { id: 'user-1', username: 'alex', role: 'admin', status: 'active', totp_enabled: true }
    state.auth.vaultKey = new Uint8Array([9])
    const savedRoute = { type: 'admin', tab: 'invitations' }
    window.history.replaceState({ passgenRoute: savedRoute }, '')
    const { container } = renderApp()
    act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Administration')!.click())
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('ADMIN')
    expect(window.history.state?.passgenRoute).toEqual(savedRoute)
  })

  it('opens TOTP setup on a separate history position and closes it on Back', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    const vaultState = { passgenRoute: { type: 'vault-item', id: 'item-1' }, fixture: true }
    window.history.replaceState(vaultState, '')
    const { container } = renderApp()
    await startSetup(container)
    expect(window.history.state).toMatchObject({ passgenRoute: { type: 'totp-setup' }, fixture: true })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true })
        window.history.back()
      })
    })
    expect(window.history.state).toEqual(vaultState)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('restores a vault item position after a successful 2FA unlock', () => {
    state.auth.user!.totp_enabled = true
    const vaultState = {
      passgenRoute: { type: 'vault-item', id: 'item-1' },
      passgenVaultPosition: { owner: 'user-1', key: 'saved-position' },
    }
    window.history.replaceState(vaultState, '')
    const { container, root } = renderApp()
    expect(container.querySelector('h1')?.textContent).toBe('Разблокируйте хранилище')

    state.auth.challenge = 'fixture-challenge'
    act(() => root.render(<App />))
    expect(container.querySelector('h1')?.textContent).toBe('Подтвердите вход')

    state.auth.challenge = ''
    state.auth.vaultKey = new Uint8Array([9])
    act(() => root.render(<App />))
    expect(container.textContent).toContain('VAULT')
    expect(window.history.state).toEqual(vaultState)
  })

  it('keeps the vault return position when Back is used during sign-in verification', async () => {
    state.auth.user!.totp_enabled = true
    const vaultState = {
      passgenRoute: { type: 'vault-item', id: 'item-1' },
      passgenVaultPosition: { owner: 'user-1', key: 'verification-position' },
    }
    window.history.replaceState(vaultState, '')
    const { container, root } = renderApp()
    state.auth.challenge = 'pending-verification'
    act(() => root.render(<App />))
    state.auth.loading = true
    act(() => root.render(<App />))

    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true })
        window.history.back()
      })
    })

    expect(container.querySelector('h1')?.textContent).toBe('Подтвердите вход')
    expect(window.history.state?.passgenRoute).toEqual({ type: 'challenge', returnTo: vaultState.passgenRoute })
    state.auth.loading = false
    state.auth.challenge = ''
    state.auth.vaultKey = new Uint8Array([9])
    act(() => root.render(<App />))
    expect(container.textContent).toContain('VAULT')
    expect(window.history.state).toEqual(vaultState)
  })

  it('keeps confirmed backup codes open when Back is used before finishing setup', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    window.history.replaceState({ passgenRoute: { type: 'vault-item', id: 'item-1' } }, '')
    const { container } = renderApp()
    await startSetup(container)
    await confirmSetup(container)

    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true, capture: true })
        window.history.back()
      })
    })
    expect(container.querySelector('[role="dialog"] output')?.textContent).toBe('recovery-fixture')
    expect(window.history.state?.passgenRoute?.type).toBe('totp-setup')
  })

  it('does not retain an invisible setup route when Forward follows dismissal', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    window.history.replaceState({ passgenRoute: { type: 'vault' } }, '')
    const { container } = renderApp()
    await startSetup(container)
    const close = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Close setup')!
    await act(async () => new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true })
      close.click()
    }))
    await act(async () => new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true })
      window.history.forward()
    }))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(window.history.state?.passgenRoute).toEqual({ type: 'vault' })
  })

  it('discards confirmed recovery codes when the auth session is cleared outside App', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    const originalUser = state.auth.user
    const { container, root } = renderApp()
    await startSetup(container)
    await confirmSetup(container)
    expect(container.querySelector('[role="dialog"] output')?.textContent).toBe('recovery-fixture')

    state.auth.user = null
    state.auth.vaultKey = null
    act(() => root.render(<App />))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(window.history.state?.passgenRoute).toEqual({ type: 'auth', mode: 'login' })

    state.auth.user = originalUser
    state.auth.vaultKey = new Uint8Array([8])
    act(() => root.render(<App />))
    expect(container.textContent).not.toContain('recovery-fixture')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('ignores a late setup response from a previous identity', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    let finishOldSetup!: (value: typeof totpFixture) => void
    state.setup.mockImplementationOnce(() => new Promise((resolve) => { finishOldSetup = resolve }))
    state.setup.mockResolvedValueOnce({ ...totpFixture, secret: 'new-setup-fixture' })
    const { container, root } = renderApp()
    await startSetup(container)

    state.auth.user = { ...state.auth.user!, id: 'user-2', username: 'second-user' }
    act(() => root.render(<App />))
    await startSetup(container)
    expect(state.setup).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="dialog"] output')?.textContent).toBe('new-setup-fixture')

    await act(async () => finishOldSetup(totpFixture))
    expect(container.querySelector('[role="dialog"] output')?.textContent).toBe('new-setup-fixture')
  })

  it('does not announce or show a late confirmation after an identity change', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    let finishConfirm!: () => void
    state.confirm.mockImplementationOnce(() => new Promise<void>((resolve) => { finishConfirm = resolve }))
    const { container, root } = renderApp()
    await startSetup(container)
    await confirmSetup(container)

    state.auth.user = { ...state.auth.user!, id: 'user-2', username: 'second-user' }
    act(() => root.render(<App />))
    await act(async () => finishConfirm())

    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(state.auth.markTotpEnabled).not.toHaveBeenCalled()
    expect(window.history.state?.passgenRoute).not.toEqual({ type: 'totp-setup' })
  })

  it('does not announce confirmation once the session is invalidated, even before React rerenders auth', async () => {
    state.auth.vaultKey = new Uint8Array([9])
    let finishConfirm!: () => void
    state.confirm.mockImplementationOnce(() => new Promise<void>((resolve) => { finishConfirm = resolve }))
    const { container } = renderApp()
    await startSetup(container)
    await confirmSetup(container)

    state.auth.isSessionCurrent.mockReturnValue(false)
    await act(async () => finishConfirm())
    expect(container.textContent).not.toContain('Двухфакторная защита включена')
    expect(container.textContent).not.toContain('recovery-fixture')
    expect(state.auth.markTotpEnabled).not.toHaveBeenCalled()
  })

  it('does not close the admin modal via Back while the invitation code is being issued', async () => {
    state.auth.mfaVerified = true
    state.auth.user = { id: 'user-1', username: 'alex', role: 'admin', status: 'active', totp_enabled: true }
    state.auth.vaultKey = new Uint8Array([9])
    const { container } = renderApp()
    act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Administration')!.click())
    act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Issue invitation')!.click())

    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true, capture: true })
        window.history.back()
      })
    })
    expect(container.querySelector('[role="dialog"]')?.textContent ?? '').toContain('ADMIN')
    expect(window.history.state?.passgenRoute?.type).toBe('admin')
  })
})
