import { expect, it, vi } from 'vitest'
import { encodeBase64 } from '../../../crypto'
import { importSnapshotDigest } from './importSnapshot'

vi.mock('../../../core/api/vault', () => ({ vaultAPI: {} }))

it('hashes the sorted, byte-length-framed ID and revision pairs', async () => {
  const encode = (values: number[]) => new Uint8Array(values)
  // In UTF-8 order U+E000 precedes U+10000 (unlike JS UTF-16 sort).
  const expected = encode([0,0,0,1,65, 0,0,0,0, 0,0,0,3,238,128,128, 0,0,0,2,114,49, 0,0,0,4,240,144,128,128, 0,0,0,2,114,50])
  const actual = await importSnapshotDigest([{ id: '\u{10000}', revision: 'r2' }, { id: 'A', revision: '' }, { id: '\uE000', revision: 'r1' }])
  expect(actual).toBe(encodeBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', expected))))
})

it('uses an unambiguous digest for an empty vault and rejects repeated rows', async () => {
  expect(await importSnapshotDigest([])).toBe(encodeBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array()))))
  await expect(importSnapshotDigest([{ id: 'a', revision: '1' }, { id: 'a', revision: '2' }])).rejects.toThrow()
})
