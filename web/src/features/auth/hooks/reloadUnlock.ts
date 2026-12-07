import { decodeBase64, encodeBase64 } from '../../../crypto'

const storageKey = 'passgen.reload-unlock.v1'
const tabMarkerPrefix = 'passgen-reload:'
const noncePattern = /^[A-Za-z0-9_-]{43}$/

type VaultKeys = { vaultKey: Uint8Array; passwordKey: Uint8Array }
export type ReloadScope = { sessionID: string; userID: string; tabNonce: string; localUntil: number }
export type ReloadUnlock = ReloadScope & { nonce: string; ciphertext: string }
export type ReloadWrappingKey = Awaited<ReturnType<typeof importReloadWrappingKey>>

function binding(value: ReloadScope) {
  return JSON.stringify([storageKey, value.sessionID, value.userID, value.tabNonce, value.localUntil])
}

export async function importReloadWrappingKey(value: string) {
  if (!noncePattern.test(value)) throw new Error('Invalid wrap key')
  const raw = Uint8Array.from(decodeBase64(value))
  try {
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  } finally {
    raw.fill(0)
  }
}

export async function sealReloadUnlock(keys: VaultKeys, wrappingKey: ReloadWrappingKey, scope: ReloadScope): Promise<ReloadUnlock | null> {
  const plain = new Uint8Array(64)
  try {
    if (keys.vaultKey.length !== 32 || keys.passwordKey.length !== 32) return null
    plain.set(keys.vaultKey)
    plain.set(keys.passwordKey, 32)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const result = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(binding(scope)) }, wrappingKey, plain)
    return { ...scope, nonce: encodeBase64(iv), ciphertext: encodeBase64(new Uint8Array(result)) }
  } finally {
    plain.fill(0)
  }
}

export async function openReloadUnlock(saved: ReloadUnlock, wrappingKey: ReloadWrappingKey): Promise<VaultKeys | null> {
  const result = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: Uint8Array.from(decodeBase64(saved.nonce)), additionalData: new TextEncoder().encode(binding(saved)),
  }, wrappingKey, Uint8Array.from(decodeBase64(saved.ciphertext)))
  const plain = new Uint8Array(result)
  try {
    if (plain.length !== 64) return null
    return { vaultKey: plain.slice(0, 32), passwordKey: plain.slice(32) }
  } finally {
    plain.fill(0)
  }
}

export function discardReloadUnlock() {
  if (window.name.startsWith(tabMarkerPrefix)) window.name = ''
  try { sessionStorage.removeItem(storageKey) } catch { /* Storage is optional. */ }
}

export function armTabMarker(nonce: string) {
  // sessionStorage can be cloned. Use a browsing-context marker as an additional
  // gate, and only accept a record on a navigation the browser labels a reload.
  // This is not a boundary against arbitrary same-origin code.
  if (!window.name || window.name.startsWith(tabMarkerPrefix)) window.name = tabMarkerPrefix + nonce
}

export function saveReloadUnlock(value: ReloadUnlock) {
  try {
    if (window.name !== tabMarkerPrefix + value.tabNonce) return false
    const { tabNonce: _, ...record } = value
    sessionStorage.setItem(storageKey, JSON.stringify(record))
    return true
  } catch {
    discardReloadUnlock()
    return false
  }
}

export function takeReloadUnlock(): ReloadUnlock | null {
  try {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (navigation?.type !== 'reload' || window.top !== window || window.opener || !window.name.startsWith(tabMarkerPrefix)) return null
    const tabNonce = window.name.slice(tabMarkerPrefix.length)
    if (!noncePattern.test(tabNonce)) return null
    const raw = sessionStorage.getItem(storageKey)
    if (!raw || raw.length > 1024) return null
    const value: Omit<ReloadUnlock, 'tabNonce'> = JSON.parse(raw)
    if (!value || typeof value.sessionID !== 'string' || !value.sessionID || typeof value.userID !== 'string' || !value.userID ||
        typeof value.nonce !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(value.nonce) ||
        typeof value.ciphertext !== 'string' || !/^[A-Za-z0-9_-]{107}$/.test(value.ciphertext) ||
        !Number.isSafeInteger(value.localUntil) || value.localUntil <= Date.now()) return null
    return { sessionID: value.sessionID, userID: value.userID, tabNonce, nonce: value.nonce, ciphertext: value.ciphertext, localUntil: value.localUntil }
  } catch {
    return null
  } finally {
    discardReloadUnlock()
  }
}

export function newTabNonce() {
  return encodeBase64(crypto.getRandomValues(new Uint8Array(32)))
}
