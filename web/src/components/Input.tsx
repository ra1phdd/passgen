import React from 'react'

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string
}

export function Input({ label, className = '', ...props }: InputProps) {
  const inputElement = <input className={className} {...props} />

  if (!label) {
    return inputElement
  }

  return (
    <label>
      {label}
      {inputElement}
    </label>
  )
}
