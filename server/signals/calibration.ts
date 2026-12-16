import { intervalMs } from "../market/time.ts";

export interface CalibrationSignalSample {
  id: string;
  symbol: string;
  market: string;
  setup: string | null;
  timeframe: string;
  direction: string;
  grade: string | null;
  status: string; // "win" | "loss" | "expired" | "open"
  regime?: string | null;
  volatilityCategory?: string | null;
  session?: string | null;
  entryQuality?: string | null;
  rawScore?: number | null; // 0..100 or 0..1
  rawProb?: number | null; // 0..1
  rMultiple?: number | null;
  netR?: number | null;
  costR?: number | null;
  createdAt: number;
  signalTs?: number | null;
  exitTs?: number | null;
}

export interface WilsonInterval {
  lower: number;
  upper: number;
  level: number;
}

export interface SegmentMetrics {
  resolvedTrades: number;
  wins: number;
  losses: number;
  expired: number;
  winRate: number | null; // 0..100
  wilsonInterval: WilsonInterval | null; // 0..100 bounds
  avgWinR: number | null;
  avgLossR: number | null;
  grossExpectancyR: number | null;
  netExpectancyR: number | null;
  totalNetR: number | null;
  profitFactor: number | null;
  maxDrawdownR: number;
  maxConsecutiveLosses: number;
  sampleSizeAdequate: boolean;
  minimumSampleRequired: number;
  oosMetrics: {
    resolvedTrades: number;
    wins: number;
    losses: number;
    winRate: number | null;
    netExpectancyR: number | null;
    profitFactor: number | null;
    maxDrawdownR: number;
  } | null;
}

export interface IsotonicBin {
  maxScore: number;
  prob: number;
  count: number;
}

export interface IsotonicCalibrator {
  method: "isotonic";
  bins: IsotonicBin[];
  sampleSize: number;
  trainedThroughTs: number | null;
}

export interface LogisticCalibrator {
  method: "logistic";
  slope: number;
  intercept: number;
  sampleSize: number;
  trainedThroughTs: number | null;
}

export interface WalkForwardFoldResult {
  fold: number;
  trainCount: number;
  testCount: number;
  trainEndTs: number;
  testEndTs: number;
  brierScore: number;
  ece: number;
  oosWinRate: number | null;
  oosNetExpectancyR: number | null;
  oosMaxDrawdownR: number;
}

export interface CalibrationReport {
  minimumSampleSize: number;
  totalInputRows: number;
  unresolvedExcluded: number;
  duplicatesRemoved: number;
  overlappingRemoved: number;
  resolvedEvaluated: number;
  overall: SegmentMetrics;
  segments: {
    byMarket: Record<string, SegmentMetrics>;
    bySymbol: Record<string, SegmentMetrics>;
    bySetup: Record<string, SegmentMetrics>;
    byTimeframe: Record<string, SegmentMetrics>;
    byDirection: Record<string, SegmentMetrics>;
    byRegime: Record<string, SegmentMetrics>;
    byGrade: Record<string, SegmentMetrics>;
    byVolatility: Record<string, SegmentMetrics>;
    bySession: Record<string, SegmentMetrics>;
    byEntryQuality: Record<string, SegmentMetrics>;
  };
  calibration: {
    status: "calibrated" | "insufficient_evidence";
    method: "isotonic" | "logistic" | "none";
    trainCount: number;
    testCount: number;
    oosBrierScore: number | null;
    oosRawBrierScore: number | null;
    oosEce: number | null;
    isotonicModel: IsotonicCalibrator | null;
    logisticModel: LogisticCalibrator | null;
    walkForwardFolds: WalkForwardFoldResult[];
    disclaimer: string;
  };
}

export interface CalibratedProbabilityOutput {
  calibrated: boolean;
  status: "calibrated" | "insufficient_evidence" | "uncalibrated";
  calibratedProb: number | null; // 0..1 or null when suppressed
  rawScoreProb: number | null; // 0..1 reference only
  wilsonLower: number | null;
  wilsonUpper: number | null;
  sampleSize: number;
  minimumSampleRequired: number;
  method: "isotonic" | "logistic" | "none";
  note: string;
}

export const DEFAULT_MIN_CALIBRATION_SAMPLE = 25;

function round(v: number, digits = 4): number {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
}

export function wilsonConfidenceInterval(
  wins: number,
  n: number,
  z = 1.96,
): WilsonInterval | null {
  if (!n || n <= 0) return null;
  const p = Math.max(0, Math.min(1, wins / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return {
    lower: round(Math.max(0, (center - margin) / denom), 4),
    upper: round(Math.min(1, (center + margin) / denom), 4),
    level: 0.95,
  };
}

function normalizeScore(row: CalibrationSignalSample): number {
  if (row.rawProb != null && Number.isFinite(row.rawProb)) {
    return Math.max(0.01, Math.min(0.99, row.rawProb));
  }
  if (row.rawScore != null && Number.isFinite(row.rawScore)) {
    const s = row.rawScore > 1 ? row.rawScore / 100 : row.rawScore;
    return Math.max(0.01, Math.min(0.99, s));
  }
  // Fallback deterministic score derived strictly from grade when rawScore wasn't logged
  if (row.grade === "A") return 0.65;
  if (row.grade === "B") return 0.55;
  if (row.grade === "C") return 0.45;
  if (row.grade === "D") return 0.35;
  return 0.5;
}

function netROf(row: CalibrationSignalSample): number {
  if (row.netR != null && Number.isFinite(row.netR)) return row.netR;
  const gross = row.rMultiple ?? 0;
  const cost = row.costR ?? 0;
  return gross - cost;
}

function grossROf(row: CalibrationSignalSample): number {
  return row.rMultiple ?? row.netR ?? 0;
}

/**
 * Deduplicates by ID and removes overlapping duplicate signals on the same
 * symbol + direction + timeframe whose entry timestamp falls before the prior
 * signal's exit (or within 1 bar if exitTs is missing). Strictly chronological.
 */
export function prepareCalibrationDataset(rows: CalibrationSignalSample[]): {
  clean: CalibrationSignalSample[];
  unresolvedExcluded: number;
  duplicatesRemoved: number;
  overlappingRemoved: number;
} {
  const byId = new Map<string, CalibrationSignalSample>();
  let duplicatesRemoved = 0;
  let unresolvedExcluded = 0;

  for (const r of rows) {
    if (r.status === "open" || !["win", "loss", "expired"].includes(r.status)) {
      unresolvedExcluded++;
      continue;
    }
    if (byId.has(r.id)) {
      duplicatesRemoved++;
      continue;
    }
    byId.set(r.id, r);
  }

  const ordered = [...byId.values()].sort(
    (a, b) => (a.signalTs ?? a.createdAt) - (b.signalTs ?? b.createdAt),
  );

  const lastActiveUntil = new Map<string, number>();
  const clean: CalibrationSignalSample[] = [];
  let overlappingRemoved = 0;

  for (const r of ordered) {
    const key = `${r.symbol.toUpperCase()}|${r.direction}|${r.timeframe}`;
    const entryTs = r.signalTs ?? r.createdAt;
    const prevUntil = lastActiveUntil.get(key) ?? -Infinity;
    if (entryTs < prevUntil) {
      overlappingRemoved++;
      continue;
    }
    const barMs = intervalMs(r.timeframe);
    const exitTs = r.exitTs != null && r.exitTs > entryTs ? r.exitTs : entryTs + barMs;
    lastActiveUntil.set(key, exitTs);
    clean.push(r);
  }

  return { clean, unresolvedExcluded, duplicatesRemoved, overlappingRemoved };
}

export function computeSegmentMetrics(
  rows: CalibrationSignalSample[],
  minSample = DEFAULT_MIN_CALIBRATION_SAMPLE,
  includeOos = true,
): SegmentMetrics {
  const ordered = [...rows].sort(
    (a, b) => (a.exitTs ?? a.signalTs ?? a.createdAt) - (b.exitTs ?? b.signalTs ?? b.createdAt),
  );
  const decided = ordered.filter((r) => r.status === "win" || r.status === "loss");
  const wins = decided.filter((r) => r.status === "win");
  const losses = decided.filter((r) => r.status === "loss");
  const expired = ordered.length - decided.length;

  const netRs = ordered.map(netROf);
  const grossRs = ordered.map(grossROf);
  const avg = (xs: number[]) =>
    xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 4) : null;

  let equity = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  let consecutiveLosses = 0;
  let maxConsecutiveLosses = 0;

  for (const r of ordered) {
    const nr = netROf(r);
    equity += nr;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdownR) maxDrawdownR = dd;

    if (r.status === "loss" || (r.status === "expired" && nr < 0)) {
      consecutiveLosses++;
      if (consecutiveLosses > maxConsecutiveLosses) maxConsecutiveLosses = consecutiveLosses;
    } else if (r.status === "win" || nr > 0) {
      consecutiveLosses = 0;
    }
  }

  const grossWin = netRs.reduce((a, x) => a + Math.max(0, x), 0);
  const grossLoss = netRs.reduce((a, x) => a + Math.max(0, -x), 0);
  const wilson = wilsonConfidenceInterval(wins.length, decided.length);

  let oosMetrics: SegmentMetrics["oosMetrics"] = null;
  if (includeOos && ordered.length >= 10) {
    const split = Math.floor(ordered.length * 0.7);
    const oosSlice = ordered.slice(split);
    const oosSub = computeSegmentMetrics(oosSlice, minSample, false);
    oosMetrics = {
      resolvedTrades: oosSub.resolvedTrades,
      wins: oosSub.wins,
      losses: oosSub.losses,
      winRate: oosSub.winRate,
      netExpectancyR: oosSub.netExpectancyR,
      profitFactor: oosSub.profitFactor,
      maxDrawdownR: oosSub.maxDrawdownR,
    };
  }

  return {
    resolvedTrades: ordered.length,
    wins: wins.length,
    losses: losses.length,
    expired,
    winRate: decided.length ? round((wins.length / decided.length) * 100, 2) : null,
    wilsonInterval: wilson
      ? {
          lower: round(wilson.lower * 100, 2),
          upper: round(wilson.upper * 100, 2),
          level: wilson.level,
        }
      : null,
    avgWinR: avg(wins.map(netROf)),
    avgLossR: avg(losses.map(netROf)),
    grossExpectancyR: avg(grossRs),
    netExpectancyR: avg(netRs),
    totalNetR: ordered.length ? round(netRs.reduce((a, b) => a + b, 0), 3) : null,
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 3) : grossWin > 0 ? 20 : null,
    maxDrawdownR: round(maxDrawdownR, 3),
    maxConsecutiveLosses,
    sampleSizeAdequate: decided.length >= minSample,
    minimumSampleRequired: minSample,
    oosMetrics,
  };
}

/**
 * Pool-Adjacent-Violators Algorithm (PAVA) for monotone non-decreasing isotonic regression.
 * Strictly maps raw score in [0, 1] -> empirical calibrated probability in [0.02, 0.98].
 */
export function fitIsotonicCalibrator(
  pairs: Array<{ score: number; label: 0 | 1; ts?: number }>,
): IsotonicCalibrator {
  const sorted = [...pairs].sort((a, b) => a.score - b.score);
  const blocks: Array<{ sumY: number; count: number; maxScore: number }> = [];

  for (const p of sorted) {
    blocks.push({ sumY: p.label, count: 1, maxScore: p.score });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (prev.sumY / prev.count > last.sumY / last.count) {
        prev.sumY += last.sumY;
        prev.count += last.count;
        prev.maxScore = last.maxScore;
        blocks.pop();
      } else {
        break;
      }
    }
  }

  const maxTs = pairs.reduce<number | null>(
    (acc, p) => (p.ts != null && (acc == null || p.ts > acc) ? p.ts : acc),
    null,
  );

  return {
    method: "isotonic",
    bins: blocks.map((b) => ({
      maxScore: round(b.maxScore, 5),
      prob: round(Math.max(0.02, Math.min(0.98, b.sumY / b.count)), 4),
      count: b.count,
    })),
    sampleSize: pairs.length,
    trainedThroughTs: maxTs,
  };
}

export function predictIsotonic(model: IsotonicCalibrator, rawScore: number): number {
  if (!model.bins.length) return 0.5;
  const s = Math.max(0, Math.min(1, rawScore));
  for (let i = 0; i < model.bins.length; i++) {
    if (s <= model.bins[i].maxScore) return model.bins[i].prob;
  }
  return model.bins[model.bins.length - 1].prob;
}

/**
 * Platt / Logistic calibration via regularized gradient descent on log-loss.
 */
export function fitLogisticCalibrator(
  pairs: Array<{ score: number; label: 0 | 1; ts?: number }>,
): LogisticCalibrator {
  let w = 1.0;
  let b = 0.0;
  const lr = 0.2;
  const reg = 0.01;
  const n = Math.max(1, pairs.length);

  for (let iter = 0; iter < 300; iter++) {
    let gw = 0;
    let gb = 0;
    for (const p of pairs) {
      const z = Math.max(-20, Math.min(20, w * p.score + b));
      const pred = 1 / (1 + Math.exp(-z));
      const err = pred - p.label;
      gw += err * p.score;
      gb += err;
    }
    w -= lr * (gw / n + reg * w);
    b -= lr * (gb / n);
  }

  const maxTs = pairs.reduce<number | null>(
    (acc, p) => (p.ts != null && (acc == null || p.ts > acc) ? p.ts : acc),
    null,
  );

  return {
    method: "logistic",
    slope: round(w, 5),
    intercept: round(b, 5),
    sampleSize: pairs.length,
    trainedThroughTs: maxTs,
  };
}

export function predictLogistic(model: LogisticCalibrator, rawScore: number): number {
  const s = Math.max(0, Math.min(1, rawScore));
  const z = Math.max(-20, Math.min(20, model.slope * s + model.intercept));
  return round(Math.max(0.02, Math.min(0.98, 1 / (1 + Math.exp(-z)))), 4);
}

export function computeBrierScore(
  preds: Array<{ prob: number; label: 0 | 1 }>,
): number {
  if (!preds.length) return 0;
  const sum = preds.reduce((acc, p) => acc + (p.prob - p.label) ** 2, 0);
  return round(sum / preds.length, 5);
}

export function computeEce(
  preds: Array<{ prob: number; label: 0 | 1 }>,
  numBins = 5,
): number {
  if (!preds.length) return 0;
  const bins: Array<{ sumP: number; sumY: number; count: number }> = Array.from(
    { length: numBins },
    () => ({ sumP: 0, sumY: 0, count: 0 }),
  );
  for (const p of preds) {
    const idx = Math.min(numBins - 1, Math.max(0, Math.floor(p.prob * numBins)));
    bins[idx].sumP += p.prob;
    bins[idx].sumY += p.label;
    bins[idx].count += 1;
  }
  let ece = 0;
  for (const b of bins) {
    if (!b.count) continue;
    ece += (b.count / preds.length) * Math.abs(b.sumP / b.count - b.sumY / b.count);
  }
  return round(ece, 5);
}

/**
 * Strictly chronological rolling walk-forward evaluation across expanding training windows.
 */
export function evaluateWalkForwardCalibration(
  cleanRows: CalibrationSignalSample[],
  folds = 3,
  minTrain = 15,
): WalkForwardFoldResult[] {
  const decided = cleanRows
    .filter((r) => r.status === "win" || r.status === "loss")
    .sort((a, b) => (a.signalTs ?? a.createdAt) - (b.signalTs ?? b.createdAt));

  if (decided.length < minTrain + folds * 4) return [];

  const results: WalkForwardFoldResult[] = [];
  const step = Math.floor((decided.length - minTrain) / folds);
  if (step < 4) return [];

  for (let f = 0; f < folds; f++) {
    const trainEnd = minTrain + f * step;
    const testEnd = f === folds - 1 ? decided.length : trainEnd + step;
    const trainSlice = decided.slice(0, trainEnd);
    const testSlice = decided.slice(trainEnd, testEnd);
    if (!testSlice.length) continue;

    const trainPairs = trainSlice.map((r) => ({
      score: normalizeScore(r),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
      ts: r.signalTs ?? r.createdAt,
    }));
    const model = fitIsotonicCalibrator(trainPairs);
    const testPreds = testSlice.map((r) => ({
      prob: predictIsotonic(model, normalizeScore(r)),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));
    const oosSub = computeSegmentMetrics(testSlice, 1, false);

    results.push({
      fold: f + 1,
      trainCount: trainSlice.length,
      testCount: testSlice.length,
      trainEndTs: trainSlice[trainSlice.length - 1].signalTs ?? trainSlice[trainSlice.length - 1].createdAt,
      testEndTs: testSlice[testSlice.length - 1].signalTs ?? testSlice[testSlice.length - 1].createdAt,
      brierScore: computeBrierScore(testPreds),
      ece: computeEce(testPreds),
      oosWinRate: oosSub.winRate,
      oosNetExpectancyR: oosSub.netExpectancyR,
      oosMaxDrawdownR: oosSub.maxDrawdownR,
    });
  }

  return results;
}

function groupMetrics(
  rows: CalibrationSignalSample[],
  keyFn: (r: CalibrationSignalSample) => string,
  minSample: number,
): Record<string, SegmentMetrics> {
  const buckets = new Map<string, CalibrationSignalSample[]>();
  for (const r of rows) {
    const k = keyFn(r) || "unknown";
    const arr = buckets.get(k) ?? [];
    arr.push(r);
    buckets.set(k, arr);
  }
  const out: Record<string, SegmentMetrics> = {};
  for (const [k, list] of buckets) {
    out[k] = computeSegmentMetrics(list, minSample, true);
  }
  return out;
}

export function buildCalibrationReport(
  rows: CalibrationSignalSample[],
  options?: { minSample?: number },
): CalibrationReport {
  const minSample = options?.minSample ?? DEFAULT_MIN_CALIBRATION_SAMPLE;
  const { clean, unresolvedExcluded, duplicatesRemoved, overlappingRemoved } =
    prepareCalibrationDataset(rows);

  const overall = computeSegmentMetrics(clean, minSample, true);

  const segments = {
    byMarket: groupMetrics(clean, (r) => r.market, minSample),
    bySymbol: groupMetrics(clean, (r) => r.symbol, minSample),
    bySetup: groupMetrics(clean, (r) => r.setup ?? "unclassified", minSample),
    byTimeframe: groupMetrics(clean, (r) => r.timeframe, minSample),
    byDirection: groupMetrics(clean, (r) => r.direction, minSample),
    byRegime: groupMetrics(clean, (r) => r.regime ?? "unknown", minSample),
    byGrade: groupMetrics(clean, (r) => r.grade ?? "-", minSample),
    byVolatility: groupMetrics(clean, (r) => r.volatilityCategory ?? "normal", minSample),
    bySession: groupMetrics(clean, (r) => r.session ?? "unknown", minSample),
    byEntryQuality: groupMetrics(clean, (r) => r.entryQuality ?? "standard", minSample),
  };

  const decided = clean.filter((r) => r.status === "win" || r.status === "loss");
  const splitIdx = Math.floor(decided.length * 0.7);
  const trainSlice = decided.slice(0, splitIdx);
  const testSlice = decided.slice(splitIdx);

  let isotonicModel: IsotonicCalibrator | null = null;
  let logisticModel: LogisticCalibrator | null = null;
  let oosBrierScore: number | null = null;
  let oosRawBrierScore: number | null = null;
  let oosEce: number | null = null;
  let chosenMethod: "isotonic" | "logistic" | "none" = "none";
  let status: "calibrated" | "insufficient_evidence" = "insufficient_evidence";

  if (decided.length >= minSample && trainSlice.length >= 15 && testSlice.length >= 6) {
    const trainPairs = trainSlice.map((r) => ({
      score: normalizeScore(r),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
      ts: r.signalTs ?? r.createdAt,
    }));
    isotonicModel = fitIsotonicCalibrator(trainPairs);
    logisticModel = fitLogisticCalibrator(trainPairs);

    const rawPreds = testSlice.map((r) => ({
      prob: normalizeScore(r),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));
    const isoPreds = testSlice.map((r) => ({
      prob: predictIsotonic(isotonicModel as IsotonicCalibrator, normalizeScore(r)),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));
    const logPreds = testSlice.map((r) => ({
      prob: predictLogistic(logisticModel as LogisticCalibrator, normalizeScore(r)),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));

    const isoBrier = computeBrierScore(isoPreds);
    const logBrier = computeBrierScore(logPreds);
    oosRawBrierScore = computeBrierScore(rawPreds);

    if (isoBrier <= logBrier) {
      chosenMethod = "isotonic";
      oosBrierScore = isoBrier;
      oosEce = computeEce(isoPreds);
    } else {
      chosenMethod = "logistic";
      oosBrierScore = logBrier;
      oosEce = computeEce(logPreds);
    }
    status = "calibrated";
  }

  const walkForwardFolds = evaluateWalkForwardCalibration(clean);

  return {
    minimumSampleSize: minSample,
    totalInputRows: rows.length,
    unresolvedExcluded,
    duplicatesRemoved,
    overlappingRemoved,
    resolvedEvaluated: clean.length,
    overall,
    segments,
    calibration: {
      status,
      method: chosenMethod,
      trainCount: trainSlice.length,
      testCount: testSlice.length,
      oosBrierScore,
      oosRawBrierScore,
      oosEce,
      isotonicModel,
      logisticModel,
      walkForwardFolds,
      disclaimer:
        status === "calibrated"
          ? `Calibrated via ${chosenMethod} regression on ${trainSlice.length} chronological training trades and verified on ${testSlice.length} held-out OOS trades (OOS Brier ${oosBrierScore?.toFixed(4)}, ECE ${oosEce?.toFixed(4)}).`
          : `Insufficient resolved evidence (${decided.length}/${minSample} decided trades). Calibrated probability estimates are suppressed until sample size threshold is met.`,
    },
  };
}

/**
 * Produces a calibrated probability estimate when sufficient chronological OOS
 * evidence exists; otherwise explicitly suppresses the calibrated probability and
 * marks it insufficient_evidence/uncalibrated.
 */
export function calibrateProbability(input: {
  rawScore: number; // 0..100 or 0..1
  report: CalibrationReport;
  segmentWins?: number;
  segmentDecided?: number;
}): CalibratedProbabilityOutput {
  const rawProb = input.rawScore > 1 ? input.rawScore / 100 : input.rawScore;
  const clampedRaw = round(Math.max(0.01, Math.min(0.99, rawProb)), 4);
  const { calibration, minimumSampleSize, overall } = input.report;
  const sampleSize = input.segmentDecided ?? overall.wins + overall.losses;
  const wins = input.segmentWins ?? overall.wins;
  const wilson = wilsonConfidenceInterval(wins, sampleSize);

  if (
    calibration.status !== "calibrated" ||
    sampleSize < minimumSampleSize ||
    calibration.method === "none"
  ) {
    return {
      calibrated: false,
      status: "insufficient_evidence",
      calibratedProb: null,
      rawScoreProb: clampedRaw,
      wilsonLower: wilson?.lower ?? null,
      wilsonUpper: wilson?.upper ?? null,
      sampleSize,
      minimumSampleRequired: minimumSampleSize,
      method: "none",
      note: `Uncalibrated — only ${sampleSize} resolved trades (requires >= ${minimumSampleSize} chronological outcomes). Do not treat raw score as calibrated probability.`,
    };
  }

  const calProb =
    calibration.method === "isotonic" && calibration.isotonicModel
      ? predictIsotonic(calibration.isotonicModel, clampedRaw)
      : calibration.logisticModel
        ? predictLogistic(calibration.logisticModel, clampedRaw)
        : null;

  if (calProb == null) {
    return {
      calibrated: false,
      status: "uncalibrated",
      calibratedProb: null,
      rawScoreProb: clampedRaw,
      wilsonLower: wilson?.lower ?? null,
      wilsonUpper: wilson?.upper ?? null,
      sampleSize,
      minimumSampleRequired: minimumSampleSize,
      method: "none",
      note: "No fitted calibration model available.",
    };
  }

  return {
    calibrated: true,
    status: "calibrated",
    calibratedProb: round(calProb, 4),
    rawScoreProb: clampedRaw,
    wilsonLower: wilson?.lower ?? null,
    wilsonUpper: wilson?.upper ?? null,
    sampleSize,
    minimumSampleRequired: minimumSampleSize,
    method: calibration.method,
    note: `Empirically calibrated (${calibration.method}, n=${sampleSize}, OOS ECE=${calibration.oosEce?.toFixed(3) ?? "n/a"}).`,
  };
}
