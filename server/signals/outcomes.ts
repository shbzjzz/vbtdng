import { dispatchNotification } from "../alerts/service.ts";
import { intervalMs } from "../market/time.ts";
import type { AppRepo } from "../repo.ts";
import { calculatePositionSize } from "../risk/manager.ts";
import { getAccountSnapshot, placePaperOrder } from "../trading/paper.ts";
import type { CandleBar, Grade } from "../types.ts";
import { buildCalibrationReport } from "./calibration.ts";
import {
  computeMeasuredSlippageProfile,
  resolveSlippageBucketForSymbol,
  roundTripCost,
  type MeasuredSlippageProfile,
} from "./costs.ts";
import { analyzeSymbol, type SignalCandidate } from "./engine.ts";
import { describeTradePlan } from "./plan.ts";
import { TF_PARAMS } from "./setups.ts";

export const EVAL_INTERVAL: Record<string, string> = {
  "1d": "4h",
  "4h": "1h",
  "1h": "15m",
  "30m": "5m",
  "15m": "5m",
  "5m": "5m",
};

const horizonMs = (timeframe: string) => (TF_PARAMS[timeframe]?.maxHold ?? 24) * intervalMs(timeframe);
const horizonBars = (evalInterval: string, timeframe: string) =>
  Math.max(1, Math.ceil(horizonMs(timeframe) / intervalMs(evalInterval)));

export type HistoryLoader = (
  symbol: string,
  o: { interval: string; bars: number },
) => Promise<{ bars: CandleBar[] }>;

export function evaluatePath(
  sig: {
    signalTs?: number | null;
    createdAt: number;
    direction: string;
    stopLoss: number;
    takeProfit: number;
    market: string;
    timeframe: string;
    spreadAtSignalPct?: number | null;
    measuredSlippageR?: number | null;
  },
  bars: CandleBar[],
  evalInterval: string,
  now = Date.now(),
  opts?: {
    measuredSlippageR?: number | null;
    measuredSlippageBps?: number | null;
  },
) {
  const start = sig.signalTs ?? sig.createdAt;
  const step = intervalMs(evalInterval);
  const isBuy = sig.direction === "buy";
  const path = bars.filter((b) => (b.ts ?? 0) >= start && (b.ts ?? 0) <= now);
  if (!path.length) return { status: "open" as const };

  const entry = path[0].open;
  const risk = isBuy ? entry - sig.stopLoss : sig.stopLoss - entry;
  const pnl = (price: number) => ((isBuy ? price - entry : entry - price) / entry) * 100;
  const rOf = (price: number) => (isBuy ? price - entry : entry - price) / risk;

  const finish = (
    status: "win" | "loss" | "expired",
    exitReason: string,
    price: number,
    b: CandleBar,
    i: number,
  ) => {
    const rMult = rOf(price);
    const spreadCostR = (roundTripCost(sig.market, sig.spreadAtSignalPct) * entry) / risk;
    // Apply measured rolling paper slippage on stop exits (and mild execution slippage on TP/timeout)
    const bpsSlipR =
      opts?.measuredSlippageBps != null && opts.measuredSlippageBps > 0 && risk > 0
        ? ((opts.measuredSlippageBps / 10_000) * entry) / risk
        : 0;
    const rawSlipR = Math.max(
      opts?.measuredSlippageR ?? sig.measuredSlippageR ?? 0,
      bpsSlipR,
    );
    const appliedSlippageR =
      exitReason === "stop_loss" || exitReason === "both_in_bar"
        ? rawSlipR
        : rawSlipR * 0.25;
    const totalCostR = spreadCostR + appliedSlippageR;
    return {
      status,
      exitReason,
      exitPrice: price,
      exitTs: (b.ts ?? start) + step,
      pnlPct: pnl(price),
      rMultiple: rMult,
      netR: Math.round((rMult - totalCostR) * 1000) / 1000,
      measuredSlippageR: Math.round(appliedSlippageR * 1000) / 1000,
      barsHeld: i + 1,
      entryPrice: entry,
    };
  };

  if (isBuy ? entry <= sig.stopLoss : entry >= sig.stopLoss) {
    return {
      status: "expired" as const,
      exitReason: "gap_beyond_stop",
      exitPrice: entry,
      exitTs: (path[0].ts ?? start) + step,
      pnlPct: 0,
      rMultiple: 0,
      netR: 0,
      barsHeld: 0,
      entryPrice: entry,
    };
  }
  if (!(risk > 0) || !(entry > 0)) return { status: "open" as const };
  if (isBuy ? entry >= sig.takeProfit : entry <= sig.takeProfit) {
    return {
      status: "expired" as const,
      exitReason: "gap_beyond_tp",
      exitPrice: entry,
      exitTs: (path[0].ts ?? start) + step,
      pnlPct: 0,
      rMultiple: 0,
      netR: 0,
      barsHeld: 0,
      entryPrice: entry,
    };
  }

  const limit = horizonBars(evalInterval, sig.timeframe);
  const horizonEnd = start + limit * step;
  for (let i = 0; i < path.length; i++) {
    const b = path[i];
    const hitTP = isBuy ? b.high >= sig.takeProfit : b.low <= sig.takeProfit;
    const hitSL = isBuy ? b.low <= sig.stopLoss : b.high >= sig.stopLoss;
    if (hitTP && hitSL) return finish("loss", "both_in_bar", sig.stopLoss, b, i);
    if (hitSL) return finish("loss", "stop_loss", sig.stopLoss, b, i);
    if (hitTP) return finish("win", "take_profit", sig.takeProfit, b, i);
    const barEnd = (b.ts ?? start) + step;
    const closed = !b.partial && barEnd <= now;
    if (closed && (barEnd >= horizonEnd || i >= limit - 1)) {
      return finish("expired", "timeout", b.close, b, i);
    }
  }
  return { status: "open" as const };
}

function excursions(
  sig: { signalTs?: number | null; createdAt: number; direction: string; stopLoss: number },
  bars: CandleBar[],
  now = Date.now(),
) {
  const start = sig.signalTs ?? sig.createdAt;
  const isBuy = sig.direction === "buy";
  const path = bars.filter((b) => (b.ts ?? 0) >= start && (b.ts ?? 0) <= now);
  if (!path.length) return null;
  const entry = path[0].open;
  const risk = isBuy ? entry - sig.stopLoss : sig.stopLoss - entry;
  let mfe = 0;
  let mae = 0;
  for (const b of path) {
    const fav = isBuy ? b.high : b.low;
    const adv = isBuy ? b.low : b.high;
    mfe = Math.max(mfe, ((isBuy ? fav - entry : entry - fav) / entry) * 100);
    mae = Math.max(mae, ((isBuy ? entry - adv : adv - entry) / entry) * 100);
  }
  const toR = (p: number) => (risk > 0 ? ((p / 100) * entry) / risk : 0);
  return { mfe, mae, mfeR: toR(mfe), maeR: toR(mae) };
}

const round2 = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

export async function evaluateOpenSignals(
  repo: AppRepo,
  history: HistoryLoader,
  options: { now?: number; maxSignals?: number; slippageProfile?: MeasuredSlippageProfile | null } = {},
) {
  const now = options.now ?? Date.now();
  const open = await repo.listOpen(options.maxSignals ?? 120);
  const result = { checked: 0, resolved: 0, wins: 0, losses: 0, expired: 0, errors: 0 };
  const groups = new Map<string, typeof open>();

  // Load rolling measured paper fill slippage so signal resolution reflects real execution cost
  const slippageSamples = options.slippageProfile
    ? []
    : await repo.listPaperSlippageRecords(300).catch(() => []);
  const slippageProfile =
    options.slippageProfile ?? computeMeasuredSlippageProfile(slippageSamples, now);

  for (const s of open) {
    const key = `${s.symbol}|${EVAL_INTERVAL[s.timeframe] ?? s.timeframe}`;
    const arr = groups.get(key) ?? [];
    arr.push(s);
    groups.set(key, arr);
  }

  for (const [key, signals] of groups) {
    const [symbol, evalInterval] = key.split("|");
    const oldest = Math.min(...signals.map((s) => s.signalTs ?? s.createdAt));
    const barsWanted = Math.min(1500, Math.ceil((now - oldest) / intervalMs(evalInterval)) + 2);
    let bars: CandleBar[];
    try {
      bars = (await history(symbol, { interval: evalInterval, bars: barsWanted })).bars;
    } catch {
      result.errors += signals.length;
      continue;
    }

    for (const s of signals) {
      result.checked++;
      const ex = excursions(s, bars, now);
      const bucket = resolveSlippageBucketForSymbol(slippageProfile, s.symbol, s.market);
      const patchBase = {
        maxFavorable: round2(ex ? ex.mfe : (s.maxFavorable ?? 0), 2),
        maxAdverse: round2(ex ? ex.mae : (s.maxAdverse ?? 0), 2),
        mfeR: round2(ex ? ex.mfeR : 0, 3),
        maeR: round2(ex ? ex.maeR : 0, 3),
        checkedAt: now,
        evalInterval,
      };
      const decision = evaluatePath(s, bars, evalInterval, now, {
        measuredSlippageR: bucket.slSampleSize > 0 ? bucket.meanR : bucket.medianR,
        measuredSlippageBps: bucket.meanBps,
      });
      if (decision.status === "open") {
        await repo.patch(s.id, { status: "open", ...patchBase });
      } else {
        await repo.patch(s.id, { ...decision, ...patchBase });
        result.resolved++;
        if (decision.status === "win") result.wins++;
        else if (decision.status === "loss") result.losses++;
        else result.expired++;
      }
    }
  }
  return result;
}

function wilsonLower2(wins: number, n: number, z = 1.96): number | null {
  if (!n) return null;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const centre = p - (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (centre - margin) / denom);
}

type ResolvedSignalRow = {
  id: string;
  symbol: string;
  market: string;
  direction: string;
  timeframe: string;
  setup: string | null;
  grade: string;
  strength: number;
  status: string;
  rMultiple: number | null;
  netR: number | null;
  pnlPct: number | null;
  exitReason: string | null;
  exitTs: number | null;
  createdAt: number;
  entry?: number;
  stopLoss?: number;
  takeProfit?: number;
  edgeR?: number | null;
  grossEdgeR?: number | null;
  measuredSlippageR?: number | null;
  spreadAtSignalPct?: number | null;
  taken?: boolean;
  regime?: string | null;
  qualityScore?: number | null;
  prob?: number | null;
  signalTs?: number | null;
  gateStates?: Record<string, boolean> | null;
  factors?: Array<{ name?: string; passed?: boolean; weight?: number }> | null;
  pattern5y?: { state?: string; timeframeEligible?: boolean; gateVersion?: string | null } | null;
};

function bucketStats(rows: ResolvedSignalRow[]) {
  const uniqueMap = new Map<string, ResolvedSignalRow>();
  for (const r of rows) {
    if (!uniqueMap.has(r.id)) uniqueMap.set(r.id, r);
  }
  const unique = [...uniqueMap.values()];
  const decided = unique.filter((r) => r.status === "win" || r.status === "loss");
  const wins = decided.filter((r) => r.status === "win");
  const losses = decided.filter((r) => r.status === "loss");
  const grossROf = (r: ResolvedSignalRow) => r.rMultiple ?? 0;
  const netROf = (r: ResolvedSignalRow) => r.netR ?? r.rMultiple ?? 0;
  const grossWin = unique.reduce((a, r) => a + Math.max(0, netROf(r)), 0);
  const grossLoss = unique.reduce((a, r) => a + Math.max(0, -netROf(r)), 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const sum = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) : null);
  const rawTotalNetR = sum(unique.map(netROf));
  const totalNetR = rawTotalNetR == null ? null : Math.round(rawTotalNetR * 1000) / 1000;
  const avgNetR =
    totalNetR != null && unique.length > 0 ? totalNetR / unique.length : null;
  return {
    n: unique.length,
    wins: wins.length,
    losses: losses.length,
    expired: unique.length - decided.length,
    winRate: decided.length ? (wins.length / decided.length) * 100 : null,
    wilsonLower: wilsonLower2(wins.length, decided.length),
    avgR: avg(unique.map(grossROf)),
    netR: avgNetR,
    totalNetR,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avgWinR: avg(wins.map(netROf)),
    avgLossR: avg(losses.map(netROf)),
  };
}

function groupBy(rows: ResolvedSignalRow[], key: (r: ResolvedSignalRow) => string) {
  const map = new Map<string, ResolvedSignalRow[]>();
  for (const r of rows) {
    const k = key(r);
    const arr = map.get(k) ?? [];
    arr.push(r);
    map.set(k, arr);
  }
  const out: Record<string, ReturnType<typeof bucketStats>> = {};
  for (const [k, rs] of map) out[k] = bucketStats(rs);
  return out;
}

export const GRADE_PROOF_MIN_N = 100;

export function computeSignalStats(
  rows: ResolvedSignalRow[],
  openCount: number,
  now = Date.now(),
  options?: {
    preFixShadowSnapshots?: number;
    postFixShadowSnapshots?: number;
    slippageProfile?: MeasuredSlippageProfile | null;
  },
) {
  const deduped = [...new Map(rows.map((r) => [r.id, r])).values()];
  const at = (r: ResolvedSignalRow) => r.exitTs ?? r.createdAt;
  const sorted = [...deduped].sort((a, b) => at(b) - at(a));
  let wins = 0;
  let losses = 0;
  for (const r of sorted) {
    if (r.status === "win" && losses === 0) wins++;
    else if (r.status === "loss" && wins === 0) losses++;
    else break;
  }
  const pick = ({
    id,
    symbol,
    direction,
    timeframe,
    setup,
    grade,
    status,
    rMultiple,
    netR,
    pnlPct,
    exitReason,
    exitTs,
    createdAt,
  }: ResolvedSignalRow) => ({
    id,
    symbol,
    direction,
    timeframe,
    setup,
    grade,
    status,
    rMultiple,
    netR,
    pnlPct,
    exitReason,
    exitTs,
    createdAt,
  });
  const stats = bucketStats(deduped);

  const agreementBucketOf = (
    r: ResolvedSignalRow,
  ): "confirmed" | "contradicts" | "neutral" | "stale" | "preFix" | "untracked" => {
    const p5 = (r as { pattern5y?: { state?: string; gateVersion?: string | null } | null }).pattern5y;
    const st = p5?.state;
    if (st === "confirmed" || st === "contradicts" || st === "neutral" || st === "stale") {
      // Exclude pre-fix rows (logged before the quote-only freshness gate fix) from post-fix evaluation!
      if (p5?.gateVersion !== "v2_quote_only") {
        return "preFix";
      }
      return st;
    }
    return "untracked";
  };

  const buildPatternBreakdown = (subset: ResolvedSignalRow[]) => ({
    confirmed: bucketStats(subset.filter((r) => agreementBucketOf(r) === "confirmed")),
    contradicts: bucketStats(subset.filter((r) => agreementBucketOf(r) === "contradicts")),
    neutral: bucketStats(subset.filter((r) => agreementBucketOf(r) === "neutral")),
    stale: bucketStats(subset.filter((r) => agreementBucketOf(r) === "stale")),
    preFixExcluded: bucketStats(subset.filter((r) => agreementBucketOf(r) === "preFix")),
    untracked: bucketStats(subset.filter((r) => agreementBucketOf(r) === "untracked")),
  });

  const allPatternBreakdown = buildPatternBreakdown(deduped);
  const abPatternBreakdown = buildPatternBreakdown(
    deduped.filter((r) => r.grade === "A" || r.grade === "B"),
  );
  const minSampleForGradeInfluence = 100;
  const confirmedResolvedCount = allPatternBreakdown.confirmed.n;
  const readyForGradeInfluence =
    confirmedResolvedCount >= minSampleForGradeInfluence &&
    (allPatternBreakdown.confirmed.netR ?? -999) > (allPatternBreakdown.neutral.netR ?? 0) &&
    (allPatternBreakdown.confirmed.netR ?? -999) > (allPatternBreakdown.contradicts.netR ?? 0);

  const excludedPreFixSignals = allPatternBreakdown.preFixExcluded.n;
  const excludedPreFixSnapshots = options?.preFixShadowSnapshots ?? 0;
  const postFixShadowSnapshots = options?.postFixShadowSnapshots ?? 0;
  const preFixExclusionNote =
    excludedPreFixSnapshots > 0 || excludedPreFixSignals > 0
      ? `${excludedPreFixSnapshots} pre-fix scan snapshot${excludedPreFixSnapshots === 1 ? "" : "s"}${
          excludedPreFixSignals > 0
            ? ` and ${excludedPreFixSignals} pre-fix resolved signal${excludedPreFixSignals === 1 ? "" : "s"}`
            : ""
        } logged under the old freshness gate are flagged as pre-fix and excluded from post-fix 5Y confirmation counts.`
      : null;

  const calibrationReport = buildCalibrationReport(
    deduped.map((r) => ({
      id: r.id,
      symbol: r.symbol,
      market: r.market,
      setup: r.setup ?? null,
      timeframe: r.timeframe,
      direction: r.direction,
      grade: r.grade ?? null,
      status: r.status,
      regime: (r as { regime?: string | null }).regime ?? null,
      rawScore: (r as { qualityScore?: number | null }).qualityScore ?? null,
      rawProb: (r as { prob?: number | null }).prob ?? null,
      rMultiple: r.rMultiple ?? null,
      netR: r.netR ?? null,
      createdAt: r.createdAt,
      signalTs: (r as { signalTs?: number | null }).signalTs ?? r.createdAt,
      exitTs: r.exitTs ?? null,
    })),
  );

  // Last-30 vs All-Time per grade & per symbol/timeframe
  const buildWindowedGroup = (keyFn: (r: ResolvedSignalRow) => string) => {
    const map = new Map<string, ResolvedSignalRow[]>();
    for (const r of sorted) {
      const k = keyFn(r);
      const arr = map.get(k) ?? [];
      arr.push(r);
      map.set(k, arr);
    }
    const out: Record<
      string,
      ReturnType<typeof bucketStats> & {
        last30: ReturnType<typeof bucketStats>;
        allTime: ReturnType<typeof bucketStats>;
        proven: boolean;
        proofTarget: number;
        remainingForProof: number;
        proofLabel: string;
      }
    > = {};
    for (const [k, rs] of map) {
      const allTime = bucketStats(rs);
      const last30 = bucketStats(rs.slice(0, 30));
      const proven = allTime.n >= GRADE_PROOF_MIN_N;
      const remainingForProof = Math.max(0, GRADE_PROOF_MIN_N - allTime.n);
      out[k] = {
        ...allTime,
        last30,
        allTime,
        proven,
        proofTarget: GRADE_PROOF_MIN_N,
        remainingForProof,
        proofLabel: proven
          ? `n=${allTime.n}/${GRADE_PROOF_MIN_N} — proven`
          : `n=${allTime.n}/${GRADE_PROOF_MIN_N} — unproven`,
      };
    }
    return out;
  };

  const byGradeWindowed = buildWindowedGroup((r) => r.grade ?? "-");
  // Ensure A/B/C/D keys exist for ledger reporting even when n=0
  for (const g of ["A", "B", "C", "D"] as const) {
    if (!byGradeWindowed[g]) {
      const empty = bucketStats([]);
      byGradeWindowed[g] = {
        ...empty,
        last30: empty,
        allTime: empty,
        proven: false,
        proofTarget: GRADE_PROOF_MIN_N,
        remainingForProof: GRADE_PROOF_MIN_N,
        proofLabel: `n=0/${GRADE_PROOF_MIN_N} — unproven`,
      };
    }
  }
  const bySymbolTimeframe = buildWindowedGroup((r) => `${r.symbol} · ${r.timeframe}`);

  // Measured effect of every logged gate: expectancy of passed vs blocked signals
  const gateMap = new Map<string, { passed: ResolvedSignalRow[]; blocked: ResolvedSignalRow[] }>();
  for (const r of deduped) {
    const gs = r.gateStates;
    if (!gs || typeof gs !== "object") continue;
    for (const [gateName, passed] of Object.entries(gs)) {
      const entry = gateMap.get(gateName) ?? { passed: [], blocked: [] };
      if (passed) entry.passed.push(r);
      else entry.blocked.push(r);
      gateMap.set(gateName, entry);
    }
  }
  const gateEffects = [...gateMap.entries()].map(([gate, { passed, blocked }]) => {
    const pStats = bucketStats(passed);
    const bStats = bucketStats(blocked);
    const total = pStats.n + bStats.n;
    const blockRatePct = total > 0 ? round2((bStats.n / total) * 100, 1) : 0;
    const benefitR =
      pStats.netR != null && bStats.netR != null ? round2(pStats.netR - bStats.netR, 3) : null;
    const overBlocking = total >= 10 && blockRatePct > 90;
    const noBenefit =
      pStats.n >= 10 && bStats.n >= 10 && benefitR != null && benefitR <= 0;
    const advisoryOnly = overBlocking || noBenefit;
    return {
      gate,
      passedCount: pStats.n,
      passedExpectancyR: pStats.netR != null ? round2(pStats.netR, 3) : null,
      blockedCount: bStats.n,
      blockedExpectancyR: bStats.netR != null ? round2(bStats.netR, 3) : null,
      benefitR,
      blockRatePct,
      advisoryOnly,
      statusLabel: overBlocking
        ? "advisory-only (>90% block rate)"
        : noBenefit
          ? "advisory-only (no measured benefit)"
          : benefitR != null && benefitR > 0
            ? "measured positive"
            : "unproven (collecting sample)",
    };
  });

  // Factor predictive audit across resolved ledger signals
  const factorMap = new Map<
    string,
    { passed: ResolvedSignalRow[]; failed: ResolvedSignalRow[]; zeroWeighted: boolean }
  >();
  for (const r of deduped) {
    const facs = Array.isArray(r.factors) ? r.factors : [];
    for (const f of facs) {
      const name = String(f?.name ?? "").trim();
      if (!name) continue;
      const entry = factorMap.get(name) ?? { passed: [], failed: [], zeroWeighted: false };
      if (f?.weight === 0) entry.zeroWeighted = true;
      if (f?.passed) entry.passed.push(r);
      else entry.failed.push(r);
      factorMap.set(name, entry);
    }
  }
  const factorAudit = [...factorMap.entries()]
    .map(([name, { passed, failed, zeroWeighted }]) => {
      const pStats = bucketStats(passed);
      const fStats = bucketStats(failed);
      const spreadR =
        pStats.netR != null && fStats.netR != null ? round2(pStats.netR - fStats.netR, 3) : null;
      return {
        factor: name,
        passedN: pStats.n,
        passedAvgNetR: pStats.netR != null ? round2(pStats.netR, 3) : null,
        failedN: fStats.n,
        failedAvgNetR: fStats.netR != null ? round2(fStats.netR, 3) : null,
        predictiveSpreadR: spreadR,
        status: zeroWeighted ? ("zero_weighted" as const) : ("kept" as const),
      };
    })
    .sort((a, b) => (b.predictiveSpreadR ?? -99) - (a.predictiveSpreadR ?? -99));

  return {
    ...stats,
    resolved: stats.n,
    open: openCount,
    totalSignals: stats.n + openCount,
    avgPnlPct: deduped.length
      ? deduped.reduce((a, r) => a + (r.pnlPct ?? 0), 0) / deduped.length
      : null,
    maxDrawdownR: calibrationReport.overall.maxDrawdownR,
    maxConsecutiveLosses: calibrationReport.overall.maxConsecutiveLosses,
    wilsonInterval: calibrationReport.overall.wilsonInterval,
    calibrationReport,
    bySetup: groupBy(deduped, (r) => r.setup ?? "unclassified"),
    byDirection: groupBy(deduped, (r) => r.direction),
    byTimeframe: groupBy(deduped, (r) => r.timeframe),
    byGrade: byGradeWindowed,
    bySymbolTimeframe,
    byMarket: groupBy(deduped, (r) => r.market),
    bySymbol: groupBy(deduped, (r) => r.symbol),
    gateEffects,
    factorAudit,
    measuredSlippage: options?.slippageProfile
      ? {
          totalSamples: options.slippageProfile.totalSamples,
          slSamples: options.slippageProfile.slSamples,
          overall: options.slippageProfile.overall,
          bySymbol: options.slippageProfile.bySymbol,
        }
      : null,
    byPattern5y: {
      all: allPatternBreakdown,
      gradeAB: abPatternBreakdown,
      minSampleForGradeInfluence,
      confirmedResolvedCount,
      readyForGradeInfluence,
      excludedPreFixSignals,
      excludedPreFixSnapshots,
      postFixShadowSnapshots,
      preFixExclusionNote,
      methodNote:
        "Shadow logging only — until post-fix 5Y-confirmed signals demonstrably outperform on 100+ resolved signals, A–D grades stay untouched.",
    },
    last30d: bucketStats(deduped.filter((r) => at(r) >= now - 30 * 86_400_000)),
    last30Signals: bucketStats(sorted.slice(0, 30)),
    streak: { wins, losses },
    recent: sorted.slice(0, 20).map(pick),
  };
}

export function summarizeStats(stats: ReturnType<typeof computeSignalStats>): string {
  if (!stats.n) {
    return "No resolved signals yet — outcomes appear after signals reach take-profit, stop-loss or their time horizon.";
  }
  const decided = stats.wins + stats.losses;
  const signed = (v: number | null, d = 2) =>
    v == null ? "-" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}`;
  const parts = [
    `${stats.n} resolved: ${stats.wins} wins, ${stats.losses} losses, ${stats.expired} time exits`,
    decided && stats.winRate != null
      ? `win rate ${stats.winRate.toFixed(1)}% (Wilson lower bound ${((stats.wilsonLower ?? 0) * 100).toFixed(1)}%)`
      : null,
    stats.avgR != null
      ? `avg ${signed(stats.avgR)}R gross, ${signed(stats.netR)}R net of costs`
      : null,
    stats.profitFactor != null ? `profit factor ${stats.profitFactor.toFixed(2)}` : null,
  ].filter(Boolean);
  const best = Object.entries(stats.bySetup)
    .filter(([, b]) => b.wins + b.losses >= 3)
    .sort((a, b) => (b[1].netR ?? -9) - (a[1].netR ?? -9))[0];
  if (best) {
    parts.push(
      `best setup so far: ${best[0]} (${best[1].wins}W/${best[1].losses}L, ${signed(best[1].netR)}R net)`,
    );
  }
  return parts.join(" · ");
}

export interface AutoTradeExecutionRecord {
  symbol: string;
  side: "buy" | "sell";
  grade: Grade;
  qty: number;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  accountId: string;
  accountName: string;
  orderId?: string;
  ok: boolean;
  message: string;
}

export async function runTaskNow(
  repo: AppRepo,
  taskId: string,
  opts?: {
    analyzeFn?: (symbol: string, o: { timeframe: string }) => Promise<SignalCandidate | null>;
  },
) {
  const task = await repo.getTask(taskId);
  if (!task) {
    return {
      signals: 0,
      found: 0,
      saved: 0,
      notified: 0,
      autoTrades: [] as AutoTradeExecutionRecord[],
      summary: "Task not found",
      error: "task not found",
    };
  }

  const analyze = opts?.analyzeFn ?? ((sym, o) => analyzeSymbol(sym, o));
  let signals = 0;
  let savedCount = 0;
  let notified = 0;
  let lastError: string | undefined;
  const autoTrades: AutoTradeExecutionRecord[] = [];
  const skipReasons: string[] = [];

  // Pre-resolve paper account and limits if auto-trade is enabled
  let targetAccountId: string | null = null;
  let targetAccountName = "Paper";
  let tradingBlockedReason: string | null = null;
  const maxTrades = task.autoTradeMaxTradesPerRun ?? 1;
  let tradesExecuted = 0;

  if (task.autoTrade) {
    const block = await repo.isTradingBlocked();
    if (block.blocked) {
      tradingBlockedReason = block.reason ?? "Trading is currently paused/blocked";
      skipReasons.push(tradingBlockedReason);
    } else {
      const accounts = await repo.listAccounts();
      const chosen =
        (task.autoTradeAccountId
          ? accounts.find((a) => a.id === task.autoTradeAccountId)
          : null) ?? accounts[0];
      if (chosen) {
        targetAccountId = chosen.id;
        targetAccountName = chosen.name;
      } else {
        tradingBlockedReason = "No paper account found for auto-trade";
        skipReasons.push(tradingBlockedReason);
      }
    }
  }

  for (const symbol of task.symbols) {
    try {
      const cand = await analyze(symbol, { timeframe: task.timeframe });
      if (!cand) continue;
      signals++;

      const isActionableDir = cand.direction === "buy" || cand.direction === "sell";
      const meetsStrength = cand.strength >= task.minStrength;
      const isFreshOpen =
        cand.marketOpen !== false &&
        !cand.dataQuality?.stale &&
        !cand.dataQuality?.blockedBy;

      if (isActionableDir && meetsStrength) {
        const saved = await repo.insertSignal({ cand, source: "task", taskId });
        if (!saved.duplicate) {
          savedCount++;
          const timing = cand.tradePlan ? ` ${describeTradePlan(cand.tradePlan, Date.now())}` : "";
          const delivered = await dispatchNotification(repo, {
            userId: repo.userId ?? undefined,
            category: "signal",
            grade: cand.grade as Grade,
            title: `${cand.direction === "buy" ? "BUY" : "SELL"} ${cand.symbol} · ${cand.grade} · Q${cand.qualityScore}`,
            body: `${cand.timeframe} ${cand.timeHorizon} — entry ${cand.entry}, SL ${cand.stopLoss}, TP ${cand.takeProfit} (R:R ${cand.riskReward}).${timing} ${cand.sentimentSummary}`,
            refId: saved.id,
          });
          if (delivered.sent) notified++;
        }
      }

      // Paper Auto-Trade execution when enabled on this task
      if (
        task.autoTrade &&
        !tradingBlockedReason &&
        targetAccountId &&
        tradesExecuted < maxTrades &&
        isActionableDir
      ) {
        const minGrade = task.autoTradeMinGrade === "A" ? "A" : "B";
        const gradeOk = minGrade === "A" ? cand.grade === "A" : cand.grade === "A" || cand.grade === "B";
        const positiveEdge = cand.edgeR != null && Math.round(cand.edgeR * 100) / 100 > 0;

        if (!isFreshOpen) {
          skipReasons.push(`${cand.symbol}: market closed or stale quote`);
          continue;
        }
        if (!gradeOk || !meetsStrength) {
          skipReasons.push(`${cand.symbol}: Grade ${cand.grade} (Q${cand.qualityScore}) below threshold ≥${minGrade}`);
          continue;
        }
        if (!positiveEdge) {
          skipReasons.push(`${cand.symbol}: non-positive expectancy (${cand.edgeR ?? "n/a"}R)`);
          continue;
        }

        // Re-check global kill switch / personal pause immediately before sizing & placing each opening order
        const liveBlock = await repo.isTradingBlocked();
        if (liveBlock.blocked) {
          tradingBlockedReason = liveBlock.reason ?? "Trading is currently paused/blocked";
          skipReasons.push(tradingBlockedReason);
          continue;
        }

        const snap = await getAccountSnapshot(repo, targetAccountId);
        if (!snap) continue;

        // Duplicate symbol guard: skip if already holding or pending on this paper account
        const hasPos = snap.positions.some(
          (p) => p.symbol.toUpperCase() === cand.symbol.toUpperCase() && Math.abs(p.qty) > 1e-8,
        );
        const pendingOrders = await repo.listPendingLimitOrders(targetAccountId);
        const hasPending = pendingOrders.some(
          (o) => o.symbol.toUpperCase() === cand.symbol.toUpperCase(),
        );
        if (hasPos || hasPending) {
          skipReasons.push(`${cand.symbol}: already open/pending in ${targetAccountName}`);
          continue;
        }

        const limits = await repo.getRiskLimits();
        const riskPct = Math.max(
          0.1,
          Math.min(limits.maxRiskPerTradePct, task.autoTradeRiskPct ?? 1),
        );
        const tradeSide: "buy" | "sell" = cand.direction === "buy" ? "buy" : "sell";
        const sized = await calculatePositionSize({
          symbol: cand.symbol,
          side: tradeSide,
          entry: cand.entry,
          stopLoss: cand.stopLoss,
          takeProfit: cand.takeProfit,
          riskPct,
          nav: snap.equity || snap.nav,
          cash: snap.freeMargin || snap.cash,
          leverageLimit: limits.maxLeverage,
          maxSymbolExposurePct: Math.min(24, Math.max(1, limits.maxSymbolExposurePct - 1)),
        });

        if (!sized.exact || !(sized.qty > 0)) {
          skipReasons.push(
            sized.warnings[0] ?? `${cand.symbol}: computed position size was 0`,
          );
          continue;
        }

        // Final task-side kill switch check right before invoking execution boundary
        const finalPreOrderBlock = await repo.isTradingBlocked();
        if (finalPreOrderBlock.blocked) {
          tradingBlockedReason = finalPreOrderBlock.reason ?? "Trading is currently paused/blocked";
          skipReasons.push(tradingBlockedReason);
          continue;
        }

        const orderRes = await placePaperOrder(repo, {
          accountId: targetAccountId,
          symbol: cand.symbol,
          side: tradeSide,
          type: "market",
          qty: sized.qty,
          stopLoss: cand.stopLoss,
          takeProfit: cand.takeProfit,
          allowUnprotected: false,
          note: `Auto-trade task "${task.name || task.id}" · Grade ${cand.grade} Q${cand.qualityScore} (${cand.timeframe})`,
          source: "auto_task",
        });

        autoTrades.push({
          symbol: cand.symbol,
          side: tradeSide,
          grade: cand.grade,
          qty: sized.qty,
          entry: orderRes.fill?.price ?? cand.entry,
          stopLoss: cand.stopLoss,
          takeProfit: cand.takeProfit,
          accountId: targetAccountId,
          accountName: targetAccountName,
          orderId: orderRes.orderId,
          ok: orderRes.ok,
          message: orderRes.message,
        });

        if (orderRes.ok) {
          tradesExecuted++;
          await dispatchNotification(repo, {
            userId: repo.userId ?? undefined,
            category: "paper_fill",
            grade: cand.grade,
            title: `Auto-Trade: ${cand.direction.toUpperCase()} ${cand.symbol} (${targetAccountName})`,
            body: `Task "${task.name || task.id}" filled ${sized.qty} @ ${orderRes.fill?.price ?? cand.entry} · SL ${cand.stopLoss} · TP ${cand.takeProfit} (R:R ${cand.riskReward}).`,
            refId: orderRes.orderId ?? savedIdFallback(task.id, cand.symbol),
          }).catch(() => null);
        }
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : "scan failed";
    }
  }

  const filledAuto = autoTrades.filter((t) => t.ok);
  const summaryParts = [
    `Scanned ${signals}/${task.symbols.length}`,
    savedCount > 0 ? `${savedCount} signal(s) saved` : null,
    task.autoTrade
      ? filledAuto.length > 0
        ? `Auto-traded ${filledAuto.length} (${filledAuto.map((t) => `${t.side.toUpperCase()} ${t.symbol}`).join(", ")}) on ${targetAccountName}`
        : `Auto-trade: 0 placed${skipReasons[0] ? ` (${skipReasons[0]})` : ""}`
      : null,
  ].filter(Boolean);
  const summary = summaryParts.join(" · ");
  await repo.saveTaskRunSummary(task.id, summary).catch(() => {});

  return {
    signals,
    found: signals,
    saved: savedCount,
    notified,
    autoTrades,
    summary,
    error: lastError,
  };
}

function savedIdFallback(taskId: string, symbol: string): string {
  return `${taskId}:${symbol}:${Date.now()}`;
}
