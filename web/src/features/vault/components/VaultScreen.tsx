import React, { useState } from 'react'
import { Plus, Search, LogOut, Settings2, ShieldCheck, KeyRound, X } from 'lucide-react'
import { VaultList } from './VaultList'
import { DetailPanel } from './DetailPanel'
import { CreatePasswordModal } from './CreatePasswordModal'
import { useVault, type VaultItem } from '../hooks/useVault'
import { defaultRules as getDefaultRules, type PasswordRules } from '../../../generator'
import { useNotifications } from '../../../shared/hooks/useNotifications'
import { useToastContext } from '../../../shared/context/ToastContext'

const defaultRules = getDefaultRules()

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
  onStartTOTP: () => void
  onOpenAdmin: () => void
}

export function VaultScreen({
  user,
  vaultKey,
  csrfToken,
  onLogout,
  onStartTOTP,
  onOpenAdmin,
}: VaultScreenProps) {
  const toast = useToastContext()
  const {
    filtered,
    selected,
    setSelected,
    query,
    setQuery,
    error,
    setError,
    loading,
    createItem,
    updateItem,
    deleteItem,
  } = useVault(vaultKey, user.id, csrfToken)

  // Show TOTP reminder and PWA prompt
  useNotifications({
    showTotpReminder: !user.totp_enabled,
    onSetupTotp: onStartTOTP,
    showPwaPrompt: true,
  })

  const [createOpen, setCreateOpen] = useState(false)
  const [rules, setRules] = useState<PasswordRules>(defaultRules)
  const [pendingDelete, setPendingDelete] = useState<VaultItem | null>(null)

  const rulesChanged =
    selected &&
    (selected.rules.length !== rules.length ||
      selected.rules.digits !== rules.digits ||
      selected.rules.symbols !== rules.symbols)

  const handleCreate = async (domain: string, account: string, itemRules: PasswordRules) => {
    const item = await createItem(domain, account, itemRules)
    if (item) {
      setCreateOpen(false)
      setError('') // Clear any previous errors when successfully created
      toast.success('Запись создана', {
        message: `Пароль для ${domain} готов к генерации`,
        duration: 4000,
      })
    }
  }

  const handleSaveRules = async () => {
    if (!selected || !rulesChanged) return
    const updated = await updateItem({ ...selected, rules })
    if (updated) {
      // Trigger password regeneration after rules are saved
      setSelected(updated)
      setRules(updated.rules)
      toast.success('Правила обновлены', {
        message: 'Новый пароль будет сгенерирован с новыми правилами',
        duration: 4000,
      })
    }
  }

  const handleDelete = async () => {
    if (!pendingDelete) return
    const domain = pendingDelete.domain
    await deleteItem(pendingDelete)
    setPendingDelete(null)
    toast.success('Запись удалена', {
      message: `${domain} удалён из хранилища`,
      duration: 3000,
    })
  }

  const handleGenerate = async () => {
    // Generate is handled by DetailPanel via usePasswordGeneration
  }

  // Close delete confirmation dialog on Escape
  React.useEffect(() => {
    if (!pendingDelete) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingDelete(null)
      }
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
          onClick={() => {
            setSelected(null)
            setQuery('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setSelected(null)
              setQuery('')
            }
          }}
        >
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <div className="top-actions">
          <span className="user-chip">{user.username}</span>
          {!user.totp_enabled && (
            <button className="icon-button" title="Настроить TOTP" onClick={onStartTOTP}>
              <ShieldCheck size={17} />
            </button>
          )}
          {user.role === 'admin' && user.totp_enabled && (
            <button className="icon-button" title="Администрирование" onClick={onOpenAdmin}>
              <Settings2 size={17} />
            </button>
          )}
          <button className="icon-button" title="Выйти" onClick={onLogout}>
            <LogOut size={17} />
          </button>
        </div>
      </header>

      <section className="workspace">
        <div className="intro">
          <div>
            <h1>Хранилище</h1>
            <p></p>
          </div>
          <button className="primary create-button" onClick={() => setCreateOpen(true)}>
            <Plus size={17} />
            Создать
          </button>
        </div>

        {error && (
          <div className="notice">
            <span className="error">{error}</span>
            <button className="icon-button" onClick={() => setError('')} title="Закрыть">
              <X size={15} />
            </button>
          </div>
        )}

        <div className="toolbar">
          <label className="search">
            <Search size={16} />
            <input
              aria-label="Поиск"
              placeholder="Поиск"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">
            <KeyRound size={28} />
            <h2>{loading ? 'Загрузка...' : query ? 'Не найдено' : 'Пусто'}</h2>
            <p>{loading ? 'Расшифровка записей...' : query ? 'Измените запрос.' : 'Создайте первую запись.'}</p>
            {!query && !loading && (
              <button className="primary" onClick={() => setCreateOpen(true)}>
                <Plus size={17} />
                Создать
              </button>
            )}
          </div>
        ) : (
          <div className="content-grid">
            <VaultList
              items={filtered}
              selectedId={selected?.id || null}
              onSelect={(item) => {
                setSelected(item)
                setRules(item.rules)
              }}
            />
            <DetailPanel
              selected={selected}
              vaultKey={vaultKey}
              rules={rules}
              onRulesChange={(change) => setRules({ ...rules, ...change })}
              onSaveRules={handleSaveRules}
              onDelete={() => setPendingDelete(selected)}
              onGenerate={handleGenerate}
              rulesChanged={!!rulesChanged}
            />
          </div>
        )}
      </section>

      {createOpen && (
        <CreatePasswordModal
          onClose={() => setCreateOpen(false)}
          onCreate={handleCreate}
          error={error}
          onClearError={() => setError('')}
        />
      )}

      {pendingDelete && (
        <div className="overlay" role="presentation">
          <div className="modal delete-confirm-modal" role="dialog" aria-modal="true">
            <h2>Удалить запись?</h2>
            <p className="muted">Вы точно хотите удалить эту запись?</p>
            <div className="delete-confirm-actions">
              <button type="button" className="secondary" onClick={() => setPendingDelete(null)}>
                Нет
              </button>
              <button type="button" className="primary" onClick={handleDelete}>
                Да
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
