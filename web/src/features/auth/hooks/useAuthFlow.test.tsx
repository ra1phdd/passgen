// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { authAPI, setUnauthorizedHandler } from '../../../core/api'
import { clearSensitiveData, createVaultEnvelope, openVaultEnvelope } from '../../../core/crypto'
import { notifySessionCleared } from '../../../core/storage/session-state'
import { useAuthFlow } from './useAuthFlow'

const opaqueState = vi.hoisted(() => ({
  loginStart: vi.fn(),
  loginFinish: vi.fn(),
  registrationFinish: vi.fn(),
  clear: vi.fn(),
}))
const apiState = vi.hoisted(() => ({
  me: vi.fn(),
  setupStatus: vi.fn(),
  loginStart: vi.fn(),
  loginFinish: vi.fn(),
  registerStart: vi.fn(),
  registerFinish: vi.fn(),
  totpVerify: vi.fn(),
  logout: vi.fn(),
}))

vi.mock('../../../core/api', () => ({
  authAPI: apiState,
  setUnauthorizedHandler: vi.fn(),
  clearUnauthorizedHandler: vi.fn(),
  getCookieValue: vi.fn(() => 'csrf'),
}))
vi.mock('../../../core/crypto', () => ({
  openVaultEnvelope: vi.fn(),
  createVaultEnvelope: vi.fn(),
  clearSensitiveData: vi.fn(),
}))
vi.mock('../../../core/storage/session-state', () => ({
  clearPersistedUnlock: vi.fn(),
  clearSensitiveSessionState: vi.fn(),
  isSessionClearEvent: vi.fn(() => false),
  loadPersistedUnlock: vi.fn(),
  notifySessionCleared: vi.fn(),
  savePersistedUnlock: vi.fn(),
}))
vi.mock('./useOpaque', () => ({
  useOpaque: () => ({
    ready: true,
    opaque: {
      loginStart: opaqueState.loginStart,
      loginFinish: opaqueState.loginFinish,
      registrationStart: opaqueState.loginStart,
      registrationFinish: opaqueState.registrationFinish,
      clear: opaqueState.clear,
    },
  }),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

function sessionDeadline(absolute = 3_600_000, id = 'server-session') {
  const now = Date.now()
  return { id, server_time_ms: now, expires_at_ms: now + absolute, idle_expires_at_ms: now + 60_000, idle_timeout_ms: 60_000 }
}

function Harness({ onLogoutResult }: { onLogoutResult?: (result: unknown) => void }) {
  const auth = useAuthFlow()
  return (
    <>
      <output data-testid="loading">{auth.loading ? 'loading' : 'idle'}</output>
      <output data-testid="vault">{auth.vaultKey ? 'unlocked' : 'locked'}</output>
      <output data-testid="session">{auth.user?.id ?? 'signed-out'}</output>
      <output role="alert">{auth.error}</output>
      <output data-testid="startup">{auth.startup}</output>
      <output data-testid="mode">{auth.mode}</output>
      <output data-testid="mfa">{auth.mfaVerified ? 'verified' : 'unverified'}</output>
      <button onClick={auth.retryStartup}>Retry check</button>
      <button onClick={() => auth.setMode(auth.mode === 'login' ? 'register' : 'login')}>Switch</button>
      <form onSubmit={auth.submitLogin}>
        <input aria-label="Username" value={auth.username} onChange={(e) => auth.setUsername(e.target.value)} />
        <input aria-label="Password" value={auth.master} onChange={(e) => auth.setMaster(e.target.value)} />
        <input aria-label="Invitation" value={auth.invite} onChange={(e) => auth.setInvite(e.target.value)} />
        <button type="submit">Submit</button>
      </form>
      {auth.challenge && <form onSubmit={auth.submitTotp} aria-label="challenge">
        <input aria-label="Code" value={auth.totp} onChange={(event) => auth.setTotp(event.target.value)} />
        <button type="submit">Verify</button>
      </form>}
      <button onClick={() => auth.markTotpEnabled({ enabled: true, mfa_verified: true, csrf_token: 'new-session-csrf', session: sessionDeadline(10_000, 'replacement-session') })}>Commit enrollment</button>
      <button type="button" aria-label="Logout" onClick={async () => onLogoutResult?.(await auth.logout())}>Logout</button>
    </>
  )
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vi.useRealTimers()
  vi.clearAllMocks()
})

async function mountHarness(onLogoutResult: (result: unknown) => void = () => {}) {
  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<Harness onLogoutResult={onLogoutResult} />))
  await act(async () => Promise.resolve())
  const fields = container.querySelectorAll<HTMLInputElement>('input')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(fields[0], 'alice')
    fields[0].dispatchEvent(new Event('input', { bubbles: true }))
    setter?.call(fields[1], 'Astrong!Master1')
    fields[1].dispatchEvent(new Event('input', { bubbles: true }))
  })
  return { container }
}

describe('useAuthFlow submission concurrency', () => {
  it('does not start a second OPAQUE login while the first login is pending', async () => {
    let finishLoginStart!: (value: { message: string; transaction: string }) => void
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    apiState.loginStart.mockImplementation(() => new Promise((resolve) => { finishLoginStart = resolve }))
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    const { container } = await mountHarness()
    const form = container.querySelector('form')!
    const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    act(() => submit())
    act(() => submit())

    expect(apiState.loginStart).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('loading')

    await act(async () => {
      finishLoginStart({ message: 'server-message', transaction: 'transaction' })
    })
  })
})

describe('logout outcomes', () => {
  it('uses the rotated CSRF value for logout after confirmed enrollment', async () => {
    apiState.me.mockResolvedValue({ user: { id: 'alice-id', username: 'alice', role: 'admin', status: 'active', totp_enabled: false }, mfa_verified: false })
    const { container } = await mountHarness()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Commit enrollment')!.click())
    expect(container.querySelector('[data-testid="mfa"]')?.textContent).toBe('verified')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Logout"]')!.click())
    expect(apiState.logout).toHaveBeenLastCalledWith('new-session-csrf')
  })

  const activeUser = { id: 'alice-id', username: 'alice', role: 'user', status: 'active', totp_enabled: false }

  async function mountUnlocked() {
    apiState.me.mockResolvedValue({ user: activeUser })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValue({ user: activeUser, csrf_token: 'csrf', envelope: 'envelope', session: sessionDeadline() })
    vi.mocked(openVaultEnvelope).mockResolvedValue({ vaultKey: new Uint8Array([9]), passwordKey: new Uint8Array([8]) })
    const outcome = vi.fn()
    const { container } = await mountHarness(outcome)
    await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('unlocked')
    const clickLogout = () => container.querySelector<HTMLButtonElement>('[aria-label="Logout"]')!.click()
    const session = () => container.querySelector('[data-testid="session"]')?.textContent
    const error = () => container.querySelector('[role="alert"]')?.textContent
    return { container, clickLogout, outcome, session, error }
  }

  it('clears local access when the expired session makes logout return HTTP 403', async () => {
    apiState.logout.mockRejectedValueOnce(Object.assign(new Error('CSRF token is missing or invalid; reload the page and sign in again'), { status: 403 }))
    const { container, clickLogout, outcome, session, error } = await mountUnlocked()
    await act(async () => clickLogout())
    expect(session()).toBe('signed-out')
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('locked')
    expect(notifySessionCleared).toHaveBeenCalledOnce()
    expect(outcome).toHaveBeenCalledWith('local-only')
    expect(error()).toContain('Сервер не подтвердил завершение сеанса')
  })

  it('uses the replacement session deadline after confirmed MFA enrollment', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const { container } = await mountUnlocked()
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Commit enrollment')!.click())
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('unlocked')
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('locked')
  })

  it('reports a network failure without suggesting server logout succeeded', async () => {
    apiState.logout.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { clickLogout, outcome, session, error } = await mountUnlocked()
    await act(async () => clickLogout())
    expect(outcome).toHaveBeenCalledWith('failed')
    expect(error()).toContain('Не удалось связаться с сервером')
    expect(session()).toBe(activeUser.id)
    expect(notifySessionCleared).not.toHaveBeenCalled()
  })

  it('ignores a duplicate click while the server logout is pending', async () => {
    let finishLogout!: () => void
    apiState.logout.mockImplementationOnce(() => new Promise<void>((resolve) => { finishLogout = resolve }))
    const { clickLogout, outcome, session, error } = await mountUnlocked()
    await act(async () => { clickLogout(); clickLogout() })
    expect(apiState.logout).toHaveBeenCalledOnce()
    expect(outcome).toHaveBeenCalledExactlyOnceWith('ignored')
    expect(error()).toBe('')
    await act(async () => finishLogout())
    expect(session()).toBe('signed-out')
    expect(outcome).toHaveBeenLastCalledWith('signed-out')
  })
})

describe('password login opens the vault', () => {
  it.each([undefined, 'not-the-client-key'])('uses only the local OPAQUE key (server key: %s)', async (serverKey) => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValue({ envelope: 'envelope', exportKey: serverKey, session: sessionDeadline() })
    vi.mocked(openVaultEnvelope).mockResolvedValue({ vaultKey: new Uint8Array([9]), passwordKey: new Uint8Array([8]) })

    const { container } = await mountHarness()
    await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('unlocked')
    expect(openVaultEnvelope).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 'envelope')
  })

  it('explains why a successful login without an envelope cannot open the vault', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValue({})

    const { container } = await mountHarness()
    await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('locked')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Не удалось открыть хранилище')
  })
})

describe('startup checks', () => {
  it('distinguishes a server error on session discovery from an absent session', async () => {
    apiState.me.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }))
    apiState.me.mockRejectedValueOnce(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: true })
    const { container } = await mountHarness()

    expect(container.querySelector('[data-testid="startup"]')?.textContent).toBe('error')
    expect(apiState.setupStatus).not.toHaveBeenCalled()
    await act(async () => container.querySelector('button')!.click())
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('setup')
    expect(container.querySelector('[data-testid="startup"]')?.textContent).toBe('ready')
  })

  it('does not present an auth form when setup discovery fails', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }))
    const { container } = await mountHarness()
    expect(container.querySelector('[data-testid="startup"]')?.textContent).toBe('error')
  })

  it('restores a registration history entry without restoring the password', async () => {
    window.history.replaceState({ passgenRoute: { type: 'auth', mode: 'register' } }, '')
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    try {
      const { container } = await mountHarness()
      expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('register')
    } finally {
      window.history.replaceState(null, '')
    }
  })
})

describe('form transitions', () => {
  const enter = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    act(() => input.dispatchEvent(new Event('input', { bubbles: true })))
  }
  const submit = (container: HTMLElement, target = 'form') => act(async () => {
    container.querySelector(target)!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })

  function allowRegistration() {
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.registerStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.registrationFinish.mockReturnValue({ ok: true, value: { record: 'record', exportKey: 'AQID' } })
    vi.mocked(createVaultEnvelope).mockResolvedValue('envelope')
  }

  it.each(['setup', 'register'])('offers normal sign-in after %s commits but session issuance fails', async (mode) => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValueOnce({ setup_required: mode === 'setup' })
    allowRegistration()
    apiState.registerFinish.mockRejectedValueOnce(Object.assign(new Error('Service unavailable'), { status: 503, code: 'account_created_sign_in' }))
    const { container } = await mountHarness()
    if (mode === 'register') act(() => container.querySelectorAll('button')[1].click())
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe(mode)
    const password = container.querySelector<HTMLInputElement>('[aria-label="Password"]')!
    const token = container.querySelector<HTMLInputElement>('[aria-label="Invitation"]')!
    enter(password, 'Valid-example!')
    enter(token, 'fixture-token')

    await submit(container)

    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('login')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Аккаунт создан. Войдите, чтобы продолжить.')
    expect(container.querySelector<HTMLInputElement>('[aria-label="Username"]')?.value).toBe('alice')
    expect(password.value).toBe('')
    expect(token.value).toBe('')
    expect(container.querySelector('[data-testid="session"]')?.textContent).toBe('signed-out')
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('locked')
    expect(apiState.setupStatus).toHaveBeenCalledOnce()
    expect(apiState.loginStart).not.toHaveBeenCalled()
    expect(openVaultEnvelope).not.toHaveBeenCalled()
    expect(opaqueState.clear).toHaveBeenCalledExactlyOnceWith('opaque-id')

    enter(password, 'Valid-example!')
    apiState.loginStart.mockResolvedValueOnce({ message: 'server-message', transaction: 'login-transaction' })
    opaqueState.loginFinish.mockReturnValueOnce({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValueOnce({ user: { id: 'alice-id' }, envelope: 'envelope', session: sessionDeadline() })
    vi.mocked(openVaultEnvelope).mockResolvedValueOnce({ vaultKey: new Uint8Array([9]), passwordKey: new Uint8Array([8]) })
    await submit(container)
    expect(container.querySelector('[data-testid="session"]')?.textContent).toBe('alice-id')
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('unlocked')
    expect(apiState.registerFinish).toHaveBeenCalledOnce()
  })

  it('uses the sign-in flow for the next unlock after completing setup', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValueOnce({ setup_required: true })
    allowRegistration()
    apiState.registerFinish.mockResolvedValueOnce({ user: { id: 'alice-id' }, session: sessionDeadline() })
    vi.mocked(openVaultEnvelope).mockResolvedValueOnce({ vaultKey: new Uint8Array([9]), passwordKey: new Uint8Array([8]) })
    const { container } = await mountHarness()
    const password = container.querySelector<HTMLInputElement>('[aria-label="Password"]')!
    const token = container.querySelector<HTMLInputElement>('[aria-label="Invitation"]')!
    enter(password, 'Valid-example!')
    enter(token, 'fixture-token')

    await submit(container)

    expect(container.querySelector('[data-testid="session"]')?.textContent).toBe('alice-id')
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('unlocked')
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('login')
    expect(password.value).toBe('')
    expect(token.value).toBe('')
  })

  it.each([
    { step: 'registerStart', failure: Object.assign(new Error('cannot start registration'), { status: 400 }) },
    { step: 'registerFinish', failure: Object.assign(new Error('cannot complete registration'), { status: 400 }) },
    { step: 'registerFinish', failure: Object.assign(new Error('No response'), { code: 'write_outcome_unknown' }) },
  ] as const)('offers sign-in once setup is complete after $step fails: $failure.message', async ({ step, failure }) => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValueOnce({ setup_required: true }).mockResolvedValueOnce({ setup_required: false })
    allowRegistration()
    apiState[step].mockRejectedValueOnce(failure)
    const { container } = await mountHarness()
    const password = container.querySelector<HTMLInputElement>('[aria-label="Password"]')!
    const token = container.querySelector<HTMLInputElement>('[aria-label="Invitation"]')!
    enter(password, 'Valid-example!')
    enter(token, 'fixture-token')

    await submit(container)

    expect(apiState.setupStatus).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('login')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Первичная настройка уже завершена. Войдите в существующий аккаунт.')
    expect(password.value).toBe('')
    expect(token.value).toBe('')
    expect(apiState.loginStart).not.toHaveBeenCalled()
    expect(apiState[step]).toHaveBeenCalledOnce()
  })

  it('keeps setup available with operator guidance when no account exists yet', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValueOnce({ setup_required: true }).mockResolvedValueOnce({ setup_required: true })
    allowRegistration()
    apiState.registerStart.mockRejectedValueOnce(Object.assign(new Error('cannot start registration'), { status: 400 }))
    const { container } = await mountHarness()
    const password = container.querySelector<HTMLInputElement>('[aria-label="Password"]')!
    const token = container.querySelector<HTMLInputElement>('[aria-label="Invitation"]')!
    enter(password, 'Valid-example!')
    enter(token, 'fixture-token')

    await submit(container)

    expect(apiState.setupStatus).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('setup')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('оператору')
    expect(password.value).toBe('')
    expect(token.value).toBe('')
    expect(apiState.registerFinish).not.toHaveBeenCalled()
  })

  it('requires a fresh status check when the setup result cannot be confirmed', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValueOnce({ setup_required: true })
      .mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ setup_required: false })
    allowRegistration()
    apiState.registerFinish.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { container } = await mountHarness()
    enter(container.querySelector<HTMLInputElement>('[aria-label="Password"]')!, 'Valid-example!')

    await submit(container)

    expect(container.querySelector('[data-testid="startup"]')?.textContent).toBe('error')
    expect(container.querySelector<HTMLInputElement>('[aria-label="Password"]')?.value).toBe('')
    await submit(container)
    expect(apiState.registerStart).toHaveBeenCalledOnce()
    await act(async () => container.querySelector('button')!.click())
    expect(container.querySelector('[data-testid="startup"]')?.textContent).toBe('ready')
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('login')
  })

  it('drops the previous password and error when switching to registration', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValueOnce({ ok: false, error: 'authentication failed' })
    const { container } = await mountHarness()
    await submit(container)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Неверный логин или пароль')
    act(() => container.querySelectorAll('button')[1].click())
    expect(container.querySelector('[data-testid="mode"]')?.textContent).toBe('register')
    expect(container.querySelector<HTMLInputElement>('[aria-label="Password"]')?.value).toBe('')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('')
  })

  it.each([{ mode: 'setup', hint: 'журнал' }, { mode: 'register', hint: 'администратора' }])('offers a token recovery step on $mode when registration is denied', async ({ mode, hint }) => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: mode === 'setup' })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.registerStart.mockRejectedValue(Object.assign(new Error('cannot start registration'), { status: 400 }))
    const { container } = await mountHarness()
    if (mode === 'register') act(() => container.querySelectorAll('button')[1].click())
    enter(container.querySelector<HTMLInputElement>('[aria-label="Password"]')!, 'Valid-example!')
    enter(container.querySelector<HTMLInputElement>('[aria-label="Invitation"]')!, 'sample')
    await submit(container)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(hint)
  })

  it('explains that a rejected single-use challenge requires the master password again', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValue({ requires_totp: true, challenge: 'test-challenge' })
    apiState.totpVerify.mockRejectedValue(Object.assign(new Error('Код введён неверно'), { status: 401 }))
    const { container } = await mountHarness()
    await submit(container)
    enter(container.querySelector<HTMLInputElement>('[aria-label="Code"]')!, '123456')
    await submit(container, '[aria-label="challenge"]')
    expect(container.querySelector('[aria-label="challenge"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('снова введите мастер-пароль')
  })

  it('does not open a late sign-in challenge after an external 401', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    let finishLogin!: (value: { requires_totp: boolean; challenge: string }) => void
    apiState.loginFinish.mockImplementationOnce(() => new Promise((resolve) => { finishLogin = resolve }))
    const { container } = await mountHarness()
    await submit(container)
    act(() => vi.mocked(setUnauthorizedHandler).mock.lastCall![0]())
    await act(async () => finishLogin({ requires_totp: true, challenge: 'late-test-challenge' }))

    expect(container.querySelector('[aria-label="challenge"]')).toBeNull()
    expect(container.querySelector('[data-testid="session"]')?.textContent).toBe('signed-out')
  })

  it('does not restore access if 2FA vault decryption finishes after an external 401', async () => {
    apiState.me.mockRejectedValue(Object.assign(new Error('no session'), { status: 401 }))
    apiState.setupStatus.mockResolvedValue({ setup_required: false })
    opaqueState.loginStart.mockReturnValue({ ok: true, value: { id: 'opaque-id', message: 'opaque-message' } })
    apiState.loginStart.mockResolvedValue({ message: 'server-message', transaction: 'transaction' })
    opaqueState.loginFinish.mockReturnValue({ ok: true, value: { message: 'finish-message', exportKey: 'AQID' } })
    apiState.loginFinish.mockResolvedValue({ requires_totp: true, challenge: 'test-challenge' })
    apiState.totpVerify.mockResolvedValue({ user: { id: 'alice-id' }, envelope: 'envelope', session: sessionDeadline() })
    type VaultKeys = Awaited<ReturnType<typeof openVaultEnvelope>>
    let finishDecrypt!: (keys: VaultKeys) => void
    vi.mocked(openVaultEnvelope).mockImplementationOnce(() => new Promise((resolve) => { finishDecrypt = resolve }))
    const { container } = await mountHarness()
    await submit(container)
    enter(container.querySelector<HTMLInputElement>('[aria-label="Code"]')!, '123456')
    await submit(container, '[aria-label="challenge"]')
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('loading')

    act(() => vi.mocked(setUnauthorizedHandler).mock.lastCall![0]())
    const keys = { vaultKey: new Uint8Array([9]), passwordKey: new Uint8Array([8]) }
    await act(async () => finishDecrypt(keys))

    expect(container.querySelector('[data-testid="session"]')?.textContent).toBe('signed-out')
    expect(container.querySelector('[data-testid="vault"]')?.textContent).toBe('locked')
    expect(container.querySelector('[aria-label="challenge"]')).toBeNull()
    expect(clearSensitiveData).toHaveBeenCalledWith(keys.vaultKey)
    expect(clearSensitiveData).toHaveBeenCalledWith(keys.passwordKey)
  })
})
