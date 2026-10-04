import { api } from './client'

export interface VaultItem {
  id: string
  nonce: string
  ciphertext: string
  version: number
  domain: string
  account: string
  rules: {
    length: number
    digits: boolean
    symbols: boolean
  }
}

export interface VaultItemsResponse {
  items: VaultItem[]
}

export const vaultAPI = {
  async getItems(): Promise<VaultItemsResponse> {
    return api('/api/vault/items')
  },

  async createItem(
    id: string,
    item: { nonce: string; ciphertext: string; version: number },
    csrfToken: string
  ): Promise<void> {
    await api(`/api/vault/items/${id}`, {
      method: 'PUT',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify({ id, ...item }),
    })
  },

  async updateItem(
    id: string,
    item: { nonce: string; ciphertext: string; version: number },
    csrfToken: string
  ): Promise<void> {
    await api(`/api/vault/items/${id}`, {
      method: 'PUT',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify({ id, ...item }),
    })
  },

  async deleteItem(id: string, csrfToken: string): Promise<void> {
    await api(`/api/vault/items/${id}`, {
      method: 'DELETE',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },
}
