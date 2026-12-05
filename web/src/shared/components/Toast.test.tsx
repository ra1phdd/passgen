// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastItem } from './Toast'
import { ToastProvider, useToastContext } from '../context/ToastContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

const toast = {
  id: 'toast-1',
  type: 'success' as const,
  title: 'Готово',
  message: 'Операция завершена',
  duration: 1000,
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers()
})

function mount(onClose = vi.fn(), data: React.ComponentProps<typeof ToastItem>['toast'] = toast) {
  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<ToastItem toast={data} onClose={onClose} />))
  return { container, root, onClose }
}

describe('ToastItem lifecycle', () => {
  it('closes once after the visible duration and exit animation', () => {
    const { onClose } = mount()

    act(() => vi.advanceTimersByTime(1000))
    expect(onClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(200))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not call onClose after unmounting during the exit animation', () => {
    const { root, onClose } = mount()

    act(() => vi.advanceTimersByTime(1000))
    act(() => root.unmount())
    act(() => vi.advanceTimersByTime(200))

    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not schedule duplicate closes when the user closes it before timeout', () => {
    const { container, onClose } = mount()
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Закрыть"]')?.click())
    act(() => vi.advanceTimersByTime(1200))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not remove an actionable notification while its button has keyboard focus', () => {
    const outside = document.body.appendChild(document.createElement('button'))
    containers.push(outside)
    const { container, onClose } = mount(vi.fn(), { ...toast, action: { label: 'Настроить', onClick: vi.fn() } })
    const action = container.querySelector<HTMLButtonElement>('.toast-action')!
    act(() => action.focus())
    act(() => vi.advanceTimersByTime(5000))
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(action)

    act(() => outside.focus())
    act(() => vi.advanceTimersByTime(1200))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('places notifications in a separate region before the interactive app content', () => {
    function AppContent() {
      const { success } = useToastContext()
      return <main><button type="button" onClick={() => success('Создано')}>Создать</button></main>
    }
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<ToastProvider><AppContent /></ToastProvider>))
    act(() => container.querySelector('button')!.click())

    expect(container.querySelector('.toast-container')?.nextElementSibling?.tagName).toBe('MAIN')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Создано')
  })
})
