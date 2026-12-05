import React, { useEffect } from 'react'
import { X, AlertCircle, CheckCircle, Info, AlertTriangle } from 'lucide-react'

export type ToastType = 'success' | 'error' | 'warning' | 'info'

export interface Toast {
  id: string
  type: ToastType
  title: string
  message?: string
  action?: {
    label: string
    onClick: () => void
  }
  duration?: number
}

interface ToastItemProps {
  toast: Toast
  onClose: (id: string) => void
}

export function ToastItem({ toast, onClose }: ToastItemProps) {
  const [isExiting, setIsExiting] = React.useState(false)
  const dismissTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusedRef = React.useRef(false)
  const closedRef = React.useRef(false)

  const scheduleClose = React.useCallback(() => {
    if (closedRef.current) return
    closedRef.current = true
    setIsExiting(true)
    exitTimerRef.current = setTimeout(() => onClose(toast.id), 200)
  }, [onClose, toast.id])

  const startDismissTimer = React.useCallback(() => {
    if (!closedRef.current && !focusedRef.current && toast.duration && toast.duration > 0) {
      dismissTimerRef.current = setTimeout(scheduleClose, toast.duration)
    }
  }, [toast.duration, scheduleClose])

  const clearDismissTimer = () => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current)
      dismissTimerRef.current = null
    }
  }

  useEffect(() => {
    startDismissTimer()
    return () => {
      clearDismissTimer()
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
    }
  }, [startDismissTimer])

  const handleClose = () => {
    clearDismissTimer()
    scheduleClose()
  }

  const icons = {
    success: CheckCircle,
    error: AlertCircle,
    warning: AlertTriangle,
    info: Info,
  }

  const Icon = icons[toast.type]

  return (
    <div
      className={`toast toast-${toast.type} ${isExiting ? 'toast-exiting' : ''}`}
      role={toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status'}
      aria-live={toast.type === 'error' || toast.type === 'warning' ? 'assertive' : 'polite'}
      onFocus={() => {
        focusedRef.current = true
        clearDismissTimer()
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        focusedRef.current = false
        startDismissTimer()
      }}
    >
      <div className="toast-icon">
        <Icon size={20} />
      </div>
      <div className="toast-content">
        <div className="toast-title">{toast.title}</div>
        {toast.message && <div className="toast-message">{toast.message}</div>}
        {toast.action && (
          <button type="button" className="toast-action" onClick={toast.action.onClick}>
            {toast.action.label}
          </button>
        )}
      </div>
      <button type="button" className="toast-close" onClick={handleClose} aria-label="Закрыть">
        <X size={16} />
      </button>
    </div>
  )
}

interface ToastContainerProps {
  toasts: Toast[]
  onClose: (id: string) => void
}

export function ToastContainer({ toasts, onClose }: ToastContainerProps) {
  if (toasts.length === 0) return null

  return (
    <aside className="toast-container" aria-label="Уведомления">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onClose={onClose} />
      ))}
    </aside>
  )
}
