import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js/index-native.js'
import { readSavedPassword, type VaultItemPayload } from '../../../crypto'
import { generatePassword } from '../../../generator'

export type PasswordExportFormat = 'txt' | 'csv' | 'json'

interface PasswordExportParams {
  entries: readonly VaultItemPayload[]
  vaultKey: Uint8Array
  format: PasswordExportFormat
  archivePassword?: string
  isCurrent: () => boolean
}

interface PasswordExportRow {
  domain: string
  account: string
  password: string
}

function serializeRows(rows: readonly PasswordExportRow[], format: PasswordExportFormat): Blob {
  switch (format) {
    case 'txt': {
      const blocks = rows.map(({ domain, account, password }) =>
        `Domain: ${JSON.stringify(domain)}\nAccount: ${JSON.stringify(account)}\nPassword: ${password}\n`,
      )
      return new Blob([blocks.join('\n')], { type: 'text/plain;charset=utf-8' })
    }
    case 'csv': {
      // Quote every field per RFC 4180. Quoting does not neutralize spreadsheet formulas.
      const lines = rows.map(({ domain, account, password }) =>
        [domain, account, password].map(value => `"${value.replaceAll('"', '""')}"`).join(','),
      )
      lines.unshift('url,username,password')
      return new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' })
    }
    case 'json':
      return new Blob([JSON.stringify(rows, null, 2) + '\n'], { type: 'application/json' })
    default:
      throw new Error('Unsupported password export format')
  }
}

/**
 * Builds one in-memory file for the current vault session without initiating a download.
 * CSV preserves raw fields; import it into a password manager, not a spreadsheet.
 */
export async function buildPasswordExport({
  entries, vaultKey, format, archivePassword, isCurrent,
}: PasswordExportParams): Promise<{ filename: string; blob: Blob }> {
  const requireCurrent = () => {
    if (!isCurrent()) throw new DOMException('Vault session is no longer current', 'AbortError')
  }
  requireCurrent()
  if (archivePassword === '') throw new Error('Archive passphrase must not be empty')
  const rows: PasswordExportRow[] = []
  try {
    for (const entry of entries) {
      requireCurrent()
      const { domain, account, rules } = entry
      // Historical fractional lengths are valid inputs to derivation; do not round them.
      if (!Number.isFinite(rules.length) || typeof rules.digits !== 'boolean' || typeof rules.symbols !== 'boolean') {
        throw new Error('Invalid saved password rules')
      }
      const password = readSavedPassword(entry) ?? await generatePassword(vaultKey, domain, account, rules)
      requireCurrent()
      rows.push({ domain, account, password })
    }
    const filename = `passgen-passwords.${format}`
    const blob = serializeRows(rows, format)
    requireCurrent()
    if (archivePassword === undefined) return { filename, blob }

    // STORE and no workers: no external codec or worker assets are needed.
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    const entry = await writer.add(filename, new BlobReader(blob), {
      password: archivePassword, encryptionStrength: 3, zipCrypto: false, level: 0, useWebWorkers: false,
    })
    requireCurrent()
    if (!entry.encrypted) throw new Error('Password export archive was not encrypted')
    const archive = await writer.close()
    requireCurrent()
    return { filename: 'passgen-passwords.zip', blob: archive }
  } catch {
    requireCurrent()
    // Do not leak data from dependency errors to the caller.
    throw new Error('Unable to build password export')
  }
}
