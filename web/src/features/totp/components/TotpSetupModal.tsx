import React, { useEffect } from 'react'
import { ShieldCheck, Clipboard, X } from 'lucide-react'

interface TotpSetupModalProps {
  setup: {
    qr_data: string
    uri: string
    secret: string
    backup_codes: string[]
  }
  code: string
  error: string
  onCodeChange: (code: string) => void
  onConfirm: (e: React.FormEvent) => void
  onClose: () => void
}

export function TotpSetupModal({
  setup,
  code,
  error,
  onCodeChange,
  onConfirm,
  onClose,
}: TotpSetupModalProps) {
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

  return (
    <div className="overlay" role="presentation">
      <div className="modal">
        <button className="icon-button modal-close" title="Закрыть" onClick={onClose}>
          <X size={16} />
        </button>
        <h2>Двухфакторная защита</h2>
        <p className="muted">Отсканируйте QR-код в приложении для аутентификации.</p>

        <img className="totp-qr" src={setup.qr_data} alt="QR-код TOTP" />
        <code className="totp-secret">{setup.secret}</code>

        <div className="totp-uri">
          <code>{setup.uri}</code>
          <button
            className="icon-button"
            title="Скопировать URI"
            onClick={() => navigator.clipboard?.writeText(setup.uri).catch(() => undefined)}
          >
            <Clipboard size={16} />
          </button>
        </div>

        <form onSubmit={onConfirm}>
          <label>
            Код подтверждения
            <input
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => {
                const value = e.target.value.replace(/\D/g, '').slice(0, 6)
                onCodeChange(value)

                // Auto-submit when 6 digits entered
                if (value.length === 6) {
                  setTimeout(() => {
                    e.target.form?.requestSubmit()
                  }, 100)
                }
              }}
            />
          </label>
          <button className="primary" type="submit">
            Включить <ShieldCheck size={16} />
          </button>
        </form>

        {error && <p className="error">{error}</p>}

        <p className="backup-title">Резервные коды</p>
        <code className="backup-codes">{setup.backup_codes.join('\n')}</code>
      </div>
    </div>
  )
}
