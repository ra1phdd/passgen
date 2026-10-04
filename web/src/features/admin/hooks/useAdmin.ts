import { useState, useCallback } from 'react'
import { adminAPI } from '../../../core/api'
import type { User } from '../../../core/api/auth'
import { humanizeError } from '../../../utils/errors'

export interface Invitation {
  id: string
  created_by: string
  created_at: string
  expires_at: string
}

export interface Session {
  id: string
  user_id: string
  created_at: string
  last_seen_at: string
  expires_at: string
}

export function useAdmin(csrfToken: string, onSuccess?: (message: string) => void) {
  const [users, setUsers] = useState<User[]>([])
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [inviteToken, setInviteToken] = useState('')
  const [activeTab, setActiveTab] = useState<'users' | 'invitations' | 'sessions'>('users')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  const loadUsers = useCallback(async () => {
    try {
      setLoading(true)
      const response = await adminAPI.getUsers()
      setUsers(response.users)
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  const loadInvitations = useCallback(async () => {
    try {
      setLoading(true)
      const response = await adminAPI.getInvitations()
      setInvitations(response.invitations)
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  const loadSessions = useCallback(async () => {
    try {
      setLoading(true)
      const response = await adminAPI.getSessions()
      setSessions(response.sessions)
    } catch (e) {
      setError(humanizeError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  const createInvitation = async () => {
    try {
      const response = await adminAPI.createInvitation(csrfToken)
      setInviteToken(response.token)
      await loadInvitations()
      onSuccess?.('Приглашение создано')
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const revokeInvitation = async (id: string) => {
    try {
      await adminAPI.revokeInvitation(id, csrfToken)
      await loadInvitations()
      onSuccess?.('Приглашение отозвано')
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const revokeSession = async (id: string) => {
    if (!window.confirm('Отозвать сессию?')) return
    try {
      await adminAPI.revokeSession(id, csrfToken)
      await loadSessions()
      onSuccess?.('Сессия завершена')
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const blockUser = async (user: User) => {
    try {
      await adminAPI.blockUser(user.id, user.status === 'active', csrfToken)
      await loadUsers()
      onSuccess?.(user.status === 'active' ? 'Пользователь заблокирован' : 'Пользователь разблокирован')
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const deleteUser = async (user: User) => {
    if (!window.confirm(`Удалить пользователя ${user.username}?`)) return
    try {
      await adminAPI.deleteUser(user.id, csrfToken)
      await loadUsers()
      onSuccess?.('Пользователь удалён')
    } catch (e) {
      setError(humanizeError(e))
    }
  }

  const switchTab = async (tab: 'users' | 'invitations' | 'sessions') => {
    setActiveTab(tab)
    if (tab === 'users') await loadUsers()
    if (tab === 'invitations') await loadInvitations()
    if (tab === 'sessions') await loadSessions()
  }

  const copyInviteToken = async () => {
    if (!inviteToken) return
    await navigator.clipboard?.writeText(inviteToken)
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }

  return {
    users,
    invitations,
    sessions,
    inviteToken,
    setInviteToken,
    activeTab,
    loading,
    error,
    copied,
    createInvitation,
    revokeInvitation,
    revokeSession,
    blockUser,
    deleteUser,
    switchTab,
    loadUsers,
    copyInviteToken,
  }
}
