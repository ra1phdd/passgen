import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { vaultAPI } from '../../../core/api'
import { encryptVaultItem, decryptVaultItem } from '../../../core/crypto'
import { normalizeAccount, normalizeDomain, validateRules, type PasswordRules } from '../../../generator'
import { filterAndSortItems } from '../../../core/storage/session-state'
import { humanizeError } from '../../../utils/errors'

export interface VaultItem {
  id: string
  nonce: string
  ciphertext: string
  version: number
  domain: string
  account: string
  rules: PasswordRules
}

export function useVault(
  vaultKey: Uint8Array | null,
  userId: string | null,
  csrfToken: string
) {
  const [items, setItems] = useState<VaultItem[]>([])
  const [selected, setSelected] = useState<VaultItem | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const loadInProgress = useRef(true)
  const loadGeneration = useRef(0)
  const [error, setError] = useState('')

  const filtered = useMemo(() => filterAndSortItems(items, query.trim()), [items, query])

  // Load vault items
  const loadVault = useCallback(async () => {
    const generation = ++loadGeneration.current
    if (!vaultKey || !userId) {
      loadInProgress.current = false
      setLoading(false)
      return
    }

    try {
      loadInProgress.current = true
      setLoading(true)
      const data = await vaultAPI.getItems()
      if (generation !== loadGeneration.current) return
      const opened = await Promise.all(
        data.items.map(async (item: any) => ({
          ...item,
          ...(await decryptVaultItem(vaultKey, userId, item.id, item.nonce, item.ciphertext)),
        }))
      )
      if (generation !== loadGeneration.current) return
      setItems(opened)
      setSelected((current) => {
        if (!current) return null
        return opened.find((item) => item.id === current.id) ?? null
      })
    } catch (e) {
      if (generation === loadGeneration.current) setError(humanizeError(e))
    } finally {
      if (generation === loadGeneration.current) {
        loadInProgress.current = false
        setLoading(false)
      }
    }
  }, [vaultKey, userId])

  useEffect(() => {
    void loadVault()
    return () => { loadGeneration.current++ }
  }, [loadVault])

  const createItem = async (domain: string, account: string, rules: PasswordRules) => {
    if (!vaultKey || !userId) return { error: 'Разблокируйте хранилище.' }
    if (loading || loadInProgress.current) return { error: 'Дождитесь загрузки хранилища.' }

    try {
      const normalized = normalizeDomain(domain)
      const trimmedAccount = normalizeAccount(account)

      const validationError = validateRules(rules)
      if (validationError) return { error: validationError }

      // Check for duplicate
      const duplicate = items.find(
        (item) => item.domain === normalized && item.account === trimmedAccount
      )

      if (duplicate) {
        const rulesMatch =
          duplicate.rules.length === rules.length &&
          duplicate.rules.digits === rules.digits &&
          duplicate.rules.symbols === rules.symbols

        if (rulesMatch) {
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

      const item = { id: crypto.randomUUID(), domain: normalized, account: trimmedAccount, rules }
      const sealed = await encryptVaultItem(vaultKey, userId, item.id, {
        domain: item.domain,
        account: item.account,
        rules: item.rules,
      })

      await vaultAPI.createItem(item.id, sealed, csrfToken)
      const newItem = { ...item, ...sealed }
      setItems((current) => [...current, newItem])
      return { item: newItem }
    } catch (e) {
      return { error: humanizeError(e) }
    }
  }

  const updateItem = async (item: VaultItem) => {
    if (!vaultKey || !userId) return

    try {
      const validationError = validateRules(item.rules)
      if (validationError) {
        setError(validationError)
        return
      }

      const sealed = await encryptVaultItem(vaultKey, userId, item.id, {
        domain: item.domain,
        account: item.account,
        rules: item.rules,
      })

      await vaultAPI.updateItem(item.id, sealed, csrfToken)
      const updated = { ...item, ...sealed }
      setItems((current) => current.map((i) => (i.id === item.id ? updated : i)))
      setSelected((current) => current?.id === updated.id ? updated : current)
      return updated
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const deleteItem = async (item: VaultItem) => {
    try {
      await vaultAPI.deleteItem(item.id, csrfToken)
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
    error,
    setError,
    createItem,
    updateItem,
    deleteItem,
    loadVault,
  }
}
