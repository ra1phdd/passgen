import { decodeBase64, decryptVaultItem, encodeBase64, type VaultItemPayload } from '../../../crypto'
import { normalizeAccount, normalizeDomain, validateRules } from '../../../generator'

export type BackupRow = { id: string; version: number; nonce: string; ciphertext: string }
export type BackupEntry = BackupRow & VaultItemPayload

type BackupScope = { vaultKey: Uint8Array; userID: string; isCurrent: () => boolean }
const magic = new TextEncoder().encode('PASSGEN-BACKUP-1\n')
const mediaType = 'application/octet-stream'
const saltSize = 16
const nonceSize = 12
const headerSize = magic.length + saltSize + nonceSize
const tagSize = 16
const maxEntries = 10_000
export const MAX_BACKUP_SIZE = 32 * 1024 * 1024
const encoder = new TextEncoder()

function requireCurrent(scope: BackupScope) {
  if (!scope.isCurrent()) throw new Error('Сеанс завершён. Откройте хранилище снова.')
}

function badBackup(): never {
  throw new Error('Файл повреждён, имеет неподдерживаемый формат или создан для другого хранилища.')
}

async function backupKey(scope: BackupScope, salt: Uint8Array<ArrayBuffer>) {
  const raw = Uint8Array.from(scope.vaultKey)
  try {
    if (raw.length !== 32) badBackup()
    const root = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
    return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: magic }, root,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  } finally {
    raw.fill(0)
  }
}

function base64URL(value: unknown, minBytes: number, maxBytes: number): value is string {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) return false
  if (value.length % 4 === 1) return false
  const bytes = decodeBase64(value)
  return bytes.length >= minBytes && bytes.length <= maxBytes && encodeBase64(bytes) === value
}

async function validateRows(scope: BackupScope, rows: unknown): Promise<BackupEntry[]> {
  if (!Array.isArray(rows) || rows.length > maxEntries) badBackup()
  const ids = new Set<string>()
  const result: BackupEntry[] = []
  for (const row of rows) {
    requireCurrent(scope)
    if (!row || typeof row !== 'object') badBackup()
    const { id, version, nonce, ciphertext } = row as Partial<BackupRow>
    if (typeof id !== 'string' || !id || id.length > 128 || encoder.encode(id).length > 128 ||
        id === '.' || id === '..' || /[/\p{Cc}]/u.test(id) || ids.has(id) || version !== 1 ||
        !base64URL(nonce, 12, 12) || !base64URL(ciphertext, 16, 4096)) badBackup()
    const payload = await decryptVaultItem(scope.vaultKey, scope.userID, id, nonce, ciphertext).catch(badBackup)
    requireCurrent(scope)
    if (!payload || typeof payload.domain !== 'string' || typeof payload.account !== 'string' || !payload.rules ||
        !Number.isFinite(payload.rules.length) || typeof payload.rules.digits !== 'boolean' ||
        typeof payload.rules.symbols !== 'boolean' || validateRules(payload.rules)) badBackup()
    try {
      normalizeDomain(payload.domain)
      normalizeAccount(payload.account)
    } catch { badBackup() }
    ids.add(id)
    const { domain, account, rules: { length, digits, symbols } } = payload
    result.push({ id, version, nonce, ciphertext, domain, account, rules: { length, digits, symbols } })
  }
  return result
}

export async function buildVaultBackup(params: BackupScope & { entries: readonly BackupRow[] }): Promise<Blob> {
  requireCurrent(params)
  const rows = await validateRows(params, params.entries)
  const bytes = encoder.encode(JSON.stringify(rows.map(({ id, version, nonce, ciphertext }) => ({ id, version, nonce, ciphertext }))))
  try {
    if (bytes.length + headerSize + tagSize > MAX_BACKUP_SIZE) throw new Error('Резервная копия слишком велика.')
    const salt = crypto.getRandomValues(new Uint8Array(saltSize))
    const iv = crypto.getRandomValues(new Uint8Array(nonceSize))
    const key = await backupKey(params, salt)
    requireCurrent(params)
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`passgen-backup-v1:${params.userID}`) }, key, bytes)
    requireCurrent(params)
    return new Blob([magic, salt, iv, encrypted], { type: mediaType })
  } finally {
    bytes.fill(0)
  }
}

export async function openVaultBackup(params: BackupScope & { blob: Blob }): Promise<BackupEntry[]> {
  requireCurrent(params)
  if (params.blob.size <= headerSize + tagSize || params.blob.size > MAX_BACKUP_SIZE) badBackup()
  const bytes = new Uint8Array(await params.blob.arrayBuffer())
  if (!magic.every((value, index) => bytes[index] === value)) badBackup()
  const saltEnd = magic.length + saltSize
  requireCurrent(params)
  const key = await backupKey(params, bytes.subarray(magic.length, saltEnd))
  requireCurrent(params)
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(saltEnd, headerSize),
    additionalData: encoder.encode(`passgen-backup-v1:${params.userID}`) }, key, bytes.subarray(headerSize)).catch(badBackup))
  try {
    requireCurrent(params)
    let rows: unknown
    try { rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)) } catch { badBackup() }
    return await validateRows(params, rows)
  } finally {
    plain.fill(0)
  }
}
