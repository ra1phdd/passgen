import { useState, type FormEvent } from 'react'

type Field = 'username' | 'password' | 'token'

export function useAuthFormValidation(errors: Partial<Record<Field, string>>, submit: (event: FormEvent) => void) {
  const [submitted, setSubmitted] = useState(false)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    const invalid = Array.from(event.currentTarget.querySelectorAll('input')).find((input) => errors[input.name as Field])
    if (invalid) invalid.focus()
    else submit(event)
  }

  const errorFor = (field: Field) => submitted ? errors[field] : undefined
  const fieldProps = (field: Field, hint?: string) => ({
    required: true,
    'aria-invalid': errorFor(field) ? true : undefined,
    'aria-describedby': [hint, errorFor(field) && `${field}-error`].filter(Boolean).join(' ') || undefined,
  })

  return { onSubmit, errorFor, fieldProps }
}
