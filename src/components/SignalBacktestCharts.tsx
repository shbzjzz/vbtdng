import type {
  EquityPoint,
  MonthlyReturnPoint,
  RDistributionBin,
  SubgroupMetricRow,
} from '../../shared/backtest-types';

function fmtUsdShort(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function EquityCurveChart({
  points,
  initialBalance,
}: {
  points: EquityPoint[];
  initialBalance: number;
}) {
  if (points.length < 2) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500">
        Not enough equity points to plot curve (0 closed trades).
      </div>
    );
  }

  const w = 640;
  const h = 190;
  const padL = 54;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const vals = points.map((p) => p.equity);
  const minV = Math.min(initialBalance, ...vals);
  const maxV = Math.max(initialBalance, ...vals);
  const span = Math.max(1e-6, maxV - minV);
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const toX = (i: number) => padL + (i / (points.length - 1)) * plotW;
  const toY = (v: number) => padT + (1 - (v - minV) / span) * plotH;

  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.equity).toFixed(1)}`)
    .join(' ');
  const area = `${path} L${toX(points.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL},${(padT + plotH).toFixed(1)} Z`;
  const lastEquity = points[points.length - 1].equity;
  const isUp = lastEquity >= initialBalance;
  const strokeColor = isUp ? '#22C55E' : '#EF4444';
  const baseY = toY(initialBalance);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 select-none">
      <defs>
        <linearGradient id="sr-eq-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {[0, 0.5, 1].map((t) => {
        const y = padT + t * plotH;
        const val = maxV - t * span;
        return (
          <g key={t}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="rgba(255,255,255,0.06)" />
            <text
              x={padL - 6}
              y={y + 3}
              textAnchor="end"
              className="fill-slate-500 text-[9px] font-mono-num"
            >
              {fmtUsdShort(val)}
            </text>
          </g>
        );
      })}
      <line
        x1={padL}
        y1={baseY}
        x2={w - padR}
        y2={baseY}
        stroke="rgba(148,163,184,0.35)"
        strokeDasharray="3 3"
      />
      <path d={area} fill="url(#sr-eq-grad)" />
      <path d={path} fill="none" stroke={strokeColor} strokeWidth="2" strokeLinejoin="round" />
      <text x={padL} y={h - 6} className="fill-slate-500 text-[9px] font-mono-num">
        {points[0].date.slice(0, 10)}
      </text>
      <text
        x={w - padR}
        y={h - 6}
        textAnchor="end"
        className="fill-slate-500 text-[9px] font-mono-num"
      >
        {points[points.length - 1].date.slice(0, 10)}
      </text>
    </svg>
  );
}

export function DrawdownCurveChart({ points }: { points: EquityPoint[] }) {
  if (points.length < 2) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500">
        No drawdown series available yet.
      </div>
    );
  }

  const w = 640;
  const h = 190;
  const padL = 46;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const maxDd = Math.max(1, ...points.map((p) => p.drawdownPct));
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const toX = (i: number) => padL + (i / (points.length - 1)) * plotW;
  const toY = (dd: number) => padT + (dd / maxDd) * plotH;

  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.drawdownPct).toFixed(1)}`)
    .join(' ');
  const area = `${path} L${toX(points.length - 1).toFixed(1)},${padT} L${padL},${padT} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 select-none">
      {[0, 0.5, 1].map((t) => {
        const y = padT + t * plotH;
        const val = t * maxDd;
        return (
          <g key={t}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="rgba(255,255,255,0.06)" />
            <text
              x={padL - 6}
              y={y + 3}
              textAnchor="end"
              className="fill-slate-500 text-[9px] font-mono-num"
            >
              -{val.toFixed(1)}%
            </text>
          </g>
        );
      })}
      <path d={area} fill="rgba(239,68,68,0.16)" />
      <path d={path} fill="none" stroke="#EF4444" strokeWidth="1.8" strokeLinejoin="round" />
      <text x={padL} y={h - 6} className="fill-slate-500 text-[9px] font-mono-num">
        {points[0].date.slice(0, 10)}
      </text>
      <text
        x={w - padR}
        y={h - 6}
        textAnchor="end"
        className="fill-slate-500 text-[9px] font-mono-num"
      >
        {points[points.length - 1].date.slice(0, 10)}
      </text>
    </svg>
  );
}

export function MonthlyReturnsChart({ data }: { data: MonthlyReturnPoint[] }) {
  if (data.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500">
        No monthly return observations in this run.
      </div>
    );
  }

  const w = 640;
  const h = 190;
  const padL = 44;
  const padR = 12;
  const padT = 16;
  const padB = 34;
  const maxAbs = Math.max(1, ...data.map((d) => Math.abs(d.returnPct)));
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const midY = padT + plotH / 2;
  const barW = Math.max(8, Math.min(34, plotW / Math.max(1, data.length) - 6));
  const step = plotW / Math.max(1, data.length);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 select-none">
      <line x1={padL} y1={midY} x2={w - padR} y2={midY} stroke="rgba(255,255,255,0.18)" />
      <text x={padL - 6} y={padT + 4} textAnchor="end" className="fill-slate-500 text-[9px] font-mono-num">
        +{maxAbs.toFixed(1)}%
      </text>
      <text x={padL - 6} y={midY + 3} textAnchor="end" className="fill-slate-500 text-[9px] font-mono-num">
        0%
      </text>
      <text
        x={padL - 6}
        y={padT + plotH + 3}
        textAnchor="end"
        className="fill-slate-500 text-[9px] font-mono-num"
      >
        -{maxAbs.toFixed(1)}%
      </text>
      {data.map((m, idx) => {
        const cx = padL + idx * step + step / 2;
        const barH = (Math.abs(m.returnPct) / maxAbs) * (plotH / 2 - 4);
        const y = m.returnPct >= 0 ? midY - barH : midY;
        const fill = m.returnPct >= 0 ? '#22C55E' : '#EF4444';
        return (
          <g key={m.month}>
            <rect
              x={cx - barW / 2}
              y={y}
              width={barW}
              height={Math.max(2, barH)}
              rx={2}
              fill={fill}
              opacity={0.85}
            >
              <title>{`${m.month}: ${m.returnPct >= 0 ? '+' : ''}${m.returnPct.toFixed(2)}% (${m.trades} trades)`}</title>
            </rect>
            {(data.length <= 12 || idx % Math.ceil(data.length / 8) === 0) && (
              <text
                x={cx}
                y={h - 10}
                textAnchor="middle"
                className="fill-slate-500 text-[8px] font-mono-num"
              >
                {m.month.slice(2)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function RDistributionChart({ bins }: { bins: RDistributionBin[] }) {
  const maxC = Math.max(1, ...bins.map((b) => b.count));
  const total = bins.reduce((s, b) => s + b.count, 0);
  if (total === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500">
        No R-multiple observations to plot.
      </div>
    );
  }

  return (
    <div className="h-44 flex items-end gap-2 pt-4 pb-1 px-1">
      {bins.map((b) => {
        const heightPct = (b.count / maxC) * 100;
        const isPos = b.minR >= 0;
        return (
          <div key={b.label} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
            <span className="text-[10px] font-mono-num text-slate-400">
              {b.count > 0 ? b.count : ''}
            </span>
            <div className="w-full flex items-end justify-center flex-1">
              <div
                style={{ height: `${Math.max(b.count > 0 ? 6 : 2, heightPct)}%` }}
                className={`w-full max-w-[34px] rounded-t transition-all ${
                  b.count === 0
                    ? 'bg-white/5'
                    : isPos
                      ? 'bg-emerald-500/75'
                      : 'bg-rose-500/75'
                }`}
                title={`${b.label}: ${b.count} trade(s)`}
              />
            </div>
            <span className="text-[9px] font-mono-num text-slate-500 text-center leading-tight">
              {b.label.replace(' to ', '–')}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function WinLossDistributionBar({
  wins,
  losses,
  breakeven,
  ambiguous,
}: {
  wins: number;
  losses: number;
  breakeven: number;
  ambiguous: number;
}) {
  const total = wins + losses + breakeven;
  if (total === 0) {
    return (
      <div className="py-6 text-center text-xs text-slate-500">
        No executed trades to summarize win/loss distribution.
      </div>
    );
  }
  const winPct = (wins / total) * 100;
  const bePct = (breakeven / total) * 100;
  const lossPct = (losses / total) * 100;

  return (
    <div className="space-y-3 py-2">
      <div className="h-5 w-full rounded-md overflow-hidden flex bg-white/5 border border-white/10">
        {winPct > 0 && (
          <div
            style={{ width: `${winPct}%` }}
            className="bg-emerald-500/80 h-full"
            title={`Wins: ${wins} (${winPct.toFixed(1)}%)`}
          />
        )}
        {bePct > 0 && (
          <div
            style={{ width: `${bePct}%` }}
            className="bg-slate-400/70 h-full"
            title={`Breakeven: ${breakeven} (${bePct.toFixed(1)}%)`}
          />
        )}
        {lossPct > 0 && (
          <div
            style={{ width: `${lossPct}%` }}
            className="bg-rose-500/80 h-full"
            title={`Losses: ${losses} (${lossPct.toFixed(1)}%)`}
          />
        )}
      </div>
      <div className="grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-lg bg-[#0D1117] border border-white/8 px-3 py-2">
          <div className="text-[11px] text-slate-400">Wins</div>
          <div className="font-mono-num text-sm font-semibold text-emerald-400 mt-0.5">
            {wins} <span className="text-[11px] text-slate-500">({winPct.toFixed(1)}%)</span>
          </div>
        </div>
        <div className="rounded-lg bg-[#0D1117] border border-white/8 px-3 py-2">
          <div className="text-[11px] text-slate-400">Losses</div>
          <div className="font-mono-num text-sm font-semibold text-rose-400 mt-0.5">
            {losses} <span className="text-[11px] text-slate-500">({lossPct.toFixed(1)}%)</span>
          </div>
        </div>
        <div className="rounded-lg bg-[#0D1117] border border-white/8 px-3 py-2">
          <div className="text-[11px] text-slate-400">Breakeven</div>
          <div className="font-mono-num text-sm font-semibold text-slate-200 mt-0.5">
            {breakeven} <span className="text-[11px] text-slate-500">({bePct.toFixed(1)}%)</span>
          </div>
        </div>
      </div>
      {ambiguous > 0 && (
        <div className="text-[11px] text-amber-300 font-mono-num">
          {ambiguous} trade(s) hit both SL &amp; TP inside the same bar (settled stop-first conservatively).
        </div>
      )}
    </div>
  );
}

export function SubgroupBarChart({
  rows,
  emptyLabel,
}: {
  rows: SubgroupMetricRow[];
  emptyLabel: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="py-8 text-center text-xs text-slate-500">{emptyLabel}</div>
    );
  }
  const maxAbsR = Math.max(0.5, ...rows.map((r) => Math.abs(r.expectancyR ?? 0)));

  return (
    <div className="space-y-2.5 py-1">
      {rows.map((r) => {
        const exp = r.expectancyR ?? 0;
        const barPct = Math.min(100, (Math.abs(exp) / maxAbsR) * 100);
        const pos = exp >= 0;
        return (
          <div key={r.key} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-slate-200 font-medium truncate capitalize">{r.label}</span>
                <span className="text-[10px] font-mono-num text-slate-500">n={r.trades}</span>
                {!r.sampleAdequate && (
                  <span className="text-[10px] text-amber-400">low sample</span>
                )}
              </div>
              <div className="flex items-center gap-3 font-mono-num text-[11px] shrink-0">
                <span className="text-slate-400">
                  WR {r.winRatePct != null ? `${r.winRatePct.toFixed(0)}%` : '—'}
                </span>
                <span className={pos ? 'text-emerald-400' : 'text-rose-400'}>
                  {exp >= 0 ? '+' : ''}
                  {exp.toFixed(2)}R
                </span>
                <span className={r.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {r.netPnlUsd >= 0 ? '+' : ''}${r.netPnlUsd.toFixed(0)}
                </span>
              </div>
            </div>
            <div className="h-2 w-full rounded bg-white/5 overflow-hidden">
              <div
                style={{ width: `${Math.max(4, barPct)}%` }}
                className={`h-full rounded ${pos ? 'bg-emerald-500/75' : 'bg-rose-500/75'}`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
