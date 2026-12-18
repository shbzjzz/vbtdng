import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote } from "../market/gateway.ts";
import { marketClock, roundPrice } from "../market/time.ts";
import type { CandleBar, MarketKind, MarketQuote } from "../types.ts";
import { formatDubaiAsOf } from "./engine.ts";
import { atr, ema, findLevels, levelsAround, macd, rsi } from "./indicators.ts";

export const PATTERN_MIN_PROJECTION_PCT = 0.25;
export const PATTERN_CONFIRMATION_TIMEFRAMES = new Set(["4h", "1d"]);
export const PATTERN_5Y_GATE_VERSION = "v2_quote_only" as const;
export const PATTERN_CACHE_TTL_MS = 15 * 60_000;
export const PATTERN_CACHE_TTL_SEC = Math.round(PATTERN_CACHE_TTL_MS / 1000);

export type Pattern5yAgreementState =
  | "confirmed"
  | "contradicts"
  | "neutral"
  | "stale"
  | "computing";

export interface FreshnessGateResult {
  gateVersion: typeof PATTERN_5Y_GATE_VERSION;
  status: "fresh" | "market_closed" | "quote_stale" | "no_live_quote";
  stale: boolean;
  marketOpen: boolean;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  staleLimitSec: number;
  barCloseAsOf: string | null;
  barCloseAgeSec: number | null;
  cacheAgeSec: number;
  cacheTtlSec: number;
  anchoredToBarClose: boolean;
  failedInput: "market_closed" | "no_live_quote" | "quote_stale" | "quote_provider_stale" | null;
  reason: string | null;
}

export interface Pattern5yVerdict {
  symbol: string;
  market: MarketKind;
  bias: "buy" | "sell" | "neutral";
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  expectedReturnPct: number;
  k: number;
  yearsCovered: number;
  barsAnalyzed: number;
  windowLabel: string;
  isShortHistory: boolean;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  quoteSource: string;
  quoteCached: boolean;
  anchoredToBarClose: boolean;
  barCloseAgeSec: number | null;
  marketOpen: boolean;
  stale: boolean;
  staleReason: string | null;
  computedAt: string;
  cached: boolean;
  cacheAgeSec: number;
  cacheTtlSec: number;
  biasDerivation: string;
  gateVersion: typeof PATTERN_5Y_GATE_VERSION;
  freshnessGate: FreshnessGateResult;
  walkForwardHitRatePct?: number | null;
  baseRatePct?: number | null;
  edgeVsBasePct?: number | null;
  belowBaseRate?: boolean;
}

export interface Pattern5yConfirmation {
  state: Pattern5yAgreementState;
  rawState: Pattern5yAgreementState;
  timeframeEligible: boolean;
  badgeLabel: string | null;
  contextText: string;
  methodNote: string;
  gateVersion: typeof PATTERN_5Y_GATE_VERSION;
  freshnessGate?: FreshnessGateResult | null;
  belowBaseRate?: boolean;
  belowBaseRateLabel?: string | null;
  verdict: Pattern5yVerdict | null;
}

export interface HistoricalPatternMatch {
  startDate: string;
  endDate: string;
  similarityPct: number;
  priceCorrPct: number;
  rsiAtMatch: number | null;
  macdHistAtMatch: number | null;
  macdState: "bullish" | "bearish" | "neutral";
  return20Pct: number;
  maxFavorablePct: number;
  maxAdversePct: number;
  outcome: "bullish" | "bearish" | "sideways";
  isOutlier: boolean;
  forwardPathPct: number[];
}

export interface ForecastPoint {
  step: number;
  projectedPrice: number;
  lowBandPrice: number;
  highBandPrice: number;
  expectedPct: number;
}

export interface PatternKeyLevel {
  price: number;
  type: "support" | "resistance";
  touches: number;
  strength: number;
  distancePct: number;
}

export interface AnalogSensitivityPoint {
  k: number;
  actualCount: number;
  expectedReturnPct: number;
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  bias: "buy" | "sell" | "neutral";
}

export interface WalkForwardValidationSummary {
  samples: number;
  directionalCalls: number;
  directionalHitRatePct: number | null;
  baseRateBullPct: number | null;
  naiveMajorityRatePct: number | null;
  edgeVsBasePct: number | null;
  belowBaseRate?: boolean;
  calibrated: boolean;
  calibrationLabel: string;
}

export interface HistoricalPatternReport {
  symbol: string;
  market: MarketKind;
  timeframe: string;
  analyzedAt: string;
  currentPrice: number;
  quoteSource: string;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  quoteCached: boolean;
  anchoredToBarClose: boolean;
  barCloseAgeSec: number | null;
  cacheAgeSec?: number;
  cacheTtlSec?: number;
  cacheComputedAt?: string;
  patternCached?: boolean;
  marketOpen: boolean;
  stale: boolean;
  staleReason: string | null;
  freshnessGate: FreshnessGateResult;
  history: {
    barsAnalyzed: number;
    yearsCovered: number;
    targetYears: number;
    isShortHistory: boolean;
    windowLabel: string;
    confidenceLevel: "standard" | "reduced";
    confidenceNote: string | null;
    backtestAlignmentNote: string;
    fromDate: string;
    toDate: string;
    source: string;
    windowBars: number;
    forecastHorizonBars: number;
  };
  indicators: {
    rsi14: number | null;
    rsiState: "overbought" | "oversold" | "bullish" | "bearish" | "neutral";
    macd: number | null;
    macdSignal: number | null;
    macdHist: number | null;
    macdState: "bullish_cross" | "bearish_cross" | "bullish" | "bearish" | "neutral";
    atr14: number;
    atrPct: number;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    patternLabel: string;
  };
  keyLevels: PatternKeyLevel[];
  nearestSupport: number | null;
  nearestResistance: number | null;
  supportNote: string | null;
  resistanceNote: string | null;
  recentCloses: Array<{ date: string; close: number }>;
  matches: HistoricalPatternMatch[];
  forecast: {
    horizonBars: number;
    bias: "buy" | "sell" | "neutral";
    biasDerivation: string;
    momentumAlignment: "confirming" | "diverging" | "neutral";
    momentumNote: string;
    bullishProbPct: number;
    bearishProbPct: number;
    sidewaysProbPct: number;
    expectedReturnPct: number;
    rawExpectedReturnPct: number;
    outlierDampened: boolean;
    expectedTargetPrice: number;
    medianMaxUpPct: number;
    medianMaxDownPct: number;
    extremeMaxUpPct: number;
    extremeMaxDownPct: number;
    path: ForecastPoint[];
  };
  tradePlan: {
    direction: "buy" | "sell" | "neutral";
    entry: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    riskReward: number | null;
    stopAtr: number | null;
    tpAtr: number | null;
    slDistancePct: number | null;
    tpDistancePct: number | null;
    derivationBasis: "projection_and_sr" | "blocked_no_levels";
    slSource: string | null;
    tpSource: string | null;
    reachabilityNote: string;
    tradeable: boolean;
    blockedReason: string | null;
    changeVerdictCondition: string | null;
  };
  methodology: {
    similarityFormula: string;
    weightingRule: string;
    analogCountUsed: number;
    totalCandidatesScanned: number;
    sensitivity: AnalogSensitivityPoint[];
    pricePercentile: {
      pct: number;
      windowLow: number;
      windowHigh: number;
      label: string;
    };
    outlierDisclosure: string | null;
    walkForward: WalkForwardValidationSummary;
  };
  gradeImpact: {
    affectsGrade: boolean;
    label: string;
    detail: string;
  };
  report: {
    headline: string;
    patternSummary: string;
    indicatorSummary: string;
    analogSummary: string;
    forecastSummary: string;
    riskNote: string;
  };
}

export const FRESHNESS_STALE_LIMIT_SEC: Record<MarketKind, number> = {
  crypto: 180,
  us: 240,
  hk: 240,
  a_share: 240,
  global: 360,
  forex: 600,
};

export function roundProjectionPct(val: number): number {
  const r = Math.round(val * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function formatProjectionPct(val: number): string {
  const r = roundProjectionPct(val);
  return `${r >= 0 ? "+" : ""}${r.toFixed(2)}%`;
}

/**
 * Single shared freshness gate for Scanner, Agent, Deep MTF, 5Y Pattern, and Shadow Log.
 * Strictly separates the 4 ages:
 *   1. quoteAgeSec      — live quote age (ONLY freshness input alongside marketOpen)
 *   2. barCloseAgeSec   — last daily bar close age (display metadata ONLY; never triggers stale when live quote is fresh)
 *   3. cacheAgeSec      — 5Y analog cache age within 15m TTL (display ONLY; never triggers stale when live quote is fresh)
 *   4. marketOpen       — distinct session state ("market_closed" vs "quote_stale" vs "no_live_quote")
 */
export function evaluateFreshnessGate(args: {
  market: MarketKind;
  quote?: MarketQuote | null;
  lastBarTs?: number | null;
  cacheComputedAtMs?: number | null;
  now?: Date;
}): FreshnessGateResult {
  const now = args.now ?? new Date();
  const nowMs = now.getTime();
  const clock = marketClock(args.market, now);
  const marketOpen = args.quote?.marketOpen === false ? false : clock.open;
  const staleLimitSec = FRESHNESS_STALE_LIMIT_SEC[args.market] ?? 300;

  const barCloseTs =
    args.lastBarTs != null && Number.isFinite(args.lastBarTs) ? args.lastBarTs : null;
  const barCloseAsOf = barCloseTs != null ? new Date(barCloseTs).toISOString() : null;
  const barCloseAgeSec =
    barCloseTs != null ? Math.max(0, Math.round((nowMs - barCloseTs) / 1000)) : null;

  const cacheAgeSec =
    args.cacheComputedAtMs != null && Number.isFinite(args.cacheComputedAtMs)
      ? Math.max(0, Math.round((nowMs - args.cacheComputedAtMs) / 1000))
      : 0;

  const hasLiveQuote = Boolean(
    args.quote &&
      Number.isFinite(args.quote.price) &&
      args.quote.price > 0 &&
      !/bar close/i.test(args.quote.source ?? ""),
  );

  const rawQuoteAsOf = hasLiveQuote ? args.quote?.asOf ?? null : null;
  const parsedQuoteAsOfTs =
    hasLiveQuote && args.quote?.asOfTs != null && Number.isFinite(args.quote.asOfTs)
      ? args.quote.asOfTs
      : rawQuoteAsOf
        ? Date.parse(rawQuoteAsOf)
        : NaN;

  const quoteAgeSec = hasLiveQuote
    ? Number.isFinite(parsedQuoteAsOfTs)
      ? Math.max(0, Math.round((nowMs - parsedQuoteAsOfTs) / 1000))
      : args.quote?.lagSec != null && Number.isFinite(args.quote.lagSec)
        ? Math.max(0, Math.round(args.quote.lagSec))
        : 0
    : null;

  const quoteAsOf = rawQuoteAsOf ?? (hasLiveQuote && Number.isFinite(parsedQuoteAsOfTs) ? new Date(parsedQuoteAsOfTs).toISOString() : null);
  const anchoredToBarClose = !hasLiveQuote;

  // 1. Market closed takes top precedence (distinct from stale quote)
  if (!marketOpen) {
    const refAsOf = quoteAsOf ?? barCloseAsOf;
    const ageDetail =
      quoteAgeSec != null
        ? `quote age ${quoteAgeSec}s`
        : barCloseAgeSec != null
          ? `bar close ${barCloseAgeSec}s old`
          : "session closed";
    return {
      gateVersion: PATTERN_5Y_GATE_VERSION,
      status: "market_closed",
      stale: true,
      marketOpen: false,
      quoteAsOf,
      quoteAgeSec,
      staleLimitSec,
      barCloseAsOf,
      barCloseAgeSec,
      cacheAgeSec,
      cacheTtlSec: PATTERN_CACHE_TTL_SEC,
      anchoredToBarClose,
      failedInput: "market_closed",
      reason: `Market closed — last price as of ${formatDubaiAsOf(refAsOf)} (${ageDetail})`,
    };
  }

  // 2. Missing live quote (bar-close fallback only)
  if (!hasLiveQuote) {
    const barDetail = barCloseAgeSec != null ? `last daily bar close ${barCloseAgeSec}s old` : "no live quote";
    return {
      gateVersion: PATTERN_5Y_GATE_VERSION,
      status: "no_live_quote",
      stale: true,
      marketOpen: true,
      quoteAsOf: null,
      quoteAgeSec: null,
      staleLimitSec,
      barCloseAsOf,
      barCloseAgeSec,
      cacheAgeSec,
      cacheTtlSec: PATTERN_CACHE_TTL_SEC,
      anchoredToBarClose: true,
      failedInput: "no_live_quote",
      reason: `Stale — Do Not Trade: live quote unavailable (${barDetail})`,
    };
  }

  // 3. Live quote age exceeds market staleness limit
  if (quoteAgeSec != null && quoteAgeSec > staleLimitSec) {
    return {
      gateVersion: PATTERN_5Y_GATE_VERSION,
      status: "quote_stale",
      stale: true,
      marketOpen: true,
      quoteAsOf,
      quoteAgeSec,
      staleLimitSec,
      barCloseAsOf,
      barCloseAgeSec,
      cacheAgeSec,
      cacheTtlSec: PATTERN_CACHE_TTL_SEC,
      anchoredToBarClose: false,
      failedInput: "quote_stale",
      reason: `Stale — Do Not Trade: live quote is ${quoteAgeSec}s old (exceeds ${staleLimitSec}s limit for ${args.market})`,
    };
  }

  // 4. Provider explicitly flagged quote stale
  if (args.quote?.stale) {
    const ageLabel = quoteAgeSec != null ? `${quoteAgeSec}s old` : "age unknown";
    return {
      gateVersion: PATTERN_5Y_GATE_VERSION,
      status: "quote_stale",
      stale: true,
      marketOpen: true,
      quoteAsOf,
      quoteAgeSec,
      staleLimitSec,
      barCloseAsOf,
      barCloseAgeSec,
      cacheAgeSec,
      cacheTtlSec: PATTERN_CACHE_TTL_SEC,
      anchoredToBarClose: false,
      failedInput: "quote_provider_stale",
      reason: `Stale — Do Not Trade: ${args.quote.staleReason ?? `live quote flagged stale (${ageLabel})`}`,
    };
  }

  // 5. Market open & fresh live quote
  return {
    gateVersion: PATTERN_5Y_GATE_VERSION,
    status: "fresh",
    stale: false,
    marketOpen: true,
    quoteAsOf,
    quoteAgeSec,
    staleLimitSec,
    barCloseAsOf,
    barCloseAgeSec,
    cacheAgeSec,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    anchoredToBarClose: false,
    failedInput: null,
    reason: null,
  };
}

function buildPatternTradePlan(args: {
  market: MarketKind;
  symbol: string;
  currentPrice: number;
  expectedTargetPrice: number;
  expectedReturnPct: number;
  bias: "buy" | "sell" | "neutral";
  biasDerivation: string;
  atrNow: number;
  medianMaxUpPct: number;
  medianMaxDownPct: number;
  nearestSupport: number | null;
  nearestResistance: number | null;
  matches: HistoricalPatternMatch[];
  gate: FreshnessGateResult;
}): HistoricalPatternReport["tradePlan"] {
  const { gate, bias, currentPrice, expectedTargetPrice, expectedReturnPct, atrNow, nearestSupport, nearestResistance, matches } = args;
  if (gate.stale) {
    return {
      direction: "neutral",
      entry: null,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      stopAtr: null,
      tpAtr: null,
      slDistancePct: null,
      tpDistancePct: null,
      derivationBasis: "blocked_no_levels",
      slSource: null,
      tpSource: null,
      reachabilityNote: "Exact Entry/SL/TP hidden while quote is stale or market is closed.",
      tradeable: false,
      blockedReason: gate.reason ?? "Stale — Do Not Trade",
      changeVerdictCondition: !gate.marketOpen
        ? "Re-run when the market session reopens with a fresh live quote."
        : `Re-run once a fresh live quote (<${gate.staleLimitSec}s old) is available.`,
    };
  }
  if (bias === "neutral") {
    return {
      direction: "neutral",
      entry: null,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      stopAtr: null,
      tpAtr: null,
      slDistancePct: null,
      tpDistancePct: null,
      derivationBasis: "blocked_no_levels",
      slSource: null,
      tpSource: null,
      reachabilityNote: "No exact levels emitted for a Neutral (WAIT) verdict.",
      tradeable: false,
      blockedReason: args.biasDerivation,
      changeVerdictCondition:
        "Verdict changes to BUY/SELL only when Bull or Bear reaches ≥45% plurality with ≥10pp lead AND agrees in sign with the winsorized 20-candle projection.",
    };
  }

  const dir: 1 | -1 = bias === "buy" ? 1 : -1;
  const entry = roundPrice(args.market, args.symbol, currentPrice);
  const minSlDist = atrNow * 0.65;
  const maxSlDist = atrNow * 1.5;
  const analogAdversePct = dir === 1 ? args.medianMaxDownPct : args.medianMaxUpPct;
  const analogAdverseDist = currentPrice * (analogAdversePct / 100);
  let slDist = Math.max(minSlDist, Math.min(maxSlDist, analogAdverseDist * 0.85));
  let slSource = `Analog median adverse excursion (${round2(slDist / atrNow)}× ATR)`;

  const opposingSr = dir === 1 ? nearestSupport : nearestResistance;
  if (opposingSr != null) {
    const srStopDist =
      dir === 1
        ? currentPrice - (opposingSr - atrNow * 0.15)
        : opposingSr + atrNow * 0.15 - currentPrice;
    if (srStopDist >= minSlDist && srStopDist <= maxSlDist) {
      slDist = srStopDist;
      slSource = `Just beyond key ${dir === 1 ? "support" : "resistance"} (${opposingSr})`;
    }
  }

  const projDist = Math.abs(expectedTargetPrice - currentPrice);
  const analogFavPcts = matches
    .map((m) => (dir === 1 ? m.maxFavorablePct : Math.abs(m.maxAdversePct)))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const analogP65Dist =
    analogFavPcts.length >= 3
      ? currentPrice * (quantile(analogFavPcts, 0.65) / 100) * 0.9
      : atrNow * 2.2;
  let tpDist = Math.min(projDist, analogP65Dist, atrNow * 2.4);
  let tpSource = `20-candle analog projection (${formatProjectionPct(expectedReturnPct)})`;

  const blockingSr = dir === 1 ? nearestResistance : nearestSupport;
  if (blockingSr != null) {
    const distToBarrier =
      dir === 1
        ? blockingSr - atrNow * 0.1 - currentPrice
        : currentPrice - (blockingSr + atrNow * 0.1);
    if (distToBarrier < tpDist) {
      tpDist = Math.max(0, distToBarrier);
      tpSource = `Front-running key ${dir === 1 ? "resistance" : "support"} (${blockingSr})`;
    }
  }

  const rr = slDist > 0 ? round2(tpDist / slDist) : 0;
  if (rr < 1.05 || tpDist < atrNow * 0.4) {
    return {
      direction: "neutral",
      entry: null,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      stopAtr: null,
      tpAtr: null,
      slDistancePct: null,
      tpDistancePct: null,
      derivationBasis: "blocked_no_levels",
      slSource: null,
      tpSource: null,
      reachabilityNote: `Projection / key S/R barrier leaves only ${rr.toFixed(2)}R (<1.05R minimum). No levels emitted.`,
      tradeable: false,
      blockedReason: `Insufficient reward-to-risk (${rr.toFixed(2)}R < 1.05R) between entry and ${tpSource}.`,
      changeVerdictCondition:
        blockingSr != null
          ? `Wait for a pullback away from ${blockingSr} or a confirmed breakout beyond ${blockingSr} to restore ≥1.05R.`
          : "Wait for a pullback or stronger 20-candle projected edge (≥1.05R vs stop).",
    };
  }

  const stopLoss = roundPrice(args.market, args.symbol, entry - dir * slDist);
  const takeProfit = roundPrice(args.market, args.symbol, entry + dir * tpDist);
  const actualSlDist = Math.max(1e-9, Math.abs(entry - stopLoss));
  const actualTpDist = Math.max(1e-9, Math.abs(takeProfit - entry));
  const riskReward = round2(actualTpDist / actualSlDist);
  const stopAtr = round2(actualSlDist / atrNow);
  const tpAtr = round2(actualTpDist / atrNow);
  const slDistancePct = round2((actualSlDist / entry) * 100);
  const tpDistancePct = round2((actualTpDist / entry) * 100);
  return {
    direction: bias,
    entry,
    stopLoss,
    takeProfit,
    riskReward,
    stopAtr,
    tpAtr,
    slDistancePct,
    tpDistancePct,
    derivationBasis: "projection_and_sr",
    slSource,
    tpSource,
    reachabilityNote: `SL: ${slSource} (${stopAtr.toFixed(2)}× ATR) · TP: ${tpSource} (${tpAtr.toFixed(2)}× ATR, ${riskReward.toFixed(2)}R).`,
    tradeable: true,
    blockedReason: null,
    changeVerdictCondition: null,
  };
}

function zNormalize(values: number[]): number[] {
  const n = values.length;
  if (!n) return [];
  const mean = values.reduce((a, b) => a + b, 0) / n;
  let sq = 0;
  for (const v of values) sq += (v - mean) ** 2;
  const sd = Math.sqrt(sq / n);
  if (!(sd > 1e-12)) return values.map(() => 0);
  return values.map((v) => (v - mean) / sd);
}

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-12 ? Math.max(-1, Math.min(1, dot / denom)) : 0;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[Math.min(sorted.length - 1, base + 1)];
  return sorted[base] + rest * (next - sorted[base]);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Coherent, outlier-resistant bias derivation.
 * Guarantees that the Bias label, Bull/Bear/Flat split, and winsorized 20-candle projection
 * ALWAYS agree — never calling Bullish on a negative target, never calling Bearish on a 40/40 tie,
 * and never calling directional when Flat is the plurality.
 */
export function deriveCoherentBias(input: {
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  expectedReturnPct: number;
  atrPct: number;
  sampleCount: number;
}): {
  bias: "buy" | "sell" | "neutral";
  derivation: string;
} {
  const { bullishPct, bearishPct, sidewaysPct, expectedReturnPct, atrPct, sampleCount } = input;
  if (sampleCount < 2) {
    return {
      bias: "neutral",
      derivation: `Neutral (WAIT): Too few similar analogs (${sampleCount}) for a directional consensus.`,
    };
  }
  const minMovePct = Math.max(
    PATTERN_MIN_PROJECTION_PCT,
    Math.round(atrPct * 0.25 * 100) / 100,
  );
  const splitText = `Bull ${bullishPct}% / Bear ${bearishPct}% / Flat ${sidewaysPct}%`;
  const projText = `${expectedReturnPct >= 0 ? "+" : ""}${expectedReturnPct.toFixed(2)}%`;

  if (sidewaysPct >= bullishPct && sidewaysPct >= bearishPct) {
    return {
      bias: "neutral",
      derivation: `Neutral (WAIT): Flat (${sidewaysPct}%) is the plurality (${splitText}), so analogs favor range-bound action despite ${projText} projection.`,
    };
  }

  if (Math.abs(bullishPct - bearishPct) < 10) {
    return {
      bias: "neutral",
      derivation: `Neutral (WAIT): Bull/Bear split is effectively tied (${splitText}, <10pp lead) — insufficient directional consensus.`,
    };
  }

  if (bullishPct >= 45 && bullishPct > bearishPct && bullishPct > sidewaysPct) {
    if (expectedReturnPct >= minMovePct) {
      return {
        bias: "buy",
        derivation: `Bullish: Analog split (${splitText}) has a ≥10pp Bull lead AND agrees with the winsorized 20-candle projection (${projText}, ≥+${minMovePct.toFixed(2)}%).`,
      };
    }
    return {
      bias: "neutral",
      derivation: `Neutral (WAIT): Analog split leans Bull (${splitText}), but the winsorized 20-candle projection (${projText}) does not clear +${minMovePct.toFixed(2)}% — split and projection disagree.`,
    };
  }

  if (bearishPct >= 45 && bearishPct > bullishPct && bearishPct > sidewaysPct) {
    if (expectedReturnPct <= -minMovePct) {
      return {
        bias: "sell",
        derivation: `Bearish: Analog split (${splitText}) has a ≥10pp Bear lead AND agrees with the winsorized 20-candle projection (${projText}, ≤-${minMovePct.toFixed(2)}%).`,
      };
    }
    return {
      bias: "neutral",
      derivation: `Neutral (WAIT): Analog split leans Bear (${splitText}), but the winsorized 20-candle projection (${projText}) does not clear -${minMovePct.toFixed(2)}% — split and projection disagree.`,
    };
  }

  return {
    bias: "neutral",
    derivation: `Neutral (WAIT): No side reached the 45% plurality threshold (${splitText}; projection ${projText}).`,
  };
}

function summarizeAnalogEnsemble(
  subset: HistoricalPatternMatch[],
  atrPct: number,
): {
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  expectedReturnPct: number;
  rawExpectedReturnPct: number;
  outlierDampened: boolean;
  outlierIndices: Set<number>;
  lowFence: number;
  highFence: number;
  bias: "buy" | "sell" | "neutral";
  derivation: string;
} {
  if (!subset.length) {
    return {
      bullishPct: 33,
      bearishPct: 33,
      sidewaysPct: 34,
      expectedReturnPct: 0,
      rawExpectedReturnPct: 0,
      outlierDampened: false,
      outlierIndices: new Set<number>(),
      lowFence: -atrPct * 3,
      highFence: atrPct * 3,
      bias: "neutral",
      derivation: "Neutral (WAIT): No historical analogs matched above the correlation threshold.",
    };
  }

  const weights = subset.map((m) => Math.max(0.1, m.similarityPct / 100) ** 2);
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;

  const sortedRets = subset.map((m) => m.return20Pct).sort((a, b) => a - b);
  const q1 = quantile(sortedRets, 0.25);
  const q3 = quantile(sortedRets, 0.75);
  const iqr = Math.max(q3 - q1, Math.max(1.2, atrPct * 1.5));
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;

  const outlierIndices = new Set<number>();
  let rawSum = 0;
  let winSum = 0;
  for (let i = 0; i < subset.length; i++) {
    const r = subset[i].return20Pct;
    rawSum += r * weights[i];
    const clamped = Math.max(lowFence, Math.min(highFence, r));
    if (Math.abs(clamped - r) > 0.05) outlierIndices.add(i);
    winSum += clamped * weights[i];
  }

  const rawExpectedReturnPct = round2(rawSum / totalW);
  const expectedReturnPct = round2(winSum / totalW);
  const outlierDampened = outlierIndices.size > 0 && Math.abs(rawExpectedReturnPct - expectedReturnPct) >= 0.05;

  const bullW = subset.reduce((s, m, i) => s + (m.outcome === "bullish" ? weights[i] : 0), 0);
  const bearW = subset.reduce((s, m, i) => s + (m.outcome === "bearish" ? weights[i] : 0), 0);
  const bullishPct = Math.round((bullW / totalW) * 100);
  const bearishPct = Math.round((bearW / totalW) * 100);
  const sidewaysPct = Math.max(0, 100 - bullishPct - bearishPct);

  const coherent = deriveCoherentBias({
    bullishPct,
    bearishPct,
    sidewaysPct,
    expectedReturnPct,
    atrPct,
    sampleCount: subset.length,
  });

  return {
    bullishPct,
    bearishPct,
    sidewaysPct,
    expectedReturnPct,
    rawExpectedReturnPct,
    outlierDampened,
    outlierIndices,
    lowFence,
    highFence,
    bias: coherent.bias,
    derivation: coherent.derivation,
  };
}

function classifyPattern(args: {
  closes: number[];
  rsiNow: number | null;
  macdHistNow: number | null;
  ema20Now: number | null;
  ema50Now: number | null;
  nearestSupport: number | null;
  nearestResistance: number | null;
  price: number;
}): string {
  const { closes, rsiNow, macdHistNow, ema20Now, ema50Now, nearestSupport, nearestResistance, price } =
    args;
  const n = closes.length;
  const ret20 = n >= 20 && closes[n - 20] > 0 ? ((closes[n - 1] - closes[n - 20]) / closes[n - 20]) * 100 : 0;
  const ret5 = n >= 5 && closes[n - 5] > 0 ? ((closes[n - 1] - closes[n - 5]) / closes[n - 5]) * 100 : 0;
  const nearRes = nearestResistance != null && (nearestResistance - price) / price < 0.015;
  const nearSup = nearestSupport != null && (price - nearestSupport) / price < 0.015;

  if (ema20Now != null && ema50Now != null && ema20Now > ema50Now) {
    if (nearRes && (macdHistNow ?? 0) > 0) return "Bullish breakout test at resistance";
    if (ret5 < 0 && (rsiNow ?? 50) >= 40 && (rsiNow ?? 50) <= 58) return "Uptrend pullback / continuation setup";
    if ((rsiNow ?? 50) > 68) return "Extended uptrend (overbought momentum)";
    return "Bullish trend structure";
  }
  if (ema20Now != null && ema50Now != null && ema20Now < ema50Now) {
    if (nearSup && (macdHistNow ?? 0) < 0) return "Bearish breakdown test at support";
    if (ret5 > 0 && (rsiNow ?? 50) >= 42 && (rsiNow ?? 50) <= 60) return "Downtrend relief bounce / retest";
    if ((rsiNow ?? 50) < 32) return "Oversold selloff (mean-reversion watch)";
    return "Bearish trend structure";
  }
  if (Math.abs(ret20) < 2.2) return "Sideways consolidation / range compression";
  return ret20 >= 0 ? "Bullish base building" : "Bearish distribution";
}

function scoreHistoricalCandidates(args: {
  targetIdx: number;
  closes: number[];
  rsiSeries: Array<number | null>;
  macdHistSeries: Array<number | null>;
  atrSeries: Array<number | null>;
  ema50Series: Array<number | null>;
  windowBars: number;
  horizon: number;
  minStart?: number;
}): Array<{ endIdx: number; score: number; priceCorr: number }> {
  const { targetIdx, closes, rsiSeries, macdHistSeries, atrSeries, ema50Series, windowBars, horizon } = args;
  const curWindowCloses = closes.slice(targetIdx - windowBars + 1, targetIdx + 1);
  const curNorm = zNormalize(curWindowCloses);
  const curRet = curWindowCloses.map((c, k) =>
    k === 0 ? 0 : (c - curWindowCloses[k - 1]) / Math.max(1e-9, curWindowCloses[k - 1]),
  );
  const curRetNorm = zNormalize(curRet.slice(1));
  const curPrice = closes[targetIdx];
  const curAtr = Math.max(atrSeries[targetIdx] ?? curPrice * 0.01, curPrice * 0.0005);
  const curRsi = rsiSeries[targetIdx] ?? 50;
  const curRsiSlope =
    rsiSeries[targetIdx] != null && rsiSeries[targetIdx - 5] != null
      ? (rsiSeries[targetIdx] as number) - (rsiSeries[targetIdx - 5] as number)
      : 0;
  const curMacdAtr = (macdHistSeries[targetIdx] ?? 0) / curAtr;
  const curEma50 = ema50Series[targetIdx];
  const curAboveEma50 = curEma50 != null ? (curPrice >= curEma50 ? 1 : -1) : 0;

  const minStart = args.minStart ?? Math.max(35, windowBars - 1);
  const maxEnd = targetIdx - Math.max(windowBars, horizon) - 1;
  const scored: Array<{ endIdx: number; score: number; priceCorr: number }> = [];

  for (let endIdx = minStart; endIdx <= maxEnd; endIdx++) {
    const startIdx = endIdx - windowBars + 1;
    if (startIdx < 0) continue;
    const win = closes.slice(startIdx, endIdx + 1);
    const winNorm = zNormalize(win);
    const corr = pearson(curNorm, winNorm);
    if (corr < 0.35) continue;

    const winRet = win.map((c, k) => (k === 0 ? 0 : (c - win[k - 1]) / Math.max(1e-9, win[k - 1])));
    const retCorr = pearson(curRetNorm, zNormalize(winRet.slice(1)));

    const hRsi = rsiSeries[endIdx] ?? 50;
    const hRsiSlope =
      rsiSeries[endIdx] != null && rsiSeries[endIdx - 5] != null
        ? (rsiSeries[endIdx] as number) - (rsiSeries[endIdx - 5] as number)
        : 0;
    const rsiSim =
      Math.max(0, 1 - Math.abs(curRsi - hRsi) / 40) * 0.7 +
      Math.max(0, 1 - Math.abs(curRsiSlope - hRsiSlope) / 30) * 0.3;

    const hAtr = Math.max(atrSeries[endIdx] ?? win[win.length - 1] * 0.01, 1e-9);
    const hMacdAtr = (macdHistSeries[endIdx] ?? 0) / hAtr;
    const macdPolarityMatch =
      (curMacdAtr >= 0 && hMacdAtr >= 0) || (curMacdAtr <= 0 && hMacdAtr <= 0) ? 1 : 0.2;
    const macdMagSim = Math.max(0, 1 - Math.abs(curMacdAtr - hMacdAtr) / 1.5);
    const macdSim = macdPolarityMatch * 0.55 + macdMagSim * 0.45;

    const hEma50 = ema50Series[endIdx];
    const hAboveEma50 = hEma50 != null ? (win[win.length - 1] >= hEma50 ? 1 : -1) : 0;
    const trendSim = curAboveEma50 === hAboveEma50 ? 1 : 0.35;

    const shapeSim = ((corr + 1) / 2) * 0.75 + ((retCorr + 1) / 2) * 0.25;
    const composite = shapeSim * 0.55 + rsiSim * 0.2 + macdSim * 0.15 + trendSim * 0.1;
    scored.push({ endIdx, score: composite, priceCorr: corr });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function pickNonOverlapping<T extends { endIdx: number }>(
  scored: T[],
  maxCount: number,
  minGap: number,
): T[] {
  const chosen: T[] = [];
  for (const cand of scored) {
    if (chosen.length >= maxCount) break;
    if (chosen.some((c) => Math.abs(c.endIdx - cand.endIdx) < minGap)) continue;
    chosen.push(cand);
  }
  return chosen;
}

function buildMatchRecords(args: {
  chosen: Array<{ endIdx: number; score: number; priceCorr: number }>;
  confirmed: CandleBar[];
  closes: number[];
  rsiSeries: Array<number | null>;
  macdHistSeries: Array<number | null>;
  atrPct: number;
  windowBars: number;
  horizon: number;
}): HistoricalPatternMatch[] {
  const { chosen, confirmed, closes, rsiSeries, macdHistSeries, atrPct, windowBars, horizon } = args;
  const sideThreshold = Math.max(0.5, atrPct * 0.45);
  return chosen.map((c) => {
    const startIdx = c.endIdx - windowBars + 1;
    const refClose = closes[c.endIdx];
    const forwardPathPct: number[] = [];
    let maxUp = 0;
    let maxDown = 0;
    for (let s = 1; s <= horizon; s++) {
      const fb = confirmed[c.endIdx + s];
      const pctClose = ((fb.close - refClose) / refClose) * 100;
      const pctHigh = ((fb.high - refClose) / refClose) * 100;
      const pctLow = ((fb.low - refClose) / refClose) * 100;
      forwardPathPct.push(round2(pctClose));
      if (pctHigh > maxUp) maxUp = pctHigh;
      if (pctLow < maxDown) maxDown = pctLow;
    }
    const ret20 = forwardPathPct[forwardPathPct.length - 1] ?? 0;
    const outcome: HistoricalPatternMatch["outcome"] =
      ret20 >= sideThreshold ? "bullish" : ret20 <= -sideThreshold ? "bearish" : "sideways";
    const mh = macdHistSeries[c.endIdx];
    return {
      startDate: confirmed[startIdx].date,
      endDate: confirmed[c.endIdx].date,
      similarityPct: Math.round(c.score * 1000) / 10,
      priceCorrPct: Math.round(Math.max(0, c.priceCorr) * 1000) / 10,
      rsiAtMatch: rsiSeries[c.endIdx] != null ? Math.round((rsiSeries[c.endIdx] as number) * 10) / 10 : null,
      macdHistAtMatch: mh != null ? Math.round(mh * 10_000) / 10_000 : null,
      macdState: mh == null ? "neutral" : mh > 0 ? "bullish" : mh < 0 ? "bearish" : "neutral",
      return20Pct: round2(ret20),
      maxFavorablePct: round2(Math.max(0, maxUp)),
      maxAdversePct: round2(Math.min(0, maxDown)),
      outcome,
      isOutlier: false,
      forwardPathPct,
    };
  });
}

/**
 * Fast, look-ahead-free walk-forward check of the analog method on this symbol's own history.
 * Evaluates up to 36 evenly spaced past dates (using strictly earlier bars for each test point)
 * and compares directional hit rate against the symbol's unconditional 20-candle base rate.
 */
function runAnalogWalkForward(args: {
  confirmed: CandleBar[];
  closes: number[];
  rsiSeries: Array<number | null>;
  macdHistSeries: Array<number | null>;
  atrSeries: Array<number | null>;
  ema50Series: Array<number | null>;
  windowBars: number;
  horizon: number;
  kAnalogs: number;
}): WalkForwardValidationSummary {
  const { confirmed, closes, rsiSeries, macdHistSeries, atrSeries, ema50Series, windowBars, horizon, kAnalogs } =
    args;
  const n = confirmed.length;
  const firstTestIdx = Math.max(Math.floor(n * 0.45), windowBars + horizon + 65);
  const lastTestIdx = n - horizon - 1;

  if (lastTestIdx - firstTestIdx < 20) {
    return {
      samples: 0,
      directionalCalls: 0,
      directionalHitRatePct: null,
      baseRateBullPct: null,
      naiveMajorityRatePct: null,
      edgeVsBasePct: null,
      calibrated: false,
      calibrationLabel: "Uncalibrated context — insufficient history for walk-forward check",
    };
  }

  const maxPoints = 32;
  const stride = Math.max(horizon, Math.floor((lastTestIdx - firstTestIdx) / maxPoints));
  let samples = 0;
  let bullActual = 0;
  let directionalCalls = 0;
  let directionalHits = 0;

  for (let t = firstTestIdx; t <= lastTestIdx; t += stride) {
    const realizedRet = ((closes[t + horizon] - closes[t]) / closes[t]) * 100;
    samples++;
    if (realizedRet > 0) bullActual++;

    const tAtr = Math.max(atrSeries[t] ?? closes[t] * 0.01, closes[t] * 0.0005);
    const tAtrPct = (tAtr / closes[t]) * 100;
    const scored = scoreHistoricalCandidates({
      targetIdx: t,
      closes,
      rsiSeries,
      macdHistSeries,
      atrSeries,
      ema50Series,
      windowBars,
      horizon,
    });
    const chosen = pickNonOverlapping(scored, kAnalogs, Math.max(20, windowBars));
    if (chosen.length < 3) continue;
    const matches = buildMatchRecords({
      chosen,
      confirmed,
      closes,
      rsiSeries,
      macdHistSeries,
      atrPct: tAtrPct,
      windowBars,
      horizon,
    });
    const agg = summarizeAnalogEnsemble(matches, tAtrPct);
    if (agg.bias === "buy" || agg.bias === "sell") {
      directionalCalls++;
      if ((agg.bias === "buy" && realizedRet > 0) || (agg.bias === "sell" && realizedRet < 0)) {
        directionalHits++;
      }
    }
  }

  const baseRateBullPct = samples > 0 ? Math.round((bullActual / samples) * 1000) / 10 : null;
  const naiveMajorityRatePct =
    baseRateBullPct != null ? Math.round(Math.max(baseRateBullPct, 100 - baseRateBullPct) * 10) / 10 : null;
  const directionalHitRatePct =
    directionalCalls >= 4 ? Math.round((directionalHits / directionalCalls) * 1000) / 10 : null;
  const edgeVsBasePct =
    directionalHitRatePct != null && naiveMajorityRatePct != null
      ? Math.round((directionalHitRatePct - naiveMajorityRatePct) * 10) / 10
      : null;
  const belowBaseRate = edgeVsBasePct != null && edgeVsBasePct < 0;

  return {
    samples,
    directionalCalls,
    directionalHitRatePct,
    baseRateBullPct,
    naiveMajorityRatePct,
    edgeVsBasePct,
    belowBaseRate,
    calibrated: false,
    calibrationLabel: belowBaseRate
      ? `below base rate — context only (walk-forward ${directionalHitRatePct?.toFixed(1)}% vs base ${naiveMajorityRatePct?.toFixed(1)}%)`
      : "Uncalibrated context — analog split reflects similarity-weighted past matches, not a calibrated trading probability",
  };
}

/**
 * Pure computational core for 5-year historical pattern matching + 20-candle projection
 * (also directly unit-testable with synthetic or real CandleBar arrays).
 */
export function computeHistoricalPatternAnalysis(args: {
  symbol: string;
  market: MarketKind;
  bars: CandleBar[];
  quote: MarketQuote | null;
  historySource: string;
  timeframe?: string;
  windowBars?: number;
  forecastHorizonBars?: number;
  targetYears?: number;
  now?: Date;
}): HistoricalPatternReport {
  const timeframe = args.timeframe ?? "1d";
  const windowBars = Math.max(12, Math.min(30, args.windowBars ?? 20));
  const horizon = Math.max(10, Math.min(30, args.forecastHorizonBars ?? 20));
  const targetYears = Math.max(1, Math.min(10, args.targetYears ?? 5));
  const now = args.now ?? new Date();
  const clock = marketClock(args.market, now);

  const rawConfirmed = args.bars
    .filter((b) => !b.partial && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => (a.ts ?? Date.parse(a.date)) - (b.ts ?? Date.parse(b.date)));

  // Enforce honest calendar window: trim bars older than `targetYears` before the latest bar
  const latestBarTs = rawConfirmed.length
    ? rawConfirmed[rawConfirmed.length - 1].ts ?? Date.parse(rawConfirmed[rawConfirmed.length - 1].date)
    : now.getTime();
  const cutoffTs =
    Number.isFinite(latestBarTs) ? latestBarTs - targetYears * 365.25 * 86_400_000 : 0;
  const windowed = rawConfirmed.filter((b) => {
    const t = b.ts ?? Date.parse(b.date);
    return !Number.isFinite(t) || t >= cutoffTs;
  });
  const confirmed = windowed.length >= windowBars + horizon + 30 ? windowed : rawConfirmed;

  if (confirmed.length < windowBars + horizon + 30) {
    throw new Error(
      `Insufficient historical bars for ${args.symbol} (${confirmed.length} bars loaded; need at least ${windowBars + horizon + 30})`,
    );
  }

  const closes = confirmed.map((b) => b.close);
  const lastIdx = confirmed.length - 1;
  const lastBar = confirmed[lastIdx];
  const lastBarTs = lastBar.ts ?? (Number.isFinite(Date.parse(lastBar.date)) ? Date.parse(lastBar.date) : null);

  const gate = evaluateFreshnessGate({
    market: args.market,
    quote: args.quote,
    lastBarTs,
    cacheComputedAtMs: now.getTime(),
    now,
  });

  const hasLiveQuote = !gate.anchoredToBarClose;
  const currentPrice = hasLiveQuote ? (args.quote as MarketQuote).price : lastBar.close;
  const quoteSource = hasLiveQuote
    ? (args.quote?.source ?? "live")
    : `${args.historySource} (bar close)`;
  const quoteAsOf = gate.quoteAsOf ?? gate.barCloseAsOf;
  const quoteAgeSec = gate.quoteAgeSec;
  const quoteCached = Boolean(args.quote?.cached);
  const anchoredToBarClose = gate.anchoredToBarClose;
  const marketClosed = !gate.marketOpen;
  const stale = gate.stale;
  const staleReason = gate.reason;

  // Full-window indicator series
  const rsiSeries = rsi(closes, 14);
  const macdSeries = macd(closes, 12, 26, 9);
  const atrSeries = atr(confirmed, 14);
  const ema20Series = ema(closes, 20);
  const ema50Series = ema(closes, 50);
  const ema200Series = ema(closes, 200);

  const rsiNow = rsiSeries[lastIdx];
  const macdNow = macdSeries.macd[lastIdx];
  const macdSigNow = macdSeries.signal[lastIdx];
  const macdHistNow = macdSeries.hist[lastIdx];
  const macdHistPrev = macdSeries.hist[lastIdx - 1];
  // Anchor ATR% strictly to confirmed lastBar.close so analog matching & winsorized projection %
  // are 100% deterministic and never drift (+0.92% vs +0.93%) across live tick refreshes!
  const atrNow = Math.max(atrSeries[lastIdx] ?? lastBar.close * 0.01, lastBar.close * 0.0005);
  const atrPct = (atrNow / lastBar.close) * 100;
  const ema20Now = ema20Series[lastIdx];
  const ema50Now = ema50Series[lastIdx];
  const ema200Now = ema200Series[lastIdx];

  const rsiState: HistoricalPatternReport["indicators"]["rsiState"] =
    rsiNow == null
      ? "neutral"
      : rsiNow >= 70
        ? "overbought"
        : rsiNow <= 30
          ? "oversold"
          : rsiNow >= 55
            ? "bullish"
            : rsiNow <= 45
              ? "bearish"
              : "neutral";

  const macdState: HistoricalPatternReport["indicators"]["macdState"] =
    macdHistNow == null
      ? "neutral"
      : macdHistPrev != null && macdHistPrev <= 0 && macdHistNow > 0
        ? "bullish_cross"
        : macdHistPrev != null && macdHistPrev >= 0 && macdHistNow < 0
          ? "bearish_cross"
          : macdHistNow > 0
            ? "bullish"
            : macdHistNow < 0
              ? "bearish"
              : "neutral";

  // Actual history span metadata
  const firstTs = confirmed[0].ts ?? Date.parse(confirmed[0].date);
  const lastTs = confirmed[lastIdx].ts ?? Date.parse(confirmed[lastIdx].date);
  const yearsCovered =
    Number.isFinite(firstTs) && Number.isFinite(lastTs) && lastTs > firstTs
      ? Math.round(((lastTs - firstTs) / (365.25 * 86_400_000)) * 10) / 10
      : Math.round((confirmed.length / (args.market === "crypto" ? 365 : 252)) * 10) / 10;
  const isShortHistory = yearsCovered < targetYears - 0.5;
  const windowLabel = isShortHistory
    ? `${yearsCovered.toFixed(1)}y History (${confirmed.length} daily candles — <${targetYears}y reduced confidence)`
    : `${yearsCovered.toFixed(1)}y Window (${confirmed.length} daily candles)`;
  const confidenceNote = isShortHistory
    ? `Only ${yearsCovered.toFixed(1)} years (${confirmed.length} candles) returned from ${args.historySource} (<${targetYears}y target). Analog sample size is narrower — treat with reduced confidence.`
    : null;
  const backtestAlignmentNote =
    "Pattern Analog trims daily history to a true 5-calendar-year span (~1,260 trading bars for equities/FX, ~1,826 for 24/7 crypto); Backtest caps at 1,500 bars for interactive speed.";

  // Price percentile within analyzed window
  let windowLow = Infinity;
  let windowHigh = -Infinity;
  for (const b of confirmed) {
    if (b.low < windowLow) windowLow = b.low;
    if (b.high > windowHigh) windowHigh = b.high;
  }
  const priceRange = Math.max(windowHigh - windowLow, 1e-9);
  const pricePctRank = Math.max(
    0,
    Math.min(100, Math.round(((currentPrice - windowLow) / priceRange) * 100)),
  );
  const pricePercentile = {
    pct: pricePctRank,
    windowLow: roundPrice(args.market, args.symbol, windowLow),
    windowHigh: roundPrice(args.market, args.symbol, windowHigh),
    label: `${pricePctRank}th percentile of ${yearsCovered.toFixed(1)}y range (${roundPrice(args.market, args.symbol, windowLow)} – ${roundPrice(args.market, args.symbol, windowHigh)})`,
  };

  // Key S&R levels combining tactical (last 200 bars) & full-window pivots
  const tolPct = args.market === "forex" ? 0.35 : args.market === "crypto" ? 1.4 : 0.9;
  const tacticalLevels = findLevels(confirmed.slice(-200), 3, 3, tolPct);
  const macroLevels = findLevels(confirmed, 7, 7, tolPct * 1.4);
  const mergedRaw = [...tacticalLevels, ...macroLevels];
  const nearby = levelsAround(mergedRaw, currentPrice);
  const keyLevels: PatternKeyLevel[] = nearby.map((l) => ({
    price: roundPrice(args.market, args.symbol, l.price),
    type: l.type,
    touches: l.touches,
    strength: l.strength,
    distancePct: round2(((l.price - currentPrice) / currentPrice) * 100),
  }));
  const nearestSupport =
    keyLevels
      .filter((l) => l.type === "support")
      .sort((a, b) => b.price - a.price)[0]?.price ?? null;
  const nearestResistance =
    keyLevels
      .filter((l) => l.type === "resistance")
      .sort((a, b) => a.price - b.price)[0]?.price ?? null;

  const supportNote =
    nearestSupport == null
      ? pricePctRank <= 12
        ? `Near ${yearsCovered.toFixed(1)}y low (${pricePctRank}th pct) — no lower swing pivot in window`
        : `No validated swing support pivot detected below current price in ${yearsCovered.toFixed(1)}y window`
      : null;
  const resistanceNote =
    nearestResistance == null
      ? pricePctRank >= 88
        ? `Near ${yearsCovered.toFixed(1)}y high (${pricePctRank}th pct) — no higher swing pivot in window`
        : `No validated swing resistance pivot detected above current price in ${yearsCovered.toFixed(1)}y window`
      : null;

  // Score all historical candidates & pick non-overlapping sets for sensitivity (k=5, 10, 15)
  const scored = scoreHistoricalCandidates({
    targetIdx: lastIdx,
    closes,
    rsiSeries,
    macdHistSeries: macdSeries.hist,
    atrSeries,
    ema50Series,
    windowBars,
    horizon,
  });

  const minGap = Math.max(20, windowBars);
  const top15Raw = pickNonOverlapping(scored, 15, minGap);
  const top15Matches = buildMatchRecords({
    chosen: top15Raw,
    confirmed,
    closes,
    rsiSeries,
    macdHistSeries: macdSeries.hist,
    atrPct,
    windowBars,
    horizon,
  });

  // Primary ensemble uses Top 10 (dramatically less outlier-sensitive than Top 5!)
  const primaryK = 10;
  const matches = top15Matches.slice(0, primaryK);
  const ensemble = summarizeAnalogEnsemble(matches, atrPct);

  // Flag outliers cleanly on each match record
  for (let i = 0; i < matches.length; i++) {
    matches[i].isOutlier = ensemble.outlierIndices.has(i);
  }

  // Sensitivity across k = 5, 10, 15
  const sensitivity: AnalogSensitivityPoint[] = [5, 10, 15].map((k) => {
    const sub = top15Matches.slice(0, k);
    const s = summarizeAnalogEnsemble(sub, atrPct);
    return {
      k,
      actualCount: sub.length,
      expectedReturnPct: s.expectedReturnPct,
      bullishPct: s.bullishPct,
      bearishPct: s.bearishPct,
      sidewaysPct: s.sidewaysPct,
      bias: s.bias,
    };
  });

  // Build 20-candle projection path using the SAME IQR-winsorized weighting as expectedReturnPct
  const weights = matches.map((m) => Math.max(0.1, m.similarityPct / 100) ** 2);
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const path: ForecastPoint[] = [];
  for (let step = 1; step <= horizon; step++) {
    const stepVals = matches.map((m) => m.forwardPathPct[step - 1] ?? 0);
    const sortedVals = [...stepVals].sort((a, b) => a - b);
    const sq1 = quantile(sortedVals, 0.25);
    const sq3 = quantile(sortedVals, 0.75);
    const sIqr = Math.max(sq3 - sq1, Math.max(0.8, atrPct * Math.sqrt(step / horizon) * 1.5));
    const sLow = sq1 - 1.5 * sIqr;
    const sHigh = sq3 + 1.5 * sIqr;

    const weightedPct = matches.length
      ? matches.reduce((acc, m, idx) => {
          const rawVal = m.forwardPathPct[step - 1] ?? 0;
          const clamped = Math.max(sLow, Math.min(sHigh, rawVal));
          return acc + clamped * weights[idx];
        }, 0) / totalW
      : 0;

    // Ensure final step matches ensemble.expectedReturnPct identically
    const stepPct = step === horizon ? ensemble.expectedReturnPct : round2(weightedPct);
    const lowPct = sortedVals.length ? quantile(sortedVals, 0.25) : -atrPct;
    const highPct = sortedVals.length ? quantile(sortedVals, 0.75) : atrPct;
    path.push({
      step,
      expectedPct: stepPct,
      projectedPrice: roundPrice(args.market, args.symbol, currentPrice * (1 + stepPct / 100)),
      lowBandPrice: roundPrice(args.market, args.symbol, currentPrice * (1 + lowPct / 100)),
      highBandPrice: roundPrice(args.market, args.symbol, currentPrice * (1 + highPct / 100)),
    });
  }

  const expectedReturnPct = roundProjectionPct(ensemble.expectedReturnPct);
  const expectedTargetPrice = path[path.length - 1]?.projectedPrice ?? currentPrice;

  // Excursion statistics: BOTH median (typical) AND absolute extreme across analogs
  const maxUps = matches.map((m) => Math.max(0, m.maxFavorablePct)).sort((a, b) => a - b);
  const maxDowns = matches.map((m) => Math.abs(m.maxAdversePct)).sort((a, b) => a - b);
  const medianMaxUpPct = maxUps.length ? round2(quantile(maxUps, 0.5)) : round2(atrPct * 1.8);
  const medianMaxDownPct = maxDowns.length ? round2(quantile(maxDowns, 0.5)) : round2(atrPct * 1.8);
  const extremeMaxUpPct = maxUps.length ? round2(maxUps[maxUps.length - 1]) : medianMaxUpPct;
  const extremeMaxDownPct = maxDowns.length ? round2(maxDowns[maxDowns.length - 1]) : medianMaxDownPct;

  const bias = ensemble.bias;

  // Check live RSI/MACD momentum alignment (informational only — never overrides coherent bias)
  const macdBull = (macdHistNow ?? 0) > 0;
  const macdBear = (macdHistNow ?? 0) < 0;
  let momentumAlignment: "confirming" | "diverging" | "neutral" = "neutral";
  let momentumNote = "RSI(14) & MACD(12,26,9) are neutral.";
  if (bias === "buy") {
    if (rsiNow != null && rsiNow >= 70) {
      momentumAlignment = "diverging";
      momentumNote = `Caution: RSI(14) is overbought (${rsiNow.toFixed(1)}) against a bullish analog projection.`;
    } else if (macdBull && (rsiNow == null || rsiNow >= 45)) {
      momentumAlignment = "confirming";
      momentumNote = "Live MACD & RSI confirm the bullish analog projection.";
    } else if (macdBear) {
      momentumAlignment = "diverging";
      momentumNote = "Live MACD histogram is still negative while analogs lean bullish.";
    }
  } else if (bias === "sell") {
    if (rsiNow != null && rsiNow <= 30) {
      momentumAlignment = "diverging";
      momentumNote = `Caution: RSI(14) is oversold (${rsiNow.toFixed(1)}) against a bearish analog projection.`;
    } else if (macdBear && (rsiNow == null || rsiNow <= 55)) {
      momentumAlignment = "confirming";
      momentumNote = "Live MACD & RSI confirm the bearish analog projection.";
    } else if (macdBull) {
      momentumAlignment = "diverging";
      momentumNote = "Live MACD histogram is still positive while analogs lean bearish.";
    }
  } else {
    momentumNote = `RSI(14) ${rsiNow != null ? rsiNow.toFixed(1) : "n/a"} (${rsiState}) · MACD ${macdState.replace("_", " ")} — no directional analog consensus.`;
  }

  // Derive Trade Plan strictly from projection + key S/R; NEVER output exact levels when stale, closed, or WAIT!
  const tradePlan = buildPatternTradePlan({
    market: args.market,
    symbol: args.symbol,
    currentPrice,
    expectedTargetPrice,
    expectedReturnPct,
    bias,
    biasDerivation: ensemble.derivation,
    atrNow,
    medianMaxUpPct,
    medianMaxDownPct,
    nearestSupport,
    nearestResistance,
    matches,
    gate,
  });

  const patternLabel = classifyPattern({
    closes,
    rsiNow,
    macdHistNow,
    ema20Now,
    ema50Now,
    nearestSupport,
    nearestResistance,
    price: currentPrice,
  });

  const walkForward = runAnalogWalkForward({
    confirmed,
    closes,
    rsiSeries,
    macdHistSeries: macdSeries.hist,
    atrSeries,
    ema50Series,
    windowBars,
    horizon,
    kAnalogs: Math.min(primaryK, Math.max(5, matches.length)),
  });

  const outlierCount = matches.filter((m) => m.isOutlier).length;
  const outlierDisclosure = ensemble.outlierDampened
    ? `${outlierCount} outlier analog${outlierCount === 1 ? "" : "s"} dampened via IQR winsorization (raw weighted mean ${formatProjectionPct(ensemble.rawExpectedReturnPct)} → winsorized ${formatProjectionPct(expectedReturnPct)}).`
    : outlierCount > 0
      ? `${outlierCount} analog${outlierCount === 1 ? "" : "s"} flagged outside the 1.5× IQR fence.`
      : null;

  const topMatch = matches[0];
  const biasWord = bias === "buy" ? "Bullish" : bias === "sell" ? "Bearish" : "Neutral / Wait";
  const headline = `${args.symbol} Historical Pattern Analog (${yearsCovered.toFixed(1)}y · ${confirmed.length} bars): ${biasWord} (${formatProjectionPct(expectedReturnPct)} projected over ${horizon} candles)`;
  const patternSummary = `Compared the last ${windowBars} daily candles against ${confirmed.length} confirmed bars (${yearsCovered.toFixed(1)} years, ${confirmed[0].date} to ${confirmed[lastIdx].date}). Current structure: "${patternLabel}" at the ${pricePercentile.label}.`;
  const indicatorSummary = `RSI(14) is ${rsiNow != null ? rsiNow.toFixed(1) : "n/a"} (${rsiState}), MACD histogram is ${macdHistNow != null ? (macdHistNow >= 0 ? "+" : "") + macdHistNow.toFixed(4) : "n/a"} (${macdState.replace("_", " ")}), ATR(14) is ${roundPrice(args.market, args.symbol, atrNow)} (${atrPct.toFixed(2)}%). Support: ${nearestSupport ?? supportNote} · Resistance: ${nearestResistance ?? resistanceNote}.`;
  const analogSummary = matches.length
    ? `Selected top ${matches.length} non-overlapping analogs (best match: ${topMatch.startDate}–${topMatch.endDate}, ${topMatch.similarityPct}% composite similarity, realized ${formatProjectionPct(topMatch.return20Pct)} over 20 candles). Similarity-weighted split (uncalibrated context): Bull ${ensemble.bullishPct}%, Bear ${ensemble.bearishPct}%, Flat ${ensemble.sidewaysPct}%.`
    : "No high-correlation historical analogs found in the available window.";
  const forecastSummary = `${ensemble.derivation} Winsorized 20-candle projection targets ${expectedTargetPrice} (${formatProjectionPct(expectedReturnPct)}). Median 20-candle excursions across analogs: +${medianMaxUpPct.toFixed(2)}% upside / -${medianMaxDownPct.toFixed(2)}% downside (extremes: +${extremeMaxUpPct.toFixed(2)}% / -${extremeMaxDownPct.toFixed(2)}%).`;
  const riskNote = tradePlan.tradeable
    ? `Projection & S/R ${tradePlan.direction.toUpperCase()} setup — Entry ${tradePlan.entry}, SL ${tradePlan.stopLoss} (-${tradePlan.slDistancePct}% / ${tradePlan.stopAtr}× ATR), TP ${tradePlan.takeProfit} (+${tradePlan.tpDistancePct}% / ${tradePlan.riskReward}R). ${tradePlan.reachabilityNote}`
    : `No actionable levels: ${tradePlan.blockedReason} ${tradePlan.changeVerdictCondition ?? ""}`.trim();

  return {
    symbol: args.symbol,
    market: args.market,
    timeframe,
    analyzedAt: now.toISOString(),
    currentPrice: roundPrice(args.market, args.symbol, currentPrice),
    quoteSource,
    quoteAsOf,
    quoteAgeSec,
    quoteCached,
    anchoredToBarClose,
    barCloseAgeSec: gate.barCloseAgeSec,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    marketOpen: !marketClosed,
    stale,
    staleReason,
    freshnessGate: gate,
    history: {
      barsAnalyzed: confirmed.length,
      yearsCovered,
      targetYears,
      isShortHistory,
      windowLabel,
      confidenceLevel: isShortHistory ? "reduced" : "standard",
      confidenceNote,
      backtestAlignmentNote,
      fromDate: confirmed[0].date,
      toDate: confirmed[lastIdx].date,
      source: args.historySource,
      windowBars,
      forecastHorizonBars: horizon,
    },
    indicators: {
      rsi14: rsiNow != null ? Math.round(rsiNow * 10) / 10 : null,
      rsiState,
      macd: macdNow != null ? Math.round(macdNow * 10_000) / 10_000 : null,
      macdSignal: macdSigNow != null ? Math.round(macdSigNow * 10_000) / 10_000 : null,
      macdHist: macdHistNow != null ? Math.round(macdHistNow * 10_000) / 10_000 : null,
      macdState,
      atr14: roundPrice(args.market, args.symbol, atrNow),
      atrPct: round2(atrPct),
      ema20: ema20Now != null ? roundPrice(args.market, args.symbol, ema20Now) : null,
      ema50: ema50Now != null ? roundPrice(args.market, args.symbol, ema50Now) : null,
      ema200: ema200Now != null ? roundPrice(args.market, args.symbol, ema200Now) : null,
      patternLabel,
    },
    keyLevels,
    nearestSupport,
    nearestResistance,
    supportNote,
    resistanceNote,
    recentCloses: confirmed.slice(-windowBars).map((b) => ({
      date: b.date,
      close: roundPrice(args.market, args.symbol, b.close),
    })),
    matches,
    forecast: {
      horizonBars: horizon,
      bias,
      biasDerivation: ensemble.derivation,
      momentumAlignment,
      momentumNote,
      bullishProbPct: ensemble.bullishPct,
      bearishProbPct: ensemble.bearishPct,
      sidewaysProbPct: ensemble.sidewaysPct,
      expectedReturnPct,
      rawExpectedReturnPct: ensemble.rawExpectedReturnPct,
      outlierDampened: ensemble.outlierDampened,
      expectedTargetPrice,
      medianMaxUpPct,
      medianMaxDownPct,
      extremeMaxUpPct,
      extremeMaxDownPct,
      path,
    },
    tradePlan,
    methodology: {
      similarityFormula:
        "55% price shape & return Pearson correlation (z-normalized) + 20% RSI(14) level & 5-bar slope + 15% ATR-normalized MACD histogram polarity & magnitude + 10% EMA50 trend alignment",
      weightingRule:
        "Squared similarity weights with 1.5× IQR outlier winsorization across top non-overlapping analogs (min 20-bar spacing); no recency decay, macro regime filter, or seasonality adjustment applied",
      analogCountUsed: matches.length,
      totalCandidatesScanned: scored.length,
      sensitivity,
      pricePercentile,
      outlierDisclosure,
      walkForward,
    },
    gradeImpact: {
      affectsGrade: false,
      label: "Context only — does not affect A–D grades",
      detail:
        "A–D grades in Scanner, Deep MTF, Agent, and Ledger are computed strictly by the multi-factor technical and cost-edge engine. Use this historical analog analysis as macro context only.",
    },
    report: {
      headline,
      patternSummary,
      indicatorSummary,
      analogSummary,
      forecastSummary,
      riskNote,
    },
  };
}

export const PATTERN_CONFIRMATION_METHOD_NOTE =
  "5Y confirmation context (4H/1D only) — requires matching directional bias, |20-candle projection| ≥ 0.25%, fresh live quote, and open market. Context only: does not affect A–D grades, quality score, edge, or trade eligibility until confirmed signals outperform on 100+ resolved shadow-logged signals.";

export function extractPatternVerdict(
  report: HistoricalPatternReport,
  meta?: { cached?: boolean; cacheAgeSec?: number; computedAt?: string },
): Pattern5yVerdict {
  const computedAt = meta?.computedAt ?? report.cacheComputedAt ?? report.analyzedAt;
  const computedMs = Date.parse(computedAt);
  const cacheAgeSec =
    meta?.cacheAgeSec ??
    report.cacheAgeSec ??
    (Number.isFinite(computedMs) ? Math.max(0, Math.round((Date.now() - computedMs) / 1000)) : 0);
  const roundedProj = roundProjectionPct(report.forecast.expectedReturnPct);
  const gate: FreshnessGateResult = {
    ...report.freshnessGate,
    cacheAgeSec,
  };
  return {
    symbol: report.symbol,
    market: report.market,
    bias: report.forecast.bias,
    bullishPct: report.forecast.bullishProbPct,
    bearishPct: report.forecast.bearishProbPct,
    sidewaysPct: report.forecast.sidewaysProbPct,
    expectedReturnPct: roundedProj,
    k: report.methodology.analogCountUsed,
    yearsCovered: report.history.yearsCovered,
    barsAnalyzed: report.history.barsAnalyzed,
    windowLabel: report.history.windowLabel,
    isShortHistory: report.history.isShortHistory,
    quoteAsOf: report.quoteAsOf,
    quoteAgeSec: report.quoteAgeSec,
    quoteSource: report.quoteSource,
    quoteCached: report.quoteCached,
    anchoredToBarClose: report.anchoredToBarClose,
    barCloseAgeSec: report.barCloseAgeSec,
    marketOpen: report.marketOpen,
    stale: report.stale,
    staleReason: report.staleReason,
    computedAt,
    cached: Boolean(meta?.cached ?? report.patternCached ?? false),
    cacheAgeSec,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    biasDerivation: report.forecast.biasDerivation,
    gateVersion: PATTERN_5Y_GATE_VERSION,
    freshnessGate: gate,
    walkForwardHitRatePct: report.methodology.walkForward.directionalHitRatePct,
    baseRatePct: report.methodology.walkForward.naiveMajorityRatePct,
    edgeVsBasePct: report.methodology.walkForward.edgeVsBasePct,
    belowBaseRate: Boolean(report.methodology.walkForward.belowBaseRate),
  };
}

/**
 * Single shared agreement rule used by Scanner, Agent, Deep MTF, and Shadow Log.
 * - Market closed / stale live quote: ALWAYS "stale" ("5Y: Stale/Closed — no confirmation" on 4H/1D; context text only on 15M/1H).
 * - Confirmed: 4H/1D signal direction matches directional 5Y bias, projection sign matches with |proj| >= 0.25%, fresh live quote, market open.
 * - Contradicts: 4H/1D signal direction opposes directional 5Y bias with |proj| >= 0.25%, fresh live quote, market open.
 * - 15M/1H: plain context text only (never a confirmation, contradiction, or stale badge button).
 */
export function evaluatePatternAgreement(args: {
  direction: "buy" | "sell" | "neutral";
  timeframe: string;
  verdict: Pattern5yVerdict | null;
  signalStale?: boolean;
  signalMarketOpen?: boolean;
  computing?: boolean;
}): Pattern5yConfirmation {
  const tf = String(args.timeframe ?? "").toLowerCase();
  const timeframeEligible = PATTERN_CONFIRMATION_TIMEFRAMES.has(tf);
  const v = args.verdict;

  if (args.computing && !v) {
    return {
      state: "computing",
      rawState: "computing",
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible ? "5Y: computing…" : "5Y context: computing…",
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: null,
      verdict: null,
    };
  }

  const isClosed = (v ? !v.marketOpen : false) || args.signalMarketOpen === false;
  const isStale = Boolean(v?.stale) || Boolean(args.signalStale) || isClosed;

  if (isStale) {
    const gate: FreshnessGateResult | null = v?.freshnessGate
      ? {
          ...v.freshnessGate,
          stale: true,
          marketOpen: !isClosed,
          status: isClosed ? "market_closed" : v.freshnessGate.status === "fresh" ? "quote_stale" : v.freshnessGate.status,
          failedInput: isClosed
            ? "market_closed"
            : v.freshnessGate.failedInput ?? "quote_stale",
          reason:
            v.freshnessGate.reason ??
            (isClosed
              ? "Market closed — session closed"
              : "Signal live quote is stale"),
        }
      : null;
    return {
      state: "stale",
      rawState: "stale",
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible
        ? "5Y: Stale/Closed — no confirmation"
        : "5Y context: Stale/Closed — no confirmation",
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: gate,
      verdict: v,
    };
  }

  if (!v) {
    return {
      state: "neutral",
      rawState: "neutral",
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible ? "5Y: unavailable" : "5Y context: unavailable",
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: null,
      verdict: null,
    };
  }

  const proj = roundProjectionPct(v.expectedReturnPct);
  const projText = formatProjectionPct(proj);
  const yearsText = `${v.yearsCovered.toFixed(1)}y`;
  const isBull5y = v.bias === "buy" && proj >= PATTERN_MIN_PROJECTION_PCT;
  const isBear5y = v.bias === "sell" && proj <= -PATTERN_MIN_PROJECTION_PCT;
  const biasWord = isBull5y ? "Bullish" : isBear5y ? "Bearish" : "Neutral";
  const domPct = isBull5y
    ? v.bullishPct
    : isBear5y
      ? v.bearishPct
      : Math.max(v.sidewaysPct, v.bullishPct, v.bearishPct);

  let rawState: Pattern5yAgreementState = "neutral";
  if (args.direction === "buy") {
    if (isBull5y) rawState = "confirmed";
    else if (isBear5y) rawState = "contradicts";
  } else if (args.direction === "sell") {
    if (isBear5y) rawState = "confirmed";
    else if (isBull5y) rawState = "contradicts";
  }

  const belowBaseRate = Boolean(v.belowBaseRate || (v.edgeVsBasePct != null && v.edgeVsBasePct < 0));
  const belowBaseRateLabel = belowBaseRate ? "below base rate — context only" : null;
  const baseRateSuffix = belowBaseRate ? " · below base rate — context only" : "";

  if (!timeframeEligible) {
    // 15m/1h/30m: plain 5Y context text only, never a confirmation/contradiction badge
    const contextText =
      (biasWord === "Neutral"
        ? `5Y context (${yearsText}): Neutral (${v.bullishPct}B/${v.bearishPct}S/${v.sidewaysPct}F · proj ${projText})`
        : `5Y context (${yearsText}): ${biasWord} ${domPct}% · proj ${projText}`) + baseRateSuffix;
    return {
      state: "neutral",
      rawState,
      timeframeEligible: false,
      badgeLabel: null,
      contextText,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: v.freshnessGate,
      belowBaseRate,
      belowBaseRateLabel,
      verdict: v,
    };
  }

  if (rawState === "confirmed") {
    const dirLabel = args.direction.toUpperCase();
    return {
      state: "confirmed",
      rawState: "confirmed",
      timeframeEligible: true,
      badgeLabel: `5Y ✓ Confirms ${dirLabel} · ${biasWord} ${domPct}% · proj ${projText} · ${yearsText}${baseRateSuffix}`,
      contextText: `5Y confirms ${dirLabel}: ${biasWord} ${domPct}%, proj ${projText}, k=${v.k}, ${yearsText}${baseRateSuffix}`,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: v.freshnessGate,
      belowBaseRate,
      belowBaseRateLabel,
      verdict: v,
    };
  }

  if (rawState === "contradicts") {
    return {
      state: "contradicts",
      rawState: "contradicts",
      timeframeEligible: true,
      badgeLabel: `5Y ⚠ Contradicts · ${biasWord} ${domPct}% · proj ${projText} · ${yearsText}${baseRateSuffix}`,
      contextText: `5Y contradicts ${args.direction.toUpperCase()}: ${biasWord} ${domPct}%, proj ${projText}, k=${v.k}, ${yearsText}${baseRateSuffix}`,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
      gateVersion: PATTERN_5Y_GATE_VERSION,
      freshnessGate: v.freshnessGate,
      belowBaseRate,
      belowBaseRateLabel,
      verdict: v,
    };
  }

  return {
    state: "neutral",
    rawState: "neutral",
    timeframeEligible: true,
    badgeLabel: null,
    contextText: `5Y: Neutral (${v.bullishPct}B/${v.bearishPct}S/${v.sidewaysPct}F · proj ${projText} · ${yearsText})${baseRateSuffix}`,
    methodNote: PATTERN_CONFIRMATION_METHOD_NOTE,
    gateVersion: PATTERN_5Y_GATE_VERSION,
    freshnessGate: v.freshnessGate,
    belowBaseRate,
    belowBaseRateLabel,
    verdict: v,
  };
}

// --- Shared per-symbol 5Y pattern cache (one source of truth across Scanner, Agent, Deep MTF) ---
interface CachedPatternEntry {
  report: HistoricalPatternReport;
  lastQuote: MarketQuote | null;
  lastBarTs: number | null;
  lastBarClose: number;
  computedAtMs: number;
  expiresAtMs: number;
}

const patternCache = new Map<string, CachedPatternEntry>();
const inflightPattern = new Map<string, Promise<HistoricalPatternReport>>();

export function clearPatternCache(): void {
  patternCache.clear();
  inflightPattern.clear();
}

function patternCacheKey(canonical: string, windowBars: number, horizon: number): string {
  return `${canonical.toUpperCase()}|${windowBars}|${horizon}`;
}

async function fetchLiveQuoteForPattern(canonical: string): Promise<MarketQuote | null> {
  // Reuse the 20s gateway quote cache first (zero duplicate upstream requests after scanWide / deepAnalysis)
  const cachedOrLive = await getQuote(canonical, { fresh: false }).catch(() => null);
  if (
    cachedOrLive &&
    !cachedOrLive.stale &&
    !/bar close/i.test(cachedOrLive.source ?? "") &&
    cachedOrLive.price > 0
  ) {
    return cachedOrLive;
  }
  if (cachedOrLive?.marketOpen === false) {
    return cachedOrLive;
  }
  // Retry once with fresh: true when cached quote is missing, stale, or bar-close fallback while market is open
  const freshRetry = await getQuote(canonical, { fresh: true }).catch(() => null);
  return freshRetry ?? cachedOrLive;
}

function refreshReportFreshness(
  entry: CachedPatternEntry,
  freshQuote?: MarketQuote | null,
  now = new Date(),
): HistoricalPatternReport {
  const base = entry.report;
  // Prefer explicitly supplied live quote; otherwise use the most recent valid live quote stored on entry.
  const effectiveQuote =
    freshQuote !== undefined
      ? freshQuote
      : entry.lastQuote;

  const gate = evaluateFreshnessGate({
    market: base.market,
    quote: effectiveQuote,
    lastBarTs: entry.lastBarTs,
    cacheComputedAtMs: entry.computedAtMs,
    now,
  });

  // Update entry.lastQuote if a newer, live, fresh quote arrived (never reset computedAtMs so cacheAgeSec stays honest!)
  if (
    freshQuote &&
    !gate.anchoredToBarClose &&
    !gate.stale &&
    freshQuote.price > 0
  ) {
    entry.lastQuote = freshQuote;
  }

  const hasLiveQuote = !gate.anchoredToBarClose;
  const currentPrice = hasLiveQuote
    ? (effectiveQuote as MarketQuote).price
    : entry.lastBarClose;
  const roundedCurrentPrice = roundPrice(base.market, base.symbol, currentPrice);
  const priceChanged = Math.abs(roundedCurrentPrice - base.currentPrice) > 1e-9;

  // Re-anchor forecast path prices to current live price if needed (expectedPct values stay 100% invariant!)
  const path = priceChanged
    ? base.forecast.path.map((pt) => {
        const lowRatio = base.currentPrice > 0 ? pt.lowBandPrice / base.currentPrice : 1;
        const highRatio = base.currentPrice > 0 ? pt.highBandPrice / base.currentPrice : 1;
        return {
          ...pt,
          projectedPrice: roundPrice(base.market, base.symbol, currentPrice * (1 + pt.expectedPct / 100)),
          lowBandPrice: roundPrice(base.market, base.symbol, currentPrice * lowRatio),
          highBandPrice: roundPrice(base.market, base.symbol, currentPrice * highRatio),
        };
      })
    : base.forecast.path;
  const expectedTargetPrice = path[path.length - 1]?.projectedPrice ?? roundedCurrentPrice;

  // Always derive tradePlan cleanly from the current gate — BOTH blocks stale plans AND recovers/unblocks
  // previously-stale cached entries as soon as a fresh live quote arrives!
  const tradePlan = buildPatternTradePlan({
    market: base.market,
    symbol: base.symbol,
    currentPrice,
    expectedTargetPrice,
    expectedReturnPct: base.forecast.expectedReturnPct,
    bias: base.forecast.bias,
    biasDerivation: base.forecast.biasDerivation,
    atrNow: Math.max(base.indicators.atr14, currentPrice * 0.0005),
    medianMaxUpPct: base.forecast.medianMaxUpPct,
    medianMaxDownPct: base.forecast.medianMaxDownPct,
    nearestSupport: base.nearestSupport,
    nearestResistance: base.nearestResistance,
    matches: base.matches,
    gate,
  });

  const quoteSource = hasLiveQuote
    ? (effectiveQuote?.source ?? base.quoteSource)
    : `${base.history.source} (bar close)`;
  const quoteAsOf = gate.quoteAsOf ?? gate.barCloseAsOf;
  const riskNote = tradePlan.tradeable
    ? `Projection & S/R ${tradePlan.direction.toUpperCase()} setup — Entry ${tradePlan.entry}, SL ${tradePlan.stopLoss} (-${tradePlan.slDistancePct}% / ${tradePlan.stopAtr}× ATR), TP ${tradePlan.takeProfit} (+${tradePlan.tpDistancePct}% / ${tradePlan.riskReward}R). ${tradePlan.reachabilityNote}`
    : `No actionable levels: ${tradePlan.blockedReason} ${tradePlan.changeVerdictCondition ?? ""}`.trim();

  return {
    ...base,
    currentPrice: roundedCurrentPrice,
    quoteSource,
    quoteAsOf,
    quoteAgeSec: gate.quoteAgeSec,
    quoteCached: hasLiveQuote ? Boolean(effectiveQuote?.cached) : false,
    anchoredToBarClose: gate.anchoredToBarClose,
    barCloseAgeSec: gate.barCloseAgeSec,
    cacheAgeSec: gate.cacheAgeSec,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    cacheComputedAt: new Date(entry.computedAtMs).toISOString(),
    patternCached: true,
    marketOpen: gate.marketOpen,
    stale: gate.stale,
    staleReason: gate.reason,
    freshnessGate: gate,
    forecast: {
      ...base.forecast,
      expectedTargetPrice,
      path,
    },
    tradePlan,
    report: {
      ...base.report,
      riskNote,
    },
  };
}

/**
 * Instant, non-blocking cache read for Scanner cards (0ms).
 * Dynamically evaluates freshness strictly from the supplied live quote + marketOpen;
 * 5Y cache age (within 15m TTL) is display-only and NEVER marks a fresh quote stale.
 */
export function getCachedPatternVerdict(
  rawSymbol: string,
  options?: {
    windowBars?: number;
    forecastHorizonBars?: number;
    quote?: MarketQuote | null;
    now?: Date;
  },
): Pattern5yVerdict | null {
  const detected = detectMarket(rawSymbol);
  const w = options?.windowBars ?? 20;
  const h = options?.forecastHorizonBars ?? 20;
  const key = patternCacheKey(detected.canonical, w, h);
  const entry = patternCache.get(key);
  if (!entry || Date.now() > entry.expiresAtMs) return null;
  const refreshed = refreshReportFreshness(entry, options?.quote, options?.now ?? new Date());
  return extractPatternVerdict(refreshed, {
    cached: true,
    cacheAgeSec: refreshed.cacheAgeSec ?? 0,
    computedAt: refreshed.cacheComputedAt ?? refreshed.analyzedAt,
  });
}

export function isPatternComputing(rawSymbol: string, windowBars = 20, horizon = 20): boolean {
  const detected = detectMarket(rawSymbol);
  return inflightPattern.has(patternCacheKey(detected.canonical, windowBars, horizon));
}

/**
 * Fetch up to 5 calendar years of real daily OHLCV history + fresh quote for any symbol
 * and run the historical pattern analog + 20-candle projection engine.
 * Uses the shared per-symbol cache (15m TTL) unless forceRefresh is true, so Scanner,
 * Agent, Deep MTF, and Ledger all share one coherent 5Y verdict at the same instant.
 */
export async function analyzeHistoricalPattern(
  rawSymbol: string,
  options?: {
    windowBars?: number;
    forecastHorizonBars?: number;
    now?: Date;
    quote?: MarketQuote | null;
    forceRefresh?: boolean;
  },
): Promise<HistoricalPatternReport> {
  const detected = detectMarket(rawSymbol);
  const windowBars = options?.windowBars ?? 20;
  const horizon = options?.forecastHorizonBars ?? 20;
  const key = patternCacheKey(detected.canonical, windowBars, horizon);

  if (!options?.forceRefresh) {
    const cached = patternCache.get(key);
    if (cached && Date.now() <= cached.expiresAtMs) {
      // ALWAYS evaluate cached 5Y analogs against a current live quote (never let old cached quote age out!)
      const liveQ =
        options?.quote !== undefined
          ? options.quote
          : await fetchLiveQuoteForPattern(detected.canonical);
      return refreshReportFreshness(cached, liveQ, options?.now ?? new Date());
    }
    const existing = inflightPattern.get(key);
    if (existing) {
      const report = await existing;
      const entry = patternCache.get(key);
      if (entry) {
        const liveQ =
          options?.quote !== undefined
            ? options.quote
            : report.stale
              ? await fetchLiveQuoteForPattern(detected.canonical)
              : undefined;
        if (liveQ !== undefined) {
          return refreshReportFreshness(entry, liveQ, options?.now ?? new Date());
        }
      }
      return report;
    }
  }

  const work = (async (): Promise<HistoricalPatternReport> => {
    const targetBars = detected.market === "crypto" ? 1830 : 1300;
    const [hist, quote] = await Promise.all([
      getHistory(detected.canonical, { interval: "1d", days: targetBars, bars: targetBars }),
      options?.quote !== undefined
        ? Promise.resolve(options.quote)
        : fetchLiveQuoteForPattern(detected.canonical),
    ]);

    const confirmedBars = hist.bars.filter((b) => !b.partial && Number.isFinite(b.close) && b.close > 0);
    const lastConfirmedBar = confirmedBars[confirmedBars.length - 1] ?? hist.bars[hist.bars.length - 1];
    const lastBarTs = lastConfirmedBar?.ts ?? (lastConfirmedBar?.date ? Date.parse(lastConfirmedBar.date) : null);
    const lastBarClose = lastConfirmedBar?.close ?? quote?.price ?? 1;

    const computedAtMs = Date.now();
    const report = computeHistoricalPatternAnalysis({
      symbol: detected.canonical,
      market: detected.market,
      bars: hist.bars,
      quote,
      historySource: hist.source,
      timeframe: "1d",
      windowBars,
      forecastHorizonBars: horizon,
      targetYears: 5,
      now: options?.now,
    });
    report.cacheAgeSec = 0;
    report.cacheTtlSec = PATTERN_CACHE_TTL_SEC;
    report.cacheComputedAt = new Date(computedAtMs).toISOString();
    report.patternCached = false;

    patternCache.set(key, {
      report,
      lastQuote: quote && !/bar close/i.test(quote.source ?? "") ? quote : null,
      lastBarTs: Number.isFinite(lastBarTs) ? lastBarTs : null,
      lastBarClose,
      computedAtMs,
      expiresAtMs: computedAtMs + PATTERN_CACHE_TTL_MS,
    });
    return report;
  })().finally(() => {
    inflightPattern.delete(key);
  });

  inflightPattern.set(key, work);
  return work;
}

/**
 * Non-blocking bounded-concurrency warmer for Scanner and Agent batch runs.
 * Returns a map of canonical symbol -> Pattern5yVerdict for all symbols ready within maxWaitMs,
 * while remaining symbols continue warming in the background into the shared cache.
 */
export async function warmPatternVerdicts(
  symbols: string[],
  options?: {
    quotesBySymbol?: Map<string, MarketQuote | null>;
    maxWaitMs?: number;
    concurrency?: number;
    onResolved?: (canonical: string, verdict: Pattern5yVerdict) => void;
  },
): Promise<{
  verdicts: Map<string, Pattern5yVerdict>;
  pending: string[];
}> {
  const uniqueCanonicals = [...new Set(symbols.map((s) => detectMarket(s).canonical))];
  const verdicts = new Map<string, Pattern5yVerdict>();
  const toCompute: string[] = [];

  for (const sym of uniqueCanonicals) {
    const q = options?.quotesBySymbol?.get(sym);
    const cached = getCachedPatternVerdict(sym, { quote: q });
    // If cached exists AND either a fresh quote was provided OR the cached entry itself is fresh/closed, use it immediately.
    // If cached is missing OR had no live quote passed and was stale (e.g. from an earlier transient quote blip),
    // run through analyzeHistoricalPattern so it refreshes the live quote without recomputing 5Y bars!
    if (cached && (q !== undefined || !cached.stale || !cached.marketOpen)) {
      verdicts.set(sym, cached);
    } else {
      toCompute.push(sym);
    }
  }

  if (!toCompute.length) {
    return { verdicts, pending: [] };
  }

  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 5, toCompute.length));
  const queue = [...toCompute];

  const allDone = Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length) {
        const sym = queue.shift()!;
        try {
          const q = options?.quotesBySymbol?.get(sym);
          const report = await analyzeHistoricalPattern(sym, { quote: q });
          const verdict = extractPatternVerdict(report, {
            cached: Boolean(report.patternCached),
            cacheAgeSec: report.cacheAgeSec ?? 0,
            computedAt: report.cacheComputedAt ?? report.analyzedAt,
          });
          verdicts.set(sym, verdict);
          options?.onResolved?.(sym, verdict);
        } catch {
          // leave unresolved so scanner never crashes
        }
      }
    }),
  );

  const maxWaitMs = options?.maxWaitMs ?? 0;
  if (maxWaitMs > 0) {
    await Promise.race([
      allDone,
      new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
    ]);
  } else {
    // Fire-and-forget background warm without unhandled rejection
    void allDone.catch(() => {});
  }

  const pending = uniqueCanonicals.filter((sym) => !verdicts.has(sym));
  return { verdicts, pending };
}

