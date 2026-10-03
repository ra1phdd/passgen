// Client-side password generation matching backend algorithm

// SYMBOL_ALPHABET must match backend internal/entities/vault/service/generator.go:SymbolAlphabet
// Sites that reject any of these symbols MUST disable the symbols class entirely.
// Per-symbol customization is out of MVP scope.
const SYMBOL_ALPHABET = '!@#$%^&*_-+=';

export interface PasswordRules {
  length: number;
  digits: boolean;
  symbols: boolean;
}

export function defaultRules(): PasswordRules {
  return { length: 18, digits: true, symbols: true };
}

export function validateRules(rules: PasswordRules): string | null {
  if (rules.length < 6 || rules.length > 128) {
    return 'Password length must be between 6 and 128';
  }

  // Count required character classes: letters are always included
  let requiredClasses = 1; // letters (always enabled)
  if (rules.digits) requiredClasses++;
  if (rules.symbols) requiredClasses++;

  if (rules.length < requiredClasses) {
    return `Password length ${rules.length} is too short for ${requiredClasses} required character classes`;
  }

  return null;
}

export function normalizeDomain(raw: string): string {
  let value = raw.trim();
  if (!value) throw new Error('Domain cannot be empty');

  // Add protocol if missing
  if (!value.includes('://')) {
    value = '//' + value;
  }

  try {
    const url = new URL(value, value.startsWith('//') ? 'https://passgen.invalid' : undefined);
    let host = url.hostname.toLowerCase();

    // Remove trailing dot
    host = host.replace(/\.$/, '');

    if (!host) throw new Error('Invalid domain');

    // Convert to ASCII (punycode handled by browser URL API)
    return host;
  } catch {
    throw new Error('Invalid domain format');
  }
}

export function normalizeAccount(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error('Account identifier cannot be empty');
  return value;
}

// HMAC-SHA256 based byte stream for deterministic generation
async function createByteStream(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key as unknown as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', cryptoKey, message as unknown as BufferSource);
  return new Uint8Array(signature);
}

async function generateStream(
  key: Uint8Array,
  context: string,
  counter: number
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const contextBytes = encoder.encode(context);

  // Append counter as 8-byte big-endian
  const message = new Uint8Array(contextBytes.length + 8);
  message.set(contextBytes);
  const view = new DataView(message.buffer, contextBytes.length);
  view.setBigUint64(0, BigInt(counter), false);

  return createByteStream(key, message);
}

class ByteStream {
  private key: Uint8Array;
  private context: string;
  private counter = 0;
  private buffer: Uint8Array = new Uint8Array(0);
  private position = 0;

  constructor(key: Uint8Array, context: string) {
    this.key = key;
    this.context = context;
  }

  async next(): Promise<number> {
    if (this.position >= this.buffer.length) {
      this.buffer = await generateStream(this.key, this.context, this.counter);
      this.counter++;
      this.position = 0;
    }
    return this.buffer[this.position++];
  }
}

// Rejection sampling to ensure uniform distribution
async function sample(alphabet: string, stream: ByteStream): Promise<string> {
  const bound = 256 - (256 % alphabet.length);

  while (true) {
    const value = await stream.next();
    if (value < bound) {
      return alphabet[value % alphabet.length];
    }
  }
}

// Fisher-Yates shuffle with rejection sampling
async function shuffle(chars: string[], stream: ByteStream): Promise<void> {
  for (let i = chars.length - 1; i > 0; i--) {
    const bound = 256 - (256 % (i + 1));

    let candidate: number;
    while (true) {
      candidate = await stream.next();
      if (candidate < bound) break;
    }

    const j = candidate % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
}

export async function generatePassword(
  vaultKey: Uint8Array,
  domain: string,
  account: string,
  rules: PasswordRules
): Promise<string> {
  const error = validateRules(rules);
  if (error) throw new Error(error);

  const normalizedDomain = normalizeDomain(domain);
  const normalizedAccount = normalizeAccount(account);

  // Build alphabet and required character classes
  let alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const classes: string[] = ['abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ']; // letters always included

  if (rules.digits) {
    alphabet += '0123456789';
    classes.push('0123456789');
  }

  if (rules.symbols) {
    alphabet += SYMBOL_ALPHABET;
    classes.push(SYMBOL_ALPHABET);
  }

  // Context matching backend format
  const context = `passgen/v1\x00${normalizedDomain}\x00${normalizedAccount}\x00${rules.length}\x00${rules.digits}\x00${rules.symbols}`;

  const baseKey = await crypto.subtle.importKey('raw', vaultKey as unknown as BufferSource, 'HKDF', false, ['deriveBits']);
  const passwordKey = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0) as unknown as BufferSource, info: new TextEncoder().encode('passgen-password-v1') as unknown as BufferSource },
    baseKey,
    256
  ));
  const stream = new ByteStream(passwordKey, context);

  // Generate password with guaranteed character classes
  const chars: string[] = [];

  // First, add one character from each required class
  for (const classAlphabet of classes) {
    chars.push(await sample(classAlphabet, stream));
  }

  // Fill remaining positions from full alphabet
  while (chars.length < rules.length) {
    chars.push(await sample(alphabet, stream));
  }

  // Shuffle to distribute required characters
  await shuffle(chars, stream);

  return chars.join('');
}
