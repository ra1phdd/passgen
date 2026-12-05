// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CreatePasswordModal } from './CreatePasswordModal'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLDivElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

function fill(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function fillValidFields(form: HTMLFormElement) {
  act(() => {
    fill(form.querySelector('[name="domain"]')!, 'example.test')
    fill(form.querySelector('[name="account"]')!, 'Demo.Account+A')
  })
}

describe('CreatePasswordModal accessibility', () => {
  it('exposes a named modal dialog to assistive technology', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<CreatePasswordModal onClose={vi.fn()} onCreate={vi.fn()} />))

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    const headingId = dialog?.getAttribute('aria-labelledby')
    expect(headingId).toBeTruthy()
    expect(dialog?.querySelector(`#${headingId}`)?.textContent).toBe('Новая запись')
  })

  it('prevents duplicate submissions while creation is pending', async () => {
    let finishCreate!: () => void
    const onCreate = vi.fn(() => new Promise<void>((resolve) => { finishCreate = resolve }))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <CreatePasswordModal onClose={vi.fn()} onCreate={onCreate} />
    ))

    const form = container.querySelector('form')!
    fillValidFields(form)
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(onCreate).toHaveBeenCalledOnce()
    expect(container.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(true)
    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('true')

    await act(async () => finishCreate())
    expect(container.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(false)
  })

  it('does not close while creation is pending', async () => {
    let finishCreate!: () => void
    const onCreate = vi.fn(() => new Promise<void>((resolve) => { finishCreate = resolve }))
    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<CreatePasswordModal onClose={onClose} onCreate={onCreate} />))
    const form = container.querySelector('form')!
    fillValidFields(form)
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    act(() => container.querySelector<HTMLButtonElement>('.modal-close')?.click())

    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => finishCreate())
  })

  it('marks empty fields, focuses the first one and does not submit', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onCreate = vi.fn()

    act(() => root.render(<CreatePasswordModal onClose={vi.fn()} onCreate={onCreate} />))
    act(() => container.querySelector<HTMLButtonElement>('button[type=submit]')?.click())

    const domain = container.querySelector('[name="domain"]')
    expect(document.activeElement).toBe(domain)
    for (const name of ['domain', 'account']) {
      const input = container.querySelector(`[name="${name}"]`)
      expect(input?.getAttribute('aria-invalid')).toBe('true')
      const description = input?.getAttribute('aria-describedby')
      expect(container.querySelector(`#${description}`)?.textContent).toMatch(/^Введите/)
    }
    expect(onCreate).not.toHaveBeenCalled()
  })
})
