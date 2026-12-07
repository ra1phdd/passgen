// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../shared/context/ToastContext'
import { AdminModal } from './AdminModal'

const adminState = vi.hoisted(() => ({
  users: [] as { id: string; username: string; role: string; status: string; totp_enabled: boolean }[],
  switchTab: vi.fn(),
  loadUsers: vi.fn(),
  createInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  revokeSession: vi.fn(),
  blockUser: vi.fn(),
  deleteUser: vi.fn(),
  copyInviteToken: vi.fn(),
  setInviteToken: vi.fn(),
  inviteToken: '',
  loading: false,
  activeTab: 'users',
  error: 'Не удалось загрузить пользователей',
}))

vi.mock('../hooks/useAdmin', () => ({
  useAdmin: () => ({
    users: adminState.users,
    invitations: [],
    sessions: [],
    inviteToken: adminState.inviteToken,
    error: adminState.error,
    setInviteToken: adminState.setInviteToken,
    activeTab: adminState.activeTab,
    copied: false,
    loading: adminState.loading,
    list: { loading: adminState.loading, error: '', loaded: !adminState.loading, load: adminState.loadUsers },
    createInvitation: adminState.createInvitation,
    revokeInvitation: adminState.revokeInvitation,
    revokeSession: adminState.revokeSession,
    blockUser: adminState.blockUser,
    deleteUser: adminState.deleteUser,
    switchTab: adminState.switchTab,
    loadUsers: adminState.loadUsers,
    copyInviteToken: adminState.copyInviteToken,
  }),
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLDivElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  adminState.copyInviteToken.mockReset()
  adminState.inviteToken = ''
  adminState.loading = false
  adminState.activeTab = 'users'
  adminState.users = []
})

describe('AdminModal accessibility', () => {
  it('explains why the signed-in administrator cannot block their own account', () => {
    const user = { id: 'user-1', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }
    adminState.users = [user]
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<ToastProvider><AdminModal currentUser={user} csrfToken="csrf" onClose={vi.fn()} /></ToastProvider>))

    const row = container.querySelector('.admin-row')
    expect(row?.textContent).not.toContain('Заблокировать')
    expect(row?.textContent).toContain('Свою учётную запись нельзя заблокировать или удалить')
    expect(row?.children).toHaveLength(1)
  })

  it.each(['users', 'invitations', 'sessions'])('places the refresh icon before close on %s', (tab) => {
    adminState.activeTab = tab
    const user = { id: 'user-1', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<AdminModal currentUser={user} csrfToken="csrf" onClose={vi.fn()} />))

    const refresh = container.querySelector<HTMLButtonElement>('.modal-heading [aria-label="Обновить список"]')
    expect(refresh?.textContent).toBe('')
    expect(refresh?.nextElementSibling?.getAttribute('aria-label')).toBe('Закрыть администрирование')
    adminState.loadUsers.mockClear()
    act(() => refresh?.click())
    expect(adminState.loadUsers).toHaveBeenCalledWith(true)
  })

  it('exposes a named modal dialog to assistive technology', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <AdminModal
          currentUser={{ id: 'user-1', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }}
          csrfToken="test-token"
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    const headingId = dialog?.getAttribute('aria-labelledby')
    expect(headingId).toBeTruthy()
    expect(dialog?.querySelector(`#${headingId}`)?.textContent).toBe('Администрирование')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Не удалось загрузить пользователей'
    )
    expect(container.querySelector('.admin-tabs')?.getAttribute('role')).toBe('group')
    expect(container.querySelector('.admin-tabs button')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Закрыть администрирование')

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    const lastButton = buttons[buttons.length - 1]
    lastButton.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => lastButton.dispatchEvent(tab))

    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(buttons[0])
  })

  it('announces when an invitation token cannot be copied', async () => {
    adminState.inviteToken = 'invite-token'
    adminState.copyInviteToken.mockRejectedValue(new Error('clipboard unavailable'))
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <AdminModal
          currentUser={{ id: 'user-1', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }}
          csrfToken="test-token"
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    await act(async () => container.querySelector<HTMLButtonElement>('[title="Скопировать приглашение"]')?.click())

    expect(container.textContent).toContain('Не удалось скопировать приглашение')
  })

  it('shows loading instead of an empty list while admin data is being fetched', () => {
    adminState.loading = true
    adminState.error = ''
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <ToastProvider>
        <AdminModal
          currentUser={{ id: 'user-1', username: 'admin', role: 'admin', status: 'active', totp_enabled: true }}
          csrfToken="test-token"
          onClose={vi.fn()}
        />
      </ToastProvider>
    ))

    expect(container.querySelector('[role="status"]')?.textContent).toBe('Загрузка...')
    expect(container.textContent).not.toContain('Пользователей нет.')
  })
})
