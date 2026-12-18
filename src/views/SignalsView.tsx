import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  BarChart3,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { api, fmtPrice, fmtRelativeTime, fmtTimestamp } from '../lib/api';
import { formatDisplaySymbol } from '../lib/ticket';
import type {
  Grade,
  GradeCalibrationPolicy,
  HistoricalPatternReport,
  MacroOverview,
  MeasuredSlippageProfile,
  PaperAccount,
  Pattern5yVerdict,
  QuoteData,
  ResearchMonitoringSummary,
  ScanTask,
  SentimentData,
  Shadow5yLogEntry,
  SignalCandidate,
  SignalStats,
  VerifyResult,
} from '../lib/types';
import { HistoricalPatternCard } from '../components/HistoricalPatternCard';
import { ResearchMetricsPanel } from '../components/ResearchMetricsPanel';
import {
  evaluatePatternAgreementClient,
  Pattern5yBadge,
} from '../components/Pattern5yBadge';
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
  const effectiveEdge = s.netEdgeR ?? s.edgeR ?? null;
  return (
    s.grade === 'C' ||
    s.grade === 'D' ||
    Boolean(s.watchOnly) ||
    Boolean(s.blockedBy || s.dataQuality?.blockedBy) ||
    isSignalStale(s) ||
    isMarketClosed(s) ||
    (s.status != null && s.status !== 'open') ||
    (effectiveEdge != null && Math.round(effectiveEdge * 100) / 100 <= 0)
  );
}

const SCANNER_CACHE_KEY = 'vibe_last_scanner_snapshot_v1';

interface CachedScannerSnapshot {
  byGrade: Record<Grade, SignalCandidate[]>;
  scannedAt: string | null;
  universe: string;
  timeframe: string;
  pendingPatternSymbols: string[];
}

function readScannerCache(): CachedScannerSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(SCANNER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedScannerSnapshot>;
    if (!parsed || typeof parsed !== 'object' || !parsed.byGrade) return null;
    const g = parsed.byGrade;
    const total =
      (g.A?.length || 0) + (g.B?.length || 0) + (g.C?.length || 0) + (g.D?.length || 0);
    if (total === 0 && !parsed.scannedAt) return null;
    return {
      byGrade: {
        A: Array.isArray(g.A) ? g.A : [],
        B: Array.isArray(g.B) ? g.B : [],
        C: Array.isArray(g.C) ? g.C : [],
        D: Array.isArray(g.D) ? g.D : [],
      },
      scannedAt: parsed.scannedAt ?? null,
      universe: parsed.universe || 'all',
      timeframe: parsed.timeframe || 'multi',
      pendingPatternSymbols: Array.isArray(parsed.pendingPatternSymbols)
        ? parsed.pendingPatternSymbols
        : [],
    };
  } catch {
    return null;
  }
}

function writeScannerCache(snapshot: CachedScannerSnapshot): void {
  try {
    window.sessionStorage.setItem(SCANNER_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota errors
  }
}

function extractPatternVerdictFromReport(
  report: HistoricalPatternReport,
): Pattern5yVerdict {
  const f = report.forecast;
  const fg = report.freshnessGate;
  const stale = fg ? fg.stale : Boolean(report.stale || report.marketOpen === false);
  const marketOpen = fg ? fg.marketOpen : report.marketOpen !== false;
  return {
    symbol: report.symbol,
    bias: f.bias,
    bullishPct: f.bullishProbPct,
    bearishPct: f.bearishProbPct,
    sidewaysPct: f.sidewaysProbPct,
    expectedReturnPct: f.expectedReturnPct,
    k: report.matches.length,
    yearsCovered: report.history.yearsCovered,
    barsAnalyzed: report.history.barsAnalyzed,
    isShortHistory: Boolean(report.history.isShortHistory),
    quoteAsOf: fg?.quoteAsOf ?? report.quoteAsOf ?? null,
    quoteAgeSec: fg?.quoteAgeSec ?? report.quoteAgeSec ?? null,
    quoteSource: report.quoteSource || 'live',
    stale,
    marketOpen,
    staleReason: fg?.reason ?? report.staleReason ?? null,
    freshnessGate: fg ?? undefined,
    computedAt: report.quoteAsOf || new Date().toISOString(),
    cacheAgeSec: 0,
    cached: false,
  };
}

export function SignalsView({
  initialDeepSymbol,
  onClearInitialDeep,
  onOpenTrade,
}: SignalsViewProps) {
  const initialScannerCache = useMemo(() => readScannerCache(), []);
  const [subTab, setSubTab] = useState<SignalSubTab>('scanner');
  const [macro, setMacro] = useState<MacroOverview | null>(null);
  const [macroLoaded, setMacroLoaded] = useState(false);
  const [macroError, setMacroError] = useState('');
  const [calCurrency, setCalCurrency] = useState('');
  const [calImpact, setCalImpact] = useState('');

  // Scanner state (explicitly triggered by user — hydrated from session cache across navigation)
  const [universe, setUniverse] = useState(initialScannerCache?.universe || 'all');
  const [timeframe, setTimeframe] = useState(initialScannerCache?.timeframe || 'multi');
  const [customSymbols, setCustomSymbols] = useState('');
  const [includeSentiment, setIncludeSentiment] = useState(true);
  const [minQuality, setMinQuality] = useState(0);
  const [showScanOptions, setShowScanOptions] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(Boolean(initialScannerCache));
  const [scannedAt, setScannedAt] = useState<string | null>(initialScannerCache?.scannedAt ?? null);
  const [scanError, setScanError] = useState('');
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [gradeFilter, setGradeFilter] = useState<'ALL' | Grade>('ALL');
  const [dirFilter, setDirFilter] = useState<'ALL' | 'buy' | 'sell'>('ALL');
  const [marketFilter, setMarketFilter] = useState<string>('ALL');
  const [byGrade, setByGrade] = useState<Record<Grade, SignalCandidate[]>>(
    initialScannerCache?.byGrade || {
      A: [],
      B: [],
      C: [],
      D: [],
    },
  );
  const [pendingPatternSymbols, setPendingPatternSymbols] = useState<string[]>(
    initialScannerCache?.pendingPatternSymbols || [],
  );

  const flashToast = (text: string, ok = true) => {
    setToast({ text, ok });
    window.setTimeout(() => setToast(null), 5000);
  };

  // Deep MTF + Historical Pattern Analog state
  const [deepSymbol, setDeepSymbol] = useState('EURUSD=X');
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState('');
  const [deepQuote, setDeepQuote] = useState<QuoteData | null>(null);
  const [deepAsOf, setDeepAsOf] = useState<string | null>(null);
  const [deepAnalyses, setDeepAnalyses] = useState<SignalCandidate[]>([]);
  const [deepSentiment, setDeepSentiment] = useState<SentimentData | null>(null);
  const [deepVerify, setDeepVerify] = useState<VerifyResult | null>(null);
  const [patternReport, setPatternReport] = useState<HistoricalPatternReport | null>(null);
  const [patternLoading, setPatternLoading] = useState(false);
  const [patternError, setPatternError] = useState('');
  const [deepSections, setDeepSections] = useState<{
    verdict: boolean;
    timeframes: boolean;
    pattern5y: boolean;
    verifySentiment: boolean;
    risks: boolean;
  }>({
    verdict: true,
    timeframes: false,
    pattern5y: false,
    verifySentiment: false,
    risks: false,
  });
  const [expandedRationales, setExpandedRationales] = useState<Record<string, boolean>>({});
  const deepReqIdRef = useRef(0);
  const patternReqIdRef = useRef(0);

  // Saved Ledger state
  const [savedSignals, setSavedSignals] = useState<SignalCandidate[]>([]);
  const [shadowLogs, setShadowLogs] = useState<Shadow5yLogEntry[]>([]);
  const [outcomeScope, setOutcomeScope] = useState<'all' | 'gradeAB'>('all');
  const [ledgerLoaded, setLedgerLoaded] = useState(false);
  const [ledgerError, setLedgerError] = useState('');
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<string>('all');
  const [ledgerPage, setLedgerPage] = useState(1);
  const [stats, setStats] = useState<SignalStats | null>(null);
  const [calibrationPolicy, setCalibrationPolicy] = useState<GradeCalibrationPolicy | null>(null);
  const [slippageProfile, setSlippageProfile] = useState<MeasuredSlippageProfile | null>(null);
  const [monitoring, setMonitoring] = useState<ResearchMonitoringSummary | null>(null);
  const [verifyingOutcomes, setVerifyingOutcomes] = useState(false);
  const [exportingLedger, setExportingLedger] = useState<'csv' | 'json' | null>(null);

  // Tasks & Paper Auto-Trade state
  const [tasks, setTasks] = useState<ScanTask[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [tasksError, setTasksError] = useState('');
  const [paperAccounts, setPaperAccounts] = useState<PaperAccount[]>([]);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskName, setTaskName] = useState('FX Hourly Watch');
  const [taskSymbols, setTaskSymbols] = useState('EURUSD=X, GBPUSD=X, USDJPY=X');
  const [taskTf, setTaskTf] = useState('1h');
  const [taskInterval, setTaskInterval] = useState(30);
  const [taskMinStrength, setTaskMinStrength] = useState(60);
  const [taskAutoTrade, setTaskAutoTrade] = useState(false);
  const [taskAutoAccountId, setTaskAutoAccountId] = useState('');
  const [taskAutoMinGrade, setTaskAutoMinGrade] = useState<'A' | 'B'>('B');
  const [taskAutoRiskPct, setTaskAutoRiskPct] = useState(1);
  const [taskAutoMaxTrades, setTaskAutoMaxTrades] = useState(1);
  const [savingTask, setSavingTask] = useState(false);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const taskFormInitializedRef = useRef(false);

  const populateFormFromTask = (t: ScanTask) => {
    setEditingTaskId(t.id);
    setTaskName(t.name);
    setTaskSymbols((t.symbols || []).join(', '));
    setTaskTf(t.timeframe || '1h');
    setTaskInterval(Number(t.intervalMin) || 30);
    setTaskMinStrength(Number(t.minStrength) || 60);
    setTaskAutoTrade(Boolean(t.autoTrade));
    setTaskAutoAccountId(t.autoTradeAccountId || paperAccounts[0]?.id || '');
    setTaskAutoMinGrade(t.autoTradeMinGrade === 'A' ? 'A' : 'B');
    setTaskAutoRiskPct(Number(t.autoTradeRiskPct) || 1);
    setTaskAutoMaxTrades(Number(t.autoTradeMaxTradesPerRun) || 1);
  };

  const resetTaskFormForNew = () => {
    setEditingTaskId(null);
    setTaskName('FX Hourly Watch');
    setTaskSymbols('EURUSD=X, GBPUSD=X, USDJPY=X');
    setTaskTf('1h');
    setTaskInterval(30);
    setTaskMinStrength(60);
    setTaskAutoTrade(false);
    setTaskAutoAccountId(paperAccounts[0]?.id || '');
    setTaskAutoMinGrade('B');
    setTaskAutoRiskPct(1);
    setTaskAutoMaxTrades(1);
  };

  const loadMacro = async (ccy = calCurrency, imp = calImpact) => {
    setMacroError('');
    try {
      setMacro(
        await api.macroOverview({
          currency: ccy || undefined,
          impact: imp || undefined,
          hours: 168,
        }),
      );
    } catch (err) {
      setMacroError(err instanceof Error ? err.message : 'Market status unavailable');
    } finally {
      setMacroLoaded(true);
    }
  };

  const loadLedger = async (status = ledgerStatusFilter) => {
    setLedgerError('');
    try {
      const [res, metricsRes] = await Promise.all([
        api.listSignals(300, status),
        api.getResearchMetrics().catch(() => null),
      ]);
      const seen = new Set<string>();
      const unique = (res.signals || []).filter((s) => {
        const key = s.id || `${s.symbol}|${s.timeframe}|${s.direction}|${s.createdAt}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setSavedSignals(unique);
      setStats(res.stats || null);
      setCalibrationPolicy(res.calibrationPolicy || null);
      setSlippageProfile(res.slippageProfile || res.stats?.measuredSlippage || null);
      setMonitoring(metricsRes?.monitoring || null);
      setShadowLogs(res.shadowLogs || []);
      setLedgerPage((prev) => {
        const maxPages = Math.max(1, Math.ceil(unique.length / 25));
        return Math.min(prev, maxPages);
      });
    } catch (err) {
      setLedgerError(err instanceof Error ? err.message : 'Could not load signal track record');
    } finally {
      setLedgerLoaded(true);
    }
  };

  const loadTasks = async (syncEditingId?: string | null) => {
    setTasksError('');
    try {
      const [tasksRes, accRes] = await Promise.all([
        api.listTasks(),
        api.listPaperAccounts().catch(() => ({ accounts: [] as PaperAccount[] })),
      ]);
      const loadedTasks = tasksRes.tasks || [];
      setTasks(loadedTasks);
      const accs = accRes.accounts || [];
      setPaperAccounts(accs);
      if (accs.length > 0 && !taskAutoAccountId) {
        setTaskAutoAccountId(accs[0].id);
      }
      if (!taskFormInitializedRef.current && loadedTasks.length > 0) {
        taskFormInitializedRef.current = true;
        populateFormFromTask(loadedTasks[0]);
      } else if (syncEditingId) {
        const updated = loadedTasks.find((t) => t.id === syncEditingId);
        if (updated) populateFormFromTask(updated);
      } else if (editingTaskId && !loadedTasks.some((t) => t.id === editingTaskId)) {
        if (loadedTasks.length > 0) {
          populateFormFromTask(loadedTasks[0]);
        } else {
          resetTaskFormForNew();
        }
      }
    } catch (err) {
      setTasksError(err instanceof Error ? err.message : 'Could not load alert rules');
    } finally {
      setTasksLoaded(true);
    }
  };

  const loadLatestScan = async () => {
    try {
      const res = await api.latestScan();
      if (res.snapshot?.byGrade) {
        const snap = res.snapshot;
        const serverTs = snap.scannedAt ? new Date(snap.scannedAt).getTime() : 0;
        const localCache = readScannerCache();
        const localTs = localCache?.scannedAt ? new Date(localCache.scannedAt).getTime() : 0;
        // Prefer the newer snapshot so navigating back never overwrites a fresher scan
        if (!localCache || serverTs >= localTs) {
          setByGrade(snap.byGrade);
          setScannedAt(snap.scannedAt || null);
          setHasScanned(true);
          setPendingPatternSymbols(snap.pendingPatternSymbols || []);
          writeScannerCache({
            byGrade: snap.byGrade,
            scannedAt: snap.scannedAt || null,
            universe,
            timeframe,
            pendingPatternSymbols: snap.pendingPatternSymbols || [],
          });
        }
      }
    } catch {
      // keep local session cache on transient error
    }
  };

  const runScan = async () => {
    setScanning(true);
    setHasScanned(true);
    setScanError('');
    setPendingPatternSymbols([]);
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
      const nextByGrade = res.byGrade || {
        A: [],
        B: [],
        C: [],
        D: [],
      };
      const nextScannedAt = res.scannedAt || new Date().toISOString();
      const nextPending = res.pendingPatternSymbols || [];
      setByGrade(nextByGrade);
      setScannedAt(nextScannedAt);
      setPendingPatternSymbols(nextPending);
      writeScannerCache({
        byGrade: nextByGrade,
        scannedAt: nextScannedAt,
        universe,
        timeframe,
        pendingPatternSymbols: nextPending,
      });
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

  const runPatternAnalysis = async (sym?: string, forceRefresh = false) => {
    const target = (sym || deepSymbol).trim().toUpperCase();
    if (!target) return;
    const reqId = ++patternReqIdRef.current;
    setPatternLoading(true);
    setPatternError('');
    setPatternReport(null);
    try {
      const res = await api.analyzeHistoricalPattern(target, { forceRefresh });
      if (reqId !== patternReqIdRef.current) return;
      const report = res.analysis || null;
      setPatternReport(report);
      // Sync refreshed 5Y report into Deep MTF cards so header badge and 5Y panel never diverge
      if (report) {
        const verdict = extractPatternVerdictFromReport(report);
        setDeepAnalyses((prev) =>
          prev.map((sig) => ({
            ...sig,
            pattern5y: evaluatePatternAgreementClient({
              direction: sig.direction,
              timeframe: sig.timeframe,
              verdict,
              signalStale: isSignalStale(sig),
              signalMarketOpen: sig.dataQuality?.marketOpen !== false,
            }),
          })),
        );
      }
    } catch (err) {
      if (reqId !== patternReqIdRef.current) return;
      setPatternReport(null);
      setPatternError(err instanceof Error ? err.message : 'Historical pattern analysis failed');
    } finally {
      if (reqId === patternReqIdRef.current) {
        setPatternLoading(false);
      }
    }
  };

  const runDeepAnalysis = async (sym?: string) => {
    const target = (sym || deepSymbol).trim().toUpperCase();
    if (!target) return;
    const reqId = ++deepReqIdRef.current;
    setDeepSymbol(target);
    setDeepLoading(true);
    setDeepError('');
    // Immediately clear all previous symbol's panels so stale data never mixes during load or on error
    setDeepQuote(null);
    setDeepAsOf(null);
    setDeepAnalyses([]);
    setDeepSentiment(null);
    setDeepVerify(null);
    setPatternReport(null);
    setPatternError('');
    setPatternLoading(true);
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
      if (reqId !== deepReqIdRef.current) return;
      setDeepQuote(res.quote || null);
      setDeepAsOf(res.asOf || null);
      setDeepAnalyses(res.analyses || []);
      setDeepSentiment(res.sentiment || null);
      setDeepVerify(res.verify || null);
      if (res.patternReport) {
        setPatternReport(res.patternReport);
        setPatternLoading(false);
      } else {
        void runPatternAnalysis(target);
      }
      if (!res.analyses.length) {
        setDeepError(`No market bars returned for ${target}`);
      }
    } catch (err) {
      if (reqId !== deepReqIdRef.current) return;
      setDeepError(err instanceof Error ? err.message : 'Deep analysis failed — please retry');
      setDeepQuote(null);
      setDeepAsOf(null);
      setDeepAnalyses([]);
      setDeepSentiment(null);
      setDeepVerify(null);
      setPatternLoading(false);
    } finally {
      if (reqId === deepReqIdRef.current) {
        setDeepLoading(false);
      }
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

  // Non-blocking background poll for any symbols whose 5Y analog search is still computing
  useEffect(() => {
    if (!pendingPatternSymbols.length) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 16;

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await api.patternVerdicts(pendingPatternSymbols);
        if (cancelled) return;
        const verdicts = res.verdicts || {};
        if (Object.keys(verdicts).length > 0) {
          setByGrade((prev) => {
            const updateList = (arr: SignalCandidate[]) =>
              arr.map((sig) => {
                const v = verdicts[sig.symbol] || verdicts[sig.symbol.toUpperCase()];
                if (!v) return sig;
                return {
                  ...sig,
                  pattern5y: evaluatePatternAgreementClient({
                    direction: sig.direction,
                    timeframe: sig.timeframe,
                    verdict: v,
                    signalStale: isSignalStale(sig),
                    signalMarketOpen: sig.dataQuality?.marketOpen !== false,
                  }),
                };
              });
            const next = {
              A: updateList(prev.A || []),
              B: updateList(prev.B || []),
              C: updateList(prev.C || []),
              D: updateList(prev.D || []),
            };
            writeScannerCache({
              byGrade: next,
              scannedAt,
              universe,
              timeframe,
              pendingPatternSymbols: res.pending || [],
            });
            return next;
          });
        }
        const stillPending = res.pending || [];
        if (!stillPending.length || attempts >= maxAttempts) {
          setPendingPatternSymbols([]);
        } else if (stillPending.length !== pendingPatternSymbols.length) {
          setPendingPatternSymbols(stillPending);
        }
      } catch {
        if (attempts >= maxAttempts && !cancelled) {
          setPendingPatternSymbols([]);
        }
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, 1600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pendingPatternSymbols]);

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

  const editingTask = useMemo(
    () => (editingTaskId ? tasks.find((t) => t.id === editingTaskId) ?? null : null),
    [tasks, editingTaskId],
  );

  const isTaskDirty = useMemo(() => {
    if (!editingTask) return false;
    const normSyms = (arr: string[]) =>
      arr
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .join(',');
    const currentSyms = taskSymbols
      .split(/[,\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
      .join(',');
    return (
      taskName.trim() !== (editingTask.name || '').trim() ||
      currentSyms !== normSyms(editingTask.symbols || []) ||
      taskTf !== (editingTask.timeframe || '1h') ||
      Number(taskInterval) !== Number(editingTask.intervalMin) ||
      Number(taskMinStrength) !== Number(editingTask.minStrength) ||
      Boolean(taskAutoTrade) !== Boolean(editingTask.autoTrade) ||
      (taskAutoTrade &&
        ((taskAutoAccountId || '') !== (editingTask.autoTradeAccountId || '') ||
          taskAutoMinGrade !== (editingTask.autoTradeMinGrade === 'A' ? 'A' : 'B') ||
          Number(taskAutoRiskPct) !== Number(editingTask.autoTradeRiskPct ?? 1) ||
          Number(taskAutoMaxTrades) !== Number(editingTask.autoTradeMaxTradesPerRun ?? 1)))
    );
  }, [
    editingTask,
    taskName,
    taskSymbols,
    taskTf,
    taskInterval,
    taskMinStrength,
    taskAutoTrade,
    taskAutoAccountId,
    taskAutoMinGrade,
    taskAutoRiskPct,
    taskAutoMaxTrades,
  ]);

  const handleSaveTask = async (e: FormEvent) => {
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
    const riskPct = Number(taskAutoRiskPct);
    if (taskAutoTrade && (!Number.isFinite(riskPct) || riskPct < 0.1 || riskPct > 5)) {
      flashToast('Auto-trade risk % must be between 0.1 and 5.', false);
      return;
    }
    const payload = {
      name: taskName.trim() || 'Signal Watch',
      symbols: syms,
      timeframe: taskTf,
      intervalMin: Math.max(5, Number(taskInterval) || 30),
      minStrength: Math.round(minStr),
      autoTrade: taskAutoTrade,
      autoTradeAccountId: taskAutoTrade ? taskAutoAccountId || paperAccounts[0]?.id || null : null,
      autoTradeMinGrade: taskAutoMinGrade,
      autoTradeRiskPct: Math.min(5, Math.max(0.1, riskPct || 1)),
      autoTradeMaxTradesPerRun: Math.min(5, Math.max(1, Math.round(Number(taskAutoMaxTrades) || 1))),
    };
    setSavingTask(true);
    try {
      if (editingTaskId) {
        await api.updateTask(editingTaskId, payload);
        flashToast(`Saved changes to rule "${payload.name}".`, true);
        await loadTasks(editingTaskId);
      } else {
        const res = await api.createTask(payload);
        flashToast(
          `Rule "${payload.name}" created${taskAutoTrade ? ' with Paper Auto-Trade enabled' : ''}.`,
          true,
        );
        await loadTasks(res.task?.id ?? null);
      }
    } catch (err) {
      flashToast(
        err instanceof Error
          ? err.message
          : editingTaskId
            ? 'Could not save alert rule changes'
            : 'Could not create alert rule',
        false,
      );
    } finally {
      setSavingTask(false);
    }
  };

  const sessionLabel = useMemo(() => {
    if (!macroLoaded) return 'Loading...';
    if (macroError && !macro) return 'Unavailable';
    if (macro?.sessionSummary?.label) return macro.sessionSummary.label;
    const openSessions = (macro?.fxSessions ?? []).filter((s) => s.open).map((s) => s.name);
    return openSessions.length ? openSessions.join(', ') : 'Closed';
  }, [macroLoaded, macroError, macro]);

  const sessionAsOf = macro?.sessionSummary?.asOf ?? macro?.asOf ?? null;
  const nextEvent =
    macro?.calendar?.find((e) => !e.time || Date.parse(e.time) >= Date.now() - 3600_000) ??
    macro?.calendar?.[0];

  const LEDGER_PAGE_SIZE = 25;
  const totalLedgerPages = Math.max(1, Math.ceil(savedSignals.length / LEDGER_PAGE_SIZE));
  const pagedSignals = useMemo(() => {
    const start = (ledgerPage - 1) * LEDGER_PAGE_SIZE;
    return savedSignals.slice(start, start + LEDGER_PAGE_SIZE);
  }, [savedSignals, ledgerPage]);

  const primaryDeepVerdict = useMemo(() => {
    if (!deepAnalyses.length) return null;
    const gradeRank: Record<Grade, number> = { A: 4, B: 3, C: 2, D: 1 };
    const sorted = [...deepAnalyses].sort((a, b) => {
      const aDir = a.direction === 'neutral' ? 0 : 1;
      const bDir = b.direction === 'neutral' ? 0 : 1;
      if (aDir !== bDir) return bDir - aDir;
      const ga = gradeRank[a.grade] ?? 0;
      const gb = gradeRank[b.grade] ?? 0;
      if (ga !== gb) return gb - ga;
      return (b.qualityScore ?? b.strength ?? 0) - (a.qualityScore ?? a.strength ?? 0);
    });
    return sorted[0];
  }, [deepAnalyses]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 pb-10 space-y-5">
      {toast && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            toast.ok
              ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/12 border-rose-500/30 text-rose-300'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Clean Sub-Navigation (wraps cleanly into 2x2 on 390px mobile — zero horizontal clipping) + Shared Session Context */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3 border-b border-white/[0.07] pb-3">
        <div
          role="tablist"
          aria-label="Signals views"
          className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-[#121821] border border-white/[0.07] w-full sm:w-auto"
        >
          {[
            { id: 'scanner', label: 'Scanner' },
            { id: 'deep', label: 'Deep Analysis' },
            {
              id: 'ledger',
              label: ledgerLoaded
                ? `Track Record (${stats?.totalSignals ?? ((stats?.n ?? stats?.resolved ?? 0) + (stats?.open ?? 0))})`
                : 'Track Record',
            },
            { id: 'tasks', label: tasksLoaded ? `Alerts (${tasks.length})` : 'Alerts' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={subTab === tab.id}
              onClick={() => setSubTab(tab.id as SignalSubTab)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-medium whitespace-nowrap text-center transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-[#1B2432] text-emerald-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
          <span>
            FX Sessions:{' '}
            <strong className="text-slate-200 font-medium">{sessionLabel}</strong>
          </span>
          {sessionAsOf && macroLoaded && (
            <span className="text-[11px] text-slate-500 font-mono-num">
              as of {fmtTimestamp(sessionAsOf)}
            </span>
          )}
          {macro?.fearGreed && (
            <>
              <span className="text-slate-700">·</span>
              <span>
                Mood{' '}
                <strong className="font-mono-num text-slate-200 font-medium">
                  {macro.fearGreed.value} ({macro.fearGreed.label})
                </strong>
              </span>
            </>
          )}
          {nextEvent && (
            <>
              <span className="text-slate-700 hidden sm:inline">·</span>
              <span className="hidden sm:inline truncate max-w-xs text-amber-400/90">
                {nextEvent.currency ? `${nextEvent.currency} ` : ''}
                {nextEvent.title}
              </span>
            </>
          )}
          <button
            type="button"
            onClick={() => void loadMacro()}
            aria-label="Refresh market context"
            className="p-1 rounded-md text-slate-500 hover:text-slate-200 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 1. SCANNER */}
      {subTab === 'scanner' && (
        <div className="space-y-4">
          {/* Single-Row Clean Scanner Bar */}
          <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Market universe"
                value={universe}
                onChange={(e) => setUniverse(e.target.value)}
                className="flex-1 min-w-[150px] h-10 px-3 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-100"
              >
                <option value="all">All Markets</option>
                <option value="forex">Forex Pairs</option>
                <option value="crypto">Crypto</option>
                <option value="us">US Stocks &amp; ETFs</option>
                <option value="global">Gold, Oil &amp; Indices</option>
              </select>
              <select
                aria-label="Timeframe"
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="w-28 h-10 px-2.5 rounded-lg bg-[#0B0F15] border border-white/10 text-xs font-mono-num text-slate-100"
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
                aria-label="Filters and scan options"
                className={`h-10 px-3 shrink-0 rounded-lg border flex items-center gap-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  showScanOptions || customSymbols.trim() || minQuality > 0 || dirFilter !== 'ALL' || marketFilter !== 'ALL'
                    ? 'bg-[#18202C] border-emerald-500/40 text-emerald-400'
                    : 'bg-[#0B0F15] border-white/10 text-slate-300 hover:text-slate-100'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Filters</span>
              </button>
              <button
                type="button"
                onClick={() => void runScan()}
                disabled={scanning}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{scanning ? 'Scanning...' : 'Scan Markets'}</span>
              </button>
            </div>

            {showScanOptions && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 pt-3 border-t border-white/[0.06]">
                <input
                  value={customSymbols}
                  onChange={(e) => setCustomSymbols(e.target.value)}
                  placeholder="Symbols: XAUUSD, BTC-USDT, NVDA"
                  className="sm:col-span-2 h-9 px-3 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-100 placeholder:text-slate-500"
                />
                <select
                  aria-label="Direction filter"
                  value={dirFilter}
                  onChange={(e) => setDirFilter(e.target.value as 'ALL' | 'buy' | 'sell')}
                  className="h-9 px-2.5 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-200"
                >
                  <option value="ALL">Buy &amp; Sell</option>
                  <option value="buy">Buy Only</option>
                  <option value="sell">Sell Only</option>
                </select>
                <select
                  aria-label="Market filter"
                  value={marketFilter}
                  onChange={(e) => setMarketFilter(e.target.value)}
                  className="h-9 px-2.5 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-200"
                >
                  <option value="ALL">All Asset Types</option>
                  <option value="forex">Forex</option>
                  <option value="crypto">Crypto</option>
                  <option value="us">US Equities</option>
                  <option value="global">Commodities / Indices</option>
                </select>
                <select
                  aria-label="Minimum quality score"
                  value={minQuality}
                  onChange={(e) => setMinQuality(Number(e.target.value))}
                  className="h-9 px-2.5 rounded-lg bg-[#0B0F15] border border-white/10 text-xs text-slate-200"
                >
                  <option value={0}>Quality: Any</option>
                  <option value={40}>Quality: 40+ (C+)</option>
                  <option value={60}>Quality: 60+ (B+)</option>
                  <option value={75}>Quality: 75+ (A)</option>
                </select>
                <label className="sm:col-span-2 lg:col-span-5 inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={includeSentiment}
                    onChange={(e) => setIncludeSentiment(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Include live news sentiment check</span>
                </label>
              </div>
            )}

            {scannedAt && (
              <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Updated {fmtRelativeTime(scannedAt)}
                  {pendingPatternSymbols.length > 0 && (
                    <span className="ml-2 text-sky-400">
                      · checking 5Y history ({pendingPatternSymbols.length} left…)
                    </span>
                  )}
                </span>
                <span>5Y history is context only — does not change A–D grades</span>
              </div>
            )}
          </div>

          {scanError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
              {scanError}
            </div>
          )}

          {/* Grade Filter Chips — wrap cleanly on narrow mobile viewports without clipping */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', ...GRADES] as const).map((g) => {
              const count = g === 'ALL' ? counts.total : counts[g];
              const active = gradeFilter === g;
              return (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGradeFilter(g)}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#18202C] text-slate-50 border border-emerald-500/35'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  {g === 'ALL' ? `All (${count})` : `Grade ${g} (${count})`}
                </button>
              );
            })}
          </div>

          {!hasScanned && counts.total === 0 ? (
            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-12 text-center space-y-3">
              <p className="text-base font-medium text-slate-100">Ready to find trade setups</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Pick a market above and click <strong>Scan Markets</strong> to see ranked Grade A–D trade ideas with entry, stop loss, and take profit levels.
              </p>
            </div>
          ) : scanning && counts.total === 0 ? (
            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-12 text-center text-xs text-slate-400">
              Scanning live markets for setups...
            </div>
          ) : counts.total === 0 ? (
            <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-slate-200">No signals match your filter</p>
              <p className="text-xs text-slate-500">
                Try switching to All Markets or clearing filters above.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {(gradeFilter === 'ALL'
                ? GRADES.filter((g) => filteredByGrade[g].length > 0)
                : [gradeFilter]
              ).map((grade) => {
                const list = filteredByGrade[grade] || [];
                return (
                  <section key={grade} className="space-y-3">
                    <div className="flex items-center justify-between border-b border-white/[0.07] pb-2">
                      <div className="flex items-center gap-2.5 text-xs">
                        <span className={`font-semibold ${gradeStyle(grade)} px-2 py-0.5 rounded-md border`}>
                          Grade {grade}
                        </span>
                        <span className="text-slate-400 hidden sm:inline">
                          {GRADE_DESCRIPTIONS[grade]}
                        </span>
                      </div>
                      <span className="font-mono-num text-xs text-slate-500">
                        {list.length} {list.length === 1 ? 'setup' : 'setups'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                      {list.map((sig) => {
                        const isBuy = sig.direction === 'buy';
                        const marketClosed =
                          sig.dataQuality?.marketOpen === false ||
                          sig.pattern5y?.freshnessGate?.marketOpen === false;
                        const stale =
                          isSignalStale(sig) ||
                          sig.pattern5y?.state === 'stale' ||
                          Boolean(sig.pattern5y?.freshnessGate?.stale);
                        const tradeBlocked = isWatchlistOnly(sig) || stale || marketClosed;
                        const quoteSource = sig.dataQuality?.quoteSource || sig.dataSource || null;
                        const effectiveNetEdge = sig.netEdgeR ?? sig.edgeR ?? null;
                        const calibrationBanner =
                          sig.gradeCalibrationLabel ||
                          (sig.uncalibrated ? 'uncalibrated' : null);
                        const proofLabel =
                          sig.gradeProofLabel ||
                          (sig.gradeResolvedN != null
                            ? sig.gradeProven
                              ? `n=${sig.gradeResolvedN}/100 — proven`
                              : `n=${sig.gradeResolvedN}/100 — unproven`
                            : 'n=0/100 — unproven');
                        return (
                          <div
                            key={`${sig.symbol}-${sig.timeframe}-${sig.setup}`}
                            className="rounded-xl bg-[#121821] border border-white/[0.07] p-4 flex flex-col justify-between gap-3.5 hover:border-white/[0.14] transition-colors"
                          >
                            {/* Header: Clean Symbol + Direction */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-baseline gap-2 min-w-0">
                                  <span className="text-[15px] font-semibold text-slate-50 truncate" title={sig.symbol}>
                                    {formatDisplaySymbol(sig.symbol)}
                                  </span>
                                  <span className="font-mono-num text-xs text-slate-400 shrink-0">
                                    {sig.timeframe}
                                  </span>
                                  {sig.rawGrade && sig.rawGrade !== sig.grade && (
                                    <span className="font-mono-num text-[10px] text-amber-300 shrink-0">
                                      capped {sig.rawGrade}→{sig.grade}
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`text-xs font-bold tracking-wide shrink-0 ${
                                    isBuy ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {isBuy ? 'BUY' : 'SELL'}
                                </span>
                              </div>

                              {/* Clean unboxed metadata line */}
                              <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span className="text-slate-300">
                                  {sig.setupLabel || sig.setup || 'Trend setup'}
                                </span>
                                <span className="text-slate-600">·</span>
                                <span className="font-mono-num">
                                  {sig.gradeProven && sig.prob != null
                                    ? `${Math.round(sig.prob * 100)}% win est.`
                                    : proofLabel}
                                </span>
                                {sig.qualityScore != null && (
                                  <>
                                    <span className="text-slate-600">·</span>
                                    <span className="font-mono-num text-slate-500">Q{sig.qualityScore}</span>
                                  </>
                                )}
                              </div>

                              {calibrationBanner && (
                                <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-1">
                                  <span className="font-medium">{calibrationBanner}</span>
                                  <span className="font-mono-num text-[10px] text-amber-300/90">
                                    {proofLabel}
                                  </span>
                                </div>
                              )}
                            </div>

                            {/* Price Levels: Flat hairline row (no nested dark box!) */}
                            {stale || marketClosed ? (
                              <div className="py-2.5 border-y border-white/[0.06] text-xs text-amber-300">
                                {marketClosed
                                  ? 'Market closed — levels hidden until open'
                                  : 'Stale quote — do not trade (levels hidden)'}
                              </div>
                            ) : (
                              <div className="grid grid-cols-3 gap-2 py-2.5 border-y border-white/[0.06] font-mono-num text-xs">
                                <div>
                                  <div className="text-[11px] text-slate-500 font-sans">Entry</div>
                                  <div className="text-slate-100 font-medium mt-0.5">
                                    {fmtPrice(sig.entry, sig.symbol)}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[11px] text-slate-500 font-sans">Stop Loss</div>
                                  <div className="text-rose-400 font-medium mt-0.5">
                                    {fmtPrice(sig.stopLoss, sig.symbol)}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[11px] text-slate-500 font-sans">
                                    Target ({sig.riskReward.toFixed(1)}R)
                                  </div>
                                  <div className="text-emerald-400 font-medium mt-0.5">
                                    {fmtPrice(sig.takeProfit, sig.symbol)}
                                  </div>
                                </div>
                              </div>
                            )}

                            {/* Gross / Cost (Spread + Measured Slippage) / Net Edge */}
                            {(sig.grossEdgeR != null || effectiveNetEdge != null) && (
                              <div className="rounded-lg bg-[#0A0D12] border border-white/[0.06] px-2.5 py-1.5 font-mono-num text-[11px] flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                                <span className="text-slate-400">
                                  Gross{' '}
                                  <strong className="text-slate-200">
                                    {sig.grossEdgeR != null
                                      ? `${sig.grossEdgeR >= 0 ? '+' : ''}${sig.grossEdgeR.toFixed(2)}R`
                                      : '—'}
                                  </strong>
                                </span>
                                <span className="text-slate-500">
                                  Cost{' '}
                                  <span className="text-amber-300">
                                    -{(sig.totalCostR ?? ((sig.spreadCostR ?? 0) + (sig.measuredSlippageR ?? 0))).toFixed(2)}R
                                  </span>
                                  {sig.measuredSlippageR != null
                                    ? ` (slip ${sig.measuredSlippageR.toFixed(2)}R)`
                                    : ''}
                                </span>
                                <span
                                  className={`font-semibold ${
                                    effectiveNetEdge != null && effectiveNetEdge >= 0.4
                                      ? 'text-emerald-400'
                                      : effectiveNetEdge != null && effectiveNetEdge > 0
                                        ? 'text-amber-300'
                                        : 'text-rose-400'
                                  }`}
                                >
                                  Net{' '}
                                  {effectiveNetEdge != null
                                    ? `${effectiveNetEdge >= 0 ? '+' : ''}${effectiveNetEdge.toFixed(2)}R`
                                    : '—'}
                                </span>
                              </div>
                            )}

                            {sig.gradeCappedReason && (
                              <div className="text-[11px] text-amber-300/90 leading-snug">
                                {sig.gradeCappedReason}
                              </div>
                            )}

                            {/* 5Y Confirmation & Quiet Timestamp */}
                            <div className="space-y-1.5">
                              <Pattern5yBadge
                                confirmation={sig.pattern5y}
                                onClick={() => {
                                  setDeepSections((prev) => ({ ...prev, pattern5y: true }));
                                  setSubTab('deep');
                                  void runDeepAnalysis(sig.symbol);
                                }}
                              />
                              <div className="text-[11px] text-slate-500 flex items-center justify-between gap-2">
                                <span className="truncate">
                                  {quoteSource || 'Live'}
                                  {sig.quoteAsOf ? ` · ${fmtTimestamp(sig.quoteAsOf)}` : ''}
                                </span>
                                {sig.sentimentLabel && sig.sentimentLabel !== 'n/a' && (
                                  <span className="shrink-0">News: {sig.sentimentLabel}</span>
                                )}
                              </div>
                              {(sig.dataQuality?.staleReason || sig.dataQuality?.blockedBy) && (
                                <div className={`text-[11px] leading-snug ${stale ? 'text-rose-300' : 'text-amber-400/90'}`}>
                                  {sig.dataQuality?.staleReason || sig.dataQuality?.blockedBy}
                                </div>
                              )}
                            </div>

                            {/* Clean Action Row */}
                            <div className="flex items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSubTab('deep');
                                  void runDeepAnalysis(sig.symbol);
                                }}
                                className="flex-1 h-9 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                Details
                              </button>
                              {tradeBlocked ? (
                                <span
                                  className={`flex-1 h-9 rounded-lg text-[11px] font-medium flex items-center justify-center whitespace-nowrap ${
                                    stale
                                      ? 'bg-rose-500/10 text-rose-300'
                                      : 'bg-white/[0.03] text-slate-500'
                                  }`}
                                >
                                  {marketClosed
                                    ? 'Market Closed'
                                    : stale
                                      ? 'Stale — Blocked'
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
                                      signalContext: {
                                        netEdgeR: effectiveNetEdge,
                                        pattern5yState: sig.pattern5y?.state ?? null,
                                        timeframe: sig.timeframe,
                                      },
                                    })
                                  }
                                  className={`flex-1 h-9 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                                    isBuy
                                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                                      : 'bg-rose-500 hover:bg-rose-400 text-white'
                                  }`}
                                >
                                  Paper Trade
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
              disabled={deepLoading || patternLoading}
              className="h-10 px-5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center gap-2 cursor-pointer"
            >
              <BarChart3 className="h-4 w-4" />
              <span>
                {deepLoading || patternLoading
                  ? 'Analyzing...'
                  : 'Analyze MTF + 5-Year Pattern'}
              </span>
            </button>
          </form>

          {deepError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-3 text-xs text-rose-300 flex flex-wrap items-center justify-between gap-2">
              <span>{deepError}</span>
              <button
                type="button"
                onClick={() => void runDeepAnalysis(deepSymbol)}
                className="h-7 px-2.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                Retry
              </button>
            </div>
          )}

          {deepLoading && !deepQuote && (
            <div className="space-y-3">
              <div className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-3 flex items-center justify-between text-xs text-slate-400">
                <span>Loading live quote, multi-timeframe signals, verification &amp; news for {deepSymbol}...</span>
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="h-44 rounded-xl bg-[#11161D] border border-white/8 animate-pulse" />
                ))}
              </div>
            </div>
          )}

          {deepQuote && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-semibold text-slate-100" title={deepQuote.symbol}>
                  {formatDisplaySymbol(deepQuote.symbol)}
                </span>
                <span className="font-mono-num text-sm font-semibold text-emerald-300">
                  {fmtPrice(deepQuote.price, deepQuote.symbol)}
                </span>
                {deepQuote.marketOpen === false ? (
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                    Market Closed
                  </span>
                ) : deepQuote.stale ? (
                  <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                    Stale — Do Not Trade
                    {deepQuote.lagSec != null ? ` (${Math.round(deepQuote.lagSec)}s old)` : ''}
                  </span>
                ) : null}
              </div>
              <div className="text-[11px] text-slate-400 font-mono-num">
                Source: {deepQuote.source || 'quote'} (
                {deepQuote.marketOpen === false
                  ? 'market closed'
                  : deepQuote.stale
                    ? 'stale'
                    : deepQuote.cached
                      ? 'cached'
                      : 'live'}
                {deepQuote.lagSec != null ? `, ${Math.max(0, Math.round(deepQuote.lagSec))}s old` : ''}) · as of{' '}
                {fmtTimestamp(deepQuote.asOf ?? deepAsOf)}
              </div>
            </div>
          )}

          {/* Collapsible Section 1: Verdict & Key Levels (open by default) */}
          {primaryDeepVerdict && (() => {
            const item = primaryDeepVerdict;
            const isBuy = item.direction === 'buy';
            const marketClosed =
              isMarketClosed(item) ||
              deepQuote?.marketOpen === false ||
              patternReport?.marketOpen === false ||
              item.pattern5y?.freshnessGate?.marketOpen === false;
            const stale =
              isSignalStale(item) ||
              Boolean(deepQuote?.stale) ||
              Boolean(patternReport?.stale) ||
              item.pattern5y?.state === 'stale' ||
              Boolean(item.pattern5y?.freshnessGate?.stale);
            const levelsBlocked = stale || marketClosed;
            const watchOnly = isWatchlistOnly(item) || levelsBlocked;
            const shortRationale =
              item.rationale && item.rationale.length > 180
                ? `${item.rationale.slice(0, 177).trimEnd()}…`
                : item.rationale;
            const showFullVerdictText = Boolean(expandedRationales['verdict']);
            return (
              <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
                <button
                  type="button"
                  aria-expanded={deepSections.verdict}
                  onClick={() =>
                    setDeepSections((s) => ({ ...s, verdict: !s.verdict }))
                  }
                  className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {deepSections.verdict ? (
                      <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                    )}
                    <span className="text-sm font-semibold text-slate-100">
                      Verdict &amp; Key Levels
                    </span>
                    <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${gradeStyle(item.grade)}`}>
                      Grade {item.grade}
                    </span>
                    <span className="font-mono-num text-xs text-slate-400">
                      {item.timeframe.toUpperCase()}
                      {item.qualityScore != null ? ` · Q${item.qualityScore}` : ''}
                    </span>
                    {item.direction !== 'neutral' && !levelsBlocked && (
                      <span className={`text-xs font-bold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {item.direction.toUpperCase()}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-400 shrink-0">
                    {levelsBlocked
                      ? marketClosed
                        ? 'Market Closed'
                        : 'Stale'
                      : watchOnly
                        ? 'Watchlist Only'
                        : 'Actionable'}
                  </span>
                </button>
                {deepSections.verdict && (
                  <div className="px-4 pb-4 pt-1 border-t border-white/[0.06] space-y-3">
                    {(item.uncalibrated || item.gradeCalibrationLabel || item.gradeProofLabel) && (
                      <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {item.gradeCalibrationLabel || (item.uncalibrated ? 'uncalibrated' : `Grade ${item.grade}`)}
                          {item.rawGrade && item.rawGrade !== item.grade ? ` (capped from ${item.rawGrade})` : ''}
                        </span>
                        <span className="font-mono-num text-[10px] text-amber-300">
                          {item.gradeProofLabel || `n=${item.gradeResolvedN ?? 0}/100 — unproven`}
                        </span>
                      </div>
                    )}
                    {levelsBlocked ? (
                      <div className="rounded-lg bg-[#0A0D12] border border-amber-500/25 px-3 py-2.5 text-xs text-amber-300">
                        {marketClosed
                          ? 'Market Closed — No Exact Levels (Entry, Stop, and Target blocked until the regular session reopens).'
                          : 'Stale — Do Not Trade (exact Entry, Stop, and Target blocked until a fresh quote is available).'}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2.5 font-mono-num text-xs">
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">Entry</div>
                          <div className="text-slate-100 font-semibold">{fmtPrice(item.entry, item.symbol)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">Stop Loss</div>
                          <div className="text-rose-400 font-semibold">{fmtPrice(item.stopLoss, item.symbol)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">Target</div>
                          <div className="text-emerald-400 font-semibold">{fmtPrice(item.takeProfit, item.symbol)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">Net Edge (Gross − Cost)</div>
                          <div className={(item.netEdgeR ?? item.edgeR ?? 0) < 0 ? 'text-rose-400 font-semibold' : 'text-slate-200 font-semibold'}>
                            {(item.netEdgeR ?? item.edgeR) != null
                              ? `${(item.netEdgeR ?? item.edgeR)! >= 0 ? '+' : ''}${(item.netEdgeR ?? item.edgeR)!.toFixed(2)}R`
                              : '—'}
                            {item.gradeProven && item.prob != null ? ` · ${Math.round(item.prob * 100)}%` : ''}
                          </div>
                          {item.grossEdgeR != null && (
                            <div className="text-[10px] text-slate-400">
                              Gross {item.grossEdgeR >= 0 ? '+' : ''}{item.grossEdgeR.toFixed(2)}R − Cost {(item.totalCostR ?? 0).toFixed(2)}R
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    {item.gradeCappedReason && (
                      <div className="text-[11px] text-amber-300/90">{item.gradeCappedReason}</div>
                    )}

                    {item.direction !== 'neutral' && item.pattern5y && (
                      <Pattern5yBadge compact confirmation={item.pattern5y} />
                    )}

                    {(item.regimeAnalysis || item.mtfAlignment || item.eventRiskGate || (item.rejectionReasons && item.rejectionReasons.length > 0)) && (
                      <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 text-[11px] text-slate-300 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {item.regimeAnalysis && (
                            <span>
                              Regime:{' '}
                              <strong className="text-slate-100">
                                {formatRegime(item.regimeAnalysis.regime)}
                              </strong>
                              {item.regimeSuitability && item.regimeSuitability.suitability !== 'ideal' && item.regimeSuitability.suitability !== 'acceptable' && (
                                <span
                                  className={
                                    item.regimeSuitability.suitability === 'avoid'
                                      ? ' text-rose-400'
                                      : ' text-amber-400'
                                  }
                                >
                                  {' '}
                                  ({item.regimeSuitability.suitability})
                                </span>
                              )}
                            </span>
                          )}
                          {item.mtfAlignment && (
                            <span>
                              MTF:{' '}
                              <strong
                                className={
                                  item.mtfAlignment.alignmentState === 'full_alignment'
                                    ? 'text-emerald-400'
                                    : item.mtfAlignment.alignmentState === 'partial_alignment'
                                      ? 'text-sky-400'
                                      : 'text-amber-400'
                                }
                              >
                                {formatRegime(item.mtfAlignment.alignmentState)} ({item.mtfAlignment.alignmentScore}/100)
                              </strong>
                            </span>
                          )}
                          {item.eventRiskGate && item.eventRiskGate.level !== 'normal' && (
                            <span>
                              Event Gate:{' '}
                              <strong
                                className={
                                  item.eventRiskGate.blocksNewEntry
                                    ? 'text-rose-400'
                                    : 'text-amber-400'
                                }
                              >
                                {formatRegime(item.eventRiskGate.level)}
                                {item.eventRiskGate.blocksNewEntry
                                  ? ' (blocking)'
                                  : ' (warning — non-blocking)'}
                              </strong>
                            </span>
                          )}
                          {item.entryQuality && (
                            <span>
                              Entry:{' '}
                              <strong
                                className={
                                  item.entryQuality === 'optimal'
                                    ? 'text-emerald-400'
                                    : item.entryQuality === 'acceptable'
                                      ? 'text-slate-200'
                                      : 'text-amber-400'
                                }
                              >
                                {formatRegime(item.entryQuality)}
                                {item.entryQuality === 'extended'
                                  ? ' (-5Q penalty — non-blocking)'
                                  : ''}
                              </strong>
                            </span>
                          )}
                        </div>
                        {item.rejectionReasons && item.rejectionReasons.length > 0 && (
                          <div className="text-[11px] text-rose-300">
                            Gates: {item.rejectionReasons.join(' · ')}
                          </div>
                        )}
                      </div>
                    )}

                    {item.rationale && (
                      <div className="space-y-1">
                        <p className="text-xs text-slate-300 leading-relaxed">
                          {showFullVerdictText ? item.rationale : shortRationale}
                        </p>
                        {item.rationale.length > 180 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRationales((prev) => ({
                                ...prev,
                                verdict: !prev.verdict,
                              }))
                            }
                            className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                          >
                            {showFullVerdictText ? 'Show less' : 'Read full rationale'}
                          </button>
                        )}
                      </div>
                    )}

                    {item.direction !== 'neutral' &&
                      (watchOnly ? (
                        <div
                          className={`w-full h-9 rounded-lg border text-xs flex items-center justify-center ${
                            stale
                              ? 'bg-rose-500/12 border-rose-500/35 text-rose-300'
                              : 'bg-[#0A0D12] border-white/10 text-slate-400'
                          }`}
                        >
                          {marketClosed
                            ? 'Market Closed — Do Not Trade'
                            : stale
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
                              signalContext: {
                                netEdgeR: item.netEdgeR ?? item.edgeR ?? null,
                                pattern5yState: item.pattern5y?.state ?? null,
                                timeframe: item.timeframe,
                              },
                            })
                          }
                          className="w-full sm:w-auto px-4 h-9 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          Open {formatDisplaySymbol(item.symbol)} Paper Trade ({item.timeframe})
                        </button>
                      ))}
                  </div>
                )}
              </section>
            );
          })()}

          {/* Collapsible Section 2: Multi-Timeframe Breakdown */}
          {deepAnalyses.length > 0 && (
            <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
              <button
                type="button"
                aria-expanded={deepSections.timeframes}
                onClick={() =>
                  setDeepSections((s) => ({ ...s, timeframes: !s.timeframes }))
                }
                className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {deepSections.timeframes ? (
                    <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-100">
                    Timeframes ({deepAnalyses.length})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono-num">
                  {deepAnalyses.map((tf) => (
                    <span
                      key={tf.timeframe}
                      className={`px-1.5 py-0.5 rounded border ${gradeStyle(tf.grade)}`}
                    >
                      {tf.timeframe.toUpperCase()} {tf.grade}
                    </span>
                  ))}
                </div>
              </button>
              {deepSections.timeframes && (
                <div className="p-4 pt-3 border-t border-white/[0.06] grid grid-cols-1 md:grid-cols-2 gap-3">
                  {deepAnalyses.map((item) => {
                    const isBuy = item.direction === 'buy';
                    const regimeLabel = formatRegime(item.regime);
                    const marketClosed =
                      isMarketClosed(item) ||
                      deepQuote?.marketOpen === false ||
                      patternReport?.marketOpen === false ||
                      item.pattern5y?.freshnessGate?.marketOpen === false;
                    const stale =
                      isSignalStale(item) ||
                      Boolean(deepQuote?.stale) ||
                      Boolean(patternReport?.stale) ||
                      item.pattern5y?.state === 'stale' ||
                      Boolean(item.pattern5y?.freshnessGate?.stale);
                    const levelsBlocked = stale || marketClosed;
                    const watchOnly = isWatchlistOnly(item) || levelsBlocked;
                    const qSrc = item.dataQuality?.quoteSource || item.dataSource || deepQuote?.source;
                    const tfKey = `tf-${item.timeframe}`;
                    const showFull = Boolean(expandedRationales[tfKey]);
                    const shortText =
                      item.rationale && item.rationale.length > 150
                        ? `${item.rationale.slice(0, 147).trimEnd()}…`
                        : item.rationale;
                    return (
                      <div
                        key={item.timeframe}
                        className="rounded-xl bg-[#0D1219] border border-white/8 p-3.5 space-y-2.5"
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
                            {item.direction !== 'neutral' && !levelsBlocked && (
                              <span className={`text-xs font-semibold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {item.direction.toUpperCase()}
                              </span>
                            )}
                            {marketClosed ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                                Market Closed
                              </span>
                            ) : stale ? (
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                                Stale
                              </span>
                            ) : null}
                          </div>
                          <span className="text-xs text-sky-300">
                            {regimeLabel || `Strength ${item.strength}/100`}
                          </span>
                        </div>

                        {(item.uncalibrated || item.gradeCalibrationLabel || item.gradeProofLabel) && (
                          <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-1 text-[10px] text-amber-200 flex flex-wrap items-center justify-between gap-1">
                            <span>
                              {item.gradeCalibrationLabel || (item.uncalibrated ? 'uncalibrated' : `Grade ${item.grade}`)}
                            </span>
                            <span className="font-mono-num text-amber-300">
                              {item.gradeProofLabel || `n=${item.gradeResolvedN ?? 0}/100 — unproven`}
                            </span>
                          </div>
                        )}

                        {levelsBlocked ? (
                          <div className="rounded-lg bg-[#0A0D12] border border-amber-500/25 px-3 py-2 text-xs text-amber-300">
                            {marketClosed
                              ? 'Market Closed — No Exact Levels.'
                              : 'Stale — Do Not Trade (levels blocked).'}
                          </div>
                        ) : (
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
                              <div className="text-[10px] text-slate-500">Net Edge</div>
                              <div className={(item.netEdgeR ?? item.edgeR ?? 0) < 0 ? 'text-rose-400' : 'text-slate-200'}>
                                {(item.netEdgeR ?? item.edgeR) != null
                                  ? `${(item.netEdgeR ?? item.edgeR)! >= 0 ? '+' : ''}${(item.netEdgeR ?? item.edgeR)!.toFixed(2)}R`
                                  : '—'}
                                {item.gradeProven && item.prob != null ? ` · ${Math.round(item.prob * 100)}%` : ''}
                              </div>
                              {item.grossEdgeR != null && (
                                <div className="text-[9px] text-slate-400">
                                  G {item.grossEdgeR >= 0 ? '+' : ''}{item.grossEdgeR.toFixed(2)} − C {(item.totalCostR ?? 0).toFixed(2)}
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {item.direction !== 'neutral' && item.pattern5y && (
                          <Pattern5yBadge compact confirmation={item.pattern5y} />
                        )}

                        <div className="text-[11px] text-slate-500 font-mono-num">
                          {qSrc ? `Quote: ${qSrc}` : 'Quote'}
                          {marketClosed ? ' (market closed)' : stale ? ' (stale)' : ''}
                          {item.quoteAsOf ? ` · as of ${fmtTimestamp(item.quoteAsOf)}` : ''}
                        </div>

                        {item.rationale && (
                          <div className="space-y-1">
                            <p className="text-xs text-slate-300 leading-relaxed">
                              {showFull ? item.rationale : shortText}
                            </p>
                            {item.rationale.length > 150 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRationales((prev) => ({
                                    ...prev,
                                    [tfKey]: !prev[tfKey],
                                  }))
                                }
                                className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                              >
                                {showFull ? 'Show less' : 'More'}
                              </button>
                            )}
                          </div>
                        )}

                        {item.direction !== 'neutral' &&
                          (watchOnly ? (
                            <div
                              className={`w-full h-9 rounded-lg border text-xs flex items-center justify-center ${
                                stale
                                  ? 'bg-rose-500/12 border-rose-500/35 text-rose-300'
                                  : 'bg-[#0A0D12] border-white/10 text-slate-400'
                              }`}
                            >
                              {marketClosed
                                ? 'Market Closed — Do Not Trade'
                                : stale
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
                                  signalContext: {
                                    netEdgeR: item.netEdgeR ?? item.edgeR ?? null,
                                    pattern5yState: item.pattern5y?.state ?? null,
                                    timeframe: item.timeframe,
                                  },
                                })
                              }
                              className="w-full h-9 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
                            >
                              Open {formatDisplaySymbol(item.symbol)} Chart &amp; Trade ({item.timeframe})
                            </button>
                          ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Collapsible Section 3: 5-Year Historical Pattern */}
          {(patternLoading || patternReport || patternError) && (
            <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
              <button
                type="button"
                aria-expanded={deepSections.pattern5y}
                onClick={() =>
                  setDeepSections((s) => ({ ...s, pattern5y: !s.pattern5y }))
                }
                className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {deepSections.pattern5y ? (
                    <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-100">
                    5-Year Historical Pattern
                  </span>
                </div>
                <span className="text-xs font-mono-num text-slate-400">
                  {patternLoading
                    ? 'Computing…'
                    : patternError
                      ? 'Unavailable'
                      : patternReport?.stale || patternReport?.marketOpen === false
                        ? patternReport.marketOpen === false
                          ? 'Market Closed'
                          : 'Stale — Blocked'
                        : patternReport
                          ? `${patternReport.forecast.bias.toUpperCase()} · ${
                              patternReport.forecast.expectedReturnPct >= 0 ? '+' : ''
                            }${patternReport.forecast.expectedReturnPct.toFixed(2)}% (${patternReport.forecast.horizonBars}d)`
                          : 'Context only'}
                </span>
              </button>
              {deepSections.pattern5y && (
                <div className="p-3 border-t border-white/[0.06]">
                  <HistoricalPatternCard
                    symbol={deepSymbol}
                    report={patternReport}
                    loading={patternLoading}
                    error={patternError}
                    onRefresh={() => void runPatternAnalysis(deepSymbol, true)}
                    onOpenTrade={onOpenTrade}
                  />
                </div>
              )}
            </section>
          )}

          {/* Collapsible Section 4: Verification & Sentiment */}
          {(deepVerify || deepSentiment) && (
            <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
              <button
                type="button"
                aria-expanded={deepSections.verifySentiment}
                onClick={() =>
                  setDeepSections((s) => ({ ...s, verifySentiment: !s.verifySentiment }))
                }
                className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {deepSections.verifySentiment ? (
                    <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-100">
                    Verification &amp; Sentiment
                  </span>
                </div>
                <span className="text-xs text-slate-400">
                  {deepVerify ? `${deepVerify.freshSources} fresh sources` : ''}
                  {deepVerify && deepSentiment ? ' · ' : ''}
                  {deepSentiment ? `News: ${deepSentiment.label}` : ''}
                </span>
              </button>
              {deepSections.verifySentiment && (
                <div className="p-4 pt-3 border-t border-white/[0.06] space-y-4">
                  {deepVerify && (() => {
                    const pricedCount =
                      deepVerify.pricedSources ??
                      (deepVerify.sources ?? []).filter((s) => s.price != null).length;
                    return (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="font-semibold text-slate-200">
                            Cross-Source Price Verification · {deepVerify.status.replace(/_/g, ' ')} ({deepVerify.freshSources} fresh of {pricedCount} priced source{pricedCount === 1 ? '' : 's'}
                            {deepVerify.spreadPct != null ? `, ${deepVerify.spreadPct.toFixed(3)}% spread` : ''})
                          </div>
                          <span className="text-[11px] text-slate-500">
                            Only fresh, open-market liquid quotes count toward multi-source confirmation
                          </span>
                        </div>
                        {deepVerify.disagreementDetail && (
                          <div className="text-xs text-rose-300">
                            Source disagreement: {deepVerify.disagreementDetail}
                          </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          {(deepVerify.sources ?? []).map((src) => {
                            const isFresh = src.price != null && !src.stale;
                            const isClosedSrc = Boolean(src.note && /market closed/i.test(src.note));
                            const statusLabel =
                              src.price == null
                                ? src.error || 'Unavailable'
                                : src.stale
                                  ? src.note
                                    ? `Excluded: ${src.note}`
                                    : src.lagSec != null
                                      ? `Stale (${Math.round(src.lagSec)}s)`
                                      : 'Stale'
                                  : src.lagSec != null
                                    ? `Fresh (${Math.max(0, Math.round(src.lagSec))}s)`
                                    : 'Fresh';
                            return (
                              <div key={src.source} className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 space-y-1">
                                <div className="flex items-center justify-between gap-1.5">
                                  <span className="text-slate-300 font-medium">{src.label || src.source}</span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                      isFresh
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : src.price != null
                                          ? 'bg-amber-500/15 text-amber-300'
                                          : 'bg-white/5 text-slate-500'
                                    }`}
                                  >
                                    {isFresh ? 'Fresh' : isClosedSrc ? 'Closed' : src.price != null ? 'Stale' : 'N/A'}
                                  </span>
                                </div>
                                <div className="font-mono-num text-slate-100">
                                  {src.price != null ? fmtPrice(src.price, deepQuote?.symbol || deepSymbol) : '—'}
                                </div>
                                <div className="text-[10px] text-slate-500 truncate" title={statusLabel}>
                                  {statusLabel}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {deepSentiment && (
                    <div className="space-y-3 pt-2 border-t border-white/[0.06]">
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
            </section>
          )}

          {/* Collapsible Section 5: Risks & Methodology */}
          {deepAnalyses.length > 0 && (
            <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
              <button
                type="button"
                aria-expanded={deepSections.risks}
                onClick={() =>
                  setDeepSections((s) => ({ ...s, risks: !s.risks }))
                }
                className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {deepSections.risks ? (
                    <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-slate-100">
                    Risks &amp; Methodology
                  </span>
                </div>
                <span className="text-xs text-slate-400">
                  Grading rules &amp; data caveats
                </span>
              </button>
              {deepSections.risks && (
                <div className="px-4 pb-4 pt-2 border-t border-white/[0.06] space-y-2 text-xs text-slate-300 leading-relaxed">
                  <p>
                    Only <strong>Grade A and Grade B</strong> setups with fresh live quotes, open market sessions, and positive expected edge can be loaded into Paper Trade. Grade C and D setups are watchlist-only.
                  </p>
                  <p className="text-slate-400">
                    The 5-Year Historical Pattern check is displayed as context only and does not alter A–D grades, quality scores, or trade eligibility. Exact Entry, Stop Loss, and Take Profit levels are blocked whenever live quotes are stale or the underlying market is closed.
                  </p>
                  {deepAnalyses.some((a) => a.blockedBy || a.dataQuality?.staleReason) && (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-[11px] text-amber-200 space-y-1">
                      {deepAnalyses
                        .filter((a) => a.blockedBy || a.dataQuality?.staleReason)
                        .map((a) => (
                          <div key={a.timeframe}>
                            <strong className="font-mono-num">{a.timeframe.toUpperCase()}:</strong>{' '}
                            {a.dataQuality?.staleReason || a.blockedBy}
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 3. SAVED LEDGER / TRACK RECORD */}
      {subTab === 'ledger' && (
        <div className="space-y-4">
          {ledgerError && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200"
            >
              <span>Could not load track record: {ledgerError}</span>
              <button
                type="button"
                onClick={() => void loadLedger()}
                className="h-7 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          <div className="space-y-3">
            {!ledgerLoaded && !ledgerError ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 animate-pulse" aria-label="Loading track record KPIs">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-3 space-y-2">
                    <div className="h-3 w-16 rounded bg-white/[0.06]" />
                    <div className="h-5 w-20 rounded bg-white/[0.08]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                  <div className="text-[11px] text-slate-400 truncate">Resolved</div>
                  <div className="font-mono-num text-sm sm:text-base font-semibold text-slate-100 truncate">
                    {stats?.n ?? stats?.resolved ?? 0} ({stats?.open ?? 0} open)
                  </div>
                </div>
                <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                  <div className="text-[11px] text-slate-400 truncate">Win Rate (n ≥ 100)</div>
                  <div className="font-mono-num text-sm sm:text-base font-semibold text-slate-100 truncate">
                    {(stats?.n ?? stats?.resolved ?? 0) >= 100 && stats?.winRate != null
                      ? `${stats.winRate.toFixed(1)}%`
                      : `n=${stats?.n ?? stats?.resolved ?? 0}/100 — unproven`}
                  </div>
                </div>
                <div className="rounded-xl bg-[#11161D] border border-white/8 px-3 py-2.5 min-w-0">
                  <div className="text-[11px] text-slate-400 truncate">Net R (After Slippage)</div>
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
            )}

            {calibrationPolicy && (calibrationPolicy.calibrationDegraded || calibrationPolicy.label) && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-2.5 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Grade Policy:</strong> {calibrationPolicy.label || 'uncalibrated'} · Max allowed live grade:{' '}
                  <strong className="font-mono-num">Grade {calibrationPolicy.maxAllowedGrade}</strong>
                </span>
                <span className="font-mono-num text-[11px] text-amber-300">
                  Min net edge for A/B: +{calibrationPolicy.rollingThresholds.minNetEdgeB.toFixed(2)}R
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Ledger status"
                value={ledgerStatusFilter}
                onChange={(e) => {
                  setLedgerStatusFilter(e.target.value);
                  setLedgerPage(1);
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
              <button
                type="button"
                disabled={exportingLedger !== null}
                onClick={async () => {
                  setExportingLedger('csv');
                  try {
                    await api.exportSignalsLedger('csv');
                  } catch (e) {
                    flashToast(e instanceof Error ? e.message : 'CSV export failed', false);
                  } finally {
                    setExportingLedger(null);
                  }
                }}
                className="h-10 px-3 rounded-lg bg-[#11161D] hover:bg-white/[0.06] border border-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingLedger === 'csv' ? 'Exporting…' : 'Export CSV'}
              </button>
              <button
                type="button"
                disabled={exportingLedger !== null}
                onClick={async () => {
                  setExportingLedger('json');
                  try {
                    await api.exportSignalsLedger('json');
                  } catch (e) {
                    flashToast(e instanceof Error ? e.message : 'JSON export failed', false);
                  } finally {
                    setExportingLedger(null);
                  }
                }}
                className="h-10 px-3 rounded-lg bg-[#11161D] hover:bg-white/[0.06] border border-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingLedger === 'json' ? 'Exporting…' : 'Export JSON'}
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
              <div className="flex flex-wrap items-center gap-3 font-mono-num">
                {slippageProfile && (
                  <span className="text-slate-400">
                    Measured SL Slippage ({slippageProfile.overall.source}, n={slippageProfile.slSamples}):{' '}
                    <strong className="text-amber-300">
                      median {slippageProfile.overall.medianR.toFixed(2)}R / p75 {slippageProfile.overall.p75R.toFixed(2)}R
                    </strong>
                  </span>
                )}
                {stats?.totalNetR != null && (
                  <span>
                    Cumulative Net R:{' '}
                    <strong className={stats.totalNetR >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {stats.totalNetR >= 0 ? '+' : ''}
                      {stats.totalNetR.toFixed(2)}R
                    </strong>
                  </span>
                )}
              </div>
            </div>

            {/* Per-Grade Breakdown (All-Time vs Last-30) */}
            {stats?.byGrade && (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-100">
                    Signal Ledger Performance by Grade (Net of Spread + Measured Slippage)
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Accuracy claims suppressed until n ≥ 100 resolved signals per grade
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Grade</th>
                        <th className="py-2 px-2.5 font-medium text-right">Resolved / Proof</th>
                        <th className="py-2 px-2.5 font-medium text-right">Win Rate</th>
                        <th className="py-2 px-2.5 font-medium text-right">Avg Gross R</th>
                        <th className="py-2 px-2.5 font-medium text-right">Expectancy (Net R)</th>
                        <th className="py-2 px-2.5 font-medium text-right">Profit Factor</th>
                        <th className="py-2 pl-2.5 font-medium text-right">Last-30 Net R</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6 font-mono-num">
                      {GRADES.map((g) => {
                        const row = stats.byGrade?.[g];
                        if (!row) return null;
                        return (
                          <tr key={g}>
                            <td className="py-2 pr-3 font-sans">
                              <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${gradeStyle(g)}`}>
                                Grade {g}
                              </span>
                            </td>
                            <td className="py-2 px-2.5 text-right text-slate-300 whitespace-nowrap">
                              {row.proofLabel}
                            </td>
                            <td className="py-2 px-2.5 text-right text-slate-200 whitespace-nowrap">
                              {row.proven && row.winRate != null ? `${row.winRate.toFixed(1)}%` : 'unproven'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-slate-300">
                              {row.avgR != null ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}R` : '—'}
                            </td>
                            <td
                              className={`py-2 px-2.5 text-right font-semibold ${
                                row.netR == null
                                  ? 'text-slate-400'
                                  : row.netR > 0
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                              }`}
                            >
                              {row.netR != null ? `${row.netR >= 0 ? '+' : ''}${row.netR.toFixed(2)}R` : '—'}
                            </td>
                            <td className="py-2 px-2.5 text-right text-slate-200">
                              {row.profitFactor != null ? row.profitFactor.toFixed(2) : '—'}
                            </td>
                            <td
                              className={`py-2 pl-2.5 text-right ${
                                row.last30?.netR == null
                                  ? 'text-slate-400'
                                  : row.last30.netR > 0
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                              }`}
                            >
                              {row.last30?.netR != null
                                ? `${row.last30.netR >= 0 ? '+' : ''}${row.last30.netR.toFixed(2)}R (n=${row.last30.n})`
                                : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Per-Symbol / Timeframe Breakdown */}
            {stats?.bySymbolTimeframe && Object.keys(stats.bySymbolTimeframe).length > 0 && (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5">
                <div className="text-xs font-semibold text-slate-100">
                  Per-Symbol / Timeframe Ledger Breakdown (All-Time &amp; Last-30)
                </div>
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Symbol · TF</th>
                        <th className="py-2 px-2.5 font-medium text-right">Resolved (n)</th>
                        <th className="py-2 px-2.5 font-medium text-right">Win Rate</th>
                        <th className="py-2 px-2.5 font-medium text-right">Expectancy (Net R)</th>
                        <th className="py-2 px-2.5 font-medium text-right">PF</th>
                        <th className="py-2 pl-2.5 font-medium text-right">Last-30 Net R</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6 font-mono-num">
                      {Object.entries(stats.bySymbolTimeframe)
                        .sort((a, b) => b[1].n - a[1].n)
                        .slice(0, 20)
                        .map(([key, row]) => (
                          <tr key={key}>
                            <td className="py-1.5 pr-3 font-sans text-slate-200 whitespace-nowrap">{key}</td>
                            <td className="py-1.5 px-2.5 text-right text-slate-300">{row.n}</td>
                            <td className="py-1.5 px-2.5 text-right text-slate-300">
                              {row.proven && row.winRate != null ? `${row.winRate.toFixed(1)}%` : `${row.n}/100`}
                            </td>
                            <td
                              className={`py-1.5 px-2.5 text-right ${
                                row.netR == null
                                  ? 'text-slate-400'
                                  : row.netR > 0
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                              }`}
                            >
                              {row.netR != null ? `${row.netR >= 0 ? '+' : ''}${row.netR.toFixed(2)}R` : '—'}
                            </td>
                            <td className="py-1.5 px-2.5 text-right text-slate-300">
                              {row.profitFactor != null ? row.profitFactor.toFixed(2) : '—'}
                            </td>
                            <td className="py-1.5 pl-2.5 text-right text-slate-300">
                              {row.last30?.netR != null
                                ? `${row.last30.netR >= 0 ? '+' : ''}${row.last30.netR.toFixed(2)}R (n=${row.last30.n})`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Gate Measured Effects & Factor Audit */}
            {((stats?.gateEffects && stats.gateEffects.length > 0) ||
              (stats?.factorAudit && stats.factorAudit.length > 0)) && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {stats?.gateEffects && stats.gateEffects.length > 0 && (
                  <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2">
                    <div className="text-xs font-semibold text-slate-100">
                      Gate Measured Effect (Passed vs Blocked Expectancy)
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b border-white/8 text-slate-400">
                          <tr>
                            <th className="py-1.5 pr-2 font-medium">Gate</th>
                            <th className="py-1.5 px-2 font-medium text-right">Passed E[R]</th>
                            <th className="py-1.5 px-2 font-medium text-right">Blocked E[R]</th>
                            <th className="py-1.5 pl-2 font-medium text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/6 font-mono-num">
                          {stats.gateEffects.map((g) => (
                            <tr key={g.gate}>
                              <td className="py-1.5 pr-2 font-sans text-slate-200">{g.gate}</td>
                              <td className="py-1.5 px-2 text-right text-slate-300">
                                {g.passedExpectancyR != null ? `${g.passedExpectancyR >= 0 ? '+' : ''}${g.passedExpectancyR.toFixed(2)}R (${g.passedCount})` : `— (${g.passedCount})`}
                              </td>
                              <td className="py-1.5 px-2 text-right text-slate-300">
                                {g.blockedExpectancyR != null ? `${g.blockedExpectancyR >= 0 ? '+' : ''}${g.blockedExpectancyR.toFixed(2)}R (${g.blockedCount})` : `— (${g.blockedCount})`}
                              </td>
                              <td className={`py-1.5 pl-2 text-right font-sans ${g.advisoryOnly ? 'text-amber-300' : 'text-slate-400'}`}>
                                {g.statusLabel}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {stats?.factorAudit && stats.factorAudit.length > 0 && (
                  <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2">
                    <div className="text-xs font-semibold text-slate-100">
                      Scoring Factor Audit (Kept vs Zero-Weighted Inputs)
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b border-white/8 text-slate-400">
                          <tr>
                            <th className="py-1.5 pr-2 font-medium">Input Factor</th>
                            <th className="py-1.5 px-2 font-medium text-right">Passed Net R</th>
                            <th className="py-1.5 px-2 font-medium text-right">Spread</th>
                            <th className="py-1.5 pl-2 font-medium text-right">Weight</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/6 font-mono-num">
                          {stats.factorAudit.map((f) => (
                            <tr key={f.factor}>
                              <td className="py-1.5 pr-2 font-sans text-slate-200">{f.factor}</td>
                              <td className="py-1.5 px-2 text-right text-slate-300">
                                {f.passedAvgNetR != null ? `${f.passedAvgNetR >= 0 ? '+' : ''}${f.passedAvgNetR.toFixed(2)}R` : '—'}
                              </td>
                              <td className="py-1.5 px-2 text-right text-slate-300">
                                {f.predictiveSpreadR != null ? `${f.predictiveSpreadR >= 0 ? '+' : ''}${f.predictiveSpreadR.toFixed(2)}R` : '—'}
                              </td>
                              <td className={`py-1.5 pl-2 text-right font-sans ${f.status === 'zero_weighted' ? 'text-amber-300' : 'text-emerald-400'}`}>
                                {f.status === 'zero_weighted' ? '0 (removed)' : 'kept'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            <ResearchMetricsPanel
              report={stats?.calibrationReport}
              monitoring={monitoring}
            />

            {stats?.byPattern5y && (() => {
              const p5 = stats.byPattern5y;
              const buckets = outcomeScope === 'gradeAB' ? p5.gradeAB : p5.all;
              const rows: Array<{
                key: 'confirmed' | 'contradicts' | 'neutral' | 'stale' | 'preFixExcluded' | 'untracked';
                label: string;
                tone: string;
              }> = [
                { key: 'confirmed', label: '5Y Confirmed (4H/1D)', tone: 'text-emerald-300' },
                { key: 'contradicts', label: '5Y Contradicts (4H/1D)', tone: 'text-amber-300' },
                { key: 'neutral', label: '5Y Neutral / 15M–1H Context', tone: 'text-slate-300' },
                { key: 'stale', label: '5Y Stale / Closed', tone: 'text-slate-400' },
              ];
              if ((buckets.preFixExcluded?.n ?? 0) > 0) {
                rows.push({
                  key: 'preFixExcluded',
                  label: 'Pre-Fix Gate (Excluded)',
                  tone: 'text-amber-400/80',
                });
              }
              if (buckets.untracked.n > 0) {
                rows.push({ key: 'untracked', label: 'Untracked (Pre-5Y)', tone: 'text-slate-500' });
              }
              const postFixCount =
                p5.postFixShadowSnapshots ?? shadowLogs.filter((l) => !l.preFix).length;
              const preFixCount =
                p5.excludedPreFixSnapshots ?? shadowLogs.filter((l) => Boolean(l.preFix)).length;
              return (
                <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-100">
                        5Y Confirmation Outcome Report (Shadow Log)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Confirmed resolved:{' '}
                        <span className="font-mono-num text-slate-200">
                          {p5.confirmedResolvedCount} / {p5.minSampleForGradeInfluence} minimum
                        </span>
                        {' · '}
                        {postFixCount} post-fix scan snapshots logged (Asia/Dubai)
                        {preFixCount > 0 ? ` · ${preFixCount} pre-fix excluded` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0A0D12] border border-white/8 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setOutcomeScope('all')}
                        className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                          outcomeScope === 'all'
                            ? 'bg-[#171E27] text-emerald-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        All Grades
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutcomeScope('gradeAB')}
                        className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                          outcomeScope === 'gradeAB'
                            ? 'bg-[#171E27] text-emerald-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Grade A/B Only
                      </button>
                    </div>
                  </div>

                  {/* Mobile-friendly cards for 5Y Outcome breakdown (no crushed/clipped columns) */}
                  <div className="sm:hidden space-y-2">
                    {rows.map((row) => {
                      const b = buckets[row.key];
                      if (!b) return null;
                      const avgNetR =
                        b.netR ?? (b.totalNetR != null && b.n > 0 ? b.totalNetR / b.n : null);
                      const totalNetR = b.totalNetR ?? (avgNetR != null ? avgNetR * b.n : null);
                      return (
                        <div
                          key={row.key}
                          className="rounded-lg bg-[#0A0D12] border border-white/6 p-3 space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className={`font-semibold ${row.tone}`}>{row.label}</span>
                            <span className="font-mono-num text-slate-300">n={b.n}</span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 font-mono-num text-[11px]">
                            <div>
                              <div className="text-[10px] text-slate-500 font-sans">W / L / Exp</div>
                              <div className="text-slate-200">
                                {b.wins}/{b.losses}/{b.expired}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-500 font-sans">Win Rate</div>
                              <div className="text-slate-200">
                                {b.winRate != null && b.n > 0 ? `${b.winRate.toFixed(1)}%` : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-500 font-sans">Avg Net R</div>
                              <div
                                className={
                                  avgNetR == null
                                    ? 'text-slate-400'
                                    : avgNetR > 0
                                      ? 'text-emerald-400'
                                      : avgNetR < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-300'
                                }
                              >
                                {avgNetR != null ? `${avgNetR >= 0 ? '+' : ''}${avgNetR.toFixed(2)}R` : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-500 font-sans">Total Net R</div>
                              <div
                                className={
                                  totalNetR == null
                                    ? 'text-slate-400'
                                    : totalNetR > 0
                                      ? 'text-emerald-400'
                                      : totalNetR < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-300'
                                }
                              >
                                {totalNetR != null ? `${totalNetR >= 0 ? '+' : ''}${totalNetR.toFixed(2)}R` : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] text-slate-500 font-sans">Profit Factor</div>
                              <div className="text-slate-200">
                                {b.profitFactor != null ? b.profitFactor.toFixed(2) : '—'}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop table with sticky first column */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-slate-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium sticky left-0 bg-[#11161D] z-10">5Y Agreement State</th>
                          <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">Resolved (n)</th>
                          <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">W / L / Exp</th>
                          <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap">Win Rate</th>
                          <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap" title="Average net R per resolved signal (Total Net R / n)">Avg Net R</th>
                          <th className="py-2 px-2.5 font-medium text-right whitespace-nowrap" title="Cumulative net R across resolved signals in this bucket">Total Net R</th>
                          <th className="py-2 pl-2.5 font-medium text-right whitespace-nowrap">Profit Factor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6 font-mono-num">
                        {rows.map((row) => {
                          const b = buckets[row.key];
                          if (!b) return null;
                          const avgNetR =
                            b.netR ?? (b.totalNetR != null && b.n > 0 ? b.totalNetR / b.n : null);
                          const totalNetR = b.totalNetR ?? (avgNetR != null ? avgNetR * b.n : null);
                          return (
                            <tr key={row.key}>
                              <td className={`py-2 pr-3 font-sans font-medium sticky left-0 bg-[#11161D] z-10 whitespace-nowrap ${row.tone}`}>
                                {row.label}
                              </td>
                              <td className="py-2 px-2.5 text-right text-slate-200">{b.n}</td>
                              <td className="py-2 px-2.5 text-right text-slate-300 whitespace-nowrap">
                                {b.wins} / {b.losses} / {b.expired}
                              </td>
                              <td className="py-2 px-2.5 text-right text-slate-200 whitespace-nowrap">
                                {b.winRate != null && b.n > 0
                                  ? `${b.winRate.toFixed(1)}% (n=${b.n})`
                                  : `— (n=${b.n})`}
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right whitespace-nowrap ${
                                  avgNetR == null
                                    ? 'text-slate-400'
                                    : avgNetR > 0
                                      ? 'text-emerald-400'
                                      : avgNetR < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-300'
                                }`}
                              >
                                {avgNetR != null ? `${avgNetR >= 0 ? '+' : ''}${avgNetR.toFixed(2)}R` : '—'}
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right whitespace-nowrap ${
                                  totalNetR == null
                                    ? 'text-slate-400'
                                    : totalNetR > 0
                                      ? 'text-emerald-400'
                                      : totalNetR < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-300'
                                }`}
                              >
                                {totalNetR != null
                                  ? `${totalNetR >= 0 ? '+' : ''}${totalNetR.toFixed(2)}R`
                                  : '—'}
                              </td>
                              <td className="py-2 pl-2.5 text-right text-slate-200">
                                {b.profitFactor != null ? b.profitFactor.toFixed(2) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {p5.preFixExclusionNote && (
                    <div className="rounded-lg bg-amber-500/8 border border-amber-500/25 px-3 py-2 text-[11px] text-amber-200/90 leading-relaxed">
                      {p5.preFixExclusionNote}
                    </div>
                  )}

                  <div className="text-[11px] text-slate-400 leading-relaxed">
                    {p5.methodNote}
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            {!ledgerLoaded && !ledgerError ? (
              <div className="p-6 space-y-3 animate-pulse" aria-label="Loading signal ledger">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center justify-between gap-3">
                    <div className="h-4 w-32 rounded bg-white/[0.08]" />
                    <div className="h-4 w-24 rounded bg-white/[0.06]" />
                  </div>
                ))}
              </div>
            ) : ledgerError && savedSignals.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-xs text-rose-300">{ledgerError}</p>
                <button
                  type="button"
                  onClick={() => void loadLedger()}
                  className="h-8 px-3 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : savedSignals.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Saved Grade A, B, and C signals appear here with live forward outcome tracking.
              </div>
            ) : (
              <>
                {/* Mobile Card Layout for Ledger Rows */}
                <div className="sm:hidden divide-y divide-white/6">
                  {pagedSignals.map((s, idx) => (
                    <div key={s.id || idx} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-slate-100 truncate" title={s.symbol}>
                            {formatDisplaySymbol(s.symbol)}
                          </span>
                          <span className="text-slate-500 font-mono-num">{s.timeframe}</span>
                          <span className={`font-semibold ${gradeStyle(s.grade).split(' ')[0]}`}>
                            {s.grade}
                            {s.qualityScore != null ? ` Q${s.qualityScore}` : ''}
                          </span>
                        </div>
                        <span className={`font-semibold shrink-0 ${s.direction === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {s.direction.toUpperCase()}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 font-mono-num text-[11px]">
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">Entry</div>
                          <div className="text-slate-200">{fmtPrice(s.entry, s.symbol)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">SL</div>
                          <div className="text-rose-400">{fmtPrice(s.stopLoss, s.symbol)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 font-sans">TP</div>
                          <div className="text-emerald-400">{fmtPrice(s.takeProfit, s.symbol)}</div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                        <div className="flex items-center gap-2 text-slate-300">
                          <span>
                            {s.status !== 'open'
                              ? `${s.exitReason || s.status}${s.netR != null ? ` (${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(2)}R)` : ''}`
                              : 'Open'}
                          </span>
                          {s.pattern5y && (
                            <span
                              className={
                                s.pattern5y.state === 'confirmed'
                                  ? 'text-emerald-400'
                                  : s.pattern5y.state === 'contradicts'
                                    ? 'text-amber-400'
                                    : 'text-slate-400'
                              }
                            >
                              · 5Y:{' '}
                              {s.pattern5y.state === 'confirmed'
                                ? 'Confirmed'
                                : s.pattern5y.state === 'contradicts'
                                  ? 'Contradicts'
                                  : s.pattern5y.state === 'stale'
                                    ? 'Stale/Closed'
                                    : 'Context'}
                            </span>
                          )}
                        </div>
                        {s.status !== 'open' ? (
                          <span className="text-slate-500 capitalize">Resolved</span>
                        ) : isWatchlistOnly(s) ? (
                          <span className="text-slate-500">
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
                            className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold cursor-pointer"
                          >
                            Trade
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table with Sticky First Column */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-3 px-4 font-medium sticky left-0 bg-[#11161D] z-10">Instrument</th>
                        <th className="py-3 px-3 font-medium whitespace-nowrap">Grade / Quality</th>
                        <th className="py-3 px-3 font-medium whitespace-nowrap">5Y</th>
                        <th className="py-3 px-3 font-medium">Side</th>
                        <th className="py-3 px-3 font-medium text-right">Entry</th>
                        <th className="py-3 px-3 font-medium text-right whitespace-nowrap">SL / TP</th>
                        <th className="py-3 px-3 font-medium">Status</th>
                        <th className="py-3 px-4 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {pagedSignals.map((s, idx) => (
                        <tr key={s.id || idx} className="hover:bg-white/[0.02]">
                          <td className="py-2.5 px-4 font-medium text-slate-100 sticky left-0 bg-[#11161D] z-10 whitespace-nowrap" title={s.symbol}>
                            {formatDisplaySymbol(s.symbol)} <span className="text-slate-500">· {s.timeframe}</span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`font-semibold ${gradeStyle(s.grade).split(' ')[0]}`}>
                              {s.grade}
                            </span>
                            {s.qualityScore != null && (
                              <span className="text-slate-400 font-mono-num ml-1.5">Q{s.qualityScore}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {s.pattern5y ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeepSections((prev) => ({ ...prev, pattern5y: true }));
                                  setSubTab('deep');
                                  void runDeepAnalysis(s.symbol);
                                }}
                                title={s.pattern5y.contextText}
                                className={`text-[11px] font-medium cursor-pointer hover:underline ${
                                  s.pattern5y.state === 'confirmed'
                                    ? 'text-emerald-400'
                                    : s.pattern5y.state === 'contradicts'
                                      ? 'text-amber-400'
                                      : 'text-slate-400'
                                }`}
                              >
                                {s.pattern5y.state === 'confirmed'
                                  ? '✓ Confirmed'
                                  : s.pattern5y.state === 'contradicts'
                                    ? '⚠ Contradicts'
                                    : s.pattern5y.state === 'stale'
                                      ? 'Stale/Closed'
                                      : s.pattern5y.state === 'computing'
                                        ? 'Computing…'
                                        : s.pattern5y.timeframeEligible
                                          ? 'Neutral'
                                          : 'Context'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-600">—</span>
                            )}
                          </td>
                          <td className={`py-2.5 px-3 font-semibold ${s.direction === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {s.direction.toUpperCase()}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num text-right text-slate-200 whitespace-nowrap">
                            {fmtPrice(s.entry, s.symbol)}
                          </td>
                          <td className="py-2.5 px-3 font-mono-num text-right text-slate-400 whitespace-nowrap">
                            {fmtPrice(s.stopLoss, s.symbol)} / {fmtPrice(s.takeProfit, s.symbol)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                            <div>
                              {s.status !== 'open'
                                ? `${s.exitReason || s.status} (${s.netR != null ? `${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(2)}R` : ''})`
                                : 'open (pending)'}
                              {s.taken && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] text-sky-300">
                                  Taken
                                </span>
                              )}
                            </div>
                            {(s.grossEdgeR != null || s.measuredSlippageR != null) && (
                              <div className="text-[10px] font-mono-num text-slate-500">
                                {s.grossEdgeR != null ? `Gross ${s.grossEdgeR >= 0 ? '+' : ''}${s.grossEdgeR.toFixed(2)}R` : ''}
                                {s.measuredSlippageR != null ? ` · Slip ${s.measuredSlippageR.toFixed(2)}R` : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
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

                {/* Pagination Bar (25 rows/page) */}
                {savedSignals.length > LEDGER_PAGE_SIZE && (
                  <div className="px-4 py-3 border-t border-white/8 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span className="font-mono-num">
                      Showing {(ledgerPage - 1) * LEDGER_PAGE_SIZE + 1}–
                      {Math.min(ledgerPage * LEDGER_PAGE_SIZE, savedSignals.length)} of{' '}
                      {savedSignals.length} · Page {ledgerPage} of {totalLedgerPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={ledgerPage <= 1}
                        onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                        className="h-8 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 disabled:opacity-40 text-slate-200 cursor-pointer disabled:cursor-not-allowed"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={ledgerPage >= totalLedgerPages}
                        onClick={() => setLedgerPage((p) => Math.min(totalLedgerPages, p + 1))}
                        className="h-8 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 disabled:opacity-40 text-slate-200 cursor-pointer disabled:cursor-not-allowed"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* 4. AUTO-SCAN & PAPER AUTO-TRADE TASKS */}
      {subTab === 'tasks' && (
        <div className="space-y-4">
          {tasksError && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200"
            >
              <span>Could not load alert rules: {tasksError}</span>
              <button
                type="button"
                onClick={() => void loadTasks()}
                className="h-7 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          <form
            onSubmit={(e) => void handleSaveTask(e)}
            className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.06]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-100">
                  {editingTask ? `Editing saved rule: ${editingTask.name}` : 'Create New Alert Rule'}
                </span>
                {isTaskDirty && (
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                    Unsaved changes
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {editingTask && isTaskDirty && (
                  <button
                    type="button"
                    onClick={() => populateFormFromTask(editingTask)}
                    className="h-7 px-2.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer"
                  >
                    Discard edits
                  </button>
                )}
                {editingTask ? (
                  <button
                    type="button"
                    onClick={resetTaskFormForNew}
                    className="h-7 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px] font-medium text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>New Rule</span>
                  </button>
                ) : tasks.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => populateFormFromTask(tasks[0])}
                    className="h-7 px-2.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer"
                  >
                    Edit saved rule
                  </button>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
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
                disabled={savingTask || (Boolean(editingTask) && !isTaskDirty)}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {editingTask ? (
                  <span>{savingTask ? 'Saving…' : 'Save Rule Changes'}</span>
                ) : (
                  <>
                    <Plus className="h-4 w-4" />
                    <span>{savingTask ? 'Adding…' : taskAutoTrade ? 'Add Auto-Trade Rule' : 'Add Alert Rule'}</span>
                  </>
                )}
              </button>
            </div>

            {/* Paper Auto-Trade configuration */}
            <div className="pt-3 border-t border-white/6 flex flex-wrap items-end gap-3">
              <label className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/10 flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={taskAutoTrade}
                  onChange={(e) => setTaskAutoTrade(e.target.checked)}
                  className="accent-emerald-500"
                />
                <Bot className="h-3.5 w-3.5 text-emerald-400" />
                <span>Auto-Execute Paper Trades on Good Signals</span>
              </label>

              {taskAutoTrade && (
                <>
                  <div className="min-w-[150px]">
                    <label className="block text-[10px] text-slate-400 mb-1">Paper Account</label>
                    <select
                      aria-label="Paper account for auto-trade"
                      value={taskAutoAccountId}
                      onChange={(e) => setTaskAutoAccountId(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                    >
                      {paperAccounts.length === 0 ? (
                        <option value="">Default Paper Account</option>
                      ) : (
                        paperAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Min Grade</label>
                    <select
                      aria-label="Minimum grade for auto-trade"
                      value={taskAutoMinGrade}
                      onChange={(e) => setTaskAutoMinGrade(e.target.value === 'A' ? 'A' : 'B')}
                      className="h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                    >
                      <option value="B">Grade A &amp; B</option>
                      <option value="A">Grade A only</option>
                    </select>
                  </div>
                  <div className="w-24">
                    <label className="block text-[10px] text-slate-400 mb-1">Risk % (0.1–5)</label>
                    <input
                      type="number"
                      min={0.1}
                      max={5}
                      step={0.1}
                      value={taskAutoRiskPct}
                      onChange={(e) => setTaskAutoRiskPct(Number(e.target.value))}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
                    />
                  </div>
                  <div className="w-28">
                    <label className="block text-[10px] text-slate-400 mb-1">Max Trades/Run</label>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      step={1}
                      value={taskAutoMaxTrades}
                      onChange={(e) => setTaskAutoMaxTrades(Number(e.target.value))}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
                    />
                  </div>
                  <span className="text-[11px] text-slate-400 pb-2">
                    Paper only · requires fresh quote, open market, positive edge, and attaches realistic SL/TP.
                  </span>
                </>
              )}
            </div>
          </form>

          <div className="space-y-2">
            {!tasksLoaded && !tasksError ? (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-6 space-y-3 animate-pulse" aria-label="Loading alert rules">
                <div className="h-4 w-48 rounded bg-white/[0.08]" />
                <div className="h-3.5 w-72 rounded bg-white/[0.06]" />
              </div>
            ) : tasks.length === 0 ? (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-8 text-center text-xs text-slate-500">
                Create an auto-scan rule above to push qualifying signal alerts — or enable Paper Auto-Trade to automatically open risk-sized paper positions with realistic SL &amp; TP.
              </div>
            ) : (
              tasks.map((t) => {
                const accountName =
                  paperAccounts.find((a) => a.id === t.autoTradeAccountId)?.name || 'Default Paper';
                const isRunning = runningTaskId === t.id;
                const isBeingEdited = editingTaskId === t.id;
                return (
                  <div
                    key={t.id}
                    className={`rounded-xl bg-[#11161D] border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
                      isBeingEdited ? 'border-emerald-500/40' : 'border-white/8'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-100">
                        <span>{t.name}</span>
                        <span className={t.active ? 'text-xs text-emerald-400' : 'text-xs text-slate-500'}>
                          {t.active ? 'Active' : 'Paused'}
                        </span>
                        {isBeingEdited && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-medium text-emerald-300">
                            Loaded in form
                          </span>
                        )}
                        {t.autoTrade && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/35 text-[11px] font-medium text-emerald-300">
                            <Bot className="h-3 w-3" />
                            Paper Auto-Trade · {accountName} · &ge;{t.autoTradeMinGrade || 'B'} · {t.autoTradeRiskPct ?? 1}% risk
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 font-mono-num">
                        {t.symbols.map(formatDisplaySymbol).join(', ')} · {t.timeframe} · every {t.intervalMin}m · min {t.minStrength}
                        {t.lastRunAt && ` · last run ${fmtRelativeTime(t.lastRunAt)}`}
                      </div>
                      {t.lastRunSummary && (
                        <div className="text-[11px] text-slate-300">{t.lastRunSummary}</div>
                      )}
                      {t.lastError && (
                        <div className="text-[11px] text-rose-300">Last error: {t.lastError}</div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => populateFormFromTask(t)}
                        className={`h-9 px-3 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer ${
                          isBeingEdited
                            ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300'
                            : 'bg-[#171E27] hover:bg-white/10 text-slate-200'
                        }`}
                      >
                        <Edit3 className="h-3 w-3" />
                        <span>{isBeingEdited ? 'Editing' : 'Edit'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={async () => {
                          setRunningTaskId(t.id);
                          try {
                            const r = await api.runTaskNow(t.id);
                            flashToast(
                              r.error ||
                                r.summary ||
                                `Rule "${t.name}" ran: ${r.found ?? 0} found, ${r.saved ?? 0} saved.`,
                              !r.error,
                            );
                            await loadTasks();
                          } catch (err) {
                            flashToast(err instanceof Error ? err.message : 'Run failed', false);
                          } finally {
                            setRunningTaskId(null);
                          }
                        }}
                        className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 disabled:opacity-50 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="h-3 w-3" />
                        <span>{isRunning ? 'Running...' : 'Run now'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void api
                            .updateTask(t.id, {
                              autoTrade: !t.autoTrade,
                              ...(!t.autoTrade && !t.autoTradeAccountId && paperAccounts[0]?.id
                                ? { autoTradeAccountId: paperAccounts[0].id }
                                : {}),
                            })
                            .then(() => {
                              flashToast(
                                t.autoTrade
                                  ? `Disabled Paper Auto-Trade on "${t.name}".`
                                  : `Enabled Paper Auto-Trade on "${t.name}".`,
                                true,
                              );
                              void loadTasks(isBeingEdited ? t.id : undefined);
                            })
                        }
                        className={`h-9 px-3 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer ${
                          t.autoTrade
                            ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/20'
                            : 'bg-[#171E27] border-white/8 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        <Bot className="h-3 w-3" />
                        <span>{t.autoTrade ? 'Auto-Trade: ON' : 'Auto-Trade: OFF'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void api.updateTask(t.id, { active: !t.active }).then(() => {
                            flashToast(t.active ? `Paused "${t.name}".` : `Resumed "${t.name}".`, true);
                            void loadTasks(isBeingEdited ? t.id : undefined);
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
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
