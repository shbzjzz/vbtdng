import type { MarketKind } from "../types.ts";

export interface MarketCostSchedule {
  feeBps: number;
  slippageBps: number;
  spreadBps: number;
}

/**
 * Single shared trading cost & slippage model used by Signal Validation,
 * Deep MTF analysis, and the Backtest engine (BUG-20 / BUG-21).
 */
export const COST_MODEL_BY_MARKET: Record<MarketKind, MarketCostSchedule> = {
  forex: { feeBps: 0.4, slippageBps: 0.4, spreadBps: 0.8 },
  crypto: { feeBps: 6.0, slippageBps: 3.0, spreadBps: 4.0 },
  us: { feeBps: 1.0, slippageBps: 1.5, spreadBps: 1.5 },
  a_share: { feeBps: 5.0, slippageBps: 2.0, spreadBps: 3.0 },
  hk: { feeBps: 6.0, slippageBps: 2.0, spreadBps: 4.0 },
  global: { feeBps: 2.0, slippageBps: 2.5, spreadBps: 3.0 },
};

function scheduleRoundTripFraction(s: MarketCostSchedule): number {
  return (2 * (s.feeBps + s.slippageBps) + s.spreadBps) / 10_000;
}

export const ROUND_TRIP_COST: Record<MarketKind, number> = {
  forex: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.forex),
  crypto: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.crypto),
  us: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.us),
  a_share: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.a_share),
  hk: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.hk),
  global: scheduleRoundTripFraction(COST_MODEL_BY_MARKET.global),
};

export const MAX_COST_R = 0.15;

export function roundTripCost(market: string, spreadPct?: number | null): number {
  const base = ROUND_TRIP_COST[market as MarketKind] ?? 0.001;
  const live = spreadPct != null && spreadPct > 0 ? spreadPct / 100 + base * 0.35 : 0;
  return Math.max(base, live);
}

export function formatCostPct(costPct: number): string {
  const pctVal = costPct * 100;
  const bpsVal = costPct * 10_000;
  return `${pctVal.toFixed(pctVal < 0.1 ? 3 : 2)}% (${bpsVal.toFixed(1)} bps)`;
}
