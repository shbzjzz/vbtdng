import { detectMarket } from "./detect.ts";
import { fetchJson, fetchText } from "./http.ts";

export interface SymbolSearchResult {
  symbol: string;
  display: string;
  name: string;
  exchange?: string;
  type?: string;
  market?: string;
  source: string;
}

const LOCAL_CATALOG: Array<SymbolSearchResult & { aliases: string[] }> = [
  { symbol: "GC=F", display: "GC=F", name: "Gold Futures (COMEX)", exchange: "COMEX", type: "Futures", market: "global", source: "catalog", aliases: ["gold", "xau", "xauusd", "gc=f", "bullion"] },
  { symbol: "SI=F", display: "SI=F", name: "Silver Futures (COMEX)", exchange: "COMEX", type: "Futures", market: "global", source: "catalog", aliases: ["silver", "xag", "xagusd", "si=f"] },
  { symbol: "CL=F", display: "CL=F", name: "WTI Crude Oil Futures", exchange: "NYMEX", type: "Futures", market: "global", source: "catalog", aliases: ["oil", "crude", "wti", "cl=f", "usoil"] },
  { symbol: "EURUSD=X", display: "EUR/USD", name: "Euro / US Dollar", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["eurusd", "eur/usd", "euro"] },
  { symbol: "GBPUSD=X", display: "GBP/USD", name: "British Pound / US Dollar", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["gbpusd", "gbp/usd", "cable", "pound"] },
  { symbol: "USDJPY=X", display: "USD/JPY", name: "US Dollar / Japanese Yen", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["usdjpy", "usd/jpy", "yen"] },
  { symbol: "AUDUSD=X", display: "AUD/USD", name: "Australian Dollar / US Dollar", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["audusd", "aud/usd", "aussie"] },
  { symbol: "USDCAD=X", display: "USD/CAD", name: "US Dollar / Canadian Dollar", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["usdcad", "usd/cad", "loonie"] },
  { symbol: "USDCHF=X", display: "USD/CHF", name: "US Dollar / Swiss Franc", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["usdchf", "usd/chf", "swissie"] },
  { symbol: "EURJPY=X", display: "EUR/JPY", name: "Euro / Japanese Yen", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["eurjpy", "eur/jpy"] },
  { symbol: "EURGBP=X", display: "EUR/GBP", name: "Euro / British Pound", exchange: "FX", type: "Forex", market: "forex", source: "catalog", aliases: ["eurgbp", "eur/gbp"] },
  { symbol: "BTC-USDT", display: "BTC-USDT", name: "Bitcoin / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["btc", "bitcoin", "btc-usdt", "btcusdt"] },
  { symbol: "ETH-USDT", display: "ETH-USDT", name: "Ethereum / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["eth", "ethereum", "eth-usdt", "ethusdt"] },
  { symbol: "SOL-USDT", display: "SOL-USDT", name: "Solana / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["sol", "solana", "sol-usdt", "solusdt"] },
  { symbol: "BNB-USDT", display: "BNB-USDT", name: "BNB / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["bnb", "binance", "bnb-usdt"] },
  { symbol: "XRP-USDT", display: "XRP-USDT", name: "XRP / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["xrp", "ripple", "xrp-usdt"] },
  { symbol: "ADA-USDT", display: "ADA-USDT", name: "Cardano / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["ada", "cardano", "ada-usdt"] },
  { symbol: "LINK-USDT", display: "LINK-USDT", name: "Chainlink / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["link", "chainlink", "link-usdt"] },
  { symbol: "SUI-USDT", display: "SUI-USDT", name: "Sui / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["sui", "sui-usdt"] },
  { symbol: "DOGE-USDT", display: "DOGE-USDT", name: "Dogecoin / Tether", exchange: "Crypto", type: "Crypto", market: "crypto", source: "catalog", aliases: ["doge", "dogecoin", "doge-usdt"] },
  { symbol: "AAPL", display: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["aapl", "apple"] },
  { symbol: "MSFT", display: "MSFT", name: "Microsoft Corporation", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["msft", "microsoft"] },
  { symbol: "NVDA", display: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["nvda", "nvidia"] },
  { symbol: "TSLA", display: "TSLA", name: "Tesla, Inc.", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["tsla", "tesla"] },
  { symbol: "AMZN", display: "AMZN", name: "Amazon.com, Inc.", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["amzn", "amazon"] },
  { symbol: "META", display: "META", name: "Meta Platforms, Inc.", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["meta", "facebook"] },
  { symbol: "GOOGL", display: "GOOGL", name: "Alphabet Inc.", exchange: "NASDAQ", type: "Equity", market: "us", source: "catalog", aliases: ["googl", "goog", "alphabet", "google"] },
  { symbol: "SPY", display: "SPY", name: "SPDR S&P 500 ETF Trust", exchange: "NYSEArca", type: "ETF", market: "us", source: "catalog", aliases: ["spy", "s&p", "sp500"] },
  { symbol: "QQQ", display: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", type: "ETF", market: "us", source: "catalog", aliases: ["qqq", "nasdaq"] },
  { symbol: "^GSPC", display: "^GSPC", name: "S&P 500 Index", exchange: "INDEX", type: "Index", market: "global", source: "catalog", aliases: ["^gspc", "spx", "s&p 500"] },
  { symbol: "^NDX", display: "^NDX", name: "Nasdaq 100 Index", exchange: "INDEX", type: "Index", market: "global", source: "catalog", aliases: ["^ndx", "ndx", "nasdaq 100"] },
];

const searchCache = new Map<string, { at: number; results: SymbolSearchResult[] }>();
const SEARCH_CACHE_TTL = 5 * 60_000;

function parseSmartbox(raw: string): SymbolSearchResult[] {
  const out: SymbolSearchResult[] = [];
  const re = /v_hint="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const parts = m[1].split("~");
    if (parts.length >= 5) {
      const [prefix, code, name, , kind] = parts;
      if (prefix === "sh" || prefix === "sz") {
        out.push({
          symbol: code,
          display: code,
          name,
          exchange: prefix === "sh" ? "SSE" : "SZSE",
          type: kind,
          market: "a_share",
          source: "tencent",
        });
      } else if (prefix === "hk") {
        out.push({
          symbol: code,
          display: code,
          name,
          exchange: "HKEX",
          type: kind,
          market: "hk",
          source: "tencent",
        });
      }
    }
  }
  return out;
}

function normalizeYahooSymbol(symbol: string): string {
  const cn = /^(\d{6})\.SS$/.exec(symbol);
  if (cn) return cn[1];
  const cnSz = /^(\d{6})\.SZ$/.exec(symbol);
  if (cnSz) return cnSz[1];
  const hk = /^(\d{1,5})\.HK$/.exec(symbol);
  if (hk) return hk[1].padStart(5, "0");
  return symbol;
}

function localMatches(q: string): SymbolSearchResult[] {
  const ql = q.toLowerCase();
  const scored: Array<{ rank: number; item: SymbolSearchResult }> = [];
  for (const entry of LOCAL_CATALOG) {
    const { aliases, ...base } = entry;
    if (entry.symbol.toLowerCase() === ql || aliases.includes(ql)) {
      scored.push({ rank: 0, item: base });
    } else if (
      entry.symbol.toLowerCase().startsWith(ql) ||
      aliases.some((a) => a.startsWith(ql)) ||
      entry.name.toLowerCase().startsWith(ql)
    ) {
      scored.push({ rank: 1, item: base });
    } else if (
      entry.symbol.toLowerCase().includes(ql) ||
      aliases.some((a) => a.includes(ql)) ||
      entry.name.toLowerCase().includes(ql)
    ) {
      scored.push({ rank: 2, item: base });
    }
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((s) => s.item);
}

export async function searchSymbols(query: string): Promise<SymbolSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) {
    return cached.results;
  }

  const results: SymbolSearchResult[] = [...localMatches(q)];
  const hasCjkOrDigits = /[\u4e00-\u9fff]|^\d{4,6}$/.test(q);

  // Run upstream symbol lookups in parallel with tight timeouts so slow regional hosts never stall search.
  const [yahooRes, tencentRes] = await Promise.allSettled([
    fetchJson<{
      quotes?: Array<{
        symbol?: string;
        quoteType?: string;
        longname?: string;
        shortname?: string;
        exchDisp?: string;
        typeDisp?: string;
      }>;
    }>(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`,
      { timeoutMs: 3_500 },
    ),
    hasCjkOrDigits
      ? fetchText(`https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(q)}&t=all`, {
          timeoutMs: 3_000,
        })
      : Promise.resolve(""),
  ]);

  if (tencentRes.status === "fulfilled" && tencentRes.value) {
    results.push(...parseSmartbox(tencentRes.value));
  }

  if (yahooRes.status === "fulfilled") {
    for (const item of yahooRes.value.quotes ?? []) {
      if (!item.symbol) continue;
      if (["OPTION", "MUTUALFUND"].includes(item.quoteType ?? "")) continue;
      const canonical = normalizeYahooSymbol(item.symbol);
      const detected = detectMarket(canonical);
      results.push({
        symbol: canonical,
        display: item.symbol,
        name: item.longname ?? item.shortname ?? item.symbol,
        exchange: item.exchDisp,
        type: item.typeDisp,
        market: detected.market,
        source: "yahoo",
      });
    }
  }

  // Fallback canonical detection if user typed a valid ticker directly and upstream timed out
  if (results.length === 0 && /^[A-Za-z0-9._=^-]{1,16}$/.test(q)) {
    const d = detectMarket(q);
    results.push({
      symbol: d.canonical,
      display: d.canonical,
      name: q.toUpperCase(),
      market: d.market,
      source: "direct",
    });
  }

  const seen = new Set<string>();
  const deduped = results.filter((r) => {
    const key = r.symbol.toUpperCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (deduped.length > 0) {
    searchCache.set(cacheKey, { at: Date.now(), results: deduped });
    if (searchCache.size > 300) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
  }

  return deduped;
}
