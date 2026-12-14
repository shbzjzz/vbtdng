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

const dedupCache = new Map<string, number>();
const DEDUP_WINDOW_MS = 15 * 60_000;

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

  const dedupKey = `${prefs.userId}:${input.category}:${input.refId ?? ""}:${input.title}`;
  const lastAt = dedupCache.get(dedupKey);
  if (!critical && lastAt != null && Date.now() - lastAt < DEDUP_WINDOW_MS) {
    return { sent: false, skippedReason: "deduplicated" };
  }
  dedupCache.set(dedupKey, Date.now());
  if (dedupCache.size > 1000) {
    const cutoff = Date.now() - DEDUP_WINDOW_MS;
    for (const [k, t] of dedupCache) {
      if (t < cutoff) dedupCache.delete(k);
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
