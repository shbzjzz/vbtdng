import { geminiChatCompletion } from "../gemini.ts";
import { detectMarket } from "../market/detect.ts";
import type { AppRepo } from "../repo.ts";

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "have", "has", "will", "would",
  "from", "into", "not", "but", "are", "was", "his", "her", "they", "them",
  "their", "you", "your", "want", "wants",
]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

const tokenSet = (text: string) => new Set(tokens(text));

function similarity(a: string, b: string): number {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const t of A) if (B.has(t)) common++;
  return common / (A.size + B.size - common);
}

export function normalizeEntity(raw: unknown): string {
  const e = String(raw ?? "").trim();
  if (!e) return "";
  if (/^[A-Za-z0-9.\-=^]{1,12}$/.test(e) && /[A-Za-z]/.test(e)) {
    try {
      const d = detectMarket(e);
      if (d?.canonical) return d.canonical;
    } catch {
      // fallback lowercase
    }
  }
  return e.toLowerCase();
}

const NOT_A_TICKER = new Set([
  "NEVER", "ALWAYS", "SOMETIMES", "USUALLY", "PLEASE", "REMEMBER", "REMIND",
  "STOP", "LIMIT", "MARKET", "MARKETS", "TARGET", "PROFIT", "LOSS", "RISK",
  "TRADE", "TRADES", "TRADING", "BUY", "SELL", "HOLD", "EXIT", "ENTRY", "WAIT",
  "NOW", "TODAY", "TOMORROW", "YESTERDAY", "GOOD", "BAD", "BEST", "HIGH", "LOW",
  "OPEN", "CLOSE", "CLOSED", "PRICE", "PRICES", "NEWS", "CHART", "CHARTS",
  "SIGNAL", "SIGNALS", "ALERT", "ALERTS", "SCAN", "SCANS", "CHECK", "DAILY",
  "WEEKLY", "LONG", "SHORT", "CASH", "MARGIN", "FOREX", "FX", "CRYPTO",
  "STOCKS", "SHARES", "GOLD", "OIL", "DOLLAR", "EURO", "YEN", "POUND",
  "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "CNY", "CNH", "HKD",
  "NOT", "YES", "AND", "THE", "FOR", "WITH", "THAN",
]);

export function entitiesIn(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^A-Za-z0-9.\-=^/]+/)) {
    if (!raw) continue;
    const upper = raw.toUpperCase();
    const isPair = /^[A-Z]{6}(=X)?$/.test(upper) || /-(USDT|USDC|USD|BUSD)$/.test(upper);
    const isNumbered = /^\d{4,6}(\.(SS|SZ|HK))?$/.test(upper) || /^\d{1,5}\.HK$/.test(upper);
    const isTicker =
      /^[A-Z][A-Z0-9.]{0,7}$/.test(raw) && /[A-Z]{2}/.test(raw) && !NOT_A_TICKER.has(upper);
    if (isPair || isNumbered || isTicker) out.push(normalizeEntity(raw));
  }
  return [...new Set(out)].filter(Boolean).slice(0, 8);
}

export interface MemoryFactInput {
  kind: "preference" | "position" | "watchlist" | "insight" | "note";
  content: string;
  entities: string[];
}

export function mergeFacts(
  facts: MemoryFactInput[],
  existing: Array<{ id: string; kind: string; content: string; entities: string[] }>,
) {
  const add: MemoryFactInput[] = [];
  const removeIds: string[] = [];
  for (const f of facts) {
    const content = String(f.content ?? "").trim().slice(0, 400);
    if (!content) continue;
    const entities = [...new Set((f.entities ?? []).map(normalizeEntity).filter(Boolean))].slice(0, 8);
    if (f.kind === "position") {
      const same = existing.filter(
        (m) => m.kind === "position" && m.entities.some((e) => entities.includes(e)),
      );
      if (/^closed$/i.test(content)) {
        removeIds.push(...same.map((m) => m.id));
        continue;
      }
      removeIds.push(...same.map((m) => m.id));
      add.push({ kind: "position", content, entities });
      continue;
    }
    const duplicate = existing.some(
      (m) => m.kind === f.kind && similarity(m.content, content) >= 0.5,
    );
    if (!duplicate) add.push({ kind: f.kind, content, entities });
  }
  return { add, removeIds };
}

export function recall<
  T extends { pinned: boolean; content: string; entities: string[]; kind: string; createdAt: number },
>(memories: T[], query: string, limit = 12): T[] {
  const q = tokenSet(query);
  const scored = memories.map((m) => {
    let score = m.pinned ? 3 : 0;
    if (q.size) {
      const t = tokenSet(m.content);
      let common = 0;
      for (const x of t) if (q.has(x)) common++;
      const entityHit = m.entities.filter((e) =>
        [...q].some(
          (x) =>
            x.includes(e.toLowerCase().replace(/=x$|-(usdt|usd|busd)$/, "")) ||
            e.toLowerCase().includes(x),
        ),
      ).length;
      score += entityHit * 2 + (t.size ? common / t.size : 0);
    }
    score += m.kind === "position" ? 1.5 : 0;
    score += Math.min(0.5, ((Date.now() - m.createdAt) / (30 * 86_400_000)) * 0.5);
    return { m, score };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.m);
}

export function formatMemory(
  memories: Array<{ kind: string; pinned: boolean; content: string }>,
): string {
  if (!memories.length) return "nothing stored yet";
  return memories.map((m) => `- [${m.kind}${m.pinned ? ", pinned" : ""}] ${m.content}`).join("\n");
}

const EXTRACT_PROMPT = `You extract durable facts about a trader from a conversation, for a memory that later sessions can read.
Keep only what stays true beyond this conversation:
- preference: risk limits, position-sizing rules, preferred markets, timeframes, style, language or format wishes
- position: an instrument the user CURRENTLY holds, with quantity and average price when stated
- watchlist: instruments or topics the user wants followed, scanned or alerted
- insight: a conclusion the user stated about their own trading or a market view they hold
Never store prices, quotes, news, signal results or anything that expires. Never store what the assistant said unless the user agreed with it.
If the user says a position was closed, output {"kind":"position","content":"CLOSED","entities":["<symbol>"]}.
Answer with ONLY a JSON array (at most 4 items), each item {"kind":"preference|position|watchlist|insight","content":"one self-contained sentence in the third person","entities":["<symbols or topics>"]}. Output [] when there is nothing durable.`;

function parseFacts(text: string): MemoryFactInput[] {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    const kinds = new Set(["preference", "position", "watchlist", "insight"]);
    return arr
      .filter(
        (x: any) =>
          x &&
          typeof x === "object" &&
          kinds.has(x.kind) &&
          typeof x.content === "string" &&
          x.content.trim(),
      )
      .slice(0, 4)
      .map((x: any) => ({
        kind: x.kind,
        content: String(x.content).slice(0, 400),
        entities: Array.isArray(x.entities) ? x.entities.map(String).slice(0, 8) : [],
      }));
  } catch {
    return [];
  }
}

export async function rememberTurn(repo: AppRepo, transcript: string) {
  try {
    const res = await geminiChatCompletion(
      [
        { role: "system", content: EXTRACT_PROMPT },
        { role: "user", content: transcript.slice(-12_000) },
      ],
      [],
    );
    const text = res.choices?.[0]?.message?.content ?? "";
    const facts = parseFacts(text);
    if (!facts.length) return { added: 0, removed: 0 };
    const plan = mergeFacts(facts, await repo.listMemories());
    for (const id of plan.removeIds) await repo.deleteMemory(id);
    for (const f of plan.add) await repo.insertMemory({ ...f, source: "chat" });
    return { added: plan.add.length, removed: plan.removeIds.length };
  } catch (e) {
    return { added: 0, removed: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

const SUMMARY_AFTER = 36;
const SUMMARY_KEEP = 24;

export function parseSummary(raw: string | null): { covered: number; text: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (typeof v.text === "string" && Number.isFinite(v.covered)) {
      return { covered: Number(v.covered), text: v.text };
    }
  } catch {
    // ignore malformed summary
  }
  return null;
}

export function transcriptLines(messages: Array<{ role: string; content: string }>): string {
  return messages
    .map((m) => `(${m.role}): ${m.content.replace(/\s+/g, " ").slice(0, 1500)}`)
    .join("\n");
}

export async function summariseSession(
  repo: AppRepo,
  sessionId: string,
  messages: Array<{ role: string; content: string }>,
): Promise<string | null> {
  const total = messages.length;
  const previous = parseSummary(await repo.getSummary(sessionId));
  const already = previous?.covered ?? 0;
  if (total - already < SUMMARY_AFTER - SUMMARY_KEEP + 8) return previous?.text ?? null;
  const target = total - SUMMARY_KEEP;
  const chunk = messages.slice(already, target);
  if (!chunk.length) return previous?.text ?? null;
  const prompt = `Summarise the part of a trading conversation below so that a later answer can rely on it. Keep every concrete fact: instruments, decisions, numbers the user stated about their account or preferences, what was analysed and what was concluded, open questions. Plain text, at most 220 words.${
    previous ? `\n\nSummary of the earlier part:\n${previous.text}` : ""
  }\n\nConversation to add:\n${transcriptLines(chunk).slice(0, 24_000)}`;
  try {
    const res = await geminiChatCompletion(
      [
        { role: "system", content: "You write precise, factual summaries." },
        { role: "user", content: prompt },
      ],
      [],
    );
    const text = (res.choices?.[0]?.message?.content ?? "").trim();
    if (!text) return previous?.text ?? null;
    await repo.setSummary(sessionId, JSON.stringify({ covered: target, text }));
    return text;
  } catch {
    return previous?.text ?? null;
  }
}
