import type { CandleBar, MarketKind, MarketQuote } from "../types.ts";
import {
  toBinanceSymbol,
  toBitstampPair,
  toCoinbasePair,
  toCoinGeckoId,
  toEastmoneySecid,
  toKrakenPair,
  toTencentSymbol,
  toYahooSymbol,
} from "./detect.ts";
import { fetchJson, isRateLimited } from "./http.ts";
import {
  beijingToUtc,
  INTERVAL_MINUTES,
  intervalMs,
  marketClock,
  TZ,
  zonedToUtc,
} from "./time.ts";

export interface HistoryOptions {
  interval?: string;
  bars?: number;
  days?: number;
  end?: string;
  fresh?: boolean;
}

export interface HistoryFetchOutput {
  bars: CandleBar[];
  currency: string;
  adjusted?: boolean;
}

export interface MarketSource {
  id: string;
  label: string;
  verifyOnly?: boolean;
  supports: (market: MarketKind) => boolean;
  supportsInterval?: (market: MarketKind, interval: string) => boolean;
  fetchHistory: (
    market: MarketKind,
    canonical: string,
    days: number,
    options?: HistoryOptions,
  ) => Promise<HistoryFetchOutput>;
  fetchQuote?: (market: MarketKind, canonical: string) => Promise<MarketQuote>;
}

function barDate(ts: number, interval: string): string {
  const d = new Date(ts);
  return interval === "1d"
    ? d.toISOString().slice(0, 10)
    : d.toISOString().slice(0, 16).replace("T", " ");
}

const BINANCE_INTERVALS: Record<string, string> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d",
};

export const binance: MarketSource = {
  id: "binance",
  label: "Binance Public API",
  supports: (m) => m === "crypto",
  async fetchHistory(market, canonical, days, options) {
    const sym = toBinanceSymbol(market, canonical);
    if (!sym) throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const bi = BINANCE_INTERVALS[interval] ?? "1d";
    const want =
      interval === "1d"
        ? Math.min(Math.max(days, 5), 2000)
        : Math.min(options?.bars ?? 400, 1000);
    type Kline = [number, string, string, string, string, string, number];
    let raw: Kline[] = [];
    if (interval === "1d" && want > 1000) {
      const page2 = await fetchJson<Kline[]>(
        `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${bi}&limit=1000`,
      );
      if (!Array.isArray(page2) || !page2.length) throw new Error("no data");
      const firstOpenTs = page2[0][0];
      const rem = Math.min(1000, want - page2.length);
      let page1: Kline[] = [];
      if (rem > 0 && firstOpenTs > 0) {
        page1 = await fetchJson<Kline[]>(
          `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${bi}&limit=${rem}&endTime=${firstOpenTs - 1}`,
        ).catch(() => []);
      }
      raw = [...(Array.isArray(page1) ? page1 : []), ...page2];
    } else {
      const data = await fetchJson<Kline[]>(
        `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${bi}&limit=${want}`,
      );
      if (!Array.isArray(data) || !data.length) throw new Error("no data");
      raw = data;
    }
    const now = Date.now();
    const bars: CandleBar[] = raw.map((k) => ({
      date: barDate(k[0], interval),
      ts: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]) || 0,
      partial: k[6] > now,
    }));
    return { bars, currency: "USDT", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const sym = toBinanceSymbol(market, canonical);
    if (!sym) throw new Error("unsupported market");
    const t24 = await fetchJson<{
      lastPrice: string;
      openPrice?: string;
      closeTime?: number;
      bidPrice?: string;
      askPrice?: string;
    }>(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`);
    const price = parseFloat(t24.lastPrice);
    const open = parseFloat(t24.openPrice ?? "") || price;
    const asOfTs = t24.closeTime || undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? ((price - open) / open) * 100 : 0,
      currency: "USDT",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "binance",
      bid: parseFloat(t24.bidPrice ?? "") || null,
      ask: parseFloat(t24.askPrice ?? "") || null,
      marketOpen: true,
      sessionLabel: "Crypto trades 24/7",
    };
  },
};

export const eastmoney: MarketSource = {
  id: "eastmoney",
  label: "Eastmoney",
  supports: (m) => m === "a_share" || m === "hk",
  supportsInterval: (_m, interval) => interval === "1d",
  async fetchHistory(market, canonical, days) {
    const secid = toEastmoneySecid(market, canonical);
    if (!secid) throw new Error("unsupported market");
    const data = await fetchJson<{ data?: { klines?: string[] } }>(
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
        `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57` +
        `&klt=101&fqt=1&end=20500101&lmt=${Math.min(Math.max(days, 20), 2000)}`,
    );
    const klines = data.data?.klines;
    if (!klines?.length) throw new Error("no data");
    const bars: CandleBar[] = klines.map((line) => {
      const [date, open, close, high, low, volume] = line.split(",");
      const [y, mo, d] = date.split("-").map((v) => parseInt(v, 10));
      const ts =
        market === "hk" ? beijingToUtc(y, mo, d, 16, 0) : beijingToUtc(y, mo, d, 15, 0);
      return {
        date,
        ts,
        open: parseFloat(open),
        close: parseFloat(close),
        high: parseFloat(high),
        low: parseFloat(low),
        volume: parseFloat(volume) || 0,
      };
    });
    const last = bars[bars.length - 1];
    if (
      last &&
      marketClock(market).open &&
      last.date === new Date().toISOString().slice(0, 10)
    ) {
      last.partial = true;
    }
    return { bars, currency: market === "hk" ? "HKD" : "CNY", adjusted: true };
  },
};

const notSupported = async (): Promise<HistoryFetchOutput> => {
  throw new Error("verification-only source");
};

export const coinbase: MarketSource = {
  id: "coinbase",
  label: "Coinbase",
  verifyOnly: true,
  supports: (m) => m === "crypto",
  fetchHistory: notSupported,
  async fetchQuote(market, canonical) {
    const pair = toCoinbasePair(market, canonical);
    if (!pair) throw new Error("unsupported");
    const data = await fetchJson<{ price?: string; time?: string; bid?: string; ask?: string }>(
      `https://api.exchange.coinbase.com/products/${pair}/ticker`,
    );
    const price = parseFloat(data.price ?? "");
    if (!Number.isFinite(price)) throw new Error("no price");
    const asOfTs = data.time ? Date.parse(data.time) || undefined : undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: 0,
      changePct: 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "coinbase",
      bid: parseFloat(data.bid ?? "") || null,
      ask: parseFloat(data.ask ?? "") || null,
      marketOpen: true,
      sessionLabel: "Crypto trades 24/7",
    };
  },
};

export const coingecko: MarketSource = {
  id: "coingecko",
  label: "CoinGecko",
  verifyOnly: true,
  supports: (m) => m === "crypto",
  fetchHistory: notSupported,
  async fetchQuote(market, canonical) {
    const id = toCoinGeckoId(market, canonical);
    if (!id) throw new Error("unsupported");
    const data = await fetchJson<Record<string, { usd?: number; last_updated_at?: number }>>(
      `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_last_updated_at=true`,
      { headers: { Accept: "application/json" } },
    );
    const entry = data[id];
    if (!entry?.usd) throw new Error("no price");
    const asOfTs = entry.last_updated_at ? entry.last_updated_at * 1000 : undefined;
    return {
      symbol: canonical,
      market,
      price: entry.usd,
      change: 0,
      changePct: 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "coingecko",
      marketOpen: true,
      sessionLabel: "Crypto trades 24/7",
    };
  },
};

export const bitstamp: MarketSource = {
  id: "bitstamp",
  label: "Bitstamp",
  verifyOnly: true,
  supports: (m) => m === "crypto",
  fetchHistory: notSupported,
  async fetchQuote(market, canonical) {
    const pair = toBitstampPair(market, canonical);
    if (!pair) throw new Error("unsupported");
    const data = await fetchJson<{
      last?: string;
      open_24?: string;
      timestamp?: string;
      bid?: string;
      ask?: string;
    }>(`https://www.bitstamp.net/api/v2/ticker/${pair}/`);
    const price = parseFloat(data.last ?? "");
    if (!Number.isFinite(price)) throw new Error("no price");
    const open = parseFloat(data.open_24 ?? "") || price;
    const asOfTs = data.timestamp ? parseInt(data.timestamp, 10) * 1000 : undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? ((price - open) / open) * 100 : 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "bitstamp",
      bid: parseFloat(data.bid ?? "") || null,
      ask: parseFloat(data.ask ?? "") || null,
      marketOpen: true,
      sessionLabel: "Crypto trades 24/7",
    };
  },
};

const KRAKEN_INTERVALS: Record<string, number> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
};

function firstKrakenValue<T>(
  env: { error?: string[]; result?: Record<string, T> },
  what: string,
): T {
  if (env.error?.length || !env.result) {
    throw new Error(`kraken ${what}: ${env.error?.join("; ") || "no result"}`);
  }
  const values = Object.values(env.result);
  if (!values.length) throw new Error(`kraken ${what}: empty`);
  return values[0];
}

export const kraken: MarketSource = {
  id: "kraken",
  label: "Kraken",
  supports: (m) => m === "forex",
  async fetchHistory(market, canonical, days, options) {
    const pair = toKrakenPair(market, canonical);
    if (!pair) throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const ki = KRAKEN_INTERVALS[interval];
    if (!ki) throw new Error(`kraken: no interval ${interval}`);
    const env = await fetchJson<{
      error?: string[];
      result?: Record<string, Array<[number, string, string, string, string, string, string]>>;
    }>(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${ki}`);
    const rows = firstKrakenValue(env, "ohlc");
    const now = Date.now();
    const bars: CandleBar[] = rows.map((r) => {
      const ts = r[0] * 1000;
      return {
        date: barDate(ts, interval),
        ts,
        open: parseFloat(r[1]),
        high: parseFloat(r[2]),
        low: parseFloat(r[3]),
        close: parseFloat(r[4]),
        volume: parseFloat(r[6]) || 0,
      };
    });
    const last = bars[bars.length - 1];
    if (last && (last.ts ?? 0) + intervalMs(interval) > now) last.partial = true;
    const want = options?.bars ?? (interval === "1d" ? days : 400);
    return { bars: bars.length > want ? bars.slice(-want) : bars, currency: "USD", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const pair = toKrakenPair(market, canonical);
    if (!pair) throw new Error("unsupported market");
    const [ticker, lastMinute] = await Promise.all([
      fetchJson<{
        error?: string[];
        result?: Record<string, { c: string[]; o: string; b: string[]; a: string[] }>;
      }>(`https://api.kraken.com/0/public/Ticker?pair=${pair}`),
      fetchJson<{
        error?: string[];
        result?: Record<string, Array<[number, ...unknown[]]>>;
      }>(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1`).catch(() => ({
        error: ["no ohlc"],
        result: undefined,
      })),
    ]);
    const t = firstKrakenValue(ticker, "ticker");
    const price = parseFloat(t.c[0]);
    const open = parseFloat(t.o) || price;
    const lastRow =
      lastMinute.result ? Object.values(lastMinute.result)[0]?.at(-1) : undefined;
    const asOfTs = lastRow ? Number(lastRow[0]) * 1000 + 60_000 : undefined;
    const clk = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? ((price - open) / open) * 100 : 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "kraken",
      bid: parseFloat(t.b[0]) || null,
      ask: parseFloat(t.a[0]) || null,
      marketOpen: clk.open,
      sessionLabel: clk.label,
    };
  },
};

const OKX_BARS: Record<string, string> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc",
};

function toOkxBars(rows: string[][], interval: string): CandleBar[] {
  return rows
    .map((r) => {
      const ts = parseInt(r[0], 10);
      return {
        date: barDate(ts, interval),
        ts,
        open: parseFloat(r[1]),
        high: parseFloat(r[2]),
        low: parseFloat(r[3]),
        close: parseFloat(r[4]),
        volume: parseFloat(r[5]) || 0,
        partial: r[8] === "0",
      };
    })
    .filter((b) => Number.isFinite(b.close));
}

export const okx: MarketSource = {
  id: "okx",
  label: "OKX Public API",
  supports: (m) => m === "crypto",
  async fetchHistory(_market, canonical, days, options) {
    const interval = options?.interval ?? "1d";
    const bar = OKX_BARS[interval] ?? "1Dutc";
    const want = Math.min(options?.bars ?? (interval === "1d" ? days : 400), 3000);
    const PAGE = 300;
    const first = await fetchJson<{ code: string; data?: string[][] }>(
      `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(canonical)}&bar=${bar}&limit=${Math.min(want, PAGE)}`,
    );
    if (first.code !== "0" || !first.data?.length) throw new Error(`okx code ${first.code}`);
    let rows = [...first.data];
    let pages = 1;
    while (rows.length < want && pages < 10) {
      const oldest = rows[rows.length - 1][0];
      await new Promise((r) => setTimeout(r, 250));
      let next: { code: string; data?: string[][] } | null = null;
      for (let attempt = 0; attempt < 2 && !next; attempt++) {
        try {
          next = await fetchJson<{ code: string; data?: string[][] }>(
            `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(canonical)}&bar=${bar}&limit=${PAGE}&after=${oldest}`,
          );
          if (next.code !== "0") {
            if (attempt === 0 && /429|50011|50013|50026/.test(next.code)) {
              next = null;
              await new Promise((r) => setTimeout(r, 700));
            } else {
              break;
            }
          }
        } catch {
          next = null;
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (!next || next.code !== "0" || !next.data?.length) break;
      rows = [...rows, ...next.data];
      pages++;
    }
    const bars = toOkxBars(rows.slice(0, want), interval).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
    const last = bars[bars.length - 1];
    if (last && last.ts != null) last.partial = last.ts + intervalMs(interval) > Date.now();
    return { bars, currency: "USDT", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const data = await fetchJson<{
      data?: Array<{
        last: string;
        open24h?: string;
        ts?: string;
        bidPx?: string;
        askPx?: string;
      }>;
    }>(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(canonical)}`);
    const t = data.data?.[0];
    if (!t) throw new Error("no ticker");
    const price = parseFloat(t.last);
    const open24 = parseFloat(t.open24h ?? "") || price;
    const asOfTs = parseInt(t.ts ?? "", 10) || undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open24,
      changePct: open24 ? ((price - open24) / open24) * 100 : 0,
      currency: "USDT",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "okx",
      bid: parseFloat(t.bidPx ?? "") || null,
      ask: parseFloat(t.askPx ?? "") || null,
      marketOpen: true,
      sessionLabel: "Crypto trades 24/7",
    };
  },
};

const TENCENT_MINUTES: Record<string, string> = {
  "1m": "m1",
  "5m": "m5",
  "15m": "m15",
  "30m": "m30",
  "1h": "m60",
};

function exchangeStampToUtc(raw: string, market: MarketKind): number {
  const y = parseInt(raw.slice(0, 4), 10);
  const mo = parseInt(raw.slice(4, 6), 10);
  const d = parseInt(raw.slice(6, 8), 10);
  const h = parseInt(raw.slice(8, 10), 10) || 0;
  const mi = parseInt(raw.slice(10, 12), 10) || 0;
  const s = parseInt(raw.slice(12, 14), 10) || 0;
  return market === "us"
    ? zonedToUtc(y, mo, d, h, mi, s, TZ.newYork)
    : beijingToUtc(y, mo, d, h, mi, s);
}

function dailyStampToUtc(raw: string, market: MarketKind): number {
  const y = parseInt(raw.slice(0, 4), 10);
  const mo = parseInt(raw.slice(4, 6), 10);
  const d = parseInt(raw.slice(6, 8), 10);
  if (market === "a_share") return beijingToUtc(y, mo, d, 15, 0);
  if (market === "hk") return beijingToUtc(y, mo, d, 16, 0);
  return zonedToUtc(y, mo, d, 16, 0, 0, TZ.newYork);
}

function quoteStampToUtc(raw: string, market: MarketKind): number | undefined {
  if (!raw) return undefined;
  if (/^\d{14}$/.test(raw)) return exchangeStampToUtc(raw, market);
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  return market === "us"
    ? zonedToUtc(+y, +mo, +d, +h, +mi, +s, TZ.newYork)
    : beijingToUtc(+y, +mo, +d, +h, +mi, +s);
}

async function fetchQuotesText(symbols: string[]): Promise<string> {
  const res = await fetch(`https://qt.gtimg.cn/q=${symbols.join(",")}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
      Accept: "*/*",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  try {
    return new TextDecoder("gbk").decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}

function parseQuoteFields(text: string, sym: string): string[] | null {
  const m = new RegExp(`v_${sym}="([^"]*)"`).exec(text);
  return m ? m[1].split("~") : null;
}

export const tencent: MarketSource = {
  id: "tencent",
  label: "Tencent Quotes",
  supports: (m) => m === "a_share" || m === "hk" || m === "us",
  supportsInterval: (m, interval) => m === "a_share" && interval !== "4h",
  async fetchHistory(market, canonical, days, options) {
    const sym = toTencentSymbol(market, canonical);
    if (!sym) throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const currency = market === "us" ? "USD" : market === "hk" ? "HKD" : "CNY";
    if (interval !== "1d") {
      const mcode = TENCENT_MINUTES[interval];
      if (!mcode) throw new Error(`tencent: no kline for ${interval}`);
      const count = Math.min(options?.bars ?? 400, 2000);
      const data = await fetchJson<{ data?: Record<string, Record<string, string[][]>> }>(
        `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${sym},${mcode},,${count}`,
      );
      const rows = data.data?.[sym]?.[mcode];
      if (!rows?.length) throw new Error("no data");
      const now = Date.now();
      const bars: CandleBar[] = rows.map((r) => {
        const ts = exchangeStampToUtc(r[0], market);
        return {
          date: barDate(ts, interval),
          ts,
          open: parseFloat(r[1]),
          close: parseFloat(r[2]),
          high: parseFloat(r[3]),
          low: parseFloat(r[4]),
          volume: parseFloat(r[5]) || 0,
        };
      });
      const last = bars[bars.length - 1];
      if (last && (last.ts ?? 0) + intervalMs(interval) > now) last.partial = true;
      return { bars, currency };
    }
    const data = await fetchJson<{
      data?: Record<string, { qfqday?: string[][]; day?: string[][] }>;
    }>(
      `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,${Math.min(Math.max(days, 20), 2000)},qfq`,
    );
    const node = data.data?.[sym];
    const rows = node?.qfqday ?? node?.day;
    if (!rows?.length) throw new Error("no data");
    const bars: CandleBar[] = rows.map((r) => {
      const ts = dailyStampToUtc(r[0], market);
      return {
        date: r[0].slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"),
        ts,
        open: parseFloat(r[1]),
        close: parseFloat(r[2]),
        high: parseFloat(r[3]),
        low: parseFloat(r[4]),
        volume: parseFloat(r[5]) || 0,
      };
    });
    const last = bars[bars.length - 1];
    if (
      last &&
      marketClock(market).open &&
      last.date === new Date().toISOString().slice(0, 10)
    ) {
      last.partial = true;
    }
    return { bars, currency, adjusted: true };
  },
  async fetchQuote(market, canonical) {
    const sym = toTencentSymbol(market, canonical);
    if (!sym) throw new Error("unsupported market");
    const text = await fetchQuotesText([sym]);
    const qt = parseQuoteFields(text, sym);
    if (!qt || qt.length < 35) throw new Error("no quote data");
    const price = parseFloat(qt[3]);
    const prev = parseFloat(qt[4]);
    if (!Number.isFinite(price) || price <= 0) throw new Error("invalid price");
    const asOfTs = quoteStampToUtc(qt[30], market);
    const clk = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - prev,
      changePct: prev ? ((price - prev) / prev) * 100 : 0,
      currency: market === "us" ? "USD" : market === "hk" ? "HKD" : "CNY",
      name: (qt[1] || "").replace(/\s/g, "") || qt[2],
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null,
      source: "tencent",
      marketOpen: clk.open,
      sessionLabel: clk.label,
    };
  },
};

const CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";

function intradayRanges(interval: string, bars: number, market: MarketKind): string[] {
  const hoursPerDay =
    market === "crypto"
      ? 24
      : market === "forex"
        ? 17
        : market === "a_share"
          ? 4
          : market === "hk"
            ? 5.5
            : 6.5;
  const daysNeeded = ((bars * (INTERVAL_MINUTES[interval] ?? 60)) / 60 / hoursPerDay) * 1.15;
  const table: Record<string, Array<[string, number]>> = {
    "1m": [["7d", 6], ["5d", 4], ["1d", 1]],
    "5m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "15m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "30m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "1h": [["2y", 660], ["1y", 330], ["6mo", 160], ["3mo", 80], ["1mo", 26], ["5d", 4]],
    "4h": [["5y", 1650], ["2y", 660], ["1y", 330], ["6mo", 160], ["3mo", 80], ["1mo", 26]],
  };
  const candidates = table[interval] ?? [["1mo", 26]];
  let first = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i][1] >= daysNeeded) {
      first = i;
      break;
    }
  }
  return candidates.slice(first).map(([range]) => range);
}

interface YahooChartResult {
  meta: {
    currency?: string;
    regularMarketPrice?: number;
    regularMarketDayPreviousClose?: number;
    previousClose?: number;
    chartPreviousClose?: number;
    regularMarketTime?: number;
    longName?: string;
    shortName?: string;
  };
  timestamp?: number[];
  indicators?: {
    quote?: Array<{
      open?: Array<number | null>;
      high?: Array<number | null>;
      low?: Array<number | null>;
      close?: Array<number | null>;
      volume?: Array<number | null>;
    }>;
  };
}

async function yahooChart(ysym: string, range: string, interval: string): Promise<YahooChartResult> {
  const data = await fetchJson<{
    chart?: { result?: YahooChartResult[] | null; error?: { description?: string } | null };
  }>(`${CHART_URL}/${encodeURIComponent(ysym)}?range=${range}&interval=${interval}&includePrePost=false`);
  const result = data?.chart?.result?.[0];
  if (!result || !result.meta) {
    throw new Error(data?.chart?.error?.description ?? `No market chart data returned for ${ysym}`);
  }
  return result;
}

export const yahoo: MarketSource = {
  id: "yahoo",
  label: "Yahoo Finance",
  supports: (m) => m !== "crypto",
  async fetchHistory(market, canonical, days, options) {
    const ysym = toYahooSymbol(market, canonical);
    const interval = options?.interval ?? "1d";
    const ranges =
      interval === "1d"
        ? [
            days <= 60
              ? "3mo"
              : days <= 200
                ? "1y"
                : days <= 500
                  ? "2y"
                  : days <= 1300
                    ? "5y"
                    : "10y",
          ]
        : intradayRanges(interval, options?.bars ?? 400, market);
    let result: YahooChartResult | null = null;
    let lastError: unknown = null;
    for (const range of ranges) {
      try {
        result = await yahooChart(ysym, range, interval);
        break;
      } catch (err) {
        lastError = err;
        if (isRateLimited(err)) throw err;
      }
    }
    if (!result) throw lastError instanceof Error ? lastError : new Error("no data");
    const ts = result.timestamp;
    const q = result.indicators?.quote?.[0];
    if (!ts || !q) throw new Error("no data");
    const now = Date.now();
    const bars: CandleBar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const close = q.close?.[i];
      if (close == null) continue;
      const barTs = ts[i] * 1000;
      bars.push({
        date: barDate(barTs, interval),
        ts: barTs,
        open: q.open?.[i] ?? close,
        high: q.high?.[i] ?? close,
        low: q.low?.[i] ?? close,
        close,
        volume: q.volume?.[i] ?? 0,
      });
    }
    if (!bars.length) throw new Error("empty series");
    const trimmed =
      options?.bars && bars.length > options.bars ? bars.slice(-options.bars) : bars;
    const last = trimmed[trimmed.length - 1];
    if (interval !== "1d") {
      if (last && (last.ts ?? 0) + intervalMs(interval) > now) last.partial = true;
    } else if (
      last &&
      market !== "global" &&
      marketClock(market).open &&
      last.date === new Date().toISOString().slice(0, 10)
    ) {
      last.partial = true;
    }
    return { bars: trimmed, currency: result.meta.currency ?? "USD", adjusted: interval === "1d" };
  },
  async fetchQuote(market, canonical) {
    const ysym = toYahooSymbol(market, canonical);
    const result = await yahooChart(ysym, "1d", "1d");
    const meta = result.meta;
    const price = meta.regularMarketPrice;
    if (price == null) throw new Error("no price");
    const prev =
      meta.regularMarketDayPreviousClose ?? meta.previousClose ?? meta.chartPreviousClose ?? price;
    const asOfTs = meta.regularMarketTime ? meta.regularMarketTime * 1000 : undefined;
    const lagSec = asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : null;
    const clk = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - prev,
      changePct: prev ? ((price - prev) / prev) * 100 : 0,
      currency: meta.currency ?? "USD",
      name: meta.longName ?? meta.shortName ?? ysym,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : null,
      asOfTs: asOfTs ?? null,
      lagSec,
      source: "yahoo",
      marketOpen: clk.open,
      sessionLabel: clk.label,
    };
  },
};

export const SOURCES: Record<string, MarketSource> = {
  yahoo,
  tencent,
  eastmoney,
  kraken,
  okx,
  binance,
  coinbase,
  coingecko,
  bitstamp,
};
