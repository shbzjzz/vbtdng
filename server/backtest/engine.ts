import { detectMarket } from "../market/detect.ts";
import { COST_MODEL_BY_MARKET } from "../signals/costs.ts";
import { bollinger, macd, rsi as rsiCalc, sma as smaCalc } from "../signals/indicators.ts";
import type { CandleBar, MarketKind } from "../types.ts";

export type BacktestStrategy =
  | "sma_cross"
  | "rsi"
  | "buy_hold"
  | "macd_cross"
  | "bb_mean_reversion";

export interface BacktestParams {
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
  spreadBps?: number;
  fast?: number;
  slow?: number;
  rsiPeriod?: number;
  oversold?: number;
  overbought?: number;
  bbPeriod?: number;
  bbStd?: number;
  allowShorts?: boolean;
  stopLossPct?: number | null;
  takeProfitPct?: number | null;
  trailingStopPct?: number | null;
  timeframe?: string;
  market?: MarketKind | string;
}

export interface BacktestTrade {
  side: "long" | "short";
  entryDate: string;
  exitDate: string | null;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  pnl: number;
  returnPct: number;
  bars: number;
  reason: string;
}

export interface BacktestMetrics {
  totalReturnPct: number;
  benchmarkReturnPct: number;
  excessReturnPct: number;
  annualizedReturnPct: number;
  annualizedVolPct: number;
  sharpe: number;
  sortino: number | null;
  maxDrawdownPct: number;
  calmar: number | null;
  winRatePct: number | null;
  winRateInclOpenPct: number | null;
  profitFactor: number | null;
  tradeCount: number;
  closedTradeCount: number;
  openTradeCount: number;
  openUnrealizedPnl: number;
  avgHoldBars: number | null;
  totalFees: number;
  totalSlippageAndSpread: number;
  finalEquity: number;
  initialCapital: number;
  firstDate: string;
  lastDate: string;
  bars: number;
}

export interface BacktestSliceSummary {
  bars: number;
  firstDate: string;
  lastDate: string;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  winRatePct: number | null;
  tradeCount: number;
}

export interface WalkForwardFold {
  fold: number;
  trainRange: string;
  testRange: string;
  testReturnPct: number;
  benchmarkReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  tradeCount: number;
}

export interface MonteCarloSummary {
  runs: number;
  tradesSampled: number;
  returnP5Pct: number;
  returnMedianPct: number;
  returnP95Pct: number;
  maxDrawdownP5Pct: number;
  maxDrawdownMedianPct: number;
  maxDrawdownP95Pct: number;
  probabilityOfLossPct: number;
}

export interface SensitivityPoint {
  label: string;
  totalReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  tradeCount: number;
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  equity: Array<{ date: string; strategy: number; benchmark: number; drawdown: number }>;
  trades: BacktestTrade[];
  inSample: BacktestSliceSummary | null;
  outOfSample: BacktestSliceSummary | null;
  walkForward: WalkForwardFold[];
  monteCarlo: MonteCarloSummary | null;
  sensitivity: SensitivityPoint[];
  warnings: string[];
  timeframe: string;
  executionModel: {
    lookAheadFree: boolean;
    fillConvention: string;
    feeBps: number;
    slippageBps: number;
    spreadBps: number;
  };
}

export const DEFAULT_COSTS_BY_MARKET: Record<
  string,
  { feeBps: number; slippageBps: number; spreadBps: number }
> = COST_MODEL_BY_MARKET;

function estimateBarsPerYear(bars: CandleBar[]): number {
  if (bars.length < 3) return 252;
  const first = Date.parse(bars[0].date);
  const last = Date.parse(bars[bars.length - 1].date);
  const days = Number.isFinite(first) && Number.isFinite(last)
    ? Math.max((last - first) / 86_400_000, 1)
    : Math.max(bars.length, 1);
  return Math.max(12, Math.round((bars.length / days) * 365));
}

/**
 * Compute target directional intent for bar `i` using ONLY data closed up to `i - 1` (zero look-ahead).
 * Returns +1 (long), -1 (short if allowShorts else flat 0), or 0 (flat).
 */
function buildTargetPositions(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams,
): Array<-1 | 0 | 1> {
  const n = bars.length;
  const closes = bars.map((b) => b.close);
  const out = new Array<-1 | 0 | 1>(n).fill(0);
  const allowShorts = Boolean(params.allowShorts);

  if (strategy === "buy_hold") {
    for (let i = 1; i < n; i++) out[i] = 1;
    return out;
  }

  if (strategy === "sma_cross") {
    const fast = Math.max(2, Math.round(params.fast ?? 20));
    const slow = Math.max(fast + 1, Math.round(params.slow ?? 50));
    const f = smaCalc(closes, fast);
    const s = smaCalc(closes, slow);
    for (let i = 1; i < n; i++) {
      const fv = f[i - 1];
      const sv = s[i - 1];
      if (fv != null && sv != null) {
        if (fv > sv) out[i] = 1;
        else if (fv < sv) out[i] = allowShorts ? -1 : 0;
      }
    }
    return out;
  }

  if (strategy === "rsi") {
    const period = Math.max(2, Math.round(params.rsiPeriod ?? 14));
    const oversold = params.oversold ?? 30;
    const overbought = params.overbought ?? 70;
    const r = rsiCalc(closes, period);
    let state: -1 | 0 | 1 = 0;
    for (let i = 1; i < n; i++) {
      const prev = r[i - 1];
      if (prev != null) {
        if (prev < oversold) state = 1;
        else if (prev > overbought) state = allowShorts ? -1 : 0;
        else if (state === -1 && prev < 50) state = 0;
      }
      out[i] = state;
    }
    return out;
  }

  if (strategy === "macd_cross") {
    const m = macd(closes);
    for (let i = 1; i < n; i++) {
      const h = m.hist[i - 1];
      if (h != null) {
        if (h > 0) out[i] = 1;
        else if (h < 0) out[i] = allowShorts ? -1 : 0;
      }
    }
    return out;
  }

  // bb_mean_reversion
  const bb = bollinger(closes, Math.max(5, Math.round(params.bbPeriod ?? 20)), params.bbStd ?? 2);
  let state: -1 | 0 | 1 = 0;
  for (let i = 1; i < n; i++) {
    const c = closes[i - 1];
    const lo = bb.lower[i - 1];
    const mid = bb.middle[i - 1];
    const hi = bb.upper[i - 1];
    if (lo != null && mid != null && hi != null) {
      if (c < lo) state = 1;
      else if (c > hi) state = allowShorts ? -1 : 0;
      else if (state === 1 && c >= mid) state = 0;
      else if (state === -1 && c <= mid) state = 0;
    }
    out[i] = state;
  }
  return out;
}

function runCoreSimulation(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams,
): {
  metrics: BacktestMetrics;
  equity: BacktestResult["equity"];
  trades: BacktestTrade[];
  costs: { feeBps: number; slippageBps: number; spreadBps: number };
} {
  const market = params.market ?? "us";
  const mDefaults = DEFAULT_COSTS_BY_MARKET[market] ?? DEFAULT_COSTS_BY_MARKET.us;
  const initialCapital = Math.max(100, params.initialCapital ?? 10_000);
  const feeBps = Math.max(0, params.feeBps ?? mDefaults.feeBps);
  const slipBps = Math.max(0, params.slippageBps ?? mDefaults.slippageBps);
  const spreadBps = Math.max(0, params.spreadBps ?? mDefaults.spreadBps);
  const halfSpreadRatio = spreadBps / 20_000;
  const slipRatio = slipBps / 10_000;
  const feeRatio = feeBps / 10_000;

  const slPct =
    params.stopLossPct != null && params.stopLossPct > 0 ? params.stopLossPct / 100 : null;
  const tpPct =
    params.takeProfitPct != null && params.takeProfitPct > 0 ? params.takeProfitPct / 100 : null;
  const trailPct =
    params.trailingStopPct != null && params.trailingStopPct > 0
      ? params.trailingStopPct / 100
      : null;

  const n = bars.length;
  const closes = bars.map((b) => b.close);
  const targets = buildTargetPositions(bars, strategy, params);

  let cash = initialCapital;
  let posSide: -1 | 0 | 1 = 0;
  let qty = 0;
  let entryPrice = 0;
  let entryDate = "";
  let entryIdx = 0;
  let totalFees = 0;
  let totalFriction = 0;
  let trailingWatermark = 0;
  const trades: BacktestTrade[] = [];
  const equity: BacktestResult["equity"] = [];
  let peak = initialCapital;

  const markEquity = (i: number) => {
    const unrealized = posSide === 0 ? 0 : posSide * qty * (bars[i].close - entryPrice);
    const value = cash + (posSide !== 0 ? qty * entryPrice : 0) + unrealized;
    peak = Math.max(peak, value);
    const bench = (bars[i].close / bars[0].close) * initialCapital;
    equity.push({
      date: bars[i].date,
      strategy: value,
      benchmark: bench,
      drawdown: peak > 0 ? ((value - peak) / peak) * 100 : 0,
    });
  };

  const openPosition = (side: -1 | 1, idx: number) => {
    const rawOpen = bars[idx].open;
    const fill =
      side === 1
        ? rawOpen * (1 + halfSpreadRatio + slipRatio)
        : rawOpen * (1 - halfSpreadRatio - slipRatio);
    const spendable = cash / (1 + feeRatio);
    const buyQty = spendable > 0 && fill > 0 ? spendable / fill : 0;
    if (buyQty <= 0) return;
    const notional = buyQty * fill;
    const fee = notional * feeRatio;
    const friction = buyQty * Math.abs(fill - rawOpen);
    cash -= notional + fee;
    totalFees += fee;
    totalFriction += friction;
    posSide = side;
    qty = buyQty;
    entryPrice = fill;
    entryDate = bars[idx].date;
    entryIdx = idx;
    trailingWatermark = fill;
  };

  const closePosition = (rawExit: number, idx: number, reason: string, applySlip: boolean) => {
    if (posSide === 0 || qty <= 0) return;
    const execPrice = applySlip
      ? posSide === 1
        ? rawExit * (1 - halfSpreadRatio - slipRatio)
        : rawExit * (1 + halfSpreadRatio + slipRatio)
      : rawExit;
    const exitNotional = qty * execPrice;
    const fee = exitNotional * feeRatio;
    const friction = qty * Math.abs(execPrice - rawExit);
    const grossPnl = posSide * qty * (execPrice - entryPrice);
    const netPnl = grossPnl - fee;
    cash += qty * entryPrice + netPnl;
    totalFees += fee;
    totalFriction += friction;
    const retPct = posSide * ((execPrice - entryPrice) / entryPrice) * 100;
    trades.push({
      side: posSide === 1 ? "long" : "short",
      entryDate,
      exitDate: bars[idx].date,
      entryPrice,
      exitPrice: execPrice,
      qty,
      pnl: netPnl,
      returnPct: retPct,
      bars: idx - entryIdx,
      reason,
    });
    posSide = 0;
    qty = 0;
    entryPrice = 0;
    trailingWatermark = 0;
  };

  for (let i = 1; i < n; i++) {
    const want = targets[i];

    // Signal transition on bar i open
    if (posSide !== 0 && want !== posSide) {
      closePosition(bars[i].open, i, want === 0 ? "signal exit" : "signal flip", true);
    }
    if (posSide === 0 && want !== 0) {
      openPosition(want, i);
    }

    // Intrabar protective stop/target checks (conservatively stop first)
    if (posSide !== 0 && qty > 0) {
      const b = bars[i];
      if (trailPct != null) {
        trailingWatermark =
          posSide === 1
            ? Math.max(trailingWatermark, b.high)
            : Math.min(trailingWatermark, b.low);
      }
      const fixedStop =
        slPct != null
          ? posSide === 1
            ? entryPrice * (1 - slPct)
            : entryPrice * (1 + slPct)
          : null;
      const trailStop =
        trailPct != null
          ? posSide === 1
            ? trailingWatermark * (1 - trailPct)
            : trailingWatermark * (1 + trailPct)
          : null;

      let effectiveStop: number | null = fixedStop;
      let stopReason = "stop_loss";
      if (trailStop != null) {
        if (effectiveStop == null) {
          effectiveStop = trailStop;
          stopReason = "trailing_stop";
        } else if (posSide === 1 ? trailStop > effectiveStop : trailStop < effectiveStop) {
          effectiveStop = trailStop;
          stopReason = "trailing_stop";
        }
      }

      const target =
        tpPct != null
          ? posSide === 1
            ? entryPrice * (1 + tpPct)
            : entryPrice * (1 - tpPct)
          : null;

      const hitStop =
        effectiveStop != null &&
        (posSide === 1 ? b.low <= effectiveStop : b.high >= effectiveStop);
      const hitTarget =
        target != null && (posSide === 1 ? b.high >= target : b.low <= target);

      if (hitStop && effectiveStop != null) {
        const gapped =
          posSide === 1 ? Math.min(b.open, effectiveStop) : Math.max(b.open, effectiveStop);
        closePosition(gapped, i, stopReason, true);
      } else if (hitTarget && target != null) {
        closePosition(target, i, "take_profit", false);
      }
    }

    markEquity(i);
  }

  if (posSide !== 0 && qty > 0) {
    const lastIdx = n - 1;
    const unrealized = posSide * qty * (closes[lastIdx] - entryPrice);
    trades.push({
      side: posSide === 1 ? "long" : "short",
      entryDate,
      exitDate: null,
      entryPrice,
      exitPrice: closes[lastIdx],
      qty,
      pnl: unrealized,
      returnPct: posSide * ((closes[lastIdx] - entryPrice) / entryPrice) * 100,
      bars: lastIdx - entryIdx,
      reason: "open at end of window",
    });
  }

  const finalEquity =
    cash + (posSide !== 0 ? qty * entryPrice + posSide * qty * (closes[n - 1] - entryPrice) : 0);
  const totalReturnPct = ((finalEquity - initialCapital) / initialCapital) * 100;
  const benchmarkReturnPct = ((closes[n - 1] - closes[0]) / closes[0]) * 100;

  const rets: number[] = [];
  for (let i = 1; i < equity.length; i++) {
    if (equity[i - 1].strategy > 0) {
      rets.push(equity[i].strategy / equity[i - 1].strategy - 1);
    }
  }
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const variance =
    rets.length > 1 ? rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1) : 0;
  const vol = Math.sqrt(variance);
  const barsPerYear = estimateBarsPerYear(bars);
  const ratio = Math.max(0.01, finalEquity / initialCapital);
  const annualReturn = (Math.pow(ratio, barsPerYear / Math.max(n - 1, 1)) - 1) * 100;
  const annualVol = vol * Math.sqrt(barsPerYear) * 100;
  const sharpe = annualVol > 0 ? annualReturn / annualVol : 0;
  const downside = rets.filter((r) => r < 0);
  const downsideVol = downside.length
    ? Math.sqrt(downside.reduce((a, b) => a + b * b, 0) / downside.length) *
      Math.sqrt(barsPerYear) *
      100
    : 0;
  const sortino = downsideVol > 0 ? annualReturn / downsideVol : null;
  const maxDD = Math.min(...equity.map((e) => e.drawdown), 0);
  const calmar = maxDD < 0 ? annualReturn / Math.abs(maxDD) : null;
  const closed = trades.filter((t) => t.exitDate != null);
  const openTrades = trades.filter((t) => t.exitDate == null);
  const openUnrealizedPnl = openTrades.reduce((a, t) => a + t.pnl, 0);
  const wins = closed.filter((t) => t.pnl > 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(closed.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0));
  const openWins = openTrades.filter((t) => t.pnl > 0).length;
  const totalTradesForWinRate = closed.length + openTrades.length;
  const winRateInclOpenPct =
    totalTradesForWinRate > 0 ? ((wins.length + openWins) / totalTradesForWinRate) * 100 : null;

  return {
    metrics: {
      totalReturnPct,
      benchmarkReturnPct,
      excessReturnPct: totalReturnPct - benchmarkReturnPct,
      annualizedReturnPct: annualReturn,
      annualizedVolPct: annualVol,
      sharpe,
      sortino,
      maxDrawdownPct: maxDD,
      calmar,
      winRatePct: closed.length ? (wins.length / closed.length) * 100 : null,
      winRateInclOpenPct,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      tradeCount: trades.length,
      closedTradeCount: closed.length,
      openTradeCount: openTrades.length,
      openUnrealizedPnl,
      avgHoldBars: closed.length
        ? closed.reduce((a, t) => a + t.bars, 0) / closed.length
        : null,
      totalFees,
      totalSlippageAndSpread: totalFriction,
      finalEquity,
      initialCapital,
      firstDate: bars[0]?.date ?? "",
      lastDate: bars[n - 1]?.date ?? "",
      bars: n,
    },
    equity,
    trades,
    costs: { feeBps, slippageBps: slipBps, spreadBps },
  };
}

function summarizeSlice(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams,
): BacktestSliceSummary | null {
  if (bars.length < 25) return null;
  const res = runCoreSimulation(bars, strategy, params);
  return {
    bars: bars.length,
    firstDate: bars[0].date,
    lastDate: bars[bars.length - 1].date,
    totalReturnPct: res.metrics.totalReturnPct,
    benchmarkReturnPct: res.metrics.benchmarkReturnPct,
    sharpe: res.metrics.sharpe,
    maxDrawdownPct: res.metrics.maxDrawdownPct,
    winRatePct: res.metrics.winRatePct,
    tradeCount: res.metrics.tradeCount,
  };
}

function runWalkForward(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams,
  folds = 4,
): WalkForwardFold[] {
  if (bars.length < 140) return [];
  const foldSize = Math.floor(bars.length / (folds + 1));
  if (foldSize < 25) return [];
  const out: WalkForwardFold[] = [];

  for (let f = 0; f < folds; f++) {
    const trainStart = f * foldSize;
    const trainEnd = trainStart + foldSize * 2;
    const testStart = trainEnd;
    const testEnd = Math.min(bars.length, testStart + foldSize);
    if (testEnd - testStart < 20) break;

    const testBars = bars.slice(testStart, testEnd);
    const sim = runCoreSimulation(testBars, strategy, params);
    out.push({
      fold: f + 1,
      trainRange: `${bars[trainStart].date} -> ${bars[trainEnd - 1].date}`,
      testRange: `${testBars[0].date} -> ${testBars[testBars.length - 1].date}`,
      testReturnPct: sim.metrics.totalReturnPct,
      benchmarkReturnPct: sim.metrics.benchmarkReturnPct,
      sharpe: sim.metrics.sharpe,
      maxDrawdownPct: sim.metrics.maxDrawdownPct,
      tradeCount: sim.metrics.tradeCount,
    });
  }
  return out;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runMonteCarlo(trades: BacktestTrade[], runs = 200): MonteCarloSummary | null {
  const closed = trades.filter((t) => t.exitDate != null);
  if (closed.length < 5) return null;
  const rets = closed.map((t) => Math.max(-0.95, t.returnPct / 100));
  const rng = mulberry32(133742);
  const finalRets: number[] = [];
  const maxDDs: number[] = [];

  for (let r = 0; r < runs; r++) {
    let eq = 1;
    let peak = 1;
    let worstDD = 0;
    for (let k = 0; k < rets.length; k++) {
      const idx = Math.floor(rng() * rets.length);
      eq *= 1 + rets[idx];
      if (eq > peak) peak = eq;
      const dd = ((eq - peak) / peak) * 100;
      if (dd < worstDD) worstDD = dd;
    }
    finalRets.push((eq - 1) * 100);
    maxDDs.push(worstDD);
  }

  finalRets.sort((a, b) => a - b);
  maxDDs.sort((a, b) => a - b);
  const pctAt = (arr: number[], p: number) =>
    arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * p)))];
  const losses = finalRets.filter((v) => v < 0).length;

  return {
    runs,
    tradesSampled: rets.length,
    returnP5Pct: pctAt(finalRets, 0.05),
    returnMedianPct: pctAt(finalRets, 0.5),
    returnP95Pct: pctAt(finalRets, 0.95),
    maxDrawdownP5Pct: pctAt(maxDDs, 0.05),
    maxDrawdownMedianPct: pctAt(maxDDs, 0.5),
    maxDrawdownP95Pct: pctAt(maxDDs, 0.95),
    probabilityOfLossPct: (losses / runs) * 100,
  };
}

function runSensitivity(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams,
): SensitivityPoint[] {
  if (bars.length < 60 || strategy === "buy_hold") return [];
  const variants: Array<{ label: string; patch: Partial<BacktestParams> }> = [];

  if (strategy === "sma_cross") {
    const fast = Math.max(4, params.fast ?? 20);
    const slow = Math.max(fast + 2, params.slow ?? 50);
    variants.push(
      { label: `SMA ${Math.max(3, fast - 5)}/${Math.max(fast + 2, slow - 10)}`, patch: { fast: Math.max(3, fast - 5), slow: Math.max(fast + 2, slow - 10) } },
      { label: `SMA ${fast}/${slow} (base)`, patch: { fast, slow } },
      { label: `SMA ${fast + 5}/${slow + 15}`, patch: { fast: fast + 5, slow: slow + 15 } },
    );
  } else if (strategy === "rsi") {
    const p = Math.max(4, params.rsiPeriod ?? 14);
    variants.push(
      { label: `RSI(${Math.max(4, p - 4)}) 25/75`, patch: { rsiPeriod: Math.max(4, p - 4), oversold: 25, overbought: 75 } },
      { label: `RSI(${p}) 30/70 (base)`, patch: { rsiPeriod: p, oversold: 30, overbought: 70 } },
      { label: `RSI(${p + 4}) 35/65`, patch: { rsiPeriod: p + 4, oversold: 35, overbought: 65 } },
    );
  } else if (strategy === "bb_mean_reversion") {
    const p = Math.max(10, params.bbPeriod ?? 20);
    variants.push(
      { label: `BB(${p}, 1.5σ)`, patch: { bbPeriod: p, bbStd: 1.5 } },
      { label: `BB(${p}, 2.0σ) (base)`, patch: { bbPeriod: p, bbStd: 2.0 } },
      { label: `BB(${p}, 2.5σ)`, patch: { bbPeriod: p, bbStd: 2.5 } },
    );
  } else {
    variants.push(
      { label: "Long only", patch: { allowShorts: false } },
      { label: "Long + Short", patch: { allowShorts: true } },
      { label: "Long + Short (3% SL)", patch: { allowShorts: true, stopLossPct: 3 } },
    );
  }

  return variants.map((v) => {
    const sim = runCoreSimulation(bars, strategy, { ...params, ...v.patch });
    return {
      label: v.label,
      totalReturnPct: sim.metrics.totalReturnPct,
      sharpe: sim.metrics.sharpe,
      maxDrawdownPct: sim.metrics.maxDrawdownPct,
      tradeCount: sim.metrics.tradeCount,
    };
  });
}

export function runBacktest(
  bars: CandleBar[],
  strategy: BacktestStrategy,
  params: BacktestParams = {},
): BacktestResult {
  if (!bars.length) {
    throw new Error("No bars provided for backtest");
  }
  const sim = runCoreSimulation(bars, strategy, params);
  const split = Math.floor(bars.length * 0.7);
  const inSample = summarizeSlice(bars.slice(0, split), strategy, params);
  const outOfSample = summarizeSlice(bars.slice(split), strategy, params);
  const walkForward = runWalkForward(bars, strategy, params);
  const monteCarlo = runMonteCarlo(sim.trades, 200);
  const sensitivity = runSensitivity(bars, strategy, params);

  const warnings: string[] = [];
  if (sim.metrics.closedTradeCount < 15) {
    warnings.push(
      `Low statistical sample (${sim.metrics.closedTradeCount} closed trades < 15 minimum) — metrics carry high variance.`,
    );
  }
  if (bars.length < 150) {
    warnings.push(`Short history window (${bars.length} bars) — test across more market regimes.`);
  }
  if (
    inSample &&
    outOfSample &&
    inSample.totalReturnPct > 10 &&
    outOfSample.totalReturnPct < 0
  ) {
    warnings.push(
      "Out-of-sample degradation detected: strategy profited in-sample but lost money out-of-sample (overfitting risk).",
    );
  }

  if (sim.metrics.openTradeCount > 0) {
    warnings.push(
      `Includes ${sim.metrics.openTradeCount} open position(s) at end of window (unrealized P&L ${
        sim.metrics.openUnrealizedPnl >= 0 ? "+" : "-"
      }$${Math.abs(sim.metrics.openUnrealizedPnl).toFixed(2)}); Win Rate reflects closed trades only.`,
    );
  }
  const totalCostDragPct =
    sim.metrics.initialCapital > 0
      ? ((sim.metrics.totalFees + sim.metrics.totalSlippageAndSpread) / sim.metrics.initialCapital) * 100
      : 0;
  if (totalCostDragPct > 2.0) {
    warnings.push(
      `High transaction cost drag: estimated fees + spread/slippage consumed ${totalCostDragPct.toFixed(2)}% of starting capital.`,
    );
  }

  return {
    metrics: sim.metrics,
    equity: sim.equity,
    trades: sim.trades,
    inSample,
    outOfSample,
    walkForward,
    monteCarlo,
    sensitivity,
    warnings,
    timeframe: params.timeframe ?? "1d",
    executionModel: {
      lookAheadFree: true,
      fillConvention: "Signal evaluated at prior bar close; executed at next bar open + shared market spread/slippage",
      feeBps: sim.costs.feeBps,
      slippageBps: sim.costs.slippageBps,
      spreadBps: sim.costs.spreadBps,
    },
  };
}

export const STRATEGY_INFO: Record<
  BacktestStrategy,
  {
    label: string;
    description: string;
    defaults: Record<string, number | boolean>;
  }
> = {
  sma_cross: {
    label: "SMA Crossover",
    description:
      "Trend-following moving average cross (prior close -> next-bar open). Supports optional shorting & protective stops.",
    defaults: { fast: 20, slow: 50, initialCapital: 10_000 },
  },
  rsi: {
    label: "RSI Mean Reversion",
    description:
      "Mean-reversion trigger when RSI leaves oversold/overbought thresholds (zero look-ahead).",
    defaults: {
      rsiPeriod: 14,
      oversold: 30,
      overbought: 70,
      initialCapital: 10_000,
    },
  },
  macd_cross: {
    label: "MACD Zero-Cross",
    description: "Momentum strategy entering on MACD histogram polarity shifts across zero.",
    defaults: { initialCapital: 10_000 },
  },
  bb_mean_reversion: {
    label: "Bollinger Mean Reversion",
    description: "Enters on outer Bollinger band stretches and exits at the 20-bar mean.",
    defaults: { bbPeriod: 20, bbStd: 2, initialCapital: 10_000 },
  },
  buy_hold: {
    label: "Buy & Hold",
    description: "Benchmark strategy: buy at first bar open, hold to the end.",
    defaults: { initialCapital: 10_000 },
  },
};

export function marketForBacktestSymbol(symbol: string): MarketKind {
  return detectMarket(symbol).market;
}
