// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { TotpSetupModal } from './TotpSetupModal'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: ReturnType<typeof createRoot>[] = []
const containers: HTMLElement[] = []
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

afterEach(() => {
  vi.useRealTimers()
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
  } else {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
})

describe('TotpSetupModal TOTP input', () => {
  it('opens at the setup heading instead of jumping to the OTP field', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={{ qr_data: '', uri: '', secret: '', backup_codes: [] }}
          code=""
          error=""
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    expect(container.querySelector('.modal-heading h2')?.hasAttribute('data-dialog-initial-focus')).toBe(true)
    expect(document.activeElement).toBe(container.querySelector('.modal-heading h2'))
  })

  it('restores focus to the actual launcher after it lost focus during the setup request', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const returnFocus = { current: null as HTMLElement | null }
    const render = (open: boolean, loading = false) => act(() => root.render(
      <ToastProvider>
        <button id="totp-launcher" disabled={loading}>Настроить TOTP</button>
        {open && <TotpSetupModal
          setup={{ qr_data: '', uri: '', secret: '', backup_codes: [] }}
          code=""
          error=""
          returnFocus={returnFocus}
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={() => render(false)}
        />}
      </ToastProvider>
    ))
    render(false)
    const launcher = container.querySelector<HTMLButtonElement>('#totp-launcher')!
    returnFocus.current = launcher
    launcher.focus()
    render(false, true)
    launcher.blur() // JSDOM does not replicate Chromium's blur on disabling the button.
    expect(launcher.disabled).toBe(true)
    render(true)
    expect(container.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('.modal-close')!.click())
    expect(launcher.disabled).toBe(false)
    expect(document.activeElement).toBe(launcher)
  })

  it('keeps recovery codes in the same dialog until the user finishes explicitly', async () => {
    const setup = { qr_data: '', uri: '', secret: '', backup_codes: ['test-first', 'test-second'] }
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onClose = vi.fn()
    const render = (confirmed: boolean) => act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code=""
          error=""
          confirmed={confirmed}
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={onClose}
        />
      </ToastProvider>
    ))

    render(false)
    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('сохраните резервные коды')
    render(true)

    expect(container.querySelector('[role="dialog"]')).toBe(dialog)
    expect(container.querySelector('#totp-setup')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Резервные коды')
    expect([...dialog.querySelectorAll('li code')].map((item) => item.textContent)).toEqual(setup.backup_codes)
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(onClose).not.toHaveBeenCalled()

    const buttons = [...dialog.querySelectorAll('button')]
    await act(async () => buttons.find((button) => button.textContent?.trim() === 'Скопировать коды')!.click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith(setup.backup_codes.join('\n'))
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('Коды скопированы.')
    expect(onClose).not.toHaveBeenCalled()
    act(() => buttons.find((button) => button.textContent?.trim() === 'Завершить')!.click())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps recovery codes available when clipboard access fails', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('permission denied')) },
    })
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onClose = vi.fn()
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={{ qr_data: '', uri: '', secret: '', backup_codes: ['test-recovery-code'] }}
          code=""
          error=""
          confirmed
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={onClose}
        />
      </ToastProvider>
    ))

    await act(async () => [...container.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Скопировать коды')!.click())
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Не удалось скопировать коды. Сохраните их вручную.')
    expect(container.querySelector('.backup-codes code')?.textContent).toBe('test-recovery-code')
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each(['', '12345'])('explains invalid-length input without submitting (%j)', (code) => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onConfirm = vi.fn((event: React.FormEvent) => event.preventDefault())
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={{ qr_data: '', uri: '', secret: '', backup_codes: [] }}
          code={code}
          error=""
          onCodeChange={vi.fn()}
          onConfirm={onConfirm}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Введите ровно 6 цифр из приложения.')
    expect(onConfirm).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(container.querySelector('#totp-setup'))
  })

  it('accepts a complete externally filled code and preserves leading zeroes', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onCodeChange = vi.fn()
    const setup = { qr_data: '', uri: '', secret: '', backup_codes: [] }
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code=""
          error=""
          loading={false}
          onCodeChange={onCodeChange}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    const input = container.querySelector<HTMLInputElement>('#totp-setup')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '000123')
    act(() => input.dispatchEvent(new Event('input', { bubbles: true })))

    expect(input.autocomplete).toBe('one-time-code')
    expect(input.name).toBe('totp')
    expect(onCodeChange).toHaveBeenLastCalledWith('000123')

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    const headingId = dialog?.getAttribute('aria-labelledby')
    expect(headingId).toBeTruthy()
    expect(dialog?.querySelector(`#${headingId}`)?.textContent).toBe('Двухфакторная защита')
  })

  it('submits its own form when the code is complete', () => {
    vi.useFakeTimers()
    const unrelatedForm = document.createElement('form')
    document.body.prepend(unrelatedForm)
    containers.push(unrelatedForm)
    const unrelatedSubmit = vi.spyOn(unrelatedForm, 'requestSubmit')
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const setup = { qr_data: 'data:image/png;base64,abc', uri: '', secret: '', backup_codes: [] }

    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code=""
          error=""
          loading={false}
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    const ownForm = container.querySelector('form')!
    const ownSubmit = vi.spyOn(ownForm, 'requestSubmit').mockImplementation(() => {})
    const input = container.querySelector<HTMLInputElement>('#totp-setup')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '123456')
    act(() => input.dispatchEvent(new Event('input', { bubbles: true })))
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code="123456"
          error=""
          loading={false}
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))
    act(() => vi.advanceTimersByTime(100))

    expect(ownSubmit).toHaveBeenCalledOnce()
    expect(unrelatedSubmit).not.toHaveBeenCalled()
    unrelatedForm.remove()
  })

  it('does not auto-submit a code that was shortened before the submit delay', () => {
    vi.useFakeTimers()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onConfirm = vi.fn()
    const setup = { qr_data: '', uri: '', secret: '', backup_codes: [] }

    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code=""
          error=""
          onCodeChange={vi.fn()}
          onConfirm={onConfirm}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    const form = container.querySelector('form')!
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
    const input = container.querySelector<HTMLInputElement>('#totp-setup')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '123456')
    act(() => input.dispatchEvent(new Event('input', { bubbles: true })))
    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code="12345"
          error=""
          onCodeChange={vi.fn()}
          onConfirm={onConfirm}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))
    act(() => vi.advanceTimersByTime(100))

    expect(submit).not.toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('does not submit again after Enter beats the auto-submit delay', () => {
    vi.useFakeTimers()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onConfirm = vi.fn()
    const setup = { qr_data: '', uri: '', secret: '', backup_codes: [] }
    function Harness() {
      const [code, setCode] = React.useState('')
      return (
        <ToastProvider>
          <TotpSetupModal setup={setup} code={code} error="" onCodeChange={setCode} onConfirm={onConfirm} onClose={vi.fn()} />
        </ToastProvider>
      )
    }
    act(() => root.render(<Harness />))
    const input = container.querySelector<HTMLInputElement>('#totp-setup')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '123456')
    act(() => input.dispatchEvent(new Event('input', { bubbles: true })))
    act(() => container.querySelector('form')!.requestSubmit())
    act(() => vi.advanceTimersByTime(100))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('disables code entry and confirmation while setup is loading', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const setup = { qr_data: 'data:image/png;base64,abc', uri: '', secret: '', backup_codes: [] }

    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code="123456"
          error=""
          loading
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    expect(container.querySelector<HTMLInputElement>('#totp-setup')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('.primary')?.disabled).toBe(true)
  })

  it('announces when the TOTP URI cannot be copied', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('permission denied')) },
    })
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const setup = { qr_data: 'data:image/png;base64,abc', uri: 'otpauth://totp/example', secret: '', backup_codes: [] }

    act(() => root.render(
      <ToastProvider>
        <TotpSetupModal
          setup={setup}
          code=""
          error=""
          loading={false}
          onCodeChange={vi.fn()}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Скопировать URI"]')?.click())

    expect(container.textContent).toContain('Не удалось скопировать URI')
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('Не удалось скопировать URI')
  })
})
