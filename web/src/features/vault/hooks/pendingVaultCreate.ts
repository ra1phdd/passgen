import type { VaultItem } from '../../../core/api/vault'

const slot = 'passgen-vault-create-v1'
const lifetimeMs = 15 * 60 * 1000
// Server limit: 4096 ciphertext bytes, encoded as unpadded base64url.
export const MAX_VAULT_CREATE_CIPHERTEXT_LENGTH = 5462

export type VaultCreateRequest = Omit<VaultItem, 'revision'>
export type PendingVaultCreate = { owner: string; expiresAt: number; request: VaultCreateRequest }

export function readPendingVaultCreate(owner: string): PendingVaultCreate | 'unavailable' | 'invalid' | null {
  let raw: string | null
  try {
    raw = window.sessionStorage.getItem(slot)
  } catch {
    return 'unavailable'
  }
  if (raw === null) return null
  try {
    if (raw.length <= 6_000) {
      const value = JSON.parse(raw)
      if (typeof value?.owner === 'string' && value.owner !== owner) {
        return clearPendingVaultCreate() ? null : 'unavailable'
      }
      const { id, nonce, ciphertext, version } = value.request
      const now = Date.now()
      if (value.owner === owner && Number.isSafeInteger(value.expiresAt)
        && value.expiresAt > now && value.expiresAt - now <= lifetimeMs
        && typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
        && typeof nonce === 'string' && /^[A-Za-z0-9_-]{16}$/.test(nonce)
        && typeof ciphertext === 'string' && ciphertext.length >= 22 && ciphertext.length <= MAX_VAULT_CREATE_CIPHERTEXT_LENGTH
        && /^[A-Za-z0-9_-]+$/.test(ciphertext) && version === 1) {
        return { owner, expiresAt: value.expiresAt, request: { id, nonce, ciphertext, version } }
      }
    }
  } catch {
    // Invalid journal is not evidence that the earlier request did not commit.
  }
  return markPendingVaultCreateInvalid(owner)
}

export function savePendingVaultCreate(owner: string, { id, nonce, ciphertext, version }: VaultCreateRequest): boolean {
  try {
    if (window.sessionStorage.getItem(slot) !== null) return false
    window.sessionStorage.setItem(slot, JSON.stringify({ owner, expiresAt: Date.now() + lifetimeMs, request: { id, nonce, ciphertext, version } }))
    return true
  } catch {
    return false
  }
}

export function markPendingVaultCreateInvalid(owner: string, expectedId?: string): 'unavailable' | 'invalid' {
  try {
    if (expectedId !== undefined && !storedCreateMatches(expectedId)) return 'invalid'
    // Drop unusable payload bytes without losing the warning on another refresh.
    window.sessionStorage.setItem(slot, JSON.stringify({ owner }))
    return 'invalid'
  } catch {
    return 'unavailable'
  }
}

export function clearPendingVaultCreate(expectedId?: string): boolean {
  try {
    if (expectedId !== undefined && !storedCreateMatches(expectedId)) return false
    window.sessionStorage.removeItem(slot)
    return true
  } catch {
    return false
  }
}

function storedCreateMatches(id: string) {
  const raw = window.sessionStorage.getItem(slot)
  return raw !== null && JSON.parse(raw)?.request?.id === id
}
