import { generatePassword, normalizeAccount, normalizeDomain, type PasswordRules } from '../../../generator'
import type { BackupRow } from './vaultBackup'

type ImportDetails = { domain: string; account: string; rules: PasswordRules; saved: boolean }
type ImportCandidate = ImportDetails & { row: BackupRow }
interface FilterParams {
  vaultKey: Uint8Array
  isCurrent: () => boolean
  incoming: readonly ImportCandidate[]
  existing: readonly (ImportDetails & { id: string; savedPassword?: string })[]
}

export async function filterImportDuplicates(params: FilterParams): Promise<{ rows: BackupRow[]; duplicates: number }> {
  const { incoming, existing, vaultKey, isCurrent } = params
  const check = () => {
    if (!isCurrent()) throw new Error('Сеанс завершён. Откройте хранилище снова.')
  }
  check()
  const generated = incoming.filter(entry => !entry.saved)

  const identity = (entry: ImportDetails) => JSON.stringify([normalizeDomain(entry.domain), normalizeAccount(entry.account)])
  const candidates = new Map<string, Set<string>>()
  for (const entry of generated) candidates.set(identity(entry), new Set())
  const remaining = new Map<string, number>()
  for (const entry of generated) {
    const key = identity(entry)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  const cached = new Map<string, string>()
  const resolve = async (entry: ImportDetails, pair: string) => {
    const { length, digits, symbols } = entry.rules
    const context = JSON.stringify([pair, length, digits, symbols])
    const previous = cached.get(context)
    if (previous !== undefined) return previous
    check()
    const password = await generatePassword(vaultKey, entry.domain, entry.account, entry.rules)
    check()
    cached.set(context, password)
    return password
  }
  const existingIds = new Set(existing.map(entry => entry.id))
  const savedIds = new Set(existing.filter(entry => entry.saved).map(entry => entry.id))
  try {
    for (const entry of existing) {
      if (!candidates.size) break
      const pair = identity(entry)
      const matches = candidates.get(pair)
      if (!matches) continue
      if (entry.saved) {
        if (typeof entry.savedPassword === 'string') matches.add(entry.savedPassword)
      } else matches.add(await resolve(entry, pair))
    }
    const rows: BackupRow[] = []
    let duplicates = 0
    for (const entry of incoming) {
      check()
      if (entry.saved) {
        if (savedIds.has(entry.row.id)) {
          duplicates++
          continue
        }
      } else {
        const pair = identity(entry)
        const matches = candidates.get(pair)!
        const more = (remaining.get(pair) ?? 1) - 1
        remaining.set(pair, more)
        if (matches.size || more > 0) {
          const password = await resolve(entry, pair)
          if (matches.has(password)) {
            duplicates++
            continue
          }
          // A differing record at this ID will be classified by the server, not added.
          if (!existingIds.has(entry.row.id)) matches.add(password)
        }
      }
      rows.push(entry.row)
    }
    check()
    return { rows, duplicates }
  } finally {
    cached.clear()
    candidates.clear()
  }
}
