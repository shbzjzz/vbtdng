/**
 * Genuine AI Agent / Signal Engine Historical Backtesting Engine (Mode A & Mode B).
 *
 * CRITICAL INTEGRITY INVARIANTS:
 * 1. Replays the ACTUAL production VBTDNG signal engine (`server/signals/engine.ts:analyzeSymbol`)
 *    and production 18-gate research engine (`server/agent/research.ts:evaluateResearchDecision`)
 *    — NEVER an independent synthetic strategy.
 * 2. Strict zero look-ahead: at decision bar `t`, ONLY candles with index <= t are visible to
 *    indicators, setups, causal MTF resampling, causal regime classification, validation, and
 *    FX conversion lookup.
 * 3. Historical calendar, news, and sentiment are NEVER replaced by current/live data. When
 *    historical snapshots are absent, missing components and unreproducible gates are explicitly
 *    recorded and disclosed on every decision and in the run report.
 * 4. Position sizing invokes the ACTUAL production `server/risk/manager.ts:calculatePositionSize`
 *    using strictly historical FX conversion rates at timestamp `t`.
 * 5. Paper simulation only (`paperOnly: true`). Never triggers live execution or Gemini API calls.
 */

import { createHash } from "node:crypto";
import type { CandleBar, MarketKind, MarketQuote } from "../types.ts";
import { detectMarket } from "../market/detect.ts";
import { getHistory } from "../market/gateway.ts";
import { intervalMs, roundPrice } from "../market/time.ts";
import { analyzeSymbol, type SignalCandidate } from "../signals/engine.ts";
import { TF_PARAMS } from "../signals/setups.ts";
import type { EventRiskGate, SentimentResult } from "../signals/sentiment.ts";
import {
  computeHistoricalPatternAnalysis,
  PATTERN_MIN_PROJECTION_PCT,
} from "../signals/pattern-analog.ts";
import { evaluateResearchDecision } from "../agent/research.ts";
import { calculatePositionSize, fxPair } from "../risk/manager.ts";
import { buildFxConversionMeta, type FxConversionMeta } from "../../shared/fx-math.ts";
import {
  deterministicSlippageBpsForTrade,
  resolveSlippageBucketForSymbol,
  type MeasuredSlippageProfile,
  type SlippageDistributionBucket,
} from "../signals/costs.ts";
import {
  SIGNAL_REPLAY_ENGINE_VERSION,
  type AiAgentReplayReport,
  type DeterminismMetadata,
  type EquityPoint,
  type Pattern5yBacktestReport,
  type ReplayGateCheck,
  type SignalReplayConfig,
  type SignalReplayDecisionOutcome,
  type SignalReplayDecisionRecord,
  type SignalReplayGrade,
  type SignalReplayResult,
  type SignalReplayTimeframe,
  type SignalReplayTrade,
} from "../../shared/backtest-types.ts";
import {
  analyzeHistoricalDataQuality,
  computeConfigFingerprint,
  computeGradeOrderingDiagnostics,
  computeMonthlyReturns,
  computeOverallMetrics,
  computeRDistribution,
  computeSignalAccuracy,
  computeSignalBreakdowns,
  computeWalkForwardValidation,
  normalizeSignalReplayConfig,
} from "./signal-analytics.ts";

export interface HistoricalCalendarSnapshot {
  available: boolean;
  eventRisk: "normal" | "caution" | "high";
  upcomingHighImpactCount?: number;
  note?: string;
}

export interface StoredAgentSignalLike {
  id: string;
  symbol: string;
  direction: string;
  grade: string;
  strength?: number;
  qualityScore?: number;
  setup?: string | null;
  regime?: string | null;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  prob?: number | null;
  rationale?: string | null;
  signalTs?: number | null;
  createdAt: number;
}

export interface SignalReplayHooks {
  /** Optional injected candles (for deterministic offline tests or pre-fetched history). */
  historyBars?: CandleBar[];
  historySource?: string;
  /** Optional historical conversion pair candles (e.g. { "USDJPY=X": CandleBar[] }) for cross pairs. */
  conversionHistories?: Record<string, CandleBar[]>;
  /** Optional historical economic calendar snapshot lookup strictly at timestamp `ts`. */
  historicalCalendarAt?: (ts: number, symbol: string) => HistoricalCalendarSnapshot | null;
  /** Optional historical sentiment snapshot lookup strictly at timestamp `ts`. */
  historicalSentimentAt?: (ts: number, symbol: string) => SentimentResult | null;
  /** Optional persisted historical AI agent signals from DB for Mode B replay. */
  storedAgentSignals?: StoredAgentSignalLike[];
  /** Optional injected daily bars (5Y lookback) for causal 5-Year Pattern confirmation filter. */
  dailyBars5y?: CandleBar[];
  /** Optional rolling measured paper fill slippage profile for realistic stop-exit modeling. */
  measuredSlippageProfile?: MeasuredSlippageProfile | null;
  /** Progress callback for async server-side job tracking. */
  onProgress?: (info: {
    progressPct: number;
    phase: string;
    processedBars: number;
    totalBars: number;
  }) => void;
  /** Optional AbortSignal for clean cancellation. */
  abortSignal?: AbortSignal;
  /** Optional test/audit spy invoked whenever the production signal engine evaluates bar `t`. */
  onEngineEvaluated?: (info: {
    barIndex: number;
    ts: number;
    barsPassedCount: number;
    lastBarPassedTs: number;
    candidate: SignalCandidate | null;
  }) => void;
}

interface PendingOrder {
  decisionId: string;
  sourceMode: "signal_engine" | "stored_ai_agent";
  direction: "buy" | "sell";
  grade: SignalReplayGrade;
  qualityScore: number;
  calibratedProb: number | null;
  setup: string | null;
  setupLabel: string;
  regime: string;
  mtfState: string;
  mtfScore: number | null;
  eventRiskCondition: SignalReplayDecisionRecord["eventRiskCondition"];
  exitStrategy: string;
  signalBarIndex: number;
  signalTs: number;
  signalTimestamp: string;
  earliestEntryBar: number;
  expiryBar: number;
  plannedEntry: number;
  stopLoss: number;
  takeProfit: number;
  maxHoldBars: number;
  gateChecks: ReplayGateCheck[];
  unreproducibleGates: string[];
  reason: string;
}

interface OpenPosition {
  id: string;
  order: PendingOrder;
  entryBarIndex: number;
  entryTs: number;
  entryTimestamp: string;
  entryPrice: number;
  currentStop: number;
  initialStop: number;
  takeProfit: number;
  riskDist: number;
  qty: number;
  lots: number | null;
  riskAmountUsd: number;
  riskPctActual: number;
  notionalUsd: number;
  conversionRateUsed: number;
  conversionLabel: string;
  entrySpreadCostUsd: number;
  entrySlippageCostUsd: number;
  entryCommissionCostUsd: number;
  partialTaken: boolean;
  partialRealizedGrossUsd: number;
  remainingFraction: number;
  mfePrice: number;
  maePrice: number;
}

function round(v: number, digits = 4): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function barTsOf(bar: CandleBar): number {
  if (bar.ts != null && Number.isFinite(bar.ts)) return bar.ts;
  const parsed = Date.parse(bar.date);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dedupeAndSortBars(bars: CandleBar[]): CandleBar[] {
  const byTs = new Map<number, CandleBar>();
  for (const b of bars) {
    if (b.partial) continue;
    const ts = barTsOf(b);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    byTs.set(ts, { ...b, ts });
  }
  return [...byTs.values()].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
}

/**
 * Computes the bar-close timestamp for `analyzeSymbol`'s `now` clock.
 * Daily (`1d`) bars from Yahoo/providers are stamped at 00:00 UTC of the trading date;
 * shifting Mon-Fri `1d` bar evaluation time to 15:00 UTC keeps it inside regular session
 * hours without ever moving to a future date, while keeping weekends closed.
 */
function syntheticBarCloseDate(
  bar: CandleBar,
  timeframe: SignalReplayTimeframe,
  market: MarketKind,
): Date {
  const ts = barTsOf(bar);
  if (timeframe === "1d") {
    const d = new Date(ts);
    const wd = d.getUTCDay();
    if (market !== "crypto" && wd >= 1 && wd <= 5) {
      return new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 15, 0, 0),
      );
    }
    return new Date(ts + 15 * 3_600_000);
  }
  return new Date(ts + intervalMs(timeframe));
}

function effectiveSpreadBpsAt(
  config: SignalReplayConfig,
  bars: CandleBar[],
  barIndex: number,
): number {
  if (config.spreadModel !== "atr_scaled") return config.spreadBps;
  const start = Math.max(1, barIndex - 14);
  let trSum = 0;
  let count = 0;
  for (let k = start; k <= barIndex; k++) {
    const cur = bars[k];
    const prev = bars[k - 1];
    if (!cur || !prev) continue;
    trSum += Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    count++;
  }
  const price = bars[barIndex]?.close ?? 1;
  const atrPct = count > 0 && price > 0 ? (trSum / count / price) * 100 : 0.3;
  // Scale modestly with volatility (0.8x in quiet markets up to 2.2x in high-vol spikes)
  const volFactor = Math.max(0.8, Math.min(2.2, atrPct / 0.35));
  return round(config.spreadBps * volFactor, 3);
}

/**
 * Binary-searches the latest completed conversion pair bar strictly <= `ts` (zero future leakage!).
 */
function lookupHistoricalBarCloseAt(bars: CandleBar[] | undefined, ts: number): number | null {
  if (!bars || bars.length === 0) return null;
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midTs = barTsOf(bars[mid]);
    if (midTs <= ts) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return null;
  const close = bars[best].close;
  return Number.isFinite(close) && close > 0 ? close : null;
}

/**
 * Resolves strictly historical FX conversion metadata at timestamp `ts` without ever touching live spot quotes.
 */
function resolveHistoricalFxConversionAt(
  canonicalSymbol: string,
  entryPrice: number,
  ts: number,
  conversionHistories: Record<string, CandleBar[]>,
): FxConversionMeta {
  const pair = fxPair(canonicalSymbol);
  if (!pair) {
    return buildFxConversionMeta({
      symbol: canonicalSymbol,
      entryPrice,
      quoteToUsd: 1,
      baseToUsd: entryPrice,
      stale: false,
      reason: null,
    });
  }

  if (pair.quote === "USD") {
    return buildFxConversionMeta({
      symbol: canonicalSymbol,
      entryPrice,
      quoteToUsd: 1,
      baseToUsd: entryPrice,
      stale: false,
      reason: null,
    });
  }

  if (pair.base === "USD") {
    return buildFxConversionMeta({
      symbol: canonicalSymbol,
      entryPrice,
      quoteToUsd: entryPrice > 0 ? 1 / entryPrice : null,
      baseToUsd: 1,
      quoteRatePair: canonicalSymbol,
      quoteRateRaw: entryPrice,
      stale: false,
      reason: null,
    });
  }

  // Cross pair (e.g., AUDJPY, EURJPY, EURAUD, EURGBP): lookup quote->USD strictly at <= ts
  const directSym = `${pair.quote}USD=X`;
  const inverseSym = `USD${pair.quote}=X`;
  const directPx = lookupHistoricalBarCloseAt(conversionHistories[directSym], ts);
  const inversePx = lookupHistoricalBarCloseAt(conversionHistories[inverseSym], ts);

  let quoteToUsd: number | null = null;
  let quoteRatePair: string | null = null;
  let quoteRateRaw: number | null = null;

  if (directPx != null && directPx > 0) {
    quoteToUsd = directPx;
    quoteRatePair = directSym;
    quoteRateRaw = directPx;
  } else if (inversePx != null && inversePx > 0) {
    quoteToUsd = 1 / inversePx;
    quoteRatePair = inverseSym;
    quoteRateRaw = inversePx;
  }

  if (quoteToUsd == null || !(quoteToUsd > 0)) {
    return buildFxConversionMeta({
      symbol: canonicalSymbol,
      entryPrice,
      quoteToUsd: null,
      baseToUsd: null,
      stale: false,
      reason: `Historical ${pair.quote}/USD conversion rate unavailable at ${new Date(ts).toISOString()}`,
    });
  }

  const baseToUsd = entryPrice * quoteToUsd;
  return buildFxConversionMeta({
    symbol: canonicalSymbol,
    entryPrice,
    quoteToUsd,
    baseToUsd,
    quoteRatePair,
    quoteRateRaw,
    stale: false,
    reason: null,
  });
}

async function fetchConversionHistoriesIfNeeded(
  canonicalSymbol: string,
  timeframe: SignalReplayTimeframe,
  days: number,
  barsWanted: number,
  provided?: Record<string, CandleBar[]>,
): Promise<Record<string, CandleBar[]>> {
  const out: Record<string, CandleBar[]> = {};
  if (provided) {
    for (const [k, v] of Object.entries(provided)) {
      out[k.toUpperCase()] = dedupeAndSortBars(v);
    }
  }
  const pair = fxPair(canonicalSymbol);
  if (!pair || pair.quote === "USD" || pair.base === "USD") return out;

  const directSym = `${pair.quote}USD=X`;
  const inverseSym = `USD${pair.quote}=X`;
  if (out[directSym]?.length || out[inverseSym]?.length) return out;

  for (const sym of [directSym, inverseSym]) {
    try {
      const hist = await getHistory(sym, {
        interval: timeframe,
        days,
        bars: barsWanted,
        fresh: false,
      });
      if (hist.bars.length > 0) {
        out[sym] = dedupeAndSortBars(hist.bars);
        break;
      }
    } catch {
      // try inverse
    }
  }
  return out;
}

/**
 * Evaluates post-decision forward outcomes (strictly for analytics AFTER replay, NEVER used to
 * influence any decision!) so users can inspect Signal Accuracy (+5/+10/+20 bar directional hit rate,
 * TP-before-SL %, and WAIT missed opportunities).
 */
function attachForwardHorizonAnalytics(
  decisions: SignalReplayDecisionRecord[],
  allBars: CandleBar[],
  maxHoldBars: number,
): void {
  for (const d of decisions) {
    const t = d.barIndex;
    const baseClose = allBars[t]?.close;
    if (!baseClose || baseClose <= 0) continue;

    const retAt = (offset: number): number | null => {
      const fb = allBars[t + offset];
      if (!fb || !Number.isFinite(fb.close)) return null;
      return round(((fb.close - baseClose) / baseClose) * 100, 3);
    };

    const r5 = retAt(5);
    const r10 = retAt(10);
    const r20 = retAt(20);
    const sign = d.rawDirection === "buy" ? 1 : d.rawDirection === "sell" ? -1 : 0;

    let simulatedTpBeforeSl: "tp" | "sl" | "expired" | "ambiguous_sl" | null = null;
    if (
      sign !== 0 &&
      d.entryPlanned != null &&
      d.stopLossPlanned != null &&
      d.takeProfitPlanned != null &&
      t + 1 < allBars.length
    ) {
      const endBar = Math.min(allBars.length - 1, t + maxHoldBars);
      simulatedTpBeforeSl = "expired";
      for (let j = t + 1; j <= endBar; j++) {
        const b = allBars[j];
        const hitSl = sign === 1 ? b.low <= d.stopLossPlanned : b.high >= d.stopLossPlanned;
        const hitTp = sign === 1 ? b.high >= d.takeProfitPlanned : b.low <= d.takeProfitPlanned;
        if (hitSl && hitTp) {
          simulatedTpBeforeSl = "ambiguous_sl";
          break;
        }
        if (hitSl) {
          simulatedTpBeforeSl = "sl";
          break;
        }
        if (hitTp) {
          simulatedTpBeforeSl = "tp";
          break;
        }
      }
    }

    let waitMissedValidOpportunity: boolean | null = null;
    if (d.outcome === "WAIT" && sign !== 0) {
      waitMissedValidOpportunity =
        simulatedTpBeforeSl === "tp" ||
        (r10 != null && sign * r10 >= 0.35);
    }

    d.forwardHorizons = {
      bars5ReturnPct: r5,
      bars10ReturnPct: r10,
      bars20ReturnPct: r20,
      bars5DirectionalHit: sign !== 0 && r5 != null ? sign * r5 > 0 : null,
      bars10DirectionalHit: sign !== 0 && r10 != null ? sign * r10 > 0 : null,
      bars20DirectionalHit: sign !== 0 && r20 != null ? sign * r20 > 0 : null,
      waitMissedValidOpportunity,
      simulatedTpBeforeSl,
    };
  }
}

/**
 * Executes intrabar SL/TP/Exit management for an open position on bar `j`.
 * Conservative same-bar ambiguity handling: if BOTH SL and TP fall inside [bar.low, bar.high],
 * triggers stop-first AND flags `ambiguousSameBar: true`.
 */
function checkPositionExitOnBar(
  pos: OpenPosition,
  bar: CandleBar,
  barIndex: number,
  config: SignalReplayConfig,
  market: MarketKind,
  symbol: string,
  spreadBps: number,
  isLastBar: boolean,
): {
  closed: boolean;
  exitPrice: number;
  exitReason: SignalReplayTrade["exitReason"];
  ambiguousSameBar: boolean;
} {
  const isBuy = pos.order.direction === "buy";
  const sign = isBuy ? 1 : -1;

  // Update MFE & MAE strictly up to bar `j`
  if (isBuy) {
    if (bar.high > pos.mfePrice) pos.mfePrice = bar.high;
    if (bar.low < pos.maePrice) pos.maePrice = bar.low;
  } else {
    if (bar.low < pos.mfePrice) pos.mfePrice = bar.low;
    if (bar.high > pos.maePrice) pos.maePrice = bar.high;
  }

  // 1. Gap-through check at bar open (realistic gap slippage)
  const gapSl = isBuy ? bar.open <= pos.currentStop : bar.open >= pos.currentStop;
  const gapTp = isBuy ? bar.open >= pos.takeProfit : bar.open <= pos.takeProfit;
  if (gapSl) {
    return {
      closed: true,
      exitPrice: bar.open,
      exitReason: "gap_stop_loss",
      ambiguousSameBar: false,
    };
  }
  if (gapTp) {
    return {
      closed: true,
      exitPrice: bar.open,
      exitReason: "gap_take_profit",
      ambiguousSameBar: false,
    };
  }

  // 2. Intrabar SL / TP checks
  const hitSl = isBuy ? bar.low <= pos.currentStop : bar.high >= pos.currentStop;
  const hitTp = isBuy ? bar.high >= pos.takeProfit : bar.low <= pos.takeProfit;

  if (hitSl && hitTp) {
    // Conservative same-candle ambiguity rule: assume stop hit first and flag clearly
    const reason: SignalReplayTrade["exitReason"] =
      pos.partialTaken && Math.abs(pos.currentStop - pos.entryPrice) <= 1e-9
        ? "partial_then_be"
        : pos.partialTaken
          ? "partial_then_sl"
          : Math.abs(pos.currentStop - pos.entryPrice) <= 1e-9
            ? "breakeven_stop"
            : "stop_loss";
    return {
      closed: true,
      exitPrice: pos.currentStop,
      exitReason: reason,
      ambiguousSameBar: true,
    };
  }

  if (hitSl) {
    const movedBeyondEntry = isBuy
      ? pos.currentStop > pos.entryPrice + 1e-9
      : pos.currentStop < pos.entryPrice - 1e-9;
    const atBreakeven = Math.abs(pos.currentStop - pos.entryPrice) <= 1e-9;
    const reason: SignalReplayTrade["exitReason"] = pos.partialTaken
      ? atBreakeven
        ? "partial_then_be"
        : "partial_then_sl"
      : movedBeyondEntry
        ? "trailing_stop"
        : atBreakeven
          ? "breakeven_stop"
          : "stop_loss";
    return {
      closed: true,
      exitPrice: pos.currentStop,
      exitReason: reason,
      ambiguousSameBar: false,
    };
  }

  if (hitTp) {
    return {
      closed: true,
      exitPrice: pos.takeProfit,
      exitReason: pos.partialTaken ? "partial_then_tp" : "take_profit",
      ambiguousSameBar: false,
    };
  }

  // 3. Dynamic exit management AFTER checking initial stop on current bar (no look-ahead!)
  const strat = pos.order.exitStrategy;
  const oneRTarget = isBuy
    ? pos.entryPrice + pos.riskDist
    : pos.entryPrice - pos.riskDist;
  const reachedOneR = isBuy ? bar.high >= oneRTarget : bar.low <= oneRTarget;

  if (strat === "partial_profit" && !pos.partialTaken && reachedOneR) {
    // Take 50% profit at +1R and move stop to breakeven for subsequent bars
    const halfQty = pos.qty * 0.5;
    const partialGross =
      sign * (oneRTarget - pos.entryPrice) * halfQty * pos.conversionRateUsed;
    pos.partialRealizedGrossUsd += partialGross;
    pos.partialTaken = true;
    pos.remainingFraction = 0.5;
    pos.currentStop = pos.entryPrice;
  } else if (strat === "breakeven_move" && reachedOneR) {
    if (isBuy && pos.currentStop < pos.entryPrice) pos.currentStop = pos.entryPrice;
    if (!isBuy && pos.currentStop > pos.entryPrice) pos.currentStop = pos.entryPrice;
  } else if (strat === "trailing_stop" && reachedOneR) {
    const trailCandidate = isBuy
      ? bar.high - pos.riskDist
      : bar.low + pos.riskDist;
    if (isBuy && trailCandidate > pos.currentStop) {
      pos.currentStop = roundPrice(market, symbol, trailCandidate);
    }
    if (!isBuy && trailCandidate < pos.currentStop) {
      pos.currentStop = roundPrice(market, symbol, trailCandidate);
    }
  }

  // 4. Max holding period or end of historical window
  const heldBars = barIndex - pos.entryBarIndex;
  if (heldBars >= pos.order.maxHoldBars) {
    return {
      closed: true,
      exitPrice: bar.close,
      exitReason: "time_expiry",
      ambiguousSameBar: false,
    };
  }
  if (isLastBar) {
    return {
      closed: true,
      exitPrice: bar.close,
      exitReason: "end_of_test",
      ambiguousSameBar: false,
    };
  }

  void spreadBps;
  return {
    closed: false,
    exitPrice: bar.close,
    exitReason: "end_of_test",
    ambiguousSameBar: false,
  };
}

function finalizeClosedTrade(params: {
  pos: OpenPosition;
  exitBar: CandleBar;
  exitBarIndex: number;
  rawExitPrice: number;
  exitReason: SignalReplayTrade["exitReason"];
  ambiguousSameBar: boolean;
  config: SignalReplayConfig;
  market: MarketKind;
  symbol: string;
  spreadBps: number;
  balanceBeforeUsd: number;
  measuredSlippageBucket?: SlippageDistributionBucket | null;
  tradeSeq?: number;
}): { trade: SignalReplayTrade; newBalanceUsd: number } {
  const {
    pos,
    exitBar,
    exitBarIndex,
    rawExitPrice,
    exitReason,
    ambiguousSameBar,
    config,
    market,
    symbol,
    spreadBps,
    balanceBeforeUsd,
    measuredSlippageBucket,
    tradeSeq = 0,
  } = params;

  const isBuy = pos.order.direction === "buy";
  const sign = isBuy ? 1 : -1;

  // Apply exit spread (half spread) and exit slippage against the trader.
  // Stop/trailing/BE exits draw deterministically from the measured paper slippage distribution
  // (floored by configured slippageBps) so backtest stop fills reflect observed execution friction
  // while remaining 100% deterministic across reruns.
  const halfSpreadFraction = (spreadBps / 10_000) * 0.5;
  const isStopExit =
    exitReason === "stop_loss" ||
    exitReason === "gap_stop_loss" ||
    exitReason === "breakeven_stop" ||
    exitReason === "trailing_stop" ||
    exitReason === "partial_then_sl" ||
    exitReason === "partial_then_be";
  const applySlip = exitReason !== "take_profit" && exitReason !== "partial_then_tp";
  const useMeasuredSlip =
    applySlip &&
    measuredSlippageBucket &&
    (config.slippageBps > 0 || measuredSlippageBucket.source === "measured_paper_fills");
  const effectiveExitSlipBps = useMeasuredSlip
    ? Math.max(
        config.slippageBps,
        deterministicSlippageBpsForTrade(measuredSlippageBucket, tradeSeq, isStopExit),
      )
    : config.slippageBps;
  const slipFraction = effectiveExitSlipBps / 10_000;
  const adverseDelta = rawExitPrice * (halfSpreadFraction + (applySlip ? slipFraction : 0));
  const execExitPrice = roundPrice(
    market,
    symbol,
    isBuy ? Math.max(1e-8, rawExitPrice - adverseDelta) : rawExitPrice + adverseDelta,
  );

  const remQty = pos.qty * pos.remainingFraction;
  const remGrossUsd =
    sign * (rawExitPrice - pos.entryPrice) * remQty * pos.conversionRateUsed;
  const grossPnlUsd = pos.partialRealizedGrossUsd + remGrossUsd;

  const exitSpreadCostUsd =
    rawExitPrice * halfSpreadFraction * remQty * pos.conversionRateUsed;
  const exitSlippageCostUsd = applySlip
    ? rawExitPrice * slipFraction * remQty * pos.conversionRateUsed
    : 0;
  const exitCommissionCostUsd =
    pos.lots != null && config.commissionPerLotUsd > 0
      ? pos.lots * pos.remainingFraction * config.commissionPerLotUsd * 0.5
      : remQty * rawExitPrice * pos.conversionRateUsed * (config.feeBps / 10_000);

  const spreadCostUsd = pos.entrySpreadCostUsd + exitSpreadCostUsd;
  const slippageCostUsd = pos.entrySlippageCostUsd + exitSlippageCostUsd;
  const commissionCostUsd = pos.entryCommissionCostUsd + exitCommissionCostUsd;
  const totalCostUsd = spreadCostUsd + slippageCostUsd + commissionCostUsd;
  const netPnlUsd = grossPnlUsd - totalCostUsd;

  const rDenom = Math.max(1e-6, pos.riskAmountUsd);
  const rMultipleGross = grossPnlUsd / rDenom;
  const rMultipleNet = netPnlUsd / rDenom;

  const mfeR =
    pos.riskDist > 0
      ? Math.max(0, (sign * (pos.mfePrice - pos.entryPrice)) / pos.riskDist)
      : 0;
  const maeR =
    pos.riskDist > 0
      ? Math.max(0, (sign * (pos.entryPrice - pos.maePrice)) / pos.riskDist)
      : 0;

  const outcome: SignalReplayTrade["outcome"] =
    netPnlUsd > 0.01 ? "win" : netPnlUsd < -0.01 ? "loss" : "breakeven";
  const newBalanceUsd = balanceBeforeUsd + netPnlUsd;

  const exitTs = barTsOf(exitBar);
  const holdingBars = Math.max(1, exitBarIndex - pos.entryBarIndex);
  const holdingHours = Math.max(
    intervalMs(config.timeframe) / 3_600_000,
    (exitTs - pos.entryTs) / 3_600_000,
  );

  const trade: SignalReplayTrade = {
    id: pos.id,
    decisionId: pos.order.decisionId,
    symbol,
    market,
    timeframe: config.timeframe,
    sourceMode: pos.order.sourceMode,
    direction: pos.order.direction,
    grade: pos.order.grade,
    qualityScore: pos.order.qualityScore,
    calibratedProb: pos.order.calibratedProb,
    setup: pos.order.setup,
    setupLabel: pos.order.setupLabel,
    regime: pos.order.regime,
    mtfState: pos.order.mtfState,
    mtfScore: pos.order.mtfScore,
    eventRiskCondition: pos.order.eventRiskCondition,
    exitStrategyUsed: pos.order.exitStrategy,
    signalBarIndex: pos.order.signalBarIndex,
    signalTimestamp: pos.order.signalTimestamp,
    signalTs: pos.order.signalTs,
    entryBarIndex: pos.entryBarIndex,
    entryTimestamp: pos.entryTimestamp,
    entryTs: pos.entryTs,
    exitBarIndex,
    exitTimestamp: new Date(exitTs).toISOString(),
    exitTs,
    holdingBars,
    holdingHours: round(holdingHours, 2),
    plannedEntry: pos.order.plannedEntry,
    entryPrice: pos.entryPrice,
    stopLoss: pos.initialStop,
    takeProfit: pos.takeProfit,
    exitPrice: execExitPrice,
    exitReason,
    ambiguousSameBar,
    qty: pos.qty,
    lots: pos.lots,
    riskAmountUsd: round(pos.riskAmountUsd, 2),
    riskPctActual: round(pos.riskPctActual, 2),
    notionalUsd: round(pos.notionalUsd, 2),
    conversionRateUsed: round(pos.conversionRateUsed, 6),
    conversionLabel: pos.conversionLabel,
    grossPnlUsd: round(grossPnlUsd, 2),
    spreadCostUsd: round(spreadCostUsd, 2),
    slippageCostUsd: round(slippageCostUsd, 2),
    commissionCostUsd: round(commissionCostUsd, 2),
    totalCostUsd: round(totalCostUsd, 2),
    netPnlUsd: round(netPnlUsd, 2),
    rMultipleGross: round(rMultipleGross, 3),
    rMultipleNet: round(rMultipleNet, 3),
    achievedRr: round(rMultipleNet, 2),
    mfeR: round(mfeR, 2),
    maeR: round(maeR, 2),
    outcome,
    balanceAfterUsd: round(newBalanceUsd, 2),
    gateChecks: pos.order.gateChecks,
    unreproducibleGates: pos.order.unreproducibleGates,
    reason: pos.order.reason,
  };

  return { trade, newBalanceUsd };
}

async function tryFillPendingOrder(params: {
  order: PendingOrder;
  bar: CandleBar;
  barIndex: number;
  config: SignalReplayConfig;
  market: MarketKind;
  symbol: string;
  balanceUsd: number;
  spreadBps: number;
  conversionHistories: Record<string, CandleBar[]>;
  nextTradeSeq: number;
}): Promise<
  | { status: "filled"; position: OpenPosition }
  | { status: "waiting" }
  | { status: "expired" }
  | { status: "rejected"; reason: string }
> {
  const {
    order,
    bar,
    barIndex,
    config,
    market,
    symbol,
    balanceUsd,
    spreadBps,
    conversionHistories,
    nextTradeSeq,
  } = params;

  if (barIndex < order.earliestEntryBar) return { status: "waiting" };
  if (barIndex > order.expiryBar) return { status: "expired" };

  const isBuy = order.direction === "buy";
  let rawFillPrice: number | null = null;

  if (config.entryPolicy === "limit_at_signal_entry") {
    const touched = isBuy
      ? bar.low <= order.plannedEntry
      : bar.high >= order.plannedEntry;
    if (!touched) {
      return barIndex >= order.expiryBar ? { status: "expired" } : { status: "waiting" };
    }
    // If bar opens even better than limit price, fill at open; else fill at planned limit
    rawFillPrice = isBuy
      ? Math.min(bar.open, order.plannedEntry)
      : Math.max(bar.open, order.plannedEntry);
  } else {
    // next_bar_open or next_bar_open_plus_delay
    rawFillPrice = bar.open;
  }

  if (!rawFillPrice || !(rawFillPrice > 0)) {
    return { status: "rejected", reason: "Invalid execution bar open price" };
  }

  // Apply entry half-spread + entry slippage against trader
  const halfSpreadFraction = (spreadBps / 10_000) * 0.5;
  const slipFraction = config.slippageBps / 10_000;
  const adverseDelta = rawFillPrice * (halfSpreadFraction + slipFraction);
  const entryPrice = roundPrice(
    market,
    symbol,
    isBuy ? rawFillPrice + adverseDelta : Math.max(1e-8, rawFillPrice - adverseDelta),
  );

  // Validate SL & TP remain strictly on the right side of the actual fill price (gap protection!)
  if (isBuy && !(order.stopLoss < entryPrice && order.takeProfit > entryPrice)) {
    return {
      status: "rejected",
      reason: `Opening gap invalidated BUY levels (fill ${entryPrice}, SL ${order.stopLoss}, TP ${order.takeProfit})`,
    };
  }
  if (!isBuy && !(order.stopLoss > entryPrice && order.takeProfit < entryPrice)) {
    return {
      status: "rejected",
      reason: `Opening gap invalidated SELL levels (fill ${entryPrice}, SL ${order.stopLoss}, TP ${order.takeProfit})`,
    };
  }

  const entryTs = barTsOf(bar);
  // Strictly historical FX conversion at entry bar timestamp (NEVER live spot)
  const fxConversion = resolveHistoricalFxConversionAt(
    symbol,
    entryPrice,
    entryTs,
    conversionHistories,
  );
  if (!fxConversion.exact) {
    return {
      status: "rejected",
      reason: fxConversion.reason ?? "Historical FX conversion rate unavailable",
    };
  }

  // Invoke ACTUAL production position sizing risk service!
  const sizing = await calculatePositionSize({
    symbol,
    entry: entryPrice,
    stopLoss: order.stopLoss,
    takeProfit: order.takeProfit,
    riskPct: config.riskPerTradePct,
    nav: balanceUsd,
    cash: balanceUsd,
    marginLeverage: config.leverage,
    leverageLimit: config.leverage,
    maxSymbolExposurePct: null,
    advisoryMaxSymbolExposurePct: null,
    riskMode: "mt5_free",
    side: order.direction,
    fxConversionOverride: fxConversion,
  });

  if (!sizing.exact || !(sizing.qty > 0) || !sizing.affordable) {
    return {
      status: "rejected",
      reason:
        sizing.warnings[0] ??
        `Position sizing rejected (qty=${sizing.qty}, affordable=${sizing.affordable})`,
    };
  }

  const conv = sizing.convToUsd > 0 ? sizing.convToUsd : 1;
  const entrySpreadCostUsd = rawFillPrice * halfSpreadFraction * sizing.qty * conv;
  const entrySlippageCostUsd = rawFillPrice * slipFraction * sizing.qty * conv;
  const entryCommissionCostUsd =
    sizing.lots != null && config.commissionPerLotUsd > 0
      ? sizing.lots * config.commissionPerLotUsd * 0.5
      : sizing.qty * rawFillPrice * conv * (config.feeBps / 10_000);

  return {
    status: "filled",
    position: {
      id: `tr_${nextTradeSeq}`,
      order,
      entryBarIndex: barIndex,
      entryTs,
      entryTimestamp: new Date(entryTs).toISOString(),
      entryPrice,
      currentStop: order.stopLoss,
      initialStop: order.stopLoss,
      takeProfit: order.takeProfit,
      riskDist: Math.abs(entryPrice - order.stopLoss),
      qty: sizing.qty,
      lots: sizing.lots,
      riskAmountUsd: sizing.riskAmountUsd,
      riskPctActual: sizing.riskPctActual,
      notionalUsd: sizing.notionalUsd,
      conversionRateUsed: conv,
      conversionLabel: sizing.conversionRateLabel ?? fxConversion.conversionRateLabel,
      entrySpreadCostUsd,
      entrySlippageCostUsd,
      entryCommissionCostUsd,
      partialTaken: false,
      partialRealizedGrossUsd: 0,
      remainingFraction: 1,
      mfePrice: entryPrice,
      maePrice: entryPrice,
    },
  };
}

/**
 * Replays stored historical AI Agent / Signal records from the database (Mode B)
 * on the historical candle stream without ever fabricating Gemini decisions.
 */
async function replayStoredAgentSignals(params: {
  storedSignals: StoredAgentSignalLike[];
  allBars: CandleBar[];
  evalStartIdx: number;
  evalEndIdx: number;
  config: SignalReplayConfig;
  market: MarketKind;
  symbol: string;
  conversionHistories: Record<string, CandleBar[]>;
  measuredSlippageBucket?: SlippageDistributionBucket | null;
}): Promise<{
  trades: SignalReplayTrade[];
  equityCurve: EquityPoint[];
  metrics: ReturnType<typeof computeOverallMetrics> | null;
  matchedCount: number;
  beforeGradeFilterCount: number;
  excludedByGradeFilter: number;
  excludedByGradeBreakdown: Record<string, number>;
  excludedByDirectionFilter: number;
}> {
  const {
    storedSignals,
    allBars,
    evalStartIdx,
    evalEndIdx,
    config,
    market,
    symbol,
    conversionHistories,
    measuredSlippageBucket,
  } = params;

  const startTs = barTsOf(allBars[evalStartIdx]);
  const endTs = barTsOf(allBars[evalEndIdx]);
  const inWindow = storedSignals
    .filter((s) => {
      const sigTs = s.signalTs ?? s.createdAt;
      return (
        detectMarket(s.symbol).canonical === symbol &&
        (s.direction === "buy" || s.direction === "sell") &&
        sigTs >= startTs &&
        sigTs <= endTs &&
        s.entry > 0 &&
        s.stopLoss > 0 &&
        s.takeProfit > 0
      );
    })
    .sort((a, b) => (a.signalTs ?? a.createdAt) - (b.signalTs ?? b.createdAt));

  // Enforce configured grade and direction filters strictly in Mode B (NEVER execute Grade C/D under A+B!)
  const allowedGrades = new Set(config.gradesIncluded);
  let excludedByGradeFilter = 0;
  const excludedByGradeBreakdown: Record<string, number> = {};
  let excludedByDirectionFilter = 0;
  const relevant: StoredAgentSignalLike[] = [];

  for (const sig of inWindow) {
    const normalizedGrade = (
      ["A", "B", "C", "D"].includes(sig.grade) ? sig.grade : "D"
    ) as SignalReplayGrade;
    if (!allowedGrades.has(normalizedGrade)) {
      excludedByGradeFilter++;
      excludedByGradeBreakdown[normalizedGrade] =
        (excludedByGradeBreakdown[normalizedGrade] ?? 0) + 1;
      continue;
    }
    if (config.directionFilter !== "both" && sig.direction !== config.directionFilter) {
      excludedByDirectionFilter++;
      continue;
    }
    relevant.push(sig);
  }

  if (relevant.length === 0) {
    return {
      trades: [],
      equityCurve: [] as EquityPoint[],
      metrics: null,
      matchedCount: 0,
      beforeGradeFilterCount: inWindow.length,
      excludedByGradeFilter,
      excludedByGradeBreakdown,
      excludedByDirectionFilter,
    };
  }

  let balanceUsd = config.initialBalance;
  const trades: SignalReplayTrade[] = [];
  const eqCurve: EquityPoint[] = [
    {
      date: new Date(startTs).toISOString(),
      ts: startTs,
      equity: balanceUsd,
      drawdownPct: 0,
    },
  ];
  let peak = balanceUsd;
  let seq = 1;

  for (const sig of relevant) {
    const sigTs = sig.signalTs ?? sig.createdAt;
    // Locate the latest bar closed at/before sigTs, and enter strictly AFTER (barIndex + 1)
    let sigIdx = evalStartIdx;
    for (let i = evalStartIdx; i <= evalEndIdx; i++) {
      if (barTsOf(allBars[i]) <= sigTs) sigIdx = i;
      else break;
    }
    const entryBarIdx = sigIdx + 1;
    if (entryBarIdx > evalEndIdx) continue;

    const order: PendingOrder = {
      decisionId: `agent_${sig.id}`,
      sourceMode: "stored_ai_agent",
      direction: sig.direction as "buy" | "sell",
      grade: (["A", "B", "C", "D"].includes(sig.grade) ? sig.grade : "C") as SignalReplayGrade,
      qualityScore: sig.strength ?? 50,
      calibratedProb: sig.prob ?? null,
      setup: sig.setup ?? null,
      setupLabel: sig.setup ?? "Stored Agent Signal",
      regime: sig.regime ?? "unknown",
      mtfState: "stored_agent_snapshot",
      mtfScore: null,
      eventRiskCondition: "unavailable_historical",
      exitStrategy:
        config.exitManagement === "signal_fixed_sl_tp"
          ? "fixed_target"
          : config.exitManagement,
      signalBarIndex: sigIdx,
      signalTs: sigTs,
      signalTimestamp: new Date(sigTs).toISOString(),
      earliestEntryBar: entryBarIdx,
      expiryBar: Math.min(evalEndIdx, entryBarIdx + config.signalExpiryBars),
      plannedEntry: sig.entry,
      stopLoss: sig.stopLoss,
      takeProfit: sig.takeProfit,
      maxHoldBars: config.maxHoldBars ?? TF_PARAMS[config.timeframe]?.maxHold ?? 24,
      gateChecks: [],
      unreproducibleGates: [],
      reason: sig.rationale || "Stored historical AI Agent / Signal record",
    };

    const spreadBps = effectiveSpreadBpsAt(config, allBars, entryBarIdx);
    const fill = await tryFillPendingOrder({
      order,
      bar: allBars[entryBarIdx],
      barIndex: entryBarIdx,
      config,
      market,
      symbol,
      balanceUsd,
      spreadBps,
      conversionHistories,
      nextTradeSeq: seq,
    });
    if (fill.status !== "filled") continue;
    seq++;

    const pos = fill.position;
    for (let j = entryBarIdx; j <= evalEndIdx; j++) {
      const b = allBars[j];
      const sp = effectiveSpreadBpsAt(config, allBars, j);
      const exitCheck = checkPositionExitOnBar(
        pos,
        b,
        j,
        config,
        market,
        symbol,
        sp,
        j === evalEndIdx,
      );
      if (exitCheck.closed) {
        const closed = finalizeClosedTrade({
          pos,
          exitBar: b,
          exitBarIndex: j,
          rawExitPrice: exitCheck.exitPrice,
          exitReason: exitCheck.exitReason,
          ambiguousSameBar: exitCheck.ambiguousSameBar,
          config,
          market,
          symbol,
          spreadBps: sp,
          balanceBeforeUsd: balanceUsd,
          measuredSlippageBucket,
          tradeSeq: trades.length,
        });
        balanceUsd = closed.newBalanceUsd;
        if (balanceUsd > peak) peak = balanceUsd;
        const dd = peak > 0 ? ((peak - balanceUsd) / peak) * 100 : 0;
        eqCurve.push({
          date: closed.trade.exitTimestamp,
          ts: closed.trade.exitTs,
          equity: round(balanceUsd, 2),
          drawdownPct: round(dd, 2),
          tradeId: closed.trade.id,
        });
        trades.push(closed.trade);
        break;
      }
    }
  }

  return {
    trades,
    equityCurve: eqCurve,
    metrics: computeOverallMetrics(trades, config.initialBalance, eqCurve),
    matchedCount: relevant.length,
    beforeGradeFilterCount: inWindow.length,
    excludedByGradeFilter,
    excludedByGradeBreakdown,
    excludedByDirectionFilter,
  };
}

/**
 * Primary entrypoint: runs the genuine chronological AI Agent / Signal Engine Historical Backtest.
 */
export async function runSignalEngineReplay(
  rawConfig: Partial<SignalReplayConfig>,
  hooks: SignalReplayHooks = {},
): Promise<SignalReplayResult> {
  const startedAt = Date.now();
  const detected = detectMarket(rawConfig.symbol ?? "EURUSD");
  const symbol = detected.canonical;
  const market = detected.market;
  const config = normalizeSignalReplayConfig(rawConfig, market, symbol);
  const configFingerprint = computeConfigFingerprint(config, SIGNAL_REPLAY_ENGINE_VERSION);
  const measuredSlippageBucket = resolveSlippageBucketForSymbol(
    hooks.measuredSlippageProfile,
    symbol,
    market,
  );

  const tfParams = TF_PARAMS[config.timeframe] ?? TF_PARAMS["1h"];
  const minWarmupBars = Math.max(125, tfParams.warmup + 35);
  const maxHoldBars = config.maxHoldBars ?? tfParams.maxHold;

  // Build explicit missing-input list for Strict Live Parity gating & reporting
  const strictMissingDetails: string[] = [];
  if (!hooks.historicalCalendarAt) {
    strictMissingDetails.push(
      "Historical Economic Calendar (gates: event_risk_calendar, event_risk_gate)",
    );
  }
  if (!hooks.historicalSentimentAt) {
    strictMissingDetails.push(
      "Historical News & Sentiment (gates: historical_news_sentiment)",
    );
  }
  strictMissingDetails.push(
    "Historical Tick Bid/Ask Spread (gates: spread_acceptable, historical_tick_spread_verification)",
  );
  const strictBlockReason =
    config.unavailableDataPolicy === "strict_block" && strictMissingDetails.length > 0
      ? `Strict Live Parity blocked trade: missing ${strictMissingDetails.join("; ")}.`
      : null;

  hooks.onProgress?.({
    progressPct: 3,
    phase: "Fetching historical candles & FX conversion series",
    processedBars: 0,
    totalBars: 0,
  });

  // 1. Load historical candles (or use injected candles)
  let rawFetchedBars: CandleBar[];
  let dataSource = hooks.historySource ?? "injected";

  if (hooks.historyBars) {
    rawFetchedBars = hooks.historyBars;
  } else {
    const startMs = Date.parse(`${config.startDate}T00:00:00Z`);
    const endMs = Date.parse(`${config.endDate}T23:59:59Z`);
    // Deterministic range calculation strictly anchored to [startDate, endDate] (never Date.now()).
    // Request generous pre-window causal warmup history so production `analyzeSymbol` OOS validation
    // (70/30 IS/OOS split on bars <= t) has realistic historical depth BEFORE `startDate`,
    // matching live scanner history depth without ever using future candles (> t).
    const spanMs = Math.max(86_400_000, endMs - startMs);
    const causalPreWarmupBars =
      config.timeframe === "15m" || config.timeframe === "30m"
        ? 1000
        : config.timeframe === "1h"
          ? 1200
          : config.timeframe === "4h"
            ? 800
            : 400;
    const preWarmupDays = Math.max(
      90,
      Math.ceil((causalPreWarmupBars * intervalMs(config.timeframe)) / 86_400_000) + 60,
    );
    const rangeDays = Math.max(
      120,
      Math.ceil(spanMs / 86_400_000) + preWarmupDays,
    );
    const barsNeeded = Math.min(
      2400,
      Math.max(
        1800,
        causalPreWarmupBars + Math.ceil(spanMs / intervalMs(config.timeframe)) + 60,
      ),
    );
    const hist = await getHistory(symbol, {
      interval: config.timeframe,
      days: Math.min(2000, rangeDays),
      bars: config.timeframe === "1d" ? undefined : barsNeeded,
      end: config.endDate,
      fresh: false,
    });
    rawFetchedBars = hist.bars;
    dataSource = hist.source;
  }

  const allBars = dedupeAndSortBars(rawFetchedBars);
  if (allBars.length < minWarmupBars + 10) {
    throw new Error(
      `Insufficient historical candles for ${symbol} (${config.timeframe}): got ${allBars.length}, need at least ${minWarmupBars + 10} (includes ${minWarmupBars} warmup bars).`,
    );
  }

  // Deterministic fingerprint of the exact candle window used by this replay
  const candleHash = createHash("sha256");
  for (const b of allBars) {
    candleHash.update(`${barTsOf(b)}:${b.open}:${b.high}:${b.low}:${b.close};`);
  }
  const candleWindowHash = candleHash.digest("hex").slice(0, 16);

  // Locate evaluation range strictly inside [startDate, endDate] while keeping warmup bars strictly BEFORE startDate
  const startRangeTs = Date.parse(`${config.startDate}T00:00:00Z`);
  const endRangeTs = Date.parse(`${config.endDate}T23:59:59.999Z`);

  let evalStartIdx = allBars.findIndex((b) => barTsOf(b) >= startRangeTs);
  if (evalStartIdx < 0) evalStartIdx = minWarmupBars;
  if (evalStartIdx < minWarmupBars) evalStartIdx = minWarmupBars;

  let evalEndIdx = allBars.length - 1;
  for (let i = allBars.length - 1; i >= evalStartIdx; i--) {
    if (barTsOf(allBars[i]) <= endRangeTs) {
      evalEndIdx = i;
      break;
    }
  }
  if (evalEndIdx <= evalStartIdx) {
    // Fallback to the tail after warmup if requested date window sits outside available history
    evalStartIdx = Math.min(minWarmupBars, allBars.length - 10);
    evalEndIdx = allBars.length - 1;
  }

  const evalBars = allBars.slice(evalStartIdx, evalEndIdx + 1);
  const totalEvalBars = evalBars.length;

  // Fetch historical conversion pair candles if cross-pair (strictly historical, never live spot)
  const conversionHistories = await fetchConversionHistoriesIfNeeded(
    symbol,
    config.timeframe,
    Math.min(2000, Math.ceil((allBars.length * intervalMs(config.timeframe)) / 86_400_000) + 40),
    allBars.length + 100,
    hooks.conversionHistories,
  );

  // Optional strictly causal 5-Year Pattern confirmation filter (shadow mode, never alters grades)
  let dailyBars5y: CandleBar[] = [];
  if (config.pattern5yFilter !== "off") {
    if (hooks.dailyBars5y) {
      dailyBars5y = dedupeAndSortBars(hooks.dailyBars5y);
    } else if (config.timeframe === "1d" && allBars.length >= 260) {
      dailyBars5y = allBars;
    } else {
      try {
        const dHist = await getHistory(symbol, {
          interval: "1d",
          days: 2000,
          end: config.endDate,
          fresh: false,
        });
        dailyBars5y = dedupeAndSortBars(dHist.bars);
      } catch {
        dailyBars5y = [];
      }
    }
  }
  const pattern5yDayCache = new Map<string, "buy" | "sell" | "neutral" | "insufficient">();
  let pattern5yAvailableCount = 0;
  let pattern5yEvaluatedSignals = 0;
  let pattern5yConfirmedSignals = 0;
  let pattern5yContradictedSignals = 0;
  let pattern5yNeutralSignals = 0;
  let pattern5yFilteredOutCount = 0;

  const getCausalPattern5yBias = (
    dayKey: string,
    asOfTs: number,
  ): "buy" | "sell" | "neutral" | "insufficient" => {
    const cached = pattern5yDayCache.get(dayKey);
    if (cached) return cached;
    if (dailyBars5y.length < 260) {
      pattern5yDayCache.set(dayKey, "insufficient");
      return "insufficient";
    }
    // Strictly causal daily slice: ONLY daily bars completed at or before `asOfTs`
    const causalDaily = dailyBars5y.filter((b) => barTsOf(b) <= asOfTs);
    if (causalDaily.length < 260) {
      pattern5yDayCache.set(dayKey, "insufficient");
      return "insufficient";
    }
    try {
      const lastD = causalDaily[causalDaily.length - 1];
      const dDate = new Date(asOfTs);
      const report = computeHistoricalPatternAnalysis({
        symbol,
        market,
        bars: causalDaily,
        quote: {
          symbol,
          market,
          price: lastD.close,
          source: "historical_replay_daily",
          asOf: dDate.toISOString(),
          lagSec: 0,
          stale: false,
          marketOpen: true,
        },
        historySource: "historical_replay_daily",
        timeframe: "1d",
        now: dDate,
      });
      const proj = report.forecast.expectedReturnPct;
      const bias: "buy" | "sell" | "neutral" =
        report.forecast.bias === "buy" && proj >= PATTERN_MIN_PROJECTION_PCT
          ? "buy"
          : report.forecast.bias === "sell" && proj <= -PATTERN_MIN_PROJECTION_PCT
            ? "sell"
            : "neutral";
      pattern5yDayCache.set(dayKey, bias);
      return bias;
    } catch {
      pattern5yDayCache.set(dayKey, "insufficient");
      return "insufficient";
    }
  };

  // 2. Chronological bar-by-bar replay loop (STRICT ZERO LOOK-AHEAD)
  let balanceUsd = config.initialBalance;
  let peakBalanceUsd = config.initialBalance;
  const openPositions: OpenPosition[] = [];
  const pendingOrders: PendingOrder[] = [];
  const trades: SignalReplayTrade[] = [];
  const decisions: SignalReplayDecisionRecord[] = [];
  const dailyTradeCount = new Map<string, number>();

  const equityCurve: EquityPoint[] = [
    {
      date: new Date(barTsOf(allBars[evalStartIdx])).toISOString(),
      ts: barTsOf(allBars[evalStartIdx]),
      equity: round(balanceUsd, 2),
      drawdownPct: 0,
    },
  ];

  let nextTradeSeq = 1;
  let calendarAvailableBars = 0;
  let newsAvailableBars = 0;
  let sentimentAvailableBars = 0;
  const warnings: string[] = [];

  for (let idx = evalStartIdx; idx <= evalEndIdx; idx++) {
    if (hooks.abortSignal?.aborted) {
      throw new Error("Backtest cancelled by user.");
    }
    // Yield to Node event loop periodically so HTTP polling & cancellation never stall
    if ((idx - evalStartIdx) % 12 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const bar = allBars[idx];
    const barTs = barTsOf(bar);
    const barIso = new Date(barTs).toISOString();
    const dayKey = barIso.slice(0, 10);
    const spreadBps = effectiveSpreadBpsAt(config, allBars, idx);
    const isLastBar = idx === evalEndIdx;

    // A. Manage currently open positions on bar `idx` (entryBar < idx or same bar as fill)
    for (let p = openPositions.length - 1; p >= 0; p--) {
      const pos = openPositions[p];
      const exitCheck = checkPositionExitOnBar(
        pos,
        bar,
        idx,
        config,
        market,
        symbol,
        spreadBps,
        isLastBar,
      );
      if (exitCheck.closed) {
        const closed = finalizeClosedTrade({
          pos,
          exitBar: bar,
          exitBarIndex: idx,
          rawExitPrice: exitCheck.exitPrice,
          exitReason: exitCheck.exitReason,
          ambiguousSameBar: exitCheck.ambiguousSameBar,
          config,
          market,
          symbol,
          spreadBps,
          balanceBeforeUsd: balanceUsd,
          measuredSlippageBucket,
          tradeSeq: trades.length,
        });
        balanceUsd = closed.newBalanceUsd;
        if (balanceUsd > peakBalanceUsd) peakBalanceUsd = balanceUsd;
        const ddPct =
          peakBalanceUsd > 0 ? ((peakBalanceUsd - balanceUsd) / peakBalanceUsd) * 100 : 0;
        equityCurve.push({
          date: closed.trade.exitTimestamp,
          ts: closed.trade.exitTs,
          equity: round(balanceUsd, 2),
          drawdownPct: round(ddPct, 2),
          tradeId: closed.trade.id,
        });
        trades.push(closed.trade);
        openPositions.splice(p, 1);
      }
    }

    // B. Attempt to fill pending orders scheduled from EARLIER bars (signalBarIndex < idx)
    for (let o = pendingOrders.length - 1; o >= 0; o--) {
      const order = pendingOrders[o];
      if (openPositions.length >= config.maxSimultaneousPositions) {
        if (idx > order.expiryBar) pendingOrders.splice(o, 1);
        continue;
      }
      const todayTrades = dailyTradeCount.get(dayKey) ?? 0;
      if (todayTrades >= config.maxDailyTrades) {
        if (idx > order.expiryBar) pendingOrders.splice(o, 1);
        continue;
      }

      const fillRes = await tryFillPendingOrder({
        order,
        bar,
        barIndex: idx,
        config,
        market,
        symbol,
        balanceUsd,
        spreadBps,
        conversionHistories,
        nextTradeSeq,
      });

      if (fillRes.status === "filled") {
        nextTradeSeq++;
        dailyTradeCount.set(dayKey, todayTrades + 1);
        const pos = fillRes.position;
        // Link decision record to executed trade
        const dec = decisions.find((d) => d.id === order.decisionId);
        if (dec) dec.executedTradeId = pos.id;
        pendingOrders.splice(o, 1);

        // Check if SL/TP also triggered on the entry bar itself (strictly conservative!)
        const entryBarExit = checkPositionExitOnBar(
          pos,
          bar,
          idx,
          config,
          market,
          symbol,
          spreadBps,
          isLastBar,
        );
        if (entryBarExit.closed) {
          const closed = finalizeClosedTrade({
            pos,
            exitBar: bar,
            exitBarIndex: idx,
            rawExitPrice: entryBarExit.exitPrice,
            exitReason: entryBarExit.exitReason,
            ambiguousSameBar: entryBarExit.ambiguousSameBar,
            config,
            market,
            symbol,
            spreadBps,
            balanceBeforeUsd: balanceUsd,
            measuredSlippageBucket,
            tradeSeq: trades.length,
          });
          balanceUsd = closed.newBalanceUsd;
          if (balanceUsd > peakBalanceUsd) peakBalanceUsd = balanceUsd;
          const ddPct =
            peakBalanceUsd > 0 ? ((peakBalanceUsd - balanceUsd) / peakBalanceUsd) * 100 : 0;
          equityCurve.push({
            date: closed.trade.exitTimestamp,
            ts: closed.trade.exitTs,
            equity: round(balanceUsd, 2),
            drawdownPct: round(ddPct, 2),
            tradeId: closed.trade.id,
          });
          trades.push(closed.trade);
        } else {
          openPositions.push(pos);
        }
      } else if (fillRes.status === "expired") {
        pendingOrders.splice(o, 1);
      } else if (fillRes.status === "rejected") {
        const dec = decisions.find((d) => d.id === order.decisionId);
        if (dec) {
          dec.outcome = "REJECTED";
          dec.reason = `${dec.reason} | Execution rejected: ${fillRes.reason}`;
        }
        pendingOrders.splice(o, 1);
      }
    }

    // C. Evaluate the ACTUAL production signal engine strictly at bar `idx` close!
    // Pass the FULL causal prefix [0 .. idx] (NEVER idx + 1) so walk-forward OOS validation
    // inside `analyzeSymbol` sees the genuine available history rather than an artificial 520-bar cap.
    const causalSlice = allBars.slice(0, idx + 1);
    const barCloseDate = syntheticBarCloseDate(bar, config.timeframe, market);

    const halfSpreadPrice = bar.close * ((spreadBps / 10_000) * 0.5);
    const syntheticQuote: MarketQuote = {
      symbol,
      market,
      price: bar.close,
      bid: roundPrice(market, symbol, Math.max(1e-8, bar.close - halfSpreadPrice)),
      ask: roundPrice(market, symbol, bar.close + halfSpreadPrice),
      source: `historical_replay:${dataSource}`,
      asOf: barCloseDate.toISOString(),
      lagSec: 0,
      stale: false,
      marketOpen: true,
    };

    const histCal = hooks.historicalCalendarAt?.(barTs, symbol) ?? null;
    const histSent = hooks.historicalSentimentAt?.(barTs, symbol) ?? null;
    if (histCal?.available) calendarAvailableBars++;
    if (histSent && histSent.newsCount > 0) newsAvailableBars++;
    if (histSent) sentimentAvailableBars++;

    const buildHistoricalEventGate = (
      risk: "normal" | "caution" | "high",
      note?: string,
    ): EventRiskGate => ({
      level: risk === "high" ? "block_new_entry" : risk === "caution" ? "caution" : "normal",
      blocksNewEntry: risk === "high",
      blocksProtectiveExits: false,
      nextEventMinutes: risk === "high" ? 15 : risk === "caution" ? 90 : null,
      nextEventTitle: risk === "normal" ? null : (note ?? `Historical ${risk} macro event`),
      nextEventCurrency: null,
      reasons: [note ?? `Historical calendar risk: ${risk}`],
      relevantDrivers: [],
    });

    const effectiveEventGate: EventRiskGate | null = histCal?.available
      ? buildHistoricalEventGate(histCal.eventRisk, histCal.note)
      : histSent?.eventRiskGate ?? null;

    const effectiveSentiment: SentimentResult | null = histSent
      ? {
          ...histSent,
          eventRisk: histCal?.available
            ? histCal.eventRisk === "high"
              ? "high"
              : histCal.eventRisk === "caution"
                ? "medium"
                : "low"
            : histSent.eventRisk,
          eventRiskGate: effectiveEventGate ?? histSent.eventRiskGate,
          calendarAvailable: histCal?.available ?? histSent.calendarAvailable,
          calendarStatus: histCal?.available ? "available" : histSent.calendarStatus,
        }
      : histCal?.available
        ? {
            score: 0,
            label: "neutral",
            confidence: 0,
            newsScore: 0,
            newsCount: 0,
            matchedCount: 0,
            buzzScore: 0,
            buzzCount: 0,
            events: [],
            upcomingHighImpact: [],
            calendarAvailable: true,
            calendarStatus: "available",
            eventRisk:
              histCal.eventRisk === "high"
                ? "high"
                : histCal.eventRisk === "caution"
                  ? "medium"
                  : "low",
            eventRiskGate: buildHistoricalEventGate(histCal.eventRisk, histCal.note),
            newsConflict: {
              hasConflict: false,
              bullishCount: 0,
              bearishCount: 0,
              factCount: 0,
              opinionCount: 0,
              speculationCount: 0,
              summary: "Historical news unavailable",
            },
            relevantDrivers: [],
            nextEvent:
              histCal.eventRisk === "high"
                ? {
                    time: barIso,
                    currency: symbol.slice(0, 3),
                    impact: "High",
                    title: histCal.note ?? "Historical High-Impact Event",
                    minutesTo: 15,
                  }
                : null,
            fearGreed: null,
            news: [],
            sources: ["historical_calendar_archive"],
            fetchedAt: barIso,
          }
        : null;

    const candidate = await analyzeSymbol(symbol, {
      timeframe: config.timeframe,
      now: barCloseDate,
      history: {
        symbol,
        market,
        bars: causalSlice,
        source: dataSource,
        lagSec: 0,
      },
      quote: syntheticQuote,
      verify: {
        status: "verified",
        freshSources: 1,
        spreadPct: round(spreadBps / 100, 4),
        consensus: bar.close,
      },
      sentiment: effectiveSentiment,
      pooled: new Map(), // CRITICAL: NEVER use live pooled stats (prevents future leakage!)
      includeSentiment: effectiveSentiment != null,
    });

    hooks.onEngineEvaluated?.({
      barIndex: idx,
      ts: barTs,
      barsPassedCount: causalSlice.length,
      lastBarPassedTs: barTsOf(causalSlice[causalSlice.length - 1]),
      candidate,
    });

    // D. Evaluate the ACTUAL production 18-gate research decision engine!
    const calendarAvailable = Boolean(histCal?.available);
    const unreproducibleGates: string[] = [];
    if (!calendarAvailable) {
      unreproducibleGates.push("event_risk_calendar", "event_risk_gate");
    }
    if (!histSent) {
      unreproducibleGates.push("historical_news_sentiment");
    }

    const strictLiveEval = evaluateResearchDecision({
      market,
      requestedTimeframe: config.timeframe,
      availableTimeframes: [config.timeframe],
      chosen: candidate,
      quote: { price: bar.close, stale: false, marketOpen: true },
      verifyStatus: "verified",
      spreadPct: spreadBps / 100,
      mtfAlignment: candidate?.mtfAlignment ?? null,
      eventGate: effectiveEventGate,
      calendarAvailable,
      calendarStatus: calendarAvailable ? "available" : "unavailable",
      calendarReason: calendarAvailable
        ? null
        : "Historical economic calendar snapshots unavailable for this timestamp",
      hasCriticalHistory: true,
      missingInformation: unreproducibleGates,
      allowValidatedCounterTrend: config.allowValidatedCounterTrend,
      minAlignmentScore: config.minMtfAlignmentScore,
      minNetRr: config.minNetRr,
    });

    // Secondary evaluation when calendar is historically absent and policy is mark_incomplete_continue
    const replayGateEval =
      !calendarAvailable && config.unavailableDataPolicy === "mark_incomplete_continue"
        ? evaluateResearchDecision({
            market,
            requestedTimeframe: config.timeframe,
            availableTimeframes: [config.timeframe],
            chosen: candidate,
            quote: { price: bar.close, stale: false, marketOpen: true },
            verifyStatus: "verified",
            spreadPct: spreadBps / 100,
            mtfAlignment: candidate?.mtfAlignment ?? null,
            eventGate: buildHistoricalEventGate("normal", "Unavailable historically (incomplete experiment)"),
            calendarAvailable: true,
            calendarStatus: "available",
            hasCriticalHistory: true,
            missingInformation: [],
            allowValidatedCounterTrend: config.allowValidatedCounterTrend,
            minAlignmentScore: config.minMtfAlignmentScore,
            minNetRr: config.minNetRr,
          })
        : strictLiveEval;

    const gateChecks: ReplayGateCheck[] = strictLiveEval.gates.map((gc) => {
      const unrepro =
        !calendarAvailable &&
        (gc.id === "event_risk_calendar" || gc.id === "event_risk_gate");
      return {
        gate: gc.id,
        passed: gc.passed,
        reproducibleHistorically: !unrepro,
        detail: unrepro
          ? `${gc.reason} [Unavailable historically — live calendar not substituted]`
          : gc.reason,
      };
    });

    const rawDirection: "buy" | "sell" | "neutral" =
      candidate?.direction === "buy" || candidate?.direction === "sell"
        ? candidate.direction
        : "neutral";
    const grade: SignalReplayGrade = (
      candidate?.grade && ["A", "B", "C", "D"].includes(candidate.grade) ? candidate.grade : "D"
    ) as SignalReplayGrade;
    const regimeStr =
      candidate?.regimeAnalysis?.regime ?? candidate?.regime ?? "unknown";
    const atrPctile = candidate?.regimeAnalysis?.metrics?.atrPercentile;
    const volCat =
      atrPctile == null
        ? "normal"
        : atrPctile >= 75
          ? "high"
          : atrPctile <= 25
            ? "low"
            : "normal";
    const mtfState = candidate?.mtfAlignment?.alignmentState ?? "unavailable";
    const mtfScore = candidate?.mtfAlignment?.alignmentScore ?? null;
    const netRr = candidate?.netRiskReward ?? candidate?.riskReward ?? null;
    const eventRiskCondition: SignalReplayDecisionRecord["eventRiskCondition"] = !calendarAvailable
      ? "unavailable_historical"
      : histCal?.eventRisk === "high"
        ? "high_risk"
        : histCal?.eventRisk === "caution"
          ? "caution"
          : "available_normal";

    // Classify decision outcome cleanly
    let outcome: SignalReplayDecisionOutcome = "NO_TRADE";
    let reason = strictLiveEval.rejectionReasons[0] ?? candidate?.rationale ?? "No actionable setup";
    let shouldQueueOrder = false;

    const hasValidLevels = Boolean(
      candidate &&
        rawDirection !== "neutral" &&
        candidate.entry > 0 &&
        candidate.stopLoss > 0 &&
        candidate.takeProfit > 0 &&
        (rawDirection === "buy"
          ? candidate.stopLoss < candidate.entry && candidate.takeProfit > candidate.entry
          : candidate.stopLoss > candidate.entry && candidate.takeProfit < candidate.entry),
    );

    const passesUserFilters =
      config.gradesIncluded.includes(grade) &&
      (config.directionFilter === "both" || config.directionFilter === rawDirection) &&
      (config.regimesIncluded.length === 0 || config.regimesIncluded.includes(regimeStr));

    if (!candidate || rawDirection === "neutral" || !candidate.setup) {
      outcome = "NO_TRADE";
      reason = candidate?.rationale || "No directional setup detected at bar close";
    } else if (candidate.setup === "directional_bias") {
      outcome = "WAIT";
      reason = candidate.rationale || "Early directional bias only — waiting for confirmed trigger";
    } else if (strictBlockReason && !calendarAvailable) {
      // Strict Live Parity refuses trade execution whenever required historical inputs are absent
      outcome = "BLOCKED_BY_GATE";
      reason = strictBlockReason;
      shouldQueueOrder = false;
    } else if (config.enforceOriginalGates) {
      if (replayGateEval.verdict === "TRADE") {
        if (!passesUserFilters) {
          outcome = "REJECTED";
          reason = `Filtered out by backtest config (grade=${grade}, dir=${rawDirection}, regime=${regimeStr})`;
        } else if (!hasValidLevels) {
          outcome = "REJECTED";
          reason = "Invalid SL/TP geometry on candidate";
        } else {
          outcome = rawDirection === "buy" ? "BUY" : "SELL";
          reason = !calendarAvailable
            ? `Actionable ${outcome} (${candidate.setupLabel}, Grade ${grade}) — incomplete historical data (calendar/news unavailable)`
            : `Actionable ${outcome} (${candidate.setupLabel}, Grade ${grade}) — passed all production gates`;
          shouldQueueOrder = true;
        }
      } else if (replayGateEval.verdict === "WATCHLIST") {
        outcome = "WAIT";
        reason = replayGateEval.rejectionReasons.join("; ") || "Watchlist only";
      } else {
        outcome = "BLOCKED_BY_GATE";
        reason = replayGateEval.rejectionReasons.join("; ") || "Blocked by production gates";
      }
    } else {
      // Ungated research experiment mode: evaluate & log all 18 gates, execute if user filters + valid levels pass
      if (!passesUserFilters) {
        outcome = "REJECTED";
        reason = `Filtered out by backtest config (grade=${grade}, dir=${rawDirection}, regime=${regimeStr})`;
      } else if (!hasValidLevels) {
        outcome = "REJECTED";
        reason = "Invalid SL/TP geometry on candidate";
      } else {
        outcome = rawDirection === "buy" ? "BUY" : "SELL";
        reason = `Ungated ${outcome} (${candidate.setupLabel}, Grade ${grade}) — production gates logged (${strictLiveEval.verdict})`;
        shouldQueueOrder = true;
      }
    }

    // Optional strictly causal 5-Year Pattern shadow confirmation filter (does not alter signal grades)
    if (
      config.pattern5yFilter !== "off" &&
      shouldQueueOrder &&
      (rawDirection === "buy" || rawDirection === "sell")
    ) {
      const bias5y = getCausalPattern5yBias(dayKey, barTs);
      if (bias5y !== "insufficient") {
        pattern5yAvailableCount++;
        pattern5yEvaluatedSignals++;
        const agrees = bias5y === rawDirection;
        const contradicts =
          (bias5y === "buy" && rawDirection === "sell") ||
          (bias5y === "sell" && rawDirection === "buy");
        if (agrees) pattern5yConfirmedSignals++;
        else if (contradicts) pattern5yContradictedSignals++;
        else pattern5yNeutralSignals++;

        if (config.pattern5yFilter === "confirms_only" && !agrees) {
          shouldQueueOrder = false;
          outcome = "REJECTED";
          pattern5yFilteredOutCount++;
          reason = `${reason} | Shadow 5Y Pattern filter (confirms_only): 5Y causal bias=${bias5y}`;
        } else if (config.pattern5yFilter === "exclude_contradicts" && contradicts) {
          shouldQueueOrder = false;
          outcome = "REJECTED";
          pattern5yFilteredOutCount++;
          reason = `${reason} | Shadow 5Y Pattern filter (exclude_contradicts): 5Y causal bias=${bias5y}`;
        }
      }
    }

    const decisionId = `dec_${idx}`;
    const failedGates = gateChecks.filter((g) => !g.passed).map((g) => g.gate);
    const isCalibratedProb =
      candidate?.probCalibration === "calibrated_symbol" ||
      candidate?.probCalibration === "calibrated_pooled";

    const decisionRecord: SignalReplayDecisionRecord = {
      id: decisionId,
      barIndex: idx,
      timestamp: barIso,
      ts: barTs,
      symbol,
      timeframe: config.timeframe,
      sourceMode: "signal_engine",
      outcome,
      strictLiveVerdict: strictLiveEval.verdict,
      rawDirection,
      grade,
      qualityScore: candidate?.qualityScore ?? 0,
      calibratedProb: isCalibratedProb && candidate?.prob != null ? candidate.prob : null,
      probCalibrated: isCalibratedProb,
      setup: candidate?.setup ?? null,
      setupLabel: candidate?.setupLabel ?? "No setup",
      regime: regimeStr,
      volatilityCategory: volCat,
      mtfState,
      mtfScore,
      edgeR: candidate?.edgeR ?? null,
      netRr,
      entryPlanned: hasValidLevels ? candidate!.entry : null,
      stopLossPlanned: hasValidLevels ? candidate!.stopLoss : null,
      takeProfitPlanned: hasValidLevels ? candidate!.takeProfit : null,
      eventRiskCondition,
      gateChecks,
      failedGates,
      unreproducibleGates,
      reason,
      executedTradeId: null,
    };
    decisions.push(decisionRecord);

    // E. Schedule trade entry strictly AFTER signal bar (`earliestEntryBar >= idx + 1`)
    if (shouldQueueOrder && candidate && !isLastBar) {
      const todayTrades = dailyTradeCount.get(dayKey) ?? 0;
      const slotsFull =
        openPositions.length + pendingOrders.length >= config.maxSimultaneousPositions;
      if (slotsFull) {
        decisionRecord.outcome = "REJECTED";
        decisionRecord.reason = `${decisionRecord.reason} | Max simultaneous positions (${config.maxSimultaneousPositions}) reached`;
      } else if (todayTrades >= config.maxDailyTrades) {
        decisionRecord.outcome = "REJECTED";
        decisionRecord.reason = `${decisionRecord.reason} | Max daily trades (${config.maxDailyTrades}) reached`;
      } else {
        const entryDelay = config.entryPolicy === "next_bar_open_plus_delay" ? 2 : 1;
        const earliestEntryBar = idx + entryDelay;
        const expiryBar =
          config.entryPolicy === "limit_at_signal_entry"
            ? idx + config.signalExpiryBars
            : earliestEntryBar;

        const exitStrategy =
          config.exitManagement === "recommended_by_regime"
            ? candidate.recommendedExitStrategy ?? "fixed_target"
            : config.exitManagement === "signal_fixed_sl_tp"
              ? "fixed_target"
              : config.exitManagement;

        pendingOrders.push({
          decisionId,
          sourceMode: "signal_engine",
          direction: rawDirection as "buy" | "sell",
          grade,
          qualityScore: candidate.qualityScore,
          calibratedProb: decisionRecord.calibratedProb,
          setup: candidate.setup,
          setupLabel: candidate.setupLabel,
          regime: regimeStr,
          mtfState,
          mtfScore,
          eventRiskCondition,
          exitStrategy,
          signalBarIndex: idx,
          signalTs: barTs,
          signalTimestamp: barIso,
          earliestEntryBar,
          expiryBar,
          plannedEntry: candidate.entry,
          stopLoss: candidate.stopLoss,
          takeProfit: candidate.takeProfit,
          maxHoldBars,
          gateChecks,
          unreproducibleGates,
          reason: decisionRecord.reason,
        });
      }
    }

    // Periodic progress callback (yields event loop every 25 bars for responsive server + cancellation)
    const processed = idx - evalStartIdx + 1;
    if (processed % 25 === 0 || idx === evalEndIdx) {
      const pct = Math.min(92, Math.round(5 + (processed / totalEvalBars) * 87));
      hooks.onProgress?.({
        progressPct: pct,
        phase: `Replaying production signal engine (${processed}/${totalEvalBars} bars)`,
        processedBars: processed,
        totalBars: totalEvalBars,
      });
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // 3. Post-replay analytics (forward horizon accuracy, data quality, breakdowns, walk-forward)
  hooks.onProgress?.({
    progressPct: 95,
    phase: "Computing walk-forward validation & subgroup analytics",
    processedBars: totalEvalBars,
    totalBars: totalEvalBars,
  });

  attachForwardHorizonAnalytics(decisions, allBars, maxHoldBars);

  // Mode B — Full AI Agent Historical Replay (honest stored-decision evaluation)
  const storedSignals = hooks.storedAgentSignals ?? [];
  const agentReplay = await replayStoredAgentSignals({
    storedSignals,
    allBars,
    evalStartIdx,
    evalEndIdx,
    config,
    market,
    symbol,
    conversionHistories,
    measuredSlippageBucket,
  });

  const dataQuality = analyzeHistoricalDataQuality({
    symbol,
    market,
    timeframe: config.timeframe,
    dataSource,
    rawBars: allBars,
    warmupCount: evalStartIdx,
    evalBars,
    requestedStartDate: config.startDate,
    requestedEndDate: config.endDate,
    historicalSpreadAvailable: false,
    historicalNewsCoveragePct: totalEvalBars > 0 ? (newsAvailableBars / totalEvalBars) * 100 : 0,
    historicalCalendarCoveragePct:
      totalEvalBars > 0 ? (calendarAvailableBars / totalEvalBars) * 100 : 0,
    historicalSentimentCoveragePct:
      totalEvalBars > 0 ? (sentimentAvailableBars / totalEvalBars) * 100 : 0,
    storedAgentDecisionsCount: agentReplay.matchedCount,
  });

  const signalEngineOverall = computeOverallMetrics(trades, config.initialBalance, equityCurve);
  const isModeB = config.mode === "ai_agent_replay";
  const headlineSource: SignalReplayResult["headlineSource"] = isModeB
    ? "stored_ai_agent"
    : "signal_engine";
  const activeTrades = isModeB ? agentReplay.trades : trades;
  const activeEquityCurve = isModeB ? agentReplay.equityCurve : equityCurve;
  const overall = isModeB
    ? agentReplay.metrics ?? computeOverallMetrics([], config.initialBalance, [])
    : signalEngineOverall;
  const benchmarkOverall = isModeB ? signalEngineOverall : null;
  const benchmarkTradeCount = isModeB ? trades.length : null;

  const signalAccuracy = computeSignalAccuracy(decisions, trades, {
    enforceOriginalGates: config.enforceOriginalGates,
    excludedUnreproducibleGates: dataQuality.unreproducibleGates,
    unavailableDataPolicy: config.unavailableDataPolicy,
  });
  const breakdowns = computeSignalBreakdowns(activeTrades, config.initialBalance);
  const gradeOrderingCheck = computeGradeOrderingDiagnostics(breakdowns.byGrade);
  const walkForward = computeWalkForwardValidation(evalBars, activeTrades, config.initialBalance);
  const monthlyReturns = computeMonthlyReturns(activeTrades, config.initialBalance);
  const rDistribution = computeRDistribution(activeTrades);

  const pattern5yAvailable = config.pattern5yFilter !== "off" && dailyBars5y.length >= 260 && (pattern5yAvailableCount > 0 || pattern5yEvaluatedSignals === 0);
  const pattern5yReport: Pattern5yBacktestReport = {
    filter: config.pattern5yFilter,
    experimentScope: "backtest_only",
    shadowMode: true,
    available: config.pattern5yFilter === "off" ? false : pattern5yAvailable && dailyBars5y.length >= 260,
    dailyBarsLoaded: dailyBars5y.length,
    evaluatedSignals: pattern5yEvaluatedSignals,
    confirmedSignals: pattern5yConfirmedSignals,
    contradictedSignals: pattern5yContradictedSignals,
    neutralSignals: pattern5yNeutralSignals,
    filteredOutCount: pattern5yFilteredOutCount,
    disclosure:
      config.pattern5yFilter === "off"
        ? "5-Year Pattern backtest experiment filter is OFF. Live signal grades and live 5Y shadow rules are unchanged."
        : dailyBars5y.length < 260
          ? `Backtest experiment filter (${config.pattern5yFilter}) requested, but causal daily history (daily bars <= signal timestamp) had only ${dailyBars5y.length} bar(s) (minimum 260 required); filter could not be applied. Live grades unchanged.`
          : `Backtest experiment filter (${config.pattern5yFilter}) actively filtered backtest entries using strictly causal daily bars <= signal timestamp (${dailyBars5y.length} daily bars loaded): excluded ${pattern5yFilteredOutCount} of ${pattern5yEvaluatedSignals} candidate(s) (confirmed=${pattern5yConfirmedSignals}, contradicted=${pattern5yContradictedSignals}, neutral=${pattern5yNeutralSignals}). Backtest experiment only — live signal grades and live 5Y shadow rules remain unchanged.`,
  };

  // Deterministic resultHash identifying the exact configuration + outcome + grade breakdown
  const resultHashPayload = JSON.stringify({
    engineVersion: SIGNAL_REPLAY_ENGINE_VERSION,
    candleWindowHash,
    mode: config.mode,
    headlineSource,
    symbol: config.symbol,
    timeframe: config.timeframe,
    startDate: config.startDate,
    endDate: config.endDate,
    gradesIncluded: [...config.gradesIncluded].sort(),
    directionFilter: config.directionFilter,
    regimesIncluded: [...config.regimesIncluded].sort(),
    initialBalance: config.initialBalance,
    accountCurrency: config.accountCurrency,
    riskPerTradePct: config.riskPerTradePct,
    maxSimultaneousPositions: config.maxSimultaneousPositions,
    maxDailyTrades: config.maxDailyTrades,
    spreadModel: config.spreadModel,
    spreadBps: config.spreadBps,
    slippageBps: config.slippageBps,
    commissionPerLotUsd: config.commissionPerLotUsd,
    feeBps: config.feeBps,
    leverage: config.leverage,
    entryPolicy: config.entryPolicy,
    enforceOriginalGates: config.enforceOriginalGates,
    unavailableDataPolicy: config.unavailableDataPolicy,
    exitManagement: config.exitManagement,
    maxHoldBars: config.maxHoldBars ?? null,
    signalExpiryBars: config.signalExpiryBars,
    minMtfAlignmentScore: config.minMtfAlignmentScore,
    minNetRr: config.minNetRr,
    allowValidatedCounterTrend: config.allowValidatedCounterTrend,
    pattern5yFilter: config.pattern5yFilter,
    overall,
    byGrade: breakdowns.byGrade,
    pattern5yFilteredOutCount,
    excludedByGradeFilter: agentReplay.excludedByGradeFilter,
    actionableSignals: signalAccuracy.actionableSignals,
    executedTrades: activeTrades.length,
  });
  const resultHash = createHash("sha256").update(resultHashPayload).digest("hex").slice(0, 16);

  const determinism: DeterminismMetadata = {
    deterministic: true,
    candleWindowHash,
    resultHash,
    totalCandlesUsed: allBars.length,
    firstBarTs: allBars.length > 0 ? barTsOf(allBars[0]) : null,
    lastBarTs: allBars.length > 0 ? barTsOf(allBars[allBars.length - 1]) : null,
  };

  const aiAgentGaps: string[] = [];
  if (agentReplay.beforeGradeFilterCount === 0) {
    aiAgentGaps.push(
      `No persisted historical AI Agent decisions were found in the database for ${symbol} between ${config.startDate} and ${config.endDate}.`,
    );
  } else if (agentReplay.matchedCount === 0 && agentReplay.excludedByGradeFilter > 0) {
    aiAgentGaps.push(
      `Found ${agentReplay.beforeGradeFilterCount} stored signal(s) in window, but ${agentReplay.excludedByGradeFilter} were excluded by the active grade filter (${config.gradesIncluded.join("+")}).`,
    );
  }
  if (dataQuality.components.historicalCalendar.coveragePct < 50) {
    aiAgentGaps.push("Historical economic calendar snapshots were not stored for this period.");
  }
  if (dataQuality.components.historicalNews.coveragePct < 50) {
    aiAgentGaps.push("Historical news/sentiment context was not stored for this period.");
  }

  const aiAgentReplay: AiAgentReplayReport = {
    requested: isModeB,
    storedAgentDecisionsFound: agentReplay.matchedCount,
    storedDecisionsBeforeGradeFilter: agentReplay.beforeGradeFilterCount,
    excludedByGradeFilter: agentReplay.excludedByGradeFilter,
    excludedByGradeBreakdown: agentReplay.excludedByGradeBreakdown,
    excludedByDirectionFilter: agentReplay.excludedByDirectionFilter,
    replayedTrades: agentReplay.trades.length,
    dataGaps: aiAgentGaps,
    honestSummary:
      agentReplay.matchedCount > 0
        ? `Replayed ${agentReplay.matchedCount} stored historical AI Agent / Signal record(s) matching grade filter [${config.gradesIncluded.join("+")}] (${agentReplay.trades.length} executed trades; ${agentReplay.excludedByGradeFilter} excluded by grade filter). Headline KPIs, charts, grade breakdown, chronological split, and Trades tab reflect ONLY these stored AI Agent executions; Signal Quality & Decisions tabs are labelled Mode A deterministic benchmark.`
        : agentReplay.beforeGradeFilterCount > 0
          ? `Found ${agentReplay.beforeGradeFilterCount} stored signal(s) in window, of which ${agentReplay.excludedByGradeFilter} were excluded by grade filter [${config.gradesIncluded.join("+")}] (0 matching trades executed). Historical Gemini LLM calls are NEVER fabricated.`
          : "No stored historical AI Agent decisions exist for this period (0 replayed trades). Headline KPIs, charts, grade breakdown, chronological split, and Trades tab reflect 0 stored AI Agent trades; historical Gemini LLM calls are NEVER fabricated. Signal Quality & Decisions tabs show Mode A deterministic engine benchmark separately.",
    fallbackSignalEngineReplayIncluded: true,
    storedAgentMetrics: agentReplay.metrics,
    storedAgentTrades: agentReplay.trades,
  };

  if (strictBlockReason && dataQuality.isIncompleteDataExperiment) {
    warnings.push(strictBlockReason);
  }
  if (dataQuality.truncated && dataQuality.truncationReason) {
    warnings.push(dataQuality.truncationReason);
  }
  if (dataQuality.isIncompleteDataExperiment) {
    warnings.push(
      `Incomplete historical data experiment (${dataQuality.completenessScorePct}% completeness): unreproducible gates [${dataQuality.unreproducibleGates.join(", ")}].`,
    );
  }
  if (!gradeOrderingCheck.monotonic && gradeOrderingCheck.warning) {
    warnings.push(`${gradeOrderingCheck.warning} ${gradeOrderingCheck.detail}`);
  }
  if (!overall.sampleAdequate) {
    warnings.push(
      `Only ${overall.totalTrades} executed trade(s) (minimum recommended: ${overall.minimumSampleRequired}). Treat performance metrics as preliminary.`,
    );
  }
  if (overall.ambiguousSameBarTrades > 0) {
    warnings.push(
      `${overall.ambiguousSameBarTrades} trade(s) touched both SL and TP within the same candle and were settled conservatively (stop-first).`,
    );
  }
  warnings.push(...walkForward.warnings);

  hooks.onProgress?.({
    progressPct: 100,
    phase: "Completed",
    processedBars: totalEvalBars,
    totalBars: totalEvalBars,
  });

  const halfSpreadBps = round(config.spreadBps * 0.5, 2);
  const effectiveStopSlipMeanBps = round(
    Math.max(config.slippageBps, measuredSlippageBucket.meanBps),
    2,
  );
  const exitFillAssumptions: SignalReplayResult["executionAssumptions"]["exitFillAssumptions"] = {
    tpFillModel: `Exact TP trigger minus modeled half-spread (${halfSpreadBps} bps), 0 bps slippage`,
    slFillModel: `SL / trailing / BE trigger (or bar open on gap) minus modeled half-spread (${halfSpreadBps} bps) + deterministic ${
      measuredSlippageBucket.source === "measured_paper_fills" ? "measured paper fill" : "empirical prior"
    } SL slippage distribution (median ${measuredSlippageBucket.medianBps} bps, p75 ${measuredSlippageBucket.p75Bps} bps, floor ${config.slippageBps} bps)`,
    modeledSlSlippageBps: effectiveStopSlipMeanBps,
    modeledSpreadBps: config.spreadBps,
    includesVariableLiveSlSlippage: false,
    measuredSlippageDistribution: {
      source: measuredSlippageBucket.source,
      sampleSize: measuredSlippageBucket.sampleSize,
      slSampleSize: measuredSlippageBucket.slSampleSize,
      medianBps: measuredSlippageBucket.medianBps,
      p75Bps: measuredSlippageBucket.p75Bps,
      meanBps: measuredSlippageBucket.meanBps,
      meanR: measuredSlippageBucket.meanR,
      appliedToStopExits: true,
      note:
        measuredSlippageBucket.source === "measured_paper_fills"
          ? `Applied rolling measured paper fill slippage (${measuredSlippageBucket.sampleSize} fills, ${measuredSlippageBucket.slSampleSize} SL fills; median ${measuredSlippageBucket.medianBps} bps, p75 ${measuredSlippageBucket.p75Bps} bps) deterministically to stop exits.`
          : `No paper SL fills recorded yet; applied empirical ${market} SL slippage prior (median ${measuredSlippageBucket.medianBps} bps, p75 ${measuredSlippageBucket.p75Bps} bps) deterministically to stop exits.`,
    },
    disclosure: `Exit fill model: TP fills at exact TP level minus modeled half-spread (${halfSpreadBps} bps, 0 bps slippage). SL, trailing, breakeven, and expiry exits fill at trigger (or bar open on gap) minus modeled half-spread (${halfSpreadBps} bps) plus deterministic ${
      measuredSlippageBucket.source === "measured_paper_fills" ? "measured paper" : "empirical"
    } slippage distribution (mean ${effectiveStopSlipMeanBps} bps, p75 ${measuredSlippageBucket.p75Bps} bps; floor ${config.slippageBps} bps). Extreme unscheduled live liquidity spikes (e.g., live paper SL fills observed 1.9–3.4 pips beyond trigger during thin liquidity) remain outside candle-level simulation.`,
  };

  return {
    engineVersion: SIGNAL_REPLAY_ENGINE_VERSION,
    configFingerprint,
    runAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    mode: config.mode,
    headlineSource,
    config,
    executionAssumptions: {
      entryPolicy: config.entryPolicy,
      spreadModel: config.spreadModel,
      spreadBps: config.spreadBps,
      slippageBps: config.slippageBps,
      commissionPerLotUsd: config.commissionPerLotUsd,
      feeBps: config.feeBps,
      sameBarAmbiguityPolicy: "conservative_stop_first",
      exitManagement: config.exitManagement,
      riskServiceUsed: "server/risk/manager.ts:calculatePositionSize",
      signalEngineUsed:
        "server/signals/engine.ts:analyzeSymbol + server/agent/research.ts:evaluateResearchDecision",
      paperOnly: true,
      exitFillAssumptions,
    },
    dataQuality,
    overall,
    benchmarkOverall,
    benchmarkTradeCount,
    signalAccuracy,
    gradeOrderingCheck,
    pattern5yReport,
    determinism,
    breakdowns,
    walkForward,
    charts: {
      equityCurve: activeEquityCurve,
      monthlyReturns,
      rDistribution,
    },
    aiAgentReplay,
    trades: activeTrades,
    decisions,
    warnings,
  };
}
