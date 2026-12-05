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
}: OtpInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus()
    }
  }, [autoFocus])

  const handleChange = (newValue: string) => {
    const newCode = newValue.replace(/\D/g, '').slice(0, length)
    onChange(newCode)
    if (newCode.length === length && onComplete) {
      onComplete(newCode)
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pastedCode = event.clipboardData.getData('text')
    const digits = pastedCode.replace(/\D/g, '').slice(0, length)
    if (digits.length !== length) return
    event.preventDefault()
    handleChange(digits)
  }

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
      />
    </div>
  )
}
