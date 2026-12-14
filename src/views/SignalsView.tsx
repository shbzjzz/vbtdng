import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BarChart3,
  Clock,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { api, fmtPrice, fmtRelativeTime, fmtTimestamp } from '../lib/api';
import type {
  Grade,
  MacroOverview,
  QuoteData,
  ScanTask,
  SentimentData,
  SignalCandidate,
  SignalStats,
  VerifyResult,
} from '../lib/types';
import type { TradePrefill } from './AgentView';

interface SignalsViewProps {
  initialDeepSymbol?: string | null;
  onClearInitialDeep?: () => void;
  onOpenTrade: (prefill: TradePrefill) => void;
}

type SignalSubTab = 'scanner' | 'deep' | 'ledger' | 'tasks';

const GRADES: Grade[] = ['A', 'B', 'C', 'D'];

const GRADE_DESCRIPTIONS: Record<Grade, string> = {
  A: 'Primary High-Conviction',
  B: 'Qualified Setups',
  C: 'Developing / Reduced Size',
  D: 'Early Watch / Caution',
};

function gradeStyle(g: Grade): string {
  if (g === 'A') return 'text-emerald-400 border-emerald-500/35 bg-emerald-500/10';
  if (g === 'B') return 'text-sky-400 border-sky-500/35 bg-sky-500/10';
  if (g === 'C') return 'text-amber-400 border-amber-500/35 bg-amber-500/10';
  return 'text-orange-400 border-orange-500/35 bg-orange-500/10';
}

function formatRegime(regime?: string | null): string | null {
  if (!regime) return null;
  return regime
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function isSignalStale(s: SignalCandidate): boolean {
  return Boolean(
    s.dataQuality?.stale ||
      /stale/i.test(String(s.blockedBy ?? s.dataQuality?.blockedBy ?? '')),
  );
}

function isMarketClosed(s: SignalCandidate): boolean {
  return Boolean(
    s.dataQuality?.marketOpen === false ||
      /market closed/i.test(String(s.dataQuality?.staleReason ?? s.blockedBy ?? s.dataQuality?.blockedBy ?? '')),
  );
}

function isWatchlistOnly(s: SignalCandidate): boolean {
  return (
    s.grade === 'C' ||
    s.grade === 'D' ||
    Boolean(s.watchOnly) ||
    Boolean(s.blockedBy || s.dataQuality?.blockedBy) ||
    isSignalStale(s) ||
    isMarketClosed(s) ||
    (s.status != null && s.status !== 'open') ||
    (s.edgeR != null && Math.round(s.edgeR * 100) / 100 <= 0)
  );
}

export function SignalsView({
  initialDeepSymbol,
  onClearInitialDeep,
  onOpenTrade,
}: SignalsViewProps) {
  const [subTab, setSubTab] = useState<SignalSubTab>('scanner');
  const [macro, setMacro] = useState<MacroOverview | null>(null);
  const [calCurrency, setCalCurrency] = useState('');
  const [calImpact, setCalImpact] = useState('');

  // Scanner state (explicitly triggered by user — never auto-scanned on mount)
  const [universe, setUniverse] = useState('all');
  const [timeframe, setTimeframe] = useState('multi');
  const [customSymbols, setCustomSymbols] = useState('');
  const [includeSentiment, setIncludeSentiment] = useState(true);
  const [minQuality, setMinQuality] = useState(0);
  const [showScanOptions, setShowScanOptions] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [scanError, setScanError] = useState('');
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [gradeFilter, setGradeFilter] = useState<'ALL' | Grade>('ALL');
  const [dirFilter, setDirFilter] = useState<'ALL' | 'buy' | 'sell'>('ALL');
  const [marketFilter, setMarketFilter] = useState<string>('ALL');
  const [byGrade, setByGrade] = useState<Record<Grade, SignalCandidate[]>>({
    A: [],
    B: [],
    C: [],
    D: [],
  });

  const flashToast = (text: string, ok = true) => {
    setToast({ text, ok });
    window.setTimeout(() => setToast(null), 5000);
  };

  // Deep MTF state
  const [deepSymbol, setDeepSymbol] = useState('EURUSD=X');
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState('');
  const [deepQuote, setDeepQuote] = useState<QuoteData | null>(null);
  const [deepAsOf, setDeepAsOf] = useState<string | null>(null);
  const [deepAnalyses, setDeepAnalyses] = useState<SignalCandidate[]>([]);
  const [deepSentiment, setDeepSentiment] = useState<SentimentData | null>(null);
  const [deepVerify, setDeepVerify] = useState<VerifyResult | null>(null);

  // Saved Ledger state
  const [savedSignals, setSavedSignals] = useState<SignalCandidate[]>([]);
  const [ledgerLoaded, setLedgerLoaded] = useState(false);
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<string>('all');
  const [stats, setStats] = useState<SignalStats | null>(null);
  const [verifyingOutcomes, setVerifyingOutcomes] = useState(false);

  // Tasks state
  const [tasks, setTasks] = useState<ScanTask[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [taskName, setTaskName] = useState('FX Hourly Watch');
  const [taskSymbols, setTaskSymbols] = useState('EURUSD=X, GBPUSD=X, USDJPY=X');
  const [taskTf, setTaskTf] = useState('1h');
  const [taskInterval, setTaskInterval] = useState(30);
  const [taskMinStrength, setTaskMinStrength] = useState(45);

  const loadMacro = async (ccy = calCurrency, imp = calImpact) => {
    try {
      setMacro(
        await api.macroOverview({
          currency: ccy || undefined,
          impact: imp || undefined,
          hours: 168,
        }),
      );
    } catch {
      // ignore
    }
  };

  const loadLedger = async (status = ledgerStatusFilter) => {
    try {
      const res = await api.listSignals(300, status);
      const seen = new Set<string>();
      const unique = (res.signals || []).filter((s) => {
        const key = s.id || `${s.symbol}|${s.timeframe}|${s.direction}|${s.createdAt}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setSavedSignals(unique);
      setStats(res.stats || null);
    } catch {
      // ignore
    } finally {
      setLedgerLoaded(true);
    }
  };

  const loadTasks = async () => {
    try {
      const res = await api.listTasks();
      setTasks(res.tasks || []);
    } catch {
      // ignore
    } finally {
      setTasksLoaded(true);
    }
  };

  const loadLatestScan = async () => {
    try {
      const res = await api.latestScan();
      if (res.snapshot?.byGrade) {
        setByGrade(res.snapshot.byGrade);
        setScannedAt(res.snapshot.scannedAt || null);
        setHasScanned(true);
      }
    } catch {
      // ignore
    }
  };

  const runScan = async () => {
    setScanning(true);
    setHasScanned(true);
    setScanError('');
    const syms = customSymbols
      .split(/[,\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const payload = {
      ...(syms.length ? { symbols: syms } : { universe }),
      timeframe,
      includeSentiment,
      ...(minQuality > 0 ? { minQuality } : {}),
      ...(gradeFilter !== 'ALL' ? { grade: gradeFilter } : {}),
    };

    try {
      let res;
      try {
        res = await api.scanSignals(payload);
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        if (/abort|timed out|network/i.test(msg)) {
          res = await api.scanSignals(payload);
        } else {
          throw firstErr;
        }
      }
      setByGrade(
        res.byGrade || {
          A: [],
          B: [],
          C: [],
          D: [],
        },
      );
      setScannedAt(res.scannedAt || new Date().toISOString());
      if (res.error) setScanError(res.error);
      void loadLedger();
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'Scan failed — please retry',
      );
    } finally {
      setScanning(false);
    }
  };

  const runDeepAnalysis = async (sym?: string) => {
    const target = (sym || deepSymbol).trim().toUpperCase();
    if (!target) return;
    setDeepSymbol(target);
    setDeepLoading(true);
    setDeepError('');
    try {
      let res;
      try {
        res = await api.deepAnalysis(target);
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        if (/abort|timed out|network|502|503|504/i.test(msg)) {
          res = await api.deepAnalysis(target);
        } else {
          throw firstErr;
        }
      }
      setDeepQuote(res.quote || null);
      setDeepAsOf(res.asOf || null);
      setDeepAnalyses(res.analyses || []);
      setDeepSentiment(res.sentiment || null);
      setDeepVerify(res.verify || null);
      if (!res.analyses.length) {
        setDeepError(`No market bars returned for ${target}`);
      }
    } catch (err) {
      setDeepError(err instanceof Error ? err.message : 'Deep analysis failed — please retry');
      setDeepQuote(null);
      setDeepAnalyses([]);
    } finally {
      setDeepLoading(false);
    }
  };

  useEffect(() => {
    void loadMacro();
    void loadLatestScan();
    void loadLedger();
    void loadTasks();
  }, []);

  useEffect(() => {
    if (initialDeepSymbol) {
      setSubTab('deep');
      void runDeepAnalysis(initialDeepSymbol);
      onClearInitialDeep?.();
    }
  }, [initialDeepSymbol]);

  const filteredByGrade = useMemo(() => {
    const match = (s: SignalCandidate) =>
      (dirFilter === 'ALL' || s.direction === dirFilter) &&
      (universe === 'all' || s.market === universe) &&
      (marketFilter === 'ALL' || s.market === marketFilter) &&
      (minQuality <= 0 || (s.qualityScore ?? s.strength ?? 0) >= minQuality);
    return {
      A: (byGrade.A || []).filter(match),
      B: (byGrade.B || []).filter(match),
      C: (byGrade.C || []).filter(match),
      D: (byGrade.D || []).filter(match),
    };
  }, [byGrade, dirFilter, universe, marketFilter, minQuality]);

  const counts = useMemo(
    () => ({
      A: filteredByGrade.A.length,
      B: filteredByGrade.B.length,
      C: filteredByGrade.C.length,
      D: filteredByGrade.D.length,
      total:
        filteredByGrade.A.length +
        filteredByGrade.B.length +
        filteredByGrade.C.length +
        filteredByGrade.D.length,
    }),
    [filteredByGrade],
  );

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    const syms = taskSymbols
      .split(/[,\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (!syms.length) {
      flashToast('Enter at least one symbol for the alert rule.', false);
      return;
    }
    const minStr = Number(taskMinStrength);
    if (!Number.isFinite(minStr) || minStr < 10 || minStr > 95) {
      flashToast('Minimum strength must be between 10 and 95.', false);
      return;
    }
    try {
      await api.createTask({
        name: taskName.trim() || 'Signal Watch',
        symbols: syms,
        timeframe: taskTf,
        intervalMin: Math.max(5, Number(taskInterval) || 30),
        minStrength: Math.round(minStr),
      });
      flashToast(`Alert rule "${taskName.trim() || 'Signal Watch'}" created.`, true);
      void loadTasks();
    } catch (err) {
      flashToast(err instanceof Error ? err.message : 'Could not create alert rule', false);
    }
  };

  const openSessions = (macro?.fxSessions ?? []).filter((s) => s.open).map((s) => s.name);
  const nextEvent =
    macro?.calendar?.find((e) => !e.time || Date.parse(e.time) >= Date.now() - 3600_000) ??
    macro?.calendar?.[0];

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-4">
      {toast && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            toast.ok
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-300'
          }`}
        >
          {toast.text}
        </div>
      )}
      {/* Sub-navigation + Compact Macro Strip */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-[#11161D] border border-white/8 overflow-x-auto no-scrollbar max-w-full sm:w-fit">
          {[
            { id: 'scanner', label: 'A–D Scanner' },
            { id: 'deep', label: 'Deep MTF' },
            {
              id: 'ledger',
              label: ledgerLoaded
                ? `Ledger (${stats?.totalSignals ?? ((stats?.n ?? stats?.resolved ?? 0) + (stats?.open ?? 0))})`
                : 'Ledger',
            },
            { id: 'tasks', label: tasksLoaded ? `Alerts (${tasks.length})` : 'Alerts' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as SignalSubTab)}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-[#171E27] text-emerald-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Fear &amp; Greed{' '}
              <strong className="font-mono-num text-slate-200 font-medium">
                {macro?.fearGreed ? `${macro.fearGreed.value} (${macro.fearGreed.label})` : '—'}
              </strong>
              {macro?.fearGreed && (
                <span className="text-[11px] text-slate-500 ml-1">
                  · {macro.fearGreed.source || 'alternative.me'}
                  {macro.fearGreed.updatedAt || macro.asOf
                    ? ` (${fmtRelativeTime(macro.fearGreed.updatedAt ?? macro.asOf)})`
                    : ''}
                </span>
              )}
            </span>
            <span className="text-slate-700">·</span>
            <span>
              Sessions{' '}
              <strong className="text-slate-200 font-medium">
                {openSessions.length ? openSessions.join(', ') : 'Closed'}
              </strong>
            </span>
            {nextEvent && (
              <>
                <span className="text-slate-700 hidden sm:inline">·</span>
                <span className="truncate max-w-xs sm:max-w-md text-amber-400/90">
                  {nextEvent.currency ? `${nextEvent.currency} ` : ''}
                  {nextEvent.title}
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Macro currency"
              value={calCurrency}
              onChange={(e) => {
                setCalCurrency(e.target.value);
                void loadMacro(e.target.value, calImpact);
              }}
              className="h-7 px-2 rounded-md bg-[#11161D] border border-white/10 text-[11px] text-slate-300"
            >
              <option value="">All CCY</option>
              {['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              aria-label="Macro impact"
              value={calImpact}
              onChange={(e) => {
                setCalImpact(e.target.value);
                void loadMacro(calCurrency, e.target.value);
              }}
              className="h-7 px-2 rounded-md bg-[#11161D] border border-white/10 text-[11px] text-slate-300"
            >
              <option value="">All Impact</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
            </select>
            <button
              type="button"
              onClick={() => void loadMacro()}
              aria-label="Refresh macro context"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 1. SCANNER */}
      {subTab === 'scanner' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#11161D] border border-white/8 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Market universe"
                value={universe}
                onChange={(e) => setUniverse(e.target.value)}
                className="flex-1 min-w-[140px] h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="all">All Markets (Wide Scan)</option>
                <option value="forex">Forex Majors &amp; Crosses</option>
                <option value="crypto">Crypto Spot</option>
                <option value="us">US Equities &amp; ETFs</option>
                <option value="global">Gold, Oil &amp; Indices</option>
              </select>
              <select
                aria-label="Timeframe"
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="w-28 h-10 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              >
                <option value="multi">All TFs</option>
                {['15m', '30m', '1h', '4h', '1d'].map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowScanOptions(!showScanOptions)}
                aria-expanded={showScanOptions}
                aria-label="Scan options"
                className={`h-10 px-3 shrink-0 rounded-lg border flex items-center gap-1.5 text-xs font-medium cursor-pointer ${
                  showScanOptions || customSymbols.trim() || minQuality > 0
                    ? 'bg-[#171E27] border-emerald-500/40 text-emerald-400'
                    : 'bg-[#0A0D12] border-white/10 text-slate-400 hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Options</span>
              </button>
              <button
                type="button"
                onClick={() => void runScan()}
                disabled={scanning}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{scanning ? 'Scanning...' : 'Scan Markets'}</span>
              </button>
            </div>

            {showScanOptions && (
              <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-white/6">
                <input
                  value={customSymbols}
                  onChange={(e) => setCustomSymbols(e.target.value)}
                  placeholder="Custom symbols e.g. XAUUSD, BTC-USDT, NVDA"
                  className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
                />
                <label className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/10 flex items-center gap-2 text-xs text-slate-300 whitespace-nowrap">
                  <span>Min Quality</span>
                  <select
                    aria-label="Minimum quality score"
                    value={minQuality}
                    onChange={(e) => setMinQuality(Number(e.target.value))}
                    className="bg-transparent font-mono-num text-emerald-300 focus:outline-none"
                  >
                    <option value={0} className="bg-[#0A0D12]">Any (0+)</option>
                    <option value={40} className="bg-[#0A0D12]">Q40+ (C+)</option>
                    <option value={60} className="bg-[#0A0D12]">Q60+ (B+)</option>
                    <option value={75} className="bg-[#0A0D12]">Q75+ (A)</option>
                  </select>
                </label>
                <label className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/10 flex items-center gap-2 text-xs text-slate-300 cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={includeSentiment}
                    onChange={(e) => setIncludeSentiment(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>News sentiment</span>
                </label>
              </div>
            )}

            {scannedAt && (
              <div className="text-[11px] text-slate-500 flex items-center justify-between pt-1">
                <span>Last scan snapshot: {fmtRelativeTime(scannedAt)}</span>
                {minQuality > 0 && (
                  <span className="text-emerald-400 font-mono-num">Filter: Q &ge; {minQuality}</span>
                )}
              </div>
            )}
          </div>

          {scanError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
              {scanError}
            </div>
          )}

          {/* Grade + Direction + Market Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {(['ALL', ...GRADES] as const).map((g) => {
                const count = g === 'ALL' ? counts.total : counts[g];
                const active = gradeFilter === g;
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGradeFilter(g)}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#171E27] border-emerald-500/40 text-slate-50'
                        : 'bg-[#11161D] border-white/8 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g === 'ALL' ? `All (${count})` : `Grade ${g} (${count})`}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <select
                aria-label="Direction filter"
                value={dirFilter}
                onChange={(e) => setDirFilter(e.target.value as 'ALL' | 'buy' | 'sell')}
                className="h-9 px-2.5 rounded-lg bg-[#11161D] border border-white/8 text-xs text-slate-200"
              >
                <option value="ALL">All Sides</option>
                <option value="buy">Buy Only</option>
                <option value="sell">Sell Only</option>
              </select>
              <select
                aria-label="Market filter"
                value={marketFilter}
                onChange={(e) => setMarketFilter(e.target.value)}
                className="h-9 px-2.5 rounded-lg bg-[#11161D] border border-white/8 text-xs text-slate-200"
              >
                <option value="ALL">All Markets</option>
                <option value="forex">Forex</option>
                <option value="crypto">Crypto</option>
                <option value="us">US Equities</option>
                <option value="global">Commodities / Indices</option>
              </select>
            </div>
          </div>

          {!hasScanned && counts.total === 0 ? (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-200">Scanner ready</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Choose a market universe and timeframe above, then click &ldquo;Scan Markets&rdquo; to evaluate setups with quality score, regime detection, and cost-adjusted edge.
              </p>
            </div>
          ) : scanning && counts.total === 0 ? (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-10 text-center text-xs text-slate-400">
              Running multi-factor scan across live feeds...
            </div>
          ) : counts.total === 0 ? (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-10 text-center">
              <p className="text-sm font-medium text-slate-200">No directional signals found</p>
              <p className="text-xs text-slate-500 mt-1">
                Try broadening the market universe, timeframe, or filters above.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {(gradeFilter === 'ALL'
                ? GRADES.filter((g) => filteredByGrade[g].length > 0)
                : [gradeFilter]
              ).map((grade) => {
                const list = filteredByGrade[grade] || [];
                return (
                  <section key={grade} className="space-y-2.5">
                    <div className="flex items-center justify-between border-b border-white/8 pb-2">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-xs font-semibold ${gradeStyle(grade)}`}
                        >
                          Grade {grade}
                        </span>
                        <span className="text-xs text-slate-400">
                          {GRADE_DESCRIPTIONS[grade]}
                        </span>
                      </div>
                      <span className="font-mono-num text-xs text-slate-500">
                        {list.length} setup{list.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {list.map((sig) => {
                        const isBuy = sig.direction === 'buy';
                        const regimeLabel = formatRegime(sig.regime);
                        const stale = isSignalStale(sig);
                        const tradeBlocked = isWatchlistOnly(sig);
                        const marketClosed = sig.dataQuality?.marketOpen === false;
                        const quoteSource = sig.dataQuality?.quoteSource || sig.dataSource || null;
                        return (
                          <div
                            key={`${sig.symbol}-${sig.timeframe}-${sig.setup}`}
                            className="rounded-xl bg-[#11161D] border border-white/8 p-4 flex flex-col justify-between gap-3"
                          >
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                  <span className="text-base font-semibold text-slate-50">
                                    {sig.symbol}
                                  </span>
                                  <span className="text-xs text-slate-500">·</span>
                                  <span className="font-mono-num text-xs text-slate-400">
                                    {sig.timeframe}
                                  </span>
                                  {sig.qualityScore != null && (
                                    <span className="px-1.5 py-0.5 rounded bg-[#0A0D12] border border-white/10 font-mono-num text-[10px] text-slate-200">
                                      Q{sig.qualityScore}
                                    </span>
                                  )}
                                  {marketClosed ? (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                                      Market Closed
                                    </span>
                                  ) : stale ? (
                                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                                      Stale — Do Not Trade
                                    </span>
                                  ) : null}
                                </div>
                                <span
                                  className={`text-xs font-semibold shrink-0 ${
                                    isBuy ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {isBuy ? 'BUY' : 'SELL'}
                                </span>
                              </div>

                              <div className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span>{sig.setupLabel || sig.setup || 'Directional structure'}</span>
                                {regimeLabel && (
                                  <>
                                    <span>·</span>
                                    <span className="text-sky-300">{regimeLabel}</span>
                                  </>
                                )}
                                <span>·</span>
                                <span className="font-mono-num text-slate-200">
                                  {sig.prob != null
                                    ? `${Math.round(sig.prob * 100)}% prob`
                                    : `Score ${sig.strength}`}
                                </span>
                                {sig.probCalibration === 'uncalibrated_low_sample' && (
                                  <span className="text-[10px] text-amber-400">(low sample)</span>
                                )}
                                {sig.edgeR != null && (
                                  <>
                                    <span>·</span>
                                    <span
                                      className={`font-mono-num ${
                                        sig.edgeR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                      }`}
                                    >
                                      {sig.edgeR >= 0 ? '+' : ''}
                                      {sig.edgeR.toFixed(2)}R
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 font-mono-num text-xs">
                              <div>
                                <div className="text-[10px] text-slate-500">Entry</div>
                                <div className="text-slate-100">{fmtPrice(sig.entry, sig.symbol)}</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-500">Stop</div>
                                <div className="text-rose-400">{fmtPrice(sig.stopLoss, sig.symbol)}</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-500">Target</div>
                                <div className="text-emerald-400">{fmtPrice(sig.takeProfit, sig.symbol)}</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-500">R:R</div>
                                <div className="text-slate-200">{sig.riskReward.toFixed(1)}R</div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span>
                                {quoteSource ? `Source: ${quoteSource}` : 'Live quote'}
                                {sig.quoteAsOf ? ` · as of ${fmtTimestamp(sig.quoteAsOf)}` : ''}
                              </span>
                              {sig.sentimentLabel && sig.sentimentLabel !== 'n/a' && (
                                <span>
                                  Sentiment: <span className="text-slate-200">{sig.sentimentLabel}</span>
                                  {sig.matchedNewsCount != null && ` (${sig.matchedNewsCount})`}
                                </span>
                              )}
                            </div>

                            {(sig.dataQuality?.staleReason || sig.dataQuality?.blockedBy || sig.dataQuality?.note) && (
                              <div className={`text-xs leading-snug ${stale ? 'text-rose-300' : 'text-amber-400/90'}`}>
                                {sig.dataQuality?.staleReason || sig.dataQuality?.blockedBy || sig.dataQuality?.note}
                              </div>
                            )}

                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setSubTab('deep');
                                  void runDeepAnalysis(sig.symbol);
                                }}
                                className="flex-1 h-9 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                              >
                                Deep MTF
                              </button>
                              {tradeBlocked ? (
                                <span
                                  className={`flex-1 h-9 rounded-lg border text-[11px] font-medium flex items-center justify-center whitespace-nowrap ${
                                    stale
                                      ? 'bg-rose-500/12 border-rose-500/35 text-rose-300'
                                      : 'bg-[#0A0D12] border-white/10 text-slate-400'
                                  }`}
                                >
                                  {marketClosed
                                    ? 'Market Closed — Watchlist'
                                    : stale
                                      ? 'Stale — Do Not Trade'
                                      : 'Watchlist Only'}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: sig.symbol,
                                      side: isBuy ? 'buy' : 'sell',
                                      entry: sig.entry,
                                      stopLoss: sig.stopLoss,
                                      takeProfit: sig.takeProfit,
                                      note: `Grade ${sig.grade} ${sig.setup || ''} ${sig.timeframe}`,
                                    })
                                  }
                                  className={`flex-1 h-9 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                                    isBuy
                                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                                      : 'bg-rose-500 hover:bg-rose-400 text-white'
                                  }`}
                                >
                                  Chart &amp; Trade
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. DEEP MULTI-TIMEFRAME ANALYSIS */}
      {subTab === 'deep' && (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runDeepAnalysis();
            }}
            className="rounded-xl bg-[#11161D] border border-white/8 p-4 flex flex-wrap items-center gap-3"
          >
            <input
              value={deepSymbol}
              onChange={(e) => setDeepSymbol(e.target.value.toUpperCase())}
              placeholder="Enter symbol e.g. EURUSD=X, BTC-USDT, AAPL"
              className="flex-1 min-w-[200px] h-10 px-3.5 rounded-lg bg-[#0A0D12] border border-white/12 text-sm text-slate-100"
            />
            <button
              type="submit"
              disabled={deepLoading}
              className="h-10 px-5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center gap-2 cursor-pointer"
            >
              <BarChart3 className="h-4 w-4" />
              <span>{deepLoading ? 'Analyzing...' : 'Analyze 15m / 1h / 4h / 1d'}</span>
            </button>
          </form>

          {deepError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
              {deepError}
            </div>
          )}

          {deepQuote && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-semibold text-slate-100">{deepQuote.symbol}</span>
                <span className="font-mono-num text-sm font-semibold text-emerald-300">
                  {fmtPrice(deepQuote.price, deepQuote.symbol)}
                </span>
                {deepQuote.stale && (
                  <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                    Stale — Do Not Trade
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 font-mono-num">
                Source: {deepQuote.source || 'live'} · as of {fmtTimestamp(deepQuote.asOf ?? deepAsOf)}
              </div>
            </div>
          )}

          {deepAnalyses.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {deepAnalyses.map((item) => {
                const isBuy = item.direction === 'buy';
                const regimeLabel = formatRegime(item.regime);
                const stale = isSignalStale(item);
                const watchOnly = isWatchlistOnly(item);
                const qSrc = item.dataQuality?.quoteSource || item.dataSource || deepQuote?.source;
                return (
                  <div
                    key={item.timeframe}
                    className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-num text-sm font-semibold text-slate-50">
                          {item.timeframe.toUpperCase()}
                        </span>
                        <span className={`px-2 py-0.5 rounded border text-xs font-semibold ${gradeStyle(item.grade)}`}>
                          Grade {item.grade}
                        </span>
                        {item.qualityScore != null && (
                          <span className="font-mono-num text-xs text-slate-300">
                            Q{item.qualityScore}
                          </span>
                        )}
                        {item.direction !== 'neutral' && (
                          <span className={`text-xs font-semibold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {item.direction.toUpperCase()}
                          </span>
                        )}
                        {stale && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                            Stale
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-sky-300">
                        {regimeLabel || `Strength ${item.strength}/100`}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 font-mono-num text-xs">
                      <div>
                        <div className="text-[10px] text-slate-500">Entry</div>
                        <div>{fmtPrice(item.entry, item.symbol)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Stop</div>
                        <div className="text-rose-400">{fmtPrice(item.stopLoss, item.symbol)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Target</div>
                        <div className="text-emerald-400">{fmtPrice(item.takeProfit, item.symbol)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Edge / Prob</div>
                        <div className={item.edgeR != null && item.edgeR < 0 ? 'text-rose-400' : 'text-slate-200'}>
                          {item.edgeR != null ? `${item.edgeR >= 0 ? '+' : ''}${item.edgeR.toFixed(2)}R` : '—'}
                          {item.prob != null ? ` · ${Math.round(item.prob * 100)}%` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-500 font-mono-num">
                      {qSrc ? `Quote: ${qSrc}` : 'Live quote'}
                      {item.quoteAsOf ? ` · as of ${fmtTimestamp(item.quoteAsOf)}` : ''}
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{item.rationale}</p>

                    {item.direction !== 'neutral' &&
                      (watchOnly ? (
                        <div
                          className={`w-full h-9 rounded-lg border text-xs flex items-center justify-center ${
                            stale
                              ? 'bg-rose-500/12 border-rose-500/35 text-rose-300'
                              : 'bg-[#0A0D12] border-white/10 text-slate-400'
                          }`}
                        >
                          {stale
                            ? 'Stale — Do Not Trade'
                            : `Watchlist Only (Grade ${item.grade}${item.edgeR != null && item.edgeR <= 0 ? ` · ${item.edgeR.toFixed(2)}R` : ''})`}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenTrade({
                              symbol: item.symbol,
                              side: isBuy ? 'buy' : 'sell',
                              entry: item.entry,
                              stopLoss: item.stopLoss,
                              takeProfit: item.takeProfit,
                              note: `Deep MTF ${item.timeframe} Grade ${item.grade}`,
                            })
                          }
                          className="w-full h-9 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          Open {item.symbol} Chart &amp; Trade ({item.timeframe})
                        </button>
                      ))}
                  </div>
                );
              })}
            </div>
          )}

          {deepVerify && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-200">
                Cross-Source Price Verification · {deepVerify.status} ({deepVerify.freshSources} fresh sources
                {deepVerify.spreadPct != null ? `, ${deepVerify.spreadPct.toFixed(3)}% spread` : ''})
              </div>
              {(deepVerify as any).disagreementDetail && (
                <div className="text-xs text-rose-300">
                  Source disagreement: {(deepVerify as any).disagreementDetail}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {(deepVerify.sources ?? []).map((src) => (
                  <div key={src.source} className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
                    <div className="text-slate-400">{src.source}</div>
                    <div className="font-mono-num text-slate-100 mt-0.5">
                      {src.price != null ? fmtPrice(src.price, deepSymbol) : src.error || 'n/a'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {deepSentiment && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-slate-100">
                  News Sentiment · {deepSentiment.label} ({deepSentiment.matchedCount} matched of {deepSentiment.newsCount})
                </div>
                <div className="font-mono-num text-xs text-slate-400">
                  Confidence {Math.round(deepSentiment.confidence * 100)}%
                </div>
              </div>
              <div className="divide-y divide-white/6">
                {(deepSentiment.news ?? []).slice(0, 6).map((h, i) => (
                  <a
                    key={i}
                    href={h.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-2.5 flex items-start justify-between gap-3 hover:text-emerald-300 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-200">{h.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {h.source || 'News'} {h.published ? `· ${h.published}` : ''}
                      </div>
                    </div>
                    <ExternalLink className="h-3.5 w-3.5 text-slate-500 shrink-0 mt-0.5" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. SAVED LEDGER */}
      {subTab === 'ledger' && (
        <div className="space-y-4">
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                <div className="text-[11px] text-slate-400 truncate">Resolved</div>
                <div className="font-mono-num text-sm sm:text-base font-semibold text-slate-100 truncate">
                  {stats?.n ?? stats?.resolved ?? 0} ({stats?.open ?? 0} open)
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                <div className="text-[11px] text-slate-400 truncate">Win Rate</div>
                <div className="font-mono-num text-sm sm:text-base font-semibold text-slate-100 truncate">
                  {stats?.winRate != null ? `${stats.winRate.toFixed(1)}%` : '—'}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                <div className="text-[11px] text-slate-400 truncate">Net R</div>
                <div
                  className={`font-mono-num text-sm sm:text-base font-semibold truncate ${
                    stats?.netR == null
                      ? 'text-slate-100'
                      : stats.netR > 0
                        ? 'text-emerald-400'
                        : stats.netR < 0
                          ? 'text-rose-400'
                          : 'text-slate-200'
                  }`}
                >
                  {stats?.netR != null ? `${stats.netR >= 0 ? '+' : ''}${stats.netR.toFixed(2)}R` : '—'}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                <div className="text-[11px] text-slate-400 truncate">Profit Factor</div>
                <div className="font-mono-num text-sm sm:text-base font-semibold text-slate-100 truncate">
                  {stats?.profitFactor != null ? stats.profitFactor.toFixed(2) : '—'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Ledger status"
                value={ledgerStatusFilter}
                onChange={(e) => {
                  setLedgerStatusFilter(e.target.value);
                  void loadLedger(e.target.value);
                }}
                className="h-10 px-2.5 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-200"
              >
                <option value="all">All Status</option>
                <option value="open">Open</option>
                <option value="win">Wins</option>
                <option value="loss">Losses</option>
                <option value="expired">Expired</option>
              </select>
              <button
                type="button"
                disabled={verifyingOutcomes}
                onClick={async () => {
                  setVerifyingOutcomes(true);
                  await api.evaluateSignals().catch(() => {});
                  await loadLedger();
                  setVerifyingOutcomes(false);
                }}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {verifyingOutcomes ? 'Verifying...' : 'Verify Outcomes'}
              </button>
              {savedSignals.length > 0 && (
                <button
                  type="button"
                  onClick={() => void api.clearSignals().then(() => void loadLedger())}
                  className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-300 hover:text-rose-400 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 px-1">
              <span>
                {!ledgerLoaded
                  ? 'Loading signal ledger...'
                  : `Showing ${savedSignals.length} of ${
                      stats?.totalSignals ?? ((stats?.n ?? stats?.resolved ?? 0) + (stats?.open ?? 0))
                    } signals (${stats?.n ?? stats?.resolved ?? 0} resolved · ${stats?.open ?? 0} open)`}
              </span>
              {stats?.totalNetR != null && (
                <span className="font-mono-num">
                  Cumulative Net R:{' '}
                  <strong className={stats.totalNetR >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {stats.totalNetR >= 0 ? '+' : ''}
                    {stats.totalNetR.toFixed(2)}R
                  </strong>
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            {!ledgerLoaded ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading signal ledger...</div>
            ) : savedSignals.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Saved Grade A, B, and C signals appear here with live forward outcome tracking.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Instrument</th>
                      <th className="py-3 px-3 font-medium">Grade / Quality</th>
                      <th className="py-3 px-3 font-medium">Side</th>
                      <th className="py-3 px-3 font-medium text-right">Entry</th>
                      <th className="py-3 px-3 font-medium text-right">SL / TP</th>
                      <th className="py-3 px-3 font-medium">Status</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {savedSignals.map((s, idx) => (
                      <tr key={s.id || idx} className="hover:bg-white/[0.02]">
                        <td className="py-2.5 px-4 font-medium text-slate-100">
                          {s.symbol} <span className="text-slate-500">· {s.timeframe}</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`font-semibold ${gradeStyle(s.grade).split(' ')[0]}`}>
                            {s.grade}
                          </span>
                          {s.qualityScore != null && (
                            <span className="text-slate-400 font-mono-num ml-1.5">Q{s.qualityScore}</span>
                          )}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold ${s.direction === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {s.direction.toUpperCase()}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                          {fmtPrice(s.entry, s.symbol)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-right text-slate-400">
                          {fmtPrice(s.stopLoss, s.symbol)} / {fmtPrice(s.takeProfit, s.symbol)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">
                          {s.status !== 'open'
                            ? `${s.exitReason || s.status} (${s.netR != null ? `${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(2)}R` : ''})`
                            : 'open'}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {s.status !== 'open' ? (
                            <span className="text-[11px] text-slate-500 capitalize">
                              Resolved ({s.status})
                            </span>
                          ) : isWatchlistOnly(s) ? (
                            <span className="text-[11px] text-slate-500">
                              {isMarketClosed(s) ? 'Closed' : isSignalStale(s) ? 'Stale' : 'Watchlist'}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenTrade({
                                  symbol: s.symbol,
                                  side: s.direction === 'sell' ? 'sell' : 'buy',
                                  entry: s.entry,
                                  stopLoss: s.stopLoss,
                                  takeProfit: s.takeProfit,
                                })
                              }
                              className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                            >
                              Trade
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. AUTO-SCAN TASKS */}
      {subTab === 'tasks' && (
        <div className="space-y-4">
          <form
            onSubmit={(e) => void handleCreateTask(e)}
            className="rounded-xl bg-[#11161D] border border-white/8 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Rule Name</label>
              <input
                value={taskName}
                onChange={(e) => setTaskName(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="block text-[11px] text-slate-400 mb-1">Symbols</label>
              <input
                value={taskSymbols}
                onChange={(e) => setTaskSymbols(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Timeframe / Every (min)</label>
              <div className="flex gap-1.5">
                <select
                  value={taskTf}
                  onChange={(e) => setTaskTf(e.target.value)}
                  className="flex-1 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                >
                  {['15m', '1h', '4h', '1d'].map((tf) => (
                    <option key={tf} value={tf}>{tf}</option>
                  ))}
                </select>
                <input
                  type="number"
                  min={5}
                  value={taskInterval}
                  onChange={(e) => setTaskInterval(Number(e.target.value))}
                  className="w-16 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Min Strength</label>
              <input
                type="number"
                min={10}
                max={95}
                value={taskMinStrength}
                onChange={(e) => setTaskMinStrength(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
              />
            </div>
            <button
              type="submit"
              className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Add Alert Rule</span>
            </button>
          </form>

          <div className="space-y-2">
            {tasks.length === 0 ? (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-8 text-center text-xs text-slate-500">
                Create an auto-scan rule above to push qualifying signal alerts to the top notifications menu.
              </div>
            ) : (
              tasks.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
                      <span>{t.name}</span>
                      <span className={t.active ? 'text-xs text-emerald-400' : 'text-xs text-slate-500'}>
                        {t.active ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 font-mono-num">
                      {t.symbols.join(', ')} · {t.timeframe} · every {t.intervalMin}m · min {t.minStrength}
                      {t.lastRunAt && ` · last run ${fmtRelativeTime(t.lastRunAt)}`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void api
                          .runTaskNow(t.id)
                          .then((r) => {
                            flashToast(
                              r.error || `Rule "${t.name}" ran: ${r.found ?? 0} found, ${r.saved ?? 0} saved.`,
                              !r.error,
                            );
                            void loadTasks();
                          })
                          .catch((err) =>
                            flashToast(err instanceof Error ? err.message : 'Run failed', false),
                          )
                      }
                      className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>Run now</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void api.updateTask(t.id, { active: !t.active }).then(() => {
                          flashToast(t.active ? `Paused "${t.name}".` : `Resumed "${t.name}".`, true);
                          void loadTasks();
                        })
                      }
                      className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Clock className="h-3 w-3" />
                      <span>{t.active ? 'Pause' : 'Resume'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void api.deleteTask(t.id).then(() => {
                          flashToast(`Deleted alert rule "${t.name}".`, true);
                          void loadTasks();
                        })
                      }
                      className="h-9 px-2.5 rounded-lg bg-[#171E27] hover:text-rose-400 text-slate-400 cursor-pointer"
                      aria-label="Delete rule"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
