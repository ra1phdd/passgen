import { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react'
import { authAPI, setUnauthorizedHandler, clearUnauthorizedHandler, getCookieValue, type SessionDeadline, type TotpConfirmation } from '../../../core/api'
import { openVaultEnvelope, createVaultEnvelope, clearSensitiveData } from '../../../core/crypto'
import {
  clearPersistedUnlock,
  clearSensitiveSessionState,
  isSessionClearEvent,
  notifySessionCleared,
} from '../../../core/storage/session-state'
import { useOpaque } from './useOpaque'
import { newMasterPasswordError } from './passwordStrength'
import { humanizeError } from '../../../utils/errors'
import { clearPendingVaultCreate } from '../../vault/hooks/pendingVaultCreate'
import { armTabMarker, discardReloadUnlock, importReloadWrappingKey, newTabNonce, openReloadUnlock,
  saveReloadUnlock, sealReloadUnlock, takeReloadUnlock, type ReloadUnlock, type ReloadWrappingKey } from './reloadUnlock'

const bytesToB64 = (value: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(value)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

const b64ToBytes = (value: string) =>
  Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((value.length + 3) % 4)),
    (c) => c.charCodeAt(0)
  )

export interface User {
  id: string
  username: string
  role: string
  status: string
  totp_enabled: boolean
}

type AuthMode = 'login' | 'register' | 'setup'
type LogoutResult = 'signed-out' | 'local-only' | 'failed' | 'ignored'
type VaultKeys = Awaited<ReturnType<typeof openVaultEnvelope>>

const MAX_TIMER_MS = 2_147_483_647
const SESSION_CHECK_INTERVAL_MS = 60_000
const SESSION_CHECK_MIN_GAP_MS = 5_000
const SESSION_ACTIVITY_MIN_GAP_MS = 30_000
const readClock = () => ({ wall: Date.now(), monotonic: performance.now() })

type VaultLifetime = { id: string; clock: ReturnType<typeof readClock>; absolute: number; serverIdle: number; localIdle: number; idle: number }

function elapsed(clock: VaultLifetime['clock']) {
  return Math.max(Date.now() - clock.wall, performance.now() - clock.monotonic, 0)
}

function sessionLifetime(session: SessionDeadline | undefined, clock: VaultLifetime['clock']): VaultLifetime | null {
  if (!session?.id || typeof session.id !== 'string' ||
      ![session.server_time_ms, session.expires_at_ms, session.idle_expires_at_ms, session.idle_timeout_ms].every(Number.isSafeInteger) ||
      session.idle_timeout_ms <= 0) return null
  const { id, server_time_ms, expires_at_ms, idle_expires_at_ms, idle_timeout_ms: idle } = session
  return { id, clock, absolute: expires_at_ms - server_time_ms, serverIdle: idle_expires_at_ms - server_time_ms, localIdle: idle, idle }
}

function timeRemaining(lifetime: VaultLifetime) {
  return Math.min(lifetime.absolute, lifetime.serverIdle, lifetime.localIdle) - elapsed(lifetime.clock)
}

function initialMode(): AuthMode {
  const route = window.history.state?.passgenRoute
  return route?.type === 'auth' && route.mode === 'register' ? 'register' : 'login'
}

export function useAuthFlow() {
  const { ready: opaqueReady, opaque, error: opaqueError, retry: retryOpaque } = useOpaque()
  const submissionInFlight = useRef<object | null>(null)
  const sessionGenerationRef = useRef(0)
  const [generationAtRender, setSessionGeneration] = useState(0)
  const serverSessionGeneration = useRef(0)
  // Async work must still belong to this session when its result is applied.
  const serverSessionAtRender = serverSessionGeneration.current
  const isSessionCurrent = useCallback(() => generationAtRender === sessionGenerationRef.current, [generationAtRender])

  const [user, setUser] = useState<User | null>(null)
  const [csrf, setCsrf] = useState('')
  const [mfaVerified, setMfaVerified] = useState(false)
  const [mode, setCurrentMode] = useState<AuthMode>(initialMode)
  const [startup, setStartup] = useState<'loading' | 'ready' | 'error'>('loading')
  const [startupAttempt, setStartupAttempt] = useState(0)
  const [setupRequired, setSetupRequired] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [username, setUsername] = useState('')
  const [master, setMaster] = useState('')
  const [invite, setInvite] = useState('')
  const [totp, setTotp] = useState('')
  const [challenge, setChallenge] = useState('')
  const [challengeCsrf, setChallengeCsrf] = useState('')

  const [pendingExportKey, setPendingExportKey] = useState('')
  const [vaultKeys, setVaultKeys] = useState<VaultKeys | null>(null)
  const vaultKeysRef = useRef<VaultKeys | null>(null)
  const [lifetime, setLifetime] = useState<VaultLifetime | null>(null)
  const handoffOnPageHide = useRef<(() => boolean) | null>(null)
  const startupHandoff = useRef<ReloadUnlock | null | undefined>(undefined)
  const vaultKey = vaultKeys?.vaultKey ?? null

  const openLocalVault = (keys: VaultKeys, session: SessionDeadline, clock: VaultLifetime['clock']) => {
    const nextLifetime = sessionLifetime(session, clock)
    if (!nextLifetime || timeRemaining(nextLifetime) <= 0) {
      clearVaultKeys(keys)
      setError('Не удалось подтвердить срок действия сеанса. Войдите снова.')
      return
    }
    setLifetime(nextLifetime)
    vaultKeysRef.current = keys
    setVaultKeys(keys)
  }

  const beginSubmission = () => {
    const request = {}
    submissionInFlight.current = request
    setLoading(true)
    return () => {
      if (submissionInFlight.current !== request) return
      submissionInFlight.current = null
      setLoading(false)
    }
  }

  const lockVault = useCallback((preserveHandoff = false) => {
    setSessionGeneration(++sessionGenerationRef.current)
    const keys = vaultKeysRef.current
    vaultKeysRef.current = null
    if (keys) clearVaultKeys(keys)
    void clearPersistedUnlock()
    startupHandoff.current = null
    if (!preserveHandoff) discardReloadUnlock()
    setVaultKeys(null)
    setLifetime(null)
    setPendingExportKey('')
    setMaster('')
    setError('')
    setTotp('')
    setChallenge('')
    setChallengeCsrf('')
  }, [])

  const clearSession = useCallback((preservePendingCreate = false, preserveHandoff = false) => {
    serverSessionGeneration.current++
    lockVault(preserveHandoff)
    if (!preservePendingCreate) clearPendingVaultCreate()
    submissionInFlight.current = null
    setLoading(false)
    clearSensitiveSessionState()
    setUser(null)
    setCurrentMode('login')
    setCsrf('')
    setMfaVerified(false)
    setUsername('')
    setInvite('')
  }, [lockVault])

  useLayoutEffect(() => {
    if (!vaultKeys || !lifetime) return
    let timer: ReturnType<typeof setTimeout>
    let statusTimer: ReturnType<typeof setTimeout>
    let request: AbortController | null = null
    let lastCheck: ReturnType<typeof readClock> | null = null
    let activityRequest: AbortController | null = null
    let lastActivity: ReturnType<typeof readClock> | null = null
    let lastApplied = -Infinity
    let prepared: ReloadUnlock | null = null
    let wrappingKey: ReloadWrappingKey | null = null
    let sealing = false
    let tabNonce = ''
    const wrapController = new AbortController()
    const isCurrent = () => vaultKeysRef.current === vaultKeys && serverSessionGeneration.current === serverSessionAtRender
    const expired = () => {
      if (!isCurrent()) return true
      if (timeRemaining(lifetime) > 0) return false
      lockVault()
      return true
    }
    const check = () => {
      clearTimeout(timer)
      if (!expired()) timer = setTimeout(check, Math.min(MAX_TIMER_MS, Math.ceil(timeRemaining(lifetime))))
    }
    const prepareHandoff = async () => {
      if (sealing || !wrappingKey || !user || wrapController.signal.aborted || expired()) return
      const localUntil = Math.floor(Math.min(lifetime.clock.wall + lifetime.localIdle, Date.now() + lifetime.localIdle - elapsed(lifetime.clock)))
      if (localUntil <= Date.now()) return
      if (prepared && localUntil - prepared.localUntil < Math.min(1_000, lifetime.idle / 4)) return
      sealing = true
      try {
        const sealed = await sealReloadUnlock(vaultKeys, wrappingKey, { sessionID: lifetime.id, userID: user.id, tabNonce, localUntil })
        if (sealed && !wrapController.signal.aborted && isCurrent() && (!prepared || prepared.localUntil < sealed.localUntil)) prepared = sealed
      } catch {
        // No continuation is safer than a plaintext fallback.
      } finally {
        sealing = false
      }
    }
    const armHandoff = async () => {
      if (!user || (user.totp_enabled && !mfaVerified) || (!csrf && !getCookieValue('csrf'))) return
      try {
        tabNonce = newTabNonce()
        const grant = await authAPI.sessionWrap({ sessionID: lifetime.id, tabNonce }, wrapController.signal)
        if (wrapController.signal.aborted || expired() || grant.user.id !== user.id || grant.session.id !== lifetime.id ||
            (grant.user.totp_enabled && grant.mfa_verified !== true)) return
        const key = await importReloadWrappingKey(grant.key)
        if (wrapController.signal.aborted || expired()) return
        wrappingKey = key
        armTabMarker(tabNonce)
        await prepareHandoff()
      } catch { /* A missing wrapping grant does not change ordinary authentication. */ }
    }
    handoffOnPageHide.current = () => {
      if (!prepared || expired() || prepared.localUntil <= Date.now()) return false
      return saveReloadUnlock(prepared)
    }
    const applyDeadline = (status: SessionDeadline, clock: VaultLifetime['clock']) => {
      if (expired() || clock.monotonic < lastApplied) return
      const next = sessionLifetime(status, clock)
      if (!next) return
      if (next.id !== lifetime.id) {
        clearSession()
        return
      }
      const age = elapsed(lifetime.clock)
      const latency = elapsed(clock)
      lastApplied = clock.monotonic
      // Neither a status check nor renewal can extend the absolute or local deadline.
      lifetime.absolute = Math.min(lifetime.absolute, age + next.absolute - latency)
      lifetime.serverIdle = age + next.serverIdle - latency
      lifetime.idle = next.idle
      check()
    }
    const verify = async () => {
      clearTimeout(statusTimer)
      check()
      if (!isCurrent() || document.visibilityState !== 'visible') return
      statusTimer = setTimeout(() => void verify(), SESSION_CHECK_INTERVAL_MS)
      if (request || (lastCheck && elapsed(lastCheck) < SESSION_CHECK_MIN_GAP_MS)) return
      const clock = readClock()
      lastCheck = clock
      const controller = new AbortController()
      request = controller
      try {
        const status = await authAPI.sessionStatus(controller.signal)
        if (!controller.signal.aborted) applyDeadline(status, clock)
      } catch (failure) {
        if (controller.signal.aborted || expired()) return
        if (failure instanceof Error && 'status' in failure && failure.status === 401) clearSession()
        // Offline, throttling or service failure cannot renew any existing deadline.
      } finally {
        if (request === controller) request = null
      }
    }
    const renewOnInput = async () => {
      if (activityRequest || (lastActivity && elapsed(lastActivity) < Math.min(SESSION_ACTIVITY_MIN_GAP_MS, lifetime.idle / 4))) return
      const clock = readClock()
      lastActivity = clock
      const controller = new AbortController()
      activityRequest = controller
      try {
        const status = await authAPI.sessionActivity(lifetime.id, csrf, controller.signal)
        if (!controller.signal.aborted) applyDeadline(status, clock)
      } catch (failure) {
        if (!controller.signal.aborted && !expired() && failure instanceof Error && 'status' in failure && failure.status === 401) clearSession()
      } finally {
        if (activityRequest === controller) activityRequest = null
      }
    }
    const onReturn = () => { void verify() }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') onReturn()
      else {
        clearTimeout(statusTimer)
        request?.abort()
        request = null
        check()
      }
    }
    const onActivity = (event: Event) => {
      if (expired()) {
        // The timer may have been throttled. Do not deliver a late click/key to the old vault.
        event.preventDefault()
        event.stopImmediatePropagation()
      } else if (event.isTrusted && document.visibilityState === 'visible') {
        // The browser shortcut is a reload, not input into the vault.
        if (event instanceof KeyboardEvent && (event.key === 'F5' || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r')) return
        lifetime.localIdle = elapsed(lifetime.clock) + lifetime.idle
        check()
        void renewOnInput()
        void prepareHandoff()
      }
    }
    const activityEvents = ['pointerdown', 'keydown', 'click', 'wheel']
    activityEvents.forEach((type) => window.addEventListener(type, onActivity, true))
    window.addEventListener('focus', onReturn)
    window.addEventListener('pageshow', onReturn)
    window.addEventListener('online', onReturn)
    document.addEventListener('visibilitychange', onVisibilityChange)
    check()
    if (document.visibilityState === 'visible' && isCurrent()) {
      statusTimer = setTimeout(onReturn, SESSION_CHECK_INTERVAL_MS)
    }
    void armHandoff()
    return () => {
      clearTimeout(timer)
      clearTimeout(statusTimer)
      request?.abort()
      activityRequest?.abort()
      wrapController.abort()
      prepared = null
      wrappingKey = null
      handoffOnPageHide.current = null
      activityEvents.forEach((type) => window.removeEventListener(type, onActivity, true))
      window.removeEventListener('focus', onReturn)
      window.removeEventListener('pageshow', onReturn)
      window.removeEventListener('online', onReturn)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [vaultKeys, lifetime, serverSessionAtRender, lockVault, clearSession, csrf, user, mfaVerified])

  const clearSessionAcrossTabs = useCallback(() => {
    notifySessionCleared()
    clearSession()
  }, [clearSession])

  const finishSelfRevocation = () => {
    if (serverSessionAtRender !== serverSessionGeneration.current) return false
    clearSessionAcrossTabs()
    return true
  }

  useEffect(() => {
    setUnauthorizedHandler(clearSessionAcrossTabs, () => serverSessionGeneration.current)
    return () => {
      clearUnauthorizedHandler()
    }
  }, [clearSessionAcrossTabs])

  useEffect(() => {
    const handlePageHide = (event: PageTransitionEvent) => {
      const preserve = !event.persisted && !submissionInFlight.current && handoffOnPageHide.current?.() === true
      clearSession(true, preserve)
    }
    window.addEventListener('pagehide', handlePageHide)
    const handleStorage = (event: StorageEvent) => {
      if (isSessionClearEvent(event)) clearSession()
    }
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('storage', handleStorage)
    }
  }, [clearSession])

  const retryStartup = () => {
    setStartup('loading')
    setStartupAttempt((attempt) => attempt + 1)
  }

  useEffect(() => {
    if (startup !== 'loading') return
    if (startupHandoff.current === undefined) startupHandoff.current = takeReloadUnlock()
    const saved = startupHandoff.current
    const controller = new AbortController()
    const isStartupCurrent = () => !controller.signal.aborted && isSessionCurrent()
    const resume = async () => {
      if (!saved) return false
      try {
        const clock = readClock()
        const grant = await authAPI.sessionWrap(saved, controller.signal)
        const resumed = sessionLifetime(grant.session, clock)
        if (!isStartupCurrent() || !resumed || grant.session.id !== saved.sessionID || grant.user.id !== saved.userID ||
            (grant.user.totp_enabled && grant.mfa_verified !== true)) return false
        resumed.localIdle = Math.min(resumed.localIdle, saved.localUntil - clock.wall)
        if (timeRemaining(resumed) <= 0) return false
        const keys = await openReloadUnlock(saved, await importReloadWrappingKey(grant.key))
        if (!keys) return false
        if (!isStartupCurrent() || timeRemaining(resumed) <= 0) {
          clearVaultKeys(keys)
          return false
        }
        startupHandoff.current = null
        serverSessionGeneration.current++
        vaultKeysRef.current = keys
        setVaultKeys(keys)
        setLifetime(resumed)
        setUser(grant.user)
        setMfaVerified(grant.mfa_verified === true)
        setUsername(grant.user.username)
        setCurrentMode('login')
        setCsrf(getCookieValue('csrf'))
        return true
      } catch {
        return false
      }
    }
    const check = async () => {
      try {
        if (saved && await resume()) {
          if (isStartupCurrent()) setStartup('ready')
          return
        }
        if (!isStartupCurrent()) return
        startupHandoff.current = null
        const session = await authAPI.me({ notifyUnauthorized: false, passive: true }).catch((failure: unknown) => {
          if (failure instanceof Error && 'status' in failure && failure.status === 401) return null
          throw failure
        })
        if (!isStartupCurrent()) return
        if (session) {
          setUser(session.user)
          setMfaVerified(session.mfa_verified === true)
          setUsername(session.user.username)
          setCurrentMode('login')
          setCsrf(getCookieValue('csrf'))
        } else {
          clearPendingVaultCreate()
          const data = await authAPI.setupStatus()
          if (!isStartupCurrent()) return
          setSetupRequired(data.setup_required)
          setCurrentMode(data.setup_required ? 'setup' : initialMode())
        }
        setStartup('ready')
      } catch {
        if (isStartupCurrent()) setStartup('error')
      }
    }
    // Let Strict Mode dispose its rehearsal before sending the one-time handoff lookup.
    void Promise.resolve().then(() => { if (isStartupCurrent()) void check() })
    return () => controller.abort()
  }, [startupAttempt, isSessionCurrent, startup])

  const setMode = useCallback((next: AuthMode) => {
    if (submissionInFlight.current || setupRequired || next === mode) return
    setCurrentMode(next)
    setMaster('')
    setInvite('')
    setError('')
  }, [mode, setupRequired])

  const finishRegistration = () => {
    setSetupRequired(false)
    setCurrentMode('login')
    setMaster('')
    setInvite('')
  }

  const submitLogin = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submissionInFlight.current || startup !== 'ready') return
    setError('')

    const policyError = mode === 'login' ? undefined : newMasterPasswordError(master)
    if (policyError) {
      setError(policyError)
      return
    }

    const finishSubmission = beginSubmission()
    let localOpaqueID: string | undefined
    let setupRequestSent = false
    try {
      if (!opaque) {
        throw new Error('Криптографический модуль ещё загружается')
      }

      if (mode !== 'login') {
        const setup = mode === 'setup'
        const started = opaque.registrationStart(master)
        if (!started.ok) throw new Error(started.error)
        localOpaqueID = started.value!.id

        setupRequestSent = setup
        const start = await authAPI.registerStart({
          token: invite,
          username,
          message: started.value!.message,
          setup,
        })
        setupRequestSent = false
        if (!isSessionCurrent()) return

        const finished = opaque.registrationFinish(
          localOpaqueID,
          start.message,
          username.toLowerCase().trim()
        )
        if (!finished.ok) throw new Error(finished.error)

        const vaultKeyBytes = crypto.getRandomValues(new Uint8Array(32))
        const envelope = await createVaultEnvelope(b64ToBytes(finished.value!.exportKey), vaultKeyBytes)
        if (!isSessionCurrent()) return

        setupRequestSent = setup
        const clock = readClock()
        const response = await authAPI.registerFinish({
          token: invite,
          transaction: start.transaction,
          record: finished.value!.record,
          envelope,
          setup,
        })
        if (!isSessionCurrent()) return

        serverSessionGeneration.current++
        const keys = await openVaultEnvelope(b64ToBytes(finished.value!.exportKey), envelope)
        if (!isSessionCurrent()) {
          clearVaultKeys(keys)
          return
        }
        finishRegistration()
        openLocalVault(keys, response.session, clock)
        setUser(response.user)
        setCsrf(response.csrf_token)
        setMfaVerified(response.mfa_verified === true)
        return
      }

      const started = opaque.loginStart(master)
      if (!started.ok) {
        throw new Error(started.error)
      }
      localOpaqueID = started.value!.id

      const start = await authAPI.loginStart({
        username,
        message: started.value!.message,
      })
      if (!isSessionCurrent()) return

      const finished = opaque.loginFinish(localOpaqueID, start.message, username.toLowerCase().trim())
      if (!finished.ok) {
        throw new Error(finished.error)
      }

      const clock = readClock()
      const response = await authAPI.loginFinish({
        transaction: start.transaction,
        message: finished.value!.message,
      })
      if (!isSessionCurrent()) return

      if (response.requires_totp) {
        if (!response.challenge) throw new Error('Не удалось начать проверку 2FA. Повторите вход.')
        setPendingExportKey(finished.value!.exportKey)
        setChallenge(response.challenge)
        setChallengeCsrf(response.csrf_token)
        setMaster('')
        return
      }
      serverSessionGeneration.current++
      if (!response.envelope) throw new Error('Не удалось открыть хранилище: сервер не вернул данные для разблокировки.')
      const localExportKey = finished.value!.exportKey
      const keys = await openVaultEnvelope(b64ToBytes(localExportKey), response.envelope)
      if (!isSessionCurrent()) {
        clearVaultKeys(keys)
        return
      }
      openLocalVault(keys, response.session, clock)

      setUser(response.user)
      setCsrf(response.csrf_token)
      setMfaVerified(response.mfa_verified === true)
      setMaster('')
    } catch (e) {
      if (!isSessionCurrent()) return
      if (mode !== 'login' && e instanceof Error && 'code' in e && e.code === 'account_created_sign_in') {
        finishRegistration()
        setError('Аккаунт создан. Войдите, чтобы продолжить.')
        return
      }
      const registrationDenied = e instanceof Error && /^cannot (start|complete) registration$/.test(e.message)
      let message = humanizeError(e)
      if (setupRequestSent) {
        // A concurrent setup or a lost response can leave the setup form stale.
        setMaster('')
        setInvite('')
        try {
          const status = await authAPI.setupStatus()
          if (!isSessionCurrent()) return
          if (!status.setup_required) {
            finishRegistration()
            setError('Первичная настройка уже завершена. Войдите в существующий аккаунт.')
            return
          }
        } catch {
          if (isSessionCurrent()) setStartup('error')
          return
        }
        if (registrationDenied) {
          message = 'Не удалось создать администратора. Проверьте имя и актуальный токен настройки в журнале сервера. Если токен истёк, обратитесь к оператору сервера.'
        }
      } else if (mode === 'register' && registrationDenied) {
        message = 'Не удалось создать аккаунт. Проверьте имя и приглашение; если код истёк или уже использован, запросите новый у администратора.'
      }
      setError(message)
    } finally {
      if (localOpaqueID !== undefined) {
        try {
          opaque?.clear(localOpaqueID)
        } catch {
          // A cleanup failure must not mask the authentication outcome.
        }
      }
      finishSubmission()
    }
  }

  const discardChallenge = useCallback(() => {
    setChallenge('')
    setChallengeCsrf('')
    setPendingExportKey('')
    setTotp('')
  }, [])

  const submitTotp = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submissionInFlight.current || !challenge || !/^(?:[0-9]{6}|[A-Za-z0-9_-]{43})$/.test(totp)) return

    const finishSubmission = beginSubmission()
    setError('')

    try {
      const clock = readClock()
      const response = await authAPI.totpVerify({ challenge, code: totp }, challengeCsrf)
      if (!isSessionCurrent()) return

      serverSessionGeneration.current++
      if (!response.envelope || !pendingExportKey) throw new Error('Не удалось открыть хранилище: отсутствуют данные для разблокировки.')
      const keys = await openVaultEnvelope(b64ToBytes(pendingExportKey), response.envelope)
      if (!isSessionCurrent()) {
        clearVaultKeys(keys)
        return
      }
      openLocalVault(keys, response.session, clock)

      setUser(response.user)
      setCsrf(response.csrf_token)
      setMfaVerified(response.mfa_verified === true)
      setPendingExportKey('')
      setChallenge('')
      setChallengeCsrf('')
      setTotp('')
      setMaster('')
    } catch (e) {
      if (!isSessionCurrent()) return
      discardChallenge()
      setError(`${humanizeError(e)} Чтобы повторить проверку, снова введите мастер-пароль.`)
    } finally {
      finishSubmission()
    }
  }

  const logout = async (): Promise<LogoutResult> => {
    if (submissionInFlight.current) return 'ignored'
    const finishSubmission = beginSubmission()
    setError('')
    try {
      await authAPI.logout(csrf)
      if (!finishSelfRevocation()) return 'ignored'
      return 'signed-out'
    } catch (failure) {
      if (serverSessionAtRender !== serverSessionGeneration.current) return 'ignored'
      if (failure instanceof Error && 'status' in failure && (failure.status === 401 || failure.status === 403)) {
        // A 401 already triggers the unauthorized handler; a 403 can come from
        // the CSRF middleware before an expired session reaches the logout handler.
        if (failure.status === 403) clearSessionAcrossTabs()
        setError('Локальный доступ закрыт. Сервер не подтвердил завершение сеанса.')
        return 'local-only'
      }
      setError(`Не удалось завершить сеанс. ${humanizeError(failure)}`)
      return 'failed'
    } finally {
      finishSubmission()
    }
  }

  const markTotpEnabled = (response: TotpConfirmation) => {
    if (!user || !isSessionCurrent()) return
    serverSessionGeneration.current++
    setUser({ ...user, totp_enabled: true })
    setCsrf(response.csrf_token)
    setMfaVerified(response.mfa_verified)
    if (vaultKeysRef.current) {
      const replacement = sessionLifetime(response.session, response.requestStartedAt ?? readClock())
      if (!replacement || !lifetime || timeRemaining(replacement) <= 0 || timeRemaining(lifetime) <= 0) {
        lockVault()
        return
      }
      const localRemaining = lifetime.localIdle - elapsed(lifetime.clock)
      replacement.localIdle = Math.min(replacement.localIdle, elapsed(replacement.clock) + localRemaining)
      setLifetime(replacement)
    }
  }

  const cancelChallenge = useCallback(() => {
    if (submissionInFlight.current) return
    discardChallenge()
    setError('')
  }, [discardChallenge])

  return {
    user,
    csrf,
    mfaVerified,
    mode,
    setMode,
    setupRequired,
    startup,
    retryStartup,
    loading,
    error,
    setError,
    username,
    setUsername,
    master,
    setMaster,
    invite,
    setInvite,
    totp,
    setTotp,
    challenge,
    vaultKey,
    passwordKey: vaultKeys?.passwordKey ?? null,
    vaultLocked: Boolean(user && !vaultKey),
    opaqueReady,
    opaqueError,
    retryOpaque,
    submitLogin,
    submitTotp,
    logout,
    finishSelfRevocation,
    sessionGeneration: generationAtRender,
    isSessionCurrent,
    markTotpEnabled,
    cancelChallenge,
  }
}

function clearVaultKeys({ vaultKey, passwordKey }: VaultKeys) {
  clearSensitiveData(vaultKey)
  if (passwordKey !== vaultKey) clearSensitiveData(passwordKey)
}
