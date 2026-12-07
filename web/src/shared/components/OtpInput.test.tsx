// @vitest-environment jsdom
import React, { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OtpInput } from './OtpInput'
import { createRoot } from 'react-dom/client'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function mountInput(value: string, props: Partial<React.ComponentProps<typeof OtpInput>> = {}) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  act(() => root.render(<OtpInput value={value} onChange={onChange} {...props} />))
  return { container, onChange, root }
}

describe('OtpInput', () => {
  it.each(['0001234', 'backup-123456-fixture'])('does not auto-submit ambiguous clipboard text: %s', (text) => {
    const onComplete = vi.fn()
    const { container, root, onChange } = mountInput('', { onComplete })
    const input = container.querySelector<HTMLInputElement>('input')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => text } })
    try {
      act(() => { input.dispatchEvent(paste) })
      expect(paste.defaultPrevented).toBe(true)
      expect(onChange).not.toHaveBeenCalled()
      expect(onComplete).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })

  it('accepts a pasted six-digit code with leading zeros', () => {
    const onComplete = vi.fn()
    const { container, root, onChange } = mountInput('', { onComplete })
    const input = container.querySelector<HTMLInputElement>('input')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '000 123' } })
    try {
      act(() => { input.dispatchEvent(paste) })
      expect(onChange).toHaveBeenCalledExactlyOnceWith('000123')
      expect(onComplete).toHaveBeenCalledExactlyOnceWith('000123')
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })

  it.each(['000123', '123456'])('retains all six digits in the controlled value: %s', (code) => {
    const { container, root, onChange } = mountInput(code)
    const input = container.querySelector<HTMLInputElement>('input')!

    expect(input.value).toBe(code)
    act(() => root.unmount())
    container.remove()
    expect(onChange).not.toHaveBeenCalled()
  })
})
