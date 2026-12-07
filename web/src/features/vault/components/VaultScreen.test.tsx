// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../shared/context/ToastContext'
import type { VaultItem } from '../hooks/useVault'
import { VaultScreen } from './VaultScreen'

const vaultState = vi.hoisted(() => ({
  setSelected: vi.fn(),
  setQuery: vi.fn(),
  setError: vi.fn(),
  createItem: vi.fn(),
  updateItem: vi.fn(),
  deleteItem: vi.fn(),
  loadError: '',
  loading: false,
  requestDelete: null as (() => void) | null,
  hasItems: true,
  filtered: null as VaultItem[] | null,
  selected: null as VaultItem | null,
  secondItem: {
    id: 'item-2', nonce: '', ciphertext: '', version: 1,
    domain: 'other.example', account: 'user',
    rules: { length: 20, digits: false, symbols: false },
  } as VaultItem,
  customRules: { length: 24, digits: false, symbols: true },
}))

vi.mock('../hooks/useVault', () => ({
  useVault: () => ({
    items: vaultState.hasItems ? [vaultState.selected ?? item, vaultState.secondItem] : [],
    filtered: vaultState.filtered ?? [vaultState.selected ?? item, vaultState.secondItem],
    selected: vaultState.hasItems ? vaultState.selected ?? item : null,
    setSelected: vaultState.setSelected,
    query: '',
    setQuery: vaultState.setQuery,
    loadError: vaultState.loadError,
    loadVault: vi.fn(),
    unreadableCount: 0,
    setError: vaultState.setError,
    loading: vaultState.loading,
    createItem: vaultState.createItem,
    updateItem: vaultState.updateItem,
    deleteItem: vaultState.deleteItem,
  }),
}))

vi.mock('../../../shared/hooks/useNotifications', () => ({ useNotifications: vi.fn() }))
vi.mock('./DetailPanel', () => ({
  DetailPanel: ({ onDelete, deleteDisabled, onRulesChange, onSaveRules, savingRules, rules }: { onDelete: () => void; deleteDisabled?: boolean; onRulesChange: (rules: Partial<VaultItem['rules']>) => void; onSaveRules: () => void; savingRules?: boolean; rules: unknown }) => {
    vaultState.requestDelete = onDelete
    return (
      <>
        <output data-testid="detail-rules">{JSON.stringify(rules)}</output>
        <button type="button" onClick={() => onRulesChange({ length: 99 })}>Изменить правила</button>
        <button type="button" disabled={savingRules} onClick={onSaveRules}>Сохранить изменения</button>
        <button type="button" onClick={onDelete} disabled={deleteDisabled}>Удалить запись</button>
      </>
    )
  },
}))
vi.mock('./CreatePasswordModal', () => ({
  CreatePasswordModal: ({ onCreate }: { onCreate: (domain: string, account: string, rules: typeof vaultState.customRules) => void }) => (
    <button
      type="button"
      data-testid="create-custom-item"
      onClick={() => onCreate('custom.example', 'user', vaultState.customRules)}
    >
      Создать с правилами
    </button>
  ),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

const roots: Root[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vaultState.selected = null
  vaultState.filtered = null
  vaultState.hasItems = true
  vaultState.createItem.mockReset()
  vaultState.deleteItem.mockReset()
  vaultState.updateItem.mockReset()
  vaultState.loadError = ''
  vaultState.loading = false
  vaultState.requestDelete = null
  window.history.replaceState(null, '')
})

describe('VaultScreen toolbar', () => {
  it('places search before the primary create action while retaining the vault heading for accessibility', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    const search = container.querySelector<HTMLInputElement>('input[aria-label="Поиск"]')!
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Создать')!
    expect(search.closest('.toolbar')).toBe(create.parentElement)
    expect(search.compareDocumentPosition(create)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    const heading = container.querySelector<HTMLHeadingElement>('h1')!
    expect(heading.textContent).toBe('Хранилище')
    expect(heading.tabIndex).toBe(-1)
    expect(container.querySelector('.workspace')?.getAttribute('aria-labelledby')).toBe(heading.id)
  })
})

describe('VaultScreen delete confirmation', () => {
  it.each([
    { scenario: 'initial vault load', loading: true },
    { scenario: 'TOTP loading with items', totpSetupLoading: true },
    { scenario: 'TOTP loading with an empty vault', totpSetupLoading: true, empty: true },
    { scenario: 'open TOTP dialog', route: 'totp-setup' },
    { scenario: 'open admin dialog', route: 'admin' },
  ])('disables competing actions during $scenario', ({ loading, totpSetupLoading, empty, route }) => {
    vaultState.loading = !!loading
    vaultState.hasItems = !empty
    if (!vaultState.hasItems) vaultState.filtered = []
    if (route) window.history.replaceState({ passgenRoute: { type: route } }, '')
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: false }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          totpSetupLoading={totpSetupLoading}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    const creates = [...container.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent === 'Создать')
    expect(creates).toHaveLength(vaultState.hasItems ? 1 : 2)
    for (const create of creates) {
      expect(create.disabled).toBe(true)
      act(() => create.click())
    }
    if (!loading && vaultState.hasItems) {
      const remove = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Удалить запись')!
      expect(remove.disabled).toBe(true)
      act(() => remove.click())
      act(() => vaultState.requestDelete?.())
    }
    expect(container.querySelector('[data-testid="create-custom-item"], [role="dialog"]')).toBeNull()
    expect(window.history.state?.passgenVaultDialog).toBeUndefined()
  })

  it('uses the newly created item rules immediately in the detail panel', async () => {
    const createdItem: VaultItem = {
      ...item,
      id: 'custom-item',
      domain: 'custom.example',
      rules: vaultState.customRules,
    }
    vaultState.createItem.mockImplementation(async () => {
      vaultState.selected = createdItem
      return { item: createdItem }
    })
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Создать')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="create-custom-item"]')?.click()
    })

    expect(container.querySelector('[data-testid="detail-rules"]')?.textContent).toBe(
      JSON.stringify(vaultState.customRules)
    )
  })

  it('presents a named confirmation dialog and focuses the safe action', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => {
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === 'Удалить запись')
        ?.click()
    })

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    const headingId = dialog?.getAttribute('aria-labelledby')
    const descriptionId = dialog?.getAttribute('aria-describedby')
    expect(dialog?.querySelector(`#${headingId}`)?.textContent).toBe('Удалить запись?')
    expect(dialog?.querySelector(`#${descriptionId}`)?.textContent).toContain('example.com — user')
    expect(document.activeElement?.textContent).toBe('Отмена')
  })

  it('keeps delete confirmation open when deletion fails', async () => {
    vaultState.deleteItem.mockResolvedValue('Не удалось удалить запись')
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Удалить запись')?.click()
    })
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find((button) => button.textContent === 'Удалить')
        ?.click()
    })

    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      'Не удалось удалить запись'
    )
    expect(container.querySelector('.workspace [role="alert"]')).toBeNull()
    expect(container.textContent).not.toContain('Запись удалена')
  })

  it('does not describe a failed vault load as an empty vault', () => {
    vaultState.filtered = []
    vaultState.hasItems = false
    vaultState.loadError = 'Не удалось загрузить записи'
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    expect(container.querySelector('.empty h2')?.textContent).toBe('Ошибка загрузки')
    expect(container.querySelector('.empty')?.textContent).not.toContain('Создайте первую запись')
  })

  it('asks before discarding unsaved rules when selecting another record', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Изменить правила')?.click())
    act(() => container.querySelector<HTMLElement>('.brand')?.click())

    expect(confirm).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="detail-rules"]')?.textContent).toContain('99')
    confirm.mockRestore()
  })

  it('records the selected vault item in browser history', () => {
    window.history.replaceState(null, '', window.location.href)
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => [...container.querySelectorAll<HTMLButtonElement>('.item-row')]
      .find((button) => button.textContent?.includes('other.example'))?.click())

    expect(window.history.state?.passgenRoute).toEqual({ type: 'vault-item', id: 'item-2' })
  })

  it('prevents duplicate rule saves while the first save is pending', async () => {
    let finishUpdate!: (item: VaultItem) => void
    vaultState.updateItem.mockImplementation(() => new Promise((resolve) => { finishUpdate = resolve }))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => container.querySelector<HTMLButtonElement>('button')?.click())
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Изменить правила')?.click())
    const save = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Сохранить изменения')!
    await act(async () => { save.click(); save.click() })

    expect(vaultState.updateItem).toHaveBeenCalledOnce()
    const remove = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Удалить запись')!
    expect(remove.disabled).toBe(true)
    act(() => remove.click())
    expect(container.querySelector('[aria-labelledby="delete-confirm-title"]')).toBeNull()
    await act(async () => finishUpdate(item))
  })

  it('does not rebase a local rule draft onto a newer record implicitly', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const props = {
      user: { id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true },
      vaultKey: new Uint8Array(), csrfToken: 'test-token', onLogout: vi.fn(), onStartTOTP: vi.fn(), onOpenAdmin: vi.fn(),
    }
    const render = () => root.render(<ToastProvider><VaultScreen {...props} /></ToastProvider>)
    act(render)
    const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === text)!
    act(() => button('Изменить правила').click())
    expect(container.querySelector('[data-testid="detail-rules"]')?.textContent).toContain('99')

    vaultState.selected = { ...item, revision: 'newer', rules: { ...item.rules, length: 42 } }
    act(render)

    expect(container.querySelector('[data-testid="detail-rules"]')?.textContent).toContain('42')
    await act(async () => button('Сохранить изменения').click())
    expect(vaultState.updateItem).not.toHaveBeenCalled()
  })

  it('keeps delete confirmation open while deletion is pending', async () => {
    let finishDelete!: (result: string) => void
    vaultState.deleteItem.mockImplementation(() => new Promise((resolve) => { finishDelete = resolve }))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => container.querySelector<HTMLButtonElement>('button')?.click())
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Удалить запись')?.click())
    const submit = [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((button) => button.textContent === 'Удалить')!
    await act(async () => { submit.click(); submit.click() })
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))

    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(vaultState.deleteItem).toHaveBeenCalledOnce()
    await act(async () => finishDelete('Не удалось удалить запись'))
  })

  it('keeps the pending delete dialog usable after browser Back', async () => {
    let finishDelete!: (result: string) => void
    vaultState.deleteItem.mockImplementation(() => new Promise((resolve) => { finishDelete = resolve }))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))

    act(() => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Удалить запись')!.click())
    const deletePosition = window.history.state
    act(() => container.querySelector<HTMLButtonElement>('[role="dialog"] button.primary')!.click())

    const goBack = () => new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true })
      window.history.back()
    })
    await act(goBack)
    expect(container.querySelector<HTMLButtonElement>('[role="dialog"] button.primary')?.disabled).toBe(true)
    expect(window.history.state).toEqual(deletePosition)

    await act(async () => finishDelete('Не удалось удалить запись'))
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe('Не удалось удалить запись')
    expect(container.textContent).not.toContain('Запись удалена')
    await act(goBack)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps the active creation attached to the same browser history dialog', async () => {
    let finishCreate!: (result: { error: string }) => void
    vaultState.createItem.mockImplementation(() => new Promise((resolve) => { finishCreate = resolve }))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(
      <ToastProvider>
        <VaultScreen
          user={{ id: 'user-1', username: 'admin', role: 'admin', totp_enabled: true }}
          vaultKey={new Uint8Array()}
          csrfToken="test-token"
          onLogout={vi.fn()}
          onStartTOTP={vi.fn()}
          onOpenAdmin={vi.fn()}
        />
      </ToastProvider>
    ))
    act(() => container.querySelector<HTMLButtonElement>('.create-button')!.click())
    const position = window.history.state
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="create-custom-item"]')!.click())
    await act(() => new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true })
      window.history.back()
    }))

    expect(window.history.state).toEqual(position)
    await act(async () => finishCreate({ error: 'Не удалось подтвердить создание' }))
    expect(vaultState.createItem).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('Запись создана')
  })
})
