import React from 'react'
import { ArrowRight } from 'lucide-react'

interface UnlockVaultScreenProps {
  username: string
  master: string
  loading: boolean
  ready?: boolean
  error: string
  onMasterChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
  onLogout: () => void
}

export function UnlockVaultScreen({
  username,
  master,
  loading,
  ready = true,
  error,
  onMasterChange,
  onSubmit,
  onLogout,
}: UnlockVaultScreenProps) {
  const passwordRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (error && !loading && ready) passwordRef.current?.focus()
  }, [error, loading, ready])

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Разблокируйте хранилище</h1>
        <p>Введите мастер-пароль для доступа к вашим паролям.</p>

        <form onSubmit={onSubmit} aria-busy={loading}>
          <label>
            Имя пользователя
            <input
              name="username"
              autoComplete="username"
              value={username}
              disabled
              readOnly
            />
          </label>

          <label>
            Мастер-пароль
            <input
              name="password"
              ref={passwordRef}
              required
              autoFocus
              type="password"
              autoComplete="current-password webauthn"
              value={master}
              disabled={loading || !ready}
              onChange={(e) => onMasterChange(e.target.value)}
            />
          </label>

          <button className="primary" type="submit" disabled={loading || !ready}>
            {!ready ? 'Подготавливаем...' : loading ? 'Разблокируем...' : 'Разблокировать'} <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="text-button" disabled={loading} onClick={onLogout}>Сменить аккаунт</button>
      </div>
    </main>
  )
}
