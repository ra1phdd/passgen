import { api } from './client'

export interface TotpSetupResponse {
  qr_data: string
  uri: string
  secret: string
  backup_codes: string[]
}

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

  async confirm(code: string, csrfToken: string): Promise<void> {
    await api('/api/auth/totp/confirm', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify({ code }),
    })
  },
}
