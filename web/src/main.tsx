import React, { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Check, Clipboard, Copy, KeyRound, LockKeyhole, LogOut, Plus, Search, Settings2, ShieldCheck, Trash2, X } from 'lucide-react'
import './styles.css'
import { clearSensitiveSessionState, filterAndSortItems } from './session-state'
import { generatePassword, normalizeAccount, normalizeDomain, defaultRules as getDefaultRules, type PasswordRules } from './generator'
import {
  encryptVaultItem,
  decryptVaultItem,
  openVaultEnvelope,
  createVaultEnvelope,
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

async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(path, { ...init, credentials: 'include', headers: { 'Content-Type': 'application/json', ...(init.headers || {}) } })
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
  useEffect(() => { const go = new (window as any).Go(); WebAssembly.instantiateStreaming(fetch('/opaque.wasm'), go.importObject).then(result => { go.run(result.instance); setReady(true) }).catch(() => setReady(false)) }, [])
  return ready ? (window as any).passgenOpaque : null
}

function App() {
  const opaque = useOpaque(); const [user, setUser] = useState<User | null>(null); const [csrf, setCsrf] = useState(''); const [mode, setMode] = useState<'login' | 'register' | 'setup'>('login'); const [setupRequired, setSetupRequired] = useState(false); const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [pendingExportKey, setPendingExportKey] = useState('')
  const [username, setUsername] = useState(''); const [master, setMaster] = useState(''); const [invite, setInvite] = useState(''); const [totp, setTotp] = useState(''); const [challenge, setChallenge] = useState(''); const [exportKey, setExportKey] = useState(''); const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null); const [passwordKey, setPasswordKey] = useState<CryptoKey | null>(null)
  const [items, setItems] = useState<Item[]>([]); const [selected, setSelected] = useState<Item | null>(null); const [secret, setSecret] = useState(''); const [query, setQuery] = useState(''); const [showAdvanced, setShowAdvanced] = useState(false); const [rules, setRules] = useState(defaultRules)
  const [totpSetup, setTotpSetup] = useState<{ qr_data: string; uri: string; secret: string; backup_codes: string[] } | null>(null); const [totpCode, setTotpCode] = useState(''); const [adminOpen, setAdminOpen] = useState(false); const [adminUsers, setAdminUsers] = useState<User[]>([]); const [inviteToken, setInviteToken] = useState(''); const [adminInvitations, setAdminInvitations] = useState<Invitation[]>([]); const [adminSessions, setAdminSessions] = useState<Session[]>([]); const [adminTab, setAdminTab] = useState<'users' | 'invitations' | 'sessions'>('users')
  const [createOpen, setCreateOpen] = useState(false); const [newDomain, setNewDomain] = useState(''); const [newAccount, setNewAccount] = useState(''); const [createAdvanced, setCreateAdvanced] = useState(false); const [createRules, setCreateRules] = useState(defaultRules)

  const clearSession = () => {
    const cleared = clearSensitiveSessionState()
    setUser(null)
    setMode('login')
    setCsrf('')
    setExportKey(cleared.exportKey)
    setPendingExportKey(cleared.pendingExportKey)
    setVaultKey(cleared.vaultKey)
    setPasswordKey(cleared.passwordKey)
    setItems(cleared.items as Item[])
    setSelected(cleared.selected as Item | null)
    setSecret(cleared.secret)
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
  }, [])

  useEffect(() => { api('/api/me').catch(() => undefined); api('/api/setup/status').then(data => { setSetupRequired(data.setup_required); if (data.setup_required) setMode('setup') }).catch(() => undefined); navigator.serviceWorker?.register('/sw.js').catch(() => undefined) }, [])
  const filtered = useMemo(() => filterAndSortItems(items, query), [items, query])

  const loadVault = async (key: CryptoKey, userId: string) => { const data = await api('/api/vault/items'); const opened = await Promise.all(data.items.map(async (item: any) => ({ ...item, ...(await open(key, item, userId, item.id)) }))); setItems(opened) }
  const finishSession = async (value: { user: User; csrf_token: string; exportKey?: string; envelope?: string }) => {
    setUser(value.user)
    setCsrf(value.csrf_token)
    if (value.exportKey && value.envelope) {
      setExportKey(value.exportKey)
      const keys = await openVaultEnvelope(value.exportKey, value.envelope)
      setVaultKey(keys.vaultKey)
      setPasswordKey(keys.passwordKey)
      await loadVault(keys.vaultKey, value.user.id)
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
        const envelope = await createVaultEnvelope(finished.value.exportKey, vaultKeyBytes)
        const response = await api('/api/auth/register/finish', {
          method: 'POST',
          body: JSON.stringify({ token: invite, transaction: start.transaction, record: finished.value.record, envelope, setup }),
        })
        if (setup) {
          setSetupRequired(false)
          setMode('login')
        }
        await finishSession({ ...response, exportKey: finished.value.exportKey, envelope })
        setMaster('')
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
        return
      }
      await finishSession({ ...response, exportKey: finished.value.exportKey })
      setMaster('')
    } catch (e) {
      setError((e as Error).message)
      // P2 fix: clear OPAQUE state on error
      opaque.clear()
    } finally {
      setLoading(false)
    }
  }
  const submitTotp = async (event: React.FormEvent) => { event.preventDefault(); setError(''); setLoading(true); try { const response = await api('/api/auth/totp/verify', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: JSON.stringify({ challenge, code: totp }) }); await finishSession({ ...response, exportKey: pendingExportKey }); setPendingExportKey(''); setChallenge(''); setTotp(''); setMaster('') } catch (e) { setError((e as Error).message) } finally { setLoading(false) } }
  const logout = async () => { await api('/api/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf } }).catch(() => undefined); clearSession() }
  const generate = async () => { if (!passwordKey || !selected || !user || !vaultKey) return; if (user.role === 'admin' && !user.totp_enabled) { setError('Сначала включите двухфакторную защиту'); return } await api('/api/me'); const value = await generatePassword(passwordKey, { ...selected, rules }); setSecret(value); if (selected.rules.length !== rules.length || selected.rules.digits !== rules.digits || selected.rules.symbols !== rules.symbols) { const updated = { ...selected, rules }; const sealed = await seal(vaultKey, { domain: updated.domain, account: updated.account, rules: updated.rules }, user.id, updated.id); await api(`/api/vault/items/${updated.id}`, { method: 'PUT', headers: { 'X-CSRF-Token': csrf }, body: JSON.stringify({ id: updated.id, ...sealed }) }); setItems(items.map(item => item.id === updated.id ? { ...updated, ...sealed } : item)); setSelected({ ...updated, ...sealed }) } }
  const openCreate = () => { setNewDomain(''); setNewAccount(''); setCreateRules(defaultRules); setCreateAdvanced(false); setCreateOpen(true) }
  const create = async (event: React.FormEvent) => { event.preventDefault(); if (!vaultKey || !passwordKey || !user) return; if (user.role === 'admin' && !user.totp_enabled) { setError('Сначала включите двухфакторную защиту'); return } let normalized: string; let trimmedAccount: string; try { normalized = canonicalizeDomain(newDomain); trimmedAccount = normalizeAccount(newAccount) } catch (e) { setError((e as Error).message); return } if (createRules.length < 6 || createRules.length > 128) { setError('Длина пароля должна быть от 6 до 128 символов'); return } await api('/api/me'); const item = { id: crypto.randomUUID(), domain: normalized, account: trimmedAccount, rules: createRules }; const generated = await generatePassword(passwordKey, item); const sealed = await seal(vaultKey, { domain: item.domain, account: item.account, rules: item.rules }, user.id, item.id); await api(`/api/vault/items/${item.id}`, { method: 'PUT', headers: { 'X-CSRF-Token': csrf }, body: JSON.stringify({ id: item.id, ...sealed }) }); setItems([...items, { ...item, ...sealed }]); setSelected({ ...item, ...sealed }); setSecret(generated); setCreateOpen(false); setNewDomain(''); setNewAccount('') }
  const remove = async (item: Item) => { await api(`/api/vault/items/${item.id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } }); setItems(items.filter(value => value.id !== item.id)); setSelected(null); setSecret('') }
  const startTOTP = async () => { const response = await api('/api/auth/totp/setup', { method: 'POST', headers: { 'X-CSRF-Token': csrf } }); setTotpSetup(response) }
  const confirmTOTP = async () => { await api('/api/auth/totp/confirm', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: JSON.stringify({ code: totpCode }) }); const updatedUser = user ? { ...user, totp_enabled: true } : user; setUser(updatedUser); setTotpSetup(null); setTotpCode(''); if (updatedUser && vaultKey) await loadVault(vaultKey, updatedUser.id) }
  const openAdmin = async () => { const response = await api('/api/admin/users'); setAdminUsers(response.users); setAdminTab('users'); setInviteToken(''); setAdminOpen(true) }
  const createInvite = async () => { const response = await api('/api/admin/invitations', { method: 'POST', headers: { 'X-CSRF-Token': csrf } }); setInviteToken(response.token); await refreshInvitations() }
  const refreshAdmin = async () => { const response = await api('/api/admin/users'); setAdminUsers(response.users) }
  const refreshInvitations = async () => { const response = await api('/api/admin/invitations'); setAdminInvitations(response.invitations) }
  const refreshSessions = async () => { const response = await api('/api/admin/sessions'); setAdminSessions(response.sessions) }
  const selectAdminTab = async (tab: 'users' | 'invitations' | 'sessions') => { setAdminTab(tab); if (tab === 'users') await refreshAdmin(); if (tab === 'invitations') await refreshInvitations(); if (tab === 'sessions') await refreshSessions() }
  const revokeInvitation = async (id: string) => { await api(`/api/admin/invitations/${id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } }); await refreshInvitations() }
  const revokeSession = async (id: string) => { if (!window.confirm('Отозвать сессию?')) return; await api(`/api/admin/sessions/${id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } }); await refreshSessions() }
  const blockUser = async (value: User) => { await api(`/api/admin/users/${value.id}/block?value=${value.status === 'active'}`, { method: 'POST', headers: { 'X-CSRF-Token': csrf } }); await refreshAdmin() }
  const deleteUser = async (value: User) => { if (!window.confirm(`Удалить пользователя ${value.username}?`)) return; await api(`/api/admin/users/${value.id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } }); await refreshAdmin() }

  if (!user) return <main className="auth-shell"><div className="auth-card glass"><div className="brand-mark"><LockKeyhole size={18} /></div><p className="eyebrow">PASSGEN</p><h1>{challenge ? 'Подтвердите вход' : mode === 'setup' ? 'Создайте администратора.' : mode === 'login' ? 'Ваши пароли. Только у вас.' : 'Создайте защищённый доступ.'}</h1><p className="muted">Данные расшифровываются только в этом браузере.</p>{challenge ? <form onSubmit={submitTotp}><label>Код из приложения<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totp} onChange={e => setTotp(e.target.value)} /></label><button className="primary" disabled={loading}>Подтвердить <ArrowRight size={16} /></button></form> : <form onSubmit={submitLogin}><label>Имя пользователя<input autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></label><label>Мастер-пароль<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={master} onChange={e => setMaster(e.target.value)} />{mode !== 'login' && <span className="password-meter" aria-label="Надёжность пароля"><span style={{ width: `${masterPasswordScore(master) * 25}%` }} /></span>}</label>{mode !== 'login' && <label>{mode === 'setup' ? 'Одноразовые данные из логгера' : 'Приглашение'}<input value={invite} onChange={e => setInvite(e.target.value)} autoComplete="one-time-code" /></label>}<button className="primary" disabled={loading}>{mode === 'login' ? 'Войти' : mode === 'setup' ? 'Создать администратора' : 'Создать аккаунт'} <ArrowRight size={16} /></button></form>} {error && <p className="error">{error}</p>} {!challenge && !setupRequired && <button className="text-button" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Есть приглашение? Создать аккаунт' : 'Вернуться ко входу'}</button>}</div></main>

  const selectedRules = selected ? rules : defaultRules
  const updateRules = (change: Partial<Rules>) => setRules(current => ({ ...current, ...change }))
  const ruleEditor = (value: Rules, onChange: (change: Partial<Rules>) => void) => <div className="create-rules"><label>Длина<input type="number" min="6" max="128" value={value.length} onChange={event => onChange({ length: Number(event.target.value) })} /></label><label className="switch-label">Цифры<input type="checkbox" checked={value.digits} onChange={event => onChange({ digits: event.target.checked })} /><span className="switch" /></label><label className="switch-label">Спецсимволы<input type="checkbox" checked={value.symbols} onChange={event => onChange({ symbols: event.target.checked })} /><span className="switch" /></label></div>
  const copySecret = () => navigator.clipboard?.writeText(secret).catch(() => undefined)
  const closeSecret = () => setSecret('')

  const adminModal = adminOpen && <div className="overlay" role="presentation"><div className="modal admin-modal glass"><button className="icon-button modal-close" title="Закрыть" onClick={() => setAdminOpen(false)}><X size={16} /></button><h2>Администрирование</h2><p className="muted">Управляйте пользователями, приглашениями и активными сессиями.</p><div className="admin-tabs"><button className={adminTab === 'users' ? 'active' : ''} onClick={() => selectAdminTab('users')}>Пользователи</button><button className={adminTab === 'invitations' ? 'active' : ''} onClick={() => selectAdminTab('invitations')}>Приглашения</button><button className={adminTab === 'sessions' ? 'active' : ''} onClick={() => selectAdminTab('sessions')}>Сессии</button></div>{adminTab === 'users' && <><button className="primary" onClick={createInvite}><Plus size={16} />Создать приглашение</button>{inviteToken && <div className="invite-output"><code>{inviteToken}</code><button className="icon-button" title="Скопировать приглашение" onClick={() => navigator.clipboard?.writeText(inviteToken).catch(() => undefined)}><Clipboard size={16} /></button></div>}<div className="admin-list">{adminUsers.map(value => <div className="admin-row" key={value.id}><span><strong>{value.username}</strong><small>{value.role} · {value.status}</small></span><span><button className="text-button" onClick={() => blockUser(value)}>{value.status === 'active' ? 'Заблокировать' : 'Разблокировать'}</button>{value.id !== user.id && <button className="text-button danger-text" onClick={() => deleteUser(value)}>Удалить</button>}</span></div>)}</div></>}{adminTab === 'invitations' && <div className="admin-list">{adminInvitations.length === 0 && <p className="muted">Приглашений нет.</p>}{adminInvitations.map(invitation => <div className="admin-row" key={invitation.id}><span><strong>{invitation.id}</strong><small>до {new Date(invitation.expires_at).toLocaleString()}</small></span><button className="text-button danger-text" onClick={() => revokeInvitation(invitation.id)}>Отозвать</button></div>)}</div>}{adminTab === 'sessions' && <div className="admin-list">{adminSessions.length === 0 && <p className="muted">Активных сессий нет.</p>}{adminSessions.map(session => <div className="admin-row" key={session.id}><span><strong>{session.user_id}</strong><small>последняя активность: {new Date(session.last_seen_at).toLocaleString()}</small></span><button className="text-button danger-text" onClick={() => revokeSession(session.id)}>Отозвать</button></div>)}</div>}</div></div>

  return <main className="app-shell"><header className="topbar"><div className="brand"><span className="brand-mark"><KeyRound size={17} /></span><span>PASSGEN</span></div><div className="top-actions"><span className="user-chip">{user.username}</span>{!user.totp_enabled && <button className="icon-button" title="Настроить двухфакторную защиту" onClick={startTOTP}><ShieldCheck size={17} /></button>}{user.role === 'admin' && user.totp_enabled && <button className="icon-button" title="Управление пользователями" onClick={openAdmin}><Settings2 size={17} /></button>}<button className="icon-button" title="Выйти" onClick={logout}><LogOut size={17} /></button></div></header><section className="workspace"><div className="intro"><div><p className="eyebrow">ЗАЩИЩЁННОЕ ХРАНИЛИЩЕ</p><h1>Пароли <em>по требованию.</em></h1><p className="muted">Связки хранятся зашифрованными. Сам пароль появляется только после генерации.</p></div><button className="primary create-button" onClick={openCreate}><Plus size={17} />Создать пароль</button></div>{user.role === 'admin' && !user.totp_enabled && <div className="notice glass"><span><ShieldCheck size={16} />Для работы администратора включите двухфакторную защиту.</span><button className="text-button" onClick={startTOTP}>Настроить</button></div>}{error && <div className="notice glass"><span className="error">{error}</span><button className="icon-button" onClick={() => setError('')} title="Закрыть сообщение"><X size={15} /></button></div>}<div className="toolbar"><label className="search"><Search size={16} /><input aria-label="Поиск связки" placeholder="Поиск по домену или аккаунту" value={query} onChange={event => setQuery(event.target.value)} /></label></div>{filtered.length === 0 ? <div className="empty glass"><KeyRound size={28} /><h2>{query ? 'Ничего не найдено' : 'Создайте первую связку'}</h2><p>{query ? 'Измените запрос поиска.' : 'Укажите домен и идентификатор аккаунта, чтобы получить пароль.'}</p>{!query && <button className="primary" onClick={openCreate}><Plus size={17} />Создать пароль</button>}</div> : <div className="content-grid"><div className="item-list">{filtered.map(item => <button className={`item-row${selected?.id === item.id ? ' selected' : ''}`} key={item.id} onClick={() => { setSelected(item); setRules(item.rules); setSecret('') }}><span className="domain-icon">{item.domain[0]?.toUpperCase()}</span><span className="item-copy"><strong>{item.domain}</strong><small>{item.account}</small></span><span className="item-length">{item.rules.length}</span><KeyRound size={15} /></button>)}</div><article className="detail-panel glass">{selected ? <><div className="detail-head"><div><h2>{selected.domain}</h2><p className="muted">{selected.account}</p></div><button className="icon-button danger" title="Удалить связку" onClick={() => remove(selected)}><Trash2 size={16} /></button></div><div className="rule-summary"><span>{selectedRules.length} символов</span><span>Буквы</span>{selectedRules.digits && <span>Цифры</span>}{selectedRules.symbols && <span>Спецсимволы</span>}</div><button className="advanced-toggle" onClick={() => setShowAdvanced(value => !value)}><span>Правила домена</span><span>{showAdvanced ? '−' : '+'}</span></button>{showAdvanced && ruleEditor(selectedRules, updateRules)}{secret ? <><div className="secret-box"><code>{secret}</code><button className="icon-button" title="Скопировать пароль" onClick={copySecret}><Copy size={16} /></button><button className="icon-button" title="Скрыть пароль" onClick={closeSecret}><X size={16} /></button></div><div className="detail-foot"><span><Check size={14} />Сгенерирован в этом браузере</span><button className="text-button" onClick={generate}>Сгенерировать снова</button></div></> : <button className="generate-button" onClick={generate}><span><KeyRound size={16} />Сгенерировать пароль</span><ArrowRight size={16} /></button>}</> : <div className="detail-empty"><KeyRound size={27} /><p>Выберите связку,<br />чтобы сгенерировать пароль.</p></div>}</article></div>}</section>{createOpen && <div className="overlay" role="presentation"><div className="modal create-modal glass"><button className="icon-button modal-close" title="Закрыть" onClick={() => setCreateOpen(false)}><X size={16} /></button><h2>Новая связка</h2><p className="muted">Пароль будет создан сразу после сохранения.</p><form onSubmit={create}><label>Домен<input autoFocus placeholder="example.com" value={newDomain} onChange={event => setNewDomain(event.target.value)} /></label><label>Идентификатор аккаунта<input placeholder="username или подпись" value={newAccount} onChange={event => setNewAccount(event.target.value)} /></label><button type="button" className="advanced-toggle" onClick={() => setCreateAdvanced(value => !value)}><span>Дополнительно</span><span>{createAdvanced ? '−' : '+'}</span></button>{createAdvanced && ruleEditor(createRules, change => setCreateRules(value => ({ ...value, ...change })))}<button className="primary" type="submit">Создать пароль <ArrowRight size={16} /></button></form></div></div>}{totpSetup && <div className="overlay" role="presentation"><div className="modal glass"><button className="icon-button modal-close" title="Закрыть" onClick={() => setTotpSetup(null)}><X size={16} /></button><h2>Двухфакторная защита</h2><p className="muted">Добавьте этот аккаунт в приложение-аутентификатор, затем подтвердите код.</p><img className="totp-qr" src={totpSetup.qr_data} alt="QR-код для настройки двухфакторной защиты" /><code className="totp-secret">{totpSetup.secret}</code><div className="totp-uri"><code>{totpSetup.uri}</code><button className="icon-button" title="Скопировать URI для приложения-аутентификатора" onClick={() => navigator.clipboard?.writeText(totpSetup.uri).catch(() => undefined)}><Clipboard size={16} /></button></div><form onSubmit={event => { event.preventDefault(); confirmTOTP().catch(error => setError((error as Error).message)) }}><label>Код подтверждения<input autoFocus autoComplete="one-time-code" inputMode="numeric" value={totpCode} onChange={event => setTotpCode(event.target.value)} /></label><button className="primary" type="submit">Включить защиту <ShieldCheck size={16} /></button></form><p className="backup-title">Резервные коды сохраните у себя</p><code className="backup-codes">{totpSetup.backup_codes.join('\n')}</code></div></div>}{adminModal}</main>

}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
