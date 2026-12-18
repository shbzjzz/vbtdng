import type { CandleBar } from "../types.ts";
import { wilsonLower } from "./indicators.ts";
import {
  classifyMarketRegime,
  type DetailedMarketRegime,
  type RegimeSetupPerformance,
} from "./regime.ts";
import { detectSetupsAt, type SignalContext } from "./setups.ts";

const MIN_OOS_TRADES = 6;
const MIN_POOLED_EFF = 30;
const HALF_LIFE_FRAC = 1 / 3;
const SHRINK_K = 8;
const POOL_SHRINK_K = 24;
const SYMBOL_TOWARD_POOL_K = 6;

export interface ReplayTrade {
  entryIndex: number;
  exitIndex: number;
  entry: number;
  exit: number;
  r: number;
  costR: number;
  barsHeld: number;
  outcome: "win" | "loss" | "timeout";
  oos: boolean;
  ageFrac: number;
  symbol?: string;
  regime?: DetailedMarketRegime;
}

export interface ReplayParams {
  rr: number;
  atrMult: number;
  maxHold: number;
  costPct: number;
}

export function splitIndexOf(c: SignalContext): number {
  return c.params.warmup + Math.floor((c.n - c.params.warmup) * 0.7);
}

export function replayTrades(
  c: SignalContext,
  setupId: string,
  dir: 1 | -1,
  params: ReplayParams,
  symbol?: string,
): ReplayTrade[] {
  const bars = c.bars;
  const out: ReplayTrade[] = [];
  let nextAllowed = c.params.warmup;
  const span = Math.max(1, c.n - c.params.warmup);

  for (let i = c.params.warmup; i < bars.length; i++) {
    if (i < nextAllowed) continue;
    const end = i + params.maxHold;
    if (end > bars.length - 1) break;
    const hit = detectSetupsAt(c, i).find((s) => s.id === setupId && s.dir === dir);
    if (!hit) continue;
    const a = c.atr[i] ?? c.atr[i - 1];
    if (!a) continue;

    const entry = bars[i + 1].open;
    const dist = params.atrMult * a;
    const costR = (params.costPct * entry) / dist;
    const stop = dir === 1 ? entry - dist : entry + dist;
    const target = dir === 1 ? entry + dist * params.rr : entry - dist * params.rr;
    let exit = bars[end].close;
    let exitIndex = end;
    let outcome: "win" | "loss" | "timeout" = "timeout";

    for (let j = i + 1; j <= end; j++) {
      const b = bars[j];
      const hitStop = dir === 1 ? b.low <= stop : b.high >= stop;
      const hitTarget = dir === 1 ? b.high >= target : b.low <= target;
      if (hitStop) {
        exit = stop;
        exitIndex = j;
        outcome = "loss";
        break;
      }
      if (hitTarget) {
        exit = target;
        exitIndex = j;
        outcome = "win";
        break;
      }
    }

    const gross = (dir * (exit - entry)) / dist;
    const entryRegime = classifyMarketRegime(c, i).regime;
    out.push({
      entryIndex: i + 1,
      exitIndex,
      entry,
      exit,
      r: gross - costR,
      costR,
      barsHeld: exitIndex - i,
      outcome,
      oos: false,
      ageFrac: (c.n - (i + 1)) / span,
      symbol,
      regime: entryRegime,
    });
    nextAllowed = i + 1 + Math.max(2, Math.floor(params.maxHold / 2));
  }
  return out;
}

export function stats(trades: ReplayTrade[]) {
  const wins = trades.filter((t) => t.outcome === "win").length;
  const losses = trades.filter((t) => t.outcome === "loss").length;
  const timeouts = trades.length - wins - losses;
  const grossWin = trades.filter((t) => t.r > 0).reduce((a, t) => a + t.r, 0);
  const grossLoss = trades.filter((t) => t.r < 0).reduce((a, t) => a - t.r, 0);
  const n = trades.length || 1;
  return {
    trades: trades.length,
    wins,
    losses,
    timeouts,
    winRate: trades.length ? wins / trades.length : 0,
    expectancyR: trades.reduce((a, t) => a + t.r, 0) / n,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 20 : 0,
    avgBarsHeld: trades.reduce((a, t) => a + t.barsHeld, 0) / n,
  };
}

function weighted(trades: ReplayTrade[]) {
  let sw = 0;
  let sww = 0;
  let wins = 0;
  let r = 0;
  let cost = 0;
  let gw = 0;
  let gl = 0;
  for (const t of trades) {
    const w = Math.pow(0.5, t.ageFrac / HALF_LIFE_FRAC);
    sw += w;
    sww += w * w;
    if (t.outcome === "win") wins += w;
    r += w * t.r;
    cost += w * t.costR;
    if (t.r > 0) gw += w * t.r;
    else gl -= w * t.r;
  }
  return {
    n: trades.length,
    nEff: sw > 0 ? (sw * sw) / sww : 0,
    winRate: sw > 0 ? wins / sw : 0,
    expectancyR: sw > 0 ? r / sw : 0,
    costR: sw > 0 ? cost / sw : 0,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? 20 : 0,
  };
}

function calibrated(
  wr: number,
  nEff: number,
  rr: number,
  costR: number,
  prior: number,
  k: number,
) {
  const breakeven = 1 / (1 + rr);
  const prob = (nEff * wr + k * prior) / (nEff + k);
  return { breakeven, prob, expectancyR: prob * rr - (1 - prob) - costR };
}

export const pooledKey = (
  market: string,
  setupId: string,
  dir: number,
  timeframe: string,
  rr: number,
  atrMult = 1.5,
) => `${market}|${setupId}|${dir}|${timeframe}|${rr}|${atrMult}`;

export interface PooledStatsRecord {
  key: string;
  market: string;
  setupId: string;
  dir: number;
  timeframe: string;
  rr: number;
  atrMult: number;
  symbols: number;
  all: ReturnType<typeof stats>;
  outOfSample: ReturnType<typeof stats>;
  winRate: number;
  prob: number;
  breakevenWinRate: number;
  expectancyR: number;
  profitFactor: number;
  wilsonLower: number;
  nEff: number;
  validated: boolean;
  computedAt: string;
}

export function summarizeTrades(
  trades: ReplayTrade[],
  splitIndex: number,
  params: ReplayParams,
  bars: CandleBar[],
  warmup: number,
  pooled: PooledStatsRecord | null,
) {
  const inStats = stats(trades.filter((t) => t.entryIndex <= splitIndex));
  const oosTrades = trades.filter((t) => t.entryIndex > splitIndex);
  const oosStats = stats(oosTrades);
  const all = stats(trades);
  const w = weighted(trades);
  const ownValidated =
    oosStats.trades >= MIN_OOS_TRADES && oosStats.expectancyR > 0 && all.expectancyR > 0;
  const usePool = Boolean(pooled);
  const cal = calibrated(
    w.winRate,
    w.nEff,
    params.rr,
    w.costR,
    usePool ? (pooled as PooledStatsRecord).prob : 1 / (1 + params.rr),
    usePool ? SYMBOL_TOWARD_POOL_K : SHRINK_K,
  );
  const recent = trades.slice(-40);
  const winCount = recent.filter((t) => t.outcome === "win").length;
  const byRegime: Partial<Record<DetailedMarketRegime, RegimeSetupPerformance>> = {};
  const regimeGroups = new Map<DetailedMarketRegime, ReplayTrade[]>();
  for (const t of trades) {
    if (!t.regime) continue;
    const arr = regimeGroups.get(t.regime) ?? [];
    arr.push(t);
    regimeGroups.set(t.regime, arr);
  }
  for (const [reg, list] of regimeGroups) {
    const rs = stats(list);
    byRegime[reg] = {
      trades: rs.trades,
      wins: rs.wins,
      losses: rs.losses,
      winRate: rs.winRate,
      expectancyR: rs.expectancyR,
      profitFactor: Math.min(rs.profitFactor, 20),
    };
  }
  return {
    rr: params.rr,
    atrMult: params.atrMult,
    costPct: params.costPct,
    all,
    inSample: inStats,
    outOfSample: oosStats,
    byRegime,
    basis: usePool ? "pooled" : ownValidated ? "out_of_sample" : "all",
    winRate: w.winRate,
    prob: cal.prob,
    breakevenWinRate: cal.breakeven,
    grossExpectancyR: Math.round((cal.prob * params.rr - (1 - cal.prob)) * 10000) / 10000,
    costR: Math.round(w.costR * 10000) / 10000,
    expectancyR: cal.expectancyR,
    profitFactor: Math.min(w.profitFactor, 20),
    wilsonLower: wilsonLower(all.wins, all.trades),
    recentWinRate: recent.length ? winCount / recent.length : w.winRate,
    avgHoldBars: all.avgBarsHeld,
    testedBars: bars.length - warmup,
    testedFrom: bars[warmup]?.date ?? "",
    testedTo: bars[bars.length - 1]?.date ?? "",
    validated: Boolean(pooled?.validated) || ownValidated,
    nEff: w.nEff,
    pooled: pooled ?? null,
    sampleSize: pooled?.validated ? "pooled" : ownValidated ? "symbol" : "low",
  };
}

export function summarizePooled(
  trades: ReplayTrade[],
  meta: {
    market: string;
    setupId: string;
    dir: number;
    timeframe: string;
    rr: number;
    atrMult: number;
    maxHold: number;
    costPct: number;
  },
  symbols: number,
): PooledStatsRecord {
  const all = stats(trades);
  const oos = stats(trades.filter((t) => t.oos));
  const w = weighted(trades);
  const robust = oos.trades >= MIN_OOS_TRADES && oos.expectancyR > 0 && all.expectancyR > 0;
  const validated = w.nEff >= MIN_POOLED_EFF && robust;
  const cal = calibrated(w.winRate, w.nEff, meta.rr, w.costR, 1 / (1 + meta.rr), POOL_SHRINK_K);
  return {
    key: pooledKey(meta.market, meta.setupId, meta.dir, meta.timeframe, meta.rr, meta.atrMult),
    market: meta.market,
    setupId: meta.setupId,
    dir: meta.dir,
    timeframe: meta.timeframe,
    rr: meta.rr,
    atrMult: meta.atrMult,
    symbols,
    all,
    outOfSample: oos,
    winRate: w.winRate,
    prob: cal.prob,
    breakevenWinRate: cal.breakeven,
    expectancyR: cal.expectancyR,
    profitFactor: Math.min(w.profitFactor, 20),
    wilsonLower: wilsonLower(all.wins, all.trades),
    nEff: w.nEff,
    validated,
    computedAt: new Date().toISOString(),
  };
}

export function validateSetup(
  c: SignalContext,
  setupId: string,
  dir: 1 | -1,
  params: ReplayParams,
  pooled: PooledStatsRecord | null,
  symbol: string,
) {
  const trades = replayTrades(c, setupId, dir, params, symbol);
  const splitIndex = splitIndexOf(c);
  for (const t of trades) t.oos = t.entryIndex > splitIndex;
  return {
    stats: {
      setupId,
      dir,
      ...summarizeTrades(trades, splitIndex, params, c.bars, c.params.warmup, pooled),
    },
    trades,
  };
}

export type SetupStats = ReturnType<typeof validateSetup>["stats"];

