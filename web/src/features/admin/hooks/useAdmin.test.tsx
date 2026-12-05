// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adminAPI } from '../../../core/api'
import type { CreateInvitationResponse } from '../../../core/api/admin'
import { useAdmin } from './useAdmin'

vi.mock('../../../core/api', () => ({
  adminAPI: {
    createInvitation: vi.fn(),
    getInvitations: vi.fn().mockResolvedValue({ invitations: [] }),
    revokeInvitation: vi.fn(),
    getUsers: vi.fn().mockResolvedValue({ users: [] }),
    getSessions: vi.fn().mockResolvedValue({ sessions: [] }),
  },
}))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

function Harness() {
  const admin = useAdmin('csrf')
  return (
    <>
      <output data-testid="loading">{admin.loading ? 'loading' : 'idle'}</output>
      <button type="button" disabled={admin.loading} onClick={() => void admin.createInvitation()}>
        Create invitation
      </button>
    </>
  )
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  vi.clearAllMocks()
})

describe('useAdmin invitation creation', () => {
  it('prevents duplicate invitations while creation is pending', async () => {
    let finishCreate!: (value: CreateInvitationResponse) => void
    vi.mocked(adminAPI.createInvitation).mockImplementation(
      () => new Promise((resolve) => { finishCreate = resolve })
    )
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Harness />))

    const button = container.querySelector<HTMLButtonElement>('button')!
    act(() => button.click())
    act(() => button.click())

    expect(adminAPI.createInvitation).toHaveBeenCalledOnce()
    expect(button.disabled).toBe(true)
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('loading')

    await act(async () => finishCreate({ token: 'invite', id: 'public-id', expires_at: '2099-01-01T00:00:00Z' }))
  })

  it('prevents duplicate invitation revocations while the first request is pending', async () => {
    let finishRevoke!: () => void
    vi.mocked(adminAPI.revokeInvitation).mockImplementation(
      () => new Promise<void>((resolve) => { finishRevoke = resolve })
    )
    let revoke!: (id: string) => Promise<void>
    let mutating = false
    function RevokeHarness() {
      const admin = useAdmin('csrf')
      revoke = admin.revokeInvitation
      mutating = admin.mutating
      return null
    }

    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<RevokeHarness />))

    let first!: Promise<void>
    act(() => { first = revoke('invite-1') })
    await act(async () => { await revoke('invite-1') })
    expect(adminAPI.revokeInvitation).toHaveBeenCalledOnce()
    expect(mutating).toBe(true)

    await act(async () => { finishRevoke(); await first })
    expect(mutating).toBe(false)
  })

  it('stays in loading state until all concurrent tab reads finish', async () => {
    let finishUsers!: (value: { users: [] }) => void
    let finishSessions!: (value: { sessions: [] }) => void
    vi.mocked(adminAPI.getUsers).mockImplementation(() => new Promise((resolve) => { finishUsers = resolve }))
    vi.mocked(adminAPI.getSessions).mockImplementation(() => new Promise((resolve) => { finishSessions = resolve }))
    let admin: ReturnType<typeof useAdmin>

    function ReadHarness() {
      admin = useAdmin('csrf')
      return <output data-testid="loading">{admin.loading ? 'loading' : 'idle'}</output>
    }
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<ReadHarness />))

    let users!: Promise<void>
    let sessions!: Promise<void>
    act(() => {
      users = admin!.switchTab('users')
      sessions = admin!.switchTab('sessions')
    })

    await act(async () => finishUsers({ users: [] }))
    await act(async () => users)
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('loading')

    await act(async () => finishSessions({ sessions: [] }))
    await act(async () => sessions)
    expect(container.querySelector('[data-testid="loading"]')?.textContent).toBe('idle')
  })
})
