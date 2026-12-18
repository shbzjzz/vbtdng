import {
  Activity,
  AlertTriangle,
  Info,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { fmtPct, fmtPrice, fmtTimestamp } from '../lib/api';
import type { HistoricalPatternReport } from '../lib/types';
import type { TradePrefill } from '../views/AgentView';

interface HistoricalPatternCardProps {
  symbol: string;
  report: HistoricalPatternReport | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpenTrade: (prefill: TradePrefill) => void;
}

function fmtAge(sec: number | null | undefined): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s old`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s old` : `${m}m old`;
}

function ForecastSvg({ report }: { report: HistoricalPatternReport }) {
  const recent = report.recentCloses.slice(-20);
  const path = report.forecast.path;
  if (recent.length < 2 || path.length === 0) return null;

  const width = 760;
  const height = 240;
  const padLeft = 16;
  const padRight = 104;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const totalSteps = recent.length - 1 + path.length;
  const xForIndex = (idx: number) => padLeft + (idx / Math.max(1, totalSteps)) * plotW;

  const showPlanLines =
    report.tradePlan.tradeable &&
    report.tradePlan.direction !== 'neutral' &&
    report.tradePlan.entry != null &&
    report.tradePlan.stopLoss != null &&
    report.tradePlan.takeProfit != null;

  const prices: number[] = [
    ...recent.map((r) => r.close),
    ...path.flatMap((p) => [p.projectedPrice, p.lowBandPrice, p.highBandPrice]),
  ];
  if (showPlanLines) {
    prices.push(
      report.tradePlan.entry as number,
      report.tradePlan.stopLoss as number,
      report.tradePlan.takeProfit as number,
    );
  }
  if (report.nearestSupport != null) prices.push(report.nearestSupport);
  if (report.nearestResistance != null) prices.push(report.nearestResistance);

  const finitePrices = prices.filter((v) => Number.isFinite(v) && v > 0);
  const rawMin = Math.min(...finitePrices);
  const rawMax = Math.max(...finitePrices);
  const padY = Math.max((rawMax - rawMin) * 0.08, rawMax * 0.004);
  const minP = rawMin - padY;
  const maxP = rawMax + padY;
  const rangeP = Math.max(maxP - minP, 1e-9);

  const yForPrice = (p: number) => padTop + ((maxP - p) / rangeP) * plotH;

  const nowIdx = recent.length - 1;
  const nowX = xForIndex(nowIdx);
  const nowPrice = recent[nowIdx].close;
  const nowY = yForPrice(nowPrice);

  const recentPoints = recent
    .map((r, i) => `${xForIndex(i).toFixed(1)},${yForPrice(r.close).toFixed(1)}`)
    .join(' ');

  const forecastLinePoints = [
    `${nowX.toFixed(1)},${nowY.toFixed(1)}`,
    ...path.map(
      (p, i) => `${xForIndex(nowIdx + i + 1).toFixed(1)},${yForPrice(p.projectedPrice).toFixed(1)}`,
    ),
  ].join(' ');

  const upperBand = [
    `${nowX.toFixed(1)},${nowY.toFixed(1)}`,
    ...path.map(
      (p, i) => `${xForIndex(nowIdx + i + 1).toFixed(1)},${yForPrice(p.highBandPrice).toFixed(1)}`,
    ),
  ];
  const lowerBand = [...path]
    .reverse()
    .map(
      (p, revIdx) =>
        `${xForIndex(nowIdx + (path.length - revIdx)).toFixed(1)},${yForPrice(p.lowBandPrice).toFixed(1)}`,
    );
  const bandPolygon = [...upperBand, ...lowerBand, `${nowX.toFixed(1)},${nowY.toFixed(1)}`].join(' ');

  const biasColor =
    report.forecast.bias === 'buy'
      ? '#34d399'
      : report.forecast.bias === 'sell'
        ? '#fb7185'
        : '#fbbf24';
  const bandFill =
    report.forecast.bias === 'buy'
      ? 'rgba(52, 211, 153, 0.14)'
      : report.forecast.bias === 'sell'
        ? 'rgba(251, 113, 133, 0.14)'
        : 'rgba(251, 191, 36, 0.12)';

  const refLines: Array<{ label: string; price: number; color: string; dash: string }> = [];
  if (showPlanLines) {
    refLines.push({
      label: `TP ${fmtPrice(report.tradePlan.takeProfit, report.symbol)}`,
      price: report.tradePlan.takeProfit as number,
      color: '#34d399',
      dash: '4 3',
    });
    refLines.push({
      label: `SL ${fmtPrice(report.tradePlan.stopLoss, report.symbol)}`,
      price: report.tradePlan.stopLoss as number,
      color: '#fb7185',
      dash: '4 3',
    });
  }
  if (report.nearestResistance != null) {
    refLines.push({
      label: `RES ${fmtPrice(report.nearestResistance, report.symbol)}`,
      price: report.nearestResistance,
      color: 'rgba(245, 158, 11, 0.75)',
      dash: '2 4',
    });
  }
  if (report.nearestSupport != null) {
    refLines.push({
      label: `SUP ${fmtPrice(report.nearestSupport, report.symbol)}`,
      price: report.nearestSupport,
      color: 'rgba(56, 189, 248, 0.75)',
      dash: '2 4',
    });
  }

  const sortedRefs = refLines
    .map((r) => ({ ...r, y: yForPrice(r.price) }))
    .sort((a, b) => a.y - b.y);
  let lastLabelY = -999;
  const placedRefs = sortedRefs.map((r) => {
    const labelY = Math.max(padTop + 9, Math.min(padTop + plotH - 4, Math.max(r.y, lastLabelY + 13)));
    lastLabelY = labelY;
    return { ...r, labelY };
  });

  const endX = xForIndex(totalSteps);
  const midForecastX = xForIndex(nowIdx + Math.round(path.length / 2));

  return (
    <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1.5 text-[11px] text-slate-400">
        <span>Last 20 Daily Candles vs. Next 20-Candle Historical Analog Projection</span>
        <div className="flex flex-wrap items-center gap-3 font-mono-num">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-sky-400 inline-block" />
            Actual
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="w-3 h-0.5 inline-block border-t border-dashed"
              style={{ borderColor: biasColor }}
            />
            20-Candle Analog Projection (25%–75% band)
          </span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 sm:h-60 select-none"
        role="img"
        aria-label={`${report.symbol} 20-candle historical pattern forecast`}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padTop + t * plotH;
          return (
            <line
              key={t}
              x1={padLeft}
              y1={y}
              x2={width - padRight}
              y2={y}
              stroke="rgba(255,255,255,0.05)"
              strokeWidth="1"
            />
          );
        })}

        <line
          x1={nowX}
          y1={padTop}
          x2={nowX}
          y2={padTop + plotH}
          stroke="rgba(148,163,184,0.35)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />

        {placedRefs.map((r) => (
          <g key={r.label}>
            <line
              x1={padLeft}
              y1={r.y}
              x2={width - padRight}
              y2={r.y}
              stroke={r.color}
              strokeDasharray={r.dash}
              strokeWidth="1"
            />
            <text
              x={width - padRight + 6}
              y={r.labelY + 3}
              fill={r.color}
              fontSize="10"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {r.label}
            </text>
          </g>
        ))}

        <polygon points={bandPolygon} fill={bandFill} />

        <polyline
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={recentPoints}
        />

        <polyline
          fill="none"
          stroke={biasColor}
          strokeWidth="2.2"
          strokeDasharray="6 4"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={forecastLinePoints}
        />

        <circle cx={nowX} cy={nowY} r="3.5" fill="#f8fafc" stroke="#38bdf8" strokeWidth="1.5" />
        <circle
          cx={endX}
          cy={yForPrice(path[path.length - 1].projectedPrice)}
          r="3.5"
          fill={biasColor}
        />

        <text
          x={padLeft}
          y={height - 8}
          fill="#64748b"
          fontSize="10"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          -20d ({recent[0].date})
        </text>
        <text
          x={nowX}
          y={height - 8}
          textAnchor="middle"
          fill="#cbd5e1"
          fontSize="10"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          NOW
        </text>
        <text
          x={midForecastX}
          y={height - 8}
          textAnchor="middle"
          fill="#64748b"
          fontSize="10"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          +10 candles
        </text>
        <text
          x={endX}
          y={height - 8}
          textAnchor="end"
          fill={biasColor}
          fontSize="10"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          +20 candles
        </text>
      </svg>
    </div>
  );
}

export function HistoricalPatternCard({
  symbol,
  report,
  loading,
  error,
  onRefresh,
  onOpenTrade,
}: HistoricalPatternCardProps) {
  if (loading && !report) {
    return (
      <div className="rounded-xl bg-[#11161D] border border-white/8 p-5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-slate-100">
            Historical Pattern &amp; 20-Candle Forecast ({symbol})
          </div>
          <span className="text-xs text-slate-400">
            Scanning up to 5 years of RSI, MACD &amp; S/R analogs...
          </span>
        </div>
        <div className="h-36 rounded-lg bg-[#0A0D12] border border-white/6 animate-pulse" />
      </div>
    );
  }

  if (error && !report) {
    return (
      <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-rose-300">
          Historical Pattern Analysis unavailable for {symbol}: {error}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="h-8 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          Retry
        </button>
      </div>
    );
  }

  if (!report) return null;

  const isBuy = report.tradePlan.direction === 'buy';
  const isSell = report.tradePlan.direction === 'sell';
  const canTrade =
    report.tradePlan.tradeable &&
    report.tradePlan.direction !== 'neutral' &&
    report.tradePlan.entry != null &&
    report.tradePlan.stopLoss != null &&
    report.tradePlan.takeProfit != null &&
    report.tradePlan.riskReward != null;

  const biasBadge =
    report.forecast.bias === 'buy'
      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
      : report.forecast.bias === 'sell'
        ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
        : 'bg-amber-500/15 border-amber-500/35 text-amber-300';

  const quoteAgeLabel = fmtAge(report.quoteAgeSec);
  const patternCacheAgeLabel =
    report.patternCached && report.cacheAgeSec != null ? fmtAge(report.cacheAgeSec) : null;
  const quoteFreshnessLabel = !report.marketOpen
    ? 'market closed'
    : report.anchoredToBarClose
      ? 'bar-close fallback'
      : report.stale
        ? 'stale'
        : report.quoteCached
          ? 'cached'
          : 'live';
  const wf = report.methodology.walkForward;

  return (
    <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm sm:text-base font-semibold text-slate-50">
              Historical Pattern &amp; 20-Candle Forecast
            </h3>
            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold uppercase ${biasBadge}`}>
              {report.forecast.bias === 'buy'
                ? 'Bullish Bias'
                : report.forecast.bias === 'sell'
                  ? 'Bearish Bias'
                  : 'Neutral / Range'}
            </span>
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-semibold font-mono-num ${
                report.history.isShortHistory
                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                  : 'bg-[#0A0D12] border-white/12 text-slate-300'
              }`}
              title={report.history.confidenceNote ?? report.history.windowLabel}
            >
              {report.history.windowLabel}
            </span>
            <span
              className="px-2 py-0.5 rounded bg-sky-500/10 border border-sky-500/30 text-[10px] font-medium text-sky-300"
              title={report.gradeImpact.detail}
            >
              {report.gradeImpact.label}
            </span>
            {!report.marketOpen && (
              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                Market Closed
              </span>
            )}
            {report.stale && report.marketOpen && (
              <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300">
                Stale — Do Not Trade{quoteAgeLabel ? ` (${quoteAgeLabel})` : ''}
              </span>
            )}
          </div>

          <div className="text-[11px] text-slate-400 font-mono-num flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>{report.symbol}</span>
            <span>·</span>
            <span>
              {report.history.fromDate} → {report.history.toDate} ({report.history.source})
            </span>
            <span>·</span>
            <span>
              Quote: {report.quoteSource} ({quoteFreshnessLabel}
              {quoteAgeLabel ? `, ${quoteAgeLabel}` : ''}
              {report.quoteAsOf ? ` · as of ${fmtTimestamp(report.quoteAsOf)}` : ''})
            </span>
            {patternCacheAgeLabel && (
              <>
                <span>·</span>
                <span className="text-slate-500">
                  5Y cache: {patternCacheAgeLabel} ({Math.round((report.cacheTtlSec ?? 900) / 60)}m TTL)
                </span>
              </>
            )}
          </div>

          {report.history.confidenceNote && (
            <div className="text-[11px] text-amber-300/90 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{report.history.confidenceNote}</span>
            </div>
          )}
        </div>

        <div className="flex items-start gap-2.5">
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">
              Analog Split (Uncalibrated Context)
            </div>
            <div className="font-mono-num text-xs text-slate-300 mt-0.5">
              <span className="text-emerald-400">Bull {report.forecast.bullishProbPct}%</span>
              <span className="text-slate-600 mx-1">·</span>
              <span className="text-rose-400">Bear {report.forecast.bearishProbPct}%</span>
              <span className="text-slate-600 mx-1">·</span>
              <span className="text-slate-400">Flat {report.forecast.sidewaysProbPct}%</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh historical pattern analysis"
            className="h-8 px-2.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-slate-300 hover:text-slate-100 disabled:opacity-50 inline-flex items-center gap-1 text-xs cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Coherent Bias Derivation & Momentum Context */}
      <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2 text-[11px] space-y-1">
        <div className="text-slate-200">
          <span className="text-slate-500 font-medium">Bias derivation: </span>
          {report.forecast.biasDerivation}
        </div>
        <div className="text-slate-400">
          <span className="text-slate-500 font-medium">Momentum context: </span>
          {report.forecast.momentumNote}
        </div>
      </div>

      {/* 20-Candle Projection SVG Chart */}
      <ForecastSvg report={report} />

      {/* Indicator & Key Levels Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono-num text-xs">
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">Current Pattern</div>
          <div className="text-slate-100 font-sans font-medium truncate mt-0.5" title={report.indicators.patternLabel}>
            {report.indicators.patternLabel}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 truncate" title={report.methodology.pricePercentile.label}>
            {report.methodology.pricePercentile.pct}th pct of {report.history.yearsCovered}y range
          </div>
        </div>
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">RSI(14)</div>
          <div className="text-slate-100 mt-0.5">
            {report.indicators.rsi14 != null ? report.indicators.rsi14.toFixed(1) : '—'}{' '}
            <span className="text-[10px] text-slate-400 capitalize">({report.indicators.rsiState})</span>
          </div>
        </div>
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">MACD(12,26,9)</div>
          <div className="text-slate-100 mt-0.5">
            {report.indicators.macdHist != null
              ? `${report.indicators.macdHist >= 0 ? '+' : ''}${report.indicators.macdHist.toFixed(4)}`
              : '—'}{' '}
            <span className="text-[10px] text-slate-400">
              {report.indicators.macdState.replace('_', ' ')}
            </span>
          </div>
        </div>
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">ATR(14) Daily</div>
          <div className="text-slate-100 mt-0.5">
            {fmtPrice(report.indicators.atr14, report.symbol)}{' '}
            <span className="text-[10px] text-slate-400">({report.indicators.atrPct.toFixed(2)}%)</span>
          </div>
        </div>
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">Key Support</div>
          <div className="text-sky-300 mt-0.5">
            {report.nearestSupport != null ? fmtPrice(report.nearestSupport, report.symbol) : '—'}
          </div>
          {report.nearestSupport == null && report.supportNote && (
            <div className="text-[10px] font-sans text-slate-400 mt-0.5 leading-tight">
              {report.supportNote}
            </div>
          )}
        </div>
        <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
          <div className="text-[10px] text-slate-500">Key Resistance</div>
          <div className="text-amber-300 mt-0.5">
            {report.nearestResistance != null ? fmtPrice(report.nearestResistance, report.symbol) : '—'}
          </div>
          {report.nearestResistance == null && report.resistanceNote && (
            <div className="text-[10px] font-sans text-slate-400 mt-0.5 leading-tight">
              {report.resistanceNote}
            </div>
          )}
        </div>
      </div>

      {/* Trade Plan Section: Hard-Blocked vs Actionable */}
      <div className="rounded-xl bg-[#0A0D12] border border-white/8 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
            {report.stale ? (
              <ShieldAlert className="h-4 w-4 text-rose-400" />
            ) : canTrade && isBuy ? (
              <TrendingUp className="h-4 w-4 text-emerald-400" />
            ) : canTrade && isSell ? (
              <TrendingDown className="h-4 w-4 text-rose-400" />
            ) : (
              <Activity className="h-4 w-4 text-amber-400" />
            )}
            <span>
              20-Candle Trade Plan ·{' '}
              {report.stale
                ? report.marketOpen
                  ? 'STALE — DO NOT TRADE'
                  : 'MARKET CLOSED — NO LEVELS'
                : canTrade
                  ? isBuy
                    ? 'BUY / LONG'
                    : 'SELL / SHORT'
                  : 'WAIT — NO EXACT LEVELS'}
            </span>
          </div>
          <div className="text-[11px] font-mono-num text-slate-400">
            20-Candle Analog Projection:{' '}
            <span
              className={
                report.forecast.expectedReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }
            >
              {fmtPrice(report.forecast.expectedTargetPrice, report.symbol)} (
              {fmtPct(report.forecast.expectedReturnPct)})
            </span>
            {report.forecast.outlierDampened && (
              <span className="text-amber-300 ml-1.5">
                (raw {fmtPct(report.forecast.rawExpectedReturnPct)} outlier-dampened)
              </span>
            )}
          </div>
        </div>

        {canTrade ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono-num text-xs">
              <div className="rounded-lg bg-[#11161D] border border-white/6 px-3 py-2">
                <div className="text-[10px] text-slate-500">Exact Entry</div>
                <div className="text-slate-50 font-semibold mt-0.5">
                  {fmtPrice(report.tradePlan.entry, report.symbol)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  Live {report.quoteSource}
                  {quoteAgeLabel ? ` (${quoteAgeLabel})` : ''}
                </div>
              </div>
              <div className="rounded-lg bg-[#11161D] border border-rose-500/20 px-3 py-2">
                <div className="text-[10px] text-slate-500">Stop Loss</div>
                <div className="text-rose-400 font-semibold mt-0.5">
                  {fmtPrice(report.tradePlan.stopLoss, report.symbol)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {report.tradePlan.slDistancePct?.toFixed(2)}% · {report.tradePlan.stopAtr?.toFixed(2)}× ATR
                </div>
                {report.tradePlan.slSource && (
                  <div className="text-[10px] font-sans text-slate-500 mt-0.5 truncate" title={report.tradePlan.slSource}>
                    {report.tradePlan.slSource}
                  </div>
                )}
              </div>
              <div className="rounded-lg bg-[#11161D] border border-emerald-500/20 px-3 py-2">
                <div className="text-[10px] text-slate-500">Take Profit</div>
                <div className="text-emerald-400 font-semibold mt-0.5">
                  {fmtPrice(report.tradePlan.takeProfit, report.symbol)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {report.tradePlan.tpDistancePct?.toFixed(2)}% · {report.tradePlan.tpAtr?.toFixed(2)}× ATR
                </div>
                {report.tradePlan.tpSource && (
                  <div className="text-[10px] font-sans text-slate-500 mt-0.5 truncate" title={report.tradePlan.tpSource}>
                    {report.tradePlan.tpSource}
                  </div>
                )}
              </div>
              <div className="rounded-lg bg-[#11161D] border border-white/6 px-3 py-2">
                <div className="text-[10px] text-slate-500">Reward : Risk</div>
                <div className="text-slate-100 font-semibold mt-0.5">
                  {report.tradePlan.riskReward?.toFixed(2)}R
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  Median 20c: +{report.forecast.medianMaxUpPct.toFixed(1)}% / -{report.forecast.medianMaxDownPct.toFixed(1)}%
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  Extreme: +{report.forecast.extremeMaxUpPct.toFixed(1)}% / -{report.forecast.extremeMaxDownPct.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="text-[11px] text-slate-400 leading-relaxed">
              {report.tradePlan.reachabilityNote}
            </div>

            <button
              type="button"
              onClick={() =>
                onOpenTrade({
                  symbol: report.symbol,
                  side: isBuy ? 'buy' : 'sell',
                  entry: report.tradePlan.entry as number,
                  stopLoss: report.tradePlan.stopLoss as number,
                  takeProfit: report.tradePlan.takeProfit as number,
                  note: `Pattern Analog (${report.history.windowLabel}, ${report.indicators.patternLabel}, 20c proj ${fmtPct(report.forecast.expectedReturnPct)})`,
                })
              }
              className={`w-full h-9 rounded-lg text-xs font-semibold cursor-pointer ${
                isBuy
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  : 'bg-rose-500 hover:bg-rose-400 text-white'
              }`}
            >
              Load Pattern Setup into Paper Ticket ({isBuy ? 'BUY' : 'SELL'} {report.symbol})
            </button>
          </>
        ) : (
          <div className="space-y-2.5">
            <div
              className={`rounded-lg border px-3.5 py-3 space-y-1.5 text-xs ${
                report.stale && report.marketOpen
                  ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                  : 'bg-[#11161D] border-amber-500/25 text-slate-200'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                <ShieldAlert
                  className={`h-4 w-4 shrink-0 ${
                    report.stale && report.marketOpen ? 'text-rose-400' : 'text-amber-400'
                  }`}
                />
                <span>
                  {report.tradePlan.blockedReason ||
                    'No exact Entry / Stop-Loss / Take-Profit levels emitted.'}
                </span>
              </div>
              {report.tradePlan.changeVerdictCondition && (
                <div className="text-[11px] text-slate-300 leading-relaxed">
                  <span className="text-slate-400 font-medium">What would change this verdict: </span>
                  {report.tradePlan.changeVerdictCondition}
                </div>
              )}
              <div className="text-[11px] font-mono-num text-slate-400 pt-1 border-t border-white/6">
                Analog 20-candle excursions — Median: +{report.forecast.medianMaxUpPct.toFixed(1)}% / -
                {report.forecast.medianMaxDownPct.toFixed(1)}% · Extreme: +
                {report.forecast.extremeMaxUpPct.toFixed(1)}% / -{report.forecast.extremeMaxDownPct.toFixed(1)}%
              </div>
            </div>

            <button
              type="button"
              disabled
              className={`w-full h-9 rounded-lg border text-xs font-semibold cursor-not-allowed ${
                report.stale && report.marketOpen
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-300/80'
                  : 'bg-[#11161D] border-white/10 text-slate-500'
              }`}
            >
              {report.stale && report.marketOpen
                ? 'Stale — Do Not Trade (Paper Ticket Blocked)'
                : !report.marketOpen
                  ? 'Market Closed — Paper Ticket Blocked'
                  : 'WAIT — No Tradeable Setup to Load'}
            </button>
          </div>
        )}
      </div>

      {/* Similar Past Patterns Table */}
      {report.matches.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-200">
              Top {report.matches.length} Similar Past Patterns ({report.history.windowLabel})
            </span>
            <span className="text-[11px] text-slate-500 font-mono-num">
              Scanned {report.methodology.totalCandidatesScanned} non-overlapping candidates
            </span>
          </div>
          <div className="rounded-lg bg-[#0A0D12] border border-white/6 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-slate-400">
                <tr>
                  <th className="py-2 px-3 font-medium">Historical Window</th>
                  <th className="py-2 px-3 font-medium text-right">Similarity</th>
                  <th className="py-2 px-3 font-medium text-right">RSI / MACD</th>
                  <th className="py-2 px-3 font-medium text-right">Next 20 Candles</th>
                  <th className="py-2 px-3 font-medium text-right">Peak Up / Down</th>
                  <th className="py-2 px-3 font-medium text-right">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6 font-mono-num">
                {report.matches.map((m, idx) => (
                  <tr key={`${m.startDate}-${idx}`} className="hover:bg-white/[0.02]">
                    <td className="py-2 px-3 text-slate-200 whitespace-nowrap">
                      <span>
                        {m.startDate} → {m.endDate}
                      </span>
                      {m.isOutlier && (
                        <span
                          className="ml-2 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-sans text-[10px] text-amber-300"
                          title="Return exceeds 1.5x IQR fence and is winsorized in the weighted projection"
                        >
                          Outlier (dampened)
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right text-sky-300 font-semibold">
                      {m.similarityPct.toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 text-right text-slate-400 whitespace-nowrap">
                      {m.rsiAtMatch != null ? `RSI ${m.rsiAtMatch.toFixed(0)}` : '—'} · {m.macdState}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-semibold ${
                        m.return20Pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(m.return20Pct)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-300 whitespace-nowrap">
                      <span className="text-emerald-400">+{Math.abs(m.maxFavorablePct).toFixed(1)}%</span> /{' '}
                      <span className="text-rose-400">-{Math.abs(m.maxAdversePct).toFixed(1)}%</span>
                    </td>
                    <td className="py-2 px-3 text-right font-sans">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                          m.outcome === 'bullish'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : m.outcome === 'bearish'
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-slate-500/15 text-slate-300'
                        }`}
                      >
                        {m.outcome}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Method Transparency, Sensitivity & Walk-Forward Check */}
      <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-3.5 space-y-3 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-slate-200 text-xs">
            <Info className="h-3.5 w-3.5 text-sky-400" />
            <span>Method Transparency &amp; Walk-Forward Self-Test</span>
          </div>
          <span
            className={`px-2 py-0.5 rounded border text-[10px] font-medium ${
              wf.belowBaseRate || (wf.edgeVsBasePct != null && wf.edgeVsBasePct < 0)
                ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                : 'bg-white/5 border-white/10 text-slate-300'
            }`}
          >
            {wf.belowBaseRate || (wf.edgeVsBasePct != null && wf.edgeVsBasePct < 0)
              ? wf.calibrationLabel.toLowerCase().includes('below base rate')
                ? wf.calibrationLabel
                : `below base rate — context only (${wf.calibrationLabel})`
              : wf.calibrationLabel}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 font-mono-num">
          {/* Analog Sensitivity k=5,10,15 */}
          <div className="rounded-lg bg-[#11161D] border border-white/6 p-2.5 space-y-1.5">
            <div className="text-[10px] font-sans text-slate-400 font-medium">
              Analog Count Sensitivity (k = 5 / 10 / 15)
            </div>
            <div className="space-y-1">
              {report.methodology.sensitivity.map((pt) => (
                <div key={pt.k} className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Top {pt.actualCount} (k={pt.k})</span>
                  <span className="text-slate-300">
                    {pt.bullishPct}B/{pt.bearishPct}S/{pt.sidewaysPct}F
                  </span>
                  <span
                    className={
                      pt.bias === 'buy'
                        ? 'text-emerald-400 font-semibold'
                        : pt.bias === 'sell'
                          ? 'text-rose-400 font-semibold'
                          : 'text-amber-300 font-semibold'
                    }
                  >
                    {fmtPct(pt.expectedReturnPct)} · {pt.bias.toUpperCase()}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Walk-Forward Hit Rate vs Base Rate */}
          <div className="rounded-lg bg-[#11161D] border border-white/6 p-2.5 space-y-1">
            <div className="text-[10px] font-sans text-slate-400 font-medium">
              Look-Ahead-Free Walk-Forward Check ({wf.samples} historical folds)
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Directional Hit Rate:</span>
              <span className="text-slate-100 font-semibold">
                {wf.directionalHitRatePct != null
                  ? `${wf.directionalHitRatePct.toFixed(1)}% (${wf.directionalCalls} calls)`
                  : `n/a (${wf.directionalCalls} directional calls)`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Unconditional Base Rate:</span>
              <span className="text-slate-300">
                {wf.naiveMajorityRatePct != null
                  ? `${wf.naiveMajorityRatePct.toFixed(1)}% (Bull ${wf.baseRateBullPct?.toFixed(0)}%)`
                  : 'n/a'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Edge vs. Naive Majority:</span>
              <span
                className={
                  wf.edgeVsBasePct == null
                    ? 'text-slate-400'
                    : wf.edgeVsBasePct >= 0
                      ? 'text-emerald-400 font-semibold'
                      : 'text-rose-400 font-semibold'
                }
              >
                {wf.edgeVsBasePct != null
                  ? `${wf.edgeVsBasePct >= 0 ? '+' : ''}${wf.edgeVsBasePct.toFixed(1)}pp`
                  : 'n/a'}
              </span>
            </div>
            {(wf.belowBaseRate || (wf.edgeVsBasePct != null && wf.edgeVsBasePct < 0)) && (
              <div className="pt-1 text-[10px] font-sans text-amber-300 border-t border-white/6">
                Walk-forward hit rate is below base rate — context only (never used to upgrade grades).
              </div>
            )}
          </div>

          {/* Window Position & Grade Policy */}
          <div className="rounded-lg bg-[#11161D] border border-white/6 p-2.5 space-y-1 font-sans">
            <div className="text-[10px] text-slate-400 font-medium">Window Range &amp; Grade Policy</div>
            <div className="text-slate-200">{report.methodology.pricePercentile.label}</div>
            <div className="text-sky-300">{report.gradeImpact.detail}</div>
          </div>
        </div>

        <div className="space-y-1 text-slate-400 leading-relaxed pt-1 border-t border-white/6">
          <div>
            <span className="text-slate-300 font-medium">Formula: </span>
            {report.methodology.similarityFormula}
          </div>
          <div>
            <span className="text-slate-300 font-medium">Weighting &amp; Outliers: </span>
            {report.methodology.weightingRule}
            {report.methodology.outlierDisclosure ? ` ${report.methodology.outlierDisclosure}` : ''}
          </div>
          <div>
            <span className="text-slate-300 font-medium">History vs. Backtest: </span>
            {report.history.backtestAlignmentNote}
          </div>
        </div>
      </div>

      {/* Detailed Analyst Report */}
      <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-3.5 space-y-2 text-xs text-slate-300 leading-relaxed">
        <div className="font-semibold text-slate-100">{report.report.headline}</div>
        <p>{report.report.patternSummary}</p>
        <p>{report.report.indicatorSummary}</p>
        <p>{report.report.analogSummary}</p>
        <p>{report.report.forecastSummary}</p>
        <p className="text-[11px] text-slate-400 pt-1 border-t border-white/6">
          {report.report.riskNote}
        </p>
      </div>
    </section>
  );
}
