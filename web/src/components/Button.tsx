import React from 'react'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'icon' | 'text'
  danger?: boolean
  children: React.ReactNode
}

export function Button({
  variant = 'secondary',
  danger = false,
  className = '',
  children,
  ...props
}: ButtonProps) {
  const variantClass = variant === 'icon' ? 'icon-button' : variant === 'text' ? 'text-button' : variant
  const dangerClass = danger ? 'danger' : ''
  const classes = [variantClass, dangerClass, className].filter(Boolean).join(' ')

  return (
    <button className={classes} {...props}>
      {children}
    </button>
  )
}
