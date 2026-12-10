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
import { api, fmtPrice, fmtRelativeTime } from '../lib/api';
import type {
  Grade,
  MacroOverview,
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

export function SignalsView({
  initialDeepSymbol,
  onClearInitialDeep,
  onOpenTrade,
}: SignalsViewProps) {
  const [subTab, setSubTab] = useState<SignalSubTab>('scanner');
  const [macro, setMacro] = useState<MacroOverview | null>(null);

  // Scanner state
  const [universe, setUniverse] = useState('all');
  const [timeframe, setTimeframe] = useState('multi');
  const [customSymbols, setCustomSymbols] = useState('');
  const [includeSentiment, setIncludeSentiment] = useState(true);
  const [showScanOptions, setShowScanOptions] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [gradeFilter, setGradeFilter] = useState<'ALL' | Grade>('ALL');
  const [byGrade, setByGrade] = useState<Record<Grade, SignalCandidate[]>>({
    A: [],
    B: [],
    C: [],
    D: [],
  });

  // Deep MTF state
  const [deepSymbol, setDeepSymbol] = useState('EURUSD=X');
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState('');
  const [deepAnalyses, setDeepAnalyses] = useState<SignalCandidate[]>([]);
  const [deepSentiment, setDeepSentiment] = useState<SentimentData | null>(null);
  const [deepVerify, setDeepVerify] = useState<VerifyResult | null>(null);

  // Saved Ledger state
  const [savedSignals, setSavedSignals] = useState<SignalCandidate[]>([]);
  const [stats, setStats] = useState<SignalStats | null>(null);
  const [verifyingOutcomes, setVerifyingOutcomes] = useState(false);

  // Tasks state
  const [tasks, setTasks] = useState<ScanTask[]>([]);
  const [taskName, setTaskName] = useState('FX Hourly Watch');
  const [taskSymbols, setTaskSymbols] = useState('EURUSD=X, GBPUSD=X, USDJPY=X');
  const [taskTf, setTaskTf] = useState('1h');
  const [taskInterval, setTaskInterval] = useState(30);
  const [taskMinStrength, setTaskMinStrength] = useState(45);

  const loadMacro = async () => {
    try {
      setMacro(await api.macroOverview());
    } catch {
      // ignore
    }
  };

  const loadLedger = async () => {
    try {
      const res = await api.listSignals(80);
      setSavedSignals(res.signals || []);
      setStats(res.stats || null);
    } catch {
      // ignore
    }
  };

  const loadTasks = async () => {
    try {
      const res = await api.listTasks();
      setTasks(res.tasks || []);
    } catch {
      // ignore
    }
  };

  const runScan = async () => {
    setScanning(true);
    setScanError('');
    try {
      const syms = customSymbols
        .split(/[,\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await api.scanSignals({
        ...(syms.length ? { symbols: syms } : { universe }),
        timeframe,
        includeSentiment,
      });
      setByGrade(
        res.byGrade || {
          A: [],
          B: [],
          C: [],
          D: [],
        },
      );
      if (res.error) setScanError(res.error);
      void loadLedger();
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Scan failed');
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
      const res = await api.deepAnalysis(target);
      setDeepAnalyses(res.analyses || []);
      setDeepSentiment(res.sentiment || null);
      setDeepVerify(res.verify || null);
    } catch (err) {
      setDeepError(err instanceof Error ? err.message : 'Deep analysis failed');
      setDeepAnalyses([]);
    } finally {
      setDeepLoading(false);
    }
  };

  useEffect(() => {
    void loadMacro();
    void loadLedger();
    void loadTasks();
    void runScan();
  }, []);

  useEffect(() => {
    if (initialDeepSymbol) {
      setSubTab('deep');
      void runDeepAnalysis(initialDeepSymbol);
      onClearInitialDeep?.();
    }
  }, [initialDeepSymbol]);

  const counts = useMemo(
    () => ({
      A: byGrade.A.length,
      B: byGrade.B.length,
      C: byGrade.C.length,
      D: byGrade.D.length,
      total: byGrade.A.length + byGrade.B.length + byGrade.C.length + byGrade.D.length,
    }),
    [byGrade],
  );

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    const syms = taskSymbols
      .split(/[,\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (!syms.length) return;
    await api.createTask({
      name: taskName.trim() || 'Signal Watch',
      symbols: syms,
      timeframe: taskTf,
      intervalMin: Number(taskInterval) || 30,
      minStrength: Number(taskMinStrength) || 45,
    });
    void loadTasks();
  };

  const openSessions = (macro?.fxSessions ?? []).filter((s) => s.open).map((s) => s.name);
  const nextEvent =
    macro?.calendar?.find((e) => !e.time || Date.parse(e.time) >= Date.now() - 3600_000) ??
    macro?.calendar?.[0];

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-4">
      {/* Sub-navigation + Compact Macro Strip */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-[#11161D] border border-white/8 overflow-x-auto no-scrollbar max-w-full sm:w-fit">
          {[
            { id: 'scanner', label: 'A–D Scanner' },
            { id: 'deep', label: 'Deep MTF' },
            { id: 'ledger', label: `Ledger (${savedSignals.length})` },
            { id: 'tasks', label: `Alerts (${tasks.length})` },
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
                aria-label="Scan options"
                className={`h-10 w-10 shrink-0 rounded-lg border flex items-center justify-center cursor-pointer ${
                  showScanOptions || customSymbols.trim()
                    ? 'bg-[#171E27] border-emerald-500/40 text-emerald-400'
                    : 'bg-[#0A0D12] border-white/10 text-slate-400 hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void runScan()}
                disabled={scanning}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{scanning ? 'Scanning...' : 'Scan'}</span>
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
          </div>

          {scanError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
              {scanError}
            </div>
          )}

          {/* Grade Filter Bar */}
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

          {scanning && counts.total === 0 ? (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-10 text-center text-xs text-slate-400">
              Running multi-factor scan across live feeds...
            </div>
          ) : counts.total === 0 ? (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-10 text-center">
              <p className="text-sm font-medium text-slate-200">No directional signals found</p>
              <p className="text-xs text-slate-500 mt-1">
                Try another timeframe or market universe above.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {(gradeFilter === 'ALL'
                ? GRADES.filter((g) => (byGrade[g] || []).length > 0)
                : [gradeFilter]
              ).map((grade) => {
                const list = byGrade[grade] || [];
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

                    {list.length === 0 ? (
                      <p className="text-xs text-slate-500 py-2">
                        No Grade {grade} setups in this scan.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                        {list.map((sig) => {
                          const isBuy = sig.direction === 'buy';
                          return (
                            <div
                              key={`${sig.symbol}-${sig.timeframe}-${sig.setup}`}
                              className="rounded-xl bg-[#11161D] border border-white/8 p-4 flex flex-col justify-between gap-3"
                            >
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="text-base font-semibold text-slate-50">
                                      {sig.symbol}
                                    </span>
                                    <span className="text-xs text-slate-500">·</span>
                                    <span className="font-mono-num text-xs text-slate-400">
                                      {sig.timeframe}
                                    </span>
                                  </div>
                                  <span
                                    className={`text-xs font-semibold ${
                                      isBuy ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                  >
                                    {isBuy ? 'BUY' : 'SELL'}
                                  </span>
                                </div>

                                <div className="text-xs text-slate-400 mt-1">
                                  {sig.setupLabel || sig.setup || 'Directional structure'} ·{' '}
                                  <span className="font-mono-num text-slate-200">
                                    {sig.prob != null ? `${Math.round(sig.prob * 100)}% prob` : `Score ${sig.strength}`}
                                  </span>
                                  {' · '}
                                  <span className="font-mono-num">
                                    {sig.edgeR != null
                                      ? `${sig.edgeR >= 0 ? '+' : ''}${sig.edgeR.toFixed(2)}R`
                                      : `${Math.round(sig.confluence * 100)}% conf`}
                                  </span>
                                </div>
                              </div>

                              <div className="grid grid-cols-4 gap-2 rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 font-mono-num text-xs">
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

                              {sig.sentimentLabel && sig.sentimentLabel !== 'n/a' && (
                                <div className="text-xs text-slate-400">
                                  Sentiment: <span className="text-slate-200">{sig.sentimentLabel}</span>
                                  {sig.matchedNewsCount != null && ` (${sig.matchedNewsCount} matched)`}
                                </div>
                              )}

                              {(sig.dataQuality?.blockedBy || sig.dataQuality?.note) && (
                                <div className="text-xs text-amber-400/90 leading-snug">
                                  {sig.dataQuality.blockedBy || sig.dataQuality.note}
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
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenTrade({
                                      symbol: sig.symbol,
                                      side: isBuy ? 'buy' : 'sell',
                                      entry: sig.entry,
                                      stopLoss: sig.stopLoss,
                                      takeProfit: sig.takeProfit,
                                      note: `Grade ${sig.grade} ${sig.setup || ''} ${sig.timeframe} | SL ${sig.stopLoss} | TP ${sig.takeProfit}`,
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
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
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

          {deepAnalyses.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {deepAnalyses.map((item) => {
                const isBuy = item.direction === 'buy';
                return (
                  <div
                    key={item.timeframe}
                    className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono-num text-sm font-semibold text-slate-50">
                          {item.timeframe.toUpperCase()}
                        </span>
                        <span className={`px-2 py-0.5 rounded border text-xs font-semibold ${gradeStyle(item.grade)}`}>
                          Grade {item.grade}
                        </span>
                        {item.direction !== 'neutral' && (
                          <span className={`text-xs font-semibold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {item.direction.toUpperCase()}
                          </span>
                        )}
                      </div>
                      <span className="font-mono-num text-xs text-slate-400">
                        Strength {item.strength}/100
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-2 rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 font-mono-num text-xs">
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
                        <div className="text-[10px] text-slate-500">Confluence</div>
                        <div>{Math.round(item.confluence * 100)}%</div>
                      </div>
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{item.rationale}</p>

                    {item.direction !== 'neutral' && (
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
                    )}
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1">
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Resolved</div>
                <div className="font-mono-num text-base font-semibold text-slate-100">
                  {stats?.n ?? stats?.resolved ?? 0} ({stats?.open ?? 0} open)
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Win Rate</div>
                <div className="font-mono-num text-base font-semibold text-slate-100">
                  {stats?.winRate != null ? `${stats.winRate.toFixed(1)}%` : '—'}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Net R</div>
                <div className="font-mono-num text-base font-semibold text-emerald-400">
                  {stats?.netR != null ? `${stats.netR >= 0 ? '+' : ''}${stats.netR.toFixed(2)}R` : '—'}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-3.5 py-2.5">
                <div className="text-[11px] text-slate-400">Profit Factor</div>
                <div className="font-mono-num text-base font-semibold text-slate-100">
                  {stats?.profitFactor != null ? stats.profitFactor.toFixed(2) : '—'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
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
                  onClick={() => void api.clearSignals().then(loadLedger)}
                  className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-300 hover:text-rose-400 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            {savedSignals.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Saved Grade A, B, and C signals appear here with live forward outcome tracking.
              </div>
            ) : (
              <>
                <div className="sm:hidden divide-y divide-white/6">
                  {savedSignals.map((s, idx) => (
                    <div key={s.id || idx} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-semibold">
                          <span className="text-slate-100">{s.symbol}</span>
                          <span className="text-slate-500">· {s.timeframe}</span>
                          <span className={gradeStyle(s.grade).split(' ')[0]}>{s.grade}</span>
                          <span className={s.direction === 'buy' ? 'text-emerald-400' : 'text-rose-400'}>
                            {s.direction.toUpperCase()}
                          </span>
                        </div>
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
                          className="text-emerald-400 font-semibold cursor-pointer"
                        >
                          Trade
                        </button>
                      </div>
                      <div className="flex items-center justify-between font-mono-num text-slate-400">
                        <span>Entry {fmtPrice(s.entry, s.symbol)}</span>
                        <span>SL {fmtPrice(s.stopLoss, s.symbol)} / TP {fmtPrice(s.takeProfit, s.symbol)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-3 px-4 font-medium">Instrument</th>
                        <th className="py-3 px-3 font-medium">Grade</th>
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
                            {s.status === 'resolved'
                              ? `${s.outcome || 'resolved'} (${s.netR != null ? `${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(2)}R` : ''})`
                              : s.planStatus || s.status || 'open'}
                          </td>
                          <td className="py-2.5 px-4 text-right">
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
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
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
                      onClick={() => void api.patchTask({ id: t.id, action: 'run' }).then(loadTasks)}
                      className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="h-3 w-3" />
                      <span>Run now</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void api.patchTask({ id: t.id, action: 'toggle' }).then(loadTasks)}
                      className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Clock className="h-3 w-3" />
                      <span>{t.active ? 'Pause' : 'Resume'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void api.deleteTask(t.id).then(loadTasks)}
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
