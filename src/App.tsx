import { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  CandlestickChart,
  History,
  LogOut,
  Settings,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { NotificationsMenu } from './components/NotificationsMenu';
import { api } from './lib/api';
import type { AppView, AuthState, PaperTab } from './lib/types';
import { AgentView, type TradePrefill } from './views/AgentView';
import { BacktestView } from './views/BacktestView';
import { PaperView } from './views/PaperView';
import { SettingsView } from './views/SettingsView';
import { SignalsView } from './views/SignalsView';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof Bot }> = [
  { id: 'agent', label: 'Agent', icon: Bot },
  { id: 'signals', label: 'Signals', icon: Activity },
  { id: 'paper', label: 'Paper', icon: Wallet },
  { id: 'backtest', label: 'Backtest', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [view, setView] = useState<AppView>('agent');
  const [paperTab, setPaperTab] = useState<PaperTab>('charts');
  const [tradePrefill, setTradePrefill] = useState<TradePrefill | null>(null);
  const [deepSymbol, setDeepSymbol] = useState<string | null>(null);
  const [killSwitchEngaged, setKillSwitchEngaged] = useState(false);

  const checkSession = async () => {
    try {
      const me = await api.authMe();
      setAuth(me);
      if (me.authenticated) {
        const ks = await api.getKillSwitch().catch(() => ({ engaged: false }));
        setKillSwitchEngaged(!!ks.engaged);
      }
    } catch {
      setAuth({ authenticated: false });
    }
  };

  useEffect(() => {
    void checkSession();
    const qView = new URLSearchParams(window.location.search).get('view') as AppView | null;
    if (qView && NAV_ITEMS.some((n) => n.id === qView)) {
      setView(qView);
    }
  }, []);

  const handleLogout = async () => {
    await api.authLogout().catch(() => {});
    setAuth({ authenticated: false });
  };

  const handleOpenTrade = (prefill: TradePrefill) => {
    setTradePrefill(prefill);
    setPaperTab('charts');
    setView('paper');
  };

  const handleOpenDeep = (symbol: string) => {
    setDeepSymbol(symbol);
    setView('signals');
  };

  if (auth === null) {
    return (
      <div className="h-screen bg-[#0A0D12] text-slate-400 flex items-center justify-center text-sm">
        Loading workspace...
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <AuthScreen
        initialRegister={!!auth.firstRun}
        onAuthenticated={() => void checkSession()}
      />
    );
  }

  const activeLabel = NAV_ITEMS.find((n) => n.id === view)?.label ?? 'Vibe Trading';

  return (
    <div className="h-screen bg-[#0A0D12] text-slate-100 flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-56 shrink-0 border-r border-white/8 bg-[#0E1319] flex-col">
        <div className="h-14 px-4 border-b border-white/8 flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <CandlestickChart className="h-4 w-4" />
          </div>
          <span className="font-display text-sm font-bold tracking-tight text-slate-50 whitespace-nowrap">
            Vibe Trading
          </span>
        </div>

        <nav aria-label="Main navigation" className="flex-1 p-2.5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full h-11 px-3 rounded-xl flex items-center gap-3 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-500/12 text-emerald-400'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/8 flex items-center justify-between gap-2">
          <span className="text-xs text-slate-400 truncate">@{auth.username}</span>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Sign out"
            aria-label="Sign out"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Persistent Top Header across all views */}
        <header className="h-14 shrink-0 px-4 border-b border-white/8 bg-[#0D1117]/95 backdrop-blur flex items-center justify-between gap-4 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="md:hidden h-7 w-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <CandlestickChart className="h-3.5 w-3.5" />
            </div>
            <h1 className="text-sm sm:text-base font-semibold text-slate-50 truncate whitespace-nowrap">
              {activeLabel}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {killSwitchEngaged && (
              <button
                type="button"
                onClick={() => setView('settings')}
                className="h-9 px-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs font-medium text-rose-300 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>Trading Halted</span>
              </button>
            )}

            <NotificationsMenu
              onSelectSymbol={(sym) => handleOpenTrade({ symbol: sym })}
            />

            <button
              type="button"
              onClick={() => void handleLogout()}
              title={`Signed in as @${auth.username} — Sign out`}
              aria-label="Sign out"
              className="md:hidden min-h-[40px] px-2.5 rounded-xl bg-[#11161D] border border-white/10 text-xs text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Active View Area */}
        <main className={`flex-1 min-h-0 ${view === 'agent' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
          {view === 'agent' && (
            <AgentView
              onOpenTrade={handleOpenTrade}
              onOpenDeepSymbol={handleOpenDeep}
            />
          )}
          {view === 'signals' && (
            <SignalsView
              initialDeepSymbol={deepSymbol}
              onClearInitialDeep={() => setDeepSymbol(null)}
              onOpenTrade={handleOpenTrade}
            />
          )}
          {view === 'paper' && (
            <PaperView
              activeTab={paperTab}
              onChangeTab={setPaperTab}
              prefill={tradePrefill}
              onClearPrefill={() => setTradePrefill(null)}
              onOpenDeepSymbol={handleOpenDeep}
            />
          )}
          {view === 'backtest' && <BacktestView />}
          {view === 'settings' && (
            <SettingsView
              username={auth.username || 'trader'}
              killSwitchEngaged={killSwitchEngaged}
              onKillSwitchChange={setKillSwitchEngaged}
              onLogout={() => void handleLogout()}
            />
          )}
        </main>

        {/* Mobile Bottom Drawer Navigation (single Paper icon covering Charts & Portfolio) */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden shrink-0 border-t border-white/8 bg-[#0E1319]/95 backdrop-blur pb-safe z-30"
        >
          <div className="grid grid-cols-5 h-14">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    active ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}
