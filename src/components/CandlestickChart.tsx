import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Minus, MousePointer, Percent, Slash, Trash2 } from 'lucide-react';
import { fmtPrice } from '../lib/api';
import type { CandleBar } from '../lib/types';

interface OverlayLevels {
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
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

export function CandlestickChart({
  symbol,
  bars,
  levels,
  loading = false,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverPos, setHoverPos] = useState<{ idx: number; price: number } | null>(null);
  const [size, setSize] = useState({ width: 700, height: 360 });
  const [tool, setTool] = useState<DrawTool>('cursor');
  const [anchor, setAnchor] = useState<{ idx: number; price: number } | null>(null);
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() => loadDrawings(symbol));
  const [showEma, setShowEma] = useState(true);
  const [showSma, setShowSma] = useState(false);
  const [showRsi, setShowRsi] = useState(true);

  useEffect(() => {
    setDrawings(loadDrawings(symbol));
    setAnchor(null);
  }, [symbol]);

  useEffect(() => {
    saveDrawings(symbol, drawings);
  }, [symbol, drawings]);

  const visibleBars = useMemo(() => bars.slice(-110), [bars]);
  const closes = useMemo(() => visibleBars.map((b) => b.close), [visibleBars]);
  const ema20 = useMemo(() => calcEma(closes, 20), [closes]);
  const ema50 = useMemo(() => calcEma(closes, 50), [closes]);
  const sma20 = useMemo(() => (showSma ? calcSma(closes, 20) : []), [closes, showSma]);
  const rsi14 = useMemo(() => (showRsi ? calcRsi(closes, 14) : []), [closes, showRsi]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 120) {
        const baseH = window.innerWidth < 640 ? 270 : 340;
        setSize({
          width: Math.floor(rect.width),
          height: showRsi ? baseH + 74 : baseH,
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [showRsi]);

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
    const span = Math.max(maxP - minP, minP * 0.0005 || 1e-6);
    return { minP: minP - span * 0.06, maxP: maxP + span * 0.06 };
  }, [visibleBars, levels]);

  const layout = useMemo(() => {
    const W = size.width;
    const H = size.height;
    const padLeft = 12;
    const padRight = 72;
    const padTop = 14;
    const padBottom = 24;
    const chartW = Math.max(40, W - padLeft - padRight);
    const totalH = Math.max(80, H - padTop - padBottom);
    const rsiPaneH = showRsi ? 62 : 0;
    const rsiGap = showRsi ? 10 : 0;
    const mainH = Math.max(60, totalH - rsiPaneH - rsiGap);
    const priceH = mainH * 0.82;
    const volTop = padTop + priceH + 6;
    const volH = mainH - priceH - 6;
    const rsiTop = padTop + mainH + rsiGap;
    return { W, H, padLeft, padRight, padTop, padBottom, chartW, priceH, volTop, volH, rsiTop, rsiPaneH };
  }, [size, showRsi]);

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
    const candleW = Math.max(2, Math.min(10, step * 0.65));

    // Horizontal gridlines & axis labels
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'left';

    const gridRows = 5;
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

    // Optional SL / Entry / TP overlays
    const drawLevel = (val: number | null | undefined, label: string, color: string) => {
      if (val == null || !Number.isFinite(val)) return;
      const y = yForPrice(val);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(W - padRight, y);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = color;
      ctx.fillRect(W - padRight + 2, y - 8, padRight - 4, 16);
      ctx.fillStyle = '#0A0D12';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.fillText(label, W - padRight + 5, y + 3);
    };
    drawLevel(levels?.entry, 'ENT', '#94A3B8');
    drawLevel(levels?.stopLoss, 'SL', '#F43F5E');
    drawLevel(levels?.takeProfit, 'TP', '#10B981');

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

    // Bottom time labels
    ctx.fillStyle = '#64748B';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const labelCount = Math.min(5, Math.max(2, Math.floor(chartW / 120)));
    for (let k = 0; k < labelCount; k++) {
      const idx = Math.min(
        visibleBars.length - 1,
        Math.round((k * (visibleBars.length - 1)) / Math.max(1, labelCount - 1)),
      );
      const x = xForIdx(idx);
      const rawDate = visibleBars[idx]?.date || '';
      const shortDate = rawDate.slice(5, 16).replace('T', ' ');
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
    hoverPos,
    layout,
    priceBounds,
    drawings,
    anchor,
    tool,
    symbol,
  ]);

  const coordsFromMouse = (e: MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left - layout.padLeft;
    const relY = e.clientY - rect.top - layout.padTop;
    const idx = Math.max(
      0,
      Math.min(visibleBars.length - 1, Math.floor((relX / layout.chartW) * visibleBars.length)),
    );
    const ratio = Math.max(0, Math.min(1, relY / layout.priceH));
    const price = priceBounds.maxP - ratio * (priceBounds.maxP - priceBounds.minP);
    return { idx, price };
  };

  const handleCanvasClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!visibleBars.length || tool === 'cursor') return;
    const pt = coordsFromMouse(e);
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

  const activeBar =
    hoverPos && visibleBars[hoverPos.idx]
      ? visibleBars[hoverPos.idx]
      : visibleBars[visibleBars.length - 1];

  return (
    <div ref={containerRef} className="w-full select-none space-y-2">
      {/* Drawing & Indicator Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1">
          {[
            { id: 'cursor', label: 'Crosshair', icon: MousePointer },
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

        <div className="flex items-center gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setShowEma(!showEma)}
            className={`h-7 px-2 rounded-md border cursor-pointer ${
              showEma
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-[#0A0D12] border-white/10 text-slate-400'
            }`}
          >
            EMA 20/50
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
            SMA 20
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
            RSI 14
          </button>
        </div>
      </div>

      {anchor && (
        <div className="px-2 text-[11px] text-emerald-400">
          Click second chart point to complete {tool === 'trendline' ? 'trendline' : 'Fibonacci retracement'}.
        </div>
      )}

      {/* OHLC + Indicator Legend Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
        <div className="flex flex-wrap items-center gap-3 font-mono-num text-slate-300">
          {activeBar ? (
            <>
              <span className="text-slate-400">{activeBar.date.slice(0, 16).replace('T', ' ')}</span>
              <span>O {fmtPrice(activeBar.open, symbol)}</span>
              <span>H {fmtPrice(activeBar.high, symbol)}</span>
              <span>L {fmtPrice(activeBar.low, symbol)}</span>
              <span className={activeBar.close >= activeBar.open ? 'text-emerald-400' : 'text-rose-400'}>
                C {fmtPrice(activeBar.close, symbol)}
              </span>
            </>
          ) : (
            <span className="text-slate-500">Waiting for market history</span>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          {showEma && (
            <>
              <span className="text-sky-400">EMA 20</span>
              <span className="text-amber-400">EMA 50</span>
            </>
          )}
          {showSma && <span className="text-violet-400">SMA 20</span>}
          {showRsi && <span className="text-violet-300">RSI 14</span>}
        </div>
      </div>

      <div className="relative rounded-xl overflow-hidden border border-white/8 bg-[#0B1016]">
        {loading && (
          <div className="absolute inset-0 bg-[#0B1016]/75 flex items-center justify-center z-10 text-xs text-slate-300">
            Loading bars...
          </div>
        )}
        {!loading && visibleBars.length === 0 ? (
          <div className="h-[270px] sm:h-[360px] flex items-center justify-center text-xs text-slate-500">
            No candlestick bars returned for {symbol}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            style={{ width: layout.W, height: layout.H }}
            className="block w-full cursor-crosshair"
            onClick={handleCanvasClick}
            onMouseMove={(e) => {
              if (!visibleBars.length) return;
              setHoverPos(coordsFromMouse(e));
            }}
            onMouseLeave={() => setHoverPos(null)}
          />
        )}
      </div>
    </div>
  );
}
