// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../context/ToastContext'
import { useNotifications } from './useNotifications'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

function Harness({ callback, showTotpReminder = true, showPwaPrompt = false }: {
  callback: () => void
  showTotpReminder?: boolean
  showPwaPrompt?: boolean
}) {
  useNotifications({ showTotpReminder, onSetupTotp: callback, showPwaPrompt })
  return null
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  window.dispatchEvent(new Event('appinstalled'))
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useNotifications', () => {
  it('does not restart the TOTP reminder timer when the action callback identity changes', () => {
    vi.useFakeTimers()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <Harness callback={vi.fn()} />
      </ToastProvider>
    ))
    act(() => vi.advanceTimersByTime(10_000))
    act(() => root.render(
      <ToastProvider>
        <Harness callback={vi.fn()} />
      </ToastProvider>
    ))
    act(() => vi.advanceTimersByTime(4_999))
    expect(container.textContent).not.toContain('Защитите аккаунт')
    act(() => vi.advanceTimersByTime(1))
    expect(container.textContent).toContain('Защитите аккаунт')
  })

  it('removes the reminder as soon as the account has 2FA', () => {
    vi.useFakeTimers()
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const callback = vi.fn()
    const render = (enabled: boolean) => act(() => root.render(
      <React.StrictMode>
        <ToastProvider><Harness callback={callback} showTotpReminder={!enabled} /></ToastProvider>
      </React.StrictMode>
    ))

    render(false)
    act(() => vi.advanceTimersByTime(15_000))
    expect(container.textContent).toContain('Защитите аккаунт')

    render(true)
    expect(container.textContent).not.toContain('Защитите аккаунт')
    expect(callback).not.toHaveBeenCalled()
  })

  it('offers installation when the browser signals readiness after the initial waiting period', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(
      <ToastProvider><Harness callback={vi.fn()} showTotpReminder={false} showPwaPrompt /></ToastProvider>
    ))
    act(() => vi.advanceTimersByTime(11_000))
    expect(container.textContent).not.toContain('Установите приложение')

    const prompt = vi.fn().mockResolvedValue(undefined)
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt })
    act(() => window.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(container.textContent).toContain('Установите приложение')

    await act(async () => container.querySelector<HTMLButtonElement>('.toast-action')?.click())
    expect(prompt).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('Установите приложение')
  })
})
