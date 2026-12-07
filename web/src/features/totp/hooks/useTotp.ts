import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { totpAPI, type TotpConfirmation, type TotpSetupResponse } from '../../../core/api'
import { humanizeError } from '../../../utils/errors'

export function useTotp(csrfToken: string, onSuccess?: (response: TotpConfirmation) => void, isSessionCurrent?: () => boolean) {
  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null)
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
      if (!response.enrollment_id) throw new Error('Сервер не вернул идентификатор настройки 2FA.')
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
      const response = await totpAPI.confirm(totpSetup.enrollment_id, totpCode, csrfToken)
      if (mutationInFlight.current !== request || isSessionCurrent?.() === false) return
      if (response?.enabled !== true || response.mfa_verified !== true || !response.csrf_token) {
        throw new Error('Сервер не подтвердил новую сессию 2FA. Войдите снова.')
      }
      setTotpSetup({ ...totpSetup, qr_data: '', uri: '', secret: '' })
      setConfirmed(true)
      setTotpCode('')
      onSuccess?.(response)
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
