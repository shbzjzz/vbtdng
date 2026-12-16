import type { MarketKind } from "../types.ts";
import { detectMarket } from "./detect.ts";
import { getChain, SOURCES, VERIFY_SOURCES } from "./gateway.ts";
import { marketClock } from "./time.ts";

const THRESHOLD_PCT: Record<MarketKind, number> = {
  forex: 0.35,
  us: 0.25,
  global: 0.35,
  a_share: 0.25,
  hk: 0.25,
  crypto: 0.45,
};

const STALE_SEC: Record<MarketKind, number> = {
  forex: 600,
  us: 240,
  global: 360,
  a_share: 240,
  hk: 240,
  crypto: 150,
};

export interface SourceVerificationCheck {
  source: string;
  label: string;
  price: number | null;
  asOf: string | null;
  asOfTs: number | null;
  fetchedAt: string;
  lagSec: number | null;
  stale: boolean;
  deviationPct: number | null;
  note?: string;
  error?: string;
  bid?: number | null;
  ask?: number | null;
  ms?: number;
}

export interface PriceVerificationResult {
  symbol: string;
  market: MarketKind;
  consensus: number | null;
  consensusAsOf: string | null;
  spreadPct: number | null;
  thresholdPct: number;
  status: "verified" | "single_source" | "divergent" | "no_data" | "market_closed";
  disagreementDetail?: string | null;
  freshSources: number;
  pricedSources: number;
  marketOpen: boolean;
  sessionLabel: string;
  sources: SourceVerificationCheck[];
  checkedAt: string;
}

export async function verifyPrice(rawSymbol: string): Promise<PriceVerificationResult> {
  const detected = detectMarket(rawSymbol);
  const ids = [...new Set([...getChain(detected.market), ...(VERIFY_SOURCES[detected.market] ?? [])])];
  const checkedAt = new Date().toISOString();
  const clock = marketClock(detected.market);
  const thresholdPct = THRESHOLD_PCT[detected.market];

  const checks: SourceVerificationCheck[] = await Promise.all(
    ids.map(async (id): Promise<SourceVerificationCheck> => {
      const base: SourceVerificationCheck = {
        source: id,
        label: SOURCES[id]?.label ?? id,
        price: null,
        asOf: null,
        asOfTs: null,
        fetchedAt: checkedAt,
        lagSec: null,
        stale: false,
        deviationPct: null,
      };
      const src = SOURCES[id];
      if (!src || !src.supports(detected.market) || !src.fetchQuote) {
        return { ...base, error: "unsupported" };
      }
      const started = Date.now();
      try {
        const q = await src.fetchQuote(detected.market, detected.canonical);
        const lagSec = q.asOfTs ? Math.max(0, Math.round((Date.now() - q.asOfTs) / 1000)) : null;
        const bid = q.bid ?? null;
        const ask = q.ask ?? null;
        const wideBook =
          bid != null && ask != null && (ask - bid) / ((ask + bid) / 2) > 0.005;
        const tooOld = lagSec != null && lagSec > STALE_SEC[detected.market];
        const stale = wideBook || !clock.open || lagSec == null || tooOld;
        const note = wideBook
          ? "illiquid book — excluded"
          : !clock.open
            ? lagSec != null
              ? `market closed (${lagSec >= 3600 ? `${Math.round(lagSec / 3600)}h` : `${Math.round(lagSec / 60)}m`} old)`
              : "market closed"
            : lagSec == null
              ? "no exchange timestamp"
              : tooOld
                ? `stale (${lagSec}s old)`
                : undefined;
        return {
          ...base,
          price: q.price,
          asOf: q.asOf ?? null,
          asOfTs: q.asOfTs ?? null,
          lagSec,
          stale,
          note,
          bid,
          ask,
          ms: Date.now() - started,
        };
      } catch (e) {
        return {
          ...base,
          error: e instanceof Error ? e.message.slice(0, 80) : "failed",
          ms: Date.now() - started,
        };
      }
    }),
  );

  const priced = checks.filter((c) => c.price != null);
  const liquidPriced = priced.filter((c) => c.note !== "illiquid book — excluded");
  const fresh = priced.filter((c) => !c.stale);
  if (!priced.length) {
    return {
      symbol: detected.canonical,
      market: detected.market,
      consensus: null,
      consensusAsOf: null,
      spreadPct: null,
      thresholdPct,
      status: "no_data",
      disagreementDetail: null,
      freshSources: 0,
      pricedSources: 0,
      marketOpen: clock.open,
      sessionLabel: clock.label,
      sources: checks,
      checkedAt,
    };
  }

  const pool = fresh.length ? fresh : liquidPriced.length ? liquidPriced : priced;
  const prices = pool.map((v) => v.price as number).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  let consensus: number;
  if (prices.length >= 3) {
    consensus = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  } else if (prices.length === 2) {
    const primary = pool.find((c) => c.source === getChain(detected.market)[0]);
    consensus = primary ? (primary.price as number) : (prices[0] + prices[1]) / 2;
  } else {
    consensus = prices[0];
  }

  const newest = [...pool].sort((a, b) => (b.asOfTs ?? 0) - (a.asOfTs ?? 0))[0];
  for (const v of priced) {
    v.deviationPct = consensus ? (((v.price as number) - consensus) / consensus) * 100 : 0;
  }
  const spreadPct =
    consensus && prices.length >= 2 ? ((prices[prices.length - 1] - prices[0]) / consensus) * 100 : null;
  const liquidPrices = liquidPriced.map((v) => v.price as number).sort((a, b) => a - b);
  const liquidSpreadPct =
    consensus && liquidPrices.length >= 2
      ? ((liquidPrices[liquidPrices.length - 1] - liquidPrices[0]) / consensus) * 100
      : spreadPct;

  // When >=2 fresh sources exist, judge spread strictly from fresh sources so stale/illiquid backups do not cause false divergence.
  const effectiveSpreadPct = fresh.length >= 2 ? spreadPct : liquidSpreadPct;
  const freshSources = fresh.length;
  const grossDivergence =
    fresh.length < 2 &&
    liquidSpreadPct != null &&
    liquidSpreadPct > Math.max(thresholdPct * 4, 2.0);

  let status: PriceVerificationResult["status"];
  if (!clock.open) status = grossDivergence ? "divergent" : "market_closed";
  else if (!freshSources && !grossDivergence) status = "no_data";
  else if (grossDivergence || (effectiveSpreadPct != null && effectiveSpreadPct > thresholdPct)) status = "divergent";
  else if (freshSources <= 1) status = "single_source";
  else status = "verified";

  let disagreementDetail: string | null = null;
  if (status === "divergent") {
    const compareList = fresh.length >= 2 ? fresh : liquidPriced.length >= 2 ? liquidPriced : priced;
    const summary = compareList
      .map((c) => `${c.label} ${Number(c.price).toPrecision(6)}`)
      .join(" vs ");
    disagreementDetail = `${summary} (spread ${(effectiveSpreadPct ?? 0).toFixed(2)}% > ${thresholdPct.toFixed(2)}% limit)`;
  }

  return {
    symbol: detected.canonical,
    market: detected.market,
    consensus,
    consensusAsOf: newest?.asOf ?? null,
    spreadPct: effectiveSpreadPct != null ? Math.round(effectiveSpreadPct * 1000) / 1000 : null,
    thresholdPct,
    status,
    disagreementDetail,
    freshSources,
    pricedSources: priced.length,
    marketOpen: clock.open,
    sessionLabel: clock.label,
    sources: checks,
    checkedAt,
  };
}
