import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  GitCompare,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import { api, fmtMoney, fmtPct, fmtPrice } from '../lib/api';
import type {
  Pattern5yBacktestFilter,
  SavedSignalReplayRunSummary,
  SignalReplayComparison,
  SignalReplayConfig,
  SignalReplayDecisionOutcome,
  SignalReplayEntryPolicy,
  SignalReplayExitManagement,
  SignalReplayGrade,
  SignalReplayJobState,
  SignalReplayMode,
  SignalReplayResult,
  SignalReplaySpreadModel,
  SignalReplayTimeframe,
  SignalReplayUnavailableDataPolicy,
  SubgroupMetricRow,
} from '../../shared/backtest-types';
import {
  DrawdownCurveChart,
  EquityCurveChart,
  MonthlyReturnsChart,
  RDistributionChart,
  SubgroupBarChart,
  WinLossDistributionBar,
} from './SignalBacktestCharts';

const QUICK_SYMBOLS = ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDJPY', 'XAUUSD', 'BTC-USD', 'AAPL'];
const ALL_GRADES: SignalReplayGrade[] = ['A', 'B', 'C', 'D'];
const ALL_REGIMES = [
  'strong_uptrend',
  'strong_downtrend',
  'weak_trend',
  'range_bound',
  'volatility_expansion',
  'volatility_contraction',
  'transition',
];

type ResultTab = 'overview' | 'quality' | 'walkforward' | 'trades' | 'decisions' | 'saved';

function defaultDateRange(tf: SignalReplayTimeframe): { start: string; end: string } {
  const end = new Date().toISOString().slice(0, 10);
  const days = tf === '1d' ? 365 : tf === '4h' ? 180 : 45;
  const start = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  return { start, end };
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function csvEscape(v: unknown): string {
  const s = v == null ? '' : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function SubgroupTable({ title, rows, note }: { title: string; rows: SubgroupMetricRow[]; note?: string }) {
  return (
    <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-200">{title}</span>
        {note && <span className="text-[11px] text-slate-400">{note}</span>}
      </div>
      {rows.length === 0 ? (
        <div className="px-4 py-5 text-xs text-slate-500">No observations in this category.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                <th className="text-left px-3 py-2 font-medium">Segment</th>
                <th className="text-right px-3 py-2 font-medium">Trades (n)</th>
                <th className="text-right px-3 py-2 font-medium">Win Rate</th>
                <th className="text-right px-3 py-2 font-medium">Expectancy</th>
                <th className="text-right px-3 py-2 font-medium">Profit Factor</th>
                <th className="text-right px-3 py-2 font-medium">Net P/L</th>
                <th className="text-right px-3 py-2 font-medium">Max DD</th>
                <th className="text-left px-3 py-2 font-medium">Sample Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {rows.map((r) => (
                <tr key={r.key} className="hover:bg-white/[0.02]">
                  <td className="px-3 py-2 text-slate-200 capitalize">{r.label}</td>
                  <td className="px-3 py-2 text-right font-mono-num text-slate-200">{r.trades}</td>
                  <td className="px-3 py-2 text-right font-mono-num text-slate-300">
                    {r.winRatePct != null ? `${r.winRatePct.toFixed(1)}%` : '—'}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono-num ${
                      (r.expectancyR ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {r.expectancyR != null
                      ? `${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(3)}R`
                      : '—'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-num text-slate-300">
                    {r.profitFactor != null ? r.profitFactor.toFixed(2) : '—'}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono-num ${
                      r.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {fmtMoney(r.netPnlUsd)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-num text-rose-300">
                    -{r.maxDrawdownPct.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2 text-[11px]">
                    {r.sampleAdequate ? (
                      <span className="text-emerald-400">Adequate (n≥{r.minimumSampleRequired})</span>
                    ) : (
                      <span className="text-amber-400">
                        Low sample (n={r.trades} &lt; {r.minimumSampleRequired})
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function SignalEngineBacktestPanel() {
  const initRange = useMemo(() => defaultDateRange('1h'), []);

  // --- Configuration state ---
  const [mode, setMode] = useState<SignalReplayMode>('signal_engine_replay');
  const [symbol, setSymbol] = useState('EURUSD');
  const [timeframe, setTimeframe] = useState<SignalReplayTimeframe>('1h');
  const [startDate, setStartDate] = useState(initRange.start);
  const [endDate, setEndDate] = useState(initRange.end);
  const [initialBalance, setInitialBalance] = useState(10000);
  const [accountCurrency, setAccountCurrency] = useState<'USD' | 'EUR' | 'GBP'>('USD');
  const [riskPerTradePct, setRiskPerTradePct] = useState(1.0);
  const [maxSimultaneousPositions, setMaxSimultaneousPositions] = useState(1);
  const [maxDailyTrades, setMaxDailyTrades] = useState(3);
  const [spreadModel, setSpreadModel] = useState<SignalReplaySpreadModel>('market_default');
  const [spreadBps, setSpreadBps] = useState(1.2);
  const [slippageBps, setSlippageBps] = useState(0.5);
  const [commissionPerLotUsd, setCommissionPerLotUsd] = useState(7.0);
  const [leverage, setLeverage] = useState(100);
  const [entryPolicy, setEntryPolicy] = useState<SignalReplayEntryPolicy>('next_bar_open');
  const [gradesIncluded, setGradesIncluded] = useState<SignalReplayGrade[]>(['A', 'B']);
  const [directionFilter, setDirectionFilter] = useState<'both' | 'buy' | 'sell'>('both');
  const [regimesIncluded, setRegimesIncluded] = useState<string[]>([]);
  const [enforceOriginalGates, setEnforceOriginalGates] = useState(true);
  const [unavailableDataPolicy, setUnavailableDataPolicy] =
    useState<SignalReplayUnavailableDataPolicy>('mark_incomplete_continue');
  const [exitManagement, setExitManagement] =
    useState<SignalReplayExitManagement>('signal_fixed_sl_tp');
  const [pattern5yFilter, setPattern5yFilter] = useState<Pattern5yBacktestFilter>('off');
  const [autoSave, setAutoSave] = useState(true);
  const [runName, setRunName] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // --- Job & Result state ---
  const [job, setJob] = useState<SignalReplayJobState | null>(null);
  const [result, setResult] = useState<SignalReplayResult | null>(null);
  const [error, setError] = useState('');
  const [staleFailure, setStaleFailure] = useState<{
    failedAt: string;
    symbol: string;
    timeframe: string;
    mode: SignalReplayMode;
    enforceOriginalGates: boolean;
    error: string;
  } | null>(null);
  const [runningMeta, setRunningMeta] = useState<{
    symbol: string;
    timeframe: string;
    mode: SignalReplayMode;
    enforceOriginalGates: boolean;
    startedAt: string;
  } | null>(null);
  const lastSubmittedRef = useRef<{
    symbol: string;
    timeframe: string;
    mode: SignalReplayMode;
    enforceOriginalGates: boolean;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<ResultTab>('overview');
  const pollTimerRef = useRef<number | null>(null);

  // --- Saved Runs & Comparison ---
  const [savedRuns, setSavedRuns] = useState<SavedSignalReplayRunSummary[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [savedError, setSavedError] = useState('');
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);
  const [comparison, setComparison] = useState<SignalReplayComparison | null>(null);
  const [comparing, setComparing] = useState(false);

  // --- Trades & Decisions filters + pagination ---
  const [tradeDirFilter, setTradeDirFilter] = useState<'all' | 'buy' | 'sell'>('all');
  const [tradeOutcomeFilter, setTradeOutcomeFilter] = useState<'all' | 'win' | 'loss' | 'breakeven'>('all');
  const [tradePage, setTradePage] = useState(1);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

  const [decisionFilter, setDecisionFilter] = useState<'all' | SignalReplayDecisionOutcome>('all');
  const [decisionSearch, setDecisionSearch] = useState('');
  const [decisionPage, setDecisionPage] = useState(1);

  const isRunning = job?.status === 'running' || job?.status === 'queued';

  const loadSavedRuns = async () => {
    setSavedLoading(true);
    setSavedError('');
    try {
      const res = await api.listSignalReplayRuns(50);
      setSavedRuns(res.runs ?? []);
    } catch (err) {
      setSavedError(err instanceof Error ? err.message : 'Failed to load saved runs');
    } finally {
      setSavedLoading(false);
    }
  };

  useEffect(() => {
    void loadSavedRuns();
    return () => {
      if (pollTimerRef.current != null) window.clearTimeout(pollTimerRef.current);
    };
  }, []);

  const markRunFailed = (errMsg: string) => {
    setError(errMsg);
    setRunningMeta(null);
    const meta = lastSubmittedRef.current;
    setStaleFailure({
      failedAt: new Date().toISOString(),
      symbol: meta?.symbol ?? symbol.trim().toUpperCase(),
      timeframe: meta?.timeframe ?? timeframe,
      mode: meta?.mode ?? mode,
      enforceOriginalGates: meta?.enforceOriginalGates ?? enforceOriginalGates,
      error: errMsg,
    });
  };

  const pollJob = async (jobId: string) => {
    try {
      const state = await api.getSignalEngineJob(jobId);
      setJob(state);
      if (state.status === 'running' || state.status === 'queued') {
        pollTimerRef.current = window.setTimeout(() => void pollJob(jobId), 450);
      } else if (state.status === 'completed' && state.result) {
        setResult(state.result);
        setStaleFailure(null);
        setRunningMeta(null);
        setTradePage(1);
        setDecisionPage(1);
        setActiveTab('overview');
        void loadSavedRuns();
      } else if (state.status === 'failed' || state.status === 'cancelled') {
        markRunFailed(state.error || 'Backtest stopped.');
      }
    } catch (err) {
      markRunFailed(
        err instanceof Error ? err.message : 'Lost connection while polling backtest job.',
      );
      setJob(null);
    }
  };

  const handleStart = async (e: FormEvent) => {
    e.preventDefault();
    if (pollTimerRef.current != null) window.clearTimeout(pollTimerRef.current);
    setError('');
    setComparison(null);

    const symUpper = symbol.trim().toUpperCase();
    lastSubmittedRef.current = {
      symbol: symUpper,
      timeframe,
      mode,
      enforceOriginalGates,
    };
    setRunningMeta({
      symbol: symUpper,
      timeframe,
      mode,
      enforceOriginalGates,
      startedAt: new Date().toISOString(),
    });

    const payload: Partial<SignalReplayConfig> & { autoSave: boolean; name?: string } = {
      mode,
      symbol: symUpper,
      startDate,
      endDate,
      timeframe,
      initialBalance: Number(initialBalance) || 10000,
      accountCurrency,
      riskPerTradePct: Number(riskPerTradePct) || 1.0,
      maxSimultaneousPositions: Number(maxSimultaneousPositions) || 1,
      maxDailyTrades: Number(maxDailyTrades) || 3,
      spreadModel,
      spreadBps: Number(spreadBps),
      slippageBps: Number(slippageBps),
      commissionPerLotUsd: Number(commissionPerLotUsd),
      leverage: Number(leverage) || 100,
      entryPolicy,
      gradesIncluded: gradesIncluded.length ? gradesIncluded : ['A', 'B'],
      directionFilter,
      regimesIncluded,
      enforceOriginalGates,
      unavailableDataPolicy,
      exitManagement,
      pattern5yFilter,
      autoSave,
      name: runName.trim() || undefined,
    };

    try {
      const res = await api.startSignalEngineBacktest(payload);
      setJob({
        jobId: res.jobId,
        status: 'running',
        progressPct: 2,
        phase: 'Queued on server',
        processedBars: 0,
        totalBars: 0,
        startedAt: Date.now(),
        updatedAt: Date.now(),
      });
      void pollJob(res.jobId);
    } catch (err) {
      markRunFailed(
        err instanceof Error ? err.message : 'Failed to start signal-engine backtest',
      );
    }
  };

  const handleCancel = async () => {
    if (!job) return;
    try {
      await api.cancelSignalEngineJob(job.jobId);
    } catch {
      // ignore
    }
  };

  const handleLoadSaved = async (id: string) => {
    setError('');
    try {
      const res = await api.getSignalReplayRun(id);
      if (res.result) {
        setResult(res.result);
        setStaleFailure(null);
        setTradePage(1);
        setDecisionPage(1);
        setActiveTab('overview');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load saved run');
    }
  };

  const handleDeleteSaved = async (id: string) => {
    try {
      await api.deleteSignalReplayRun(id);
      setSelectedCompareIds((prev) => prev.filter((x) => x !== id));
      void loadSavedRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete saved run');
    }
  };

  const handleCompare = async () => {
    if (selectedCompareIds.length < 2) return;
    setComparing(true);
    setError('');
    try {
      const res = await api.compareSignalReplayRuns(selectedCompareIds);
      setComparison(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed');
    } finally {
      setComparing(false);
    }
  };

  const toggleGrade = (g: SignalReplayGrade) => {
    setGradesIncluded((prev) =>
      prev.includes(g) ? (prev.length > 1 ? prev.filter((x) => x !== g) : prev) : [...prev, g],
    );
  };

  const toggleRegime = (r: string) => {
    setRegimesIncluded((prev) =>
      prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r],
    );
  };

  // Filtered & paginated trades
  const filteredTrades = useMemo(() => {
    if (!result) return [];
    return result.trades.filter((t) => {
      if (tradeDirFilter !== 'all' && t.direction !== tradeDirFilter) return false;
      if (tradeOutcomeFilter !== 'all' && t.outcome !== tradeOutcomeFilter) return false;
      return true;
    });
  }, [result, tradeDirFilter, tradeOutcomeFilter]);

  const TRADES_PER_PAGE = 25;
  const totalTradePages = Math.max(1, Math.ceil(filteredTrades.length / TRADES_PER_PAGE));
  const pagedTrades = filteredTrades.slice(
    (tradePage - 1) * TRADES_PER_PAGE,
    tradePage * TRADES_PER_PAGE,
  );

  // Filtered & paginated decisions
  const filteredDecisions = useMemo(() => {
    if (!result) return [];
    const q = decisionSearch.trim().toLowerCase();
    return result.decisions.filter((d) => {
      if (decisionFilter !== 'all' && d.outcome !== decisionFilter) return false;
      if (
        q &&
        !d.reason.toLowerCase().includes(q) &&
        !(d.setupLabel || '').toLowerCase().includes(q) &&
        !d.regime.toLowerCase().includes(q) &&
        !d.timestamp.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [result, decisionFilter, decisionSearch]);

  const DECISIONS_PER_PAGE = 40;
  const totalDecisionPages = Math.max(1, Math.ceil(filteredDecisions.length / DECISIONS_PER_PAGE));
  const pagedDecisions = filteredDecisions.slice(
    (decisionPage - 1) * DECISIONS_PER_PAGE,
    decisionPage * DECISIONS_PER_PAGE,
  );

  const csvMetadataHeaderLines = (res: SignalReplayResult): string[] => {
    const missingSummary = (res.dataQuality.missingInputsDetail ?? [])
      .map((m) => `${m.input} (${m.status}; gates: ${m.affectedGates.join('|')})`)
      .join(' ; ');
    return [
      `# symbol=${res.config.symbol},timeframe=${res.config.timeframe},mode=${res.mode},headlineSource=${res.headlineSource ?? 'signal_engine'},completenessPct=${res.dataQuality.completenessScorePct},parityStatus=${res.signalAccuracy.parityStatus ?? 'unknown'}`,
      `# requestedRange=${res.dataQuality.requestedStartDate ?? res.config.startDate}..${res.dataQuality.requestedEndDate ?? res.config.endDate},evaluatedRange=${res.dataQuality.actualStartDate ?? 'n/a'}..${res.dataQuality.actualEndDate ?? 'n/a'},truncated=${Boolean(res.dataQuality.truncated)},candleWindowHash=${res.determinism?.candleWindowHash ?? 'n/a'},resultHash=${res.determinism?.resultHash ?? 'n/a'}`,
      `# missingInputs=${missingSummary || 'none'},unreproducibleGates=${res.dataQuality.unreproducibleGates.join('|') || 'none'}`,
      `# exitFillAssumptions=${res.executionAssumptions.exitFillAssumptions?.disclosure ?? 'flat modeled spread/slippage'}`,
    ];
  };

  const exportTradesCsv = () => {
    if (!result) return;
    const headers = [
      'id',
      'symbol',
      'timeframe',
      'direction',
      'grade',
      'qualityScore',
      'setup',
      'regime',
      'mtfState',
      'mtfScore',
      'signalTimestamp',
      'entryTimestamp',
      'exitTimestamp',
      'entryPrice',
      'stopLoss',
      'takeProfit',
      'exitPrice',
      'exitReason',
      'ambiguousSameBar',
      'qty',
      'lots',
      'riskAmountUsd',
      'grossPnlUsd',
      'totalCostUsd',
      'netPnlUsd',
      'rMultipleNet',
      'mfeR',
      'maeR',
      'outcome',
    ];
    const lines = [
      ...csvMetadataHeaderLines(result),
      headers.join(','),
      ...result.trades.map((t) =>
        headers.map((h) => csvEscape((t as unknown as Record<string, unknown>)[h])).join(','),
      ),
    ];
    downloadBlob(
      `vbtdng-signal-backtest-trades-${result.config.symbol}-${result.config.timeframe}.csv`,
      lines.join('\n'),
      'text/csv;charset=utf-8',
    );
  };

  const exportDecisionsCsv = () => {
    if (!result) return;
    const headers = [
      'id',
      'timestamp',
      'symbol',
      'timeframe',
      'outcome',
      'strictLiveVerdict',
      'rawDirection',
      'grade',
      'qualityScore',
      'setupLabel',
      'regime',
      'mtfState',
      'mtfScore',
      'edgeR',
      'netRr',
      'failedGates',
      'unreproducibleGates',
      'executedTradeId',
      'reason',
    ];
    const lines = [
      ...csvMetadataHeaderLines(result),
      headers.join(','),
      ...result.decisions.map((d) =>
        [
          d.id,
          d.timestamp,
          d.symbol,
          d.timeframe,
          d.outcome,
          d.strictLiveVerdict,
          d.rawDirection,
          d.grade,
          d.qualityScore,
          d.setupLabel,
          d.regime,
          d.mtfState,
          d.mtfScore,
          d.edgeR,
          d.netRr,
          d.failedGates.join('|'),
          d.unreproducibleGates.join('|'),
          d.executedTradeId ?? '',
          d.reason,
        ]
          .map(csvEscape)
          .join(','),
      ),
    ];
    downloadBlob(
      `vbtdng-signal-backtest-decisions-${result.config.symbol}-${result.config.timeframe}.csv`,
      lines.join('\n'),
      'text/csv;charset=utf-8',
    );
  };

  const exportFullJson = () => {
    if (!result) return;
    downloadBlob(
      `vbtdng-signal-backtest-${result.config.symbol}-${result.config.timeframe}.json`,
      JSON.stringify(result, null, 2),
      'application/json',
    );
  };

  return (
    <div className="space-y-5">
      {/* Mode A vs Mode B Selector */}
      <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              AI Agent / Signal Engine Historical Replay
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Chronologically replays VBTDNG&apos;s production signal engine, 3-tier causal MTF, 7-state regime classifier, 18 research gates, and risk sizing. Paper simulation only.
            </p>
          </div>
          <div className="flex items-center rounded-lg bg-[#0A0D12] border border-white/10 p-1 text-xs">
            <button
              type="button"
              onClick={() => setMode('signal_engine_replay')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                mode === 'signal_engine_replay'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mode A · Signal Engine Replay
            </button>
            <button
              type="button"
              onClick={() => setMode('ai_agent_replay')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                mode === 'ai_agent_replay'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mode B · Full AI Agent Replay
            </button>
          </div>
        </div>

        {/* Configuration Form */}
        <form onSubmit={(e) => void handleStart(e)} className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400 mr-1">Quick instrument:</span>
            {QUICK_SYMBOLS.map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => setSymbol(sym)}
                className={`px-2 py-1 rounded border font-mono-num transition-colors ${
                  symbol === sym
                    ? 'bg-white/10 border-white/25 text-slate-100'
                    : 'bg-[#0A0D12] border-white/8 text-slate-400 hover:text-slate-200'
                }`}
              >
                {sym}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Instrument</label>
              <input
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                placeholder="EURUSD"
                className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Timeframe</label>
              <select
                value={timeframe}
                onChange={(e) => {
                  const tf = e.target.value as SignalReplayTimeframe;
                  setTimeframe(tf);
                  const r = defaultDateRange(tf);
                  setStartDate(r.start);
                  setEndDate(r.end);
                }}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="15m">15m</option>
                <option value="30m">30m</option>
                <option value="1h">1h</option>
                <option value="4h">4h</option>
                <option value="1d">1d</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Start Date</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">End Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Balance ({accountCurrency})</label>
              <input
                type="number"
                min={100}
                value={initialBalance}
                onChange={(e) => setInitialBalance(Number(e.target.value))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Risk / Trade (%)</label>
              <input
                type="number"
                step="0.05"
                min={0.05}
                max={20}
                value={riskPerTradePct}
                onChange={(e) => setRiskPerTradePct(Number(e.target.value))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center pt-1">
            <div>
              <div className="text-[11px] text-slate-400 mb-1">Signal Grades Included</div>
              <div className="flex items-center gap-1.5">
                {ALL_GRADES.map((g) => {
                  const active = gradesIncluded.includes(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => toggleGrade(g)}
                      className={`h-8 w-9 rounded-md border text-xs font-mono-num font-semibold transition-colors ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-500/45 text-emerald-300'
                          : 'bg-[#0A0D12] border-white/10 text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Direction Filter</label>
              <select
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value as 'both' | 'buy' | 'sell')}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="both">Both BUY &amp; SELL</option>
                <option value="buy">BUY Only</option>
                <option value="sell">SELL Only</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Exit Management</label>
              <select
                value={exitManagement}
                onChange={(e) => setExitManagement(e.target.value as SignalReplayExitManagement)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="signal_fixed_sl_tp">Signal Fixed SL / TP</option>
                <option value="recommended_by_regime">Regime Recommended Exit</option>
                <option value="partial_profit">Partial Profit (50% @ 1R + BE)</option>
                <option value="breakeven_move">Move SL to Breakeven @ 1R</option>
                <option value="trailing_stop">Trailing Stop after 1R</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Missing Historical Data Policy</label>
              <select
                value={unavailableDataPolicy}
                onChange={(e) =>
                  setUnavailableDataPolicy(e.target.value as SignalReplayUnavailableDataPolicy)
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="mark_incomplete_continue">Mark Incomplete Experiment &amp; Replay</option>
                <option value="strict_block">Strict Live Parity (Block if Calendar Missing)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                5-Year Pattern Backtest Experiment Filter (Causal)
              </label>
              <select
                value={pattern5yFilter}
                onChange={(e) => setPattern5yFilter(e.target.value as Pattern5yBacktestFilter)}
                className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              >
                <option value="off">Off (Default — No Backtest Filter)</option>
                <option value="confirms_only">Backtest Filter: 5Y Confirms Only</option>
                <option value="exclude_contradicts">Backtest Filter: Exclude 5Y Contradicts</option>
              </select>
            </div>
            <div className="sm:col-span-1 lg:col-span-3 text-[11px] text-slate-400 pt-3">
              Backtest experiment filter only — actively filters backtest entries using strictly causal daily bars &le; signal timestamp. Does NOT affect live signal grades or live 5Y shadow rules.
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enforceOriginalGates}
                  onChange={(e) => setEnforceOriginalGates(e.target.checked)}
                  className="rounded border-white/20 bg-[#0A0D12]"
                />
                Enforce original 18 production research gates
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => setAutoSave(e.target.checked)}
                  className="rounded border-white/20 bg-[#0A0D12]"
                />
                Save run automatically
              </label>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-sky-400 hover:text-sky-300 text-xs underline underline-offset-2"
              >
                {showAdvanced ? 'Hide execution & regime settings' : 'Execution costs, limits & regime filters'}
              </button>
            </div>

            <div className="flex items-center gap-2">
              {isRunning ? (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  className="h-9 px-4 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5" />
                  Cancel
                </button>
              ) : (
                <button
                  type="submit"
                  className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run Signal-Engine Backtest
                </button>
              )}
            </div>
          </div>

          {showAdvanced && (
            <div className="pt-3 mt-2 border-t border-white/8 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Currency</label>
                  <select
                    value={accountCurrency}
                    onChange={(e) => setAccountCurrency(e.target.value as 'USD' | 'EUR' | 'GBP')}
                    className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                  >
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Max Open Pos</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={maxSimultaneousPositions}
                    onChange={(e) => setMaxSimultaneousPositions(Number(e.target.value))}
                    className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Max Daily Trades</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={maxDailyTrades}
                    onChange={(e) => setMaxDailyTrades(Number(e.target.value))}
                    className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Entry Policy</label>
                  <select
                    value={entryPolicy}
                    onChange={(e) => setEntryPolicy(e.target.value as SignalReplayEntryPolicy)}
                    className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                  >
                    <option value="next_bar_open">Next Bar Open</option>
                    <option value="next_bar_open_plus_delay">Next Bar + 1 Delay</option>
                    <option value="limit_at_signal_entry">Limit @ Signal Entry</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Spread Model</label>
                  <select
                    value={spreadModel}
                    onChange={(e) => setSpreadModel(e.target.value as SignalReplaySpreadModel)}
                    className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                  >
                    <option value="market_default">Market Default</option>
                    <option value="fixed_bps">Fixed bps</option>
                    <option value="atr_scaled">ATR Scaled</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Spread / Slip (bps)</label>
                  <div className="grid grid-cols-2 gap-1">
                    <input
                      type="number"
                      step="0.1"
                      min={0}
                      value={spreadBps}
                      onChange={(e) => setSpreadBps(Number(e.target.value))}
                      title="Spread bps"
                      className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                    />
                    <input
                      type="number"
                      step="0.1"
                      min={0}
                      value={slippageBps}
                      onChange={(e) => setSlippageBps(Number(e.target.value))}
                      title="Slippage bps"
                      className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Comm $/Lot · Lev</label>
                  <div className="grid grid-cols-2 gap-1">
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      value={commissionPerLotUsd}
                      onChange={(e) => setCommissionPerLotUsd(Number(e.target.value))}
                      title="Commission per lot (USD)"
                      className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                    />
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={leverage}
                      onChange={(e) => setLeverage(Number(e.target.value))}
                      title="Leverage"
                      className="w-full h-9 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-end">
                <div>
                  <div className="text-[11px] text-slate-400 mb-1">
                    Market Regimes Filter (leave empty for all 7 regimes)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_REGIMES.map((r) => {
                      const active = regimesIncluded.includes(r);
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => toggleRegime(r)}
                          className={`px-2 py-1 rounded text-[11px] border capitalize transition-colors ${
                            active
                              ? 'bg-sky-500/20 border-sky-500/45 text-sky-300'
                              : 'bg-[#0A0D12] border-white/10 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {r.replace(/_/g, ' ')}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Optional Run Label (for Saved Runs &amp; Comparison)
                  </label>
                  <input
                    value={runName}
                    onChange={(e) => setRunName(e.target.value)}
                    placeholder="e.g. EURUSD 1h Grade A+B Baseline"
                    className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                  />
                </div>
              </div>
            </div>
          )}
        </form>

        {/* Live Progress Indicator */}
        {isRunning && job && (
          <div className="rounded-lg bg-[#0D1117] border border-sky-500/30 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-sky-300 font-medium">{job.phase}</span>
              <span className="font-mono-num text-slate-300">
                {job.progressPct}%{job.totalBars > 0 ? ` (${job.processedBars}/${job.totalBars} bars)` : ''}
              </span>
            </div>
            <div className="h-2 w-full rounded bg-white/8 overflow-hidden">
              <div
                style={{ width: `${Math.max(3, job.progressPct)}%` }}
                className="h-full bg-sky-400 transition-all duration-300"
              />
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Results Navigation Tabs (always show Saved Runs tab even before running!) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 pb-2">
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {(
            [
              { id: 'overview', label: 'Overview & Charts', disabled: !result },
              {
                id: 'quality',
                label:
                  result?.headlineSource === 'stored_ai_agent'
                    ? 'Signal Quality (Mode A Benchmark)'
                    : 'Signal Quality & Accuracy',
                disabled: !result,
              },
              { id: 'walkforward', label: 'Chronological Split (60 / 20 / 20)', disabled: !result },
              {
                id: 'trades',
                label: `Trades${result ? ` (${result.trades.length})` : ''}`,
                disabled: !result,
              },
              {
                id: 'decisions',
                label:
                  result?.headlineSource === 'stored_ai_agent'
                    ? `Decisions (Mode A Benchmark: ${result.decisions.length})`
                    : `Decisions${result ? ` (${result.decisions.length})` : ''}`,
                disabled: !result,
              },
              { id: 'saved', label: `Saved Runs (${savedRuns.length})`, disabled: false },
            ] as Array<{ id: ResultTab; label: string; disabled: boolean }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={t.disabled}
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                activeTab === t.id
                  ? 'bg-white/10 text-slate-100 border border-white/15'
                  : t.disabled
                    ? 'text-slate-600 cursor-not-allowed'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {result && (
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={exportTradesCsv}
              className="px-2.5 py-1.5 rounded-lg bg-[#11161D] hover:bg-white/8 border border-white/10 text-slate-300 inline-flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Trades CSV
            </button>
            <button
              type="button"
              onClick={exportDecisionsCsv}
              className="px-2.5 py-1.5 rounded-lg bg-[#11161D] hover:bg-white/8 border border-white/10 text-slate-300 inline-flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Decisions CSV
            </button>
            <button
              type="button"
              onClick={exportFullJson}
              className="px-2.5 py-1.5 rounded-lg bg-[#11161D] hover:bg-white/8 border border-white/10 text-slate-300 inline-flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              JSON
            </button>
          </div>
        )}
      </div>

      {/* Empty State when no active result & not on Saved Runs */}
      {!result && activeTab !== 'saved' && (
        <div className="rounded-xl bg-[#11161D] border border-white/8 p-8 text-center space-y-2">
          <div className="text-sm font-medium text-slate-200">
            Ready to replay VBTDNG&apos;s production signal engine historically
          </div>
          <p className="text-xs text-slate-400 max-w-xl mx-auto">
            Select an instrument (such as EURUSD), timeframe, date window, and risk settings above, then click <strong className="text-slate-200">Run Signal-Engine Backtest</strong> to evaluate historical profitability, signal accuracy, drawdowns, market-regime splits, and walk-forward out-of-sample evidence.
          </p>
        </div>
      )}

      {/* ACTIVE-RUN WATERMARK BANNER WHEN PREVIOUS RESULTS ARE SHOWN DURING A NEW RUN */}
      {result && isRunning && activeTab !== 'saved' && (
        <div className="rounded-xl bg-amber-500/15 border-2 border-amber-400/60 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-200 font-semibold text-xs">
              <RefreshCw className="w-4 h-4 text-amber-300 animate-spin shrink-0" />
              <span>
                PREVIOUS RUN SHOWN — REPLAYING {runningMeta?.symbol ?? symbol} ·{' '}
                {runningMeta?.timeframe ?? timeframe}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setStaleFailure(null);
              }}
              className="px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-[11px] font-medium text-amber-100 cursor-pointer"
            >
              Clear Previous Results
            </button>
          </div>
          <p className="text-xs text-amber-100/90">
            The dimmed panels below belong to your earlier completed run (
            <span className="font-mono-num">
              {result.config.symbol} · {result.config.timeframe} ·{' '}
              {result.mode === 'ai_agent_replay' ? 'Mode B' : 'Mode A'} · Gates{' '}
              {result.config.enforceOriginalGates ? 'ON' : 'OFF'} ·{' '}
              {result.runAt.slice(0, 19).replace('T', ' ')} UTC
            </span>
            ), NOT the in-progress{' '}
            <span className="font-mono-num">
              {runningMeta?.symbol ?? symbol} · {runningMeta?.timeframe ?? timeframe}
            </span>{' '}
            replay.
          </p>
        </div>
      )}

      {/* STALE-RESULT WARNING BANNER WHEN LATEST RUN FAILED / TIMED OUT / CANCELLED */}
      {result && staleFailure && !isRunning && activeTab !== 'saved' && (
        <div className="rounded-xl bg-rose-500/15 border-2 border-rose-500/60 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-rose-200 font-semibold text-xs">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>STALE RESULTS — SHOWN NUMBERS ARE FROM AN EARLIER RUN</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setStaleFailure(null);
              }}
              className="px-2.5 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[11px] font-medium text-rose-100 cursor-pointer"
            >
              Clear Stale Results
            </button>
          </div>
          <p className="text-xs text-rose-200/90">
            Latest run ({staleFailure.symbol} · {staleFailure.timeframe} ·{' '}
            {staleFailure.mode === 'ai_agent_replay' ? 'Mode B' : 'Mode A'} · Gates{' '}
            {staleFailure.enforceOriginalGates ? 'ON' : 'OFF'}) failed at{' '}
            <span className="font-mono-num">{staleFailure.failedAt.slice(0, 19).replace('T', ' ')} UTC</span>:{' '}
            <strong>{staleFailure.error}</strong>. The cards below still reflect the older completed run (
            <span className="font-mono-num">
              {result.config.symbol} · {result.config.timeframe} ·{' '}
              {result.runAt.slice(0, 19).replace('T', ' ')} UTC
            </span>
            ).
          </p>
        </div>
      )}

      {/* DATA QUALITY & COMPLETENESS DISCLOSURE BANNER (shown whenever a result is loaded) */}
      {result && activeTab !== 'saved' && (
        <div
          className={`rounded-xl border p-4 space-y-3 transition-opacity ${
            isRunning
              ? 'opacity-50 border-amber-500/40 bg-amber-500/[0.04]'
              : staleFailure
                ? 'opacity-75 border-rose-500/40 bg-rose-500/[0.04]'
                : result.dataQuality.isIncompleteDataExperiment
                  ? 'bg-amber-500/[0.06] border-amber-500/30'
                  : 'bg-emerald-500/[0.05] border-emerald-500/25'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {result.dataQuality.isIncompleteDataExperiment ? (
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <span className="text-xs font-semibold text-slate-100">
                {result.dataQuality.suppressHeadlineExpectancy
                  ? `Incomplete Historical Data Experiment · Data Completeness ${result.dataQuality.completenessScorePct}% (<${result.dataQuality.minDecisionGradeCompletenessPct ?? 95}% — Not Decision-Grade)`
                  : result.dataQuality.isIncompleteDataExperiment
                    ? `Incomplete Historical Data Experiment · Data Completeness ${result.dataQuality.completenessScorePct}%`
                    : `Historical Data Completeness ${result.dataQuality.completenessScorePct}% (Decision-Grade)`}
              </span>
              {result.signalAccuracy.parityStatus && (
                <span
                  className={`text-[10px] font-mono-num px-2 py-0.5 rounded border ${
                    result.signalAccuracy.parityStatus === 'full_parity'
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : result.signalAccuracy.parityStatus === 'partial_parity'
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                        : 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                  }`}
                >
                  {result.signalAccuracy.parityStatus === 'full_parity'
                    ? 'Full Live Parity'
                    : result.signalAccuracy.parityStatus === 'partial_parity'
                      ? 'Partial Parity (Unreproducible Gates Excluded)'
                      : 'Production Gates OFF (Ungated)'}
                </span>
              )}
            </div>
            <span className="text-[11px] font-mono-num text-slate-400 break-words">
              {result.config.symbol} · {result.config.timeframe} · Source: {result.dataQuality.dataSource} ({result.dataQuality.timezone})
              {result.determinism?.candleWindowHash
                ? ` · Candles: ${result.determinism.candleWindowHash}`
                : ''}
              {result.determinism?.resultHash
                ? ` · Result: ${result.determinism.resultHash}`
                : ''}{' '}
              · {result.engineVersion}
            </span>
          </div>

          {/* DATE RANGE TRUNCATION WARNING BANNER */}
          {result.dataQuality.truncated && (
            <div className="rounded-lg bg-amber-500/15 border border-amber-500/45 px-3 py-2 text-xs text-amber-100 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  Date Range Truncated — Requested {result.dataQuality.requestedStartDate} →{' '}
                  {result.dataQuality.requestedEndDate} ({result.dataQuality.requestedSpanDays}d) · Evaluated{' '}
                  {result.dataQuality.actualStartDate ?? '—'} → {result.dataQuality.actualEndDate ?? '—'} (
                  {result.dataQuality.actualSpanDays}d)
                </div>
                {result.dataQuality.truncationReason && (
                  <div className="text-[11px] text-amber-200/90">
                    {result.dataQuality.truncationReason}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 text-[11px]">
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Evaluated Window</div>
              <div className="font-mono-num text-slate-200 mt-0.5">
                {result.dataQuality.actualStartDate ?? '—'} → {result.dataQuality.actualEndDate ?? '—'}
              </div>
            </div>
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Eval / Warmup Bars</div>
              <div className="font-mono-num text-slate-200 mt-0.5">
                {result.dataQuality.evaluationCandles} / {result.dataQuality.warmupCandles}
              </div>
            </div>
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Causal HTF ({result.dataQuality.higherTimeframes.middleTf}/{result.dataQuality.higherTimeframes.higherTf})</div>
              <div className="font-mono-num text-emerald-300 mt-0.5">
                {result.dataQuality.higherTimeframes.middleCompletedBars} / {result.dataQuality.higherTimeframes.higherCompletedBars} bars
              </div>
            </div>
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Hist. Calendar</div>
              <div className={`font-mono-num mt-0.5 ${result.dataQuality.components.historicalCalendar.available ? 'text-emerald-300' : 'text-amber-300'}`}>
                {result.dataQuality.components.historicalCalendar.available ? 'Available' : 'Unavailable'}
              </div>
            </div>
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Hist. News/Sent</div>
              <div className={`font-mono-num mt-0.5 ${result.dataQuality.components.historicalSentiment.available ? 'text-emerald-300' : 'text-amber-300'}`}>
                {result.dataQuality.components.historicalSentiment.available ? 'Available' : 'Unavailable'}
              </div>
            </div>
            <div className="rounded-lg bg-[#0D1117] border border-white/8 px-2.5 py-1.5">
              <div className="text-slate-500">Hist. Tick Spread</div>
              <div className="font-mono-num text-amber-300 mt-0.5">
                Modeled ({result.config.spreadBps} bps)
              </div>
            </div>
          </div>

          {/* EXPLICIT MISSING INPUTS & AFFECTED GATES TABLE */}
          {result.dataQuality.missingInputsDetail && result.dataQuality.missingInputsDetail.length > 0 && (
            <div className="rounded-lg bg-[#0D1117] border border-amber-500/25 overflow-hidden">
              <div className="px-3 py-1.5 border-b border-white/6 text-[11px] font-medium text-amber-200">
                Missing Historical Inputs &amp; Affected Gates (Included in JSON &amp; CSV Exports)
              </div>
              <div className="divide-y divide-white/5 text-[11px]">
                {result.dataQuality.missingInputsDetail.map((item) => (
                  <div key={item.input} className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-200 font-medium">{item.input}</span>
                    <span className="font-mono-num text-amber-300">
                      {item.status.toUpperCase()} · Gates: {item.affectedGates.join(', ')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.pattern5yReport && result.pattern5yReport.filter !== 'off' && (
            <div className="rounded-lg bg-[#0D1117] border border-purple-500/30 px-3 py-2 text-[11px] text-purple-200 space-y-0.5">
              <div className="font-semibold">
                5-Year Pattern Backtest Experiment Filter ({result.pattern5yReport.filter}) — Excluded{' '}
                {result.pattern5yReport.filteredOutCount} of {result.pattern5yReport.evaluatedSignals}{' '}
                candidate(s)
              </div>
              <div className="text-purple-200/90">{result.pattern5yReport.disclosure}</div>
            </div>
          )}

          {result.aiAgentReplay.requested && (
            <div className="rounded-lg bg-[#0D1117] border border-sky-500/30 px-3 py-2.5 text-xs space-y-1">
              <div className="font-semibold text-sky-300">
                Mode B · Full AI Agent Historical Replay Disclosure
              </div>
              <p className="text-slate-300">{result.aiAgentReplay.honestSummary}</p>
              <div className="font-mono-num text-[11px] text-slate-300 pt-1">
                Stored Agent Decisions: {result.aiAgentReplay.storedDecisionsBeforeGradeFilter ?? result.aiAgentReplay.storedAgentDecisionsFound} · Executed Trades:{' '}
                {result.aiAgentReplay.replayedTrades} · Excluded by Grade Filter:{' '}
                {result.aiAgentReplay.excludedByGradeFilter ?? 0}
                {result.aiAgentReplay.excludedByGradeBreakdown &&
                Object.keys(result.aiAgentReplay.excludedByGradeBreakdown).length > 0
                  ? ` (${Object.entries(result.aiAgentReplay.excludedByGradeBreakdown)
                      .map(([g, c]) => `${g}: ${c}`)
                      .join(', ')})`
                  : ''}{' '}
                · Net Return: {fmtPct(result.overall.netReturnPct)} · Win Rate:{' '}
                {result.overall.winRatePct != null
                  ? `${result.overall.winRatePct.toFixed(1)}%`
                  : '—'}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 1: OVERVIEW & 8 CHARTS */}
      {result && activeTab === 'overview' && (
        <div className={`space-y-5 transition-opacity ${isRunning ? 'opacity-50' : staleFailure ? 'opacity-80' : ''}`}>
          {result.headlineSource === 'stored_ai_agent' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sky-500/10 border border-sky-500/30 px-3.5 py-2 text-xs text-sky-200">
              <span>
                <strong>Mode B — Stored AI Agent Executions Only</strong> (
                {result.overall.totalTrades} stored agent trade(s); KPIs, charts, grade breakdown, chronological split &amp; Trades tab reflect Mode B only).
              </span>
              {result.benchmarkOverall && (
                <span className="font-mono-num text-[11px] text-slate-300">
                  Mode A Benchmark: {result.benchmarkOverall.totalTrades} trades ·{' '}
                  {fmtPct(result.benchmarkOverall.netReturnPct)} · Exp{' '}
                  {result.benchmarkOverall.expectancyR != null
                    ? `${result.benchmarkOverall.expectancyR >= 0 ? '+' : ''}${result.benchmarkOverall.expectancyR.toFixed(2)}R`
                    : '—'}
                </span>
              )}
            </div>
          )}

          {/* Primary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {[
              {
                label: 'Net Return',
                val: fmtPct(result.overall.netReturnPct),
                sub: fmtMoney(result.overall.netPnlUsd),
                tone: result.overall.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400',
              },
              {
                label: 'Final Balance',
                val: fmtMoney(result.overall.finalBalanceUsd),
                sub: `Start ${fmtMoney(result.overall.initialBalanceUsd)}`,
              },
              {
                label: 'Profit Factor',
                val: result.overall.profitFactor != null ? result.overall.profitFactor.toFixed(2) : '—',
                sub: `GP ${fmtMoney(result.overall.grossProfitUsd)}`,
              },
              {
                label: 'Win Rate',
                val: result.overall.winRatePct != null ? `${result.overall.winRatePct.toFixed(1)}%` : '—',
                sub: `${result.overall.winningTrades}W / ${result.overall.losingTrades}L / ${result.overall.breakevenTrades}BE`,
              },
              {
                label: 'Expectancy (Net)',
                val: result.dataQuality.suppressHeadlineExpectancy
                  ? 'Suppressed'
                  : result.overall.expectancyR != null
                    ? `${result.overall.expectancyR >= 0 ? '+' : ''}${result.overall.expectancyR.toFixed(3)}R`
                    : '—',
                tone: result.dataQuality.suppressHeadlineExpectancy
                  ? 'text-amber-300'
                  : (result.overall.expectancyR ?? 0) >= 0
                    ? 'text-emerald-400'
                    : 'text-rose-400',
                sub: result.dataQuality.suppressHeadlineExpectancy
                  ? `<${result.dataQuality.minDecisionGradeCompletenessPct ?? 95}% completeness`
                  : `Avg RR ${result.overall.avgAchievedRr != null ? result.overall.avgAchievedRr.toFixed(2) : '—'}`,
              },
              {
                label: 'Sharpe Ratio',
                val: result.overall.sharpeRatio != null ? result.overall.sharpeRatio.toFixed(2) : '—',
                tone:
                  result.overall.sharpeRatio != null && result.overall.sharpeRatio >= 1
                    ? 'text-emerald-400'
                    : result.overall.sharpeRatio != null && result.overall.sharpeRatio < 0
                      ? 'text-rose-400'
                      : 'text-slate-100',
                sub: 'Annualized trade-ret',
              },
              {
                label: 'Max Drawdown',
                val: `-${result.overall.maxDrawdownPct.toFixed(2)}%`,
                tone: 'text-rose-400',
                sub: fmtMoney(-result.overall.maxDrawdownUsd),
              },
              {
                label: 'Executed Trades',
                val: String(result.overall.totalTrades),
                sub: result.overall.sampleAdequate
                  ? `Adequate (≥${result.overall.minimumSampleRequired})`
                  : `Low sample (<${result.overall.minimumSampleRequired})`,
                tone: result.overall.sampleAdequate ? 'text-slate-100' : 'text-amber-300',
              },
            ].map((k) => (
              <div key={k.label} className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-[11px] text-slate-400">{k.label}</div>
                <div className={`font-mono-num text-base font-semibold mt-1 ${k.tone || 'text-slate-100'}`}>
                  {k.val}
                </div>
                <div className="text-[10px] font-mono-num text-slate-500 mt-0.5 truncate">{k.sub}</div>
              </div>
            ))}
          </div>

          {/* Secondary Execution, Avg Win/Loss, Exit Split & Cost Metrics Strip */}
          <div className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-3 text-xs">
            <div>
              <div className="text-[11px] text-slate-500">Avg Win ($ / R)</div>
              <div className="font-mono-num text-emerald-400 mt-0.5">
                {result.overall.avgWinUsd != null ? fmtMoney(result.overall.avgWinUsd) : '—'}
                {result.overall.avgWinR != null ? ` (+${result.overall.avgWinR.toFixed(2)}R)` : ''}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Avg Loss ($ / R)</div>
              <div className="font-mono-num text-rose-400 mt-0.5">
                {result.overall.avgLossUsd != null ? fmtMoney(result.overall.avgLossUsd) : '—'}
                {result.overall.avgLossR != null ? ` (${result.overall.avgLossR.toFixed(2)}R)` : ''}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Exit Split (TP/SL/Exp)</div>
              <div className="font-mono-num text-slate-200 mt-0.5">
                {result.overall.exitSplit
                  ? `${result.overall.exitSplit.takeProfit} TP / ${result.overall.exitSplit.stopLoss} SL / ${result.overall.exitSplit.expired} Exp`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Max Win / Loss Streak</div>
              <div className="font-mono-num text-slate-200 mt-0.5">
                {result.overall.maxConsecutiveWins}W / {result.overall.maxConsecutiveLosses}L
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Avg Hold Duration</div>
              <div className="font-mono-num text-slate-200 mt-0.5">
                {result.overall.avgHoldingBars} bars ({result.overall.avgHoldingHours}h)
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Spread Costs</div>
              <div className="font-mono-num text-slate-300 mt-0.5">
                {fmtMoney(result.overall.totalSpreadCostUsd)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Slippage Costs</div>
              <div className="font-mono-num text-slate-300 mt-0.5">
                {fmtMoney(result.overall.totalSlippageCostUsd)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Commissions / Fees</div>
              <div className="font-mono-num text-slate-300 mt-0.5">
                {fmtMoney(result.overall.totalCommissionCostUsd)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Total Friction</div>
              <div className="font-mono-num text-amber-300 mt-0.5">
                {fmtMoney(result.overall.totalTradingCostsUsd)}
              </div>
            </div>
          </div>

          {/* Backtest Exit Fill Assumptions & Live SL Slippage Disclosure */}
          {result.executionAssumptions.exitFillAssumptions && (
            <div className="rounded-xl bg-[#0D1117] border border-amber-500/25 px-4 py-3 text-[11px] space-y-1.5">
              <div className="font-semibold text-amber-200 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>Backtest Exit Fill Assumptions vs Live SL Slippage</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono-num text-slate-300">
                <div>
                  <span className="text-slate-500">TP Exits: </span>
                  {result.executionAssumptions.exitFillAssumptions.tpFillModel}
                </div>
                <div>
                  <span className="text-slate-500">SL / Trail / BE Exits: </span>
                  {result.executionAssumptions.exitFillAssumptions.slFillModel}
                </div>
              </div>
              <p className="text-slate-400">
                {result.executionAssumptions.exitFillAssumptions.disclosure}
              </p>
              {result.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution && (
                <div className="font-mono-num text-[10px] text-amber-200/90 pt-1 border-t border-white/6">
                  Applied SL slippage distribution (
                  {result.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution.source}, n=
                  {result.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution.sampleSize}): median{' '}
                  {result.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution.medianBps.toFixed(2)} bps · p75{' '}
                  {result.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution.p75Bps.toFixed(2)} bps
                </div>
              )}
            </div>
          )}

          {/* 8 Visual Charts Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">1. Equity Curve</div>
              <EquityCurveChart
                points={result.charts.equityCurve}
                initialBalance={result.overall.initialBalanceUsd}
              />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">2. Drawdown Curve</div>
              <DrawdownCurveChart points={result.charts.equityCurve} />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">3. Monthly Returns (%)</div>
              <MonthlyReturnsChart data={result.charts.monthlyReturns} />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">4. R-Multiple Distribution</div>
              <RDistributionChart bins={result.charts.rDistribution} />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">5. Win / Loss / Breakeven Distribution</div>
              <WinLossDistributionBar
                wins={result.overall.winningTrades}
                losses={result.overall.losingTrades}
                breakeven={result.overall.breakevenTrades}
                ambiguous={result.overall.ambiguousSameBarTrades}
              />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">6. Performance by Signal Grade</div>
              <SubgroupBarChart
                rows={result.breakdowns.byGrade}
                emptyLabel="No executed trades across grades."
              />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">7. Performance by Market Regime</div>
              <SubgroupBarChart
                rows={result.breakdowns.byRegime}
                emptyLabel="No executed trades across market regimes."
              />
            </div>
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-300 mb-2">8. BUY vs SELL Performance</div>
              <SubgroupBarChart
                rows={result.breakdowns.byDirection}
                emptyLabel="No BUY or SELL trades executed."
              />
            </div>
          </div>

          {result.warnings.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-1.5">
              <div className="text-xs font-medium text-amber-300">Audit &amp; Statistical Cautions</div>
              <ul className="list-disc pl-4 space-y-1 text-xs text-slate-400">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SIGNAL QUALITY & SIGNAL ACCURACY */}
      {result && activeTab === 'quality' && (
        <div className={`space-y-4 transition-opacity ${isRunning ? 'opacity-50' : staleFailure ? 'opacity-80' : ''}`}>
          {result.headlineSource === 'stored_ai_agent' && (
            <div className="rounded-xl bg-sky-500/12 border border-sky-500/40 px-4 py-3 text-xs text-sky-100 space-y-1">
              <div className="font-semibold text-sky-200">
                Mode A Benchmark — Not Mode B Stored Agent Executions
              </div>
              <p className="text-[11px] text-sky-200/90">
                The Signal Accuracy &amp; 18-Gate tables immediately below evaluate bar-by-bar deterministic Mode A engine decisions ({result.signalAccuracy.totalBarsEvaluated} bars, {result.benchmarkTradeCount ?? result.signalAccuracy.executedTrades} Mode A trades) as a benchmark. The Subgroup Breakdown tables underneath reflect Mode B&apos;s {result.overall.totalTrades} stored AI Agent execution(s) only.
              </p>
            </div>
          )}

          {/* Signal Accuracy Panel (distinct from trade profitability) */}
          <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-100">
                  {result.headlineSource === 'stored_ai_agent'
                    ? 'Signal Accuracy & Decision Distribution — Mode A Deterministic Benchmark'
                    : 'Signal Accuracy & Decision Distribution (Distinct from Account P/L)'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Evaluated {result.signalAccuracy.totalBarsEvaluated} historical bars · Actionable BUY/SELL:{' '}
                  {result.signalAccuracy.actionableSignals} · WAIT: {result.signalAccuracy.counts.WAIT} · Blocked by Gate:{' '}
                  {result.signalAccuracy.counts.BLOCKED_BY_GATE} · Rejected: {result.signalAccuracy.counts.REJECTED} · No Trade:{' '}
                  {result.signalAccuracy.counts.NO_TRADE}
                </p>
              </div>
              {!result.signalAccuracy.sampleAdequate && (
                <span className="text-[11px] font-mono-num text-amber-400">
                  Low actionable signal sample (n={result.signalAccuracy.actionableSignals} &lt; 20)
                </span>
              )}
            </div>

            {/* Candidate Funnel Arithmetic Reconciliation Strip */}
            {(() => {
              const sa = result.signalAccuracy;
              const cand = sa.directionalCandidates ?? 0;
              const act = sa.actionableSignals ?? 0;
              const blk = sa.gateBlockedNoTradeCount ?? sa.counts.BLOCKED_BY_GATE;
              const wl = sa.gateDowngradedWatchlistCount ?? 0;
              const rej = sa.configOrSlotRejectedCount ?? sa.counts.REJECTED;
              const sum = act + blk + wl + rej;
              return (
                <div className="rounded-lg bg-[#0D1117] border border-white/8 px-3 py-2 text-[11px] font-mono-num space-y-1">
                  <div className="text-slate-300 font-sans font-medium">
                    Directional Candidate Funnel Reconciliation
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-300">
                    <span className="text-slate-100 font-semibold">Candidates: {cand}</span>
                    <span className="text-slate-500">=</span>
                    <span className="text-emerald-400">Actionable BUY/SELL: {act}</span>
                    <span className="text-slate-500">+</span>
                    <span className="text-amber-300">Gate Blocked (NO_TRADE): {blk}</span>
                    <span className="text-slate-500">+</span>
                    <span className="text-sky-300">Gate Downgraded (WAIT/WATCHLIST): {wl}</span>
                    <span className="text-slate-500">+</span>
                    <span className="text-rose-300">Config / Filter / Slot Rejected: {rej}</span>
                    <span className={sum === cand ? 'text-emerald-400' : 'text-rose-400'}>
                      ({sum === cand ? `Reconciled: ${sum} = ${cand}` : `Sum ${sum} vs ${cand}`})
                    </span>
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs">
              {[
                {
                  label: `TP Before SL (n=${result.signalAccuracy.actionableEvaluatedCount ?? result.signalAccuracy.actionableSignals})`,
                  val:
                    result.signalAccuracy.tpBeforeSlPct != null
                      ? `${result.signalAccuracy.tpBeforeSlPct.toFixed(1)}%`
                      : '—',
                  tone: 'text-emerald-400',
                },
                {
                  label: `SL Before TP (n=${result.signalAccuracy.actionableEvaluatedCount ?? result.signalAccuracy.actionableSignals})`,
                  val:
                    result.signalAccuracy.slBeforeTpPct != null
                      ? `${result.signalAccuracy.slBeforeTpPct.toFixed(1)}%`
                      : '—',
                  tone: 'text-rose-400',
                },
                {
                  label: `Expired Signals (n=${result.signalAccuracy.actionableEvaluatedCount ?? result.signalAccuracy.actionableSignals})`,
                  val:
                    result.signalAccuracy.expiredPct != null
                      ? `${result.signalAccuracy.expiredPct.toFixed(1)}%`
                      : '—',
                },
                {
                  label:
                    result.signalAccuracy.gatesEnforced === false
                      ? 'Production Gates OFF'
                      : 'Gate Filtered % (Blk+WL)',
                  val:
                    result.signalAccuracy.gatesEnforced === false
                      ? `would block ${
                          result.signalAccuracy.wouldBeGateBlockedPct != null
                            ? `${result.signalAccuracy.wouldBeGateBlockedPct.toFixed(1)}%`
                            : '—'
                        }`
                      : result.signalAccuracy.gateRejectedPct != null
                        ? `${result.signalAccuracy.gateRejectedPct.toFixed(1)}%`
                        : '—',
                  tone: result.signalAccuracy.gatesEnforced === false ? 'text-sky-300' : 'text-amber-300',
                },
                {
                  label: 'WAIT -> Opportunity',
                  val:
                    result.signalAccuracy.waitDecisionsWithOpportunityPct != null
                      ? `${result.signalAccuracy.waitDecisionsWithOpportunityPct.toFixed(1)}%`
                      : '—',
                },
                {
                  label: 'Dir Acc +5 / +10 / +20',
                  val: `${result.signalAccuracy.directionalAccuracy.bars5Pct ?? '—'}% / ${
                    result.signalAccuracy.directionalAccuracy.bars10Pct ?? '—'
                  }% / ${result.signalAccuracy.directionalAccuracy.bars20Pct ?? '—'}%`,
                },
                {
                  label: 'Avg MFE',
                  val:
                    result.signalAccuracy.avgMfeR != null
                      ? `+${result.signalAccuracy.avgMfeR.toFixed(2)}R`
                      : '—',
                  tone: 'text-emerald-300',
                },
                {
                  label: 'Avg MAE',
                  val:
                    result.signalAccuracy.avgMaeR != null
                      ? `-${result.signalAccuracy.avgMaeR.toFixed(2)}R`
                      : '—',
                  tone: 'text-rose-300',
                },
              ].map((m) => (
                <div key={m.label} className="rounded-lg bg-[#0D1117] border border-white/8 p-2.5">
                  <div className="text-[10px] text-slate-500">{m.label}</div>
                  <div className={`font-mono-num text-xs font-semibold mt-1 ${m.tone || 'text-slate-200'}`}>
                    {m.val}
                  </div>
                </div>
              ))}
            </div>

            {result.signalAccuracy.signalOutcomeUniverseNote && (
              <div className="text-[11px] text-slate-400">
                {result.signalAccuracy.signalOutcomeUniverseNote}
              </div>
            )}
          </div>

          {/* PER-GATE REJECTION BREAKDOWN TABLE — ALL 18 PRODUCTION GATES */}
          {result.signalAccuracy.perGateRejections && result.signalAccuracy.perGateRejections.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-white/8 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">
                    All {result.signalAccuracy.perGateRejections.length} Production Research Gates (Passed / Rejected / Excluded)
                  </span>
                  <span className="text-[11px] font-mono-num text-slate-400">
                    {result.signalAccuracy.gatesEnforced === false
                      ? 'Logged in shadow while Production Gates OFF'
                      : result.signalAccuracy.parityStatus === 'partial_parity'
                        ? 'Partial Parity — Excluded gates show 0 rejections'
                        : 'Full Parity'}
                  </span>
                </div>
                {result.signalAccuracy.excludedUnreproducibleGates.length > 0 && (
                  <div className="text-[11px] font-mono-num text-amber-300/90 whitespace-normal break-words">
                    Excluded unreproducible inputs/gates (never counted as rejections):{' '}
                    {result.signalAccuracy.excludedUnreproducibleGates.join(', ')}
                  </div>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                      <th className="text-left px-3 py-2 font-medium">Gate</th>
                      <th className="text-right px-3 py-2 font-medium">Passed</th>
                      <th className="text-right px-3 py-2 font-medium">Rejected</th>
                      <th className="text-right px-3 py-2 font-medium">Excluded</th>
                      <th className="text-right px-3 py-2 font-medium">% Rejected</th>
                      <th className="text-right px-3 py-2 font-medium">Measured E[R] (Pass/Blk)</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-left px-3 py-2 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {result.signalAccuracy.perGateRejections.map((g) => {
                      const isExcluded = g.status === 'excluded_unreproducible' || !g.reproducible;
                      const rejected = isExcluded ? 0 : (g.rejectedCount ?? g.count);
                      const passed = isExcluded ? 0 : (g.passedCount ?? 0);
                      const excluded = g.excludedCount ?? 0;
                      const eff = g.measuredEffect;
                      return (
                        <tr key={g.gate} className="hover:bg-white/[0.02]">
                          <td className="px-3 py-2 font-mono-num text-slate-200 whitespace-nowrap">
                            {g.gate}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-emerald-400/90">
                            {passed}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num ${
                              rejected > 0 ? 'text-amber-300 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            {rejected}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num ${
                              excluded > 0 ? 'text-sky-300' : 'text-slate-600'
                            }`}
                          >
                            {excluded}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-slate-300">
                            {isExcluded ? '0.0%' : `${g.pctOfCandidates.toFixed(1)}%`}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-slate-300 whitespace-nowrap">
                            {eff
                              ? `${eff.passedExpectancyR != null ? `${eff.passedExpectancyR >= 0 ? '+' : ''}${eff.passedExpectancyR.toFixed(2)}R` : '—'} / ${
                                  eff.blockedExpectancyR != null ? `${eff.blockedExpectancyR >= 0 ? '+' : ''}${eff.blockedExpectancyR.toFixed(2)}R` : '—'
                                }`
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-[11px] whitespace-nowrap">
                            {isExcluded ? (
                              <span className="text-sky-300">Excluded (0 rejections)</span>
                            ) : eff?.advisoryOnly ? (
                              <span className="text-amber-300 font-medium" title={eff.advisoryReason ?? undefined}>
                                Advisory only
                              </span>
                            ) : g.status === 'shadow_gates_off' ? (
                              <span className="text-slate-400">Shadow (Gates OFF)</span>
                            ) : (
                              <span className="text-emerald-400">Enforced</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-400 whitespace-normal break-words max-w-md">
                            {eff?.advisoryOnly && eff.advisoryReason ? `${eff.advisoryReason} · ` : ''}
                            {g.sampleReason}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* GRADE ORDERING HONESTY WARNING BANNER */}
          {result.gradeOrderingCheck && !result.gradeOrderingCheck.monotonic && (
            <div
              className={`rounded-xl px-4 py-3 text-xs flex items-start gap-2.5 border ${
                result.gradeOrderingCheck.invertedHighConfidence
                  ? 'bg-rose-500/15 border-rose-500/50 text-rose-100'
                  : 'bg-amber-500/12 border-amber-500/40 text-amber-100'
              }`}
            >
              <AlertTriangle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  result.gradeOrderingCheck.invertedHighConfidence ? 'text-rose-400' : 'text-amber-400'
                }`}
              />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {result.gradeOrderingCheck.auditBanner ||
                    result.gradeOrderingCheck.warning ||
                    'Grades do not rank quality in this sample.'}
                </div>
                <div
                  className={`text-[11px] ${
                    result.gradeOrderingCheck.invertedHighConfidence ? 'text-rose-200/90' : 'text-amber-200/90'
                  }`}
                >
                  {result.gradeOrderingCheck.detail}
                </div>
              </div>
            </div>
          )}

          <SubgroupTable title="Breakdown by Signal Grade (A / B / C / D)" rows={result.breakdowns.byGrade} />
          <SubgroupTable title="Breakdown by Direction (BUY vs SELL)" rows={result.breakdowns.byDirection} />
          <SubgroupTable
            title="Breakdown by Market Regime (7-State Causal Classifier)"
            rows={result.breakdowns.byRegime}
          />
          <SubgroupTable
            title="Breakdown by Multi-Timeframe Alignment State"
            rows={result.breakdowns.byMtfAlignment}
          />
          <SubgroupTable
            title="Breakdown by Confidence / Quality Score Bucket"
            rows={result.breakdowns.byConfidenceBucket}
            note="Uncalibrated signal quality score (0–100)"
          />
          <SubgroupTable
            title="Breakdown by Calibrated Probability Bucket"
            rows={result.breakdowns.byProbabilityBucket}
            note="Populated only when valid calibrated probabilities exist"
          />
          <SubgroupTable title="Breakdown by Event-Risk Condition" rows={result.breakdowns.byEventRisk} />
          <SubgroupTable title="Breakdown by UTC Session / Time-of-Day" rows={result.breakdowns.byTimeOfDay} />
          <SubgroupTable title="Breakdown by Day of Week (UTC)" rows={result.breakdowns.byWeekday} />
        </div>
      )}

      {/* TAB 3: CHRONOLOGICAL SPLIT (60 / 20 / 20) & CALIBRATION FOLDS */}
      {result && activeTab === 'walkforward' && (
        <div className={`space-y-4 transition-opacity ${isRunning ? 'opacity-50' : staleFailure ? 'opacity-80' : ''}`}>
          <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-100">
                  Chronological Split (60 / 20 / 20) — Fixed Production Strategy Parameters
                </h3>
                <p className="text-[11px] text-slate-400">
                  Strict chronological ordering (no shuffling). Strategy parameters are NOT refit across splits; probability calibration inside expanding folds fits strictly on past resolved trades prior to each test window.
                </p>
              </div>
              <div className="text-right">
                {result.walkForward.robustnessScorePct != null ? (
                  <span className="font-mono-num text-xs font-semibold text-emerald-400">
                    OOS Robustness: {result.walkForward.robustnessScorePct.toFixed(1)}% (n=
                    {result.walkForward.chronologicalSplits.outOfSampleTest.trades})
                  </span>
                ) : (
                  <span className="font-mono-num text-[11px] text-amber-300">
                    {result.walkForward.robustnessSuppressedReason ??
                      `Robustness suppressed (OOS n=${result.walkForward.chronologicalSplits.outOfSampleTest.trades} < ${result.walkForward.oosMinSampleForRobustness ?? 30})`}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {[
                result.walkForward.chronologicalSplits.training,
                result.walkForward.chronologicalSplits.validation,
                result.walkForward.chronologicalSplits.outOfSampleTest,
              ].map((part) => (
                <div key={part.label} className="rounded-xl bg-[#0D1117] border border-white/8 p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">{part.label}</span>
                    <span
                      className={`text-[10px] font-mono-num ${
                        part.status === 'available'
                          ? 'text-emerald-400'
                          : part.status === 'insufficient_sample'
                            ? 'text-amber-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {part.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-num text-slate-500">
                    {part.startDate ?? '—'} → {part.endDate ?? '—'} ({part.bars} bars)
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                    <div>
                      <div className="text-[10px] text-slate-500">Trades</div>
                      <div className="font-mono-num text-slate-200">{part.trades}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Win Rate</div>
                      <div className="font-mono-num text-slate-200">
                        {part.winRatePct != null ? `${part.winRatePct.toFixed(1)}%` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Expectancy</div>
                      <div
                        className={`font-mono-num ${
                          (part.expectancyR ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {part.expectancyR != null
                          ? `${part.expectancyR >= 0 ? '+' : ''}${part.expectancyR.toFixed(3)}R`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Net Return / DD</div>
                      <div className="font-mono-num text-slate-200">
                        {fmtPct(part.netReturnPct)} / -{part.maxDrawdownPct.toFixed(1)}%
                      </div>
                    </div>
                  </div>
                  {part.note && <div className="text-[10px] text-amber-300/90">{part.note}</div>}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            <div className="px-4 py-3 border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Expanding-Window Walk-Forward Folds (Unseen Future Windows)
              </span>
              <span className="text-[11px] font-mono-num text-slate-400">
                Aggregated Unseen OOS: {result.walkForward.aggregatedOos.trades} trades ·{' '}
                {result.walkForward.aggregatedOos.expectancyR != null
                  ? `${result.walkForward.aggregatedOos.expectancyR >= 0 ? '+' : ''}${result.walkForward.aggregatedOos.expectancyR.toFixed(3)}R`
                  : '—'}{' '}
                · {fmtPct(result.walkForward.aggregatedOos.netReturnPct)}
              </span>
            </div>
            {result.walkForward.walkForwardFolds.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                Insufficient evaluation bars for multi-fold walk-forward validation.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                      <th className="text-left px-3 py-2">Fold</th>
                      <th className="text-left px-3 py-2">Train Window</th>
                      <th className="text-left px-3 py-2">Unseen Test Window</th>
                      <th className="text-right px-3 py-2">Train Trades</th>
                      <th className="text-right px-3 py-2">OOS Trades</th>
                      <th className="text-right px-3 py-2">OOS Win Rate</th>
                      <th className="text-right px-3 py-2">OOS Expectancy</th>
                      <th className="text-right px-3 py-2">OOS Net P/L</th>
                      <th className="text-right px-3 py-2">OOS Max DD</th>
                      <th className="text-left px-3 py-2">Causal Calib (OOS Brier)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono-num">
                    {result.walkForward.walkForwardFolds.map((f) => (
                      <tr key={f.fold} className="hover:bg-white/[0.02]">
                        <td className="px-3 py-2 text-slate-200">Fold {f.fold}</td>
                        <td className="px-3 py-2 text-slate-400">
                          {f.trainStart} → {f.trainEnd}
                        </td>
                        <td className="px-3 py-2 text-slate-200">
                          {f.testStart} → {f.testEnd}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-400">{f.trainTrades}</td>
                        <td className="px-3 py-2 text-right text-slate-200">{f.testTrades}</td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          {f.testWinRatePct != null ? `${f.testWinRatePct.toFixed(1)}%` : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 text-right ${
                            (f.testExpectancyR ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {f.testExpectancyR != null
                            ? `${f.testExpectancyR >= 0 ? '+' : ''}${f.testExpectancyR.toFixed(3)}R`
                            : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 text-right ${
                            f.testNetPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtMoney(f.testNetPnlUsd)}
                        </td>
                        <td className="px-3 py-2 text-right text-rose-300">
                          -{f.testMaxDrawdownPct.toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-slate-400 font-sans text-[11px]">
                          {f.calibrationMethod === 'none'
                            ? 'Insufficient sample'
                            : `${f.calibrationMethod} (${f.calibrationBrierOos?.toFixed(4) ?? '—'})`}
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

      {/* TAB 4: INSPECTABLE TRADE-BY-TRADE TABLE */}
      {result && activeTab === 'trades' && (
        <div className={`rounded-xl bg-[#11161D] border border-white/8 overflow-hidden transition-opacity ${isRunning ? 'opacity-50' : staleFailure ? 'opacity-80' : ''}`}>
          <div className="px-4 py-3 border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-slate-200">
                {result.headlineSource === 'stored_ai_agent'
                  ? `Mode B · Stored AI Agent Executed Trades (${filteredTrades.length})`
                  : `Executed Trades (${filteredTrades.length})`}
              </span>
              <select
                value={tradeDirFilter}
                onChange={(e) => {
                  setTradeDirFilter(e.target.value as 'all' | 'buy' | 'sell');
                  setTradePage(1);
                }}
                className="h-8 px-2 rounded bg-[#0A0D12] border border-white/12 text-xs text-slate-200"
              >
                <option value="all">All Directions</option>
                <option value="buy">BUY</option>
                <option value="sell">SELL</option>
              </select>
              <select
                value={tradeOutcomeFilter}
                onChange={(e) => {
                  setTradeOutcomeFilter(e.target.value as 'all' | 'win' | 'loss' | 'breakeven');
                  setTradePage(1);
                }}
                className="h-8 px-2 rounded bg-[#0A0D12] border border-white/12 text-xs text-slate-200"
              >
                <option value="all">All Outcomes</option>
                <option value="win">Wins</option>
                <option value="loss">Losses</option>
                <option value="breakeven">Breakeven</option>
              </select>
            </div>
            <div className="flex items-center gap-2 text-xs font-mono-num text-slate-400">
              <button
                type="button"
                disabled={tradePage <= 1}
                onClick={() => setTradePage((p) => Math.max(1, p - 1))}
                className="px-2 py-1 rounded bg-[#0A0D12] border border-white/10 disabled:opacity-40"
              >
                Prev
              </button>
              <span>
                {tradePage} / {totalTradePages}
              </span>
              <button
                type="button"
                disabled={tradePage >= totalTradePages}
                onClick={() => setTradePage((p) => Math.min(totalTradePages, p + 1))}
                className="px-2 py-1 rounded bg-[#0A0D12] border border-white/10 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>

          {pagedTrades.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              {result.headlineSource === 'stored_ai_agent' && result.trades.length === 0
                ? '0 stored AI Agent trades were executed in this window (Mode B). Historical Gemini LLM calls are never fabricated.'
                : 'No executed trades match the current filters.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                    <th className="w-7 px-2 py-2" />
                    <th className="text-left px-2.5 py-2">Entry / Exit</th>
                    <th className="text-left px-2.5 py-2">Dir · Grade</th>
                    <th className="text-left px-2.5 py-2">Setup · Regime</th>
                    <th className="text-right px-2.5 py-2">Entry</th>
                    <th className="text-right px-2.5 py-2">SL / TP</th>
                    <th className="text-right px-2.5 py-2">Exit</th>
                    <th className="text-left px-2.5 py-2">Exit Reason</th>
                    <th className="text-right px-2.5 py-2">Net P/L</th>
                    <th className="text-right px-2.5 py-2">Net R</th>
                    <th className="text-right px-2.5 py-2">MFE / MAE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {pagedTrades.map((t) => {
                    const expanded = expandedTradeId === t.id;
                    return (
                      <tr key={t.id} className="align-top hover:bg-white/[0.02]">
                        <td className="px-2 py-2.5">
                          <button
                            type="button"
                            onClick={() => setExpandedTradeId(expanded ? null : t.id)}
                            className="text-slate-400 hover:text-slate-200"
                            aria-label="Inspect trade details"
                          >
                            {expanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                        <td className="px-2.5 py-2 font-mono-num text-[11px] text-slate-300">
                          <div>{t.entryTimestamp.slice(0, 16).replace('T', ' ')}</div>
                          <div className="text-slate-500">
                            {t.exitTimestamp.slice(0, 16).replace('T', ' ')} ({t.holdingBars}b)
                          </div>
                          {expanded && (
                            <div className="mt-2 pt-2 border-t border-white/8 text-[11px] text-slate-400 font-sans space-y-1 max-w-md">
                              <div>
                                <strong className="text-slate-200">Sizing:</strong> qty {t.qty}{' '}
                                {t.lots != null ? `(${t.lots} lots)` : ''} · risk {fmtMoney(t.riskAmountUsd)} ({t.riskPctActual}%) · {t.conversionLabel}
                              </div>
                              <div>
                                <strong className="text-slate-200">Costs:</strong> spread {fmtMoney(t.spreadCostUsd)} + slip {fmtMoney(t.slippageCostUsd)} + comm {fmtMoney(t.commissionCostUsd)} = {fmtMoney(t.totalCostUsd)}
                              </div>
                              <div>
                                <strong className="text-slate-200">MTF:</strong> {t.mtfState.replace(/_/g, ' ')} (score {t.mtfScore ?? '—'}) · Exit: {t.exitStrategyUsed}
                              </div>
                              <div>
                                <strong className="text-slate-200">Reason:</strong> {t.reason}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-2">
                          <span
                            className={`font-mono-num font-semibold uppercase ${
                              t.direction === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {t.direction}
                          </span>{' '}
                          <span className="font-mono-num text-slate-300">· {t.grade} ({t.qualityScore})</span>
                        </td>
                        <td className="px-2.5 py-2 text-slate-300">
                          <div>{t.setupLabel}</div>
                          <div className="text-[11px] text-slate-500 capitalize">
                            {t.regime.replace(/_/g, ' ')}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono-num text-slate-200">
                          {fmtPrice(t.entryPrice, t.symbol)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono-num text-[11px] text-slate-400">
                          <div>SL {fmtPrice(t.stopLoss, t.symbol)}</div>
                          <div>TP {fmtPrice(t.takeProfit, t.symbol)}</div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono-num text-slate-200">
                          {fmtPrice(t.exitPrice, t.symbol)}
                        </td>
                        <td className="px-2.5 py-2 text-[11px] text-slate-300">
                          <div>{t.exitReason.replace(/_/g, ' ')}</div>
                          {t.ambiguousSameBar && (
                            <div className="text-amber-400">same-bar ambiguous (SL-first)</div>
                          )}
                        </td>
                        <td
                          className={`px-2.5 py-2 text-right font-mono-num font-medium ${
                            t.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtMoney(t.netPnlUsd)}
                        </td>
                        <td
                          className={`px-2.5 py-2 text-right font-mono-num ${
                            t.rMultipleNet >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {t.rMultipleNet >= 0 ? '+' : ''}
                          {t.rMultipleNet.toFixed(2)}R
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono-num text-[11px]">
                          <span className="text-emerald-400">+{t.mfeR.toFixed(2)}</span> /{' '}
                          <span className="text-rose-400">-{t.maeR.toFixed(2)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: FULL DECISION HISTORY TABLE (BUY / SELL / WAIT / NO_TRADE / REJECTED / BLOCKED_BY_GATE) */}
      {result && activeTab === 'decisions' && (
        <div className={`space-y-3 transition-opacity ${isRunning ? 'opacity-50' : staleFailure ? 'opacity-80' : ''}`}>
          {result.headlineSource === 'stored_ai_agent' && (
            <div className="rounded-xl bg-sky-500/12 border border-sky-500/40 px-4 py-3 text-xs text-sky-100 space-y-1">
              <div className="font-semibold text-sky-200">
                Mode A Benchmark — Not Mode B Stored Agent Executions
              </div>
              <p className="text-[11px] text-sky-200/90">
                Mode B found {result.aiAgentReplay.storedAgentDecisionsFound} stored historical AI Agent decision(s) ({result.aiAgentReplay.replayedTrades} executed trade(s)). The bar-by-bar decision table below is the Mode A deterministic Signal Engine benchmark ({result.decisions.length} bars).
              </p>
            </div>
          )}
          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
          <div className="px-4 py-3 border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-slate-200">
                {result.headlineSource === 'stored_ai_agent'
                  ? `Mode A Benchmark Decisions (${filteredDecisions.length})`
                  : `Historical Decisions (${filteredDecisions.length})`}
              </span>
              <select
                value={decisionFilter}
                onChange={(e) => {
                  setDecisionFilter(e.target.value as 'all' | SignalReplayDecisionOutcome);
                  setDecisionPage(1);
                }}
                className="h-8 px-2 rounded bg-[#0A0D12] border border-white/12 text-xs text-slate-200"
              >
                <option value="all">All Outcomes</option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
                <option value="WAIT">WAIT</option>
                <option value="BLOCKED_BY_GATE">BLOCKED_BY_GATE</option>
                <option value="REJECTED">REJECTED</option>
                <option value="NO_TRADE">NO_TRADE</option>
              </select>
              <input
                value={decisionSearch}
                onChange={(e) => {
                  setDecisionSearch(e.target.value);
                  setDecisionPage(1);
                }}
                placeholder="Search reason, setup, regime..."
                className="h-8 px-2.5 rounded bg-[#0A0D12] border border-white/12 text-xs text-slate-200 w-52"
              />
            </div>
            <div className="flex items-center gap-2 text-xs font-mono-num text-slate-400">
              <button
                type="button"
                disabled={decisionPage <= 1}
                onClick={() => setDecisionPage((p) => Math.max(1, p - 1))}
                className="px-2 py-1 rounded bg-[#0A0D12] border border-white/10 disabled:opacity-40"
              >
                Prev
              </button>
              <span>
                {decisionPage} / {totalDecisionPages}
              </span>
              <button
                type="button"
                disabled={decisionPage >= totalDecisionPages}
                onClick={() => setDecisionPage((p) => Math.min(totalDecisionPages, p + 1))}
                className="px-2 py-1 rounded bg-[#0A0D12] border border-white/10 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                  <th className="text-left px-3 py-2">Timestamp (UTC)</th>
                  <th className="text-left px-3 py-2">Decision</th>
                  <th className="text-left px-3 py-2">Grade · Score</th>
                  <th className="text-left px-3 py-2">Setup · Regime · MTF</th>
                  <th className="text-right px-3 py-2">Fwd +10b</th>
                  <th className="text-left px-3 py-2">Gates / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {pagedDecisions.map((d) => (
                  <tr key={d.id} className="hover:bg-white/[0.02] align-top">
                    <td className="px-3 py-2 font-mono-num text-[11px] text-slate-400 whitespace-nowrap">
                      {d.timestamp.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className={`font-mono-num font-semibold ${
                          d.outcome === 'BUY'
                            ? 'text-emerald-400'
                            : d.outcome === 'SELL'
                              ? 'text-rose-400'
                              : d.outcome === 'WAIT'
                                ? 'text-sky-300'
                                : d.outcome === 'BLOCKED_BY_GATE' || d.outcome === 'REJECTED'
                                  ? 'text-amber-300'
                                  : 'text-slate-500'
                        }`}
                      >
                        {d.outcome}
                      </span>
                      {d.executedTradeId && (
                        <div className="text-[10px] font-mono-num text-emerald-400/80">
                          → {d.executedTradeId}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono-num text-slate-300 whitespace-nowrap">
                      {d.grade} ({d.qualityScore})
                    </td>
                    <td className="px-3 py-2 text-slate-300">
                      <div>{d.setupLabel}</div>
                      <div className="text-[11px] text-slate-500">
                        {d.regime.replace(/_/g, ' ')} · MTF {d.mtfState.replace(/_/g, ' ')}
                        {d.mtfScore != null ? ` (${d.mtfScore})` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num whitespace-nowrap">
                      {d.forwardHorizons?.bars10ReturnPct != null ? (
                        <span
                          className={
                            d.forwardHorizons.bars10ReturnPct >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }
                        >
                          {d.forwardHorizons.bars10ReturnPct >= 0 ? '+' : ''}
                          {d.forwardHorizons.bars10ReturnPct.toFixed(2)}%
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-400 max-w-md">
                      <div>{d.reason}</div>
                      {d.unreproducibleGates.length > 0 && (
                        <div className="text-amber-400/90 mt-0.5 font-mono-num">
                          Unavailable gates: {d.unreproducibleGates.join(', ')}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* TAB 6: SAVED RUNS & SIDE-BY-SIDE COMPARISON */}
      {activeTab === 'saved' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            <div className="px-4 py-3 border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-200">
                  Saved Signal-Engine Backtest Runs
                </h3>
                <p className="text-[11px] text-slate-400">
                  Select 2 or more saved runs to compare performance, data completeness, and out-of-sample expectancy side-by-side.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadSavedRuns()}
                  className="h-8 px-2.5 rounded-lg bg-[#0A0D12] border border-white/10 text-xs text-slate-300 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh
                </button>
                <button
                  type="button"
                  disabled={selectedCompareIds.length < 2 || comparing}
                  onClick={() => void handleCompare()}
                  className="h-8 px-3 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-200 text-xs font-medium disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  Compare Selected ({selectedCompareIds.length})
                </button>
              </div>
            </div>

            {savedLoading ? (
              <div className="p-6 text-center text-xs text-slate-400">Loading saved runs...</div>
            ) : savedError ? (
              <div className="p-6 text-center text-xs text-rose-300 space-y-2">
                <div>{savedError}</div>
                <button
                  type="button"
                  onClick={() => void loadSavedRuns()}
                  className="px-3 py-1 rounded bg-white/10 text-slate-200"
                >
                  Retry
                </button>
              </div>
            ) : savedRuns.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No saved signal-engine backtest runs yet. Run a backtest above to save it automatically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                      <th className="w-10 px-3 py-2 text-center">Cmp</th>
                      <th className="text-left px-3 py-2">Name</th>
                      <th className="text-left px-3 py-2">Instrument · TF</th>
                      <th className="text-left px-3 py-2">Date Range</th>
                      <th className="text-right px-3 py-2">Trades</th>
                      <th className="text-right px-3 py-2">Net Return</th>
                      <th className="text-right px-3 py-2">Expectancy</th>
                      <th className="text-right px-3 py-2">Max DD</th>
                      <th className="text-right px-3 py-2">Completeness</th>
                      <th className="text-right px-3 py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {savedRuns.map((r) => {
                      const checked = selectedCompareIds.includes(r.id);
                      return (
                        <tr key={r.id} className="hover:bg-white/[0.02]">
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedCompareIds((prev) =>
                                  prev.includes(r.id)
                                    ? prev.filter((x) => x !== r.id)
                                    : [...prev, r.id],
                                )
                              }
                            />
                          </td>
                          <td className="px-3 py-2">
                            <div className="text-slate-200 font-medium">{r.name}</div>
                            <div className="text-[10px] font-mono-num text-slate-500">
                              {r.engineVersion} · {r.mode === 'ai_agent_replay' ? 'Mode B' : 'Mode A'}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono-num text-slate-300">
                            {r.symbol} · {r.timeframe}
                          </td>
                          <td className="px-3 py-2 font-mono-num text-[11px] text-slate-400">
                            {r.startDate} → {r.endDate}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-slate-200">
                            {r.totalTrades}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num ${
                              r.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {fmtPct(r.netReturnPct)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num ${
                              (r.expectancyR ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {r.expectancyR != null
                              ? `${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(3)}R`
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-rose-300">
                            -{r.maxDrawdownPct.toFixed(2)}%
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num text-slate-300">
                            {r.completenessScorePct.toFixed(0)}%
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => void handleLoadSaved(r.id)}
                              className="px-2 py-1 rounded bg-white/8 hover:bg-white/15 text-slate-200 text-[11px]"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSaved(r.id)}
                              className="p-1 rounded text-slate-500 hover:text-rose-400"
                              aria-label="Delete saved run"
                            >
                              <Trash2 className="w-3.5 h-3.5 inline" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Side-by-Side Comparison Matrix */}
          {comparison && comparison.runs.length >= 2 && (
            <div className="rounded-xl bg-[#11161D] border border-sky-500/30 overflow-hidden">
              <div className="px-4 py-3 border-b border-white/8 flex items-center justify-between">
                <span className="text-xs font-semibold text-sky-300">
                  Side-by-Side Run Comparison ({comparison.runs.length} runs)
                </span>
                <button
                  type="button"
                  onClick={() => setComparison(null)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Close
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-400 border-b border-white/6 bg-[#0D1117]">
                      <th className="text-left px-3 py-2">Metric</th>
                      {comparison.runs.map((r) => (
                        <th key={r.summary.id} className="text-right px-3 py-2 text-slate-200">
                          {r.summary.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono-num">
                    {[
                      { label: 'Instrument / TF', get: (r: SignalReplayComparison['runs'][number]) => `${r.summary.symbol} · ${r.summary.timeframe}` },
                      { label: 'Engine Version', get: (r: SignalReplayComparison['runs'][number]) => r.summary.engineVersion },
                      { label: 'Data Completeness', get: (r: SignalReplayComparison['runs'][number]) => `${r.dataQuality.completenessScorePct}%` },
                      { label: 'Net Return %', get: (r: SignalReplayComparison['runs'][number]) => fmtPct(r.overall.netReturnPct) },
                      { label: 'Net P/L', get: (r: SignalReplayComparison['runs'][number]) => fmtMoney(r.overall.netPnlUsd) },
                      { label: 'Profit Factor', get: (r: SignalReplayComparison['runs'][number]) => r.overall.profitFactor?.toFixed(2) ?? '—' },
                      { label: 'Win Rate', get: (r: SignalReplayComparison['runs'][number]) => r.overall.winRatePct != null ? `${r.overall.winRatePct.toFixed(1)}%` : '—' },
                      { label: 'Expectancy (R)', get: (r: SignalReplayComparison['runs'][number]) => r.overall.expectancyR != null ? `${r.overall.expectancyR >= 0 ? '+' : ''}${r.overall.expectancyR.toFixed(3)}R` : '—' },
                      { label: 'Max Drawdown', get: (r: SignalReplayComparison['runs'][number]) => `-${r.overall.maxDrawdownPct.toFixed(2)}%` },
                      { label: 'Total Trades', get: (r: SignalReplayComparison['runs'][number]) => String(r.overall.totalTrades) },
                      { label: 'Total Costs', get: (r: SignalReplayComparison['runs'][number]) => fmtMoney(r.overall.totalTradingCostsUsd) },
                      { label: 'Walk-Forward OOS Expectancy', get: (r: SignalReplayComparison['runs'][number]) => r.walkForwardOos.expectancyR != null ? `${r.walkForwardOos.expectancyR >= 0 ? '+' : ''}${r.walkForwardOos.expectancyR.toFixed(3)}R (n=${r.walkForwardOos.trades})` : '—' },
                      { label: 'TP-before-SL Accuracy', get: (r: SignalReplayComparison['runs'][number]) => r.signalAccuracy.tpBeforeSlPct != null ? `${r.signalAccuracy.tpBeforeSlPct.toFixed(1)}%` : '—' },
                    ].map((row) => (
                      <tr key={row.label} className="hover:bg-white/[0.02]">
                        <td className="px-3 py-2 font-sans text-slate-400">{row.label}</td>
                        {comparison.runs.map((r) => (
                          <td key={r.summary.id} className="px-3 py-2 text-right text-slate-200">
                            {row.get(r)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
