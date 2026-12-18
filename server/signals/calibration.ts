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
  purgedCount: number;
  testCount: number;
  trainEndTs: number;
  testStartTs: number;
  testEndTs: number;
  embargoMs: number;
  brierScore: number;
  rawBrierScore: number;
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
    status: "calibrated" | "degraded" | "insufficient_evidence";
    method: "isotonic" | "logistic" | "none";
    selectionMethodSource: "validation_slice" | "none";
    trainCount: number;
    purgedTrainCount: number;
    valCount: number;
    purgedBeforeTestCount: number;
    testCount: number;
    embargoMs: number;
    valIsoBrier: number | null;
    valLogBrier: number | null;
    oosBrierScore: number | null;
    oosRawBrierScore: number | null;
    brierDeltaVsRaw: number | null;
    degradedVsRaw: boolean;
    oosEce: number | null;
    oosConfidenceInterval: WilsonInterval | null;
    isotonicModel: IsotonicCalibrator | null;
    logisticModel: LogisticCalibrator | null;
    walkForwardFolds: WalkForwardFoldResult[];
    adequateSegments: {
      bySetup: string[];
      byRegime: string[];
      bySymbol: string[];
      byTimeframe: string[];
    };
    disclaimer: string;
  };
}

export interface CalibratedProbabilityOutput {
  calibrated: boolean;
  status: "calibrated" | "degraded" | "insufficient_evidence" | "uncalibrated";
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

export function signalTimestampOf(row: CalibrationSignalSample): number {
  return row.signalTs != null && Number.isFinite(row.signalTs)
    ? row.signalTs
    : row.createdAt;
}

export function resolvedTimestampOf(row: CalibrationSignalSample): number {
  const entryTs = signalTimestampOf(row);
  if (row.exitTs != null && Number.isFinite(row.exitTs) && row.exitTs >= entryTs) {
    return row.exitTs;
  }
  return entryTs + intervalMs(row.timeframe);
}

function defaultEmbargoMs(rows: CalibrationSignalSample[]): number {
  if (!rows.length) return 3_600_000;
  const barDurations = rows
    .map((r) => intervalMs(r.timeframe))
    .filter((ms) => Number.isFinite(ms) && ms > 0)
    .sort((a, b) => a - b);
  if (!barDurations.length) return 3_600_000;
  const median = barDurations[Math.floor(barDurations.length / 2)];
  // Default 1-bar embargo (capped at 4h so daily/weekly bars do not over-purge 1h multi-market blends)
  return Math.min(4 * 3_600_000, median);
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
 * signal's exit (or within 1 bar if exitTs is missing). Strictly chronological
 * by actual signal timestamp, breaking ties by outcome resolution timestamp.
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

  const ordered = [...byId.values()].sort((a, b) => {
    const dt = signalTimestampOf(a) - signalTimestampOf(b);
    if (dt !== 0) return dt;
    return resolvedTimestampOf(a) - resolvedTimestampOf(b);
  });

  const lastActiveUntil = new Map<string, number>();
  const clean: CalibrationSignalSample[] = [];
  let overlappingRemoved = 0;

  for (const r of ordered) {
    const key = `${r.symbol.toUpperCase()}|${r.direction}|${r.timeframe}`;
    const entryTs = signalTimestampOf(r);
    const prevUntil = lastActiveUntil.get(key) ?? -Infinity;
    if (entryTs < prevUntil) {
      overlappingRemoved++;
      continue;
    }
    const exitTs = resolvedTimestampOf(r);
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
  const ordered = [...rows].sort((a, b) => {
    const dt = resolvedTimestampOf(a) - resolvedTimestampOf(b);
    if (dt !== 0) return dt;
    return signalTimestampOf(a) - signalTimestampOf(b);
  });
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
    const byEntry = [...rows].sort((a, b) => signalTimestampOf(a) - signalTimestampOf(b));
    const split = Math.floor(byEntry.length * 0.7);
    const oosSlice = byEntry.slice(split);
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
 * Purges any training observation whose resolution timestamp (`exitTs`) overlaps
 * or extends past `decisionCutoffTs - embargoMs`, preventing future outcome leakage.
 */
export function purgeOverlappingTrainingRows(
  trainCandidates: CalibrationSignalSample[],
  decisionCutoffTs: number,
  embargoMs: number,
): { kept: CalibrationSignalSample[]; purgedCount: number } {
  const safeCutoff = decisionCutoffTs - Math.max(0, embargoMs);
  const kept: CalibrationSignalSample[] = [];
  let purgedCount = 0;
  for (const r of trainCandidates) {
    if (resolvedTimestampOf(r) <= safeCutoff) {
      kept.push(r);
    } else {
      purgedCount++;
    }
  }
  return { kept, purgedCount };
}

/**
 * Strictly chronological rolling walk-forward evaluation across expanding training windows,
 * purging any training trade whose resolution overlaps the fold's test decision timestamp + embargo.
 */
export function evaluateWalkForwardCalibration(
  cleanRows: CalibrationSignalSample[],
  folds = 3,
  minTrain = 15,
  embargoMsOverride?: number,
): WalkForwardFoldResult[] {
  const decided = cleanRows
    .filter((r) => r.status === "win" || r.status === "loss")
    .sort((a, b) => {
      const dt = signalTimestampOf(a) - signalTimestampOf(b);
      if (dt !== 0) return dt;
      return resolvedTimestampOf(a) - resolvedTimestampOf(b);
    });

  if (decided.length < minTrain + folds * 4) return [];

  const embargoMs = embargoMsOverride ?? defaultEmbargoMs(decided);
  const results: WalkForwardFoldResult[] = [];
  const step = Math.floor((decided.length - minTrain) / folds);
  if (step < 4) return [];

  for (let f = 0; f < folds; f++) {
    const trainEnd = minTrain + f * step;
    const testEnd = f === folds - 1 ? decided.length : trainEnd + step;
    const rawTrainSlice = decided.slice(0, trainEnd);
    const testSlice = decided.slice(trainEnd, testEnd);
    if (!testSlice.length) continue;

    const testStartTs = Math.min(...testSlice.map(signalTimestampOf));
    const { kept: purgedTrain, purgedCount } = purgeOverlappingTrainingRows(
      rawTrainSlice,
      testStartTs,
      embargoMs,
    );
    if (purgedTrain.length < Math.max(8, Math.floor(minTrain * 0.6))) continue;

    const trainPairs = purgedTrain.map((r) => ({
      score: normalizeScore(r),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
      ts: resolvedTimestampOf(r),
    }));
    const model = fitIsotonicCalibrator(trainPairs);
    const testPreds = testSlice.map((r) => ({
      prob: predictIsotonic(model, normalizeScore(r)),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));
    const rawPreds = testSlice.map((r) => ({
      prob: normalizeScore(r),
      label: (r.status === "win" ? 1 : 0) as 0 | 1,
    }));
    const oosSub = computeSegmentMetrics(testSlice, 1, false);

    results.push({
      fold: f + 1,
      trainCount: purgedTrain.length,
      purgedCount,
      testCount: testSlice.length,
      trainEndTs: Math.max(...purgedTrain.map(resolvedTimestampOf)),
      testStartTs,
      testEndTs: Math.max(...testSlice.map(signalTimestampOf)),
      embargoMs,
      brierScore: computeBrierScore(testPreds),
      rawBrierScore: computeBrierScore(rawPreds),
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

function adequateKeys(map: Record<string, SegmentMetrics>): string[] {
  return Object.entries(map)
    .filter(([, m]) => m.sampleSizeAdequate)
    .map(([k]) => k);
}

export interface BuildCalibrationOptions {
  minSample?: number;
  embargoMs?: number;
  minTrainSamples?: number;
  minValSamples?: number;
  minTestSamples?: number;
}

export function buildCalibrationReport(
  rows: CalibrationSignalSample[],
  options?: BuildCalibrationOptions,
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

  // Strictly chronological ordering by signal decision timestamp (ties broken by exitTs)
  const decided = clean
    .filter((r) => r.status === "win" || r.status === "loss")
    .sort((a, b) => {
      const dt = signalTimestampOf(a) - signalTimestampOf(b);
      if (dt !== 0) return dt;
      return resolvedTimestampOf(a) - resolvedTimestampOf(b);
    });

  const embargoMs = options?.embargoMs ?? defaultEmbargoMs(decided);
  const minTrainSamples = options?.minTrainSamples ?? Math.max(12, Math.floor(minSample * 0.5));
  const minValSamples = options?.minValSamples ?? Math.max(5, Math.floor(minSample * 0.2));
  const minTestSamples = options?.minTestSamples ?? Math.max(6, Math.floor(minSample * 0.24));

  // Nested 3-way chronological split:
  //   50% train  -> fit candidate calibrators (isotonic & logistic) strictly on purged rows
  //   20% val    -> select calibration method strictly here (NEVER touches final test!)
  //   30% test   -> independent final evaluation using ONLY the method selected on val
  const trainEndIdx = Math.floor(decided.length * 0.5);
  const valEndIdx = Math.floor(decided.length * 0.7);
  const rawTrainSlice = decided.slice(0, trainEndIdx);
  const valSlice = decided.slice(trainEndIdx, valEndIdx);
  const testSlice = decided.slice(valEndIdx);

  let isotonicModel: IsotonicCalibrator | null = null;
  let logisticModel: LogisticCalibrator | null = null;
  let valIsoBrier: number | null = null;
  let valLogBrier: number | null = null;
  let oosBrierScore: number | null = null;
  let oosRawBrierScore: number | null = null;
  let brierDeltaVsRaw: number | null = null;
  let degradedVsRaw = false;
  let oosEce: number | null = null;
  let oosConfidenceInterval: WilsonInterval | null = null;
  let chosenMethod: "isotonic" | "logistic" | "none" = "none";
  let selectionMethodSource: "validation_slice" | "none" = "none";
  let status: "calibrated" | "degraded" | "insufficient_evidence" = "insufficient_evidence";

  let purgedTrainCount = 0;
  let purgedBeforeTestCount = 0;
  let effectiveTrainCount = 0;

  if (
    decided.length >= minSample &&
    valSlice.length >= minValSamples &&
    testSlice.length >= minTestSamples
  ) {
    // Stage 1: Purge training trades whose exitTs extends into validation window + embargo
    const valDecisionTs = Math.min(...valSlice.map(signalTimestampOf));
    const stage1Purge = purgeOverlappingTrainingRows(rawTrainSlice, valDecisionTs, embargoMs);
    purgedTrainCount = stage1Purge.purgedCount;

    // Stage 2: Purge train+val trades whose exitTs extends into final test window + embargo
    const testDecisionTs = Math.min(...testSlice.map(signalTimestampOf));
    const stage2Purge = purgeOverlappingTrainingRows(
      [...rawTrainSlice, ...valSlice],
      testDecisionTs,
      embargoMs,
    );
    purgedBeforeTestCount = stage2Purge.purgedCount;

    if (
      stage1Purge.kept.length >= minTrainSamples &&
      stage2Purge.kept.length >= minTrainSamples
    ) {
      // Fit BOTH candidate methods strictly on purged Stage-1 training observations
      const stage1Pairs = stage1Purge.kept.map((r) => ({
        score: normalizeScore(r),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
        ts: resolvedTimestampOf(r),
      }));
      const valIsoModel = fitIsotonicCalibrator(stage1Pairs);
      const valLogModel = fitLogisticCalibrator(stage1Pairs);

      // Select winning method strictly on validation slice (NEVER inspects final testSlice!)
      const valIsoPreds = valSlice.map((r) => ({
        prob: predictIsotonic(valIsoModel, normalizeScore(r)),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
      }));
      const valLogPreds = valSlice.map((r) => ({
        prob: predictLogistic(valLogModel, normalizeScore(r)),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
      }));
      valIsoBrier = computeBrierScore(valIsoPreds);
      valLogBrier = computeBrierScore(valLogPreds);
      chosenMethod = valIsoBrier <= valLogBrier ? "isotonic" : "logistic";
      selectionMethodSource = "validation_slice";

      // Refit strictly on purged (train + val) rows resolved BEFORE testDecisionTs - embargoMs.
      // Model choice (`chosenMethod`) is ALREADY frozen from validation_slice; zero test outcomes are used.
      const stage2Pairs = stage2Purge.kept.map((r) => ({
        score: normalizeScore(r),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
        ts: resolvedTimestampOf(r),
      }));
      effectiveTrainCount = stage2Purge.kept.length;
      isotonicModel = fitIsotonicCalibrator(stage2Pairs);
      logisticModel = fitLogisticCalibrator(stage2Pairs);

      // Independent final test evaluation (single pass)
      const rawTestPreds = testSlice.map((r) => ({
        prob: normalizeScore(r),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
      }));
      const chosenTestPreds = testSlice.map((r) => ({
        prob:
          chosenMethod === "isotonic"
            ? predictIsotonic(isotonicModel as IsotonicCalibrator, normalizeScore(r))
            : predictLogistic(logisticModel as LogisticCalibrator, normalizeScore(r)),
        label: (r.status === "win" ? 1 : 0) as 0 | 1,
      }));

      oosRawBrierScore = computeBrierScore(rawTestPreds);
      oosBrierScore = computeBrierScore(chosenTestPreds);
      brierDeltaVsRaw = round(oosBrierScore - oosRawBrierScore, 5);
      degradedVsRaw = oosBrierScore > oosRawBrierScore + 1e-6;
      oosEce = computeEce(chosenTestPreds);
      const testWins = testSlice.filter((r) => r.status === "win").length;
      oosConfidenceInterval = wilsonConfidenceInterval(testWins, testSlice.length);

      status = degradedVsRaw ? "degraded" : "calibrated";
    }
  }

  const walkForwardFolds = evaluateWalkForwardCalibration(clean, 3, 15, embargoMs);
  const adequateSegments = {
    bySetup: adequateKeys(segments.bySetup),
    byRegime: adequateKeys(segments.byRegime),
    bySymbol: adequateKeys(segments.bySymbol),
    byTimeframe: adequateKeys(segments.byTimeframe),
  };

  let disclaimer: string;
  if (status === "calibrated") {
    disclaimer =
      `Calibrated via ${chosenMethod} (selected on ${valSlice.length} decided W/L validation trades; ` +
      `trained on ${effectiveTrainCount} purged prior decided trades, ${purgedTrainCount + purgedBeforeTestCount} overlapping exits purged with ${Math.round(embargoMs / 60_000)}m embargo) ` +
      `and verified on ${testSlice.length} independent OOS decided W/L trades (excl. expired; OOS Brier ${oosBrierScore?.toFixed(4)} vs raw ${oosRawBrierScore?.toFixed(4)}, ECE ${oosEce?.toFixed(4)}).`;
  } else if (status === "degraded") {
    disclaimer =
      `Calibration degraded vs raw baseline on independent OOS decided W/L test set (${testSlice.length} decided trades, excl. expired): ` +
      `${chosenMethod} Brier ${oosBrierScore?.toFixed(4)} > raw Brier ${oosRawBrierScore?.toFixed(4)} (+${brierDeltaVsRaw?.toFixed(4)}). ` +
      `Calibrated probability output is suppressed until OOS calibration beats raw baseline.`;
  } else {
    disclaimer =
      `Insufficient leakage-free resolved evidence (${decided.length}/${minSample} decided trades; ` +
      `purged train/val/test minimums: ${minTrainSamples}/${minValSamples}/${minTestSamples}; ` +
      `${purgedTrainCount} train rows purged for exit-date overlap). Calibrated probability estimates are suppressed.`;
  }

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
      selectionMethodSource,
      trainCount: effectiveTrainCount || rawTrainSlice.length - purgedTrainCount,
      purgedTrainCount,
      valCount: valSlice.length,
      purgedBeforeTestCount,
      testCount: testSlice.length,
      embargoMs,
      valIsoBrier,
      valLogBrier,
      oosBrierScore,
      oosRawBrierScore,
      brierDeltaVsRaw,
      degradedVsRaw,
      oosEce,
      oosConfidenceInterval,
      isotonicModel,
      logisticModel,
      walkForwardFolds,
      adequateSegments,
      disclaimer,
    },
  };
}

/**
 * Produces a calibrated probability estimate when sufficient purged chronological OOS
 * evidence exists AND calibrated Brier beats (or matches) the raw baseline; otherwise
 * explicitly suppresses the calibrated probability.
 */
export function calibrateProbability(input: {
  rawScore: number; // 0..100 or 0..1
  report: CalibrationReport;
  segmentWins?: number;
  segmentDecided?: number;
  segmentLabel?: string;
}): CalibratedProbabilityOutput {
  const rawProb = input.rawScore > 1 ? input.rawScore / 100 : input.rawScore;
  const clampedRaw = round(Math.max(0.01, Math.min(0.99, rawProb)), 4);
  const { calibration, minimumSampleSize, overall } = input.report;
  const sampleSize = input.segmentDecided ?? overall.wins + overall.losses;
  const wins = input.segmentWins ?? overall.wins;
  const wilson = wilsonConfidenceInterval(wins, sampleSize);

  if (calibration.status === "degraded" || calibration.degradedVsRaw) {
    return {
      calibrated: false,
      status: "degraded",
      calibratedProb: null,
      rawScoreProb: clampedRaw,
      wilsonLower: wilson?.lower ?? null,
      wilsonUpper: wilson?.upper ?? null,
      sampleSize,
      minimumSampleRequired: minimumSampleSize,
      method: "none",
      note:
        `Calibration suppressed — OOS calibrated Brier (${calibration.oosBrierScore?.toFixed(4) ?? "n/a"}) ` +
        `underperformed raw baseline (${calibration.oosRawBrierScore?.toFixed(4) ?? "n/a"}).`,
    };
  }

  if (
    calibration.status !== "calibrated" ||
    sampleSize < minimumSampleSize ||
    calibration.method === "none"
  ) {
    const scope = input.segmentLabel ? `segment "${input.segmentLabel}" has` : "only";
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
      note: `Uncalibrated — ${scope} ${sampleSize} resolved trades (requires >= ${minimumSampleSize} leakage-free chronological outcomes). Do not treat raw score as calibrated probability.`,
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
    note:
      `Empirically calibrated (${calibration.method}, n=${sampleSize}, ` +
      `OOS Brier=${calibration.oosBrierScore?.toFixed(4) ?? "n/a"} vs raw ${calibration.oosRawBrierScore?.toFixed(4) ?? "n/a"}, ` +
      `OOS ECE=${calibration.oosEce?.toFixed(3) ?? "n/a"}).`,
  };
}

export const GRADE_PROOF_SAMPLE_MIN = 100;

export interface GradeCalibrationPolicy {
  monitorStatus: "healthy" | "warning" | "degraded";
  calibrationDegraded: boolean;
  maxAllowedGrade: "A" | "B";
  monotonicVerified: boolean;
  gradeOrderingInverted: boolean;
  label: string;
  resolvedByGrade: Record<"A" | "B" | "C" | "D", number>;
  expectancyByGrade: Record<"A" | "B" | "C" | "D", number | null>;
  rollingThresholds: {
    source: "ledger_calibrated" | "default_unproven";
    minQualityA: number;
    minQualityB: number;
    minNetEdgeA: number;
    minNetEdgeB: number;
  };
}

/**
 * Builds the live grade-calibration policy from resolved ledger signals and the
 * research monitoring status:
 * - If monitor status is DEGRADED or calibration is degraded vs raw baseline:
 *   caps ALL grades at B and labels every card "uncalibrated — calibration degraded".
 * - Requires A expectancy > B expectancy > C expectancy on n >= 100 resolved signals
 *   before grades are considered calibrated/proven; otherwise labels "uncalibrated"
 *   (and caps at B if inverted on n >= 30).
 * - Recalculates rolling quality/edge thresholds from resolved ledger expectancy once
 *   n >= 100 resolved signals exist.
 */
export function buildGradeCalibrationPolicy(input: {
  resolvedSignals: CalibrationSignalSample[];
  calibrationReport?: CalibrationReport;
  monitorStatus?: "healthy" | "warning" | "degraded";
}): GradeCalibrationPolicy {
  const report = input.calibrationReport ?? buildCalibrationReport(input.resolvedSignals);
  const byGrade = report.segments.byGrade;

  const resolvedByGrade: Record<"A" | "B" | "C" | "D", number> = {
    A: byGrade.A?.resolvedTrades ?? 0,
    B: byGrade.B?.resolvedTrades ?? 0,
    C: byGrade.C?.resolvedTrades ?? 0,
    D: byGrade.D?.resolvedTrades ?? 0,
  };
  const expectancyByGrade: Record<"A" | "B" | "C" | "D", number | null> = {
    A: byGrade.A?.netExpectancyR ?? null,
    B: byGrade.B?.netExpectancyR ?? null,
    C: byGrade.C?.netExpectancyR ?? null,
    D: byGrade.D?.netExpectancyR ?? null,
  };

  const calibrationDegraded =
    input.monitorStatus === "degraded" ||
    report.calibration.status === "degraded" ||
    Boolean(report.calibration.degradedVsRaw);

  const hasMinForOrdering =
    resolvedByGrade.A >= GRADE_PROOF_SAMPLE_MIN &&
    resolvedByGrade.B >= GRADE_PROOF_SAMPLE_MIN &&
    resolvedByGrade.C >= GRADE_PROOF_SAMPLE_MIN;

  const monotonicAB =
    expectancyByGrade.A != null &&
    expectancyByGrade.B != null &&
    expectancyByGrade.A > expectancyByGrade.B;
  const monotonicBC =
    expectancyByGrade.B != null &&
    expectancyByGrade.C != null &&
    expectancyByGrade.B > expectancyByGrade.C;

  const monotonicVerified = hasMinForOrdering && monotonicAB && monotonicBC && !calibrationDegraded;

  const gradeOrderingInverted = Boolean(
    (resolvedByGrade.A >= 30 &&
      resolvedByGrade.D >= 30 &&
      expectancyByGrade.D != null &&
      expectancyByGrade.A != null &&
      expectancyByGrade.D > expectancyByGrade.A) ||
      (resolvedByGrade.A >= 30 &&
        resolvedByGrade.C >= 30 &&
        expectancyByGrade.C != null &&
        expectancyByGrade.A != null &&
        expectancyByGrade.C > expectancyByGrade.A) ||
      (resolvedByGrade.A >= GRADE_PROOF_SAMPLE_MIN &&
        resolvedByGrade.B >= GRADE_PROOF_SAMPLE_MIN &&
        !monotonicAB),
  );

  // Recalculate rolling thresholds when n >= 100 resolved signals have raw scores
  let minQualityA = 75;
  let minQualityB = 60;
  let minNetEdgeA = 0.45;
  let minNetEdgeB = 0.4;
  let thresholdSource: "ledger_calibrated" | "default_unproven" = "default_unproven";

  const scoredResolved = input.resolvedSignals
    .filter((r) => (r.status === "win" || r.status === "loss" || r.status === "expired") && r.rawScore != null)
    .slice(-300);

  if (scoredResolved.length >= GRADE_PROOF_SAMPLE_MIN && !calibrationDegraded) {
    // Find lowest quality score cutoffs (between 60..88) whose resolved bucket has strictly positive net expectancy
    const expAbove = (cut: number) => {
      const sub = scoredResolved.filter((r) => (r.rawScore ?? 0) >= cut);
      if (sub.length < 20) return null;
      const avg = sub.reduce((a, r) => a + (r.netR ?? r.rMultiple ?? 0), 0) / sub.length;
      return avg;
    };
    let bestACut = 75;
    let bestAExp = -Infinity;
    for (let cut = 70; cut <= 88; cut += 2) {
      const e = expAbove(cut);
      if (e != null && e > bestAExp) {
        bestAExp = e;
        bestACut = cut;
      }
    }
    let bestBCut = 60;
    let bestBExp = -Infinity;
    for (let cut = 56; cut <= Math.max(58, bestACut - 6); cut += 2) {
      const e = expAbove(cut);
      if (e != null && e > bestBExp) {
        bestBExp = e;
        bestBCut = cut;
      }
    }
    if (bestAExp > 0 && bestAExp > bestBExp) {
      minQualityA = bestACut;
      minQualityB = bestBCut;
      minNetEdgeA = Math.max(0.4, round(bestAExp, 2));
      minNetEdgeB = Math.max(0.4, round(Math.max(0.4, bestBExp), 2));
      thresholdSource = "ledger_calibrated";
    }
  }

  const maxAllowedGrade: "A" | "B" =
    calibrationDegraded || gradeOrderingInverted ? "B" : "A";

  const label = calibrationDegraded
    ? "uncalibrated — calibration degraded"
    : gradeOrderingInverted
      ? "uncalibrated — grade ordering inverted"
      : monotonicVerified
        ? "calibrated (ledger-verified A > B > C)"
        : "uncalibrated";

  return {
    monitorStatus: calibrationDegraded ? "degraded" : (input.monitorStatus ?? "warning"),
    calibrationDegraded,
    maxAllowedGrade,
    monotonicVerified,
    gradeOrderingInverted,
    label,
    resolvedByGrade,
    expectancyByGrade,
    rollingThresholds: {
      source: thresholdSource,
      minQualityA,
      minQualityB,
      minNetEdgeA,
      minNetEdgeB,
    },
  };
}

