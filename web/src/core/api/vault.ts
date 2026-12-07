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
