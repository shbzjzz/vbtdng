import { geminiAnalyzeImage } from "../gemini.ts";
import { detectMarket } from "../market/detect.ts";
import { getQuote } from "../market/gateway.ts";
import { analyzeSymbol, type SignalCandidate } from "../signals/engine.ts";
import { describeTradePlan, tradePlanStatus } from "../signals/plan.ts";
import { TF_PARAMS } from "../signals/setups.ts";
import { normalizeEntity } from "./memory.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const IMAGE_PROMPT = `You read trading screenshots for a trading agent. Extract ONLY what is visible; never guess and never complete a missing value.
Classify the image: "positions" (a list of open positions), "chart" (a price chart), "portfolio" (account or portfolio overview), "order" (order ticket, pending orders or order history), "other", or "unreadable".
Return ONLY JSON in exactly this shape:
{
 "kind": "positions | chart | portfolio | order | other | unreadable",
 "summary": "one or two sentences saying what the screen shows, including the numbers that matter",
 "instrument": "the symbol on a chart or single-instrument screen, otherwise null",
 "timeframe": "the chart timeframe as 1m, 5m, 15m, 30m, 1h, 4h or 1d, otherwise null",
 "trend": "uptrend, downtrend, range, breakout, reversal, or null",
 "positions": [{"symbol": "as printed", "qty": number or null, "avgPrice": number or null, "lastPrice": number or null, "pnl": number or null, "pnlPct": number or null}],
 "levels": [{"price": number or null, "type": "support, resistance, stop, target or entry"}],
 "totals": {"balance": number or null, "equity": number or null, "floatingPnl": number or null},
 "unreadable": ["anything cut off or illegible"]
}
Write numbers as plain numbers without thousands separators (61200.5, not 61,200.50), percentages without the % sign (3.25, not +3.25%), losses as negative numbers, and null for anything that is not visible. "positions", "levels" and "unreadable" are [] when the image shows none.`;

function readNumber(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[,_\s]/g, "").replace(/^\+(?=[\d.])/, "");
  s = s.replace(/[^0-9.\-+eE].*$/, "");
  if (!s || !/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

function readQty(v: unknown): { qty: number | null; qtyText: string | null } {
  if (v == null) return { qty: null, qtyText: null };
  const text = String(v).trim();
  const n = typeof v === "number" ? v : readNumber(text.split(/\s+/)[0]);
  return { qty: n != null && n > 0 ? n : null, qtyText: text || null };
}

function canonicalSymbol(raw: string): string {
  const compact = raw.trim();
  if (!compact) return raw;
  const upper = compact.toUpperCase();
  const split = /^([A-Za-z]{3})[\s/._-]([A-Za-z]{3,5})$/.exec(compact);
  const forms = split ? [`${split[1]}${split[2]}`, `${split[1]}-${split[2]}`, compact] : [compact];
  for (const form of forms) {
    try {
      const d = detectMarket(form);
      const recognised = d.market !== "us" || d.canonical.toUpperCase() === form.toUpperCase();
      if (d?.canonical && d.market !== "global" && recognised) return d.canonical;
    } catch {
      // continue trying
    }
  }
  return upper;
}

function normaliseTimeframe(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  const m = /^(\d+)\s*(m|h|d|w)$/.exec(s) ?? (s.length === 1 ? ["", "1", s] : null);
  if (!m) return null;
  const tf = `${m[1] || "1"}${m[2]}`;
  return tf in TF_PARAMS ? tf : null;
}

export interface VisionPosition {
  raw: string;
  symbol: string;
  qtyText: string | null;
  qty: number | null;
  avgPrice: number | null;
  lastPrice: number | null;
  pnl: number | null;
  pnlPct: number | null;
  live: {
    price: number;
    source: string;
    lagSec: number | null;
    pnlVsAvg: number | null;
    pnlPctVsAvg: number | null;
  } | null;
  liveError: string | null;
}

export interface ImageAnalysis {
  kind: "positions" | "chart" | "portfolio" | "order" | "other" | "unreadable";
  summary: string;
  instrument: string | null;
  timeframe: string | null;
  trend: string | null;
  positions: VisionPosition[];
  levels: Array<{ price: number; type: string }>;
  totals: { balance: number | null; equity: number | null; floatingPnl: number | null };
  unreadable: string[];
  chart?: {
    symbol: string;
    timeframe: string;
    price: number | null;
    priceError: string | null;
    engine: ReturnType<typeof engineView> | null;
    engineError: string | null;
  };
}

function parseImageAnswer(text: string): ImageAnalysis {
  const empty: ImageAnalysis = {
    kind: "other",
    summary: "Image attached.",
    instrument: null,
    timeframe: null,
    trend: null,
    positions: [],
    levels: [],
    totals: { balance: null, equity: null, floatingPnl: null },
    unreadable: [],
  };
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start < 0) return { ...empty, summary: cleaned.slice(0, 600) || empty.summary };
  const end = cleaned.lastIndexOf("}");
  let v: Record<string, any>;
  try {
    v = JSON.parse(end > start ? cleaned.slice(start, end + 1) : cleaned.slice(start));
  } catch {
    return { ...empty, summary: cleaned.slice(0, 600) || empty.summary };
  }
  const kinds = new Set(["positions", "chart", "portfolio", "order", "other", "unreadable"]);
  const kind = (kinds.has(v.kind) ? v.kind : "other") as ImageAnalysis["kind"];
  const positions: VisionPosition[] = (Array.isArray(v.positions) ? v.positions : [])
    .map((p: any): VisionPosition | null => {
      const raw = String(p?.symbol ?? "").trim();
      if (!raw) return null;
      const canonical = canonicalSymbol(raw);
      const { qty, qtyText } = readQty(p?.qty);
      return {
        raw,
        symbol: canonical,
        qtyText,
        qty,
        avgPrice: readNumber(p?.avgPrice),
        lastPrice: readNumber(p?.lastPrice),
        pnl: readNumber(p?.pnl),
        pnlPct: readNumber(p?.pnlPct),
        live: null,
        liveError: null,
      };
    })
    .filter((p): p is VisionPosition => p !== null);
  const totalsRaw = v.totals ?? {};
  return {
    kind,
    summary:
      typeof v.summary === "string" && v.summary.trim()
        ? v.summary.trim().slice(0, 600)
        : empty.summary,
    instrument: v.instrument ? String(v.instrument).slice(0, 40) : null,
    timeframe: normaliseTimeframe(v.timeframe),
    trend: v.trend ? String(v.trend).slice(0, 30) : null,
    positions,
    levels: (Array.isArray(v.levels) ? v.levels : [])
      .map((l: any) => ({ price: readNumber(l?.price), type: String(l?.type ?? "level").slice(0, 30) }))
      .filter((l): l is { price: number; type: string } => l.price != null)
      .slice(0, 8),
    totals: {
      balance: readNumber(totalsRaw.balance),
      equity: readNumber(totalsRaw.equity),
      floatingPnl: readNumber(totalsRaw.floatingPnl),
    },
    unreadable: Array.isArray(v.unreadable) ? v.unreadable.map(String).slice(0, 8) : [],
  };
}

export function imageFromDataUrl(
  dataUrl: unknown,
): { dataUrl: string; mime: string; size: number } | { error: string } {
  if (typeof dataUrl !== "string") return { error: "image data missing" };
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif))(?:;[^,;]+)*;base64,([\s\S]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!m) return { error: "unsupported image: use PNG, JPEG, WebP, or GIF" };
  const rawMime = m[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const b64 = m[2].replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return { error: "invalid image encoding" };
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const size = Math.floor((b64.length * 3) / 4) - pad;
  if (size > MAX_IMAGE_BYTES) return { error: "image too large (10 MB maximum)" };
  if (size < 64) return { error: "image data is empty" };
  return { dataUrl: `data:${mime};base64,${b64}`, mime, size };
}

function engineView(c: SignalCandidate, now: number) {
  return {
    direction: c.direction,
    strength: c.strength,
    qualityScore: c.qualityScore,
    regime: c.regime,
    grade: c.grade,
    setupLabel: c.setupLabel,
    entry: c.entry,
    stopLoss: c.stopLoss,
    takeProfit: c.takeProfit,
    edgeR: c.edgeR,
    prob: c.prob,
    rationale: c.rationale,
    blockedBy: c.dataQuality?.blockedBy ?? null,
    entryWindow: c.tradePlan ? describeTradePlan(c.tradePlan, now) : null,
    windowStatus: c.tradePlan ? tradePlanStatus(c.tradePlan, now) : null,
  };
}

export async function analyzeAttachment(
  dataUrl: string,
  options: { now?: Date; withEngine?: boolean } = {},
): Promise<ImageAnalysis> {
  const now = options.now ?? new Date();
  let base: ImageAnalysis;
  try {
    base = parseImageAnswer(await geminiAnalyzeImage(dataUrl, IMAGE_PROMPT));
  } catch (e) {
    return {
      kind: "other",
      summary: "Pre-extraction unavailable; inspect the attached image directly.",
      instrument: null,
      timeframe: null,
      trend: null,
      positions: [],
      levels: [],
      totals: { balance: null, equity: null, floatingPnl: null },
      unreadable: [e instanceof Error ? e.message : "vision pre-read unavailable"],
    };
  }

  if (base.positions.length) {
    await Promise.all(
      base.positions.map(async (p) => {
        try {
          const q = await getQuote(p.symbol, { fresh: true });
          const isFxLot =
            (p.qtyText && /lot/i.test(p.qtyText)) ||
            (detectMarket(p.symbol).market === "forex" && p.qty != null && p.qty <= 50);
          const effUnits = p.qty != null ? (isFxLot ? p.qty * 100_000 : p.qty) : null;
          const pnlVsAvg =
            p.avgPrice != null && effUnits != null ? (q.price - p.avgPrice) * effUnits : null;
          const pnlPctVsAvg = p.avgPrice ? ((q.price - p.avgPrice) / p.avgPrice) * 100 : null;
          p.live = {
            price: q.price,
            source: q.source,
            lagSec: q.lagSec ?? null,
            pnlVsAvg,
            pnlPctVsAvg,
          };
        } catch (e) {
          p.liveError = e instanceof Error ? e.message : "no quote";
        }
      }),
    );
  }

  const chartSymbol = base.instrument ? canonicalSymbol(base.instrument) : null;
  if (base.kind === "chart" && chartSymbol && options.withEngine !== false) {
    const timeframe = base.timeframe ?? "1h";
    const chart: NonNullable<ImageAnalysis["chart"]> = {
      symbol: chartSymbol,
      timeframe,
      price: null,
      priceError: null,
      engine: null,
      engineError: null,
    };
    const [quote, cand] = await Promise.all([
      getQuote(chartSymbol, { fresh: true }).then(
        (q) => ({ price: q.price, error: null }),
        (e) => ({ price: null, error: e instanceof Error ? e.message : "no quote" }),
      ),
      analyzeSymbol(chartSymbol, { timeframe, now }).catch((e) => ({
        error: e instanceof Error ? e.message : "analysis failed",
      })),
    ]);
    chart.price = quote.price;
    chart.priceError = quote.error;
    if (cand && "error" in cand) chart.engineError = cand.error;
    else if (cand) chart.engine = engineView(cand, now.getTime());
    base.chart = chart;
  }

  return base;
}

const num2 = (v: number | null | undefined, d = 2) =>
  v == null || !Number.isFinite(v) ? "n/a" : v.toFixed(d);
const signed2 = (v: number | null | undefined, d = 2, suffix = "") =>
  v == null || !Number.isFinite(v) ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;

export function positionFacts(a: ImageAnalysis, date: string) {
  return a.positions
    .filter((p) => p.qty != null && p.avgPrice != null)
    .map((p) => {
      const entity = normalizeEntity(p.symbol);
      const unit = p.qtyText && /lot/i.test(p.qtyText) ? " lots" : "";
      return {
        kind: "position" as const,
        content: `Holds ${p.qty}${unit} ${p.symbol} at an average price of ${p.avgPrice}${
          p.live ? `, live price ${p.live.price}` : ""
        } (from a positions screenshot attached on ${date})`,
        entities: [entity],
      };
    });
}

export function formatImageForAgent(
  a: ImageAnalysis,
  index: number,
  name: string,
  opts: { includeSignalEngine?: boolean } = {},
): string {
  const includeSignalEngine = Boolean(opts.includeSignalEngine);
  const lines = [`### Attached image ${index}: ${name}`, `Type: ${a.kind}. ${a.summary}`];
  if (a.instrument) {
    lines.push(
      `Instrument shown: ${a.instrument}${a.timeframe ? ` on the ${a.timeframe} chart` : ""}${
        a.trend ? `, trend read from the chart: ${a.trend}` : ""
      }.`,
    );
  }
  for (const p of a.positions) {
    let line = `- ${p.raw} (resolved to ${p.symbol}): quantity ${p.qtyText ?? "not legible"}`;
    if (p.avgPrice != null) line += `, average price ${p.avgPrice}`;
    if (p.lastPrice != null) line += `, last price on the image ${p.lastPrice}`;
    if (p.pnl != null) {
      line += `, P&L shown ${signed2(p.pnl)}${p.pnlPct != null ? ` (${signed2(p.pnlPct)}%)` : ""}`;
    }
    if (p.live) {
      line += `. Live price now ${p.live.price} from ${p.live.source}`;
      if (p.live.pnlVsAvg != null) {
        line += ` -> P&L against the stated average ${signed2(p.live.pnlVsAvg)} (${signed2(p.live.pnlPctVsAvg)}%)`;
      }
    } else if (p.liveError) {
      line += `. No live quote available (${p.liveError})`;
    }
    lines.push(line);
  }
  if (a.levels.length) {
    lines.push(
      `Levels drawn or labelled on the chart: ${a.levels.map((l) => `${l.type} ${l.price}`).join(", ")}.`,
    );
  }
  const t = a.totals;
  if (t.balance != null || t.equity != null || t.floatingPnl != null) {
    lines.push(
      `Account totals shown: balance ${num2(t.balance)}, equity ${num2(t.equity)}, floating P&L ${signed2(t.floatingPnl)}.`,
    );
  }
  const c = a.chart;
  if (c) {
    lines.push(
      `Live check of the chart's instrument ${c.symbol}: ${
        c.price != null ? `price ${c.price} now` : `no live quote (${c.priceError})`
      }.`,
    );
    if (includeSignalEngine) {
      if (c.engine) {
        const e = c.engine;
        lines.push(
          e.direction === "neutral"
            ? `Signal engine on ${c.symbol} ${c.timeframe} right now: no tradeable setup${
                e.blockedBy ? ` (${e.blockedBy})` : ""
              }. ${e.rationale}`
            : `Signal engine on ${c.symbol} ${c.timeframe} right now: ${e.direction.toUpperCase()}, grade ${e.grade}, quality ${e.qualityScore}/100, ${e.setupLabel}, entry ${e.entry}, stop ${e.stopLoss}, target ${e.takeProfit}, expectancy ${signed2(e.edgeR, 2, "R")}, win probability ${
                e.prob != null ? `${Math.round(e.prob * 100)}%` : "n/a"
              }. ${e.entryWindow ?? ""}`,
        );
      } else {
        lines.push(`Signal engine could not analyse ${c.symbol}: ${c.engineError}`);
      }
    }
  }
  if (a.unreadable.length) lines.push(`Not legible in the image: ${a.unreadable.join("; ")}.`);
  return lines.join("\n");
}
