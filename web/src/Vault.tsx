import React, { useState, useEffect } from 'react';
import { useAuth } from './AuthContext';
import { vaultAPI, VaultItem } from './api';
import { decryptVaultItem, encryptVaultItem, VaultItemPayload } from './crypto';
import { generatePassword, PasswordRules, defaultRules } from './generator';

interface DecryptedItem extends VaultItemPayload {
  id: string;
}

export function Vault() {
  const { user, vaultKey, logout } = useAuth();
  const [items, setItems] = useState<DecryptedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showGenerator, setShowGenerator] = useState(false);

  useEffect(() => {
    loadVault();
  }, []);

  const loadVault = async () => {
    if (!vaultKey) return;

    setLoading(true);
    try {
      const response = await vaultAPI.list();
      const decrypted: DecryptedItem[] = [];

      for (const item of response.items) {
        try {
          const payload = await decryptVaultItem(
            vaultKey,
            user!.id,
            item.id,
            item.nonce,
            item.ciphertext
          );
          decrypted.push({ ...payload, id: item.id });
        } catch (err) {
          console.error('Failed to decrypt item', item.id, err);
        }
      }

      // Sort by domain
      decrypted.sort((a, b) => a.domain.localeCompare(b.domain));
      setItems(decrypted);
    } catch (err: any) {
      setError(err.message || 'Failed to load vault');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this vault item?')) return;

    try {
      await vaultAPI.delete(id);
      setItems(items.filter((item) => item.id !== id));
    } catch (err: any) {
      alert('Failed to delete: ' + err.message);
    }
  };

  if (loading) {
    return <div style={{ padding: '40px', textAlign: 'center' }}>Loading vault...</div>;
  }

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', padding: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h1>Password Vault</h1>
        <div>
          <button
            onClick={() => setShowGenerator(!showGenerator)}
            style={{ padding: '10px 20px', marginRight: '10px', fontSize: '14px' }}
          >
            {showGenerator ? 'Hide Generator' : 'Generate Password'}
          </button>
          <button onClick={logout} style={{ padding: '10px 20px', fontSize: '14px' }}>
            Logout
          </button>
        </div>
      </div>

      {error && <div style={{ color: 'red', marginBottom: '15px' }}>{error}</div>}

      {showGenerator && <PasswordGenerator vaultKey={vaultKey!} userId={user!.id} onSaved={loadVault} />}

      {items.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '40px', color: '#666' }}>
          Your vault is empty. Generate your first password above.
        </div>
      ) : (
        <div>
          <div style={{ marginBottom: '10px', fontWeight: 'bold' }}>
            {items.length} {items.length === 1 ? 'item' : 'items'}
          </div>
          {items.map((item) => (
            <VaultItemRow key={item.id} item={item} vaultKey={vaultKey!} onDelete={() => handleDelete(item.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function VaultItemRow({ item, vaultKey, onDelete }: { item: DecryptedItem; vaultKey: Uint8Array; onDelete: () => void }) {
  const [password, setPassword] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const generated = await generatePassword(vaultKey, item.domain, item.account, item.rules);
      setPassword(generated);
    } catch (err: any) {
      alert('Generation failed: ' + err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = () => {
    if (password) {
      navigator.clipboard.writeText(password);
      alert('Password copied to clipboard');
    }
  };

  return (
    <div
      style={{
        border: '1px solid #ddd',
        padding: '15px',
        marginBottom: '10px',
        borderRadius: '4px',
        background: '#fafafa',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '5px' }}>{item.domain}</div>
          <div style={{ color: '#666', marginBottom: '5px' }}>Account: {item.account}</div>
          <div style={{ fontSize: '12px', color: '#999' }}>
            Length: {item.rules.length}, Digits: {item.rules.digits ? 'Yes' : 'No'}, Symbols:{' '}
            {item.rules.symbols ? 'Yes' : 'No'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={handleGenerate} disabled={generating} style={{ padding: '8px 16px' }}>
            {generating ? 'Generating...' : 'Show Password'}
          </button>
          <button onClick={onDelete} style={{ padding: '8px 16px', background: '#dc3545', color: 'white' }}>
            Delete
          </button>
        </div>
      </div>
      {password && (
        <div
          style={{
            marginTop: '15px',
            padding: '10px',
            background: '#fff',
            border: '1px solid #0066cc',
            borderRadius: '4px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <code style={{ fontSize: '18px', fontFamily: 'monospace', wordBreak: 'break-all' }}>{password}</code>
            <div>
              <button onClick={handleCopy} style={{ padding: '6px 12px', marginRight: '5px' }}>
                Copy
              </button>
              <button onClick={() => setPassword(null)} style={{ padding: '6px 12px' }}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PasswordGenerator({ vaultKey, userId, onSaved }: { vaultKey: Uint8Array; userId: string; onSaved: () => void }) {
  const [domain, setDomain] = useState('');
  const [account, setAccount] = useState('');
  const [rules, setRules] = useState<PasswordRules>(defaultRules());
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);

    try {
      const payload: VaultItemPayload = { domain, account, rules };
      const itemId = crypto.randomUUID();
      const encrypted = await encryptVaultItem(vaultKey, userId, itemId, payload);

      await vaultAPI.put({ id: itemId, ...encrypted });

      setDomain('');
      setAccount('');
      setRules(defaultRules());
      setShowAdvanced(false);
      onSaved();
    } catch (err: any) {
      setError(err.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ border: '2px solid #0066cc', padding: '20px', marginBottom: '20px', borderRadius: '4px' }}>
      <h3>New Password</h3>
      <form onSubmit={handleSave}>
        <div style={{ marginBottom: '15px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Domain or Website</label>
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="example.com"
            style={{ width: '100%', padding: '10px', fontSize: '14px' }}
            disabled={saving}
            required
          />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <label style={{ display: 'block', marginBottom: '5px' }}>Account Identifier</label>
          <input
            type="text"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            placeholder="username@example.com"
            style={{ width: '100%', padding: '10px', fontSize: '14px' }}
            disabled={saving}
            required
          />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            style={{ background: 'none', border: 'none', color: '#0066cc', cursor: 'pointer', padding: '5px' }}
          >
            {showAdvanced ? '▼' : '▶'} Дополнительно
          </button>
        </div>
        {showAdvanced && (
          <div style={{ marginBottom: '15px', padding: '15px', background: '#f5f5f5', borderRadius: '4px' }}>
            <div style={{ marginBottom: '10px' }}>
              <label style={{ display: 'block', marginBottom: '5px' }}>Length: {rules.length}</label>
              <input
                type="range"
                min="6"
                max="128"
                value={rules.length}
                onChange={(e) => setRules({ ...rules, length: parseInt(e.target.value) })}
                style={{ width: '100%' }}
              />
            </div>
            <div style={{ marginBottom: '10px' }}>
              <label>
                <input
                  type="checkbox"
                  checked={rules.digits}
                  onChange={(e) => setRules({ ...rules, digits: e.target.checked })}
                />
                {' '}Include Digits (0-9)
              </label>
            </div>
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={rules.symbols}
                  onChange={(e) => setRules({ ...rules, symbols: e.target.checked })}
                />
                {' '}Include Symbols (!@#$%^&*_-+=)
              </label>
            </div>
          </div>
        )}
        {error && <div style={{ color: 'red', marginBottom: '10px' }}>{error}</div>}
        <button type="submit" disabled={saving} style={{ padding: '10px 20px', fontSize: '14px' }}>
          {saving ? 'Saving...' : 'Save to Vault'}
        </button>
      </form>
    </div>
  );
}
