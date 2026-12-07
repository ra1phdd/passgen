import React, { useState } from 'react'
import { LoginScreen, RegisterScreen, SetupScreen, TotpChallengeScreen, UnlockVaultScreen } from './features/auth/components'
import { useAuthFlow } from './features/auth/hooks/useAuthFlow'
import { VaultScreen } from './features/vault/components/VaultScreen'
import { TotpSetupModal } from './features/totp/components'
import { AdminModal } from './features/admin/components'
import { useTotp } from './features/totp/hooks'
import type { TotpConfirmation } from './core/api/totp'
import { ToastProvider, useToastContext } from './shared/context/ToastContext'

type VaultRoute = { type: 'vault' } | { type: 'vault-item'; id: string }
type AppRoute = { type: 'auth'; mode: 'login' | 'register' | 'setup' } | { type: 'admin' } | { type: 'challenge'; returnTo?: VaultRoute } | { type: 'totp-setup' } | VaultRoute
const loginRoute = { type: 'auth', mode: 'login' } as const

function writeRoute(route: AppRoute, replace = false) {
  const state = { ...window.history.state, passgenRoute: route }
  if (replace) window.history.replaceState(state, '')
  else window.history.pushState(state, '')
}

function AuthStatus({ message, retry, onLogout }: { message: string; retry?: () => void; onLogout?: () => void }) {
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>PASSGEN</h1>
        <p role={retry ? 'alert' : 'status'}>{message}</p>
        {retry && <button className="primary" type="button" onClick={retry}>Повторить</button>}
        {onLogout && <button className="text-button" type="button" onClick={onLogout}>Сменить аккаунт</button>}
      </div>
    </main>
  )
}

export function App() {
  const auth = useAuthFlow()
  const scope = `${auth.sessionGeneration}:${auth.user?.id ?? ''}:${Boolean(auth.vaultKey)}`
  return (
    <ToastProvider key={scope} isScopeCurrent={auth.isSessionCurrent}>
      <AppContent auth={auth} />
    </ToastProvider>
  )
}

function AppContent({ auth }: { auth: ReturnType<typeof useAuthFlow> }) {
  const [adminOpen, setAdminOpen] = useState(false)
  const toast = useToastContext()
  const totpTrigger = React.useRef<HTMLElement | null>(null)
  const setupOpen = React.useRef(false)
  const setupRequest = React.useRef<object | null>(null)
  const challengePosition = React.useRef<object | null>(null)
  const issuingInvitation = React.useRef(false)
  const issuingPosition = React.useRef<object | null>(null)
  const requiresAdminMFA = auth.user?.role === 'admin' && auth.user.totp_enabled && !auth.mfaVerified
  const canOpenAdmin = auth.user?.role === 'admin' && auth.user.totp_enabled && auth.mfaVerified && Boolean(auth.vaultKey)

  const setAuthMode = (mode: 'login' | 'register') => {
    if (auth.loading) return
    writeRoute({ type: 'auth', mode })
    auth.setMode(mode)
  }

  const openAdmin = () => {
    if (!canOpenAdmin) return
    if (window.history.state?.passgenRoute?.type !== 'admin') writeRoute({ type: 'admin' })
    setAdminOpen(true)
  }

  const closeAdmin = () => {
    setAdminOpen(false)
    if (window.history.state?.passgenRoute?.type === 'admin') window.history.back()
  }

  const handleTotpSuccess = (response: TotpConfirmation) => {
    auth.markTotpEnabled(response)
    totpTrigger.current = document.getElementById('vault-title')
    toast.success('Двухфакторная защита включена', {
      message: 'Ваш аккаунт теперь надёжно защищён',
      duration: 5000,
    })
  }

  const totp = useTotp(auth.csrf, handleTotpSuccess, auth.isSessionCurrent)
  const closeTotpSetup = totp.closeSetup

  React.useLayoutEffect(() => {
    setupOpen.current = false
    totpTrigger.current = null
    closeTotpSetup()
    const route = window.history.state?.passgenRoute
    if (route?.type === 'totp-setup') {
      writeRoute(auth.vaultKey ? { type: 'vault' } : loginRoute, true)
    } else if (auth.sessionGeneration > 0 && !auth.vaultKey && route?.type === 'admin') {
      writeRoute(auth.user ? { type: 'vault' } : loginRoute, true)
    }
    return () => { setupRequest.current = null }
  // Confirm rotates the cookie/CSRF without changing the owner or vault key.
  }, [auth.user?.id, auth.vaultKey, auth.sessionGeneration, closeTotpSetup])

  const setIssuingInvitation = React.useCallback((pending: boolean) => {
    issuingInvitation.current = pending
    issuingPosition.current = pending ? window.history.state : null
  }, [])

  React.useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!issuingInvitation.current && !(setupOpen.current && (totp.loading || totp.confirmed))) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [totp.loading, totp.confirmed])

  const explainDiscardedChallenge = () => {
    writeRoute(loginRoute, true)
    auth.setMode('login')
    auth.setError('Предыдущая проверка 2FA завершена или отменена. Чтобы начать новую, снова введите мастер-пароль.')
  }

  React.useEffect(() => {
    if (auth.startup !== 'ready') return
    const currentRoute = window.history.state?.passgenRoute
    if (auth.challenge) {
      if (currentRoute?.type !== 'challenge') {
        const returnTo = currentRoute?.type === 'vault' || currentRoute?.type === 'vault-item' ? currentRoute : undefined
        writeRoute(returnTo ? { type: 'challenge', returnTo } : { type: 'challenge' })
      }
      challengePosition.current = window.history.state
      return
    }
    challengePosition.current = null
    if (currentRoute?.type === 'challenge') {
      if (auth.vaultKey && currentRoute.returnTo) writeRoute(currentRoute.returnTo, true)
      else if (!auth.vaultKey && !auth.error) explainDiscardedChallenge()
      else writeRoute(loginRoute, true)
    } else if (!currentRoute || auth.mode === 'setup') {
      writeRoute({ type: 'auth', mode: auth.mode }, true)
    }
  }, [auth.challenge, auth.error, auth.mode, auth.startup, auth.vaultKey])

  React.useEffect(() => {
    const handlePopState = () => {
      const route = window.history.state?.passgenRoute
      if (issuingInvitation.current && canOpenAdmin && route?.type !== 'admin') {
        window.history.pushState(issuingPosition.current ?? { ...window.history.state, passgenRoute: { type: 'admin' } }, '')
        return
      }
      if (setupOpen.current && route?.type !== 'totp-setup') {
        if (totp.confirmed || totp.loading) {
          writeRoute({ type: 'totp-setup' })
          return
        }
        setupOpen.current = false
        totp.closeSetup()
      }
      if ((route?.type === 'totp-setup' && !setupOpen.current) || (route?.type === 'admin' && !canOpenAdmin)) {
        setAdminOpen(false)
        writeRoute(auth.vaultKey ? { type: 'vault' } : loginRoute, true)
        return
      }
      setAdminOpen(route?.type === 'admin' && canOpenAdmin)
      if (auth.startup !== 'ready' || auth.vaultKey || auth.mode === 'setup') return
      if (auth.loading) {
        if (auth.challenge && challengePosition.current) window.history.replaceState(challengePosition.current, '')
        else writeRoute({ type: 'auth', mode: auth.mode }, true)
        return
      }
      if (auth.challenge && route?.type !== 'challenge') auth.cancelChallenge()
      if (route?.type === 'challenge' && !auth.challenge) explainDiscardedChallenge()
      else if (route?.type === 'auth') auth.setMode(!auth.user && route.mode === 'register' ? 'register' : 'login')
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  })

  const handleLogout = async () => {
    const outcome = await auth.logout()
    if (outcome === 'ignored') return
    if (outcome === 'failed') {
      if (auth.vaultKey) toast.error('Не удалось завершить сеанс', { message: 'Повторите попытку.' })
      return
    }
    setAdminOpen(false)
    writeRoute(loginRoute, true)
  }

  const handleSelfRevocation = () => {
    if (!auth.finishSelfRevocation()) return
    setAdminOpen(false)
    writeRoute(loginRoute, true)
  }

  const handleTotpSetup = async () => {
    if (setupRequest.current || setupOpen.current) return
    const request = {}
    setupRequest.current = request
    totpTrigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : document.getElementById('vault-title')
    try {
      const error = await totp.startSetup()
      if (setupRequest.current !== request || !auth.isSessionCurrent() || error === undefined) return
      if (error) {
        toast.error('Не удалось начать настройку 2FA', { message: error, duration: 4000 })
      } else {
        writeRoute({ type: 'totp-setup' })
        setupOpen.current = true
      }
    } finally {
      if (setupRequest.current === request) setupRequest.current = null
    }
  }

  const handleTotpClose = () => {
    setupOpen.current = false
    totp.closeSetup()
    if (window.history.state?.passgenRoute?.type === 'totp-setup') window.history.back()
  }

  const handleTotpConfirm = async (e: React.FormEvent) => {
    e.preventDefault()
    await totp.confirmSetup()
  }

  if (auth.startup === 'loading') return <AuthStatus message="Проверяем состояние приложения…" />
  if (auth.startup === 'error') return <AuthStatus message="Не удалось проверить состояние приложения. Проверьте соединение и повторите попытку." retry={auth.retryStartup} />
  if (auth.opaqueError && !auth.vaultKey) return <AuthStatus message={auth.error || 'Модуль защиты не загрузился. Повторите попытку.'} retry={auth.retryOpaque} onLogout={auth.user && !auth.loading ? handleLogout : undefined} />

  if (auth.challenge) {
    return (
      <TotpChallengeScreen
        totp={auth.totp}
        loading={auth.loading}
        ready={auth.opaqueReady}
        error={auth.error}
        onTotpChange={auth.setTotp}
        onSubmit={auth.submitTotp}
        onCancel={auth.cancelChallenge}
      />
    )
  }

  // Auth screen: conditional render based on challenge/mode (no navigation)
  if (!auth.user) {
    return (
      <>
        {auth.mode === 'setup' ? (
          <SetupScreen
            username={auth.username}
            master={auth.master}
            invite={auth.invite}
            loading={auth.loading}
            ready={auth.opaqueReady}
            error={auth.error}
            onUsernameChange={auth.setUsername}
            onMasterChange={auth.setMaster}
            onInviteChange={auth.setInvite}
            onSubmit={auth.submitLogin}
          />
        ) : auth.mode === 'register' ? (
          <RegisterScreen
            username={auth.username}
            master={auth.master}
            invite={auth.invite}
            loading={auth.loading}
            ready={auth.opaqueReady}
            error={auth.error}
            onUsernameChange={auth.setUsername}
            onMasterChange={auth.setMaster}
            onInviteChange={auth.setInvite}
            onSubmit={auth.submitLogin}
            onToggleMode={() => setAuthMode('login')}
          />
        ) : (
          <LoginScreen
            username={auth.username}
            master={auth.master}
            loading={auth.loading}
            ready={auth.opaqueReady}
            error={auth.error}
            onUsernameChange={auth.setUsername}
            onMasterChange={auth.setMaster}
            onSubmit={auth.submitLogin}
            onToggleMode={() => setAuthMode('register')}
          />
        )}
      </>
    )
  }

  // Vault screen (only render if vaultKey is available)
  if (!auth.vaultKey || requiresAdminMFA) {
    return (
      <UnlockVaultScreen
        username={auth.username}
        master={auth.master}
        loading={auth.loading}
        ready={auth.opaqueReady}
        error={auth.error}
        onMasterChange={auth.setMaster}
        onSubmit={auth.submitLogin}
        onLogout={handleLogout}
      />
    )
  }

  return (
    <>
      <VaultScreen
        user={auth.user}
        vaultKey={auth.vaultKey}
        isSessionCurrent={auth.isSessionCurrent}
        csrfToken={auth.csrf}
        onLogout={handleLogout}
        onStartTOTP={handleTotpSetup}
        totpSetupLoading={totp.loading}
        onOpenAdmin={openAdmin}
      />
      {setupOpen.current && totp.totpSetup && (
        <TotpSetupModal
          setup={totp.totpSetup}
          code={totp.totpCode}
          error={totp.error}
          loading={totp.loading}
          confirmed={totp.confirmed}
          returnFocus={totpTrigger}
          onCodeChange={totp.setTotpCode}
          onConfirm={handleTotpConfirm}
          onClose={handleTotpClose}
        />
      )}
      {adminOpen && canOpenAdmin && (
        <AdminModal
          currentUser={auth.user}
          csrfToken={auth.csrf}
          onClose={closeAdmin}
          onCurrentSessionRevoked={handleSelfRevocation}
          onIssuingInvitation={setIssuingInvitation}
        />
      )}
    </>
  )
}
