import React from 'react'
import { ArrowRight } from 'lucide-react'
import { OtpInput } from '../../../shared/components/OtpInput'

interface TotpChallengeScreenProps {
  totp: string
  loading: boolean
  ready?: boolean
  error: string
  onTotpChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
  onCancel: () => void
}

export function TotpChallengeScreen({
  totp,
  loading,
  ready = true,
  error,
  onTotpChange,
  onSubmit,
  onCancel,
}: TotpChallengeScreenProps) {
  const formRef = React.useRef<HTMLFormElement>(null)
  const submitTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [backup, setBackup] = React.useState(false)
  const [validationError, setValidationError] = React.useState('')

  React.useEffect(() => () => {
    if (submitTimeoutRef.current) clearTimeout(submitTimeoutRef.current)
  }, [])

  React.useEffect(() => {
    if ((loading || !ready || totp.length < 6) && submitTimeoutRef.current) {
      clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = null
    }
  }, [totp, loading, ready])

  const handleComplete = (code: string) => {
    if (code.length === 6 && ready && !loading) {
      // Auto-submit when all 6 digits are entered
      if (submitTimeoutRef.current) clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = setTimeout(() => {
        const form = formRef.current
        if (form) form.requestSubmit()
      }, 100)
    }
  }

  const handleChange = (value: string) => {
    setValidationError('')
    onTotpChange(value)
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitTimeoutRef.current) {
      clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = null
    }
    if (loading || !ready) return
    if (!(backup ? /^[A-Za-z0-9_-]{43}$/.test(totp) : /^[0-9]{6}$/.test(totp))) {
      setValidationError(backup ? 'Введите резервный код целиком (43 символа).' : 'Введите 6 цифр из приложения.')
      event.currentTarget.querySelector('input')?.focus()
      return
    }
    onSubmit(event)
  }

  return (
    <main className="auth-shell">
      <div className="auth-card" onKeyDown={(event) => {
        if (event.key === 'Escape' && !loading) onCancel()
      }}>
        <div className="brand">
          <span className="brand-mark">◆</span>
          <span>PASSGEN</span>
        </div>
        <h1>Подтвердите вход</h1>
        <p>{backup ? 'Введите один из сохранённых одноразовых резервных кодов.' : 'Введите код из приложения для двухфакторной аутентификации.'}</p>

        <form ref={formRef} onSubmit={handleSubmit} aria-busy={loading} noValidate>
          {backup ? (
            <label htmlFor="backup-code">
              Резервный код
              <input
                id="backup-code"
                name="backup-code"
                aria-invalid={Boolean(validationError) || undefined}
                aria-describedby={validationError ? 'challenge-error' : undefined}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                value={totp}
                onChange={(event) => handleChange(event.target.value)}
                disabled={loading || !ready}
              />
            </label>
          ) : (
            <>
              <label htmlFor="totp">Код подтверждения</label>
              <OtpInput
                id="totp"
                value={totp}
                onChange={handleChange}
                onComplete={handleComplete}
                disabled={loading || !ready}
                invalid={Boolean(validationError || error)}
                describedBy={validationError || error ? 'challenge-error' : undefined}
                autoFocus
              />
            </>
          )}

          <button className="primary" disabled={loading || !ready} type="submit">
            {!ready ? 'Подготавливаем...' : loading ? 'Проверяем...' : 'Подтвердить'} <ArrowRight size={16} />
          </button>
        </form>

        {(validationError || error) && <p id="challenge-error" className="error" role="alert">{validationError || error}</p>}
        <button type="button" className="text-button" disabled={loading || !ready} onClick={() => {
          if (submitTimeoutRef.current) clearTimeout(submitTimeoutRef.current)
          handleChange('')
          setBackup(!backup)
        }}>
          {backup ? 'Использовать код из приложения' : 'Использовать резервный код'}
        </button>
        <button type="button" className="text-button" disabled={loading} onClick={onCancel}>
          Отменить вход
        </button>
      </div>
    </main>
  )
}
