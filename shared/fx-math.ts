/**
 * Shared FX conversion, notional, risk, spread, fee, margin, and P/L maths.
 *
 * Imported by BOTH backend (`server/`) and frontend (`src/`) so Auto-Size,
 * Paper Ticket, Confirmation Modal, Pending Orders, Floating P/L, and Journal
 * use ONE exact mathematical source of truth.
 */

const FX_CODES = new Set([
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CHF",
  "CAD",
  "AUD",
  "NZD",
  "CNH",
  "CNY",
  "HKD",
  "SGD",
  "SEK",
  "NOK",
  "MXN",
  "ZAR",
  "TRY",
  "PLN",
  "INR",
  "AED",
  "SAR",
]);

export interface ParsedFxPair {
  base: string;
  quote: string;
}

export interface FxConversionMeta {
  isFx: boolean;
  base: string | null;
  quote: string | null;
  /** Value of 1 unit of quote currency in USD (used for Risk, P/L, and pip value). */
  quoteToUsd: number;
  /** Value of 1 unit of base currency in USD (used for Notional USD and Margin). */
  baseToUsd: number;
  /** Human-readable quote conversion audit label, e.g. "JPY→USD @ 1/162.08" or "AUD→USD @ 0.6402". */
  quoteRateLabel: string;
  /** Human-readable base conversion audit label, e.g. "AUD→USD @ 0.6402" or "EUR→USD @ 1.0713". */
  baseRateLabel: string;
  /** Combined audit string shown in Confirmation Modal & Auto-Size preview. */
  conversionRateLabel: string;
  /** Underlying quote-currency pair rate when fetched directly (e.g. USDJPY=162.08, AUDUSD=0.6402). */
  quoteRateRaw?: number | null;
  quoteRatePair?: string | null;
  /** Underlying base-currency pair rate when fetched directly (e.g. AUDUSD=0.6402, EURUSD=1.0713). */
  baseRateRaw?: number | null;
  baseRatePair?: string | null;
  exact: boolean;
  stale?: boolean;
  reason?: string | null;
}

export interface OrderMetricsInput {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  entryPrice: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  equity?: number | null;
  spreadBps?: number;
  feeBps?: number;
  commissionPerLotPerSideUsd?: number;
  leverage: number;
  leverageSourceLabel?: string;
  fxConversion?: Partial<FxConversionMeta> | null;
}

export interface OrderMetricsOutput {
  isFx: boolean;
  conversion: FxConversionMeta;
  /** Position notional in USD: for FX = units × baseToUsd; for non-FX = qty × entry × quoteToUsd. */
  notionalUsd: number;
  /** Pure price-movement risk to SL in USD (before entry spread & fee): units × |entry - SL| × quoteToUsd. */
  priceRiskUsd: number | null;
  /** Half-spread cost on entry in USD: notionalUsd × (spreadBps / 20_000). */
  spreadCostUsd: number;
  /** Broker commission/fee on entry in USD. */
  estFeeUsd: number;
  /** Total estimated risk including entry spread + fee (matches paper confirmation). */
  estRiskUsd: number | null;
  /** Pure price-movement reward to TP in USD (net of entry spread & fee when TP provided). */
  estRewardUsd: number | null;
  /** Risk as % of equity (based on estRiskUsd). */
  riskPctOfEquity: number | null;
  /** Price-only risk as % of equity. */
  priceRiskPctOfEquity: number | null;
  /** Required margin in USD: notionalUsd / leverage. */
  marginUsd: number;
  /** Leverage used for margin calculation (e.g. 500 for 1:500). */
  leverage: number;
  /** Source label for leverage, e.g. "1:500 · Onys Kapital Standard". */
  leverageSourceLabel: string;
  /** Stop-loss distance in price units. */
  slDistance: number | null;
  /** Reward-to-risk ratio (pure price ratio |TP - entry| / |entry - SL|). */
  rrRatio: number | null;
}

export function parseFxPairShared(symbol: string): ParsedFxPair | null {
  const clean = String(symbol || "")
    .trim()
    .toUpperCase()
    .replace(/=X$/i, "")
    .replace(/[/\-_]/g, "");
  if (clean.length !== 6) return null;
  const base = clean.slice(0, 3);
  const quote = clean.slice(3, 6);
  if (base === quote) return null;
  if (FX_CODES.has(base) && FX_CODES.has(quote)) {
    return { base, quote };
  }
  return null;
}

export function formatFxRateNumber(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "—";
  if (rate >= 20) return rate.toFixed(2);
  if (rate >= 2) return rate.toFixed(4);
  return rate.toFixed(4);
}

/**
 * Formats an audit label for converting `ccy` into USD.
 * - For USD: "USD (1:1)"
 * - When rate < 0.05 (e.g. JPY where USDJPY = 162.08): "JPY→USD @ 1/162.08"
 * - When raw pair was USD<CCY> (e.g. USDCHF = 0.8716): "CHF→USD @ 1/0.8716"
 * - Otherwise (e.g. AUDUSD = 0.6402, EURUSD = 1.0713): "AUD→USD @ 0.6402"
 */
export function formatCurrencyToUsdLabel(
  ccy: string,
  usdPerUnitRate: number,
  opts?: { pairSymbol?: string | null; rawPrice?: number | null },
): string {
  const code = ccy.toUpperCase();
  if (code === "USD") return "USD (1:1)";
  if (!Number.isFinite(usdPerUnitRate) || usdPerUnitRate <= 0) {
    return `${code}→USD unavailable`;
  }
  const pairUpper = (opts?.pairSymbol ?? "").toUpperCase();
  const isInversePair =
    pairUpper.startsWith(`USD${code}`) ||
    pairUpper.startsWith(`USD/${code}`) ||
    code === "JPY" ||
    code === "CHF" ||
    code === "CAD" ||
    code === "SGD" ||
    code === "HKD" ||
    code === "CNH" ||
    code === "CNY" ||
    code === "MXN" ||
    code === "ZAR" ||
    code === "SEK" ||
    code === "NOK" ||
    code === "PLN" ||
    code === "TRY" ||
    code === "INR" ||
    code === "AED" ||
    code === "SAR";

  if (isInversePair) {
    const inv =
      opts?.rawPrice != null && Number.isFinite(opts.rawPrice) && opts.rawPrice > 0 && pairUpper.startsWith("USD")
        ? opts.rawPrice
        : 1 / usdPerUnitRate;
    return `${code}→USD @ 1/${formatFxRateNumber(inv)}`;
  }

  const direct =
    opts?.rawPrice != null && Number.isFinite(opts.rawPrice) && opts.rawPrice > 0 && !pairUpper.startsWith("USD")
      ? opts.rawPrice
      : usdPerUnitRate;
  return `${code}→USD @ ${formatFxRateNumber(direct)}`;
}

/**
 * Resolves exact USD conversion multipliers for any FX pair or non-FX instrument.
 *
 * Rules for `BASE/QUOTE` in a USD account:
 * - `quoteToUsd` = value of 1 unit of QUOTE in USD:
 *     - If QUOTE === USD -> 1
 *     - If BASE === USD  -> 1 / entryPrice
 *     - Cross pair       -> provided `quoteToUsd` (e.g. 1/USDJPY or AUDUSD)
 * - `baseToUsd` = value of 1 unit of BASE in USD:
 *     - If BASE === USD  -> 1
 *     - If QUOTE === USD -> entryPrice
 *     - Cross pair       -> provided `baseToUsd` (e.g. AUDUSD or EURUSD),
 *                           or exact algebraic identity `entryPrice * quoteToUsd` if baseToUsd not supplied.
 */
export function buildFxConversionMeta(args: {
  symbol: string;
  entryPrice: number;
  quoteToUsd?: number | null;
  baseToUsd?: number | null;
  quoteRatePair?: string | null;
  quoteRateRaw?: number | null;
  baseRatePair?: string | null;
  baseRateRaw?: number | null;
  stale?: boolean;
  reason?: string | null;
}): FxConversionMeta {
  const pair = parseFxPairShared(args.symbol);
  const entry = Number.isFinite(args.entryPrice) && args.entryPrice > 0 ? args.entryPrice : 0;

  if (!pair) {
    const qRate =
      args.quoteToUsd != null && Number.isFinite(args.quoteToUsd) && args.quoteToUsd > 0
        ? args.quoteToUsd
        : 1;
    const isUsd = Math.abs(qRate - 1) < 1e-9;
    return {
      isFx: false,
      base: null,
      quote: "USD",
      quoteToUsd: qRate,
      baseToUsd: entry * qRate,
      quoteRateLabel: isUsd ? "USD (1:1)" : `FX→USD @ ${formatFxRateNumber(qRate)}`,
      baseRateLabel: isUsd ? "USD" : `FX→USD @ ${formatFxRateNumber(qRate)}`,
      conversionRateLabel: isUsd ? "USD (1:1)" : `FX→USD @ ${formatFxRateNumber(qRate)}`,
      exact: qRate > 0 && !args.stale,
      stale: Boolean(args.stale),
      reason: args.reason ?? null,
    };
  }

  // Case 1: XXX/USD (e.g., EURUSD, AUDUSD, GBPUSD)
  if (pair.quote === "USD") {
    const baseRate = entry > 0 ? entry : args.baseToUsd && args.baseToUsd > 0 ? args.baseToUsd : 0;
    const baseLabel =
      baseRate > 0 ? formatCurrencyToUsdLabel(pair.base, baseRate, { pairSymbol: `${pair.base}USD=X`, rawPrice: baseRate }) : `${pair.base}→USD unavailable`;
    return {
      isFx: true,
      base: pair.base,
      quote: "USD",
      quoteToUsd: 1,
      baseToUsd: baseRate,
      quoteRateLabel: "USD (1:1)",
      baseRateLabel: baseLabel,
      conversionRateLabel: baseRate > 0 ? `Quote USD · ${baseLabel}` : "Quote USD (1:1)",
      quoteRatePair: null,
      quoteRateRaw: 1,
      baseRatePair: `${pair.base}USD=X`,
      baseRateRaw: baseRate > 0 ? baseRate : null,
      exact: baseRate > 0,
      stale: false,
      reason: baseRate > 0 ? null : `Positive entry price required for ${pair.base}/USD`,
    };
  }

  // Case 2: USD/XXX (e.g., USDJPY, USDCHF, USDCAD)
  if (pair.base === "USD") {
    const qRate =
      entry > 0
        ? 1 / entry
        : args.quoteToUsd != null && Number.isFinite(args.quoteToUsd) && args.quoteToUsd > 0
          ? args.quoteToUsd
          : 0;
    const rawUsdQuote = entry > 0 ? entry : qRate > 0 ? 1 / qRate : null;
    const qLabel =
      qRate > 0
        ? formatCurrencyToUsdLabel(pair.quote, qRate, {
            pairSymbol: `USD${pair.quote}=X`,
            rawPrice: rawUsdQuote,
          })
        : `${pair.quote}→USD unavailable`;
    return {
      isFx: true,
      base: "USD",
      quote: pair.quote,
      quoteToUsd: qRate,
      baseToUsd: 1,
      quoteRateLabel: qLabel,
      baseRateLabel: "USD (1:1)",
      conversionRateLabel: qLabel,
      quoteRatePair: `USD${pair.quote}=X`,
      quoteRateRaw: rawUsdQuote,
      baseRatePair: null,
      baseRateRaw: 1,
      exact: qRate > 0,
      stale: false,
      reason: qRate > 0 ? null : `Positive entry price required for USD/${pair.quote}`,
    };
  }

  // Case 3: Cross pair BASE/QUOTE where neither is USD (e.g., AUDJPY, EURJPY, EURAUD, GBPCHF)
  const hasQuoteRate =
    args.quoteToUsd != null && Number.isFinite(args.quoteToUsd) && args.quoteToUsd > 0;
  const hasBaseRate =
    args.baseToUsd != null && Number.isFinite(args.baseToUsd) && args.baseToUsd > 0;

  let quoteToUsd = hasQuoteRate ? (args.quoteToUsd as number) : 0;
  let baseToUsd = hasBaseRate ? (args.baseToUsd as number) : 0;

  // Algebraic cross-rate derivation if one leg is provided and entry price is known:
  // entryPrice = BASE / QUOTE => baseToUsd = entryPrice * quoteToUsd, quoteToUsd = baseToUsd / entryPrice.
  if (quoteToUsd > 0 && !(baseToUsd > 0) && entry > 0) {
    baseToUsd = entry * quoteToUsd;
  } else if (baseToUsd > 0 && !(quoteToUsd > 0) && entry > 0) {
    quoteToUsd = baseToUsd / entry;
  }

  const exact = quoteToUsd > 0 && baseToUsd > 0 && !args.stale;
  const quoteLabel =
    quoteToUsd > 0
      ? formatCurrencyToUsdLabel(pair.quote, quoteToUsd, {
          pairSymbol: args.quoteRatePair,
          rawPrice: args.quoteRateRaw,
        })
      : `${pair.quote}→USD unavailable`;
  const baseLabel =
    baseToUsd > 0
      ? formatCurrencyToUsdLabel(pair.base, baseToUsd, {
          pairSymbol: args.baseRatePair,
          rawPrice: args.baseRateRaw,
        })
      : `${pair.base}→USD unavailable`;

  return {
    isFx: true,
    base: pair.base,
    quote: pair.quote,
    quoteToUsd,
    baseToUsd,
    quoteRateLabel: quoteLabel,
    baseRateLabel: baseLabel,
    conversionRateLabel: exact
      ? `${quoteLabel} · ${baseLabel}`
      : `${pair.quote}/USD rate unavailable`,
    quoteRatePair: args.quoteRatePair ?? null,
    quoteRateRaw: args.quoteRateRaw ?? null,
    baseRatePair: args.baseRatePair ?? null,
    baseRateRaw: args.baseRateRaw ?? null,
    exact,
    stale: Boolean(args.stale),
    reason: exact
      ? null
      : args.reason ?? `Live ${pair.quote}/USD conversion rate required for ${pair.base}/${pair.quote}.`,
  };
}

/**
 * Single shared order metrics calculation used across Auto-Size, Paper Ticket,
 * Confirmation Modal, Pending Orders, and Risk checks.
 */
export function computeOrderMetricsShared(input: OrderMetricsInput): OrderMetricsOutput {
  const qty = Number.isFinite(input.qty) && input.qty > 0 ? input.qty : 0;
  const entry = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : 0;
  const pair = parseFxPairShared(input.symbol);
  const isFx = Boolean(pair);

  const fxIn = input.fxConversion;
  const conversion = buildFxConversionMeta({
    symbol: input.symbol,
    entryPrice: entry,
    quoteToUsd: fxIn?.quoteToUsd ?? null,
    baseToUsd: fxIn?.baseToUsd ?? null,
    quoteRatePair: fxIn?.quoteRatePair ?? null,
    quoteRateRaw: fxIn?.quoteRateRaw ?? null,
    baseRatePair: fxIn?.baseRatePair ?? null,
    baseRateRaw: fxIn?.baseRateRaw ?? null,
    stale: fxIn?.stale ?? false,
    reason: fxIn?.reason ?? null,
  });

  // Notional in USD:
  // - FX: units × value of 1 BASE unit in USD (baseToUsd)
  // - Non-FX: qty × entryPrice × quoteToUsd
  const notionalUsd =
    qty > 0 && conversion.exact
      ? isFx
        ? qty * conversion.baseToUsd
        : qty * entry * conversion.quoteToUsd
      : 0;

  const spreadBps = Math.max(0, Number(input.spreadBps ?? (isFx ? 1.0 : 2.0)) || 0);
  const feeBps = Math.max(0, Number(input.feeBps ?? 0) || 0);
  const commPerLot = Math.max(0, Number(input.commissionPerLotPerSideUsd ?? 0) || 0);

  // Entry half-spread in USD (consistent with bid/ask half-spread execution)
  const spreadCostUsd = notionalUsd * (spreadBps / 20_000);
  const estFeeUsd =
    isFx && commPerLot > 0
      ? (qty / 100_000) * commPerLot
      : (notionalUsd * feeBps) / 10_000;

  const slValid =
    input.stopLoss != null && Number.isFinite(input.stopLoss) && input.stopLoss > 0 && entry > 0;
  const tpValid =
    input.takeProfit != null &&
    Number.isFinite(input.takeProfit) &&
    input.takeProfit > 0 &&
    entry > 0;

  const slDistance = slValid ? Math.abs(entry - (input.stopLoss as number)) : null;
  const tpDistance = tpValid ? Math.abs((input.takeProfit as number) - entry) : null;

  const priceRiskUsd =
    slDistance != null && qty > 0 && conversion.exact
      ? qty * slDistance * conversion.quoteToUsd
      : null;

  const estRiskUsd =
    priceRiskUsd != null ? priceRiskUsd + spreadCostUsd + estFeeUsd : null;

  const estRewardUsd =
    tpDistance != null && qty > 0 && conversion.exact
      ? Math.max(0, qty * tpDistance * conversion.quoteToUsd - spreadCostUsd - estFeeUsd)
      : null;

  const rrRatio =
    slDistance != null && slDistance > 0 && tpDistance != null && tpDistance > 0
      ? tpDistance / slDistance
      : null;

  const equity = input.equity != null && Number.isFinite(input.equity) && input.equity > 0 ? input.equity : null;
  const riskPctOfEquity =
    estRiskUsd != null && equity != null ? (estRiskUsd / equity) * 100 : null;
  const priceRiskPctOfEquity =
    priceRiskUsd != null && equity != null ? (priceRiskUsd / equity) * 100 : null;

  const leverage = Number.isFinite(input.leverage) && input.leverage > 0 ? input.leverage : 1;
  const marginUsd = notionalUsd > 0 ? notionalUsd / leverage : 0;
  const leverageSourceLabel =
    input.leverageSourceLabel || (leverage > 1 ? `1:${Math.round(leverage)}` : "1:1");

  return {
    isFx,
    conversion,
    notionalUsd,
    priceRiskUsd,
    spreadCostUsd,
    estFeeUsd,
    estRiskUsd,
    estRewardUsd,
    riskPctOfEquity,
    priceRiskPctOfEquity,
    marginUsd,
    leverage,
    leverageSourceLabel,
    slDistance,
    rrRatio,
  };
}

/**
 * Shared floating/realized P&L calculation in USD.
 * For FX: signedQty × (exitOrMark - entry) × quoteToUsd.
 */
export function computePnlUsdShared(args: {
  signedQty: number;
  entryPrice: number;
  exitOrMarkPrice: number;
  quoteToUsd: number;
}): number {
  const { signedQty, entryPrice, exitOrMarkPrice, quoteToUsd } = args;
  if (
    !Number.isFinite(signedQty) ||
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(exitOrMarkPrice) ||
    !Number.isFinite(quoteToUsd) ||
    !(quoteToUsd > 0)
  ) {
    return 0;
  }
  return signedQty * (exitOrMarkPrice - entryPrice) * quoteToUsd;
}
