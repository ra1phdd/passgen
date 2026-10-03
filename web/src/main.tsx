import React, { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Check, Clipboard, Copy, KeyRound, LockKeyhole, LogOut, Plus, Search, Settings2, ShieldCheck, Trash2, X } from 'lucide-react'
import './styles.css'
import { clearPersistedUnlock, clearSensitiveSessionState, filterAndSortItems, loadPersistedUnlock, savePersistedUnlock, touchPersistedUnlock } from './session-state'
import { generatePassword, normalizeAccount, normalizeDomain, defaultRules as getDefaultRules, validateRules, type PasswordRules } from './generator'
import { humanizeError } from './utils/errors'
import {
  encryptVaultItem,
  decryptVaultItem,
  openVaultEnvelope,
  createVaultEnvelope,
  clearSensitiveData,
  type VaultItemPayload
} from './crypto'

type User = { id: string; username: string; role: string; status: string; totp_enabled: boolean }
type Rules = PasswordRules
type Item = { id: string; nonce: string; ciphertext: string; version: number; domain: string; account: string; rules: Rules }
type Invitation = { id: string; created_by: string; created_at: string; expires_at: string }
type Session = { id: string; user_id: string; created_at: string; last_seen_at: string; expires_at: string }

const defaultRules: Rules = getDefaultRules()

// Base64 encoding helpers (lightweight wrappers for compatibility)
const bytesToB64 = (value: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const b64ToBytes = (value: string) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((value.length + 3) % 4)), c => c.charCodeAt(0))

// Get base path from meta tag injected during build
const getBasePath = () => {
  const meta = document.querySelector('meta[name="base-path"]')
  return meta?.getAttribute('content') || ''
}

const BASE_PATH = getBasePath()

function masterPasswordScore(value: string) {
  let score = 0
  if (value.length >= 6) score++
  if (/[A-Z]/.test(value)) score++
  if (/[^A-Za-z0-9]/.test(value)) score++
  if (value.length >= 12) score++
  if (/^(?:qwerty|password|1234|123456|admin|letmein)$/i.test(value) || /^(.)\1+$/.test(value)) return 0
  return score
}

type ApiError = Error & { status?: number }

let unauthorizedHandler: (() => void) | null = null

function getCookieValue(name: string) {
  return document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1] || ''
}

function persistedBytes(value: string) {
  return b64ToBytes(value)
}

async function api(path: string, init: RequestInit = {}) {
  const fullPath = BASE_PATH + path
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json')
  const existingCsrf = headers.get('X-Csrf-Token')
  if (!existingCsrf || !existingCsrf.trim()) {
    const csrfToken = getCookieValue('csrf')
    if (csrfToken) headers.set('X-Csrf-Token', csrfToken)
  }
  const response = await fetch(fullPath, { ...init, credentials: 'include', headers })
  const data = response.status === 204 ? null : await response.json()
  if (!response.ok) {
    if (response.status === 401) unauthorizedHandler?.()
    const error = new Error(data?.error || 'Не удалось выполнить запрос') as ApiError
    error.status = response.status
    throw error
  }
  return data
}

function useOpaque() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const go = new (window as any).Go()
    WebAssembly.instantiateStreaming(fetch(BASE_PATH + '/opaque.wasm'), go.importObject)
      .then(result => {
        go.run(result.instance)
        setReady(true)
      })
      .catch(() => setReady(false))
  }, [])
  return ready ? (window as any).passgenOpaque : null
}

function App() {
  const opaque = useOpaque(); const [user, setUser] = useState<User | null>(null); const [csrf, setCsrf] = useState(''); const [mode, setMode] = useState<'login' | 'register' | 'setup'>('login'); const [setupRequired, setSetupRequired] = useState(false); const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [pendingExportKey, setPendingExportKey] = useState('')
  const [username, setUsername] = useState(''); const [master, setMaster] = useState(''); const [invite, setInvite] = useState(''); const [totp, setTotp] = useState(''); const [challenge, setChallenge] = useState(''); const [exportKey, setExportKey] = useState(''); const [pendingEnvelope, setPendingEnvelope] = useState(''); const [vaultKey, setVaultKey] = useState<Uint8Array | null>(null); const [passwordKey, setPasswordKey] = useState<Uint8Array | null>(null); const [vaultLocked, setVaultLocked] = useState(false)
  const [items, setItems] = useState<Item[]>([]); const [selected, setSelected] = useState<Item | null>(null); const [secret, setSecret] = useState(''); const [secretVisible, setSecretVisible] = useState(false); const [copied, setCopied] = useState(false); const [pendingDelete, setPendingDelete] = useState<Item | null>(null); const [query, setQuery] = useState(''); const [showAdvanced, setShowAdvanced] = useState(false); const [rules, setRules] = useState(defaultRules)
  const [totpSetup, setTotpSetup] = useState<{ qr_data: string; uri: string; secret: string; backup_codes: string[] } | null>(null); const [totpCode, setTotpCode] = useState(''); const [adminOpen, setAdminOpen] = useState(false); const [adminUsers, setAdminUsers] = useState<User[]>([]); const [inviteToken, setInviteToken] = useState(''); const [adminInvitations, setAdminInvitations] = useState<Invitation[]>([]); const [adminSessions, setAdminSessions] = useState<Session[]>([]); const [adminTab, setAdminTab] = useState<'users' | 'invitations' | 'sessions'>('users')
  const [createOpen, setCreateOpen] = useState(false); const [newDomain, setNewDomain] = useState(''); const [newAccount, setNewAccount] = useState(''); const [createAdvanced, setCreateAdvanced] = useState(false); const [createRules, setCreateRules] = useState(defaultRules)

  // Helper to clear OPAQUE state on errors
  const clearOpaqueState = () => {
    if (opaque) {
      try {
        opaque.clear()
      } catch (e) {
        // Ignore errors from clearing
      }
    }
  }

  const clearSession = () => {
    void clearPersistedUnlock()
    if (vaultKey) clearSensitiveData(vaultKey)
    if (passwordKey && passwordKey !== vaultKey) clearSensitiveData(passwordKey)
    for (const encoded of [exportKey, pendingExportKey]) {
      if (encoded) clearSensitiveData(b64ToBytes(encoded))
    }
    const cleared = clearSensitiveSessionState()
    setUser(null)
    setVaultLocked(false)
    setMode('login')
    setCsrf('')
    setExportKey(cleared.exportKey)
    setPendingEnvelope('')
    setPendingExportKey(cleared.pendingExportKey)
    setVaultKey(cleared.vaultKey)
    setPasswordKey(cleared.passwordKey)
    setItems(cleared.items as Item[])
    setSelected(cleared.selected as Item | null)
    setSecret(cleared.secret)
    setSecretVisible(false)
    setQuery(cleared.query)
    setRules(cleared.rules)
    setNewDomain(cleared.newDomain)
    setNewAccount(cleared.newAccount)
    setCreateRules(cleared.createRules)
    setCreateOpen(false)
    setCreateAdvanced(false)
    setShowAdvanced(false)
    setMaster('')
    setTotp('')
    setChallenge('')
    setTotpSetup(null)
    setTotpCode('')
    setAdminOpen(false)
    setAdminUsers([])
    setAdminInvitations([])
    setAdminSessions([])
  }

  useEffect(() => {
    unauthorizedHandler = clearSession
    return () => {
      unauthorizedHandler = null
    }
  }, [vaultKey, passwordKey, exportKey, pendingExportKey])

  useEffect(() => {
    const cleanup = () => clearSession()
    window.addEventListener('pagehide', cleanup)
    return () => window.removeEventListener('pagehide', cleanup)
  }, [vaultKey, passwordKey, exportKey, pendingExportKey])

  useEffect(() => {
    // Check for existing session
    api('/api/me')
      .then(data => {
        const restoredUser = data.user
        setUser(restoredUser)
        setUsername(restoredUser.username)
        const csrfFromCookie = getCookieValue('csrf')
        setCsrf(csrfFromCookie)
        setVaultLocked(true)
        // If admin without TOTP, force TOTP setup
        if (restoredUser.role === 'admin' && !restoredUser.totp_enabled) {
          startTOTP(csrfFromCookie).catch(() => undefined)
        } else {
          restorePersistedUnlock(restoredUser).catch(() => undefined)
        }
      })
      .catch(() => {
        // No active session, check setup status
        api('/api/setup/status')
          .then(data => {
            setSetupRequired(data.setup_required)
            if (data.setup_required) setMode('setup')
          })
          .catch(() => undefined)
      })
    navigator.serviceWorker?.register(BASE_PATH + '/sw.js').catch(() => undefined)
  }, [])

  async function restorePersistedUnlock(restoredUser: User) {
    const persisted = await loadPersistedUnlock(restoredUser.id)
    if (!persisted) return
    const restoredVaultKey = persistedBytes(persisted.vaultKey)
    const restoredPasswordKey = persistedBytes(persisted.passwordKey)
    setExportKey(persisted.exportKey)
    setVaultKey(restoredVaultKey)
    setPasswordKey(restoredPasswordKey)
    await loadVault(restoredVaultKey, restoredUser.id)
    setVaultLocked(false)
  }

  useEffect(() => {
    if (!user || vaultLocked) return
    let active = true
    const refreshActivity = () => {
      void touchPersistedUnlock(user.id)
    }
    const checkExpiry = async () => {
      const persisted = await loadPersistedUnlock(user.id)
      if (!persisted && active) {
        if (vaultKey) clearSensitiveData(vaultKey)
        if (passwordKey && passwordKey !== vaultKey) clearSensitiveData(passwordKey)
        const cleared = clearSensitiveSessionState()
        setVaultLocked(true)
        setExportKey('')
        setVaultKey(null)
        setPasswordKey(null)
        setItems(cleared.items as Item[])
        setSelected(null)
        setSecret('')
      }
    }
    window.addEventListener('pointerdown', refreshActivity)
    window.addEventListener('keydown', refreshActivity)
    window.addEventListener('touchstart', refreshActivity)
    const timer = window.setInterval(checkExpiry, 30_000)
    return () => {
      active = false
      window.removeEventListener('pointerdown', refreshActivity)
      window.removeEventListener('keydown', refreshActivity)
      window.removeEventListener('touchstart', refreshActivity)
      window.clearInterval(timer)
    }
  }, [user, vaultLocked, vaultKey, passwordKey])
  const filtered = useMemo(() => filterAndSortItems(items, query), [items, query])

  const loadVault = async (vaultKey: Uint8Array, userId: string) => {
    const data = await api('/api/vault/items')
    const opened = await Promise.all(
      data.items.map(async (item: any) => ({
        ...item,
        ...(await decryptVaultItem(vaultKey, userId, item.id, item.nonce, item.ciphertext))
      }))
    )
    setItems(opened)
  }
  const finishSession = async (value: { user: User; csrf_token: string; exportKey?: string; envelope?: string }) => {
    setUser(value.user)
    setCsrf(value.csrf_token)

    // For admin without TOTP, skip vault setup and force TOTP setup
    if (value.user.role === 'admin' && !value.user.totp_enabled) {
      await startTOTP(value.csrf_token)
      return
    }

    setVaultLocked(!value.exportKey || !value.envelope)
    if (value.exportKey && value.envelope) {
      setExportKey(value.exportKey)
      const keys = await openVaultEnvelope(b64ToBytes(value.exportKey), value.envelope)
      setVaultKey(keys.vaultKey)
      setPasswordKey(keys.passwordKey)
      await loadVault(keys.vaultKey, value.user.id)
      await savePersistedUnlock({
        userId: value.user.id,
        exportKey: value.exportKey,
        vaultKey: bytesToB64(keys.vaultKey),
        passwordKey: bytesToB64(keys.passwordKey),
        updatedAt: Date.now(),
      }).catch(() => undefined)
      setVaultLocked(false)
    }
  }
  const submitLogin = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (mode !== 'login' && (master.length < 6 || !/[A-Z]/.test(master) || !/[^A-Za-z0-9]/.test(master) || masterPasswordScore(master) === 0)) {
      setError('Мастер-пароль: минимум 6 символов, заглавная буква и спецсимвол')
      return
    }
    setLoading(true)
    try {
      if (!opaque) throw new Error('Криптографический модуль ещё загружается')
      if (mode !== 'login') {
        const setup = mode === 'setup'
        const started = opaque.registrationStart(master)
        if (!started.ok) throw new Error(started.error)
        const start = await api('/api/auth/register/start', {
          method: 'POST',
          body: JSON.stringify({ token: invite, username, message: started.value.message, setup }),
        })
        const finished = opaque.registrationFinish(started.value.id, start.message, username.toLowerCase().trim())
        if (!finished.ok) throw new Error(finished.error)
        const vaultKeyBytes = crypto.getRandomValues(new Uint8Array(32))
        const envelope = await createVaultEnvelope(b64ToBytes(finished.value.exportKey), vaultKeyBytes)
        const response = await api('/api/auth/register/finish', {
          method: 'POST',
          body: JSON.stringify({ token: invite, transaction: start.transaction, record: finished.value.record, envelope, setup }),
        })
        if (setup) {
          setSetupRequired(false)
        }
        if (setup) {
          setPendingExportKey(finished.value.exportKey)
          setPendingEnvelope(envelope)
          await finishSession(response)
        } else {
          await finishSession({ ...response, exportKey: finished.value.exportKey, envelope })
        }
        setMaster('')
        clearOpaqueState()
        return
      }
      const started = opaque.loginStart(master)
      if (!started.ok) throw new Error(started.error)
      const start = await api('/api/auth/login/start', {
        method: 'POST',
        body: JSON.stringify({ username, message: started.value.message }),
      })
      const finished = opaque.loginFinish(started.value.id, start.message, username.toLowerCase().trim())
      if (!finished.ok) throw new Error(finished.error)
      const response = await api('/api/auth/login/finish', {
        method: 'POST',
        body: JSON.stringify({ transaction: start.transaction, message: finished.value.message }),
      })
      if (response.requires_totp) {
        setPendingExportKey(finished.value.exportKey)
        setChallenge(response.challenge)
        setCsrf(response.csrf_token)
        setMaster('')
        clearOpaqueState()
        return
      }
      await finishSession({ ...response, exportKey: finished.value.exportKey })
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
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const response = await api('/api/auth/totp/verify', {
        method: 'POST',
        headers: { 'X-Csrf-Token': csrf },
        body: JSON.stringify({ challenge, code: totp })
      });
      await finishSession({ ...response, exportKey: pendingExportKey });
      setPendingExportKey('');
      setChallenge('');
      setTotp('');
      setMaster('')
      clearOpaqueState()
    } catch (e) {
      setError(humanizeError(e))
      clearOpaqueState()
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (!challenge) return
    const input = document.querySelector<HTMLInputElement>('.auth-card input[autocomplete="one-time-code"]')
    input?.focus()
  }, [challenge])
  useEffect(() => {
    if (!challenge) return
    const normalized = totp.replace(/\D/g, '').slice(0, 6)
    if (normalized !== totp) {
      setTotp(normalized)
      return
    }
    if (normalized.length === 6 && !loading) {
      document.querySelector<HTMLFormElement>('.auth-card input[autocomplete="one-time-code"]')?.form?.requestSubmit()
    }
  }, [challenge, totp, loading])
  const logout = async () => { await api('/api/auth/logout', { method: 'POST', headers: { 'X-Csrf-Token': csrf } }).catch(() => undefined); clearSession() }
  useEffect(() => {
    const brand = document.querySelector<HTMLElement>('.topbar .brand')
    if (!brand) return
    const goHome = () => {
      setSelected(null)
      setQuery('')
      setSecret('')
      setSecretVisible(false)
      setShowAdvanced(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        goHome()
      }
    }
    brand.setAttribute('role', 'button')
    brand.setAttribute('tabindex', '0')
    brand.setAttribute('aria-label', 'Открыть хранилище')
    brand.addEventListener('click', goHome)
    brand.addEventListener('keydown', onKeyDown)
    return () => {
      brand.removeEventListener('click', goHome)
      brand.removeEventListener('keydown', onKeyDown)
    }
  }, [user])
  const rulesChanged = Boolean(selected && (selected.rules.length !== rules.length || selected.rules.digits !== rules.digits || selected.rules.symbols !== rules.symbols))
  useEffect(() => {
    if (!vaultKey || !selected || !user) return
    setSecretVisible(false)
    generatePassword(vaultKey, selected.domain, selected.account, rules).then(setSecret).catch(() => undefined)
  }, [vaultKey, selected, user, rules])
  useEffect(() => {
    const code = document.querySelector<HTMLElement>('.secret-box code')
    const itemList = document.querySelector<HTMLElement>('.item-list')
    if (!itemList) return
    const toggleSecret = () => setSecretVisible(value => !value)
    const clearSelection = (event: MouseEvent) => {
      const row = (event.target as HTMLElement).closest('.item-row')
      if (row && selected && row.classList.contains('selected')) {
        event.stopPropagation()
        setSelected(null)
        setSecret('')
        setSecretVisible(false)
        return
      }
      if (event.target === itemList) {
        setSelected(null)
        setSecret('')
        setSecretVisible(false)
      }
    }
    code?.addEventListener('click', toggleSecret)
    itemList.addEventListener('click', clearSelection)
    code?.classList.toggle('revealed', secretVisible)
    return () => {
      code?.removeEventListener('click', toggleSecret)
      itemList.removeEventListener('click', clearSelection)
    }
  }, [secret, secretVisible, selected])
  useEffect(() => {
    if (!copied) return
    const box = document.querySelector<HTMLElement>('.secret-box')
    if (!box) return
    const toast = document.createElement('div')
    toast.className = 'copy-toast'
    toast.textContent = 'Скопировано'
    box.append(toast)
    const timeout = window.setTimeout(() => setCopied(false), 2200)
    return () => {
      window.clearTimeout(timeout)
      toast.remove()
    }
  }, [copied, secret])
  useEffect(() => {
    const code = document.querySelector<HTMLElement>('.secret-box code')
    if (!code || code.querySelector('.spoiler-particles')) return
    let seed = 0x9e3779b9
    const random = () => {
      seed = Math.imul(seed ^ (seed >>> 16), 2246822507)
      seed = Math.imul(seed ^ (seed >>> 13), 3266489909)
      return ((seed ^= seed >>> 16) >>> 0) / 4294967296
    }
    const particles = document.createElement('span')
    particles.className = 'spoiler-particles'
    particles.setAttribute('aria-hidden', 'true')
    for (let index = 0; index < 72; index += 1) {
      const particle = document.createElement('span')
      const core = document.createElement('span')
      particle.className = 'spoiler-particle'
      core.className = 'spoiler-particle-core'
      particle.style.left = `${random() * 100}%`
      particle.style.top = `${random() * 100}%`
      particle.style.setProperty('--particle-drift-duration', `${(2.4 + random() * 3.6).toFixed(2)}s`)
      particle.style.setProperty('--particle-drift-x', `${Math.round(-5 + random() * 10)}px`)
      particle.style.setProperty('--particle-drift-y', `${Math.round(-4 + random() * 8)}px`)
      core.style.setProperty('--particle-delay', `${Math.round(random() * 400)}ms`)
      core.style.setProperty('--particle-duration', `${Math.round(150 + random() * 200)}ms`)
      core.style.setProperty('--particle-opacity', (0.4 + random() * 0.6).toFixed(2))
      core.style.setProperty('--particle-size', `${(1 + random() * 1.6).toFixed(2)}px`)
      core.style.setProperty('--particle-rotation', `${Math.round(-30 + random() * 60)}deg`)
      core.style.setProperty('--particle-scale', (0.85 + random() * 0.3).toFixed(2))
      particle.append(core)
      particles.append(particle)
    }
    code.append(particles)
    return () => particles.remove()
  }, [secret])
  const generate = async () => {
    if (!vaultKey || !selected || !user) return
    if (user.role === 'admin' && !user.totp_enabled) {
      setError('Сначала включите двухфакторную защиту')
      return
    }
    await api('/api/me')
    const value = await generatePassword(vaultKey, selected.domain, selected.account, rules)
    setSecret(value)
  }
  const saveRules = async () => {
    if (!passwordKey || !selected || !user || !vaultKey || !rulesChanged) return
    const updated = { ...selected, rules }
    const sealed = await encryptVaultItem(vaultKey, user.id, updated.id, {
        domain: updated.domain,
        account: updated.account,
        rules: updated.rules
      })
      await api(`/api/vault/items/${updated.id}`, {
        method: 'PUT',
        headers: { 'X-Csrf-Token': csrf },
        body: JSON.stringify({ id: updated.id, ...sealed })
      })
      setItems(items.map(item => (item.id === updated.id ? { ...updated, ...sealed } : item)))
    setSelected({ ...updated, ...sealed })
  }
  useEffect(() => {
    const action = document.querySelector<HTMLButtonElement>('.detail-foot .text-button')
    if (!action) return
    action.hidden = false
    action.textContent = rulesChanged ? 'Сохранить изменения' : ''
    action.classList.toggle('save-rules-action', rulesChanged)
    action.onclick = rulesChanged ? event => { event.preventDefault(); event.stopPropagation(); void saveRules() } : null
  }, [rulesChanged, selected, rules])
  const openCreate = () => { setNewDomain(''); setNewAccount(''); setCreateRules(defaultRules); setCreateAdvanced(false); setCreateOpen(true) }
  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!vaultKey || !passwordKey || !user) return
    if (user.role === 'admin' && !user.totp_enabled) {
      setError('Сначала включите двухфакторную защиту')
      return
    }
    let normalized: string
    let trimmedAccount: string
    try {
      normalized = normalizeDomain(newDomain)
      trimmedAccount = normalizeAccount(newAccount)
    } catch (e) {
      setError(humanizeError(e))
      return
    }

    // Validate rules before creating
    const validationError = validateRules(createRules)
    if (validationError) {
      setError(validationError)
      return
    }

    if (createRules.length < 6 || createRules.length > 128) {
      setError('Длина пароля должна быть от 6 до 128 символов')
      return
    }

    // Check for duplicate domain+account
    const duplicate = items.find(
      item => item.domain === normalized && item.account === trimmedAccount
    )

    if (duplicate) {
      const rulesMatch =
        duplicate.rules.length === createRules.length &&
        duplicate.rules.digits === createRules.digits &&
        duplicate.rules.symbols === createRules.symbols

      if (rulesMatch) {
        setError(
          `Запись для ${normalized} (${trimmedAccount}) с такими же правилами уже существует.\n\n` +
          `Пароль детерминированный — дубликат создаст идентичный пароль.`
        )
        return
      }

      if (!window.confirm(
        `Запись для ${normalized} (${trimmedAccount}) уже существует с другими правилами.\n\n` +
        `Пароль генерируется детерминированно из domain+account+rules.\n` +
        `Создание дубликата с другими правилами сгенерирует ДРУГОЙ пароль для того же сайта.\n\n` +
        `Это может запутать. Вместо этого рекомендуется изменить правила в существующей записи.\n\n` +
        `Всё равно создать дубликат?`
      )) {
        return
      }
    }

    await api('/api/me')
    const item = { id: crypto.randomUUID(), domain: normalized, account: trimmedAccount, rules: createRules }
    const generated = await generatePassword(vaultKey, item.domain, item.account, item.rules)
    const sealed = await encryptVaultItem(vaultKey, user.id, item.id, {
      domain: item.domain,
      account: item.account,
      rules: item.rules
    })
    await api(`/api/vault/items/${item.id}`, {
      method: 'PUT',
      headers: { 'X-Csrf-Token': csrf },
      body: JSON.stringify({ id: item.id, ...sealed })
    })
    setItems([...items, { ...item, ...sealed }])
    setSelected({ ...item, ...sealed })
    setSecret(generated)
    setCreateOpen(false)
    setNewDomain('')
    setNewAccount('')
  }
  const remove = async (item: Item) => { setPendingDelete(item) }
  const confirmRemove = async () => {
    if (!pendingDelete) return
    const item = pendingDelete
    await api(`/api/vault/items/${item.id}`, { method: 'DELETE', headers: { 'X-Csrf-Token': csrf } })
    setItems(current => current.filter(value => value.id !== item.id))
    setSelected(null)
    setSecret('')
    setSecretVisible(false)
    setPendingDelete(null)
  }
  useEffect(() => {
    if (!pendingDelete) return

    const overlay = document.createElement('div')
    overlay.className = 'overlay delete-confirm-overlay'
    overlay.innerHTML = '<div class="modal delete-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="delete-confirm-title"><h2 id="delete-confirm-title">Удалить запись?</h2><p class="muted">Вы точно хотите удалить эту запись?</p><div class="delete-confirm-actions"><button type="button" class="secondary delete-cancel">Нет</button><button type="button" class="primary delete-confirm">Да</button></div></div>'
    overlay.querySelector('.delete-cancel')?.addEventListener('click', () => setPendingDelete(null))
    overlay.querySelector('.delete-confirm')?.addEventListener('click', () => {
      void confirmRemove().catch(error => setError(humanizeError(error)))
    })
    overlay.addEventListener('click', event => {
      if (event.target === overlay) setPendingDelete(null)
    })
    document.body.appendChild(overlay)
    return () => overlay.remove()
  }, [pendingDelete])
  useEffect(() => {
    const danger = document.querySelector<HTMLButtonElement>('.detail-head .danger')
    if (!danger || !selected) return

    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'icon-button detail-clear'
    close.title = 'Снять выделение'
    close.setAttribute('aria-label', 'Снять выделение')
    close.innerHTML = '<span aria-hidden="true">×</span>'
    close.addEventListener('click', () => {
      setSelected(null)
      setSecret('')
      setSecretVisible(false)
    })
    danger.insertAdjacentElement('afterend', close)
    return () => close.remove()
  }, [selected])
  const startTOTP = async (csrfOverride?: string) => {
    // Only use csrfOverride if it's a non-empty string
    if (csrfOverride && csrfOverride.trim()) {
      const response = await api('/api/auth/totp/setup', { method: 'POST', headers: { 'X-Csrf-Token': csrfOverride } })
      setTotpSetup(response)
      return response
    }
    const response = await api('/api/auth/totp/setup', { method: 'POST' })
    setTotpSetup(response)
    return response
  }
  const confirmTOTP = async () => { const csrfToken = csrf || getCookieValue('csrf'); await api('/api/auth/totp/confirm', { method: 'POST', headers: { 'X-Csrf-Token': csrfToken }, body: JSON.stringify({ code: totpCode }) }); const updatedUser = user ? { ...user, totp_enabled: true } : user; setUser(updatedUser); setTotpSetup(null); setTotpCode(''); if (updatedUser && pendingExportKey && pendingEnvelope) { const keys = await openVaultEnvelope(b64ToBytes(pendingExportKey), pendingEnvelope); setExportKey(pendingExportKey); setVaultKey(keys.vaultKey); setPasswordKey(keys.passwordKey); setPendingExportKey(''); setPendingEnvelope(''); setVaultLocked(false); await loadVault(keys.vaultKey, updatedUser.id); await savePersistedUnlock({ userId: updatedUser.id, exportKey: pendingExportKey, vaultKey: bytesToB64(keys.vaultKey), passwordKey: bytesToB64(keys.passwordKey), updatedAt: Date.now() }).catch(() => undefined) } else if (updatedUser && vaultKey) await loadVault(vaultKey, updatedUser.id) }
  const openAdmin = async () => { const response = await api('/api/admin/users'); setAdminUsers(response.users); setAdminTab('users'); setInviteToken(''); setAdminOpen(true) }
  const createInvite = async () => { const response = await api('/api/admin/invitations', { method: 'POST', headers: { 'X-Csrf-Token': csrf } }); setInviteToken(response.token); await refreshInvitations() }
  const refreshAdmin = async () => { const response = await api('/api/admin/users'); setAdminUsers(response.users) }
  const refreshInvitations = async () => { const response = await api('/api/admin/invitations'); setAdminInvitations(response.invitations) }
  const refreshSessions = async () => { const response = await api('/api/admin/sessions'); setAdminSessions(response.sessions) }
  const selectAdminTab = async (tab: 'users' | 'invitations' | 'sessions') => { setAdminTab(tab); if (tab === 'users') await refreshAdmin(); if (tab === 'invitations') await refreshInvitations(); if (tab === 'sessions') await refreshSessions() }
  const revokeInvitation = async (id: string) => { await api(`/api/admin/invitations/${id}`, { method: 'DELETE', headers: { 'X-Csrf-Token': csrf } }); await refreshInvitations() }
  const revokeSession = async (id: string) => { if (!window.confirm('Отозвать сессию?')) return; await api(`/api/admin/sessions/${id}`, { method: 'DELETE', headers: { 'X-Csrf-Token': csrf } }); await refreshSessions() }
  const blockUser = async (value: User) => { await api(`/api/admin/users/${value.id}/block?value=${value.status === 'active'}`, { method: 'POST', headers: { 'X-Csrf-Token': csrf } }); await refreshAdmin() }
  const deleteUser = async (value: User) => { if (!window.confirm(`Удалить пользователя ${value.username}?`)) return; await api(`/api/admin/users/${value.id}`, { method: 'DELETE', headers: { 'X-Csrf-Token': csrf } }); await refreshAdmin() }

  if ((!user || vaultLocked) && !(user?.role === 'admin' && !user.totp_enabled && !totpSetup)) return <main className="auth-shell"><div className="auth-card"><div className="brand"><span className="brand-mark">◆</span><span>PASSGEN</span></div><h1>{challenge ? 'Подтвердите вход' : user ? 'Разблокируйте хранилище' : mode === 'setup' ? 'Создайте администратора' : mode === 'login' ? 'Вход' : 'Регистрация'}</h1>{challenge ? <form onSubmit={submitTotp}><label>Код<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totp} onChange={e => setTotp(e.target.value)} /></label><button className="primary" disabled={loading}>Подтвердить <ArrowRight size={16} /></button></form> : <form onSubmit={submitLogin}><label>Имя пользователя<input autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></label><label>Мастер-пароль<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={master} onChange={e => setMaster(e.target.value)} />{mode !== 'login' && <span className="password-meter" aria-label="Надёжность пароля"><span style={{ width: `${masterPasswordScore(master) * 25}%` }} /></span>}</label>{mode !== 'login' && <label>{mode === 'setup' ? 'Токен' : 'Приглашение'}<input value={invite} onChange={e => setInvite(e.target.value)} autoComplete="one-time-code" /></label>}<button className="primary" disabled={loading}>{user ? 'Разблокировать' : mode === 'login' ? 'Войти' : mode === 'setup' ? 'Создать' : 'Зарегистрироваться'} <ArrowRight size={16} /></button></form>} {error && <p className="error">{error}</p>} {!user && !challenge && !setupRequired && <button className="text-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Создать аккаунт' : 'Вернуться ко входу'}</button>}</div></main>

  // Admin without TOTP - show setup screen or QR modal
  if (user && user.role === 'admin' && !user.totp_enabled) {
    if (totpSetup) {
      return <main className="app-shell"><div className="overlay" role="presentation"><div className="modal"><h2>Двухфакторная защита</h2><p className="muted">Обязательна для администратора.</p><img className="totp-qr" src={totpSetup.qr_data} alt="QR-код TOTP" /><code className="totp-secret">{totpSetup.secret}</code><div className="totp-uri"><code>{totpSetup.uri}</code><button className="icon-button" title="Скопировать URI" onClick={() => navigator.clipboard?.writeText(totpSetup.uri).catch(() => undefined)}><Clipboard size={16} /></button></div><form onSubmit={event => { event.preventDefault(); confirmTOTP().catch(error => setError((error as Error).message)) }}><label>Код подтверждения<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totpCode} onChange={event => setTotpCode(event.target.value)} /></label><button className="primary" type="submit">Включить <ShieldCheck size={16} /></button></form>{error && <p className="error">{error}</p>}<p className="backup-title">Резервные коды</p><code className="backup-codes">{totpSetup.backup_codes.join('\n')}</code></div></div></main>
    }
    return <main className="auth-shell"><div className="auth-card"><div className="brand"><span className="brand-mark">◆</span><span>PASSGEN</span></div><h1>Настройте TOTP</h1><p className="muted">Для администратора двухфакторная защита обязательна.</p><button className="primary" onClick={() => startTOTP().catch(e => setError(humanizeError(e)))}>Начать настройку <ShieldCheck size={16} /></button>{error && <p className="error">{error}</p>}</div></main>
  }

  const selectedRules = selected ? rules : defaultRules
  const updateRules = (change: Partial<Rules>) => setRules(current => ({ ...current, ...change }))
  const ruleEditor = (value: Rules, onChange: (change: Partial<Rules>) => void) => <div className="create-rules"><label>Длина<input type="number" min="6" max="128" value={value.length} onChange={event => onChange({ length: Number(event.target.value) })} /></label><label className="switch-label">Цифры<input type="checkbox" checked={value.digits} onChange={event => onChange({ digits: event.target.checked })} /><span className="switch" /></label><label className="switch-label">Спецсимволы<input type="checkbox" checked={value.symbols} onChange={event => onChange({ symbols: event.target.checked })} /><span className="switch" /></label></div>
  const copySecret = async () => {
    await navigator.clipboard?.writeText(secret)
    setCopied(true)
  }
  const closeSecret = () => setSecret('')

  const adminModal = adminOpen && <div className="overlay" role="presentation"><div className="modal admin-modal"><button className="icon-button modal-close" title="Закрыть" onClick={() => setAdminOpen(false)}><X size={16} /></button><h2>Администрирование</h2><p className="muted">Управляйте пользователями, приглашениями и активными сессиями.</p><div className="admin-tabs"><button className={adminTab === 'users' ? 'active' : ''} onClick={() => selectAdminTab('users')}>Пользователи</button><button className={adminTab === 'invitations' ? 'active' : ''} onClick={() => selectAdminTab('invitations')}>Приглашения</button><button className={adminTab === 'sessions' ? 'active' : ''} onClick={() => selectAdminTab('sessions')}>Сессии</button></div>{adminTab === 'users' && <><button className="primary" onClick={createInvite}><Plus size={16} />Создать приглашение</button>{inviteToken && <div className="invite-output"><code>{inviteToken}</code><button className="icon-button" title="Скопировать приглашение" onClick={() => navigator.clipboard?.writeText(inviteToken).catch(() => undefined)}><Clipboard size={16} /></button></div>}<div className="admin-list">{adminUsers.map(value => <div className="admin-row" key={value.id}><span><strong>{value.username}</strong><small>{value.role} · {value.status}</small></span><span><button className="text-button" onClick={() => blockUser(value)}>{value.status === 'active' ? 'Заблокировать' : 'Разблокировать'}</button>{value.id !== user.id && <button className="text-button danger-text" onClick={() => deleteUser(value)}>Удалить</button>}</span></div>)}</div></>}{adminTab === 'invitations' && <div className="admin-list">{adminInvitations.length === 0 && <p className="muted">Приглашений нет.</p>}{adminInvitations.map(invitation => <div className="admin-row" key={invitation.id}><span><strong>{invitation.id}</strong><small>до {new Date(invitation.expires_at).toLocaleString()}</small></span><button className="text-button danger-text" onClick={() => revokeInvitation(invitation.id)}>Отозвать</button></div>)}</div>}{adminTab === 'sessions' && <div className="admin-list">{adminSessions.length === 0 && <p className="muted">Активных сессий нет.</p>}{adminSessions.map(session => <div className="admin-row" key={session.id}><span><strong>{session.user_id}</strong><small>последняя активность: {new Date(session.last_seen_at).toLocaleString()}</small></span><button className="text-button danger-text" onClick={() => revokeSession(session.id)}>Отозвать</button></div>)}</div>}</div></div>

  // Block admin without TOTP from using the app
  if (user && user.role === 'admin' && !user.totp_enabled && totpSetup) {
    return <main className="app-shell"><div className="overlay" role="presentation"><div className="modal"><h2>Двухфакторная защита</h2><p className="muted">Обязательна для администратора.</p><img className="totp-qr" src={totpSetup.qr_data} alt="QR-код TOTP" /><code className="totp-secret">{totpSetup.secret}</code><div className="totp-uri"><code>{totpSetup.uri}</code><button className="icon-button" title="Скопировать URI" onClick={() => navigator.clipboard?.writeText(totpSetup.uri).catch(() => undefined)}><Clipboard size={16} /></button></div><form onSubmit={event => { event.preventDefault(); confirmTOTP().catch(error => setError((error as Error).message)) }}><label>Код подтверждения<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totpCode} onChange={event => setTotpCode(event.target.value)} /></label><button className="primary" type="submit">Включить <ShieldCheck size={16} /></button></form>{error && <p className="error">{error}</p>}<p className="backup-title">Резервные коды</p><code className="backup-codes">{totpSetup.backup_codes.join('\n')}</code></div></div></main>
  }

  return <main className="app-shell"><header className="topbar"><div className="brand"><span className="brand-mark">◆</span><span>PASSGEN</span></div><div className="top-actions"><span className="user-chip">{user.username}</span>{!user.totp_enabled && <button className="icon-button" title="Настроить TOTP" onClick={startTOTP}><ShieldCheck size={17} /></button>}{user.role === 'admin' && user.totp_enabled && <button className="icon-button" title="Администрирование" onClick={openAdmin}><Settings2 size={17} /></button>}<button className="icon-button" title="Выйти" onClick={logout}><LogOut size={17} /></button></div></header><section className="workspace"><div className="intro"><div><h1>Хранилище</h1><p></p></div><button className="primary create-button" onClick={openCreate}><Plus size={17} />Создать</button></div>{error && <div className="notice"><span className="error">{error}</span><button className="icon-button" onClick={() => setError('')} title="Закрыть"><X size={15} /></button></div>}<div className="toolbar"><label className="search"><Search size={16} /><input aria-label="Поиск" placeholder="Поиск " value={query} onChange={event => setQuery(event.target.value)} /></label></div>{filtered.length === 0 ? <div className="empty"><KeyRound size={28} /><h2>{query ? 'Не найдено' : 'Пусто'}</h2><p>{query ? 'Измените запрос.' : 'Создайте первую запись.'}</p>{!query && <button className="primary" onClick={openCreate}><Plus size={17} />Создать</button>}</div> : <div className="content-grid"><div className="item-list">{filtered.map(item => <button className={`item-row${selected?.id === item.id ? ' selected' : ''}`} key={item.id} onClick={() => { setSelected(item); setRules(item.rules); setSecret('') }}><span className="domain-icon">{item.domain[0]?.toUpperCase()}</span><span className="item-copy"><strong>{item.domain}</strong><small>{item.account}</small></span><span className="item-length">{item.rules.length}</span><KeyRound size={15} /></button>)}</div><article className="detail-panel">{selected ? <><div className="detail-head"><div><h2>{selected.domain}</h2><p className="muted">{selected.account}</p></div><button className="icon-button danger" title="Удалить" onClick={() => remove(selected)}><Trash2 size={16} /></button></div><div className="rule-summary"><span>{selectedRules.length} символов</span><span>Буквы</span>{selectedRules.digits && <span>Цифры</span>}{selectedRules.symbols && <span>Спецсимволы</span>}</div><button className="advanced-toggle" onClick={() => setShowAdvanced(value => !value)}><span>Правила</span><span>{showAdvanced ? '−' : '+'}</span></button>{showAdvanced && ruleEditor(selectedRules, updateRules)}{secret ? <><div className="secret-box"><code>{secret}</code><button className="icon-button" title="Скопировать" onClick={copySecret}><Copy size={16} /></button><button className="icon-button" title="Скрыть" onClick={closeSecret}><X size={16} /></button></div><div className="detail-foot"><span><Check size={14} />Сгенерирован</span><button className="text-button" onClick={generate}> </button></div></> : <button className="generate-button" onClick={generate}><span><KeyRound size={16} />Сгенерировать</span><ArrowRight size={16} /></button>}</> : <div className="detail-empty"><KeyRound size={27} /><p>Выберите запись</p></div>}</article></div>}</section>{createOpen && <div className="overlay" role="presentation"><div className="modal create-modal"><button className="icon-button modal-close" title="Закрыть" onClick={() => setCreateOpen(false)}><X size={16} /></button><h2>Новая запись</h2><p className="muted"></p><form onSubmit={create}><label>Домен<input autoFocus placeholder="example.com" value={newDomain} onChange={event => setNewDomain(event.target.value)} /></label><label>Аккаунт<input placeholder="username" value={newAccount} onChange={event => setNewAccount(event.target.value)} /></label><button type="button" className="advanced-toggle" onClick={() => setCreateAdvanced(value => !value)}><span>Правила</span><span>{createAdvanced ? '−' : '+'}</span></button>{createAdvanced && ruleEditor(createRules, change => setCreateRules(value => ({ ...value, ...change })))}<button className="primary" type="submit">Создать <ArrowRight size={16} /></button></form></div></div>}{totpSetup && <div className="overlay" role="presentation"><div className="modal"><button className="icon-button modal-close" title="Закрыть" onClick={() => setTotpSetup(null)}><X size={16} /></button><h2>Двухфакторная защита</h2><p className="muted"></p><img className="totp-qr" src={totpSetup.qr_data} alt="QR-код TOTP" /><code className="totp-secret">{totpSetup.secret}</code><div className="totp-uri"><code>{totpSetup.uri}</code><button className="icon-button" title="Скопировать URI" onClick={() => navigator.clipboard?.writeText(totpSetup.uri).catch(() => undefined)}><Clipboard size={16} /></button></div><form onSubmit={event => { event.preventDefault(); confirmTOTP().catch(error => setError((error as Error).message)) }}><label>Код подтверждения<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totpCode} onChange={event => setTotpCode(event.target.value)} /></label><button className="primary" type="submit">Включить <ShieldCheck size={16} /></button></form><p className="backup-title">Резервные коды</p><code className="backup-codes">{totpSetup.backup_codes.join('\n')}</code></div></div>}{adminModal}</main>

}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
