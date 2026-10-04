import React from 'react'
import { ArrowRight } from 'lucide-react'

interface UnlockVaultScreenProps {
  username: string
  master: string
  loading: boolean
  error: string
  onMasterChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
}

export function UnlockVaultScreen({
  username,
  master,
  loading,
  error,
  onMasterChange,
  onSubmit,
}: UnlockVaultScreenProps) {
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Разблокируйте хранилище</h1>
        <p>Введите мастер-пароль для доступа к вашим паролям.</p>

        <form onSubmit={onSubmit}>
          <label>
            Имя пользователя
            <input
              autoComplete="username"
              value={username}
              disabled
              readOnly
            />
          </label>

          <label>
            Мастер-пароль
            <input
              autoFocus
              type="password"
              autoComplete="current-password webauthn"
              value={master}
              onChange={(e) => onMasterChange(e.target.value)}
            />
          </label>

          <button className="primary" disabled={loading}>
            Разблокировать <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error">{error}</p>}
      </div>
    </main>
  )
}
