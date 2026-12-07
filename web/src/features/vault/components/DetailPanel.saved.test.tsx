// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { generatePassword } from '../../../generator'
import { ToastProvider } from '../../../shared/context/ToastContext'
import type { VaultItem } from '../hooks/useVault'
import { DetailPanel } from './DetailPanel'

vi.mock('../../../generator', () => ({ generatePassword: vi.fn() }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('saved record details', () => {
  it('reveals, copies, closes and deletes a read-only record without rendering rules or exposing its hidden text', async () => {
    const savedPassword = '  Synthetic-é\u0301🔑  '
    const selected: VaultItem = {
      id: 'item-saved', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
      domain: 'example.test', account: 'fixture', rules: { length: 16, digits: true, symbols: false }, savedPassword,
    }
    const vaultKey = new Uint8Array(32)
    const onDelete = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue(savedPassword)
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText } })
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    try {
      act(() => root.render(
        <ToastProvider>
          <DetailPanel
            selected={selected}
            vaultKey={vaultKey}
            rules={{ ...selected.rules, length: 1 }}
            rulesChanged
            onRulesChange={vi.fn()}
            onSaveRules={vi.fn()}
            onDelete={onDelete}
            onGenerate={vi.fn()}
          />
        </ToastProvider>,
      ))
      const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      expect(container.textContent).toContain('Сохранённый · только чтение')
      expect(container.textContent).not.toContain(savedPassword)
      expect(container.querySelector('.advanced-toggle, .save-rules-action, .rule-summary')).toBeNull()
      expect(container.textContent).not.toContain('Предпросмотр')
      const reveal = button('Показать пароль')
      act(() => reveal.click())
      expect(reveal.querySelector('.secret-text')?.textContent).toBe(savedPassword)
      act(() => button('Скрыть пароль').click())
      expect(container.textContent).not.toContain(savedPassword)

      const copy = button('Скопировать пароль')
      expect(copy.disabled).toBe(false)
      await act(async () => copy.click())
      expect(writeText).toHaveBeenLastCalledWith(savedPassword)
      await act(async () => button('Закрыть результат').click())
      expect(writeText).toHaveBeenLastCalledWith('')
      expect(container.querySelector('.secret-box')).toBeNull()
      const open = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes('Открыть сохранённый пароль'))!
      expect(document.activeElement).toBe(open)
      act(() => open.click())
      expect(document.activeElement).toBe(button('Показать пароль'))
      expect(container.textContent).not.toContain(savedPassword)
      act(() => button('Удалить запись').click())
      expect(onDelete).toHaveBeenCalledOnce()
      expect(generatePassword).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      container.remove()
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })
})
