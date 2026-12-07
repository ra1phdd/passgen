import { api } from './client'
import type { SessionDeadline } from './auth'

export interface TotpSetupResponse {
  enrollment_id: string
  qr_data: string
  uri: string
  secret: string
  backup_codes: string[]
}

export interface TotpConfirmResponse {
  session: SessionDeadline
  enabled: true
  mfa_verified: true
  csrf_token: string
}

export type TotpConfirmation = TotpConfirmResponse & { requestStartedAt?: { wall: number; monotonic: number } }

export const totpAPI = {
  async setup(csrfToken?: string): Promise<TotpSetupResponse> {
    if (csrfToken && csrfToken.trim()) {
      return api('/api/auth/totp/setup', {
        method: 'POST',
        headers: { 'X-Csrf-Token': csrfToken },
      })
    }
    return api('/api/auth/totp/setup', { method: 'POST' })
  },

  async confirm(enrollmentID: string, code: string, csrfToken: string): Promise<TotpConfirmation> {
    const requestStartedAt = { wall: Date.now(), monotonic: performance.now() }
    const response: TotpConfirmResponse = await api('/api/auth/totp/confirm', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify({ enrollment_id: enrollmentID, code }),
    })
    return { ...response, requestStartedAt }
  },
}
