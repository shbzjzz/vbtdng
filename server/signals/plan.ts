import {
  fmtZoned,
  fxSessions,
  intervalMs,
  marketClock,
  nextMarketClose,
  nextMarketOpen,
} from "../market/time.ts";
import { calculatePositionSize, fxPair } from "../risk/manager.ts";

const VALIDITY_BARS: Record<string, number> = {
  "5m": 3,
  "15m": 3,
  "30m": 3,
  "1h": 2,
  "4h": 1,
  "1d": 1,
};
const EVENT_BLACKOUT_MS = 30 * 60_000;
const MIN = 60_000;
const ceilMinute = (t: number) => Math.ceil(t / MIN) * MIN;

function liquid(market: string, t: number): boolean {
  if (market !== "forex") return true;
  return fxSessions(new Date(t)).some(
    (s) => s.open && (s.name === "London" || s.name === "New York"),
  );
}

function firstInstant(from: number, to: number, ok: (t: number) => boolean): number | null {
  const step = 30 * MIN;
  for (let t = from; t <= to; t += step) {
    if (!ok(t)) continue;
    let lo = Math.max(from, t - step);
    let hi = t;
    while (hi - lo > MIN) {
      const mid = Math.floor((lo + hi) / (2 * MIN)) * MIN;
      if (ok(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  return null;
}

function sessionLabel(market: string, t: number): string {
  if (market === "forex") {
    const open = fxSessions(new Date(t))
      .filter((s) => s.open)
      .map((s) => s.name);
    return open.length ? `${open.join(" + ")} session` : "no major FX session (quiet hours)";
  }
  if (market === "crypto") {
    const h = new Date(t).getUTCHours();
    return h >= 13 && h < 20
      ? "US trading hours (busiest for crypto)"
      : h >= 7 && h < 13
        ? "European trading hours"
        : "Asian trading hours";
  }
  return marketClock(market, new Date(t)).label;
}

export interface TradePlan {
  earliest: number;
  recommended: number;
  latest: number;
  validityBars: number;
  barMinutes: number;
  marketOpen: boolean;
  session: string;
  blackouts: Array<{ from: number; to: number; reason: string }>;
  rule: string;
}

export function buildTradePlan(input: {
  market: string;
  timeframe: string;
  signalTs?: number | null;
  now: number;
  events?: Array<{ time: number; currency: string; title: string }>;
}): TradePlan {
  const { market, timeframe } = input;
  const barMs = intervalMs(timeframe);
  const validityBars = VALIDITY_BARS[timeframe] ?? 2;
  const now = Math.floor(input.now / MIN) * MIN;
  const anchor = input.signalTs ?? now;
  let rule = "as soon as the trigger bar has closed — the replayed entry is the next bar open";
  let earliest = ceilMinute(Math.max(anchor, now));
  let latest = anchor + validityBars * barMs;

  if (!marketClock(market, new Date(anchor)).open) {
    const open = nextMarketOpen(market, Math.max(anchor, now));
    if (open != null) {
      earliest = open;
      latest = open + validityBars * barMs;
      rule = "at the next session open — the market was closed when the signal formed";
    }
  }

  const close = nextMarketClose(market, earliest);
  if (close != null && close < latest) latest = close;

  const blackouts: Array<{ from: number; to: number; reason: string }> = [];
  for (const e of input.events ?? []) {
    if (!Number.isFinite(e.time)) continue;
    const from = e.time - EVENT_BLACKOUT_MS;
    const to = e.time + EVENT_BLACKOUT_MS;
    if (to <= earliest || from >= latest) continue;
    blackouts.push({ from, to, reason: `${e.currency} ${e.title}` });
  }
  blackouts.sort((a, b) => a.from - b.from);

  const first = blackouts[0];
  if (first) {
    if (first.from > earliest) latest = Math.min(latest, first.from);
    else {
      earliest = first.to;
      if (earliest > latest) latest = earliest;
      rule = "after the high-impact release has passed";
    }
  }

  let recommended = earliest;
  if (market === "forex" && !liquid(market, earliest)) {
    const liq = firstInstant(earliest, latest, (t) => liquid(market, t));
    if (liq != null) {
      recommended = liq;
      rule = "first liquid session (London or New York) inside the entry window";
    }
  }

  return {
    earliest,
    recommended,
    latest: Math.max(latest, earliest),
    validityBars,
    barMinutes: Math.round(barMs / MIN),
    marketOpen: marketClock(market, new Date(recommended)).open,
    session: sessionLabel(market, recommended),
    blackouts,
    rule,
  };
}

export function tradePlanStatus(plan: TradePlan, now: number): "pending" | "open" | "closing" | "expired" {
  if (now < plan.earliest) return "pending";
  if (now > plan.latest) return "expired";
  const lastQuarter = Math.max(5 * MIN, (plan.latest - plan.earliest) * 0.25);
  return now >= plan.latest - lastQuarter ? "closing" : "open";
}

const utc = (t: number) => `${fmtZoned(t)} UTC`;

function validZone(tz?: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function zoneLabel(zone: string): string {
  try {
    return (
      new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
        .formatToParts(new Date())
        .find((p) => p.type === "timeZoneName")?.value ?? zone
    );
  } catch {
    return zone;
  }
}

export function planTimes(plan: TradePlan, tz?: string) {
  const zone = validZone(tz) ? (tz as string) : "UTC";
  const at = (t: number) => ({ utc: utc(t), local: `${fmtZoned(t, zone)} ${zoneLabel(zone)}` });
  return {
    zone,
    zoneLabel: zoneLabel(zone),
    recommended: at(plan.recommended),
    latest: at(plan.latest),
  };
}

export function describeTradePlan(plan: TradePlan, now: number): string {
  const status = tradePlanStatus(plan, now);
  if (status === "expired") {
    return `Entry window closed ${utc(plan.latest)} — do not enter at the quoted level any more.`;
  }
  const head =
    status === "pending"
      ? `Enter at ${utc(plan.recommended)}`
      : `Enter at ${utc(plan.recommended)} (now)`;
  const bars = `${plan.validityBars} × ${plan.barMinutes}-min bar${
    plan.validityBars === 1 ? "" : "s"
  } after the trigger close`;
  const out = [
    `${head}; the order matches the computed entry until ${utc(plan.latest)} (${bars}). ${plan.session}.`,
  ];
  for (const b of plan.blackouts) {
    out.push(`Avoid ${utc(b.from)} – ${utc(b.to)} (${b.reason}).`);
  }
  return out.join(" ");
}

export async function positionSizing(input: {
  entry: number;
  stopLoss: number;
  symbol: string;
  riskPct?: number;
  accounts: Array<{ id: string; name: string; baseCurrency: string; nav: number; cash: number }>;
}) {
  const pair = fxPair(input.symbol);
  const out = [];
  for (const a of input.accounts) {
    const res = await calculatePositionSize({
      symbol: input.symbol,
      entry: input.entry,
      stopLoss: input.stopLoss,
      riskPct: input.riskPct ?? 1,
      nav: a.nav,
      cash: a.cash,
    });
    out.push({
      accountId: a.id,
      name: a.name,
      riskPct: res.riskPctActual,
      riskAmount: res.riskAmountUsd,
      qty: res.qty,
      lots: pair ? res.lots : null,
      notional: res.notionalUsd,
      affordable: res.affordable,
      exact: res.exact,
    });
  }
  return out;
}
