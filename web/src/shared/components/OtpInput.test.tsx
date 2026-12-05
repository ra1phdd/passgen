// @vitest-environment jsdom
import React, { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OtpInput } from './OtpInput'
import { createRoot } from 'react-dom/client'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function mountInput(value: string, onChange = vi.fn()) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<OtpInput value={value} onChange={onChange} />))
  return { container, onChange, root }
}

describe('OtpInput', () => {
  it.each(['000123', '123456'])('retains all six digits in the controlled value: %s', (code) => {
    const { container, root, onChange } = mountInput(code)
    const input = container.querySelector<HTMLInputElement>('input')!

    expect(input.value).toBe(code)
    act(() => root.unmount())
    container.remove()
    expect(onChange).not.toHaveBeenCalled()
  })
})
