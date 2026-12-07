// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { VaultTransferDialog } from './VaultTransferDialog'

vi.mock('../transfer/vaultBackup', () => ({
  MAX_BACKUP_SIZE: 32 * 1024 * 1024,
  backupNeedsRecoveryKey: async (file: File) => file.name === 'portable.passgen',
}))

const recovery = 'A'.repeat(43)
const entries = [
  { id: 'one', domain: 'first.example', account: 'alice' },
  { id: 'two', domain: 'second.example', account: 'bob', saved: true },
]
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const container = document.createElement('div')
let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container.remove()
})

function render(exportEntries = entries) {
  const exportPasswords = vi.fn(async () => {})
  const exportBackup = vi.fn(async () => recovery)
  const commit = vi.fn(async (_options: { master: string; selectedIds: ReadonlySet<string> }, _signal: AbortSignal) =>
    ({ added: 1, skipped: 2, conflicts: 1, duplicates: 1 }))
  const prepareImport = vi.fn(async (_options: { file: File; recoveryKey?: string }, _signal: AbortSignal) => ({ entries, commit }))
  const onClose = vi.fn()
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<React.StrictMode><VaultTransferDialog onClose={onClose} entries={exportEntries} exportPasswords={exportPasswords}
    exportBackup={exportBackup} prepareImport={prepareImport} /></React.StrictMode>))
  return { exportPasswords, exportBackup, prepareImport, commit, onClose }
}

const button = (text: string) => [...container.querySelectorAll('button')].find(el => el.textContent?.trim() === text)!
const input = (name: string) => container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
const entryCheckbox = (domain: string) => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
  .find(el => el.closest('label')?.textContent?.includes(domain))!
async function chooseFile(file: File) {
  Object.defineProperty(input('backup-file'), 'files', { configurable: true, value: [file] })
  await act(async () => input('backup-file').dispatchEvent(new Event('change', { bubbles: true })))
}
function enter(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

it('offers only export and import with .passgen selected by default', () => {
  render()
  const tabs = container.querySelectorAll('[aria-label="Действие с хранилищем"] button')
  expect([...tabs].map(tab => tab.textContent)).toEqual(['Экспорт', 'Импорт'])
  expect(tabs[0].getAttribute('aria-pressed')).toBe('true')
  expect(container.querySelector('select')?.value).toBe('passgen')
  expect(input('allow-plaintext')).toBeNull()
  expect(button('Скачать .passgen').disabled).toBe(false)
})

it('requires explicit consent before downloading unencrypted passwords', async () => {
  const { exportPasswords } = render()
  enter(container.querySelector('select')!, 'csv')
  expect(button('Скачать пароли').disabled).toBe(true)
  act(() => input('allow-plaintext').click())
  await act(async () => button('Скачать пароли').click())
  expect(exportPasswords).toHaveBeenCalledWith({ format: 'csv', archivePassword: undefined, selectedIds: new Set(['one', 'two']) }, expect.any(AbortSignal))
  expect(container.querySelector('button[type="submit"]')?.textContent).toBe('Готово!')
  expect(container.textContent).not.toContain('Файл подготовлен к скачиванию')
})

it('sends only checked rows for plaintext and disables the empty selection', async () => {
  const { exportPasswords } = render()
  enter(container.querySelector('select')!, 'csv')
  expect(entryCheckbox('first.example')?.checked).toBe(true)
  expect(entryCheckbox('second.example')?.checked).toBe(true)
  act(() => input('allow-plaintext').click())
  act(() => button('Снять выбор').click())
  expect(button('Скачать пароли').disabled).toBe(true)
  act(() => button('Выбрать все').click())
  expect(entryCheckbox('first.example').checked).toBe(true)
  act(() => entryCheckbox('first.example').click())
  await act(async () => button('Скачать пароли').click())
  expect(exportPasswords).toHaveBeenCalledWith({ format: 'csv', archivePassword: undefined, selectedIds: new Set(['two']) }, expect.any(AbortSignal))
})

it('keeps global selection across pages without rendering the entire list', async () => {
  const many = Array.from({ length: 51 }, (_, n) => ({ id: `${n}`, domain: `entry-${n}.example`, account: 'fixture' }))
  const { exportBackup } = render(many)
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(50)
  expect(entryCheckbox('entry-50.example')).toBeUndefined()
  act(() => button('Снять выбор').click())
  act(() => entryCheckbox('entry-0.example').click())
  act(() => button('Далее').click())
  expect(entryCheckbox('entry-50.example').checked).toBe(false)
  expect(document.activeElement).toBe(entryCheckbox('entry-50.example'))
  act(() => entryCheckbox('entry-50.example').click())
  act(() => button('Назад').click())
  expect(entryCheckbox('entry-0.example').checked).toBe(true)
  expect(container.textContent).toContain('Выбрано: 2 из 51')
  await act(async () => button('Скачать .passgen').click())
  expect(exportBackup).toHaveBeenCalledWith(new Set(['0', '50']), expect.any(AbortSignal))
})

it('does not silently reselect excluded rows when switching export formats', async () => {
  const { exportBackup } = render()
  enter(container.querySelector('select')!, 'csv')
  act(() => entryCheckbox('first.example').click())
  enter(container.querySelector('select')!, 'passgen')
  expect(entryCheckbox('first.example').checked).toBe(false)
  await act(async () => button('Скачать .passgen').click())
  expect(exportBackup).toHaveBeenCalledWith(new Set(['two']), expect.any(AbortSignal))
  enter(container.querySelector('select')!, 'csv')
  expect(entryCheckbox('first.example').checked).toBe(false)
})

it('shows preparation and completion on the backup button and resets when changing tabs', async () => {
  const { exportBackup } = render()
  let finish!: (key: string) => void
  exportBackup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))

  act(() => entryCheckbox('second.example').click())
  act(() => button('Скачать .passgen').click())
  expect(exportBackup).toHaveBeenCalledWith(new Set(['one']), expect.any(AbortSignal))
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.textContent).toBe('Готовим файл…')
  expect(submit.disabled).toBe(true)
  await act(async () => finish(recovery))
  expect(submit.textContent).toBe('Готово!')
  expect(container.querySelector('code')?.textContent).toBe(recovery)
  act(() => button('Импорт').click())
  expect(button('Открыть архив')).toBeDefined()
  expect(container.textContent).not.toContain(recovery)
  act(() => button('Экспорт').click())
  expect(button('Скачать .passgen').disabled).toBe(false)
})

it('keeps failures out of the success state and allows retrying', async () => {
  const { exportBackup } = render()
  exportBackup.mockRejectedValueOnce(new Error('Ошибка экспорта'))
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
  act(() => entryCheckbox('first.example').click())
  await act(async () => button('Скачать пароли').click())
  expect(exportPasswords).toHaveBeenCalledWith({ format: 'txt', archivePassword: 'test-zip-password', selectedIds: new Set(['two']) }, expect.any(AbortSignal))
  expect(input('zip-password').value).toBe('')
})

it('opens a legacy backup without master confirmation and restores only the checked rows', async () => {
  const { prepareImport, commit } = render()
  act(() => button('Импорт').click())
  const file = new File(['test fixture'], 'vault.passgen')
  await chooseFile(file)
  expect(input('master')).toBeNull()
  expect(input('recovery-key')).toBeNull()
  expect(button('Открыть архив')?.disabled).toBe(false)
  await act(async () => button('Открыть архив').click())
  expect(prepareImport).toHaveBeenCalledWith({ file, recoveryKey: undefined }, expect.any(AbortSignal))
  expect(commit).not.toHaveBeenCalled()
  expect(entryCheckbox('first.example').checked).toBe(true)
  expect(entryCheckbox('second.example').checked).toBe(true)
  expect(document.activeElement).toBe(entryCheckbox('first.example'))
  expect(button('Восстановить записи').disabled).toBe(true)
  enter(input('master'), 'test-master-fixture')
  act(() => button('Снять выбор').click())
  expect(button('Восстановить записи').disabled).toBe(true)
  act(() => entryCheckbox('second.example').click())
  await act(async () => button('Восстановить записи').click())
  expect(commit).toHaveBeenCalledWith({ master: 'test-master-fixture', selectedIds: new Set(['two']) }, expect.any(AbortSignal))
  expect(input('master')).toBeNull()
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Добавлено: 1. Пропущено: 2. Конфликтов: 1. Дубликатов не добавлено: 1.')
  expect(prepareImport.mock.calls[0][1].aborted).toBe(true)
  expect(button('Открыть архив').disabled).toBe(true)
  expect(document.activeElement).toBe(input('backup-file'))
  await chooseFile(file)
  expect(button('Открыть архив').disabled).toBe(false)
})

it('clears the portable recovery key before prompting for the target master password', async () => {
  const { prepareImport, commit } = render()
  act(() => button('Импорт').click())
  const file = new File(['test fixture'], 'portable.passgen')
  await chooseFile(file)
  expect(input('master')).toBeNull()
  const keyField = input('recovery-key')
  expect(button('Открыть архив').disabled).toBe(true)
  enter(keyField, recovery)
  await act(async () => button('Открыть архив').click())
  expect(prepareImport).toHaveBeenCalledWith({ file, recoveryKey: recovery }, expect.any(AbortSignal))
  expect(keyField.value).toBe('')
  expect(input('recovery-key')).toBeNull()
  expect(input('master').value).toBe('')
  expect(commit).not.toHaveBeenCalled()
})

it('ignores a late preview when a different file with the same name is selected', async () => {
  const { prepareImport, commit } = render()
  let finishOld!: (value: Awaited<ReturnType<typeof prepareImport>>) => void
  prepareImport.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
  act(() => button('Импорт').click())
  const oldFile = new File(['old fixture'], 'vault.passgen')
  const newFile = new File(['new fixture'], 'vault.passgen')
  await chooseFile(oldFile)
  act(() => button('Открыть архив')?.click())
  expect(prepareImport).toHaveBeenCalledTimes(1)
  await chooseFile(newFile)
  expect(prepareImport.mock.calls[0][1].aborted).toBe(true)
  await act(async () => button('Открыть архив').click())
  await act(async () => finishOld({ entries: [{ id: 'old', domain: 'old.example', account: 'old' }], commit }))
  expect(prepareImport.mock.calls[1][0].file).toBe(newFile)
  expect(entryCheckbox('old.example')).toBeUndefined()
  expect(entryCheckbox('first.example').checked).toBe(true)
})

it('releases the preview when changing tabs and cancels pending work on unmount', async () => {
  const { prepareImport } = render()
  act(() => button('Импорт').click())
  await chooseFile(new File(['fixture'], 'vault.passgen'))
  await act(async () => button('Открыть архив')?.click())
  expect(prepareImport).toHaveBeenCalledTimes(1)
  act(() => button('Экспорт').click())
  expect(prepareImport.mock.calls[0][1].aborted).toBe(true)
  act(() => button('Импорт').click())
  expect(input('master')).toBeNull()
  expect(button('Открыть архив').disabled).toBe(true)
  await chooseFile(new File(['new fixture'], 'vault.passgen'))
  prepareImport.mockImplementationOnce(() => new Promise(() => {}))
  act(() => button('Открыть архив').click())
  act(() => root?.unmount())
  root = undefined
  expect(prepareImport.mock.calls[1][1].aborted).toBe(true)
})

it('clears the target master password on failure but retains the preview for a deliberate retry', async () => {
  const { prepareImport, commit } = render()
  commit.mockRejectedValueOnce(new Error('Неверный мастер-пароль'))
  act(() => button('Импорт').click())
  await chooseFile(new File(['fixture'], 'vault.passgen'))
  await act(async () => button('Открыть архив').click())
  act(() => entryCheckbox('first.example').click())
  enter(input('master'), 'test-master-fixture')
  await act(async () => {
    const form = container.querySelector('form')!
    form.requestSubmit()
    form.requestSubmit()
  })
  expect(commit).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Неверный мастер-пароль')
  expect(container.querySelector('[role="status"]')?.textContent).toBe('')
  expect(input('master').value).toBe('')
  expect(document.activeElement).toBe(input('master'))
  expect(prepareImport.mock.calls[0][1].aborted).toBe(false)
  expect(entryCheckbox('first.example').checked).toBe(false)
})
