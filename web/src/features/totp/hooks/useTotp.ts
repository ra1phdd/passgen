import { useState } from 'react'
import { totpAPI } from '../../../core/api'
import { humanizeError } from '../../../utils/errors'

export function useTotp(csrfToken: string, onSuccess?: () => void) {
  const [totpSetup, setTotpSetup] = useState<{
    qr_data: string
    uri: string
    secret: string
    backup_codes: string[]
  } | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const startSetup = async () => {
    try {
      setLoading(true)
      const response = await totpAPI.setup(csrfToken)
      setTotpSetup(response)
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }

  const confirmSetup = async () => {
    if (!totpSetup) return

    try {
      setLoading(true)
      await totpAPI.confirm(totpCode, csrfToken)
      setTotpSetup(null)
      setTotpCode('')
      if (onSuccess) {
        onSuccess()
      }
      return true
    } catch (e) {
      setError(humanizeError(e))
      return false
    } finally {
      setLoading(false)
    }
  }

  const closeSetup = () => {
    setTotpSetup(null)
    setTotpCode('')
    setError('')
  }

  return {
    totpSetup,
    totpCode,
    setTotpCode,
    error,
    setError,
    loading,
    startSetup,
    confirmSetup,
    closeSetup,
  }
}
