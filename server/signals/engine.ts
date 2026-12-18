import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote, isHistoryStale } from "../market/gateway.ts";
import { fxSessions, intervalMs, marketClock, roundPrice } from "../market/time.ts";
import { verifyPrice } from "../market/verify.ts";
import type { AppRepo } from "../repo.ts";
import type { CandleBar, Grade, MarketKind, MarketQuote, MarketRegime } from "../types.ts";
import {
  applyNetEdgeCostModel,
  computeMeasuredSlippageProfile,
  formatCostPct,
  MAX_COST_R,
  MIN_NET_EDGE_FOR_AB,
  roundTripCost,
  type MeasuredSlippageProfile,
} from "./costs.ts";
import {
  buildCalibrationReport,
  buildGradeCalibrationPolicy,
  GRADE_PROOF_SAMPLE_MIN,
  type GradeCalibrationPolicy,
} from "./calibration.ts";
import { evaluateResearchHealth } from "./monitor.ts";
import {
  defaultExitStrategyForRegime,
  type ExitStrategyKind,
} from "./exits.ts";
import { findLevels, levelsAround, round } from "./indicators.ts";
import { evaluateMtfAlignment, type MtfAlignmentReport } from "./mtf.ts";
import {
  buildTradePlan,
  describeTradePlan,
  planTimes,
  positionSizing,
  type TradePlan,
  tradePlanStatus,
} from "./plan.ts";
import {
  evaluatePatternAgreement,
  type Pattern5yConfirmation,
  type Pattern5yVerdict,
  warmPatternVerdicts,
} from "./pattern-analog.ts";
import { getPooledStats } from "./pooled.ts";
import {
  classifyMarketRegime,
  type DetailedMarketRegime,
  evaluateSetupSuitabilityInRegime,
  type RegimeClassification,
  type RegimeSuitabilityAssessment,
} from "./regime.ts";
import {
  type EventRiskGate,
  getSentiment,
  type NewsConflictSummary,
  type SentimentResult,
} from "./sentiment.ts";
import {
  computeContext,
  detectMarketRegime,
  detectSetupsAt,
  HORIZON,
  HTF_MINUTES,
  regimeOf,
  SETUP_DESCRIPTIONS,
  SETUP_LABELS,
  type SetupHit,
  type SignalContext,
  TF_PARAMS,
} from "./setups.ts";
import { pooledKey, type SetupStats, validateSetup } from "./validate.ts";

export const QUOTE_STALE_SEC: Record<string, number> = {
  forex: 600,
  us: 240,
  a_share: 240,
  hk: 240,
  global: 360,
  crypto: 180,
};

export function formatDubaiAsOf(isoOrTs?: string | number | null): string {
  if (isoOrTs == null) return "unavailable";
  const d = typeof isoOrTs === "number" ? new Date(isoOrTs) : new Date(isoOrTs);
  if (Number.isNaN(d.getTime())) return String(isoOrTs);
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dubai",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return `${formatted} GMT+4`;
}

const HTF_LABEL: Record<number, string> = {
  30: "30m",
  60: "1h",
  120: "2h",
  240: "4h",
  1440: "1d",
};

function htfLabel(timeframe: string): string {
  return timeframe === "1d" ? "1w" : (HTF_LABEL[HTF_MINUTES[timeframe] ?? 0] ?? "-");
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const pct2 = (v: number | null | undefined) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const signed = (v: number | null | undefined, d = 2, suffix = "") =>
  v == null || !Number.isFinite(v) ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;

const validationCache = new Map<string, { stats: Map<string, SetupStats>; at: number }>();
const VALIDATION_TTL = 6 * 60 * 60_000;
const MIN_READABLE_TRADES = 10;

export interface SignalFactor {
  name: string;
  detail: string;
  score: number;
  weight: number;
  passed?: boolean;
  status?: "kept" | "zero_weighted";
  removedReason?: string;
}

export interface SignalCandidate {
  symbol: string;
  market: MarketKind;
  name?: string;
  timeframe: string;
  direction: "buy" | "sell" | "neutral";
  strength: number;
  qualityScore: number;
  regime: MarketRegime;
  grade: Grade;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  riskReward: number;
  stopAtr: number;
  timeHorizon: string;
  setup: string | null;
  setupLabel: string;
  trigger: string | null;
  triggerBar: string | null;
  signalTs: number | null;
  tradePlan: TradePlan | null;
  indicators: {
    atr14: number | null;
    atrPct: number | null;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    rsi14: number | null;
    adx14: number | null;
    macdHist: number | null;
    roc10: number | null;
  } | null;
  confluence: number;
  factors: SignalFactor[];
  validation: Array<SetupStats | null>;
  prob: number | null;
  probCalibration: "calibrated_pooled" | "calibrated_symbol" | "uncalibrated_low_sample";
  edgeR: number | null;
  grossEdgeR?: number | null;
  spreadCostR?: number | null;
  measuredSlippageR?: number | null;
  totalCostR?: number | null;
  netEdgeR?: number | null;
  slippageSource?: "measured_paper_fills" | "market_prior_fallback" | null;
  slippageSampleSize?: number | null;
  slippageBps?: number | null;
  spreadAtSignalPct?: number | null;
  gradeCalibrationLabel?: string | null;
  gradeCappedFrom?: Grade | null;
  gradeResolvedCount?: number | null;
  gradeProofTarget?: number | null;
  gradeProven?: boolean | null;
  gradeProofLabel?: string | null;
  suppressedFromABReason?: string | null;
  gateStates?: Record<string, boolean> | null;
  signalSourceVersion?: string | null;
  costPct: number;
  costR: number | null;
  quoteAsOf: string | null;
  barsAsOf: string | null;
  divergencePct: number | null;
  sentimentScore: number;
  sentimentLabel: string;
  sentimentSummary: string;
  sentimentConfidence: number;
  newsCount: number;
  matchedNewsCount: number;
  buzzCount: number;
  upcomingEvents: number;
  eventRisk: string | null;
  eventRiskGate?: EventRiskGate | null;
  newsConflict?: NewsConflictSummary | null;
  regimeAnalysis?: RegimeClassification | null;
  regimeSuitability?: RegimeSuitabilityAssessment | null;
  mtfAlignment?: MtfAlignmentReport | null;
  entryQuality?: "optimal" | "acceptable" | "extended" | null;
  netRiskReward?: number | null;
  recommendedExitStrategy?: ExitStrategyKind | null;
  gateReasons?: string[];
  rejectionReasons?: string[];
  dataQuality: {
    status: string;
    freshSources: number;
    spreadPct: number | null;
    quoteLagSec: number | null;
    quoteSource: string | null;
    barsLagSec: number | null;
    historySource: string;
    bars: number;
    marketOpen: boolean;
    phase: string;
    sessionLabel: string;
    stale?: boolean;
    staleReason?: string | null;
    blockedBy: string | null;
    note: string | null;
  };
  marketOpen: boolean;
  sessionLabel: string;
  levels: ReturnType<typeof levelsAround>;
  rationale: string;
  price: number;
  changePct: number;
  currency?: string;
  dataSource: string;
  analyzedAt: string;
  newsUsed: Array<{
    title: string;
    source: string;
    url: string;
    published: string;
    sentiment: number;
    matched: boolean;
  }>;
  pattern5y?: Pattern5yConfirmation | null;
}

export function validateAll(
  ctx: SignalContext,
  timeframe: string,
  symbol: string,
  costPct: number,
  pooled: Map<string, any>,
): Map<string, SetupStats> {
  const params = ctx.params;
  const poolStamp =
    [...pooled.values()]
      .map((p: any) => p.computedAt)
      .sort()
      .pop() ?? "";
  const firstTs = ctx.bars[0]?.ts ?? 0;
  const lastTs = ctx.bars[ctx.i]?.ts ?? ctx.i;
  const lastClose = ctx.bars[ctx.i]?.close ?? 0;
  const key = `${symbol}|${timeframe}|${firstTs}|${ctx.bars.length}|${lastTs}|${lastClose}|${poolStamp}|${costPct}`;
  const hit = validationCache.get(key);
  if (hit && Date.now() - hit.at < VALIDATION_TTL) return hit.stats;
  const replay = { rr: params.rr, atrMult: 1.1, maxHold: params.maxHold, costPct };
  const stats = new Map<string, SetupStats>();
  for (const id of ["trend_pullback", "breakout", "mean_reversion", "momentum_shift"]) {
    for (const dir of [1, -1] as const) {
      stats.set(
        `${id}|${dir}`,
        validateSetup(
          ctx,
          id,
          dir,
          replay,
          pooled.get(pooledKey(ctx.market ?? "", id, dir, timeframe, params.rr)) ?? null,
          symbol,
        ).stats,
      );
    }
  }
  if (validationCache.size > 500) validationCache.clear();
  validationCache.set(key, { stats, at: Date.now() });
  return stats;
}

export function confluenceFactors(
  ctx: SignalContext,
  k: number,
  hit: SetupHit,
  timeframe: string,
  market: string,
  sentiment: SentimentResult | null,
  dist: number,
  price: number,
): SignalFactor[] {
  const dir = hit.dir;
  const f: SignalFactor[] = [];
  const b = ctx.bars[k];
  const htf = ctx.htfTrend[k];

  // --- KEPT CORE STRUCTURAL FACTORS ---
  f.push({
    name: `Higher-timeframe trend (${htfLabel(timeframe)})`,
    detail:
      htf === 0
        ? "not enough higher-timeframe history"
        : `EMA20 ${htf === 1 ? "above" : "below"} EMA50 — ${htf === dir ? "aligned" : "against"} the trade`,
    score: htf === 0 ? 0 : htf === dir ? 1 : -0.5,
    weight: 25,
    passed: htf === dir,
    status: "kept",
  });

  {
    const e20 = ctx.ema20[k];
    const e50 = ctx.ema50[k];
    const e200 = ctx.ema200[k];
    let score = 0;
    let detail = "EMAs still forming";
    if (e20 != null && e50 != null) {
      const stack =
        e200 != null
          ? e20 > e50 && e50 > e200
            ? 1
            : e20 < e50 && e50 < e200
              ? -1
              : 0
          : 0;
      const partial = e20 > e50 ? 0.4 : -0.4;
      const s = stack !== 0 ? stack : partial;
      score = s * dir > 0 ? (Math.abs(s) < 1 ? 0.6 : 1) : -0.5;
      detail =
        stack === 1
          ? "bullish stack 20 > 50 > 200"
          : stack === -1
            ? "bearish stack 20 < 50 < 200"
            : e20 > e50
              ? "20 above 50, 200 mixed"
              : "20 below 50, 200 mixed";
    }
    f.push({
      name: "EMA trend stack (20/50/200)",
      detail,
      score,
      weight: 20,
      passed: score > 0,
      status: "kept",
    });
  }

  {
    const reg = regimeOf(ctx, k);
    const withTrend = reg === (dir === 1 ? "trend_up" : "trend_down");
    const score =
      hit.id === "mean_reversion"
        ? reg === "range"
          ? 1
          : reg === "transitional"
            ? 0.5
            : 0
        : withTrend
          ? 1
          : reg === "transitional"
            ? 0.5
            : 0;
    f.push({
      name: "Market regime (ADX / DI)",
      detail: `${reg.replace("_", " ")} — ${
        score >= 1 ? "ideal" : score > 0 ? "acceptable" : "poor"
      } for a ${(SETUP_LABELS[hit.id] ?? hit.id).split(" (")[0].toLowerCase()}`,
      score,
      weight: 20,
      passed: score >= 0.5,
      status: "kept",
    });
  }

  if (ctx.hasVolume) {
    const vm = ctx.volMa[k - 1];
    const ratio = vm ? (b.volume ?? 0) / vm : 0;
    const score = ratio >= 1.5 ? 1 : ratio >= 1.1 ? 0.6 : ratio >= 0.8 ? 0 : -0.5;
    f.push({
      name: "Volume vs 20-bar average",
      detail: `${ratio.toFixed(2)}x average on the trigger bar`,
      score,
      weight: 10,
      passed: score > 0,
      status: "kept",
    });
  }

  {
    const opp = ctx.pivots
      .filter(
        (p) =>
          p.index < k - 1 &&
          (dir === 1 ? p.kind === "high" && p.price > price : p.kind === "low" && p.price < price),
      )
      .map((p) => Math.abs(p.price - price))
      .sort((x, y) => x - y)[0];
    const room = opp != null && dist > 0 ? opp / dist : 2;
    const score = room >= 2 ? 1 : room >= 1.2 ? 0.6 : room >= 0.8 ? 0 : -0.5;
    f.push({
      name: "Room to next swing level",
      detail:
        opp == null
          ? "no opposing swing level within reach"
          : `${room.toFixed(1)}R to the nearest ${dir === 1 ? "resistance" : "support"}`,
      score,
      weight: 15,
      passed: score > 0,
      status: "kept",
    });
  }

  {
    const ap = ctx.atrPct[k];
    const med = ctx.atrPctMedian;
    let score = 0.3;
    let detail = "ATR normal";
    if (ap != null && med) {
      const r = ap / med;
      score = r >= 0.6 && r <= 2 ? 1 : r < 0.6 ? 0 : r > 2.5 ? -1 : 0.5;
      detail = `ATR ${r.toFixed(2)}x its 100-bar median`;
    }
    f.push({
      name: "Volatility regime",
      detail,
      score,
      weight: 10,
      passed: score >= 0.5,
      status: "kept",
    });
  }

  // --- ZERO-WEIGHTED NOISY / REDUNDANT INPUTS (retained at weight=0 for ledger predictive audit) ---
  {
    let score = 1;
    let detail = "regular session";
    if (market === "forex") {
      const mins =
        timeframe === "5m"
          ? 5
          : timeframe === "15m"
            ? 15
            : timeframe === "30m"
              ? 30
              : timeframe === "1h"
                ? 60
                : timeframe === "4h"
                  ? 240
                  : 1440;
      const t = b.ts != null ? b.ts + 60_000 * mins : b.ts;
      const sessions = t != null ? fxSessions(new Date(t)).filter((s) => s.open) : [];
      const london = sessions.some((s) => s.name === "London");
      const ny = sessions.some((s) => s.name === "New York");
      score = london && ny ? 1 : london || ny ? 0.7 : 0.2;
      detail = sessions.length
        ? `${sessions.map((s) => s.name).join(" + ")} session`
        : "Asian session only";
    }
    f.push({
      name: "Liquidity session",
      detail: `${detail} (zero-weighted — spread measured directly)`,
      score,
      weight: 0,
      passed: score >= 0.7,
      status: "zero_weighted",
      removedReason: "Noisy clock heuristic; execution spread & slippage are measured directly",
    });
  }

  {
    const range = b.high - b.low;
    const pos = range > 0 ? (b.close - b.low) / range : 0.5;
    const inDir = dir === 1 ? pos : 1 - pos;
    f.push({
      name: "Trigger bar close",
      detail: `closed in the ${inDir >= 0.65 ? "top" : inDir >= 0.5 ? "upper" : "lower"} third of its range (zero-weighted)`,
      score: inDir >= 0.65 ? 1 : inDir >= 0.5 ? 0.5 : 0,
      weight: 0,
      passed: inDir >= 0.65,
      status: "zero_weighted",
      removedReason: "Single-bar close location noise without proven OOS predictive value",
    });
  }

  {
    const rocOk = ctx.roc10[k] != null && (ctx.roc10[k] as number) * dir > 0;
    const macdOk = ctx.macd.hist[k] != null && (ctx.macd.hist[k] as number) * dir > 0;
    const score = rocOk && macdOk ? 1 : rocOk || macdOk ? 0.3 : -0.5;
    f.push({
      name: "Momentum agreement",
      detail: `${rocOk ? "ROC rising" : "ROC falling"}, MACD histogram ${
        macdOk ? "with" : "against"
      } the trade (zero-weighted)`,
      score,
      weight: 0,
      passed: rocOk && macdOk,
      status: "zero_weighted",
      removedReason: "Redundant with primary EMA/MACD setup trigger",
    });
  }

  if (sentiment && sentiment.confidence >= 0.2) {
    const s = sentiment.score * dir;
    f.push({
      name: "News sentiment (entity-matched)",
      detail: `${sentiment.label} on ${sentiment.matchedCount} matched headline${
        sentiment.matchedCount === 1 ? "" : "s"
      } (zero-weighted — high-impact events gated separately)`,
      score: s >= 0.25 ? 1 : s <= -0.25 ? -1 : 0,
      weight: 0,
      passed: s >= 0.25,
      status: "zero_weighted",
      removedReason: "Uncalibrated headline polarity; macro blackouts remain enforced via calendar gate",
    });
  }

  return f;
}

function weightedConfluence(factors: SignalFactor[]): number {
  const tw = factors.reduce((a, f) => a + f.weight, 0);
  return tw
    ? Math.max(0, Math.min(1, factors.reduce((a, f) => a + f.score * f.weight, 0) / tw))
    : 0;
}

function computeSetupQualityScore(input: {
  confluence: number;
  htfAligned: number;
  sampleTrades: number;
  oosTrades: number;
  oosWinRate: number;
  edgeR: number;
  costR: number;
  hasHighImpactBlock: boolean;
  verifiedStatus: string;
  watchOnly: boolean;
}): number {
  const confScore = input.confluence * 30;
  const htfScore = input.htfAligned === 1 ? 15 : input.htfAligned === 0 ? 8 : 2;
  const sampleBase = Math.min(1, input.sampleTrades / 25) * 0.5 + Math.min(1, input.oosTrades / 12) * 0.5;
  const sampleScore = sampleBase * (input.oosWinRate >= 0.45 ? 15 : 9);
  const edgeScore =
    input.edgeR >= 0
      ? 10 + Math.min(15, (input.edgeR / 0.25) * 15)
      : Math.max(0, 10 + (input.edgeR / 0.2) * 10);
  const costScore = Math.max(0, 1 - input.costR / MAX_COST_R) * 10;
  const envScore =
    (input.hasHighImpactBlock ? 0 : 3) +
    (input.verifiedStatus === "verified" ? 2 : input.verifiedStatus === "single_source" ? 1 : 0);
  let total = Math.round(confScore + htfScore + sampleScore + edgeScore + costScore + envScore);
  if (input.hasHighImpactBlock || input.costR > MAX_COST_R * 1.45) {
    total = Math.min(total, 35);
  }
  if (input.edgeR < 0) {
    total = Math.min(total, 55);
  }
  if (input.watchOnly) {
    total = Math.min(total, 58);
  }
  return Math.max(0, Math.min(100, total));
}

export interface RealisticLevelsResult {
  stopLoss: number;
  takeProfit: number;
  slDist: number;
  tpDist: number;
  riskReward: number;
  netRiskReward: number;
  meetsMinNetRr: boolean;
  stopAtr: number;
  tpAtr: number;
  costR: number;
  nearestSupport: number | null;
  nearestResistance: number | null;
  recentReach: number | null;
  entryQuality: "optimal" | "acceptable" | "extended";
  gapRisk: "low" | "moderate" | "elevated";
  sessionLiquidity: "high" | "moderate" | "thin";
  recommendedExitStrategy: ExitStrategyKind;
  exitRationale: string;
  levelNote: string;
}

/**
 * Compute realistic, reachable Stop-Loss and Take-Profit levels anchored to
 * local swing structure, key Support/Resistance zones, ATR bounds, volatility regime,
 * spread/cost impact, and historical rolling excursion distribution.
 */
export function computeRealisticLevels(args: {
  bars: CandleBar[];
  price: number;
  atr: number;
  dir: 1 | -1;
  pullbackBars?: number;
  horizonBars?: number;
  baseRr?: number;
  costPct?: number;
  market: MarketKind;
  symbol: string;
  regime?: DetailedMarketRegime;
  sessionLabel?: string;
  minNetRr?: number;
}): RealisticLevelsResult {
  const { bars, price, dir, market, symbol } = args;
  const atrVal = Math.max(args.atr, price * 0.0005, 1e-9);
  const pullbackBars = Math.max(3, args.pullbackBars ?? 6);
  const horizonBars = Math.max(8, Math.min(24, args.horizonBars ?? 20));
  const baseRr = Math.max(1.2, Math.min(2.0, args.baseRr ?? 1.55));
  const costPct = Math.max(0, args.costPct ?? 0);
  const minNetRr = args.minNetRr ?? 1.05;

  // Key support & resistance levels around current price
  const recentForSr = bars.slice(-160);
  const srTolerance = market === "forex" ? 0.25 : market === "crypto" ? 0.9 : 0.6;
  const allLevels = recentForSr.length >= 20 ? findLevels(recentForSr, 3, 3, srTolerance) : [];
  const around = levelsAround(allLevels, price);
  const supports = around
    .filter((l) => l.price < price)
    .sort((a, b) => b.price - a.price); // nearest support first
  const resistances = around
    .filter((l) => l.price > price)
    .sort((a, b) => a.price - b.price); // nearest resistance first
  const nearestSupport = supports[0]?.price ?? null;
  const nearestResistance = resistances[0]?.price ?? null;

  // Measure realistic historical favorable reach (70th percentile of rolling horizon moves)
  const sampleBars = bars.slice(-240);
  const favMoves: number[] = [];
  if (sampleBars.length > horizonBars + 10) {
    for (let idx = 0; idx < sampleBars.length - horizonBars; idx++) {
      const ref = sampleBars[idx].close;
      if (!(ref > 0)) continue;
      let maxFav = 0;
      for (let j = idx + 1; j <= idx + horizonBars; j++) {
        const move = dir === 1 ? sampleBars[j].high - ref : ref - sampleBars[j].low;
        if (move > maxFav) maxFav = move;
      }
      if (maxFav > 0) favMoves.push(maxFav);
    }
  }
  favMoves.sort((a, b) => a - b);
  const recentReach =
    favMoves.length >= 12 ? favMoves[Math.floor(favMoves.length * 0.7)] : null;

  // Volatility-adjusted stop bounds based on regime
  const slFloorMult =
    args.regime === "volatility_expansion"
      ? 0.9
      : args.regime === "volatility_contraction"
        ? 0.7
        : 0.75;
  const slCeilMult =
    args.regime === "volatility_expansion"
      ? 1.65
      : args.regime === "volatility_contraction"
        ? 1.35
        : 1.45;

  // 1) Realistic Stop Loss: tight swing invalidation + 0.15 ATR buffer, bounded by volatility regime
  const winBars = bars.slice(-pullbackBars);
  const swingStructural =
    winBars.length > 0
      ? dir === 1
        ? price - Math.min(...winBars.map((b) => b.low)) + 0.15 * atrVal
        : Math.max(...winBars.map((b) => b.high)) - price + 0.15 * atrVal
      : 1.05 * atrVal;

  let slDist = Math.max(slFloorMult * atrVal, Math.min(slCeilMult * atrVal, swingStructural));

  // If a nearby structural S/R invalidation sits cleanly inside bounds, tuck SL just behind it
  const invLevel = dir === 1 ? nearestSupport : nearestResistance;
  let slAnchoredToSr = false;
  if (invLevel != null) {
    const srStopDist = Math.abs(price - invLevel) + 0.15 * atrVal;
    if (srStopDist >= slFloorMult * atrVal && srStopDist <= slCeilMult * atrVal) {
      slDist = srStopDist;
      slAnchoredToSr = true;
    }
  }

  // Ensure trading cost doesn't consume an excessive share of stop risk (cap expansion at 1.65 ATR)
  let costR = slDist > 0 ? (costPct * price) / slDist : 0;
  if (costR > MAX_COST_R) {
    slDist = Math.min(1.65 * atrVal, Math.max(slDist, (costPct * price) / MAX_COST_R));
    costR = slDist > 0 ? (costPct * price) / slDist : 0;
  }

  // 2) Realistic, Reachable Take Profit:
  //    Start with slDist * baseRr, cap at 2.4 ATR and 95% of historical 20-bar 70th-percentile reach,
  //    and front-run the nearest opposing S/R barrier when it sits within reach.
  const maxAtrTp = 2.4 * atrVal;
  let tpDist = Math.min(slDist * baseRr, maxAtrTp);
  if (recentReach != null && recentReach > 0) {
    const reachCap = Math.max(slDist * 1.15, recentReach * 0.95);
    tpDist = Math.min(tpDist, reachCap);
  }
  tpDist = Math.max(slDist * 1.15, Math.min(tpDist, maxAtrTp));

  const targetBarrier = dir === 1 ? nearestResistance : nearestSupport;
  let tpSnappedToSr = false;
  if (targetBarrier != null) {
    const frontRunDist = Math.abs(targetBarrier - price) - 0.1 * atrVal;
    if (frontRunDist >= slDist * 1.15 && frontRunDist < tpDist) {
      tpDist = frontRunDist;
      tpSnappedToSr = true;
    }
  }

  const rawSl = dir === 1 ? price - slDist : price + slDist;
  const rawTp = dir === 1 ? price + tpDist : price - tpDist;
  const stopLoss = roundPrice(market, symbol, Math.max(1e-8, rawSl));
  const takeProfit = roundPrice(market, symbol, Math.max(1e-8, rawTp));
  const actualSlDist = Math.max(1e-9, Math.abs(price - stopLoss));
  const actualTpDist = Math.max(1e-9, Math.abs(takeProfit - price));
  const riskReward = Math.round((actualTpDist / actualSlDist) * 100) / 100;
  const netRiskReward = Math.max(0, Math.round((riskReward - costR) * 100) / 100);
  const meetsMinNetRr = netRiskReward >= minNetRr;
  const stopAtr = Math.round((actualSlDist / atrVal) * 100) / 100;
  const tpAtr = Math.round((actualTpDist / atrVal) * 100) / 100;

  // Entry location quality: optimal when anchored near S/R with room before opposing barrier, extended if chasing into barrier
  const barrierDistAtr = targetBarrier != null ? Math.abs(targetBarrier - price) / atrVal : null;
  const entryQuality: "optimal" | "acceptable" | "extended" =
    barrierDistAtr != null && barrierDistAtr < 0.7
      ? "extended"
      : slAnchoredToSr && stopAtr <= 1.25 && meetsMinNetRr
        ? "optimal"
        : stopAtr > 1.4
          ? "extended"
          : "acceptable";

  // Gap risk assessment from recent open-to-prev-close jumps
  let maxGapAtr = 0;
  const gapSlice = bars.slice(-30);
  for (let k = 1; k < gapSlice.length; k++) {
    const gap = Math.abs(gapSlice[k].open - gapSlice[k - 1].close) / atrVal;
    if (gap > maxGapAtr) maxGapAtr = gap;
  }
  const gapRisk: "low" | "moderate" | "elevated" =
    market === "us" || market === "hk" || market === "a_share"
      ? maxGapAtr >= 1.2
        ? "elevated"
        : maxGapAtr >= 0.5
          ? "moderate"
          : "low"
      : maxGapAtr >= 1.5
        ? "elevated"
        : maxGapAtr >= 0.7
          ? "moderate"
          : "low";

  const sessText = (args.sessionLabel ?? "").toLowerCase();
  const sessionLiquidity: "high" | "moderate" | "thin" =
    /london|new york|regular|open|us trading/i.test(sessText)
      ? "high"
      : /quiet|after|pre-market|closed|off/i.test(sessText)
        ? "thin"
        : "moderate";

  const exitRec = defaultExitStrategyForRegime(args.regime ?? "transition");

  const slReason = slAnchoredToSr
    ? `SL behind ${dir === 1 ? "support" : "resistance"} (${stopAtr.toFixed(2)} ATR)`
    : `SL at swing invalidation (${stopAtr.toFixed(2)} ATR)`;
  const tpReason = tpSnappedToSr
    ? `TP front-running ${dir === 1 ? "resistance" : "support"} (${riskReward.toFixed(2)}R / ${netRiskReward.toFixed(2)}R net)`
    : `TP capped within ${horizonBars}-bar reach (${riskReward.toFixed(2)}R / ${netRiskReward.toFixed(2)}R net)`;

  return {
    stopLoss,
    takeProfit,
    slDist: actualSlDist,
    tpDist: actualTpDist,
    riskReward,
    netRiskReward,
    meetsMinNetRr,
    stopAtr,
    tpAtr,
    costR,
    nearestSupport,
    nearestResistance,
    recentReach,
    entryQuality,
    gapRisk,
    sessionLiquidity,
    recommendedExitStrategy: exitRec.strategy,
    exitRationale: exitRec.rationale,
    levelNote: `${slReason} · ${tpReason}`,
  };
}

export async function analyzeSymbol(
  rawSymbol: string,
  options?: {
    timeframe?: string;
    now?: Date;
    history?: { symbol: string; market: MarketKind; bars: CandleBar[]; currency?: string; source: string; lagSec?: number };
    quote?: MarketQuote | null;
    verify?: {
      status: string;
      freshSources: number;
      spreadPct: number | null;
      consensus?: number | null;
      disagreementDetail?: string | null;
    } | null;
    sentiment?: SentimentResult | null;
    pooled?: Map<string, any> | null;
    includeSentiment?: boolean;
  },
): Promise<SignalCandidate | null> {
  const timeframe = options?.timeframe ?? "1h";
  const params = TF_PARAMS[timeframe];
  if (!params) throw new Error(`unsupported timeframe ${timeframe}`);

  const detected = detectMarket(rawSymbol);
  const market = detected.market;
  const now = options?.now ?? new Date();
  const clock = marketClock(market, now);
  const analyzedAt = now.toISOString();

  let primary: { symbol: string; market: MarketKind; bars: CandleBar[]; currency?: string; source: string; lagSec?: number };
  try {
    primary =
      options?.history ??
      (await getHistory(rawSymbol, {
        interval: timeframe,
        bars: params.validationBars,
        days: Math.ceil(params.validationBars * 1.2),
      }));
  } catch {
    return null;
  }

  const [quote, verify, sentiment, pooled] = await Promise.all([
    options?.quote !== undefined
      ? Promise.resolve(options.quote)
      : getQuote(rawSymbol, { fresh: true }).catch(() => null),
    options?.verify !== undefined
      ? Promise.resolve(options.verify)
      : verifyPrice(rawSymbol).catch(() => null),
    options?.includeSentiment === false
      ? Promise.resolve(null)
      : options?.sentiment !== undefined
        ? Promise.resolve(options.sentiment)
        : getSentiment(detected.canonical).catch(() => null),
    options?.pooled !== undefined
      ? Promise.resolve(options.pooled)
      : getPooledStats(market, timeframe).catch(() => new Map()),
  ]);

  const pooledMap = pooled ?? new Map();
  const confirmed = primary.bars.filter((b) => !b.partial);
  const lastBar = confirmed[confirmed.length - 1];
  const lastClose = lastBar?.close ?? 0;

  const quoteIsFallback = Boolean(
    !quote || quote.stale || /bar close/i.test(quote.source ?? ""),
  );
  const price = quote?.price && quote.price > 0 ? quote.price : lastClose;
  const effectiveQuoteSource = quote?.source ?? `${primary.source} (bar close)`;

  const quoteAsOf = quote?.asOf
    ? new Date(quote.asOf).toISOString()
    : quote?.lagSec != null
      ? new Date(now.getTime() - Math.max(0, quote.lagSec) * 1000).toISOString()
      : lastBar?.ts != null
        ? new Date(lastBar.ts).toISOString()
        : analyzedAt;
  const barsAsOf = lastBar?.ts != null ? new Date(lastBar.ts).toISOString() : lastBar?.date ?? null;

  const consensusDiffPct =
    verify?.consensus != null && verify.consensus > 0 && price > 0
      ? (Math.abs(price - verify.consensus) / verify.consensus) * 100
      : null;
  const barDiffPct = lastClose > 0 && price > 0 ? (Math.abs(price - lastClose) / lastClose) * 100 : null;
  const divergencePct =
    verify?.spreadPct != null || consensusDiffPct != null || barDiffPct != null
      ? Math.round(
          Math.max(verify?.spreadPct ?? 0, consensusDiffPct ?? 0, barDiffPct ?? 0) * 100,
        ) / 100
      : null;

  const atrEst = (() => {
    if (confirmed.length < 15) return price * 0.006;
    const recent = confirmed.slice(-15);
    let trSum = 0;
    for (let k = 1; k < recent.length; k++) {
      const prevC = recent[k - 1].close;
      trSum += Math.max(
        recent[k].high - recent[k].low,
        Math.abs(recent[k].high - prevC),
        Math.abs(recent[k].low - prevC),
      );
    }
    return Math.max(1e-9, trSum / (recent.length - 1));
  })();

  const staleReasons: string[] = [];
  if (quoteIsFallback) {
    staleReasons.push(
      quote?.staleReason ??
        (!quote
          ? "Live quote unavailable — fell back to bar close"
          : `Stale quote from ${effectiveQuoteSource}`),
    );
  }
  if (barDiffPct != null && barDiffPct > 2.5 && Math.abs(price - lastClose) > 1.5 * atrEst) {
    staleReasons.push(
      `Live quote (${roundPrice(market, detected.canonical, price)}) differs ${barDiffPct.toFixed(2)}% from ${timeframe} bar close (${roundPrice(market, detected.canonical, lastClose)})`,
    );
  }
  const isStale = staleReasons.length > 0;
  const staleReason = isStale ? staleReasons.join("; ") : null;

  const dataQuality: SignalCandidate["dataQuality"] = {
    status: verify?.status === "divergent" ? "divergent" : isStale ? "stale" : verify?.status ?? "unknown",
    freshSources: isStale ? 0 : verify?.freshSources ?? (quote ? 1 : 0),
    spreadPct: verify?.spreadPct ?? null,
    quoteLagSec: quote?.lagSec ?? null,
    quoteSource: effectiveQuoteSource,
    barsLagSec: primary.lagSec ?? null,
    historySource: primary.source,
    bars: confirmed.length,
    marketOpen: clock.open,
    phase: clock.phase,
    sessionLabel: clock.label,
    stale: isStale,
    staleReason,
    blockedBy: isStale ? "stale — do not trade" : null,
    note: isStale ? `Stale — do not trade: ${staleReason}` : null,
  };

  const bidAskSpread =
    quote?.bid && quote?.ask && quote.ask >= quote.bid && quote.bid > 0
      ? ((quote.ask - quote.bid) / ((quote.ask + quote.bid) / 2)) * 100
      : null;

  const base: SignalCandidate = {
    symbol: detected.canonical,
    market,
    name: quote?.name,
    timeframe,
    direction: "neutral",
    strength: 0,
    qualityScore: 0,
    regime: "ranging",
    grade: "D",
    entry: roundPrice(market, detected.canonical, price),
    stopLoss: roundPrice(market, detected.canonical, price - atrEst * 1.1),
    takeProfit: roundPrice(market, detected.canonical, price + atrEst * 1.1 * params.rr),
    riskReward: params.rr,
    stopAtr: 1.1,
    timeHorizon: HORIZON[timeframe] ?? "intraday",
    setup: null,
    setupLabel: "No setup",
    trigger: null,
    triggerBar: confirmed[confirmed.length - 1]?.date ?? null,
    signalTs: null,
    tradePlan: null,
    indicators: null,
    confluence: 0,
    factors: [],
    validation: [],
    prob: null,
    probCalibration: "uncalibrated_low_sample",
    edgeR: null,
    costPct: roundTripCost(market, bidAskSpread),
    costR: null,
    quoteAsOf,
    barsAsOf,
    divergencePct,
    sentimentScore: sentiment?.score ?? 0,
    sentimentLabel: sentiment?.label ?? "n/a",
    sentimentSummary: sentiment
      ? `${sentiment.label} — ${sentiment.matchedCount} matched of ${sentiment.newsCount} headlines, ${sentiment.buzzCount} web signals, confidence ${pct(sentiment.confidence)}${
          sentiment.nextEvent
            ? `, next ${sentiment.nextEvent.currency} ${sentiment.nextEvent.impact} event in ${Math.max(0, sentiment.nextEvent.minutesTo)} min`
            : ""
        }`
      : "sentiment unavailable",
    sentimentConfidence: sentiment?.confidence ?? 0,
    newsCount: sentiment?.newsCount ?? 0,
    matchedNewsCount: sentiment?.matchedCount ?? 0,
    buzzCount: sentiment?.buzzCount ?? 0,
    upcomingEvents: sentiment?.upcomingHighImpact.length ?? 0,
    eventRisk: sentiment?.eventRisk ?? null,
    eventRiskGate: sentiment?.eventRiskGate ?? null,
    newsConflict: sentiment?.newsConflict ?? null,
    regimeAnalysis: null,
    regimeSuitability: null,
    mtfAlignment: null,
    entryQuality: null,
    netRiskReward: null,
    recommendedExitStrategy: null,
    gateReasons: [],
    rejectionReasons: [],
    dataQuality,
    marketOpen: clock.open,
    sessionLabel: clock.label,
    levels: levelsAround(findLevels(confirmed.slice(-300)), price),
    rationale: "",
    price: roundPrice(market, detected.canonical, price),
    changePct: quote?.changePct ?? 0,
    currency: quote?.currency ?? primary.currency,
    dataSource: effectiveQuoteSource,
    analyzedAt,
    newsUsed: (sentiment?.news ?? []).slice(0, 6).map((n) => ({
      title: n.title,
      source: n.source,
      url: n.url,
      published: n.published,
      sentiment: n.sentiment,
      matched: n.matched,
    })),
  };

  const neutral = (reason: string, blocked = false): SignalCandidate => {
    dataQuality.note = reason;
    if (blocked) dataQuality.blockedBy = reason;
    return { ...base, rationale: `Stand aside ${detected.canonical} on ${timeframe}: ${reason}.` };
  };

  if (confirmed.length < Math.max(120, params.warmup + 30)) {
    return neutral(`not enough confirmed history (${confirmed.length} bars)`, true);
  }
  if (!clock.open) {
    const closedMsg = `Market closed — price as of ${formatDubaiAsOf(quoteAsOf ?? barsAsOf)}`;
    dataQuality.stale = true;
    dataQuality.marketOpen = false;
    dataQuality.staleReason = closedMsg;
    dataQuality.blockedBy = closedMsg;
    dataQuality.note = closedMsg;
    return neutral(closedMsg, true);
  }
  if (isStale) {
    dataQuality.stale = true;
    dataQuality.staleReason = staleReason;
    return neutral(`stale — do not trade (${staleReason})`, true);
  }
  if (clock.open && isHistoryStale({ interval: timeframe, lagSec: primary.lagSec ?? 0 })) {
    dataQuality.stale = true;
    dataQuality.staleReason = `bars are stale (last bar ${primary.lagSec ?? 0}s old)`;
    return neutral(`stale — do not trade (${dataQuality.staleReason})`, true);
  }
  if (clock.open && quote?.lagSec != null && quote.lagSec > (QUOTE_STALE_SEC[market] ?? 240)) {
    dataQuality.stale = true;
    dataQuality.staleReason = `quote is ${quote.lagSec}s old (${quote.source})`;
    return neutral(`stale — do not trade (${dataQuality.staleReason})`, true);
  }
  if (verify?.status === "divergent" || (verify?.spreadPct ?? 0) > 2.0) {
    dataQuality.stale = true;
    dataQuality.staleReason =
      verify?.disagreementDetail
        ? `sources disagree: ${verify.disagreementDetail}`
        : `sources disagree by ${(verify?.spreadPct ?? 0).toFixed(2)}%`;
    return neutral(`stale — do not trade (${dataQuality.staleReason})`, true);
  }
  if (consensusDiffPct != null && consensusDiffPct > 1.5) {
    dataQuality.stale = true;
    dataQuality.staleReason = `live quote deviates ${consensusDiffPct.toFixed(2)}% from multi-source consensus`;
    return neutral(`stale — do not trade (${dataQuality.staleReason})`, true);
  }
  const primaryQuoteFresh = Boolean(
    quote &&
      !quote.stale &&
      quote.price > 0 &&
      (quote.lagSec == null || quote.lagSec <= (QUOTE_STALE_SEC[market] ?? 240)),
  );
  if (verify?.status === "no_data" && clock.open && !primaryQuoteFresh) {
    dataQuality.stale = true;
    dataQuality.staleReason = "no fresh price from any source";
    return neutral("stale — do not trade (no fresh price from any source)", true);
  }
  if (quote && lastClose > 0 && (Math.abs(price - lastClose) > 3 * atrEst || (barDiffPct != null && barDiffPct > 5))) {
    dataQuality.stale = true;
    dataQuality.staleReason = `live price deviates ${(barDiffPct ?? 0).toFixed(2)}% from confirmed chart close`;
    return neutral(`stale — do not trade (${dataQuality.staleReason})`, true);
  }

  const highImpactBlock =
    sentiment?.eventRisk === "high" && sentiment.nextEvent
      ? `high-impact ${sentiment.nextEvent.currency} event (${sentiment.nextEvent.title}) due in ${Math.max(0, sentiment.nextEvent.minutesTo)} min`
      : null;
  if (highImpactBlock) dataQuality.blockedBy = highImpactBlock;

  const ctx = computeContext(confirmed, params, { timeframe, market, price });
  const costPct = base.costPct;
  const statsMap = validateAll(ctx, timeframe, detected.canonical, costPct, pooledMap);
  const i = ctx.i;
  const atrI = ctx.atr[i] ?? atrEst;
  const regime = detectMarketRegime(ctx, i);

  let triggered: Array<{ hit: SetupHit; k: number; watchOnly?: boolean }> = [];
  const seenSetup = new Set<string>();
  for (let offset = 0; offset <= 4; offset++) {
    const k = i - offset;
    if (k < 30) break;
    if (offset > 0 && Math.abs(price - (confirmed[k]?.close ?? price)) > (0.75 + offset * 0.1) * atrI) {
      continue;
    }
    for (const h of detectSetupsAt(ctx, k)) {
      const sk = `${h.id}|${h.dir}`;
      if (seenSetup.has(sk)) continue;
      seenSetup.add(sk);
      triggered.push({ hit: h, k });
    }
  }

  if (!triggered.length) {
    const e20 = ctx.ema20[i];
    const e50 = ctx.ema50[i];
    const h = ctx.macd.hist[i];
    const r = ctx.rsi[i] ?? 50;
    const pdi = ctx.plusDI[i];
    const mdi = ctx.minusDI[i];
    let biasScore = 0;
    if (e20 != null && e50 != null) biasScore += e20 > e50 ? 1 : -1;
    if (h != null && h !== 0) biasScore += h > 0 ? 1 : -1;
    if (pdi != null && mdi != null && pdi !== mdi) biasScore += pdi > mdi ? 1 : -1;
    if (r >= 52) biasScore += 0.5;
    else if (r <= 48) biasScore -= 0.5;

    if (Math.abs(biasScore) < 0.5) {
      return {
        ...neutral(`balanced neutral structure on ${confirmed[i].date}; regime ${regime.replace("_", " ")}`),
        regime,
      };
    }

    const dirWatch: 1 | -1 = biasScore > 0 ? 1 : -1;
    const descParts = [
      e20 != null && e50 != null ? `EMA20 ${e20 > e50 ? "above" : "below"} EMA50` : null,
      h != null ? `MACD hist ${h >= 0 ? "positive" : "negative"}` : null,
      `RSI ${r.toFixed(0)}`,
      ctx.adx[i] != null ? `ADX ${(ctx.adx[i] as number).toFixed(0)}` : null,
    ].filter(Boolean);

    triggered = [
      {
        hit: {
          id: "directional_bias",
          dir: dirWatch,
          trigger: `early directional alignment (${descParts.join(", ")})`,
        },
        k: i,
        watchOnly: true,
      },
    ];
  }

  const evaluated = triggered.map(({ hit, k, watchOnly }) => {
    const stKey =
      hit.id === "directional_bias"
        ? hit.dir === 1
          ? "trend_pullback|1"
          : "trend_pullback|-1"
        : `${hit.id}|${hit.dir}`;
    const st = statsMap.get(stKey) ?? null;
    const factors = confluenceFactors(ctx, k, hit, timeframe, market, sentiment, 1.5 * atrI, price);
    return {
      hit,
      k,
      watchOnly: Boolean(watchOnly),
      stats: st,
      factors,
      confluence: weightedConfluence(factors),
    };
  });

  evaluated.sort(
    (a, b) =>
      Number(a.watchOnly) - Number(b.watchOnly) ||
      (b.stats?.expectancyR ?? -9) - (a.stats?.expectancyR ?? -9) ||
      b.confluence - a.confluence ||
      b.k - a.k ||
      a.hit.id.localeCompare(b.hit.id) ||
      a.hit.dir - b.hit.dir,
  );

  const best = evaluated[0];
  const hit = best.hit;
  const st = best.stats;
  const dir = hit.dir;
  const direction = dir === 1 ? "buy" : "sell";
  const setupsFired = evaluated
    .map((e) => `${(SETUP_LABELS[e.hit.id] ?? e.hit.id).split(" (")[0]} ${e.hit.dir === 1 ? "long" : "short"}`)
    .join(", ");

  const regimeAnalysis = classifyMarketRegime(ctx, best.k);
  const regimePerf = st?.byRegime?.[regimeAnalysis.regime] ?? null;
  const regimeSuitability = evaluateSetupSuitabilityInRegime({
    setupId: hit.id,
    direction: dir,
    regime: regimeAnalysis,
    regimePerformance: regimePerf,
  });
  const mtfAlignment = evaluateMtfAlignment({
    executionTf: timeframe,
    direction,
    executionBars: confirmed,
    cutoffIndex: best.k,
  });

  const levels = computeRealisticLevels({
    bars: confirmed.slice(0, best.k + 1),
    price,
    atr: atrI,
    dir,
    pullbackBars: params.pullback,
    horizonBars: params.maxHold,
    baseRr: params.rr,
    costPct,
    market,
    symbol: detected.canonical,
    regime: regimeAnalysis.regime,
    sessionLabel: clock.label,
  });
  const dist = levels.slDist;
  const costR = levels.costR;
  const stopLoss = levels.stopLoss;
  const takeProfit = levels.takeProfit;
  const factors = confluenceFactors(ctx, best.k, hit, timeframe, market, sentiment, dist, price);
  const confluence = weightedConfluence(factors);
  const grossEdge = st
    ? st.grossExpectancyR ?? st.expectancyR + (st.costR ?? costR)
    : 0;
  // Compute real cost model: spread + measured/empirical slippage
  const netCostModel = applyNetEdgeCostModel({
    grossEdgeR: grossEdge,
    entry: roundPrice(market, detected.canonical, price),
    stopLoss,
    market,
    symbol: detected.canonical,
    spreadPct: bidAskSpread,
    slippageProfile: null,
  });
  const edge = netCostModel.netEdgeR;
  const htfVal = ctx.htfTrend[best.k];
  const htfAligned = htfVal === 0 ? 0 : htfVal === dir ? 1 : -1;
  const eventGateBlocks = Boolean(sentiment?.eventRiskGate?.blocksNewEntry);
  const effectiveHighImpactBlock =
    highImpactBlock ??
    (eventGateBlocks ? sentiment?.eventRiskGate?.reasons[0] ?? "High-impact scheduled event blackout" : null);

  const baseQualityScore = computeSetupQualityScore({
    confluence,
    htfAligned,
    sampleTrades: st?.all?.trades ?? 0,
    oosTrades: st?.outOfSample?.trades ?? 0,
    oosWinRate: st?.outOfSample?.winRate ?? 0,
    edgeR: edge,
    costR: netCostModel.totalCostR,
    hasHighImpactBlock: Boolean(effectiveHighImpactBlock),
    verifiedStatus: verify?.status ?? "unknown",
    watchOnly: best.watchOnly,
  });
  // Apply bounded regime suitability + 3-tier MTF alignment + net R:R adjustments
  const entryAdj = levels.entryQuality === "extended" ? -5 : levels.entryQuality === "optimal" ? 3 : 0;
  const rrAdj = !levels.meetsMinNetRr ? -8 : 0;
  const rawQualityScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        baseQualityScore +
          regimeSuitability.scoreAdjustment * 0.6 +
          mtfAlignment.scoreAdjustment * 0.6 +
          entryAdj +
          rrAdj,
      ),
    ),
  );

  // One deterministic grade & quality mapping used everywhere (Scanner, Deep MTF, Agent, Ledger, Notifications).
  // Enforce +0.40R net edge floor after spread + measured slippage for Grade A/B!
  const derived = deriveGradeAndQuality({
    rawQualityScore,
    edgeR: edge,
    costR,
    maxCostR: MAX_COST_R,
    minNetEdgeForAB: MIN_NET_EDGE_FOR_AB,
    watchOnly: best.watchOnly,
    blocked: Boolean(effectiveHighImpactBlock),
    stale: isStale,
    marketClosed: !clock.open,
  });
  const grade: Grade = derived.grade;
  const qualityScore = derived.qualityScore;
  const suppressedFromABReason =
    edge < MIN_NET_EDGE_FOR_AB && !best.watchOnly && !effectiveHighImpactBlock && !isStale && clock.open
      ? `Net edge ${edge >= 0 ? "+" : ""}${edge.toFixed(2)}R (gross ${grossEdge >= 0 ? "+" : ""}${grossEdge.toFixed(2)}R minus ${netCostModel.totalCostR.toFixed(2)}R spread+slippage) is below +${MIN_NET_EDGE_FOR_AB.toFixed(2)}R floor — suppressed from A/B`
      : null;

  const gateReasons: string[] = [];
  const rejectionReasons: string[] = [];
  if (regimeSuitability.suitability === "ideal") {
    gateReasons.push(`Regime fit: ${regimeSuitability.reason}`);
  } else if (regimeSuitability.suitability === "penalized" || regimeSuitability.suitability === "avoid") {
    rejectionReasons.push(`Regime penalty: ${regimeSuitability.reason}`);
  }
  if (mtfAlignment.alignmentState === "full_alignment") {
    gateReasons.push(mtfAlignment.summary);
  } else if (mtfAlignment.conflictWarnings.length) {
    rejectionReasons.push(...mtfAlignment.conflictWarnings);
  }
  if (levels.meetsMinNetRr) {
    gateReasons.push(`Net R:R ${levels.netRiskReward.toFixed(2)}R after ${costR.toFixed(2)}R costs`);
  } else {
    rejectionReasons.push(`Net R:R below minimum (${levels.netRiskReward.toFixed(2)}R after costs)`);
  }
  if (effectiveHighImpactBlock) rejectionReasons.push(effectiveHighImpactBlock);
  if (suppressedFromABReason) rejectionReasons.push(suppressedFromABReason);
  else if (edge <= 0) rejectionReasons.push(`Non-positive net expectancy after costs (${edge.toFixed(2)}R)`);
  if (best.watchOnly) rejectionReasons.push("Watch-only directional bias without primary setup trigger");

  const gateStates: Record<string, boolean> = {
    fresh_open: clock.open && !isStale,
    event_clear: !effectiveHighImpactBlock,
    spread_cost_ok: costR <= MAX_COST_R,
    net_edge_floor: edge >= MIN_NET_EDGE_FOR_AB,
    net_rr_ok: levels.meetsMinNetRr,
    regime_fit: regimeSuitability.suitability !== "avoid",
    mtf_aligned:
      mtfAlignment.alignmentState === "full_alignment" ||
      mtfAlignment.alignmentState === "partial_alignment",
    primary_setup: !best.watchOnly,
  };

  let strength = qualityScore;
  if (!clock.open && grade !== "D") strength = Math.min(strength, 68);
  if (verify?.status === "single_source" || !quote) strength = Math.max(10, strength - 3);
  if (grade === "A") strength = Math.max(75, Math.min(98, strength));
  else if (grade === "B") strength = Math.max(60, Math.min(74, strength));
  else if (grade === "C") strength = Math.max(40, Math.min(59, strength));
  else strength = Math.max(10, Math.min(39, strength));

  const probCalibration: SignalCandidate["probCalibration"] =
    st?.sampleSize === "pooled" && (st.pooled?.all.trades ?? 0) >= 30
      ? "calibrated_pooled"
      : st?.sampleSize === "symbol" && (st.outOfSample?.trades ?? 0) >= MIN_READABLE_TRADES
        ? "calibrated_symbol"
        : "uncalibrated_low_sample";

  const oos = st?.outOfSample.trades ?? 0;
  const oosText = !st
    ? ""
    : oos < MIN_READABLE_TRADES
      ? `out-of-sample sample developing (${oos} trade${oos === 1 ? "" : "s"})`
      : `OOS win rate ${pct(st.outOfSample.winRate)} (${oos} trades)`;
  const valText = st
    ? `${st.pooled ? `${st.pooled.all.trades} pooled trades / ${st.pooled.symbols} instruments, ` : ""}${st.all.trades} on this instrument; ${oosText} against a ${pct(st.breakevenWinRate)} breakeven at RR ${st.rr}; PF ${st.profitFactor.toFixed(2)}; calibrated expectancy ${edge >= 0 ? "+" : ""}${edge.toFixed(2)}R after ${formatCostPct(st.costPct)} costs`
    : "not validated";

  const top = [...factors]
    .sort((a, b) => Math.abs(b.score) * b.weight - Math.abs(a.score) * a.weight)
    .slice(0, 4);
  const cautionNote = effectiveHighImpactBlock
    ? `Caution — ${effectiveHighImpactBlock}.`
    : costR > MAX_COST_R
      ? `Spread/cost drag is elevated (${costR.toFixed(2)}R vs ${MAX_COST_R}R threshold).`
      : best.watchOnly
        ? "Early directional watch — wait for a pullback, breakout, or momentum cross confirmation."
        : grade === "D"
          ? `Low statistical edge (${edge.toFixed(2)}R) or weak confluence (${pct(confluence)}) — treat as watchlist / high risk.`
          : grade === "C"
            ? "Developing Grade C setup — confirm alignment or reduce size."
            : null;
  if (cautionNote) dataQuality.note = cautionNote;

  const rationale =
    `${direction === "buy" ? "Long" : "Short"} ${detected.canonical} on ${timeframe} [Grade ${grade}, Quality ${qualityScore}/100, Regime ${regimeAnalysis.regime.replace(/_/g, " ")}] — ${SETUP_LABELS[hit.id]}: ${hit.trigger}. ` +
    `${SETUP_DESCRIPTIONS[hit.id]} Validation: ${valText}. ` +
    `MTF: ${mtfAlignment.summary} ` +
    `Confluence ${pct(confluence)}: ${top.map((t) => `${t.name} (${t.detail})`).join("; ")}. ` +
    `Risk: ${levels.levelNote}, cost ${formatCostPct(costPct)} = ${costR.toFixed(2)}R. ` +
    (sentiment ? `News ${sentiment.label} (${sentiment.matchedCount} matched headlines, event gate ${sentiment.eventRiskGate?.level ?? sentiment.eventRisk}). ` : "") +
    (best.k < i ? `Triggered ${i - best.k} bar(s) ago; price remains near entry. ` : "") +
    (setupsFired.includes(",") ? `Other setups fired: ${setupsFired}. ` : "") +
    (cautionNote ? `${cautionNote} ` : "") +
    (!clock.open ? `Market closed (${clock.label}); signal is for the next session.` : "");

  const signalTs = confirmed[best.k].ts != null ? confirmed[best.k].ts! + intervalMs(timeframe) : null;
  const indicators = {
    atr14: atrI,
    atrPct: ctx.atrPct[i] ?? null,
    ema20: ctx.ema20[i] ?? null,
    ema50: ctx.ema50[i] ?? null,
    ema200: ctx.ema200[i] ?? null,
    rsi14: ctx.rsi[i] ?? null,
    adx14: ctx.adx[i] ?? null,
    macdHist: ctx.macd.hist[i] ?? null,
    roc10: ctx.roc10[i] ?? null,
  };
  const tradePlan = buildTradePlan({
    market,
    timeframe,
    signalTs,
    now: now.getTime(),
    events: (sentiment?.events ?? [])
      .filter((e) => e.impact === "High" && e.time && Date.parse(e.time) >= now.getTime())
      .map((e) => ({ time: Date.parse(e.time), title: e.title, currency: e.currency })),
  });

  return {
    ...base,
    direction,
    strength,
    qualityScore,
    regime: detectMarketRegime(ctx, best.k),
    regimeAnalysis,
    regimeSuitability,
    mtfAlignment,
    entryQuality: levels.entryQuality,
    netRiskReward: levels.netRiskReward,
    recommendedExitStrategy: levels.recommendedExitStrategy,
    gateReasons,
    rejectionReasons,
    grade,
    entry: roundPrice(market, detected.canonical, price),
    stopLoss,
    takeProfit,
    riskReward: levels.riskReward,
    stopAtr: levels.stopAtr,
    setup: hit.id,
    setupLabel: SETUP_LABELS[hit.id] ?? hit.id,
    trigger: hit.trigger,
    triggerBar: confirmed[best.k].date,
    signalTs,
    tradePlan,
    indicators,
    confluence: Math.round(confluence * 100) / 100,
    factors,
    validation: evaluated.map((e) => e.stats),
    prob: st?.prob ?? null,
    probCalibration,
    edgeR: edge,
    grossEdgeR: netCostModel.grossEdgeR,
    spreadCostR: netCostModel.spreadCostR,
    measuredSlippageR: netCostModel.measuredSlippageR,
    totalCostR: netCostModel.totalCostR,
    netEdgeR: netCostModel.netEdgeR,
    slippageSource: netCostModel.slippageSource,
    slippageSampleSize: netCostModel.slippageSampleSize,
    slippageBps: netCostModel.slippageBps,
    spreadAtSignalPct: bidAskSpread,
    gradeCalibrationLabel: "uncalibrated",
    gradeCappedFrom: null,
    gradeResolvedCount: 0,
    gradeProofTarget: GRADE_PROOF_SAMPLE_MIN,
    gradeProven: false,
    gradeProofLabel: `n=0/${GRADE_PROOF_SAMPLE_MIN} — unproven`,
    suppressedFromABReason,
    gateStates,
    signalSourceVersion: "unified_v2",
    costR: Math.round(costR * 1000) / 1000,
    rationale,
  };
}

export function resolveScanTimeframes(timeframe?: string, timeframes?: string[]): string[] {
  if (Array.isArray(timeframes) && timeframes.length) {
    const valid = [...new Set(timeframes.map(String).filter((tf) => tf in TF_PARAMS))];
    if (valid.length) return valid;
  }
  const tf = String(timeframe ?? "").trim().toLowerCase();
  if (!tf || tf === "multi" || tf === "wide" || tf === "all") return ["15m", "1h", "4h", "1d"];
  return [tf in TF_PARAMS ? tf : "1h"];
}

export const GRADE_ORDER: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };

export function gradeRankCompare(a: SignalCandidate, b: SignalCandidate): number {
  return (
    (GRADE_ORDER[b.grade] ?? 0) - (GRADE_ORDER[a.grade] ?? 0) ||
    b.strength - a.strength ||
    b.qualityScore - a.qualityScore ||
    (b.edgeR ?? -9) - (a.edgeR ?? -9)
  );
}

export function groupByGrade<T extends { direction: string; grade: string }>(items: T[]) {
  const g: Record<Grade, T[]> = { A: [], B: [], C: [], D: [] };
  for (const item of items) {
    if (!item || item.direction === "neutral") continue;
    const k: Grade = item.grade === "A" || item.grade === "B" || item.grade === "C" ? item.grade : "D";
    g[k].push(item);
  }
  return g;
}

/**
 * Single deterministic source of truth for Grade + Quality Score across Scanner,
 * Deep MTF, Agent, Ledger, and Notifications.
 * Rules:
 * - Blocked, stale, or excessive cost (>1.45x max) => Grade D (quality <= 39).
 * - Negative or zero expectancy after costs (edgeR <= 0) or watch-only => NEVER Grade A or B (capped at C, quality <= 59).
 * - Grade A: quality 75-100, positive edge >= 0.03R, cost <= maxCostR.
 * - Grade B: quality 60-74, positive edge > 0, cost <= 1.15x maxCostR.
 * - Grade C: quality 40-59 (watchlist only).
 * - Grade D: quality 0-39 (watchlist / stand aside).
 */
export function deriveGradeAndQuality(input: {
  rawQualityScore: number;
  edgeR?: number | null;
  costR?: number | null;
  maxCostR?: number;
  minNetEdgeForAB?: number | null;
  maxAllowedGrade?: "A" | "B";
  watchOnly?: boolean;
  blocked?: boolean;
  stale?: boolean;
  marketClosed?: boolean;
}): { grade: Grade; qualityScore: number } {
  const maxCostR = input.maxCostR ?? MAX_COST_R;
  const raw = Math.max(0, Math.min(100, Math.round(Number(input.rawQualityScore) || 0)));
  const edge = input.edgeR;
  const costR = input.costR ?? 0;

  if (input.marketClosed) {
    return { grade: "D", qualityScore: 0 };
  }
  if (input.blocked || input.stale || costR > maxCostR * 1.45) {
    return { grade: "D", qualityScore: Math.min(raw, 39) };
  }
  const roundedEdge = edge != null && Number.isFinite(edge) ? Math.round(edge * 100) / 100 : null;
  const abFloor = input.minNetEdgeForAB;
  if (roundedEdge == null || roundedEdge <= 0 || input.watchOnly) {
    if (raw >= 40) {
      return { grade: "C", qualityScore: Math.min(raw, 59) };
    }
    return { grade: "D", qualityScore: Math.min(raw, 39) };
  }
  if (abFloor != null && roundedEdge < abFloor) {
    if (raw >= 40) {
      return { grade: "C", qualityScore: Math.min(raw, 59) };
    }
    return { grade: "D", qualityScore: Math.min(raw, 39) };
  }
  if (
    input.maxAllowedGrade !== "B" &&
    raw >= 75 &&
    roundedEdge >= Math.max(0.03, abFloor ?? 0.03) &&
    costR <= maxCostR
  ) {
    return { grade: "A", qualityScore: Math.max(75, Math.min(100, raw)) };
  }
  if (raw >= 60 && costR <= maxCostR * 1.15) {
    return { grade: "B", qualityScore: Math.min(74, Math.max(60, raw)) };
  }
  if (raw >= 40) {
    return { grade: "C", qualityScore: Math.min(59, Math.max(40, raw)) };
  }
  return { grade: "D", qualityScore: Math.min(39, raw) };
}

/**
 * Applies the live ledger calibration policy + rolling measured paper fill slippage
 * to any SignalCandidate (used uniformly by Scanner, Deep MTF, and Agent).
 * - Recalculates netEdgeR = grossEdgeR - (spreadCostR + measuredSlippageR).
 * - Suppresses any signal with netEdgeR < +0.40R out of Grade A/B into C/D.
 * - Caps all grades at B and labels "uncalibrated — calibration degraded" when
 *   calibration monitor is DEGRADED.
 * - Stamps per-grade resolved count `n=X/100 — unproven` until n >= 100.
 */
export function applySignalAccuracyPolicy(
  cand: SignalCandidate,
  opts: {
    calibrationPolicy?: GradeCalibrationPolicy | null;
    slippageProfile?: MeasuredSlippageProfile | null;
    minNetEdgeForAB?: number;
  },
): SignalCandidate {
  const minNetEdgeForAB = opts.minNetEdgeForAB ?? MIN_NET_EDGE_FOR_AB;
  const policy = opts.calibrationPolicy ?? null;
  const grossEdgeR = cand.grossEdgeR ?? cand.edgeR ?? 0;

  let next = { ...cand };

  if (cand.direction === "buy" || cand.direction === "sell") {
    const costModel = applyNetEdgeCostModel({
      grossEdgeR,
      entry: cand.entry,
      stopLoss: cand.stopLoss,
      market: cand.market,
      symbol: cand.symbol,
      spreadPct: cand.spreadAtSignalPct ?? cand.dataQuality?.spreadPct ?? null,
      slippageProfile: opts.slippageProfile ?? null,
    });

    next.grossEdgeR = costModel.grossEdgeR;
    next.spreadCostR = costModel.spreadCostR;
    next.measuredSlippageR = costModel.measuredSlippageR;
    next.totalCostR = costModel.totalCostR;
    next.netEdgeR = costModel.netEdgeR;
    next.edgeR = costModel.netEdgeR;
    next.slippageSource = costModel.slippageSource;
    next.slippageSampleSize = costModel.slippageSampleSize;
    next.slippageBps = costModel.slippageBps;

    const watchOnly = cand.setup === "directional_bias";
    const blocked = Boolean(cand.dataQuality?.blockedBy);
    const stale = Boolean(cand.dataQuality?.stale);
    const marketClosed = cand.marketOpen === false;

    const minQualA = policy?.rollingThresholds.minQualityA ?? 75;
    const minQualB = policy?.rollingThresholds.minQualityB ?? 60;
    const adjustedRawQuality =
      policy?.rollingThresholds.source === "ledger_calibrated" && cand.qualityScore >= minQualA
        ? Math.max(75, cand.qualityScore)
        : policy?.rollingThresholds.source === "ledger_calibrated" &&
            cand.qualityScore < minQualA &&
            cand.qualityScore >= minQualB
          ? Math.min(74, Math.max(60, cand.qualityScore))
          : cand.qualityScore;

    const uncappedDerived = deriveGradeAndQuality({
      rawQualityScore: adjustedRawQuality,
      edgeR: costModel.netEdgeR,
      costR: cand.costR ?? costModel.spreadCostR,
      maxCostR: MAX_COST_R,
      minNetEdgeForAB,
      maxAllowedGrade: "A",
      watchOnly,
      blocked,
      stale,
      marketClosed,
    });

    const cappedDerived = deriveGradeAndQuality({
      rawQualityScore: adjustedRawQuality,
      edgeR: costModel.netEdgeR,
      costR: cand.costR ?? costModel.spreadCostR,
      maxCostR: MAX_COST_R,
      minNetEdgeForAB,
      maxAllowedGrade: policy?.maxAllowedGrade ?? "A",
      watchOnly,
      blocked,
      stale,
      marketClosed,
    });

    next.grade = cappedDerived.grade;
    next.qualityScore = cappedDerived.qualityScore;
    next.gradeCappedFrom =
      uncappedDerived.grade !== cappedDerived.grade ? uncappedDerived.grade : null;

    // Keep strength coherent with grade band
    if (next.grade === "A") next.strength = Math.max(75, Math.min(98, next.qualityScore));
    else if (next.grade === "B") next.strength = Math.max(60, Math.min(74, next.qualityScore));
    else if (next.grade === "C") next.strength = Math.max(40, Math.min(59, next.qualityScore));
    else next.strength = Math.max(10, Math.min(39, next.qualityScore));

    if (costModel.netEdgeR < minNetEdgeForAB) {
      next.suppressedFromABReason = `Net edge ${costModel.netEdgeR >= 0 ? "+" : ""}${costModel.netEdgeR.toFixed(2)}R (gross ${costModel.grossEdgeR >= 0 ? "+" : ""}${costModel.grossEdgeR.toFixed(2)}R − ${costModel.totalCostR.toFixed(2)}R spread+slippage) < +${minNetEdgeForAB.toFixed(2)}R floor`;
    } else {
      next.suppressedFromABReason = null;
    }

    next.gateStates = {
      ...(cand.gateStates ?? {}),
      net_edge_floor: costModel.netEdgeR >= minNetEdgeForAB,
      calibration_healthy: !(policy?.calibrationDegraded ?? false),
    };
  }

  const gradeKey = next.grade as "A" | "B" | "C" | "D";
  const resolvedCount = policy?.resolvedByGrade[gradeKey] ?? 0;
  const gradeProven = resolvedCount >= GRADE_PROOF_SAMPLE_MIN && !(policy?.calibrationDegraded ?? false);

  next.gradeResolvedCount = resolvedCount;
  next.gradeProofTarget = GRADE_PROOF_SAMPLE_MIN;
  next.gradeProven = gradeProven;
  next.gradeProofLabel = gradeProven
    ? `n=${resolvedCount}/${GRADE_PROOF_SAMPLE_MIN} — proven`
    : `n=${resolvedCount}/${GRADE_PROOF_SAMPLE_MIN} — unproven`;
  next.gradeCalibrationLabel = policy?.label ?? "uncalibrated";
  if (!gradeProven || policy?.calibrationDegraded) {
    next.prob = null;
    next.probCalibration = "uncalibrated_low_sample";
  }

  return next;
}

export const SIGNAL_DRIFT_MAX_PCT = 1.5;

export function applyLiveQuoteGuard<
  T extends {
    symbol: string;
    entry: number;
    price?: number;
    grade: Grade;
    qualityScore: number;
    edgeR?: number | null;
    costR?: number | null;
    dataSource?: string;
    quoteAsOf?: string | null;
    dataQuality?: SignalCandidate["dataQuality"];
  },
>(sig: T, liveQuote: MarketQuote | null): T & {
  livePrice?: number | null;
  driftPct?: number | null;
  dataQuality?: SignalCandidate["dataQuality"];
} {
  const detected = detectMarket(sig.symbol);
  const clock = marketClock(detected.market);
  const marketClosed = liveQuote?.marketOpen === false || !clock.open;
  const driftPct =
    liveQuote && sig.entry > 0 && liveQuote.price > 0
      ? Math.round((Math.abs(liveQuote.price - sig.entry) / liveQuote.price) * 10_000) / 100
      : null;

  if (marketClosed) {
    const asOf = liveQuote?.asOf ?? sig.quoteAsOf ?? null;
    const closedMsg = `Market closed — price as of ${formatDubaiAsOf(asOf)}`;
    return {
      ...sig,
      livePrice: liveQuote?.price ?? sig.entry,
      driftPct,
      grade: "D",
      qualityScore: 0,
      quoteAsOf: asOf,
      dataSource: liveQuote?.source || sig.dataSource,
      dataQuality: {
        ...(sig.dataQuality ?? {
          status: "stale" as const,
          freshSources: 0,
          spreadPct: null,
          quoteLagSec: liveQuote?.lagSec ?? null,
          quoteSource: liveQuote?.source ?? sig.dataSource ?? "unknown",
          barsLagSec: null,
          historySource: "cached",
          bars: 0,
          marketOpen: false,
          phase: clock.phase,
          sessionLabel: clock.label,
        }),
        marketOpen: false,
        phase: clock.phase,
        sessionLabel: clock.label,
        stale: true,
        staleReason: closedMsg,
        blockedBy: closedMsg,
        note: closedMsg,
      },
    };
  }

  if (!liveQuote) return sig;
  const isStale = Boolean(liveQuote.stale) || (driftPct != null && driftPct > SIGNAL_DRIFT_MAX_PCT);
  if (!isStale) {
    return {
      ...sig,
      livePrice: liveQuote.price,
      driftPct,
      quoteAsOf: liveQuote.asOf ?? sig.quoteAsOf,
      dataSource: liveQuote.source || sig.dataSource,
    };
  }
  const reason = liveQuote.stale
    ? liveQuote.staleReason ?? `Live quote unavailable (${liveQuote.source})`
    : `Signal entry (${sig.entry}) drifted ${driftPct?.toFixed(2)}% from live price (${liveQuote.price})`;
  const derived = deriveGradeAndQuality({
    rawQualityScore: sig.qualityScore,
    edgeR: sig.edgeR,
    costR: sig.costR,
    stale: true,
  });
  return {
    ...sig,
    livePrice: liveQuote.price,
    driftPct,
    grade: derived.grade,
    qualityScore: derived.qualityScore,
    quoteAsOf: liveQuote.asOf ?? sig.quoteAsOf,
    dataSource: liveQuote.source || sig.dataSource,
    dataQuality: {
      ...(sig.dataQuality ?? {
        status: "unverified" as const,
        freshSources: 0,
        spreadPct: null,
        quoteLagSec: liveQuote.lagSec ?? null,
        quoteSource: liveQuote.source ?? sig.dataSource ?? "unknown",
        barsLagSec: null,
        historySource: "cached",
        bars: 0,
        marketOpen: clock.open,
        phase: clock.phase,
        sessionLabel: clock.label,
      }),
      stale: true,
      staleReason: reason,
      blockedBy: "stale — do not trade",
      note: `Stale — do not trade: ${reason}`,
    },
  };
}

export const actionable = (c: SignalCandidate) =>
  c.direction !== "neutral" &&
  (c.grade === "A" || c.grade === "B") &&
  (c.netEdgeR ?? c.edgeR ?? 0) >= MIN_NET_EDGE_FOR_AB &&
  c.marketOpen !== false &&
  !c.dataQuality?.stale &&
  !c.dataQuality?.blockedBy;

function withCap<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function analyzeDeepMtf(
  rawSymbol: string,
  options?: { timeframes?: string[]; includeSentiment?: boolean; now?: Date },
): Promise<{
  symbol: string;
  market: MarketKind;
  quote: MarketQuote | null;
  verify: Awaited<ReturnType<typeof verifyPrice>> | null;
  sentiment: Awaited<ReturnType<typeof getSentiment>> | null;
  results: Array<SignalCandidate | null>;
  candidates: SignalCandidate[];
  analyzedAt: string;
}> {
  const detected = detectMarket(rawSymbol);
  const tfs = resolveScanTimeframes(undefined, options?.timeframes ?? ["15m", "1h", "4h", "1d"]);
  const now = options?.now ?? new Date();

  // Single quote + verification + fast RSS/calendar/F&G sentiment fetch shared across every timeframe so all prices match.
  const [quote, verify, sentiment] = await Promise.all([
    withCap(getQuote(detected.canonical, { fresh: true }), 6_000, null),
    withCap(verifyPrice(detected.canonical), 4_500, null),
    options?.includeSentiment === false
      ? Promise.resolve(null)
      : withCap(getSentiment(detected.canonical, { includeWeb: false }), 4_500, null),
  ]);

  const results = await Promise.all(
    tfs.map((tf) =>
      withCap(
        analyzeSymbol(detected.canonical, {
          timeframe: tf,
          now,
          quote,
          verify,
          sentiment,
          includeSentiment: options?.includeSentiment,
        }),
        10_000,
        null,
      ),
    ),
  );
  const candidates = results.filter((c): c is SignalCandidate => Boolean(c));

  return {
    symbol: detected.canonical,
    market: detected.market,
    quote,
    verify,
    sentiment,
    results,
    candidates,
    analyzedAt: now.toISOString(),
  };
}

export async function scanWide(
  symbols: string[],
  options?: {
    timeframe?: string;
    timeframes?: string[];
    now?: Date;
    includeSentiment?: boolean;
    quotesOut?: Map<string, MarketQuote | null>;
  },
): Promise<SignalCandidate[]> {
  const uniqueSymbols = [...new Set(symbols.map((s) => String(s).trim()).filter(Boolean))];
  const tfs = resolveScanTimeframes(options?.timeframe, options?.timeframes);
  const now = options?.now ?? new Date();

  const pooledByKey = new Map<string, Map<string, any>>();
  const poolTasks: Array<Promise<void>> = [];
  for (const m of [...new Set(uniqueSymbols.map((s) => detectMarket(s).market))]) {
    for (const tf of tfs) {
      poolTasks.push(
        withCap(getPooledStats(m, tf), 5_500, new Map())
          .then((v) => {
            pooledByKey.set(`${m}|${tf}`, v);
          }),
      );
    }
  }

  const sharedBySym = new Map<
    string,
    {
      quote: MarketQuote | null;
      verify: Awaited<ReturnType<typeof verifyPrice>> | null;
      sentiment: SentimentResult | null;
    }
  >();
  const preloadQueue = [...uniqueSymbols];
  const preloadWorker = async () => {
    while (preloadQueue.length) {
      const sym = preloadQueue.shift()!;
      const canonical = detectMarket(sym).canonical;
      const [quote, verify, sentiment] = await Promise.all([
        withCap(getQuote(sym, { fresh: true }), 5_500, null),
        withCap(verifyPrice(sym), 4_000, null),
        options?.includeSentiment === false
          ? Promise.resolve(null)
          : withCap(getSentiment(canonical, { includeWeb: false }), 4_000, null),
      ]);
      sharedBySym.set(sym, { quote, verify, sentiment });
      if (options?.quotesOut) {
        options.quotesOut.set(sym, quote);
        options.quotesOut.set(canonical, quote);
      }
    }
  };

  await Promise.all([
    Promise.all(poolTasks),
    ...Array.from({ length: Math.min(12, uniqueSymbols.length) }, preloadWorker),
  ]);

  const tasks: Array<{ sym: string; tf: string }> = [];
  for (const sym of uniqueSymbols) {
    for (const tf of tfs) tasks.push({ sym, tf });
  }

  const out: SignalCandidate[] = [];
  const worker = async () => {
    while (tasks.length) {
      const { sym, tf } = tasks.shift()!;
      try {
        const market = detectMarket(sym).market;
        const pooled = pooledByKey.get(`${market}|${tf}`) ?? null;
        const shared = sharedBySym.get(sym);
        const c = await withCap(
          analyzeSymbol(sym, {
            ...options,
            timeframe: tf,
            now,
            pooled,
            quote: shared?.quote,
            verify: shared?.verify,
            sentiment: shared?.sentiment,
          }),
          9_000,
          null,
        );
        if (c) out.push(c);
      } catch {
        // skip symbol failure
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(12, tasks.length) }, worker));
  out.sort(gradeRankCompare);
  return out;
}

/**
 * Attach shared 5-Year Pattern confirmation context to scanned signals WITHOUT ever altering
 * A–D grade, qualityScore, strength, edgeR, prob, or trade eligibility.
 */
export async function attachPattern5yConfirmation(
  candidates: SignalCandidate[],
  options?: {
    enable?: boolean;
    maxWaitMs?: number;
    concurrency?: number;
    quotesBySymbol?: Map<string, MarketQuote | null>;
    onResolved?: (canonical: string, verdict: Pattern5yVerdict) => void;
  },
): Promise<{
  candidates: SignalCandidate[];
  pendingSymbols: string[];
}> {
  if (options?.enable === false || !candidates.length) {
    return { candidates, pendingSymbols: [] };
  }
  const uniqueSymbols = [...new Set(candidates.map((c) => detectMarket(c.symbol).canonical))];
  const { verdicts, pending } = await warmPatternVerdicts(uniqueSymbols, {
    quotesBySymbol: options?.quotesBySymbol,
    maxWaitMs: options?.maxWaitMs ?? 800,
    concurrency: options?.concurrency ?? 5,
    onResolved: options?.onResolved,
  });
  const pendingSet = new Set(pending);
  const enriched = candidates.map((cand) => {
    const canonical = detectMarket(cand.symbol).canonical;
    const verdict = verdicts.get(canonical) ?? null;
    const computing = !verdict && pendingSet.has(canonical);
    const pattern5y = evaluatePatternAgreement({
      direction: cand.direction,
      timeframe: cand.timeframe,
      verdict,
      signalStale: Boolean(cand.dataQuality?.stale),
      signalMarketOpen: cand.marketOpen,
      computing,
    });
    return {
      ...cand,
      pattern5y,
    };
  });
  return { candidates: enriched, pendingSymbols: pending };
}

export async function scanSymbols(
  symbols: string[],
  options?: { timeframe?: string; now?: Date; includeSentiment?: boolean },
) {
  return scanWide(symbols, { ...options, timeframes: [options?.timeframe ?? "1h"] });
}

// --- UNIFIED SINGLE SIGNAL SOURCE (shared identically by Scanner, Deep MTF, and Agent) ---
interface UnifiedCacheEntry {
  candidate: SignalCandidate;
  quote: MarketQuote | null;
  verify: Awaited<ReturnType<typeof verifyPrice>> | null;
  sentiment: SentimentResult | null;
  cachedAt: number;
}

const UNIFIED_SIGNAL_TTL_MS = 45_000;
const unifiedSignalCache = new Map<string, UnifiedCacheEntry>();

export function clearUnifiedSignalCache(): void {
  unifiedSignalCache.clear();
}

export async function loadLiveAccuracyContext(repo?: AppRepo | null): Promise<{
  calibrationPolicy: GradeCalibrationPolicy;
  slippageProfile: MeasuredSlippageProfile;
}> {
  if (!repo) {
    return {
      calibrationPolicy: buildGradeCalibrationPolicy({ resolvedSignals: [] }),
      slippageProfile: computeMeasuredSlippageProfile([]),
    };
  }
  const [resolved, slipSamples] = await Promise.all([
    repo.resolvedSignals(500).catch(() => []),
    repo.listPaperSlippageRecords(300).catch(() => []),
  ]);
  const samples = resolved.map((r) => ({
    id: r.id,
    symbol: r.symbol,
    market: r.market,
    setup: r.setup ?? null,
    timeframe: r.timeframe,
    direction: r.direction,
    grade: r.grade ?? null,
    status: r.status,
    regime: r.regime ?? null,
    rawScore: r.qualityScore ?? null,
    rawProb: r.prob ?? null,
    rMultiple: r.rMultiple ?? null,
    netR: r.netR ?? null,
    createdAt: r.createdAt,
    signalTs: r.signalTs ?? r.createdAt,
    exitTs: r.exitTs ?? null,
  }));
  const calReport = buildCalibrationReport(samples);
  const monitor = evaluateResearchHealth({ resolvedSignals: samples, calibrationReport: calReport });
  const calibrationPolicy = buildGradeCalibrationPolicy({
    resolvedSignals: samples,
    calibrationReport: calReport,
    monitorStatus: monitor.status,
  });
  const slippageProfile = computeMeasuredSlippageProfile(slipSamples);
  return { calibrationPolicy, slippageProfile };
}

export interface SignalSourceDisagreement {
  hasDisagreement: boolean;
  symbol: string;
  timeframe: string;
  differences: string[];
}

/**
 * Verifies that Scanner, Deep MTF, and Agent produce identical grade, net edge,
 * and 5Y confirmation state for the same symbol/timeframe. Any mismatch is surfaced
 * as an explicit data error rather than two conflicting opinions.
 */
export function detectSignalSourceDisagreement(
  sourceAName: string,
  a: SignalCandidate | null | undefined,
  sourceBName: string,
  b: SignalCandidate | null | undefined,
): SignalSourceDisagreement {
  const symbol = a?.symbol ?? b?.symbol ?? "UNKNOWN";
  const timeframe = a?.timeframe ?? b?.timeframe ?? "unknown";
  const differences: string[] = [];
  if (!a || !b) {
    if (Boolean(a) !== Boolean(b)) {
      differences.push(`${sourceAName} returned ${a ? "candidate" : "null"} vs ${sourceBName} returned ${b ? "candidate" : "null"}`);
    }
    return { hasDisagreement: differences.length > 0, symbol, timeframe, differences };
  }
  if (a.direction !== b.direction) {
    differences.push(`direction mismatch (${sourceAName}=${a.direction} vs ${sourceBName}=${b.direction})`);
  }
  if (a.grade !== b.grade) {
    differences.push(`grade mismatch (${sourceAName}=${a.grade} vs ${sourceBName}=${b.grade})`);
  }
  const edgeA = a.netEdgeR ?? a.edgeR ?? null;
  const edgeB = b.netEdgeR ?? b.edgeR ?? null;
  if (edgeA !== edgeB && (edgeA == null || edgeB == null || Math.abs(edgeA - edgeB) > 1e-4)) {
    differences.push(`edgeR mismatch (${sourceAName}=${edgeA} vs ${sourceBName}=${edgeB})`);
  }
  const p5A = a.pattern5y?.state ?? null;
  const p5B = b.pattern5y?.state ?? null;
  if (p5A !== p5B) {
    differences.push(`pattern5y state mismatch (${sourceAName}=${p5A} vs ${sourceBName}=${p5B})`);
  }
  return {
    hasDisagreement: differences.length > 0,
    symbol,
    timeframe,
    differences,
  };
}

/**
 * Single unified signal source used by Scanner, Deep MTF, and Agent.
 * - Uses canonical short-TTL cache keyed by (userScope, symbol, timeframe) so
 *   Scanner, Deep, and Agent return identical grade, netEdgeR, calibration label,
 *   and 5Y state for the same symbol/timeframe.
 * - Applies live rolling ledger calibration policy (including DEGRADED cap) and
 *   measured paper fill slippage cost model.
 * - Auto-logs EVERY generated A/B/C/D directional signal to the Signal Ledger
 *   (taken or not).
 */
export async function getUnifiedSignals(
  repo: AppRepo | null | undefined,
  symbols: string[],
  options?: {
    timeframe?: string;
    timeframes?: string[];
    includeSentiment?: boolean;
    source?: string;
    logToLedger?: boolean;
    bypassCache?: boolean;
    maxPatternWaitMs?: number;
    now?: Date;
    calibrationPolicy?: GradeCalibrationPolicy;
    slippageProfile?: MeasuredSlippageProfile;
    analyzeFn?: (symbol: string, timeframe: string) => Promise<SignalCandidate | null>;
  },
): Promise<{
  candidates: SignalCandidate[];
  calibrationPolicy: GradeCalibrationPolicy;
  slippageProfile: MeasuredSlippageProfile;
  pendingPatternSymbols: string[];
  quotesBySymbol: Map<string, MarketQuote | null>;
  loggedCount: number;
}> {
  const uniqueSymbols = [
    ...new Set(symbols.map((s) => detectMarket(String(s).trim()).canonical).filter(Boolean)),
  ];
  const tfs = resolveScanTimeframes(options?.timeframe, options?.timeframes);
  const nowMs = options?.now?.getTime() ?? Date.now();
  const userScope = repo?.userId ?? "__global__";
  const source = options?.source ?? "unified";

  const liveCtx =
    options?.calibrationPolicy && options?.slippageProfile
      ? null
      : await loadLiveAccuracyContext(repo);
  const calibrationPolicy = options?.calibrationPolicy ?? liveCtx!.calibrationPolicy;
  const slippageProfile = options?.slippageProfile ?? liveCtx!.slippageProfile;

  const cachedHits: SignalCandidate[] = [];
  const missingPairs: Array<{ sym: string; tf: string }> = [];
  const quotesBySymbol = new Map<string, MarketQuote | null>();

  for (const sym of uniqueSymbols) {
    for (const tf of tfs) {
      const key = `${userScope}|${sym}|${tf}`;
      const hit = !options?.bypassCache ? unifiedSignalCache.get(key) : null;
      if (hit && nowMs - hit.cachedAt < UNIFIED_SIGNAL_TTL_MS) {
        const reapplied = applySignalAccuracyPolicy(hit.candidate, {
          calibrationPolicy,
          slippageProfile,
        });
        cachedHits.push(reapplied);
        if (hit.quote) quotesBySymbol.set(sym, hit.quote);
      } else {
        missingPairs.push({ sym, tf });
      }
    }
  }

  let freshlyScanned: SignalCandidate[] = [];
  let pendingPatternSymbols: string[] = [];

  if (missingPairs.length > 0) {
    const symsToScan = [...new Set(missingPairs.map((p) => p.sym))];
    const tfsToScan = [...new Set(missingPairs.map((p) => p.tf))];
    const raw = options?.analyzeFn
      ? (
          await Promise.all(
            missingPairs.map((p) => options.analyzeFn!(p.sym, p.tf).catch(() => null)),
          )
        ).filter((c): c is SignalCandidate => c !== null)
      : await scanWide(symsToScan, {
          timeframes: tfsToScan,
          now: options?.now,
          includeSentiment: options?.includeSentiment ?? true,
          quotesOut: quotesBySymbol,
        });
    const wantedSet = new Set(missingPairs.map((p) => `${p.sym}|${p.tf}`));
    const filtered = raw.filter((c) => wantedSet.has(`${detectMarket(c.symbol).canonical}|${c.timeframe}`));
    const withAccuracy = filtered.map((c) =>
      applySignalAccuracyPolicy(c, { calibrationPolicy, slippageProfile }),
    );
    const attached = options?.analyzeFn
      ? { candidates: withAccuracy, pendingSymbols: [] }
      : await attachPattern5yConfirmation(withAccuracy, {
          enable: true,
          maxWaitMs: options?.maxPatternWaitMs ?? 1200,
          quotesBySymbol,
        });
    freshlyScanned = attached.candidates;
    pendingPatternSymbols = attached.pendingSymbols;

    for (const c of freshlyScanned) {
      const canonical = detectMarket(c.symbol).canonical;
      const key = `${userScope}|${canonical}|${c.timeframe}`;
      unifiedSignalCache.set(key, {
        candidate: c,
        quote: quotesBySymbol.get(canonical) ?? null,
        verify: null,
        sentiment: null,
        cachedAt: nowMs,
      });
    }
    if (unifiedSignalCache.size > 600) {
      for (const [k, v] of unifiedSignalCache) {
        if (nowMs - v.cachedAt >= UNIFIED_SIGNAL_TTL_MS) unifiedSignalCache.delete(k);
      }
    }
  }

  // Merge cached + fresh, deduplicating by (canonical symbol, timeframe)
  const mergedMap = new Map<string, SignalCandidate>();
  for (const c of [...cachedHits, ...freshlyScanned]) {
    mergedMap.set(`${detectMarket(c.symbol).canonical}|${c.timeframe}`, c);
  }
  const candidates = [...mergedMap.values()].sort(gradeRankCompare);

  // Auto-log EVERY generated A/B/C/D directional signal to the Signal Ledger (taken or not)
  let loggedCount = 0;
  if (repo && options?.logToLedger !== false) {
    const directional = candidates.filter((c) => c.direction === "buy" || c.direction === "sell");
    await Promise.allSettled(
      directional.map(async (c) => {
        const res = await repo.insertSignal({ cand: c, source });
        if (!res.duplicate) loggedCount++;
      }),
    );
  }

  return {
    candidates,
    calibrationPolicy,
    slippageProfile,
    pendingPatternSymbols,
    quotesBySymbol,
    loggedCount,
  };
}

export async function getUnifiedSymbolSignals(
  repo: AppRepo | null | undefined,
  rawSymbol: string,
  options?: {
    timeframes?: string[];
    includeSentiment?: boolean;
    source?: string;
    logToLedger?: boolean;
    bypassCache?: boolean;
    now?: Date;
    calibrationPolicy?: GradeCalibrationPolicy;
    slippageProfile?: MeasuredSlippageProfile;
    analyzeFn?: (symbol: string, timeframe: string) => Promise<SignalCandidate | null>;
  },
) {
  const detected = detectMarket(rawSymbol);
  const tfs = resolveScanTimeframes(undefined, options?.timeframes ?? ["15m", "1h", "4h", "1d"]);
  const res = await getUnifiedSignals(repo, [detected.canonical], {
    ...options,
    timeframes: tfs,
  });
  const quote = options?.analyzeFn
    ? null
    : res.quotesBySymbol.get(detected.canonical) ?? (await withCap(getQuote(detected.canonical), 4_000, null));
  const verify = options?.analyzeFn ? null : await withCap(verifyPrice(detected.canonical), 3_500, null);
  const sentiment =
    options?.includeSentiment === false || options?.analyzeFn
      ? null
      : await withCap(getSentiment(detected.canonical, { includeWeb: false }), 3_500, null);
  return {
    symbol: detected.canonical,
    market: detected.market,
    quote,
    verify,
    sentiment,
    results: tfs.map((tf) => res.candidates.find((c) => c.timeframe === tf) ?? null),
    candidates: res.candidates,
    calibrationPolicy: res.calibrationPolicy,
    slippageProfile: res.slippageProfile,
    analyzedAt: (options?.now ?? new Date()).toISOString(),
  };
}

export function validationText(c: SignalCandidate): string {
  const st =
    c.validation?.find((v) => v && v.setupId === c.setup && (v.dir === 1) === (c.direction === "buy")) ??
    c.validation?.find((v) => v != null) ??
    null;
  if (!st) return "uncalibrated (no historical validation sample)";
  const edge = c.edgeR ?? st.expectancyR;
  const calLabel =
    c.probCalibration === "calibrated_pooled"
      ? "calibrated (pooled)"
      : c.probCalibration === "calibrated_symbol"
        ? "calibrated (symbol OOS)"
        : "uncalibrated (low sample)";
  return `${calLabel}: ${
    st.pooled ? `${st.pooled.all.trades} pooled trades across ${st.pooled.symbols} instruments, ` : ""
  }${st.all.trades} trades on this instrument; OOS win rate ${pct2(st.outOfSample.winRate)} (${st.outOfSample.trades} trades) vs breakeven ${pct2(st.breakevenWinRate)} at ${st.rr}R; PF ${st.profitFactor.toFixed(2)}; shrunk TP1 prob ${pct2(c.prob)}; expectancy ${signed(edge, 2, "R")} after ${pct2(st.costPct)} costs (no look-ahead: confirmed bar close entries)`;
}

export function compact(c: SignalCandidate) {
  return {
    symbol: c.symbol,
    name: c.name,
    timeframe: c.timeframe,
    direction: c.direction,
    strength: c.strength,
    qualityScore: c.qualityScore,
    regime: c.regime,
    grade: c.grade,
    setup: c.setupLabel,
    entry: c.entry,
    stopLoss: c.stopLoss,
    takeProfit: c.takeProfit,
    riskReward: c.riskReward,
    stopAtr: c.stopAtr,
    timeHorizon: c.timeHorizon,
    trigger: c.trigger,
    triggerBar: c.triggerBar,
    signalTs: c.signalTs,
    prob: c.prob,
    probCalibration: c.probCalibration,
    edgeR: c.edgeR,
    grossEdgeR: c.grossEdgeR ?? c.edgeR,
    spreadCostR: c.spreadCostR ?? c.costR,
    measuredSlippageR: c.measuredSlippageR ?? null,
    totalCostR: c.totalCostR ?? c.costR,
    netEdgeR: c.netEdgeR ?? c.edgeR,
    slippageSource: c.slippageSource ?? null,
    slippageSampleSize: c.slippageSampleSize ?? null,
    gradeCalibrationLabel: c.gradeCalibrationLabel ?? "uncalibrated",
    gradeCappedFrom: c.gradeCappedFrom ?? null,
    gradeResolvedCount: c.gradeResolvedCount ?? 0,
    gradeProofTarget: c.gradeProofTarget ?? GRADE_PROOF_SAMPLE_MIN,
    gradeProven: Boolean(c.gradeProven),
    gradeProofLabel: c.gradeProofLabel ?? `n=0/${GRADE_PROOF_SAMPLE_MIN} — unproven`,
    suppressedFromABReason: c.suppressedFromABReason ?? null,
    costPct: c.costPct,
    costR: c.costR,
    confluence: c.confluence,
    quoteAsOf: c.quoteAsOf,
    barsAsOf: c.barsAsOf,
    divergencePct: c.divergencePct,
    tradePlan: c.tradePlan
      ? {
          ...c.tradePlan,
          status: tradePlanStatus(c.tradePlan, Date.now()),
          text: describeTradePlan(c.tradePlan, Date.now()),
        }
      : null,
    indicators: c.indicators,
    validation: validationText(c),
    sentiment: {
      score: c.sentimentScore,
      label: c.sentimentLabel,
      summary: c.sentimentSummary,
      confidence: c.sentimentConfidence,
      newsCount: c.newsCount,
      matchedNewsCount: c.matchedNewsCount,
      buzzCount: c.buzzCount,
    },
    events: {
      upcomingEvents: c.upcomingEvents,
      eventRisk: c.eventRisk,
      eventRiskGate: c.eventRiskGate ?? null,
    },
    regimeAnalysis: c.regimeAnalysis ?? null,
    regimeSuitability: c.regimeSuitability ?? null,
    mtfAlignment: c.mtfAlignment ?? null,
    entryQuality: c.entryQuality ?? null,
    netRiskReward: c.netRiskReward ?? null,
    recommendedExitStrategy: c.recommendedExitStrategy ?? null,
    gateReasons: c.gateReasons ?? [],
    rejectionReasons: c.rejectionReasons ?? [],
    dataQuality: c.dataQuality,
    session: c.sessionLabel,
    marketOpen: c.marketOpen,
    price: c.price,
    changePct: c.changePct,
    source: c.dataSource,
    analyzedAt: c.analyzedAt,
    factors: c.factors.map(
      (f) => `${f.name}: ${f.score >= 0 ? "+" : ""}${f.score.toFixed(2)} (${f.detail})`,
    ),
    rationale: c.rationale,
    levels: c.levels.slice(0, 6),
    pattern5y: c.pattern5y ?? null,
  };
}

export async function signalCard(
  repo: AppRepo,
  c: SignalCandidate,
  tz?: string,
  now = Date.now(),
) {
  if (!c || c.direction === "neutral") return null;
  const accounts = await repo.listAccounts();
  const { getAccountSnapshot } = await import("../trading/paper.ts");
  const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
    (s): s is NonNullable<typeof s> => s !== null,
  );
  const sizing = await positionSizing({
    entry: c.entry,
    stopLoss: c.stopLoss,
    symbol: c.symbol,
    accounts: snaps.map((s) => ({
      id: s.id,
      name: s.name,
      baseCurrency: s.baseCurrency,
      nav: s.nav,
      cash: s.cash,
    })),
  });

  const cleanEntity = c.symbol.replace(/=X$/i, "").toUpperCase();
  const paperPos = snaps
    .flatMap((s) => s.positions.map((p) => ({ ...p, account: s.name })))
    .find((p) => p.symbol.replace(/=X$/i, "").toUpperCase() === cleanEntity);
  const memPos = paperPos
    ? null
    : (await repo.listMemories()).find(
        (m) =>
          m.kind === "position" &&
          m.entities.some((e) => e.replace(/=X$/i, "").toUpperCase() === cleanEntity),
      );
  const plan = c.tradePlan;

  return {
    symbol: c.symbol,
    name: c.name ?? null,
    market: c.market,
    timeframe: c.timeframe,
    direction: c.direction,
    grade: c.grade,
    strength: c.strength,
    qualityScore: c.qualityScore,
    regime: c.regime,
    setup: c.setupLabel,
    timeHorizon: c.timeHorizon,
    entry: c.entry,
    stopLoss: c.stopLoss,
    takeProfit: c.takeProfit,
    riskReward: c.riskReward,
    stopAtr: c.stopAtr,
    prob: c.prob,
    probCalibration: c.probCalibration,
    edgeR: c.edgeR,
    grossEdgeR: c.grossEdgeR ?? c.edgeR,
    spreadCostR: c.spreadCostR ?? c.costR,
    measuredSlippageR: c.measuredSlippageR ?? null,
    totalCostR: c.totalCostR ?? c.costR,
    netEdgeR: c.netEdgeR ?? c.edgeR,
    slippageSource: c.slippageSource ?? null,
    gradeCalibrationLabel: c.gradeCalibrationLabel ?? "uncalibrated",
    gradeCappedFrom: c.gradeCappedFrom ?? null,
    gradeResolvedCount: c.gradeResolvedCount ?? 0,
    gradeProofTarget: c.gradeProofTarget ?? GRADE_PROOF_SAMPLE_MIN,
    gradeProven: Boolean(c.gradeProven),
    gradeProofLabel: c.gradeProofLabel ?? `n=0/${GRADE_PROOF_SAMPLE_MIN} — unproven`,
    suppressedFromABReason: c.suppressedFromABReason ?? null,
    costPct: c.costPct,
    costR: c.costR,
    confluence: c.confluence,
    quoteAsOf: c.quoteAsOf,
    barsAsOf: c.barsAsOf,
    marketOpen: c.marketOpen,
    sessionLabel: c.sessionLabel,
    actionable: actionable(c),
    stale: Boolean(c.dataQuality?.stale),
    staleReason: c.dataQuality?.staleReason ?? null,
    blockedBy: c.dataQuality?.blockedBy ?? null,
    indicators: c.indicators ?? null,
    validation: validationText(c),
    factors: c.factors.map((f) => ({
      name: f.name,
      detail: f.detail,
      score: f.score,
      weight: f.weight,
    })),
    plan: plan
      ? {
          earliest: plan.earliest,
          recommended: plan.recommended,
          latest: plan.latest,
          validityBars: plan.validityBars,
          barMinutes: plan.barMinutes,
          session: plan.session,
          rule: plan.rule,
          blackouts: plan.blackouts,
          status: tradePlanStatus(plan, now),
          text: describeTradePlan(plan, now),
          times: planTimes(plan, tz),
        }
      : null,
    sizing,
    research: {
      score: c.sentimentScore,
      label: c.sentimentLabel,
      summary: c.sentimentSummary,
      news: c.newsUsed,
      events: `${c.upcomingEvents} high-impact release(s) in the next 24h, event risk ${c.eventRisk ?? "unknown"}`,
    },
    held: paperPos
      ? {
          source: "paper",
          qty: paperPos.qty,
          avgPrice: paperPos.avgCost,
          unrealizedPct: paperPos.unrealizedPct,
          note: `held in paper account ${paperPos.account}`,
        }
      : memPos
        ? { source: "memory", qty: null, avgPrice: null, unrealizedPct: null, note: memPos.content }
        : null,
    rationale: c.rationale,
    price: c.price,
    priceSource: c.dataSource,
    analyzedAt: c.analyzedAt,
    pattern5y: c.pattern5y ?? null,
  };
}
