import { useEffect, useRef } from 'react'
import { useToastContext } from '../context/ToastContext'

interface NotificationConfig {
  // TOTP notification for users without 2FA
  showTotpReminder?: boolean
  onSetupTotp?: () => void

  // PWA install prompt
  showPwaPrompt?: boolean
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>
}

let deferredPrompt: InstallPromptEvent | null = null
const installPromptListeners = new Set<() => void>()

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferredPrompt = event as InstallPromptEvent
    installPromptListeners.forEach((notify) => notify())
  })

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    installPromptListeners.forEach((notify) => notify())
  })
}

export function useNotifications(config: NotificationConfig) {
  const { closeToast, warning, info, error } = useToastContext()
  const setupTotpRef = useRef(config.onSetupTotp)
  setupTotpRef.current = config.onSetupTotp

  useEffect(() => {
    if (!config.showTotpReminder) return

    let toastID: string | undefined
    const timer = setTimeout(() => {
      if (!setupTotpRef.current) return
      toastID = warning('Защитите аккаунт', {
        message: 'Включите двухфакторную защиту для дополнительной безопасности',
        action: {
          label: 'Настроить',
          onClick: () => setupTotpRef.current?.(),
        },
        duration: 15_000,
      })
    }, 15_000)
    return () => {
      clearTimeout(timer)
      if (toastID) closeToast(toastID)
    }
  }, [config.showTotpReminder, warning, closeToast])

  useEffect(() => {
    if (!config.showPwaPrompt) return

    let initialWaitOver = false
    let offeredPrompt: InstallPromptEvent | null = null
    let toastID: string | undefined
    let active = true

    const dismissOffer = () => {
      if (toastID) closeToast(toastID)
      toastID = undefined
    }

    const updateOffer = () => {
      const currentPrompt = deferredPrompt
      if (!currentPrompt) {
        dismissOffer()
        return
      }
      if (!initialWaitOver || currentPrompt === offeredPrompt) return
      const standalone = (navigator as Navigator & { standalone?: boolean }).standalone
      if (standalone || window.matchMedia('(display-mode: standalone)').matches) return

      dismissOffer()
      offeredPrompt = currentPrompt
      toastID = info('Установите приложение', {
        message: 'Добавьте PASSGEN на домашний экран для быстрого доступа',
        action: {
          label: 'Установить',
          onClick: async () => {
            if (deferredPrompt !== currentPrompt) return
            deferredPrompt = null
            try {
              await currentPrompt.prompt()
            } catch {
              if (active) error('Не удалось открыть окно установки', {
                message: 'Если установка доступна, её можно запустить из меню браузера.',
                duration: 5000,
              })
            } finally {
              if (deferredPrompt === null && active) dismissOffer()
            }
          },
        },
        duration: 10_000,
      })
    }

    installPromptListeners.add(updateOffer)
    const timer = setTimeout(() => {
      initialWaitOver = true
      updateOffer()
    }, 10_000)
    return () => {
      active = false
      clearTimeout(timer)
      installPromptListeners.delete(updateOffer)
      dismissOffer()
    }
  }, [config.showPwaPrompt, info, error, closeToast])
}
