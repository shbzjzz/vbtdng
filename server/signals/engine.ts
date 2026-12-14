import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote, isHistoryStale } from "../market/gateway.ts";
import { fxSessions, intervalMs, marketClock, roundPrice } from "../market/time.ts";
import { verifyPrice } from "../market/verify.ts";
import type { AppRepo } from "../repo.ts";
import type { CandleBar, Grade, MarketKind, MarketQuote, MarketRegime } from "../types.ts";
import { formatCostPct, MAX_COST_R, roundTripCost } from "./costs.ts";
import { findLevels, levelsAround, round } from "./indicators.ts";
import {
  buildTradePlan,
  describeTradePlan,
  planTimes,
  positionSizing,
  type TradePlan,
  tradePlanStatus,
} from "./plan.ts";
import { getPooledStats } from "./pooled.ts";
import { getSentiment, type SentimentResult } from "./sentiment.ts";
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
  crypto: 150,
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
  const lastTs = ctx.bars[ctx.i]?.ts ?? ctx.i;
  const key = `${symbol}|${timeframe}|${lastTs}|${poolStamp}|${costPct}`;
  const hit = validationCache.get(key);
  if (hit && Date.now() - hit.at < VALIDATION_TTL) return hit.stats;
  const replay = { rr: params.rr, atrMult: 1.5, maxHold: params.maxHold, costPct };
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

  f.push({
    name: `Higher-timeframe trend (${htfLabel(timeframe)})`,
    detail:
      htf === 0
        ? "not enough higher-timeframe history"
        : `EMA20 ${htf === 1 ? "above" : "below"} EMA50 — ${htf === dir ? "aligned" : "against"} the trade`,
    score: htf === 0 ? 0 : htf === dir ? 1 : -0.5,
    weight: 20,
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
    f.push({ name: "EMA trend stack (20/50/200)", detail, score, weight: 15 });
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
      weight: 10,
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
      weight: 10,
    });
  }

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
    f.push({ name: "Liquidity session", detail, score, weight: 10 });
  }

  {
    const range = b.high - b.low;
    const pos = range > 0 ? (b.close - b.low) / range : 0.5;
    const inDir = dir === 1 ? pos : 1 - pos;
    f.push({
      name: "Trigger bar close",
      detail: `closed in the ${inDir >= 0.65 ? "top" : inDir >= 0.5 ? "upper" : "lower"} third of its range`,
      score: inDir >= 0.65 ? 1 : inDir >= 0.5 ? 0.5 : 0,
      weight: 5,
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
    f.push({ name: "Volatility regime", detail, score, weight: 5 });
  }

  {
    const rocOk = ctx.roc10[k] != null && (ctx.roc10[k] as number) * dir > 0;
    const macdOk = ctx.macd.hist[k] != null && (ctx.macd.hist[k] as number) * dir > 0;
    const score = rocOk && macdOk ? 1 : rocOk || macdOk ? 0.3 : -0.5;
    f.push({
      name: "Momentum agreement",
      detail: `${rocOk ? "ROC rising" : "ROC falling"}, MACD histogram ${
        macdOk ? "with" : "against"
      } the trade`,
      score,
      weight: 5,
    });
  }

  if (sentiment && sentiment.confidence >= 0.2) {
    const s = sentiment.score * dir;
    f.push({
      name: "News sentiment (entity-matched)",
      detail: `${sentiment.label} on ${sentiment.matchedCount} matched headline${
        sentiment.matchedCount === 1 ? "" : "s"
      } (confidence ${pct(sentiment.confidence)})`,
      score: s >= 0.25 ? 1 : s <= -0.25 ? -1 : 0,
      weight: 5,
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

  const atrEst =
    confirmed.length > 20
      ? Math.max(
          1e-9,
          (Math.max(...confirmed.slice(-14).map((b) => b.high)) -
            Math.min(...confirmed.slice(-14).map((b) => b.low))) /
            2,
        )
      : price * 0.01;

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
    stopLoss: roundPrice(market, detected.canonical, price - atrEst * 1.5),
    takeProfit: roundPrice(market, detected.canonical, price + atrEst * 1.5 * params.rr),
    riskReward: params.rr,
    stopAtr: 1.5,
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
      b.k - a.k,
  );

  const best = evaluated[0];
  const hit = best.hit;
  const st = best.stats;
  const dir = hit.dir;
  const direction = dir === 1 ? "buy" : "sell";
  const setupsFired = evaluated
    .map((e) => `${(SETUP_LABELS[e.hit.id] ?? e.hit.id).split(" (")[0]} ${e.hit.dir === 1 ? "long" : "short"}`)
    .join(", ");

  const lb = params.pullback;
  const winBars = confirmed.slice(Math.max(0, best.k - lb + 1), best.k + 1);
  const structural =
    dir === 1
      ? price - Math.min(...winBars.map((b) => b.low)) + 0.25 * atrI
      : Math.max(...winBars.map((b) => b.high)) - price + 0.25 * atrI;

  let dist = Math.max(1.2 * atrI, Math.min(2.5 * atrI, structural));
  let costR = (costPct * price) / dist;
  if (costR > MAX_COST_R) {
    dist = Math.min(2.5 * atrI, (costPct * price) / MAX_COST_R);
    costR = (costPct * price) / dist;
  }

  const stopLoss = dir === 1 ? price - dist : price + dist;
  const takeProfit = dir === 1 ? price + dist * params.rr : price - dist * params.rr;
  const factors = confluenceFactors(ctx, best.k, hit, timeframe, market, sentiment, dist, price);
  const confluence = weightedConfluence(factors);
  const edge = st?.expectancyR ?? 0;
  const htfVal = ctx.htfTrend[best.k];
  const htfAligned = htfVal === 0 ? 0 : htfVal === dir ? 1 : -1;
  const rawQualityScore = computeSetupQualityScore({
    confluence,
    htfAligned,
    sampleTrades: st?.all?.trades ?? 0,
    oosTrades: st?.outOfSample?.trades ?? 0,
    oosWinRate: st?.outOfSample?.winRate ?? 0,
    edgeR: edge,
    costR,
    hasHighImpactBlock: Boolean(highImpactBlock),
    verifiedStatus: verify?.status ?? "unknown",
    watchOnly: best.watchOnly,
  });

  // One deterministic grade & quality mapping used everywhere (Scanner, Deep MTF, Agent, Ledger, Notifications).
  const derived = deriveGradeAndQuality({
    rawQualityScore,
    edgeR: edge,
    costR,
    maxCostR: MAX_COST_R,
    watchOnly: best.watchOnly,
    blocked: Boolean(highImpactBlock),
    stale: isStale,
    marketClosed: !clock.open,
  });
  const grade: Grade = derived.grade;
  const qualityScore = derived.qualityScore;

  let strength = qualityScore;
  if (!clock.open && grade !== "D") strength = Math.min(strength, 68);
  if (verify?.status === "single_source" || !quote) strength = Math.max(10, strength - 3);
  if (sentiment && sentiment.confidence >= 0.3 && sentiment.score * dir <= -0.3) {
    strength = Math.max(10, strength - 4);
  }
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
  const cautionNote = highImpactBlock
    ? `Caution — ${highImpactBlock}.`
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
    `${direction === "buy" ? "Long" : "Short"} ${detected.canonical} on ${timeframe} [Grade ${grade}, Quality ${qualityScore}/100, Regime ${regime.replace("_", " ")}] — ${SETUP_LABELS[hit.id]}: ${hit.trigger}. ` +
    `${SETUP_DESCRIPTIONS[hit.id]} Validation: ${valText}. ` +
    `Confluence ${pct(confluence)}: ${top.map((t) => `${t.name} (${t.detail})`).join("; ")}. ` +
    `Risk: stop ${dist >= 1 ? dist.toFixed(3) : dist.toPrecision(3)} away (${(dist / atrI).toFixed(2)} ATR), target ${params.rr}R, cost ${formatCostPct(costPct)} = ${costR.toFixed(2)}R. ` +
    (sentiment ? `News ${sentiment.label} (${sentiment.matchedCount} matched headlines). ` : "") +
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
    grade,
    entry: roundPrice(market, detected.canonical, price),
    stopLoss: roundPrice(market, detected.canonical, stopLoss),
    takeProfit: roundPrice(market, detected.canonical, takeProfit),
    riskReward: round(params.rr, 2) ?? params.rr,
    stopAtr: Math.round((dist / atrI) * 100) / 100,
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
  if (roundedEdge == null || roundedEdge <= 0 || input.watchOnly) {
    if (raw >= 40) {
      return { grade: "C", qualityScore: Math.min(raw, 59) };
    }
    return { grade: "D", qualityScore: Math.min(raw, 39) };
  }
  if (raw >= 75 && roundedEdge >= 0.03 && costR <= maxCostR) {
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
  (c.edgeR ?? 0) >= 0.01 &&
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

export async function scanSymbols(
  symbols: string[],
  options?: { timeframe?: string; now?: Date; includeSentiment?: boolean },
) {
  return scanWide(symbols, { ...options, timeframes: [options?.timeframe ?? "1h"] });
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
    events: { upcomingEvents: c.upcomingEvents, eventRisk: c.eventRisk },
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
  };
}
