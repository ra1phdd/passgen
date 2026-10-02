import React, { useState } from 'react';
import { useAuth } from './AuthContext';
import { authAPI } from './api';
import { registrationStart, registrationFinalize, initOPAQUE } from './opaque';
import { decodeBase64, generateVaultKey, createVaultEnvelope } from './crypto';

export function Setup() {
  const { setAuth } = useAuth();
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    if (password.length < 12) {
      setError('Master password must be at least 12 characters');
      return;
    }

    setLoading(true);

    try {
      await initOPAQUE();

      // Start OPAQUE registration
      const request = await registrationStart(password);
      const startResponse = await authAPI.registerStart(token, username, request.message, true);

      // Finalize OPAQUE registration
      const finalized = await registrationFinalize(password, startResponse.message);

      // Generate vault key and create envelope
      const vaultKey = generateVaultKey();
      const exportKey = decodeBase64(finalized.exportKey);
      const envelope = await createVaultEnvelope(exportKey, vaultKey);

      // Complete registration
      const response = await authAPI.registerFinish(
        startResponse.transaction,
        token,
        finalized.record,
        envelope,
        true
      );

      setAuth(response.user, vaultKey);
    } catch (err: any) {
      setError(err.message || 'Setup failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: '500px', margin: '80px auto', padding: '30px' }}>
      <h1>Administrator Setup</h1>
      <p style={{ marginBottom: '20px', color: '#666' }}>
        Create the first administrator account. You'll need the one-time setup token from the server logs.
      </p>
      <form onSubmit={handleSetup}>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="token" style={{ display: 'block', marginBottom: '5px' }}>
            Setup Token
          </label>
          <input
            id="token"
            type="text"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            style={{ width: '100%', padding: '10px', fontSize: '16px', fontFamily: 'monospace' }}
            disabled={loading}
            required
          />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="username" style={{ display: 'block', marginBottom: '5px' }}>
            Username (3-32 characters, lowercase, a-z 0-9 _ -)
          </label>
          <input
            id="username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            pattern="[a-z0-9_-]{3,32}"
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
            disabled={loading}
            required
          />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="password" style={{ display: 'block', marginBottom: '5px' }}>
            Master Password (minimum 12 characters)
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={12}
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
            disabled={loading}
            required
          />
          <small style={{ color: '#666' }}>
            This password cannot be recovered. Store it safely.
          </small>
        </div>
        <div style={{ marginBottom: '20px' }}>
          <label htmlFor="confirmPassword" style={{ display: 'block', marginBottom: '5px' }}>
            Confirm Master Password
          </label>
          <input
            id="confirmPassword"
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            style={{ width: '100%', padding: '10px', fontSize: '16px' }}
            disabled={loading}
            required
          />
        </div>
        {error && (
          <div
            style={{
              color: 'red',
              marginBottom: '15px',
              padding: '10px',
              background: '#fee',
              borderRadius: '4px',
            }}
          >
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={loading}
          style={{
            width: '100%',
            padding: '12px',
            fontSize: '16px',
            background: '#0066cc',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: loading ? 'not-allowed' : 'pointer',
          }}
        >
          {loading ? 'Creating Administrator...' : 'Create Administrator Account'}
        </button>
      </form>
    </div>
  );
}
