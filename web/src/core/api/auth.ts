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

export interface RegisterFinishResponse {
  user: User
  csrf_token: string
}

export interface LoginStartResponse {
  message: string
  transaction: string
}

export interface LoginFinishResponse {
  user: User
  csrf_token: string
  requires_totp?: boolean
  challenge?: string
  envelope?: string
}

export interface TotpVerifyResponse {
  user: User
  csrf_token: string
  envelope?: string
}

export interface SetupStatusResponse {
  setup_required: boolean
}

export const authAPI = {
  async me(options?: { notifyUnauthorized?: boolean }): Promise<{ user: User }> {
    return api('/api/me', {}, options)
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
