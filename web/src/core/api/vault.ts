import { api } from './client'

interface EncryptedRecord {
  nonce: string
  ciphertext: string
  version: number
}

export interface VaultItem extends EncryptedRecord {
  id: string
  revision: string
}

interface VaultWriteResponse {
  revision: string
}

export interface VaultImportResult {
  added: number
  skipped: number
  conflicts: number
}

export interface VaultItemsResponse {
  items: VaultItem[]
  next_cursor?: string
  unreadable?: number
}

export const vaultAPI = {
  async getItems(cursor?: string, signal?: AbortSignal): Promise<VaultItemsResponse> {
    const query = new URLSearchParams({ limit: '64' })
    if (cursor) query.set('cursor', cursor)
    return api(`/api/vault/items?${query}`, { signal })
  },

  async importItems(items: readonly (EncryptedRecord & { id: string })[], options: { csrf: string; proof: string; signal: AbortSignal; snapshot?: string }): Promise<VaultImportResult> {
    // Leave room for the transport deadlines to return a response.
    return api('/api/vault/import', {
      method: 'POST',
      headers: { 'X-Csrf-Token': options.csrf, 'X-Vault-Import-Proof': options.proof,
        ...(options.snapshot === undefined ? {} : { 'X-Vault-Import-Snapshot': options.snapshot }) },
      body: JSON.stringify({ items: items.map(({ id, version, nonce, ciphertext }) => ({ id, version, nonce, ciphertext })) }),
      signal: options.signal,
    }, { timeoutMs: 95_000 })
  },

  async createItem(
    id: string,
    item: EncryptedRecord,
    csrfToken: string
  ): Promise<VaultWriteResponse> {
    return api('/api/vault/items', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify({ id, ...item }),
    })
  },

  async updateItem(
    id: string,
    item: EncryptedRecord & { revision: string },
    csrfToken: string
  ): Promise<VaultWriteResponse> {
    return api(`/api/vault/items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify(item),
    })
  },

  async deleteItem(id: string, csrfToken: string): Promise<void> {
    await api(`/api/vault/items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },
}
