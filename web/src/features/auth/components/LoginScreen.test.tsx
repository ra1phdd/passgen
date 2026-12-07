// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoginScreen } from './LoginScreen'
import { RegisterScreen } from './RegisterScreen'
import { SetupScreen } from './SetupScreen'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLDivElement[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

describe('LoginScreen accessibility', () => {
  it('announces authentication errors to assistive technology', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <LoginScreen
        username="user"
        master=""
        loading={false}
        error="Проверьте имя и пароль"
        onUsernameChange={vi.fn()}
        onMasterChange={vi.fn()}
        onSubmit={vi.fn()}
        onToggleMode={vi.fn()}
      />
    ))

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Проверьте имя и пароль')
  })

  it('keeps stable field names and password-manager autocomplete hints', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <LoginScreen
        username=""
        master=""
        loading={false}
        error=""
        onUsernameChange={vi.fn()}
        onMasterChange={vi.fn()}
        onSubmit={vi.fn()}
        onToggleMode={vi.fn()}
      />
    ))

    const username = container.querySelector<HTMLInputElement>('input[autocomplete="username"]')
    const password = container.querySelector<HTMLInputElement>('input[autocomplete^="current-password"]')
    expect(username?.name).toBe('username')
    expect(password?.name).toBe('password')
  })

  it('communicates the pending state while signing in', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)

    act(() => root.render(
      <LoginScreen
        username="user"
        master="secret"
        loading
        error=""
        onUsernameChange={vi.fn()}
        onMasterChange={vi.fn()}
        onSubmit={vi.fn()}
        onToggleMode={vi.fn()}
      />
    ))

    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector<HTMLButtonElement>('.primary')?.disabled).toBe(true)
    expect(container.querySelector('.primary')?.textContent).toContain('Входим...')
    expect(container.querySelector<HTMLButtonElement>('.text-button')?.disabled).toBe(true)
  })

  it('keeps login unavailable until the cryptographic module is ready', () => {
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(
      <LoginScreen
        username="user"
        master="secret"
        loading={false}
        ready={false}
        error=""
        onUsernameChange={vi.fn()}
        onMasterChange={vi.fn()}
        onSubmit={vi.fn()}
        onToggleMode={vi.fn()}
      />
    ))

    expect(container.querySelector<HTMLInputElement>('input[name="username"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLInputElement>('input[name="password"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    expect(container.textContent).toContain('Подготавливаем...')
  })

  it('gives the setup operator a local recovery path without replacing the database', () => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(
      <SetupScreen
        username=""
        master=""
        invite=""
        loading={false}
        error=""
        onUsernameChange={vi.fn()}
        onMasterChange={vi.fn()}
        onInviteChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    ))

    const hint = container.querySelector('#token-hint')?.textContent
    expect(hint).toContain('оператору')
    expect(hint).toContain('перезапустите Passgen с той же базой данных')
    expect(hint).toContain('PASSGEN_LOG_LEVEL=warn')
    expect(hint).toContain('защищённом журнале')
    expect(hint).toContain('Не пересылайте токен')
  })

  it.each([LoginScreen, RegisterScreen, SetupScreen].map((Screen) => ({ Screen, name: Screen.name })))('marks missing fields on $name', ({ Screen }) => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
    const props = {
      username: '', master: '', invite: '', error: '', loading: false,
      onUsernameChange: vi.fn(), onMasterChange: vi.fn(), onInviteChange: vi.fn(), onToggleMode: vi.fn(), onSubmit,
    }
    act(() => root.render(<Screen {...props} />))
    act(() => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect([...container.querySelectorAll('input[aria-invalid="true"]')]).toEqual([...container.querySelectorAll('input')])
    expect(document.activeElement).toBe(container.querySelector('[name="username"]'))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it.each([{ Screen: RegisterScreen, name: 'registration', source: /администратор/ }, { Screen: SetupScreen, name: 'setup', source: /журнал/ }])('explains token source and username rules on $name', ({ Screen, source }) => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const props = {
      username: 'Яна', master: 'Япримерпароля!', invite: 'sample', error: '', loading: false,
      onUsernameChange: vi.fn(), onMasterChange: vi.fn(), onInviteChange: vi.fn(), onToggleMode: vi.fn(), onSubmit: vi.fn(),
    }
    act(() => root.render(<Screen {...props} />))
    expect(container.textContent).toMatch(source)
    expect(container.textContent).toContain('A–Z')
    act(() => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(container.querySelector('[name="username"]')?.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('[name="password"]')?.getAttribute('aria-invalid')).toBe('true')
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('returns keyboard focus to the password when a login request fails', () => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    const props = { username: 'alice', master: 'example', onUsernameChange: vi.fn(), onMasterChange: vi.fn(), onToggleMode: vi.fn(), onSubmit: vi.fn() }
    act(() => root.render(<LoginScreen {...props} loading error="" />))
    act(() => root.render(<LoginScreen {...props} loading={false} error="Неверный логин или пароль" />))
    expect(document.activeElement).toBe(container.querySelector('[name="password"]'))
  })
})
