import { getHistory } from "../market/gateway.ts";
import { roundTripCost } from "./costs.ts";
import { computeContext, TF_PARAMS } from "./setups.ts";
import { poolUniverse } from "./universe.ts";
import {
  pooledKey,
  replayTrades,
  splitIndexOf,
  summarizePooled,
  type PooledStatsRecord,
  type ReplayTrade,
} from "./validate.ts";

const SETUPS = ["trend_pullback", "breakout", "mean_reversion", "momentum_shift"];
const DIRECTIONS: Array<1 | -1> = [1, -1];
const ATR_MULT = 1.5;
const MEMORY_TTL = 6 * 60 * 60_000;

let provider:
  | ((market: string, timeframe: string) => Promise<Map<string, PooledStatsRecord> | null>)
  | null = null;
const memory = new Map<string, { stats: Map<string, PooledStatsRecord>; expires: number }>();

export function setPooledStatsProvider(
  fn: (market: string, timeframe: string) => Promise<Map<string, PooledStatsRecord> | null>,
) {
  provider = fn;
}

export async function getPooledStats(
  market: string,
  timeframe: string,
): Promise<Map<string, PooledStatsRecord>> {
  const now = Date.now();
  const k = `${market}|${timeframe}`;
  const hit = memory.get(k);
  if (hit && hit.expires > now) return hit.stats;

  if (provider) {
    const stored = await provider(market, timeframe).catch(() => null);
    if (stored && stored.size) {
      memory.set(k, { stats: stored, expires: now + MEMORY_TTL });
      return stored;
    }
  }

  const computed = await computePooledStats(market, timeframe).catch(() => []);
  const map = new Map(computed.map((s) => [s.key, s]));
  if (map.size) memory.set(k, { stats: map, expires: now + MEMORY_TTL });
  return map;
}

export async function computePooledStats(
  market: string,
  timeframe: string,
  options?: { symbols?: string[]; atrMult?: number },
): Promise<PooledStatsRecord[]> {
  const params = TF_PARAMS[timeframe];
  if (!params) return [];
  const symbols = options?.symbols?.length ? options.symbols : poolUniverse(market);
  if (!symbols.length) return [];

  const atrMult = options?.atrMult ?? ATR_MULT;
  const costPct = roundTripCost(market);
  const pools = new Map<string, ReplayTrade[]>();
  let used = 0;
  const queue = [...symbols];

  const worker = async () => {
    while (queue.length) {
      const sym = queue.shift();
      if (!sym) break;
      try {
        const hist = await getHistory(sym, {
          interval: timeframe,
          bars: params.validationBars,
          days: Math.ceil(params.validationBars * 1.2),
        });
        const bars = hist.bars.filter((b) => !b.partial);
        if (bars.length < params.warmup + 200) continue;
        const ctx = computeContext(bars, params, { timeframe, market });
        const split = splitIndexOf(ctx);
        used++;
        for (const id of SETUPS) {
          for (const dir of DIRECTIONS) {
            const trades = replayTrades(
              ctx,
              id,
              dir,
              { rr: params.rr, atrMult, maxHold: params.maxHold, costPct },
              sym,
            );
            for (const t of trades) t.oos = t.entryIndex > split;
            const key = pooledKey(market, id, dir, timeframe, params.rr, atrMult);
            pools.set(key, [...(pools.get(key) ?? []), ...trades]);
          }
        }
      } catch {
        // skip symbol on transient data failure
      }
    }
  };

  await Promise.all([worker(), worker()]);
  const out: PooledStatsRecord[] = [];
  for (const [key, trades] of pools) {
    if (!trades.length) continue;
    const [m, id, d, tf, rr] = key.split("|");
    out.push(
      summarizePooled(
        trades,
        {
          market: m,
          setupId: id,
          dir: Number(d),
          timeframe: tf,
          rr: Number(rr),
          atrMult,
          maxHold: params.maxHold,
          costPct,
        },
        used,
      ),
    );
  }
  return out;
}
