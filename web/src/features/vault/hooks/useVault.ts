import { useState, useEffect, useMemo, useCallback } from 'react'
import { vaultAPI } from '../../../core/api'
import { encryptVaultItem, decryptVaultItem } from '../../../core/crypto'
import { generatePassword, normalizeAccount, normalizeDomain, validateRules, type PasswordRules } from '../../../generator'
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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const filtered = useMemo(() => filterAndSortItems(items, query), [items, query])

  // Load vault items
  const loadVault = useCallback(async () => {
    if (!vaultKey || !userId) return

    try {
      setLoading(true)
      const data = await vaultAPI.getItems()
      const opened = await Promise.all(
        data.items.map(async (item: any) => ({
          ...item,
          ...(await decryptVaultItem(vaultKey, userId, item.id, item.nonce, item.ciphertext)),
        }))
      )
      setItems(opened)
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }, [vaultKey, userId])

  useEffect(() => {
    void loadVault()
  }, [loadVault])

  const createItem = async (domain: string, account: string, rules: PasswordRules) => {
    if (!vaultKey || !userId) return

    try {
      const normalized = normalizeDomain(domain)
      const trimmedAccount = normalizeAccount(account)

      // Validate rules
      const validationError = validateRules(rules)
      if (validationError) {
        setError(validationError)
        return
      }

      if (rules.length < 6 || rules.length > 128) {
        setError('Длина пароля должна быть от 6 до 128 символов')
        return
      }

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
          setError(
            `Запись для ${normalized} (${trimmedAccount}) с такими же правилами уже существует.\n\n` +
              `Пароль детерминированный — дубликат создаст идентичный пароль.`
          )
          return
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
          return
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
      setItems([...items, newItem])
      setSelected(newItem)
      return newItem
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const updateItem = async (item: VaultItem) => {
    if (!vaultKey || !userId) return

    try {
      const sealed = await encryptVaultItem(vaultKey, userId, item.id, {
        domain: item.domain,
        account: item.account,
        rules: item.rules,
      })

      await vaultAPI.updateItem(item.id, sealed, csrfToken)
      const updated = { ...item, ...sealed }
      setItems(items.map((i) => (i.id === item.id ? updated : i)))
      setSelected(updated)
      return updated
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const deleteItem = async (item: VaultItem) => {
    try {
      await vaultAPI.deleteItem(item.id, csrfToken)
      setItems((current) => current.filter((value) => value.id !== item.id))
      if (selected?.id === item.id) {
        setSelected(null)
      }
    } catch (e) {
      setError(humanizeError(e))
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
