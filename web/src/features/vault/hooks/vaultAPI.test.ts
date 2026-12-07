// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { vaultAPI } from '../../../core/api/vault'

afterEach(() => vi.unstubAllGlobals())

it('separates create and conditional edit on the actual HTTP client', async () => {
  const sealed = { nonce: 'bm9uY2U', ciphertext: 'Y2lwaGVydGV4dA', version: 1 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ revision: 'initial' }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ revision: 'next' }))
  vi.stubGlobal('fetch', fetch)

  const created = await vaultAPI.createItem('item-1', sealed, 'fixture')
  const updated = await vaultAPI.updateItem('item-1', { ...sealed, revision: 'initial' }, 'fixture')

  expect(fetch.mock.calls.map(([url, init]) => [url, init.method, JSON.parse(init.body), init.headers.get('X-Csrf-Token')])).toEqual([
    ['/api/vault/items', 'POST', { id: 'item-1', ...sealed }, 'fixture'],
    ['/api/vault/items/item-1', 'PATCH', { ...sealed, revision: 'initial' }, 'fixture'],
  ])
  expect(created).toEqual({ revision: 'initial' })
  expect(updated).toEqual({ revision: 'next' })
})
