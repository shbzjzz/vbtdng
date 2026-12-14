import type { CandleBar } from "../types.ts";

export function sma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

export function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  const k = 2 / (period + 1);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev == null) {
      let sum = 0;
      for (let j = 0; j < period; j++) sum += values[j];
      prev = sum / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out.push(prev);
  }
  return out;
}

function rsiFrom(avgGain: number, avgLoss: number): number {
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function rsi(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = [null];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = Math.max(diff, 0);
    const loss = Math.max(-diff, 0);
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      out.push(i === period ? rsiFrom(avgGain, avgLoss) : null);
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out.push(rsiFrom(avgGain, avgLoss));
    }
  }
  return out;
}

export function macd(closes: number[], fast = 12, slow = 26, signalPeriod = 9) {
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);
  const macdLine = closes.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? (emaFast[i] as number) - (emaSlow[i] as number) : null,
  );
  const start = macdLine.findIndex((v) => v != null);
  const signal: Array<number | null> = new Array(closes.length).fill(null);
  if (start >= 0) {
    const vals = macdLine.slice(start).map((v) => v as number);
    const sig = ema(vals, signalPeriod);
    for (let i = 0; i < sig.length; i++) signal[start + i] = sig[i];
  }
  const hist = closes.map((_, i) =>
    macdLine[i] != null && signal[i] != null ? (macdLine[i] as number) - (signal[i] as number) : null,
  );
  return { macd: macdLine, signal, hist };
}

export function bollinger(closes: number[], period = 20, mult = 2) {
  const mid = sma(closes, period);
  const upper: Array<number | null> = [];
  const lower: Array<number | null> = [];
  const bandwidth: Array<number | null> = [];
  for (let i = 0; i < closes.length; i++) {
    const m = mid[i];
    if (m == null) {
      upper.push(null);
      lower.push(null);
      bandwidth.push(null);
      continue;
    }
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) sumSq += (closes[j] - m) ** 2;
    const sd = Math.sqrt(sumSq / period);
    const u = m + mult * sd;
    const l = m - mult * sd;
    upper.push(u);
    lower.push(l);
    bandwidth.push(m ? (u - l) / m : 0);
  }
  return { upper, middle: mid, lower, bandwidth };
}

export function atr(bars: CandleBar[], period = 14): Array<number | null> {
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      trs.push(bars[i].high - bars[i].low);
      continue;
    }
    const prev = bars[i - 1].close;
    trs.push(
      Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - prev),
        Math.abs(bars[i].low - prev),
      ),
    );
  }
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  out[period - 1] = sum / period;
  for (let i = period; i < bars.length; i++) {
    out[i] = ((out[i - 1] as number) * (period - 1) + trs[i]) / period;
  }
  return out;
}

function smoothSeries(series: Array<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(series.length).fill(null);
  for (let i = 0; i < series.length; i++) {
    if (i < period - 1) continue;
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      if (series[j] == null) {
        ok = false;
        break;
      }
      sum += series[j] as number;
    }
    out[i] = ok ? sum / period : null;
  }
  return out;
}

export function stochastic(bars: CandleBar[], period = 14, smoothK = 3, smoothD = 3) {
  const raw: Array<number | null> = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < period - 1) {
      raw.push(null);
      continue;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, bars[j].high);
      ll = Math.min(ll, bars[j].low);
    }
    raw.push(hh === ll ? 50 : ((bars[i].close - ll) / (hh - ll)) * 100);
  }
  const k = smoothSeries(raw, smoothK);
  const d = smoothSeries(k, smoothD);
  return { k, d };
}

export function adx(bars: CandleBar[], period = 14): Array<number | null> {
  const plusDM = [0];
  const minusDM = [0];
  const trs = [bars[0] ? bars[0].high - bars[0].low : 0];
  for (let i = 1; i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    const prev = bars[i - 1].close;
    trs.push(
      Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - prev),
        Math.abs(bars[i].low - prev),
      ),
    );
  }
  const smooth = (arr: number[]) => {
    const out: Array<number | null> = new Array(arr.length).fill(null);
    if (arr.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += arr[i];
    out[period - 1] = sum;
    for (let i = period; i < arr.length; i++) {
      out[i] = ((out[i - 1] as number) * (period - 1) + arr[i]) / period;
    }
    return out;
  };
  const sTR = smooth(trs);
  const sP = smooth(plusDM);
  const sM = smooth(minusDM);
  const dx = bars.map((_, i) => {
    if (sTR[i] == null || sP[i] == null || sM[i] == null || !sTR[i]) return null;
    const pDI = ((sP[i] as number) / (sTR[i] as number)) * 100;
    const mDI = ((sM[i] as number) / (sTR[i] as number)) * 100;
    if (pDI + mDI === 0) return 0;
    return (Math.abs(pDI - mDI) / (pDI + mDI)) * 100;
  });
  const out: Array<number | null> = new Array(bars.length).fill(null);
  const start = dx.findIndex((v) => v != null);
  if (start < 0) return out;
  let prev: number | null = null;
  let count = 0;
  let sum = 0;
  for (let i = start; i < dx.length; i++) {
    if (dx[i] == null) continue;
    count++;
    if (count <= period) {
      sum += dx[i] as number;
      if (count === period) prev = sum / period;
    } else {
      prev = ((prev as number) * (period - 1) + (dx[i] as number)) / period;
    }
    if (prev != null && count >= period) out[i] = prev;
  }
  return out;
}

export function round(v: number, digits?: number): number {
  const d = digits ?? (Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6);
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export function findLevels(bars: CandleBar[], left = 3, right = 3, tolerancePct = 0.15) {
  if (bars.length < left + right + 1) return [];
  const last = bars[bars.length - 1].close;
  const pivotsHigh: Array<{ i: number; price: number }> = [];
  const pivotsLow: Array<{ i: number; price: number }> = [];
  for (let i = left; i < bars.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) isHigh = false;
      if (bars[j].low <= bars[i].low) isLow = false;
    }
    if (isHigh) pivotsHigh.push({ i, price: bars[i].high });
    if (isLow) pivotsLow.push({ i, price: bars[i].low });
  }
  const cluster = (pivots: Array<{ i: number; price: number }>, type: "support" | "resistance") => {
    const tol = (last * tolerancePct) / 100;
    const clusters: Array<{ prices: number[]; lastIndex: number }> = [];
    for (const p of pivots.sort((a, b) => a.price - b.price)) {
      const c = clusters.find((cl) => Math.abs(cl.prices[cl.prices.length - 1] - p.price) <= tol);
      if (c) {
        c.prices.push(p.price);
        c.lastIndex = Math.max(c.lastIndex, p.i);
      } else {
        clusters.push({ prices: [p.price], lastIndex: p.i });
      }
    }
    return clusters.map((cl) => {
      const price = cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length;
      const recency = cl.lastIndex / bars.length;
      const strength = Math.min(3, Math.max(1, Math.round(cl.prices.length * 0.8 + recency)));
      return { price: round(price), type, touches: cl.prices.length, strength };
    });
  };
  return [...cluster(pivotsHigh, "resistance"), ...cluster(pivotsLow, "support")].sort(
    (a, b) => a.price - b.price,
  );
}

export function levelsAround(
  levels: Array<{ price: number; type: "support" | "resistance"; touches: number; strength: number }>,
  price: number,
) {
  if (!(price > 0)) return levels;
  const side = (above: boolean) =>
    levels
      .filter((l) => l.price > 0 && l.price !== price && l.price > price === above)
      .sort((a, b) => (above ? a.price - b.price : b.price - a.price))
      .slice(0, 3)
      .map((l) => ({ ...l, type: (above ? "resistance" : "support") as "support" | "resistance" }));
  return [...side(false), ...side(true)];
}

export function roc(closes: number[], period = 10): Array<number | null> {
  return closes.map((c, i) =>
    i >= period && closes[i - period] ? ((c - closes[i - period]) / closes[i - period]) * 100 : null,
  );
}

export function donchian(bars: CandleBar[], period = 20) {
  const upper: Array<number | null> = [];
  const lower: Array<number | null> = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < period - 1) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, bars[j].high);
      ll = Math.min(ll, bars[j].low);
    }
    upper.push(hh);
    lower.push(ll);
  }
  return { upper, lower };
}

export function swingPivots(bars: CandleBar[], left = 3, right = 3) {
  const out: Array<{ index: number; price: number; kind: "high" | "low" }> = [];
  for (let i = left; i < bars.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) isHigh = false;
      if (bars[j].low <= bars[i].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, price: bars[i].high, kind: "high" });
    if (isLow) out.push({ index: i, price: bars[i].low, kind: "low" });
  }
  return out;
}

export function slope(series: Array<number | null>, i: number, period = 5): number | null {
  const a = series[i - period];
  const b = series[i];
  if (a == null || b == null || a === 0) return null;
  return (b - a) / Math.abs(a) / period;
}

export function crossUp(
  a: Array<number | null>,
  b: Array<number | null>,
  i: number,
): boolean {
  const a0 = a[i - 1];
  const b0 = b[i - 1];
  const a1 = a[i];
  const b1 = b[i];
  return a0 != null && b0 != null && a1 != null && b1 != null && a0 <= b0 && a1 > b1;
}

export function crossDown(
  a: Array<number | null>,
  b: Array<number | null>,
  i: number,
): boolean {
  const a0 = a[i - 1];
  const b0 = b[i - 1];
  const a1 = a[i];
  const b1 = b[i];
  return a0 != null && b0 != null && a1 != null && b1 != null && a0 >= b0 && a1 < b1;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function wilsonLower(wins: number, n: number, z = 1.645): number {
  if (n === 0) return 0;
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / denom);
}
