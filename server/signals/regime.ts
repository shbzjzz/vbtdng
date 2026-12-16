import type { MarketRegime } from "../types.ts";
import { median, slope } from "./indicators.ts";
import type { SignalContext } from "./setups.ts";

export type DetailedMarketRegime =
  | "strong_uptrend"
  | "strong_downtrend"
  | "weak_trend"
  | "range_bound"
  | "volatility_expansion"
  | "volatility_contraction"
  | "transition";

export interface RegimeMetrics {
  adx14: number | null;
  plusDI: number | null;
  minusDI: number | null;
  atrPct: number | null;
  rollingAtrPctMedian: number | null;
  atrRatio: number | null;
  atrPercentile: number | null;
  bbBandwidth: number | null;
  bbBandwidthPercentile: number | null;
  emaStructure: "bull_stack" | "bear_stack" | "mixed";
  ema20SlopePct: number | null;
  directionalEfficiency: number | null;
}

export interface RegimeClassification {
  regime: DetailedMarketRegime;
  legacyRegime: MarketRegime;
  confidence: number;
  metrics: RegimeMetrics;
  reasons: string[];
  suitableSetups: string[];
  penalizedSetups: string[];
}

export interface RegimeSetupPerformance {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number;
}

export interface RegimeSuitabilityAssessment {
  regime: DetailedMarketRegime;
  setupId: string;
  direction: 1 | -1;
  suitability: "ideal" | "acceptable" | "penalized" | "avoid";
  scoreAdjustment: number;
  historicalEdgeR: number | null;
  historicalTrades: number;
  reason: string;
}

const REGIME_LOOKBACK = 100;
const EFFICIENCY_LOOKBACK = 14;

/**
 * Strictly causal percentile rank of value at `index` within `[max(0, index - lookback + 1) .. index]`.
 * Never reads any element after `index`.
 */
export function causalPercentileRank(
  series: Array<number | null>,
  index: number,
  lookback = REGIME_LOOKBACK,
): number | null {
  if (index < 0 || index >= series.length) return null;
  const current = series[index];
  if (current == null || !Number.isFinite(current)) return null;
  const start = Math.max(0, index - lookback + 1);
  let total = 0;
  let lessOrEqual = 0;
  for (let k = start; k <= index; k++) {
    const v = series[k];
    if (v == null || !Number.isFinite(v)) continue;
    total++;
    if (v <= current) lessOrEqual++;
  }
  if (total < 10) return null;
  return Math.round((lessOrEqual / total) * 1000) / 10;
}

/**
 * Strictly causal rolling median of `series[max(0, index - lookback + 1) .. index]`.
 */
export function causalRollingMedian(
  series: Array<number | null>,
  index: number,
  lookback = REGIME_LOOKBACK,
): number | null {
  if (index < 0 || index >= series.length) return null;
  const start = Math.max(0, index - lookback + 1);
  const window: number[] = [];
  for (let k = start; k <= index; k++) {
    const v = series[k];
    if (v != null && Number.isFinite(v)) window.push(v);
  }
  return median(window);
}

/**
 * Kaufman Efficiency Ratio over `[index - period .. index]`:
 * |close[index] - close[index - period]| / sum(|close[k] - close[k-1]|).
 * 0 = pure chop/range, 1 = perfectly linear directional move. Strictly causal.
 */
export function directionalEfficiencyAt(
  closes: number[],
  index: number,
  period = EFFICIENCY_LOOKBACK,
): number | null {
  if (index < period || index >= closes.length) return null;
  const netMove = Math.abs(closes[index] - closes[index - period]);
  let path = 0;
  for (let k = index - period + 1; k <= index; k++) {
    path += Math.abs(closes[k] - closes[k - 1]);
  }
  if (!(path > 0)) return 0;
  return Math.round(Math.min(1, Math.max(0, netMove / path)) * 1000) / 1000;
}

const SUITABILITY_BY_REGIME: Record<
  DetailedMarketRegime,
  { suitable: string[]; penalized: string[] }
> = {
  strong_uptrend: {
    suitable: ["trend_pullback", "breakout", "momentum_shift"],
    penalized: ["mean_reversion"],
  },
  strong_downtrend: {
    suitable: ["trend_pullback", "breakout", "momentum_shift"],
    penalized: ["mean_reversion"],
  },
  weak_trend: {
    suitable: ["trend_pullback", "momentum_shift"],
    penalized: ["breakout"],
  },
  range_bound: {
    suitable: ["mean_reversion"],
    penalized: ["trend_pullback", "breakout"],
  },
  volatility_expansion: {
    suitable: ["breakout", "momentum_shift"],
    penalized: ["mean_reversion"],
  },
  volatility_contraction: {
    suitable: ["breakout", "mean_reversion"],
    penalized: ["momentum_shift"],
  },
  transition: {
    suitable: ["momentum_shift"],
    penalized: ["trend_pullback", "mean_reversion"],
  },
};

export function detailedToLegacyRegime(
  detailed: DetailedMarketRegime,
  ctx?: SignalContext,
  index?: number,
): MarketRegime {
  switch (detailed) {
    case "strong_uptrend":
      return "trending_bull";
    case "strong_downtrend":
      return "trending_bear";
    case "volatility_expansion":
      return "volatile";
    case "range_bound":
    case "volatility_contraction":
      return "ranging";
    case "weak_trend": {
      if (ctx && index != null) {
        const e20 = ctx.ema20[index];
        const e50 = ctx.ema50[index];
        if (e20 != null && e50 != null) {
          return e20 >= e50 ? "trending_bull" : "trending_bear";
        }
      }
      return "ranging";
    }
    case "transition": {
      if (ctx && index != null && index > 0) {
        const b = ctx.bars[index];
        const priorHigh = ctx.don.upper[index - 1];
        const priorLow = ctx.don.lower[index - 1];
        if (
          (priorHigh != null && b.close > priorHigh) ||
          (priorLow != null && b.close < priorLow)
        ) {
          return "breakout";
        }
      }
      return "ranging";
    }
  }
}

/**
 * Strictly causal 7-state market regime classifier evaluated at bar `index`.
 * Guarantees zero look-ahead: only reads bars and indicators at indices `<= index`.
 */
export function classifyMarketRegime(
  ctx: SignalContext,
  index = ctx.i,
): RegimeClassification {
  const safeIdx = Math.max(0, Math.min(index, ctx.bars.length - 1));
  const adx14 = ctx.adx[safeIdx] ?? null;
  const plusDI = ctx.plusDI[safeIdx] ?? null;
  const minusDI = ctx.minusDI[safeIdx] ?? null;
  const atrPct = ctx.atrPct[safeIdx] ?? null;
  const rollingAtrPctMedian = causalRollingMedian(ctx.atrPct, safeIdx, REGIME_LOOKBACK);
  const atrRatio =
    atrPct != null && rollingAtrPctMedian != null && rollingAtrPctMedian > 0
      ? Math.round((atrPct / rollingAtrPctMedian) * 100) / 100
      : null;
  const atrPercentile = causalPercentileRank(ctx.atrPct, safeIdx, REGIME_LOOKBACK);
  const bbBandwidth = ctx.bb.bandwidth[safeIdx] ?? null;
  const bbBandwidthPercentile = causalPercentileRank(ctx.bb.bandwidth, safeIdx, REGIME_LOOKBACK);

  const e20 = ctx.ema20[safeIdx];
  const e50 = ctx.ema50[safeIdx];
  const e200 = ctx.ema200[safeIdx];
  const close = ctx.closes[safeIdx];

  let emaStructure: "bull_stack" | "bear_stack" | "mixed" = "mixed";
  if (e20 != null && e50 != null && e200 != null) {
    if (e20 > e50 && e50 > e200) emaStructure = "bull_stack";
    else if (e20 < e50 && e50 < e200) emaStructure = "bear_stack";
  } else if (e20 != null && e50 != null) {
    if (e20 > e50 && close > e20) emaStructure = "bull_stack";
    else if (e20 < e50 && close < e20) emaStructure = "bear_stack";
  }

  const rawSlope = safeIdx >= 6 ? slope(ctx.ema20, safeIdx, 6) : null;
  const ema20SlopePct =
    rawSlope != null && Number.isFinite(rawSlope)
      ? Math.round(rawSlope * 100 * 1000) / 1000
      : null;
  const directionalEfficiency = directionalEfficiencyAt(
    ctx.closes,
    safeIdx,
    EFFICIENCY_LOOKBACK,
  );

  const metrics: RegimeMetrics = {
    adx14: adx14 != null ? Math.round(adx14 * 10) / 10 : null,
    plusDI: plusDI != null ? Math.round(plusDI * 10) / 10 : null,
    minusDI: minusDI != null ? Math.round(minusDI * 10) / 10 : null,
    atrPct: atrPct != null ? Math.round(atrPct * 1000) / 1000 : null,
    rollingAtrPctMedian:
      rollingAtrPctMedian != null ? Math.round(rollingAtrPctMedian * 1000) / 1000 : null,
    atrRatio,
    atrPercentile,
    bbBandwidth: bbBandwidth != null ? Math.round(bbBandwidth * 10000) / 10000 : null,
    bbBandwidthPercentile,
    emaStructure,
    ema20SlopePct,
    directionalEfficiency,
  };

  const reasons: string[] = [];
  let regime: DetailedMarketRegime = "transition";
  let confidence = 0.55;

  const bullDir =
    emaStructure === "bull_stack" ||
    (plusDI != null && minusDI != null && plusDI > minusDI + 3) ||
    (e20 != null && e50 != null && e20 > e50 && (ema20SlopePct ?? 0) > 0);
  const bearDir =
    emaStructure === "bear_stack" ||
    (plusDI != null && minusDI != null && minusDI > plusDI + 3) ||
    (e20 != null && e50 != null && e20 < e50 && (ema20SlopePct ?? 0) < 0);

  // 1. Volatility expansion takes priority when volatility spikes far above rolling baseline
  const isVolExpansion =
    (atrRatio != null && atrRatio >= 1.65) ||
    (atrPercentile != null &&
      atrPercentile >= 90 &&
      bbBandwidthPercentile != null &&
      bbBandwidthPercentile >= 85);

  // 2. Volatility contraction (squeeze) when both ATR and Bollinger width compress tightly
  //    AND the market is not in a strong, high-efficiency directional trend.
  const isVolContraction =
    !isVolExpansion &&
    (adx14 == null || adx14 < 26) &&
    (directionalEfficiency == null || directionalEfficiency < 0.48) &&
    ((bbBandwidthPercentile != null &&
      bbBandwidthPercentile <= 18 &&
      (atrPercentile == null || atrPercentile <= 30)) ||
      (atrRatio != null && atrRatio <= 0.65 && (adx14 == null || adx14 < 22)));

  // 3. Strong directional trend (high ADX, stacked EMAs, strong directional efficiency)
  const isStrongTrend =
    !isVolExpansion &&
    !isVolContraction &&
    adx14 != null &&
    adx14 >= 26 &&
    (directionalEfficiency == null || directionalEfficiency >= 0.32) &&
    ((emaStructure === "bull_stack" && (ema20SlopePct == null || ema20SlopePct >= 0)) ||
      (emaStructure === "bear_stack" && (ema20SlopePct == null || ema20SlopePct <= 0)) ||
      (adx14 >= 32 &&
        plusDI != null &&
        minusDI != null &&
        Math.abs(plusDI - minusDI) >= 10));

  // 4. Range-bound market (low ADX, low directional efficiency, mixed EMAs or flat slope)
  const isRangeBound =
    !isVolExpansion &&
    !isVolContraction &&
    !isStrongTrend &&
    ((adx14 != null &&
      adx14 < 18 &&
      (directionalEfficiency == null || directionalEfficiency < 0.34)) ||
      (directionalEfficiency != null &&
        directionalEfficiency < 0.22 &&
        (adx14 == null || adx14 < 22)));

  // 5. Weak trend (moderate ADX or aligned EMAs with mild slope / efficiency)
  const isWeakTrend =
    !isVolExpansion &&
    !isVolContraction &&
    !isStrongTrend &&
    !isRangeBound &&
    adx14 != null &&
    adx14 >= 18 &&
    adx14 < 26 &&
    (bullDir !== bearDir) &&
    (directionalEfficiency == null || directionalEfficiency >= 0.22);

  if (isVolExpansion) {
    regime = "volatility_expansion";
    confidence = Math.min(0.95, 0.65 + (atrRatio ? Math.min(0.3, (atrRatio - 1.5) * 0.35) : 0.1));
    if (atrRatio != null) {
      reasons.push(`ATR is ${atrRatio.toFixed(2)}x its 100-bar rolling median`);
    }
    if (atrPercentile != null) {
      reasons.push(`ATR percentile at ${atrPercentile.toFixed(0)}th (expanded volatility)`);
    }
    if (bbBandwidthPercentile != null) {
      reasons.push(`Bollinger bandwidth at ${bbBandwidthPercentile.toFixed(0)}th percentile`);
    }
  } else if (isVolContraction) {
    regime = "volatility_contraction";
    confidence = Math.min(
      0.92,
      0.65 + (bbBandwidthPercentile != null ? (20 - Math.min(20, bbBandwidthPercentile)) * 0.012 : 0.1),
    );
    if (bbBandwidthPercentile != null) {
      reasons.push(`Bollinger bandwidth compressed to ${bbBandwidthPercentile.toFixed(0)}th percentile`);
    }
    if (atrPercentile != null) {
      reasons.push(`ATR percentile suppressed at ${atrPercentile.toFixed(0)}th`);
    }
    if (atrRatio != null) {
      reasons.push(`ATR ratio ${atrRatio.toFixed(2)}x rolling median (squeeze)`);
    }
  } else if (isStrongTrend) {
    const up =
      emaStructure === "bull_stack" ||
      (emaStructure !== "bear_stack" && plusDI != null && minusDI != null && plusDI >= minusDI);
    regime = up ? "strong_uptrend" : "strong_downtrend";
    confidence = Math.min(
      0.95,
      0.65 +
        Math.min(0.2, ((adx14 ?? 26) - 24) * 0.01) +
        (emaStructure !== "mixed" ? 0.08 : 0),
    );
    reasons.push(`ADX ${adx14?.toFixed(1)} confirms strong directional momentum`);
    reasons.push(`EMA structure is ${emaStructure.replace("_", " ")}`);
    if (directionalEfficiency != null) {
      reasons.push(`Directional efficiency ${(directionalEfficiency * 100).toFixed(0)}%`);
    }
  } else if (isRangeBound) {
    regime = "range_bound";
    confidence = Math.min(
      0.9,
      0.6 + (adx14 != null ? Math.max(0, (18 - adx14) * 0.018) : 0.1),
    );
    if (adx14 != null) reasons.push(`Low ADX (${adx14.toFixed(1)} < 18) indicates non-trending market`);
    if (directionalEfficiency != null) {
      reasons.push(`Low directional efficiency (${(directionalEfficiency * 100).toFixed(0)}%) confirms sideways chop`);
    }
  } else if (isWeakTrend) {
    regime = "weak_trend";
    confidence = 0.65;
    reasons.push(`Moderate ADX (${adx14?.toFixed(1)}) with ${bullDir ? "bullish" : "bearish"} lean`);
    if (ema20SlopePct != null) {
      reasons.push(`20-EMA slope ${ema20SlopePct >= 0 ? "+" : ""}${ema20SlopePct.toFixed(3)}% over 6 bars`);
    }
  } else {
    regime = "transition";
    confidence = 0.55;
    reasons.push(
      `Mixed regime signals (ADX ${adx14?.toFixed(1) ?? "n/a"}, EMA ${emaStructure.replace("_", " ")}, ER ${
        directionalEfficiency != null ? `${(directionalEfficiency * 100).toFixed(0)}%` : "n/a"
      })`,
    );
  }

  const map = SUITABILITY_BY_REGIME[regime];
  return {
    regime,
    legacyRegime: detailedToLegacyRegime(regime, ctx, safeIdx),
    confidence: Math.round(confidence * 100) / 100,
    metrics,
    reasons,
    suitableSetups: [...map.suitable],
    penalizedSetups: [...map.penalized],
  };
}

/**
 * Evaluates whether a setup is structurally and historically suitable for the current regime.
 * Penalizes or marks avoid when either regime structure mismatches OR historical OOS/replay stats
 * in that exact regime show negative expectancy on a meaningful sample.
 */
export function evaluateSetupSuitabilityInRegime(input: {
  setupId: string;
  direction: 1 | -1;
  regime: RegimeClassification;
  regimePerformance?: RegimeSetupPerformance | null;
}): RegimeSuitabilityAssessment {
  const { setupId, direction, regime, regimePerformance } = input;
  const r = regime.regime;

  // Check directional conflict with strong trend first
  if (r === "strong_uptrend" && direction === -1) {
    return {
      regime: r,
      setupId,
      direction,
      suitability: "avoid",
      scoreAdjustment: -16,
      historicalEdgeR: regimePerformance?.expectancyR ?? null,
      historicalTrades: regimePerformance?.trades ?? 0,
      reason: `Counter-trend short inside strong uptrend (${regime.reasons[0] ?? "ADX trend"})`,
    };
  }
  if (r === "strong_downtrend" && direction === 1) {
    return {
      regime: r,
      setupId,
      direction,
      suitability: "avoid",
      scoreAdjustment: -16,
      historicalEdgeR: regimePerformance?.expectancyR ?? null,
      historicalTrades: regimePerformance?.trades ?? 0,
      reason: `Counter-trend long inside strong downtrend (${regime.reasons[0] ?? "ADX trend"})`,
    };
  }

  // Historical performance in this exact regime overrides structural prior when sample >= 8
  if (regimePerformance && regimePerformance.trades >= 8) {
    if (regimePerformance.expectancyR <= -0.15) {
      return {
        regime: r,
        setupId,
        direction,
        suitability: "avoid",
        scoreAdjustment: -15,
        historicalEdgeR: Math.round(regimePerformance.expectancyR * 1000) / 1000,
        historicalTrades: regimePerformance.trades,
        reason: `Setup historically underperforms in ${r.replace(/_/g, " ")} (${regimePerformance.expectancyR.toFixed(2)}R across ${regimePerformance.trades} trades)`,
      };
    }
    if (regimePerformance.expectancyR < 0) {
      return {
        regime: r,
        setupId,
        direction,
        suitability: "penalized",
        scoreAdjustment: -9,
        historicalEdgeR: Math.round(regimePerformance.expectancyR * 1000) / 1000,
        historicalTrades: regimePerformance.trades,
        reason: `Negative historical expectancy in ${r.replace(/_/g, " ")} (${regimePerformance.expectancyR.toFixed(2)}R, n=${regimePerformance.trades})`,
      };
    }
    if (regimePerformance.expectancyR >= 0.1 && regime.suitableSetups.includes(setupId)) {
      return {
        regime: r,
        setupId,
        direction,
        suitability: "ideal",
        scoreAdjustment: 6,
        historicalEdgeR: Math.round(regimePerformance.expectancyR * 1000) / 1000,
        historicalTrades: regimePerformance.trades,
        reason: `Setup aligns structurally & historically in ${r.replace(/_/g, " ")} (+${regimePerformance.expectancyR.toFixed(2)}R, n=${regimePerformance.trades})`,
      };
    }
  }

  if (regime.penalizedSetups.includes(setupId)) {
    return {
      regime: r,
      setupId,
      direction,
      suitability: "penalized",
      scoreAdjustment: -10,
      historicalEdgeR: regimePerformance?.expectancyR ?? null,
      historicalTrades: regimePerformance?.trades ?? 0,
      reason: `${setupId.replace(/_/g, " ")} is structurally disfavored in ${r.replace(/_/g, " ")} regime`,
    };
  }

  if (regime.suitableSetups.includes(setupId)) {
    return {
      regime: r,
      setupId,
      direction,
      suitability: "ideal",
      scoreAdjustment: 4,
      historicalEdgeR: regimePerformance?.expectancyR ?? null,
      historicalTrades: regimePerformance?.trades ?? 0,
      reason: `${setupId.replace(/_/g, " ")} fits the ${r.replace(/_/g, " ")} regime`,
    };
  }

  return {
    regime: r,
    setupId,
    direction,
    suitability: "acceptable",
    scoreAdjustment: 0,
    historicalEdgeR: regimePerformance?.expectancyR ?? null,
    historicalTrades: regimePerformance?.trades ?? 0,
    reason: `Neutral regime fit (${r.replace(/_/g, " ")})`,
  };
}
