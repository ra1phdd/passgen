import React from 'react'
import { X } from 'lucide-react'
import { Button } from './Button'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  description?: string
  children: React.ReactNode
  className?: string
}

export function Modal({
  isOpen,
  onClose,
  title,
  description,
  children,
  className = ''
}: ModalProps) {
  if (!isOpen) return null

  return (
    <div className="overlay" role="presentation" onClick={onClose}>
      <div
        className={`modal ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          variant="icon"
          className="modal-close"
          title="Закрыть"
          onClick={onClose}
        >
          <X size={16} />
        </Button>
        <h2>{title}</h2>
        {description && <p className="muted">{description}</p>}
        {children}
      </div>
    </div>
  )
}
