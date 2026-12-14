import { createHmac } from "node:crypto";
import { getBroker, type BrokerDef } from "./brokers.ts";

async function jsonFetch(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 12_000,
): Promise<{ status: number; body: string }> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  return { status: res.status, body: await res.text() };
}

function hmacSha256(
  secret: string,
  message: string,
  encoding: "hex" | "base64" = "hex",
): string {
  return createHmac("sha256", secret).update(message).digest(encoding);
}

function validateOnly(broker: BrokerDef, creds: Record<string, string>) {
  const key = creds.api_key ?? creds.access_token ?? creds.app_key ?? creds.account ?? "";
  const looksLikeKey = /^[A-Za-z0-9_\-.]{4,}$/.test(key) || Object.keys(creds).length >= 2;
  return {
    ok: looksLikeKey,
    verificationSupport: broker.verificationSupport,
    liveExecutionEnabled: false as const,
    message: looksLikeKey
      ? `Credential format validated locally (no live broker endpoint called). ${broker.notes}`
      : "Credentials look malformed.",
  };
}

export async function testBrokerConnection(
  brokerId: string,
  environment: "paper" | "live",
  creds: Record<string, string>,
): Promise<{
  ok: boolean;
  message: string;
  verificationSupport?: BrokerDef["verificationSupport"];
  liveExecutionEnabled?: false;
  accountInfo?: Record<string, unknown>;
}> {
  const broker = getBroker(brokerId);
  if (!broker) return { ok: false, message: `Unknown broker ${brokerId}` };

  const missing = broker.fields.filter((f) => !creds[f.key]?.trim()).map((f) => f.label);
  if (missing.length) {
    return {
      ok: false,
      verificationSupport: broker.verificationSupport,
      liveExecutionEnabled: false,
      message: `Missing credentials: ${missing.join(", ")}`,
    };
  }

  if (broker.testMode === "validate" || !broker.rest) {
    return validateOnly(broker, creds);
  }

  const base =
    environment === "paper" ? (broker.rest.paperBase ?? broker.rest.liveBase) : broker.rest.liveBase;
  const url = `${base}${broker.rest.path}`;

  try {
    switch (broker.rest.authStyle) {
      case "alpaca": {
        const { status, body } = await jsonFetch(url, {
          "APCA-API-KEY-ID": creds.key_id,
          "APCA-API-SECRET-KEY": creds.secret_key,
        });
        if (status === 200) {
          const acct = JSON.parse(body) as Record<string, string>;
          return {
            ok: true,
            verificationSupport: broker.verificationSupport,
            liveExecutionEnabled: false,
            message: `Verified read-only connection to Alpaca ${environment} account ${acct.account_number ?? ""}`.trim(),
            accountInfo: {
              equity: parseFloat(acct.equity),
              cash: parseFloat(acct.cash),
              buyingPower: parseFloat(acct.buying_power),
              currency: acct.currency,
              account: acct.account_number,
            },
          };
        }
        return {
          ok: false,
          verificationSupport: broker.verificationSupport,
          liveExecutionEnabled: false,
          message: `Alpaca rejected credentials (HTTP ${status})`,
        };
      }
      case "binance-hmac": {
        const recvWindow = 10_000;
        const timestamp = Date.now();
        const query = `timestamp=${timestamp}&recvWindow=${recvWindow}`;
        const signature = hmacSha256(creds.api_secret, query, "hex");
        const { status, body } = await jsonFetch(`${url}?${query}&signature=${signature}`, {
          "X-MBX-APIKEY": creds.api_key,
        });
        if (status === 200) {
          const acct = JSON.parse(body) as {
            balances?: Array<{ asset: string; free: string; locked: string }>;
          };
          const balances = (acct.balances ?? []).filter(
            (b) => parseFloat(b.free) + parseFloat(b.locked) > 0,
          );
          const usdt = balances.find((b) => b.asset === "USDT");
          return {
            ok: true,
            verificationSupport: broker.verificationSupport,
            liveExecutionEnabled: false,
            message: `Verified read-only connection to Binance — ${balances.length} funded assets`,
            accountInfo: {
              account: "spot",
              cash: usdt ? parseFloat(usdt.free) : undefined,
            },
          };
        }
        if (status === 401) {
          return {
            ok: false,
            verificationSupport: broker.verificationSupport,
            liveExecutionEnabled: false,
            message: "Binance rejected the API key (HTTP 401)",
          };
        }
        return {
          ok: false,
          verificationSupport: broker.verificationSupport,
          liveExecutionEnabled: false,
          message: `Binance API error (HTTP ${status}): ${body.slice(0, 140)}`,
        };
      }
      case "okx-hmac": {
        const timestamp = new Date().toISOString();
        const sign = hmacSha256(creds.api_secret, `${timestamp}GET${broker.rest.path}`, "base64");
        const { status, body } = await jsonFetch(url, {
          "OK-ACCESS-KEY": creds.api_key,
          "OK-ACCESS-SIGN": sign,
          "OK-ACCESS-TIMESTAMP": timestamp,
          "OK-ACCESS-PASSPHRASE": creds.passphrase,
        });
        if (status === 200) {
          const resp = JSON.parse(body) as {
            code?: string;
            msg?: string;
            data?: Array<{ totalEq?: string }>;
          };
          if (resp.code === "0") {
            const details = resp.data?.[0];
            return {
              ok: true,
              verificationSupport: broker.verificationSupport,
              liveExecutionEnabled: false,
              message: `Verified read-only connection to OKX — ${
                details?.totalEq
                  ? `$${parseFloat(details.totalEq).toFixed(2)} equity`
                  : "account reachable"
              }`,
              accountInfo: {
                equity: details?.totalEq ? parseFloat(details.totalEq) : undefined,
                account: "spot",
              },
            };
          }
          return {
            ok: false,
            verificationSupport: broker.verificationSupport,
            liveExecutionEnabled: false,
            message: `OKX error ${resp.code}: ${resp.msg ?? ""}`.slice(0, 160),
          };
        }
        return {
          ok: false,
          verificationSupport: broker.verificationSupport,
          liveExecutionEnabled: false,
          message: `OKX API error (HTTP ${status})`,
        };
      }
      case "header-bearer": {
        const token = creds.access_token ?? creds.api_key;
        const { status, body } = await jsonFetch(url, { Authorization: `Bearer ${token}` });
        if (status === 200) {
          const info = JSON.parse(body) as Record<string, unknown>;
          return {
            ok: true,
            verificationSupport: broker.verificationSupport,
            liveExecutionEnabled: false,
            message: `Verified read-only connection to ${broker.name}`,
            accountInfo: {
              equity: info.equity ?? info.netAssetValue ?? info.equityValue,
              currency: info.currency,
              account: info.account ?? info.id,
            },
          };
        }
        return {
          ok: false,
          verificationSupport: broker.verificationSupport,
          liveExecutionEnabled: false,
          message: `${broker.name} rejected the token (HTTP ${status})`,
        };
      }
      default:
        return validateOnly(broker, creds);
    }
  } catch (err) {
    return {
      ok: false,
      verificationSupport: broker.verificationSupport,
      liveExecutionEnabled: false,
      message: `Connection failed: ${err instanceof Error ? err.message : "network error"}`,
    };
  }
}

export async function executeLiveOrder(): Promise<{
  ok: false;
  code: "LIVE_EXECUTION_DISABLED";
  message: string;
}> {
  return {
    ok: false,
    code: "LIVE_EXECUTION_DISABLED",
    message:
      "Real-money order execution is intentionally disabled in this trading terminal. Use paper trading accounts for simulated execution.",
  };
}
