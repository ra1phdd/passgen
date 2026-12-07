// @vitest-environment jsdom
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTotp } from './useTotp'

const api = vi.hoisted(() => ({ setup: vi.fn(), confirm: vi.fn() }))
vi.mock('../../../core/api', () => ({ totpAPI: api }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
  api.setup.mockReset()
  api.confirm.mockReset()
})

describe('useTotp setup feedback', () => {
  it('returns the setup error so the calling screen can announce it', async () => {
    api.setup.mockRejectedValue(new Error('network unavailable'))
    let startSetup!: ReturnType<typeof useTotp>['startSetup']
    let loading = false
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    function Harness() {
      const totp = useTotp('csrf')
      startSetup = totp.startSetup
      loading = totp.loading
      return null
    }
    act(() => root.render(<Harness />))

    let error: Awaited<ReturnType<typeof startSetup>> = null
    await act(async () => { error = await startSetup() })

    expect(error).toBeTruthy()
    expect(loading).toBe(false)
  })

  it('starts only one setup request while the first request is pending', async () => {
    let finishSetup!: (value: { enrollment_id: string; qr_data: string; uri: string; secret: string; backup_codes: string[] }) => void
    api.setup.mockImplementation(() => new Promise((resolve) => { finishSetup = resolve }))
    const setup = { enrollment_id: 'enrollment-fixture', qr_data: 'qr', uri: 'uri', secret: 'secret', backup_codes: ['backup'] }
    let startSetup!: ReturnType<typeof useTotp>['startSetup']
    let loading = false

    function Harness() {
      const state = useTotp('csrf')
      startSetup = state.startSetup
      loading = state.loading
      return null
    }
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Harness />))

    let firstRequest!: ReturnType<typeof startSetup>
    act(() => {
      firstRequest = startSetup()
      void startSetup()
    })

    expect(api.setup).toHaveBeenCalledOnce()
    expect(loading).toBe(true)
    await act(async () => finishSetup(setup))
    await expect(firstRequest).resolves.toBeNull()
  })

  it('keeps a new setup loading when a discarded request settles first', async () => {
    let rejectOldSetup!: (error: Error) => void
    let finishNewSetup!: (value: { enrollment_id: string; qr_data: string; uri: string; secret: string; backup_codes: string[] }) => void
    api.setup.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOldSetup = reject }))
    api.setup.mockImplementationOnce(() => new Promise((resolve) => { finishNewSetup = resolve }))
    let state: ReturnType<typeof useTotp>
    function Harness() {
      state = useTotp('csrf')
      return null
    }
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Harness />))
    act(() => { void state.startSetup() })
    act(() => state.closeSetup())
    expect(state!.loading).toBe(false)
    act(() => { void state.startSetup() })

    await act(async () => rejectOldSetup(new Error('failed to fetch')))
    expect(state!.loading).toBe(true)
    expect(state!.error).toBe('')
    expect(state!.totpSetup).toBeNull()

    const setup = { enrollment_id: 'new-enrollment', qr_data: 'new-qr', uri: 'new-uri', secret: 'new-fixture', backup_codes: [] }
    await act(async () => finishNewSetup(setup))
    expect(state!.loading).toBe(false)
    expect(state!.totpSetup).toBe(setup)
  })

  it('confirms TOTP once and retains issued recovery codes until explicit completion', async () => {
    let finishConfirm!: (value: { enabled: true; mfa_verified: true; csrf_token: string }) => void
    const setup = { enrollment_id: 'enrollment-fixture', qr_data: 'qr', uri: 'uri', secret: 'secret', backup_codes: ['test-recovery-code'] }
    api.setup.mockResolvedValue(setup)
    api.confirm.mockImplementation(() => new Promise((resolve) => { finishConfirm = resolve }))
    const onSuccess = vi.fn()
    let state: ReturnType<typeof useTotp>

    function Harness() {
      state = useTotp('csrf', onSuccess)
      return <output>{state.totpSetup ? 'setup-open' : 'setup-closed'}</output>
    }
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Harness />))

    await act(async () => { await state!.startSetup() })
    act(() => state!.setTotpCode('123456'))
    let firstConfirm!: Promise<boolean | undefined>
    act(() => {
      firstConfirm = state!.confirmSetup()
      void state!.confirmSetup()
    })

    expect(api.confirm).toHaveBeenCalledOnce()
    await act(async () => finishConfirm({ enabled: true, mfa_verified: true, csrf_token: 'rotated' }))
    await expect(firstConfirm).resolves.toBe(true)
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(container.textContent).toBe('setup-open')
    expect(state!.confirmed).toBe(true)
    expect(state!.totpSetup?.backup_codes).toEqual(setup.backup_codes)
    expect(state!.totpSetup).toMatchObject({ qr_data: '', uri: '', secret: '' })
    expect(state!.totpCode).toBe('')
    // Neither entry point may rotate the issued codes or send another confirmation.
    await act(async () => { await state!.startSetup(); await state!.confirmSetup() })
    expect(api.setup).toHaveBeenCalledOnce()
    expect(api.confirm).toHaveBeenCalledOnce()
    act(() => state!.closeSetup())
    expect(container.textContent).toBe('setup-closed')
    expect(state!.confirmed).toBe(false)
  })

  it('retains the original setup when the server rejects confirmation', async () => {
    const setup = { enrollment_id: 'enrollment-fixture', qr_data: 'qr', uri: 'uri', secret: 'secret', backup_codes: ['test-recovery-code'] }
    api.setup.mockResolvedValue(setup)
    api.confirm.mockRejectedValue(new Error('confirmation rejected'))
    let state: ReturnType<typeof useTotp>
    const onSuccess = vi.fn()
    function Harness() {
      state = useTotp('csrf', onSuccess)
      return null
    }
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Harness />))
    await act(async () => { await state!.startSetup() })
    act(() => state!.setTotpCode('123456'))
    await act(async () => { await state!.confirmSetup() })

    expect(state!.totpSetup).toBe(setup)
    expect(state!.confirmed).toBe(false)
    expect(state!.error).toBeTruthy()
    expect(state!.loading).toBe(false)
    expect(onSuccess).not.toHaveBeenCalled()
  })
})
