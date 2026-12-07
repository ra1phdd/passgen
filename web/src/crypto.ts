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
const MAX_KDF_ITERATIONS = 1_000_000;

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
      !Number.isInteger(envelope.kdf.iterations) || envelope.kdf.iterations < 100000 || envelope.kdf.iterations > MAX_KDF_ITERATIONS || envelope.kdf.key_length !== 256) {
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
): Promise<{ vaultKey: Uint8Array; passwordKey: Uint8Array }> {
  // Validate envelope base64
  if (!envelopeBase64 || envelopeBase64.length > 10000) {
    throw new Error('Invalid envelope: empty or too large');
  }

  let envelopeJson: string;
  try {
    envelopeJson = new TextDecoder().decode(decodeBase64(envelopeBase64));
  } catch (e) {
    throw new Error('Invalid envelope: not valid base64');
  }

  let envelope: VaultEnvelope;
  try {
    envelope = JSON.parse(envelopeJson);
  } catch (e) {
    throw new Error('Invalid envelope: not valid JSON');
  }

  // Validate envelope structure
  if (envelope.version !== 1 && envelope.version !== 2) {
    throw new Error('Unsupported vault envelope version');
  }

  if (!envelope.salt || !envelope.nonce || !envelope.ciphertext) {
    throw new Error('Invalid envelope: missing required fields');
  }

  // Validate field lengths
  if (envelope.salt.length > 1000 || envelope.nonce.length > 1000 || envelope.ciphertext.length > 1000) {
    throw new Error('Invalid envelope: field too large');
  }

  const kdf = envelopeKDF(envelope);
  const salt = decodeBase64(envelope.salt);
  const derivedKey = await deriveVaultKey(exportKey, salt, kdf.iterations);

  const vaultKey = await decrypt(derivedKey, envelope.nonce, envelope.ciphertext, 'passgen-vault-envelope-v1');
  if (vaultKey.length !== 32) {
    throw new Error('Invalid vault key length');
  }

  // Derive password key using HKDF from vault key
  const baseKey = await crypto.subtle.importKey('raw', vaultKey as unknown as BufferSource, 'HKDF', false, ['deriveBits']);
  const passwordKeyBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0) as unknown as BufferSource,
      info: new TextEncoder().encode('passgen-password-v1') as unknown as BufferSource
    },
    baseKey,
    256
  );
  const passwordKey = new Uint8Array(passwordKeyBits);

  return { vaultKey, passwordKey };
}

// Vault item payload structure
export interface VaultItemPayload {
  domain: string;
  account: string;
  savedPassword?: string;
  rules: {
    length: number;
    digits: boolean;
    symbols: boolean;
  };
}

export function readSavedPassword(payload: VaultItemPayload): string | undefined {
  if (payload && typeof payload === 'object' && 'savedPassword' in payload) {
    const value = payload.savedPassword;
    if (typeof value !== 'string' || value.length < 6 || value.length > 128) {
      throw new Error('Invalid saved password');
    }
    return value;
  }
  return undefined;
}

export async function encryptVaultItem(
  vaultKey: Uint8Array,
  userId: string,
  itemId: string,
  payload: VaultItemPayload
): Promise<{ nonce: string; ciphertext: string; version: number }> {
  readSavedPassword(payload);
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
  const payload: VaultItemPayload = JSON.parse(json);
  readSavedPassword(payload);
  return payload;
}

// Memory cleanup - best effort to overwrite sensitive data
// Note: JavaScript/TypeScript cannot guarantee memory is truly cleared
// due to garbage collection and compiler optimizations
export function clearSensitiveData(data: Uint8Array | ArrayBuffer): void {
  const view = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  // Multiple passes to defeat some optimizations
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
  view.fill(0);
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
  view.fill(0xFF);
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
  view.fill(0);
}
