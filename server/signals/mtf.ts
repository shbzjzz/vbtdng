import type { CandleBar } from "../types.ts";
import { adx, atr, ema, rsi, slope, swingPivots } from "./indicators.ts";

export type DirectionalBias = "bullish" | "bearish" | "neutral";

export interface MtfHierarchySpec {
  executionTf: string;
  middleTf: string;
  higherTf: string;
  middleFactor: number;
  higherFactor: number;
}

export const MTF_HIERARCHY: Record<string, MtfHierarchySpec> = {
  "5m": { executionTf: "5m", middleTf: "15m", higherTf: "1h", middleFactor: 3, higherFactor: 12 },
  "15m": { executionTf: "15m", middleTf: "1h", higherTf: "4h", middleFactor: 4, higherFactor: 16 },
  "30m": { executionTf: "30m", middleTf: "1h", higherTf: "4h", middleFactor: 2, higherFactor: 8 },
  "1h": { executionTf: "1h", middleTf: "4h", higherTf: "1d", middleFactor: 4, higherFactor: 24 },
  "4h": { executionTf: "4h", middleTf: "1d", higherTf: "1w", middleFactor: 6, higherFactor: 30 },
  "1d": { executionTf: "1d", middleTf: "1d", higherTf: "1w", middleFactor: 1, higherFactor: 5 },
};

export interface TierBiasSummary {
  timeframe: string;
  role: "higher_bias" | "middle_structure" | "execution_trigger";
  bias: DirectionalBias;
  strength: number; // 0..100
  adx: number | null;
  rsi: number | null;
  emaSlopePct: number | null;
  structureNote: string;
  barsUsed: number;
  nearSupport: boolean;
  nearResistance: boolean;
}

export interface MtfAlignmentReport {
  hierarchy: MtfHierarchySpec;
  direction: "buy" | "sell" | "neutral";
  higherTf: TierBiasSummary;
  middleTf: TierBiasSummary;
  executionTf: TierBiasSummary;
  alignmentScore: number; // 0..100
  alignmentState: "full_alignment" | "partial_alignment" | "counter_trend" | "conflicting";
  scoreAdjustment: number; // applied to quality score
  conflictWarnings: string[];
  summary: string;
}

/**
 * Strictly causal higher-timeframe resampling up to `cutoffIndex` (inclusive).
 * Only complete higher-timeframe bars closed at or before `bars[cutoffIndex]` are returned,
 * ensuring zero future bar leakage.
 */
export function resampleCausalBars(
  bars: CandleBar[],
  factor: number,
  cutoffIndex = bars.length - 1,
): CandleBar[] {
  const safeEnd = Math.min(cutoffIndex, bars.length - 1);
  if (safeEnd < 0) return [];
  if (factor <= 1) return bars.slice(0, safeEnd + 1);

  const out: CandleBar[] = [];
  const totalCount = safeEnd + 1;
  const fullGroups = Math.floor(totalCount / factor);
  // Align buckets from the start deterministically so appending future bars never shifts past buckets
  for (let g = 0; g < fullGroups; g++) {
    const start = g * factor;
    const end = start + factor - 1;
    const first = bars[start];
    let high = first.high;
    let low = first.low;
    let vol = first.volume ?? 0;
    for (let k = start + 1; k <= end; k++) {
      if (bars[k].high > high) high = bars[k].high;
      if (bars[k].low < low) low = bars[k].low;
      vol += bars[k].volume ?? 0;
    }
    const last = bars[end];
    out.push({
      date: last.date,
      ts: last.ts,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: vol,
    });
  }
  return out;
}

export function analyzeTierBars(
  timeframe: string,
  role: TierBiasSummary["role"],
  bars: CandleBar[],
): TierBiasSummary {
  if (!bars || bars.length < 15) {
    return {
      timeframe,
      role,
      bias: "neutral",
      strength: 0,
      adx: null,
      rsi: null,
      emaSlopePct: null,
      structureNote: `insufficient ${timeframe} history (${bars?.length ?? 0} bars)`,
      barsUsed: bars?.length ?? 0,
      nearSupport: false,
      nearResistance: false,
    };
  }

  const closes = bars.map((b) => b.close);
  const idx = closes.length - 1;
  const fastPeriod = closes.length >= 25 ? 20 : Math.max(5, Math.floor(closes.length / 3));
  const slowPeriod = closes.length >= 55 ? 50 : Math.max(fastPeriod + 3, Math.floor(closes.length * 0.65));
  const eFast = ema(closes, fastPeriod);
  const eSlow = ema(closes, slowPeriod);
  const adxArr = adx(bars, Math.min(14, Math.max(5, Math.floor(closes.length / 3))));
  const rsiArr = rsi(closes, Math.min(14, Math.max(5, Math.floor(closes.length / 3))));
  const atrArr = atr(bars, Math.min(14, Math.max(5, Math.floor(closes.length / 3))));

  const f = eFast[idx];
  const s = eSlow[idx];
  const price = closes[idx];
  const aVal = adxArr[idx] ?? null;
  const rVal = rsiArr[idx] ?? null;
  const atrVal = atrArr[idx] ?? null;
  const rawSlope = idx >= 4 ? slope(eFast, idx, Math.min(5, idx)) : null;
  const emaSlopePct = rawSlope != null ? Math.round(rawSlope * 100 * 1000) / 1000 : null;

  let score = 0;
  if (f != null && s != null) {
    if (f > s) score += 1.2;
    else if (f < s) score -= 1.2;
  }
  if (f != null) {
    if (price > f) score += 0.6;
    else if (price < f) score -= 0.6;
  }
  if (emaSlopePct != null) {
    if (emaSlopePct > 0.02) score += 0.7;
    else if (emaSlopePct < -0.02) score -= 0.7;
  }
  if (rVal != null) {
    if (rVal >= 54) score += 0.5;
    else if (rVal <= 46) score -= 0.5;
  }

  const bias: DirectionalBias =
    score >= 0.9 ? "bullish" : score <= -0.9 ? "bearish" : "neutral";
  const strength = Math.min(
    100,
    Math.round((Math.abs(score) / 3) * 75 + (aVal != null ? Math.min(25, aVal * 0.7) : 10)),
  );

  // Strictly causal swing pivot proximity (confirm right=2 => pv.index <= idx - 2)
  const pivots = swingPivots(bars.slice(Math.max(0, bars.length - 80)), 2, 2);
  const localEnd = Math.min(80, bars.length) - 1;
  const confirmedPivots = pivots.filter((p) => p.index <= localEnd - 2);
  const tol = atrVal && atrVal > 0 ? atrVal * 0.85 : price * 0.005;
  const nearSupport = confirmedPivots.some(
    (p) => p.kind === "low" && p.price <= price + tol * 0.3 && Math.abs(price - p.price) <= tol,
  );
  const nearResistance = confirmedPivots.some(
    (p) => p.kind === "high" && p.price >= price - tol * 0.3 && Math.abs(price - p.price) <= tol,
  );

  const notes: string[] = [];
  notes.push(`${timeframe} ${bias}`);
  if (aVal != null) notes.push(`ADX ${aVal.toFixed(0)}`);
  if (rVal != null) notes.push(`RSI ${rVal.toFixed(0)}`);
  if (nearSupport) notes.push("near support");
  if (nearResistance) notes.push("near resistance");

  return {
    timeframe,
    role,
    bias,
    strength,
    adx: aVal != null ? Math.round(aVal * 10) / 10 : null,
    rsi: rVal != null ? Math.round(rVal * 10) / 10 : null,
    emaSlopePct,
    structureNote: notes.join(" · "),
    barsUsed: bars.length,
    nearSupport,
    nearResistance,
  };
}

/**
 * Evaluates 3-tier multi-timeframe confirmation:
 * 1. Higher TF: Directional bias
 * 2. Middle TF: Structure, S/R, trend quality
 * 3. Execution TF: Entry trigger and invalidation
 *
 * Uses explicit `barsByTf` when available (e.g. from Deep MTF fetcher) or
 * strictly causal resampling of `executionBars` up to `cutoffIndex` when running
 * single-timeframe scans/backtests.
 */
export function evaluateMtfAlignment(input: {
  executionTf: string;
  direction: "buy" | "sell" | "neutral";
  executionBars: CandleBar[];
  cutoffIndex?: number;
  barsByTf?: Partial<Record<string, CandleBar[]>>;
}): MtfAlignmentReport {
  const tf = input.executionTf;
  const hierarchy =
    MTF_HIERARCHY[tf] ?? {
      executionTf: tf,
      middleTf: "4h",
      higherTf: "1d",
      middleFactor: 4,
      higherFactor: 16,
    };
  const cutoff = input.cutoffIndex ?? input.executionBars.length - 1;
  const execSlice = input.executionBars.slice(0, cutoff + 1);

  const midBars =
    input.barsByTf?.[hierarchy.middleTf] && (input.barsByTf[hierarchy.middleTf]?.length ?? 0) >= 20
      ? (input.barsByTf[hierarchy.middleTf] as CandleBar[])
      : resampleCausalBars(input.executionBars, hierarchy.middleFactor, cutoff);

  const highBars =
    input.barsByTf?.[hierarchy.higherTf] && (input.barsByTf[hierarchy.higherTf]?.length ?? 0) >= 20
      ? (input.barsByTf[hierarchy.higherTf] as CandleBar[])
      : resampleCausalBars(input.executionBars, hierarchy.higherFactor, cutoff);

  const executionSummary = analyzeTierBars(hierarchy.executionTf, "execution_trigger", execSlice);
  const middleSummary = analyzeTierBars(hierarchy.middleTf, "middle_structure", midBars);
  const higherSummary = analyzeTierBars(hierarchy.higherTf, "higher_bias", highBars);

  const desired: DirectionalBias =
    input.direction === "buy"
      ? "bullish"
      : input.direction === "sell"
        ? "bearish"
        : "neutral";
  const opposite: DirectionalBias =
    desired === "bullish" ? "bearish" : desired === "bearish" ? "bullish" : "neutral";

  const conflictWarnings: string[] = [];

  if (desired === "neutral") {
    const sameHTF = higherSummary.bias !== "neutral" && higherSummary.bias === middleSummary.bias;
    return {
      hierarchy,
      direction: "neutral",
      higherTf: higherSummary,
      middleTf: middleSummary,
      executionTf: executionSummary,
      alignmentScore: sameHTF ? 60 : 40,
      alignmentState: sameHTF ? "partial_alignment" : "conflicting",
      scoreAdjustment: 0,
      conflictWarnings: [],
      summary: `Neutral execution view; ${higherSummary.timeframe} bias is ${higherSummary.bias}, ${middleSummary.timeframe} structure is ${middleSummary.bias}.`,
    };
  }

  // Weighted alignment score: Higher TF 45%, Middle TF 35%, Execution TF 20%
  const tierMatch = (tier: TierBiasSummary): number => {
    if (tier.barsUsed < 15 || tier.bias === "neutral") return 0.5;
    if (tier.bias === desired) return 1.0;
    return 0.0;
  };

  const hMatch = tierMatch(higherSummary);
  const mMatch = tierMatch(middleSummary);
  const eMatch = tierMatch(executionSummary);

  let rawScore = (hMatch * 0.45 + mMatch * 0.35 + eMatch * 0.2) * 100;

  // Structure warnings: buying directly into middle-TF resistance or selling into support
  if (desired === "bullish" && middleSummary.nearResistance) {
    rawScore -= 8;
    conflictWarnings.push(
      `Entry runs directly into ${middleSummary.timeframe} resistance`,
    );
  }
  if (desired === "bearish" && middleSummary.nearSupport) {
    rawScore -= 8;
    conflictWarnings.push(
      `Entry sells directly into ${middleSummary.timeframe} support`,
    );
  }

  const counterHtf = higherSummary.bias === opposite && higherSummary.barsUsed >= 15;
  const counterMid = middleSummary.bias === opposite && middleSummary.barsUsed >= 15;

  if (counterHtf) {
    conflictWarnings.push(
      `Counter-trend against higher timeframe (${higherSummary.timeframe} bias is ${higherSummary.bias}, strength ${higherSummary.strength}/100)`,
    );
  }
  if (counterMid) {
    conflictWarnings.push(
      `Conflicts with middle-timeframe structure (${middleSummary.timeframe} is ${middleSummary.bias})`,
    );
  }

  const alignmentScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  let alignmentState: MtfAlignmentReport["alignmentState"];
  let scoreAdjustment = 0;

  if (higherSummary.bias === desired && middleSummary.bias === desired) {
    alignmentState = "full_alignment";
    scoreAdjustment = 7;
  } else if (counterHtf && counterMid) {
    alignmentState = "counter_trend";
    scoreAdjustment = -15;
  } else if (counterHtf) {
    alignmentState = "counter_trend";
    scoreAdjustment = -10;
  } else if (counterMid) {
    alignmentState = "conflicting";
    scoreAdjustment = -6;
  } else {
    alignmentState = "partial_alignment";
    scoreAdjustment = 2;
  }

  const summary =
    alignmentState === "full_alignment"
      ? `Full 3-tier MTF alignment (${higherSummary.timeframe} ${higherSummary.bias}, ${middleSummary.timeframe} ${middleSummary.bias}, ${executionSummary.timeframe} ${input.direction.toUpperCase()}).`
      : alignmentState === "counter_trend"
        ? `Counter-HTF ${input.direction.toUpperCase()} warning: ${higherSummary.timeframe} bias is ${higherSummary.bias} (alignment ${alignmentScore}/100).`
        : alignmentState === "conflicting"
          ? `Mixed MTF structure: ${middleSummary.timeframe} structure is ${middleSummary.bias} vs ${executionSummary.timeframe} ${input.direction.toUpperCase()} (alignment ${alignmentScore}/100).`
          : `Partial MTF alignment (${alignmentScore}/100): ${higherSummary.timeframe} ${higherSummary.bias}, ${middleSummary.timeframe} ${middleSummary.bias}.`;

  return {
    hierarchy,
    direction: input.direction,
    higherTf: higherSummary,
    middleTf: middleSummary,
    executionTf: executionSummary,
    alignmentScore,
    alignmentState,
    scoreAdjustment,
    conflictWarnings,
    summary,
  };
}
