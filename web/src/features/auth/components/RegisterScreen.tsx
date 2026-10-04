import React from 'react'
import { ArrowRight } from 'lucide-react'
import { masterPasswordScore } from '../hooks/passwordStrength'

interface RegisterScreenProps {
  username: string
  master: string
  invite: string
  loading: boolean
  error: string
  onUsernameChange: (value: string) => void
  onMasterChange: (value: string) => void
  onInviteChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
  onToggleMode: () => void
}

export function RegisterScreen({
  username,
  master,
  invite,
  loading,
  error,
  onUsernameChange,
  onMasterChange,
  onInviteChange,
  onSubmit,
  onToggleMode,
}: RegisterScreenProps) {
  const score = masterPasswordScore(master)

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Регистрация</h1>
        <p>Создайте защищённый доступ.</p>

        <form onSubmit={onSubmit}>
          <label>
            Имя пользователя
            <input
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => onUsernameChange(e.target.value)}
            />
          </label>

          <label>
            Мастер-пароль
            <input
              type="password"
              autoComplete="new-password webauthn"
              value={master}
              onChange={(e) => onMasterChange(e.target.value)}
            />
            <span className="password-meter" aria-label="Надёжность пароля">
              <span style={{ width: `${score * 25}%` }} />
            </span>
          </label>

          <label>
            Приглашение
            <input
              value={invite}
              onChange={(e) => onInviteChange(e.target.value)}
              autoComplete="off"
            />
          </label>

          <button className="primary" disabled={loading}>
            Создать аккаунт <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error">{error}</p>}

        <button className="text-button" onClick={onToggleMode}>
          Вернуться ко входу
        </button>
      </div>
    </main>
  )
}
