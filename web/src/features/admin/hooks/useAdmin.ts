import { useState, useCallback, useRef, useEffect } from 'react'
import { adminAPI } from '../../../core/api'
import type { CreateInvitationResponse, Invitation, Session } from '../../../core/api/admin'
import type { User } from '../../../core/api/auth'
import { humanizeError } from '../../../utils/errors'

export type AdminTab = 'users' | 'invitations' | 'sessions'

function listReader<T extends { id: string }, K extends string>(
  read: (cursor?: string) => Promise<Record<K, T[]> & { next_cursor?: string }>, key: K,
) {
  return async (cursor?: string) => {
    const page = await (cursor ? read(cursor) : read())
    return { items: page[key], next: page.next_cursor }
  }
}

// Resolve API methods at read time so the transport remains replaceable in tests.
const readUsers = listReader<User, 'users'>((...args) => adminAPI.getUsers(...args), 'users')
const readInvitations = listReader<Invitation, 'invitations'>((...args) => adminAPI.getInvitations(...args), 'invitations')
const readSessions = listReader<Session, 'sessions'>((...args) => adminAPI.getSessions(...args), 'sessions')

function useAdminList<T extends { id: string }>(read: (cursor?: string) => Promise<{ items: T[]; next?: string }>) {
  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [nextCursor, setNextCursor] = useState<string>()
  const [retryCursor, setRetryCursor] = useState<string>()
  const [snapshot, setSnapshot] = useState(0)
  const requestSequence = useRef(0)
  const requested = useRef(false)
  const inFlight = useRef<{ promise: Promise<void>; removals: Array<(item: T) => boolean> } | null>(null)

  const load = useCallback((refresh = false, cursor?: string): Promise<void> => {
    if (inFlight.current) return inFlight.current.promise
    if (requested.current && !refresh) return Promise.resolve()

    requested.current = true
    setLoading(true)
    setError('')
    const removals: Array<(item: T) => boolean> = []
    const sequence = ++requestSequence.current
    const promise = (async () => {
      try {
        const result = await read(cursor)
        const items = result.items.filter((item) => !removals.some((matches) => matches(item)))
        setItems((previous) => {
          if (!cursor) return items
          const known = new Set(previous.map((item) => item.id))
          return [...previous, ...items.filter((item) => !known.has(item.id))]
        })
        setNextCursor(result.next)
        setRetryCursor(undefined)
        setLoaded(true)
        if (!cursor) setSnapshot(sequence)
      } catch (e) {
        setRetryCursor(cursor)
        setError(humanizeError(e))
      } finally {
        inFlight.current = null
        setLoading(false)
      }
    })()
    inFlight.current = { promise, removals }
    return promise
  }, [read])

  const removeWhere = (matches: (item: T) => boolean) => {
    // A read already in flight may still contain rows removed by a confirmed write.
    inFlight.current?.removals.push(matches)
    setItems((items) => items.filter((item) => !matches(item)))
  }

  const refreshAfterWrite = async () => {
    if (!requested.current) return
    await inFlight.current?.promise
    await load(true)
  }

  const loadMore = () => nextCursor ? load(true, nextCursor) : Promise.resolve()
  const retry = () => load(true, retryCursor)
  return { items, setItems, loading, error, loaded, load, loadMore, retry, nextCursor, removeWhere, refreshAfterWrite, snapshot, requestSequence }
}

export function useAdmin(csrfToken: string, onSuccess?: (message: string) => void, initialTab: AdminTab = 'users') {
  const users = useAdminList(readUsers)
  const invitations = useAdminList(readInvitations)
  const sessions = useAdminList(readSessions)
  const lists = { users, invitations, sessions }
  const [issuedInvitation, setIssuedInvitation] = useState<(CreateInvitationResponse & { issuedAfterRequest: number }) | null>(null)
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab)
  const [creating, setCreating] = useState(false)
  const [mutationError, setMutationError] = useState<{ tab: AdminTab; message: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const mutationInFlight = useRef(false)
  const [mutating, setMutating] = useState(false)

  useEffect(() => {
    if (!issuedInvitation) return
    let timer: ReturnType<typeof setTimeout>
    const expires = Date.parse(issuedInvitation.expires_at)
    const check = () => {
      const remaining = expires - Date.now()
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2_147_483_647))
      else setIssuedInvitation((current) => current === issuedInvitation ? null : current)
    }
    check()
    return () => clearTimeout(timer)
  }, [issuedInvitation])

  useEffect(() => {
    if (issuedInvitation && !invitations.nextCursor && invitations.snapshot > issuedInvitation.issuedAfterRequest &&
        !invitations.items.some((invitation) => invitation.id === issuedInvitation.id && !invitation.used)) {
      setIssuedInvitation((current) => current === issuedInvitation ? null : current)
    }
  }, [issuedInvitation, invitations.items, invitations.nextCursor, invitations.snapshot])

  const mutate = async (tab: AdminTab, operation: () => Promise<void | false>, successMessage: string) => {
    if (mutationInFlight.current) return
    mutationInFlight.current = true
    setMutating(true)
    setMutationError(null)
    try {
      if (await operation() !== false) onSuccess?.(successMessage)
    } catch (e) {
      setMutationError({ tab, message: humanizeError(e) })
    } finally {
      mutationInFlight.current = false
      setMutating(false)
    }
  }

  const createInvitation = () => mutate(activeTab, async () => {
    setCreating(true)
    try {
      const response = await adminAPI.createInvitation(csrfToken)
      setIssuedInvitation({ ...response, issuedAfterRequest: invitations.requestSequence.current })
      setCopied(false)
    } finally {
      setCreating(false)
    }
    await invitations.refreshAfterWrite()
  }, 'Приглашение создано')

  const revokeInvitation = (id: string) => mutate('invitations', async () => {
    await adminAPI.revokeInvitation(id, csrfToken)
    setIssuedInvitation((issued) => issued?.id === id ? null : issued)
    invitations.setItems((items) => items.filter((invitation) => invitation.id !== id))
    await invitations.refreshAfterWrite()
  }, 'Приглашение отозвано')

  const revokeSession = async (session: Session, onCurrentSessionRevoked?: () => void) => {
    const owner = session.username || session.user_id
    const consequence = session.current ? ' Вы выйдете из приложения в этом браузере.' : ''
    if (mutationInFlight.current || !window.confirm(`Отозвать сессию пользователя ${owner} (${session.id})?${consequence}`)) return
    await mutate('sessions', async () => {
      await adminAPI.revokeSession(session.id, csrfToken)
      if (session.current && onCurrentSessionRevoked) {
        onCurrentSessionRevoked()
        return false
      }
      sessions.setItems((items) => items.filter((item) => item.id !== session.id))
      await sessions.refreshAfterWrite()
    }, 'Сессия завершена')
  }

  const blockUser = (user: User) => mutate('users', async () => {
    await adminAPI.blockUser(user.id, user.status === 'active', csrfToken)
    users.setItems((items) => items.map((item) => item.id === user.id
      ? { ...item, status: user.status === 'active' ? 'blocked' : 'active' }
      : item))
    await users.refreshAfterWrite()
  }, user.status === 'active' ? 'Пользователь заблокирован' : 'Пользователь разблокирован')

  const deleteUser = async (user: User) => {
    if (mutationInFlight.current || !window.confirm(
      `Удалить пользователя ${user.username}? Аккаунт и всё содержимое его хранилища будут удалены необратимо.`
    )) return
    await mutate('users', async () => {
      await adminAPI.deleteUser(user.id, csrfToken)
      users.removeWhere((item) => item.id === user.id)
      sessions.removeWhere((item) => item.user_id === user.id)
      invitations.removeWhere((item) => item.created_by === user.id)
      await users.refreshAfterWrite()
    }, 'Пользователь удалён')
  }

  const switchTab = (tab: AdminTab) => {
    setActiveTab(tab)
    return lists[tab].load()
  }

  const inviteToken = issuedInvitation && !invitations.items.some((invitation) => invitation.id === issuedInvitation.id && invitation.used)
    ? issuedInvitation.token : ''

  const copyInviteToken = async () => {
    if (!inviteToken || !issuedInvitation || Date.parse(issuedInvitation.expires_at) <= Date.now()) return
    if (!navigator.clipboard?.writeText) {
      throw new Error('Clipboard API unavailable')
    }
    await navigator.clipboard.writeText(inviteToken)
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }

  return {
    users: users.items,
    invitations: invitations.items,
    sessions: sessions.items,
    inviteToken,
    activeTab,
    list: lists[activeTab],
    loading: creating || users.loading || invitations.loading || sessions.loading,
    creating,
    mutating,
    error: mutationError?.tab === activeTab ? mutationError.message : '',
    copied,
    createInvitation,
    revokeInvitation,
    revokeSession,
    blockUser,
    deleteUser,
    switchTab,
    copyInviteToken,
  }
}
