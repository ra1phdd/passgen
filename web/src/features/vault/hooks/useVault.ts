import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react'
import { vaultAPI, type VaultItem as EncryptedVaultItem } from '../../../core/api'
import { encryptVaultItem, decryptVaultItem, type VaultItemPayload } from '../../../core/crypto'
import { normalizeAccount, normalizeDomain, validateRules, type PasswordRules } from '../../../generator'
import { filterAndSortItems } from '../../../core/storage/session-state'
import { humanizeError } from '../../../utils/errors'
import {
  clearPendingVaultCreate, markPendingVaultCreateInvalid, MAX_VAULT_CREATE_CIPHERTEXT_LENGTH,
  readPendingVaultCreate, savePendingVaultCreate,
} from './pendingVaultCreate'

export interface VaultItem extends EncryptedVaultItem, VaultItemPayload {}

type CreateIntent = { owner: string; item: Omit<VaultItem, 'revision'> }
type CreateResult = { item?: VaultItem; error?: string }
type ConfirmedWrite = { item: VaultItem; previousRevision: string | null } | null
const decryptBatchSize = 4
const currentSession = () => true

export function useVault(
  vaultKey: Uint8Array | null,
  userId: string | null,
  csrfToken: string,
  isSessionCurrent = currentSession,
) {
  const [items, setItems] = useState<VaultItem[]>([])
  const [selected, setSelected] = useState<VaultItem | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [unreadableCount, setUnreadableCount] = useState(0)
  const loadInProgress = useRef(true)
  const completeSnapshot = useRef(false)
  const loadGeneration = useRef(0)
  const activeLoad = useRef<AbortController | null>(null)
  const activeDecryptions = useRef<Promise<(VaultItem | null)[]> | null>(null)
  const activeReadWrites = useRef(new Map<string, ConfirmedWrite>())
  const createRequest = useRef<object | null>(null)
  const createIntent = useRef<CreateIntent | null>(null)
  const scope = useRef<object | null>(null)
  const recoveredCreate = useRef<ReturnType<typeof readPendingVaultCreate>>(null)
  const [recovery, setRecovery] = useState<'pending' | 'invalid' | 'unavailable' | null>(null)
  const [retryingCreate, setRetryingCreate] = useState(false)
  const [createNotice, setCreateNotice] = useState('')
  const [unconfirmedCreate, setUnconfirmedCreate] = useState(false)
  const [error, setError] = useState('')

  const setRecoveryState = useCallback((restored: ReturnType<typeof readPendingVaultCreate>) => {
    recoveredCreate.current = restored
    setRecovery(typeof restored === 'string' ? restored : restored ? 'pending' : null)
  }, [])
  const filtered = useMemo(() => filterAndSortItems(items, query.trim()), [items, query])

  useLayoutEffect(() => {
    scope.current = {}
    loadInProgress.current = true
    completeSnapshot.current = false
    setRecoveryState(vaultKey && userId && isSessionCurrent() ? readPendingVaultCreate(userId) : null)
    setRetryingCreate(false)
    setUnconfirmedCreate(false)
    setCreateNotice('')
    return () => {
      scope.current = null
      activeLoad.current?.abort()
      createRequest.current = null
      createIntent.current = null
    }
  }, [vaultKey, userId, isSessionCurrent, setRecoveryState])

  // Load vault items
  const loadVault = useCallback(async () => {
    activeLoad.current?.abort()
    const generation = ++loadGeneration.current
    const writes = new Map<string, ConfirmedWrite>()
    activeReadWrites.current = writes
    if (!vaultKey || !userId || !scope.current || !isSessionCurrent()) {
      loadInProgress.current = false
      setLoading(false)
      return
    }

    const controller = new AbortController()
    const isCurrent = () => generation === loadGeneration.current && !controller.signal.aborted && isSessionCurrent()
    activeLoad.current = controller
    try {
      loadInProgress.current = true
      completeSnapshot.current = false
      setLoading(true)
      setLoadError('')
      const byId = new Map<string, VaultItem>()
      const cursors = new Set<string>()
      let cursor: string | undefined
      let unreadable = 0
      do {
        const page = await vaultAPI.getItems(cursor, controller.signal)
        if (!isCurrent()) return
        unreadable += page.unreadable ?? 0
        for (let i = 0; i < page.items.length; i += decryptBatchSize) {
          // SubtleCrypto cannot abort in-flight work; let it finish before replacing the batch.
          if (activeDecryptions.current) await activeDecryptions.current
          if (!isCurrent()) return
          const batch = page.items.slice(i, i + decryptBatchSize)
          const pending = Promise.all(batch.map((item) => openRecord(vaultKey, userId, item)))
          activeDecryptions.current = pending
          const opened = await pending
          if (activeDecryptions.current === pending) activeDecryptions.current = null
          if (!isCurrent()) return
          for (const item of opened) {
            if (item) byId.set(item.id, item)
            else unreadable++
          }
        }
        cursor = page.next_cursor
        if (cursor) {
          if (cursors.has(cursor)) throw new Error('Сервер не завершил загрузку хранилища.')
          cursors.add(cursor)
        }
      } while (cursor)
      for (const [id, write] of writes) {
        if (!write) byId.delete(id)
        else if ((byId.get(id)?.revision ?? null) === write.previousRevision) byId.set(id, write.item)
      }
      const snapshot = [...byId.values()]
      completeSnapshot.current = unreadable === 0
      setUnreadableCount(unreadable)
      setItems(snapshot)
      setSelected((current) => {
        if (!current) return null
        return byId.get(current.id) ?? null
      })
      const restored = recoveredCreate.current
      if (restored && typeof restored !== 'string' && !createRequest.current) {
        const found = byId.get(restored.request.id)
        if (found) {
          clearPendingVaultCreate(restored.request.id)
          setRecoveryState(null)
          setCreateNotice(matchesCreate(found, restored.request)
            ? 'Предыдущая запись найдена в хранилище.'
            : 'Предыдущая запись найдена, но была изменена. Проверьте её в списке.')
        }
      }
      return snapshot
    } catch (e) {
      if (isCurrent()) setLoadError(humanizeError(e))
    } finally {
      if (isCurrent()) {
        activeLoad.current = null
        writes.clear()
        loadInProgress.current = false
        setLoading(false)
      }
    }
  }, [vaultKey, userId, isSessionCurrent, setRecoveryState])

  useEffect(() => {
    void loadVault()
    return () => {
      loadGeneration.current++
      activeLoad.current?.abort()
    }
  }, [loadVault])

  const createItem = async (domain: string, account: string, rules: PasswordRules): Promise<CreateResult> => {
    const ownerScope = scope.current
    if (!vaultKey || !userId || !ownerScope || !isSessionCurrent()) return { error: 'Разблокируйте хранилище.' }
    if (createRequest.current) return { error: 'Дождитесь завершения создания записи.' }
    if (loading || loadInProgress.current) return { error: 'Дождитесь загрузки хранилища.' }

    const request = {}
    createRequest.current = request
    const isCurrent = () => scope.current === ownerScope && createRequest.current === request && isSessionCurrent()
    try {
      const normalized = normalizeDomain(domain)
      const trimmedAccount = normalizeAccount(account)

      const validationError = validateWritableRules(rules)
      if (validationError) return { error: validationError }

      const current = createIntent.current
      if (current?.owner === userId) {
        const { item } = current
        if (item.domain !== normalized || item.account !== trimmedAccount || !sameRules(item.rules, rules)) {
          return { error: 'Создание предыдущей записи не подтверждено. Повторите сохранение с исходными данными.' }
        }
        if (!readMatchingCreate(userId, item)) {
          createIntent.current = null
          setUnconfirmedCreate(false)
          return { error: 'Не удалось восстановить отправку. Закройте форму и проверьте список.' }
        }
        return await submitCreate({ item, retry: true, isCurrent })
      }

      if (recoveredCreate.current) return { error: 'Сначала проверьте результат предыдущего создания.' }

      if (!completeSnapshot.current) return { error: 'Сначала загрузите хранилище полностью.' }

      // Check for duplicate
      const duplicate = items.find(
        (item) => item.domain === normalized && item.account === trimmedAccount
      )

      if (duplicate) {
        if (sameRules(duplicate.rules, rules)) {
          return { error: `Запись для ${normalized} (${trimmedAccount}) с такими же правилами уже существует.` }
        }

        if (
          !window.confirm(
            `Запись для ${normalized} (${trimmedAccount}) уже существует с другими правилами.\n\n` +
              `Пароль генерируется детерминированно из domain+account+rules.\n` +
              `Создание дубликата с другими правилами сгенерирует ДРУГОЙ пароль для того же сайта.\n\n` +
              `Это может запутать. Вместо этого рекомендуется изменить правила в существующей записи.\n\n` +
              `Всё равно создать дубликат?`
          )
        ) {
          return {}
        }
      }

      const item = { id: crypto.randomUUID(), domain: normalized, account: trimmedAccount, rules: { ...rules } }
      const sealed = await encryptVaultItem(vaultKey, userId, item.id, {
        domain: item.domain,
        account: item.account,
        rules: item.rules,
      })

      const encrypted = { ...item, ...sealed }
      if (!isCurrent()) return {}
      if (sealed.ciphertext.length > MAX_VAULT_CREATE_CIPHERTEXT_LENGTH) {
        return { error: 'Запись слишком большая. Сократите домен или имя аккаунта.' }
      }
      if (!savePendingVaultCreate(userId, encrypted)) {
        return { error: 'Не удалось сохранить состояние отправки в этой вкладке. Запрос не отправлен.' }
      }
      createIntent.current = { owner: userId, item: encrypted }
      return await submitCreate({ item: encrypted, retry: false, isCurrent })
    } catch (e) {
      return isCurrent() ? { error: humanizeError(e) } : {}
    } finally {
      if (createRequest.current === request) createRequest.current = null
    }
  }

  const submitCreate = async ({ item, retry, isCurrent }: {
    item: CreateIntent['item']; retry: boolean; isCurrent: () => boolean
  }): Promise<CreateResult> => {
    const sealed = { nonce: item.nonce, ciphertext: item.ciphertext, version: item.version }
    const clearIntent = () => {
      clearPendingVaultCreate(item.id)
      createIntent.current = null
      setRecoveryState(null)
      setUnconfirmedCreate(false)
    }
    try {
      const { revision } = await vaultAPI.createItem(item.id, sealed, csrfToken)
      if (!isCurrent()) return {}
      const created = { ...item, revision }
      if (loadInProgress.current && activeReadWrites.current.get(item.id) !== null) {
        activeReadWrites.current.set(item.id, { item: created, previousRevision: null })
      }
      setItems((current) => current.some((existing) => existing.id === item.id) ? current : [...current, created])
      clearIntent()
      return { item: created }
    } catch (e) {
      if (!isCurrent()) return {}
      const status = e instanceof Error && 'status' in e ? e.status : undefined
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
        // A retry can itself be rejected without resolving the original request.
        if (!retry || status === 409) clearIntent()
        if (status === 409) {
          await loadVault()
          if (!isCurrent()) return {}
          return { error: 'Эта попытка создания больше недействительна. Проверьте список записей.' }
        }
        return { error: humanizeError(e) }
      }
      const opened = await loadVault()
      if (!isCurrent()) return {}
      const stored = opened?.find((record) => record.id === item.id)
      if (stored) {
        clearIntent()
        if (matchesCreate(stored, item)) return { item: stored }
        return { error: 'Запись уже существует, но была изменена. Проверьте её в списке.' }
      }
      setUnconfirmedCreate(true)
      return { error: 'Создание записи не удалось подтвердить. Повторите отправку, чтобы проверить ту же запись.' }
    }
  }

  const readMatchingCreate = (owner: string, previous: Pick<EncryptedVaultItem, 'id' | 'version' | 'nonce' | 'ciphertext'>) => {
    const restored = readPendingVaultCreate(owner)
    if (restored && typeof restored !== 'string' && restored.request.id === previous.id && matchesCreate(restored.request, previous)) {
      return restored
    }
    // A replacement journal must be reconciled by a fresh mount before offering a replay.
    setRecoveryState(restored === null ? markPendingVaultCreateInvalid(owner)
      : typeof restored === 'string' ? restored : 'unavailable')
    return null
  }

  const retryRecoveredCreate = async () => {
    const ownerScope = scope.current
    const previous = recoveredCreate.current
    if (!vaultKey || !userId || !ownerScope || !isSessionCurrent() || createRequest.current
      || loadInProgress.current || !completeSnapshot.current || !previous || typeof previous === 'string') return {}
    const request = {}
    createRequest.current = request
    setRetryingCreate(true)
    const isCurrent = () => scope.current === ownerScope && createRequest.current === request && isSessionCurrent()
    try {
      const restored = readMatchingCreate(userId, previous.request)
      if (!restored) return {}
      const item = await openRecord(vaultKey, userId, { ...restored.request, revision: '' })
      if (!isCurrent()) return {}
      if (!item || 'savedPassword' in item || validateWritableRules(item.rules)) {
        setRecoveryState(markPendingVaultCreateInvalid(userId, restored.request.id))
        return {}
      }
      if (!readMatchingCreate(userId, restored.request)) return {}
      return await submitCreate({ item, retry: true, isCurrent })
    } finally {
      if (isCurrent()) {
        createRequest.current = null
        setRetryingCreate(false)
      }
    }
  }

  const acknowledgeLostCreate = () => {
    if (!scope.current || !isSessionCurrent() || createRequest.current || loadInProgress.current || !completeSnapshot.current
      || recoveredCreate.current !== 'invalid') return
    if (!clearPendingVaultCreate()) {
      setRecoveryState('unavailable')
      return
    }
    setRecoveryState(null)
  }

  const updateItem = async (item: VaultItem) => {
    if (!vaultKey || !userId) return
    if ('savedPassword' in item || items.some((current) => current.id === item.id && 'savedPassword' in current)) {
      setError('Сохранённый пароль доступен только для чтения.')
      return
    }

    try {
      const validationError = validateWritableRules(item.rules)
      if (validationError) {
        setError(validationError)
        return
      }

      const sealed = await encryptVaultItem(vaultKey, userId, item.id, {
        domain: item.domain,
        account: item.account,
        rules: item.rules,
      })

      const { revision } = await vaultAPI.updateItem(item.id, { ...sealed, revision: item.revision }, csrfToken)
      const updated = { ...item, ...sealed, revision }
      const previousWrite = activeReadWrites.current.get(item.id)
      if (loadInProgress.current && previousWrite !== null) {
        activeReadWrites.current.set(item.id, {
          item: updated,
          previousRevision: previousWrite?.item.revision === item.revision ? previousWrite.previousRevision : item.revision,
        })
      }
      const matchesOriginal = (current: VaultItem | null) => current?.id === item.id && current.revision === item.revision
      setItems((current) => current.map((i) => matchesOriginal(i) ? updated : i))
      setSelected((current) => matchesOriginal(current) ? updated : current)
      return updated
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status === 409) {
        await loadVault()
        setError('Запись изменена или удалена в другой вкладке. Проверьте текущие правила перед редактированием.')
      } else {
        setError(humanizeError(e))
      }
    }
  }

  const deleteItem = async (item: VaultItem) => {
    try {
      await vaultAPI.deleteItem(item.id, csrfToken)
      if (loadInProgress.current) activeReadWrites.current.set(item.id, null)
      setItems((current) => current.filter((value) => value.id !== item.id))
      setSelected((current) => (current?.id === item.id ? null : current))
      return null
    } catch (e) {
      return humanizeError(e)
    }
  }

  return {
    items,
    filtered,
    selected,
    setSelected,
    query,
    setQuery,
    loading,
    loadError,
    unreadableCount,
    unconfirmedCreate,
    createNotice,
    recovery,
    retryingCreate,
    retryRecoveredCreate,
    acknowledgeLostCreate,
    error,
    setError,
    createItem,
    updateItem,
    deleteItem,
    loadVault,
  }
}

function matchesCreate(a: Pick<EncryptedVaultItem, 'version' | 'nonce' | 'ciphertext'>, b: typeof a) {
  return a.version === b.version && a.nonce === b.nonce && a.ciphertext === b.ciphertext
}

function sameRules(a: PasswordRules, b: PasswordRules) {
  return a.length === b.length && a.digits === b.digits && a.symbols === b.symbols
}

function validateWritableRules(rules: PasswordRules) {
  if (!Number.isInteger(rules.length)) return 'Длина пароля должна быть целым числом.'
  return validateRules(rules)
}

export async function openRecord(key: Uint8Array, userId: string, item: EncryptedVaultItem): Promise<VaultItem | null> {
  if (!item || item.version !== 1 || typeof item.id !== 'string' || typeof item.revision !== 'string'
    || typeof item.nonce !== 'string' || typeof item.ciphertext !== 'string') return null
  try {
    const payload = await decryptVaultItem(key, userId, item.id, item.nonce, item.ciphertext)
    // Legacy fractional lengths are part of the password derivation context; do not round them.
    if (!payload || typeof payload.domain !== 'string' || !payload.domain || typeof payload.account !== 'string'
      || !payload.rules || !Number.isFinite(payload.rules.length) || typeof payload.rules.digits !== 'boolean'
      || typeof payload.rules.symbols !== 'boolean' || validateRules(payload.rules)) return null
    const { id, revision, nonce, ciphertext, version } = item
    const { domain, account, rules, savedPassword } = payload
    return {
      id, revision, nonce, ciphertext, version, domain, account, rules,
      ...('savedPassword' in payload ? { savedPassword } : {}),
    }
  } catch {
    return null
  }
}
