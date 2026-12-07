import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { generatePassword, type PasswordRules } from '../../../generator'
import type { VaultItem } from './useVault'

export const PASSWORD_LENGTH_MIN = 6
export const PASSWORD_LENGTH_MAX = 128

export function isValidPasswordLength(length: number): boolean {
  return Number.isInteger(length) && length >= PASSWORD_LENGTH_MIN && length <= PASSWORD_LENGTH_MAX
}

function rulesMatch(rules: PasswordRules, saved: PasswordRules): boolean {
  return rules.length === saved.length && rules.digits === saved.digits && rules.symbols === saved.symbols
}

type ClipboardCopy = { id: number; value: string; write: Promise<void> }

export function usePasswordGeneration(
  vaultKey: Uint8Array | null,
  selected: VaultItem | null,
  rules: PasswordRules,
  onPasswordGenerated?: () => void
) {
  const [secret, setSecret] = useState('')
  const [secretVisible, setSecretVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [generating, setGenerating] = useState(false)

  const generationRef = useRef(0)
  const copyIdRef = useRef(0)
  const latestCopyRef = useRef<ClipboardCopy | null>(null)
  const ownedCopyRef = useRef<ClipboardCopy | null>(null)
  const isSaved = !!selected && 'savedPassword' in selected
  const savedPassword = selected?.savedPassword
  const savedRules = !!selected && rulesMatch(rules, selected.rules)
  // Older versions could save fractional lengths. Keep deriving their original password
  // without allowing new drafts to generate or save with those rules.
  const canGenerate = !isSaved && (
    isValidPasswordLength(rules.length) || (
      savedRules && rules.length >= PASSWORD_LENGTH_MIN && rules.length <= PASSWORD_LENGTH_MAX
    )
  )

  const clearClipboardCopy = useCallback(async (copy: ClipboardCopy) => {
    const clipboard = navigator.clipboard
    if (!clipboard?.readText || !clipboard.writeText) return

    try {
      // The Clipboard API has no atomic compare-and-clear operation.
      while (true) {
        const latest = latestCopyRef.current
        const copyIdAtRead = copyIdRef.current
        if (latest && latest.id > copy.id && latest.value === copy.value) {
          const written = await latest.write.then(() => true, () => false)
          if (written && latestCopyRef.current === latest) return
          if (copyIdAtRead !== copyIdRef.current) continue
        }
        const value = await clipboard.readText()
        if (copyIdAtRead !== copyIdRef.current) continue
        if (value === copy.value) await clipboard.writeText('')
        return
      }
    } catch {
      // Clipboard permissions may be revoked after the copy.
    }
  }, [])

  const clearOwnedClipboard = useCallback(() => {
    const copy = ownedCopyRef.current
    latestCopyRef.current = null
    ownedCopyRef.current = null
    if (copy) void clearClipboardCopy(copy)
  }, [clearClipboardCopy])

  // Hide the previous record before painting a new selection or rules change.
  useLayoutEffect(() => {
    const generation = ++generationRef.current
    setSecretVisible(false)
    setCopied(false)
    setError('')
    if (!vaultKey || !selected) {
      setSecret('')
      setGenerating(false)
      return
    }

    setSecret(savedPassword ?? '')
    setGenerating(canGenerate)
    if (canGenerate) {
      generatePassword(vaultKey, selected.domain, selected.account, rules)
        .then((value) => {
          if (generation === generationRef.current) {
            setSecret(value)
            setGenerating(false)
          }
        })
        .catch(() => {
          if (generation === generationRef.current) {
            setSecret('')
            setError('Не удалось сгенерировать пароль')
            setGenerating(false)
          }
        })
    }

    return () => {
      generationRef.current++
      clearOwnedClipboard()
    }
  }, [vaultKey, selected?.id, selected?.domain, selected?.account, savedPassword, rules.length, rules.digits, rules.symbols, canGenerate, clearOwnedClipboard])

  // Clear copied state after delay
  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 2200)
    return () => clearTimeout(timeout)
  }, [copied])


  const generate = async () => {
    if (!vaultKey || !selected || !canGenerate) return
    const generation = ++generationRef.current
    setGenerating(true)
    setError('')
    setSecret('')
    try {
      const value = await generatePassword(vaultKey, selected.domain, selected.account, rules)
      if (generation !== generationRef.current) return

      setSecret(value)
      onPasswordGenerated?.()
    } catch {
      if (generation === generationRef.current) {
        setError('Не удалось сгенерировать пароль')
      }
    } finally {
      if (generation === generationRef.current) setGenerating(false)
    }
  }

  const copySecret = async () => {
    if (!vaultKey || (!isSaved && !savedRules) || !secret) return

    if (!navigator.clipboard?.writeText) {
      throw new Error('Clipboard API unavailable')
    }

    const generation = generationRef.current
    const copy = { id: ++copyIdRef.current, value: secret, write: navigator.clipboard.writeText(secret) }
    latestCopyRef.current = copy
    try {
      await copy.write
    } catch (error) {
      if (latestCopyRef.current !== copy || generation !== generationRef.current) return
      latestCopyRef.current = ownedCopyRef.current
      throw error
    }
    if (latestCopyRef.current !== copy || generation !== generationRef.current) {
      await clearClipboardCopy(copy)
      return
    }
    ownedCopyRef.current = copy
    setCopied(true)
  }

  const toggleSecretVisible = () => setSecretVisible((v) => !v)

  const openSavedSecret = () => {
    if (!vaultKey || !isSaved) return
    setSecretVisible(false)
    setSecret(savedPassword ?? '')
  }

  const closeSecret = () => {
    generationRef.current++
    clearOwnedClipboard()
    setCopied(false)
    setSecret('')
    setSecretVisible(false)
  }

  return {
    secret,
    secretVisible,
    copied,
    error,
    generating,
    canGenerate,

    generate,
    copySecret,
    toggleSecretVisible,
    openSavedSecret,
    closeSecret,
  }
}
