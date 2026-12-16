import type { MarketKind } from "../types.ts";

const CRYPTO_QUOTES = ["USDT", "USDC", "USD", "BUSD", "EUR"];
const CRYPTO_BASES = [
  "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "DOT",
  "LTC", "TRX", "TON", "ATOM", "UNI", "ETC", "BCH", "XLM", "HBAR", "NEAR",
  "SUI", "APT", "ARB", "OP", "INJ", "FIL", "MATIC", "PEPE", "SHIB",
];

const FIAT = [
  "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SGD", "HKD",
  "NOK", "SEK", "DKK", "PLN", "CZK", "ZAR", "MXN", "TRY", "KRW", "INR",
  "CNY", "CNH", "BRL", "TWD", "THB", "ILS", "HUF", "RUB", "CLP", "PHP",
];

const COINGECKO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  BNB: "binancecoin",
  XRP: "ripple",
  DOGE: "dogecoin",
  ADA: "cardano",
  AVAX: "avalanche-2",
  LINK: "chainlink",
  DOT: "polkadot",
  LTC: "litecoin",
  TRX: "tron",
  TON: "the-open-network",
  ATOM: "cosmos",
  UNI: "uniswap",
  ETC: "ethereum-classic",
  BCH: "bitcoin-cash",
  XLM: "stellar",
  HBAR: "hedera-hashgraph",
  NEAR: "near",
  SUI: "sui",
  APT: "aptos",
  ARB: "arbitrum",
  OP: "optimism",
  INJ: "injective-protocol",
  FIL: "filecoin",
  MATIC: "matic-network",
  PEPE: "pepe",
  SHIB: "shiba-inu",
};

function isCryptoPair(raw: string): boolean {
  const s = raw.toUpperCase();
  if (s.includes("-")) {
    const [base, quote] = s.split("-");
    return base.length >= 2 && CRYPTO_QUOTES.includes(quote);
  }
  for (const q of ["USDT", "USDC", "BUSD"]) {
    if (s.endsWith(q) && s.length > q.length + 1) return true;
  }
  return CRYPTO_BASES.includes(s);
}

function padHK(digits: string): string {
  return digits.padStart(5, "0");
}

function denormalizeCrypto(concat: string): string {
  for (const q of ["USDT", "USDC", "BUSD", "USD"]) {
    if (concat.endsWith(q)) return `${concat.slice(0, -q.length)}-${q}`;
  }
  return `${concat}-USDT`;
}

export function detectMarket(rawInput: string): {
  market: MarketKind;
  canonical: string;
  name: string;
} {
  const raw = rawInput.trim();
  const upper = raw.toUpperCase();
  if (isCryptoPair(upper)) {
    const canonical = upper.includes("-") ? upper : denormalizeCrypto(upper);
    return { market: "crypto", canonical, name: raw };
  }
  const compact = upper.replace(/[/\s]/g, "");
  if (
    compact === "XAUUSD" ||
    compact === "XAUUSD=X" ||
    compact === "XAU" ||
    compact === "GOLD"
  ) {
    return { market: "global", canonical: "GC=F", name: "Gold (GC=F)" };
  }
  if (
    compact === "XAGUSD" ||
    compact === "XAGUSD=X" ||
    compact === "XAG" ||
    compact === "SILVER"
  ) {
    return { market: "global", canonical: "SI=F", name: "Silver (SI=F)" };
  }
  if (upper === "GOLD:US" || upper === "ABX") {
    return { market: "us", canonical: "GOLD", name: "Barrick Gold (GOLD)" };
  }
  if (/^[A-Z]{6}=X$/i.test(upper)) {
    return { market: "forex", canonical: upper, name: raw };
  }
  if (/^[A-Z]{6}$/.test(upper) && FIAT.includes(upper.slice(0, 3)) && FIAT.includes(upper.slice(3, 6))) {
    return { market: "forex", canonical: `${upper}=X`, name: raw };
  }
  if (/^\d{6}$/.test(raw)) return { market: "a_share", canonical: raw, name: raw };
  if (/^\d{6}\.(SS|SZ)$/i.test(upper)) {
    return { market: "a_share", canonical: upper.slice(0, 6), name: raw };
  }
  if (/^\d{1,5}\.HK$/i.test(upper)) {
    return { market: "hk", canonical: padHK(upper.slice(0, -3)), name: raw };
  }
  if (/^HK\.?\d{1,5}$/i.test(upper)) {
    const digits = upper.replace(/^HK\.?/, "");
    return { market: "hk", canonical: padHK(digits), name: raw };
  }
  if (/^\d{4,5}$/.test(raw)) return { market: "hk", canonical: padHK(raw), name: raw };
  const globalSuffix = /\.(L|T|TW|TWO|NS|BO|AX|SS|SZ|TO|VN|SI|KS|KQ|BA|MX|AR|NZ|BR)$/i;
  if (globalSuffix.test(upper) && !/\.(SS|SZ)$/i.test(upper)) {
    return { market: "global", canonical: upper, name: raw };
  }
  if (/\.(SS|SZ)$/i.test(upper)) {
    return { market: "a_share", canonical: upper.slice(0, 6), name: raw };
  }
  if (/^(\^|[A-Z]{1,4}=F$)/.test(upper)) {
    return { market: "global", canonical: upper, name: raw };
  }
  return { market: "us", canonical: upper, name: raw };
}

export function toYahooSymbol(market: MarketKind, canonical: string): string {
  switch (market) {
    case "a_share":
      return canonical.startsWith("6") || canonical.startsWith("9")
        ? `${canonical}.SS`
        : `${canonical}.SZ`;
    case "hk":
      return `${String(parseInt(canonical, 10)).padStart(4, "0")}.HK`;
    case "crypto":
      return canonical.replace("-USDT", "-USD").replace("-USDC", "-USD").replace("-BUSD", "-USD");
    default:
      return canonical;
  }
}

export function toTencentSymbol(market: MarketKind, canonical: string): string | null {
  if (market === "a_share") {
    const prefix = canonical.startsWith("6") || canonical.startsWith("9") ? "sh" : "sz";
    return `${prefix}${canonical}`;
  }
  if (market === "hk") return `hk${canonical}`;
  if (market === "us") return `us${canonical}`;
  return null;
}

export function toEastmoneySecid(market: MarketKind, canonical: string): string | null {
  if (market === "a_share") {
    const prefix = canonical.startsWith("6") || canonical.startsWith("9") ? "1" : "0";
    return `${prefix}.${canonical}`;
  }
  if (market === "hk") return `116.${canonical}`;
  return null;
}

export function toBinanceSymbol(market: MarketKind, canonical: string): string | null {
  if (market !== "crypto") return null;
  const normalized = canonical.toUpperCase().replace(/-USD$/, "-USDT");
  return normalized.replace("-", "");
}

export function toCoinbasePair(market: MarketKind, canonical: string): string | null {
  if (market !== "crypto") return null;
  return `${canonical.split("-")[0]}-USD`;
}

export function toCoinGeckoId(market: MarketKind, canonical: string): string | null {
  if (market !== "crypto") return null;
  return COINGECKO_IDS[canonical.split("-")[0]] ?? null;
}

export function toKrakenPair(market: MarketKind, canonical: string): string | null {
  if (market !== "forex") return null;
  return canonical.replace("=X", "");
}

export function toBitstampPair(market: MarketKind, canonical: string): string | null {
  if (market !== "crypto") return null;
  const base = canonical.split("-")[0].toLowerCase();
  return ["btc", "eth", "sol", "xrp", "ltc", "bch"].includes(base) ? `${base}usd` : null;
}
