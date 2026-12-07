import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ShieldCheck, Clipboard, X } from 'lucide-react'
import { OtpInput } from '../../../shared/components/OtpInput'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'

interface TotpSetupModalProps {
  setup: {
    qr_data: string
    uri: string
    secret: string
    backup_codes: string[]
  }
  code: string
  error: string
  loading?: boolean
  confirmed?: boolean
  returnFocus?: React.RefObject<HTMLElement | null>
  onCodeChange: (code: string) => void
  onConfirm: (e: React.FormEvent) => void
  onClose: () => void
}

export function TotpSetupModal({
  setup,
  code,
  error,
  loading = false,
  confirmed = false,
  returnFocus,
  onCodeChange,
  onConfirm,
  onClose,
}: TotpSetupModalProps) {
  const [invalidCode, setInvalidCode] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const [uriFeedback, setUriFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const backupTitleRef = useRef<HTMLHeadingElement>(null)
  const submitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dialogRef = useFocusTrap<HTMLDivElement>(true, returnFocus)

  useLayoutEffect(() => {
    if (!confirmed) return
    if (dialogRef.current) dialogRef.current.scrollTop = 0
    backupTitleRef.current?.focus({ preventScroll: true })
  }, [confirmed, dialogRef])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading && !confirmed) onClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [loading, confirmed, onClose])

  useEffect(() => () => {
    if (submitTimeoutRef.current) clearTimeout(submitTimeoutRef.current)
  }, [])

  useEffect(() => {
    if ((code.length < 6 || loading) && submitTimeoutRef.current) {
      clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = null
    }
  }, [code, loading])

  const handleComplete = (completeCode: string) => {
    if (completeCode.length === 6 && !loading) {
      if (submitTimeoutRef.current) clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = setTimeout(() => {
        submitTimeoutRef.current = null
        formRef.current?.requestSubmit()
      }, 100)
    }
  }

  const handleCopyUri = async () => {
    try {
      await navigator.clipboard.writeText(setup.uri)
      setUriFeedback({ message: 'URI скопирован', error: false })
    } catch {
      setUriFeedback({ message: 'Не удалось скопировать URI. Проверьте разрешение на доступ к буферу обмена.', error: true })
    }
  }

  const handleCopyCodes = async () => {
    try {
      await navigator.clipboard.writeText(setup.backup_codes.join('\n'))
      setCopyMessage('Коды скопированы.')
    } catch {
      setCopyMessage('Не удалось скопировать коды. Сохраните их вручную.')
    }
  }

  const handleConfirm = (event: React.FormEvent) => {
    event.preventDefault()
    if (submitTimeoutRef.current) {
      clearTimeout(submitTimeoutRef.current)
      submitTimeoutRef.current = null
    }
    if (loading) return
    if (!/^[0-9]{6}$/.test(code)) {
      setInvalidCode(true)
      formRef.current?.querySelector('input')?.focus()
      return
    }
    onConfirm(event)
  }

  return (
    <div className="overlay" role="presentation">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="totp-setup-title"
      >
        <div className="modal-heading">
          <h2 id="totp-setup-title" tabIndex={-1} data-dialog-initial-focus>Двухфакторная защита</h2>
          {!confirmed && (
            <button
              className="icon-button modal-close"
              type="button"
              title="Закрыть"
              aria-label="Закрыть настройку 2FA"
              disabled={loading}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          )}
        </div>
        {!confirmed && (
          <>
            <p className="muted">Отсканируйте QR-код в приложении для аутентификации.</p>
            {setup.qr_data && <img className="totp-qr" src={setup.qr_data} alt="QR-код TOTP" />}
            <code className="totp-secret">{setup.secret}</code>

            <div className="totp-uri">
              <code>{setup.uri}</code>
              <button
                className="icon-button"
                type="button"
                title="Скопировать URI"
                aria-label="Скопировать URI"
                onClick={() => void handleCopyUri()}
              >
                <Clipboard size={16} />
              </button>
            </div>
            {uriFeedback && <p className={uriFeedback.error ? 'error' : 'muted'} role={uriFeedback.error ? 'alert' : 'status'}>{uriFeedback.message}</p>}

            <form ref={formRef} onSubmit={handleConfirm} aria-busy={loading} noValidate>
              <label htmlFor="totp-setup">Код подтверждения</label>
              <OtpInput
                id="totp-setup"
                value={code}
                onChange={(value) => {
                  setInvalidCode(false)
                  onCodeChange(value)
                }}
                onComplete={handleComplete}
                disabled={loading}
                invalid={invalidCode || Boolean(error)}
                describedBy={invalidCode || error ? 'totp-setup-error' : undefined}
              />
              {(invalidCode || error) && (
                <p id="totp-setup-error" className="error" role="alert">{invalidCode ? 'Введите ровно 6 цифр из приложения.' : error}</p>
              )}
              <p className="muted">После включения сохраните резервные коды: они понадобятся, если вы потеряете доступ к приложению.</p>
              <button className="primary" type="submit" disabled={loading}>
                {loading ? 'Включение...' : 'Включить'} <ShieldCheck size={16} />
              </button>
            </form>
          </>
        )}

        <h3 ref={backupTitleRef} className="backup-title" tabIndex={-1}>Резервные коды</h3>
        {confirmed && <p className="muted">Защита включена. Сохраните коды в безопасном месте: после завершения настройки они больше не будут показаны.</p>}
        <button className="secondary" type="button" onClick={() => void handleCopyCodes()}>
          Скопировать коды <Clipboard size={16} />
        </button>
        <div className="backup-status" role="status">{copyMessage}</div>
        <ul className="backup-codes" role="list" aria-label="Резервные коды">
          {setup.backup_codes.map((backupCode) => <li key={backupCode}><code>{backupCode}</code></li>)}
        </ul>
        {confirmed && <button className="primary" type="button" onClick={onClose}>Завершить</button>}
      </div>
    </div>
  )
}
