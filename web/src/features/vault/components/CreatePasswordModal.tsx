import React, { useState, useEffect, useRef } from 'react'
import { ArrowRight, X } from 'lucide-react'
import { defaultRules as getDefaultRules, normalizeDomain, type PasswordRules } from '../../../generator'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'

const defaultRules = getDefaultRules()

interface CreatePasswordModalProps {
  open?: boolean
  restoreFocus?: React.RefObject<HTMLElement | null>
  onClose: () => void
  onCreate: (domain: string, account: string, rules: PasswordRules) => Promise<string | void>
}

export function CreatePasswordModal({ open = true, restoreFocus, onClose, onCreate }: CreatePasswordModalProps) {
  const dialogRef = useFocusTrap<HTMLDivElement>(open, restoreFocus)
  const domainRef = useRef<HTMLInputElement>(null)
  const accountRef = useRef<HTMLInputElement>(null)
  const [domain, setDomain] = useState('')
  const [account, setAccount] = useState('')
  const [fieldErrors, setFieldErrors] = useState({ domain: '', account: '' })
  const [error, setError] = useState('')
  const [rules, setRules] = useState<PasswordRules>(defaultRules)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, open])

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submittingRef.current) return

    let domainError = ''
    if (!domain.trim()) domainError = 'Введите домен.'
    else {
      try { normalizeDomain(domain) }
      catch { domainError = 'Введите корректный домен, например example.com.' }
    }
    const accountError = account.trim() ? '' : 'Введите аккаунт.'
    setFieldErrors({ domain: domainError, account: accountError })
    setError('')
    if (domainError || accountError) {
      const field = domainError ? domainRef : accountRef
      field.current?.focus()
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    try {
      const error = await onCreate(domain, account, rules)
      if (error) setError(error)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  if (!open) return null

  return (
    <div className="overlay" role="presentation">
      <div
        ref={dialogRef}
        className="modal create-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-password-title"
      >
        <div className="modal-heading">
          <h2 id="create-password-title">Новая запись</h2>
          <button type="button" className="icon-button modal-close" title="Закрыть" aria-label="Закрыть создание записи" onClick={onClose} disabled={submitting}>
            <X size={16} />
          </button>
        </div>
        <p className="muted">Создайте новую запись для генерации пароля.</p>

        {error && <div className="notice" role="alert"><span className="error">{error}</span></div>}

        <form onSubmit={handleSubmit} aria-busy={submitting}>
          <label>
            <span id="create-domain-label">Домен</span>
            <input
              ref={domainRef}
              data-dialog-initial-focus
              name="domain"
              aria-labelledby="create-domain-label"
              aria-invalid={fieldErrors.domain ? true : undefined}
              aria-describedby={fieldErrors.domain ? 'create-domain-error' : undefined}
              aria-required="true"
              disabled={submitting}
              placeholder="example.com"
              value={domain}
              onChange={(e) => {
                setDomain(e.target.value)
                setFieldErrors((current) => ({ ...current, domain: '' }))
                setError('')
              }}
            />
            {fieldErrors.domain && <span id="create-domain-error" className="error" role="alert">{fieldErrors.domain}</span>}
          </label>

          <label>
            <span id="create-account-label">Аккаунт</span>
            <input
              ref={accountRef}
              name="account"
              aria-labelledby="create-account-label"
              aria-invalid={fieldErrors.account ? true : undefined}
              aria-describedby={fieldErrors.account ? 'create-account-error' : undefined}
              aria-required="true"
              disabled={submitting}
              placeholder="username"
              value={account}
              onChange={(e) => {
                setAccount(e.target.value)
                setFieldErrors((current) => ({ ...current, account: '' }))
                setError('')
              }}
            />
            {fieldErrors.account && <span id="create-account-error" className="error" role="alert">{fieldErrors.account}</span>}
          </label>

          <button
            type="button"
            className="advanced-toggle"
            aria-expanded={showAdvanced}
            aria-controls="create-rules-editor"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>Правила</span>
            <span>{showAdvanced ? '−' : '+'}</span>
          </button>

          {showAdvanced && (
            <div className="create-rules" id="create-rules-editor">
              <label>
                Длина
                <input
                  type="number"
                  min="6"
                  max="128"
                  value={rules.length}
                  disabled={submitting}
                  onChange={(e) => { setError(''); setRules({ ...rules, length: Number(e.target.value) }) }}
                />
              </label>
              <label className="switch-label">
                Цифры
                <input
                  type="checkbox"
                  checked={rules.digits}
                  disabled={submitting}
                  onChange={(e) => { setError(''); setRules({ ...rules, digits: e.target.checked }) }}
                />
                <span className="switch" />
              </label>
              <label className="switch-label">
                Спецсимволы
                <input
                  type="checkbox"
                  checked={rules.symbols}
                  disabled={submitting}
                  onChange={(e) => { setError(''); setRules({ ...rules, symbols: e.target.checked }) }}
                />
                <span className="switch" />
              </label>
            </div>
          )}

          <button className="primary" type="submit" disabled={submitting}>
            {submitting ? 'Создаём...' : 'Создать'} <ArrowRight size={16} />
          </button>
        </form>
      </div>
    </div>
  )
}
