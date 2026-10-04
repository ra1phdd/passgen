import React from 'react'
import { Plus, Clipboard, X } from 'lucide-react'
import { useAdmin } from '../hooks/useAdmin'
import type { User } from '../../../core/api/auth'
import { useToastContext } from '../../../shared/context/ToastContext'

interface AdminModalProps {
  currentUser: User
  csrfToken: string
  onClose: () => void
}

export function AdminModal({ currentUser, csrfToken, onClose }: AdminModalProps) {
  const toast = useToastContext()

  const handleSuccess = (message: string) => {
    toast.success(message, { duration: 4000 })
  }

  const {
    users,
    invitations,
    sessions,
    inviteToken,
    setInviteToken,
    activeTab,
    copied,
    loading,
    createInvitation,
    revokeInvitation,
    revokeSession,
    blockUser,
    deleteUser,
    switchTab,
    loadUsers,
    copyInviteToken,
  } = useAdmin(csrfToken, handleSuccess)

  React.useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  // Close on Escape key
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div className="overlay" role="presentation">
      <div className="modal admin-modal">
        <button className="icon-button modal-close" title="Закрыть" onClick={onClose}>
          <X size={16} />
        </button>
        <h2>Администрирование</h2>
        <p className="muted">Управляйте пользователями, приглашениями и активными сессиями.</p>

        <div className="admin-tabs">
          <button
            className={activeTab === 'users' ? 'active' : ''}
            onClick={() => switchTab('users')}
          >
            Пользователи
          </button>
          <button
            className={activeTab === 'invitations' ? 'active' : ''}
            onClick={() => switchTab('invitations')}
          >
            Приглашения
          </button>
          <button
            className={activeTab === 'sessions' ? 'active' : ''}
            onClick={() => switchTab('sessions')}
          >
            Сессии
          </button>
        </div>

        {activeTab === 'users' && (
          <>
            <button className="primary" onClick={createInvitation} disabled={loading}>
              <Plus size={16} />
              Создать приглашение
            </button>
            {inviteToken && (
              <div className="invite-output">
                <code>{inviteToken}</code>
                <button
                  className="icon-button"
                  title="Скопировать приглашение"
                  onClick={copyInviteToken}
                >
                  <Clipboard size={16} />
                </button>
                {copied && <div className="copy-toast">Скопировано</div>}
              </div>
            )}
            <div className="admin-list">
              {users.map((user) => (
                <div className="admin-row" key={user.id}>
                  <span>
                    <strong>{user.username}</strong>
                    <small>
                      {user.role} · {user.status}
                    </small>
                  </span>
                  <span>
                    <button className="text-button" onClick={() => blockUser(user)}>
                      {user.status === 'active' ? 'Заблокировать' : 'Разблокировать'}
                    </button>
                    {user.id !== currentUser.id && (
                      <button className="text-button danger-text" onClick={() => deleteUser(user)}>
                        Удалить
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}

        {activeTab === 'invitations' && (
          <div className="admin-list">
            {invitations.length === 0 && <p className="muted">Приглашений нет.</p>}
            {invitations.map((invitation) => (
              <div className="admin-row" key={invitation.id}>
                <span>
                  <strong>{invitation.id}</strong>
                  <small>до {new Date(invitation.expires_at).toLocaleString()}</small>
                </span>
                <button
                  className="text-button danger-text"
                  onClick={() => revokeInvitation(invitation.id)}
                >
                  Отозвать
                </button>
              </div>
            ))}
          </div>
        )}

        {activeTab === 'sessions' && (
          <div className="admin-list">
            {sessions.length === 0 && <p className="muted">Активных сессий нет.</p>}
            {sessions.map((session) => (
              <div className="admin-row" key={session.id}>
                <span>
                  <strong>{session.user_id}</strong>
                  <small>
                    последняя активность: {new Date(session.last_seen_at).toLocaleString()}
                  </small>
                </span>
                <button
                  className="text-button danger-text"
                  onClick={() => revokeSession(session.id)}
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
