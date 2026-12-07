import React, { useEffect, useRef } from 'react'

interface OtpInputProps {
  length?: number
  value: string
  onChange: (value: string) => void
  onComplete?: (value: string) => void
  disabled?: boolean
  autoFocus?: boolean
  id?: string
  name?: string
  invalid?: boolean
  describedBy?: string
}

export function OtpInput({
  length = 6,
  value,
  onChange,
  onComplete,
  disabled = false,
  autoFocus = false,
  id,
  name = 'totp',
  invalid,
  describedBy,
}: OtpInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [pasteError, setPasteError] = React.useState(false)

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus()
    }
  }, [autoFocus])

  const handleChange = (newValue: string) => {
    setPasteError(false)
    const newCode = newValue.replace(/\D/g, '').slice(0, length)
    onChange(newCode)
    if (newCode.length === length && onComplete) {
      onComplete(newCode)
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault()
    const text = event.clipboardData.getData('text').trim()
    const digits = text.replace(/[\s-]/g, '')
    if (digits.length !== length || !/^[0-9]+(?:[\s-]+[0-9]+)*$/.test(text)) {
      setPasteError(true)
      return
    }
    handleChange(digits)
  }

  const pasteErrorId = React.useId()
  const description = [describedBy, pasteError ? pasteErrorId : ''].filter(Boolean).join(' ')
  return (
    <div className="otp-input-container">
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern={`[0-9]{${length}}`}
        maxLength={length}
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        onPaste={handlePaste}
        disabled={disabled}
        className="otp-input"
        aria-label={id ? undefined : 'Код одноразовой аутентификации'}
        aria-invalid={invalid || pasteError || undefined}
        aria-describedby={description || undefined}
      />
      {pasteError && <p id={pasteErrorId} className="error" role="alert">Вставьте код из приложения: ровно {length} цифр.</p>}
    </div>
  )
}
