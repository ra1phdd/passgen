import { useEffect, useState, useRef, useCallback } from 'react'
import { authAPI, setUnauthorizedHandler, clearUnauthorizedHandler, getCookieValue } from '../../../core/api'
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

function initialMode(): AuthMode {
  const route = window.history.state?.passgenRoute
  return route?.type === 'auth' && route.mode === 'register' ? 'register' : 'login'
}

export function useAuthFlow() {
  const { ready: opaqueReady, opaque, error: opaqueError, retry: retryOpaque } = useOpaque()
  const submissionInFlight = useRef(false)
  const sessionGeneration = useRef(0)
  // Async work must still belong to this session when its result is applied.
  const generationAtRender = sessionGeneration.current
  const isSessionCurrent = () => generationAtRender === sessionGeneration.current

  const [user, setUser] = useState<User | null>(null)
  const [csrf, setCsrf] = useState('')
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

  const [exportKey, setExportKey] = useState('')
  const [pendingExportKey, setPendingExportKey] = useState('')
  const [pendingEnvelope, setPendingEnvelope] = useState('')
  const [vaultKey, setVaultKey] = useState<Uint8Array | null>(null)
  const [passwordKey, setPasswordKey] = useState<Uint8Array | null>(null)
  const [vaultLocked, setVaultLocked] = useState(false)

  // Use refs to store current values without triggering re-renders
  const vaultKeyRef = useRef(vaultKey)
  const passwordKeyRef = useRef(passwordKey)
  const exportKeyRef = useRef(exportKey)
  const pendingExportKeyRef = useRef(pendingExportKey)

  // Update refs when values change
  useEffect(() => {
    vaultKeyRef.current = vaultKey
  }, [vaultKey])
  useEffect(() => {
    passwordKeyRef.current = passwordKey
  }, [passwordKey])
  useEffect(() => {
    exportKeyRef.current = exportKey
  }, [exportKey])
  useEffect(() => {
    pendingExportKeyRef.current = pendingExportKey
  }, [pendingExportKey])

  const clearOpaqueState = () => {
    if (opaque) {
      try {
        opaque.clear()
      } catch (e) {
        // Ignore errors from clearing
      }
    }
  }

  // Create clearSession with no dependencies - it reads from refs
  const clearSession = useCallback(() => {
    sessionGeneration.current++
    void clearPersistedUnlock()
    const currentVaultKey = vaultKeyRef.current
    const currentPasswordKey = passwordKeyRef.current
    const currentExportKey = exportKeyRef.current
    const currentPendingExportKey = pendingExportKeyRef.current

    if (currentVaultKey) clearSensitiveData(currentVaultKey)
    if (currentPasswordKey && currentPasswordKey !== currentVaultKey) clearSensitiveData(currentPasswordKey)
    for (const encoded of [currentExportKey, currentPendingExportKey]) {
      if (encoded) clearSensitiveData(b64ToBytes(encoded))
    }
    clearSensitiveSessionState()
    setUser(null)
    setVaultLocked(false)
    setCurrentMode('login')
    setCsrf('')
    setExportKey('')
    setPendingEnvelope('')
    setPendingExportKey('')
    setVaultKey(null)
    setPasswordKey(null)
    setMaster('')
    setUsername('')
    setInvite('')
    setError('')
    setTotp('')
    setChallenge('')
    setChallengeCsrf('')
  }, [])

  const clearSessionAcrossTabs = useCallback(() => {
    notifySessionCleared()
    clearSession()
  }, [clearSession])

  useEffect(() => {
    setUnauthorizedHandler(clearSessionAcrossTabs)
    return () => {
      clearUnauthorizedHandler()
    }
  }, [clearSessionAcrossTabs])

  useEffect(() => {
    const cleanup = () => clearSession()
    window.addEventListener('pagehide', cleanup)
    const handleStorage = (event: StorageEvent) => {
      if (isSessionClearEvent(event)) cleanup()
    }
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('pagehide', cleanup)
      window.removeEventListener('storage', handleStorage)
    }
  }, [clearSession])

  const retryStartup = () => {
    setStartup('loading')
    setStartupAttempt((attempt) => attempt + 1)
  }

  useEffect(() => {
    let active = true
    const check = async () => {
      try {
        const session = await authAPI.me({ notifyUnauthorized: false }).catch((failure: unknown) => {
          if (failure instanceof Error && 'status' in failure && failure.status === 401) return null
          throw failure
        })
        if (!active) return
        if (session) {
          setUser(session.user)
          setUsername(session.user.username)
          setCurrentMode('login')
          setCsrf(getCookieValue('csrf'))
          setVaultLocked(true)
        } else {
          const data = await authAPI.setupStatus()
          if (!active) return
          setSetupRequired(data.setup_required)
          setCurrentMode(data.setup_required ? 'setup' : initialMode())
        }
        setStartup('ready')
      } catch {
        if (active) setStartup('error')
      }
    }
    void check()
    return () => { active = false }
  }, [startupAttempt])

  const setMode = useCallback((next: AuthMode) => {
    if (submissionInFlight.current || setupRequired || next === mode) return
    setCurrentMode(next)
    setMaster('')
    setInvite('')
    setError('')
  }, [mode, setupRequired])

  const submitLogin = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submissionInFlight.current || startup !== 'ready') return
    setError('')

    const policyError = mode === 'login' ? undefined : newMasterPasswordError(master)
    if (policyError) {
      setError(policyError)
      return
    }

    submissionInFlight.current = true
    setLoading(true)
    try {
      if (!opaque) {
        throw new Error('Криптографический модуль ещё загружается')
      }

      if (mode !== 'login') {
        const setup = mode === 'setup'
        const started = opaque.registrationStart(master)
        if (!started.ok) throw new Error(started.error)

        const start = await authAPI.registerStart({
          token: invite,
          username,
          message: started.value!.message,
          setup,
        })
        if (!isSessionCurrent()) return

        const finished = opaque.registrationFinish(
          started.value!.id,
          start.message,
          username.toLowerCase().trim()
        )
        if (!finished.ok) throw new Error(finished.error)

        const vaultKeyBytes = crypto.getRandomValues(new Uint8Array(32))
        const envelope = await createVaultEnvelope(b64ToBytes(finished.value!.exportKey), vaultKeyBytes)
        if (!isSessionCurrent()) return

        const response = await authAPI.registerFinish({
          token: invite,
          transaction: start.transaction,
          record: finished.value!.record,
          envelope,
          setup,
        })
        if (!isSessionCurrent()) return

        const keys = await openVaultEnvelope(b64ToBytes(finished.value!.exportKey), envelope)
        if (!isSessionCurrent()) {
          clearVaultKeys(keys)
          return
        }
        if (setup) setSetupRequired(false)
        setExportKey(finished.value!.exportKey)
        setVaultKey(keys.vaultKey)
        setPasswordKey(keys.passwordKey)
        setUser(response.user)
        setCsrf(response.csrf_token)
        setVaultLocked(false)

        setMaster('')
        return
      }

      const started = opaque.loginStart(master)
      if (!started.ok) {
        throw new Error(started.error)
      }

      const start = await authAPI.loginStart({
        username,
        message: started.value!.message,
      })
      if (!isSessionCurrent()) return

      const finished = opaque.loginFinish(started.value!.id, start.message, username.toLowerCase().trim())
      if (!finished.ok) {
        throw new Error(finished.error)
      }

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
      if (!response.envelope) throw new Error('Не удалось открыть хранилище: сервер не вернул данные для разблокировки.')
      const localExportKey = finished.value!.exportKey
      const keys = await openVaultEnvelope(b64ToBytes(localExportKey), response.envelope)
      if (!isSessionCurrent()) {
        clearVaultKeys(keys)
        return
      }
      setExportKey(localExportKey)
      setVaultKey(keys.vaultKey)
      setPasswordKey(keys.passwordKey)

      setUser(response.user)
      setCsrf(response.csrf_token)
      setVaultLocked(false)
      setMaster('')
    } catch (e) {
      if (!isSessionCurrent()) return
      const registrationDenied = mode !== 'login' && e instanceof Error && /^cannot (start|complete) registration$/.test(e.message)
      setError(registrationDenied
        ? mode === 'setup'
          ? 'Не удалось создать администратора. Проверьте имя и актуальный токен настройки в журнале сервера.'
          : 'Не удалось создать аккаунт. Проверьте имя и приглашение; если код истёк или уже использован, запросите новый у администратора.'
        : humanizeError(e))
    } finally {
      clearOpaqueState()
      submissionInFlight.current = false
      setLoading(false)
    }
  }

  const discardChallenge = useCallback(() => {
    // Login replaces the CSRF cookie with a challenge value. If we return to an
    // already locked session, restore its CSRF so Logout still works.
    if (user && csrf && challengeCsrf && getCookieValue('csrf') === challengeCsrf) {
      const secure = window.location.protocol === 'https:' ? '; Secure' : ''
      document.cookie = `csrf=${encodeURIComponent(csrf)}; Path=/; SameSite=Strict${secure}`
    }
    setChallenge('')
    setChallengeCsrf('')
    setPendingExportKey('')
    setTotp('')
  }, [challengeCsrf, csrf, user])

  const submitTotp = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submissionInFlight.current || !challenge || !/^(?:[0-9]{6}|[A-Za-z0-9_-]{43})$/.test(totp)) return

    submissionInFlight.current = true
    setError('')
    setLoading(true)

    try {
      const response = await authAPI.totpVerify({ challenge, code: totp }, challengeCsrf)
      if (!isSessionCurrent()) return

      if (!response.envelope || !pendingExportKey) throw new Error('Не удалось открыть хранилище: отсутствуют данные для разблокировки.')
      const keys = await openVaultEnvelope(b64ToBytes(pendingExportKey), response.envelope)
      if (!isSessionCurrent()) {
        clearVaultKeys(keys)
        return
      }
      setExportKey(pendingExportKey)
      setVaultKey(keys.vaultKey)
      setPasswordKey(keys.passwordKey)

      setUser(response.user)
      setCsrf(response.csrf_token)
      setPendingExportKey('')
      setChallenge('')
      setChallengeCsrf('')
      setTotp('')
      setMaster('')
      setVaultLocked(false)
    } catch (e) {
      if (!isSessionCurrent()) return
      discardChallenge()
      setError(`${humanizeError(e)} Чтобы повторить проверку, снова введите мастер-пароль.`)
    } finally {
      clearOpaqueState()
      submissionInFlight.current = false
      setLoading(false)
    }
  }

  const logout = async (): Promise<LogoutResult> => {
    if (submissionInFlight.current) return 'ignored'
    submissionInFlight.current = true
    setLoading(true)
    setError('')
    try {
      await authAPI.logout(csrf)
      clearSessionAcrossTabs()
      return 'signed-out'
    } catch (failure) {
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
      submissionInFlight.current = false
      setLoading(false)
    }
  }

  const markTotpEnabled = useCallback(() => {
    setUser((current) => current ? { ...current, totp_enabled: true } : current)
  }, [])

  const cancelChallenge = useCallback(() => {
    if (submissionInFlight.current) return
    discardChallenge()
    setError('')
  }, [discardChallenge])

  return {
    user,
    csrf,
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
    passwordKey,
    vaultLocked,
    opaqueReady,
    opaqueError,
    retryOpaque,
    submitLogin,
    submitTotp,
    logout,
    isSessionCurrent,
    markTotpEnabled,
    cancelChallenge,
  }
}

function clearVaultKeys({ vaultKey, passwordKey }: Awaited<ReturnType<typeof openVaultEnvelope>>) {
  clearSensitiveData(vaultKey)
  if (passwordKey !== vaultKey) clearSensitiveData(passwordKey)
}
