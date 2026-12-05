// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterAndSortItems, isPersistedUnlockFresh, type PersistedUnlock } from './session-state'

describe('session state boundaries', () => {
  afterEach(() => vi.restoreAllMocks())

  it('rejects future-dated and expired persisted unlocks', () => {
    const base: PersistedUnlock = {
      userId: 'user-1', exportKey: 'export', vaultKey: 'vault', passwordKey: 'password', updatedAt: 1_000,
    }
    expect(isPersistedUnlockFresh(base, 'user-1', 1_001)).toBe(true)
    expect(isPersistedUnlockFresh(base, 'user-1', 1_000 + 15 * 60 * 1000)).toBe(false)
    expect(isPersistedUnlockFresh({ ...base, updatedAt: 2_000 }, 'user-1', 1_999)).toBe(false)
    expect(isPersistedUnlockFresh(base, 'other-user', 1_001)).toBe(false)
  })

  it('sorts filtered entries without mutating the source array', () => {
    const items = [
      { domain: 'z.example', account: 'b' },
      { domain: 'a.example', account: 'z' },
      { domain: 'a.example', account: 'a' },
    ]
    const result = filterAndSortItems(items, 'EXAMPLE')
    expect(result.map((item) => `${item.domain}:${item.account}`)).toEqual([
      'a.example:a', 'a.example:z', 'z.example:b',
    ])
    expect(items[0].domain).toBe('z.example')
  })
})
