import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Calendar,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import {
  api,
  fmtDrawdownPct,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtRelativeTime,
  fmtTimestamp,
  getTimeZoneShortLabel,
} from '../lib/api';
import { subscribePortfolioChanged } from '../lib/events';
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
}

export function OverviewView({ user, onNavigate, onOpenTradeSymbol }: OverviewViewProps) {
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [risk, setRisk] = useState<RiskDashboardSummary | null>(null);
  const [killSwitch, setKillSwitch] = useState<GlobalKillSwitchState | null>(null);
  const [personalPause, setPersonalPause] = useState<{ paused: boolean; pausedAt: string | null } | null>(null);
  const [recentJournal, setRecentJournal] = useState<JournalEntry[]>([]);
  const [calendar, setCalendar] = useState<EconomicEventItem[]>([]);
  const [calendarTotalLoaded, setCalendarTotalLoaded] = useState<number | null>(null);
  const [fearGreed, setFearGreed] = useState<MacroOverview['fearGreed']>(null);
  const [macroAsOf, setMacroAsOf] = useState<string | null>(null);
  const [calCurrency, setCalCurrency] = useState('');
  const [calImpact, setCalImpact] = useState('');
  const [showAllProtective, setShowAllProtective] = useState(false);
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
        api.macroOverview({
          currency: calCurrency || undefined,
          impact: calImpact || undefined,
          hours: 168,
        }),
      ]);
      setAccounts(port.accounts || []);
      setRisk(port.risk || null);
      setKillSwitch(port.killSwitch || null);
      setPersonalPause(port.personalPause || null);
      setRecentJournal(port.recentJournal || []);
      setCalendar(macro.calendar || []);
      setCalendarTotalLoaded(macro.calendarTotalLoaded ?? null);
      setFearGreed(macro.fearGreed ?? null);
      setMacroAsOf(macro.asOf ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
      setHasLoaded(true);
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

  const activeProtective = accounts.flatMap((a) =>
    (a.protectiveOrders ?? []).map((po) => ({ ...po, accountName: a.name })),
  );
  const unprotectedPositions = accounts.flatMap((a) => {
    const protectedSyms = new Set(
      (a.protectiveOrders ?? [])
        .filter((po) => po.status === 'active')
        .map((po) => po.symbol.toUpperCase()),
    );
    return (a.positions ?? [])
      .filter((p) => !protectedSyms.has(p.symbol.toUpperCase()))
      .map((p) => ({ symbol: p.symbol, accountName: a.name }));
  });

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-5">
      {/* Status Banners */}
      {killSwitch?.engaged && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
            <span>
              <strong>Global Trading Kill Switch Engaged</strong>
              {killSwitch.reason ? ` — ${killSwitch.reason}` : ''}
              {killSwitch.engagedByUsername ? ` (by @${killSwitch.engagedByUsername})` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="text-xs font-semibold text-rose-300 underline cursor-pointer"
          >
            Manage in Settings
          </button>
        </div>
      )}

      {personalPause?.paused && !killSwitch?.engaged && (
        <div className="rounded-xl bg-amber-500/12 border border-amber-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-200">
            <PauseCircle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>Personal trading pause is active — new paper orders are blocked until resumed.</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="text-xs font-semibold text-amber-300 underline cursor-pointer"
          >
            Resume in Settings
          </button>
        </div>
      )}

      {user?.invitedByInvite && user.inviteOutcome && !dismissInviteNotice && (
        <div className="rounded-xl bg-sky-500/12 border border-sky-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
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

      {risk && risk.breaches.length > 0 && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Active Risk Breaches</span>
          </div>
          {risk.breaches.map((b, i) => (
            <div key={i} className="text-xs text-rose-200/90 pl-6">
              • {b}
            </div>
          ))}
        </div>
      )}

      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-slate-50">
            Portfolio &amp; Risk Control Center
          </h2>
          <p className="text-xs text-slate-400">
            {!hasLoaded
              ? 'Loading paper accounts, mark-to-market valuations, and risk checks...'
              : `Aggregated across ${accounts.length} paper account${accounts.length === 1 ? '' : 's'} with live mark-to-market & margin checks.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadPortfolio()}
            disabled={loading}
            className="h-9 px-3 rounded-lg bg-[#11161D] border border-white/10 hover:border-white/20 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('paper')}
            className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Trade Terminal</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Top KPI Cards */}
      {risk && (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Total Equity (NAV)</div>
            <div className="font-mono-num text-base font-semibold text-slate-50 mt-1">
              {fmtMoney(risk.totalNav)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              Cash {fmtMoney(risk.totalCash)}
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Daily P&amp;L</div>
            <div
              className={`font-mono-num text-base font-semibold mt-1 ${
                risk.dailyPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtMoney(risk.dailyPnlUsd)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              {fmtPct(risk.dailyPnlPct)} / -{risk.limits.maxDailyLossPct}% cap
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Drawdown</div>
            <div
              className={`font-mono-num text-base font-semibold mt-1 ${
                risk.drawdownPct >= risk.limits.maxDrawdownPct * 0.8 ? 'text-rose-400' : 'text-slate-100'
              }`}
            >
              {fmtDrawdownPct(risk.drawdownPct)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              Limit {risk.limits.maxDrawdownPct}%
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Margin Level</div>
            <div
              className={`font-mono-num text-base font-semibold mt-1 ${
                risk.marginStatus === 'stop_out'
                  ? 'text-rose-400'
                  : risk.marginStatus === 'warning'
                    ? 'text-amber-400'
                    : 'text-emerald-400'
              }`}
            >
              {risk.marginLevelPct != null ? `${risk.marginLevelPct.toFixed(1)}%` : 'No Margin'}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              Used {fmtMoney(risk.marginUsedUsd)} · Equity/Margin (FX 5% / Short 50%)
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Leverage / Exposure</div>
            <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
              {risk.leverage.toFixed(2)}x
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              Max {risk.limits.maxLeverage}x · {fmtMoney(risk.totalExposureUsd)}
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
            <div className="text-[11px] text-slate-400">Open Positions</div>
            <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
              {risk.openPositionsCount} / {risk.limits.maxOpenPositions}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
              {activeProtective.length} SL/TP active
            </div>
          </div>
        </div>
      )}

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Symbol Concentration & Accounts */}
        <div className="lg:col-span-7 space-y-4">
          <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <TrendingUp className="h-4 w-4 text-emerald-400" />
                <span>Exposure Concentration</span>
              </div>
              <span className="text-xs text-slate-400">
                Max per symbol: {risk?.limits.maxSymbolExposurePct ?? 25}%
              </span>
            </div>
            {!risk?.symbolExposure.length ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No open positions across your paper accounts.
              </p>
            ) : (
              <div className="space-y-2.5">
                {risk.symbolExposure.map((item) => {
                  const limit = risk?.limits.maxSymbolExposurePct ?? 25;
                  const breached = Boolean(item.breached) || item.exposurePct > limit;
                  return (
                    <div key={item.symbol} className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenTradeSymbol(item.symbol)}
                            className="font-semibold text-slate-100 hover:text-emerald-400 cursor-pointer"
                          >
                            {item.symbol}
                          </button>
                          {breached && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                              BREACH &gt; {limit}%
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 font-mono-num">
                          <span className="text-slate-400">{fmtMoney(item.notionalUsd)} notional</span>
                          <span className={breached ? 'text-rose-400 font-semibold' : 'text-slate-200'}>
                            {item.exposurePct.toFixed(1)}%
                          </span>
                          <span className={item.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {fmtMoney(item.unrealizedPnl)}
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#0A0D12] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            breached ? 'bg-rose-500' : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.min(100, item.exposurePct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Active SL / TP / Trailing Orders</h3>
              <button
                type="button"
                onClick={() => onNavigate('paper')}
                className="text-xs text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                Manage in Paper
              </button>
            </div>
            {unprotectedPositions.length > 0 && (
              <div className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-3 py-2 text-xs text-amber-200">
                Unprotected open position{unprotectedPositions.length === 1 ? '' : 's'} without active SL/TP:{' '}
                <strong>{unprotectedPositions.map((u) => `${u.symbol} (${u.accountName})`).join(', ')}</strong>
              </div>
            )}
            {!hasLoaded ? (
              <p className="text-xs text-slate-500 py-3 text-center">Loading protective orders...</p>
            ) : activeProtective.length === 0 ? (
              <p className="text-xs text-slate-500 py-3 text-center">
                No active protective triggers attached.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="divide-y divide-white/6 text-xs">
                  {(showAllProtective ? activeProtective : activeProtective.slice(0, 8)).map((po) => (
                    <div key={po.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold text-slate-100">{po.symbol}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#0A0D12] border border-white/10 font-mono-num text-[10px] uppercase text-slate-300">
                          {po.kind.replace('_', ' ')}
                        </span>
                        <span className="text-slate-500 truncate">{po.accountName}</span>
                      </div>
                      <span className="font-mono-num text-slate-200 shrink-0">
                        {po.side.toUpperCase()} @ {fmtPrice(po.triggerPrice, po.symbol)}
                      </span>
                    </div>
                  ))}
                </div>
                {activeProtective.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllProtective((v) => !v)}
                    className="w-full py-1.5 rounded-lg bg-[#0A0D12] border border-white/8 text-[11px] text-slate-300 hover:text-emerald-300 cursor-pointer"
                  >
                    {showAllProtective
                      ? 'Show fewer'
                      : `Show all ${activeProtective.length} active SL/TP orders`}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Filtered Economic Calendar + Recent Journal */}
        <div className="lg:col-span-5 space-y-4">
          <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Calendar className="h-4 w-4 text-amber-400" />
                <span>Economic Calendar</span>
                <span className="text-[10px] font-mono-num text-slate-500">({getTimeZoneShortLabel()})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Filter currency"
                  value={calCurrency}
                  onChange={(e) => setCalCurrency(e.target.value)}
                  className="h-8 px-2 rounded-lg bg-[#0A0D12] border border-white/10 text-xs text-slate-200"
                >
                  <option value="">All CCY</option>
                  {['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter impact"
                  value={calImpact}
                  onChange={(e) => setCalImpact(e.target.value)}
                  className="h-8 px-2 rounded-lg bg-[#0A0D12] border border-white/10 text-xs text-slate-200"
                >
                  <option value="">All Impact</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>
            </div>

            {fearGreed && (
              <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-300">
                  Crypto Fear &amp; Greed:{' '}
                  <strong className="font-mono-num text-slate-100">
                    {fearGreed.value} ({fearGreed.label})
                  </strong>
                </span>
                <span className="text-slate-500">
                  {fearGreed.source || 'alternative.me'}
                  {fearGreed.updatedAt || macroAsOf
                    ? ` · ${fmtRelativeTime(fearGreed.updatedAt ?? macroAsOf)}`
                    : ''}
                </span>
              </div>
            )}

            {calendar.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center space-y-1">
                <p>
                  {calendarTotalLoaded === 0
                    ? 'No upcoming macro releases in the next 7 days (weekend / market holiday or calendar feed quiet).'
                    : 'No upcoming macro events match the current currency/impact filter.'}
                </p>
                {macroAsOf && (
                  <p className="text-[11px] text-slate-600">
                    Checked {fmtRelativeTime(macroAsOf)}
                  </p>
                )}
              </div>
            ) : (
              <div className="divide-y divide-white/6 max-h-64 overflow-y-auto scroll-touch">
                {calendar.slice(0, 12).map((ev, idx) => (
                  <div key={idx} className="py-2 flex items-start justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {ev.currency && (
                          <span className="font-mono-num font-semibold text-slate-200">
                            {ev.currency}
                          </span>
                        )}
                        <span
                          className={`text-[10px] font-semibold uppercase ${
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
                        <div className="text-[10px] text-slate-500">
                          {ev.minutesTo <= 0 ? 'Now' : ev.minutesTo < 120 ? `in ${ev.minutesTo}m` : `in ${Math.round(ev.minutesTo / 60)}h`}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <BookOpen className="h-4 w-4 text-sky-400" />
                <span>Recent Journal Trades</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('journal')}
                className="text-xs text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                Open Journal
              </button>
            </div>
            {recentJournal.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Closed paper trades are logged automatically to your journal.
              </p>
            ) : (
              <div className="divide-y divide-white/6 text-xs">
                {recentJournal.slice(0, 6).map((j) => (
                  <div key={j.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-slate-100">{j.symbol}</span>{' '}
                      <span className={j.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}>
                        {j.side.toUpperCase()}
                      </span>
                      <div className="text-[11px] text-slate-500">
                        {j.strategyTag || j.sessionLabel || 'Trade'} ·{' '}
                        {fmtRelativeTime(j.closedAt ?? j.openedAt)}
                      </div>
                    </div>
                    <div className="text-right font-mono-num">
                      <div className={(j.pnlUsd ?? 0) >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {j.pnlUsd != null ? fmtMoney(j.pnlUsd) : 'Open'}
                      </div>
                      {j.rMultiple != null && (
                        <div className="text-[11px] text-slate-400">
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
        </div>
      </div>
    </div>
  );
}
