import { useEffect, useState, useRef, useCallback } from 'react'
import { authAPI, setUnauthorizedHandler, clearUnauthorizedHandler, getCookieValue } from '../../../core/api'
import { openVaultEnvelope, createVaultEnvelope, clearSensitiveData } from '../../../core/crypto'
import { savePersistedUnlock, loadPersistedUnlock, clearPersistedUnlock, clearSensitiveSessionState } from '../../../core/storage/session-state'
import { useOpaque } from './useOpaque'
import { masterPasswordScore } from './passwordStrength'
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

export function useAuthFlow() {
  const { ready: opaqueReady, opaque } = useOpaque()
  const initialized = useRef(false)

  const [user, setUser] = useState<User | null>(null)
  const [csrf, setCsrf] = useState('')
  const [mode, setMode] = useState<'login' | 'register' | 'setup'>('login')
  const [setupRequired, setSetupRequired] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [username, setUsername] = useState('')
  const [master, setMaster] = useState('')
  const [invite, setInvite] = useState('')
  const [totp, setTotp] = useState('')
  const [challenge, setChallenge] = useState('')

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
    setMode('login')
    setCsrf('')
    setExportKey('')
    setPendingEnvelope('')
    setPendingExportKey('')
    setVaultKey(null)
    setPasswordKey(null)
    setMaster('')
    setTotp('')
    setChallenge('')
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(clearSession)
    return () => {
      clearUnauthorizedHandler()
    }
  }, [clearSession])

  useEffect(() => {
    const cleanup = () => clearSession()
    window.addEventListener('pagehide', cleanup)
    return () => {
      window.removeEventListener('pagehide', cleanup)
    }
  }, [clearSession])

  // Check for existing session on mount (only once)
  useEffect(() => {
    if (initialized.current) {
      return
    }
    initialized.current = true

    authAPI
      .me()
      .then((data) => {
        const restoredUser = data.user
        setUser(restoredUser)
        setUsername(restoredUser.username)
        const csrfFromCookie = getCookieValue('csrf')
        setCsrf(csrfFromCookie)
        setVaultLocked(true)
      })
      .catch(() => {
        authAPI
          .setupStatus()
          .then((data) => {
            setSetupRequired(data.setup_required)
            if (data.setup_required) {
              setMode('setup')
            }
          })
          .catch((err) => {
            // Setup check failed, ignore
          })
      })
  }, [])

  const submitLogin = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')

    if (
      mode !== 'login' &&
      (master.length < 6 ||
        !/[A-Z]/.test(master) ||
        !/[^A-Za-z0-9]/.test(master) ||
        masterPasswordScore(master) === 0)
    ) {
      setError('Мастер-пароль: минимум 6 символов, заглавная буква и спецсимвол')
      return
    }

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

        const finished = opaque.registrationFinish(
          started.value!.id,
          start.message,
          username.toLowerCase().trim()
        )
        if (!finished.ok) throw new Error(finished.error)

        const vaultKeyBytes = crypto.getRandomValues(new Uint8Array(32))
        const envelope = await createVaultEnvelope(b64ToBytes(finished.value!.exportKey), vaultKeyBytes)

        const response = await authAPI.registerFinish({
          token: invite,
          transaction: start.transaction,
          record: finished.value!.record,
          envelope,
          setup,
        })

        if (setup) {
          setSetupRequired(false)
          setPendingExportKey(finished.value!.exportKey)
          setPendingEnvelope(envelope)
          setUser(response.user)
          setCsrf(response.csrf_token)
        } else {
          const keys = await openVaultEnvelope(b64ToBytes(finished.value!.exportKey), envelope)
          setExportKey(finished.value!.exportKey)
          setVaultKey(keys.vaultKey)
          setPasswordKey(keys.passwordKey)
          setUser(response.user)
          setCsrf(response.csrf_token)
          setVaultLocked(false)
        }

        setMaster('')
        clearOpaqueState()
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

      const finished = opaque.loginFinish(started.value!.id, start.message, username.toLowerCase().trim())
      if (!finished.ok) {
        throw new Error(finished.error)
      }

      const response = await authAPI.loginFinish({
        transaction: start.transaction,
        message: finished.value!.message,
      })

      if (response.requires_totp) {
        setPendingExportKey(finished.value!.exportKey)
        setChallenge(response.challenge!)
        setCsrf(response.csrf_token)
        setMaster('')
        clearOpaqueState()
        return
      }
      if (response.exportKey && response.envelope) {
        const keys = await openVaultEnvelope(b64ToBytes(response.exportKey), response.envelope)
        setExportKey(response.exportKey)
        setVaultKey(keys.vaultKey)
        setPasswordKey(keys.passwordKey)
      }

      setUser(response.user)
      setCsrf(response.csrf_token)
      setVaultLocked(false)
      setMaster('')
      clearOpaqueState()
    } catch (e) {
      setError(humanizeError(e))
      clearOpaqueState()
    } finally {
      setLoading(false)
    }
  }

  const submitTotp = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setLoading(true)

    try {
      const response = await authAPI.totpVerify({ challenge, code: totp }, csrf)

      if (response.envelope && pendingExportKey) {
        const keys = await openVaultEnvelope(b64ToBytes(pendingExportKey), response.envelope)
        setExportKey(pendingExportKey)
        setVaultKey(keys.vaultKey)
        setPasswordKey(keys.passwordKey)
      }

      setUser(response.user)
      setCsrf(response.csrf_token)
      setPendingExportKey('')
      setChallenge('')
      setTotp('')
      setMaster('')
      setVaultLocked(false)
      clearOpaqueState()
    } catch (e) {
      setError(humanizeError(e))
      clearOpaqueState()
    } finally {
      setLoading(false)
    }
  }

  const logout = async () => {
    await authAPI.logout(csrf).catch(() => undefined)
    clearSession()
  }

  return {
    user,
    csrf,
    mode,
    setMode,
    setupRequired,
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
    submitLogin,
    submitTotp,
    logout,
  }
}
