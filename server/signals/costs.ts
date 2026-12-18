import type { MarketKind } from "../types.ts";

export interface MarketCostSchedule {
  feeBps: number;
  slippageBps: number;
  spreadBps: number;
}

/**
 * Single shared trading cost & slippage model used by Signal Validation,
 * Deep MTF analysis, and the Backtest engine (BUG-20 / BUG-21).
 */
export const COST_MODEL_BY_MARKET: Record<MarketKind, MarketCostSchedule> = {
  forex: { feeBps: 0.4, slippageBps: 0.4, spreadBps: 0.8 },
  crypto: { feeBps: 6.0, slippageBps: 3.0, spreadBps: 4.0 },
  us: { feeBps: 1.0, slippageBps: 1.5, spreadBps: 1.5 },
  a_share: { feeBps: 5.0, slippageBps: 2.0, spreadBps: 3.0 },
  hk: { feeBps: 6.0, slippageBps: 2.0, spreadBps: 4.0 },
  global: { feeBps: 2.0, slippageBps: 2.5, spreadBps: 3.0 },
};

/**
 * Minimum net edge (after spread + measured slippage) required for a signal
 * to be shown as Grade A or B. Thin-edge signals below +0.40R are suppressed
 * from A/B so execution friction cannot silently turn them negative.
 */
export const MIN_NET_EDGE_FOR_AB = 0.4;

/**
 * Fallback empirical protective-stop slippage priors when a fresh account has
 * zero filled paper stop-outs yet. Anchored to observed live paper stop-loss
 * execution friction (trigger-to-fill slippage of ~0.21R-0.28R on tight FX stops,
 * ~3.5 bps median / ~5.5 bps p75). As soon as paper fills accumulate, rolling
 * measured fills override these priors.
 */
export const DEFAULT_SL_SLIPPAGE_PRIOR_BY_MARKET: Record<
  MarketKind,
  { medianBps: number; p75Bps: number; meanBps: number; medianR: number; p75R: number; meanR: number }
> = {
  forex: { medianBps: 3.2, p75Bps: 5.0, meanBps: 3.8, medianR: 0.18, p75R: 0.25, meanR: 0.20 },
  crypto: { medianBps: 8.5, p75Bps: 14.0, meanBps: 10.2, medianR: 0.15, p75R: 0.24, meanR: 0.18 },
  us: { medianBps: 4.0, p75Bps: 7.0, meanBps: 4.8, medianR: 0.12, p75R: 0.20, meanR: 0.15 },
  a_share: { medianBps: 5.0, p75Bps: 8.5, meanBps: 6.0, medianR: 0.14, p75R: 0.22, meanR: 0.16 },
  hk: { medianBps: 5.5, p75Bps: 9.0, meanBps: 6.5, medianR: 0.14, p75R: 0.22, meanR: 0.16 },
  global: { medianBps: 4.5, p75Bps: 7.5, meanBps: 5.4, medianR: 0.14, p75R: 0.22, meanR: 0.16 },
};

function scheduleRoundTripFraction(s: MarketCostSchedule): number {
  return (2 * (s.feeBps + s.slippageBps) + s.spreadBps) / 10_000;
}

export const ROUND_TRIP_COST: Record<MarketKind, number> = {
  forex: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.forex),
  crypto: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.crypto),
  us: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.us),
  a_share: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.a_share),
  hk: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.hk),
  global: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.global),
};

export const MAX_COST_R = 0.15;

export function roundTripCost(market: string, spreadPct?: number | null): number {
  const base = ROUND_TRIP_COST[market as MarketKind] ?? 0.001;
  const live = spreadPct != null && spreadPct > 0 ? spreadPct / 100 + base * 0.35 : 0;
  return Math.max(base, live);
}

export function formatCostPct(costPct: number): string {
  const pctVal = costPct * 100;
  const bpsVal = costPct * 10_000;
  return `${pctVal.toFixed(pctVal < 0.1 ? 3 : 2)}% (${bpsVal.toFixed(1)} bps)`;
}

export interface PaperSlippageSampleInput {
  symbol: string;
  market: string;
  kind: "stop_loss" | "take_profit" | "trailing_stop" | "breakeven" | "market" | "limit";
  side: "buy" | "sell";
  triggerPrice: number | null;
  filledPrice: number;
  recordedSlippagePrice?: number | null;
  plannedRiskPrice?: number | null;
  filledAt: number;
}

export interface SlippageDistributionBucket {
  sampleSize: number;
  slSampleSize: number;
  source: "measured_paper_fills" | "market_prior_fallback";
  medianBps: number;
  p75Bps: number;
  meanBps: number;
  maxBps: number;
  medianR: number;
  p75R: number;
  meanR: number;
  maxR: number;
  samplesBps: number[];
  samplesR: number[];
}

export interface MeasuredSlippageProfile {
  computedAt: number;
  totalSamples: number;
  slSamples: number;
  overall: SlippageDistributionBucket;
  byMarket: Record<string, SlippageDistributionBucket>;
  bySymbol: Record<string, SlippageDistributionBucket>;
}

const r4 = (v: number) => Math.round(v * 10_000) / 10_000;
const r2 = (v: number) => Math.round(v * 100) / 100;

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function buildBucket(
  bpsList: number[],
  rList: number[],
  slCount: number,
  marketHint: MarketKind,
): SlippageDistributionBucket {
  if (bpsList.length === 0) {
    const prior = DEFAULT_SL_SLIPPAGE_PRIOR_BY_MARKET[marketHint] ?? DEFAULT_SL_SLIPPAGE_PRIOR_BY_MARKET.forex;
    return {
      sampleSize: 0,
      slSampleSize: 0,
      source: "market_prior_fallback",
      medianBps: prior.medianBps,
      p75Bps: prior.p75Bps,
      meanBps: prior.meanBps,
      maxBps: prior.p75Bps * 1.4,
      medianR: prior.medianR,
      p75R: prior.p75R,
      meanR: prior.meanR,
      maxR: r4(prior.p75R * 1.4),
      samplesBps: [prior.medianBps * 0.7, prior.medianBps, prior.p75Bps, prior.p75Bps * 1.2],
      samplesR: [r4(prior.medianR * 0.7), prior.medianR, prior.p75R, r4(prior.p75R * 1.2)],
    };
  }
  const sBps = [...bpsList].sort((a, b) => a - b);
  const sR = [...rList].sort((a, b) => a - b);
  const meanBps = sBps.reduce((a, b) => a + b, 0) / sBps.length;
  const prior = DEFAULT_SL_SLIPPAGE_PRIOR_BY_MARKET[marketHint] ?? DEFAULT_SL_SLIPPAGE_PRIOR_BY_MARKET.forex;
  const meanR = sR.length > 0 ? sR.reduce((a, b) => a + b, 0) / sR.length : prior.meanR;
  return {
    sampleSize: sBps.length,
    slSampleSize: slCount,
    source: "measured_paper_fills",
    medianBps: r2(quantile(sBps, 0.5)),
    p75Bps: r2(quantile(sBps, 0.75)),
    meanBps: r2(meanBps),
    maxBps: r2(sBps[sBps.length - 1]),
    medianR: r4(sR.length > 0 ? quantile(sR, 0.5) : prior.medianR),
    p75R: r4(sR.length > 0 ? quantile(sR, 0.75) : prior.p75R),
    meanR: r4(meanR),
    maxR: r4(sR.length > 0 ? sR[sR.length - 1] : prior.p75R),
    samplesBps: sBps.slice(-100).map(r2),
    samplesR: sR.slice(-100).map(r4),
  };
}

/**
 * Measures rolling actual paper fill slippage (trigger-to-fill distance)
 * per symbol and per market from filled paper orders and triggered protective
 * stop-loss orders.
 */
export function computeMeasuredSlippageProfile(
  samples: PaperSlippageSampleInput[],
  nowMs = Date.now(),
): MeasuredSlippageProfile {
  const allBps: number[] = [];
  const allR: number[] = [];
  let totalSl = 0;

  const byMarketRaw = new Map<string, { bps: number[]; r: number[]; sl: number }>();
  const bySymbolRaw = new Map<string, { bps: number[]; r: number[]; sl: number }>();

  for (const s of samples) {
    if (!(s.filledPrice > 0)) continue;
    let adverseDistPrice = 0;
    if (s.triggerPrice != null && s.triggerPrice > 0) {
      // Protective trigger-to-fill distance in the adverse direction:
      // Closing buy (covering short SL) fills worse when filledPrice > triggerPrice.
      // Closing sell (long SL) fills worse when filledPrice < triggerPrice.
      const rawAdverse =
        s.side === "buy" ? s.filledPrice - s.triggerPrice : s.triggerPrice - s.filledPrice;
      adverseDistPrice = Math.max(0, rawAdverse);
      // If recorded slippage is larger (e.g. non-protective market order), use max
      if (s.recordedSlippagePrice != null && s.recordedSlippagePrice > adverseDistPrice) {
        adverseDistPrice = s.recordedSlippagePrice;
      }
    } else if (s.recordedSlippagePrice != null && s.recordedSlippagePrice >= 0) {
      adverseDistPrice = s.recordedSlippagePrice;
    } else {
      continue;
    }

    const refPrice = s.triggerPrice && s.triggerPrice > 0 ? s.triggerPrice : s.filledPrice;
    const bps = Math.max(0, Math.min(250, (adverseDistPrice / refPrice) * 10_000));
    const isSl = s.kind === "stop_loss" || s.kind === "trailing_stop" || s.kind === "breakeven";
    if (isSl) totalSl++;

    const slipR =
      s.plannedRiskPrice != null && s.plannedRiskPrice > 0
        ? Math.max(0, Math.min(2.0, adverseDistPrice / s.plannedRiskPrice))
        : null;

    allBps.push(bps);
    if (slipR != null) allR.push(slipR);

    const mKey = String(s.market || "forex").toLowerCase();
    const mEntry = byMarketRaw.get(mKey) ?? { bps: [], r: [], sl: 0 };
    mEntry.bps.push(bps);
    if (slipR != null) mEntry.r.push(slipR);
    if (isSl) mEntry.sl++;
    byMarketRaw.set(mKey, mEntry);

    const symKey = String(s.symbol).toUpperCase();
    const symEntry = bySymbolRaw.get(symKey) ?? { bps: [], r: [], sl: 0 };
    symEntry.bps.push(bps);
    if (slipR != null) symEntry.r.push(slipR);
    if (isSl) symEntry.sl++;
    bySymbolRaw.set(symKey, symEntry);
  }

  const byMarket: Record<string, SlippageDistributionBucket> = {};
  for (const [m, raw] of byMarketRaw) {
    byMarket[m] = buildBucket(raw.bps, raw.r, raw.sl, (m as MarketKind) || "forex");
  }
  const bySymbol: Record<string, SlippageDistributionBucket> = {};
  for (const [sym, raw] of bySymbolRaw) {
    bySymbol[sym] = buildBucket(raw.bps, raw.r, raw.sl, "forex");
  }

  return {
    computedAt: nowMs,
    totalSamples: allBps.length,
    slSamples: totalSl,
    overall: buildBucket(allBps, allR, totalSl, "forex"),
    byMarket,
    bySymbol,
  };
}

/**
 * Resolves the most specific measured slippage bucket for a symbol/market:
 * symbol-level when >= 3 fills exist, else market-level when >= 3 fills exist,
 * else overall when >= 3 fills exist, else the empirical market prior.
 */
export function resolveSlippageBucketForSymbol(
  profile: MeasuredSlippageProfile | null | undefined,
  symbol: string,
  market: string,
): SlippageDistributionBucket {
  const mKey = String(market || "forex").toLowerCase() as MarketKind;
  if (profile) {
    const symB = profile.bySymbol[symbol.toUpperCase()];
    if (symB && symB.sampleSize >= 3) return symB;
    const mktB = profile.byMarket[mKey];
    if (mktB && mktB.sampleSize >= 3) return mktB;
    if (profile.overall.sampleSize >= 1) return profile.overall;
  }
  return buildBucket([], [], 0, mKey);
}

/**
 * Computes net edge after spread + measured slippage in R-multiples.
 */
export function applyNetEdgeCostModel(input: {
  grossEdgeR: number;
  entry: number;
  stopLoss: number;
  market: string;
  symbol: string;
  spreadPct?: number | null;
  slippageProfile?: MeasuredSlippageProfile | null;
}): {
  grossEdgeR: number;
  spreadCostR: number;
  measuredSlippageR: number;
  totalCostR: number;
  netEdgeR: number;
  slippageSource: "measured_paper_fills" | "market_prior_fallback";
  slippageSampleSize: number;
  slippageBps: number;
} {
  const risk = Math.abs(input.entry - input.stopLoss);
  const spreadFrac = roundTripCost(input.market, input.spreadPct);
  const spreadCostR = risk > 0 && input.entry > 0 ? (spreadFrac * input.entry) / risk : 0;
  const bucket = resolveSlippageBucketForSymbol(input.slippageProfile, input.symbol, input.market);
  // Convert measured bps slippage into R for this setup's stop distance, and floor with measured R if stop-outs exist
  const bpsToR =
    risk > 0 && input.entry > 0 ? ((bucket.meanBps / 10_000) * input.entry) / risk : bucket.meanR;
  const measuredSlippageR =
    bucket.slSampleSize > 0
      ? Math.max(bpsToR, bucket.meanR)
      : Math.max(bpsToR, bucket.medianR);
  const totalCostR = spreadCostR + measuredSlippageR;
  const netEdgeR = input.grossEdgeR - totalCostR;
  return {
    grossEdgeR: r4(input.grossEdgeR),
    spreadCostR: r4(spreadCostR),
    measuredSlippageR: r4(measuredSlippageR),
    totalCostR: r4(totalCostR),
    netEdgeR: r4(netEdgeR),
    slippageSource: bucket.source,
    slippageSampleSize: bucket.sampleSize,
    slippageBps: bucket.meanBps,
  };
}

/**
 * Deterministic draw from the measured slippage distribution for backtest SL exits
 * (so reruns stay 100% deterministic and produce identical resultHash).
 */
export function deterministicSlippageBpsForTrade(
  bucket: SlippageDistributionBucket,
  tradeIndex: number,
  isStopExit: boolean,
): number {
  const pool = bucket.samplesBps.length > 0 ? bucket.samplesBps : [bucket.medianBps, bucket.p75Bps];
  const raw = pool[Math.abs(tradeIndex) % pool.length] ?? bucket.meanBps;
  // Protective stop exits suffer full trigger-to-fill adverse slippage; TP/time exits incur mild half-slippage
  return isStopExit ? Math.max(0.5, raw) : Math.max(0.2, raw * 0.35);
}
