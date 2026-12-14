export type VerificationSupport = "verified_rest_read" | "format_validated_only";

export interface BrokerField {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
}

export interface BrokerRestConfig {
  paperBase?: string;
  liveBase: string;
  path: string;
  authStyle: "alpaca" | "binance-hmac" | "okx-hmac" | "header-bearer";
}

export interface BrokerDef {
  id: string;
  name: string;
  region: string;
  verificationSupport: VerificationSupport;
  liveExecutionEnabled: false;
  capabilities: Array<"read" | "sim" | "live">;
  fields: BrokerField[];
  testMode: "rest" | "validate";
  rest?: BrokerRestConfig;
  notes: string;
}

export const BROKERS: BrokerDef[] = [
  {
    id: "alpaca",
    name: "Alpaca",
    region: "US",
    verificationSupport: "verified_rest_read",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "key_id", label: "API Key ID", placeholder: "PKXXXXXX" },
      { key: "secret_key", label: "API Secret Key", secret: true },
    ],
    testMode: "rest",
    rest: {
      paperBase: "https://paper-api.alpaca.markets",
      liveBase: "https://api.alpaca.markets",
      path: "/v2/account",
      authStyle: "alpaca",
    },
    notes: "Verified REST read-only check against /v2/account. Live order routing is disabled.",
  },
  {
    id: "binance",
    name: "Binance",
    region: "Global",
    verificationSupport: "verified_rest_read",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true },
    ],
    testMode: "rest",
    rest: {
      liveBase: "https://api.binance.com",
      path: "/api/v3/account",
      authStyle: "binance-hmac",
    },
    notes: "Verified HMAC-SHA256 REST read-only check against /api/v3/account. Live order routing is disabled.",
  },
  {
    id: "okx",
    name: "OKX",
    region: "Global",
    verificationSupport: "verified_rest_read",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true },
      { key: "passphrase", label: "Passphrase", secret: true },
    ],
    testMode: "rest",
    rest: {
      liveBase: "https://www.okx.com",
      path: "/api/v5/account/balance",
      authStyle: "okx-hmac",
    },
    notes: "Verified HMAC-SHA256 REST read-only check against /api/v5/account/balance. Live order routing is disabled.",
  },
  {
    id: "dhan",
    name: "Dhan",
    region: "India",
    verificationSupport: "verified_rest_read",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "client_id", label: "Client ID" },
      { key: "access_token", label: "Access Token", secret: true },
    ],
    testMode: "rest",
    rest: {
      liveBase: "https://api.dhan.co",
      path: "/v2/fundlimit",
      authStyle: "header-bearer",
    },
    notes: "Verified REST read-only check against /v2/fundlimit. Live order routing is disabled.",
  },
  {
    id: "trading212",
    name: "Trading 212",
    region: "EU / UK",
    verificationSupport: "verified_rest_read",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [{ key: "api_key", label: "API Key", secret: true }],
    testMode: "rest",
    rest: {
      liveBase: "https://live.trading212.com",
      path: "/api/v0/equity/account/info",
      authStyle: "header-bearer",
    },
    notes: "Verified REST read-only check against Trading 212 account info. Live order routing is disabled.",
  },
  {
    id: "etoro",
    name: "eToro",
    region: "Global",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "api_key", label: "Public API Key" },
      { key: "user_key", label: "User Key", secret: true },
    ],
    testMode: "validate",
    notes: "Format-validated only — live REST verification & execution are not enabled in this terminal.",
  },
  {
    id: "futu",
    name: "Futu",
    region: "HK / US / CN",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "host", label: "FutuOpenD Host", placeholder: "127.0.0.1" },
      { key: "port", label: "FutuOpenD Port", placeholder: "11111" },
    ],
    testMode: "validate",
    notes: "Format-validated only — requires a local FutuOpenD gateway not routed from cloud runtime.",
  },
  {
    id: "ibkr",
    name: "Interactive Brokers",
    region: "Global",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "gateway_url", label: "Client Portal Gateway URL", placeholder: "https://localhost:5000" },
    ],
    testMode: "validate",
    notes: "Format-validated only — requires local IBKR Client Portal gateway; live execution disabled.",
  },
  {
    id: "kis",
    name: "Korea Investment & Securities",
    region: "Korea",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "app_key", label: "App Key" },
      { key: "app_secret", label: "App Secret", secret: true },
      { key: "account_no", label: "Account Number" },
    ],
    testMode: "validate",
    notes: "Format-validated only — live REST verification and order execution are not implemented.",
  },
  {
    id: "longbridge",
    name: "Longbridge",
    region: "HK / US",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "app_key", label: "App Key" },
      { key: "app_secret", label: "App Secret", secret: true },
      { key: "access_token", label: "Access Token", secret: true },
    ],
    testMode: "validate",
    notes: "Format-validated only — live REST verification and order execution are not implemented.",
  },
  {
    id: "mstock",
    name: "mStock",
    region: "India / UAE",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [{ key: "api_key", label: "API Key", secret: true }],
    testMode: "validate",
    notes: "Format-validated only — encrypted storage only; no live REST adapter.",
  },
  {
    id: "mt5",
    name: "MetaTrader 5",
    region: "Global",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "account", label: "MT5 Account Number" },
      { key: "password", label: "Password", secret: true },
      { key: "server", label: "Server", placeholder: "Exness-MT5Trial" },
    ],
    testMode: "validate",
    notes: "Format-validated only — MT5 requires an external bridge daemon; no live execution in this app.",
  },
  {
    id: "robinhood",
    name: "Robinhood",
    region: "US",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "username", label: "Username" },
      { key: "password", label: "Password", secret: true },
      { key: "account_number", label: "Account Number" },
    ],
    testMode: "validate",
    notes: "Format-validated only — unofficial/interactive MFA flows are not enabled; no live execution.",
  },
  {
    id: "scalable",
    name: "Scalable Capital",
    region: "Germany / EU",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [{ key: "access_token", label: "Access Token", secret: true }],
    testMode: "validate",
    notes: "Format-validated only — encrypted vault storage only; no live adapter.",
  },
  {
    id: "shoonya",
    name: "Shoonya (Finvasia)",
    region: "India",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "user_id", label: "User ID" },
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true },
    ],
    testMode: "validate",
    notes: "Format-validated only — no live REST adapter enabled.",
  },
  {
    id: "tiger",
    name: "Tiger Brokers",
    region: "HK / SG / US",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "tiger_id", label: "Tiger ID" },
      { key: "private_key", label: "RSA Private Key", secret: true },
      { key: "account", label: "Account ID" },
    ],
    testMode: "validate",
    notes: "Format-validated only — RSA OpenAPI signing is not enabled in this runtime.",
  },
  {
    id: "toss",
    name: "Toss Securities",
    region: "Korea",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [{ key: "access_token", label: "Access Token", secret: true }],
    testMode: "validate",
    notes: "Format-validated only — encrypted vault storage only.",
  },
  {
    id: "upbit",
    name: "Upbit",
    region: "Korea",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "access_key", label: "Access Key" },
      { key: "secret_key", label: "Secret Key", secret: true },
    ],
    testMode: "validate",
    notes: "Format-validated only — encrypted vault storage only.",
  },
  {
    id: "zerodha",
    name: "Zerodha (Kite Connect)",
    region: "India",
    verificationSupport: "format_validated_only",
    liveExecutionEnabled: false,
    capabilities: ["read"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "access_token", label: "Access Token", secret: true },
    ],
    testMode: "validate",
    notes: "Format-validated only — encrypted vault storage only; no live order routing.",
  },
];

export function getBroker(id: string): BrokerDef | undefined {
  return BROKERS.find((b) => b.id === id);
}

export const DEFAULT_MANDATE = {
  allowLive: false,
  symbols: [] as string[],
  maxOrderNotional: 0,
  maxExposureNotional: 0,
  dailyOrderLimit: 0,
};

export interface PaperBrokerProfile {
  id: string;
  name: string;
  brand: string;
  accountType: string;
  platform: string;
  /** Spread in basis points (1 bp = 0.01% = ~1 pip on EURUSD) by market class */
  spreadBps: {
    forex: number;
    metals: number;
    crypto: number;
    us: number;
    hk: number;
    a_share: number;
    global: number;
  };
  /** Per-side commission in USD per 1.00 standard FX/CFD lot (100,000 units). 0 for spread-only Standard accounts. */
  commissionPerLotPerSideUsd: number;
  /** Per-side fee in basis points for non-FX instruments (stocks, crypto, indices). */
  feeBps: number;
  /** Execution slippage in basis points */
  slippageBps: number;
  /** FX / Metals leverage (e.g. 500 = 1:500) */
  fxLeverage: number;
  /** Non-FX CFD leverage (e.g. 20 = 1:20, 1 = 1:1 cash) */
  cfdLeverage: number;
  /** Tradable MT5 Deposit Credit Bonus % of starting balance (added to Equity & Free Margin) */
  depositBonusPct: number;
  /** Margin Call warning threshold % */
  marginCallPct: number;
  /** Automatic Margin Stop-Out liquidation threshold % */
  stopOutPct: number;
  /** Daily overnight swap cost estimate in bps */
  swapBpsPerDay: number;
  notes: string;
}

export const DEFAULT_PAPER_BROKER_ID = "vibe_default";

export const PAPER_BROKER_PROFILES: PaperBrokerProfile[] = [
  {
    id: "onys_kapital_std",
    name: "Onys Kapital — Standard",
    brand: "Onys Kapital",
    accountType: "Standard (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 1.4,
      metals: 2.5,
      crypto: 8.0,
      us: 2.5,
      hk: 4.0,
      a_share: 4.5,
      global: 3.5,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 0,
    slippageBps: 0.6,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 20,
    marginCallPct: 80,
    stopOutPct: 20,
    swapBpsPerDay: 0.5,
    notes: "Zero commission, all-in MT5 spread, 1:500 leverage, 20% tradable credit bonus, 20% stop-out.",
  },
  {
    id: "onys_kapital_raw",
    name: "Onys Kapital — Raw ECN",
    brand: "Onys Kapital",
    accountType: "Raw ECN (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 0.2,
      metals: 0.8,
      crypto: 4.5,
      us: 1.2,
      hk: 2.5,
      a_share: 3.0,
      global: 2.0,
    },
    commissionPerLotPerSideUsd: 3.5,
    feeBps: 3.5,
    slippageBps: 0.4,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 80,
    stopOutPct: 20,
    swapBpsPerDay: 0.45,
    notes: "Raw ECN spreads from 0.2 pips, $7/lot round-turn ($3.50/side), 1:500 leverage, 20% stop-out.",
  },
  {
    id: "onys_kapital_bonus50",
    name: "Onys Kapital — 50% Bonus",
    brand: "Onys Kapital",
    accountType: "Bonus 50% (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 1.8,
      metals: 3.2,
      crypto: 10.0,
      us: 3.5,
      hk: 5.0,
      a_share: 5.5,
      global: 4.5,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 0,
    slippageBps: 0.8,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 50,
    marginCallPct: 100,
    stopOutPct: 30,
    swapBpsPerDay: 0.6,
    notes: "Zero commission with 50% tradable deposit credit bonus added to Equity & Free Margin, 1:500 leverage.",
  },
  {
    id: "exness_std",
    name: "Exness — Standard",
    brand: "Exness",
    accountType: "Standard (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 1.0,
      metals: 2.0,
      crypto: 6.0,
      us: 2.0,
      hk: 3.5,
      a_share: 4.0,
      global: 3.0,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 0,
    slippageBps: 0.5,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 60,
    stopOutPct: 0,
    swapBpsPerDay: 0,
    notes: "Zero commission, tight standard spreads, swap-free simulation, 0% stop-out level.",
  },
  {
    id: "exness_raw",
    name: "Exness — Raw Spread",
    brand: "Exness",
    accountType: "Raw Spread (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 0.1,
      metals: 0.6,
      crypto: 4.0,
      us: 1.0,
      hk: 2.2,
      a_share: 2.8,
      global: 1.8,
    },
    commissionPerLotPerSideUsd: 3.5,
    feeBps: 3.5,
    slippageBps: 0.4,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 60,
    stopOutPct: 0,
    swapBpsPerDay: 0,
    notes: "Ultra-raw spreads from 0.1 pips, $3.50/lot per side commission, 0% stop-out.",
  },
  {
    id: "icmarkets_raw",
    name: "IC Markets — Raw Spread",
    brand: "IC Markets",
    accountType: "Raw Spread (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 0.15,
      metals: 0.7,
      crypto: 5.0,
      us: 1.5,
      hk: 2.5,
      a_share: 3.0,
      global: 2.0,
    },
    commissionPerLotPerSideUsd: 3.5,
    feeBps: 3.5,
    slippageBps: 0.35,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 100,
    stopOutPct: 50,
    swapBpsPerDay: 0.4,
    notes: "True ECN raw spreads, $7/lot round-turn ($3.50/side), 1:500 leverage, 50% stop-out.",
  },
  {
    id: "pepperstone_razor",
    name: "Pepperstone — Razor",
    brand: "Pepperstone",
    accountType: "Razor (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 0.2,
      metals: 0.9,
      crypto: 5.0,
      us: 1.5,
      hk: 2.5,
      a_share: 3.0,
      global: 2.0,
    },
    commissionPerLotPerSideUsd: 3.5,
    feeBps: 3.5,
    slippageBps: 0.4,
    fxLeverage: 200,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 90,
    stopOutPct: 50,
    swapBpsPerDay: 0.4,
    notes: "Razor institutional spreads, $7/lot round-turn, 1:200 leverage, 50% stop-out.",
  },
  {
    id: "xm_ultralow",
    name: "XM — Ultra Low + Bonus",
    brand: "XM",
    accountType: "Ultra Low (MT5)",
    platform: "MT5",
    spreadBps: {
      forex: 0.8,
      metals: 1.8,
      crypto: 7.0,
      us: 2.5,
      hk: 3.8,
      a_share: 4.2,
      global: 3.2,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 0,
    slippageBps: 0.6,
    fxLeverage: 500,
    cfdLeverage: 20,
    depositBonusPct: 20,
    marginCallPct: 50,
    stopOutPct: 20,
    swapBpsPerDay: 0.3,
    notes: "Zero commission, tight 0.8-pip FX spread, 20% credit bonus, 1:500 leverage, 20% stop-out.",
  },
  {
    id: "binance_spot",
    name: "Binance — Crypto Pro",
    brand: "Binance",
    accountType: "Spot / Perp",
    platform: "Exchange",
    spreadBps: {
      forex: 1.5,
      metals: 2.0,
      crypto: 1.0,
      us: 2.0,
      hk: 3.0,
      a_share: 3.5,
      global: 2.5,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 10,
    slippageBps: 0.5,
    fxLeverage: 20,
    cfdLeverage: 20,
    depositBonusPct: 0,
    marginCallPct: 80,
    stopOutPct: 25,
    swapBpsPerDay: 0.3,
    notes: "Crypto-focused 0.10% taker fee, ultra-tight 1 bp crypto spread, 1:20 leverage.",
  },
  {
    id: "vibe_default",
    name: "Vibe Standard (Default)",
    brand: "Vibe Sim",
    accountType: "Standard Sim",
    platform: "MT5",
    spreadBps: {
      forex: 1.2,
      metals: 2.0,
      crypto: 4.5,
      us: 1.5,
      hk: 3.5,
      a_share: 4.0,
      global: 3.0,
    },
    commissionPerLotPerSideUsd: 0,
    feeBps: 2,
    slippageBps: 1.0,
    fxLeverage: 20,
    cfdLeverage: 1,
    depositBonusPct: 0,
    marginCallPct: 100,
    stopOutPct: 50,
    swapBpsPerDay: 0,
    notes: "Default balanced simulator: 2 bps commission, 1:20 FX leverage, 0% bonus, 50% stop-out.",
  },
];

export function getPaperBrokerProfile(id?: string | null): PaperBrokerProfile {
  if (id) {
    const found = PAPER_BROKER_PROFILES.find((b) => b.id === id);
    if (found) return found;
  }
  return (
    PAPER_BROKER_PROFILES.find((b) => b.id === DEFAULT_PAPER_BROKER_ID) ??
    PAPER_BROKER_PROFILES[0]
  );
}

export function isMetalSymbol(symbol: string): boolean {
  const s = symbol.toUpperCase();
  return (
    s.startsWith("XAU") ||
    s.startsWith("XAG") ||
    s.startsWith("GC=") ||
    s.startsWith("SI=") ||
    s === "GOLD" ||
    s === "SILVER"
  );
}

export function getBrokerSpreadBps(
  profile: PaperBrokerProfile,
  market: string,
  symbol?: string,
): number {
  if (symbol && isMetalSymbol(symbol)) return profile.spreadBps.metals;
  const key = market as keyof PaperBrokerProfile["spreadBps"];
  if (key in profile.spreadBps) return profile.spreadBps[key];
  return profile.spreadBps.global;
}

export function computeBrokerCreditBonus(
  startingCash: number,
  profile: PaperBrokerProfile,
): number {
  if (!(startingCash > 0) || !(profile.depositBonusPct > 0)) return 0;
  return Number(((startingCash * profile.depositBonusPct) / 100).toFixed(2));
}

export function computeBrokerFeeUsd(params: {
  profile: PaperBrokerProfile;
  symbol: string;
  isForex: boolean;
  qty: number;
  notionalUsd: number;
}): number {
  const { profile, isForex, qty, notionalUsd } = params;
  if (isForex) {
    if (profile.commissionPerLotPerSideUsd > 0) {
      const lots = Math.abs(qty) / 100_000;
      return Number((lots * profile.commissionPerLotPerSideUsd).toFixed(4));
    }
    // Spread-only standard FX accounts have feeBps === 0 -> $0 commission; vibe_default has feeBps === 2
    return Number(((notionalUsd * profile.feeBps) / 10_000).toFixed(4));
  }
  return Number(((notionalUsd * profile.feeBps) / 10_000).toFixed(4));
}

