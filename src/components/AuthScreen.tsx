import { useState, type FormEvent } from 'react';
import { CandlestickChart, KeyRound, Lock, ShieldCheck, UserCheck } from 'lucide-react';
import { api } from '../lib/api';

interface AuthScreenProps {
  initialRegister?: boolean;
  onAuthenticated: () => Promise<boolean> | boolean;
}

export function AuthScreen({ initialRegister = false, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialRegister ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [mfaStep, setMfaStep] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const u = username.trim();
    if (!u || !password) {
      setError('Enter your username and password.');
      return;
    }
    if (mode === 'register' && password.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (mfaStep && !useRecovery && totpCode.trim().length < 6) {
      setError('Enter your 6-digit authenticator code.');
      return;
    }
    if (mfaStep && useRecovery && !recoveryCode.trim()) {
      setError('Enter one of your backup recovery codes.');
      return;
    }

    setBusy(true);
    try {
      const res = await api.authLogin({
        mode,
        username: u,
        password,
        ...(mode === 'register' && inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
        ...(mfaStep && !useRecovery ? { totpCode: totpCode.trim() } : {}),
        ...(mfaStep && useRecovery ? { recoveryCode: recoveryCode.trim() } : {}),
      });
      if (res.mfaRequired) {
        setMfaStep(true);
        setError('');
        return;
      }
      if (res.ok) {
        const verified = await onAuthenticated();
        if (!verified) {
          setError('Signed in, but your session could not be verified. Please try again.');
        }
      } else {
        setError(res.message || 'Sign in could not be completed. Please try again.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 overflow-y-auto scroll-touch bg-[#0A0D12] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#11161D] border border-white/10 rounded-2xl p-6 sm:p-8 my-auto">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <CandlestickChart className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-50">
              Vibe Trading
            </h1>
            <p className="text-xs text-slate-400">
              {mfaStep
                ? 'Two-factor authentication check'
                : mode === 'register'
                  ? initialRegister
                    ? 'Create the workspace owner account'
                    : 'Register with an owner invite code'
                  : 'Sign in to your account'}
            </p>
          </div>
        </div>

        {!mfaStep && (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0A0D12] border border-white/8 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'login'
                  ? 'bg-[#171E27] text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'register'
                  ? 'bg-[#171E27] text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Create account
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!mfaStep ? (
            <>
              <div>
                <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Username
                </label>
                <input
                  id="auth-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. alex"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Minimum 12 characters' : 'Enter password'}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                />
                {mode === 'register' && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    At least 12 characters required. Stored using salted PBKDF2-SHA256 hashing.
                  </p>
                )}
              </div>

              {mode === 'register' && !initialRegister && (
                <div>
                  <label htmlFor="auth-invite" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Invite Code
                  </label>
                  <input
                    id="auth-invite"
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="VIBE-XXXXXXXXXXXX"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 font-mono-num text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Public registration is restricted after workspace setup. Invite codes grant workspace registration access only (no referral credit or bonus).
                  </p>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl bg-[#0A0D12] border border-emerald-500/25 px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-emerald-300">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Account @{username.trim()} has two-factor authentication enabled.</span>
              </div>

              {!useRecovery ? (
                <div>
                  <label htmlFor="auth-totp" className="block text-xs font-medium text-slate-300 mb-1.5">
                    6-Digit Authenticator Code
                  </label>
                  <input
                    id="auth-totp"
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    autoFocus
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="000000"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 font-mono-num text-base tracking-widest text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="auth-recovery" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Backup Recovery Code
                  </label>
                  <input
                    id="auth-recovery"
                    type="text"
                    autoFocus
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 font-mono-num text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery(!useRecovery);
                    setError('');
                  }}
                  className="text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  {useRecovery ? 'Use authenticator code instead' : 'Use a backup recovery code'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMfaStep(false);
                    setTotpCode('');
                    setRecoveryCode('');
                    setError('');
                  }}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Back
                </button>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full h-11 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {mfaStep ? (
              <KeyRound className="h-4 w-4" />
            ) : mode === 'register' ? (
              <UserCheck className="h-4 w-4" />
            ) : (
              <Lock className="h-4 w-4" />
            )}
            <span>
              {busy
                ? 'Please wait...'
                : mfaStep
                  ? 'Verify & Sign in'
                  : mode === 'register'
                    ? 'Create account'
                    : 'Sign in'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
