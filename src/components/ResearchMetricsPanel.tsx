import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ShieldCheck, TrendingDown } from 'lucide-react';
import type {
  CalibrationReportSummary,
  ResearchMonitoringSummary,
  SegmentResearchMetrics,
} from '../lib/types';

interface ResearchMetricsPanelProps {
  report?: CalibrationReportSummary | null;
  monitoring?: ResearchMonitoringSummary | null;
}

type BreakdownTab = 'setup' | 'regime' | 'symbol';

function fmtSignedR(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`;
}

export function ResearchMetricsPanel({ report, monitoring }: ResearchMetricsPanelProps) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<BreakdownTab>('setup');

  if (!report) return null;

  const overall = report.overall;
  const cal = report.calibration;
  const wilson = overall.wilsonInterval;
  const oos = overall.oosMetrics;

  const activeSegments: Record<string, SegmentResearchMetrics> =
    tab === 'setup'
      ? report.segments.bySetup
      : tab === 'regime'
        ? report.segments.byRegime
        : report.segments.bySymbol;

  const segmentEntries = Object.entries(activeSegments)
    .sort((a, b) => b[1].resolvedTrades - a[1].resolvedTrades)
    .slice(0, 12);

  const monitorBadge =
    monitoring?.status === 'degraded'
      ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
      : monitoring?.status === 'warning'
        ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
        : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';

  return (
    <section className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.02] cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
          <span className="text-xs font-semibold text-slate-100">
            Quantitative Signal Research &amp; Calibration Metrics
          </span>
          <span
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
              cal.status === 'calibrated'
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : cal.status === 'degraded'
                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                  : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
            }`}
          >
            {cal.status === 'calibrated'
              ? `Calibrated (${cal.method})`
              : cal.status === 'degraded'
                ? 'Calibration Degraded (Suppressed)'
                : 'Uncalibrated (Low Sample)'}
          </span>
        </div>
        {monitoring && (
          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${monitorBadge}`}>
            Monitor: {monitoring.status.toUpperCase()}
          </span>
        )}
      </button>

      {open && (
        <div className="px-4 pb-4 pt-2 border-t border-white/[0.06] space-y-3">
          {/* Core Statistical KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
              <div className="text-[10px] text-slate-500">Win Rate (95% Wilson CI)</div>
              <div className="font-mono-num text-sm font-semibold text-slate-100">
                {overall.winRate != null ? `${overall.winRate.toFixed(1)}%` : '—'}
              </div>
              <div className="font-mono-num text-[10px] text-slate-400">
                {wilson
                  ? `[${wilson.lower.toFixed(1)}% – ${wilson.upper.toFixed(1)}%]`
                  : `n=${overall.resolvedTrades}`}
              </div>
            </div>

            <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
              <div className="text-[10px] text-slate-500">Avg Win / Avg Loss</div>
              <div className="font-mono-num text-sm font-semibold text-slate-100">
                <span className="text-emerald-400">{fmtSignedR(overall.avgWinR)}</span>
                <span className="text-slate-500"> / </span>
                <span className="text-rose-400">{fmtSignedR(overall.avgLossR)}</span>
              </div>
              <div className="font-mono-num text-[10px] text-slate-400">
                Net Exp: {fmtSignedR(overall.netExpectancyR)}
              </div>
            </div>

            <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
              <div className="text-[10px] text-slate-500">Max Drawdown / Streak</div>
              <div className="font-mono-num text-sm font-semibold text-rose-300">
                -{overall.maxDrawdownR.toFixed(2)}R
              </div>
              <div className="font-mono-num text-[10px] text-slate-400">
                Max consec. losses: {overall.maxConsecutiveLosses}
              </div>
            </div>

            <div className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2">
              <div className="text-[10px] text-slate-500">Out-of-Sample (30% Split)</div>
              <div
                className={`font-mono-num text-sm font-semibold ${
                  oos?.netExpectancyR == null
                    ? 'text-slate-300'
                    : oos.netExpectancyR > 0
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                }`}
              >
                {oos ? fmtSignedR(oos.netExpectancyR) : '—'}
              </div>
              <div className="font-mono-num text-[10px] text-slate-400">
                {oos
                  ? `n=${oos.resolvedTrades} · WR ${oos.winRate != null ? `${oos.winRate.toFixed(1)}%` : '—'}`
                  : 'Needs ≥10 resolved'}
              </div>
            </div>
          </div>

          {/* Honest Calibration Status Disclaimer */}
          <div className="rounded-lg bg-[#0A0D12] border border-white/8 px-3 py-2 text-[11px] text-slate-300 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
              <span>
                {cal.disclaimer}
                {report.overlappingRemoved > 0 || report.duplicatesRemoved > 0
                  ? ` (${report.duplicatesRemoved} duplicate + ${report.overlappingRemoved} overlapping signals filtered; ${report.unresolvedExcluded} open excluded).`
                  : ''}
              </span>
            </div>
            {cal.oosBrierScore != null && cal.oosEce != null && (
              <span className="font-mono-num text-[10px] text-slate-400 shrink-0">
                Brier {cal.oosBrierScore.toFixed(4)} · ECE {cal.oosEce.toFixed(4)}
              </span>
            )}
          </div>

          {/* Monitoring Warnings & Shadow-Only Proposals */}
          {monitoring && monitoring.warnings.length > 0 && (
            <div className="space-y-1.5">
              {monitoring.warnings.slice(0, 4).map((w, idx) => (
                <div
                  key={`${w.code}-${idx}`}
                  className={`rounded-lg px-3 py-2 text-[11px] flex items-start gap-2 border ${
                    w.severity === 'critical'
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                      : w.severity === 'warning'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                        : 'bg-white/[0.03] border-white/8 text-slate-300'
                  }`}
                >
                  {w.severity === 'critical' ? (
                    <TrendingDown className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-400" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                  )}
                  <span>{w.message}</span>
                </div>
              ))}
              {monitoring.shadowProposals.length > 0 && (
                <div className="rounded-lg bg-sky-500/8 border border-sky-500/25 px-3 py-2 text-[11px] text-sky-200 space-y-1">
                  <div className="font-semibold text-sky-300">
                    Shadow-Mode Research Proposals (Not Auto-Applied to Production)
                  </div>
                  {monitoring.shadowProposals.slice(0, 3).map((p) => (
                    <div key={p.id} className="text-slate-300">
                      • <span className="font-mono-num text-sky-200">{p.target}</span>:{' '}
                      {p.currentValue} → {p.proposedValue} ({p.rationale})
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Segmented Performance Table */}
          {segmentEntries.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-400">
                  Segmented Performance Breakdown
                </span>
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0A0D12] border border-white/8 text-[11px]">
                  {(['setup', 'regime', 'symbol'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setTab(k)}
                      className={`px-2 py-0.5 rounded font-medium capitalize cursor-pointer ${
                        tab === k
                          ? 'bg-[#171E27] text-emerald-400'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      By {k}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-slate-400">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium capitalize">{tab}</th>
                      <th className="py-1.5 px-2 font-medium text-right">n</th>
                      <th className="py-1.5 px-2 font-medium text-right">Win Rate</th>
                      <th className="py-1.5 px-2 font-medium text-right">Wilson 95%</th>
                      <th className="py-1.5 px-2 font-medium text-right">Net Exp</th>
                      <th className="py-1.5 px-2 font-medium text-right">PF</th>
                      <th className="py-1.5 pl-2 font-medium text-right">Max DD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6 font-mono-num">
                    {segmentEntries.map(([name, seg]) => (
                      <tr key={name}>
                        <td className="py-1.5 pr-3 font-sans text-slate-200 whitespace-nowrap">
                          {name.replace(/_/g, ' ')}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-300">
                          {seg.resolvedTrades}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-200">
                          {seg.winRate != null ? `${seg.winRate.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-400 whitespace-nowrap">
                          {seg.wilsonInterval
                            ? `${seg.wilsonInterval.lower.toFixed(0)}–${seg.wilsonInterval.upper.toFixed(0)}%`
                            : '—'}
                        </td>
                        <td
                          className={`py-1.5 px-2 text-right ${
                            seg.netExpectancyR == null
                              ? 'text-slate-400'
                              : seg.netExpectancyR > 0
                                ? 'text-emerald-400'
                                : seg.netExpectancyR < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-300'
                          }`}
                        >
                          {fmtSignedR(seg.netExpectancyR)}
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-200">
                          {seg.profitFactor != null ? seg.profitFactor.toFixed(2) : '—'}
                        </td>
                        <td className="py-1.5 pl-2 text-right text-rose-300">
                          -{seg.maxDrawdownR.toFixed(2)}R
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
