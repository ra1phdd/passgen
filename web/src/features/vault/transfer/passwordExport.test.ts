import { describe, expect, it, vi } from 'vitest'
import type { VaultItemPayload } from '../../../core/crypto'
import { generatePassword } from '../../../generator'
import * as passwordExport from './passwordExport'

const vaultKey = new Uint8Array(32).fill(17)
const entries: readonly VaultItemPayload[] = [
  { domain: 'https://ExAmple.com./path', account: ' Alice ', rules: { length: 18, digits: true, symbols: true } },
  { domain: 'домен.example', account: 'Боб', rules: { length: 10, digits: false, symbols: false } },
]
const isCurrent = () => true

async function expectedRows(items = entries) {
  return Promise.all(items.map(async ({ domain, account, rules }) => ({
    domain,
    account,
    password: await generatePassword(vaultKey, domain, account, rules),
  })))
}

// Test-only WinZip AES-256 reader for a single STORE entry, independent of zip.js.
// https://www.winzip.com/en/support/aes-encryption/
async function unzipStoredAes256(archive: Uint8Array<ArrayBuffer>, passphrase: string) {
  const zip = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  const end = archive.length - 22
  expect(zip.getUint32(end, true)).toBe(0x06054b50)
  expect(zip.getUint16(end + 10, true)).toBe(1)
  const central = zip.getUint32(end + 16, true)
  expect(zip.getUint32(central, true)).toBe(0x02014b50)
  expect(zip.getUint16(central + 8, true) & 1).toBe(1)
  expect(zip.getUint16(central + 10, true)).toBe(99)
  expect(zip.getUint32(0, true)).toBe(0x04034b50)
  expect(zip.getUint16(6, true) & 1).toBe(1)
  expect(zip.getUint16(8, true)).toBe(99)

  const extraStart = 30 + zip.getUint16(26, true)
  const decode = new TextDecoder()
  const filename = decode.decode(archive.subarray(30, extraStart))
  const dataStart = extraStart + zip.getUint16(28, true)
  let extra = extraStart
  while (extra < dataStart && zip.getUint16(extra, true) !== 0x9901) {
    extra += 4 + zip.getUint16(extra + 2, true)
  }
  expect(extra + 11).toBeLessThanOrEqual(dataStart)
  expect(decode.decode(archive.subarray(extra + 6, extra + 8))).toBe('AE')
  expect(archive[extra + 8]).toBe(3) // 256-bit AES, 16-byte salt
  expect(zip.getUint16(extra + 9, true)).toBe(0) // STORE, no compression

  const dataEnd = dataStart + zip.getUint32(central + 20, true)
  const salt = archive.subarray(dataStart, dataStart + 16)
  const verifier = archive.subarray(dataStart + 16, dataStart + 18)
  const ciphertext = archive.subarray(dataStart + 18, dataEnd - 10)
  const authenticationCode = archive.subarray(dataEnd - 10, dataEnd)
  const phrase = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits'])
  const keys = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 1_000, hash: 'SHA-1' }, phrase, 66 * 8))
  if (!verifier.every((byte, index) => byte === keys[64 + index])) throw new Error('Invalid passphrase')
  const macKey = await crypto.subtle.importKey('raw', keys.subarray(32, 64), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', macKey, ciphertext))
  if (!authenticationCode.every((byte, index) => byte === mac[index])) throw new Error('Invalid authentication code')

  // WinZip AES CTR starts at 1 and counts in little-endian order.
  const aesKey = await crypto.subtle.importKey('raw', keys.subarray(0, 32), 'AES-CTR', false, ['decrypt'])
  const content = new Uint8Array(ciphertext.length)
  for (let offset = 0; offset < ciphertext.length; offset += 16) {
    const counter = new Uint8Array(16)
    new DataView(counter.buffer).setUint32(0, offset / 16 + 1, true)
    const block = await crypto.subtle.decrypt({ name: 'AES-CTR', counter, length: 32 }, aesKey, ciphertext.subarray(offset, offset + 16))
    content.set(new Uint8Array(block), offset)
  }
  return { filename, content }
}

describe('buildPasswordExport', () => {
  it('exports saved and generated passwords in input order without deriving a saved record', async () => {
    const savedPassword = '  Synthetic-é\u0301🔑  '
    const saved = { ...entries[0], domain: 'not a derivable hostname', savedPassword }
    const [generatedRow] = await expectedRows([entries[1]])
    const { blob } = await passwordExport.buildPasswordExport({ entries: [saved, entries[1]], vaultKey, format: 'json', isCurrent })

    expect(JSON.parse(await blob.text())).toEqual([
      { domain: saved.domain, account: saved.account, password: savedPassword },
      generatedRow,
    ])
  })

  it.each(['txt', 'csv'] as const)('preserves quotes, newlines and spaces in a saved %s credential', async (format) => {
    const savedPassword = '  Synthetic "🔑"\r\n test  '
    const saved = { domain: 'example.test', account: 'fixture', rules: entries[0].rules, savedPassword }
    const { blob } = await passwordExport.buildPasswordExport({ entries: [saved], vaultKey, format, isCurrent })

    const expected = format === 'txt'
      ? 'Domain: "example.test"\nAccount: "fixture"\nPassword:   Synthetic "🔑"\r\n test  \n'
      : 'url,username,password\r\n"example.test","fixture","  Synthetic ""🔑""\r\n test  "\r\n'
    expect(await blob.text()).toBe(expected)
  })

  it.each([undefined, null, '', 'short', 'S'.repeat(129)])('rejects a present but invalid saved field rather than deriving a different password', async (value) => {
    const invalid = { ...entries[0], savedPassword: value } as VaultItemPayload

    await expect(passwordExport.buildPasswordExport({ entries: [invalid], vaultKey, format: 'json', isCurrent }))
      .rejects.toThrow('Unable to build password export')
  })

  it('exports only JSON credentials in input order using the production generator', async () => {
    const { filename, blob } = await passwordExport.buildPasswordExport({ entries, vaultKey, format: 'json', isCurrent })

    expect(filename).toBe('passgen-passwords.json')
    expect(blob.type).toBe('application/json')
    expect(JSON.parse(await blob.text())).toEqual(await expectedRows())
  })

  it('exports one readable credential block per entry in TXT', async () => {
    const { filename, blob } = await passwordExport.buildPasswordExport({ entries, vaultKey, format: 'txt', isCurrent })
    const rows = await expectedRows()

    expect(filename).toBe('passgen-passwords.txt')
    expect(blob.type).toBe('text/plain;charset=utf-8')
    expect(await blob.text()).toBe(
      `Domain: "https://ExAmple.com./path"\nAccount: " Alice "\nPassword: ${rows[0].password}\n\n` +
      `Domain: "домен.example"\nAccount: "Боб"\nPassword: ${rows[1].password}\n`,
    )
  })

  it('quotes CSV fields without changing literal credential values', async () => {
    const items = [{ ...entries[0], domain: 'https://example.test/a,b', account: '=b,"ob"\r\nline7' }, entries[1]]
    const rows = await expectedRows(items)
    const { filename, blob } = await passwordExport.buildPasswordExport({ entries: items, vaultKey, format: 'csv', isCurrent })

    expect(rows[0].password).toMatch(/^[=+@-]/)
    expect(filename).toBe('passgen-passwords.csv')
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(await blob.text()).toBe(
      'url,username,password\r\n' +
      `"https://example.test/a,b","=b,""ob""\r\nline7","${rows[0].password}"\r\n` +
      `"домен.example","Боб","${rows[1].password}"\r\n`,
    )
  })

  it.each(['txt', 'csv', 'json'] as const)('wraps the exact %s export in one WinZip AES-256 entry', async format => {
    const archivePassword = ' Синтетическая фраза 123! '
    const params = { entries, vaultKey, format, isCurrent }
    const plain = await passwordExport.buildPasswordExport(params)
    const encrypted = await passwordExport.buildPasswordExport({ ...params, archivePassword })
    expect(encrypted.filename).toBe('passgen-passwords.zip')
    expect(encrypted.blob.type).toBe('application/zip')

    const zip = new Uint8Array(await encrypted.blob.arrayBuffer())
    const cleartext = new Uint8Array(await plain.blob.arrayBuffer())
    expect(new TextDecoder().decode(zip)).not.toContain(await plain.blob.text())
    await expect(unzipStoredAes256(zip, archivePassword)).resolves.toEqual({ filename: plain.filename, content: cleartext })
    await expect(unzipStoredAes256(zip, archivePassword.trim())).rejects.toThrow(/Invalid (passphrase|authentication code)/)
  })

  it('rejects an explicitly empty archive passphrase instead of downgrading to plaintext', async () => {
    await expect(passwordExport.buildPasswordExport({ entries, vaultKey, format: 'json', isCurrent, archivePassword: '' }))
      .rejects.toThrow('Archive passphrase must not be empty')
  })

  it('rejects a stale session even with no entries to derive', async () => {
    await expect(passwordExport.buildPasswordExport({ entries: [], vaultKey, format: 'json', isCurrent: () => false }))
      .rejects.toMatchObject({ name: 'AbortError' })
  })

  it('stops after the current derivation when the session is lost', async () => {
    let active = true
    const importKey = crypto.subtle.importKey.bind(crypto.subtle)
    const { started, markStarted, wait, release } = deferredGate()
    const spy = vi.spyOn(crypto.subtle, 'importKey').mockImplementation(async (...args) => {
      if (args[2] === 'HKDF') {
        markStarted()
        await wait
      }
      return importKey(...args)
    })
    try {
      const result = passwordExport.buildPasswordExport({ entries, vaultKey, format: 'json', isCurrent: () => active })
      await started
      active = false
      release()

      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      expect(spy.mock.calls.filter(call => call[2] === 'HKDF')).toHaveLength(1)
    } finally {
      release()
      spy.mockRestore()
    }
  })

  it('does not return an archive after the session is lost during encryption', async () => {
    let active = true
    const deriveBits = crypto.subtle.deriveBits.bind(crypto.subtle)
    const { started, markStarted, wait, release } = deferredGate()
    const spy = vi.spyOn(crypto.subtle, 'deriveBits').mockImplementation(async (...args) => {
      if (typeof args[0] !== 'string' && args[0].name === 'PBKDF2') {
        markStarted()
        await wait
      }
      return deriveBits(...args)
    })
    try {
      const result = passwordExport.buildPasswordExport({ entries, vaultKey, format: 'json', archivePassword: 'fixture-only', isCurrent: () => active })
      await started
      active = false
      release()

      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      release()
      spy.mockRestore()
    }
  })

  it('rejects the whole export if any entry cannot be generated', async () => {
    const invalid = { ...entries[1], rules: { length: 1, digits: false, symbols: false } }
    await expect(passwordExport.buildPasswordExport({ entries: [entries[0], invalid], vaultKey, format: 'json', isCurrent }))
      .rejects.toThrow('Unable to build password export')
  })

  it('rejects a corrupt, non-finite saved length rather than generating a different password', async () => {
    const invalid = { ...entries[1], rules: { ...entries[1].rules, length: NaN } }
    await expect(passwordExport.buildPasswordExport({ entries: [invalid], vaultKey, format: 'json', isCurrent }))
      .rejects.toThrow('Unable to build password export')
  })

  it('derives a historically valid fractional password length without rounding its rules', async () => {
    const historical = { ...entries[0], rules: { ...entries[0].rules, length: 18.5 } }
    const expected = await expectedRows([historical])
    const rounded = await expectedRows([{ ...historical, rules: { ...historical.rules, length: 19 } }])
    const { blob } = await passwordExport.buildPasswordExport({ entries: [historical], vaultKey, format: 'json', isCurrent })

    expect(expected).not.toEqual(rounded)
    expect(JSON.parse(await blob.text())).toEqual(expected)
  })
})

function deferredGate() {
  let release!: () => void
  let markStarted!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { markStarted = resolve })
  return { started, markStarted, wait, release }
}
