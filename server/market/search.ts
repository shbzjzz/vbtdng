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

export async function searchSymbols(query: string): Promise<SymbolSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const results: SymbolSearchResult[] = [];

  try {
    const raw = await fetchText(`https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(q)}&t=all`);
    results.push(...parseSmartbox(raw));
  } catch {
    // ignore source failure
  }

  try {
    const data = await fetchJson<{
      quotes?: Array<{
        symbol?: string;
        quoteType?: string;
        longname?: string;
        shortname?: string;
        exchDisp?: string;
        typeDisp?: string;
      }>;
    }>(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`);

    for (const item of data.quotes ?? []) {
      if (!item.symbol) continue;
      if (["FUTURE", "OPTION", "MUTUALFUND"].includes(item.quoteType ?? "")) continue;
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
  } catch {
    // ignore source failure
  }

  const seen = new Set<string>();
  return results.filter((r) => {
    if (seen.has(r.symbol)) return false;
    seen.add(r.symbol);
    return true;
  });
}
