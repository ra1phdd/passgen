// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VaultItem } from '../hooks/useVault'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { DetailPanel } from './DetailPanel'

const passwordState = vi.hoisted(() => ({
  secret: 'example-secret',
  secretVisible: false,
  toggleSecretVisible: vi.fn(),
  closeSecret: vi.fn(),
  generate: vi.fn(),
  copySecret: vi.fn(),
  error: '',
  generating: false,
}))

vi.mock('../hooks/usePasswordGeneration', async (importOriginal) => ({
  ...await importOriginal<typeof import('../hooks/usePasswordGeneration')>(),
  usePasswordGeneration: (_key: Uint8Array | null, selected: VaultItem | null, rules: VaultItem['rules']) => ({
    secret: passwordState.secret,
    secretVisible: passwordState.secretVisible,
    copied: false,
    error: passwordState.error,
    generating: passwordState.generating,
    canGenerate: (Number.isInteger(rules.length) || rules.length === selected?.rules.length) && rules.length >= 6 && rules.length <= 128,
    copySecret: passwordState.copySecret,
    toggleSecretVisible: passwordState.toggleSecretVisible,
    closeSecret: passwordState.closeSecret,
    generate: passwordState.generate,
  }),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLDivElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  passwordState.toggleSecretVisible.mockClear()
  passwordState.closeSecret.mockReset()
  passwordState.generate.mockClear()
  passwordState.copySecret.mockReset()
  passwordState.secret = 'example-secret'
  passwordState.secretVisible = false
  passwordState.error = ''
  passwordState.generating = false
})

describe('DetailPanel password reveal', () => {
  function renderPanel(overrides: Partial<React.ComponentProps<typeof DetailPanel>> = {}) {
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    containers.push(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
      domain: 'example.com', account: 'Demo.Account+A',
      rules: { length: 16, digits: true, symbols: true },
    }
    const props = {
      selected, vaultKey: new Uint8Array(), rules: selected.rules, rulesChanged: false,
      onRulesChange: vi.fn(), onSaveRules: vi.fn(), onDelete: vi.fn(), onGenerate: vi.fn(),
      ...overrides,
    }
    const render = (change: typeof overrides = {}) => act(() => root.render(
      <ToastProvider><DetailPanel {...props} {...change} /></ToastProvider>,
    ))
    render()
    return { container, render, props }
  }

  it('labels unsaved password previews and prevents ordinary copying until saved', async () => {
    const { container } = renderPanel({ rules: { length: 23, digits: true, symbols: true }, rulesChanged: true })
    const copy = container.querySelector<HTMLButtonElement>('[aria-label="Скопировать пароль"]')!
    expect(container.textContent).toContain('Предпросмотр')
    expect(container.textContent).toContain('Сохраните правила, чтобы скопировать пароль')
    expect(copy.disabled).toBe(true)
    await act(async () => copy.click())
    expect(passwordState.copySecret).not.toHaveBeenCalled()
  })

  it('does not generate a password when Enter is pressed in another dialog', () => {
    passwordState.secret = ''
    const { container } = renderPanel()
    const dialog = container.appendChild(document.createElement('section'))
    dialog.setAttribute('role', 'dialog')
    const focus = dialog.appendChild(document.createElement('h2'))
    focus.tabIndex = -1
    focus.focus()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => { focus.dispatchEvent(event) })
    expect(passwordState.generate).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('does not repeat the generated status inside the result panel', () => {
    const { container } = renderPanel()
    const panel = container.querySelector('article')!
    expect(panel.querySelector('[aria-label="Показать пароль"]')).not.toBeNull()
    expect(panel.textContent).not.toContain('Сгенерирован')
  })

  it('keeps saving rules available after closing the preview', () => {
    const { container, render, props } = renderPanel({ rules: { length: 23, digits: true, symbols: true }, rulesChanged: true })
    expect(container.querySelector('.save-rules-action')).not.toBeNull()
    passwordState.secret = ''
    render()
    const save = container.querySelector<HTMLButtonElement>('.save-rules-action')!
    expect(save?.disabled).toBe(false)
    act(() => save.click())
    expect(props.onSaveRules).toHaveBeenCalledOnce()
  })

  it.each([5, 6.5, 129, Number.NaN])('describes invalid length %s next to the field and blocks saving', (length) => {
    passwordState.secret = ''
    const { container } = renderPanel({ rules: { length, digits: true, symbols: true }, rulesChanged: true })
    act(() => container.querySelector<HTMLButtonElement>('.advanced-toggle')?.click())
    const field = container.querySelector<HTMLInputElement>('input[type="number"]')!
    expect(field.getAttribute('aria-invalid')).toBe('true')
    const hint = document.getElementById(field.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toContain('Целое число от 6 до 128')
    expect(container.querySelector('.rule-summary')?.textContent).not.toContain(`${length} символов`)
    expect(container.querySelector<HTMLButtonElement>('.save-rules-action')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('.generate-button')?.disabled).toBe(true)
  })

  it('shows the actual password length for fractional rules saved by an older version', () => {
    const rules = { length: 6.5, digits: true, symbols: true }
    const { container, props, render } = renderPanel({ rules })
    render({ selected: { ...props.selected!, rules } })
    expect(container.querySelector('.rule-summary')?.textContent).toContain(`${passwordState.secret.length} символов`)
    expect(container.textContent).toContain('Сохранённые правила содержат дробную длину')
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Скопировать пароль"]')?.disabled).toBe(false)
  })

  it('names hiding password characters differently from closing the result', () => {
    passwordState.secretVisible = true
    const { container } = renderPanel()
    expect(container.querySelectorAll('button[aria-label="Скрыть пароль"]')).toHaveLength(1)
    expect(container.querySelector('button[aria-label="Закрыть результат"]')).not.toBeNull()
  })

  it('moves focus from closing the result to the generate button', () => {
    const { container, render } = renderPanel()
    const close = container.querySelectorAll<HTMLButtonElement>('.secret-box .icon-button')[1]
    passwordState.closeSecret.mockImplementation(() => { passwordState.secret = '' })
    close.focus()
    act(() => close.click())
    render()
    expect(document.activeElement).toBe(container.querySelector('.generate-button'))
  })

  it('moves focus from manual generation to the password reveal button when the result appears', () => {
    passwordState.secret = ''
    const { container, render } = renderPanel()
    const generate = container.querySelector<HTMLButtonElement>('.generate-button')!
    generate.focus()
    act(() => generate.click())
    passwordState.generating = true
    render()
    expect(document.activeElement).toBe(generate)
    passwordState.secret = 'synthetic-result'
    passwordState.generating = false
    render()
    expect(document.activeElement).toBe(container.querySelector('.secret-reveal'))
  })

  it('exposes password visibility toggle as a named keyboard-operable button', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1',
      nonce: '',
      ciphertext: '',
      version: 1,
      revision: 'fixture',
      domain: 'example.com',
      account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    const revealButton = container.querySelector<HTMLButtonElement>('[aria-label="Показать пароль"]')
    expect(revealButton).not.toBeNull()
    expect(revealButton?.textContent).toContain('example-secret')
    act(() => revealButton?.click())
    expect(passwordState.toggleSecretVisible).toHaveBeenCalledOnce()
  })

  it('does not hijack Enter when another button has keyboard focus', () => {
    passwordState.secret = ''
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1',
      nonce: '',
      ciphertext: '',
      version: 1,
      revision: 'fixture',
      domain: 'example.com',
      account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    const deleteButton = container.querySelector<HTMLButtonElement>('.detail-head button')!
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => deleteButton.dispatchEvent(enter))

    expect(enter.defaultPrevented).toBe(false)
    expect(passwordState.generate).not.toHaveBeenCalled()
  })

  it('exposes the custom rules editor state to assistive technology', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
      domain: 'example.com', account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    const toggle = container.querySelector<HTMLButtonElement>('.advanced-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('detail-rules-editor')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('explains when copying the generated password fails', async () => {
    passwordState.copySecret.mockRejectedValue(new Error('clipboard unavailable'))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1',
      nonce: '',
      ciphertext: '',
      version: 1,
      revision: 'fixture',
      domain: 'example.com',
      account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    const copyButton = container.querySelector<HTMLButtonElement>('[aria-label="Скопировать пароль"]')!
    await act(async () => copyButton.click())

    expect(container.textContent).toContain('Не удалось скопировать пароль')
  })

  it('announces password generation errors and offers retry', () => {
    passwordState.secret = ''
    passwordState.error = 'Не удалось сгенерировать пароль'
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
      domain: 'example.com', account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Не удалось сгенерировать пароль')
    act(() => container.querySelector<HTMLButtonElement>('.generate-button')?.click())
    expect(passwordState.generate).toHaveBeenCalledOnce()
  })

  it('disables manual generation while a password is being generated', () => {
    passwordState.secret = ''
    passwordState.generating = true
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const selected: VaultItem = {
      id: 'item-1', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
      domain: 'example.com', account: 'user',
      rules: { length: 16, digits: true, symbols: true },
    }

    act(() => root.render(
      <ToastProvider>
        <DetailPanel
          selected={selected}
          vaultKey={new Uint8Array()}
          rules={selected.rules}
          onRulesChange={vi.fn()}
          onSaveRules={vi.fn()}
          onDelete={vi.fn()}
          onGenerate={vi.fn()}
          rulesChanged={false}
        />
      </ToastProvider>
    ))

    const button = container.querySelector<HTMLButtonElement>('.generate-button')!
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.textContent).toContain('Генерируем')
    act(() => button.click())
    expect(passwordState.generate).not.toHaveBeenCalled()
  })
})
