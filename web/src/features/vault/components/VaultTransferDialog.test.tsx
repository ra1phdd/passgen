// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { VaultTransferDialog } from './VaultTransferDialog'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const container = document.createElement('div')
let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container.remove()
})

function render() {
  const exportPasswords = vi.fn(async () => {})
  const exportBackup = vi.fn(async () => {})
  const importBackup = vi.fn(async () => ({ added: 2, skipped: 3, conflicts: 1 }))
  const onClose = vi.fn()
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<VaultTransferDialog onClose={onClose} exportPasswords={exportPasswords}
    exportBackup={exportBackup} importBackup={importBackup} />))
  return { exportPasswords, exportBackup, importBackup, onClose }
}

const button = (text: string) => [...container.querySelectorAll('button')].find(el => el.textContent?.trim() === text)!
const input = (name: string) => container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
function enter(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

it('requires explicit consent before downloading unencrypted passwords', async () => {
  const { exportPasswords } = render()
  expect(button('Скачать пароли').disabled).toBe(true)
  act(() => input('allow-plaintext').click())
  await act(async () => button('Скачать пароли').click())
  expect(exportPasswords).toHaveBeenCalledWith({ format: 'csv', archivePassword: undefined }, expect.any(AbortSignal))
  expect(container.querySelector('button[type="submit"]')?.textContent).toBe('Готово!')
  expect(container.textContent).not.toContain('Файл подготовлен к скачиванию')
})

it('shows preparation and completion on the backup button and resets when changing tabs', async () => {
  const { exportBackup } = render()
  let finish!: () => void
  exportBackup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))

  act(() => button('Копия .passgen').click())
  act(() => button('Скачать .passgen').click())
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.textContent).toBe('Готовим файл…')
  expect(submit.disabled).toBe(true)
  await act(async () => finish())
  expect(submit.textContent).toBe('Готово!')
  act(() => button('Пароли').click())
  expect(button('Скачать пароли')).toBeDefined()
})

it('keeps failures out of the success state and allows retrying', async () => {
  const { exportBackup } = render()
  exportBackup.mockRejectedValueOnce(new Error('Ошибка экспорта'))
  act(() => button('Копия .passgen').click())
  await act(async () => button('Скачать .passgen').click())
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Ошибка экспорта')
  expect(button('Скачать .passgen').disabled).toBe(false)
})

it('lets the user request a password-protected TXT export instead of plaintext', async () => {
  const { exportPasswords } = render()
  enter(container.querySelector('select')!, 'txt')
  act(() => input('encrypt-zip').click())
  expect(button('Скачать пароли').disabled).toBe(true)
  enter(input('zip-password'), 'test-zip-password')
  enter(input('zip-repeat'), 'test-zip-password')
  await act(async () => button('Скачать пароли').click())
  expect(exportPasswords).toHaveBeenCalledWith({ format: 'txt', archivePassword: 'test-zip-password' }, expect.any(AbortSignal))
  expect(input('zip-password').value).toBe('')
})

it('reports restores and conflicts without keeping the master password in the form', async () => {
  const { importBackup } = render()
  act(() => button('Импорт .passgen').click())
  const file = new File(['test fixture'], 'vault.passgen')
  Object.defineProperty(input('backup-file'), 'files', { value: [file] })
  act(() => input('backup-file').dispatchEvent(new Event('change', { bubbles: true })))
  expect(button('Восстановить записи').disabled).toBe(true)
  enter(input('master'), 'test-master-fixture')
  await act(async () => button('Восстановить записи').click())
  expect(importBackup).toHaveBeenCalledWith({ file, master: 'test-master-fixture' }, expect.any(AbortSignal))
  expect(input('master').value).toBe('')
  expect(container.querySelector('button[type="submit"]')?.textContent).toContain('Добавлено: 2. Пропущено: 3. Конфликтов: 1.')
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Добавлено: 2. Пропущено: 3. Конфликтов: 1.')
  enter(input('master'), 'test-master-again')
  expect(button('Восстановить записи').disabled).toBe(false)
})
