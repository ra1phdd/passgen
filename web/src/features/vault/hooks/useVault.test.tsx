// @vitest-environment jsdom
import React, { act, useCallback } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { vaultAPI } from '../../../core/api'
import { decryptVaultItem } from '../../../core/crypto'
import { useVault, type VaultItem } from './useVault'

vi.mock('../../../core/api', () => ({
  vaultAPI: {
    getItems: vi.fn(),
    createItem: vi.fn(),
    updateItem: vi.fn(),
    deleteItem: vi.fn(),
  },
}))
vi.mock('../../../core/crypto', () => ({
  encryptVaultItem: vi.fn().mockResolvedValue({ nonce: 'new-nonce', ciphertext: 'new-ciphertext', version: 1 }),
  decryptVaultItem: vi.fn(),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []
const vaultKey = new Uint8Array([1])

function Harness({ onSelected }: { onSelected: (item: VaultItem | null) => void }) {
  const state = useVault(vaultKey, 'user-1', 'csrf-token')
  const notifySelected = useCallback(() => onSelected(state.selected), [onSelected, state.selected])
  React.useEffect(notifySelected, [notifySelected])
  const [deleteResult, setDeleteResult] = React.useState('pending')
  const [created, setCreated] = React.useState<VaultItem>()

  return (
    <>
      <output data-testid="rules">{JSON.stringify(state.filtered[0]?.rules ?? null)}</output>
      <output data-testid="loading">{String(state.loading)}</output>
      <output data-testid="selected">{state.selected?.id ?? 'none'}</output>
      <output data-testid="error">{state.error}</output>
      <output data-testid="delete-result">{deleteResult}</output>
      <output data-testid="created-rules">{JSON.stringify(created?.rules ?? null)}</output>
      <input aria-label="Search" value={state.query} onChange={(event) => state.setQuery(event.target.value)} />
      <button type="button" onClick={() => state.setSelected(state.filtered[0] ?? null)}>Select item</button>
      <button
        type="button"
        onClick={() => void state.createItem('example.com', 'user', { length: 32, digits: false, symbols: false }).then((result) => setCreated(result.item))}
      >
        Create alternate rules
      </button>
      <button
        type="button"
        onClick={() => void state.updateItem({ ...state.filtered[0], rules: { length: 32, digits: false, symbols: false } })}
      >
        Update rules
      </button>
      <button
        type="button"
        onClick={() => void state.deleteItem(state.filtered[0]).then((result) => setDeleteResult(String(result)))}
      >
        Delete
      </button>
    </>
  )
}

const original: VaultItem = {
  id: 'item-1',
  nonce: 'nonce',
  ciphertext: 'ciphertext',
  version: 1,
  domain: 'example.com',
  account: 'user',
  rules: { length: 18, digits: true, symbols: true },
}

async function mountHarness(strict = false) {
  vi.mocked(vaultAPI.getItems).mockResolvedValue({ items: [original] })
  vi.mocked(decryptVaultItem).mockImplementation(async (_key, _user, id) => ({
    domain: id === 'item-1' ? 'example.com' : 'custom.example',
    account: 'user',
    rules: original.rules,
  }))
  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  const onSelected = vi.fn()
  const harness = <Harness onSelected={onSelected} />
  await act(async () => root.render(strict ? <React.StrictMode>{harness}</React.StrictMode> : harness))
  return { container, onSelected }
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vi.clearAllMocks()
})

describe('useVault selection and mutations', () => {
  it('does not create until the initial vault snapshot is installed', async () => {
    let finishLoad!: (data: { items: VaultItem[] }) => void
    vi.mocked(vaultAPI.getItems).mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve }))
    vi.mocked(vaultAPI.createItem).mockResolvedValue(undefined)
    const { container } = await mountHarness()
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Create alternate rules')!
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('true')

    await act(async () => create.click())
    expect(vaultAPI.createItem).not.toHaveBeenCalled()

    await act(async () => finishLoad({ items: [] }))
    await act(async () => create.click())
    expect(vaultAPI.createItem).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="rules"]')?.textContent).toContain('32')
  })

  it('ignores a superseded initial list response after a confirmed creation', async () => {
    let finishOldLoad!: (data: { items: VaultItem[] }) => void
    vi.mocked(vaultAPI.getItems).mockImplementationOnce(() => new Promise((resolve) => { finishOldLoad = resolve }))
      .mockResolvedValueOnce({ items: [] })
    vi.mocked(vaultAPI.createItem).mockResolvedValue(undefined)
    const { container } = await mountHarness(true)
    expect(vaultAPI.getItems).toHaveBeenCalledTimes(2)
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Create alternate rules')!

    await act(async () => create.click())
    expect(vaultAPI.createItem).toHaveBeenCalledOnce()
    await act(async () => finishOldLoad({ items: [] }))

    expect(container.querySelector('[data-testid="rules"]')?.textContent).toContain('32')
  })

  it('keeps selection consistent with the currently filtered items', async () => {
    const { container, onSelected } = await mountHarness()

    act(() => container.querySelectorAll('button')[0].click())
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe('item-1')

    await act(async () => {
      const search = container.querySelector<HTMLInputElement>('input')!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(search, 'absent')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(container.querySelector('[data-testid="rules"]')?.textContent).toBe('null')
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe('item-1')
    expect(onSelected).toHaveBeenLastCalledWith(original)
  })

  it('keeps local item rules after a successful update', async () => {
    const { container } = await mountHarness()
    act(() => container.querySelectorAll('button')[0].click())
    vi.mocked(vaultAPI.updateItem).mockResolvedValue(undefined)
    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Update rules')?.click()
    })

    expect(container.querySelector('[data-testid="rules"]')?.textContent).toBe(
      JSON.stringify({ length: 32, digits: false, symbols: false })
    )
  })

  it('clears the selected detail after deleting the selected item', async () => {
    const { container, onSelected } = await mountHarness()
    act(() => container.querySelectorAll('button')[0].click())
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe('item-1')

    vi.mocked(vaultAPI.deleteItem).mockResolvedValue(undefined)
    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Delete')?.click()
    })

    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe('none')
    expect(onSelected).toHaveBeenLastCalledWith(null)
  })

  it('creates the alternate-rules duplicate only after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(vaultAPI.createItem).mockResolvedValue(undefined)
    const { container } = await mountHarness()

    await act(async () => {
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === 'Create alternate rules')
        ?.click()
    })

    expect(vaultAPI.createItem).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="created-rules"]')?.textContent).toBe(
      JSON.stringify({ length: 32, digits: false, symbols: false })
    )
  })

  it('does not replace local rules when persisting an update fails', async () => {
    const { container } = await mountHarness()
    act(() => container.querySelectorAll('button')[0].click())
    vi.mocked(vaultAPI.updateItem).mockRejectedValue(new Error('save failed'))

    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Update rules')?.click()
    })

    expect(container.querySelector('[data-testid="rules"]')?.textContent).toBe(
      JSON.stringify(original.rules)
    )
    expect(container.querySelector('[data-testid="error"]')?.textContent).not.toBe('')
  })

  it('returns failure and retains the selected item when delete persistence fails', async () => {
    const { container } = await mountHarness()
    act(() => container.querySelectorAll('button')[0].click())
    vi.mocked(vaultAPI.deleteItem).mockRejectedValue(new Error('delete failed'))

    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Delete')?.click()
    })

    expect(container.querySelector('[data-testid="delete-result"]')?.textContent).toBe('Не удалось выполнить запрос. Попробуйте снова.')
    expect(container.querySelector('[data-testid="selected"]')?.textContent).toBe('item-1')
    expect(container.querySelector('[data-testid="error"]')?.textContent).toBe('')
  })
})
