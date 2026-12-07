// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VaultItem } from '../hooks/useVault'
import { VaultList } from './VaultList'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

const item: VaultItem = {
  id: 'item-1',
  nonce: '',
  ciphertext: '',
  version: 1,
  revision: 'fixture',
  domain: 'example.com',
  account: 'user',
  rules: { length: 16, digits: true, symbols: true },
}

describe('VaultList keyboard navigation', () => {
  it('labels saved records without showing the password or derivation rules', () => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const savedPassword = 'Synthetic list fixture'
    act(() => root.render(<VaultList items={[{ ...item, savedPassword }]} selectedId={null} onSelect={vi.fn()} />))

    expect(container.textContent).toContain('Сохранённый · только чтение')
    expect(container.textContent).not.toContain(savedPassword)
    expect(container.querySelector('.item-rules')).toBeNull()
  })

  it.each([[true, true], [true, false], [false, true], [false, false]])('shows only enabled rules (digits %s, symbols %s)', (digits, symbols) => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const row = { ...item, rules: { length: 18, digits, symbols } }

    act(() => root.render(<VaultList items={[row]} selectedId={null} onSelect={vi.fn()} />))

    const rules = container.querySelector('[role="img"]')
    expect(rules?.querySelector('.item-length')?.textContent).toBe('18')
    expect(rules?.getAttribute('aria-label')).toBe(`Длина: 18${digits ? ', цифры' : ''}${symbols ? ', спецсимволы' : ''}`)
    expect(!!rules?.querySelector('[title="Цифры"] svg')).toBe(digits)
    expect(!!rules?.querySelector('[title="Спецсимволы"] svg')).toBe(symbols)
  })

  it('announces which vault item is selected', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<VaultList items={[item]} selectedId={item.id} onSelect={vi.fn()} />))

    expect(container.querySelector('.item-row')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('does not capture arrow keys while focus is outside the list', () => {
    const container = document.createElement('div')
    const outsideButton = document.createElement('button')
    document.body.append(container, outsideButton)
    containers.push(container, outsideButton)
    const root = createRoot(container)
    roots.push(root)
    const onSelect = vi.fn()

    act(() => root.render(<VaultList items={[item]} selectedId={null} onSelect={onSelect} />))

    const arrowDown = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    act(() => outsideButton.dispatchEvent(arrowDown))

    expect(arrowDown.defaultPrevented).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('moves focus from the focused row, not from an unrelated selected row', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const second = { ...item, id: 'item-2', domain: 'other.example' }
    const third = { ...item, id: 'item-3', domain: 'third.example' }
    const onSelect = vi.fn()

    act(() => root.render(<VaultList items={[item, second, third]} selectedId={third.id} onSelect={onSelect} />))
    const [firstRow, secondRow] = container.querySelectorAll<HTMLButtonElement>('ul > li > button')
    firstRow.focus()
    act(() => firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))

    expect(onSelect).toHaveBeenLastCalledWith(second)
    expect(document.activeElement).toBe(secondRow)
  })
})
