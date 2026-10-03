import React from 'react'
import { KeyRound, LogOut, Settings2, ShieldCheck } from 'lucide-react'
import { Button } from './Button'

interface User {
  username: string
  role: string
  totp_enabled: boolean
}

interface TopbarProps {
  user: User
  onStartTOTP: () => void
  onOpenAdmin: () => void
  onLogout: () => void
}

export function Topbar({ user, onStartTOTP, onOpenAdmin, onLogout }: TopbarProps) {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">◆</span>
        <span>PASSGEN</span>
      </div>
      <div className="top-actions">
        <span className="user-chip">{user.username}</span>
        {!user.totp_enabled && (
          <Button
            variant="icon"
            title="Настроить двухфакторную защиту"
            onClick={onStartTOTP}
          >
            <ShieldCheck size={17} />
          </Button>
        )}
        {user.role === 'admin' && user.totp_enabled && (
          <Button
            variant="icon"
            title="Управление пользователями"
            onClick={onOpenAdmin}
          >
            <Settings2 size={17} />
          </Button>
        )}
        <Button variant="icon" title="Выйти" onClick={onLogout}>
          <LogOut size={17} />
        </Button>
      </div>
    </header>
  )
}
