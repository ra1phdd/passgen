type Rules = { length: number; digits: boolean; symbols: boolean };

export const LOCAL_UNLOCK_TTL_MS = 15 * 60 * 1000;

export type PersistedUnlock = {
  userId: string;
  exportKey: string;
  vaultKey: string;
  passwordKey: string;
  updatedAt: number;
};

export function isPersistedUnlockFresh(value: PersistedUnlock | null, userId: string, now = Date.now()): boolean {
  return value !== null && value.userId === userId && now >= value.updatedAt && now - value.updatedAt < LOCAL_UNLOCK_TTL_MS;
}

const UNLOCK_DB = 'passgen-session';
const UNLOCK_STORE = 'unlock';
const UNLOCK_ID = 'current';

export const SESSION_CLEAR_STORAGE_KEY = 'passgen-session-clear';

export function isSessionClearEvent(event: Pick<StorageEvent, 'key' | 'newValue'>): boolean {
  return event.key === SESSION_CLEAR_STORAGE_KEY && event.newValue !== null;
}

export function notifySessionCleared(): void {
  try {
    localStorage.setItem(SESSION_CLEAR_STORAGE_KEY, String(Date.now()));
  } catch {
    // Storage may be unavailable; the current tab still clears locally.
  }
}

function openUnlockDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const request = indexedDB.open(UNLOCK_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(UNLOCK_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('cannot open local session storage'));
  });
}

export async function savePersistedUnlock(value: PersistedUnlock): Promise<void> {
  const db = await openUnlockDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(UNLOCK_STORE, 'readwrite').objectStore(UNLOCK_STORE).put(value, UNLOCK_ID);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('cannot save local session state'));
  });
  db.close();
}

export async function loadPersistedUnlock(userId: string, now = Date.now()): Promise<PersistedUnlock | null> {
  try {
    const db = await openUnlockDB();
    const value = await new Promise<PersistedUnlock | undefined>((resolve, reject) => {
      const request = db.transaction(UNLOCK_STORE, 'readonly').objectStore(UNLOCK_STORE).get(UNLOCK_ID);
      request.onsuccess = () => resolve(request.result as PersistedUnlock | undefined);
      request.onerror = () => reject(request.error || new Error('cannot read local session state'));
    });
    db.close();
    if (!isPersistedUnlockFresh(value || null, userId, now)) {
      await clearPersistedUnlock();
      return null;
    }
    return value || null;
  } catch {
    return null;
  }
}

export async function touchPersistedUnlock(userId: string, now = Date.now()): Promise<void> {
  const value = await loadPersistedUnlock(userId, now);
  if (value) await savePersistedUnlock({ ...value, updatedAt: now });
}

export async function clearPersistedUnlock(): Promise<void> {
  try {
    const db = await openUnlockDB();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(UNLOCK_STORE, 'readwrite').objectStore(UNLOCK_STORE).delete(UNLOCK_ID);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('cannot clear local session state'));
    });
    db.close();
  } catch {
    // Local persistence is best effort; server session remains authoritative.
  }
}

type SensitiveSessionState = {
  exportKey: string;
  pendingExportKey: string;
  vaultKey: Uint8Array | null;
  passwordKey: Uint8Array | null;
  items: unknown[];
  selected: unknown | null;
  secret: string;
  query: string;
  rules: Rules;
  newDomain: string;
  newAccount: string;
  createRules: Rules;
};

const defaultRules = { length: 18, digits: true, symbols: true };

export type VaultListItem = { domain: string; account: string };

export function filterAndSortItems<T extends VaultListItem>(items: T[], query: string): T[] {
  const normalizedQuery = query.toLowerCase();
  return items.filter(item => `${item.domain} ${item.account}`.toLowerCase().includes(normalizedQuery))
    .sort((a, b) => a.domain.localeCompare(b.domain) || a.account.localeCompare(b.account));
}

export function clearSensitiveSessionState(): SensitiveSessionState {
  return {
    exportKey: '',
    pendingExportKey: '',
    vaultKey: null,
    passwordKey: null,
    items: [],
    selected: null,
    secret: '',
    query: '',
    rules: defaultRules,
    newDomain: '',
    newAccount: '',
    createRules: defaultRules,
  };
}
