import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { totpAPI } from '../../../core/api'
import { humanizeError } from '../../../utils/errors'

export function useTotp(csrfToken: string, onSuccess?: () => void, isSessionCurrent?: () => boolean) {
  const [totpSetup, setTotpSetup] = useState<{
    qr_data: string
    uri: string
    secret: string
    backup_codes: string[]
  } | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const mutationInFlight = useRef<object | null>(null)

  useLayoutEffect(() => () => { mutationInFlight.current = null }, [])

  const startSetup = async (): Promise<string | null | undefined> => {
    if (totpSetup || mutationInFlight.current || isSessionCurrent?.() === false) return
    const request = {}
    mutationInFlight.current = request
    setError('')
    try {
      setLoading(true)
      const response = await totpAPI.setup(csrfToken)
      if (mutationInFlight.current !== request || isSessionCurrent?.() === false) return
      setTotpSetup(response)
      setError('')
      return null
    } catch (e) {
      if (mutationInFlight.current !== request || isSessionCurrent?.() === false) return
      const message = humanizeError(e)
      setError(message)
      return message
    } finally {
      if (mutationInFlight.current === request) {
        mutationInFlight.current = null
        setLoading(false)
      }
    }
  }

  const confirmSetup = async () => {
    if (!totpSetup || isSessionCurrent?.() === false) return
    if (confirmed || mutationInFlight.current) return false
    const request = {}
    mutationInFlight.current = request
    setError('')
    try {
      setLoading(true)
      await totpAPI.confirm(totpCode, csrfToken)
      if (mutationInFlight.current !== request || isSessionCurrent?.() === false) return
      setTotpSetup({ qr_data: '', uri: '', secret: '', backup_codes: totpSetup.backup_codes })
      setConfirmed(true)
      setTotpCode('')
      if (onSuccess) {
        onSuccess()
      }
      return true
    } catch (e) {
      if (mutationInFlight.current !== request || isSessionCurrent?.() === false) return
      setError(humanizeError(e))
      return false
    } finally {
      if (mutationInFlight.current === request) {
        mutationInFlight.current = null
        setLoading(false)
      }
    }
  }

  const closeSetup = useCallback(() => {
    mutationInFlight.current = null
    setLoading(false)
    setTotpSetup(null)
    setConfirmed(false)
    setTotpCode('')
    setError('')
  }, [])

  return {
    totpSetup,
    totpCode,
    confirmed,
    setTotpCode,
    error,
    setError,
    loading,
    startSetup,
    confirmSetup,
    closeSetup,
  }
}
