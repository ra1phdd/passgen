import React from 'react'
import { Clipboard, ShieldCheck } from 'lucide-react'
import { Button, Input, Modal } from './index'

interface TOTPSetupData {
  qr_data: string
  uri: string
  secret: string
  backup_codes: string[]
}

interface TOTPSetupModalProps {
  setup: TOTPSetupData | null
  code: string
  onCodeChange: (value: string) => void
  onConfirm: () => void
  onClose: () => void
  onCopyURI: () => void
}

export function TOTPSetupModal({
  setup,
  code,
  onCodeChange,
  onConfirm,
  onClose,
  onCopyURI
}: TOTPSetupModalProps) {
  if (!setup) return null

  return (
    <Modal
      isOpen={!!setup}
      onClose={onClose}
      title="Двухфакторная защита"
      description="Добавьте этот аккаунт в приложение-аутентификатор, затем подтвердите код."
    >
      <img
        className="totp-qr"
        src={setup.qr_data}
        alt="QR-код для настройки двухфакторной защиты"
      />
      <code className="totp-secret">{setup.secret}</code>
      <div className="totp-uri">
        <code>{setup.uri}</code>
        <Button
          variant="icon"
          title="Скопировать URI для приложения-аутентификатора"
          onClick={onCopyURI}
        >
          <Clipboard size={16} />
        </Button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onConfirm()
        }}
      >
        <Input
          label="Код подтверждения"
          autoFocus
          autoComplete="one-time-code"
          inputMode="numeric"
          value={code}
          onChange={(event) => onCodeChange(event.target.value)}
        />
        <Button variant="primary" type="submit">
          Включить защиту <ShieldCheck size={16} />
        </Button>
      </form>
      <p className="backup-title">Резервные коды сохраните у себя</p>
      <code className="backup-codes">{setup.backup_codes.join('\n')}</code>
    </Modal>
  )
}
