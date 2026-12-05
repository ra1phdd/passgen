// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { TotpSetupModal } from './TotpSetupModal'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

describe('TOTP setup modal pending state', () => {
  it('prevents closing the modal while confirmation is pending', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root: Root = createRoot(container)
    roots.push(root)
    const onClose = vi.fn()

    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={{ qr_data: '', uri: '', secret: '', backup_codes: [] }}
          code="123456"
          error=""
          loading
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={onClose}
        />
      </ToastProvider>
    ))

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    act(() => container.querySelector<HTMLButtonElement>('.modal-close')?.click())

    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.querySelector<HTMLButtonElement>('.modal-close')?.disabled).toBe(true)
  })
})
