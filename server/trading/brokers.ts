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
