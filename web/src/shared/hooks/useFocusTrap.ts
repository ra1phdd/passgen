import { useLayoutEffect, useRef, type RefObject } from 'react'

const focusableSelector =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

const openDialogs: HTMLElement[] = []
let previousBodyOverflow = ''

export function useFocusTrap<T extends HTMLElement>(enabled = true, restoreFocus?: RefObject<HTMLElement | null>) {
  const dialogRef = useRef<T>(null)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!enabled || !dialog) return

    const previouslyFocused = document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement)
      ? document.activeElement
      : null

    if (openDialogs.length === 0) {
      previousBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    openDialogs.push(dialog)

    const getFocusableElements = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (element) => !element.matches(':disabled') && !element.closest('[hidden], [inert], [aria-hidden="true"]')
      )

    if (!dialog.contains(document.activeElement)) {
      const initial = dialog.querySelector<HTMLElement>('[data-dialog-initial-focus]') ?? getFocusableElements()[0]
      initial?.focus({ preventScroll: true })
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || openDialogs.at(-1) !== dialog) return

      const focusableElements = getFocusableElements()
      if (focusableElements.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement)
      const lastIndex = focusableElements.length - 1

      if (currentIndex === -1) {
        event.preventDefault()
        focusableElements[event.shiftKey ? lastIndex : 0].focus()
      } else if (event.shiftKey && currentIndex === 0) {
        event.preventDefault()
        focusableElements[lastIndex].focus()
      } else if (!event.shiftKey && currentIndex === lastIndex) {
        event.preventDefault()
        focusableElements[0].focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      const wasTopDialog = openDialogs.at(-1) === dialog
      const index = openDialogs.lastIndexOf(dialog)
      if (index >= 0) openDialogs.splice(index, 1)
      if (openDialogs.length === 0) document.body.style.overflow = previousBodyOverflow

      const nextDialog = openDialogs.at(-1)
      const target = restoreFocus?.current ?? previouslyFocused
      if (wasTopDialog && target?.isConnected && (!nextDialog || nextDialog.contains(target))) {
        target.focus({ preventScroll: true })
      }
    }
  }, [enabled, restoreFocus])

  return dialogRef
}
