import React, { useState } from 'react'
import { Plus, Search, LogOut, Settings2, ShieldCheck, KeyRound, X, LoaderCircle, ArrowDownUp } from 'lucide-react'
import { VaultList } from './VaultList'
import { DetailPanel } from './DetailPanel'
import { CreatePasswordModal } from './CreatePasswordModal'
import { VaultTransferDialog } from './VaultTransferDialog'
import { openRecord, useVault, type VaultItem } from '../hooks/useVault'
import { vaultAPI } from '../../../core/api/vault'
import { buildVaultBackup, prepareVaultBackup } from '../transfer/vaultBackup'
import { filterImportDuplicates } from '../transfer/importDuplicates'
import { importSnapshotDigest, readImportSnapshot } from '../transfer/importSnapshot'
import { defaultRules as getDefaultRules, type PasswordRules } from '../../../generator'
import { useNotifications } from '../../../shared/hooks/useNotifications'
import { useToastContext } from '../../../shared/context/ToastContext'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'

const defaultRules = getDefaultRules()

type VaultRoute = { type: 'vault' } | { type: 'vault-item'; id: string }
type VaultPosition = { owner: string; key: string }
type RuleDraft = { revision: string; rules: PasswordRules }

function isExternalDialogRoute(type: unknown) {
  return type === 'admin' || type === 'totp-setup'
}

function readVaultRoute(owner: string): VaultRoute | null {
  const { passgenRoute, passgenVaultPosition: position } = window.history.state ?? {}
  const route = passgenRoute?.type === 'challenge' ? passgenRoute.returnTo : passgenRoute
  if (isExternalDialogRoute(route?.type)) return null
  if (route?.type === 'vault-item' && position?.owner === owner && typeof route.id === 'string') {
    return { type: 'vault-item', id: route.id }
  }
  return { type: 'vault' }
}

interface VaultScreenProps {
  user: {
    id: string
    username: string
    role: string
    totp_enabled: boolean
  }
  vaultKey: Uint8Array
  csrfToken: string
  onLogout: () => void
  isSessionCurrent?: () => boolean
  onStartTOTP: () => void
  totpSetupLoading?: boolean
  onOpenAdmin: () => void
}

export function VaultScreen({
  user,
  vaultKey,
  csrfToken,
  onLogout,
  isSessionCurrent,
  onStartTOTP,
  totpSetupLoading = false,
  onOpenAdmin,
}: VaultScreenProps) {
  const toast = useToastContext()
  const {
    items,
    filtered,
    selected,
    setSelected,
    query,
    setQuery,
    error,
    setError,
    loading,
    loadError,
    loadVault,
    unreadableCount,
    unconfirmedCreate,
    createNotice,
    recovery,
    retryingCreate,
    retryRecoveredCreate,
    acknowledgeLostCreate,
    createItem,
    updateItem,
    deleteItem,
  } = useVault(vaultKey, user.id, csrfToken, isSessionCurrent)

  // Show TOTP reminder and PWA prompt
  useNotifications({
    showTotpReminder: !user.totp_enabled,
    onSetupTotp: onStartTOTP,
    showPwaPrompt: true,
  })

  const [createOpen, setCreateOpen] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [recoveryError, setRecoveryError] = useState('')
  const [createId, setCreateId] = useState<string | null>(null)
  const createIdRef = React.useRef<string | null>(null)
  const createRequestPosition = React.useRef<{ passgenVaultDialog: { type: 'create'; id: string } } | null>(null)
  const createTriggerRef = React.useRef<HTMLButtonElement>(null)
  const primaryCreateRef = React.useRef<HTMLButtonElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const detailRef = React.useRef<HTMLDivElement>(null)
  const revealDetails = React.useRef(false)
  const [drafts, setDrafts] = useState<Map<string, RuleDraft>>(() => new Map())
  const draft = selected ? drafts.get(selected.id) : undefined
  const rules = (draft?.revision === selected?.revision ? draft?.rules : undefined) ?? selected?.rules ?? defaultRules
  const [pendingDelete, setPendingDelete] = useState<VaultItem | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const deletingRef = React.useRef(false)
  const deleteTriggerRef = React.useRef<HTMLElement>(null)
  const deletePositionRef = React.useRef<{ passgenVaultDialog: { type: 'delete'; id: string } } | null>(null)
  const [savingRules, setSavingRules] = useState(false)
  const savingRulesRef = React.useRef(false)
  const deleteDialogRef = useFocusTrap<HTMLDivElement>(!!pendingDelete, deleteTriggerRef)
  const queriesByPosition = React.useRef(new Map<string, string>())
  const [route, setRoute] = useState(() => readVaultRoute(user.id))
  const isVaultDialogBlocked = () => totpSetupLoading || isExternalDialogRoute(window.history.state?.passgenRoute?.type)
  const vaultDialogBlocked = isVaultDialogBlocked()
  const incomplete = !!loadError || unreadableCount > 0
  const createDisabled = loading || vaultDialogBlocked || !!recovery || (incomplete && !unconfirmedCreate)
  const transferDisabled = loading || incomplete || !!recovery || unconfirmedCreate || vaultDialogBlocked || createOpen || !!pendingDelete || savingRules

  function transferScope(signal: AbortSignal) {
    const isCurrent = () => !signal.aborted && (isSessionCurrent?.() ?? true)
    if (!isCurrent()) throw new Error('Сеанс завершён. Откройте хранилище снова.')
    return { vaultKey, userID: user.id, isCurrent }
  }

  function downloadFile(blob: Blob, filename: string, signal: AbortSignal) {
    transferScope(signal)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    try { link.click() } finally {
      link.remove()
      // The browser may start reading the URL after the click handler returns.
      setTimeout(() => URL.revokeObjectURL(url), 1_000)
    }
  }

  const writeVaultRoute = (next: VaultRoute, replace = false) => {
    const position: VaultPosition = { owner: user.id, key: crypto.randomUUID() }
    const state = { passgenRoute: next, passgenVaultPosition: position }
    if (replace) window.history.replaceState(state, '')
    else window.history.pushState(state, '')
    return position.key
  }

  const changeQuery = (value: string) => {
    let position: VaultPosition | undefined = window.history.state?.passgenVaultPosition
    if (position?.owner !== user.id) {
      position = { owner: user.id, key: crypto.randomUUID() }
      window.history.replaceState({ ...window.history.state, passgenVaultPosition: position }, '', window.location.href)
    }
    if (value) queriesByPosition.current.set(position.key, value)
    else queriesByPosition.current.delete(position.key)
    setQuery(value)
  }

  const rulesChanged =
    selected &&
    (selected.rules.length !== rules.length ||
      selected.rules.digits !== rules.digits ||
      selected.rules.symbols !== rules.symbols)

  const confirmDiscardRules = () =>
    !rulesChanged || window.confirm('Есть несохранённые изменения правил. Отменить их?')

  const clearDraft = (id: string, submitted?: PasswordRules) => {
    setDrafts((current) => {
      if (!current.has(id) || (submitted && current.get(id)?.rules !== submitted)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }

  const changeRules = (change: Partial<PasswordRules>) => {
    if (!selected) return
    setDrafts((current) => {
      const previous = current.get(selected.id)
      return new Map(current).set(selected.id, {
        revision: selected.revision,
        rules: { ...(previous?.revision === selected.revision ? previous.rules : selected.rules), ...change },
      })
    })
  }

  const openItem = (item: VaultItem, replace = false) => {
    const next: VaultRoute = { type: 'vault-item', id: item.id }
    const key = writeVaultRoute(next, replace)
    if (query) queriesByPosition.current.set(key, query)
    setRoute(next)
    setSelected(item)
  }

  const selectItem = (item: VaultItem, reveal = false) => {
    const revealOnNarrowScreen = reveal && window.matchMedia('(max-width: 768px)').matches
    if (item.id === selected?.id) {
      if (revealOnNarrowScreen) detailRef.current?.scrollIntoView()
      return true
    }
    if (!confirmDiscardRules()) return false
    if (selected) clearDraft(selected.id)
    revealDetails.current = revealOnNarrowScreen
    openItem(item)
    return true
  }

  React.useEffect(() => {
    if (revealDetails.current) {
      revealDetails.current = false
      detailRef.current?.scrollIntoView()
    }
  }, [selected?.id])

  const clearSelection = () => {
    if (!selected && !query) return
    if (!confirmDiscardRules()) return
    if (selected) clearDraft(selected.id)
    const next: VaultRoute = { type: 'vault' }
    writeVaultRoute(next)
    setRoute(next)
    setSelected(null)
    setQuery('')
  }

  React.useEffect(() => {
    const applyHistoryPosition = () => {
      const { passgenVaultDialog: dialog, passgenVaultPosition: position } = window.history.state ?? {}
      const deletePosition = deletePositionRef.current
      if (deletingRef.current && deletePosition) {
        // Keep the request and its eventual error in the original dialog.
        if (dialog?.id !== deletePosition.passgenVaultDialog.id) window.history.pushState(deletePosition, '')
        return
      }
      const createPosition = createRequestPosition.current
      if (createPosition) {
        if (dialog?.id !== createPosition.passgenVaultDialog.id) window.history.pushState(createPosition, '')
        return
      }
      setCreateOpen(!!createIdRef.current && dialog?.type === 'create' && dialog.id === createIdRef.current)
      deletePositionRef.current = null
      setPendingDelete(null)
      setDeleteError('')
      const next = readVaultRoute(user.id)
      if (!next) return
      setQuery(position?.owner === user.id ? queriesByPosition.current.get(position.key) ?? '' : '')
      setRoute(next)
    }

    window.addEventListener('popstate', applyHistoryPosition)
    return () => window.removeEventListener('popstate', applyHistoryPosition)
  }, [setQuery, user.id])

  React.useEffect(() => {
    if (!route || loading) return
    const item = route.type === 'vault-item' ? items.find((candidate) => candidate.id === route.id) : null
    if (item?.id !== selected?.id) setSelected(item ?? null)
  }, [items, loading, route, selected?.id, setSelected])

  const openCreate = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (createDisabled || isVaultDialogBlocked() || deletePositionRef.current || createRequestPosition.current || createOpen) return
    const id = crypto.randomUUID()
    createTriggerRef.current = event.currentTarget
    createIdRef.current = id
    setCreateId(id)
    window.history.pushState({ ...window.history.state, passgenVaultDialog: { type: 'create', id } }, '')
    setCreateOpen(true)
  }

  const closeCreate = () => {
    if (createRequestPosition.current) return
    createIdRef.current = null
    setCreateId(null)
    setCreateOpen(false)
    if (window.history.state?.passgenVaultDialog?.type === 'create') window.history.back()
  }

  const handleCreate = async (domain: string, account: string, itemRules: PasswordRules) => {
    const id = createIdRef.current
    if (!id || window.history.state?.passgenVaultDialog?.id !== id || isVaultDialogBlocked() || createRequestPosition.current) return
    createRequestPosition.current = window.history.state
    try {
      const { item, error } = await createItem(domain, account, itemRules)
      if (isSessionCurrent?.() === false) return
      if (item) {
        if (createTriggerRef.current?.closest('.empty')) createTriggerRef.current = primaryCreateRef.current
        if (window.history.state?.passgenVaultDialog?.id === id) openItem(item, true)
        createIdRef.current = null
        setCreateId(null)
        setCreateOpen(false)
        toast.success('Запись создана', {
          message: `Пароль для ${item.domain} готов к генерации`,
          duration: 4000,
        })
      }
      return error
    } finally {
      createRequestPosition.current = null
    }
  }

  const handleRetryCreate = async () => {
    if (isVaultDialogBlocked() || deletePositionRef.current || createRequestPosition.current) return
    setRecoveryError('')
    const { item, error } = await retryRecoveredCreate()
    if (isSessionCurrent?.() === false) return
    if (error) setRecoveryError(error)
    if (item) toast.success('Запись создана')
  }

  const handleSaveRules = async () => {
    if (!selected || !rulesChanged || savingRulesRef.current || deletePositionRef.current || deletingRef.current) return

    savingRulesRef.current = true
    setSavingRules(true)
    try {
      const updated = await updateItem({ ...selected, rules })
      if (updated) {
        clearDraft(updated.id, rules)
        toast.success('Правила обновлены', {
          message: 'Новый пароль будет сгенерирован с новыми правилами',
          duration: 4000,
        })
      }
    } finally {
      savingRulesRef.current = false
      setSavingRules(false)
    }
  }

  const openDelete = () => {
    if (!selected || deletingRef.current || savingRulesRef.current || isVaultDialogBlocked()) return
    const id = crypto.randomUUID()
    const position = { ...window.history.state, passgenVaultDialog: { type: 'delete' as const, id } }
    deletePositionRef.current = position
    deleteTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.history.pushState(position, '')
    setDeleteError('')
    setPendingDelete(selected)
  }

  const handleDelete = async () => {
    if (!pendingDelete || deletingRef.current) return
    const target = pendingDelete
    const position = deletePositionRef.current
    deletingRef.current = true
    setDeleting(true)
    setDeleteError('')
    try {
      const error = await deleteItem(target)
      const currentDialog = position !== null && position === deletePositionRef.current
        && window.history.state?.passgenVaultDialog?.id === position.passgenVaultDialog.id
      if (error) {
        if (currentDialog) setDeleteError(error)
        return
      }

      if (currentDialog) {
        deleteTriggerRef.current = searchRef.current
        window.history.back()
      }
      clearDraft(target.id)
      setPendingDelete(null)
      toast.success('Запись удалена', {
        message: `${target.domain} удалён из хранилища`,
        duration: 3000,
      })
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  const handleCancelDelete = () => {
    if (!deletingRef.current && window.history.state?.passgenVaultDialog?.type === 'delete') {
      window.history.back()
    }
  }

  const handleGenerate = async () => {
    // Generate is handled by DetailPanel via usePasswordGeneration
  }

  const selectedOutsideFilter = !!selected && !filtered.some((item) => item.id === selected.id)
  const noMatches = !loading && !incomplete && filtered.length === 0 && !!query.trim()

  // Close delete confirmation dialog on Escape
  React.useEffect(() => {
    if (!pendingDelete) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCancelDelete()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [pendingDelete])

  return (
    <main className="app-shell">
      <header className="topbar">
        <div
          className="brand"
          role="button"
          tabIndex={0}
          onClick={clearSelection}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              clearSelection()
            }
          }}
        >
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <div className="top-actions">
          <span className="user-chip" title={user.username}>{user.username}</span>
          <button type="button" className="icon-button" title="Импорт и экспорт" aria-label="Импорт и экспорт"
            disabled={transferDisabled} onClick={() => setTransferOpen(true)}>
            <ArrowDownUp size={17} />
          </button>
          {!user.totp_enabled && (
            <button className="icon-button totp-setup-action" title="Настроить TOTP" aria-label="Настроить TOTP" onClick={onStartTOTP} disabled={totpSetupLoading}>
              {totpSetupLoading ? (
                <><LoaderCircle className="totp-setup-spinner" size={17} aria-hidden="true" /><span>Загрузка 2FA…</span></>
              ) : <ShieldCheck size={17} />}
            </button>
          )}
          {user.role === 'admin' && user.totp_enabled && (
            <button className="icon-button" title="Администрирование" aria-label="Администрирование" onClick={onOpenAdmin}>
              <Settings2 size={17} />
            </button>
          )}
          <button className="icon-button" title="Выйти" aria-label="Выйти" onClick={onLogout}>
            <LogOut size={17} />
          </button>
        </div>
      </header>

      <section className="workspace" aria-labelledby="vault-title">
        <h1 className="vault-title" id="vault-title" tabIndex={-1}>Хранилище</h1>
        <div className="toolbar">
          <label className="search">
            <Search size={16} />
            <input
              ref={searchRef}
              aria-label="Поиск"
              placeholder="Поиск"
              value={query}
              onChange={(e) => changeQuery(e.target.value)}
            />
          </label>
          <button type="button" className="primary create-button" ref={primaryCreateRef} onClick={openCreate} disabled={createDisabled}>
            <Plus size={17} />
            Создать
          </button>
        </div>

        {error && (
          <div className="notice" role="alert">
            <span className="error">{error}</span>
            <button className="icon-button" onClick={() => setError('')} title="Закрыть" aria-label="Закрыть сообщение об ошибке">
              <X size={15} />
            </button>
          </div>
        )}

        {(loadError || unreadableCount > 0) && (
          <div className="notice" role="alert">
            <span className="error">{loadError || `Не удалось прочитать записей: ${unreadableCount}. Поиск охватывает только доступные записи.`}</span>
            <button type="button" className="secondary" disabled={loading} onClick={() => void loadVault()}>Повторить загрузку</button>
          </div>
        )}

        {unconfirmedCreate && !recovery && !createOpen && (
          <div className="notice" role="status">Создание записи не подтверждено. Откройте создание и повторите отправку с исходными данными.</div>
        )}
        {createNotice && <div className="notice" role="status">{createNotice}</div>}
        {recoveryError && <div className="notice" role="alert">{recoveryError}</div>}
        {recovery === 'pending' && !loading && (
          <div className="notice">
            <span role="status">Создание предыдущей записи не подтверждено. Повтор отправит тот же запрос.</span>
            {!incomplete && (
              <button type="button" className="secondary" disabled={retryingCreate || vaultDialogBlocked} onClick={handleRetryCreate}>
                {retryingCreate ? 'Проверяем отправку…' : 'Повторить отправку'}
              </button>
            )}
          </div>
        )}
        {(recovery === 'invalid' || recovery === 'unavailable') && (
          <div className="notice">
            <span role="alert">Не удалось восстановить отправку. Проверьте список: предыдущая запись могла сохраниться.</span>
            {recovery === 'invalid' && !loading && !incomplete && (
              <button type="button" className="secondary" disabled={vaultDialogBlocked} onClick={acknowledgeLostCreate}>
                Сбросить после проверки списка
              </button>
            )}
            {recovery === 'unavailable' && <p>Разрешите хранение данных для сайта и обновите страницу.</p>}
          </div>
        )}

        <div className="vault-search-status" role="status">{noMatches ? 'Не найдено. Измените запрос.' : ''}</div>
        {filtered.length === 0 && !selected ? (
          <div className="empty">
            <KeyRound size={28} />
            <h2>{loading ? 'Загрузка...' : loadError ? 'Ошибка загрузки' : unreadableCount ? 'Нет доступных записей' : noMatches ? 'Не найдено' : 'Пусто'}</h2>
            <p>{loading ? 'Расшифровка записей...' : incomplete ? 'Повторите попытку.' : noMatches ? 'Измените запрос.' : recovery ? '' : 'Создайте первую запись.'}</p>
            {!noMatches && !loading && !incomplete && !recovery && (
              <button className="primary" onClick={openCreate} disabled={createDisabled}>
                <Plus size={17} />
                Создать
              </button>
            )}
          </div>
        ) : (
          <div className="content-grid">
            {filtered.length > 0 ? (
              <VaultList key={query.trim()} items={filtered} selectedId={selected?.id ?? null} onSelect={selectItem} />
            ) : <div className="empty"><p>{noMatches ? 'Не найдено. Измените запрос.' : 'Среди доступных записей совпадений нет.'}</p></div>}
            <div className="vault-detail" ref={detailRef}>
              {selectedOutsideFilter && (
                <div className="muted vault-filter-notice">
                  <p role="status">Открытая запись вне фильтра.</p>
                  <button className="secondary" type="button" onClick={() => changeQuery('')}>Очистить поиск</button>
                </div>
              )}
              <DetailPanel
                selected={selected}
                vaultKey={vaultKey}
                rules={rules}
                onRulesChange={changeRules}
                onSaveRules={handleSaveRules}
                savingRules={savingRules}
                onDelete={openDelete}
                deleteDisabled={vaultDialogBlocked || savingRules}
                onGenerate={handleGenerate}
                rulesChanged={!!rulesChanged}
              />
            </div>
          </div>
        )}
      </section>

      {transferOpen && !vaultDialogBlocked && (
        <VaultTransferDialog onClose={() => setTransferOpen(false)}
          entries={items.map(({ id, domain, account, savedPassword }) => ({ id, domain, account, saved: savedPassword !== undefined }))}
          exportPasswords={async ({ selectedIds, ...options }, signal) => {
            const scope = transferScope(signal)
            const { buildPasswordExport } = await import('../transfer/passwordExport')
            const file = await buildPasswordExport({ ...options, ...scope, entries: items.filter(item => selectedIds.has(item.id)) })
            downloadFile(file.blob, file.filename, signal)
          }}
          exportBackup={async (selectedIds, signal) => {
            const { blob, recoveryKey } = await buildVaultBackup({ ...transferScope(signal), entries: items.filter(item => selectedIds.has(item.id)) })
            downloadFile(blob, 'passgen-vault.passgen', signal)
            return recoveryKey
          }}
          prepareImport={async ({ file, recoveryKey }, previewSignal) => {
            const prepared = await prepareVaultBackup({ ...transferScope(previewSignal), blob: file, recoveryKey })
            return {
              entries: prepared.entries,
              commit: async ({ master, selectedIds }, signal) => {
                const scope = transferScope(signal)
                const incoming = await prepared.materialize(selectedIds, scope.isCurrent)
                const live = await readImportSnapshot(signal)
                const existing = []
                for (const row of live) {
                  transferScope(signal)
                  const item = await openRecord(vaultKey, user.id, row)
                  if (!item) throw new Error('Некоторые записи недоступны. Нельзя надёжно проверить дубликаты.')
                  existing.push({ ...item, saved: item.savedPassword !== undefined })
                }
                const { rows, duplicates } = await filterImportDuplicates({ ...scope, incoming, existing })
                const snapshot = await importSnapshotDigest(live)
                const { confirmVaultMaster } = await import('../../auth/hooks/confirmVaultMaster')
                const proof = await confirmVaultMaster({ ...transferScope(signal), master, username: user.username, csrfToken })
                transferScope(signal)
                try {
                  return { ...await vaultAPI.importItems(rows, { csrf: csrfToken, proof, signal, snapshot }), duplicates }
                } catch (failure) {
                  if (failure instanceof Error && 'code' in failure && failure.code === 'vault_import_snapshot_changed') {
                    throw new Error('Хранилище изменилось во время проверки. Повторите импорт, чтобы заново проверить дубликаты.')
                  }
                  throw failure
                } finally {
                  if (scope.isCurrent()) await loadVault()
                }
              },
            }
          }} />
      )}

      {createId && (
        <CreatePasswordModal
          key={createId}
          open={createOpen && !vaultDialogBlocked}
          restoreFocus={createTriggerRef}
          onClose={closeCreate}
          onCreate={handleCreate}
        />
      )}

      {pendingDelete && (
        <div className="overlay" role="presentation">
          <div
            ref={deleteDialogRef}
            className="modal delete-confirm-modal"
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="delete-confirm-title"
            aria-describedby="delete-confirm-description"
          >
            <h2 id="delete-confirm-title">Удалить запись?</h2>
            <p className="muted" id="delete-confirm-description">
              Будет удалена запись <strong>{pendingDelete.domain}</strong> — <strong>{pendingDelete.account}</strong>.
            </p>
            {deleteError && <p className="notice" role="alert">{deleteError}</p>}
            <div className="delete-confirm-actions">
              <button
                type="button"
                className="secondary"
                onClick={handleCancelDelete}
                disabled={deleting}
              >
                Отмена
              </button>
              <button type="button" className="primary" onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Удаляем...' : 'Удалить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
