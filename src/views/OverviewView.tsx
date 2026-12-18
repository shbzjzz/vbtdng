import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Calendar,
  ChevronDown,
  ChevronUp,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import {
  api,
  fmtDrawdownPct,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtRelativeTime,
  fmtTimestamp,
  getTimeZoneShortLabel,
} from '../lib/api';
import { subscribePortfolioChanged } from '../lib/events';
import { buildPositionChartLevels, formatDisplaySymbol } from '../lib/ticket';
import {
  checkPositionReconciliationUi,
  PositionAuditRepairModal,
} from '../components/PositionAuditRepairModal';
import type { TradePrefill } from './AgentView';
import type {
  AppView,
  AuthUser,
  EconomicEventItem,
  GlobalKillSwitchState,
  JournalEntry,
  MacroOverview,
  PaperAccount,
  RiskDashboardSummary,
} from '../lib/types';

interface OverviewViewProps {
  user?: AuthUser | null;
  onNavigate: (view: AppView) => void;
  onOpenTradeSymbol: (symbol: string) => void;
  onOpenTrade?: (prefill: TradePrefill) => void;
}

const SELECTED_ACCOUNT_KEY = 'vibe_selected_paper_account';
const HOME_SCOPE_KEY = 'vibe_home_account_scope';

function readStoredAccountId(): string {
  try {
    return window.localStorage.getItem(SELECTED_ACCOUNT_KEY) || '';
  } catch {
    return '';
  }
}

function readStoredHomeScope(): string {
  try {
    const scope = window.localStorage.getItem(HOME_SCOPE_KEY);
    if (scope === 'all') return 'all';
    return window.localStorage.getItem(SELECTED_ACCOUNT_KEY) || '';
  } catch {
    return '';
  }
}

export function OverviewView({
  user,
  onNavigate,
  onOpenTradeSymbol,
  onOpenTrade,
}: OverviewViewProps) {
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [selectedScope, setSelectedScope] = useState<string>(() => readStoredHomeScope());
  const [risk, setRisk] = useState<RiskDashboardSummary | null>(null);
  const [riskMode, setRiskMode] = useState<'mt5_free' | 'strict'>('mt5_free');
  const [killSwitch, setKillSwitch] = useState<GlobalKillSwitchState | null>(null);
  const [personalPause, setPersonalPause] = useState<{ paused: boolean; pausedAt: string | null } | null>(null);
  const [recentJournal, setRecentJournal] = useState<JournalEntry[]>([]);
  const [calendar, setCalendar] = useState<EconomicEventItem[]>([]);
  const [calendarTotalLoaded, setCalendarTotalLoaded] = useState<number | null>(null);
  const [fearGreed, setFearGreed] = useState<MacroOverview['fearGreed']>(null);
  const [macroLoaded, setMacroLoaded] = useState(false);
  const [macroAsOf, setMacroAsOf] = useState<string | null>(null);
  const [sessionSummary, setSessionSummary] = useState<MacroOverview['sessionSummary']>(undefined);
  const [calCurrency, setCalCurrency] = useState('');
  const [calImpact, setCalImpact] = useState('');
  const [showRiskDetails, setShowRiskDetails] = useState(false);
  const [showProtective, setShowProtective] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [auditTarget, setAuditTarget] = useState<{ accountId: string; symbol: string } | null>(null);
  const [dismissInviteNotice, setDismissInviteNotice] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('vibe_invite_notice_dismissed') === '1';
    } catch {
      return false;
    }
  });

  const loadPortfolio = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [port, macro] = await Promise.all([
        api.portfolioOverview(),
        api
          .macroOverview({
            currency: calCurrency || undefined,
            impact: calImpact || undefined,
            hours: 168,
          })
          .catch(() => null),
      ]);
      const accs = port.accounts || [];
      setAccounts(accs);
      setRisk(port.risk || null);
      setRiskMode(port.riskMode ?? port.risk?.riskMode ?? 'mt5_free');
      setKillSwitch(port.killSwitch || null);
      setPersonalPause(port.personalPause || null);
      setRecentJournal(port.recentJournal || []);

      // Resolve selected scope: preserve 'all' if explicitly chosen, otherwise prefer last-used paper account
      setSelectedScope((prev) => {
        if (prev === 'all') return 'all';
        if (prev && accs.some((a) => a.id === prev)) return prev;
        const storedPaper = readStoredAccountId();
        if (storedPaper && accs.some((a) => a.id === storedPaper)) return storedPaper;
        return accs[0]?.id ?? '';
      });

      if (macro) {
        setCalendar(macro.calendar || []);
        setCalendarTotalLoaded(macro.calendarTotalLoaded ?? null);
        setFearGreed(macro.fearGreed ?? null);
        setMacroAsOf(macro.asOf ?? null);
        setSessionSummary(macro.sessionSummary);
        setMacroLoaded(true);
      }
      setHasLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [calCurrency, calImpact]);

  useEffect(() => {
    void loadPortfolio();
  }, [loadPortfolio]);

  useEffect(() => {
    return subscribePortfolioChanged(() => {
      void loadPortfolio();
    });
  }, [loadPortfolio]);

  const handleScopeChange = (nextScope: string) => {
    setSelectedScope(nextScope);
    try {
      window.localStorage.setItem(HOME_SCOPE_KEY, nextScope);
      if (nextScope && nextScope !== 'all') {
        window.localStorage.setItem(SELECTED_ACCOUNT_KEY, nextScope);
      }
    } catch {
      // ignore storage errors
    }
  };

  const isAggregate = selectedScope === 'all';
  const activeAccount = useMemo(
    () => (isAggregate ? null : accounts.find((a) => a.id === selectedScope) ?? accounts[0] ?? null),
    [accounts, isAggregate, selectedScope],
  );
  const scopedAccounts = useMemo(
    () => (isAggregate ? accounts : activeAccount ? [activeAccount] : []),
    [accounts, activeAccount, isAggregate],
  );

  // Scoped metrics (account-specific by default, aggregate only when explicitly selected)
  const scopedMetrics = useMemo(() => {
    if (!hasLoaded || !risk) return null;
    if (isAggregate || !activeAccount) {
      return {
        scopeLabel: 'All accounts (aggregate)',
        balanceLabel: 'All Accounts Balance',
        nav: risk.totalNav,
        cash: risk.totalCash,
        pnlUsd: risk.dailyPnlUsd,
        pnlPct: risk.dailyPnlPct,
        pnlSublabel: `${fmtPct(risk.dailyPnlPct)} today (all accounts)`,
        pnlTitle: "Today's P&L (All)",
        openPositionsCount: risk.openPositionsCount,
        marginStatus: risk.marginStatus,
        marginLevelPct: risk.marginLevelPct,
        marginUsedUsd: risk.marginUsedUsd,
        drawdownPct: risk.drawdownPct,
        leverage: risk.leverage,
        totalExposureUsd: risk.totalExposureUsd,
      };
    }

    const nav = activeAccount.equity ?? activeAccount.nav;
    const cash = activeAccount.cash;
    const totalPnl = activeAccount.totalPnl ?? nav - activeAccount.startingCash;
    const totalPnlPct =
      activeAccount.startingCash > 0 ? (totalPnl / activeAccount.startingCash) * 100 : 0;
    const exposure = (activeAccount.positions ?? []).reduce(
      (s, p) => s + Math.abs(p.marketValue ?? p.qty * p.lastPrice),
      0,
    );
    const marginUsed = activeAccount.marginUsed ?? 0;
    const marginLevel = activeAccount.marginLevelPct ?? null;
    const stopOut = activeAccount.brokerProfile?.stopOutPct ?? 50;
    const marginStatus: 'healthy' | 'warning' | 'stop_out' =
      marginLevel != null && marginLevel <= stopOut
        ? 'stop_out'
        : marginLevel != null && marginLevel <= 150
          ? 'warning'
          : 'healthy';
    const peak = Math.max(activeAccount.startingCash, nav);
    const drawdownPct = peak > 0 ? Math.max(0, ((peak - nav) / peak) * 100) : 0;
    const leverage = nav > 0 ? exposure / nav : 0;

    return {
      scopeLabel: activeAccount.name,
      balanceLabel: `${activeAccount.name} Balance`,
      nav,
      cash,
      pnlUsd: totalPnl,
      pnlPct: totalPnlPct,
      pnlSublabel: `${fmtPct(totalPnlPct)} total · ${activeAccount.name}`,
      pnlTitle: 'Account P&L',
      openPositionsCount: (activeAccount.positions ?? []).length,
      marginStatus,
      marginLevelPct: marginLevel,
      marginUsedUsd: marginUsed,
      drawdownPct,
      leverage,
      totalExposureUsd: exposure,
    };
  }, [activeAccount, hasLoaded, isAggregate, risk]);

  const activeProtective = useMemo(
    () =>
      scopedAccounts.flatMap((a) =>
        (a.protectiveOrders ?? [])
          .filter((po) => po.status === 'active')
          .map((po) => ({ ...po, accountName: a.name })),
      ),
    [scopedAccounts],
  );

  // Build detailed position rows with direction, qty, entry, SL, TP, split tranches, exposure %
  const positionRows = useMemo(() => {
    const maxSymPct = risk?.limits.maxSymbolExposurePct ?? 25;
    // ONE shared equity denominator for both Home position rows AND Home risk alert banner.
    const denomNav = Math.max(
      1,
      scopedMetrics?.nav ??
        (isAggregate
          ? risk?.totalNav ?? 1
          : activeAccount?.equity ?? activeAccount?.nav ?? 1),
    );

    return scopedAccounts.flatMap((acc) => {
      return (acc.positions ?? []).map((p) => {
        const levels = buildPositionChartLevels({
          symbol: p.symbol,
          entryPrice: p.avgCost,
          protectiveOrders: acc.protectiveOrders,
        });
        const notional = Math.abs(p.marketValue ?? p.qty * p.lastPrice);
        const exposurePct = denomNav > 0 ? (notional / denomNav) * 100 : 0;
        const side: 'buy' | 'sell' = p.qty >= 0 ? 'buy' : 'sell';
        const recon = checkPositionReconciliationUi(p);
        return {
          key: `${acc.id}:${p.symbol}`,
          accountId: acc.id,
          accountName: acc.name,
          symbol: p.symbol,
          side,
          qty: Math.abs(p.qty),
          entryPrice: p.avgCost,
          markPrice: p.lastPrice,
          notionalUsd: notional,
          unrealizedPnl: p.unrealizedPnl,
          exposurePct,
          breached: exposurePct > maxSymPct + 0.05,
          stopLoss: levels.stopLoss ?? null,
          takeProfit: levels.takeProfit ?? null,
          tranches: levels.tranches,
          reconciliation: recon,
        };
      });
    });
  }, [activeAccount, isAggregate, risk, scopedAccounts, scopedMetrics?.nav]);

  // Compute scoped risk banner alerts using the EXACT same equity denominator as positionRows.
  const scopedBreaches = useMemo(() => {
    if (!risk || !scopedMetrics) return [];
    const maxSymPct = risk.limits.maxSymbolExposurePct ?? 25;
    const denomNav = Math.max(1, scopedMetrics.nav ?? risk.totalNav ?? 1);
    const modeTag =
      riskMode === 'mt5_free'
        ? 'advisory only — MT5 Free Mode'
        : 'hard-blocked — Strict Mode';
    const out: string[] = [];

    if ((scopedMetrics.drawdownPct ?? 0) >= risk.limits.maxDrawdownPct) {
      out.push(
        `Max drawdown limit exceeded (${(scopedMetrics.drawdownPct ?? 0).toFixed(2)}% vs ${risk.limits.maxDrawdownPct}% limit · ${modeTag})`,
      );
    }
    if ((scopedMetrics.openPositionsCount ?? 0) > risk.limits.maxOpenPositions) {
      out.push(
        `Open positions (${scopedMetrics.openPositionsCount}) exceed max (${risk.limits.maxOpenPositions} · ${modeTag})`,
      );
    }
    if ((scopedMetrics.leverage ?? 0) > risk.limits.maxLeverage) {
      out.push(
        `Portfolio leverage (${(scopedMetrics.leverage ?? 0).toFixed(2)}x) exceeds max (${risk.limits.maxLeverage}x · ${modeTag})`,
      );
    }

    // Aggregate per-symbol notional within the active scope using the same equity denominator
    const symNotional = new Map<string, number>();
    for (const r of positionRows) {
      symNotional.set(r.symbol, (symNotional.get(r.symbol) ?? 0) + r.notionalUsd);
    }
    for (const [sym, notional] of symNotional.entries()) {
      const pct = denomNav > 0 ? (notional / denomNav) * 100 : 0;
      if (pct > maxSymPct + 0.05) {
        out.push(
          `Symbol exposure ${riskMode === 'mt5_free' ? 'advisory' : 'breach'}: ${formatDisplaySymbol(sym)} is ${pct.toFixed(1)}% of equity vs ${maxSymPct}% cap (${modeTag})`,
        );
      }
    }

    if (scopedMetrics.marginStatus === 'warning') {
      out.push(`Margin Call warning: margin level ${scopedMetrics.marginLevelPct?.toFixed(1)}% (<100%)`);
    } else if (scopedMetrics.marginStatus === 'stop_out') {
      out.push(`Stop-Out threshold breached: margin level ${scopedMetrics.marginLevelPct?.toFixed(1)}% (<50%)`);
    }
    return out;
  }, [positionRows, risk, riskMode, scopedMetrics]);

  const unprotectedPositions = useMemo(
    () => positionRows.filter((r) => r.stopLoss == null && r.takeProfit == null),
    [positionRows],
  );

  const scopedJournal = useMemo(() => {
    if (isAggregate || !activeAccount) return recentJournal;
    const filtered = recentJournal.filter((j) => !j.accountId || j.accountId === activeAccount.id);
    return filtered;
  }, [activeAccount, isAggregate, recentJournal]);

  const nextEvent = calendar[0] ?? null;
  const openPositionChart = (item: (typeof positionRows)[number]) => {
    if (item.accountId) {
      try {
        window.localStorage.setItem(SELECTED_ACCOUNT_KEY, item.accountId);
      } catch {
        // ignore
      }
    }
    if (onOpenTrade) {
      onOpenTrade({
        symbol: item.symbol,
        accountId: item.accountId,
        side: item.side,
        entry: item.entryPrice,
        stopLoss: item.stopLoss ?? undefined,
        takeProfit: item.takeProfit ?? undefined,
        tranches: item.tranches,
      });
    } else {
      onOpenTradeSymbol(item.symbol);
    }
  };

  const isInitialLoading = loading && !hasLoaded;
  const loadFailedWithoutData = Boolean(error) && !hasLoaded;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-10 space-y-6">
      {/* Important Safety Notices */}
      {killSwitch?.engaged && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
            <span>
              <strong>Trading is currently paused</strong>
              {killSwitch.reason ? ` — ${killSwitch.reason}` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="text-xs font-semibold text-rose-300 hover:text-rose-200 underline cursor-pointer"
          >
            Resume in Settings
          </button>
        </div>
      )}

      {personalPause?.paused && !killSwitch?.engaged && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-200">
            <PauseCircle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>Your personal trading pause is on — new paper orders are blocked.</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="text-xs font-semibold text-amber-300 hover:text-amber-200 underline cursor-pointer"
          >
            Resume in Settings
          </button>
        </div>
      )}

      {user?.invitedByInvite && user.inviteOutcome && !dismissInviteNotice && (
        <div className="rounded-xl bg-sky-500/10 border border-sky-500/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-sky-200">{user.inviteOutcome}</div>
          <button
            type="button"
            onClick={() => {
              setDismissInviteNotice(true);
              try {
                window.localStorage.setItem('vibe_invite_notice_dismissed', '1');
              } catch {
                // ignore
              }
            }}
            className="text-xs font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {scopedBreaches.length > 0 && (
        <div
          className={`rounded-xl px-4 py-3 space-y-1 border ${
            riskMode === 'mt5_free'
              ? 'bg-amber-500/10 border-amber-500/30'
              : 'bg-rose-500/10 border-rose-500/30'
          }`}
        >
          <div
            className={`flex items-center justify-between gap-2 text-xs font-semibold ${
              riskMode === 'mt5_free' ? 'text-amber-300' : 'text-rose-300'
            }`}
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {riskMode === 'mt5_free'
                  ? 'Risk advisories (MT5 Free Mode — non-blocking)'
                  : 'Risk limits breached (Strict Mode — new risk blocked)'}
              </span>
            </span>
          </div>
          {scopedBreaches.map((b, i) => (
            <div
              key={i}
              className={`text-xs pl-6 ${
                riskMode === 'mt5_free' ? 'text-amber-200/90' : 'text-rose-200/90'
              }`}
            >
              {b}
            </div>
          ))}
        </div>
      )}

      {/* Clean Welcome, Account Selector & Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h2 className="text-xl sm:text-2xl font-semibold text-slate-50 tracking-tight">
            {user?.username ? `Welcome back, ${user.username}` : 'Your Trading Overview'}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
            {isInitialLoading ? (
              <span>Loading your paper accounts and live positions...</span>
            ) : loadFailedWithoutData ? (
              <span className="text-rose-300">Could not load account data</span>
            ) : (
              <>
                <label className="inline-flex items-center gap-2 text-xs text-slate-400">
                  <span>Account:</span>
                  <select
                    aria-label="Home account scope"
                    value={isAggregate ? 'all' : activeAccount?.id ?? ''}
                    onChange={(e) => handleScopeChange(e.target.value)}
                    className="h-8 px-2.5 rounded-lg bg-[#121821] border border-white/12 text-xs font-medium text-slate-100 cursor-pointer"
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmtMoney(a.equity ?? a.nav)})
                      </option>
                    ))}
                    {accounts.length > 1 && (
                      <option value="all">All accounts (aggregate)</option>
                    )}
                  </select>
                </label>
                <span className="text-xs text-slate-500">
                  · {accounts.length} paper account{accounts.length === 1 ? '' : 's'}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('signals')}
            className="h-9 px-3.5 rounded-lg bg-[#121821] border border-white/10 hover:border-white/20 text-xs font-medium text-slate-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            <Activity className="h-3.5 w-3.5 text-emerald-400" />
            <span>Find Signals</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('agent')}
            className="h-9 px-3.5 rounded-lg bg-[#121821] border border-white/10 hover:border-white/20 text-xs font-medium text-slate-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            <Bot className="h-3.5 w-3.5 text-sky-400" />
            <span>Ask Assistant</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('paper')}
            className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            <Wallet className="h-3.5 w-3.5" />
            <span>Open Chart &amp; Trade</span>
          </button>
          <button
            type="button"
            onClick={() => void loadPortfolio()}
            disabled={loading}
            aria-label="Refresh overview"
            className="h-9 w-9 rounded-lg bg-[#121821] border border-white/10 hover:border-white/20 text-slate-300 inline-flex items-center justify-center cursor-pointer transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadPortfolio()}
            disabled={loading}
            className="h-8 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* 4 Clean Primary Metrics — Loading Skeletons (never flash $0.00 / 0 positions!) */}
      {isInitialLoading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="Loading account summary">
          {['Account Balance', 'Account P&L', 'Open Positions', 'Account Health'].map((label) => (
            <div key={label} className="rounded-xl bg-[#121821] border border-white/[0.07] p-4 space-y-2 animate-pulse">
              <div className="text-xs text-slate-400">{label}</div>
              <div className="h-7 w-28 rounded bg-white/[0.08]" />
              <div className="h-3.5 w-20 rounded bg-white/[0.05]" />
            </div>
          ))}
        </div>
      ) : scopedMetrics && risk ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-4">
              <div className="text-xs text-slate-400 truncate" title={scopedMetrics.balanceLabel}>
                {scopedMetrics.balanceLabel}
              </div>
              <div className="font-mono-num text-xl font-semibold text-slate-50 mt-1.5">
                {fmtMoney(scopedMetrics.nav)}
              </div>
              <div className="text-xs text-slate-500 mt-1 font-mono-num">
                Cash {fmtMoney(scopedMetrics.cash)}
              </div>
            </div>

            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-4">
              <div className="text-xs text-slate-400">{scopedMetrics.pnlTitle}</div>
              <div
                className={`font-mono-num text-xl font-semibold mt-1.5 ${
                  scopedMetrics.pnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {fmtMoney(scopedMetrics.pnlUsd)}
              </div>
              <div className="text-xs text-slate-500 mt-1 font-mono-num truncate">
                {scopedMetrics.pnlSublabel}
              </div>
            </div>

            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-4">
              <div className="text-xs text-slate-400">Open Positions</div>
              <div className="font-mono-num text-xl font-semibold text-slate-50 mt-1.5">
                {scopedMetrics.openPositionsCount}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {activeProtective.length} SL/TP trigger{activeProtective.length === 1 ? '' : 's'} active
              </div>
            </div>

            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-4">
              <div className="text-xs text-slate-400">Account Health</div>
              <div
                className={`font-mono-num text-xl font-semibold mt-1.5 ${
                  scopedMetrics.marginStatus === 'stop_out'
                    ? 'text-rose-400'
                    : scopedMetrics.marginStatus === 'warning'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              >
                {scopedMetrics.marginStatus === 'stop_out'
                  ? 'Critical'
                  : scopedMetrics.marginStatus === 'warning'
                    ? 'Watch Margin'
                    : 'Healthy'}
              </div>
              <div className="text-xs text-slate-500 mt-1 font-mono-num">
                {scopedMetrics.marginLevelPct != null
                  ? `Margin ${scopedMetrics.marginLevelPct.toFixed(0)}%`
                  : `Drawdown ${fmtDrawdownPct(scopedMetrics.drawdownPct)}`}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowRiskDetails((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer px-1"
          >
            {showRiskDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{showRiskDetails ? 'Hide margin & risk limits' : 'Show margin, leverage & drawdown details'}</span>
          </button>

          {showRiskDetails && (
            <div className="rounded-xl bg-[#121821] border border-white/[0.07] px-4 py-3 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-slate-500">Drawdown</div>
                <div className="font-mono-num text-slate-100 mt-0.5">
                  {fmtDrawdownPct(scopedMetrics.drawdownPct)} / {risk.limits.maxDrawdownPct}% limit
                </div>
              </div>
              <div>
                <div className="text-slate-500">Margin Used</div>
                <div className="font-mono-num text-slate-100 mt-0.5">
                  {fmtMoney(scopedMetrics.marginUsedUsd)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Leverage</div>
                <div className="font-mono-num text-slate-100 mt-0.5">
                  {scopedMetrics.leverage.toFixed(2)}x / {risk.limits.maxLeverage}x max
                </div>
              </div>
              <div>
                <div className="text-slate-500">Total Exposure</div>
                <div className="font-mono-num text-slate-100 mt-0.5">
                  {fmtMoney(scopedMetrics.totalExposureUsd)}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Open Positions & SL/TP */}
        <div className="lg:col-span-7 space-y-5">
          <section className="rounded-xl bg-[#121821] border border-white/[0.07] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-100">
                  Open Positions
                  {hasLoaded && scopedMetrics ? (
                    <span className="text-xs font-normal text-slate-400 ml-1.5">
                      · {scopedMetrics.scopeLabel}
                    </span>
                  ) : null}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('paper')}
                className="text-xs font-medium text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>Manage in Paper Trade</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {hasLoaded && unprotectedPositions.length > 0 && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-xs text-amber-200">
                Missing Stop Loss / Take Profit on:{' '}
                <strong>
                  {unprotectedPositions.map((u) => formatDisplaySymbol(u.symbol)).join(', ')}
                </strong>
              </div>
            )}

            {isInitialLoading ? (
              <div className="space-y-3 py-2 animate-pulse" aria-label="Loading open positions">
                {[0, 1].map((idx) => (
                  <div key={idx} className="flex items-center justify-between gap-3 py-2">
                    <div className="space-y-1.5">
                      <div className="h-4 w-32 rounded bg-white/[0.08]" />
                      <div className="h-3 w-44 rounded bg-white/[0.05]" />
                    </div>
                    <div className="h-5 w-20 rounded bg-white/[0.08]" />
                  </div>
                ))}
              </div>
            ) : loadFailedWithoutData ? (
              <div className="py-6 text-center space-y-2.5">
                <p className="text-sm text-rose-300">Could not load open positions</p>
                <p className="text-xs text-slate-400">{error}</p>
                <button
                  type="button"
                  onClick={() => void loadPortfolio()}
                  className="h-8 px-3.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : positionRows.length === 0 ? (
              <div className="py-8 text-center space-y-2.5">
                <p className="text-sm text-slate-300">
                  No open paper positions{activeAccount && !isAggregate ? ` in ${activeAccount.name}` : ''}
                </p>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Scan for high-grade setups in Signals or open a chart to place your first simulated trade.
                </p>
                <div className="pt-1 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('signals')}
                    className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    Scan Signals
                  </button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {positionRows.map((item) => {
                  const displaySym = formatDisplaySymbol(item.symbol);
                  const isBuy = item.side === 'buy';
                  return (
                    <div
                      key={item.key}
                      className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <button
                            type="button"
                            onClick={() => openPositionChart(item)}
                            title={item.symbol}
                            className="text-sm font-semibold text-slate-100 hover:text-emerald-400 cursor-pointer whitespace-nowrap"
                          >
                            {displaySym}
                          </button>
                          <span
                            className={`text-[11px] font-semibold uppercase whitespace-nowrap ${
                              isBuy ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {isBuy ? 'BUY' : 'SELL'}
                          </span>
                          <span className="text-xs text-slate-300 font-mono-num whitespace-nowrap">
                            {fmtQty(item.qty, item.symbol)}
                          </span>
                          {isAggregate && (
                            <span className="text-[11px] text-slate-500 whitespace-nowrap">
                              · {item.accountName}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400 font-mono-num">
                          <span className="whitespace-nowrap">
                            Entry {fmtPrice(item.entryPrice, item.symbol)}
                          </span>
                          {item.tranches.length > 2 ? (
                            item.tranches.map((t, ti) => (
                              <span key={`${t.label}-${ti}`} className="whitespace-nowrap">
                                {t.label}{' '}
                                <span className={t.kind === 'tp' ? 'text-emerald-400' : 'text-rose-400'}>
                                  {fmtPrice(t.price, item.symbol)}
                                </span>
                              </span>
                            ))
                          ) : (
                            <>
                              <span className="whitespace-nowrap">
                                SL{' '}
                                <span className={item.stopLoss != null ? 'text-rose-400' : 'text-amber-300'}>
                                  {item.stopLoss != null ? fmtPrice(item.stopLoss, item.symbol) : 'None'}
                                </span>
                              </span>
                              <span className="whitespace-nowrap">
                                TP{' '}
                                <span className={item.takeProfit != null ? 'text-emerald-400' : 'text-slate-500'}>
                                  {item.takeProfit != null ? fmtPrice(item.takeProfit, item.symbol) : 'None'}
                                </span>
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 font-mono-num">
                          <span className="whitespace-nowrap">Size {fmtMoney(item.notionalUsd)}</span>
                          <span className="whitespace-nowrap">
                            · {item.exposurePct.toFixed(1)}% of equity
                          </span>
                          {item.breached && (
                            <span
                              className={`font-medium whitespace-nowrap ${
                                riskMode === 'mt5_free' ? 'text-amber-400' : 'text-rose-400'
                              }`}
                            >
                              · {riskMode === 'mt5_free' ? 'High exposure (advisory)' : 'Over cap (strict)'}
                            </span>
                          )}
                          {item.reconciliation && item.reconciliation.ok && (
                            <span
                              className="font-medium text-emerald-400/85 whitespace-nowrap"
                              title={`Verified: formula ${fmtMoney(item.reconciliation.expectedUnrealizedPnl)} matches shown ${fmtMoney(item.reconciliation.reportedUnrealizedPnl)}`}
                            >
                              · Reconciled ✓
                            </span>
                          )}
                          {item.reconciliation && !item.reconciliation.ok && (
                            <span
                              className="font-semibold text-rose-400 whitespace-nowrap"
                              title={item.reconciliation.message ?? 'Floating P/L mismatch'}
                            >
                              · P/L Mismatch (exp {fmtMoney(item.reconciliation.expectedUnrealizedPnl)} vs shown {fmtMoney(item.reconciliation.reportedUnrealizedPnl)})
                            </span>
                          )}
                          {item.reconciliation?.entryPriceModified && (
                            <span
                              className="font-medium text-amber-300 whitespace-nowrap"
                              title={
                                item.reconciliation.lastEntryEditReason
                                  ? `Audited entry edit: ${item.reconciliation.lastEntryEditReason}`
                                  : 'Entry price repaired via audit log'
                              }
                            >
                              · Entry Edited
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-right font-mono-num shrink-0">
                        <div
                          className={`text-sm font-semibold ${
                            item.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtMoney(item.unrealizedPnl)}
                        </div>
                        <div className="flex items-center justify-end gap-2 mt-0.5">
                          {item.accountId && (
                            <button
                              type="button"
                              onClick={() =>
                                setAuditTarget({
                                  accountId: item.accountId,
                                  symbol: item.symbol,
                                })
                              }
                              className="text-[11px] text-slate-400 hover:text-amber-300 cursor-pointer"
                            >
                              Audit
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openPositionChart(item)}
                            className="text-[11px] text-slate-400 hover:text-emerald-300 cursor-pointer"
                          >
                            View chart
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {hasLoaded && activeProtective.length > 0 && (
              <div className="pt-2 border-t border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setShowProtective((v) => !v)}
                  className="w-full flex items-center justify-between text-xs text-slate-400 hover:text-slate-200 cursor-pointer py-1"
                >
                  <span>Active Stop Loss &amp; Take Profit orders ({activeProtective.length})</span>
                  {showProtective ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {showProtective && (
                  <div className="mt-2 divide-y divide-white/[0.05] text-xs">
                    {activeProtective.map((po) => (
                      <div key={po.id} className="py-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-medium text-slate-100" title={po.symbol}>
                            {formatDisplaySymbol(po.symbol)}
                          </span>
                          <span className="text-slate-400 uppercase">{po.kind.replace('_', ' ')}</span>
                          <span className="text-slate-500 truncate">· {po.accountName}</span>
                        </div>
                        <span className="font-mono-num text-slate-200 shrink-0">
                          {po.side.toUpperCase()} @ {fmtPrice(po.triggerPrice, po.symbol)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right: Recent Trades & Collapsible Market Events */}
        <div className="lg:col-span-5 space-y-5">
          <section className="rounded-xl bg-[#121821] border border-white/[0.07] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Recent Closed Trades</h3>
              <button
                type="button"
                onClick={() => onNavigate('journal')}
                className="text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                Full Journal
              </button>
            </div>
            {isInitialLoading ? (
              <div className="space-y-2.5 py-2 animate-pulse" aria-label="Loading recent trades">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <div className="h-4 w-28 rounded bg-white/[0.07]" />
                    <div className="h-4 w-16 rounded bg-white/[0.07]" />
                  </div>
                ))}
              </div>
            ) : loadFailedWithoutData ? (
              <div className="py-4 text-center space-y-2">
                <p className="text-xs text-rose-300">Could not load recent trades.</p>
                <button
                  type="button"
                  onClick={() => void loadPortfolio()}
                  className="text-xs font-semibold text-rose-200 underline cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : scopedJournal.length === 0 ? (
              <p className="text-xs text-slate-500 py-5 text-center">
                Closed paper trades are logged here automatically.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06] text-xs">
                {scopedJournal.slice(0, 5).map((j) => (
                  <div key={j.id} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-100" title={j.symbol}>
                          {formatDisplaySymbol(j.symbol)}
                        </span>
                        <span className={j.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}>
                          {j.side === 'buy' ? 'Buy' : 'Sell'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {fmtRelativeTime(j.closedAt ?? j.openedAt)}
                      </div>
                    </div>
                    <div className="text-right font-mono-num shrink-0">
                      <div className={(j.pnlUsd ?? 0) >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {j.pnlUsd != null ? fmtMoney(j.pnlUsd) : 'Open'}
                      </div>
                      {j.rMultiple != null && (
                        <div className="text-[11px] text-slate-500">
                          {j.rMultiple >= 0 ? '+' : ''}
                          {j.rMultiple.toFixed(2)}R
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Market Pulse, Session Clock & Collapsible Calendar */}
          <section className="rounded-xl bg-[#121821] border border-white/[0.07] p-5 space-y-3">
            <button
              type="button"
              onClick={() => setShowCalendar((v) => !v)}
              className="w-full flex items-center justify-between gap-2 cursor-pointer text-left"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Calendar className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>Market Mood &amp; Events</span>
                </div>
                <div className="text-xs text-slate-400 mt-1 truncate">
                  {!macroLoaded
                    ? 'Loading sessions & calendar...'
                    : `FX: ${sessionSummary?.label ?? 'Active'}${macroAsOf ? ` (as of ${fmtTimestamp(macroAsOf)})` : ''}`}
                </div>
                <div className="text-xs text-slate-500 mt-0.5 truncate">
                  {fearGreed ? `Crypto Mood: ${fearGreed.value} (${fearGreed.label})` : 'Economic calendar'}
                  {nextEvent ? ` · Next: ${nextEvent.currency ? `${nextEvent.currency} ` : ''}${nextEvent.title}` : ''}
                </div>
              </div>
              {showCalendar ? (
                <ChevronUp className="h-4 w-4 text-slate-400 shrink-0" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
              )}
            </button>

            {showCalendar && (
              <div className="pt-3 border-t border-white/[0.06] space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-400">Timezone: {getTimeZoneShortLabel()}</span>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Filter currency"
                      value={calCurrency}
                      onChange={(e) => setCalCurrency(e.target.value)}
                      className="h-8 px-2 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-200"
                    >
                      <option value="">All CCY</option>
                      {['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY'].map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter impact"
                      value={calImpact}
                      onChange={(e) => setCalImpact(e.target.value)}
                      className="h-8 px-2 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-200"
                    >
                      <option value="">All Impact</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                </div>

                {calendar.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">
                    {calendarTotalLoaded === 0
                      ? 'No upcoming major economic releases in the next 7 days.'
                      : 'No events match this filter.'}
                    {macroAsOf ? ` (Checked ${fmtRelativeTime(macroAsOf)})` : ''}
                  </p>
                ) : (
                  <div className="divide-y divide-white/[0.06] max-h-60 overflow-y-auto scroll-touch">
                    {calendar.slice(0, 10).map((ev, idx) => (
                      <div key={idx} className="py-2 flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {ev.currency && (
                              <span className="font-mono-num font-semibold text-slate-200">
                                {ev.currency}
                              </span>
                            )}
                            <span
                              className={`text-[11px] font-medium ${
                                ev.impact?.toLowerCase().includes('high')
                                  ? 'text-rose-400'
                                  : ev.impact?.toLowerCase().includes('med')
                                    ? 'text-amber-400'
                                    : 'text-slate-400'
                              }`}
                            >
                              {ev.impact || 'Event'}
                            </span>
                          </div>
                          <div className="text-slate-300 mt-0.5 truncate">{ev.title}</div>
                        </div>
                        <div className="text-right font-mono-num text-[11px] text-slate-400 shrink-0">
                          {ev.time ? <div>{fmtTimestamp(ev.time)}</div> : null}
                          {ev.minutesTo != null && (
                            <div className="text-slate-500">
                              {ev.minutesTo <= 0
                                ? 'Now'
                                : ev.minutesTo < 120
                                  ? `in ${ev.minutesTo}m`
                                  : `in ${Math.round(ev.minutesTo / 60)}h`}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
      {auditTarget && (
        <PositionAuditRepairModal
          accountId={auditTarget.accountId}
          symbol={auditTarget.symbol}
          onClose={() => setAuditTarget(null)}
          onRepaired={() => void loadPortfolio()}
        />
      )}
    </div>
  );
}
