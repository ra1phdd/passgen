import { describe, expect, it } from 'vitest'
import { encryptVaultItem } from '../../../crypto'
import { generatePassword } from '../../../generator'
import { buildVaultBackup, openVaultBackup } from './vaultBackup'

const vaultKey = new Uint8Array(32).fill(13)
const userID = 'owner-fixture'
const payload = { domain: 'example.test', account: 'fixture@example.test', rules: { length: 10.5, digits: true, symbols: false } }
const current = () => true

async function item(id: string) {
  return { id, ...await encryptVaultItem(vaultKey, userID, id, payload) }
}

async function archive() {
  const entry = await item('item-1')
  return { entry, blob: await buildVaultBackup({ vaultKey, userID, entries: [entry], isCurrent: current }) }
}

describe('Passgen vault backup', () => {
  it('restores exact encrypted record and preserves historical password inputs', async () => {
    const { entry, blob } = await archive()
    const opened = await openVaultBackup({ vaultKey, userID, blob, isCurrent: current })
    const source = await generatePassword(vaultKey, payload.domain, payload.account, payload.rules)
    expect(opened).toEqual([{ ...entry, ...payload }])
    const restored = opened[0]
    expect(await generatePassword(vaultKey, restored.domain, restored.account, restored.rules)).toBe(source)
    expect(await blob.text()).not.toContain(payload.account)
    expect(await blob.text()).not.toContain(entry.ciphertext)
    expect(await blob.text()).not.toContain(source)
  })

  it('rejects another vault key, owner, or a changed archive', async () => {
    const { blob } = await archive()
    const params = { vaultKey, userID, blob, isCurrent: current }
    await expect(openVaultBackup({ ...params, userID: 'another-owner' })).rejects.toThrow()
    await expect(openVaultBackup({ ...params, vaultKey: new Uint8Array(32) })).rejects.toThrow()
    const corrupted = new Uint8Array(await blob.arrayBuffer())
    corrupted[corrupted.length - 1] ^= 1
    await expect(openVaultBackup({ ...params, blob: new Blob([corrupted]) })).rejects.toThrow()
  })

  it('rejects duplicate IDs, wrong row bindings and an abandoned session', async () => {
    const entry = await item('item-1')
    const params = { vaultKey, userID, entries: [entry], isCurrent: current }
    await expect(buildVaultBackup({ ...params, entries: [entry, entry] })).rejects.toThrow()
    await expect(buildVaultBackup({ ...params, entries: [{ ...entry, id: 'moved' }] })).rejects.toThrow()
    await expect(buildVaultBackup({ ...params, isCurrent: () => false })).rejects.toThrow()
  })
})
