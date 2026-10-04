import { useEffect, useRef } from 'react'
import { useToastContext } from '../context/ToastContext'

interface NotificationConfig {
  // TOTP notification for users without 2FA
  showTotpReminder?: boolean
  onSetupTotp?: () => void

  // PWA install prompt
  showPwaPrompt?: boolean
}

// Store the deferred prompt globally
let deferredPrompt: any = null
let promptAvailable = false

// Listen for the beforeinstallprompt event
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Prevent the default mini-infobar from appearing
    e.preventDefault()
    // Store the event so it can be triggered later
    deferredPrompt = e
    promptAvailable = true
    console.log('PWA install prompt available')
  })

  // Track when PWA is successfully installed
  window.addEventListener('appinstalled', () => {
    console.log('PWA installed successfully')
    deferredPrompt = null
    promptAvailable = false
  })
}

export function useNotifications(config: NotificationConfig) {
  const toast = useToastContext()
  const totpShown = useRef(false)
  const pwaShown = useRef(false)

  useEffect(() => {
    // TOTP reminder for users without 2FA (15 seconds after login)
    if (config.showTotpReminder && !totpShown.current && config.onSetupTotp) {
      totpShown.current = true
      const timer = setTimeout(() => {
        toast.warning('Защитите аккаунт', {
          message: 'Включите двухфакторную защиту для дополнительной безопасности',
          action: {
            label: 'Настроить',
            onClick: config.onSetupTotp!,
          },
          duration: 15000,
        })
      }, 15000)

      return () => clearTimeout(timer)
    }
  }, [config.showTotpReminder, config.onSetupTotp, toast])

  useEffect(() => {
    // PWA install prompt (10 seconds after login)
    if (config.showPwaPrompt && !pwaShown.current) {
      pwaShown.current = true

      const timer = setTimeout(() => {
        // Check if PWA is already installed
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches
        const isInApp = (window.navigator as any).standalone === true

        // Only show notification if prompt is available and not already installed
        if (!isStandalone && !isInApp && promptAvailable && deferredPrompt) {
          toast.info('Установите приложение', {
            message: 'Добавьте PASSGEN на домашний экран для быстрого доступа',
            action: {
              label: 'Установить',
              onClick: handlePwaInstall,
            },
            duration: 10000,
          })
        }
      }, 10000)

      return () => clearTimeout(timer)
    }
  }, [config.showPwaPrompt, toast])
}

async function handlePwaInstall() {
  if (!deferredPrompt) {
    console.warn('PWA install prompt not available')
    return
  }

  try {
    // Show the native browser install prompt
    await deferredPrompt.prompt()

    // Wait for the user to respond to the prompt
    const choiceResult = await deferredPrompt.userChoice

    if (choiceResult.outcome === 'accepted') {
      console.log('User accepted PWA installation')
    } else {
      console.log('User dismissed PWA installation')
    }
  } catch (error) {
    console.error('Error showing PWA install prompt:', error)
  } finally {
    // Clear the prompt regardless of outcome
    deferredPrompt = null
    promptAvailable = false
  }
}
