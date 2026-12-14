export const POOL_UNIVERSE: Record<string, string[]> = {
  forex: ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD", "EURJPY", "GBPJPY", "AUDJPY"],
  crypto: ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX"],
  us: ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "NFLX"],
  a_share: ["600519", "600036", "000858", "601318", "000001"],
  hk: ["00700", "09988", "00005", "01299", "00388"],
  global: ["^GSPC", "^NDX", "^DJI", "GC=F", "CL=F"],
};

export const SCAN_UNIVERSE: Record<string, string[]> = {
  forex: [
    "EURUSD=X", "GBPUSD=X", "USDJPY=X", "AUDUSD=X", "USDCAD=X", "USDCHF=X",
    "NZDUSD=X", "EURJPY=X", "GBPJPY=X", "AUDJPY=X", "EURGBP=X", "EURAUD=X",
  ],
  crypto: [
    "BTC-USDT", "ETH-USDT", "SOL-USDT", "BNB-USDT", "XRP-USDT",
    "DOGE-USDT", "ADA-USDT", "AVAX-USDT", "LINK-USDT", "SUI-USDT",
  ],
  us: ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "NFLX", "SPY", "QQQ", "COIN"],
  a_share: ["600519", "600036", "000858", "601318", "000001"],
  hk: ["00700", "09988", "00005", "01299"],
  global: ["GC=F", "SI=F", "CL=F", "^GSPC", "^NDX", "^DJI"],
};

export const DEFAULT_SCAN_UNIVERSE: Record<string, string[]> = {
  forex: SCAN_UNIVERSE.forex,
  crypto: SCAN_UNIVERSE.crypto,
  us: SCAN_UNIVERSE.us,
  global: SCAN_UNIVERSE.global,
};

export function resolveUniverseSymbols(uni?: string): string[] {
  const key = String(uni || "all").toLowerCase();
  if (key === "all") return [...new Set(Object.values(DEFAULT_SCAN_UNIVERSE).flat())];
  if (key === "commodities" || key === "indices" || key === "metals") {
    return SCAN_UNIVERSE.global;
  }
  return SCAN_UNIVERSE[key] ?? [...new Set(Object.values(DEFAULT_SCAN_UNIVERSE).flat())];
}

export function poolUniverse(market: string): string[] {
  return POOL_UNIVERSE[market] ?? [];
}
