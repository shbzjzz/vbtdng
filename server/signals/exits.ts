import { classifyMarketRegime, type DetailedMarketRegime } from "./regime.ts";
import { detectSetupsAt, type SignalContext } from "./setups.ts";
import { splitIndexOf, type ReplayParams } from "./validate.ts";

export type ExitStrategyKind =
  | "fixed_target"
  | "partial_profit"
  | "breakeven_move"
  | "trailing_stop"
  | "time_based_exit";

export interface ExitStrategyMetrics {
  strategy: ExitStrategyKind;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netExpectancyR: number;
  totalNetR: number;
  profitFactor: number;
  maxDrawdownR: number;
  avgBarsHeld: number;
}

export interface ExitStrategyComparisonReport {
  setupId: string;
  direction: 1 | -1;
  oosOnly: boolean;
  splitIndex: number;
  strategies: Record<ExitStrategyKind, ExitStrategyMetrics>;
  bestOverall: ExitStrategyKind | null;
  bestByRegime: Partial<
    Record<
      DetailedMarketRegime,
      {
        bestStrategy: ExitStrategyKind;
        netExpectancyR: number;
        trades: number;
      }
    >
  >;
  summary: string;
}

interface SimTrade {
  r: number;
  barsHeld: number;
  regime: DetailedMarketRegime;
}

function summarizeSimTrades(
  strategy: ExitStrategyKind,
  trades: SimTrade[],
): ExitStrategyMetrics {
  const n = trades.length;
  const wins = trades.filter((t) => t.r > 0).length;
  const losses = trades.filter((t) => t.r <= 0).length;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  let grossWin = 0;
  let grossLoss = 0;

  for (const t of trades) {
    equity += t.r;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
    if (t.r > 0) grossWin += t.r;
    else grossLoss -= t.r;
  }

  return {
    strategy,
    trades: n,
    wins,
    losses,
    winRate: n ? Math.round((wins / n) * 10000) / 100 : 0,
    netExpectancyR: n ? Math.round((equity / n) * 1000) / 1000 : 0,
    totalNetR: Math.round(equity * 1000) / 1000,
    profitFactor:
      grossLoss > 0
        ? Math.min(20, Math.round((grossWin / grossLoss) * 1000) / 1000)
        : grossWin > 0
          ? 20
          : 0,
    maxDrawdownR: Math.round(maxDd * 1000) / 1000,
    avgBarsHeld: n
      ? Math.round((trades.reduce((a, t) => a + t.barsHeld, 0) / n) * 10) / 10
      : 0,
  };
}

function simulateSingleTrade(
  ctx: SignalContext,
  entryBar: number,
  dir: 1 | -1,
  dist: number,
  params: ReplayParams,
  strategy: ExitStrategyKind,
): { r: number; barsHeld: number } {
  const bars = ctx.bars;
  const entry = bars[entryBar].open;
  const costR = (params.costPct * entry) / dist;
  const initialStop = dir === 1 ? entry - dist : entry + dist;
  const target = dir === 1 ? entry + dist * params.rr : entry - dist * params.rr;
  const maxBars =
    strategy === "time_based_exit"
      ? Math.max(4, Math.round(params.maxHold * 0.6))
      : params.maxHold;
  const end = Math.min(bars.length - 1, entryBar - 1 + maxBars);

  let stop = initialStop;
  let partialTaken = false;
  let realizedPartR = 0;
  let remainingWeight = 1.0;
  let bestFavorable = entry;
  let exitPrice = bars[end].close;
  let exitIndex = end;

  for (let j = entryBar; j <= end; j++) {
    const b = bars[j];
    const hitStop = dir === 1 ? b.low <= stop : b.high >= stop;
    const hitTarget = dir === 1 ? b.high >= target : b.low <= target;

    // Conservative intrabar tie-break: stop wins if both touched in the same bar
    if (hitStop) {
      exitPrice = stop;
      exitIndex = j;
      break;
    }

    if (strategy === "partial_profit" && !partialTaken) {
      const oneRPrice = dir === 1 ? entry + dist : entry - dist;
      const hitOneR = dir === 1 ? b.high >= oneRPrice : b.low <= oneRPrice;
      if (hitOneR) {
        partialTaken = true;
        realizedPartR += 0.5 * 1.0;
        remainingWeight = 0.5;
        stop = entry; // move runner to breakeven
      }
    }

    if (hitTarget) {
      exitPrice = target;
      exitIndex = j;
      break;
    }

    // Update trailing/breakeven AFTER bar j resolves (zero intrabar look-ahead for next bar j+1)
    if (dir === 1) {
      if (b.high > bestFavorable) bestFavorable = b.high;
    } else {
      if (b.low < bestFavorable) bestFavorable = b.low;
    }

    const favR = (dir * (bestFavorable - entry)) / dist;
    if (strategy === "breakeven_move" && favR >= 1.0) {
      stop = dir === 1 ? Math.max(stop, entry) : Math.min(stop, entry);
    } else if (strategy === "trailing_stop" && favR >= 0.8) {
      const trailDist = dist * 0.85;
      const candidateStop = dir === 1 ? bestFavorable - trailDist : bestFavorable + trailDist;
      stop = dir === 1 ? Math.max(stop, candidateStop) : Math.min(stop, candidateStop);
    }
  }

  const remainingR = remainingWeight * ((dir * (exitPrice - entry)) / dist);
  const netR = realizedPartR + remainingR - costR;
  return { r: netR, barsHeld: exitIndex - entryBar + 1 };
}

/**
 * Compares 5 exit strategies strictly out-of-sample (bars after `splitIndexOf(ctx)`)
 * using full transaction costs and per-regime breakdowns.
 */
export function compareExitStrategiesOos(
  ctx: SignalContext,
  setupId: string,
  dir: 1 | -1,
  params: ReplayParams,
  options?: { oosOnly?: boolean },
): ExitStrategyComparisonReport {
  const oosOnly = options?.oosOnly ?? true;
  const splitIdx = splitIndexOf(ctx);
  const startBar = oosOnly ? Math.max(ctx.params.warmup, splitIdx) : ctx.params.warmup;

  const entries: Array<{ signalBar: number; entryBar: number; dist: number; regime: DetailedMarketRegime }> = [];
  let nextAllowed = startBar;
  for (let i = startBar; i < ctx.bars.length; i++) {
    if (i < nextAllowed) continue;
    if (i + params.maxHold > ctx.bars.length - 1) break;
    const hit = detectSetupsAt(ctx, i).find((s) => s.id === setupId && s.dir === dir);
    if (!hit) continue;
    const a = ctx.atr[i] ?? ctx.atr[i - 1];
    if (!a || !(a > 0)) continue;
    const regime = classifyMarketRegime(ctx, i).regime;
    entries.push({ signalBar: i, entryBar: i + 1, dist: params.atrMult * a, regime });
    nextAllowed = i + 1 + Math.max(2, Math.floor(params.maxHold / 2));
  }

  const allKinds: ExitStrategyKind[] = [
    "fixed_target",
    "partial_profit",
    "breakeven_move",
    "trailing_stop",
    "time_based_exit",
  ];

  const byStrategyTrades = new Map<ExitStrategyKind, SimTrade[]>();
  const strategies = {} as Record<ExitStrategyKind, ExitStrategyMetrics>;

  for (const kind of allKinds) {
    const simTrades: SimTrade[] = entries.map((e) => {
      const res = simulateSingleTrade(ctx, e.entryBar, dir, e.dist, params, kind);
      return { r: res.r, barsHeld: res.barsHeld, regime: e.regime };
    });
    byStrategyTrades.set(kind, simTrades);
    strategies[kind] = summarizeSimTrades(kind, simTrades);
  }

  const ranked = [...allKinds].sort(
    (a, b) => strategies[b].netExpectancyR - strategies[a].netExpectancyR,
  );
  const bestOverall = entries.length > 0 ? ranked[0] : null;

  // Per-regime best exit strategy (evaluated strictly on OOS trades in that regime)
  const regimesSeen = new Set<DetailedMarketRegime>(entries.map((e) => e.regime));
  const bestByRegime: ExitStrategyComparisonReport["bestByRegime"] = {};

  for (const reg of regimesSeen) {
    let bestKind: ExitStrategyKind = "fixed_target";
    let bestExp = -Infinity;
    let count = 0;
    for (const kind of allKinds) {
      const subset = (byStrategyTrades.get(kind) ?? []).filter((t) => t.regime === reg);
      if (!subset.length) continue;
      count = subset.length;
      const exp = subset.reduce((a, t) => a + t.r, 0) / subset.length;
      if (exp > bestExp) {
        bestExp = exp;
        bestKind = kind;
      }
    }
    if (count > 0) {
      bestByRegime[reg] = {
        bestStrategy: bestKind,
        netExpectancyR: Math.round(bestExp * 1000) / 1000,
        trades: count,
      };
    }
  }

  const summary =
    entries.length === 0
      ? `No ${oosOnly ? "out-of-sample " : ""}trades for ${setupId} (${dir === 1 ? "long" : "short"}) to compare exits.`
      : `OOS exit comparison (${entries.length} trades): best=${bestOverall} (${strategies[bestOverall!].netExpectancyR >= 0 ? "+" : ""}${strategies[bestOverall!].netExpectancyR.toFixed(2)}R, PF ${strategies[bestOverall!].profitFactor.toFixed(2)}, MaxDD ${strategies[bestOverall!].maxDrawdownR.toFixed(2)}R).`;

  return {
    setupId,
    direction: dir,
    oosOnly,
    splitIndex: splitIdx,
    strategies,
    bestOverall,
    bestByRegime,
    summary,
  };
}

/**
 * Recommends an exit profile aligned to the current market regime when no
 * instrument-specific OOS exit comparison overrides it.
 */
export function defaultExitStrategyForRegime(
  regime: DetailedMarketRegime,
): { strategy: ExitStrategyKind; rationale: string } {
  switch (regime) {
    case "strong_uptrend":
    case "strong_downtrend":
      return {
        strategy: "trailing_stop",
        rationale: "Strong trend favors letting runners extend with an ATR trailing stop after +0.8R",
      };
    case "range_bound":
      return {
        strategy: "fixed_target",
        rationale: "Range-bound markets revert near boundaries; fixed target captures mean reversion cleanly",
      };
    case "volatility_expansion":
      return {
        strategy: "partial_profit",
        rationale: "Expanded volatility increases whipsaw risk; banking 50% at +1R and moving stop to BE protects gains",
      };
    case "volatility_contraction":
      return {
        strategy: "breakeven_move",
        rationale: "Post-squeeze moves can fake out; moving stop to breakeven at +1R reduces false-breakout drawdowns",
      };
    case "weak_trend":
    case "transition":
    default:
      return {
        strategy: "time_based_exit",
        rationale: "Weak or transitional regimes stall frequently; tighter time-based exit prevents capital drag",
      };
  }
}
