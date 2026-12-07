import React, { createContext, useContext } from 'react'
import { useToast } from '../hooks/useToast'
import { ToastContainer } from '../components/Toast'
import type { ToastType } from '../components/Toast'

interface ToastContextValue {
  showToast: (
    type: ToastType,
    title: string,
    options?: {
      message?: string
      action?: { label: string; onClick: () => void }
      duration?: number
    }
  ) => string
  closeToast: (id: string) => void
  success: (title: string, options?: Parameters<ToastContextValue['showToast']>[2]) => string
  error: (title: string, options?: Parameters<ToastContextValue['showToast']>[2]) => string
  warning: (title: string, options?: Parameters<ToastContextValue['showToast']>[2]) => string
  info: (title: string, options?: Parameters<ToastContextValue['showToast']>[2]) => string
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function ToastProvider({ children, isScopeCurrent }: { children: React.ReactNode; isScopeCurrent?: () => boolean }) {
  const toast = useToast(isScopeCurrent)

  return (
    <ToastContext.Provider value={toast}>
      <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />
      {children}
    </ToastContext.Provider>
  )
}

export function useToastContext() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToastContext must be used within ToastProvider')
  }
  return context
}
