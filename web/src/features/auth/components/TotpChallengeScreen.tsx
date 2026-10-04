import React from 'react'
import { ArrowRight } from 'lucide-react'

interface TotpChallengeScreenProps {
  totp: string
  loading: boolean
  error: string
  onTotpChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
}

export function TotpChallengeScreen({
  totp,
  loading,
  error,
  onTotpChange,
  onSubmit,
}: TotpChallengeScreenProps) {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/\D/g, '').slice(0, 6)
    onTotpChange(value)

    // Auto-submit when 6 digits entered
    if (value.length === 6) {
      const form = e.target.form
      if (form) {
        setTimeout(() => {
          form.requestSubmit()
        }, 100)
      }
    }
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Подтвердите вход</h1>
        <p>Введите код из приложения для двухфакторной аутентификации.</p>

        <form onSubmit={onSubmit}>
          <label>
            Код подтверждения
            <input
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              value={totp}
              onChange={handleChange}
            />
          </label>

          <button className="primary" disabled={loading}>
            Подтвердить <ArrowRight size={16} />
          </button>
        </form>

        {error && <p className="error">{error}</p>}
      </div>
    </main>
  )
}
