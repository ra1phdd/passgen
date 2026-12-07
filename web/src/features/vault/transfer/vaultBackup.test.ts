import { describe, expect, it, vi } from 'vitest'
import { decodeBase64, decryptVaultItem, encodeBase64, encryptVaultItem } from '../../../crypto'
import { generatePassword } from '../../../generator'
import * as backup from './vaultBackup'

const { buildVaultBackup, prepareVaultBackup } = backup
const vaultKey = new Uint8Array(32).fill(13)
const userID = 'owner-fixture'
const payload = { domain: 'https://Example.test./path', account: ' fixture@example.test ', rules: { length: 10.5, digits: true, symbols: false } }
const isCurrent = () => true
const scope = { vaultKey, userID, isCurrent }
const magicV1 = 'PASSGEN-BACKUP-1\n'
const magicV2 = 'PASSGEN-BACKUP-2\n'

async function item(id: string) {
  return { id, ...await encryptVaultItem(vaultKey, userID, id, payload) }
}

async function archive() {
  const entry = await item('item-1')
  return { entry, ...await buildVaultBackup({ ...scope, entries: [entry] }) }
}

async function openVaultBackup(params: Parameters<typeof prepareVaultBackup>[0]) {
  const prepared = await prepareVaultBackup(params)
  return (await prepared.materialize(new Set(prepared.entries.map(({ id }) => id)), params.isCurrent)).map(({ row }) => row)
}

// Independently reproduce the previously released v1 wire format with synthetic data.
async function legacyArchive(entries: readonly backup.BackupRow[]) {
  const encoder = new TextEncoder()
  const magic = encoder.encode(magicV1)
  const salt = new Uint8Array(16).fill(2)
  const iv = new Uint8Array(12).fill(3)
  const key = await crypto.subtle.importKey('raw', vaultKey, 'HKDF', false, ['deriveKey'])
  const archiveKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: magic }, key,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`passgen-backup-v1:${userID}`) },
    archiveKey, encoder.encode(JSON.stringify(entries)))
  return new Blob([magic, salt, iv, encrypted])
}

async function syntheticV2(payload: unknown) {
  const encoder = new TextEncoder()
  const header = encoder.encode(`${magicV2}${'s'.repeat(16)}${'n'.repeat(12)}`)
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const recoveryKey = encodeBase64(raw)
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: header.subarray(-12), additionalData: header },
    key, encoder.encode(JSON.stringify(payload)))
  return { blob: new Blob([header, encrypted]), recoveryKey }
}

describe('Passgen vault backup', () => {
  it('exports v2 with a separate random canonical 32-byte recovery key', async () => {
    const { entry, blob, recoveryKey } = await archive()
    expect(typeof recoveryKey === 'string').toBe(true)
    expect(decodeBase64(recoveryKey).length).toBe(32)
    expect(encodeBase64(decodeBase64(recoveryKey)) === recoveryKey).toBe(true)
    expect((await buildVaultBackup({ ...scope, entries: [entry] })).recoveryKey === recoveryKey).toBe(false)
    expect(await blob.slice(0, magicV2.length).text()).toBe(magicV2)
    const file = await blob.text()
    const expected = await generatePassword(vaultKey, payload.domain, payload.account, payload.rules)
    expect([userID, payload.account, entry.ciphertext, expected, recoveryKey, encodeBase64(vaultKey)].some(value => file.includes(value))).toBe(false)
  })

  it('keeps archive metadata inside encryption without serializing source or recovery key material', async () => {
    const { entry, blob, recoveryKey } = await archive()
    const file = new Uint8Array(await blob.arrayBuffer())
    const end = magicV2.length + 16 + 12
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(decodeBase64(recoveryKey)), 'AES-GCM', false, ['decrypt'])
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: file.subarray(end - 12, end), additionalData: file.subarray(0, end) },
      key, file.subarray(end))
    const contents = new TextDecoder().decode(plaintext)
    const decoded = JSON.parse(contents)
    expect(Object.keys(decoded).sort()).toEqual(['entries', 'sourceOwner', 'sourceTag'])
    expect(decoded.sourceOwner).toBe(userID)
    expect(decoded.entries.map(({ row }: { row: backup.BackupRow }) => row)).toEqual([entry])
    expect(contents.includes(encodeBase64(vaultKey)) || contents.includes(recoveryKey)).toBe(false)
  })

  it('restores the original sealed row in the same vault without changing historical password inputs', async () => {
    const { entry, blob, recoveryKey } = await archive()
    const prepared = await prepareVaultBackup({ ...scope, blob, recoveryKey })
    const { domain, account, rules } = payload
    expect(prepared.entries).toEqual([{ id: entry.id, domain, account, saved: false }])
    expect(await prepared.materialize(new Set([entry.id]), isCurrent)).toEqual([{ row: entry, domain, account, rules, saved: false }])
  })

  it('previews authenticated metadata and materializes only the selected destination copy', async () => {
    const entries = [await item('selected'), await item('unselected')]
    const exported = await buildVaultBackup({ ...scope, entries })
    const target = { ...scope, userID: 'target-owner', vaultKey: new Uint8Array(32).fill(42) }
    const encryptions = vi.spyOn(crypto.subtle, 'encrypt')
    const derivations = vi.spyOn(crypto.subtle, 'deriveBits')

    try {
      const prepared = await prepareVaultBackup({ ...target, ...exported })
      const { domain, account, rules } = payload
      expect(prepared.entries).toEqual(entries.map(({ id }) => ({ id, domain, account, saved: true })))
      expect(encryptions.mock.calls.length).toBe(0)

      expect(await prepared.materialize(new Set(), isCurrent)).toEqual([])
      const selected = await prepared.materialize(new Set(['selected']), isCurrent)
      expect(selected).toHaveLength(1)
      const [{ row }] = selected
      expect(selected).toEqual([{ row, domain, account, rules, saved: true }])
      expect(encryptions.mock.calls.length).toBe(1)

      expect(derivations.mock.calls.length).toBe(0)
    } finally {
      encryptions.mockRestore()
      derivations.mockRestore()

    }
  })

  it.each([
    { userID: 'other-owner', vaultKey: new Uint8Array(32).fill(42) },
    { userID, vaultKey: new Uint8Array(32).fill(42) },
    { userID: 'other-owner', vaultKey },
  ])('restores a saved copy when the account or vault key changes (%#)', async (target) => {
    const { entry, blob, recoveryKey } = await archive()
    const opened = await openVaultBackup({ ...target, blob, recoveryKey, isCurrent })
    const [row] = opened
    expect(row.id).not.toBe(entry.id)
    expect(row.ciphertext === entry.ciphertext).toBe(false)
    const restored = await decryptVaultItem(target.vaultKey, target.userID, row.id, row.nonce, row.ciphertext)
    expect({ ...restored, savedPassword: undefined }).toEqual({ ...payload, savedPassword: undefined })
    expect(restored.savedPassword === await generatePassword(vaultKey, payload.domain, payload.account, payload.rules)).toBe(true)
    expect(restored.savedPassword?.length).toBe(11)
    if (target.userID !== userID) {
      await expect(decryptVaultItem(target.vaultKey, userID, row.id, row.nonce, row.ciphertext)).rejects.toThrow()
    }
  })

  it('keeps already saved passwords without deriving them again on subsequent exports', async () => {
    const entry = { id: 'existing-saved', ...await encryptVaultItem(vaultKey, userID, 'existing-saved', {
      ...payload, savedPassword: ' saved fixture 🔒 ',
    }) }
    const exported = await buildVaultBackup({ ...scope, entries: [entry] })
    const target = { ...scope, vaultKey: new Uint8Array(32).fill(21), userID: 'other-owner' }
    const [row] = await openVaultBackup({ ...target, ...exported })
    const restored = await decryptVaultItem(target.vaultKey, target.userID, row.id, row.nonce, row.ciphertext)
    expect(restored.savedPassword === ' saved fixture 🔒 ').toBe(true)
    const [sameVaultCopy] = await openVaultBackup({ ...scope, ...exported })
    expect(sameVaultCopy.id).not.toBe(entry.id)
    expect(sameVaultCopy.ciphertext === entry.ciphertext).toBe(false)
    const sameVaultValue = await decryptVaultItem(vaultKey, userID, sameVaultCopy.id, sameVaultCopy.nonce, sameVaultCopy.ciphertext)
    expect(sameVaultValue.savedPassword === ' saved fixture 🔒 ').toBe(true)
  })

  it('uses the same saved IDs for the same archive, but not for a separate export', async () => {
    const entries = [await item('item-1'), await item('item-2')]
    const target = { ...scope, vaultKey: new Uint8Array(32).fill(42), userID: 'target-owner' }
    const exported = await buildVaultBackup({ ...scope, entries })
    const [existing, second] = await openVaultBackup({ ...target, ...exported })
    const rows = await openVaultBackup({ ...target, ...exported })
    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.id)).toEqual([existing.id, second.id])
    expect(existing.id).not.toBe(second.id)
    const anotherExport = await buildVaultBackup({ ...scope, entries })
    const distinct = await openVaultBackup({ ...target, ...anotherExport })
    expect(new Set([...distinct.map(row => row.id), existing.id, second.id]).size).toBe(4)
    const copy = await decryptVaultItem(target.vaultKey, target.userID, rows[0].id, rows[0].nonce, rows[0].ciphertext)
    expect(copy.savedPassword === await generatePassword(vaultKey, payload.domain, payload.account, payload.rules)).toBe(true)
  })

  it('restores a near-limit legacy record across vaults without truncating its login or password', async () => {
    const long = { ...payload, account: 'a'.repeat(3900), rules: { length: 128, digits: true, symbols: true } }
    const id = 'long-fixture'
    const entry = { id, ...await encryptVaultItem(vaultKey, userID, id, long) }
    expect(decodeBase64(entry.ciphertext).length).toBeLessThanOrEqual(4096)
    const exported = await buildVaultBackup({ ...scope, entries: [entry] })
    const target = { ...scope, vaultKey: new Uint8Array(32).fill(42), userID: 'target-owner' }
    const [row] = await openVaultBackup({ ...target, ...exported })
    expect(decodeBase64(row.ciphertext).length).toBeGreaterThan(4096)
    const restored = await decryptVaultItem(target.vaultKey, target.userID, row.id, row.nonce, row.ciphertext)
    expect(restored.account === long.account && restored.savedPassword === await generatePassword(vaultKey, long.domain, long.account, long.rules)).toBe(true)
    const reexported = await buildVaultBackup({ ...target, entries: [row] })
    expect(await openVaultBackup({ ...target, ...reexported })).toHaveLength(1)
  })

  it('keeps the original ID and ciphertext for a previously changed generated row', async () => {
    const { entry, blob, recoveryKey } = await archive()
    const conflicting = { id: entry.id, ...await encryptVaultItem(vaultKey, userID, entry.id, {
      ...payload, rules: { ...payload.rules, length: 20 },
    }) }
    const [result] = await openVaultBackup({ ...scope, blob, recoveryKey })
    expect(result).toEqual(entry)
    expect(result.id).toBe(conflicting.id)
    expect(result.ciphertext === conflicting.ciphertext).toBe(false)
  })

  it('opens v1 without a recovery key only in the original vault', async () => {
    const entry = await item('item-1')
    const blob = await legacyArchive([entry])
    const prepared = await prepareVaultBackup({ ...scope, blob })
    const { domain, account, rules } = payload
    expect(prepared.entries).toEqual([{ id: entry.id, domain, account, saved: false }])
    expect(await prepared.materialize(new Set([entry.id]), isCurrent)).toEqual([{ row: entry, domain, account, rules, saved: false }])
    await expect(prepareVaultBackup({ ...scope, blob, userID: 'another-owner' })).rejects.toThrow()
    await expect(prepareVaultBackup({ ...scope, blob, vaultKey: new Uint8Array(32) })).rejects.toThrow()
  })

  it('creates a new saved copy from a v1 backup without changing its metadata', async () => {
    const id = 'legacy-saved'
    const savedPayload = { ...payload, savedPassword: ' saved legacy fixture 🔒 ' }
    const entry = { id, ...await encryptVaultItem(vaultKey, userID, id, savedPayload) }
    const blob = await legacyArchive([entry])
    const prepared = await prepareVaultBackup({ ...scope, blob })
    const { domain, account, rules } = payload
    expect(prepared.entries).toEqual([{ id, domain, account, saved: true }])
    const materialized = await prepared.materialize(new Set([id]), isCurrent)
    const [{ row }] = materialized
    expect(materialized).toEqual([{ row, domain, account, rules, saved: true }])
    expect(row.id).not.toBe(entry.id)
    const restored = await decryptVaultItem(vaultKey, userID, row.id, row.nonce, row.ciphertext)
    expect(restored.savedPassword === savedPayload.savedPassword).toBe(true)
    expect({ ...restored, savedPassword: undefined }).toEqual({ ...payload, savedPassword: undefined })
  })

  it('preserves empty archives in both versions', async () => {
    const legacy = await legacyArchive([])
    const portable = await buildVaultBackup({ ...scope, entries: [] })
    expect(await openVaultBackup({ ...scope, blob: legacy })).toEqual([])
    expect(await openVaultBackup({ ...scope, ...portable })).toEqual([])
  })

  it('detects the required recovery key by version before decryption', async () => {
    expect(await backup.backupNeedsRecoveryKey(await legacyArchive([]))).toBe(false)
    expect(await backup.backupNeedsRecoveryKey((await archive()).blob)).toBe(true)
  })

  it('rejects missing, incorrect, or noncanonical recovery keys', async () => {
    const { blob, recoveryKey } = await archive()
    const wrongKey = decodeBase64(recoveryKey)
    wrongKey[0] ^= 1
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    // Same decoded bytes, but a nonzero unused bit in the last base64url symbol.
    const noncanonical = recoveryKey.slice(0, -1) + alphabet[alphabet.indexOf(recoveryKey.at(-1)!) + 1]
    expect(encodeBase64(decodeBase64(noncanonical)) === recoveryKey).toBe(true)
    for (const candidate of [undefined, encodeBase64(wrongKey), noncanonical, `${recoveryKey}=`]) {
      await expect(prepareVaultBackup({ ...scope, blob, recoveryKey: candidate })).rejects.toThrow()
    }
  })

  it.each(['version', 'salt', 'nonce', 'ciphertext'] as const)('rejects a changed %s in an otherwise valid archive', async (part) => {
    const { blob, recoveryKey } = await archive()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const offsets = { version: magicV2.length - 2, salt: magicV2.length, nonce: magicV2.length + 16, ciphertext: bytes.length - 1 }
    if (part === 'version') bytes[offsets.version] = magicV1.charCodeAt(offsets.version)
    else bytes[offsets[part]] ^= 1
    await expect(prepareVaultBackup({ ...scope, blob: new Blob([bytes]), recoveryKey })).rejects.toThrow()
  })

  it('rejects unsupported, truncated, and oversized files during version detection', async () => {
    const { blob } = await archive()
    const oversized = new Blob([blob, new Uint8Array(backup.MAX_BACKUP_SIZE)])
    const unsupported = new Blob(['PASSGEN-BACKUP-9\n', blob.slice(magicV2.length)])
    for (const invalid of [unsupported, blob.slice(0, magicV2.length + 16 + 12), oversized]) {
      await expect(backup.backupNeedsRecoveryKey(invalid)).rejects.toThrow()
    }
  })

  it('validates portable structure and row limits even for a correctly encrypted file', async () => {
    const row = await item('item-1')
    const payloadWithSaved = { ...payload, savedPassword: 'a synthetic saved password' }
    const base = { sourceOwner: userID, sourceTag: encodeBase64(new Uint8Array(32)) }
    const validEntry = { row, payload: payloadWithSaved }
    const cases = [
      { ...base, sourceTag: '', entries: [] },
      { ...base, entries: [{}] },
      { ...base, entries: [{ row, payload }] },
      { ...base, entries: [{ row, payload: { ...payload, savedPassword: 'short' } }] },
      { ...base, entries: [{ ...validEntry, row: { ...row, ciphertext: encodeBase64(new Uint8Array(4097)) } }] },
      { ...base, entries: [{ ...validEntry, row: { ...row, id: 'я'.repeat(65) } }] },
      { ...base, entries: [validEntry, validEntry] },
      { ...base, entries: Array.from({ length: 10_001 }, () => null) },
    ]
    for (const testCase of cases) {
      const fixture = await syntheticV2(testCase)
      await expect(prepareVaultBackup({ ...scope, userID: 'other-owner', ...fixture })).rejects.toThrow()
    }
  })

  it('does not restore original ciphertext unless the archived row also authenticates in the current vault', async () => {
    const entry = await item('item-1')
    const encoder = new TextEncoder()
    const root = await crypto.subtle.importKey('raw', vaultKey, 'HKDF', false, ['deriveKey'])
    const proofKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('s'.repeat(16)),
      info: encoder.encode('passgen-backup-v2:source-proof') }, root, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
    const proof = await crypto.subtle.sign('HMAC', proofKey, encoder.encode(userID))
    const fixture = await syntheticV2({ sourceOwner: userID, sourceTag: encodeBase64(new Uint8Array(proof)), entries: [{
      row: { ...entry, id: 'mismatched-id' }, payload: { ...payload, savedPassword: 'a synthetic saved password' },
    }] })
    await expect(prepareVaultBackup({ ...scope, ...fixture })).rejects.toThrow()
  })

  it('stops restore when the session is abandoned during file reading', async () => {
    const { blob, recoveryKey } = await archive()
    const arrayBuffer = blob.arrayBuffer.bind(blob)
    let active = true
    vi.spyOn(blob, 'arrayBuffer').mockImplementation(async () => {
      const bytes = await arrayBuffer()
      active = false
      return bytes
    })
    await expect(prepareVaultBackup({ ...scope, blob, recoveryKey, isCurrent: () => active })).rejects.toThrow('Сеанс завершён')
  })

  it('does not seal rows after the preview has been abandoned', async () => {
    const exported = await archive()
    let active = true
    const prepared = await prepareVaultBackup({ ...scope, ...exported, userID: 'target-owner', isCurrent: () => active })
    active = false
    const encryption = vi.spyOn(crypto.subtle, 'encrypt')
    try {
      await expect(prepared.materialize(new Set(['item-1']), isCurrent)).rejects.toThrow('Сеанс завершён')
      expect(encryption.mock.calls.length).toBe(0)
    } finally { encryption.mockRestore() }
  })

  it('discards pending copies when the commit stops being current during encryption', async () => {
    const entries = [await item('selected-1'), await item('selected-2')]
    const exported = await buildVaultBackup({ ...scope, entries })
    const prepared = await prepareVaultBackup({ ...scope, ...exported, userID: 'target-owner' })
    let active = true
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    const encryption = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      const result = await encrypt(...args)
      active = false
      return result
    })
    try {
      await expect(prepared.materialize(new Set(entries.map(({ id }) => id)), () => active)).rejects.toThrow('Сеанс завершён')
      expect(encryption.mock.calls.length).toBe(1)
    } finally { encryption.mockRestore() }
  })

  it('does not deliver an archive or its key after the session is abandoned during encryption', async () => {
    const entry = await item('item-1')
    let active = true
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    const encryption = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      const result = await encrypt(...args)
      active = false
      return result
    })
    try {
      await expect(buildVaultBackup({ ...scope, entries: [entry], isCurrent: () => active })).rejects.toThrow('Сеанс завершён')
    } finally { encryption.mockRestore() }
  })

  it('rejects duplicate IDs, wrong row bindings and an abandoned session', async () => {
    const entry = await item('item-1')
    await expect(buildVaultBackup({ ...scope, entries: [entry, entry] })).rejects.toThrow()
    await expect(buildVaultBackup({ ...scope, entries: [{ ...entry, id: 'moved' }] })).rejects.toThrow()
    await expect(buildVaultBackup({ ...scope, entries: [entry], isCurrent: () => false })).rejects.toThrow('Сеанс завершён')
  })
})
