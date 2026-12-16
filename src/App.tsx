import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CandlestickChart,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { NotificationsMenu } from './components/NotificationsMenu';
import { OfflineIndicator } from './components/OfflineIndicator';
import { api, subscribeUnauthorized } from './lib/api';
import type { AppView, AuthState, PaperTab } from './lib/types';
import { AgentView, type TradePrefill } from './views/AgentView';
import { BacktestView } from './views/BacktestView';
import { JournalView } from './views/JournalView';
import { OverviewView } from './views/OverviewView';
import { PaperView } from './views/PaperView';
import { SettingsView } from './views/SettingsView';
import { SignalsView } from './views/SignalsView';

const NAV_ITEMS: Array<{
  id: AppView;
  label: string;
  mobileLabel: string;
  group: 'trade' | 'tools';
  icon: typeof Bot;
}> = [
  { id: 'overview', label: 'Home', mobileLabel: 'Home', group: 'trade', icon: LayoutDashboard },
  { id: 'signals', label: 'Signals', mobileLabel: 'Signals', group: 'trade', icon: Activity },
  { id: 'paper', label: 'Paper Trade', mobileLabel: 'Trade', group: 'trade', icon: Wallet },
  { id: 'agent', label: 'Assistant', mobileLabel: 'Assistant', group: 'trade', icon: Bot },
  { id: 'journal', label: 'Journal', mobileLabel: 'Journal', group: 'tools', icon: BookOpen },
  { id: 'backtest', label: 'Backtest', mobileLabel: 'Backtest', group: 'tools', icon: History },
  { id: 'settings', label: 'Settings', mobileLabel: 'Settings', group: 'tools', icon: Settings },
];

const MOBILE_PRIMARY: AppView[] = ['overview', 'signals', 'paper', 'agent'];
const MOBILE_DRAWER_ITEMS: AppView[] = ['journal', 'backtest', 'settings'];

interface HistoryStatePayload {
  __vibeRoot?: boolean;
  view?: AppView;
  paperTab?: PaperTab;
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [view, setView] = useState<AppView>('agent');
  const [paperTab, setPaperTab] = useState<PaperTab>('charts');
  const [selectedPaperAccountId, setSelectedPaperAccountId] = useState<string>(() => {
    try {
      return window.localStorage.getItem('vibe_selected_paper_account') || '';
    } catch {
      return '';
    }
  });
  const [tradePrefill, setTradePrefill] = useState<TradePrefill | null>(null);
  const [deepSymbol, setDeepSymbol] = useState<string | null>(null);
  const [activeAgentSessionId, setActiveAgentSessionId] = useState<string | null>(null);
  const [killSwitchEngaged, setKillSwitchEngaged] = useState(false);
  const [exitToast, setExitToast] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const handleSelectPaperAccount = useCallback((accountId: string) => {
    setSelectedPaperAccountId(accountId);
    try {
      if (accountId) window.localStorage.setItem('vibe_selected_paper_account', accountId);
      else window.localStorage.removeItem('vibe_selected_paper_account');
    } catch {
      // ignore storage errors
    }
  }, []);

  const viewRef = useRef<AppView>(view);
  const paperTabRef = useRef<PaperTab>(paperTab);
  const lastBackPressRef = useRef<number>(0);
  const historyReadyRef = useRef(false);

  viewRef.current = view;
  paperTabRef.current = paperTab;

  const checkSession = useCallback(async (): Promise<boolean> => {
    try {
      const me = await api.authMe();
      if (me.authenticated && me.user) {
        setAuth(me);
        const ks = await api.getKillSwitch().catch(() => null);
        setKillSwitchEngaged(Boolean(ks?.global?.engaged));
        return true;
      }
      setAuth(me);
      return false;
    } catch {
      setAuth({ authenticated: false, user: null });
      return false;
    }
  }, []);

  useEffect(() => {
    void checkSession();
    const qView = new URLSearchParams(window.location.search).get('view') as AppView | null;
    if (qView && NAV_ITEMS.some((n) => n.id === qView)) {
      setView(qView);
      viewRef.current = qView;
    }
    return subscribeUnauthorized(() => {
      historyReadyRef.current = false;
      setActiveAgentSessionId(null);
      setAuth({ authenticated: false, user: null });
    });
  }, [checkSession]);

  useEffect(() => {
    const onBack = (e: Event) => {
      if (moreOpen) {
        e.preventDefault();
        setMoreOpen(false);
      }
    };
    window.addEventListener('vibe:back', onBack);
    return () => window.removeEventListener('vibe:back', onBack);
  }, [moreOpen]);

  // Seed browser history root sentinel and intercept Back button/swipe
  useEffect(() => {
    if (!auth?.authenticated) return;

    if (!historyReadyRef.current) {
      historyReadyRef.current = true;
      const currentState = window.history.state as HistoryStatePayload | null;
      if (!currentState || (!currentState.__vibeRoot && !currentState.view)) {
        window.history.replaceState({ __vibeRoot: true }, '', window.location.pathname);
        window.history.pushState(
          { view: viewRef.current, paperTab: paperTabRef.current },
          '',
          `?view=${viewRef.current}`,
        );
      }
    }

    const onPopState = (e: PopStateEvent) => {
      const backEvent = new CustomEvent('vibe:back', { cancelable: true });
      const notHandled = window.dispatchEvent(backEvent);
      if (!notHandled) {
        window.history.pushState(
          { view: viewRef.current, paperTab: paperTabRef.current },
          '',
          `?view=${viewRef.current}`,
        );
        return;
      }

      const state = (e.state || null) as HistoryStatePayload | null;
      if (state && !state.__vibeRoot && state.view && NAV_ITEMS.some((n) => n.id === state.view)) {
        setView(state.view);
        if (state.paperTab) setPaperTab(state.paperTab);
        return;
      }

      if (viewRef.current !== 'agent') {
        setView('agent');
        window.history.pushState(
          { view: 'agent', paperTab: paperTabRef.current },
          '',
          '?view=agent',
        );
        return;
      }

      const now = Date.now();
      if (now - lastBackPressRef.current < 2500) {
        window.history.back();
        return;
      }

      lastBackPressRef.current = now;
      setExitToast(true);
      window.setTimeout(() => setExitToast(false), 2500);
      window.history.pushState(
        { view: 'agent', paperTab: paperTabRef.current },
        '',
        '?view=agent',
      );
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [auth?.authenticated]);

  const navigate = useCallback((nextView: AppView, nextPaperTab?: PaperTab) => {
    const targetPaperTab = nextPaperTab ?? paperTabRef.current;
    const sameView = viewRef.current === nextView;
    const samePaper = nextPaperTab ? paperTabRef.current === nextPaperTab : true;
    setMoreOpen(false);
    setView(nextView);
    if (nextPaperTab) setPaperTab(nextPaperTab);
    if (!sameView || !samePaper) {
      window.history.pushState(
        { view: nextView, paperTab: targetPaperTab },
        '',
        `?view=${nextView}`,
      );
    }
  }, []);

  const handlePaperTabChange = useCallback((tab: PaperTab) => {
    if (tab === paperTabRef.current) return;
    setPaperTab(tab);
    window.history.pushState(
      { view: 'paper', paperTab: tab },
      '',
      '?view=paper',
    );
  }, []);

  const handleLogout = async () => {
    await api.authLogout().catch(() => {});
    historyReadyRef.current = false;
    setActiveAgentSessionId(null);
    setAuth({ authenticated: false, user: null });
  };

  const handleOpenTrade = useCallback(
    (prefill: TradePrefill) => {
      if (prefill.accountId) {
        handleSelectPaperAccount(prefill.accountId);
      }
      setTradePrefill(prefill);
      navigate('paper', 'charts');
    },
    [handleSelectPaperAccount, navigate],
  );

  const handleOpenDeep = useCallback(
    (symbol: string) => {
      setDeepSymbol(symbol);
      navigate('signals');
    },
    [navigate],
  );

  if (auth === null) {
    return (
      <div className="fixed inset-0 bg-[#0A0D12] text-slate-400 flex items-center justify-center text-sm">
        Loading workspace...
      </div>
    );
  }

  if (!auth.authenticated || !auth.user) {
    return (
      <AuthScreen
        initialRegister={!!auth.firstRun}
        onAuthenticated={() => {
          setActiveAgentSessionId(null);
          return checkSession();
        }}
      />
    );
  }

  const activeLabel = NAV_ITEMS.find((n) => n.id === view)?.label ?? 'Vibe Trading';
  const moreActive = MOBILE_DRAWER_ITEMS.includes(view);
  const tradeNav = NAV_ITEMS.filter((n) => n.group === 'trade');
  const toolsNav = NAV_ITEMS.filter((n) => n.group === 'tools');

  return (
    <div className="fixed inset-0 bg-[#0B0F15] text-slate-100 flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-56 shrink-0 border-r border-white/[0.07] bg-[#0F141C] flex-col">
        <div className="h-14 px-5 flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-lg bg-emerald-500/15 flex items-center justify-center text-emerald-400">
            <CandlestickChart className="h-4 w-4" />
          </div>
          <span className="font-display text-[15px] font-bold tracking-tight text-slate-50 whitespace-nowrap">
            Vibe Trading
          </span>
        </div>

        <nav aria-label="Main navigation" className="flex-1 px-3 py-3 space-y-6 overflow-y-auto scroll-touch">
          <div className="space-y-0.5">
            <div className="px-3 pb-1.5 text-[11px] font-medium text-slate-500">Trade</div>
            {tradeNav.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full h-10 px-3 rounded-lg flex items-center gap-3 text-[13.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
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
          </div>

          <div className="space-y-0.5">
            <div className="px-3 pb-1.5 text-[11px] font-medium text-slate-500">Review &amp; Tools</div>
            {toolsNav.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full h-10 px-3 rounded-lg flex items-center gap-3 text-[13.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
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
          </div>
        </nav>

        <div className="px-4 py-3 border-t border-white/[0.07] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-200 truncate">@{auth.user.username}</div>
            <div className="text-[11px] text-slate-500">Paper Trading</div>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Sign out"
            aria-label="Sign out"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.05] cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-white/[0.07] bg-[#0B0F15] flex items-center justify-between gap-4 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="md:hidden h-7 w-7 rounded-lg bg-emerald-500/15 flex items-center justify-center text-emerald-400 shrink-0">
              <CandlestickChart className="h-3.5 w-3.5" />
            </div>
            <h1 className="text-sm sm:text-[15px] font-semibold text-slate-50 truncate whitespace-nowrap">
              {activeLabel}
            </h1>
            <span className="hidden sm:inline text-xs text-slate-500">· Paper mode</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {killSwitchEngaged && (
              <button
                type="button"
                onClick={() => navigate('settings')}
                className="h-9 px-3 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs font-medium text-rose-300 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>Trading Paused</span>
              </button>
            )}

            {view !== 'paper' && (
              <button
                type="button"
                onClick={() => navigate('paper', 'charts')}
                className="hidden sm:inline-flex h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs items-center cursor-pointer whitespace-nowrap transition-colors"
              >
                New Trade
              </button>
            )}

            <NotificationsMenu
              onSelectSymbol={(sym) => handleOpenTrade({ symbol: sym })}
              onOpenTrade={(prefill) => handleOpenTrade(prefill)}
            />
          </div>
        </header>

        <OfflineIndicator />

        <main
          className={`flex-1 min-w-0 min-h-0 ${
            view === 'agent'
              ? 'overflow-hidden'
              : 'overflow-y-auto overflow-x-hidden scroll-touch pb-20 md:pb-0'
          }`}
        >
          {view === 'overview' && (
            <OverviewView
              user={auth.user}
              onNavigate={(v) => navigate(v)}
              onOpenTradeSymbol={(sym) => handleOpenTrade({ symbol: sym })}
              onOpenTrade={handleOpenTrade}
            />
          )}
          {view === 'agent' && (
            <AgentView
              activeSessionId={activeAgentSessionId}
              onActiveSessionIdChange={setActiveAgentSessionId}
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
              onChangeTab={handlePaperTabChange}
              selectedAccountId={selectedPaperAccountId}
              onSelectAccountId={handleSelectPaperAccount}
              prefill={tradePrefill}
              onClearPrefill={() => setTradePrefill(null)}
              onOpenDeepSymbol={handleOpenDeep}
            />
          )}
          {view === 'backtest' && <BacktestView />}
          {view === 'journal' && <JournalView />}
          {view === 'settings' && (
            <SettingsView
              user={auth.user}
              killSwitchEngaged={killSwitchEngaged}
              onKillSwitchChange={setKillSwitchEngaged}
              onUserRefresh={checkSession}
              onLogout={() => void handleLogout()}
            />
          )}
        </main>

        {/* Mobile Secondary Bottom Sheet */}
        {moreOpen && (
          <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/55">
            <div
              className="flex-1"
              onClick={() => setMoreOpen(false)}
              aria-hidden="true"
            />
            <div className="rounded-t-2xl bg-[#11161D] border-t border-white/12 p-4 pb-safe space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-white/8">
                <span className="text-xs font-semibold text-slate-300">More Workspaces</span>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  aria-label="Close menu"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1">
                {MOBILE_DRAWER_ITEMS.map((id) => {
                  const item = NAV_ITEMS.find((n) => n.id === id)!;
                  const Icon = item.icon;
                  const active = view === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigate(id)}
                      className={`h-16 rounded-xl border flex flex-col items-center justify-center gap-1.5 text-xs font-medium cursor-pointer ${
                        active
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#0A0D12] border-white/10 text-slate-300'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Persistent Mobile Bottom Navigation */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden shrink-0 border-t border-white/[0.08] bg-[#0F141C] pb-safe z-40"
        >
          <div className="grid grid-cols-5 h-14">
            {MOBILE_PRIMARY.map((id) => {
              const item = NAV_ITEMS.find((n) => n.id === id)!;
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    active ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.mobileLabel}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMoreOpen(!moreOpen)}
              aria-expanded={moreOpen}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                moreActive || moreOpen ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              <Menu className="h-4 w-4" />
              <span>More</span>
            </button>
          </div>
        </nav>
      </div>

      {exitToast && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#171E27] border border-white/15 text-xs text-slate-100 shadow-lg whitespace-nowrap"
        >
          Press back again to exit
        </div>
      )}
    </div>
  );
}
