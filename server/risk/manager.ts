import { detectMarket } from "../market/detect.ts";
import { getQuote } from "../market/gateway.ts";
import type { RiskLimits } from "../types.ts";
import { buildFxConversionMeta, type FxConversionMeta } from "../../shared/fx-math.ts";

export const FOREX_LEVERAGE = 20;
const USD_LIKE = new Set(["USD", "USDT", "USDC", "BUSD", "FDUSD", "TUSD", "DAI"]);
const MINOR_UNITS: Record<string, { major: string; fraction: number }> = {
  GBX: { major: "GBP", fraction: 0.01 },
  ZAC: { major: "ZAR", fraction: 0.01 },
};
const FX_CODE = /^([A-Z]{6})(?:=X)?$/;

export type QuoteFetcher = (
  symbol: string,
  opts?: { fresh?: boolean },
) => Promise<{
  price: number;
  currency?: string | null;
  bid?: number | null;
  ask?: number | null;
  source?: string | null;
  asOf?: string | null;
  stale?: boolean | null;
  lagSec?: number | null;
}>;

let riskQuoteProvider: QuoteFetcher = (symbol, opts) => getQuote(symbol, opts);

export interface CachedFxRate {
  rate: number;
  source: string;
  fetchedAt: number;
  conversionPair: string;
  rawPrice?: number | null;
  rawSymbol?: string | null;
}

const fxRateCache = new Map<string, CachedFxRate>();
let fxRateFreshTtlMs = 5 * 60_000; // 5 minutes fresh window
let fxRateMaxStaleMs = 24 * 60 * 60_000; // 24 hours max stale fallback window

export function clearFxRateCache(): void {
  fxRateCache.clear();
}

export function seedFxRateCache(
  currency: string,
  entry: {
    rate: number;
    source: string;
    fetchedAt: number;
    conversionPair?: string;
    rawPrice?: number | null;
    rawSymbol?: string | null;
  },
): void {
  const c = currency.trim().toUpperCase();
  if (!c || !Number.isFinite(entry.rate) || !(entry.rate > 0)) return;
  fxRateCache.set(c, {
    rate: entry.rate,
    source: entry.source,
    fetchedAt: entry.fetchedAt,
    conversionPair: entry.conversionPair ?? `${c}/USD`,
    rawPrice: entry.rawPrice ?? null,
    rawSymbol: entry.rawSymbol ?? null,
  });
}

export function getFxRateCacheSnapshot(): Record<string, CachedFxRate> {
  return Object.fromEntries(fxRateCache.entries());
}

export function setFxRateTtlMs(freshMs: number, maxStaleMs?: number): void {
  if (Number.isFinite(freshMs) && freshMs > 0) fxRateFreshTtlMs = freshMs;
  if (maxStaleMs != null && Number.isFinite(maxStaleMs) && maxStaleMs >= fxRateFreshTtlMs) {
    fxRateMaxStaleMs = maxStaleMs;
  }
}

export function setRiskQuoteProvider(fn: QuoteFetcher): void {
  riskQuoteProvider = fn;
  fxRateCache.clear();
}

export function getRiskQuoteProvider(): QuoteFetcher {
  return riskQuoteProvider;
}

export function fxPair(symbol: string): { base: string; quote: string } | null {
  const m = FX_CODE.exec(symbol.trim().toUpperCase());
  return m && detectMarket(symbol).market === "forex"
    ? { base: m[1].slice(0, 3), quote: m[1].slice(3, 6) }
    : null;
}

export function pipSizeForSymbol(symbol: string): number {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes("JPY")) return 0.01;
  if (upper.startsWith("XAU") || upper.startsWith("XAG") || upper === "GC=F" || upper === "SI=F") {
    return 0.01;
  }
  if (fxPair(upper)) return 0.0001;
  return 0.01;
}

export interface UsdRateLookupResult {
  ok: boolean;
  rate: number | null;
  stale: boolean;
  source: string | null;
  timestamp: number | null;
  ageSec: number | null;
  conversionPair: string | null;
  rawPrice?: number | null;
  rawSymbol?: string | null;
  reason?: string;
}

export async function usdPerUnitDetailed(
  currency: string,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<UsdRateLookupResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const c = currency.trim().toUpperCase();
  if (!c || USD_LIKE.has(c)) {
    return {
      ok: true,
      rate: 1,
      stale: false,
      source: "exact_usd",
      timestamp: nowMs,
      ageSec: 0,
      conversionPair: null,
      rawPrice: 1,
      rawSymbol: null,
    };
  }
  const minor = MINOR_UNITS[c];
  if (minor) {
    const major = await usdPerUnitDetailed(minor.major, opts);
    if (!major.ok || major.rate == null || !Number.isFinite(major.rate) || !(major.rate > 0)) {
      return {
        ok: false,
        rate: null,
        stale: false,
        source: null,
        timestamp: null,
        ageSec: null,
        conversionPair: `${minor.major}/USD`,
        reason: major.reason ?? `Conversion rate ${minor.major}/USD unavailable for minor unit ${c}.`,
      };
    }
    return {
      ...major,
      rate: major.rate * minor.fraction,
      conversionPair: `${c}->${minor.major}/USD`,
    };
  }

  const conversionPair = `${c}/USD`;
  let staleProviderCandidate: UsdRateLookupResult | null = null;

  for (const symbol of [`${c}USD=X`, `USD${c}=X`]) {
    try {
      const q = await riskQuoteProvider(symbol);
      if (q && Number.isFinite(q.price) && q.price > 0) {
        const rate = symbol.startsWith("USD") ? 1 / q.price : q.price;
        if (Number.isFinite(rate) && rate > 0) {
          const parsedAsOf = q.asOf ? Date.parse(q.asOf) : NaN;
          const quoteTs = Number.isFinite(parsedAsOf) ? parsedAsOf : nowMs;
          const ageMs = Math.max(0, nowMs - quoteTs);
          const lagSec =
            q.lagSec != null && Number.isFinite(q.lagSec)
              ? Math.max(0, Math.round(q.lagSec))
              : Math.round(ageMs / 1000);
          const isStaleQuote =
            Boolean(q.stale) || ageMs > fxRateFreshTtlMs || lagSec * 1000 > fxRateFreshTtlMs;
          const source = q.source ?? "provider";

          if (!isStaleQuote) {
            fxRateCache.set(c, {
              rate,
              source,
              fetchedAt: quoteTs,
              conversionPair,
              rawPrice: q.price,
              rawSymbol: symbol,
            });
            return {
              ok: true,
              rate,
              stale: false,
              source,
              timestamp: quoteTs,
              ageSec: lagSec,
              conversionPair,
              rawPrice: q.price,
              rawSymbol: symbol,
            };
          }
          // Preserve stale quote candidate (do not overwrite fresher cache; only use if allowStale=true)
          if (!staleProviderCandidate && ageMs <= fxRateMaxStaleMs) {
            staleProviderCandidate = {
              ok: true,
              rate,
              stale: true,
              source,
              timestamp: quoteTs,
              ageSec: lagSec,
              conversionPair,
              rawPrice: q.price,
              rawSymbol: symbol,
              reason: `Conversion rate ${conversionPair} from ${source} is stale (${lagSec}s old).`,
            };
          }
        }
      }
    } catch {
      // try next symbol
    }
  }

  // Fallback to previously verified cached rate (fresh or stale)
  const cached = fxRateCache.get(c);
  if (cached && Number.isFinite(cached.rate) && cached.rate > 0) {
    const ageMs = Math.max(0, nowMs - cached.fetchedAt);
    const ageSec = Math.round(ageMs / 1000);
    if (ageMs <= fxRateFreshTtlMs) {
      return {
        ok: true,
        rate: cached.rate,
        stale: false,
        source: `cache:${cached.source}`,
        timestamp: cached.fetchedAt,
        ageSec,
        conversionPair: cached.conversionPair,
        rawPrice: cached.rawPrice ?? null,
        rawSymbol: cached.rawSymbol ?? null,
      };
    }
    if (opts.allowStale && ageMs <= fxRateMaxStaleMs) {
      return {
        ok: true,
        rate: cached.rate,
        stale: true,
        source: `cache:${cached.source}`,
        timestamp: cached.fetchedAt,
        ageSec,
        conversionPair: cached.conversionPair,
        rawPrice: cached.rawPrice ?? null,
        rawSymbol: cached.rawSymbol ?? null,
        reason: `Using stale cached ${cached.conversionPair} rate (${ageSec}s old); live quote unavailable.`,
      };
    }
  }

  if (opts.allowStale && staleProviderCandidate) {
    return staleProviderCandidate;
  }

  return {
    ok: false,
    rate: null,
    stale: false,
    source: null,
    timestamp: null,
    ageSec: null,
    conversionPair,
    rawPrice: null,
    rawSymbol: null,
    reason: staleProviderCandidate
      ? staleProviderCandidate.reason
      : `Required conversion rate ${conversionPair} (${c}USD=X / USD${c}=X) is unavailable.`,
  };
}

export async function usdPerUnit(
  currency: string,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<number | null> {
  const res = await usdPerUnitDetailed(currency, opts);
  return res.ok && res.rate != null ? res.rate : null;
}

export type ConversionResolution =
  | {
      exact: true;
      conv: number;
      stale: false;
      basis: "quote_is_usd" | "base_is_usd_inverse" | "external_fx_rate";
      conversionPair: string | null;
      source: string;
      timestamp: number;
      ageSec: number;
      rawPrice?: number | null;
      rawSymbol?: string | null;
    }
  | {
      exact: false;
      conv: number;
      stale: boolean;
      basis?: "external_fx_rate_stale";
      conversionPair?: string | null;
      missingPair: string;
      source?: string | null;
      timestamp?: number | null;
      ageSec?: number | null;
      rawPrice?: number | null;
      rawSymbol?: string | null;
      reason: string;
    };

export async function resolveFxConversionToUsd(
  pair: { base: string; quote: string },
  entryPrice: number,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<ConversionResolution> {
  const nowMs = opts.nowMs ?? Date.now();
  // Mathematically known exact conversions (no external lookup required):
  // 1) Quote currency IS USD (e.g. EURUSD, GBPUSD, AUDUSD) -> 1 quote unit = 1 USD
  if (pair.quote === "USD") {
    return {
      exact: true,
      conv: 1,
      stale: false,
      basis: "quote_is_usd",
      conversionPair: null,
      source: "exact_usd",
      timestamp: nowMs,
      ageSec: 0,
    };
  }
  // 2) Base currency IS USD (e.g. USDJPY, USDCAD, USDCHF) -> 1 quote unit = (1 / entryPrice) USD
  if (pair.base === "USD") {
    if (Number.isFinite(entryPrice) && entryPrice > 0) {
      return {
        exact: true,
        conv: 1 / entryPrice,
        stale: false,
        basis: "base_is_usd_inverse",
        conversionPair: null,
        source: "exact_inverse",
        timestamp: nowMs,
        ageSec: 0,
      };
    }
    return {
      exact: false,
      conv: 0,
      stale: false,
      missingPair: `USD/${pair.quote}`,
      reason: `Positive entry price required to compute inverse USD/${pair.quote} conversion.`,
    };
  }
  // 3) Cross-currency pair (e.g. EURGBP, GBPJPY, EURCHF): requires verified quoteCurrency/USD rate
  const conversionPair = `${pair.quote}/USD`;
  const lookup = await usdPerUnitDetailed(pair.quote, opts).catch(() => null);
  if (!lookup || !lookup.ok || lookup.rate == null || !Number.isFinite(lookup.rate) || !(lookup.rate > 0)) {
    return {
      exact: false,
      conv: 0,
      stale: false,
      missingPair: conversionPair,
      reason:
        lookup?.reason ??
        `Required live conversion rate ${conversionPair} (${pair.quote}USD=X / USD${pair.quote}=X) is unavailable.`,
    };
  }
  if (lookup.stale) {
    return {
      exact: false,
      conv: lookup.rate,
      stale: true,
      basis: "external_fx_rate_stale",
      conversionPair,
      missingPair: conversionPair,
      source: lookup.source,
      timestamp: lookup.timestamp,
      ageSec: lookup.ageSec,
      rawPrice: lookup.rawPrice ?? null,
      rawSymbol: lookup.rawSymbol ?? null,
      reason: lookup.reason ?? `Conversion rate ${conversionPair} is stale.`,
    };
  }
  return {
    exact: true,
    conv: lookup.rate,
    stale: false,
    basis: "external_fx_rate",
    conversionPair,
    source: lookup.source ?? "provider",
    timestamp: lookup.timestamp ?? nowMs,
    ageSec: lookup.ageSec ?? 0,
    rawPrice: lookup.rawPrice ?? null,
    rawSymbol: lookup.rawSymbol ?? null,
  };
}

export async function resolveInstrumentConversionToUsd(
  symbol: string,
  entryPrice: number,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<ConversionResolution> {
  const nowMs = opts.nowMs ?? Date.now();
  const pair = fxPair(symbol);
  if (pair) return resolveFxConversionToUsd(pair, entryPrice, opts);

  const detected = detectMarket(symbol);
  const inferredCurrency =
    detected.market === "hk"
      ? "HKD"
      : detected.market === "a_share"
        ? "CNY"
        : detected.market === "us" || detected.market === "crypto"
          ? "USD"
          : null;

  let currency: string | null = null;
  try {
    const q = await riskQuoteProvider(symbol);
    currency = q?.currency ? q.currency.trim().toUpperCase() : inferredCurrency;
  } catch {
    currency = inferredCurrency;
  }

  if (!currency) {
    return {
      exact: false,
      conv: 0,
      stale: false,
      missingPair: `${symbol}/USD`,
      reason: `Quote currency for ${symbol} could not be determined.`,
    };
  }

  if (USD_LIKE.has(currency)) {
    return {
      exact: true,
      conv: 1,
      stale: false,
      basis: "quote_is_usd",
      conversionPair: null,
      source: "exact_usd",
      timestamp: nowMs,
      ageSec: 0,
    };
  }

  const lookup = await usdPerUnitDetailed(currency, opts).catch(() => null);
  if (!lookup || !lookup.ok || lookup.rate == null || !Number.isFinite(lookup.rate) || !(lookup.rate > 0)) {
    return {
      exact: false,
      conv: 0,
      stale: false,
      missingPair: `${currency}/USD`,
      reason: lookup?.reason ?? `Required live conversion rate ${currency}/USD is unavailable.`,
    };
  }
  if (lookup.stale) {
    return {
      exact: false,
      conv: lookup.rate,
      stale: true,
      basis: "external_fx_rate_stale",
      conversionPair: lookup.conversionPair ?? `${currency}/USD`,
      missingPair: lookup.conversionPair ?? `${currency}/USD`,
      source: lookup.source,
      timestamp: lookup.timestamp,
      ageSec: lookup.ageSec,
      rawPrice: lookup.rawPrice ?? null,
      rawSymbol: lookup.rawSymbol ?? null,
      reason: lookup.reason ?? `Conversion rate ${currency}/USD is stale.`,
    };
  }
  return {
    exact: true,
    conv: lookup.rate,
    stale: false,
    basis: "external_fx_rate",
    conversionPair: lookup.conversionPair ?? `${currency}/USD`,
    source: lookup.source ?? "provider",
    timestamp: lookup.timestamp ?? nowMs,
    ageSec: lookup.ageSec ?? 0,
    rawPrice: lookup.rawPrice ?? null,
    rawSymbol: lookup.rawSymbol ?? null,
  };
}

/**
 * Resolves full USD conversion metadata (BOTH `quoteToUsd` for Risk/P&L and `baseToUsd` for Notional/Margin)
 * using live cross-currency rates and the shared `buildFxConversionMeta` helper.
 */
export async function resolveFxPairConversion(
  symbol: string,
  entryPrice: number,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<FxConversionMeta> {
  const canonical = detectMarket(symbol).canonical;
  const pair = fxPair(canonical);

  if (!pair) {
    const conv = await resolveInstrumentConversionToUsd(canonical, entryPrice, opts);
    const usableQuote =
      conv.exact || (opts.allowStale && conv.stale && conv.conv > 0) ? conv.conv : null;
    return buildFxConversionMeta({
      symbol: canonical,
      entryPrice,
      quoteToUsd: usableQuote,
      quoteRatePair: conv.rawSymbol ?? conv.conversionPair ?? null,
      quoteRateRaw: conv.rawPrice ?? null,
      stale: Boolean(conv.stale),
      reason: conv.exact ? null : conv.reason,
    });
  }

  if (pair.quote === "USD" || pair.base === "USD") {
    return buildFxConversionMeta({
      symbol: canonical,
      entryPrice,
    });
  }

  // Cross pair (e.g. AUDJPY, EURJPY, EURAUD, GBPCHF): resolve BOTH quote/USD and base/USD in parallel.
  const [quoteLookup, baseLookup] = await Promise.all([
    resolveFxConversionToUsd(pair, entryPrice, opts),
    usdPerUnitDetailed(pair.base, opts).catch(() => null),
  ]);

  const usableQuote =
    quoteLookup.exact || (opts.allowStale && quoteLookup.stale && quoteLookup.conv > 0)
      ? quoteLookup.conv
      : null;
  const rawUsableBase =
    baseLookup &&
    baseLookup.ok &&
    baseLookup.rate != null &&
    baseLookup.rate > 0 &&
    (!baseLookup.stale || opts.allowStale)
      ? baseLookup.rate
      : null;
  // Cross-pair no-arbitrage check: BASE/USD ≈ (BASE/QUOTE) × (QUOTE/USD).
  // Use direct base quote when consistent (within 5%), otherwise derive from entry × quoteToUsd.
  const derivedBase =
    usableQuote != null && usableQuote > 0 && Number.isFinite(entryPrice) && entryPrice > 0
      ? entryPrice * usableQuote
      : null;
  const baseMatchesTriangulation =
    rawUsableBase != null &&
    (derivedBase == null || Math.abs(rawUsableBase - derivedBase) / derivedBase <= 0.05);
  const usableBase = baseMatchesTriangulation ? rawUsableBase : derivedBase;

  return buildFxConversionMeta({
    symbol: canonical,
    entryPrice,
    quoteToUsd: usableQuote,
    baseToUsd: usableBase,
    quoteRatePair: quoteLookup.rawSymbol ?? quoteLookup.conversionPair ?? null,
    quoteRateRaw: quoteLookup.rawPrice ?? null,
    baseRatePair: baseMatchesTriangulation
      ? (baseLookup?.rawSymbol ?? baseLookup?.conversionPair ?? null)
      : null,
    baseRateRaw: baseMatchesTriangulation ? (baseLookup?.rawPrice ?? null) : null,
    stale: Boolean(quoteLookup.stale),
    reason: quoteLookup.exact ? null : quoteLookup.reason,
  });
}

export async function quoteToUsd(
  pair: { base: string; quote: string },
  price: number,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<number | null> {
  const resolved = await resolveFxConversionToUsd(pair, price, opts);
  return resolved.exact || (opts.allowStale && resolved.stale && resolved.conv > 0)
    ? resolved.conv
    : null;
}

export async function quoteCurrencyToUsd(
  symbol: string,
  price: number,
  opts: { allowStale?: boolean; nowMs?: number } = {},
): Promise<number | null> {
  const resolved = await resolveInstrumentConversionToUsd(symbol, price, opts);
  return resolved.exact || (opts.allowStale && resolved.stale && resolved.conv > 0)
    ? resolved.conv
    : null;
}

export interface PositionSizingInput {
  symbol: string;
  entry: number;
  stopLoss: number;
  takeProfit?: number | null;
  riskPct?: number;
  nav: number;
  cash: number;
  /** Max leverage cap applied when strict mode / exposure caps are enforced. */
  leverageLimit?: number;
  /** Actual broker margin leverage (e.g. 500 for 1:500 FX) used for required margin calculation. */
  marginLeverage?: number;
  /** Broker profile name shown beside leverage (e.g. "Onys Kapital Standard"). */
  brokerName?: string;
  /** Hard per-symbol exposure cap (% of equity). Pass null in MT5 Free (advisory) mode. */
  maxSymbolExposurePct?: number | null;
  /** Advisory per-symbol exposure threshold (% of equity) used in MT5 Free mode for warning display only. */
  advisoryMaxSymbolExposurePct?: number | null;
  riskMode?: "mt5_free" | "strict";
  existingSymbolNotionalUsd?: number | null;
  maxRiskPerTradePct?: number | null;
  side?: "buy" | "sell";
  /** Optional historical FX conversion metadata used by deterministic backtest replay (never falls back to live spot). */
  fxConversionOverride?: FxConversionMeta | null;
}

export interface PositionSizingResult {
  symbol: string;
  isForex: boolean;
  entry: number;
  stopLoss: number;
  stopDistance: number;
  pipSize: number;
  pipsToStop: number | null;
  pipValueUsdPerLot: number | null;
  convToUsd: number;
  quoteToUsd?: number;
  baseToUsd?: number;
  conversionRateLabel?: string;
  fxConversion?: FxConversionMeta;
  marginLeverage?: number;
  leverageSourceLabel?: string;
  exposureCapMode?: "strict" | "advisory";
  advisoryExposureExceeded?: boolean;
  exact: boolean;
  qty: number;
  lots: number | null;
  riskPctRequested: number;
  riskPctActual: number;
  riskAmountUsd: number;
  notionalUsd: number;
  marginRequiredUsd: number;
  exposurePctAfter: number;
  appliedCaps: string[];
  rrRatio: number | null;
  affordable: boolean;
  warnings: string[];
}

export async function calculatePositionSize(
  input: PositionSizingInput,
): Promise<PositionSizingResult> {
  const detected = detectMarket(input.symbol);
  const symbol = detected.canonical;
  const pair = fxPair(symbol);
  const pipSize = pipSizeForSymbol(symbol);
  const dist = Math.abs(input.entry - input.stopLoss);
  const riskPctRequested = Math.max(0.05, Math.min(100, input.riskPct ?? 1));
  const warnings: string[] = [];
  const appliedCaps: string[] = [];
  const existingNotionalUsd = Math.max(0, Number(input.existingSymbolNotionalUsd ?? 0) || 0);
  const exposureCapMode: "strict" | "advisory" =
    input.riskMode === "mt5_free" || (input.maxSymbolExposurePct == null && input.advisoryMaxSymbolExposurePct != null)
      ? "advisory"
      : "strict";

  const marginLev =
    input.marginLeverage != null && Number.isFinite(input.marginLeverage) && input.marginLeverage > 0
      ? input.marginLeverage
      : input.leverageLimit != null && Number.isFinite(input.leverageLimit) && input.leverageLimit > 0
        ? input.leverageLimit
        : pair
          ? FOREX_LEVERAGE
          : 1;
  const leverageSourceLabel = input.brokerName
    ? `1:${Math.round(marginLev)} · ${input.brokerName}`
    : `1:${Math.round(marginLev)}`;

  if (!(dist > 0) || !(input.entry > 0) || !(input.nav > 0)) {
    return {
      symbol,
      isForex: Boolean(pair),
      entry: input.entry,
      stopLoss: input.stopLoss,
      stopDistance: dist,
      pipSize,
      pipsToStop: null,
      pipValueUsdPerLot: null,
      convToUsd: 0,
      marginLeverage: marginLev,
      leverageSourceLabel,
      exposureCapMode,
      advisoryExposureExceeded: false,
      exact: false,
      qty: 0,
      lots: pair ? 0 : null,
      riskPctRequested,
      riskPctActual: 0,
      riskAmountUsd: 0,
      notionalUsd: 0,
      marginRequiredUsd: 0,
      exposurePctAfter: 0,
      appliedCaps: [],
      rrRatio: null,
      affordable: false,
      warnings: ["Provide positive entry, stop-loss (different from entry), and account equity."],
    };
  }

  const fxConversion =
    input.fxConversionOverride !== undefined && input.fxConversionOverride !== null
      ? input.fxConversionOverride
      : await resolveFxPairConversion(symbol, input.entry);

  if (!fxConversion.exact) {
    const pipsToStop = pair ? Math.round((dist / pipSize) * 10) / 10 : null;
    const rrRatio =
      input.takeProfit != null && Number.isFinite(input.takeProfit)
        ? Math.round((Math.abs(input.takeProfit - input.entry) / dist) * 100) / 100
        : null;
    const missingPair = pair ? `${pair.quote}/USD` : `${symbol}/USD`;
    return {
      symbol,
      isForex: Boolean(pair),
      entry: input.entry,
      stopLoss: input.stopLoss,
      stopDistance: dist,
      pipSize,
      pipsToStop,
      pipValueUsdPerLot: null,
      convToUsd: 0,
      quoteToUsd: 0,
      baseToUsd: 0,
      conversionRateLabel: fxConversion.conversionRateLabel,
      fxConversion,
      marginLeverage: marginLev,
      leverageSourceLabel,
      exposureCapMode,
      advisoryExposureExceeded: false,
      exact: false,
      qty: 0,
      lots: pair ? 0 : null,
      riskPctRequested,
      riskPctActual: 0,
      riskAmountUsd: 0,
      notionalUsd: 0,
      marginRequiredUsd: 0,
      exposurePctAfter:
        input.nav > 0 ? Math.round((existingNotionalUsd / input.nav) * 10000) / 100 : 0,
      appliedCaps: [],
      rrRatio,
      affordable: false,
      warnings: [
        `Exact USD conversion unavailable for ${missingPair} (${fxConversion.reason ?? "rate unavailable"}) Position sizing blocked (qty=0).`,
      ],
    };
  }

  const exact = true;
  const conv = fxConversion.quoteToUsd;
  const unitNotionalUsd = pair ? fxConversion.baseToUsd : input.entry * fxConversion.quoteToUsd;

  let effectiveRiskPct = riskPctRequested;
  if (
    input.maxRiskPerTradePct != null &&
    Number.isFinite(input.maxRiskPerTradePct) &&
    input.maxRiskPerTradePct > 0 &&
    effectiveRiskPct > input.maxRiskPerTradePct
  ) {
    effectiveRiskPct = input.maxRiskPerTradePct;
    appliedCaps.push(`Capped to ${input.maxRiskPerTradePct}% max risk per trade`);
  }

  const targetRiskUsd = input.nav * (effectiveRiskPct / 100);
  let qty = targetRiskUsd / (dist * conv);

  // Hard per-symbol exposure cap (Strict mode or explicit hard cap parameter)
  if (
    input.maxSymbolExposurePct != null &&
    Number.isFinite(input.maxSymbolExposurePct) &&
    input.maxSymbolExposurePct > 0 &&
    unitNotionalUsd > 0
  ) {
    const maxAllowedSymbolNotional = input.nav * (input.maxSymbolExposurePct / 100);
    const remainingNotional = Math.max(0, maxAllowedSymbolNotional - existingNotionalUsd);
    const maxQtyByExposure = remainingNotional / unitNotionalUsd;
    if (qty > maxQtyByExposure + 1e-9) {
      qty = maxQtyByExposure;
      const capMsg =
        remainingNotional <= 0
          ? `Symbol already at or above ${input.maxSymbolExposurePct}% max exposure cap`
          : `Capped to ${input.maxSymbolExposurePct}% max symbol exposure ($${maxAllowedSymbolNotional.toFixed(0)})`;
      appliedCaps.push(capMsg);
      warnings.push(capMsg);
    }
  }

  // Respect leverage / cash capacity
  const maxLev = input.leverageLimit ?? marginLev;
  if (unitNotionalUsd > 0) {
    const capacityLev = input.maxSymbolExposurePct != null ? maxLev : marginLev;
    const maxNotionalByLev = input.nav * capacityLev;
    if (qty * unitNotionalUsd > maxNotionalByLev) {
      qty = maxNotionalByLev / unitNotionalUsd;
      const msg = `Capped to ${Math.round(capacityLev)}x max leverage`;
      appliedCaps.push(msg);
      warnings.push(msg);
    }
    if (!pair && input.maxSymbolExposurePct != null && input.side !== "sell" && input.cash > 0) {
      // Leave tiny buffer for 4 bps fee+slippage
      const maxQtyByCash = (input.cash / 1.001) / unitNotionalUsd;
      if (qty > maxQtyByCash) {
        qty = maxQtyByCash;
        const msg = `Capped to available cash ($${input.cash.toFixed(2)})`;
        appliedCaps.push(msg);
        warnings.push(msg);
      }
    }
  }

  let lots: number | null = null;
  if (pair) {
    // Round down to micro-lots (0.01 lots = 1,000 units)
    lots = Math.max(0, Math.floor(qty / 1000 + 1e-9) / 100);
    qty = lots * 100_000;
    if (lots === 0) {
      warnings.push("Calculated size is below 0.01 lots (1,000 units) under current risk/exposure caps.");
    }
  } else if (detected.market === "a_share" || detected.market === "hk") {
    qty = Math.max(0, Math.floor(qty));
  } else if (detected.market === "us") {
    qty = Math.max(0, Math.floor(qty * 100) / 100);
  } else {
    qty = Math.max(0, Math.floor(qty * 10000) / 10000);
  }

  const riskAmountUsd = qty * dist * conv;
  const riskPctActual = input.nav > 0 ? (riskAmountUsd / input.nav) * 100 : 0;
  const notionalUsd = qty * unitNotionalUsd;
  const exposurePctAfter =
    input.nav > 0 ? ((existingNotionalUsd + notionalUsd) / input.nav) * 100 : 0;
  const marginRequiredUsd = pair
    ? notionalUsd / marginLev
    : marginLev > 1
      ? notionalUsd / marginLev
      : input.side === "sell"
        ? notionalUsd * 0.5
        : notionalUsd;

  let advisoryExposureExceeded = false;
  if (
    exposureCapMode === "advisory" &&
    input.advisoryMaxSymbolExposurePct != null &&
    Number.isFinite(input.advisoryMaxSymbolExposurePct) &&
    input.advisoryMaxSymbolExposurePct > 0 &&
    exposurePctAfter > input.advisoryMaxSymbolExposurePct + 0.05
  ) {
    advisoryExposureExceeded = true;
    warnings.push(
      `Advisory (MT5 Free Mode): projected ${symbol} exposure is ${exposurePctAfter.toFixed(1)}% of equity (vs ${input.advisoryMaxSymbolExposurePct}% advisory cap — not hard-blocked).`,
    );
  }

  const effectiveMarginBudget = Math.max(input.cash, input.nav);
  const affordable =
    qty > 0 &&
    (pair
      ? marginRequiredUsd <= effectiveMarginBudget
      : marginLev > 1
        ? marginRequiredUsd <= effectiveMarginBudget
        : input.side === "sell"
          ? notionalUsd <= input.nav * 4
          : notionalUsd <= input.cash);

  if (!affordable && qty > 0) {
    warnings.push(
      pair || marginLev > 1
        ? `Exceeds ${Math.round(marginLev)}x margin capacity ($${marginRequiredUsd.toFixed(2)} margin needed on $${notionalUsd.toFixed(0)} notional).`
        : `Exceeds available cash ($${notionalUsd.toFixed(2)} needed vs $${input.cash.toFixed(2)} cash).`,
    );
  }

  const pipsToStop = pair ? dist / pipSize : null;
  const pipValueUsdPerLot = pair ? 100_000 * pipSize * conv : null;
  const rrRatio =
    input.takeProfit != null && Number.isFinite(input.takeProfit)
      ? Math.abs(input.takeProfit - input.entry) / dist
      : null;

  return {
    symbol,
    isForex: Boolean(pair),
    entry: input.entry,
    stopLoss: input.stopLoss,
    stopDistance: dist,
    pipSize,
    pipsToStop: pipsToStop != null ? Math.round(pipsToStop * 10) / 10 : null,
    pipValueUsdPerLot:
      pipValueUsdPerLot != null ? Math.round(pipValueUsdPerLot * 100) / 100 : null,
    convToUsd: conv,
    quoteToUsd: fxConversion.quoteToUsd,
    baseToUsd: fxConversion.baseToUsd,
    conversionRateLabel: fxConversion.conversionRateLabel,
    fxConversion,
    marginLeverage: marginLev,
    leverageSourceLabel,
    exposureCapMode,
    advisoryExposureExceeded,
    exact,
    qty,
    lots,
    riskPctRequested,
    riskPctActual: Math.round(riskPctActual * 100) / 100,
    riskAmountUsd: Math.round(riskAmountUsd * 100) / 100,
    notionalUsd: Math.round(notionalUsd * 100) / 100,
    marginRequiredUsd: Math.round(marginRequiredUsd * 100) / 100,
    exposurePctAfter: Math.round(exposurePctAfter * 100) / 100,
    appliedCaps,
    rrRatio: rrRatio != null ? Math.round(rrRatio * 100) / 100 : null,
    affordable,
    warnings,
  };
}

export interface RiskSnapshotAccount {
  id: string;
  name: string;
  nav: number;
  equity?: number;
  cash: number;
  startingCash: number;
  realizedPnl: number;
  forexNotional: number;
  fxLeverage?: number;
  positions: Array<{
    symbol: string;
    market: string;
    qty: number;
    avgCost: number;
    lastPrice: number;
    marketValue: number;
    unrealizedPnl: number;
  }>;
}

export interface PreTradeRiskInput {
  limits: RiskLimits;
  snapshot: RiskSnapshotAccount;
  todayRealizedPnlUsd: number;
  peakNavUsd: number;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  convToUsd: number;
  stopLoss?: number | null;
  upcomingHighImpactEvent?: { currency: string; title: string; minutesTo: number } | null;
}

export interface PreTradeRiskResult {
  allowed: boolean;
  reasons: string[];
  warnings: string[];
  projectedRiskPct: number | null;
  projectedLeverage: number;
  projectedSymbolExposurePct: number;
}

export function checkPreTradeRisk(input: PreTradeRiskInput): PreTradeRiskResult {
  const { limits, snapshot, symbol, side, qty, price, convToUsd, stopLoss } = input;
  const reasons: string[] = [];
  const warnings: string[] = [];
  const nav = snapshot.nav;
  const pair = fxPair(symbol);
  const existingPos = snapshot.positions.find((p) => p.symbol === symbol);
  const existingQty = existingPos?.qty ?? 0;
  const signedDelta = side === "buy" ? qty : -qty;
  const newQty = existingQty + signedDelta;
  const isReducing = Math.abs(newQty) <= Math.abs(existingQty) + 1e-9;

  // Always allow closing or reducing an existing position cleanly
  if (isReducing && existingQty !== 0) {
    return {
      allowed: true,
      reasons: [],
      warnings: [],
      projectedRiskPct: null,
      projectedLeverage: nav > 0 ? snapshot.forexNotional / nav : 0,
      projectedSymbolExposurePct:
        nav > 0 ? ((Math.abs(newQty) * price * convToUsd) / nav) * 100 : 0,
    };
  }

  if (nav <= 0) {
    reasons.push("Account equity (NAV) must be positive before opening new risk.");
  }

  // 1. High-impact news block
  if (limits.blockDuringHighImpactNews && input.upcomingHighImpactEvent) {
    const ev = input.upcomingHighImpactEvent;
    reasons.push(
      `Blocked by high-impact news rule: ${ev.currency} ${ev.title} (${ev.minutesTo <= 0 ? "in progress" : `in ${ev.minutesTo}m`}).`,
    );
  }

  // 2. Daily loss limit (realized today + current floating P&L)
  const floatingPnl = snapshot.positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const dailyPnl = input.todayRealizedPnlUsd + floatingPnl;
  if (nav > 0 && dailyPnl < 0) {
    const dailyLossPct = (Math.abs(dailyPnl) / Math.max(snapshot.startingCash, nav)) * 100;
    if (dailyLossPct >= limits.maxDailyLossPct) {
      reasons.push(
        `Max daily loss limit reached (${dailyLossPct.toFixed(2)}% >= ${limits.maxDailyLossPct}% limit).`,
      );
    } else if (dailyLossPct >= limits.maxDailyLossPct * 0.8) {
      warnings.push(
        `Approaching daily loss limit (${dailyLossPct.toFixed(2)}% of ${limits.maxDailyLossPct}%).`,
      );
    }
  }

  // 3. Max drawdown from peak
  const peak = Math.max(input.peakNavUsd, snapshot.startingCash, nav);
  if (peak > 0 && nav < peak) {
    const ddPct = ((peak - nav) / peak) * 100;
    if (ddPct >= limits.maxDrawdownPct) {
      reasons.push(
        `Max account drawdown reached (${ddPct.toFixed(2)}% >= ${limits.maxDrawdownPct}% limit).`,
      );
    }
  }

  // 4. Max open positions (only when opening a brand new symbol)
  const openingNewSymbol = Math.abs(existingQty) < 1e-9 && Math.abs(newQty) > 1e-9;
  if (openingNewSymbol && snapshot.positions.length >= limits.maxOpenPositions) {
    reasons.push(
      `Max open positions limit reached (${snapshot.positions.length}/${limits.maxOpenPositions}).`,
    );
  }

  // 5. Max risk per trade (when stopLoss is provided)
  let projectedRiskPct: number | null = null;
  if (stopLoss != null && Number.isFinite(stopLoss) && stopLoss > 0 && nav > 0) {
    const riskUsd = Math.abs(price - stopLoss) * qty * convToUsd;
    projectedRiskPct = (riskUsd / nav) * 100;
    if (projectedRiskPct > limits.maxRiskPerTradePct + 0.05) {
      reasons.push(
        `Trade risk ${projectedRiskPct.toFixed(2)}% exceeds max risk per trade (${limits.maxRiskPerTradePct}%).`,
      );
    }
  }

  // 6. Symbol exposure % & leverage cap (enforced uniformly across FX and non-FX; basis = notional / equity)
  const newSymbolNotional = Math.abs(newQty) * price * convToUsd;
  const projectedSymbolExposurePct = nav > 0 ? (newSymbolNotional / nav) * 100 : 0;
  if (projectedSymbolExposurePct > limits.maxSymbolExposurePct + 0.05) {
    reasons.push(
      `Symbol exposure ${projectedSymbolExposurePct.toFixed(1)}% of equity (${pair ? "FX notional" : "position notional"}) exceeds max per-symbol limit (${limits.maxSymbolExposurePct}%).`,
    );
  }

  const totalNotional =
    snapshot.positions.reduce(
      (s, p) => s + (p.symbol === symbol ? 0 : p.marketValue),
      0,
    ) + newSymbolNotional;
  const projectedLeverage = nav > 0 ? totalNotional / nav : 0;
  if (projectedLeverage > limits.maxLeverage + 0.05) {
    reasons.push(
      `Projected leverage ${projectedLeverage.toFixed(2)}x exceeds max ${limits.maxLeverage}x limit.`,
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    warnings,
    projectedRiskPct:
      projectedRiskPct != null ? Math.round(projectedRiskPct * 100) / 100 : null,
    projectedLeverage: Math.round(projectedLeverage * 100) / 100,
    projectedSymbolExposurePct: Math.round(projectedSymbolExposurePct * 100) / 100,
  };
}

export interface RiskDashboardSummary {
  totalNav: number;
  totalCash: number;
  totalStartingCash: number;
  totalRealizedPnl: number;
  totalUnrealizedPnl: number;
  dailyPnlUsd: number;
  dailyPnlPct: number;
  peakNavUsd: number;
  drawdownPct: number;
  totalExposureUsd: number;
  forexNotionalUsd: number;
  marginUsedUsd: number;
  freeMarginUsd: number;
  marginLevelPct: number | null;
  marginStatus: "healthy" | "warning" | "stop_out";
  leverage: number;
  openPositionsCount: number;
  symbolExposure: Array<{
    symbol: string;
    market: string;
    qty: number;
    notionalUsd: number;
    exposurePct: number;
    unrealizedPnl: number;
    breached: boolean;
  }>;
  limits: RiskLimits;
  riskMode?: "mt5_free" | "strict";
  breaches: string[];
}

export function buildRiskDashboard(input: {
  accounts: RiskSnapshotAccount[];
  limits: RiskLimits;
  todayRealizedPnlUsd: number;
  peakNavUsd: number;
  riskMode?: "mt5_free" | "strict";
}): RiskDashboardSummary {
  const { accounts, limits, todayRealizedPnlUsd, peakNavUsd, riskMode } = input;
  // Use consistent account equity (equity ?? nav) everywhere so banners and position rows share ONE denominator.
  const totalNav = accounts.reduce((s, a) => s + (a.equity ?? a.nav), 0);
  const totalCash = accounts.reduce((s, a) => s + a.cash, 0);
  const totalStartingCash = accounts.reduce((s, a) => s + a.startingCash, 0);
  const totalRealizedPnl = accounts.reduce((s, a) => s + a.realizedPnl, 0);
  const allPositions = accounts.flatMap((a) => a.positions);
  const totalUnrealizedPnl = allPositions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const dailyPnlUsd = todayRealizedPnlUsd + totalUnrealizedPnl;
  const dailyBase = Math.max(totalStartingCash, totalNav, 1);
  const dailyPnlPct = (dailyPnlUsd / dailyBase) * 100;
  const peak = Math.max(peakNavUsd, totalStartingCash, totalNav);
  const drawdownPct = peak > totalNav && peak > 0 ? ((peak - totalNav) / peak) * 100 : 0;

  const forexNotionalUsd = accounts.reduce((s, a) => s + a.forexNotional, 0);
  const shortNotionalUsd = allPositions
    .filter((p) => !fxPair(p.symbol) && p.qty < 0)
    .reduce((s, p) => s + p.marketValue, 0);
  const totalExposureUsd = allPositions.reduce((s, p) => s + p.marketValue, 0);
  const fxMarginUsedUsd = accounts.reduce(
    (s, a) => s + a.forexNotional / (a.fxLeverage && a.fxLeverage > 0 ? a.fxLeverage : FOREX_LEVERAGE),
    0,
  );
  const marginUsedUsd = fxMarginUsedUsd + shortNotionalUsd * 0.5;
  const freeMarginUsd = Math.max(0, totalNav - marginUsedUsd);
  const marginLevelPct = marginUsedUsd > 0 ? (totalNav / marginUsedUsd) * 100 : null;
  const marginStatus: RiskDashboardSummary["marginStatus"] =
    marginLevelPct == null
      ? "healthy"
      : marginLevelPct <= 50
        ? "stop_out"
        : marginLevelPct <= 100
          ? "warning"
          : "healthy";

  const bySym = new Map<
    string,
    { symbol: string; market: string; qty: number; notionalUsd: number; unrealizedPnl: number }
  >();
  for (const p of allPositions) {
    const cur = bySym.get(p.symbol) ?? {
      symbol: p.symbol,
      market: p.market,
      qty: 0,
      notionalUsd: 0,
      unrealizedPnl: 0,
    };
    cur.qty += p.qty;
    cur.notionalUsd += p.marketValue;
    cur.unrealizedPnl += p.unrealizedPnl;
    bySym.set(p.symbol, cur);
  }
  const symbolExposure = [...bySym.values()]
    .map((x) => {
      const exposurePct = totalNav > 0 ? Math.round((x.notionalUsd / totalNav) * 1000) / 10 : 0;
      return {
        ...x,
        exposurePct,
        breached: exposurePct > limits.maxSymbolExposurePct + 0.05,
      };
    })
    .sort((a, b) => b.notionalUsd - a.notionalUsd);

  const leverage = totalNav > 0 ? totalExposureUsd / totalNav : 0;
  const modeSuffix =
    riskMode === "mt5_free"
      ? " (advisory only — MT5 Free Mode)"
      : riskMode === "strict"
        ? " (hard-blocked — Strict Mode)"
        : "";
  const breaches: string[] = [];
  if (dailyPnlPct <= -limits.maxDailyLossPct) {
    breaches.push(`Daily loss limit exceeded (${dailyPnlPct.toFixed(2)}%)${modeSuffix}`);
  }
  if (drawdownPct >= limits.maxDrawdownPct) {
    breaches.push(`Max drawdown limit exceeded (${drawdownPct.toFixed(2)}%)${modeSuffix}`);
  }
  if (allPositions.length > limits.maxOpenPositions) {
    breaches.push(`Open positions (${allPositions.length}) exceed max (${limits.maxOpenPositions})${modeSuffix}`);
  }
  if (leverage > limits.maxLeverage) {
    breaches.push(`Portfolio leverage (${leverage.toFixed(2)}x) exceeds max (${limits.maxLeverage}x)${modeSuffix}`);
  }
  for (const sym of symbolExposure) {
    if (sym.breached) {
      breaches.push(
        `Symbol concentration ${riskMode === "mt5_free" ? "advisory" : "breach"}: ${sym.symbol} is ${sym.exposurePct.toFixed(1)}% of equity vs ${limits.maxSymbolExposurePct}% cap${modeSuffix}`,
      );
    }
  }
  if (marginStatus === "warning") {
    breaches.push(`Margin Call warning: margin level ${marginLevelPct?.toFixed(1)}% (<100%)`);
  } else if (marginStatus === "stop_out") {
    breaches.push(`Stop-Out threshold breached: margin level ${marginLevelPct?.toFixed(1)}% (<50%)`);
  }

  return {
    totalNav: Math.round(totalNav * 100) / 100,
    totalCash: Math.round(totalCash * 100) / 100,
    totalStartingCash: Math.round(totalStartingCash * 100) / 100,
    totalRealizedPnl: Math.round(totalRealizedPnl * 100) / 100,
    totalUnrealizedPnl: Math.round(totalUnrealizedPnl * 100) / 100,
    dailyPnlUsd: Math.round(dailyPnlUsd * 100) / 100,
    dailyPnlPct: Math.round(dailyPnlPct * 100) / 100,
    peakNavUsd: Math.round(peak * 100) / 100,
    drawdownPct: Math.round(drawdownPct * 100) / 100,
    totalExposureUsd: Math.round(totalExposureUsd * 100) / 100,
    forexNotionalUsd: Math.round(forexNotionalUsd * 100) / 100,
    marginUsedUsd: Math.round(marginUsedUsd * 100) / 100,
    freeMarginUsd: Math.round(freeMarginUsd * 100) / 100,
    marginLevelPct: marginLevelPct != null ? Math.round(marginLevelPct * 10) / 10 : null,
    marginStatus,
    leverage: Math.round(leverage * 100) / 100,
    openPositionsCount: allPositions.length,
    symbolExposure,
    limits,
    riskMode,
    breaches,
  };
}

export const SMALL_ACCOUNT_DEFAULT_RISK_PCT = 1.0;
export const SMALL_ACCOUNT_WARN_RISK_PCT = 2.0;
export const POST_SL_REENTRY_MIN_NET_EDGE_R = 0.6;
export const POST_SL_REENTRY_ALLOWED_TIMEFRAMES = ["4h", "1d"] as const;

export interface CurrencyDirectionalLeg {
  currency: string;
  direction: "LONG" | "SHORT";
}

export function extractCurrencyDirectionalLegs(
  symbol: string,
  side: "buy" | "sell",
): CurrencyDirectionalLeg[] {
  const pair = fxPair(symbol);
  if (!pair) return [];
  if (side === "buy") {
    return [
      { currency: pair.base, direction: "LONG" },
      { currency: pair.quote, direction: "SHORT" },
    ];
  }
  return [
    { currency: pair.base, direction: "SHORT" },
    { currency: pair.quote, direction: "LONG" },
  ];
}

export interface CorrelatedExposureGroup {
  currency: string;
  direction: "LONG" | "SHORT";
  label: string;
  existingPositions: Array<{
    symbol: string;
    side: "buy" | "sell";
    riskUsd: number;
    estimatedRisk: boolean;
  }>;
  proposedSymbol: string;
  proposedSide: "buy" | "sell";
  proposedRiskUsd: number;
  combinedRiskUsd: number;
  combinedRiskPct: number;
}

export interface CurrencyCorrelationResult {
  hasOverlap: boolean;
  groups: CorrelatedExposureGroup[];
  maxCombinedRiskUsd: number;
  maxCombinedRiskPct: number;
  warning: string | null;
}

export function analyzeCurrencyCorrelationRisk(input: {
  openPositions: Array<{
    symbol: string;
    qty: number;
    avgCost: number;
    lastPrice?: number;
    marketValue?: number;
    stopLoss?: number | null;
    convToUsd?: number | null;
    riskUsd?: number | null;
  }>;
  proposed: {
    symbol: string;
    side: "buy" | "sell";
    qty: number;
    entryPrice: number;
    stopLoss?: number | null;
    convToUsd: number;
    riskUsd?: number | null;
  };
  equityUsd: number;
}): CurrencyCorrelationResult {
  const equity = Math.max(0, Number(input.equityUsd) || 0);
  const propCanonical = detectMarket(input.proposed.symbol).canonical;
  const propLegs = extractCurrencyDirectionalLegs(propCanonical, input.proposed.side);
  if (propLegs.length === 0) {
    return {
      hasOverlap: false,
      groups: [],
      maxCombinedRiskUsd: 0,
      maxCombinedRiskPct: 0,
      warning: null,
    };
  }

  const propRiskUsd =
    input.proposed.riskUsd != null && Number.isFinite(input.proposed.riskUsd) && input.proposed.riskUsd >= 0
      ? input.proposed.riskUsd
      : input.proposed.stopLoss != null &&
          Number.isFinite(input.proposed.stopLoss) &&
          input.proposed.stopLoss > 0
        ? Math.abs(input.proposed.entryPrice - input.proposed.stopLoss) *
          Math.abs(input.proposed.qty) *
          Math.max(0, input.proposed.convToUsd)
        : 0;

  const groups: CorrelatedExposureGroup[] = [];
  for (const leg of propLegs) {
    const overlapping: CorrelatedExposureGroup["existingPositions"] = [];
    for (const pos of input.openPositions) {
      if (!(Math.abs(pos.qty) > 1e-9)) continue;
      const posCanonical = detectMarket(pos.symbol).canonical;
      const posSide: "buy" | "sell" = pos.qty > 0 ? "buy" : "sell";
      // Closing an opposite-side position reduces exposure, not correlated addition
      if (posCanonical === propCanonical && posSide !== input.proposed.side) continue;
      const posLegs = extractCurrencyDirectionalLegs(posCanonical, posSide);
      const matchesLeg = posLegs.some(
        (pl) => pl.currency === leg.currency && pl.direction === leg.direction,
      );
      if (!matchesLeg) continue;

      let posRiskUsd = 0;
      let estimatedRisk = false;
      if (pos.riskUsd != null && Number.isFinite(pos.riskUsd) && pos.riskUsd > 0) {
        posRiskUsd = pos.riskUsd;
      } else if (
        pos.stopLoss != null &&
        Number.isFinite(pos.stopLoss) &&
        pos.stopLoss > 0 &&
        pos.avgCost > 0
      ) {
        const conv = pos.convToUsd && pos.convToUsd > 0 ? pos.convToUsd : 1;
        posRiskUsd = Math.abs(pos.avgCost - pos.stopLoss) * Math.abs(pos.qty) * conv;
      } else {
        // Fallback 1% notional proxy when an open position has no attached SL
        posRiskUsd = Math.max(0, Math.abs(pos.marketValue ?? 0) * 0.01);
        estimatedRisk = true;
      }
      overlapping.push({
        symbol: posCanonical,
        side: posSide,
        riskUsd: Math.round(posRiskUsd * 100) / 100,
        estimatedRisk,
      });
    }

    if (overlapping.length > 0) {
      const existingSum = overlapping.reduce((s, o) => s + o.riskUsd, 0);
      const combinedRiskUsd = Math.round((existingSum + propRiskUsd) * 100) / 100;
      const combinedRiskPct =
        equity > 0 ? Math.round((combinedRiskUsd / equity) * 10_000) / 100 : 0;
      groups.push({
        currency: leg.currency,
        direction: leg.direction,
        label: `${leg.direction} ${leg.currency}`,
        existingPositions: overlapping,
        proposedSymbol: propCanonical,
        proposedSide: input.proposed.side,
        proposedRiskUsd: Math.round(propRiskUsd * 100) / 100,
        combinedRiskUsd,
        combinedRiskPct,
      });
    }
  }

  if (groups.length === 0) {
    return {
      hasOverlap: false,
      groups: [],
      maxCombinedRiskUsd: Math.round(propRiskUsd * 100) / 100,
      maxCombinedRiskPct: equity > 0 ? Math.round((propRiskUsd / equity) * 10_000) / 100 : 0,
      warning: null,
    };
  }

  groups.sort((a, b) => b.combinedRiskUsd - a.combinedRiskUsd);
  const top = groups[0];
  const openDesc = top.existingPositions
    .map((p) => `${p.side.toUpperCase()} ${p.symbol} ($${p.riskUsd.toFixed(2)})`)
    .join(", ");
  const warning = `Currency correlation warning (${top.label}): ${input.proposed.side.toUpperCase()} ${propCanonical} ($${top.proposedRiskUsd.toFixed(2)}) overlaps with open ${openDesc} — combined correlated risk $${top.combinedRiskUsd.toFixed(2)} (${top.combinedRiskPct.toFixed(2)}% of $${equity.toFixed(2)} equity).`;

  return {
    hasOverlap: true,
    groups,
    maxCombinedRiskUsd: top.combinedRiskUsd,
    maxCombinedRiskPct: top.combinedRiskPct,
    warning,
  };
}

export interface RecentSlExitRecord {
  orderId?: string;
  symbol: string;
  direction: "buy" | "sell";
  closedAt: number;
  exitPrice?: number | null;
  exitReason?: string | null;
  rMultiple: number | null;
}

export interface SameDayPostSlReentryResult {
  blocked: boolean;
  sameDaySlCount: number;
  overrideQualified: boolean;
  requiredMinNetEdgeR: number;
  requiredTimeframes: readonly string[];
  reason: string | null;
  lastSlExit: RecentSlExitRecord | null;
}

export function checkSameDayPostSlReentry(input: {
  recentSlExitsToday: RecentSlExitRecord[];
  symbol: string;
  side: "buy" | "sell";
  netEdgeR?: number | null;
  pattern5yState?: string | null;
  timeframe?: string | null;
}): SameDayPostSlReentryResult {
  const canonical = detectMarket(input.symbol).canonical;
  const matching = input.recentSlExitsToday
    .filter(
      (e) =>
        detectMarket(e.symbol).canonical === canonical && e.direction === input.side,
    )
    .sort((a, b) => b.closedAt - a.closedAt);

  if (matching.length === 0) {
    return {
      blocked: false,
      sameDaySlCount: 0,
      overrideQualified: false,
      requiredMinNetEdgeR: POST_SL_REENTRY_MIN_NET_EDGE_R,
      requiredTimeframes: POST_SL_REENTRY_ALLOWED_TIMEFRAMES,
      reason: null,
      lastSlExit: null,
    };
  }

  const tf = (input.timeframe ?? "").toLowerCase();
  const tfAllowed = tf === "4h" || tf === "1d";
  const edgeOk =
    input.netEdgeR != null &&
    Number.isFinite(input.netEdgeR) &&
    input.netEdgeR >= POST_SL_REENTRY_MIN_NET_EDGE_R;
  const patternOk = input.pattern5yState === "confirmed";
  const overrideQualified = edgeOk && patternOk && tfAllowed;

  if (overrideQualified) {
    return {
      blocked: false,
      sameDaySlCount: matching.length,
      overrideQualified: true,
      requiredMinNetEdgeR: POST_SL_REENTRY_MIN_NET_EDGE_R,
      requiredTimeframes: POST_SL_REENTRY_ALLOWED_TIMEFRAMES,
      reason: `Same-day post-SL re-entry permitted by strict override (${input.side.toUpperCase()} ${canonical}: net edge +${(input.netEdgeR as number).toFixed(2)}R >= +${POST_SL_REENTRY_MIN_NET_EDGE_R.toFixed(2)}R and 5Y confirmed on ${tf.toUpperCase()}).`,
      lastSlExit: matching[0],
    };
  }

  const missing: string[] = [];
  if (!edgeOk) {
    missing.push(
      `net edge >= +${POST_SL_REENTRY_MIN_NET_EDGE_R.toFixed(2)}R (current: ${
        input.netEdgeR != null && Number.isFinite(input.netEdgeR)
          ? `${input.netEdgeR >= 0 ? "+" : ""}${input.netEdgeR.toFixed(2)}R`
          : "unavailable"
      })`,
    );
  }
  if (!patternOk) {
    missing.push(`5Y pattern confirmed (current: ${input.pattern5yState ?? "unavailable"})`);
  }
  if (!tfAllowed) {
    missing.push(`timeframe 4h or 1d (current: ${tf || "unspecified"})`);
  }

  return {
    blocked: true,
    sameDaySlCount: matching.length,
    overrideQualified: false,
    requiredMinNetEdgeR: POST_SL_REENTRY_MIN_NET_EDGE_R,
    requiredTimeframes: POST_SL_REENTRY_ALLOWED_TIMEFRAMES,
    reason: `Same-day re-entry blocked: ${input.side.toUpperCase()} ${canonical} already hit stop-loss today (${matching.length}x). Re-entry on the same day requires ${missing.join(" AND ")}.`,
    lastSlExit: matching[0],
  };
}

export interface SmallAccountPreTradeCheckResult {
  defaultRiskPct: number;
  warnThresholdPct: number;
  plannedRiskUsd: number | null;
  plannedRiskPct: number | null;
  highRiskWarning: string | null;
  reentryGuard: SameDayPostSlReentryResult;
  correlation: CurrencyCorrelationResult;
  blocked: boolean;
  warnings: string[];
}

export function evaluateSmallAccountPreTradeCheck(input: {
  equityUsd: number;
  openPositions: Array<{
    symbol: string;
    qty: number;
    avgCost: number;
    lastPrice?: number;
    marketValue?: number;
    stopLoss?: number | null;
    convToUsd?: number | null;
    riskUsd?: number | null;
  }>;
  recentSlExitsToday: RecentSlExitRecord[];
  proposed: {
    symbol: string;
    side: "buy" | "sell";
    qty: number;
    entryPrice: number;
    stopLoss?: number | null;
    convToUsd: number;
    riskPctOverride?: number | null;
  };
  signalContext?: {
    netEdgeR?: number | null;
    pattern5yState?: string | null;
    timeframe?: string | null;
  } | null;
}): SmallAccountPreTradeCheckResult {
  const equity = Math.max(0, Number(input.equityUsd) || 0);
  const hasSl =
    input.proposed.stopLoss != null &&
    Number.isFinite(input.proposed.stopLoss) &&
    input.proposed.stopLoss > 0 &&
    input.proposed.entryPrice > 0;
  const plannedRiskUsd = hasSl
    ? Math.round(
        Math.abs(input.proposed.entryPrice - (input.proposed.stopLoss as number)) *
          Math.abs(input.proposed.qty) *
          Math.max(0, input.proposed.convToUsd) *
          100,
      ) / 100
    : null;
  const plannedRiskPct =
    input.proposed.riskPctOverride != null && Number.isFinite(input.proposed.riskPctOverride)
      ? Math.round(input.proposed.riskPctOverride * 100) / 100
      : plannedRiskUsd != null && equity > 0
        ? Math.round((plannedRiskUsd / equity) * 10_000) / 100
        : null;

  const highRiskWarning =
    plannedRiskPct != null && plannedRiskPct > SMALL_ACCOUNT_WARN_RISK_PCT + 0.01
      ? `Small-account risk warning: planned trade risk ${plannedRiskPct.toFixed(2)}%${
          plannedRiskUsd != null ? ` ($${plannedRiskUsd.toFixed(2)})` : ""
        } exceeds ${SMALL_ACCOUNT_WARN_RISK_PCT.toFixed(0)}% guideline (default ${SMALL_ACCOUNT_DEFAULT_RISK_PCT.toFixed(0)}%).`
      : null;

  const reentryGuard = checkSameDayPostSlReentry({
    recentSlExitsToday: input.recentSlExitsToday,
    symbol: input.proposed.symbol,
    side: input.proposed.side,
    netEdgeR: input.signalContext?.netEdgeR ?? null,
    pattern5yState: input.signalContext?.pattern5yState ?? null,
    timeframe: input.signalContext?.timeframe ?? null,
  });

  const correlation = analyzeCurrencyCorrelationRisk({
    openPositions: input.openPositions,
    proposed: {
      ...input.proposed,
      riskUsd: plannedRiskUsd,
    },
    equityUsd: equity,
  });

  const warnings: string[] = [];
  if (highRiskWarning) warnings.push(highRiskWarning);
  if (correlation.warning) warnings.push(correlation.warning);
  if (reentryGuard.overrideQualified && reentryGuard.reason) warnings.push(reentryGuard.reason);

  return {
    defaultRiskPct: SMALL_ACCOUNT_DEFAULT_RISK_PCT,
    warnThresholdPct: SMALL_ACCOUNT_WARN_RISK_PCT,
    plannedRiskUsd,
    plannedRiskPct,
    highRiskWarning,
    reentryGuard,
    correlation,
    blocked: reentryGuard.blocked,
    warnings,
  };
}

