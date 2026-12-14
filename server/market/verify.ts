import type { MarketKind } from "../types.ts";
import { detectMarket } from "./detect.ts";
import { getChain, SOURCES, VERIFY_SOURCES } from "./gateway.ts";
import { marketClock } from "./time.ts";

const THRESHOLD_PCT: Record<MarketKind, number> = {
  forex: 0.15,
  us: 0.2,
  global: 0.3,
  a_share: 0.2,
  hk: 0.2,
  crypto: 0.4,
};

const STALE_SEC: Record<MarketKind, number> = {
  forex: 180,
  us: 180,
  global: 300,
  a_share: 180,
  hk: 180,
  crypto: 120,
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
  status: "verified" | "single_source" | "divergent" | "no_data";
  freshSources: number;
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
        const stale =
          wideBook || (clock.open && (lagSec == null || lagSec > STALE_SEC[detected.market]));
        const note = wideBook
          ? "illiquid book — excluded"
          : lagSec == null
            ? "no exchange timestamp"
            : clock.open && lagSec > STALE_SEC[detected.market]
              ? "stale"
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
      freshSources: 0,
      marketOpen: clock.open,
      sessionLabel: clock.label,
      sources: checks,
      checkedAt,
    };
  }

  const pool = fresh.length ? fresh : priced;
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
  const spreadPct = consensus ? ((prices[prices.length - 1] - prices[0]) / consensus) * 100 : null;
  const allPrices = priced.map((v) => v.price as number).sort((a, b) => a - b);
  const allSpreadPct =
    consensus && allPrices.length >= 2
      ? ((allPrices[allPrices.length - 1] - allPrices[0]) / consensus) * 100
      : spreadPct;
  const reportedSpreadPct =
    allSpreadPct != null && (spreadPct == null || allSpreadPct > spreadPct)
      ? allSpreadPct
      : spreadPct;
  const freshSources = fresh.length;
  const grossDivergence =
    allSpreadPct != null && allSpreadPct > Math.max(thresholdPct * 3, 1.5);

  let status: PriceVerificationResult["status"];
  if (!freshSources && clock.open && !grossDivergence) status = "no_data";
  else if (grossDivergence || (spreadPct != null && spreadPct > thresholdPct)) status = "divergent";
  else if (freshSources <= 1 && clock.open) status = "single_source";
  else status = "verified";

  return {
    symbol: detected.canonical,
    market: detected.market,
    consensus,
    consensusAsOf: newest?.asOf ?? null,
    spreadPct: reportedSpreadPct != null ? Math.round(reportedSpreadPct * 1000) / 1000 : null,
    thresholdPct,
    status,
    freshSources,
    marketOpen: clock.open,
    sessionLabel: clock.label,
    sources: checks,
    checkedAt,
  };
}
