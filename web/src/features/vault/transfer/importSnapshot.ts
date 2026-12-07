import { encodeBase64 } from '../../../crypto'
import { vaultAPI, type VaultItem } from '../../../core/api/vault'

type SnapshotRow = { id: string; revision: string }

export async function importSnapshotDigest(rows: readonly SnapshotRow[]): Promise<string> {
  const encoder = new TextEncoder()
  const encoded = rows.map(({ id, revision }) => [encoder.encode(id), encoder.encode(revision)] as const)
  const compare = (a: Uint8Array, b: Uint8Array) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
    return a.length - b.length
  }
  encoded.sort(([a], [b]) => compare(a, b))
  const data = new Uint8Array(encoded.reduce((size, [id, revision]) => size + 8 + id.length + revision.length, 0))
  const view = new DataView(data.buffer)
  let offset = 0
  for (const [index, [id, revision]] of encoded.entries()) {
    if (index && compare(encoded[index - 1][0], id) === 0) throw new Error('Список хранилища изменился. Повторите импорт.')
    for (const field of [id, revision]) {
      view.setUint32(offset, field.length)
      data.set(field, offset + 4)
      offset += 4 + field.length
    }
  }
  return encodeBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
}

export async function readImportSnapshot(signal: AbortSignal): Promise<VaultItem[]> {
  const rows: VaultItem[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    signal.throwIfAborted()
    const page = await vaultAPI.getItems(cursor, signal)
    signal.throwIfAborted()
    if (page.unreadable) throw new Error('Некоторые записи недоступны. Нельзя надёжно проверить дубликаты.')
    rows.push(...page.items)
    if (rows.length > 10_000) throw new Error('Слишком много записей для проверки дубликатов.')
    cursor = page.next_cursor
    if (cursor && (cursors.has(cursor) || cursors.size >= 10_000)) throw new Error('Сервер не завершил загрузку хранилища.')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return rows
}
