import { describe, expect, it } from 'vitest';
import { clearSensitiveSessionState, filterAndSortItems } from './session-state';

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
