// @vitest-environment jsdom
import React, { act, useCallback } from 'react'
import { createRoot, type Root } from 'react-dom/client'
// @ts-expect-error The browser tsconfig does not include Node types.
import { webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { vaultAPI } from '../../../core/api'
import { decryptVaultItem, encryptVaultItem } from '../../../core/crypto'
import { decryptVaultItem as openEncryptedItem, encrypt as sealBytes, encryptVaultItem as sealVaultItem } from '../../../crypto'
import { savePendingVaultCreate } from './pendingVaultCreate'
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
  encryptVaultItem: vi.fn().mockResolvedValue({ nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA', version: 1 }),
  decryptVaultItem: vi.fn(),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []
const vaultKey = new Uint8Array(32).fill(1)

const alternateRules = { length: 32, digits: false, symbols: false }

function Harness({ onSelected, draftRules }: { onSelected: (item: VaultItem | null) => void; draftRules: VaultItem['rules'] }) {
  const state = useVault(vaultKey, 'user-1', 'csrf-token')
  const notifySelected = useCallback(() => onSelected(state.selected), [onSelected, state.selected])
  React.useEffect(notifySelected, [notifySelected])
  const [deleteResult, setDeleteResult] = React.useState('pending')
  const [created, setCreated] = React.useState<VaultItem>()
  const [createError, setCreateError] = React.useState('')

  return (
    <>
      <output data-testid="rules">{JSON.stringify(state.filtered[0]?.rules ?? null)}</output>
      <output data-testid="revision">{state.filtered[0]?.revision}</output>
      <output data-testid="ids">{state.items.map((item) => item.id).join(',')}</output>
      <output data-testid="loading">{String(state.loading)}</output>
      <output data-testid="unreadable">{state.unreadableCount}</output>
      <output data-testid="recovery">{state.recovery}</output>
      <output data-testid="selected">{state.selected?.id ?? 'none'}</output>
      <output data-testid="error">{state.error}</output>
      <output data-testid="delete-result">{deleteResult}</output>
      <output data-testid="created-rules">{JSON.stringify(created?.rules ?? null)}</output>
      <output data-testid="create-error">{createError}</output>
      <input aria-label="Search" value={state.query} onChange={(event) => state.setQuery(event.target.value)} />
      <button type="button" onClick={() => state.setSelected(state.filtered[0] ?? null)}>Select item</button>
      <button
        type="button"
        onClick={() => void state.createItem('example.com', 'user', draftRules).then((result) => {
          setCreated(result.item)
          setCreateError(result.error ?? '')
        })}
      >
        Create alternate rules
      </button>
      <button
        type="button"
        onClick={() => void state.updateItem({ ...state.filtered[0], rules: draftRules })}
      >
        Update rules
      </button>
      <button
        type="button"
        onClick={() => void state.deleteItem(state.filtered[0]).then((result) => setDeleteResult(String(result)))}
      >
        Delete
      </button>
      <button type="button" onClick={() => void state.loadVault()}>Refresh</button>
      <button type="button" onClick={() => void state.retryRecoveredCreate()}>Retry pending create</button>
      <button type="button" onClick={() => {
        const draft = { ...state.filtered[0], rules: draftRules }
        delete draft.savedPassword
        void state.updateItem(draft)
      }}>Update without saved field</button>
    </>
  )
}

const original: VaultItem = {
  id: 'item-1',
  nonce: 'nonce',
  ciphertext: 'ciphertext',
  version: 1,
  revision: 'original',
  domain: 'example.com',
  account: 'user',
  rules: { length: 18, digits: true, symbols: true },
}

async function mountHarness(strict = false, draftRules = alternateRules) {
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
  const harness = <Harness onSelected={onSelected} draftRules={draftRules} />
  await act(async () => root.render(strict ? <React.StrictMode>{harness}</React.StrictMode> : harness))
  return { container, onSelected }
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vi.mocked(vaultAPI.getItems).mockReset()
  vi.mocked(vaultAPI.createItem).mockReset()
  vi.mocked(vaultAPI.updateItem).mockReset()
  vi.mocked(decryptVaultItem).mockReset()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('useVault selection and mutations', () => {
  it('loads the exact saved password only from the encrypted payload and allows deletion', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const savedPassword = '  Synthetic-é\u0301🔑  '
    const sealed = await sealVaultItem(vaultKey, 'user-1', original.id, {
      domain: original.domain, account: original.account, rules: original.rules, savedPassword,
    })
    const row = { id: original.id, revision: original.revision, ...sealed }
    const noisyRow = { ...row, savedPassword: 'ignored plain fixture' }
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [noisyRow] })
    let opening: ReturnType<typeof openEncryptedItem>
    vi.mocked(decryptVaultItem).mockImplementationOnce((...args) => opening = openEncryptedItem(...args))
    vi.mocked(vaultAPI.deleteItem).mockResolvedValueOnce(undefined)
    const { container, onSelected } = await mountHarness()
    await act(async () => { await opening })

    act(() => container.querySelectorAll('button')[0].click())
    expect(onSelected).toHaveBeenLastCalledWith({ ...original, ...row, savedPassword })
    expect(container.querySelector('[data-testid="unreadable"]')?.textContent).toBe('0')

    await act(async () => container.querySelectorAll('button')[3].click())
    expect(vaultAPI.deleteItem).toHaveBeenCalledWith(original.id, 'csrf-token')
    expect(onSelected).toHaveBeenLastCalledWith(null)
  })

  it('counts an encrypted invalid saved password as unreadable', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const bytes = new TextEncoder().encode(JSON.stringify({
      domain: original.domain, account: original.account, rules: original.rules, savedPassword: null,
    }))
    const sealed = await sealBytes(vaultKey, bytes, `passgen-vault-item-v1:user-1:${original.id}`)
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [{ ...original, ...sealed }] })
    let opening: ReturnType<typeof openEncryptedItem>
    vi.mocked(decryptVaultItem).mockImplementationOnce((...args) => opening = openEncryptedItem(...args))

    const { container } = await mountHarness()
    await act(async () => { await expect(opening).rejects.toThrow('Invalid saved password') })

    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('')
    expect(container.querySelector('[data-testid="unreadable"]')?.textContent).toBe('1')
  })

  it.each(['Update rules', 'Update without saved field'])('rejects rule writes to a saved record: %s', async (action) => {
    vi.mocked(decryptVaultItem).mockResolvedValueOnce({
      domain: original.domain, account: original.account, rules: original.rules, savedPassword: 'Synthetic123!',
    })
    const { container } = await mountHarness()
    const button = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === action)

    await act(async () => button!.click())

    expect(vaultAPI.updateItem).not.toHaveBeenCalled()
    expect(encryptVaultItem).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="error"]')?.textContent).toContain('только для чтения')
  })

  it('keeps the exact fractional rules of a historical record available for selection', async () => {
    const historical = { ...original, rules: { ...original.rules, length: 18.5 } }
    vi.mocked(decryptVaultItem).mockResolvedValueOnce({
      domain: historical.domain,
      account: historical.account,
      rules: historical.rules,
    })

    const { container, onSelected } = await mountHarness()

    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe(historical.id)
    expect(container.querySelector('[data-testid="unreadable"]')?.textContent).toBe('0')
    act(() => container.querySelectorAll('button')[0].click())
    expect(onSelected).toHaveBeenLastCalledWith(historical)
    expect(vaultAPI.updateItem).not.toHaveBeenCalled()
  })

  it.each([5.5, 128.5, '18.5', null, NaN, Infinity])('counts a stored length of %s as unreadable', async (length) => {
    vi.mocked(decryptVaultItem).mockResolvedValueOnce({
      domain: original.domain,
      account: original.account,
      rules: { ...original.rules, length: length as number },
    })

    const { container } = await mountHarness()

    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('')
    expect(container.querySelector('[data-testid="unreadable"]')?.textContent).toBe('1')
  })

  it.each([
    ['Create alternate rules', 'create-error'],
    ['Update rules', 'error'],
  ])('does not persist fractional draft rules via %s', async (label, errorId) => {
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [{ ...original, id: 'item-2' }] })
    const { container } = await mountHarness(false, { ...alternateRules, length: 18.5 })
    vi.mocked(vaultAPI.createItem).mockResolvedValueOnce({ revision: 'created' })
    vi.mocked(vaultAPI.updateItem).mockResolvedValueOnce({ revision: 'changed' })

    const button = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === label)!
    await act(async () => button.click())

    expect(container.querySelector(`[data-testid="${errorId}"]`)?.textContent).toContain('целым числом')
    expect(encryptVaultItem).not.toHaveBeenCalled()
    expect(vaultAPI.createItem).not.toHaveBeenCalled()
    expect(vaultAPI.updateItem).not.toHaveBeenCalled()
  })

  it.each([
    { rules: { ...original.rules, length: 18.5 } },
    { rules: original.rules, savedPassword: 'Synthetic journal fixture' },
  ])('does not replay a pending create that cannot be created through the generation form', async (payload) => {
    expect(savePendingVaultCreate('user-1', {
      id: '00000000-0000-4000-8000-000000000001',
      nonce: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA',
      version: 1,
    })).toBe(true)
    vi.mocked(decryptVaultItem).mockResolvedValueOnce({
      domain: original.domain,
      account: original.account,
      ...payload,
    })
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [] })
    vi.mocked(vaultAPI.createItem).mockResolvedValueOnce({ revision: 'replayed' })

    const { container } = await mountHarness()
    const recovery = container.querySelector('[data-testid="recovery"]')
    expect(recovery?.textContent).toBe('pending')
    const retry = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Retry pending create')!
    await act(async () => retry.click())

    expect(vaultAPI.createItem).not.toHaveBeenCalled()
    expect(recovery?.textContent).toBe('invalid')
  })

  it('limits decryption work and stops the load when the vault unmounts', async () => {
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({
      items: Array.from({ length: 10 }, (_, n) => ({ ...original, id: `record-${n}` })),
      next_cursor: '10',
    })
    // Queue synthetic crypto work so cleanup happens before the next batch.
    const finishes: Array<() => void> = []
    for (let n = 0; n < 10; n++) {
      vi.mocked(decryptVaultItem).mockImplementationOnce(() => new Promise((resolve) => {
        finishes.push(() => resolve(original))
      }))
    }
    await mountHarness()
    expect(finishes).toHaveLength(4)
    const [, signal] = vi.mocked(vaultAPI.getItems).mock.calls[0]
    expect(signal?.aborted).toBe(false)
    act(() => roots.pop()?.unmount())
    expect(signal?.aborted).toBe(true)
    await act(async () => finishes.forEach((finish) => finish()))
    expect(finishes).toHaveLength(4)
    expect(vaultAPI.getItems).toHaveBeenCalledTimes(1)
  })

  it('does not exceed four active decryptions when a newer read replaces an older one', async () => {
    const finishes: Array<() => void> = []
    for (let n = 0; n < 4; n++) {
      vi.mocked(decryptVaultItem).mockImplementationOnce(() => new Promise((resolve) => {
        finishes.push(() => resolve(original))
      }))
    }
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({
      items: Array.from({ length: 4 }, (_, n) => ({ ...original, id: `record-${n}` })),
    })
    const { container } = await mountHarness()
    const refresh = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Refresh')!
    await act(async () => refresh.click())
    expect(decryptVaultItem).toHaveBeenCalledTimes(4)
    await act(async () => finishes.forEach((finish) => finish()))
    expect(decryptVaultItem).toHaveBeenCalledTimes(5)
    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe(original.id)
  })

  it('does not create until the initial vault snapshot is installed', async () => {
    let finishLoad!: (data: { items: VaultItem[] }) => void
    vi.mocked(vaultAPI.getItems).mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve }))
    vi.mocked(vaultAPI.createItem).mockResolvedValue({ revision: 'created' })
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
    vi.mocked(vaultAPI.createItem).mockResolvedValue({ revision: 'created' })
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
    vi.mocked(vaultAPI.updateItem).mockResolvedValue({ revision: 'saved' })
    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Update rules')?.click()
    })

    expect(container.querySelector('[data-testid="rules"]')?.textContent).toBe(
      JSON.stringify({ length: 32, digits: false, symbols: false })
    )
    expect(vaultAPI.updateItem).toHaveBeenCalledWith('item-1', expect.objectContaining({ revision: 'original', version: 1 }), 'csrf-token')
    expect(container.querySelector('[data-testid="revision"]')?.textContent).toBe('saved')
  })

  it('refreshes current rules without retrying a conflicting edit', async () => {
    const { container } = await mountHarness()
    vi.mocked(vaultAPI.updateItem).mockRejectedValue(Object.assign(new Error('record changed'), { status: 409 }))
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [{ ...original, revision: 'other-tab' }] })
    vi.mocked(decryptVaultItem).mockResolvedValueOnce({ domain: original.domain, account: original.account, rules: { ...original.rules, length: 24 } })

    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Update rules')!.click())

    expect(vaultAPI.updateItem).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="error"]')?.textContent).toContain('изменена или удалена')
    expect(container.querySelector('[data-testid="revision"]')?.textContent).toBe('other-tab')
    expect(container.querySelector('[data-testid="rules"]')?.textContent).toContain('24')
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

  it('does not reintroduce a deleted record from an overlapping read', async () => {
    const { container } = await mountHarness()
    const button = (text: string) => [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === text)!
    let finishRead!: (data: { items: VaultItem[] }) => void
    vi.mocked(vaultAPI.getItems).mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve }))
    vi.mocked(vaultAPI.deleteItem).mockResolvedValue(undefined)
    act(() => button('Refresh').click())
    await act(async () => button('Delete').click())
    await act(async () => finishRead({ items: [original, { ...original, id: 'item-2', revision: 'unrelated' }] }))

    expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe('item-2')
  })

  it('does not replace a newer read with a delayed edit acknowledgement', async () => {
    const { container } = await mountHarness()
    const button = (text: string) => [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === text)!
    let finishEdit!: (value: { revision: string }) => void
    vi.mocked(vaultAPI.updateItem).mockImplementationOnce(() => new Promise((resolve) => { finishEdit = resolve }))
    await act(async () => button('Update rules').click())
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [{ ...original, revision: 'newer' }] })
    await act(async () => button('Refresh').click())
    await act(async () => finishEdit({ revision: 'earlier' }))

    expect(container.querySelector('[data-testid="revision"]')?.textContent).toBe('newer')
  })

  it('creates the alternate-rules duplicate only after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(vaultAPI.createItem).mockResolvedValue({ revision: 'created' })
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

  it('reconciles an accepted create when the response is lost', async () => {
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [] })
    vi.mocked(vaultAPI.createItem).mockImplementationOnce(async (id, sealed) => {
      vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [{ id, ...sealed, revision: 'committed' }] })
      vi.mocked(decryptVaultItem).mockResolvedValueOnce({ domain: original.domain, account: original.account, rules: { length: 32, digits: false, symbols: false } })
      throw new TypeError('Failed to fetch')
    })
    const { container } = await mountHarness()
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Create alternate rules')!
    await act(async () => create.click())
    expect(container.querySelector('[data-testid="created-rules"]')?.textContent).toContain('32')
    expect(container.querySelector('[data-testid="revision"]')?.textContent).toBe('committed')
    expect(container.querySelector('[data-testid="create-error"]')?.textContent).toBe('')
    expect(vaultAPI.createItem).toHaveBeenCalledOnce()
  })

  it('serializes create submissions and retries the same encrypted payload after an unknown result', async () => {
    vi.mocked(vaultAPI.getItems).mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [] })
    let rejectCreate!: (error: Error) => void
    vi.mocked(vaultAPI.createItem)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectCreate = reject }))
      .mockResolvedValueOnce({ revision: 'retried' })
    const { container } = await mountHarness()
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Create alternate rules')!
    await act(async () => { create.click(); create.click() })
    expect(vaultAPI.createItem).toHaveBeenCalledOnce()
    await act(async () => rejectCreate(new TypeError('Failed to fetch')))
    expect(container.querySelector('[data-testid="create-error"]')?.textContent).toContain('не удалось подтвердить')
    await act(async () => create.click())
    expect(vaultAPI.createItem).toHaveBeenCalledTimes(2)
    expect(vi.mocked(vaultAPI.createItem).mock.calls[1]).toEqual(vi.mocked(vaultAPI.createItem).mock.calls[0])
    expect(container.querySelector('[data-testid="revision"]')?.textContent).toBe('retried')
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
