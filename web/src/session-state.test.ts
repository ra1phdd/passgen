import { describe, expect, it } from 'vitest';
import {
  clearSensitiveSessionState,
  filterAndSortItems,
  isPersistedUnlockFresh,
  isSessionClearEvent,
  LOCAL_UNLOCK_TTL_MS,
  SESSION_CLEAR_STORAGE_KEY,
} from './session-state';

describe('clearSensitiveSessionState', () => {
  it('clears decrypted data, keys, search, and creation form state', () => {
    const cleared = clearSensitiveSessionState();

    expect(cleared).toMatchObject({
      exportKey: '', pendingExportKey: '', vaultKey: null, passwordKey: null,
      items: [], selected: null, secret: '', query: '', newDomain: '', newAccount: '',
      rules: { length: 18, digits: true, symbols: true },
      createRules: { length: 18, digits: true, symbols: true },
    });
  });

  it('filters and sorts decrypted records by domain then account', () => {
    const items = [
      { domain: 'z.example', account: 'a' },
      { domain: 'a.example', account: 'z' },
      { domain: 'a.example', account: 'b' },
    ];
    expect(filterAndSortItems(items, '')).toEqual([items[2], items[1], items[0]]);
    expect(filterAndSortItems(items, 'Z@')).toEqual([]);
    expect(filterAndSortItems(items, 'z')).toEqual([items[1], items[0]]);
  });
});

describe('isPersistedUnlockFresh', () => {
  const state = { userId: 'user-1', exportKey: 'e', vaultKey: 'v', passwordKey: 'p', updatedAt: 1_000 };

  it('accepts the current user inside the local idle window', () => {
    expect(isPersistedUnlockFresh(state, 'user-1', 1_000 + LOCAL_UNLOCK_TTL_MS - 1)).toBe(true);
  });

  it('rejects another user and expired state', () => {
    expect(isPersistedUnlockFresh(state, 'user-2', 1_001)).toBe(false);
    expect(isPersistedUnlockFresh(state, 'user-1', 1_000 + LOCAL_UNLOCK_TTL_MS)).toBe(false);
  });
});

describe('session clear events', () => {
  it('recognizes only storage events for the session clear key with a value', () => {
    expect(isSessionClearEvent({ key: SESSION_CLEAR_STORAGE_KEY, newValue: '1' })).toBe(true);
    expect(isSessionClearEvent({ key: SESSION_CLEAR_STORAGE_KEY, newValue: null })).toBe(false);
    expect(isSessionClearEvent({ key: 'other-key', newValue: '1' })).toBe(false);
  });
});
