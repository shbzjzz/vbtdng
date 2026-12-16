import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type TouchEvent,
} from 'react';
import {
  Maximize2,
  Minimize2,
  Minus,
  MousePointer,
  Percent,
  RotateCcw,
  Slash,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { fmtChartTime, fmtPrice, getTimeZoneShortLabel } from '../lib/api';
import type { CandleBar } from '../lib/types';

export interface OverlayLevelTranche {
  kind: 'sl' | 'tp' | 'trailing_stop' | 'breakeven';
  label: string;
  price: number;
}

export interface OverlayLevels {
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  tranches?: OverlayLevelTranche[];
}

type DrawTool = 'cursor' | 'hline' | 'trendline' | 'fib';

type ChartDrawing =
  | { id: string; kind: 'hline'; price: number }
  | { id: string; kind: 'trendline'; i1: number; p1: number; i2: number; p2: number }
  | { id: string; kind: 'fib'; i1: number; p1: number; i2: number; p2: number };

interface CandlestickChartProps {
  symbol: string;
  bars: CandleBar[];
  levels?: OverlayLevels | null;
  loading?: boolean;
  timeframe?: string;
  timeframes?: string[];
  onTimeframeChange?: (tf: string) => void;
  livePrice?: number | null;
  changePct?: number | null;
  quoteAsOf?: string | null;
  marketOpen?: boolean;
  barsSource?: string | null;
}

function timeframeToMs(tf: string | undefined): number {
  const s = String(tf || '1h').trim().toLowerCase();
  if (s === '1m') return 60_000;
  if (s === '5m') return 5 * 60_000;
  if (s === '15m') return 15 * 60_000;
  if (s === '30m') return 30 * 60_000;
  if (s === '1h') return 60 * 60_000;
  if (s === '4h') return 4 * 60 * 60_000;
  if (s === '1d') return 24 * 60 * 60_000;
  return 60 * 60_000;
}

export function evaluateCandleFreshness(args: {
  bars: CandleBar[];
  timeframe?: string;
  quoteAsOf?: string | null;
  marketOpen?: boolean;
  nowMs?: number;
}): {
  latestCandleMs: number | null;
  candleLagSec: number | null;
  stale: boolean;
  reason: string | null;
} {
  const last = args.bars.length > 0 ? args.bars[args.bars.length - 1] : null;
  if (!last) return { latestCandleMs: null, candleLagSec: null, stale: false, reason: null };
  const rawTs = last.ts ?? Date.parse(String(last.date ?? ''));
  if (!Number.isFinite(rawTs)) return { latestCandleMs: null, candleLagSec: null, stale: false, reason: null };
  const latestCandleMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
  const parsedQuoteMs = args.quoteAsOf ? Date.parse(args.quoteAsOf) : NaN;
  const refMs = Number.isFinite(parsedQuoteMs) ? parsedQuoteMs : (args.nowMs ?? Date.now());
  const lagMs = Math.max(0, refMs - latestCandleMs);
  const candleLagSec = Math.round(lagMs / 1000);
  const tfMs = timeframeToMs(args.timeframe);
  // Intraday candles lagging live open-market quote by > max(2.5x bar interval, 2.5h) or daily > 36h are stale.
  const thresholdMs =
    tfMs >= 24 * 60 * 60_000 ? 36 * 60 * 60_000 : Math.max(tfMs * 2.5, 2.5 * 60 * 60_000);
  const isMarketOpen = args.marketOpen !== false;
  const stale = isMarketOpen && lagMs > thresholdMs;
  const lagHours = Math.round((candleLagSec / 3600) * 10) / 10;
  return {
    latestCandleMs,
    candleLagSec,
    stale,
    reason: stale
      ? `Latest ${args.timeframe || '1h'} candle is ~${lagHours >= 1 ? `${lagHours}h` : `${Math.round(candleLagSec / 60)}m`} behind live quote`
      : null,
  };
}

function calcEma(values: number[], period: number): Array<number | null> {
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
      for (let j = i - period + 1; j <= i; j++) sum += values[j];
      prev = sum / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out.push(prev);
  }
  return out;
}

function calcSma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

function calcRsi(values: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = values.map(() => null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function loadDrawings(symbol: string): ChartDrawing[] {
  try {
    const raw = window.localStorage.getItem(`vibe_drawings_${symbol.toUpperCase()}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveDrawings(symbol: string, drawings: ChartDrawing[]) {
  try {
    window.localStorage.setItem(
      `vibe_drawings_${symbol.toUpperCase()}`,
      JSON.stringify(drawings.slice(-30)),
    );
  } catch {
    // ignore storage quota errors
  }
}

const DEFAULT_VISIBLE_BARS = 80;
const MIN_VISIBLE_BARS = 16;

export function CandlestickChart({
  symbol,
  bars,
  levels,
  loading = false,
  timeframe,
  timeframes,
  onTimeframeChange,
  livePrice,
  changePct,
  quoteAsOf,
  marketOpen,
  barsSource,
}: CandlestickChartProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [hoverPos, setHoverPos] = useState<{ idx: number; price: number } | null>(null);
  const [size, setSize] = useState({ width: 700, height: 360 });
  const [tool, setTool] = useState<DrawTool>('cursor');
  const [anchor, setAnchor] = useState<{ idx: number; price: number } | null>(null);
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() => loadDrawings(symbol));
  const [showEma, setShowEma] = useState(true);
  const [showSma, setShowSma] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Interactive viewport state (scroll/pan + zoom)
  const [visibleCount, setVisibleCount] = useState<number>(DEFAULT_VISIBLE_BARS);
  const [rightOffset, setRightOffset] = useState<number>(0);

  // Drag / pinch gesture refs
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startOffset: number;
  }>({ active: false, moved: false, startX: 0, startOffset: 0 });
  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startCount: number;
    startOffset: number;
  }>({ active: false, startDist: 0, startCount: DEFAULT_VISIBLE_BARS, startOffset: 0 });

  useEffect(() => {
    setDrawings(loadDrawings(symbol));
    setAnchor(null);
    setRightOffset(0);
    setVisibleCount(DEFAULT_VISIBLE_BARS);
  }, [symbol]);

  useEffect(() => {
    saveDrawings(symbol, drawings);
  }, [symbol, drawings]);

  // Escape key & body scroll lock in fullscreen portrait mode
  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  // Compute indicators on the full history series so panning/zooming stays mathematically accurate
  const fullCloses = useMemo(() => bars.map((b) => b.close), [bars]);
  const fullEma20 = useMemo(() => calcEma(fullCloses, 20), [fullCloses]);
  const fullEma50 = useMemo(() => calcEma(fullCloses, 50), [fullCloses]);
  const fullSma20 = useMemo(() => (showSma ? calcSma(fullCloses, 20) : []), [fullCloses, showSma]);
  const fullRsi14 = useMemo(() => (showRsi ? calcRsi(fullCloses, 14) : []), [fullCloses, showRsi]);

  const clampedViewport = useMemo(() => {
    const total = bars.length;
    if (total === 0) return { startIdx: 0, endIdx: 0, count: 0, offset: 0 };
    const count = Math.max(Math.min(MIN_VISIBLE_BARS, total), Math.min(total, Math.round(visibleCount)));
    const maxOffset = Math.max(0, total - count);
    const offset = Math.max(0, Math.min(maxOffset, Math.round(rightOffset)));
    const endIdx = total - offset;
    const startIdx = Math.max(0, endIdx - count);
    return { startIdx, endIdx, count: endIdx - startIdx, offset };
  }, [bars.length, visibleCount, rightOffset]);

  const visibleBars = useMemo(
    () => bars.slice(clampedViewport.startIdx, clampedViewport.endIdx),
    [bars, clampedViewport.startIdx, clampedViewport.endIdx],
  );
  const ema20 = useMemo(
    () => fullEma20.slice(clampedViewport.startIdx, clampedViewport.endIdx),
    [fullEma20, clampedViewport.startIdx, clampedViewport.endIdx],
  );
  const ema50 = useMemo(
    () => fullEma50.slice(clampedViewport.startIdx, clampedViewport.endIdx),
    [fullEma50, clampedViewport.startIdx, clampedViewport.endIdx],
  );
  const sma20 = useMemo(
    () => fullSma20.slice(clampedViewport.startIdx, clampedViewport.endIdx),
    [fullSma20, clampedViewport.startIdx, clampedViewport.endIdx],
  );
  const rsi14 = useMemo(
    () => fullRsi14.slice(clampedViewport.startIdx, clampedViewport.endIdx),
    [fullRsi14, clampedViewport.startIdx, clampedViewport.endIdx],
  );

  // Measure canvas host dynamically (fills viewport height cleanly in fullscreen portrait & desktop)
  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 120) {
        if (isFullscreen) {
          setSize({
            width: Math.floor(rect.width),
            height: Math.max(300, Math.floor(rect.height)),
          });
        } else {
          const baseH = window.innerWidth < 640 ? 290 : 360;
          setSize({
            width: Math.floor(rect.width),
            height: showRsi ? baseH + 74 : baseH,
          });
        }
      }
    };
    updateSize();
    const obs = new ResizeObserver(updateSize);
    obs.observe(el);
    window.addEventListener('resize', updateSize);
    return () => {
      obs.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, [showRsi, isFullscreen]);

  const zoomBy = useCallback(
    (factor: number, focusRatio = 0.7) => {
      const total = bars.length;
      if (total <= MIN_VISIBLE_BARS) return;
      setVisibleCount((prevCount) => {
        const curCount = Math.max(MIN_VISIBLE_BARS, Math.min(total, prevCount));
        const nextCount = Math.max(
          MIN_VISIBLE_BARS,
          Math.min(total, Math.round(curCount * factor)),
        );
        const delta = curCount - nextCount;
        if (delta !== 0) {
          setRightOffset((prevOff) => {
            const maxOff = Math.max(0, total - nextCount);
            const nextOff = Math.round(prevOff + delta * (1 - focusRatio));
            return Math.max(0, Math.min(maxOff, nextOff));
          });
        }
        return nextCount;
      });
    },
    [bars.length],
  );

  const resetView = useCallback(() => {
    setVisibleCount(DEFAULT_VISIBLE_BARS);
    setRightOffset(0);
  }, []);

  // Non-passive wheel listener so wheel zoom doesn't scroll the page behind the chart
  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!bars.length) return;
      // Support horizontal trackpad swipe for panning and vertical wheel for zooming
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15 && Math.abs(e.deltaX) > 2) {
        e.preventDefault();
        const barsPerPx = Math.max(0.05, clampedViewport.count / Math.max(200, size.width - 84));
        const deltaBars = Math.round(e.deltaX * barsPerPx);
        setRightOffset((prev) =>
          Math.max(0, Math.min(Math.max(0, bars.length - clampedViewport.count), prev - deltaBars)),
        );
        return;
      }
      if (Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const ratio = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const factor = e.deltaY < 0 ? 0.85 : 1.18;
        zoomBy(factor, ratio);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [bars.length, clampedViewport.count, size.width, zoomBy]);

  const priceBounds = useMemo(() => {
    if (!visibleBars.length) return { minP: 0, maxP: 1 };
    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of visibleBars) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
    }
    if (levels?.entry != null && Number.isFinite(levels.entry)) {
      minP = Math.min(minP, levels.entry);
      maxP = Math.max(maxP, levels.entry);
    }
    if (levels?.stopLoss != null && Number.isFinite(levels.stopLoss)) {
      minP = Math.min(minP, levels.stopLoss);
      maxP = Math.max(maxP, levels.stopLoss);
    }
    if (levels?.takeProfit != null && Number.isFinite(levels.takeProfit)) {
      minP = Math.min(minP, levels.takeProfit);
      maxP = Math.max(maxP, levels.takeProfit);
    }
    if (Array.isArray(levels?.tranches)) {
      for (const t of levels.tranches) {
        if (t && Number.isFinite(t.price) && t.price > 0) {
          minP = Math.min(minP, t.price);
          maxP = Math.max(maxP, t.price);
        }
      }
    }
    const span = Math.max(maxP - minP, minP * 0.0005 || 1e-6);
    return { minP: minP - span * 0.08, maxP: maxP + span * 0.08 };
  }, [visibleBars, levels]);

  const layout = useMemo(() => {
    const W = size.width;
    const H = size.height;
    const padLeft = 10;
    const padRight = 76;
    const padTop = 14;
    const padBottom = 24;
    const chartW = Math.max(40, W - padLeft - padRight);
    const totalH = Math.max(80, H - padTop - padBottom);
    const rsiPaneH = showRsi ? (isFullscreen ? 82 : 62) : 0;
    const rsiGap = showRsi ? 10 : 0;
    const mainH = Math.max(80, totalH - rsiPaneH - rsiGap);
    const priceH = mainH * 0.84;
    const volTop = padTop + priceH + 6;
    const volH = mainH - priceH - 6;
    const rsiTop = padTop + mainH + rsiGap;
    return { W, H, padLeft, padRight, padTop, padBottom, chartW, priceH, volTop, volH, rsiTop, rsiPaneH };
  }, [size, showRsi, isFullscreen]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = layout.W * dpr;
    canvas.height = layout.H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { W, H, padLeft, padRight, padTop, chartW, priceH, volTop, volH, rsiTop, rsiPaneH } = layout;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0B1016';
    ctx.fillRect(0, 0, W, H);

    if (!visibleBars.length) return;

    const { minP, maxP } = priceBounds;
    let maxVol = 0;
    for (const b of visibleBars) {
      if ((b.volume ?? 0) > maxVol) maxVol = b.volume ?? 0;
    }

    const yForPrice = (p: number) => padTop + ((maxP - p) / (maxP - minP)) * priceH;
    const step = chartW / visibleBars.length;
    const xForIdx = (i: number) => padLeft + i * step + step / 2;
    const candleW = Math.max(2, Math.min(14, step * 0.68));

    // Horizontal gridlines & axis labels
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'left';

    const gridRows = isFullscreen ? 7 : 5;
    for (let r = 0; r <= gridRows; r++) {
      const y = padTop + (priceH * r) / gridRows;
      const pVal = maxP - ((maxP - minP) * r) / gridRows;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(W - padRight, y);
      ctx.stroke();
      ctx.fillText(fmtPrice(pVal, symbol), W - padRight + 6, y + 4);
    }

    // Volume histogram
    if (maxVol > 0) {
      for (let i = 0; i < visibleBars.length; i++) {
        const b = visibleBars[i];
        const v = b.volume ?? 0;
        const x = xForIdx(i);
        const h = (v / maxVol) * volH;
        ctx.fillStyle = b.close >= b.open ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.22)';
        ctx.fillRect(x - candleW / 2, volTop + volH - h, candleW, h);
      }
    }

    // Candlesticks
    for (let i = 0; i < visibleBars.length; i++) {
      const b = visibleBars[i];
      const x = xForIdx(i);
      const color = b.close >= b.open ? '#10B981' : '#F43F5E';
      const yHigh = yForPrice(b.high);
      const yLow = yForPrice(b.low);
      const yOpen = yForPrice(b.open);
      const yClose = yForPrice(b.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();

      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
    }

    const drawSeries = (series: Array<number | null>, color: string, dash: number[] = []) => {
      if (!series.length) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      if (dash.length) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < series.length; i++) {
        const v = series[i];
        if (v == null) continue;
        const x = xForIdx(i);
        const y = yForPrice(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };
    if (showEma) {
      drawSeries(ema20, '#38BDF8');
      drawSeries(ema50, '#F59E0B');
    }
    if (showSma) drawSeries(sma20, '#A78BFA', [3, 3]);

    // Saved User Drawings
    const drawFib = (i1: number, p1: number, i2: number, p2: number) => {
      const xStart = Math.min(xForIdx(i1), xForIdx(i2));
      const xEnd = Math.max(xForIdx(i1), xForIdx(i2), W - padRight);
      const fibRatios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
      ctx.save();
      ctx.font = '10px "JetBrains Mono", monospace';
      for (const r of fibRatios) {
        const price = p1 + (p2 - p1) * r;
        const y = yForPrice(price);
        if (y < padTop || y > padTop + priceH) continue;
        ctx.strokeStyle = r === 0.618 || r === 0.5 ? 'rgba(251,191,36,0.75)' : 'rgba(148,163,184,0.45)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xStart, y);
        ctx.lineTo(xEnd, y);
        ctx.stroke();
        ctx.fillStyle = '#CBD5E1';
        ctx.fillText(`${(r * 100).toFixed(1)}% (${fmtPrice(price, symbol)})`, xStart + 4, y - 3);
      }
      ctx.restore();
    };

    for (const d of drawings) {
      if (d.kind === 'hline') {
        const y = yForPrice(d.price);
        ctx.save();
        ctx.strokeStyle = '#E2E8F0';
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(W - padRight, y);
        ctx.stroke();
        ctx.fillStyle = '#CBD5E1';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText(`S/R ${fmtPrice(d.price, symbol)}`, padLeft + 6, y - 4);
        ctx.restore();
      } else if (d.kind === 'trendline') {
        ctx.save();
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(xForIdx(d.i1), yForPrice(d.p1));
        ctx.lineTo(xForIdx(d.i2), yForPrice(d.p2));
        ctx.stroke();
        ctx.restore();
      } else if (d.kind === 'fib') {
        drawFib(d.i1, d.p1, d.i2, d.p2);
      }
    }

    // Active anchor preview
    if (anchor && hoverPos && (tool === 'trendline' || tool === 'fib')) {
      if (tool === 'trendline') {
        ctx.save();
        ctx.strokeStyle = 'rgba(56,189,248,0.65)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(xForIdx(anchor.idx), yForPrice(anchor.price));
        ctx.lineTo(xForIdx(hoverPos.idx), yForPrice(hoverPos.price));
        ctx.stroke();
        ctx.restore();
      } else {
        drawFib(anchor.idx, anchor.price, hoverPos.idx, hoverPos.price);
      }
    }

    // MT5-style horizontal lines for Position / Signal Entry, SL, and TP
    const drawLevel = (
      val: number | null | undefined,
      shortTag: string,
      color: string,
      dash: number[],
    ) => {
      if (val == null || !Number.isFinite(val)) return;
      const y = yForPrice(val);
      if (y < padTop - 4 || y > padTop + priceH + 4) return;
      ctx.save();
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(W - padRight, y);
      ctx.stroke();
      ctx.restore();

      const priceStr = fmtPrice(val, symbol);
      const leftLabel = `${shortTag} ${priceStr}`;
      ctx.save();
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';

      // Left-side MT5 badge directly on the line
      const lw = ctx.measureText(leftLabel).width + 10;
      const tagY = Math.max(padTop + 2, Math.min(padTop + priceH - 16, y - 16));
      ctx.fillStyle = color;
      ctx.fillRect(padLeft + 4, tagY, lw, 15);
      ctx.fillStyle = '#0A0D12';
      ctx.fillText(leftLabel, padLeft + 9, tagY + 11);

      // Right price axis pill
      ctx.fillStyle = color;
      ctx.fillRect(W - padRight + 2, y - 8, padRight - 4, 16);
      ctx.fillStyle = '#0A0D12';
      ctx.fillText(priceStr, W - padRight + 5, y + 3);
      ctx.restore();
    };
    drawLevel(levels?.entry, 'ENTRY', '#38BDF8', [6, 3]);
    const hasTranches = Array.isArray(levels?.tranches) && levels.tranches.length > 0;
    if (hasTranches) {
      for (const tranche of levels!.tranches!) {
        const color =
          tranche.kind === 'tp'
            ? '#10B981'
            : tranche.kind === 'breakeven'
              ? '#F59E0B'
              : '#F43F5E';
        drawLevel(tranche.price, tranche.label, color, [5, 3]);
      }
    } else {
      drawLevel(levels?.stopLoss, 'SL', '#F43F5E', [5, 3]);
      drawLevel(levels?.takeProfit, 'TP', '#10B981', [5, 3]);
    }

    // Live price reference line on right edge
    const lastBar = visibleBars[visibleBars.length - 1];
    const lastP = livePrice && livePrice > 0 && clampedViewport.offset === 0 ? livePrice : lastBar?.close;
    if (lastP && Number.isFinite(lastP)) {
      const yLast = yForPrice(lastP);
      if (yLast >= padTop && yLast <= padTop + priceH) {
        ctx.save();
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = 'rgba(226,232,240,0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, yLast);
        ctx.lineTo(W - padRight, yLast);
        ctx.stroke();
        ctx.restore();
      }
    }

    // RSI(14) Sub-pane
    if (showRsi && rsiPaneH > 20) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.strokeRect(padLeft, rsiTop, chartW, rsiPaneH);
      const yForRsi = (r: number) => rsiTop + ((100 - r) / 100) * rsiPaneH;

      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(244,63,94,0.35)';
      ctx.beginPath();
      ctx.moveTo(padLeft, yForRsi(70));
      ctx.lineTo(padLeft + chartW, yForRsi(70));
      ctx.stroke();

      ctx.strokeStyle = 'rgba(16,185,129,0.35)';
      ctx.beginPath();
      ctx.moveTo(padLeft, yForRsi(30));
      ctx.lineTo(padLeft + chartW, yForRsi(30));
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.strokeStyle = '#A78BFA';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < rsi14.length; i++) {
        const val = rsi14[i];
        if (val == null) continue;
        const x = xForIdx(i);
        const y = yForRsi(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      const lastRsi = [...rsi14].reverse().find((v) => v != null);
      const rsiText = `RSI(14) ${lastRsi != null ? lastRsi.toFixed(1) : '—'}`;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      const tw = ctx.measureText(rsiText).width;
      ctx.fillStyle = 'rgba(11,16,22,0.82)';
      ctx.fillRect(padLeft + 4, rsiTop + 3, tw + 10, 14);
      ctx.fillStyle = '#C4B5FD';
      ctx.fillText(rsiText, padLeft + 9, rsiTop + 13);

      ctx.fillStyle = '#64748B';
      ctx.fillText('70', W - padRight + 6, yForRsi(70) + 3);
      ctx.fillText('30', W - padRight + 6, yForRsi(30) + 3);
      ctx.restore();
    }

    // Hover crosshair
    if (hoverPos && hoverPos.idx >= 0 && hoverPos.idx < visibleBars.length) {
      const x = xForIdx(hoverPos.idx);
      const y = yForPrice(hoverPos.price);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(226,232,240,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + priceH + volH);
      if (y >= padTop && y <= padTop + priceH) {
        ctx.moveTo(padLeft, y);
        ctx.lineTo(W - padRight, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Bottom time labels (Asia/Dubai GMT+4)
    ctx.fillStyle = '#64748B';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const labelCount = Math.min(6, Math.max(2, Math.floor(chartW / 115)));
    for (let k = 0; k < labelCount; k++) {
      const idx = Math.min(
        visibleBars.length - 1,
        Math.round((k * (visibleBars.length - 1)) / Math.max(1, labelCount - 1)),
      );
      const x = xForIdx(idx);
      const bar = visibleBars[idx];
      const shortDate = bar ? fmtChartTime(bar.ts ?? bar.date, timeframe) : '';
      ctx.fillText(shortDate, x, H - 6);
    }
  }, [
    visibleBars,
    ema20,
    ema50,
    sma20,
    rsi14,
    showEma,
    showSma,
    showRsi,
    levels,
    livePrice,
    clampedViewport.offset,
    hoverPos,
    layout,
    priceBounds,
    drawings,
    anchor,
    tool,
    symbol,
    timeframe,
    isFullscreen,
  ]);

  const coordsFromClient = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { idx: 0, price: 0 };
    const rect = canvas.getBoundingClientRect();
    const relX = clientX - rect.left - layout.padLeft;
    const relY = clientY - rect.top - layout.padTop;
    const idx = Math.max(
      0,
      Math.min(visibleBars.length - 1, Math.floor((relX / layout.chartW) * visibleBars.length)),
    );
    const ratio = Math.max(0, Math.min(1, relY / layout.priceH));
    const price = priceBounds.maxP - ratio * (priceBounds.maxP - priceBounds.minP);
    return { idx, price };
  };

  const handleMouseDown = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!visibleBars.length || tool !== 'cursor') return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startOffset: clampedViewport.offset,
    };
  };

  const handleMouseMove = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!visibleBars.length) return;
    if (dragRef.current.active && tool === 'cursor') {
      const dx = e.clientX - dragRef.current.startX;
      if (Math.abs(dx) > 3) dragRef.current.moved = true;
      const pxPerBar = Math.max(2, layout.chartW / Math.max(1, clampedViewport.count));
      const deltaBars = Math.round(dx / pxPerBar);
      const maxOffset = Math.max(0, bars.length - clampedViewport.count);
      setRightOffset(Math.max(0, Math.min(maxOffset, dragRef.current.startOffset + deltaBars)));
    }
    setHoverPos(coordsFromClient(e.clientX, e.clientY));
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleCanvasClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    if (!visibleBars.length || tool === 'cursor') return;
    const pt = coordsFromClient(e.clientX, e.clientY);
    if (tool === 'hline') {
      setDrawings((prev) => [...prev, { id: `d_${Date.now()}`, kind: 'hline', price: pt.price }]);
      return;
    }
    if (!anchor) {
      setAnchor(pt);
      return;
    }
    setDrawings((prev) => [
      ...prev,
      {
        id: `d_${Date.now()}`,
        kind: tool,
        i1: anchor.idx,
        p1: anchor.price,
        i2: pt.idx,
        p2: pt.price,
      },
    ]);
    setAnchor(null);
  };

  // Touch handlers: 1-finger drag to scroll/pan, 2-finger pinch to zoom
  const handleTouchStart = (e: TouchEvent<HTMLCanvasElement>) => {
    if (!bars.length) return;
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        active: true,
        startDist: Math.hypot(dx, dy) || 1,
        startCount: clampedViewport.count,
        startOffset: clampedViewport.offset,
      };
      dragRef.current.active = false;
    } else if (e.touches.length === 1 && tool === 'cursor') {
      pinchRef.current.active = false;
      dragRef.current = {
        active: true,
        moved: false,
        startX: e.touches[0].clientX,
        startOffset: clampedViewport.offset,
      };
      setHoverPos(coordsFromClient(e.touches[0].clientX, e.touches[0].clientY));
    }
  };

  const handleTouchMove = (e: TouchEvent<HTMLCanvasElement>) => {
    if (!bars.length) return;
    if (e.touches.length === 2 && pinchRef.current.active) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy) || 1;
      const scale = pinchRef.current.startDist / dist;
      const nextCount = Math.max(
        MIN_VISIBLE_BARS,
        Math.min(bars.length, Math.round(pinchRef.current.startCount * scale)),
      );
      const maxOffset = Math.max(0, bars.length - nextCount);
      setVisibleCount(nextCount);
      setRightOffset(Math.max(0, Math.min(maxOffset, pinchRef.current.startOffset)));
      return;
    }
    if (e.touches.length === 1 && dragRef.current.active && tool === 'cursor') {
      const dx = e.touches[0].clientX - dragRef.current.startX;
      if (Math.abs(dx) > 3) dragRef.current.moved = true;
      const pxPerBar = Math.max(2, layout.chartW / Math.max(1, clampedViewport.count));
      const deltaBars = Math.round(dx / pxPerBar);
      const maxOffset = Math.max(0, bars.length - clampedViewport.count);
      setRightOffset(Math.max(0, Math.min(maxOffset, dragRef.current.startOffset + deltaBars)));
      setHoverPos(coordsFromClient(e.touches[0].clientX, e.touches[0].clientY));
    }
  };

  const handleTouchEnd = (e: TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length < 2) pinchRef.current.active = false;
    if (e.touches.length === 0) dragRef.current.active = false;
  };

  const activeBar =
    hoverPos && visibleBars[hoverPos.idx]
      ? visibleBars[hoverPos.idx]
      : visibleBars[visibleBars.length - 1];

  const isPannedOrZoomed =
    clampedViewport.offset > 0 || clampedViewport.count !== Math.min(bars.length, DEFAULT_VISIBLE_BARS);

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 h-[100dvh] w-screen bg-[#0A0D12] flex flex-col p-2.5 sm:p-4 select-none gap-2'
          : 'w-full select-none space-y-2'
      }
    >
      {/* Fullscreen Portrait Header */}
      {isFullscreen && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="font-mono-num text-base font-bold text-slate-100">{symbol}</span>
            {livePrice != null && livePrice > 0 && (
              <span className="font-mono-num text-sm font-semibold text-slate-200">
                {fmtPrice(livePrice, symbol)}
              </span>
            )}
            {changePct != null && Number.isFinite(changePct) && (
              <span
                className={`font-mono-num text-xs font-semibold ${
                  changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {changePct >= 0 ? '+' : ''}
                {changePct.toFixed(2)}%
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {timeframes && onTimeframeChange && (
              <div className="flex items-center gap-1">
                {timeframes.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => onTimeframeChange(tf)}
                    className={`h-7 px-2 rounded-md text-[11px] font-mono-num cursor-pointer ${
                      timeframe === tf
                        ? 'bg-emerald-500 text-slate-950 font-semibold'
                        : 'bg-[#11161D] border border-white/10 text-slate-300'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => setIsFullscreen(false)}
              title="Exit fullscreen"
              aria-label="Exit fullscreen"
              className="h-8 px-2.5 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/15 text-xs text-slate-100 inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>Close</span>
            </button>
          </div>
        </div>
      )}

      {/* Drawing, Zoom, Indicator & Fullscreen Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-0.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { id: 'cursor', label: 'Pan', icon: MousePointer },
            { id: 'hline', label: 'H-Line', icon: Minus },
            { id: 'trendline', label: 'Trend', icon: Slash },
            { id: 'fib', label: 'Fib', icon: Percent },
          ].map((item) => {
            const Icon = item.icon;
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTool(item.id as DrawTool);
                  setAnchor(null);
                }}
                title={item.label}
                className={`h-7 px-2 rounded-md border text-[11px] flex items-center gap-1 cursor-pointer transition-colors ${
                  active
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#0A0D12] border-white/10 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3 w-3" />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
          {drawings.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setDrawings([]);
                setAnchor(null);
              }}
              title="Clear drawings"
              className="h-7 px-2 rounded-md bg-[#0A0D12] border border-white/10 text-[11px] text-slate-400 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span className="hidden sm:inline">Clear ({drawings.length})</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <button
            type="button"
            onClick={() => zoomBy(0.75)}
            title="Zoom in"
            aria-label="Zoom in"
            className="h-7 w-7 rounded-md bg-[#0A0D12] border border-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1.33)}
            title="Zoom out"
            aria-label="Zoom out"
            className="h-7 w-7 rounded-md bg-[#0A0D12] border border-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          {isPannedOrZoomed && (
            <button
              type="button"
              onClick={resetView}
              title="Reset zoom & scroll to latest"
              aria-label="Reset zoom"
              className="h-7 px-2 rounded-md bg-[#0A0D12] border border-white/10 text-slate-300 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span className="hidden sm:inline">Latest</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowEma(!showEma)}
            className={`h-7 px-2 rounded-md border cursor-pointer ${
              showEma
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-[#0A0D12] border-white/10 text-slate-400'
            }`}
          >
            EMA
          </button>
          <button
            type="button"
            onClick={() => setShowSma(!showSma)}
            className={`h-7 px-2 rounded-md border cursor-pointer ${
              showSma
                ? 'bg-violet-500/15 border-violet-500/40 text-violet-300'
                : 'bg-[#0A0D12] border-white/10 text-slate-400'
            }`}
          >
            SMA
          </button>
          <button
            type="button"
            onClick={() => setShowRsi(!showRsi)}
            className={`h-7 px-2 rounded-md border cursor-pointer ${
              showRsi
                ? 'bg-violet-500/15 border-violet-500/40 text-violet-300'
                : 'bg-[#0A0D12] border-white/10 text-slate-400'
            }`}
          >
            RSI
          </button>
          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            title={isFullscreen ? 'Exit full screen' : 'Full screen chart'}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen chart'}
            className={`h-7 px-2 rounded-md border flex items-center gap-1 cursor-pointer ${
              isFullscreen
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#171E27] border-white/15 text-slate-200 hover:text-white'
            }`}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Full Screen'}</span>
          </button>
        </div>
      </div>

      {/* Active Position / Signal Level Summary Strip */}
      {(levels?.entry != null ||
        levels?.stopLoss != null ||
        levels?.takeProfit != null ||
        (levels?.tranches && levels.tranches.length > 0)) && (
        <div className="flex flex-wrap items-center gap-3 px-1 text-[11px] font-mono-num shrink-0">
          {levels?.entry != null && (
            <span className="text-sky-300">Entry {fmtPrice(levels.entry, symbol)}</span>
          )}
          {levels?.tranches && levels.tranches.length > 0 ? (
            levels.tranches.map((t, i) => (
              <span
                key={`${t.label}-${t.price}-${i}`}
                className={
                  t.kind === 'tp'
                    ? 'text-emerald-400'
                    : t.kind === 'breakeven'
                      ? 'text-amber-300'
                      : 'text-rose-400'
                }
              >
                {t.label} {fmtPrice(t.price, symbol)}
              </span>
            ))
          ) : (
            <>
              {levels?.stopLoss != null && (
                <span className="text-rose-400">SL {fmtPrice(levels.stopLoss, symbol)}</span>
              )}
              {levels?.takeProfit != null && (
                <span className="text-emerald-400">TP {fmtPrice(levels.takeProfit, symbol)}</span>
              )}
            </>
          )}
        </div>
      )}

      {anchor && (
        <div className="px-2 text-[11px] text-emerald-400 shrink-0">
          Click second chart point to complete {tool === 'trendline' ? 'trendline' : 'Fibonacci retracement'}.
        </div>
      )}

      {/* OHLC + Candle Freshness + Indicator Legend Header */}
      {(() => {
        const freshness = evaluateCandleFreshness({
          bars,
          timeframe,
          quoteAsOf,
          marketOpen,
        });
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-2.5 font-mono-num text-slate-300">
              {activeBar ? (
                <>
                  <span className="text-slate-400">
                    {fmtChartTime(activeBar.ts ?? activeBar.date, timeframe)} {getTimeZoneShortLabel()}
                  </span>
                  <span>O {fmtPrice(activeBar.open, symbol)}</span>
                  <span>H {fmtPrice(activeBar.high, symbol)}</span>
                  <span>L {fmtPrice(activeBar.low, symbol)}</span>
                  <span className={activeBar.close >= activeBar.open ? 'text-emerald-400' : 'text-rose-400'}>
                    C {fmtPrice(activeBar.close, symbol)}
                  </span>
                  {freshness.latestCandleMs != null && (
                    <span className="text-[10px] text-slate-500">
                      Candles as of {fmtChartTime(freshness.latestCandleMs, timeframe)}
                      {barsSource ? ` · ${barsSource}` : ''}
                    </span>
                  )}
                  {freshness.stale && (
                    <span
                      title={freshness.reason ?? 'Chart candles lag the live quote'}
                      className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-sans font-medium"
                    >
                      Stale Candles{freshness.reason ? ` · ${freshness.reason}` : ''}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-slate-500">Waiting for market history</span>
              )}
            </div>
            <div className="flex items-center gap-2.5 text-[11px] text-slate-400">
              <span className="text-slate-500 hidden sm:inline">Drag to scroll · Pinch/Wheel to zoom</span>
              {showEma && (
                <>
                  <span className="text-sky-400">EMA 20</span>
                  <span className="text-amber-400">EMA 50</span>
                </>
              )}
              {showSma && <span className="text-violet-400">SMA 20</span>}
            </div>
          </div>
        );
      })()}

      <div
        ref={canvasHostRef}
        className={`relative rounded-xl overflow-hidden border border-white/8 bg-[#0B1016] touch-none ${
          isFullscreen ? 'flex-1 min-h-0' : ''
        }`}
      >
        {loading && (
          <div className="absolute inset-0 bg-[#0B1016]/75 flex items-center justify-center z-10 text-xs text-slate-300">
            Loading bars...
          </div>
        )}
        {!loading && visibleBars.length === 0 ? (
          <div className="h-[290px] sm:h-[360px] flex items-center justify-center text-xs text-slate-500">
            No candlestick bars returned for {symbol}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            style={{ width: layout.W, height: layout.H }}
            className={`block w-full touch-none ${tool === 'cursor' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'}`}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => {
              dragRef.current.active = false;
              setHoverPos(null);
            }}
            onClick={handleCanvasClick}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          />
        )}
      </div>
    </div>
  );
}
