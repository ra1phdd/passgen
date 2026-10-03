import React from 'react'
import { X } from 'lucide-react'
import { Button } from './Button'

interface NoticeProps {
  children: React.ReactNode
  icon?: React.ReactNode
  action?: React.ReactNode
  onClose?: () => void
  className?: string
}

export function Notice({
  children,
  icon,
  action,
  onClose,
  className = ''
}: NoticeProps) {
  return (
    <div className={`notice ${className}`}>
      <span>
        {icon}
        {children}
      </span>
      <span>
        {action}
        {onClose && (
          <Button variant="icon" onClick={onClose} title="Закрыть сообщение">
            <X size={15} />
          </Button>
        )}
      </span>
    </div>
  )
}
