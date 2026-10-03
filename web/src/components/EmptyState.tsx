import React from 'react'

interface EmptyStateProps {
  icon: React.ReactNode
  title: string
  description: string
  action?: React.ReactNode
  variant?: 'default' | 'detail'
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  variant = 'default'
}: EmptyStateProps) {
  const className = variant === 'detail' ? 'detail-empty' : 'empty'

  return (
    <div className={className}>
      {icon}
      {variant === 'default' ? (
        <>
          <h2>{title}</h2>
          <p>{description}</p>
          {action}
        </>
      ) : (
        <p>{description}</p>
      )}
    </div>
  )
}
