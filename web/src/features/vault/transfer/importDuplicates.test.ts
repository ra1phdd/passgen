import { describe, expect, it, vi } from 'vitest'
import { filterImportDuplicates } from './importDuplicates'

const resolve = vi.hoisted(() => vi.fn(async (_key: Uint8Array, _domain: string, _account: string, rules: { length: number }) =>
  rules.length === 18 || rules.length === 18.5 ? 'same-fixture' : 'different-fixture'))
vi.mock('../../../generator', async importOriginal => ({ ...await importOriginal<typeof import('../../../generator')>(), generatePassword: resolve }))

const vaultKey = new Uint8Array(32)
const active = () => true
const fields = { domain: 'example.test', account: 'fixture', rules: { length: 18, digits: true, symbols: false }, saved: false }
function entry(id: string, overrides: Partial<typeof fields> = {}) {
  return { ...fields, ...overrides, row: { id, version: 1, nonce: 'fixture', ciphertext: 'fixture' } }
}

describe('import deduplication', () => {
  it('skips a previously imported saved entry by its archive-scoped ID, not by password', async () => {
    const incoming = [entry('saved-archive-a', { saved: true }), entry('saved-archive-b', { saved: true })]
    const result = await filterImportDuplicates({ vaultKey, isCurrent: active, incoming,
      existing: [{ ...fields, id: 'saved-archive-a', saved: true }] })
    expect(result.duplicates).toBe(1)
    expect(result.rows.map(row => row.id)).toEqual(['saved-archive-b'])
  })

  it('uses the normalized site, login and exact generated password, not IDs or rules alone', async () => {
    const incoming = [entry('new-id', { domain: 'https://Example.Test/', account: ' fixture ', rules: { ...fields.rules, length: 18.5 } }),
      entry('changed', { rules: { ...fields.rules, length: 20 } }), entry('other-login', { account: 'other' }),
      entry('other-site', { domain: 'other.test' })]
    const result = await filterImportDuplicates({ vaultKey, isCurrent: active, incoming, existing: [{ ...fields, id: 'existing-id' }] })
    expect(result.duplicates).toBe(1)
    expect(result.rows.map(row => row.id)).toEqual(['changed', 'other-login', 'other-site'])
  })

  it('deduplicates within the selected batch and never filters saved copies', async () => {
    const incoming = [entry('first'), entry('duplicate'), entry('saved-1', { saved: true }), entry('saved-2', { saved: true })]
    const result = await filterImportDuplicates({ vaultKey, isCurrent: active, incoming, existing: [{ ...fields, id: 'already-saved', saved: true, savedPassword: 'different-fixture' }] })
    expect(result.duplicates).toBe(1)
    expect(result.rows.map(row => row.id)).toEqual(['first', 'saved-1', 'saved-2'])
  })

  it('skips an incoming generated value which matches an existing saved value, without skipping any incoming saved copy', async () => {
    const result = await filterImportDuplicates({ vaultKey, isCurrent: active, incoming: [entry('generated'), entry('saved', { saved: true })],
      existing: [{ ...fields, id: 'existing', saved: true, savedPassword: 'same-fixture' }] })
    expect(result.duplicates).toBe(1)
    expect(result.rows.map(row => row.id)).toEqual(['saved'])
  })

  it('does not drop a valid entry behind an in-batch row whose ID is already in conflict', async () => {
    const incoming = [entry('conflict'), entry('valid')]
    const result = await filterImportDuplicates({ vaultKey, isCurrent: active, incoming,
      existing: [{ ...fields, id: 'conflict', rules: { ...fields.rules, length: 20 } }] })
    expect(result.duplicates).toBe(0)
    expect(result.rows.map(row => row.id)).toEqual(['conflict', 'valid'])
  })

  it('does not derive any password when there is no candidate and aborts an abandoned operation', async () => {
    resolve.mockClear()
    const incoming = [entry('only')]
    await filterImportDuplicates({ vaultKey, isCurrent: active, incoming, existing: [] })
    expect(resolve).not.toHaveBeenCalled()
    await expect(filterImportDuplicates({ vaultKey, isCurrent: () => false, incoming, existing: [] })).rejects.toThrow()
  })
})
