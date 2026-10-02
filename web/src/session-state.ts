type Rules = { length: number; digits: boolean; symbols: boolean };

type SensitiveSessionState = {
  exportKey: string;
  pendingExportKey: string;
  vaultKey: CryptoKey | null;
  passwordKey: CryptoKey | null;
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
