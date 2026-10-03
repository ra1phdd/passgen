import { describe, expect, it } from 'vitest';
import { clearSensitiveData, createVaultEnvelope, decodeBase64, openVaultEnvelope } from './crypto';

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
});

describe('sensitive data cleanup', () => {
  it('zeros the supplied buffer after overwriting it', () => {
    const value = new Uint8Array([1, 2, 3, 4]);
    clearSensitiveData(value);
    expect(value).toEqual(new Uint8Array(4));
  });
});
