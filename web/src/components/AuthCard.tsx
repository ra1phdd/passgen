import React from 'react'
import { ArrowRight, LockKeyhole } from 'lucide-react'
import { Button, Input } from './components'

interface AuthCardProps {
  mode: 'login' | 'register' | 'setup'
  challenge: string
  username: string
  master: string
  invite: string
  totp: string
  loading: boolean
  error: string
  setupRequired: boolean
  onUsernameChange: (value: string) => void
  onMasterChange: (value: string) => void
  onInviteChange: (value: string) => void
  onTotpChange: (value: string) => void
  onSubmitLogin: (event: React.FormEvent) => void
  onSubmitTotp: (event: React.FormEvent) => void
  onModeToggle: () => void
  masterPasswordScore: (value: string) => number
}

export function AuthCard({
  mode,
  challenge,
  username,
  master,
  invite,
  totp,
  loading,
  error,
  setupRequired,
  onUsernameChange,
  onMasterChange,
  onInviteChange,
  onTotpChange,
  onSubmitLogin,
  onSubmitTotp,
  onModeToggle,
  masterPasswordScore
}: AuthCardProps) {
  const title = challenge
    ? 'Подтвердите вход'
    : mode === 'setup'
    ? 'Создайте администратора.'
    : mode === 'login'
    ? 'Ваши пароли. Только у вас.'
    : 'Создайте защищённый доступ.'

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>{title}</h1>
        <p>Данные расшифровываются только в этом браузере.</p>

        {challenge ? (
          <form onSubmit={onSubmitTotp}>
            <Input
              label="Код из приложения"
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              value={totp}
              onChange={(e) => onTotpChange(e.target.value)}
            />
            <Button variant="primary" disabled={loading}>
              Подтвердить <ArrowRight size={16} />
            </Button>
          </form>
        ) : (
          <form onSubmit={onSubmitLogin}>
            <Input
              label="Имя пользователя"
              autoComplete="username"
              value={username}
              onChange={(e) => onUsernameChange(e.target.value)}
            />

            <label>
              Мастер-пароль
              <input
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={master}
                onChange={(e) => onMasterChange(e.target.value)}
              />
              {mode !== 'login' && (
                <span className="password-meter" aria-label="Надёжность пароля">
                  <span style={{ width: `${masterPasswordScore(master) * 25}%` }} />
                </span>
              )}
            </label>

            {mode !== 'login' && (
              <Input
                label={mode === 'setup' ? 'Одноразовые данные из логгера' : 'Приглашение'}
                value={invite}
                onChange={(e) => onInviteChange(e.target.value)}
                autoComplete="one-time-code"
              />
            )}

            <Button variant="primary" disabled={loading}>
              {mode === 'login' ? 'Войти' : mode === 'setup' ? 'Создать администратора' : 'Создать аккаунт'}{' '}
              <ArrowRight size={16} />
            </Button>
          </form>
        )}

        {error && <p className="error">{error}</p>}

        {!challenge && !setupRequired && (
          <Button variant="text" onClick={onModeToggle}>
            {mode === 'login' ? 'Есть приглашение? Создать аккаунт' : 'Вернуться ко входу'}
          </Button>
        )}
      </div>
    </main>
  )
}
