import type { CandleBar, MarketRegime } from "../types.ts";
import {
  adx,
  atr,
  bollinger,
  crossDown,
  crossUp,
  donchian,
  ema,
  macd,
  median,
  roc,
  rsi,
  slope,
  sma,
  stochastic,
  swingPivots,
} from "./indicators.ts";
import { causalRollingMedian } from "./regime.ts";

export const SETUP_LABELS: Record<string, string> = {
  trend_pullback: "Trend pullback (continuation)",
  breakout: "Breakout (range expansion)",
  mean_reversion: "Mean reversion (band rejection)",
  momentum_shift: "Momentum shift (MACD zero-cross)",
  directional_bias: "Directional structure (early watch)",
};

export const SETUP_DESCRIPTIONS: Record<string, string> = {
  trend_pullback:
    "Trade with the higher-timeframe trend after a controlled pullback into the 20-EMA zone, triggered by an engulfing bar, a break of the previous high/low, a stochastic cross or an RSI turn.",
  breakout:
    "Trade a close beyond the 20-bar Donchian extreme on range expansion with a strong close, rising ADX and (where volume exists) above-average participation.",
  mean_reversion:
    "Fade a Bollinger-band pierce with a stretched RSI when price closes back inside the band in the rejection direction; best in ranging regimes and at swing levels.",
  momentum_shift:
    "Trade the MACD histogram zero-line cross when price is on the confirming side of the 50-EMA and rate-of-change agrees.",
  directional_bias:
    "Early directional alignment tracked via EMA trend slope, ADX directional index, MACD histogram, and RSI before a primary trigger completes.",
};

export interface TfParam {
  pullback: number;
  maxHold: number;
  donchian: number;
  validationBars: number;
  warmup: number;
  rr: number;
}

export const TF_PARAMS: Record<string, TfParam> = {
  "5m": { pullback: 8, maxHold: 36, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.35 },
  "15m": { pullback: 7, maxHold: 28, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.4 },
  "30m": { pullback: 6, maxHold: 24, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.5 },
  "1h": { pullback: 6, maxHold: 22, donchian: 20, validationBars: 6000, warmup: 60, rr: 1.6 },
  "4h": { pullback: 5, maxHold: 20, donchian: 20, validationBars: 3000, warmup: 60, rr: 1.65 },
  "1d": { pullback: 5, maxHold: 20, donchian: 20, validationBars: 1500, warmup: 60, rr: 1.75 },
};

export const TIMEFRAMES = Object.keys(TF_PARAMS);
export const HORIZON: Record<string, string> = {
  "5m": "scalp",
  "15m": "scalp",
  "30m": "intraday",
  "1h": "intraday",
  "4h": "swing",
  "1d": "swing",
};

export const LTF_MINUTES: Record<string, number> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};
export const HTF_MINUTES: Record<string, number> = {
  "5m": 30,
  "15m": 60,
  "30m": 120,
  "1h": 240,
  "4h": 1440,
};
const SESSION_FILTERED = new Set(["5m", "15m", "30m", "1h"]);

function resample(bars: CandleBar[], htfMs: number, byIndex?: number): CandleBar[] {
  const out: CandleBar[] = [];
  let bucket = NaN;
  for (let idx = 0; idx < bars.length; idx++) {
    const b = bars[idx];
    const key = byIndex
      ? Math.floor(idx / byIndex)
      : b.ts != null
        ? Math.floor(b.ts / htfMs) * htfMs
        : Math.floor(idx / Math.max(1, Math.round(htfMs / 60_000)));
    const last = out[out.length - 1];
    if (!last || key !== bucket) {
      out.push({
        date: b.date,
        ts: b.ts != null && !byIndex ? key : b.ts,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume ?? 0,
      });
      bucket = key;
    } else {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume = (last.volume ?? 0) + (b.volume ?? 0);
    }
  }
  return out;
}

function htfTrendSeries(
  bars: CandleBar[],
  ltfMs: number,
  htfMs: number,
  byIndex?: number,
): number[] {
  const out = new Array(bars.length).fill(0);
  if (!htfMs || bars.length < 60) return out;
  const h = resample(bars, htfMs, byIndex);
  const hc = h.map((b) => b.close);
  const e20 = ema(hc, 20);
  const e50 = ema(hc, 50);
  let k = 0;
  for (let i = 0; i < bars.length; i++) {
    const bi = bars[i];
    const closeTime = bi?.ts != null ? bi.ts + ltfMs : (i + 1) * ltfMs;
    while (k < h.length) {
      const hk = h[k];
      const closed = byIndex
        ? (k + 1) * byIndex <= i + 1
        : (hk?.ts != null ? hk.ts + htfMs : (k + 1) * htfMs) <= closeTime;
      if (!closed) break;
      k++;
    }
    const last = k - 1;
    if (last >= 49 && e20[last] != null && e50[last] != null) {
      out[i] = (e20[last] as number) > (e50[last] as number) ? 1 : -1;
    }
  }
  return out;
}

function sessionSeries(bars: CandleBar[], ltfMs: number, rule: string): boolean[] {
  if (rule !== "fx") return bars.map(() => true);
  return bars.map((b, i) => {
    const t = b.ts != null ? b.ts + ltfMs : i * ltfMs;
    const h = new Date(t).getUTCHours();
    return h >= 7 && h < 17;
  });
}

function directionalIndex(bars: CandleBar[], period = 14) {
  const plusDM = [0];
  const minusDM = [0];
  const trs = [bars[0] ? bars[0].high - bars[0].low : 0];
  for (let k = 1; k < bars.length; k++) {
    const up = bars[k].high - bars[k - 1].high;
    const down = bars[k - 1].low - bars[k].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    trs.push(
      Math.max(
        bars[k].high - bars[k].low,
        Math.abs(bars[k].high - bars[k - 1].close),
        Math.abs(bars[k].low - bars[k - 1].close),
      ),
    );
  }
  const smooth = (arr: number[]) => {
    const out: Array<number | null> = new Array(arr.length).fill(null);
    if (arr.length < period) return out;
    let sum = 0;
    for (let k = 0; k < period; k++) sum += arr[k];
    out[period - 1] = sum;
    for (let k = period; k < arr.length; k++) {
      out[k] = ((out[k - 1] as number) * (period - 1) + arr[k]) / period;
    }
    return out;
  };
  const sTR = smooth(trs);
  const sP = smooth(plusDM);
  const sM = smooth(minusDM);
  const plus: Array<number | null> = [];
  const minus: Array<number | null> = [];
  for (let k = 0; k < bars.length; k++) {
    if (sTR[k] == null || !sTR[k]) {
      plus.push(null);
      minus.push(null);
      continue;
    }
    plus.push(((sP[k] as number) / (sTR[k] as number)) * 100);
    minus.push(((sM[k] as number) / (sTR[k] as number)) * 100);
  }
  return { plus, minus };
}

export interface SignalContext {
  bars: CandleBar[];
  n: number;
  i: number;
  closes: number[];
  ema20: Array<number | null>;
  ema50: Array<number | null>;
  ema200: Array<number | null>;
  rsi: Array<number | null>;
  macd: ReturnType<typeof macd>;
  bb: ReturnType<typeof bollinger>;
  atr: Array<number | null>;
  atrPct: Array<number | null>;
  atrPctMedian: number | null;
  stoch: ReturnType<typeof stochastic>;
  adx: Array<number | null>;
  plusDI: Array<number | null>;
  minusDI: Array<number | null>;
  roc10: Array<number | null>;
  don: ReturnType<typeof donchian>;
  volMa: Array<number | null>;
  pivots: ReturnType<typeof swingPivots>;
  hasVolume: boolean;
  params: TfParam;
  price: number;
  market?: string;
  htfTrend: number[];
  sessionOk: boolean[];
}

export function computeContext(
  bars: CandleBar[],
  params: TfParam,
  opts: { timeframe?: string; htfMinutes?: number; session?: string; market?: string; price?: number } = {},
): SignalContext {
  const closes = bars.map((b) => b.close);
  const bb = bollinger(closes, 20, 2);
  const atrArr = atr(bars, 14);
  const atrPct = atrArr.map((a, k) => (a == null || !closes[k] ? null : (a / closes[k]) * 100));
  const di = directionalIndex(bars, 14);
  const hasVolume = bars.slice(-50).some((b) => (b.volume ?? 0) > 0);
  const recentAtrPct = atrPct.slice(-100).filter((v): v is number => v != null);
  const tf = opts.timeframe ?? "";
  const ltfMs = (LTF_MINUTES[tf] ?? 60) * 60_000;
  const htfMinutes = opts.htfMinutes ?? HTF_MINUTES[tf] ?? 0;
  const session =
    opts.session ?? (SESSION_FILTERED.has(tf) && opts.market === "forex" ? "fx" : "always");
  const htfTrend = htfMinutes
    ? htfTrendSeries(bars, ltfMs, htfMinutes * 60_000, tf === "1d" ? 5 : undefined)
    : new Array(bars.length).fill(0);
  const sessionOk = sessionSeries(bars, ltfMs, session);

  return {
    bars,
    n: bars.length,
    i: bars.length - 1,
    closes,
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    rsi: rsi(closes, 14),
    macd: macd(closes),
    bb,
    atr: atrArr,
    atrPct,
    atrPctMedian: median(recentAtrPct),
    stoch: stochastic(bars),
    adx: adx(bars, 14),
    plusDI: di.plus,
    minusDI: di.minus,
    roc10: roc(closes, 10),
    don: donchian(bars, params.donchian),
    volMa: sma(
      bars.map((b) => b.volume ?? 0),
      20,
    ),
    pivots: swingPivots(bars, 3, 3),
    hasVolume,
    params,
    price: opts.price ?? closes[closes.length - 1],
    market: opts.market,
    htfTrend,
    sessionOk,
  };
}

export function regimeOf(
  c: SignalContext,
  i = c.i,
): "range" | "trend_up" | "trend_down" | "transitional" {
  const a = c.adx[i];
  const e20 = c.ema20[i];
  const e50 = c.ema50[i];
  const e200 = c.ema200[i];
  let stack = 0;
  if (e20 != null && e50 != null && e200 != null) {
    stack = e20 > e50 && e50 > e200 ? 1 : e20 < e50 && e50 < e200 ? -1 : 0;
  }
  if (a == null) return stack === 0 ? "range" : stack === 1 ? "trend_up" : "trend_down";
  if (a < 18) return "range";
  if (a >= 22) {
    if (stack !== 0) return stack === 1 ? "trend_up" : "trend_down";
    const di =
      c.plusDI[i] != null && c.minusDI[i] != null
        ? (c.plusDI[i] as number) > (c.minusDI[i] as number)
          ? 1
          : -1
        : e50 != null
          ? c.closes[i] > e50
            ? 1
            : -1
          : 0;
    return di === 1 ? "trend_up" : "trend_down";
  }
  return "transitional";
}

export function detectMarketRegime(c: SignalContext, i = c.i): MarketRegime {
  const ap = c.atrPct[i];
  const med = causalRollingMedian(c.atrPct, i, 100) ?? c.atrPctMedian;
  if (ap != null && med != null && med > 0 && ap > 1.85 * med) {
    return "volatile";
  }
  const b = c.bars[i];
  const priorHigh = c.don.upper[i - 1];
  const priorLow = c.don.lower[i - 1];
  const bw = c.bb.bandwidth[i];
  const bwPrev = c.bb.bandwidth[Math.max(0, i - 5)];
  if (
    (priorHigh != null && b.close > priorHigh) ||
    (priorLow != null && b.close < priorLow) ||
    (bw != null && bwPrev != null && bw > bwPrev * 1.25 && (c.adx[i] ?? 0) >= 18)
  ) {
    return "breakout";
  }
  const reg = regimeOf(c, i);
  if (reg === "trend_up") return "trending_bull";
  if (reg === "trend_down") return "trending_bear";
  return "ranging";
}

const HTF_RULE: Record<string, "with" | "not_against"> = {
  trend_pullback: "with",
  momentum_shift: "with",
  breakout: "not_against",
  mean_reversion: "not_against",
};

function htfAllows(c: SignalContext, i: number, id: string, dir: 1 | -1): boolean {
  const t = c.htfTrend[i];
  if (t === 0) return true;
  return HTF_RULE[id] === "with" ? t === dir : t !== -dir;
}

const fmt = (v: number | null | undefined) => (v == null ? "-" : v.toPrecision(5));

export interface SetupHit {
  id: string;
  dir: 1 | -1;
  trigger: string;
}

function trendPullback(c: SignalContext, i: number, dir: 1 | -1): SetupHit | null {
  if (!htfAllows(c, i, "trend_pullback", dir)) return null;
  const reg = regimeOf(c, i);
  if (dir === 1 ? reg !== "trend_up" : reg !== "trend_down") return null;
  const lb = c.params.pullback;
  if (i - lb - 2 < 30) return null;
  const e20 = c.ema20[i];
  if (e20 == null) return null;
  const a = c.atr[i - 1] ?? c.atr[i];
  if (!a) return null;

  let touched = false;
  for (let j = i - lb + 1; j <= i; j++) {
    const e = c.ema20[j];
    if (e == null) continue;
    if (dir === 1 ? c.bars[j].low <= e + 0.35 * a : c.bars[j].high >= e - 0.35 * a) {
      touched = true;
    }
  }
  if (!touched) return null;
  const sl = slope(c.ema20, i, lb);
  if (sl == null || (dir === 1 ? sl < -0.0005 : sl > 0.0005)) return null;

  const b = c.bars[i];
  const p = c.bars[i - 1];
  if (dir === 1 ? b.close <= e20 : b.close >= e20) return null;

  const engulf =
    dir === 1
      ? b.close > b.open && p.close < p.open && b.close >= p.open && b.open <= p.close
      : b.close < b.open && p.close > p.open && b.close <= p.open && b.open >= p.close;
  const breakPrev = dir === 1 ? b.close > p.high : b.close < p.low;
  const stochCross =
    dir === 1
      ? crossUp(c.stoch.k, c.stoch.d, i) && (c.stoch.k[i] ?? 100) < 65
      : crossDown(c.stoch.k, c.stoch.d, i) && (c.stoch.k[i] ?? 0) > 35;
  const r = c.rsi[i];
  const rp = c.rsi[i - 1];
  const rsiTurn =
    r != null && rp != null && (dir === 1 ? r > rp && rp < 48 : r < rp && rp > 52);

  const triggers = [
    engulf && "bullish engulfing",
    breakPrev && (dir === 1 ? "break of prior high" : "break of prior low"),
    stochCross && "stochastic cross",
    rsiTurn && "RSI turn",
  ].filter(Boolean) as string[];
  if (!triggers.length) return null;
  if (r != null && (dir === 1 ? r > 70 : r < 30)) return null;
  if (Math.abs(b.close - e20) > 2 * a) return null;
  return {
    id: "trend_pullback",
    dir,
    trigger: `pullback into the 20-EMA zone, ${triggers.join(" + ")}`,
  };
}

function breakout(c: SignalContext, i: number, dir: 1 | -1): SetupHit | null {
  if (!htfAllows(c, i, "breakout", dir)) return null;
  const dc = c.params.donchian;
  if (i - dc - 2 < 30) return null;
  const priorHigh = c.don.upper[i - 1];
  const priorLow = c.don.lower[i - 1];
  if (priorHigh == null || priorLow == null) return null;
  const a = c.atr[i - 1];
  if (!a) return null;
  const b = c.bars[i];
  if (dir === 1 ? b.close <= priorHigh + 0.05 * a : b.close >= priorLow - 0.05 * a) return null;

  const range = b.high - b.low;
  const body = Math.abs(b.close - b.open);
  if (!(range >= 1.1 * a || (range > 0 && body / range >= 0.6))) return null;
  const closePos = range > 0 ? (b.close - b.low) / range : 0.5;
  if (dir === 1 ? closePos < 0.65 : closePos > 0.35) return null;

  const adxI = c.adx[i];
  const adxPrev = c.adx[i - 3];
  if (adxI != null && adxI < 16 && !(adxPrev != null && adxI > adxPrev + 1)) return null;

  let volNote = "";
  if (c.hasVolume) {
    const vm = c.volMa[i - 1];
    const ratio = vm ? (b.volume ?? 0) / vm : 0;
    if (ratio < 0.9) return null;
    volNote = `, volume ${ratio.toFixed(2)}x avg`;
  }
  if (c.ema20[i] != null && Math.abs(b.close - (c.ema20[i] as number)) > 3 * a) return null;
  return {
    id: "breakout",
    dir,
    trigger: `close ${dir === 1 ? "above" : "below"} the ${dc}-bar ${
      dir === 1 ? "high " + fmt(priorHigh) : "low " + fmt(priorLow)
    }${volNote}, ADX ${adxI == null ? "-" : adxI.toFixed(0)}`,
  };
}

function meanReversion(c: SignalContext, i: number, dir: 1 | -1): SetupHit | null {
  if (!htfAllows(c, i, "mean_reversion", dir)) return null;
  const reg = regimeOf(c, i);
  const adxI = c.adx[i];
  if (reg === (dir === 1 ? "trend_down" : "trend_up") && adxI != null && adxI >= 28) {
    return null;
  }
  const l = c.bb.lower[i];
  const u = c.bb.upper[i];
  if (l == null || u == null) return null;
  const a = c.atr[i - 1];
  if (!a) return null;

  const b = c.bars[i];
  const p = c.bars[i - 1];
  const pierced =
    dir === 1
      ? b.low <= l || (c.bb.lower[i - 1] != null && p.low <= (c.bb.lower[i - 1] as number))
      : b.high >= u || (c.bb.upper[i - 1] != null && p.high >= (c.bb.upper[i - 1] as number));
  if (!pierced) return null;

  const r = c.rsi[i];
  if (r == null || (dir === 1 ? r > 38 : r < 62)) return null;
  const range = b.high - b.low;
  const closePos = range > 0 ? (b.close - b.low) / range : 0.5;
  const backInside = dir === 1 ? b.close > l : b.close < u;
  const directionOk = dir === 1 ? b.close > b.open : b.close < b.open;
  if (!backInside || !directionOk || (dir === 1 ? closePos < 0.5 : closePos > 0.5)) return null;

  const ap = c.atrPct[i];
  const causalMed = causalRollingMedian(c.atrPct, i, 100) ?? c.atrPctMedian;
  if (ap != null && causalMed && ap > 3 * causalMed) return null;
  const pivotNear = c.pivots.some(
    (pv) =>
      pv.index <= i - 3 &&
      (dir === 1
        ? pv.kind === "low" && Math.abs(pv.price - b.low) <= 0.6 * a
        : pv.kind === "high" && Math.abs(pv.price - b.high) <= 0.6 * a),
  );
  return {
    id: "mean_reversion",
    dir,
    trigger: `rejection from the ${dir === 1 ? "lower" : "upper"} Bollinger band (RSI ${r.toFixed(0)})${
      pivotNear ? " at a swing level" : ""
    }`,
  };
}

function momentumShift(c: SignalContext, i: number, dir: 1 | -1): SetupHit | null {
  if (!htfAllows(c, i, "momentum_shift", dir)) return null;
  const h = c.macd.hist[i];
  const hp = c.macd.hist[i - 1];
  const e50 = c.ema50[i];
  const e20 = c.ema20[i];
  if (h == null || hp == null || e50 == null || e20 == null) return null;
  if (dir === 1 ? !(hp <= 0 && h > 0) : !(hp >= 0 && h < 0)) return null;
  if (dir === 1 ? c.closes[i] <= e50 : c.closes[i] >= e50) return null;
  const rc = c.roc10[i];
  if (rc == null || (dir === 1 ? rc < 0 : rc > 0)) return null;
  const r = c.rsi[i];
  if (r == null || (dir === 1 ? r > 70 : r < 30)) return null;
  const a = c.atr[i];
  if (a && Math.abs(c.closes[i] - e20) > 2.5 * a) return null;
  return {
    id: "momentum_shift",
    dir,
    trigger: `MACD histogram crossed ${dir === 1 ? "above" : "below"} zero with price ${
      dir === 1 ? "above" : "below"
    } the 50-EMA`,
  };
}

export function detectSetupsAt(c: SignalContext, i: number): SetupHit[] {
  if (i < 30 || i >= c.n) return [];
  if (!c.sessionOk[i]) return [];
  const out: SetupHit[] = [];
  for (const dir of [1, -1] as const) {
    for (const det of [trendPullback, breakout, meanReversion, momentumShift]) {
      const hit = det(c, i, dir);
      if (hit) out.push(hit);
    }
  }
  return out;
}
