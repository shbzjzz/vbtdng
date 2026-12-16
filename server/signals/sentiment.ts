import { geminiWebSearch, type WebSearchHit } from "../gemini.ts";
import { detectMarket } from "../market/detect.ts";
import { sanitizeUntrustedText } from "../security/csrf.ts";

export interface CalendarEvent {
  time: string;
  currency: string;
  impact: "High" | "Medium" | "Low" | "Holiday";
  title: string;
  forecast?: string;
  previous?: string;
}

export type NewsEvidenceType = "confirmed_fact" | "analyst_opinion" | "speculation";

export type EventRiskGateLevel = "normal" | "caution" | "high_risk" | "block_new_entry";

export interface EventRiskGate {
  level: EventRiskGateLevel;
  blocksNewEntry: boolean;
  blocksProtectiveExits: false;
  nextEventMinutes: number | null;
  nextEventTitle: string | null;
  nextEventCurrency: string | null;
  reasons: string[];
  relevantDrivers: string[];
}

export interface NewsConflictSummary {
  hasConflict: boolean;
  bullishCount: number;
  bearishCount: number;
  factCount: number;
  opinionCount: number;
  speculationCount: number;
  summary: string;
}

export type CalendarAvailabilityStatus =
  | "available"
  | "unavailable"
  | "error"
  | "incomplete";

const VALID_CALENDAR_IMPACTS = new Set<CalendarEvent["impact"]>([
  "High",
  "Medium",
  "Low",
  "Holiday",
]);

export function validateCalendarEventsPayload(raw: unknown): {
  valid: boolean;
  events: CalendarEvent[];
  reason?: string;
} {
  if (!Array.isArray(raw)) {
    return {
      valid: false,
      events: [],
      reason: "Economic calendar payload is missing or not an array.",
    };
  }
  const validated: CalendarEvent[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") {
      return {
        valid: false,
        events: [],
        reason: `Economic calendar entry at index ${i} is malformed.`,
      };
    }
    const rec = item as Partial<CalendarEvent>;
    if (
      typeof rec.time !== "string" ||
      rec.time.trim().length === 0 ||
      typeof rec.currency !== "string" ||
      rec.currency.trim().length === 0 ||
      typeof rec.title !== "string" ||
      rec.title.trim().length === 0 ||
      typeof rec.impact !== "string" ||
      !VALID_CALENDAR_IMPACTS.has(rec.impact as CalendarEvent["impact"])
    ) {
      return {
        valid: false,
        events: [],
        reason: `Economic calendar entry at index ${i} is incomplete or missing required fields.`,
      };
    }
    validated.push({
      time: rec.time,
      currency: rec.currency,
      impact: rec.impact as CalendarEvent["impact"],
      title: rec.title,
      forecast: rec.forecast,
      previous: rec.previous,
    });
  }
  return { valid: true, events: validated };
}

export interface SentimentResult {
  score: number;
  label: "bullish" | "bearish" | "neutral";
  confidence: number;
  newsScore: number;
  newsCount: number;
  matchedCount: number;
  buzzScore: number;
  buzzCount: number;
  events: CalendarEvent[];
  upcomingHighImpact: CalendarEvent[];
  calendarAvailable: boolean;
  calendarStatus: CalendarAvailabilityStatus;
  calendarError?: string | null;
  eventRisk: "high" | "medium" | "low";
  eventRiskGate: EventRiskGate;
  newsConflict: NewsConflictSummary;
  relevantDrivers: string[];
  nextEvent: (CalendarEvent & { minutesTo: number }) | null;
  fearGreed: { value: number; label: string } | null;
  news: Array<{
    title: string;
    source: string;
    url: string;
    published: string;
    sentiment: number;
    matched: boolean;
    weight: number;
    ageHours: number | null;
    evidenceType: NewsEvidenceType;
  }>;
  sources: string[];
  fetchedAt: string;
}

const CRYPTO_NAMES: Record<string, string[]> = {
  BTC: ["bitcoin", "btc"],
  ETH: ["ethereum", "eth", "ether"],
  SOL: ["solana", "sol"],
  BNB: ["bnb", "binance coin", "binance token"],
  XRP: ["xrp", "ripple"],
  DOGE: ["dogecoin", "doge"],
  ADA: ["cardano", "ada"],
  AVAX: ["avalanche", "avax"],
  LINK: ["chainlink", "link"],
  DOT: ["polkadot", "dot"],
  LTC: ["litecoin", "ltc"],
  MATIC: ["polygon", "matic"],
};

const COMPANY_NAMES: Record<string, string[]> = {
  AAPL: ["apple", "iphone", "ipad", "app store"],
  MSFT: ["microsoft", "azure", "copilot"],
  NVDA: ["nvidia", "geforce", "blackwell"],
  TSLA: ["tesla", "model 3", "model y", "cybertruck"],
  AMZN: ["amazon", "aws"],
  META: ["meta platforms", "facebook", "instagram", "whatsapp"],
  GOOGL: ["alphabet", "google", "youtube"],
  NFLX: ["netflix"],
  SPY: ["s&p 500", "s&p", "sp500"],
  QQQ: ["nasdaq 100", "nasdaq"],
  "^GSPC": ["s&p 500", "s&p", "sp500", "wall street", "us stocks", "stock market"],
  "^NDX": ["nasdaq 100", "nasdaq", "tech stocks"],
  "^DJI": ["dow jones", "dow industrials", "the dow"],
  "GC=F": ["gold", "gold price", "bullion", "xauusd"],
  "SI=F": ["silver", "silver price", "xagusd"],
  "CL=F": ["crude oil", "wti", "oil price", "oil prices", "brent"],
  "^HSI": ["hang seng", "hong kong stocks"],
  "000001.SS": ["shanghai composite", "a-shares", "china stocks"],
};

const CN_NAMES: Record<string, string[]> = {
  "600519": ["贵州茅台", "茅台", "moutai"],
  "600036": ["招商银行", "china merchants bank"],
  "000858": ["五粮液", "wuliangye"],
  "601318": ["中国平安", "ping an"],
  "000001": ["平安银行", "ping an bank"],
  "00700": ["腾讯", "tencent", "wechat"],
  "09988": ["阿里巴巴", "alibaba"],
  "00005": ["汇丰", "hsbc"],
  "01299": ["友邦", "aia"],
  "00388": ["香港交易所", "hkex"],
};

const CURRENCY: Record<string, { aliases: string[]; economy: string[] }> = {
  USD: {
    aliases: ["dollar", "usd", "greenback", "fed"],
    economy: ["federal reserve", "us economy", "nonfarm", "non-farm", "us inflation", "us jobs"],
  },
  EUR: {
    aliases: ["euro", "eur"],
    economy: ["ecb", "eurozone", "euro zone", "european central bank"],
  },
  JPY: { aliases: ["yen", "jpy"], economy: ["boj", "bank of japan", "nikkei"] },
  GBP: { aliases: ["pound", "sterling", "gbp"], economy: ["boe", "bank of england", "uk economy"] },
  AUD: {
    aliases: ["australian dollar", "aud"],
    economy: ["rba", "reserve bank of australia"],
  },
  NZD: { aliases: ["new zealand dollar", "kiwi", "nzd"], economy: ["rbnz"] },
  CAD: { aliases: ["canadian dollar", "loonie", "cad"], economy: ["bank of canada", "boc"] },
  CHF: { aliases: ["swiss franc", "chf"], economy: ["snb", "swiss national bank"] },
  CNY: {
    aliases: ["yuan", "renminbi", "cny", "rmb"],
    economy: ["pboc", "people's bank of china", "china economy"],
  },
  HKD: { aliases: ["hong kong dollar", "hkd"], economy: ["hkma"] },
};

const KNOWN_CODES = new Set([
  "USD", "EUR", "JPY", "GBP", "AUD", "NZD", "CAD", "CHF", "CNY", "HKD",
  "XAU", "XAG", "SGD", "MXN", "ZAR", "TRY", "SEK", "NOK", "PLN", "KRW",
  "INR", "BRL", "DKK", "CNH", "BTC", "ETH",
]);

interface ResolvedEntity {
  market: string;
  canonical: string;
  aliases: string[];
  sector: string[];
  queries: string[];
  currencies: string[];
  drivers: string[];
  base?: string;
  quote?: string;
  lang: string;
}

const COMMODITY_DRIVERS: Record<string, { currencies: string[]; drivers: string[] }> = {
  "GC=F": {
    currencies: ["USD", "EUR"],
    drivers: ["US real yields", "Federal Reserve policy", "US CPI / PCE inflation", "USD index (DXY)", "geopolitical risk"],
  },
  "SI=F": {
    currencies: ["USD"],
    drivers: ["US real yields", "Federal Reserve policy", "industrial metals demand", "USD index"],
  },
  "CL=F": {
    currencies: ["USD", "CAD"],
    drivers: ["OPEC+ supply decisions", "EIA crude inventories", "global growth outlook", "USD index", "geopolitical supply risk"],
  },
};

export function resolveEntity(rawSymbol: string, displayName?: string): ResolvedEntity {
  const d = detectMarket(rawSymbol);
  const canonical = d.canonical;
  const market = d.market;
  const fallback = (displayName ?? canonical).toLowerCase();

  if (market === "forex") {
    const pair = canonical.replace("=X", "");
    const base = pair.slice(0, 3);
    const quote = pair.slice(3, 6);
    const b = CURRENCY[base];
    const q = CURRENCY[quote];
    const aliases = [
      ...new Set([
        ...(b?.aliases ?? []),
        ...(q?.aliases ?? []),
        pair.toLowerCase(),
        `${base.toLowerCase()}/${quote.toLowerCase()}`,
        `${base.toLowerCase()} ${quote.toLowerCase()}`,
      ]),
    ];
    const drivers = [
      `${base}/${quote} rate differential`,
      ...(b?.economy.slice(0, 2) ?? [`${base} central bank policy`]),
      ...(q?.economy.slice(0, 2) ?? [`${quote} central bank policy`]),
    ];
    return {
      market,
      canonical,
      aliases,
      sector: [],
      queries: [
        `${base}/${quote}`,
        `${base}${quote} forex`,
        `${base.toLowerCase()} ${quote.toLowerCase()} outlook`,
      ],
      currencies: [base, quote],
      drivers,
      base,
      quote,
      lang: "en",
    };
  }

  if (market === "crypto") {
    const baseSym = canonical.split("-")[0];
    const specific = CRYPTO_NAMES[baseSym] ?? [baseSym.toLowerCase()];
    const generic = [
      "bitcoin", "btc", "crypto", "cryptocurrencies", "cryptocurrency",
      "digital assets", "altcoin", "altcoins",
    ];
    return {
      market,
      canonical,
      aliases: specific,
      sector: generic.filter((g) => !specific.includes(g)),
      queries: [`${specific[0]} news`, `${specific[0]} price analysis`],
      currencies: ["USD"],
      drivers: ["spot ETF flows", "USD liquidity & Fed rates", "crypto regulatory developments", `${baseSym} network activity`],
      lang: "en",
    };
  }

  if (market === "a_share" || market === "hk") {
    const aliases = CN_NAMES[canonical] ?? [fallback];
    const zh = aliases.some((a) => /[\u4e00-\u9fff]/.test(a));
    return {
      market,
      canonical,
      aliases,
      sector: zh
        ? ["a股", "股市", "沪指", "港股", "恒生指数"]
        : ["china stocks", "a-shares", "hong kong stocks", "hang seng"],
      queries: zh
        ? [`${aliases[0]} 新闻`, `${aliases[0]} 股价 走势`]
        : [`${aliases[0]} news`, `${aliases[0]} stock`],
      currencies: ["CNY", "HKD", "USD"],
      drivers: ["PBoC policy & China macro", "company earnings & guidance", "HK/Mainland capital flows", "USD/CNH FX"],
      lang: zh ? "zh" : "en",
    };
  }

  const key = canonical.toUpperCase();
  const commodity = COMMODITY_DRIVERS[key];
  const aliases =
    COMPANY_NAMES[key] ??
    (displayName
      ? [displayName.toLowerCase(), canonical.toLowerCase()]
      : [canonical.toLowerCase()]);
  return {
    market,
    canonical,
    aliases,
    sector: ["wall street", "us stocks", "stock market", "s&p 500", "equity market", "equities", "shares"],
    queries: [`${aliases[0]} news`, `${aliases[0]} stock outlook`],
    currencies: commodity ? commodity.currencies : ["USD"],
    drivers: commodity
      ? commodity.drivers
      : [`${canonical} earnings & guidance`, "US Treasury yields & Federal Reserve", "sector valuation & macro CPI/NFP"],
    lang: "en",
  };
}

const SPECULATION_PATTERNS = [
  /\brumou?r/i,
  /\bspeculat/i,
  /\bcould\b/i,
  /\bmight\b/i,
  /\bmay\s+(?:soon|rise|fall|cut|hike|surge|drop|crash)/i,
  /\bwhat if\b/i,
  /\bprediction\b/i,
  /\bpredicts?\b/i,
  /\beyeing\b/i,
  /\bpoised to\b/i,
  /\bset to\b/i,
];

const OPINION_PATTERNS = [
  /\banalysts?\b/i,
  /\bstrategists?\b/i,
  /\bprice target\b/i,
  /\bopinion\b/i,
  /\bcommentary\b/i,
  /\boutlook\b/i,
  /\bforecast\b/i,
  /\bexpects?\b/i,
  /\bsees?\s+(?:upside|downside|rally|drop)/i,
  /\bbull case\b/i,
  /\bbear case\b/i,
  /\bbuy rating\b/i,
  /\bsell rating\b/i,
  /\bupgrade[ds]?\b/i,
  /\bdowngrade[ds]?\b/i,
];

const FACT_PATTERNS = [
  /\breports?\s+(?:q[1-4]|earnings|revenue|eps|cpi|gdp|payroll|jobs|inflation)/i,
  /\bannounces?\b/i,
  /\bapproved?\b/i,
  /\brejected?\b/i,
  /\bfiled\b/i,
  /\bcuts?\s+rates?\b/i,
  /\bhikes?\s+rates?\b/i,
  /\bholds?\s+rates?\b/i,
  /\bsigned\b/i,
  /\bsec\s+(?:approves|sues|charges|files)\b/i,
  /\bfed\s+(?:cuts|hikes|holds|leaves)\b/i,
  /\becb\s+(?:cuts|hikes|holds)\b/i,
  /\bboe\s+(?:cuts|hikes|holds)\b/i,
  /\bboj\s+(?:raises|cuts|holds)\b/i,
  /\bdata\s+shows?\b/i,
  /\bofficial\b/i,
  /\breleases?\b/i,
  /\bbeats?\s+estimates\b/i,
  /\bmisses?\s+estimates\b/i,
];

export function classifyNewsEvidence(title: string): NewsEvidenceType {
  if (FACT_PATTERNS.some((re) => re.test(title))) return "confirmed_fact";
  if (OPINION_PATTERNS.some((re) => re.test(title))) return "analyst_opinion";
  if (SPECULATION_PATTERNS.some((re) => re.test(title))) return "speculation";
  return "analyst_opinion";
}

export function detectConflictingReports(
  items: Array<{ sentiment: number; matched: boolean; evidenceType: NewsEvidenceType }>,
): NewsConflictSummary {
  const relevant = items.filter((i) => i.matched || Math.abs(i.sentiment) >= 0.2);
  const bullishCount = relevant.filter((i) => i.sentiment >= 0.2).length;
  const bearishCount = relevant.filter((i) => i.sentiment <= -0.2).length;
  const factCount = items.filter((i) => i.evidenceType === "confirmed_fact").length;
  const opinionCount = items.filter((i) => i.evidenceType === "analyst_opinion").length;
  const speculationCount = items.filter((i) => i.evidenceType === "speculation").length;
  const hasConflict = bullishCount >= 1 && bearishCount >= 1;
  const summary = hasConflict
    ? `Conflicting coverage detected (${bullishCount} bullish vs ${bearishCount} bearish items; ${factCount} confirmed facts, ${opinionCount} analyst opinions, ${speculationCount} speculative).`
    : items.length === 0
      ? "No recent matched news headlines available."
      : `News flow is directionally consistent (${bullishCount} bullish, ${bearishCount} bearish; ${factCount} confirmed facts, ${opinionCount} opinions, ${speculationCount} speculative).`;

  return {
    hasConflict,
    bullishCount,
    bearishCount,
    factCount,
    opinionCount,
    speculationCount,
    summary,
  };
}

/**
 * 4-level scheduled event risk gate:
 * - block_new_entry: relevant High-impact scheduled release within [-15m, +30m]
 * - high_risk: relevant High-impact release within (30m, 90m] OR active conflicting facts near release
 * - caution: relevant High-impact release within (90m, 240m] OR relevant Medium-impact release within 45m
 * - normal: no imminent relevant macro release
 *
 * Protective exits (SL / TP / trailing stop / stop-out) are NEVER blocked (`blocksProtectiveExits: false`).
 */
export function evaluateEventRiskGate(input: {
  events: CalendarEvent[];
  relevantCurrencies: string[];
  relevantDrivers?: string[];
  now?: Date;
  newsConflict?: NewsConflictSummary | null;
}): EventRiskGate {
  const nowMs = (input.now ?? new Date()).getTime();
  const curSet = new Set(input.relevantCurrencies.map((c) => c.toUpperCase()));
  const relevant = input.events
    .filter((e) => curSet.has(e.currency.toUpperCase()) && e.time)
    .map((e) => ({ ...e, ts: new Date(e.time).getTime() }))
    .filter((e) => !Number.isNaN(e.ts))
    .sort((a, b) => a.ts - b.ts);

  const highWindow = relevant.find(
    (e) => e.impact === "High" && e.ts >= nowMs - 15 * 60_000 && e.ts <= nowMs + 24 * 3_600_000,
  );
  const medWindow = relevant.find(
    (e) => e.impact === "Medium" && e.ts >= nowMs - 10 * 60_000 && e.ts <= nowMs + 45 * 60_000,
  );

  const nextHighMin = highWindow ? Math.round((highWindow.ts - nowMs) / 60_000) : null;
  const nextMedMin = medWindow ? Math.round((medWindow.ts - nowMs) / 60_000) : null;

  const reasons: string[] = [];
  let level: EventRiskGateLevel = "normal";
  let nextEventMinutes: number | null = nextHighMin;
  let nextEventTitle: string | null = highWindow?.title ?? null;
  let nextEventCurrency: string | null = highWindow?.currency ?? null;

  if (highWindow && nextHighMin != null && nextHighMin <= 30) {
    level = "block_new_entry";
    reasons.push(
      `High-impact ${highWindow.currency} event "${highWindow.title}" is ${
        nextHighMin <= 0 ? `active (${Math.abs(nextHighMin)}m ago)` : `in ${nextHighMin}m`
      } — new entries blocked (protective exits remain active).`,
    );
  } else if (highWindow && nextHighMin != null && nextHighMin <= 90) {
    level = "high_risk";
    reasons.push(
      `High-impact ${highWindow.currency} event "${highWindow.title}" in ${nextHighMin}m — elevated gap/slippage risk.`,
    );
  } else if (highWindow && nextHighMin != null && nextHighMin <= 240) {
    level = "caution";
    reasons.push(
      `High-impact ${highWindow.currency} event "${highWindow.title}" in ${nextHighMin}m — tighten sizing or avoid chasing entries.`,
    );
  } else if (medWindow && nextMedMin != null && nextMedMin <= 45) {
    level = "caution";
    nextEventMinutes = nextMedMin;
    nextEventTitle = medWindow.title;
    nextEventCurrency = medWindow.currency;
    reasons.push(
      `Medium-impact ${medWindow.currency} release "${medWindow.title}" in ${nextMedMin}m.`,
    );
  }

  if (input.newsConflict?.hasConflict) {
    reasons.push(input.newsConflict.summary);
    if (level === "normal") level = "caution";
  }

  if (!reasons.length) {
    reasons.push("No imminent high-impact scheduled events affecting this instrument's currencies/drivers.");
  }

  return {
    level,
    blocksNewEntry: level === "block_new_entry",
    blocksProtectiveExits: false,
    nextEventMinutes,
    nextEventTitle,
    nextEventCurrency,
    reasons,
    relevantDrivers: input.relevantDrivers ?? [],
  };
}

const ASSET_PHRASES: Array<[string, number]> = [
  ["all-time high", 0.7], ["record high", 0.6], ["record close", 0.5], ["new high", 0.45],
  ["month high", 0.4], ["year high", 0.5], ["week high", 0.3], ["hits record", 0.35],
  ["all-time low", -0.7], ["record low", -0.6], ["new low", -0.45], ["month low", -0.4],
  ["year low", -0.5], ["week low", -0.3], ["beats estimates", 0.6], ["beats expectations", 0.6],
  ["above estimates", 0.45], ["earnings beat", 0.5], ["tops estimates", 0.5],
  ["misses estimates", -0.5], ["misses expectations", -0.5], ["below estimates", -0.45],
  ["earnings miss", -0.5], ["cuts guidance", -0.5], ["guidance cut", -0.5],
  ["lowers guidance", -0.5], ["cuts target", -0.35], ["price target cut", -0.4],
  ["raises guidance", 0.5], ["lifts guidance", 0.5], ["raises target", 0.35],
  ["price target raised", 0.4], ["buy rating", 0.6], ["sell rating", -0.5],
  ["outperform", 0.5], ["underperform", -0.4], ["upgrade", 0.5], ["upgraded", 0.5],
  ["downgrade", -0.5], ["downgraded", -0.5], ["rate cut", 0.35], ["rate cuts", 0.35],
  ["cuts rates", 0.35], ["rate reduction", 0.3], ["rate hike", -0.4], ["rate hikes", -0.4],
  ["hikes rates", -0.4], ["hawkish", -0.4], ["dovish", 0.35], ["rate pause", 0.1],
  ["risk-off", -0.5], ["risk aversion", -0.5], ["risk-on", 0.4], ["safe haven", -0.2],
  ["flight to safety", -0.3], ["etf approval", 0.6], ["etf inflows", 0.5], ["sec approval", 0.6],
  ["approved", 0.4], ["rejects", -0.4], ["rejected", -0.4], ["rules out", -0.3],
  ["delays decision", -0.3], ["short seller", -0.4], ["short report", -0.4],
  ["class action", -0.4], ["sec lawsuit", -0.5], ["sec sues", -0.5], ["sec probe", -0.4],
  ["antitrust", -0.3], ["share buyback", 0.4], ["buyback program", 0.4],
  ["dividend increase", 0.4], ["special dividend", 0.4], ["dividend cut", -0.5],
  ["stock split", 0.3], ["capital raise", -0.3], ["dilution", -0.4], ["going concern", -0.6],
  ["debt default", -0.6], ["filed for bankruptcy", -0.7], ["bankruptcy protection", -0.7],
  ["price target", 0.2], ["analysts expect", 0.2], ["bullish", 0.6], ["bearish", -0.6],
  ["breakout", 0.4], ["breakdown", -0.4], ["dead cat bounce", -0.4], ["bull trap", -0.5],
  ["bull market", 0.5], ["bear market", -0.5], ["market cap", 0.1], ["trading halt", -0.5],
  ["halted trading", -0.5], ["liquidity crunch", -0.5], ["liquidity crisis", -0.6],
  ["run on the bank", -0.7], ["bank run", -0.7], ["credit downgrade", -0.5],
  ["debt ceiling", -0.3], ["trade deal", 0.4], ["trade agreement", 0.4], ["ceasefire", 0.4],
  ["peace deal", 0.4], ["trade war", -0.5], ["tariff threat", -0.4], ["new tariffs", -0.4],
  ["production cut", 0.3], ["supply cut", 0.3], ["output cut", 0.3],
  ["supply disruption", -0.2], ["inventories rise", -0.2], ["demand recovery", 0.4],
  ["genius", 0.3], ["staking etf", 0.5], ["spot etf", 0.4], ["network upgrade", 0.3],
  ["token unlock", -0.3], ["smart contract", 0.1], ["thin ice", -0.3],
  ["insider sale", -0.35], ["insider selling", -0.4], ["insider buying", 0.4],
  ["red flag", -0.4], ["red flags", -0.4], ["bull case", 0.3], ["bear case", -0.3],
  ["worst month", -0.5], ["best month", 0.5], ["worst week", -0.4], ["best week", 0.4],
  ["worst day", -0.4], ["best day", 0.4],
];

const ASSET_WORDS: Record<string, number> = {
  surge: 0.6, surges: 0.6, surged: 0.6, soar: 0.7, soars: 0.7, soared: 0.7,
  rally: 0.5, rallies: 0.5, rallied: 0.5, jump: 0.5, jumps: 0.5, jumped: 0.5,
  leap: 0.5, leaps: 0.5, leaped: 0.5, gain: 0.4, gains: 0.4, gained: 0.4,
  rise: 0.35, rises: 0.35, rose: 0.35, rising: 0.35, climb: 0.4, climbs: 0.4, climbed: 0.4,
  rebound: 0.5, rebounds: 0.5, rebounded: 0.5, recover: 0.3, recovery: 0.3, recovers: 0.3,
  beat: 0.45, tops: 0.35, strong: 0.4, stronger: 0.4, strength: 0.3, optimism: 0.4,
  optimistic: 0.4, upbeat: 0.4, hopeful: 0.3, hopes: 0.3, inflow: 0.4, inflows: 0.4,
  growth: 0.3, profit: 0.25, profits: 0.25, profitable: 0.3, buy: 0.25, buying: 0.3,
  accumulation: 0.3, adoption: 0.35, boost: 0.4, boosts: 0.4, boosted: 0.4,
  approval: 0.45, approve: 0.45, approves: 0.45, partnership: 0.35, deal: 0.2,
  expands: 0.3, expansion: 0.3, milestone: 0.3, win: 0.3, wins: 0.3,
  spike: 0.35, spikes: 0.35, advance: 0.3, advances: 0.3, advanced: 0.3,
  upside: 0.3, bulls: 0.4, bull: 0.3, support: 0.1, oversold: 0.15,
  plunge: -0.7, plunges: -0.7, plunged: -0.7, plummet: -0.7, plummets: -0.7, plummeted: -0.7,
  slump: -0.6, slumps: -0.6, slumped: -0.6, crash: -0.8, crashes: -0.8, crashed: -0.8,
  collapse: -0.7, collapses: -0.7, collapsed: -0.7, fall: -0.4, falls: -0.4, fell: -0.4, falling: -0.4,
  drop: -0.45, drops: -0.45, dropped: -0.45, decline: -0.4, declines: -0.4, declined: -0.4,
  tumble: -0.5, tumbles: -0.5, tumbled: -0.5, sink: -0.5, sinks: -0.5, sank: -0.5,
  slide: -0.35, slides: -0.35, slid: -0.35, slip: -0.25, slips: -0.25, slipped: -0.25,
  loss: -0.4, losses: -0.4, loses: -0.3, fear: -0.5, fears: -0.5, recession: -0.5,
  weak: -0.4, weaker: -0.4, weakness: -0.4, warning: -0.4, warns: -0.4, threat: -0.3,
  threatens: -0.35, lawsuit: -0.3, probe: -0.3, investigation: -0.3, sues: -0.35, sued: -0.3,
  fined: -0.35, ban: -0.4, bans: -0.4, banned: -0.4, blocked: -0.35, hack: -0.6, hacked: -0.6,
  exploit: -0.5, breach: -0.4, liquidation: -0.5, liquidations: -0.5, outflow: -0.4, outflows: -0.4,
  miss: -0.3, misses: -0.3, missed: -0.3, default: -0.5, fraud: -0.6, scam: -0.6, layoffs: -0.4,
  tariff: -0.25, tariffs: -0.3, sanctions: -0.4, war: -0.4, conflict: -0.3,
  escalation: -0.4, escalates: -0.4, crisis: -0.5, turmoil: -0.5, selloff: -0.6, "sell-off": -0.6,
  sell: -0.2, selling: -0.25, overvalued: -0.35, bubble: -0.4, uncertainty: -0.25,
  volatile: -0.1, volatility: -0.1, delay: -0.25, delays: -0.25, delayed: -0.25,
  suspended: -0.4, halt: -0.35, halts: -0.35, halted: -0.35, correction: -0.3, downturn: -0.4,
  panic: -0.5, jitters: -0.3, woes: -0.35, drag: -0.25, hurt: -0.3, freeze: -0.3, frozen: -0.3,
  recall: -0.3, outage: -0.3, drain: -0.3, unwind: -0.3, capitulation: -0.5, bears: -0.4, bear: -0.3,
  overbought: -0.15, resistance: -0.1, fails: -0.35, failed: -0.35, fail: -0.35, failure: -0.45,
  disappoints: -0.4, disappointing: -0.4, slows: -0.3, slowdown: -0.35, pressure: -0.2,
  headwinds: -0.3, cuts: -0.25, cut: -0.2, stalls: -0.3, stall: -0.3, stalled: -0.3,
  bleed: -0.35, bleeds: -0.35, scrutiny: -0.3, sells: -0.2, sold: -0.2,
  bottom: 0.15, reclaims: 0.3, holds: 0.1, extends: 0.15, nears: 0.1,
};

const FX_PHRASES: Array<[string, number]> = [
  ["rate hike", 0.45], ["rate hikes", 0.45], ["hawkish", 0.45], ["rate cut", -0.45],
  ["rate cuts", -0.45], ["dovish", -0.45], ["stronger than expected", 0.4],
  ["weaker than expected", -0.4], ["better than expected", 0.4], ["worse than expected", -0.4],
  ["hotter than expected", 0.35], ["cooler than expected", -0.35],
  ["beats estimates", 0.4], ["beats expectations", 0.4], ["misses estimates", -0.4],
  ["misses expectations", -0.4], ["above forecasts", 0.35], ["below forecasts", -0.35],
  ["quantitative easing", -0.35], ["quantitative tightening", 0.35], ["rate pause", -0.1],
  ["holds rates", 0.05], ["keeps rates", 0.05], ["stands pat", -0.1],
  ["safe haven", 0.25], ["safe-haven", 0.25], ["risk-off", 0.15], ["risk-on", -0.1],
  ["intervention", -0.3], ["currency intervention", -0.35], ["record high", 0.5],
  ["multi-decade high", 0.5], ["month high", 0.35], ["year high", 0.45],
  ["yearly high", 0.45], ["monthly high", 0.35], ["record low", -0.5],
  ["month low", -0.35], ["year low", -0.45], ["yearly low", -0.45], ["monthly low", -0.35],
  ["twin deficits", -0.3], ["debt ceiling", -0.3], ["government shutdown", -0.3],
  ["political turmoil", -0.35], ["election uncertainty", -0.3],
  ["bond yields rise", 0.15], ["bond yields fall", -0.15],
  ["yield spreads", 0], ["yield spread", 0],
];

const FX_WORDS: Record<string, number> = {
  rallies: 0.45, rally: 0.45, rallied: 0.45, surges: 0.5, surge: 0.5, surged: 0.5,
  soars: 0.5, soar: 0.5, soared: 0.5, jumps: 0.45, jump: 0.45, jumped: 0.45,
  rises: 0.35, rise: 0.35, rose: 0.35, rising: 0.35, gains: 0.35, gain: 0.35, gained: 0.35,
  climbs: 0.35, climb: 0.35, climbed: 0.35, strengthens: 0.45, strengthen: 0.45, strengthened: 0.45,
  firm: 0.25, firmer: 0.3, higher: 0.25, strong: 0.35, stronger: 0.35, strength: 0.3,
  robust: 0.35, resilient: 0.3, bullish: 0.45, upbeat: 0.3, beat: 0.3, hot: 0.25,
  hike: 0.35, hikes: 0.35, hiked: 0.35, tightening: 0.3, tightens: 0.3, demand: 0.15,
  bids: 0.15, firms: 0.3, firming: 0.3, slides: -0.45, slide: -0.45, slid: -0.45,
  falls: -0.4, fall: -0.4, fell: -0.4, falling: -0.4, drops: -0.4, drop: -0.4, dropped: -0.4,
  declines: -0.4, decline: -0.4, declined: -0.4, slips: -0.3, slip: -0.3, slipped: -0.3,
  sinks: -0.45, sink: -0.45, sank: -0.45, tumbles: -0.5, tumble: -0.5, tumbled: -0.5,
  plunges: -0.55, plunge: -0.55, plunged: -0.55, weakens: -0.45, weaken: -0.45, weakened: -0.45,
  soft: -0.25, softer: -0.3, softens: -0.3, softened: -0.3, lower: -0.2,
  weak: -0.35, weaker: -0.35, weakness: -0.35, fragile: -0.3, bearish: -0.45,
  miss: -0.3, misses: -0.3, cool: -0.15, cools: -0.15, cuts: -0.3, cut: -0.25,
  easing: -0.3, dovish: -0.45, stimulus: -0.25, recession: -0.45, slowdown: -0.35, slows: -0.3,
  disappointing: -0.35, disappoints: -0.35, pressure: -0.25, selloff: -0.4, "sell-off": -0.4,
  loses: -0.3, loss: -0.3, uncertainty: -0.25, fears: -0.3, concerns: -0.25,
  turmoil: -0.4, crisis: -0.4, deficit: -0.2, deficits: -0.2, intervention: -0.3,
  devaluation: -0.5, devalues: -0.5, crash: -0.5, crashes: -0.5, downside: -0.3, upside: 0.3,
  wages: 0.1, payrolls: 0.1, inflation: 0.05, gdp: 0.1, growth: 0.15, expands: 0.25,
  contracts: -0.3, contraction: -0.35, recovery: 0.25, outlook: 0, forecast: 0,
  stagnant: -0.25, stagnation: -0.3,
};

const ZH_WORDS: Record<string, number> = {
  大涨: 0.6, 飙升: 0.7, 涨停: 0.6, 上涨: 0.4, 走高: 0.35, 创新高: 0.5, 反弹: 0.4,
  利好: 0.5, 增持: 0.4, 超预期: 0.4, 回购: 0.3, 增长: 0.3, 盈利: 0.3, 突破: 0.3,
  看多: 0.5, 买入评级: 0.4, 大跌: -0.6, 暴跌: -0.7, 跌停: -0.6, 下跌: -0.4,
  走低: -0.35, 创新低: -0.5, 利空: -0.5, 减持: -0.4, 亏损: -0.4, 不及预期: -0.4,
  处罚: -0.4, 调查: -0.3, 违规: -0.4, 风险: -0.3, 下调: -0.3, 看空: -0.5,
  卖出评级: -0.4, 爆雷: -0.6, 跌破: -0.3, 上调: 0.3,
};

interface Lexicon {
  phrases: Array<[string, number]>;
  words: Record<string, number>;
  zh?: Record<string, number>;
}

const ASSET_LEXICON: Lexicon = { phrases: ASSET_PHRASES, words: ASSET_WORDS, zh: ZH_WORDS };
const FX_LEXICON: Lexicon = { phrases: FX_PHRASES, words: FX_WORDS };

const NEGATORS = new Set([
  "not", "no", "never", "without", "unlikely", "won't", "wont", "isn't", "isnt",
  "aren't", "arent", "doesn't", "doesnt", "don't", "dont", "deny", "denies",
  "denied", "fails", "failed", "fail", "ceasefire", "ends", "avoid", "avoids",
  "averted", "averts", "rule", "rules", "no longer",
]);

const INTENSIFIERS: Record<string, number> = {
  sharply: 1.4, record: 1.3, biggest: 1.4, largest: 1.4, massive: 1.5,
  historic: 1.3, unprecedented: 1.4, dramatically: 1.4, significantly: 1.2,
  surprisingly: 1.2, unexpectedly: 1.2, steeply: 1.3, heavily: 1.2, nearly: 0.8,
  slightly: 0.7, modestly: 0.7, edges: 0.6, edge: 0.6, inch: 0.6, inches: 0.6,
  marginally: 0.6, little: 0.6, "shy of": 0.7, extends: 1.1,
};

function compileLexicon(lex: Lexicon) {
  const words: Record<string, number> = {};
  for (const [k, v] of Object.entries(lex.words)) words[k.toLowerCase()] = v;
  const phrases = lex.phrases.map(([p, w]) => ({
    rx: new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(" ").join("\\s+")}\\b`, "i"),
    w,
  }));
  return { phrases, words };
}

const ASSET_RX = compileLexicon(ASSET_LEXICON);
const FX_RX = compileLexicon(FX_LEXICON);
const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

function scoreWith(text: string, lex: Lexicon, compiled: ReturnType<typeof compileLexicon>): number {
  let score = 0;
  let consumed = text.toLowerCase();
  for (const { rx, w } of compiled.phrases) {
    if (rx.test(consumed)) {
      score += w;
      consumed = consumed.replace(rx, " ");
    }
  }
  if (lex.zh) {
    for (const [w, v] of Object.entries(lex.zh)) {
      if (consumed.includes(w)) {
        score += v;
        consumed = consumed.split(w).join(" ");
      }
    }
  }
  const tokens = consumed.split(/[^a-z'-]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const base = compiled.words[tokens[i]];
    if (base == null) continue;
    let v = base;
    const prev = tokens.slice(Math.max(0, i - 3), i);
    if (prev.some((t) => NEGATORS.has(t))) v = v > 0 ? -v * 0.8 : v * 0.4;
    for (let k = 1; k <= 2; k++) {
      const m = INTENSIFIERS[tokens[i - k]];
      if (m) {
        v *= m;
        break;
      }
    }
    score += v;
  }
  return clamp1(score);
}

export const scoreHeadline = (text: string) => scoreWith(text, ASSET_LEXICON, ASSET_RX);
export const scoreCurrency = (text: string) => scoreWith(text, FX_LEXICON, FX_RX);

const SOURCE_WEIGHT: Record<string, number> = {
  "Yahoo Finance": 1,
  CoinTelegraph: 0.9,
  "Google News": 0.8,
  "web search": 0.6,
};

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

interface RssItem {
  title: string;
  link: string;
  pubDate: string;
  source: string;
}

function parseRss(xml: string, source: string, limit = 15): RssItem[] {
  const items: RssItem[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(xml)) && items.length < limit) {
    const block = m[1];
    const title = sanitizeUntrustedText(
      decodeXml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ""),
      300,
    );
    const link = (
      block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ??
      block.match(/<link[^>]*href="([^"]+)"/)?.[1] ??
      ""
    ).trim();
    const pubDate = (
      block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ??
      block.match(/<published>([\s\S]*?)<\/published>/)?.[1] ??
      block.match(/<dc:date>([\s\S]*?)<\/dc:date>/)?.[1] ??
      ""
    ).trim();
    const src = sanitizeUntrustedText(
      decodeXml(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? source),
      80,
    );
    if (title) items.push({ title, link, pubDate, source: src });
  }
  return items;
}

const RSS_TTL = 5 * 60_000;
const rssCache = new Map<string, { at: number; items: RssItem[] }>();

async function fetchRss(
  url: string,
  source: string,
  limit = 15,
  lang = "en-US",
): Promise<RssItem[]> {
  const hit = rssCache.get(url);
  if (hit && Date.now() - hit.at < RSS_TTL) return hit.items;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
      Accept: "application/rss+xml, application/xml, text/xml",
    },
    signal: AbortSignal.timeout(4_500),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${source} ${res.status}`);
  const items = parseRss(await res.text(), source, limit).filter(
    (i) => !(lang.startsWith("zh") && !/[\u4e00-\u9fff]/.test(i.title)),
  );
  rssCache.set(url, { at: Date.now(), items });
  return items;
}

async function fetchGoogleNews(query: string, limit = 12, lang = "en-US") {
  const [hl, gl] = lang === "zh-CN" ? ["zh-CN", "CN"] : ["en-US", "US"];
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${gl}:${hl.split("-")[0]}`;
  return fetchRss(url, "Google News", limit, lang);
}

async function fetchYahooHeadlines(ticker: string, limit = 12) {
  return fetchRss(
    `https://finance.yahoo.com/rss/headline?s=${encodeURIComponent(ticker)}`,
    "Yahoo Finance",
    limit,
  );
}

export const CALENDAR_TTL = 6 * 60 * 60_000;
let calendarCache: { at: number; events: CalendarEvent[] } | null = null;
let calendarProvider: (() => Promise<CalendarEvent[] | null>) | null = null;
let calendarPersister: ((events: CalendarEvent[]) => Promise<void>) | null = null;

export function setCalendarCache(
  load: (() => Promise<CalendarEvent[] | null>) | null,
  save: ((events: CalendarEvent[]) => Promise<void>) | null,
) {
  calendarProvider = load;
  calendarPersister = save;
}

const eimpact = (v: string): CalendarEvent["impact"] =>
  v === "High" || v === "Medium" || v === "Low" || v === "Holiday"
    ? v
    : v === "Non-Economic"
      ? "Holiday"
      : "Low";

export async function fetchEconomicCalendar(): Promise<CalendarEvent[]> {
  if (calendarCache && Date.now() - calendarCache.at < CALENDAR_TTL) return calendarCache.events;
  if (calendarProvider) {
    const stored = await calendarProvider().catch(() => null);
    if (stored?.length) {
      calendarCache = { at: Date.now(), events: stored };
      return stored;
    }
  }
  const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`forexfactory ${res.status}`);
  const raw = (await res.json()) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error("forexfactory incomplete response: expected event array");
  }
  const events: CalendarEvent[] = raw.map((entry) => {
    const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    return {
      time: String(e.date || ""),
      currency: sanitizeUntrustedText(String(e.country || ""), 12),
      impact: eimpact(String(e.impact || "")),
      title: sanitizeUntrustedText(String(e.title || ""), 180),
      forecast: e.forecast ? sanitizeUntrustedText(String(e.forecast), 40) : undefined,
      previous: e.previous ? sanitizeUntrustedText(String(e.previous), 40) : undefined,
    };
  });
  const validated = validateCalendarEventsPayload(events);
  if (!validated.valid) {
    throw new Error(`forexfactory incomplete response: ${validated.reason ?? "malformed event"}`);
  }
  calendarCache = { at: Date.now(), events: validated.events };
  if (calendarPersister) await calendarPersister(validated.events).catch(() => undefined);
  return validated.events;
}

export function filterEconomicCalendar(
  events: CalendarEvent[],
  opts: { currency?: string; impact?: string; hoursAhead?: number } = {},
): CalendarEvent[] {
  const cur = opts.currency?.trim().toUpperCase();
  const imp = opts.impact?.trim().toLowerCase();
  const now = Date.now();
  const horizonMs = opts.hoursAhead != null ? opts.hoursAhead * 3_600_000 : null;

  return events.filter((e) => {
    if (cur && cur !== "ALL" && e.currency.toUpperCase() !== cur) return false;
    if (imp && imp !== "all" && e.impact.toLowerCase() !== imp) return false;
    if (horizonMs != null && e.time) {
      const ts = Date.parse(e.time);
      if (Number.isFinite(ts) && (ts < now - 30 * 60_000 || ts > now + horizonMs)) return false;
    }
    return true;
  });
}

let fgCache: { at: number; value: { value: number; label: string } } | null = null;
export async function fetchFearGreed(): Promise<{ value: number; label: string } | null> {
  if (fgCache && Date.now() - fgCache.at < 30 * 60_000) return fgCache.value;
  try {
    const res = await fetch("https://api.alternative.me/fng/?limit=1", {
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`fng ${res.status}`);
    const data = (await res.json()) as { data?: Array<{ value: string; value_classification: string }> };
    const d = data.data?.[0];
    if (!d) return null;
    fgCache = { at: Date.now(), value: { value: Number(d.value), label: d.value_classification } };
    return fgCache.value;
  } catch {
    return null;
  }
}

let webSearchProvider: ((query: string, num: number) => Promise<WebSearchHit[]>) | null = null;
export function setWebSearchProvider(
  fn: ((query: string, num: number) => Promise<WebSearchHit[]>) | null,
) {
  webSearchProvider = fn;
}

export async function runWebSearch(query: string, num = 8): Promise<WebSearchHit[]> {
  const hits = webSearchProvider
    ? await webSearchProvider(query, num).catch(() => [])
    : await geminiWebSearch(query, num).catch(() => []);
  return hits.map((h) => ({
    ...h,
    title: sanitizeUntrustedText(h.title, 240),
    snippet: sanitizeUntrustedText(h.snippet, 600),
  }));
}

const SENTIMENT_CACHE_TTL = 5 * 60_000;
const sentimentCache = new Map<string, { at: number; value: SentimentResult }>();
const RECENCY_HALF_LIFE_H = 12;
const MAX_AGE_H = 72;

const normTitle = (t: string) =>
  t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff ]+/g, " ").replace(/\s+/g, " ").trim();

function jaccard(a: string, b: string): number {
  const A = new Set(a.split(" ").filter((w) => w.length > 2));
  const B = new Set(b.split(" ").filter((w) => w.length > 2));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function hasAlias(text: string, alias: string): { hit: boolean; pos: number } {
  const t = text.toLowerCase();
  if (/[\u4e00-\u9fff]/.test(alias)) {
    const pos = t.indexOf(alias);
    return { hit: pos >= 0, pos };
  }
  const m = new RegExp(
    `(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`,
    "i",
  ).exec(t);
  return { hit: Boolean(m), pos: m?.index ?? -1 };
}

function currencyMentions(entity: ResolvedEntity, title: string) {
  const out: Array<{ cur: string; pos: number }> = [];
  const text = title.replace(
    /\b[A-Za-z]{3}\s*[-/]\s*[A-Za-z]{3}\b|\b[A-Z]{3}[a-z]{3}\b|\b[A-Z]{6}\b/g,
    (m) => " ".repeat(m.length),
  );
  for (const cur of [entity.base, entity.quote]) {
    const info = cur ? CURRENCY[cur] : null;
    if (!cur || !info) continue;
    for (const a of [...info.aliases, ...info.economy]) {
      const { hit, pos } = hasAlias(text, a);
      if (hit) out.push({ cur, pos });
    }
    if (cur === "USD") {
      const m = /dollar index|\bdxy\b/i.exec(text);
      if (m) out.push({ cur, pos: m.index });
    }
  }
  return out.sort((a, b) => a.pos - b.pos);
}

function fxMatch(entity: ResolvedEntity, title: string) {
  const base = entity.base ?? "";
  const quote = entity.quote ?? "";
  const codes = new Map<string, number>();
  const codeOk = (a: string, b: string) =>
    KNOWN_CODES.has(a.toUpperCase()) && KNOWN_CODES.has(b.toUpperCase());
  for (const m of title.toLowerCase().matchAll(/\b([a-z]{3})\s*[-/]\s*([a-z]{3})\b/g)) {
    if (codeOk(m[1], m[2])) codes.set(m[1] + m[2], m.index ?? 0);
  }
  for (const m of title.matchAll(/\b([A-Z]{3}[a-z]{3}|[A-Z]{6})\b/g)) {
    if (codeOk(m[1].slice(0, 3).toLowerCase(), m[1].slice(3).toLowerCase())) {
      codes.set(m[1].slice(0, 3).toLowerCase() + m[1].slice(3).toLowerCase(), m.index ?? 0);
    }
  }
  const words = title.split(/\s+/);
  const localPolarity = (pos: number) => {
    const wi = Math.max(0, title.slice(0, pos).split(/\s+/).length - 1);
    return scoreCurrency(words.slice(Math.max(0, wi - 6), wi + 7).join(" "));
  };
  const candidates: Array<{ sign: number; pos: number; cur: boolean }> = [];
  const ours = (base + quote).toLowerCase();
  const oursRev = (quote + base).toLowerCase();
  if (codes.has(ours)) candidates.push({ sign: 1, pos: codes.get(ours)!, cur: false });
  if (codes.has(oursRev)) candidates.push({ sign: -1, pos: codes.get(oursRev)!, cur: false });
  for (const m of currencyMentions(entity, title)) {
    candidates.push({ sign: m.cur === base ? 1 : -1, pos: m.pos, cur: true });
  }
  if (!candidates.length) return { sentiment: 0, weight: 0.15 };
  let subject = candidates[0];
  let best = 0;
  for (const c of candidates) {
    const p = localPolarity(c.pos);
    if (Math.abs(p) > Math.abs(best) + 1e-9) {
      subject = c;
      best = p;
    }
  }
  const polarity = best !== 0 ? best : scoreCurrency(title);
  const otherPairs = [...codes.keys()].some((c) => c !== ours && c !== oursRev);
  const weight = subject.cur && otherPairs ? 0.5 : 1;
  return { sentiment: clamp1(polarity * subject.sign), weight };
}

function entitySentiment(entity: ResolvedEntity, text: string) {
  if (entity.market === "forex") {
    const fx = fxMatch(entity, text);
    return { sentiment: fx.sentiment, matched: fx.weight === 1, weight: fx.weight };
  }
  const specific = entity.aliases.some((a) => a.length > 1 && hasAlias(text, a).hit);
  const sector = !specific && entity.sector.some((a) => a.length > 1 && hasAlias(text, a).hit);
  return {
    sentiment: scoreHeadline(text),
    matched: specific,
    weight: specific ? 1 : sector ? 0.5 : 0.15,
  };
}

const labelOf = (score: number): "bullish" | "bearish" | "neutral" =>
  score > 0.15 ? "bullish" : score < -0.15 ? "bearish" : "neutral";

const inflightSentiment = new Map<string, Promise<SentimentResult>>();

export async function getSentiment(
  rawSymbol: string,
  options?: string | { displayName?: string; now?: Date; includeWeb?: boolean },
): Promise<SentimentResult> {
  const opts = typeof options === "string" ? { displayName: options } : (options ?? {});
  const now = opts.now ?? new Date();
  const entity = resolveEntity(rawSymbol, opts.displayName);
  const cacheKey = `${entity.canonical}|${entity.market}`;
  const hit = sentimentCache.get(cacheKey);
  if (hit && Date.now() - hit.at < SENTIMENT_CACHE_TTL) return hit.value;

  const inflightKey = `${cacheKey}|${opts.includeWeb === false ? "rss" : "web"}`;
  const pending = inflightSentiment.get(inflightKey);
  if (pending) return pending;

  const work = (async () => {
    const yahooTicker =
      entity.market === "us" || entity.market === "global"
        ? entity.canonical
        : entity.market === "crypto"
          ? `${entity.canonical.split("-")[0]}-USD`
          : null;
    const cointelegraph = entity.market === "crypto";

    const headlineJobs = entity.queries.map((q) => fetchGoogleNews(q, 12, entity.lang));
    if (yahooTicker) headlineJobs.push(fetchYahooHeadlines(yahooTicker, 12));
    if (cointelegraph) {
      headlineJobs.push(fetchRss("https://cointelegraph.com/rss", "CoinTelegraph", 40));
    }

    const webJobs =
      opts.includeWeb === false
        ? []
        : [runWebSearch(`${entity.aliases[0]} latest news analysis`, 6)];

    const [headlineLists, webLists, calendarSettled, fearGreed] = await Promise.all([
      Promise.allSettled(headlineJobs),
      Promise.allSettled(webJobs),
      fetchEconomicCalendar().then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason) => ({ status: "rejected" as const, reason }),
      ),
      entity.market === "crypto" ? fetchFearGreed().catch(() => null) : Promise.resolve(null),
    ]);

    let events: CalendarEvent[] = [];
    let calendarAvailable = false;
    let calendarStatus: CalendarAvailabilityStatus = "unavailable";
    let calendarError: string | null = null;
    if (calendarSettled.status === "rejected") {
      const msg =
        calendarSettled.reason instanceof Error
          ? calendarSettled.reason.message
          : String(calendarSettled.reason ?? "Economic calendar retrieval failed");
      calendarAvailable = false;
      calendarStatus = /incomplete|malformed/i.test(msg) ? "incomplete" : "error";
      calendarError = msg;
    } else {
      const validated = validateCalendarEventsPayload(calendarSettled.value);
      if (validated.valid) {
        events = validated.events;
        calendarAvailable = true;
        calendarStatus = "available";
        calendarError = null;
      } else {
        events = [];
        calendarAvailable = false;
        calendarStatus = "incomplete";
        calendarError = validated.reason ?? "Economic calendar response was incomplete.";
      }
    }

  const collected: Array<RssItem & { reliability: number }> = [];
  const seen: string[] = [];
  for (const r of headlineLists) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) {
      const nt = normTitle(item.title);
      if (!nt || seen.some((s) => s === nt || jaccard(s, nt) > 0.6)) continue;
      seen.push(nt);
      collected.push({ ...item, reliability: SOURCE_WEIGHT[item.source] ?? 0.7 });
    }
  }

  const news: SentimentResult["news"] = [];
  let sw = 0;
  let ssw = 0;
  let matchedWeight = 0;
  let matchedCount = 0;

  for (const item of collected) {
    const ageMs = item.pubDate ? now.getTime() - new Date(item.pubDate).getTime() : NaN;
    const ageHours = Number.isNaN(ageMs) ? null : ageMs / 3_600_000;
    if (ageHours != null && (ageHours > MAX_AGE_H || ageHours < -6 * 60)) continue;
    const recency =
      ageHours == null ? 0.3 : Math.pow(0.5, Math.max(0, ageHours) / RECENCY_HALF_LIFE_H);
    const es = entitySentiment(entity, item.title);
    const sentiment = es.sentiment;
    const matched = es.matched;
    let w = item.reliability * recency * es.weight;
    if (Math.abs(sentiment) < 0.05) w *= 0.2;
    sw += w;
    ssw += w * sentiment;
    if (matched) {
      matchedWeight += w;
      matchedCount++;
    }
    news.push({
      title: item.title,
      source: item.source,
      url: item.link,
      published: item.pubDate,
      sentiment: Math.round(sentiment * 100) / 100,
      matched,
      weight: Math.round(w * 1000) / 1000,
      ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10,
      evidenceType: classifyNewsEvidence(item.title),
    });
  }

  news.sort(
    (a, b) => b.weight * (Math.abs(b.sentiment) + 0.1) - a.weight * (Math.abs(a.sentiment) + 0.1),
  );

  let buzzScore = 0;
  let buzzCount = 0;
  let buzzMatched = 0;
  for (const r of webLists) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) {
      const text = `${item.title ?? ""} ${item.snippet ?? ""}`.trim();
      if (!text) continue;
      const es = entitySentiment(entity, text);
      buzzScore += es.sentiment * es.weight;
      buzzCount++;
      if (es.matched) buzzMatched++;
    }
  }
  if (buzzCount) {
    buzzScore = clamp1(buzzScore / Math.max(buzzMatched, Math.min(buzzCount, 3)));
  }

  const newsScore = sw > 0 ? clamp1(ssw / sw) : 0;
  let overall = 0;
  let weight = 0;
  if (sw > 0) {
    overall += newsScore * 0.7;
    weight += 0.7;
  }
  if (buzzCount >= 3) {
    overall += buzzScore * 0.3;
    weight += 0.3;
  }
  overall = weight ? overall / weight : 0;

  if (fearGreed) {
    const v = fearGreed.value;
    const tilt = v <= 25 ? (25 - v) / 25 : v >= 75 ? -(v - 75) / 25 : 0;
    overall = clamp1(overall * 0.9 + tilt * 0.1);
  }

  const confidence = Math.min(1, matchedWeight / 4 + (buzzCount >= 3 ? 0.1 : 0));
  const relevant = events.filter((e) => entity.currencies.includes(e.currency));
  const upcoming = relevant
    .filter((e) => e.impact === "High" && e.time)
    .map((e) => ({ ...e, ts: new Date(e.time).getTime() }))
    .filter((e) => !Number.isNaN(e.ts))
    .sort((a, b) => a.ts - b.ts);
  const nextEventRaw = upcoming.find((e) => e.ts >= now.getTime() - 30 * 60_000);
  const minutesTo = nextEventRaw
    ? Math.round((nextEventRaw.ts - now.getTime()) / 60_000)
    : null;
  const nextEvent = nextEventRaw
    ? {
        time: nextEventRaw.time,
        currency: nextEventRaw.currency,
        impact: nextEventRaw.impact,
        title: nextEventRaw.title,
        forecast: nextEventRaw.forecast,
        previous: nextEventRaw.previous,
        minutesTo: minutesTo ?? 0,
      }
    : null;
  const newsConflict = detectConflictingReports(news);
  const eventRiskGate = evaluateEventRiskGate({
    events,
    relevantCurrencies: entity.currencies,
    relevantDrivers: entity.drivers,
    now,
    newsConflict,
  });
  const eventRisk: "high" | "medium" | "low" =
    eventRiskGate.level === "block_new_entry" || eventRiskGate.level === "high_risk"
      ? "high"
      : eventRiskGate.level === "caution"
        ? "medium"
        : "low";
  const next24h = upcoming
    .filter((e) => e.ts > now.getTime() && e.ts < now.getTime() + 24 * 3_600_000)
    .slice(0, 5)
    .map(({ ts: _ts, ...e }) => e);

  const sources = ["Google News RSS"];
  if (yahooTicker) sources.push("Yahoo Finance RSS");
  if (cointelegraph) sources.push("CoinTelegraph RSS");
  if (webLists.some((r) => r.status === "fulfilled" && r.value.length)) {
    sources.push("Gemini web search");
  }
  if (calendarAvailable) sources.push("ForexFactory calendar");
  if (fearGreed) sources.push("Fear & Greed Index");

  const result: SentimentResult = {
    score: Math.round(overall * 100) / 100,
    label: labelOf(overall),
    confidence: Math.round(confidence * 100) / 100,
    newsScore: Math.round(newsScore * 100) / 100,
    newsCount: news.length,
    matchedCount,
    buzzScore: Math.round(buzzScore * 100) / 100,
    buzzCount,
    events: events.slice(0, 80),
    upcomingHighImpact: next24h,
    calendarAvailable,
    calendarStatus,
    calendarError,
    eventRisk,
    eventRiskGate,
    newsConflict,
    relevantDrivers: entity.drivers,
    nextEvent,
    fearGreed,
    news: news.slice(0, 14),
    sources,
    fetchedAt: now.toISOString(),
  };

  sentimentCache.set(cacheKey, { at: Date.now(), value: result });
  return result;
  })().finally(() => {
    inflightSentiment.delete(inflightKey);
  });

  inflightSentiment.set(inflightKey, work);
  return work;
}
