import { useState, useEffect } from 'react'
import { generatePassword, type PasswordRules } from '../../../generator'
import type { VaultItem } from './useVault'

export function usePasswordGeneration(
  vaultKey: Uint8Array | null,
  selected: VaultItem | null,
  rules: PasswordRules,
  onPasswordGenerated?: () => void
) {
  const [secret, setSecret] = useState('')
  const [secretVisible, setSecretVisible] = useState(false)
  const [copied, setCopied] = useState(false)

  // Generate password when selection or rules change
  useEffect(() => {
    if (!vaultKey || !selected) {
      setSecret('')
      return
    }

    setSecretVisible(false)
    generatePassword(vaultKey, selected.domain, selected.account, rules)
      .then(setSecret)
      .catch(() => setSecret(''))
  }, [vaultKey, selected, rules])

  // Clear copied state after delay
  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 2200)
    return () => clearTimeout(timeout)
  }, [copied])

  const generate = async () => {
    if (!vaultKey || !selected) return
    const value = await generatePassword(vaultKey, selected.domain, selected.account, rules)
    setSecret(value)
    if (onPasswordGenerated) {
      onPasswordGenerated()
    }
  }

  const copySecret = async () => {
    await navigator.clipboard?.writeText(secret)
    setCopied(true)
  }

  const toggleSecretVisible = () => setSecretVisible((v) => !v)

  const closeSecret = () => {
    setSecret('')
    setSecretVisible(false)
  }

  return {
    secret,
    secretVisible,
    copied,
    generate,
    copySecret,
    toggleSecretVisible,
    closeSecret,
  }
}
