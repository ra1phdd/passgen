import React, { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './AuthContext';
import { Login } from './Login';
import { Setup } from './Setup';
import { Vault } from './Vault';
import { authAPI } from './api';
import { initOPAQUE } from './opaque';

function AppContent() {
  const { user, loading } = useAuth();
  const [setupRequired, setSetupRequired] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);

  useEffect(() => {
    // Initialize OPAQUE WASM on mount
    initOPAQUE().catch((err) => {
      console.error('Failed to initialize OPAQUE:', err);
    });

    // Check if setup is required
    authAPI
      .setupStatus()
      .then((response) => {
        setSetupRequired(response.setup_required);
      })
      .catch((err) => {
        console.error('Failed to check setup status:', err);
      })
      .finally(() => {
        setCheckingSetup(false);
      });
  }, []);

  if (loading || checkingSetup) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          height: '100vh',
          fontSize: '18px',
          color: '#666',
        }}
      >
        Loading...
      </div>
    );
  }

  if (setupRequired && !user) {
    return <Setup />;
  }

  if (!user) {
    return <Login />;
  }

  // Check if admin needs TOTP setup
  if (user.role === 'admin' && !user.totp_enabled) {
    return <TOTPSetup />;
  }

  return <Vault />;
}

function TOTPSetup() {
  const { user, logout } = useAuth();
  const [qrData, setQrData] = useState('');
  const [secret, setSecret] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState<'init' | 'confirm'>('init');

  useEffect(() => {
    loadTOTPSetup();
  }, []);

  const loadTOTPSetup = async () => {
    setLoading(true);
    try {
      const response = await authAPI.totpSetup();
      setQrData(response.qr_data);
      setSecret(response.secret);
      setBackupCodes(response.backup_codes);
      setStep('confirm');
    } catch (err: any) {
      setError(err.message || 'Failed to setup TOTP');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await authAPI.totpConfirm(code);
      window.location.reload();
    } catch (err: any) {
      setError(err.message || 'Invalid code');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: '600px', margin: '50px auto', padding: '30px' }}>
      <h1>Two-Factor Authentication Setup</h1>
      <p style={{ marginBottom: '20px', color: '#666' }}>
        As an administrator, you must enable two-factor authentication.
      </p>

      {step === 'confirm' && (
        <>
          <div style={{ marginBottom: '20px', textAlign: 'center' }}>
            <img src={qrData} alt="QR Code" style={{ maxWidth: '240px' }} />
          </div>

          <div
            style={{
              marginBottom: '20px',
              padding: '15px',
              background: '#f5f5f5',
              borderRadius: '4px',
            }}
          >
            <div style={{ fontWeight: 'bold', marginBottom: '5px' }}>Manual Entry Code:</div>
            <code style={{ fontSize: '14px', wordBreak: 'break-all' }}>{secret}</code>
          </div>

          <div
            style={{
              marginBottom: '20px',
              padding: '15px',
              background: '#fff3cd',
              border: '1px solid #ffc107',
              borderRadius: '4px',
            }}
          >
            <div style={{ fontWeight: 'bold', marginBottom: '10px' }}>Recovery Codes</div>
            <div style={{ fontSize: '13px', marginBottom: '10px' }}>
              Save these codes in a secure location. Each code can be used once if you lose access to your
              authenticator.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px', fontFamily: 'monospace' }}>
              {backupCodes.map((code, i) => (
                <div key={i}>{code}</div>
              ))}
            </div>
          </div>

          <form onSubmit={handleConfirm}>
            <div style={{ marginBottom: '15px' }}>
              <label htmlFor="code" style={{ display: 'block', marginBottom: '5px' }}>
                Enter 6-digit code from your authenticator app:
              </label>
              <input
                id="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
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
              style={{ width: '100%', padding: '12px', fontSize: '16px' }}
            >
              {loading ? 'Confirming...' : 'Enable Two-Factor Authentication'}
            </button>
          </form>
        </>
      )}

      <div style={{ marginTop: '20px', textAlign: 'center' }}>
        <button onClick={logout} style={{ padding: '8px 16px', fontSize: '14px' }}>
          Logout
        </button>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
