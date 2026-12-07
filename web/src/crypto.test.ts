import { describe, expect, it } from 'vitest';
import { clearSensitiveData, createVaultEnvelope, decodeBase64, decryptVaultItem, encodeBase64, encrypt, encryptVaultItem, openVaultEnvelope, type VaultItemPayload } from './crypto';

describe('vault envelope', () => {
  it('stores versioned PBKDF2 parameters and opens the vault key', async () => {
    const exportKey = new Uint8Array(64).fill(7);
    const vaultKey = new Uint8Array(32).fill(9);
    const encoded = await createVaultEnvelope(exportKey, vaultKey);
    const envelope = JSON.parse(new TextDecoder().decode(decodeBase64(encoded)));

    expect(envelope.version).toBe(2);
    expect(envelope.kdf).toEqual({ name: 'PBKDF2', hash: 'SHA-256', iterations: 100000, key_length: 256 });
    const { vaultKey: opened } = await openVaultEnvelope(exportKey, encoded);
    expect(opened).toEqual(vaultKey);
  });

  it('rejects PBKDF2 work factors above the supported maximum before deriving a key', async () => {
    const encoded = await createVaultEnvelope(new Uint8Array(64).fill(7), new Uint8Array(32).fill(9));
    const envelope = JSON.parse(new TextDecoder().decode(decodeBase64(encoded)));
    envelope.kdf.iterations = 1_000_001;
    const malformed = encodeBase64(new TextEncoder().encode(JSON.stringify(envelope)));

    await expect(openVaultEnvelope(new Uint8Array(64).fill(7), malformed))
      .rejects.toThrow('Unsupported vault envelope KDF');
  });

  it('rejects envelopes that decrypt to a vault key of the wrong size', async () => {
    const encoded = await createVaultEnvelope(new Uint8Array(64).fill(7), new Uint8Array(16).fill(9));

    await expect(openVaultEnvelope(new Uint8Array(64).fill(7), encoded))
      .rejects.toThrow('Invalid vault key length');
  });
});

describe('sensitive data cleanup', () => {
  it('zeros the supplied buffer after overwriting it', () => {
    const value = new Uint8Array([1, 2, 3, 4]);
    clearSensitiveData(value);
    expect(value).toEqual(new Uint8Array(4));
  });
});

describe('vault item payload', () => {
  const key = new Uint8Array(32).fill(9);
  const user = 'fixture-user';
  const item = 'fixture-item';
  const legacy: VaultItemPayload = {
    domain: 'https://Fixture.example.',
    account: ' fixture account ',
    rules: { length: 18.5, digits: true, symbols: false },
  };

  it.each([legacy, { ...legacy, savedPassword: '  Test-é\u0301🔑  ' }])('opens exact values on the existing vault item format', async (payload) => {
    const sealed = await encryptVaultItem(key, user, item, payload);

    expect(sealed.version).toBe(1);
    await expect(decryptVaultItem(key, user, item, sealed.nonce, sealed.ciphertext)).resolves.toStrictEqual(payload);
  });

  it.each([null, false, 123456, '', 'short', 'X'.repeat(129)])('rejects invalid saved password fields in encrypted data', async (savedPassword) => {
    const plaintext = new TextEncoder().encode(JSON.stringify({ ...legacy, savedPassword }));
    const { nonce, ciphertext } = await encrypt(key, plaintext, `passgen-vault-item-v1:${user}:${item}`);

    await expect(decryptVaultItem(key, user, item, nonce, ciphertext)).rejects.toThrow('Invalid saved password');
  });

  it('does not silently omit an explicitly undefined saved password when sealing', async () => {
    await expect(encryptVaultItem(key, user, item, { ...legacy, savedPassword: undefined }))
      .rejects.toThrow('Invalid saved password');
  });
});
