import React, { createContext, useContext, ReactNode } from 'react'
import { useAuthFlow } from '../hooks'

type AuthContextType = ReturnType<typeof useAuthFlow>

const AuthContext = createContext<AuthContextType | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const auth = useAuthFlow()
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider')
  }
  return context
}
