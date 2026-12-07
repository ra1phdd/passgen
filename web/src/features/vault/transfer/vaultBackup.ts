import { decodeBase64, decryptVaultItem, encodeBase64, encryptVaultItem, readSavedPassword, type VaultItemPayload } from '../../../crypto'
import { generatePassword, normalizeAccount, normalizeDomain, validateRules } from '../../../generator'

export type BackupRow = { id: string; version: number; nonce: string; ciphertext: string }
type PortablePayload = VaultItemPayload & { savedPassword: string }
type PortableEntry = { row: BackupRow; payload: PortablePayload }
type BackupEntry = { row: BackupRow; payload: VaultItemPayload }

export type PreparedImportEntry = { row: BackupRow; domain: string; account: string; rules: VaultItemPayload['rules']; saved: boolean }
export type PreparedVaultBackup = {
  entries: readonly { id: string; domain: string; account: string; saved?: boolean }[]
  materialize(selectedIds: ReadonlySet<string>, isCurrent: () => boolean): Promise<PreparedImportEntry[]>
}

type BackupScope = { vaultKey: Uint8Array; userID: string; isCurrent: () => boolean }
const magic = new TextEncoder().encode('PASSGEN-BACKUP-1\n')
const portableMagic = new TextEncoder().encode('PASSGEN-BACKUP-2\n')
const mediaType = 'application/octet-stream'
const saltSize = 16
const nonceSize = 12
const headerSize = magic.length + saltSize + nonceSize
const tagSize = 16
const keySize = 32
const maxEntries = 10_000
const maxEncryptedBatchBytes = 16 * 1024 * 1024
export const MAX_BACKUP_SIZE = 32 * 1024 * 1024
const encoder = new TextEncoder()

function requireCurrent(scope: BackupScope) {
  if (!scope.isCurrent()) throw new Error('Сеанс завершён. Откройте хранилище снова.')
}

function badBackup(): never {
  throw new Error('Файл повреждён, имеет неподдерживаемый формат или создан для другого хранилища.')
}

async function vaultRoot(vaultKey: Uint8Array) {
  if (vaultKey.length !== keySize) badBackup()
  const raw = Uint8Array.from(vaultKey)
  try {
    return await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
  } finally {
    raw.fill(0)
  }
}

function deriveHMAC(root: CryptoKey, salt: Uint8Array<ArrayBuffer>, purpose: string) {
  // HKDF info separates the backup proof key from other vault keys.
  // https://developer.mozilla.org/en-US/docs/Web/API/HkdfParams
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(purpose) }, root,
    { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'])
}

function canonicalBytes(value: unknown, minBytes: number, maxBytes: number): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value) ||
      value.length % 4 === 1) badBackup()
  const bytes = decodeBase64(value) as Uint8Array<ArrayBuffer>
  if (bytes.length < minBytes || bytes.length > maxBytes || encodeBase64(bytes) !== value) {
    bytes.fill(0)
    badBackup()
  }
  return bytes
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) badBackup()
  return value as Record<string, unknown>
}

function limitedArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maxEntries) badBackup()
  return value
}

function validID(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && encoder.encode(id).length <= 128 &&
    id !== '.' && id !== '..' && !/[/\p{Cc}\p{Cs}]/u.test(id)
}

function validateBatch(rows: readonly BackupRow[]) {
  const ids = new Set<string>()
  let bytes = 0
  for (const row of rows) {
    if (ids.has(row.id)) badBackup()
    ids.add(row.id)
    bytes += nonceSize + Math.floor(row.ciphertext.length * 3 / 4)
    if (bytes > maxEncryptedBatchBytes) badBackup()
  }
}

function validateRow(value: unknown): BackupRow {
  const { id, version, nonce, ciphertext } = record(value)
  if (!validID(id) || version !== 1 || typeof nonce !== 'string' || typeof ciphertext !== 'string') badBackup()
  canonicalBytes(nonce, nonceSize, nonceSize)
  canonicalBytes(ciphertext, tagSize, /^saved-[A-Za-z0-9_-]{43}$/.test(id) ? 5120 : 4096)
  return { id, version, nonce, ciphertext }
}

function validatePayload(value: unknown): VaultItemPayload {
  const input = record(value)
  const { domain, account } = input
  const { length, digits, symbols } = record(input.rules)
  if (typeof domain !== 'string' || typeof account !== 'string' || typeof length !== 'number' ||
      !Number.isFinite(length) || typeof digits !== 'boolean' || typeof symbols !== 'boolean') badBackup()
  // Legacy lengths were not required to be integers; keep the exact generator input.
  const rules = { length, digits, symbols }
  if (validateRules(rules)) badBackup()
  try {
    normalizeDomain(domain)
    normalizeAccount(account)
    const savedPassword = readSavedPassword(input as unknown as VaultItemPayload)
    return savedPassword === undefined ? { domain, account, rules } : { domain, account, rules, savedPassword }
  } catch { badBackup() }
}

async function openRow(scope: BackupScope, { id, nonce, ciphertext }: BackupRow) {
  requireCurrent(scope)
  const payload = await decryptVaultItem(scope.vaultKey, scope.userID, id, nonce, ciphertext).catch(badBackup)
  requireCurrent(scope)
  return validatePayload(payload)
}

export async function buildVaultBackup(params: BackupScope & { entries: readonly BackupRow[] }): Promise<{ blob: Blob; recoveryKey: string }> {
  requireCurrent(params)
  const { vaultKey, userID: sourceOwner } = params
  if (!validID(sourceOwner)) badBackup()
  const root = await vaultRoot(vaultKey)
  requireCurrent(params)
  const rows = limitedArray(params.entries).map(validateRow)
  validateBatch(rows)
  const entries: PortableEntry[] = []
  for (const row of rows) {
    const { domain, account, rules, savedPassword } = await openRow(params, row)
    requireCurrent(params)
    const resolved = savedPassword ?? await generatePassword(vaultKey, domain, account, rules).catch(badBackup)
    entries.push({ row, payload: { domain, account, rules, savedPassword: resolved } })
  }
  requireCurrent(params)
  // Wire layout: magic || salt || nonce || AES-GCM(JSON, AAD = entire header).
  // https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams
  const salt = crypto.getRandomValues(new Uint8Array(saltSize))
  const iv = crypto.getRandomValues(new Uint8Array(nonceSize))
  const header = new Uint8Array(headerSize)
  header.set(portableMagic)
  header.set(salt, portableMagic.length)
  header.set(iv, portableMagic.length + saltSize)
  const proofKey = await deriveHMAC(root, salt, 'passgen-backup-v2:source-proof')
  requireCurrent(params)
  const proof = new Uint8Array(await crypto.subtle.sign('HMAC', proofKey, encoder.encode(sourceOwner)))
  const sourceTag = encodeBase64(proof)
  proof.fill(0)
  requireCurrent(params)
  const bytes = encoder.encode(JSON.stringify({ sourceOwner, sourceTag, entries }))
  const rawRecoveryKey = new Uint8Array(keySize)
  try {
    if (bytes.length + headerSize + tagSize > MAX_BACKUP_SIZE) throw new Error('Резервная копия слишком велика.')
    crypto.getRandomValues(rawRecoveryKey)
    const key = await crypto.subtle.importKey('raw', rawRecoveryKey, 'AES-GCM', false, ['encrypt'])
    requireCurrent(params)
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header }, key, bytes)
    requireCurrent(params)
    return { blob: new Blob([header, encrypted], { type: mediaType }), recoveryKey: encodeBase64(rawRecoveryKey) }
  } finally {
    bytes.fill(0)
    rawRecoveryKey.fill(0)
  }
}

async function readVersion(blob: Blob): Promise<1 | 2> {
  if (blob.size <= headerSize + tagSize || blob.size > MAX_BACKUP_SIZE) badBackup()
  const prefix = new Uint8Array(await blob.slice(0, magic.length).arrayBuffer())
  if (magic.every((value, index) => prefix[index] === value)) return 1
  if (portableMagic.every((value, index) => prefix[index] === value)) return 2
  return badBackup()
}

/** Detects the file version only; authenticity is checked by prepareVaultBackup. */
export async function backupNeedsRecoveryKey(blob: Blob): Promise<boolean> {
  return await readVersion(blob) === 2
}

function parseArchive(plain: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
  } catch { return badBackup() }
}

async function importRecoveryKey(value: string | undefined) {
  if (!value) throw new Error('Введите ключ восстановления.')
  const raw = canonicalBytes(value, keySize, keySize)
  try {
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
  } finally {
    raw.fill(0)
  }
}

function sameDetails(a: VaultItemPayload, b: VaultItemPayload): boolean {
  return a.domain === b.domain && a.account === b.account && a.rules.length === b.rules.length &&
    a.rules.digits === b.rules.digits && a.rules.symbols === b.rules.symbols
}

type OpenParams = BackupScope & { blob: Blob; recoveryKey?: string }

async function readPortableEntries(scope: BackupScope, context: { root: CryptoKey; salt: Uint8Array<ArrayBuffer>; value: unknown }): Promise<BackupEntry[]> {
  const { root, salt, value } = context
  const { sourceOwner, sourceTag, entries } = record(value)
  if (!validID(sourceOwner)) badBackup()
  const portable = limitedArray(entries).map((value): PortableEntry => {
    const { row, payload } = record(value)
    const { domain, account, rules, savedPassword } = validatePayload(payload)
    if (savedPassword === undefined) badBackup()
    return { row: validateRow(row), payload: { domain, account, rules, savedPassword } }
  })
  validateBatch(portable.map(({ row }) => row))
  const tag = canonicalBytes(sourceTag, keySize, keySize)
  let sameSource = false
  try {
    if (sourceOwner === scope.userID) {
      const key = await deriveHMAC(root, salt, 'passgen-backup-v2:source-proof')
      requireCurrent(scope)
      sameSource = await crypto.subtle.verify('HMAC', key, tag, encoder.encode(sourceOwner))
    }
  } finally { tag.fill(0) }
  requireCurrent(scope)
  if (!sameSource) return portable
  const originals: BackupEntry[] = []
  for (const { row, payload } of portable) {
    const original = await openRow(scope, row)
    if (!sameDetails(original, payload) || (original.savedPassword !== undefined && original.savedPassword !== payload.savedPassword)) badBackup()
    originals.push({ row, payload: original })
  }
  return originals
}

function prepareEntries(previewScope: BackupScope, entries: readonly BackupEntry[], savedIDKey: CryptoKey): PreparedVaultBackup {
  return {
    entries: entries.map(({ row: { id }, payload: { domain, account, savedPassword } }) => ({ id, domain, account, saved: savedPassword !== undefined })),
    async materialize(selectedIds, isCurrent) {
      const scope = { ...previewScope, isCurrent: () => previewScope.isCurrent() && isCurrent() }
      requireCurrent(scope)
      const selected = entries.filter(({ row }) => selectedIds.has(row.id))
      const result: PreparedImportEntry[] = []
      for (const { row: original, payload } of selected) {
        requireCurrent(scope)
        const { domain, account, rules, savedPassword } = payload
        const saved = savedPassword !== undefined
        let row: BackupRow
        if (saved) {
          // Stable only for this exact archive, destination vault and source row.
          const identity = encoder.encode(JSON.stringify([scope.userID, original.id]))
          const signature = new Uint8Array(await crypto.subtle.sign('HMAC', savedIDKey, identity))
          const id = `saved-${encodeBase64(signature)}`
          signature.fill(0)
          requireCurrent(scope)
          const sealed = await encryptVaultItem(scope.vaultKey, scope.userID, id, payload).catch(badBackup)
          requireCurrent(scope)
          row = validateRow({ id, ...sealed })
        } else row = { ...original }
        result.push({ row, domain, account, rules: { ...rules }, saved })
      }
      validateBatch(result.map(({ row }) => row))
      requireCurrent(scope)
      return result
    },
  }
}

/** Authenticates the archive before exposing preview metadata; only selected saved copies are sealed. */
export async function prepareVaultBackup({ vaultKey, userID, isCurrent, blob, recoveryKey }: OpenParams): Promise<PreparedVaultBackup> {
  const scope = { vaultKey, userID, isCurrent }
  requireCurrent(scope)
  if (!validID(userID)) badBackup()
  const version = await readVersion(blob)
  requireCurrent(scope)
  const recoveryCryptoKey = version === 2 ? await importRecoveryKey(recoveryKey) : undefined
  requireCurrent(scope)
  const file = new Uint8Array(await blob.arrayBuffer())
  requireCurrent(scope)
  const saltEnd = magic.length + saltSize
  const salt = file.subarray(magic.length, saltEnd)
  const root = await vaultRoot(vaultKey)
  requireCurrent(scope)
  const key = recoveryCryptoKey ?? await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: magic }, root,
    { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  requireCurrent(scope)
  const additionalData = version === 1 ? encoder.encode(`passgen-backup-v1:${userID}`) : file.subarray(0, headerSize)
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: file.subarray(saltEnd, headerSize), additionalData },
    key, file.subarray(headerSize)).catch(badBackup))
  let decoded: unknown
  try {
    requireCurrent(scope)
    decoded = parseArchive(plain)
  } finally { plain.fill(0) }
  const archiveDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', file))
  const savedIDKey = await deriveHMAC(root, archiveDigest, 'passgen-backup:saved-replay-id-v1')
  requireCurrent(scope)
  if (version === 2) {
    const entries = await readPortableEntries(scope, { root, salt, value: decoded })
    requireCurrent(scope)
    return prepareEntries(scope, entries, savedIDKey)
  }
  const rows = limitedArray(decoded).map(validateRow)
  validateBatch(rows)
  const entries: BackupEntry[] = []
  for (const row of rows) entries.push({ row, payload: await openRow(scope, row) })
  requireCurrent(scope)
  return prepareEntries(scope, entries, savedIDKey)
}
