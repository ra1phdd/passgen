import React from 'react'
import { Plus, Clipboard, RefreshCw, X } from 'lucide-react'
import { useAdmin, type AdminTab } from '../hooks/useAdmin'
import type { User } from '../../../core/api/auth'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'

interface AdminModalProps {
  currentUser: User
  csrfToken: string
  onClose: () => void
  onCurrentSessionRevoked?: () => void
  onIssuingInvitation?: (pending: boolean) => void
}

function readAdminTab(): AdminTab {
  const route = window.history.state?.passgenRoute
  return route?.type === 'admin' && (route.tab === 'invitations' || route.tab === 'sessions') ? route.tab : 'users'
}

export function AdminModal({ currentUser, csrfToken, onClose, onCurrentSessionRevoked, onIssuingInvitation }: AdminModalProps) {
  const dialogRef = useFocusTrap<HTMLDivElement>()
  const [feedback, setFeedback] = React.useState<{ message: string; error: boolean } | null>(null)

  const handleSuccess = (message: string) => {
    setFeedback({ message, error: false })
  }

  const {
    users,
    invitations,
    sessions,
    inviteToken,
    activeTab,
    copied,
    list,
    creating,
    mutating,
    error,
    createInvitation,
    revokeInvitation,
    revokeSession,
    blockUser,
    deleteUser,
    switchTab,
    copyInviteToken,
  } = useAdmin(csrfToken, handleSuccess, readAdminTab())
  const loadList = list.load
  const loading = list.loading || (creating && (activeTab === 'users' || activeTab === 'invitations'))
  const refreshLabel = list.error ? 'Повторить загрузку' : 'Обновить список'

  React.useLayoutEffect(() => {
    onIssuingInvitation?.(creating)
    return () => onIssuingInvitation?.(false)
  }, [creating, onIssuingInvitation])

  const selectTab = (tab: AdminTab) => {
    setFeedback(null)
    const state = window.history.state
    if (state?.passgenRoute?.type === 'admin') {
      window.history.replaceState({ ...state, passgenRoute: { ...state.passgenRoute, tab } }, '')
    }
    void switchTab(tab)
  }

  const handleCopyInviteToken = async () => {
    try {
      await copyInviteToken()
    } catch {
      setFeedback({ message: 'Не удалось скопировать приглашение. Проверьте разрешение на доступ к буферу обмена.', error: true })
    }
  }

  React.useEffect(() => {
    void loadList()
  }, [loadList])

  // Close on Escape key
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) {
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [creating, onClose])

  return (
    <div className="overlay" role="presentation">
      <div
        ref={dialogRef}
        className="modal admin-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-modal-title"
      >
        <div className="modal-heading">
          <h2 id="admin-modal-title">Администрирование</h2>
          <div className="admin-heading-actions">
            <button
              className="icon-button"
              type="button"
              aria-label={refreshLabel}
              title={refreshLabel}
              disabled={list.loading || mutating || (!list.loaded && !list.error)}
              onClick={() => void (list.error ? list.retry() : list.load(true))}
            >
              <RefreshCw size={16} />
            </button>
            <button
              className="icon-button modal-close"
              type="button"
              aria-label="Закрыть администрирование"
              data-dialog-initial-focus
              disabled={creating}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <p className="muted">Управляйте пользователями, приглашениями и активными сессиями.</p>
        {error && <p className="error" role="alert">{error}</p>}
        {feedback && (!error || feedback.error) && <p className={feedback.error ? 'error' : 'muted'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}

        <div className="admin-tabs" role="group" aria-label="Разделы администрирования">
          <button
            type="button"
            className={activeTab === 'users' ? 'active' : ''}
            aria-pressed={activeTab === 'users'}
            onClick={() => selectTab('users')}
          >
            Пользователи
          </button>
          <button
            type="button"
            className={activeTab === 'invitations' ? 'active' : ''}
            aria-pressed={activeTab === 'invitations'}
            onClick={() => selectTab('invitations')}
          >
            Приглашения
          </button>
          <button
            type="button"
            className={activeTab === 'sessions' ? 'active' : ''}
            aria-pressed={activeTab === 'sessions'}
            disabled={creating}
            onClick={() => selectTab('sessions')}
          >
            Сессии
          </button>
        </div>

        {list.error && <p className="error" role="alert">Не удалось загрузить список. {list.error}</p>}
        {list.loaded && list.nextCursor && !list.error && (
          <div className="admin-pagination">
            <button type="button" className="text-button" onClick={() => void list.loadMore()} disabled={list.loading || mutating}>
              Загрузить ещё
            </button>
          </div>
        )}

        {creating && <p className="muted" role="status">Создаём приглашение. Дождитесь получения кода.</p>}
        {activeTab !== 'sessions' && (
          <>
            <button type="button" className="primary" onClick={createInvitation} disabled={mutating}>
              <Plus size={16} />
              Создать приглашение
            </button>
            {inviteToken && (
              <div className="invite-output">
                <code>{inviteToken}</code>
                <button
                  className="icon-button"
                  type="button"
                  title="Скопировать приглашение"
                  aria-label="Скопировать приглашение"
                  onClick={() => void handleCopyInviteToken()}
                >
                  <Clipboard size={16} />
                </button>
                {copied && <div className="copy-toast" role="status">Скопировано</div>}
              </div>
            )}
          </>
        )}

        {activeTab === 'users' && (
          <>
            {list.loading && <p className="muted" role="status">Загрузка...</p>}
            <div className="admin-list">
              {users.map((user) => (
                <div className="admin-row" key={user.id}>
                  <span>
                    <strong>{user.username}</strong>
                    <small className="admin-user-status">
                      {user.role} · {user.status}
                    </small>
                    {user.id === currentUser.id && <small className="admin-self-note">Свою учётную запись нельзя заблокировать или удалить</small>}
                  </span>
                  {user.id !== currentUser.id && (
                    <span>
                      <button className="text-button" onClick={() => blockUser(user)} disabled={loading || mutating}>
                        {user.status === 'active' ? 'Заблокировать' : 'Разблокировать'}
                      </button>
                      <button className="text-button danger-text" onClick={() => deleteUser(user)} disabled={loading || mutating}>
                        Удалить
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {activeTab === 'invitations' && (
          <div className="admin-list">
            {loading && <p className="muted" role="status">Загрузка...</p>}
            {!loading && list.loaded && !list.error && invitations.length === 0 && <p className="muted">Приглашений нет.</p>}
            {invitations.map((invitation) => (
              <div className="admin-row" key={invitation.id}>
                <span>
                  <strong>{invitation.id}</strong>
                  <small>{invitation.used ? 'Использовано' : `до ${new Date(invitation.expires_at).toLocaleString()}`}</small>
                </span>
                {!invitation.used && (
                  <button
                    type="button"
                    className="text-button danger-text"
                    onClick={() => {
                      if (window.confirm(`Отозвать приглашение ${invitation.id}? Этот код больше не позволит зарегистрироваться.`)) {
                        void revokeInvitation(invitation.id)
                      }
                    }}
                    disabled={loading || mutating}
                  >
                    Отозвать
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {activeTab === 'sessions' && (
          <div className="admin-list">
            {loading && <p className="muted" role="status">Загрузка...</p>}
            {!loading && list.loaded && !list.error && sessions.length === 0 && <p className="muted">Активных сессий нет.</p>}
            {sessions.map((session) => (
              <div className="admin-row" key={session.id}>
                <span>
                  <strong>{session.username || session.user_id}</strong>
                  {session.current && <small>Текущая сессия</small>}
                  <small>ID сессии: {session.id}</small>
                  <small>
                    последняя активность: {new Date(session.last_seen_at).toLocaleString()}
                  </small>
                </span>
                <button
                  className="text-button danger-text"
                  onClick={() => void revokeSession(session, onCurrentSessionRevoked)}
                  disabled={loading || mutating}
                >
                  Отозвать
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
