import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { User, authAPI } from './api';
import { clearSensitiveData } from './crypto';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  vaultKey: Uint8Array | null;
  setAuth: (user: User, vaultKey: Uint8Array) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [vaultKey, setVaultKey] = useState<Uint8Array | null>(null);
  const vaultKeyRef = useRef<Uint8Array | null>(null);
  const [loading, setLoading] = useState(true);

  const cleanupVaultKey = () => {
    if (!vaultKeyRef.current) return;
    clearSensitiveData(vaultKeyRef.current);
    vaultKeyRef.current = null;
    setVaultKey(null);
  };

  useEffect(() => {
    // Check session on mount
    authAPI
      .me()
      .then((response) => {
        setUser(response.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setLoading(false);
      });

    // Cleanup on unmount or page unload.
    window.addEventListener('beforeunload', cleanupVaultKey);
    return () => {
      cleanupVaultKey();
      window.removeEventListener('beforeunload', cleanupVaultKey);
    };
  }, []);

  const setAuth = (newUser: User, newVaultKey: Uint8Array) => {
    setUser(newUser);
    vaultKeyRef.current = newVaultKey;
    setVaultKey(newVaultKey);
  };

  const logout = async () => {
    try {
      await authAPI.logout();
    } finally {
      cleanupVaultKey();
      setUser(null);
      setVaultKey(null);
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, vaultKey, setAuth, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
