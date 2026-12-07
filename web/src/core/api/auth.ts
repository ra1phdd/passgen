import { api } from './client'

export interface User {
  id: string
  username: string
  role: string
  status: string
  totp_enabled: boolean
}

export interface RegisterStartResponse {
  message: string
  transaction: string
}

export interface SessionDeadline {
  id: string
  server_time_ms: number
  expires_at_ms: number
  idle_expires_at_ms: number
  idle_timeout_ms: number
}

export interface RegisterFinishResponse {
  session: SessionDeadline
  user: User
  mfa_verified: boolean
  csrf_token: string
}

export interface LoginStartResponse {
  message: string
  transaction: string
}

export type LoginFinishResponse = TotpVerifyResponse | {
  requires_totp: true
  challenge: string
  csrf_token: string
}

export interface TotpVerifyResponse {
  session: SessionDeadline
  requires_totp?: false
  user: User
  mfa_verified: boolean
  csrf_token: string
  envelope: string
}

export interface SetupStatusResponse {
  setup_required: boolean
}

export const authAPI = {
  async me(options?: { notifyUnauthorized?: boolean }): Promise<{ user: User; mfa_verified: boolean }> {
    return api('/api/me', {}, options)
  },

  async sessionStatus(signal: AbortSignal): Promise<SessionDeadline> {
    return api('/api/auth/session', { cache: 'no-store', signal }, { notifyUnauthorized: false })
  },

  async setupStatus(): Promise<SetupStatusResponse> {
    return api('/api/setup/status')
  },

  async registerStart(params: {
    token: string
    username: string
    message: string
    setup: boolean
  }): Promise<RegisterStartResponse> {
    return api('/api/auth/register/start', {
      method: 'POST',
      body: JSON.stringify(params),
    })
  },

  async registerFinish(params: {
    token: string
    transaction: string
    record: string
    envelope: string
    setup: boolean
  }): Promise<RegisterFinishResponse> {
    return api('/api/auth/register/finish', {
      method: 'POST',
      body: JSON.stringify(params),
    })
  },

  async loginStart(params: {
    username: string
    message: string
  }): Promise<LoginStartResponse> {
    return api('/api/auth/login/start', {
      method: 'POST',
      body: JSON.stringify(params),
    }, { notifyUnauthorized: false })
  },

  async loginFinish(params: {
    transaction: string
    message: string
  }): Promise<LoginFinishResponse> {
    return api('/api/auth/login/finish', {
      method: 'POST',
      body: JSON.stringify(params),
    }, { notifyUnauthorized: false })
  },

  async totpVerify(params: {
    challenge: string
    code: string
  }, csrfToken: string): Promise<TotpVerifyResponse> {
    return api('/api/auth/totp/verify', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
      body: JSON.stringify(params),
    }, { notifyUnauthorized: false })
  },

  async logout(csrfToken: string): Promise<void> {
    await api('/api/auth/logout', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },
}
