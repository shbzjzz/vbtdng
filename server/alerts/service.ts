import { createHash } from "node:crypto";
import type { AppRepo } from "../repo.ts";
import { decryptValue } from "../security/vault.ts";
import type { Grade } from "../types.ts";

export type AlertCategory =
  | "signal"
  | "outcome"
  | "paper_fill"
  | "sl_tp"
  | "margin"
  | "risk"
  | "calendar"
  | "kill_switch";

const GRADE_RANK: Record<Grade, number> = { A: 4, B: 3, C: 2, D: 1 };

function isInQuietHours(startHour: number, endHour: number, now = new Date()): boolean {
  const h = now.getUTCHours();
  if (startHour === endHour) return false;
  if (startHour < endHour) return h >= startHour && h < endHour;
  return h >= startHour || h < endHour;
}

export interface NotificationTradeSetup {
  symbol: string;
  side: "buy" | "sell";
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  grade?: string | null;
  timeframe?: string | null;
  note?: string;
}

export function extractNotificationTradeSetup(input: {
  type?: string | null;
  title?: string | null;
  body?: string | null;
  signal?: {
    symbol: string;
    direction: string;
    entry?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    grade?: string | null;
    timeframe?: string | null;
    setup?: string | null;
  } | null;
}): NotificationTradeSetup | null {
  if (input.signal) {
    const dir = input.signal.direction === "buy" || input.signal.direction === "sell"
      ? input.signal.direction
      : null;
    if (dir && input.signal.symbol) {
      return {
        symbol: input.signal.symbol,
        side: dir,
        entry: Number.isFinite(input.signal.entry) ? Number(input.signal.entry) : null,
        stopLoss: Number.isFinite(input.signal.stopLoss) ? Number(input.signal.stopLoss) : null,
        takeProfit: Number.isFinite(input.signal.takeProfit) ? Number(input.signal.takeProfit) : null,
        grade: input.signal.grade ?? null,
        timeframe: input.signal.timeframe ?? null,
        note: [
          input.signal.grade ? `Grade ${input.signal.grade}` : null,
          input.signal.timeframe ?? null,
          input.signal.setup ?? null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
  }

  const title = String(input.title ?? "");
  const body = String(input.body ?? "");
  const titleMatch = title.match(/\b(BUY|SELL)\s+([A-Za-z0-9._=-]{2,20})\b/i);
  if (!titleMatch) return null;
  const side = titleMatch[1].toLowerCase() === "sell" ? "sell" : "buy";
  const symbol = titleMatch[2].toUpperCase();
  const gradeMatch = title.match(/\b(?:Grade\s+)?([ABCD])\b/);
  const tfMatch = body.match(/\b(15m|1h|4h|1d|1w)\b/i);
  const entryMatch = body.match(/\bentry\s+([0-9]+(?:\.[0-9]+)?)/i);
  const slMatch = body.match(/\bSL\s+([0-9]+(?:\.[0-9]+)?)/i);
  const tpMatch = body.match(/\bTP\s+([0-9]+(?:\.[0-9]+)?)/i);

  const entry = entryMatch ? Number(entryMatch[1]) : null;
  const stopLoss = slMatch ? Number(slMatch[1]) : null;
  const takeProfit = tpMatch ? Number(tpMatch[1]) : null;

  // Only expose Trade setup if this is a signal notification or includes explicit SL/TP/entry levels
  if (input.type !== "signal" && entry == null && stopLoss == null && takeProfit == null) {
    return null;
  }

  return {
    symbol,
    side,
    entry: Number.isFinite(entry) ? entry : null,
    stopLoss: Number.isFinite(stopLoss) ? stopLoss : null,
    takeProfit: Number.isFinite(takeProfit) ? takeProfit : null,
    grade: gradeMatch ? gradeMatch[1] : null,
    timeframe: tfMatch ? tfMatch[1].toLowerCase() : null,
    note: title.trim(),
  };
}

export const DEDUP_WINDOW_MS = 15 * 60_000;

export async function dispatchNotification(
  repo: AppRepo,
  input: {
    userId?: string;
    category: AlertCategory;
    title: string;
    body?: string | null;
    refId?: string | null;
    grade?: Grade | null;
    force?: boolean;
    dedupWindowMs?: number;
  },
): Promise<{ sent: boolean; skippedReason?: string; telegramDelivered?: boolean }> {
  const prefs = await repo.getNotificationPreferences(input.userId);
  const critical =
    input.force || input.category === "margin" || input.category === "kill_switch";

  if (!critical) {
    const catEnabled =
      prefs.categories[input.category as keyof typeof prefs.categories] ?? true;
    if (!catEnabled) {
      return { sent: false, skippedReason: "category_disabled" };
    }
    if (input.category === "signal" && input.grade) {
      if ((GRADE_RANK[input.grade] ?? 0) < (GRADE_RANK[prefs.minGrade] ?? 0)) {
        return { sent: false, skippedReason: "below_min_grade" };
      }
    }
    if (prefs.quietHoursEnabled && isInQuietHours(prefs.quietStartUtc, prefs.quietEndUtc)) {
      return { sent: false, skippedReason: "quiet_hours" };
    }
  }

  if (!critical) {
    const dedupKey = createHash("sha256")
      .update(`${prefs.userId}:${input.category}:${input.refId ?? ""}:${input.title}`, "utf8")
      .digest("hex");
    const claimed = await repo.claimNotificationDedup({
      dedupKey,
      userId: prefs.userId,
      category: input.category,
      windowMs: input.dedupWindowMs ?? DEDUP_WINDOW_MS,
    });
    if (!claimed) {
      return { sent: false, skippedReason: "deduplicated" };
    }
  }

  await repo.createNotification({
    type: input.category,
    title: input.title,
    body: input.body ?? null,
    refId: input.refId ?? null,
  });

  let telegramDelivered = false;
  if (
    prefs.telegramEnabled &&
    prefs.telegramChatId &&
    prefs.telegramBotTokenEncrypted
  ) {
    try {
      const botToken = decryptValue(prefs.telegramBotTokenEncrypted);
      const text = `${input.title}${input.body ? `\n${input.body}` : ""}`;
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: prefs.telegramChatId,
          text: text.slice(0, 3500),
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      telegramDelivered = res.ok;
    } catch {
      telegramDelivered = false;
    }
  }

  return { sent: true, telegramDelivered };
}
