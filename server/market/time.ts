import type { MarketKind } from "../types.ts";

export const TZ = {
  shanghai: "Asia/Shanghai",
  hongkong: "Asia/Hong_Kong",
  newYork: "America/New_York",
  london: "Europe/London",
  tokyo: "Asia/Tokyo",
  sydney: "Australia/Sydney",
  utc: "UTC",
} as const;

export const INTERVAL_MINUTES: Record<string, number> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};

export function intervalMs(interval: string): number {
  return (INTERVAL_MINUTES[interval] ?? 1440) * 60_000;
}

export function priceDecimals(market: MarketKind | string, symbol = ""): number {
  const s = symbol.toUpperCase();
  if (market === "forex" || /^[A-Z]{6}(=X)?$/.test(s)) {
    if (s.includes("JPY") || s.startsWith("XAU") || s.startsWith("XAG")) return 3;
    return 5;
  }
  if (market === "crypto") return 4;
  return 2;
}

export function roundPrice(market: MarketKind | string, symbol: string, price: number): number {
  if (!Number.isFinite(price)) return 0;
  let d = priceDecimals(market, symbol);
  if (market === "crypto" && Math.abs(price) < 1) d = 6;
  if (market === "crypto" && Math.abs(price) >= 1000) d = 2;
  const f = 10 ** d;
  return Math.round(price * f) / f;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts = getFormatter(tz).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: parseInt(get("year"), 10),
    month: parseInt(get("month"), 10),
    day: parseInt(get("day"), 10),
    hour: parseInt(get("hour"), 10) % 24,
    minute: parseInt(get("minute"), 10),
    second: parseInt(get("second"), 10),
    weekday: Math.max(0, WEEKDAYS.indexOf(get("weekday"))),
  };
}

export function zonedToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  tz: string,
): number {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let result = target;
  for (let k = 0; k < 3; k++) {
    const p = zonedParts(new Date(result), tz);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (wall === target) return result;
    result = target - (wall - result);
  }
  return result;
}

export function beijingToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s = 0,
): number {
  return Date.UTC(y, mo - 1, d, h - 8, mi, s);
}

function minutesOfDay(p: ZonedParts): number {
  return p.hour * 60 + p.minute;
}

function exchangeTz(market: string): string | null {
  switch (market) {
    case "us":
      return TZ.newYork;
    case "a_share":
      return TZ.shanghai;
    case "hk":
      return TZ.hongkong;
    case "forex":
      return TZ.london;
    default:
      return null;
  }
}

export interface MarketClockInfo {
  market: string;
  open: boolean;
  phase: "open" | "closed" | "pre" | "post" | "lunch" | "unknown";
  label: string;
  localTime: string;
  timezone: string;
}

function buildClock(
  market: string,
  tz: string,
  p: ZonedParts,
  open: boolean,
  phase: MarketClockInfo["phase"],
  label: string,
): MarketClockInfo {
  return {
    market,
    open,
    phase,
    label,
    localTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
    timezone: tz,
  };
}

export function marketClock(market: string, now = new Date()): MarketClockInfo {
  if (market === "crypto") {
    const p = zonedParts(now, TZ.utc);
    return buildClock(market, TZ.utc, p, true, "open", "Crypto trades 24/7");
  }
  if (market === "forex") {
    const p = zonedParts(now, TZ.london);
    const m = minutesOfDay(p);
    const weekday = p.weekday;
    const closed =
      weekday === 6 ||
      (weekday === 0 && m < 22 * 60) ||
      (weekday === 5 && m >= 22 * 60);
    return buildClock(
      market,
      TZ.london,
      p,
      !closed,
      closed ? "closed" : "open",
      closed ? "FX market closed (weekend)" : "FX session open",
    );
  }
  const tz = exchangeTz(market);
  if (!tz) {
    const p = zonedParts(now, TZ.utc);
    return buildClock(market, TZ.utc, p, true, "unknown", "Session unknown for this exchange");
  }
  const p = zonedParts(now, tz);
  const m = minutesOfDay(p);
  const weekday = p.weekday;
  if (market === "us") {
    if (weekday === 0 || weekday === 6)
      return buildClock(market, tz, p, false, "closed", "US market closed (weekend)");
    if (m < 4 * 60)
      return buildClock(market, tz, p, false, "closed", "US pre-market starts 04:00 ET");
    if (m < 9 * 60 + 30)
      return buildClock(market, tz, p, false, "pre", "US pre-market");
    if (m < 16 * 60)
      return buildClock(market, tz, p, true, "open", "US regular session (09:30-16:00 ET)");
    if (m < 20 * 60)
      return buildClock(market, tz, p, false, "post", "US after-hours");
    return buildClock(market, tz, p, false, "closed", "US market closed");
  }
  if (market === "a_share") {
    if (weekday === 0 || weekday === 6)
      return buildClock(market, tz, p, false, "closed", "A-share market closed (weekend)");
    if (m >= 9 * 60 + 30 && m < 11 * 60 + 30)
      return buildClock(market, tz, p, true, "open", "A-share morning session");
    if (m >= 13 * 60 && m < 15 * 60)
      return buildClock(market, tz, p, true, "open", "A-share afternoon session");
    if (m >= 11 * 60 + 30 && m < 13 * 60)
      return buildClock(market, tz, p, false, "lunch", "A-share lunch break");
    return buildClock(
      market,
      tz,
      p,
      false,
      "closed",
      "A-share market closed (09:30-11:30, 13:00-15:00 CST)",
    );
  }
  if (market === "hk") {
    if (weekday === 0 || weekday === 6)
      return buildClock(market, tz, p, false, "closed", "HK market closed (weekend)");
    if (m >= 9 * 60 + 30 && m < 12 * 60)
      return buildClock(market, tz, p, true, "open", "HK morning session");
    if (m >= 13 * 60 && m < 16 * 60)
      return buildClock(market, tz, p, true, "open", "HK afternoon session");
    if (m >= 12 * 60 && m < 13 * 60)
      return buildClock(market, tz, p, false, "lunch", "HK lunch break");
    return buildClock(
      market,
      tz,
      p,
      false,
      "closed",
      "HK market closed (09:30-12:00, 13:00-16:00 HKT)",
    );
  }
  const open = weekday >= 1 && weekday <= 5 && m >= 8 * 60 && m < 18 * 60;
  return buildClock(
    market,
    tz,
    p,
    open,
    open ? "open" : "closed",
    open ? "Likely trading hours (exchange local)" : "Outside likely trading hours",
  );
}

export function nextMarketOpen(market: string, from: number): number | null {
  if (marketClock(market, new Date(from)).open) return from;
  const step = 30 * 60_000;
  for (let t = from + step; t <= from + 8 * 86_400_000; t += step) {
    if (!marketClock(market, new Date(t)).open) continue;
    let lo = t - step;
    let hi = t;
    while (hi - lo > 60_000) {
      const mid = Math.floor((lo + hi) / 120_000) * 60_000;
      if (marketClock(market, new Date(mid)).open) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  return null;
}

export function nextMarketClose(market: string, from: number): number | null {
  if (market === "crypto") return null;
  if (!marketClock(market, new Date(from)).open) return from;
  const step = 30 * 60_000;
  let prev = from;
  for (let t = from + step; t <= from + 8 * 86_400_000; t += step) {
    if (marketClock(market, new Date(t)).open) {
      prev = t;
      continue;
    }
    let lo = prev;
    let hi = t;
    while (hi - lo > 60_000) {
      const mid = Math.floor((lo + hi) / 120_000) * 60_000;
      if (marketClock(market, new Date(mid)).open) lo = mid;
      else hi = mid;
    }
    return hi;
  }
  return null;
}

export function fxSessions(now = new Date()) {
  const fxClock = marketClock("forex", now);
  const defs = [
    { name: "Sydney", tz: TZ.sydney, start: 7 * 60, end: 16 * 60, hoursUtc: "21:00-06:00 UTC" },
    { name: "Tokyo", tz: TZ.tokyo, start: 9 * 60, end: 18 * 60, hoursUtc: "00:00-09:00 UTC" },
    { name: "London", tz: TZ.london, start: 8 * 60, end: 17 * 60, hoursUtc: "08:00-17:00 UTC" },
    { name: "New York", tz: TZ.newYork, start: 8 * 60, end: 17 * 60, hoursUtc: "13:00-22:00 UTC" },
  ];
  return defs.map((d) => {
    const p = zonedParts(now, d.tz);
    const m = minutesOfDay(p);
    const weekday = p.weekday >= 1 && p.weekday <= 5;
    return {
      name: d.name,
      open: fxClock.open && weekday && m >= d.start && m < d.end,
      localTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
      hoursUtc: d.hoursUtc,
    };
  });
}

export interface MarketSessionSummary {
  asOf: string;
  fxOpen: boolean;
  fxSessions: ReturnType<typeof fxSessions>;
  openSessionNames: string[];
  label: string;
}

export function getMarketSessionSummary(now = new Date()): MarketSessionSummary {
  const fxClock = marketClock("forex", now);
  const sessions = fxSessions(now);
  const openSessionNames = sessions.filter((s) => s.open).map((s) => s.name);
  const label = !fxClock.open
    ? "Closed"
    : openSessionNames.length > 0
      ? openSessionNames.join(" + ")
      : "Between major FX sessions";
  return {
    asOf: now.toISOString(),
    fxOpen: fxClock.open,
    fxSessions: sessions,
    openSessionNames,
    label,
  };
}

export function fmtZoned(ts: number, tz: string = TZ.utc): string {
  const p = zonedParts(new Date(ts), tz);
  return `${WEEKDAYS[p.weekday]} ${String(p.day).padStart(2, "0")} ${MONTHS[p.month - 1]} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}
