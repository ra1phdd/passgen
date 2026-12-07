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

it('sends only encrypted data to the import endpoint', async () => {
  const row = { id: 'item-1', nonce: 'bm9uY2U', ciphertext: 'Y2lwaGVydGV4dA', version: 1 }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ added: 1, skipped: 0, conflicts: 0 }))
  vi.stubGlobal('fetch', fetch)
  const entry = { ...row, domain: 'secret.example.test', account: 'fixture', password: 'not-for-server' }
  const result = await vaultAPI.importItems([entry], { csrf: 'fixture', proof: 'proof-fixture', signal: new AbortController().signal })

  expect(result).toEqual({ added: 1, skipped: 0, conflicts: 0 })
  const [[url, init]] = fetch.mock.calls
  expect(url).toBe('/api/vault/import')
  expect(init.method).toBe('POST')
  expect(init.headers.get('X-Csrf-Token')).toBe('fixture')
  expect(init.headers.get('X-Vault-Import-Proof')).toBe('proof-fixture')
  expect(JSON.parse(init.body)).toEqual({ items: [row] })
})
