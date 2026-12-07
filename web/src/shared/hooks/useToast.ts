import { useState, useCallback } from 'react'
import type { Toast, ToastType } from '../components/Toast'

export function useToast(isScopeCurrent?: () => boolean) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const showToast = useCallback(
    (type: ToastType, title: string, options?: {
      message?: string
      action?: { label: string; onClick: () => void }
      duration?: number
    }) => {
      if (isScopeCurrent && !isScopeCurrent()) return ''
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
      const toast: Toast = {
        id,
        type,
        title,
        message: options?.message,
        action: options?.action,
        duration: options?.duration ?? (type === 'error' ? 0 : 5000),
      }

      setToasts((prev) => [...prev, toast])
      return id
    },
    [isScopeCurrent]
  )

  const closeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const success = useCallback(
    (title: string, options?: Parameters<typeof showToast>[2]) =>
      showToast('success', title, options),
    [showToast]
  )

  const error = useCallback(
    (title: string, options?: Parameters<typeof showToast>[2]) =>
      showToast('error', title, options),
    [showToast]
  )

  const warning = useCallback(
    (title: string, options?: Parameters<typeof showToast>[2]) =>
      showToast('warning', title, options),
    [showToast]
  )

  const info = useCallback(
    (title: string, options?: Parameters<typeof showToast>[2]) =>
      showToast('info', title, options),
    [showToast]
  )

  return {
    toasts,
    showToast,
    closeToast,
    success,
    error,
    warning,
    info,
  }
}
