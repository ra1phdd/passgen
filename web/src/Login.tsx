import React, { useState } from 'react';
import { useAuth } from './AuthContext';
import { authAPI } from './api';
import { loginStart, loginFinalize, initOPAQUE } from './opaque';
import { decodeBase64, openVaultEnvelope } from './crypto';

export function Login() {
  const { setAuth } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [totpChallenge, setTotpChallenge] = useState<string | null>(null);
  const [pendingExportKey, setPendingExportKey] = useState<Uint8Array | null>(null);
  const [totpCode, setTotpCode] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await initOPAQUE();

      // Start OPAQUE login
      const ke1 = await loginStart(password);
      const startResponse = await authAPI.loginStart(username, ke1.message);

      // Finalize OPAQUE login
      const ke3 = await loginFinalize(password, startResponse.message);
      const exportKey = decodeBase64(ke3.exportKey);
      const finishResponse = await authAPI.loginFinish(startResponse.transaction, ke3.message);

      if (finishResponse.requires_totp) {
        setTotpChallenge(finishResponse.challenge!);
        setPendingExportKey(exportKey);
        setLoading(false);
        return;
      }

      // Derive vault key from export key
      const vaultKey = await openVaultEnvelope(exportKey, finishResponse.envelope!);

      setAuth(finishResponse.user!, vaultKey);
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleTOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await authAPI.totpVerify(totpChallenge!, totpCode);
      if (!pendingExportKey || !response.envelope) throw new Error('Vault envelope is missing');
      const vaultKey = await openVaultEnvelope(pendingExportKey, response.envelope);
      setAuth(response.user, vaultKey);
      setTotpChallenge(null);
      setPendingExportKey(null);
    } catch (err: any) {
      setError(err.message || 'TOTP verification failed');
    } finally {
      setLoading(false);
    }
  };

  if (totpChallenge) {
    return (
      <div style={{ maxWidth: '400px', margin: '100px auto', padding: '20px' }}>
        <h2>Two-Factor Authentication</h2>
        <form onSubmit={handleTOTP}>
          <div style={{ marginBottom: '15px' }}>
            <label htmlFor="totp" style={{ display: 'block', marginBottom: '5px' }}>
              Enter 6-digit code
            </label>
            <input
              id="totp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              maxLength={6}
              style={{ width: '100%', padding: '10px', fontSize: '16px' }}
              disabled={loading}
              required
            />
          </div>
          {error && <div style={{ color: 'red', marginBottom: '10px' }}>{error}</div>}
          <button
            type="submit"
            disabled={loading}
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
          >
            {loading ? 'Verifying...' : 'Verify'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '400px', margin: '100px auto', padding: '20px' }}>
      <h2>Sign In</h2>
      <form onSubmit={handleLogin}>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="username" style={{ display: 'block', marginBottom: '5px' }}>
            Username
          </label>
          <input
            id="username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
            disabled={loading}
            required
          />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="password" style={{ display: 'block', marginBottom: '5px' }}>
            Master Password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
            disabled={loading}
            required
          />
        </div>
        {error && <div style={{ color: 'red', marginBottom: '10px' }}>{error}</div>}
        <button
          type="submit"
          disabled={loading}
          style={{ width: '100%', padding: '10px', fontSize: '16px' }}
        >
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}
