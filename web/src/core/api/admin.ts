import { api } from './client'
import type { User } from './auth'

export interface Invitation {
  id: string
  created_by: string
  created_at: string
  expires_at: string
  used: boolean
}

export interface Session {
  id: string
  user_id: string
  username: string
  current: boolean
  created_at: string
  last_seen_at: string
  expires_at: string
}

export interface UsersResponse {
  users: User[]
}

export interface InvitationsResponse {
  invitations: Invitation[]
}

export interface SessionsResponse {
  sessions: Session[]
}

export interface CreateInvitationResponse {
  id: string
  expires_at: string
  token: string
}

export const adminAPI = {
  async getUsers(): Promise<UsersResponse> {
    return api('/api/admin/users')
  },

  async getInvitations(): Promise<InvitationsResponse> {
    return api('/api/admin/invitations')
  },

  async getSessions(): Promise<SessionsResponse> {
    return api('/api/admin/sessions')
  },

  async createInvitation(csrfToken: string): Promise<CreateInvitationResponse> {
    return api('/api/admin/invitations', {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },

  async revokeInvitation(id: string, csrfToken: string): Promise<void> {
    await api(`/api/admin/invitations/${id}`, {
      method: 'DELETE',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },

  async revokeSession(id: string, csrfToken: string): Promise<void> {
    await api(`/api/admin/sessions/${id}`, {
      method: 'DELETE',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },

  async blockUser(userId: string, block: boolean, csrfToken: string): Promise<void> {
    await api(`/api/admin/users/${userId}/block?value=${block}`, {
      method: 'POST',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },

  async deleteUser(userId: string, csrfToken: string): Promise<void> {
    await api(`/api/admin/users/${userId}`, {
      method: 'DELETE',
      headers: { 'X-Csrf-Token': csrfToken },
    })
  },
}
