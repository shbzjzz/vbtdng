import { geminiChatCompletion } from "../gemini.ts";
import type { JournalEntry } from "../types.ts";

export interface JournalBucket {
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlUsd: number;
  avgR: number | null;
}

export interface JournalAnalytics {
  totalTrades: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlUsd: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
  avgR: number | null;
  avgRSampleCount: number;
  expectancyUsd: number;
  bySymbol: Record<string, JournalBucket>;
  byStrategy: Record<string, JournalBucket>;
  bySession: Record<string, JournalBucket>;
  byWeekday: Record<string, JournalBucket>;
  byEmotion: Record<string, JournalBucket>;
  topMistakes: Array<{ mistake: string; count: number; netPnlUsd: number }>;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function aggregateBucket(rows: JournalEntry[]): JournalBucket {
  const closed = rows.filter((r) => r.pnlUsd != null);
  const wins = closed.filter((r) => (r.pnlUsd ?? 0) > 0);
  const losses = closed.filter((r) => (r.pnlUsd ?? 0) < 0);
  const netPnlUsd = closed.reduce((a, r) => a + (r.pnlUsd ?? 0), 0);
  const rVals = closed.map((r) => r.rMultiple).filter((v): v is number => v != null);
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length ? (wins.length / closed.length) * 100 : 0,
    netPnlUsd: Math.round(netPnlUsd * 100) / 100,
    avgR: rVals.length
      ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 100) / 100
      : null,
  };
}

function groupBucket(
  rows: JournalEntry[],
  keyFn: (e: JournalEntry) => string,
): Record<string, JournalBucket> {
  const map = new Map<string, JournalEntry[]>();
  for (const r of rows) {
    const k = keyFn(r);
    const list = map.get(k) ?? [];
    list.push(r);
    map.set(k, list);
  }
  const out: Record<string, JournalBucket> = {};
  for (const [k, list] of map) {
    out[k] = aggregateBucket(list);
  }
  return out;
}

export function journalEntryFingerprint(e: JournalEntry): string {
  if (e.orderId) {
    return `ord:${e.accountId ?? ""}|${e.orderId}`;
  }
  const round = (n: number | null | undefined, dp = 6) =>
    n != null && Number.isFinite(n) ? Number(n).toFixed(dp) : "null";
  const tsBucket = Math.floor((e.closedAt ?? e.openedAt ?? 0) / 60_000);
  return [
    "sig",
    e.accountId ?? "",
    e.symbol.toUpperCase(),
    e.side,
    round(e.qty, 6),
    round(e.entryPrice, 6),
    round(e.exitPrice, 6),
    round(e.pnlUsd, 2),
    round(e.rMultiple, 3),
    String(tsBucket),
  ].join("|");
}

function journalRichnessScore(e: JournalEntry): number {
  let score = 0;
  if (e.orderId) score += 2;
  if (e.notes && e.notes.trim()) score += 4;
  if (e.strategyTag) score += 1;
  if (e.setupTag) score += 1;
  if (e.emotion) score += 1;
  if (e.mistakes && e.mistakes.length) score += 2;
  if (e.grossPnlUsd != null) score += 1;
  if (e.rMultiple != null) score += 1;
  return score;
}

export function dedupeJournalEntries(entries: JournalEntry[]): JournalEntry[] {
  const byOrder = new Map<string, number>();
  const byTradeSig = new Map<string, number>();
  const result: JournalEntry[] = [];

  for (const e of entries) {
    const orderKey = e.orderId ? `ord:${e.accountId ?? ""}|${e.orderId}` : null;
    const round = (n: number | null | undefined, dp = 6) =>
      n != null && Number.isFinite(n) ? Number(n).toFixed(dp) : "null";
    const tsBucket = Math.floor((e.closedAt ?? e.openedAt ?? 0) / 60_000);
    const sigKey = [
      "sig",
      e.accountId ?? "",
      e.symbol.toUpperCase(),
      e.side,
      round(e.qty, 6),
      round(e.entryPrice, 6),
      round(e.exitPrice, 6),
      round(e.pnlUsd, 2),
      round(e.rMultiple, 3),
      String(tsBucket),
    ].join("|");

    const existingIdx =
      (orderKey != null ? byOrder.get(orderKey) : undefined) ?? byTradeSig.get(sigKey);
    if (existingIdx !== undefined) {
      if (journalRichnessScore(e) > journalRichnessScore(result[existingIdx])) {
        result[existingIdx] = e;
      }
      if (orderKey != null) byOrder.set(orderKey, existingIdx);
      byTradeSig.set(sigKey, existingIdx);
      continue;
    }

    const idx = result.length;
    result.push(e);
    if (orderKey != null) byOrder.set(orderKey, idx);
    byTradeSig.set(sigKey, idx);
  }

  return result;
}

export function computeJournalAnalytics(rawEntries: JournalEntry[]): JournalAnalytics {
  const entries = dedupeJournalEntries(rawEntries);
  const closed = entries.filter((e) => e.pnlUsd != null);
  const wins = closed.filter((e) => (e.pnlUsd ?? 0) > 0);
  const losses = closed.filter((e) => (e.pnlUsd ?? 0) < 0);
  const grossProfitUsd = wins.reduce((a, e) => a + (e.pnlUsd ?? 0), 0);
  const grossLossUsd = Math.abs(losses.reduce((a, e) => a + (e.pnlUsd ?? 0), 0));
  const netPnlUsd = closed.reduce((a, e) => a + (e.pnlUsd ?? 0), 0);
  const rVals = closed.map((e) => e.rMultiple).filter((v): v is number => v != null);

  const mistakeMap = new Map<string, { count: number; netPnlUsd: number }>();
  for (const e of closed) {
    for (const m of e.mistakes ?? []) {
      const clean = m.trim();
      if (!clean) continue;
      const cur = mistakeMap.get(clean) ?? { count: 0, netPnlUsd: 0 };
      cur.count += 1;
      cur.netPnlUsd += e.pnlUsd ?? 0;
      mistakeMap.set(clean, cur);
    }
  }

  return {
    totalTrades: entries.length,
    closedTrades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length ? Math.round((wins.length / closed.length) * 1000) / 10 : 0,
    netPnlUsd: Math.round(netPnlUsd * 100) / 100,
    grossProfitUsd: Math.round(grossProfitUsd * 100) / 100,
    grossLossUsd: Math.round(grossLossUsd * 100) / 100,
    profitFactor:
      grossLossUsd > 0 ? Math.round((grossProfitUsd / grossLossUsd) * 100) / 100 : null,
    avgR: rVals.length
      ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 100) / 100
      : null,
    avgRSampleCount: rVals.length,
    expectancyUsd: closed.length ? Math.round((netPnlUsd / closed.length) * 100) / 100 : 0,
    bySymbol: groupBucket(closed, (e) => e.symbol),
    byStrategy: groupBucket(closed, (e) => e.strategyTag || e.setupTag || "untagged"),
    bySession: groupBucket(closed, (e) => e.sessionLabel || "unknown"),
    byWeekday: groupBucket(closed, (e) => {
      const d = new Date(e.closedAt ?? e.openedAt);
      return WEEKDAYS[d.getUTCDay()] ?? "unknown";
    }),
    byEmotion: groupBucket(closed, (e) => e.emotion || "untagged"),
    topMistakes: [...mistakeMap.entries()]
      .map(([mistake, v]) => ({
        mistake,
        count: v.count,
        netPnlUsd: Math.round(v.netPnlUsd * 100) / 100,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
  };
}

export async function generateJournalCoachReview(
  entries: JournalEntry[],
  question?: string,
): Promise<{ review: string; groundedTrades: number; source: "gemini" | "statistical_fallback" }> {
  const analytics = computeJournalAnalytics(entries);
  if (analytics.closedTrades === 0) {
    return {
      review:
        "Your trade journal has no closed trades yet. Close a paper trade or log a completed trade with entry, exit, strategy tag, and notes so the coach can analyze your actual results.",
      groundedTrades: 0,
      source: "statistical_fallback",
    };
  }

  const recent = entries.slice(0, 40).map((e) => ({
    symbol: e.symbol,
    side: e.side,
    entryPrice: e.entryPrice,
    exitPrice: e.exitPrice,
    pnlUsd: e.pnlUsd,
    rMultiple: e.rMultiple,
    strategy: e.strategyTag ?? e.setupTag ?? "untagged",
    session: e.sessionLabel ?? "unknown",
    emotion: e.emotion ?? "untagged",
    mistakes: e.mistakes,
    notes: e.notes?.slice(0, 180) ?? null,
    closedAt: e.closedAt ? new Date(e.closedAt).toISOString().slice(0, 16) : null,
  }));

  const deterministicSummary = [
    `Closed trades analyzed: ${analytics.closedTrades} (${analytics.wins}W / ${analytics.losses}L, win rate ${analytics.winRatePct}%, net P&L $${analytics.netPnlUsd.toFixed(2)}).`,
    analytics.profitFactor != null ? `Profit factor: ${analytics.profitFactor}.` : null,
    analytics.avgR != null ? `Average R-multiple: ${analytics.avgR}R.` : null,
    analytics.topMistakes.length
      ? `Most frequent tagged mistake: ${analytics.topMistakes[0].mistake} (${analytics.topMistakes[0].count}x, $${analytics.topMistakes[0].netPnlUsd.toFixed(2)}).`
      : "Tag emotions and mistakes on closed trades to uncover behavioral patterns.",
  ]
    .filter(Boolean)
    .join(" ");

  try {
    const prompt = [
      "You are an objective quantitative trading performance coach.",
      "CRITICAL RULE: Base EVERY statement strictly on the user's real closed trade statistics and notes provided below. Do NOT invent trades, prices, or patterns not visible in the dataset.",
      question?.trim() ? `User's specific question: ${question.trim()}` : "Provide a concise coaching review covering edge by symbol/strategy/session, behavioral/emotion patterns, and 2–3 concrete process improvements.",
      `## Aggregate Analytics\n${JSON.stringify(analytics)}`,
      `## Recent Closed Trades (${recent.length})\n${JSON.stringify(recent)}`,
    ].join("\n\n");

    const res = await geminiChatCompletion(
      [
        {
          role: "system",
          content:
            "You analyze trading journals with strict empirical discipline. Never fabricate numbers or mention anything outside the supplied JSON.",
        },
        { role: "user", content: prompt },
      ],
      [],
    );
    const content = res.choices?.[0]?.message?.content?.trim();
    if (content) {
      return {
        review: content,
        groundedTrades: analytics.closedTrades,
        source: "gemini",
      };
    }
  } catch {
    // Fall back to deterministic summary if Gemini key is unavailable
  }

  return {
    review: deterministicSummary,
    groundedTrades: analytics.closedTrades,
    source: "statistical_fallback",
  };
}
