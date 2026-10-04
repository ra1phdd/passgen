import React, { useState, useEffect } from 'react'
import { ArrowRight, Plus, X } from 'lucide-react'
import { defaultRules as getDefaultRules, type PasswordRules } from '../../../generator'

const defaultRules = getDefaultRules()

interface CreatePasswordModalProps {
  onClose: () => void
  onCreate: (domain: string, account: string, rules: PasswordRules) => Promise<void>
  error?: string
  onClearError?: () => void
}

export function CreatePasswordModal({ onClose, onCreate, error, onClearError }: CreatePasswordModalProps) {
  const [domain, setDomain] = useState('')
  const [account, setAccount] = useState('')
  const [rules, setRules] = useState<PasswordRules>(defaultRules)
  const [showAdvanced, setShowAdvanced] = useState(false)

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await onCreate(domain, account, rules)
  }

  return (
    <div className="overlay" role="presentation">
      <div className="modal create-modal">
        <button className="icon-button modal-close" title="Закрыть" onClick={onClose}>
          <X size={16} />
        </button>
        <h2>Новая запись</h2>
        <p className="muted">Создайте новую запись для генерации пароля.</p>

        {error && (
          <div className="notice">
            <span className="error">{error}</span>
            {onClearError && (
              <button className="icon-button" onClick={onClearError} title="Закрыть">
                <X size={15} />
              </button>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <label>
            Домен
            <input
              autoFocus
              placeholder="example.com"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
            />
          </label>

          <label>
            Аккаунт
            <input
              placeholder="username"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            />
          </label>

          <button
            type="button"
            className="advanced-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>Правила</span>
            <span>{showAdvanced ? '−' : '+'}</span>
          </button>

          {showAdvanced && (
            <div className="create-rules">
              <label>
                Длина
                <input
                  type="number"
                  min="6"
                  max="128"
                  value={rules.length}
                  onChange={(e) => setRules({ ...rules, length: Number(e.target.value) })}
                />
              </label>
              <label className="switch-label">
                Цифры
                <input
                  type="checkbox"
                  checked={rules.digits}
                  onChange={(e) => setRules({ ...rules, digits: e.target.checked })}
                />
                <span className="switch" />
              </label>
              <label className="switch-label">
                Спецсимволы
                <input
                  type="checkbox"
                  checked={rules.symbols}
                  onChange={(e) => setRules({ ...rules, symbols: e.target.checked })}
                />
                <span className="switch" />
              </label>
            </div>
          )}

          <button className="primary" type="submit">
            Создать <ArrowRight size={16} />
          </button>
        </form>
      </div>
    </div>
  )
}
