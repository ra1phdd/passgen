// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adminAPI } from '../../../core/api'
import type { User } from '../../../core/api/auth'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { AdminModal } from './AdminModal'

vi.mock('../../../core/api', () => ({ adminAPI: {
  getUsers: vi.fn(), getInvitations: vi.fn(), getSessions: vi.fn(),
  createInvitation: vi.fn(), revokeInvitation: vi.fn(), revokeSession: vi.fn(), deleteUser: vi.fn(),
} }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const admin: User = { id: 'admin-id', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }
const member: User = { id: 'member-id', username: 'member', role: 'user', status: 'active', totp_enabled: false }
let container: HTMLDivElement
let root: Root
const close = vi.fn()
const render = () => root.render(<ToastProvider><AdminModal currentUser={admin} csrfToken="csrf" onClose={close} /></ToastProvider>)
const button = (text: string) => [...container.querySelectorAll('button')].find((item) =>
  item.textContent?.trim() === text || item.getAttribute('aria-label') === text)
async function click(text: string) {
  const target = button(text)
  expect(target, `Кнопка «${text}»`).toBeDefined()
  await act(async () => target!.click())
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(null, '')
  vi.mocked(adminAPI.getUsers).mockResolvedValue({ users: [admin, member] })
  vi.mocked(adminAPI.getInvitations).mockResolvedValue({ invitations: [] })
  vi.mocked(adminAPI.getSessions).mockResolvedValue({ sessions: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it('ADM-06: shows a retry after load failure and only announces a successfully loaded empty list', async () => {
  vi.mocked(adminAPI.getInvitations).mockRejectedValueOnce(new Error('503'))
  await act(async () => render())
  await click('Приглашения')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Сервис временно недоступен')
  expect(container.textContent).not.toContain('Приглашений нет.')
  await click('Повторить загрузку')
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('Приглашений нет.')
})

it('ADM-07: contains a late failure in the tab that issued the read', async () => {
  const pending = deferred<{ invitations: [] }>()
  vi.mocked(adminAPI.getInvitations).mockReturnValueOnce(pending.promise)
  await act(async () => render())
  await click('Приглашения')
  await click('Пользователи')
  expect(container.textContent).not.toContain('Загрузка...')
  await act(async () => pending.reject(new Error('503')))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('member')
  await click('Приглашения')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Сервис временно недоступен')
})

it('ADM-08: switches among cached tabs without sending another GET', async () => {
  await act(async () => render())
  for (const tab of ['Приглашения', 'Сессии', 'Пользователи', 'Пользователи', 'Приглашения', 'Сессии']) {
    await click(tab)
  }
  expect(adminAPI.getUsers).toHaveBeenCalledOnce()
  expect(adminAPI.getInvitations).toHaveBeenCalledOnce()
  expect(adminAPI.getSessions).toHaveBeenCalledOnce()
})

it('loads the next admin page explicitly and resets the cursor on refresh', async () => {
  const laterUser: User = { ...member, id: 'later-id', username: 'later-user' }
  vi.mocked(adminAPI.getUsers)
    .mockResolvedValueOnce({ users: [admin, member], next_cursor: 'user-page-2' })
    .mockRejectedValueOnce(new Error('503'))
    .mockResolvedValueOnce({ users: [member, laterUser] })
    .mockResolvedValueOnce({ users: [admin] })
  await act(async () => root.render(<React.StrictMode><ToastProvider><AdminModal currentUser={admin} csrfToken="csrf" onClose={close} /></ToastProvider></React.StrictMode>))
  expect(adminAPI.getUsers).toHaveBeenCalledExactlyOnceWith()
  expect(container.textContent).not.toContain('later-user')
  await click('Загрузить ещё')
  expect(adminAPI.getUsers).toHaveBeenLastCalledWith('user-page-2')
  expect(container.textContent).toContain('member')
  await click('Повторить загрузку')
  expect(adminAPI.getUsers).toHaveBeenLastCalledWith('user-page-2')
  expect(container.textContent?.match(/member/g)).toHaveLength(1)
  expect(container.textContent).toContain('later-user')
  expect(button('Загрузить ещё')).toBeUndefined()
  await click('Обновить список')
  expect(adminAPI.getUsers).toHaveBeenLastCalledWith()
  expect(container.textContent).not.toContain('later-user')
})

it('ADM-02: removes a confirmed deletion even when list refresh fails', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.mocked(adminAPI.getUsers).mockResolvedValueOnce({ users: [admin, member] }).mockRejectedValueOnce(new Error('503'))
  vi.mocked(adminAPI.deleteUser).mockResolvedValueOnce(undefined)
  await act(async () => render())
  await click('Удалить')
  expect(adminAPI.deleteUser).toHaveBeenCalledExactlyOnceWith(member.id, 'csrf')
  expect(container.textContent).toContain('Пользователь удалён')
  expect(container.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('Пользователь удалён')
  expect(container.textContent).not.toContain('member')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Не удалось загрузить список')
  expect(button('Повторить загрузку')).toBeDefined()
})

it('keeps deleted user records out of first tab reads that finish after deletion', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const deletion = deferred<void>()
  const invitations = deferred<Awaited<ReturnType<typeof adminAPI.getInvitations>>>()
  const sessions = deferred<Awaited<ReturnType<typeof adminAPI.getSessions>>>()
  vi.mocked(adminAPI.deleteUser).mockReturnValueOnce(deletion.promise)
  vi.mocked(adminAPI.getUsers).mockResolvedValueOnce({ users: [admin, member] }).mockResolvedValueOnce({ users: [admin] })
  vi.mocked(adminAPI.getInvitations).mockReturnValueOnce(invitations.promise)
  vi.mocked(adminAPI.getSessions).mockReturnValueOnce(sessions.promise)
  await act(async () => render())
  await click('Приглашения')
  await click('Пользователи')
  await click('Удалить')
  await click('Сессии')
  expect(adminAPI.getInvitations).toHaveBeenCalledOnce()
  expect(adminAPI.getSessions).toHaveBeenCalledOnce()
  await act(async () => deletion.resolve())
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Пользователь удалён')

  await act(async () => {
    sessions.resolve({ sessions: [
      { ...adminSession, id: 'deleted-session', user_id: member.id, username: member.username, current: false },
      adminSession,
    ] })
    invitations.resolve({ invitations: [
      { ...unusedInvitation, id: 'deleted-invitation', created_by: member.id },
      unusedInvitation,
    ] })
  })
  expect.soft(container.textContent).not.toContain('deleted-session')
  expect(container.textContent).toContain(adminSession.id)
  await click('Приглашения')
  expect.soft(container.textContent).not.toContain('deleted-invitation')
  expect(container.textContent).toContain(unusedInvitation.id)
  await click('Сессии')
  expect(adminAPI.getInvitations).toHaveBeenCalledOnce()
  expect(adminAPI.getSessions).toHaveBeenCalledOnce()
})

it('keeps a confirmed deletion applied while a manual refresh of a cached tab completes', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.mocked(adminAPI.deleteUser).mockResolvedValueOnce(undefined)
  vi.mocked(adminAPI.getUsers).mockResolvedValueOnce({ users: [admin, member] }).mockResolvedValueOnce({ users: [admin] })
  const deletedInvitation = { ...unusedInvitation, id: 'deleted-invitation', created_by: member.id }
  const refresh = deferred<Awaited<ReturnType<typeof adminAPI.getInvitations>>>()
  vi.mocked(adminAPI.getInvitations)
    .mockResolvedValueOnce({ invitations: [deletedInvitation] })
    .mockReturnValueOnce(refresh.promise)
  await act(async () => render())
  await click('Приглашения')
  expect(container.textContent).toContain(deletedInvitation.id)
  await click('Обновить список')
  await click('Пользователи')
  await click('Удалить')
  expect(container.textContent).toContain('Пользователь удалён')
  await click('Приглашения')
  expect(container.textContent).not.toContain(deletedInvitation.id)
  await act(async () => refresh.resolve({ invitations: [deletedInvitation, unusedInvitation] }))
  expect(container.textContent).not.toContain(deletedInvitation.id)
  expect(container.textContent).toContain(unusedInvitation.id)
  expect(adminAPI.getInvitations).toHaveBeenCalledTimes(2)
  expect(adminAPI.getSessions).not.toHaveBeenCalled()
})

it('ADM-11: names the account and explains permanent vault deletion before the user decides', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await act(async () => render())
  await click('Удалить')
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/member.*хранилищ.*необратимо/is))
  expect(adminAPI.deleteUser).not.toHaveBeenCalled()
})

it('ADM-04: keeps the dialog open until the one-time invitation response arrives', async () => {
  const pending = deferred<Awaited<ReturnType<typeof adminAPI.createInvitation>>>()
  vi.mocked(adminAPI.createInvitation).mockReturnValueOnce(pending.promise)
  await act(async () => render())
  await click('Создать приглашение')
  await click('Закрыть администрирование')
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(close).not.toHaveBeenCalled()
  await act(async () => pending.resolve({ token: 'test-invite', id: 'public-1', expires_at: '2099-01-01T00:00:00Z' } as Awaited<ReturnType<typeof adminAPI.createInvitation>>))
  expect(button('Скопировать приглашение')).toBeDefined()
  await click('Закрыть администрирование')
  expect(close).toHaveBeenCalledOnce()
})

it('ADM-12: starts creation on the empty invitations tab and shows the one-time code there', async () => {
  vi.mocked(adminAPI.createInvitation).mockResolvedValueOnce({ token: 'test-invite', id: 'public-1', expires_at: '2099-01-01T00:00:00Z' } as Awaited<ReturnType<typeof adminAPI.createInvitation>>)
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [] }).mockResolvedValueOnce({ invitations: [unusedInvitation] })
  await act(async () => render())
  await click('Приглашения')
  expect(container.textContent).toContain('Приглашений нет.')
  await click('Создать приглашение')
  expect(button('Скопировать приглашение')).toBeDefined()
  expect(container.querySelector('.invite-output code')?.textContent).toBe('test-invite')
})

const unusedInvitation = { id: 'public-1', created_by: admin.id, created_at: '2026-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', used: false }
const adminSession = { id: 'admin-session', user_id: admin.id, username: admin.username, current: true, created_at: '2026-01-01T10:00:00Z', last_seen_at: '2026-01-01T12:00:00Z', expires_at: '2099-01-01T00:00:00Z' }

it('hides an issued invitation after a newer successful refresh no longer lists it', async () => {
  vi.mocked(adminAPI.createInvitation).mockResolvedValueOnce({ token: 'test-invite', id: unusedInvitation.id, expires_at: unusedInvitation.expires_at })
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [unusedInvitation] }).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ invitations: [] })
  await act(async () => render())
  await click('Создать приглашение')
  await click('Приглашения')
  await click('Обновить список')
  await click('Пользователи')
  expect(button('Скопировать приглашение')).toBeDefined()
  await click('Приглашения')
  await click('Повторить загрузку')
  await click('Пользователи')
  expect(button('Скопировать приглашение')).toBeUndefined()
})

it('stops displaying an issued invitation at expiry without a server round trip', async () => {
  vi.useFakeTimers()
  try {
    const expires_at = new Date(Date.now() + 1000).toISOString()
    vi.mocked(adminAPI.createInvitation).mockResolvedValueOnce({ token: 'test-invite', id: 'fixture', expires_at })
    await act(async () => render())
    await click('Создать приглашение')
    expect(button('Скопировать приглашение')).toBeDefined()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(button('Скопировать приглашение')).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('ADM-03: removes only the revoked one-time code after successful revocation', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.mocked(adminAPI.createInvitation).mockResolvedValueOnce({ token: 'test-invite', id: unusedInvitation.id, expires_at: unusedInvitation.expires_at } as Awaited<ReturnType<typeof adminAPI.createInvitation>>)
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [unusedInvitation] })
  vi.mocked(adminAPI.getInvitations).mockRejectedValueOnce(new Error('503'))
  await act(async () => render())
  await click('Создать приглашение')
  await click('Приглашения')
  await click('Отозвать')
  await click('Пользователи')
  expect(container.querySelector('.invite-output')).toBeNull()
  expect(button('Скопировать приглашение')).toBeUndefined()
})

it('ADM-05: identifies consumed invitations without offering revocation', async () => {
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [{ ...unusedInvitation, used: true }] as typeof unusedInvitation[] })
  await act(async () => render())
  await click('Приглашения')
  expect(container.textContent).toContain('Использовано')
  expect(button('Отозвать')).toBeUndefined()
})

it('ADM-05: first opening Invitations after issuing a code from Users sees external consumption', async () => {
  vi.mocked(adminAPI.createInvitation).mockResolvedValueOnce({ token: 'test-invite', id: unusedInvitation.id, expires_at: unusedInvitation.expires_at })
  vi.mocked(adminAPI.getInvitations).mockResolvedValue({ invitations: [unusedInvitation] })
  await act(async () => render())
  await click('Создать приглашение')
  vi.mocked(adminAPI.getInvitations).mockResolvedValue({ invitations: [{ ...unusedInvitation, used: true }] })
  await click('Приглашения')
  expect(container.textContent).toContain('Использовано')
  expect(button('Отозвать')).toBeUndefined()
  expect(button('Скопировать приглашение')).toBeUndefined()
})

it('ADM-08: explicit refresh keeps cached data when the server responds 429', async () => {
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [unusedInvitation] }).mockRejectedValueOnce(new Error('rate limit exceeded'))
  await act(async () => render())
  await click('Приглашения')
  await click('Обновить список')
  expect(container.textContent).toContain(unusedInvitation.id)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Слишком много попыток')
  expect(button('Повторить загрузку')).toBeDefined()
})

it('ADM-10: names the selected invitation and does not send DELETE when cancelled', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  vi.mocked(adminAPI.getInvitations).mockResolvedValueOnce({ invitations: [unusedInvitation] })
  await act(async () => render())
  await click('Приглашения')
  await click('Отозвать')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining(unusedInvitation.id))
  expect(adminAPI.revokeInvitation).not.toHaveBeenCalled()
  expect(container.textContent).toContain(unusedInvitation.id)
})

it('ADM-09: distinguishes same-owner sessions and names the exact target in confirmation', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const sameOwner = { user_id: admin.id, username: admin.username, created_at: '2026-01-01T10:00:00Z', last_seen_at: '2026-01-01T12:00:00Z', expires_at: '2099-01-01T00:00:00Z' }
  vi.mocked(adminAPI.getSessions).mockResolvedValueOnce({ sessions: [
    { ...sameOwner, id: 'public-session-1', current: true },
    { ...sameOwner, id: 'public-session-2', current: false },
  ] })
  await act(async () => render())
  await click('Сессии')
  const rows = [...container.querySelectorAll('.admin-row')]
  expect(rows[0]?.textContent).toContain('Текущая сессия')
  expect(rows[1]?.textContent).not.toContain('Текущая сессия')
  expect(rows[1]?.querySelector('strong')?.textContent).toBe(admin.username)
  await act(async () => rows[1]?.querySelector('button')?.click())
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/admin.*public-session-2/s))
  expect(adminAPI.revokeSession).not.toHaveBeenCalled()
})

it('NAV-10: restores the selected tab from the current admin history entry', async () => {
  const route = { type: 'admin' }
  window.history.replaceState({ passgenRoute: route, unrelated: 'preserved' }, '')
  await act(async () => render())
  await click('Сессии')
  act(() => root.unmount())
  root = createRoot(container)
  await act(async () => render())
  expect(button('Сессии')?.getAttribute('aria-pressed')).toBe('true')
  expect(window.history.state.unrelated).toBe('preserved')
  expect(window.history.state.passgenRoute.type).toBe('admin')
})
