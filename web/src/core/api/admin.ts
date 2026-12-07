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
  next_cursor?: string
}

export interface InvitationsResponse {
  invitations: Invitation[]
  next_cursor?: string
}

export interface SessionsResponse {
  sessions: Session[]
  next_cursor?: string
}

export interface CreateInvitationResponse {
  id: string
  expires_at: string
  token: string
}

function adminListPath(resource: 'users' | 'invitations' | 'sessions', cursor?: string) {
  const path = `/api/admin/${resource}`
  return cursor ? `${path}?${new URLSearchParams({ cursor })}` : path
}

export const adminAPI = {
  async getUsers(cursor?: string): Promise<UsersResponse> {
    return api(adminListPath('users', cursor))
  },

  async getInvitations(cursor?: string): Promise<InvitationsResponse> {
    return api(adminListPath('invitations', cursor))
  },

  async getSessions(cursor?: string): Promise<SessionsResponse> {
    return api(adminListPath('sessions', cursor))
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
