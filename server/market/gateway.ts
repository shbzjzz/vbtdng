import type { CandleBar, MarketKind, MarketQuote } from "../types.ts";
import { detectMarket } from "./detect.ts";
import { SOURCES, type HistoryOptions } from "./sources.ts";
export { SOURCES };
import { intervalMs } from "./time.ts";

export const DEFAULT_CHAINS: Record<MarketKind, string[]> = {
  a_share: ["tencent", "eastmoney", "yahoo"],
  hk: ["tencent", "eastmoney", "yahoo"],
  us: ["yahoo", "tencent"],
  crypto: ["okx", "binance"],
  global: ["yahoo"],
  forex: ["yahoo", "kraken"],
};

export const VERIFY_SOURCES: Record<MarketKind, string[]> = {
  a_share: [],
  hk: [],
  us: [],
  crypto: ["coinbase", "coingecko", "bitstamp"],
  global: [],
  forex: [],
};

let chainOverrides: Partial<Record<MarketKind, string[]>> = {};

export function setChainOverrides(overrides: Record<string, unknown>): void {
  chainOverrides = {};
  for (const [market, order] of Object.entries(overrides)) {
    const defaults = DEFAULT_CHAINS[market as MarketKind] ?? [];
    const valid =
      Array.isArray(order) &&
      order.length === defaults.length &&
      [...order].sort().join(",") === [...defaults].sort().join(",");
    if (valid) {
      chainOverrides[market as MarketKind] = order as string[];
    }
  }
}

export function getChain(market: MarketKind): string[] {
  return chainOverrides[market] ?? DEFAULT_CHAINS[market];
}

export interface HistoryAttempt {
  source: string;
  ok: boolean;
  bars?: number;
  ms: number;
  error?: string;
}

export interface HistoryResult {
  symbol: string;
  market: MarketKind;
  bars: CandleBar[];
  source: string;
  currency: string;
  adjusted: boolean;
  interval: string;
  attempts: HistoryAttempt[];
  fetchedAt: string;
  partial: boolean;
  lastBarTs: number | undefined;
  lastBarCloseTs: number | undefined;
  lagSec: number;
}

interface CacheEntry<T> {
  value: T;
  expires: number;
  hardExpires: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inflightHistory = new Map<string, Promise<HistoryResult>>();
const inflightQuote = new Map<string, Promise<MarketQuote>>();
const failedAt = new Map<string, number>();
const BREAKER_MS = 60_000;
const DEEP_BUDGET = 6;
const DEEP_BUDGET_WINDOW = 5 * 60_000;
const deepFetches: number[] = [];

function cacheGet<T>(key: string, allowStale = false): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  const now = Date.now();
  if (hit.expires > now) return hit.value as T;
  if (allowStale && hit.hardExpires > now) return hit.value as T;
  cache.delete(key);
  return undefined;
}

function cacheSet(key: string, value: unknown, ttlMs: number, hardTtlMs = ttlMs): void {
  const now = Date.now();
  cache.set(key, {
    value,
    expires: now + ttlMs,
    hardExpires: now + Math.max(hardTtlMs, ttlMs),
  });
  if (cache.size > 800) {
    for (const [k, v] of cache) {
      if (v.hardExpires < now) cache.delete(k);
    }
  }
}

function deepBudgetAvailable(): boolean {
  const now = Date.now();
  while (deepFetches.length && now - deepFetches[0] > DEEP_BUDGET_WINDOW) {
    deepFetches.shift();
  }
  return deepFetches.length < DEEP_BUDGET;
}

function markFailure(key: string): void {
  failedAt.set(key, Date.now());
}

function recentlyFailed(key: string): boolean {
  const at = failedAt.get(key);
  return at != null && Date.now() - at < BREAKER_MS;
}

const HISTORY_TTL: Record<string, number> = {
  "1m": 15_000,
  "5m": 45_000,
  "15m": 45_000,
  "30m": 45_000,
  "1h": 180_000,
  "4h": 180_000,
  "1d": 30 * 60_000,
};
const QUOTE_TTL = 20_000;

function trimToDays(bars: CandleBar[], days: number, end?: string): CandleBar[] {
  let sorted = [...bars].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  if (end) sorted = sorted.filter((b) => b.date.slice(0, 10) <= end);
  if (sorted.length > days) sorted = sorted.slice(sorted.length - days);
  return sorted;
}

export async function getHistory(
  rawSymbol: string,
  options?: HistoryOptions,
): Promise<HistoryResult> {
  const interval = options?.interval ?? "1d";
  const detected = detectMarket(rawSymbol);
  const intraday = interval !== "1d";
  const days = intraday ? 30 : Math.min(Math.max(options?.days ?? 365, 5), 2000);
  const barsWanted = options?.bars ?? (intraday ? 400 : days);
  const key = `hist:${detected.market}:${detected.canonical}:${days}:${interval}:${options?.end ?? ""}:${barsWanted}`;
  const deep = barsWanted >= 1000;

  if (!options?.fresh) {
    const cached = cacheGet<HistoryResult>(key);
    if (cached) return { ...cached, attempts: cached.attempts.map((a) => ({ ...a })) };
    const stale = deep ? cacheGet<HistoryResult>(key, true) : undefined;
    if (stale && !deepBudgetAvailable()) {
      return {
        ...stale,
        lagSec: Math.max(
          0,
          Math.round((Date.now() - (stale.lastBarCloseTs ?? Date.now())) / 1000),
        ),
        attempts: [
          ...stale.attempts,
          {
            source: stale.source,
            ok: true,
            bars: stale.bars.length,
            ms: 0,
            error: "served stale (refresh budget)",
          },
        ],
      };
    }
  }

  const inflightKey = options?.fresh ? `${key}:fresh` : key;
  const existing = inflightHistory.get(inflightKey);
  if (existing) return existing;

  const work = (async (): Promise<HistoryResult> => {
  if (deep) deepFetches.push(Date.now());
  const attempts: HistoryAttempt[] = [];

  let bestFallback: HistoryResult | null = null;
  for (const sourceId of getChain(detected.market)) {
    const source = SOURCES[sourceId];
    if (!source || !source.supports(detected.market)) continue;
    if (source.supportsInterval && !source.supportsInterval(detected.market, interval)) continue;
    const breakerKey = `${sourceId}:${detected.market}:${interval}`;
    if (recentlyFailed(breakerKey)) {
      attempts.push({ source: sourceId, ok: false, error: "circuit open (recent failure)", ms: 0 });
      continue;
    }
    const started = Date.now();
    try {
      const { bars, currency, adjusted } = await source.fetchHistory(
        detected.market,
        detected.canonical,
        days,
        { interval, bars: barsWanted },
      );
      const rawTrimmed = intraday
        ? bars.length > barsWanted
          ? [...bars].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)).slice(-barsWanted)
          : bars
        : trimToDays(bars, days, options?.end);
      const trimmed = stripTrailingFlatBars(rawTrimmed);
      if (!trimmed.length) throw new Error("no bars in range");
      const last = trimmed[trimmed.length - 1];
      const lastBarCloseTs = (last.ts ?? Date.now()) + intervalMs(interval);
      attempts.push({
        source: sourceId,
        ok: true,
        bars: trimmed.length,
        ms: Date.now() - started,
      });
      const result: HistoryResult = {
        symbol: detected.canonical,
        market: detected.market,
        bars: trimmed,
        source: sourceId,
        currency,
        adjusted: adjusted ?? (sourceId === "tencent" || sourceId === "eastmoney"),
        interval,
        attempts: attempts.map((a) => ({ ...a })),
        fetchedAt: new Date().toISOString(),
        partial: Boolean(last.partial),
        lastBarTs: last.ts,
        lastBarCloseTs,
        lagSec: Math.max(0, Math.round((Date.now() - lastBarCloseTs) / 1000)),
      };

      // For deep daily multi-year requests (e.g. 5Y crypto), if the first source returns
      // truncated history (< 70% of requested bars), check remaining sources and keep the deepest.
      if (interval === "1d" && deep && trimmed.length < Math.floor(barsWanted * 0.7)) {
        if (!bestFallback || trimmed.length > bestFallback.bars.length) {
          bestFallback = result;
        }
        continue;
      }

      const finalResult =
        bestFallback && bestFallback.bars.length > result.bars.length ? bestFallback : result;
      const untilClose = (finalResult.lastBarCloseTs ?? Date.now()) - Date.now() + 45_000;
      const ttl =
        barsWanted >= 1000
          ? Math.min(60 * 60_000, Math.max(20_000, untilClose))
          : (HISTORY_TTL[interval] ?? 60_000);
      cacheSet(key, finalResult, ttl, deep ? ttl + 90 * 60_000 : ttl);
      return finalResult;
    } catch (err) {
      markFailure(breakerKey);
      attempts.push({
        source: sourceId,
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 120) : "unknown error",
        ms: Date.now() - started,
      });
    }
  }

  if (bestFallback) {
    const ttl = Math.min(30 * 60_000, HISTORY_TTL[interval] ?? 60_000);
    cacheSet(key, bestFallback, ttl, ttl);
    return bestFallback;
  }

  const summary = attempts.map((a) => `${a.source}: ${a.ok ? "ok" : a.error}`).join("; ");
  throw Object.assign(
    new Error(`All ${detected.market} data sources failed for ${detected.canonical} (${summary})`),
    { attempts, market: detected.market },
  );
  })().finally(() => {
    inflightHistory.delete(inflightKey);
  });

  inflightHistory.set(inflightKey, work);
  return work;
}

export async function getQuote(
  rawSymbol: string,
  options?: { fresh?: boolean },
): Promise<MarketQuote> {
  const detected = detectMarket(rawSymbol);
  const key = `quote:${detected.market}:${detected.canonical}`;
  const staleLimitSec =
    detected.market === "crypto"
      ? 180
      : detected.market === "forex"
        ? 600
        : detected.market === "global"
          ? 360
          : 240;

  if (!options?.fresh) {
    const cached = cacheGet<MarketQuote>(key);
    if (cached) {
      const lagSec =
        cached.asOfTs != null
          ? Math.max(0, Math.round((Date.now() - cached.asOfTs) / 1000))
          : cached.lagSec ?? null;
      const isLaggedOpen =
        cached.marketOpen === true && lagSec != null && lagSec > staleLimitSec;
      return {
        ...cached,
        lagSec,
        cached: true,
        stale: Boolean(cached.stale) || isLaggedOpen,
        staleReason: isLaggedOpen
          ? `Quote is ${lagSec}s old (>${staleLimitSec}s limit, ${cached.source})`
          : cached.staleReason ?? null,
      };
    }
  }

  const inflightKey = options?.fresh ? `${key}:fresh` : key;
  const existing = inflightQuote.get(inflightKey);
  if (existing) return existing;

  const work = (async (): Promise<MarketQuote> => {
  let lastError = "no sources";
  for (const sourceId of getChain(detected.market)) {
    const source = SOURCES[sourceId];
    if (!source?.fetchQuote || !source.supports(detected.market)) continue;
    const breakerKey = `${sourceId}:${detected.market}:quote`;
    if (recentlyFailed(breakerKey)) {
      lastError = `${sourceId} circuit open`;
      continue;
    }
    try {
      const quote = await source.fetchQuote(detected.market, detected.canonical);
      const isLaggedOpen =
        quote.marketOpen === true && quote.lagSec != null && quote.lagSec > staleLimitSec;
      const enriched: MarketQuote = {
        ...quote,
        cached: false,
        fetchedAt: new Date().toISOString(),
        stale: Boolean(quote.stale) || isLaggedOpen,
        staleReason: isLaggedOpen
          ? `Live quote is ${quote.lagSec}s old (>${staleLimitSec}s limit, ${quote.source})`
          : quote.staleReason ?? null,
      };
      cacheSet(key, enriched, QUOTE_TTL);
      return enriched;
    } catch (err) {
      markFailure(breakerKey);
      lastError = err instanceof Error ? err.message : "unknown error";
    }
  }

  try {
    const hist = await getHistory(detected.canonical, {
      interval: detected.market === "crypto" ? "15m" : "1d",
      days: 10,
      bars: 2,
    });
    const last = hist.bars[hist.bars.length - 1];
    const prev = hist.bars[hist.bars.length - 2] ?? last;
    const asOfTs = last.ts ?? Date.now();
    const quote: MarketQuote = {
      symbol: detected.canonical,
      market: detected.market,
      price: last.close,
      change: last.close - prev.close,
      changePct: prev.close ? ((last.close - prev.close) / prev.close) * 100 : 0,
      currency: hist.currency,
      asOf: new Date(asOfTs).toISOString(),
      asOfTs,
      lagSec: Math.max(0, Math.round((Date.now() - asOfTs) / 1000)),
      source: `${hist.source} (bar close)`,
      stale: true,
      staleReason: `Live quote unavailable (${lastError}) — fell back to ${hist.source} bar close`,
    };
    cacheSet(key, quote, Math.min(QUOTE_TTL, 5_000));
    return quote;
  } catch {
    throw new Error(`Quote unavailable for ${detected.canonical}: ${lastError}`);
  }
  })().finally(() => {
    inflightQuote.delete(inflightKey);
  });

  inflightQuote.set(inflightKey, work);
  return work;
}

export async function getQuotesBatch(
  symbols: string[],
  options?: { fresh?: boolean },
): Promise<Array<{ symbol: string; quote: MarketQuote | null; error?: string }>> {
  return Promise.all(
    symbols.map(async (symbol) => {
      try {
        return { symbol, quote: await getQuote(symbol, options) };
      } catch (e) {
        return { symbol, quote: null, error: e instanceof Error ? e.message : "failed" };
      }
    }),
  );
}

export function stripTrailingFlatBars(bars: CandleBar[]): CandleBar[] {
  if (bars.length <= 1) return bars;
  let end = bars.length;
  while (end > 1) {
    const cur = bars[end - 1];
    const prev = bars[end - 2];
    const isFlatZeroVol =
      cur.open === cur.high &&
      cur.high === cur.low &&
      cur.low === cur.close &&
      (cur.volume ?? 0) === 0 &&
      Math.abs(cur.close - prev.close) <= Math.max(1e-9, Math.abs(prev.close) * 1e-7);
    if (!isFlatZeroVol) break;
    end--;
  }
  return end === bars.length ? bars : bars.slice(0, end);
}

export function isHistoryStale(result: { interval?: string; lagSec: number }): boolean {
  const mins = intervalMs(result.interval ?? "1d") / 60_000;
  return result.lagSec > Math.max(3 * 60, 2 * mins * 60);
}

export function gatewayStatus() {
  return (Object.keys(DEFAULT_CHAINS) as MarketKind[]).map((market) => ({
    market,
    chain: getChain(market),
    labels: Object.fromEntries(getChain(market).map((id) => [id, SOURCES[id]?.label ?? id])),
    verify: VERIFY_SOURCES[market] ?? [],
  }));
}

export function getMarketDataHealth(): {
  status: "healthy" | "degraded";
  providers: string[];
  degradedProviders: string[];
  cacheEntries: number;
} {
  const providers = Array.from(
    new Set(
      (Object.keys(DEFAULT_CHAINS) as MarketKind[]).flatMap((m) => getChain(m)),
    ),
  );
  const now = Date.now();
  const degraded = new Set<string>();
  for (const [key, ts] of failedAt.entries()) {
    if (now - ts < BREAKER_MS) {
      const provider = key.split(":")[0];
      if (provider && providers.includes(provider)) {
        degraded.add(provider);
      }
    }
  }
  const degradedProviders = Array.from(degraded);
  return {
    status: degradedProviders.length > 0 ? "degraded" : "healthy",
    providers,
    degradedProviders,
    cacheEntries: cache.size,
  };
}
