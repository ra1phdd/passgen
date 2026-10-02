// Client-side cryptography utilities for vault encryption

// Base64 URL-safe encoding/decoding
export function encodeBase64(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

export function decodeBase64(str: string): Uint8Array {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(base64 + padding);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const bufferSource = (data: Uint8Array): BufferSource => data as unknown as BufferSource;

// AES-256-GCM encryption for vault items
export async function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  associatedData: string
): Promise<{ nonce: string; ciphertext: string }> {
  const cryptoKey = await crypto.subtle.importKey('raw', bufferSource(key), 'AES-GCM', false, ['encrypt']);

  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const additionalData = encoder.encode(associatedData);

  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      additionalData,
    },
    cryptoKey,
    bufferSource(plaintext)
  );

  return {
    nonce: encodeBase64(nonce),
    ciphertext: encodeBase64(new Uint8Array(encrypted)),
  };
}

export async function decrypt(
  key: Uint8Array,
  nonce: string,
  ciphertext: string,
  associatedData: string
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', bufferSource(key), 'AES-GCM', false, ['decrypt']);

  const nonceBytes = decodeBase64(nonce);
  const ciphertextBytes = decodeBase64(ciphertext);
  const encoder = new TextEncoder();
  const additionalData = encoder.encode(associatedData);

  const decrypted = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bufferSource(nonceBytes),
      additionalData: bufferSource(additionalData),
    },
    cryptoKey,
    bufferSource(ciphertextBytes)
  );

  return new Uint8Array(decrypted);
}

// Vault key derivation from OPAQUE export key
const currentKDF = { name: 'PBKDF2', hash: 'SHA-256', iterations: 100000, key_length: 256 } as const;

export async function deriveVaultKey(exportKey: Uint8Array, salt: Uint8Array, iterations: number = currentKDF.iterations): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey('raw', bufferSource(exportKey), 'PBKDF2', false, ['deriveBits']);

  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: bufferSource(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );

  return new Uint8Array(derived);
}

// Generate random vault key for new users
export function generateVaultKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

// Vault envelope: contains the vault key encrypted with the export key
export interface VaultEnvelope {
  version: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  kdf?: {
    name: 'PBKDF2';
    hash: 'SHA-256';
    iterations: number;
    key_length: number;
  };
}

function envelopeKDF(envelope: VaultEnvelope) {
  if (envelope.version === 1) return currentKDF;
  if (envelope.version !== 2 || envelope.kdf?.name !== 'PBKDF2' || envelope.kdf.hash !== 'SHA-256' ||
      !Number.isInteger(envelope.kdf.iterations) || envelope.kdf.iterations < 100000 || envelope.kdf.key_length !== 256) {
    throw new Error('Unsupported vault envelope KDF');
  }
  return envelope.kdf;
}

export async function createVaultEnvelope(
  exportKey: Uint8Array,
  vaultKey: Uint8Array
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derivedKey = await deriveVaultKey(exportKey, salt);

  const { nonce, ciphertext } = await encrypt(
    derivedKey,
    vaultKey,
    'passgen-vault-envelope-v1'
  );

  const envelope: VaultEnvelope = {
    version: 2,
    salt: encodeBase64(salt),
    nonce,
    ciphertext,
    kdf: currentKDF,
  };

  return encodeBase64(new TextEncoder().encode(JSON.stringify(envelope)));
}

export async function openVaultEnvelope(
  exportKey: Uint8Array,
  envelopeBase64: string
): Promise<Uint8Array> {
  const envelopeJson = new TextDecoder().decode(decodeBase64(envelopeBase64));
  const envelope: VaultEnvelope = JSON.parse(envelopeJson);

  if (envelope.version !== 1 && envelope.version !== 2) {
    throw new Error('Unsupported vault envelope version');
  }

  const kdf = envelopeKDF(envelope);
  const salt = decodeBase64(envelope.salt);
  const derivedKey = await deriveVaultKey(exportKey, salt, kdf.iterations);

  return decrypt(derivedKey, envelope.nonce, envelope.ciphertext, 'passgen-vault-envelope-v1');
}

// Vault item payload structure
export interface VaultItemPayload {
  domain: string;
  account: string;
  rules: {
    length: number;
    digits: boolean;
    symbols: boolean;
  };
}

export async function encryptVaultItem(
  vaultKey: Uint8Array,
  userId: string,
  itemId: string,
  payload: VaultItemPayload
): Promise<{ nonce: string; ciphertext: string; version: number }> {
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const associatedData = `passgen-vault-item-v1:${userId}:${itemId}`;

  const { nonce, ciphertext } = await encrypt(vaultKey, plaintext, associatedData);

  return { nonce, ciphertext, version: 1 };
}

export async function decryptVaultItem(
  vaultKey: Uint8Array,
  userId: string,
  itemId: string,
  nonce: string,
  ciphertext: string
): Promise<VaultItemPayload> {
  const associatedData = `passgen-vault-item-v1:${userId}:${itemId}`;
  const plaintext = await decrypt(vaultKey, nonce, ciphertext, associatedData);
  const json = new TextDecoder().decode(plaintext);
  return JSON.parse(json);
}

// Memory cleanup
export function clearSensitiveData(data: Uint8Array | ArrayBuffer): void {
  const view = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
}
