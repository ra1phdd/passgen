// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generatePassword } from '../../../generator'
import type { VaultItem } from './useVault'
import { usePasswordGeneration } from './usePasswordGeneration'

vi.mock('../../../generator', () => ({
  generatePassword: vi.fn().mockResolvedValue('generated-password'),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const testVaultKey = new Uint8Array([1])

beforeEach(() => {
  vi.mocked(generatePassword).mockReset().mockResolvedValue('generated-password')
})

function Harness({ selected, rules = selected.rules, vaultKey = testVaultKey }: {
  selected: VaultItem; rules?: VaultItem['rules']; vaultKey?: Uint8Array | null
}) {
  const { secret, secretVisible, copied, error, copySecret, generate, closeSecret, toggleSecretVisible, openSavedSecret } =
    usePasswordGeneration(vaultKey, selected, rules)

  return (
    <>
      <output data-testid="secret">{secret}</output>
      <output data-testid="copy-status">{copied ? 'copied' : 'not-copied'}</output>
      <output data-testid="visibility">{secretVisible ? 'visible' : 'hidden'}</output>
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={() => void copySecret().catch(() => undefined)}>Copy</button>
      <button type="button" onClick={() => void generate()}>Generate</button>
      <button type="button" onClick={closeSecret}>Close result</button>
      <button type="button" onClick={toggleSecretVisible}>Toggle visibility</button>
      <button type="button" onClick={openSavedSecret}>Open saved result</button>
    </>
  )
}

const selected: VaultItem = {
  id: 'item-1', nonce: '', ciphertext: '', version: 1, revision: 'fixture',
  domain: 'example.com', account: 'user',
  rules: { length: 16, digits: true, symbols: true },
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

async function mountHarness(rules?: VaultItem['rules'], item = selected) {
  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<Harness selected={item} rules={rules} />))
  await act(async () => { await Promise.resolve() })
  return { container, root }
}

describe('usePasswordGeneration', () => {
  it('shows and copies the exact saved password without generation, then clears its clipboard copy on close', async () => {
    const savedPassword = '  Synthetic-é\u0301🔑  '
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue(savedPassword)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const draft = { ...selected.rules, length: 1 }
    const { container } = await mountHarness(draft, { ...selected, savedPassword })
    const [copy, generate, close, reveal, openSaved] = container.querySelectorAll<HTMLButtonElement>('button')
    const secret = container.querySelector('[data-testid="secret"]')
    const visibility = container.querySelector('[data-testid="visibility"]')

    expect(secret?.textContent).toBe(savedPassword)
    expect(visibility?.textContent).toBe('hidden')
    act(() => reveal.click())
    expect(visibility?.textContent).toBe('visible')
    await act(async () => copy.click())
    expect(writeText).toHaveBeenLastCalledWith(savedPassword)

    await act(async () => close.click())
    expect(visibility?.textContent).toBe('hidden')
    expect(writeText).toHaveBeenLastCalledWith('')
    await act(async () => generate.click())
    expect(secret?.textContent).toBe('')
    act(() => openSaved.click())
    expect(secret?.textContent).toBe(savedPassword)
    expect(visibility?.textContent).toBe('hidden')
    expect(generatePassword).not.toHaveBeenCalled()
  })

  it('discards pending generation on selecting a saved record and hides a refreshed value', async () => {
    let finishGenerated!: (value: string) => void
    vi.mocked(generatePassword).mockImplementationOnce(() => new Promise((resolve) => { finishGenerated = resolve }))
    const { container, root } = await mountHarness()
    const item = { ...selected, id: 'item-saved', savedPassword: 'Synthetic before' }
    const secret = container.querySelector('[data-testid="secret"]')

    await act(async () => root.render(<Harness selected={item} />))
    await act(async () => finishGenerated('stale-generated-value'))
    expect(secret?.textContent).toBe(item.savedPassword)

    act(() => container.querySelectorAll('button')[3].click())
    const refreshed = { ...item, savedPassword: 'Synthetic after' }
    await act(async () => root.render(<Harness selected={refreshed} />))
    expect(secret?.textContent).toBe(refreshed.savedPassword)
    expect(container.querySelector('[data-testid="visibility"]')?.textContent).toBe('hidden')

    await act(async () => root.render(<Harness selected={refreshed} vaultKey={null} />))
    await act(async () => container.querySelectorAll('button')[4].click())
    expect(secret?.textContent).toBe('')
  })

  it('copies the generated password and reports success only after completion', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { container } = await mountHarness()
    await act(async () => container.querySelector<HTMLButtonElement>('button')?.click())
    expect(writeText).toHaveBeenCalledWith('generated-password')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('copied')
  })

  it('does not report success when the clipboard rejects the copy request', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { container } = await mountHarness()
    await act(async () => container.querySelector<HTMLButtonElement>('button')?.click())
    expect(writeText).toHaveBeenCalledWith('generated-password')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')
  })

  it('does not write a draft password to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const draft = { ...selected.rules, length: 23 }
    const { container, root } = await mountHarness(draft)
    await act(async () => container.querySelector<HTMLButtonElement>('button')?.click())
    expect(writeText).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')

    await act(async () => root.render(<Harness selected={{ ...selected, rules: draft }} />))
    await act(async () => container.querySelector<HTMLButtonElement>('button')?.click())
    expect(writeText).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('copied')
  })

  it('clears the copied password on unmount only when it still owns the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container, root } = await mountHarness()
    await act(async () => container.querySelector<HTMLButtonElement>('button')?.click())
    await act(async () => root.unmount())
    expect(readText).toHaveBeenCalled()
    expect(writeText).toHaveBeenLastCalledWith('')
  })

  it.each([5, 6.5, 129, Number.NaN])('does not send invalid length %s to automatic or manual generation', async (length) => {
    const { container } = await mountHarness({ ...selected.rules, length })
    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[1].click())
    expect(generatePassword).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="secret"]')?.textContent).toBe('')
  })

  it('can still copy a legacy saved password derived from fractional rules', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const oldRules = { ...selected.rules, length: 6.5 }
    const { container, root } = await mountHarness()
    vi.mocked(generatePassword).mockResolvedValueOnce('legacy7')
    await act(async () => root.render(<Harness selected={{ ...selected, rules: oldRules }} />))
    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[0].click())
    expect(generatePassword).toHaveBeenLastCalledWith(testVaultKey, selected.domain, selected.account, oldRules)
    expect(writeText).toHaveBeenCalledWith('legacy7')
  })

  it('does not let an older rules generation overwrite the latest result', async () => {
    let resolveOld!: (value: string) => void
    let resolveLatest!: (value: string) => void
    vi.mocked(generatePassword).mockImplementation((_key, _domain, _account, rules) =>
      rules.length === 16
        ? new Promise((resolve) => { resolveOld = resolve })
        : new Promise((resolve) => { resolveLatest = resolve })
    )
    const { container, root } = await mountHarness()
    const latestRules = { length: 32, digits: false, symbols: false }
    await act(async () => root.render(<Harness selected={selected} rules={latestRules} />))
    await act(async () => resolveLatest('password-from-new-rules'))
    await act(async () => resolveOld('password-from-old-rules'))
    expect(container.querySelector('[data-testid="secret"]')?.textContent).toBe('password-from-new-rules')
  })

  it('does not let a manual generation overwrite a newer rules generation', async () => {
    let resolveInitial!: (value: string) => void
    let resolveManual!: (value: string) => void
    let resolveRules!: (value: string) => void
    vi.mocked(generatePassword)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveManual = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRules = resolve }))

    const { container, root } = await mountHarness()
    await act(async () => resolveInitial('initial-password'))
    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[1].click())
    const latestRules = { length: 32, digits: false, symbols: false }
    await act(async () => root.render(<Harness selected={selected} rules={latestRules} />))
    await act(async () => resolveRules('rules-password'))
    await act(async () => resolveManual('manual-old-password'))

    expect(container.querySelector('[data-testid="secret"]')?.textContent).toBe('rules-password')
  })

  it('clears only its own copied password when rules change', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container, root } = await mountHarness()
    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[0].click())
    const latestRules = { length: 32, digits: false, symbols: false }

    await act(async () => root.render(<Harness selected={selected} rules={latestRules} />))

    await act(async () => Promise.resolve())
    expect(readText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenLastCalledWith('')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')
  })

  it('does not regenerate solely because persisted metadata changes', async () => {
    const { root } = await mountHarness()
    expect(generatePassword).toHaveBeenCalledOnce()

    await act(async () => root.render(
      <Harness selected={{ ...selected, ciphertext: 'updated-ciphertext', version: 2 }} />
    ))

    expect(generatePassword).toHaveBeenCalledOnce()
  })

  it('clears a clipboard write that completes after rules change', async () => {
    let finishWrite!: () => void
    const writeText = vi.fn(() => new Promise<void>((resolve) => { finishWrite = resolve }))
    const readText = vi.fn().mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container, root } = await mountHarness()
    const copyButton = container.querySelectorAll<HTMLButtonElement>('button')[0]
    act(() => copyButton.click())
    await act(async () => Promise.resolve())
    const latestRules = { length: 32, digits: false, symbols: false }
    await act(async () => root.render(<Harness selected={selected} rules={latestRules} />))
    await act(async () => finishWrite())


    expect(writeText).toHaveBeenNthCalledWith(2, '')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')
  })

  it.each(['generated-password', 'external text'])('handles a late copy after close when the clipboard contains %s', async (clipboardValue) => {
    let finishWrite!: () => void
    const writeText = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finishWrite = resolve }))
      .mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue(clipboardValue)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container } = await mountHarness()
    const [copy, , close] = container.querySelectorAll<HTMLButtonElement>('button')

    act(() => copy.click())
    act(() => close.click())
    await act(async () => finishWrite())

    expect(container.querySelector('[data-testid="secret"]')?.textContent).toBe('')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')
    expect(writeText.mock.calls).toEqual(clipboardValue === 'generated-password'
      ? [['generated-password'], ['']]
      : [['generated-password']])
  })

  it('does not erase a newer copy of the same password when a closed copy resolves late', async () => {
    let finishWrite!: () => void
    const writeText = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { finishWrite = resolve }))
      .mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container } = await mountHarness()
    const [copy, generate, close] = container.querySelectorAll<HTMLButtonElement>('button')

    act(() => copy.click())
    act(() => close.click())
    await act(async () => generate.click())
    await act(async () => copy.click())
    await act(async () => finishWrite())

    expect(writeText.mock.calls).toEqual([['generated-password'], ['generated-password']])
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('copied')
  })

  it('rechecks ownership after a delayed clipboard read', async () => {
    let finishRead!: (value: string) => void
    const writeText = vi.fn().mockResolvedValue(undefined)
    const readText = vi.fn().mockImplementationOnce(() => new Promise<string>((resolve) => { finishRead = resolve }))
      .mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container } = await mountHarness()
    const [copy, generate, close] = container.querySelectorAll<HTMLButtonElement>('button')

    await act(async () => copy.click())
    act(() => close.click())
    await act(async () => generate.click())
    await act(async () => copy.click())
    await act(async () => finishRead('generated-password'))

    expect(writeText.mock.calls).toEqual([['generated-password'], ['generated-password']])
  })

  it('clears a closed copy when a newer write of the same password fails', async () => {
    let finishOldWrite!: () => void
    let failNewWrite!: (error: Error) => void
    const writeText = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishOldWrite = resolve }))
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { failNewWrite = reject }))
      .mockResolvedValue(undefined)
    const readText = vi.fn().mockResolvedValue('generated-password')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText, writeText } })
    const { container } = await mountHarness()
    const [copy, generate, close] = container.querySelectorAll<HTMLButtonElement>('button')

    act(() => copy.click())
    act(() => close.click())
    await act(async () => generate.click())
    act(() => copy.click())
    await act(async () => finishOldWrite())
    expect(writeText).toHaveBeenCalledTimes(2)
    await act(async () => failNewWrite(new Error('permission denied')))

    expect(writeText).toHaveBeenLastCalledWith('')
    expect(container.querySelector('[data-testid="copy-status"]')?.textContent).toBe('not-copied')
  })

  it('announces when a password cannot be generated', async () => {
    const { container } = await mountHarness()
    vi.mocked(generatePassword).mockRejectedValueOnce(new Error('generation failed'))

    await act(async () => container.querySelectorAll<HTMLButtonElement>('button')[1].click())

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Не удалось сгенерировать пароль')
    expect(container.querySelector('[data-testid="secret"]')?.textContent).toBe('')
  })
})
