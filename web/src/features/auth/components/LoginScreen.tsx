import React from 'react'
import { ArrowRight } from 'lucide-react'
import { masterPasswordScore } from '../hooks/passwordStrength'

interface LoginScreenProps {
  username: string
  master: string
  loading: boolean
  error: string
  onUsernameChange: (value: string) => void
  onMasterChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
  onToggleMode: () => void
}

export function LoginScreen({
  username,
  master,
  loading,
  error,
  onUsernameChange,
  onMasterChange,
  onSubmit,
  onToggleMode,
}: LoginScreenProps) {
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Вход</h1>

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
              autoComplete="current-password webauthn"
              value={master}
              onChange={(e) => onMasterChange(e.target.value)}
            />
          </label>

          <button className="primary" disabled={loading}>
            Войти <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error">{error}</p>}

        <button className="text-button" onClick={onToggleMode}>
          Есть приглашение? Создать аккаунт
        </button>
      </div>
    </main>
  )
}
