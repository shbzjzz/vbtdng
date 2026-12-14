import { dispatchNotification } from "../alerts/service.ts";
import { intervalMs } from "../market/time.ts";
import type { AppRepo } from "../repo.ts";
import type { CandleBar, Grade } from "../types.ts";
import { roundTripCost } from "./costs.ts";
import { analyzeSymbol } from "./engine.ts";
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
  },
  bars: CandleBar[],
  evalInterval: string,
  now = Date.now(),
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
    const costR = (roundTripCost(sig.market) * entry) / risk;
    return {
      status,
      exitReason,
      exitPrice: price,
      exitTs: (b.ts ?? start) + step,
      pnlPct: pnl(price),
      rMultiple: rMult,
      netR: rMult - costR,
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
  options: { now?: number; maxSignals?: number } = {},
) {
  const now = options.now ?? Date.now();
  const open = await repo.listOpen(options.maxSignals ?? 60);
  const result = { checked: 0, resolved: 0, wins: 0, losses: 0, expired: 0, errors: 0 };
  const groups = new Map<string, typeof open>();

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
      const patchBase = {
        maxFavorable: round2(ex ? ex.mfe : (s.maxFavorable ?? 0), 2),
        maxAdverse: round2(ex ? ex.mae : (s.maxAdverse ?? 0), 2),
        mfeR: round2(ex ? ex.mfeR : 0, 3),
        maeR: round2(ex ? ex.maeR : 0, 3),
        checkedAt: now,
        evalInterval,
      };
      const decision = evaluatePath(s, bars, evalInterval, now);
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

type ResolvedSignalRow = Awaited<ReturnType<AppRepo["resolvedSignals"]>>[number];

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
  return {
    n: unique.length,
    wins: wins.length,
    losses: losses.length,
    expired: unique.length - decided.length,
    winRate: decided.length ? (wins.length / decided.length) * 100 : null,
    wilsonLower: wilsonLower2(wins.length, decided.length),
    avgR: avg(unique.map(grossROf)),
    netR: avg(unique.map(netROf)),
    totalNetR: (() => {
      const s = sum(unique.map(netROf));
      return s == null ? null : Math.round(s * 1000) / 1000;
    })(),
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

export function computeSignalStats(
  rows: ResolvedSignalRow[],
  openCount: number,
  now = Date.now(),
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
  return {
    ...stats,
    resolved: stats.n,
    open: openCount,
    totalSignals: stats.n + openCount,
    avgPnlPct: deduped.length
      ? deduped.reduce((a, r) => a + (r.pnlPct ?? 0), 0) / deduped.length
      : null,
    bySetup: groupBy(deduped, (r) => r.setup ?? "unclassified"),
    byDirection: groupBy(deduped, (r) => r.direction),
    byTimeframe: groupBy(deduped, (r) => r.timeframe),
    byGrade: groupBy(deduped, (r) => r.grade ?? "-"),
    byMarket: groupBy(deduped, (r) => r.market),
    last30d: bucketStats(deduped.filter((r) => at(r) >= now - 30 * 86_400_000)),
    streak: { wins, losses },
    recent: sorted.slice(0, 12).map(pick),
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

export async function runTaskNow(repo: AppRepo, taskId: string) {
  const task = await repo.getTask(taskId);
  if (!task) return { signals: 0, notified: 0, error: "task not found" };

  let signals = 0;
  let notified = 0;
  let lastError: string | undefined;

  for (const symbol of task.symbols) {
    try {
      const cand = await analyzeSymbol(symbol, { timeframe: task.timeframe });
      if (!cand) continue;
      signals++;
      if (cand.direction !== "neutral" && cand.strength >= task.minStrength) {
        const saved = await repo.insertSignal({ cand, source: "task", taskId });
        if (saved.duplicate) continue;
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
    } catch (e) {
      lastError = e instanceof Error ? e.message : "scan failed";
    }
  }
  return { signals, notified, error: lastError };
}
