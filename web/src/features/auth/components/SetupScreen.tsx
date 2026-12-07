import React from 'react'
import { ArrowRight } from 'lucide-react'
import { masterPasswordHint, masterPasswordScore, newMasterPasswordError, usernameHint } from '../hooks/passwordStrength'
import { useAuthFormValidation } from './useAuthFormValidation'

interface SetupScreenProps {
  username: string
  master: string
  invite: string
  loading: boolean
  ready?: boolean
  error: string
  onUsernameChange: (value: string) => void
  onMasterChange: (value: string) => void
  onInviteChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
}

export function SetupScreen({
  username,
  master,
  invite,
  loading,
  ready = true,
  error,
  onUsernameChange,
  onMasterChange,
  onInviteChange,
  onSubmit,
}: SetupScreenProps) {
  const score = masterPasswordScore(master)
  const form = useAuthFormValidation({
    username: !username.trim() ? 'Введите имя пользователя.' : !/^[a-zA-Z0-9_-]{3,32}$/.test(username.trim()) ? usernameHint : undefined,
    password: newMasterPasswordError(master),
    token: invite.trim() ? undefined : 'Введите токен настройки.',
  }, onSubmit)

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Создайте администратора</h1>
        <p>Данные расшифровываются только в этом браузере.</p>

        <form onSubmit={form.onSubmit} noValidate aria-busy={loading}>
          <label>
            Имя пользователя
            <input
              name="username"
              {...form.fieldProps('username', 'username-hint')}
              autoFocus
              autoComplete="username"
              value={username}
              disabled={loading || !ready}
              onChange={(e) => onUsernameChange(e.target.value)}
            />
            <small id="username-hint" className="field-hint">{usernameHint}</small>
            {form.errorFor('username') && <small id="username-error" className="field-error">{form.errorFor('username')}</small>}
          </label>

          <label>
            Мастер-пароль
            <input
              name="password"
              {...form.fieldProps('password', 'password-hint')}
              type="password"
              autoComplete="new-password webauthn"
              value={master}
              disabled={loading || !ready}
              onChange={(e) => onMasterChange(e.target.value)}
            />
            <span
              className="password-meter"
              role="progressbar"
              aria-label="Надёжность пароля"
              aria-valuemin={0}
              aria-valuemax={4}
              aria-valuenow={score}
              aria-valuetext={`Уровень ${score} из 4`}
            >
              <span style={{ width: `${score * 25}%` }} />
            </span>
            <small id="password-hint" className="field-hint">{masterPasswordHint}</small>
            {form.errorFor('password') && <small id="password-error" className="field-error">{form.errorFor('password')}</small>}
          </label>

          <label>
            Токен
            <input
              name="token"
              {...form.fieldProps('token', 'token-hint')}
              value={invite}
              disabled={loading || !ready}
              onChange={(e) => onInviteChange(e.target.value)}
              autoComplete="off"
            />
            <small id="token-hint" className="field-hint">
              Одноразовый токен настройки доступен в защищённом журнале сервера. Если токен истёк или его нет в журнале, обратитесь к оператору.
              Если вы оператор и настройка ещё не завершена, перезапустите Passgen с той же базой данных и прежними ключами;
              убедитесь, что журнал принимает предупреждения (<code>PASSGEN_LOG_LEVEL=warn</code>), и возьмите новый токен из журнала запуска.
              Не пересылайте токен в чатах и не публикуйте его.
            </small>
            {form.errorFor('token') && <small id="token-error" className="field-error">{form.errorFor('token')}</small>}
          </label>

          <button className="primary" type="submit" disabled={loading || !ready}>
            {!ready ? 'Подготавливаем...' : loading ? 'Создаём аккаунт...' : 'Создать'} <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </main>
  )
}
