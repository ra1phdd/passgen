import React, { useState } from 'react'
import { LoginScreen, RegisterScreen, SetupScreen, TotpChallengeScreen } from './features/auth/components'
import { useAuthFlow } from './features/auth/hooks/useAuthFlow'
import { VaultScreen } from './features/vault/components/VaultScreen'
import { TotpSetupModal } from './features/totp/components'
import { AdminModal } from './features/admin/components'
import { useTotp } from './features/totp/hooks'
import { ToastProvider, useToastContext } from './shared/context/ToastContext'

export function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  )
}

function AppContent() {
  const auth = useAuthFlow()
  const [adminOpen, setAdminOpen] = useState(false)
  const toast = useToastContext()

  const handleTotpSuccess = () => {
    toast.success('Двухфакторная защита включена', {
      message: 'Ваш аккаунт теперь надёжно защищён',
      duration: 5000,
    })
    // Force page reload to update user state
    setTimeout(() => window.location.reload(), 1000)
  }

  const totp = useTotp(auth.csrf, handleTotpSuccess)

  const handleTotpSetup = async () => {
    await totp.startSetup()
  }

  const handleTotpConfirm = async (e: React.FormEvent) => {
    e.preventDefault()
    await totp.confirmSetup()
  }

  // Auth screen: conditional render based on challenge/mode (no navigation)
  if (!auth.user) {
    return (
      <>
        {auth.challenge ? (
          <TotpChallengeScreen
            totp={auth.totp}
            loading={auth.loading}
            error={auth.error}
            onTotpChange={auth.setTotp}
            onSubmit={auth.submitTotp}
          />
        ) : auth.mode === 'setup' ? (
          <SetupScreen
            username={auth.username}
            master={auth.master}
            invite={auth.invite}
            loading={auth.loading}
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
            error={auth.error}
            onUsernameChange={auth.setUsername}
            onMasterChange={auth.setMaster}
            onInviteChange={auth.setInvite}
            onSubmit={auth.submitLogin}
            onToggleMode={() => auth.setMode('login')}
          />
        ) : (
          <LoginScreen
            username={auth.username}
            master={auth.master}
            loading={auth.loading}
            error={auth.error}
            onUsernameChange={auth.setUsername}
            onMasterChange={auth.setMaster}
            onSubmit={auth.submitLogin}
            onToggleMode={() => auth.setMode('register')}
          />
        )}
      </>
    )
  }

  // Vault screen (only render if vaultKey is available)
  if (!auth.vaultKey) {
    return null
  }

  return (
    <>
      <VaultScreen
        user={auth.user}
        vaultKey={auth.vaultKey}
        csrfToken={auth.csrf}
        onLogout={auth.logout}
        onStartTOTP={handleTotpSetup}
        onOpenAdmin={() => setAdminOpen(true)}
      />
      {totp.totpSetup && (
        <TotpSetupModal
          setup={totp.totpSetup}
          code={totp.totpCode}
          error={totp.error}
          onCodeChange={totp.setTotpCode}
          onConfirm={handleTotpConfirm}
          onClose={totp.closeSetup}
        />
      )}
      {adminOpen && auth.user && (
        <AdminModal
          currentUser={auth.user}
          csrfToken={auth.csrf}
          onClose={() => setAdminOpen(false)}
        />
      )}
    </>
  )
}
