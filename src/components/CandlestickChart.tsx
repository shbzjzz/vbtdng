import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtPrice } from '../lib/api';
import type { CandleBar } from '../lib/types';

interface OverlayLevels {
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
}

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

export function CandlestickChart({
  symbol,
  bars,
  levels,
  loading = false,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 700, height: 340 });

  const visibleBars = useMemo(() => bars.slice(-110), [bars]);
  const ema20 = useMemo(
    () => calcEma(visibleBars.map((b) => b.close), 20),
    [visibleBars],
  );
  const ema50 = useMemo(
    () => calcEma(visibleBars.map((b) => b.close), 50),
    [visibleBars],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 120) {
        setSize({
          width: Math.floor(rect.width),
          height: window.innerWidth < 640 ? 270 : 360,
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = size.width;
    const H = size.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0B1016';
    ctx.fillRect(0, 0, W, H);

    if (!visibleBars.length) return;

    const padLeft = 12;
    const padRight = 72;
    const padTop = 16;
    const padBottom = 26;
    const chartW = Math.max(40, W - padLeft - padRight);
    const chartH = Math.max(60, H - padTop - padBottom);
    const priceH = chartH * 0.8;
    const volTop = padTop + priceH + 8;
    const volH = chartH - priceH - 8;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 0;
    for (const b of visibleBars) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
      if ((b.volume ?? 0) > maxVol) maxVol = b.volume ?? 0;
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
    minP -= span * 0.06;
    maxP += span * 0.06;

    const yForPrice = (p: number) =>
      padTop + ((maxP - p) / (maxP - minP)) * priceH;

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

    const step = chartW / visibleBars.length;
    const candleW = Math.max(2, Math.min(10, step * 0.65));

    // Volume histogram
    if (maxVol > 0) {
      for (let i = 0; i < visibleBars.length; i++) {
        const b = visibleBars[i];
        const v = b.volume ?? 0;
        const x = padLeft + i * step + step / 2;
        const h = (v / maxVol) * volH;
        const bull = b.close >= b.open;
        ctx.fillStyle = bull ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.22)';
        ctx.fillRect(x - candleW / 2, volTop + volH - h, candleW, h);
      }
    }

    // Candlesticks
    for (let i = 0; i < visibleBars.length; i++) {
      const b = visibleBars[i];
      const x = padLeft + i * step + step / 2;
      const bull = b.close >= b.open;
      const color = bull ? '#10B981' : '#F43F5E';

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

    // EMAs
    const drawLine = (series: Array<number | null>, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < series.length; i++) {
        const v = series[i];
        if (v == null) continue;
        const x = padLeft + i * step + step / 2;
        const y = yForPrice(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };
    drawLine(ema20, '#38BDF8');
    drawLine(ema50, '#F59E0B');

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

    // Hover crosshair
    if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < visibleBars.length) {
      const b = visibleBars[hoverIdx];
      const x = padLeft + hoverIdx * step + step / 2;
      const y = yForPrice(b.close);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(226,232,240,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + chartH);
      ctx.moveTo(padLeft, y);
      ctx.lineTo(W - padRight, y);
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
      const x = padLeft + idx * step + step / 2;
      const rawDate = visibleBars[idx]?.date || '';
      const shortDate = rawDate.slice(5, 16).replace('T', ' ');
      ctx.fillText(shortDate, x, H - 8);
    }
  }, [visibleBars, ema20, ema50, levels, hoverIdx, size, symbol]);

  const activeBar =
    hoverIdx != null && visibleBars[hoverIdx]
      ? visibleBars[hoverIdx]
      : visibleBars[visibleBars.length - 1];

  return (
    <div ref={containerRef} className="w-full select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-xs">
        <div className="flex items-center gap-3 font-mono-num text-slate-300">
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
          <span className="text-sky-400">EMA 20</span>
          <span className="text-amber-400">EMA 50</span>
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
            style={{ width: size.width, height: size.height }}
            className="block w-full cursor-crosshair"
            onMouseMove={(e) => {
              if (!visibleBars.length) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = e.clientX - rect.left - 12;
              const chartW = Math.max(40, rect.width - 84);
              const idx = Math.floor((relX / chartW) * visibleBars.length);
              setHoverIdx(Math.max(0, Math.min(visibleBars.length - 1, idx)));
            }}
            onMouseLeave={() => setHoverIdx(null)}
          />
        )}
      </div>
    </div>
  );
}
