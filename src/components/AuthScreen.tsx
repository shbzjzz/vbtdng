import { useState, type FormEvent } from 'react';
import { CandlestickChart, Lock, UserCheck } from 'lucide-react';
import { api } from '../lib/api';

interface AuthScreenProps {
  initialRegister?: boolean;
  onAuthenticated: () => void;
}

export function AuthScreen({ initialRegister = false, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialRegister ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const u = username.trim();
    if (!u || password.length < 4) {
      setError('Enter a username and a password with at least 4 characters.');
      return;
    }
    setBusy(true);
    try {
      await api.authLogin({
        username: u,
        password,
        register: mode === 'register',
      });
      onAuthenticated();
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
              {mode === 'register' ? 'Create your personal trading workspace' : 'Sign in to your account'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0A0D12] border border-white/8 mb-6">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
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
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              mode === 'register'
                ? 'bg-[#171E27] text-slate-50'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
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
              placeholder="At least 4 characters"
              className="w-full h-11 px-3.5 rounded-xl bg-[#0A0D12] border border-white/12 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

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
            {mode === 'register' ? <UserCheck className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            <span>{busy ? 'Please wait...' : mode === 'register' ? 'Create account' : 'Sign in'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
