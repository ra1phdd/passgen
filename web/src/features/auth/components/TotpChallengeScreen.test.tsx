// @vitest-environment jsdom
import React from 'react'
import { act } from 'react'
import { createRoot, Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TotpChallengeScreen } from './TotpChallengeScreen'

const roots: Root[] = []
const containers: HTMLElement[] = []

function mountScreen(totp = '', onTotpChange = vi.fn(), onCancel = vi.fn()) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  containers.push(container)
  const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
  const render = (value: string, loading = false, ready = true, error = '') =>
    act(() => root.render(
      <TotpChallengeScreen
        totp={value}
        loading={loading}
        ready={ready}
        error={error}
        onTotpChange={onTotpChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    ))
  render(totp)
  return { container, onSubmit, onTotpChange, onCancel, render }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  act(() => input.dispatchEvent(new Event('input', { bubbles: true })))
}

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.useRealTimers()
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

describe('TotpChallengeScreen TOTP input', () => {
  it.each(['000123', '123456'])('retains the complete code as a string: %s', (code) => {
    const { container, onTotpChange, render } = mountScreen()
    const input = container.querySelector<HTMLInputElement>('#totp')!

    setInputValue(input, code)

    expect(onTotpChange).toHaveBeenLastCalledWith(code)
    render(code)
    expect(input.value).toBe(code)
  })

  it('exposes a visible semantic one-time-code input', () => {
    const { container } = mountScreen()
    const input = container.querySelector<HTMLInputElement>('#totp')!

    expect(input.name).toBe('totp')
    expect(input.type).toBe('text')
    expect(input.inputMode).toBe('numeric')
    expect(input.autocomplete).toBe('one-time-code')
    expect(input.pattern).toBe('[0-9]{6}')
    expect(input.maxLength).toBe(6)
    expect(input.getAttribute('aria-hidden')).toBeNull()
    expect(input.getAttribute('aria-label')).toBeNull()
    expect(input.labels?.[0]?.textContent).toBe('Код подтверждения')
    expect(getComputedStyle(input).pointerEvents).not.toBe('none')
  })

  it('accepts a full-code paste in one operation', () => {
    const { container, onTotpChange } = mountScreen()
    const input = container.querySelector<HTMLInputElement>('#totp')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: () => '000123' },
    })

    act(() => input.dispatchEvent(paste))

    expect(onTotpChange).toHaveBeenLastCalledWith('000123')
  })

  it.each(['123 456', '123-456'])('normalizes a formatted code paste: %s', (code) => {
    const { container, onTotpChange } = mountScreen()
    const input = container.querySelector<HTMLInputElement>('#totp')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => code } })

    act(() => input.dispatchEvent(paste))

    expect(paste.defaultPrevented).toBe(true)
    expect(onTotpChange).toHaveBeenLastCalledWith('123456')
  })

  it('does not auto-submit a code that was shortened before the submit delay', () => {
    vi.useFakeTimers()
    const { container, onSubmit, render } = mountScreen()
    const form = container.querySelector('form')!
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
    const input = container.querySelector<HTMLInputElement>('#totp')!

    setInputValue(input, '123456')
    setInputValue(input, '12345')
    render('12345')
    act(() => vi.advanceTimersByTime(100))

    expect(submit).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('cancels scheduled auto-submit when the screen becomes busy', () => {
    vi.useFakeTimers()
    const { container, onSubmit, render } = mountScreen()
    const form = container.querySelector('form')!
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
    setInputValue(container.querySelector<HTMLInputElement>('#totp')!, '123456')
    render('123456', true)
    act(() => vi.advanceTimersByTime(100))

    expect(submit).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('accepts an external autofill event and retains it on rerender', () => {
    const { container, onTotpChange, render } = mountScreen()
    const input = container.querySelector<HTMLInputElement>('#totp')!

    setInputValue(input, '123456')
    expect(onTotpChange).toHaveBeenLastCalledWith('123456')
    render('123456')
    expect(input.value).toBe('123456')
  })

  it('submits its own form when the code is complete', () => {
    vi.useFakeTimers()
    const unrelatedForm = document.createElement('form')
    document.body.prepend(unrelatedForm)
    containers.push(unrelatedForm)
    const unrelatedSubmit = vi.spyOn(unrelatedForm, 'requestSubmit')
    const { container } = mountScreen()
    const ownForm = container.querySelector('form')!
    const ownSubmit = vi.spyOn(ownForm, 'requestSubmit').mockImplementation(() => {})

    setInputValue(container.querySelector<HTMLInputElement>('#totp')!, '123456')
    act(() => vi.advanceTimersByTime(100))

    expect(ownSubmit).toHaveBeenCalledOnce()
    expect(unrelatedSubmit).not.toHaveBeenCalled()
    unrelatedForm.remove()
    vi.useRealTimers()
  })

  it.each(['', '123'])('does not send an empty or incomplete app code: %j', (code) => {
    const { container, onSubmit } = mountScreen(code)
    act(() => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(container.querySelector('[role="alert"]')?.textContent ?? '').toContain('6 цифр')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(container.querySelector('#totp'))
    expect(container.querySelector('#totp')?.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('#totp')?.getAttribute('aria-describedby')).toBe('challenge-error')
  })

  it('associates the server rejection with the app code field', () => {
    const { container, render } = mountScreen()
    render('123456', false, true, 'Код не принят')
    expect(container.querySelector('#totp')?.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('#totp')?.getAttribute('aria-describedby')).toBe('challenge-error')
    expect(container.querySelector('#challenge-error')?.textContent).toBe('Код не принят')
  })

  it('accepts a complete issued-format backup code without auto-submitting', () => {
    vi.useFakeTimers()
    const { container, onTotpChange, onSubmit, render } = mountScreen()
    const code = `a-_B${'z'.repeat(39)}`
    const switchCode = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Использовать резервный код'))
    expect(switchCode).toBeDefined()
    act(() => switchCode?.click())
    const input = container.querySelector<HTMLInputElement>('#backup-code')!
    setInputValue(input, code)
    expect(onTotpChange).toHaveBeenLastCalledWith(code)
    render(code)
    expect(input.value).toBe(code)
    act(() => vi.advanceTimersByTime(100))
    expect(onSubmit).not.toHaveBeenCalled()
    act(() => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('offers an explicit way to cancel the challenge', () => {
    const { container, onCancel } = mountScreen()
    const cancelButton = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Отменить вход'))
    expect(cancelButton).toBeDefined()
    act(() => cancelButton?.click())
    expect(onCancel).toHaveBeenCalledOnce()
  })
})
