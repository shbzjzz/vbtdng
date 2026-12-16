import type { CalibrationReport, CalibrationSignalSample } from "./calibration.ts";
import {
  buildCalibrationReport,
  computeSegmentMetrics,
  prepareCalibrationDataset,
  resolvedTimestampOf,
} from "./calibration.ts";

export type MonitoringWarningSeverity = "info" | "warning" | "critical";

export interface ResearchMonitoringWarning {
  code:
    | "setup_deterioration"
    | "negative_oos_expectancy"
    | "drawdown_exceeded"
    | "calibration_drift"
    | "data_quality_degradation"
    | "cost_drift"
    | "regime_shift"
    | "low_sample_size";
  severity: MonitoringWarningSeverity;
  scope: string;
  message: string;
  observed: number | null;
  threshold: number | null;
}

export interface ShadowThresholdProposal {
  id: string;
  mode: "shadow";
  appliedToProduction: false;
  target: string;
  currentValue: string;
  proposedValue: string;
  rationale: string;
  requiredSampleBeforePromotion: number;
}

export interface ResearchMonitoringReport {
  evaluatedAt: string;
  status: "healthy" | "degraded" | "warning";
  resolvedSampleSize: number;
  rollingSampleSize: number;
  baselineSampleSize: number;
  rollingExpectancyR: number | null;
  baselineExpectancyR: number | null;
  oosExpectancyR: number | null;
  maxDrawdownR: number;
  calibrationEce: number | null;
  calibrationBrier: number | null;
  calibrationDegradedVsRaw: boolean;
  dataQualityScorePct: number | null;
  warnings: ResearchMonitoringWarning[];
  shadowProposals: ShadowThresholdProposal[];
  note: string;
}

export interface EvaluateResearchHealthInput {
  resolvedSignals: CalibrationSignalSample[];
  calibrationReport?: CalibrationReport;
  historicalMaxDrawdownRangeR?: number;
  marketDataQuality?: {
    totalChecks: number;
    staleOrFailedChecks: number;
  };
  costTelemetry?: {
    baselineCostR: number;
    recentCostR: number;
    sampleSize?: number;
  };
  now?: Date;
}

export const MIN_MONITOR_DATA_QUALITY_CHECKS = 5;
export const MIN_MONITOR_DRAWDOWN_SAMPLE = 5;
export const MIN_MONITOR_COST_DRIFT_SAMPLE = 8;
export const MIN_MONITOR_PRIOR_BASELINE_SAMPLE = 10;

/**
 * Periodically evaluates live/paper signal performance, rolling expectancy against
 * a strictly non-overlapping prior baseline, OOS decay, drawdown limits, calibration
 * error (ECE / Brier / degradation vs raw baseline), market-data reliability, and cost drift.
 *
 * IMPORTANT: Never auto-mutates production trading thresholds — any suggested
 * adjustments are emitted strictly in `mode: "shadow"` (`appliedToProduction: false`)
 * for human review & forward validation.
 */
export function evaluateResearchHealth(
  input: EvaluateResearchHealthInput,
): ResearchMonitoringReport {
  const now = input.now ?? new Date();
  const report =
    input.calibrationReport ?? buildCalibrationReport(input.resolvedSignals);
  const warnings: ResearchMonitoringWarning[] = [];
  const shadowProposals: ShadowThresholdProposal[] = [];

  // Deduplicate and strip overlapping/unresolved signals using the exact same cleaner as calibration
  const { clean } = prepareCalibrationDataset(input.resolvedSignals);
  const resolved = [...clean].sort(
    (a, b) => resolvedTimestampOf(a) - resolvedTimestampOf(b),
  );

  const n = report.overall.resolvedTrades;
  const oosExp = report.overall.oosMetrics?.netExpectancyR ?? null;
  const maxDdR = report.overall.maxDrawdownR;
  const historicalDdLimit = input.historicalMaxDrawdownRangeR ?? 6.0;

  // Rolling recent window (last 20 cleaned resolved trades) compared against
  // the strictly preceding non-overlapping baseline window (never overlapping itself).
  const recentWindow = resolved.slice(-20);
  const priorBaselineWindow = resolved.slice(0, Math.max(0, resolved.length - recentWindow.length));
  const recentMetrics = recentWindow.length ? computeSegmentMetrics(recentWindow, 10, false) : null;
  const priorMetrics =
    priorBaselineWindow.length >= MIN_MONITOR_PRIOR_BASELINE_SAMPLE
      ? computeSegmentMetrics(priorBaselineWindow, MIN_MONITOR_PRIOR_BASELINE_SAMPLE, false)
      : null;
  const rollingExp = recentMetrics?.netExpectancyR ?? null;
  const baselineExp = priorMetrics?.netExpectancyR ?? report.overall.netExpectancyR;

  // 1. Low sample disclosure
  if (n < report.minimumSampleSize) {
    warnings.push({
      code: "low_sample_size",
      severity: "info",
      scope: "overall",
      message: `Only ${n} resolved signals available (minimum ${report.minimumSampleSize} needed for statistically calibrated monitoring).`,
      observed: n,
      threshold: report.minimumSampleSize,
    });
  }

  // 2. Negative OOS expectancy warning
  if (
    report.overall.oosMetrics &&
    report.overall.oosMetrics.resolvedTrades >= 8 &&
    oosExp != null &&
    oosExp < 0
  ) {
    warnings.push({
      code: "negative_oos_expectancy",
      severity: oosExp <= -0.15 ? "critical" : "warning",
      scope: "out_of_sample",
      message: `Out-of-sample net expectancy is negative (${oosExp.toFixed(2)}R across ${report.overall.oosMetrics.resolvedTrades} trades).`,
      observed: oosExp,
      threshold: 0,
    });
    shadowProposals.push({
      id: "shadow_min_quality_raise",
      mode: "shadow",
      appliedToProduction: false,
      target: "grade_b_min_quality",
      currentValue: "60",
      proposedValue: "66 (shadow test only)",
      rationale: `OOS expectancy dropped to ${oosExp.toFixed(2)}R; test stricter quality threshold in shadow mode before changing live grading.`,
      requiredSampleBeforePromotion: 40,
    });
  }

  // 3. Setup-level deterioration check (persistently negative across adequate setup sample)
  for (const [setupName, seg] of Object.entries(report.segments.bySetup)) {
    if (seg.resolvedTrades >= 8 && seg.netExpectancyR != null && seg.netExpectancyR < -0.1) {
      warnings.push({
        code: "setup_deterioration",
        severity: seg.netExpectancyR <= -0.25 ? "critical" : "warning",
        scope: `setup:${setupName}`,
        message: `Setup "${setupName}" shows deteriorating net expectancy (${seg.netExpectancyR.toFixed(2)}R across ${seg.resolvedTrades} trades).`,
        observed: seg.netExpectancyR,
        threshold: -0.1,
      });
      shadowProposals.push({
        id: `shadow_penalize_${setupName}`,
        mode: "shadow",
        appliedToProduction: false,
        target: `setup_weight:${setupName}`,
        currentValue: "1.0x",
        proposedValue: "0.75x (shadow test only)",
        rationale: `Observed ${seg.netExpectancyR.toFixed(2)}R net expectancy on ${seg.resolvedTrades} resolved trades.`,
        requiredSampleBeforePromotion: 30,
      });
    }
  }

  // 4. Rolling expectancy drop vs strictly prior non-overlapping baseline
  if (
    recentWindow.length >= 12 &&
    priorMetrics != null &&
    rollingExp != null &&
    priorMetrics.netExpectancyR != null &&
    rollingExp < priorMetrics.netExpectancyR - 0.25 &&
    rollingExp < 0
  ) {
    warnings.push({
      code: "regime_shift",
      severity: "warning",
      scope: "rolling_20",
      message: `Recent ${recentWindow.length}-trade rolling expectancy (${rollingExp.toFixed(2)}R) fell sharply below strictly prior ${priorBaselineWindow.length}-trade baseline (${priorMetrics.netExpectancyR.toFixed(2)}R) — possible regime shift.`,
      observed: rollingExp,
      threshold: priorMetrics.netExpectancyR - 0.25,
    });
  }

  // 5. Drawdown exceeding historical tested range (requires minimum sample size)
  if (n >= MIN_MONITOR_DRAWDOWN_SAMPLE && maxDdR > historicalDdLimit) {
    warnings.push({
      code: "drawdown_exceeded",
      severity: "critical",
      scope: "overall",
      message: `Observed cumulative drawdown (${maxDdR.toFixed(2)}R across ${n} trades) exceeds historical tested range (${historicalDdLimit.toFixed(2)}R).`,
      observed: maxDdR,
      threshold: historicalDdLimit,
    });
  }

  // 6. Calibration degradation (degraded vs raw baseline, ECE > 0.12, or Brier > 0.26)
  const ece = report.calibration.oosEce;
  const brier = report.calibration.oosBrierScore;
  const rawBrier = report.calibration.oosRawBrierScore;
  const degradedVsRaw = Boolean(report.calibration.degradedVsRaw);
  if (degradedVsRaw) {
    warnings.push({
      code: "calibration_drift",
      severity: "critical",
      scope: "calibration",
      message: `Calibrated OOS Brier (${brier?.toFixed(4) ?? "n/a"}) is worse than raw score baseline (${rawBrier?.toFixed(4) ?? "n/a"}) — calibrated probability output is suppressed.`,
      observed: brier,
      threshold: rawBrier,
    });
  } else if (ece != null && ece > 0.12) {
    warnings.push({
      code: "calibration_drift",
      severity: ece > 0.18 ? "critical" : "warning",
      scope: "calibration",
      message: `Out-of-sample Expected Calibration Error (ECE=${ece.toFixed(3)}) exceeds 0.12 — probability calibration has drifted.`,
      observed: ece,
      threshold: 0.12,
    });
  } else if (brier != null && brier > 0.26) {
    warnings.push({
      code: "calibration_drift",
      severity: brier > 0.30 ? "critical" : "warning",
      scope: "calibration",
      message: `Out-of-sample Brier score (${brier.toFixed(3)}) exceeds 0.26 (worse than uninformative 0.25 baseline).`,
      observed: brier,
      threshold: 0.26,
    });
  }

  // 7. Market-data quality degradation (requires minimum check sample size to prevent 1-check false alarms)
  let dataQualityScorePct: number | null = null;
  if (input.marketDataQuality && input.marketDataQuality.totalChecks > 0) {
    const staleRate =
      input.marketDataQuality.staleOrFailedChecks / input.marketDataQuality.totalChecks;
    dataQualityScorePct = Math.round((1 - staleRate) * 1000) / 10;
    if (
      input.marketDataQuality.totalChecks >= MIN_MONITOR_DATA_QUALITY_CHECKS &&
      staleRate >= 0.2
    ) {
      warnings.push({
        code: "data_quality_degradation",
        severity: staleRate >= 0.4 ? "critical" : "warning",
        scope: "market_data",
        message: `Market-data freshness degraded: ${(staleRate * 100).toFixed(1)}% of ${input.marketDataQuality.totalChecks} checks were stale or failed.`,
        observed: Math.round(staleRate * 1000) / 10,
        threshold: 20,
      });
    }
  }

  // 8. Cost drift (requires minimum sample size)
  const costSampleSize = input.costTelemetry?.sampleSize ?? n;
  if (
    input.costTelemetry &&
    costSampleSize >= MIN_MONITOR_COST_DRIFT_SAMPLE &&
    input.costTelemetry.baselineCostR > 0 &&
    input.costTelemetry.recentCostR > input.costTelemetry.baselineCostR * 1.4
  ) {
    warnings.push({
      code: "cost_drift",
      severity: "warning",
      scope: "execution_costs",
      message: `Realized cost drag (${input.costTelemetry.recentCostR.toFixed(3)}R across ${costSampleSize} trades) rose >40% above baseline (${input.costTelemetry.baselineCostR.toFixed(3)}R).`,
      observed: input.costTelemetry.recentCostR,
      threshold: input.costTelemetry.baselineCostR * 1.4,
    });
  }

  const hasCritical = warnings.some((w) => w.severity === "critical");
  const hasWarning = warnings.some((w) => w.severity === "warning");
  const status: ResearchMonitoringReport["status"] = hasCritical
    ? "degraded"
    : hasWarning
      ? "warning"
      : "healthy";

  return {
    evaluatedAt: now.toISOString(),
    status,
    resolvedSampleSize: n,
    rollingSampleSize: recentWindow.length,
    baselineSampleSize: priorBaselineWindow.length,
    rollingExpectancyR: rollingExp,
    baselineExpectancyR: baselineExp,
    oosExpectancyR: oosExp,
    maxDrawdownR: maxDdR,
    calibrationEce: ece,
    calibrationBrier: brier,
    calibrationDegradedVsRaw: degradedVsRaw,
    dataQualityScorePct,
    warnings,
    shadowProposals,
    note: "Automated monitoring emits warnings and shadow-only threshold proposals. Production grading and risk thresholds are never auto-mutated.",
  };
}
