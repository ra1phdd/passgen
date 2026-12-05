import React from 'react'
import { ArrowRight } from 'lucide-react'
import { useAuthFormValidation } from './useAuthFormValidation'

interface LoginScreenProps {
  username: string
  master: string
  loading: boolean
  ready?: boolean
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
  ready = true,
  error,
  onUsernameChange,
  onMasterChange,
  onSubmit,
  onToggleMode,
}: LoginScreenProps) {
  const form = useAuthFormValidation({
    username: username.trim() ? undefined : 'Введите имя пользователя.',
    password: master ? undefined : 'Введите мастер-пароль.',
  }, onSubmit)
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
        <h1>Вход</h1>

        <form onSubmit={form.onSubmit} noValidate aria-busy={loading}>
          <label>
            Имя пользователя
            <input
              name="username"
              {...form.fieldProps('username')}
              autoFocus
              autoComplete="username"
              value={username}
              disabled={loading || !ready}
              onChange={(e) => onUsernameChange(e.target.value)}
            />
            {form.errorFor('username') && <small id="username-error" className="field-error">{form.errorFor('username')}</small>}
          </label>

          <label>
            Мастер-пароль
            <input
              name="password"
              ref={passwordRef}
              {...form.fieldProps('password')}
              type="password"
              autoComplete="current-password webauthn"
              value={master}
              disabled={loading || !ready}
              onChange={(e) => onMasterChange(e.target.value)}
            />
            {form.errorFor('password') && <small id="password-error" className="field-error">{form.errorFor('password')}</small>}
          </label>

          <button className="primary" type="submit" disabled={loading || !ready}>
            {!ready ? 'Подготавливаем...' : loading ? 'Входим...' : 'Войти'} <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}

        <button className="text-button" onClick={onToggleMode} disabled={loading}>
          Есть приглашение? Создать аккаунт
        </button>
      </div>
    </main>
  )
}
