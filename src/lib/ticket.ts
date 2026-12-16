import { isFxSymbol } from './api';
import type { FxConversionMeta, PaperBrokerProfile, ProtectiveOrder, QuoteData } from './types';
import { computeOrderMetricsShared } from '../../shared/fx-math';

export interface ChartLevelTranche {
  kind: 'sl' | 'tp' | 'trailing_stop' | 'breakeven';
  label: string;
  price: number;
}

export interface PositionChartLevels {
  entry?: number;
  stopLoss?: number;
  takeProfit?: number;
  tranches: ChartLevelTranche[];
}

/**
 * Builds chart overlay levels for an open position including Entry and ALL active
 * protective orders (including split SL/TP tranches). Shared across Home & Positions.
 */
export function buildPositionChartLevels(args: {
  symbol: string;
  entryPrice?: number | null;
  protectiveOrders?: ProtectiveOrder[] | null;
}): PositionChartLevels {
  const upper = String(args.symbol || '').trim().toUpperCase();
  const active = (args.protectiveOrders ?? []).filter(
    (po) =>
      po.status === 'active' &&
      po.symbol.toUpperCase() === upper &&
      Number.isFinite(po.triggerPrice) &&
      po.triggerPrice > 0,
  );
  const slOrders = active.filter(
    (po) => po.kind === 'sl' || po.kind === 'trailing_stop' || po.kind === 'breakeven',
  );
  const tpOrders = active.filter((po) => po.kind === 'tp');

  const tranches: ChartLevelTranche[] = [];
  slOrders.forEach((po, idx) => {
    const kind: ChartLevelTranche['kind'] =
      po.kind === 'trailing_stop'
        ? 'trailing_stop'
        : po.kind === 'breakeven'
          ? 'breakeven'
          : 'sl';
    const base =
      kind === 'trailing_stop' ? 'TRAIL' : kind === 'breakeven' ? 'BE' : 'SL';
    tranches.push({
      kind,
      label: slOrders.length > 1 ? `${base} ${idx + 1}` : base,
      price: po.triggerPrice,
    });
  });
  tpOrders.forEach((po, idx) => {
    tranches.push({
      kind: 'tp',
      label: tpOrders.length > 1 ? `TP ${idx + 1}` : 'TP',
      price: po.triggerPrice,
    });
  });

  const entry =
    args.entryPrice != null && Number.isFinite(args.entryPrice) && args.entryPrice > 0
      ? args.entryPrice
      : undefined;
  return {
    entry,
    stopLoss: slOrders[0]?.triggerPrice,
    takeProfit: tpOrders[0]?.triggerPrice,
    tranches,
  };
}

export interface TicketPersistedState {
  symbol: string;
  timeframe: string;
  orderSide?: 'buy' | 'sell';
  orderType: 'market' | 'limit' | 'stop_market' | 'stop_limit';
  lots: string;
  unitsQty: string;
  unitsQtyManual?: boolean;
  riskPctInput: string;
  stopLoss: string;
  takeProfit: string;
  limitPrice: string;
  stopPrice: string;
  trailingStopPct: string;
  savedAt?: number;
  sessionId?: string;
}

export const DRAFT_TTL_MS = 30 * 60_000;

export function formatDisplaySymbol(rawSymbol: string | null | undefined): string {
  const s = String(rawSymbol ?? '').trim();
  if (!s) return '';
  const upper = s.toUpperCase();
  if (upper === 'GC=F') return 'GOLD';
  if (upper === 'SI=F') return 'SILVER';
  if (upper === 'CL=F') return 'WTI OIL';
  if (upper.endsWith('=X')) return upper.slice(0, -2);
  return upper;
}

export function pricePrecision(symbol: string, referencePrice?: number | null): number {
  const upper = symbol.trim().toUpperCase();
  if (isFxSymbol(upper)) {
    if (/JPY/i.test(upper)) return 3;
    if (/XAU|XAG/i.test(upper)) return 2;
    return 5;
  }
  const abs = Math.abs(referencePrice ?? 0);
  if (abs >= 1000) return 2;
  if (abs >= 1) return 4;
  if (abs > 0) return 6;
  return 2;
}

export function qtyPrecision(symbol: string, qty?: number | null): number {
  if (isFxSymbol(symbol)) return 2;
  const abs = Math.abs(qty ?? 0);
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  return 6;
}

export function roundToPrecision(val: number, decimals: number): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** Math.max(0, Math.min(8, decimals));
  return Math.round((val + Number.EPSILON) * factor) / factor;
}

export function fmtInputPrice(val: number | null | undefined, symbol = ''): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return '';
  const prec = pricePrecision(symbol, val);
  return roundToPrecision(val, prec).toFixed(prec);
}

export function fmtInputQty(val: number | null | undefined, symbol = ''): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return '';
  const prec = qtyPrecision(symbol, val);
  const rounded = roundToPrecision(val, prec);
  if (isFxSymbol(symbol)) return rounded.toFixed(2);
  return String(rounded);
}

export function validateRiskPct(raw: string): {
  valid: boolean;
  value: number | null;
  error: string | null;
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { valid: false, value: null, error: 'Enter a risk % between 0.1 and 10.' };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { valid: false, value: null, error: 'Risk % must be a valid number (0.1–10).' };
  }
  if (num < 0.1 || num > 10) {
    return { valid: false, value: null, error: 'Risk % must be between 0.1% and 10%.' };
  }
  return { valid: true, value: roundToPrecision(num, 2), error: null };
}

export function computeDefaultOrderSize(args: {
  symbol: string;
  price: number;
  equity: number;
  riskPct?: number;
  maxSymbolExposurePct?: number;
  defaultStopPct?: number;
}): { lots: string; unitsQty: string; qty: number } {
  const { symbol, price, equity } = args;
  const riskPct = Math.max(0.1, Math.min(10, args.riskPct ?? 1.0));
  const maxExposurePct = Math.max(1, Math.min(100, args.maxSymbolExposurePct ?? 25));
  const defaultStopPct = Math.max(0.25, Math.min(10, args.defaultStopPct ?? 2.0));
  const safeEquity = Number.isFinite(equity) && equity > 0 ? equity : 10_000;

  if (isFxSymbol(symbol)) {
    const riskUsd = safeEquity * (riskPct / 100);
    const rawLots = Math.min(riskUsd / 300, (safeEquity * (maxExposurePct / 100)) / 100_000);
    const lotsNum = Math.max(0.01, roundToPrecision(Math.min(rawLots, 1.0), 2));
    return {
      lots: lotsNum.toFixed(2),
      unitsQty: String(Math.round(lotsNum * 100_000)),
      qty: Math.round(lotsNum * 100_000),
    };
  }

  if (!(Number.isFinite(price) && price > 0)) {
    return { lots: '0.10', unitsQty: '0.01', qty: 0.01 };
  }

  const riskUsd = safeEquity * (riskPct / 100);
  const stopDist = price * (defaultStopPct / 100);
  const riskBasedQty = stopDist > 0 ? riskUsd / stopDist : 0;
  const maxNotionalUsd = safeEquity * (maxExposurePct / 100);
  const exposureCappedQty = maxNotionalUsd / price;
  const rawQty = Math.min(riskBasedQty, exposureCappedQty);

  const decimals = price >= 1000 ? 4 : price >= 100 ? 3 : price >= 1 ? 2 : 0;
  const factor = 10 ** decimals;
  let qty = Math.floor((rawQty + 1e-12) * factor) / factor;
  if (qty <= 0) {
    const fineDecimals = Math.min(6, decimals + 2);
    const fineFactor = 10 ** fineDecimals;
    qty = Math.floor((Math.min(exposureCappedQty, 1 / fineFactor) + 1e-12) * fineFactor) / fineFactor;
  }
  const formatted = qty > 0 ? String(qty) : '0.001';
  return { lots: '0.10', unitsQty: formatted, qty: Number(formatted) };
}

export interface OrderCostBreakdown {
  entryPrice: number;
  notionalUsd: number;
  notionalPctOfEquity: number | null;
  priceRiskUsd: number | null;
  riskUsd: number | null;
  riskPctOfEquity: number | null;
  estFeeUsd: number;
  spreadCostUsd: number;
  marginUsd: number;
  leverage: number;
  leverageSourceLabel: string;
  totalEstCostUsd: number;
  conversionRateLabel: string;
  conversionExact: boolean;
  conversionReason: string | null;
  quoteToUsd: number;
  baseToUsd: number;
}

export function computeOrderCostBreakdown(args: {
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit?: number | null;
  equity: number;
  broker: PaperBrokerProfile | null;
  market?: string;
  fxConversion?: Partial<FxConversionMeta> | null;
}): OrderCostBreakdown {
  const { symbol, side, qty, entryPrice, stopLoss, takeProfit, equity, broker, market, fxConversion } =
    args;
  const fx = isFxSymbol(symbol);
  const upper = symbol.toUpperCase();
  const isMetal =
    upper.startsWith('XAU') || upper.startsWith('XAG') || upper === 'GOLD' || upper === 'SILVER';
  const marketKey = (market || (fx ? 'forex' : 'us')) as keyof PaperBrokerProfile['spreadBps'];
  const spreadBps = broker
    ? isMetal
      ? broker.spreadBps.metals
      : (broker.spreadBps[marketKey] ?? broker.spreadBps.global)
    : fx
      ? 1.0
      : 2.0;

  const leverage = broker
    ? fx
      ? broker.fxLeverage > 0
        ? broker.fxLeverage
        : 500
      : broker.cfdLeverage > 1
        ? broker.cfdLeverage
        : 1
    : fx
      ? 500
      : 1;
  const leverageSourceLabel = broker
    ? `1:${Math.round(leverage)} · ${broker.name}`
    : `1:${Math.round(leverage)}`;

  const metrics = computeOrderMetricsShared({
    symbol,
    side,
    qty,
    entryPrice,
    stopLoss,
    takeProfit: takeProfit ?? null,
    equity,
    spreadBps,
    feeBps: broker ? broker.feeBps : fx ? 0 : 5,
    commissionPerLotPerSideUsd: broker ? broker.commissionPerLotPerSideUsd : 0,
    leverage,
    leverageSourceLabel,
    fxConversion,
  });

  const safeEquity = Number.isFinite(equity) && equity > 0 ? equity : 0;
  const notionalPctOfEquity = safeEquity > 0 ? (metrics.notionalUsd / safeEquity) * 100 : null;

  return {
    entryPrice,
    notionalUsd: roundToPrecision(metrics.notionalUsd, 2),
    notionalPctOfEquity:
      notionalPctOfEquity != null ? roundToPrecision(notionalPctOfEquity, 2) : null,
    priceRiskUsd: metrics.priceRiskUsd != null ? roundToPrecision(metrics.priceRiskUsd, 2) : null,
    riskUsd: metrics.estRiskUsd != null ? roundToPrecision(metrics.estRiskUsd, 2) : null,
    riskPctOfEquity:
      metrics.riskPctOfEquity != null ? roundToPrecision(metrics.riskPctOfEquity, 2) : null,
    estFeeUsd: roundToPrecision(metrics.estFeeUsd, 2),
    spreadCostUsd: roundToPrecision(metrics.spreadCostUsd, 2),
    marginUsd: roundToPrecision(metrics.marginUsd, 2),
    leverage: metrics.leverage,
    leverageSourceLabel: metrics.leverageSourceLabel,
    totalEstCostUsd: roundToPrecision(metrics.estFeeUsd + metrics.spreadCostUsd, 2),
    conversionRateLabel: metrics.conversion.conversionRateLabel,
    conversionExact: metrics.conversion.exact,
    conversionReason: metrics.conversion.reason ?? null,
    quoteToUsd: metrics.conversion.quoteToUsd,
    baseToUsd: metrics.conversion.baseToUsd,
  };
}

export interface TicketFieldValidation {
  effectiveEntry: number | null;
  qtyError: string | null;
  limitPriceError: string | null;
  stopPriceError: string | null;
  stopLossError: string | null;
  takeProfitError: string | null;
  trailingStopError: string | null;
  riskPctError: string | null;
  buyReady: boolean;
  sellReady: boolean;
  buyReason: string | null;
  sellReason: string | null;
  ready: boolean;
  reason: string | null;
}

export function validateTicketFields(args: {
  accountsLoaded: boolean;
  hasAccount: boolean;
  symbol: string;
  quote: QuoteData | null;
  barsLoading: boolean;
  orderSide?: 'buy' | 'sell' | null;
  orderType: 'market' | 'limit' | 'stop_market' | 'stop_limit';
  qty: number;
  limitPrice: string;
  stopPrice: string;
  stopLoss: string;
  takeProfit: string;
  trailingStopPct: string;
  riskPctInput: string;
  riskMode: 'mt5_free' | 'strict';
  unprotectedConfirmed: boolean;
  submitting: boolean;
  requireProtection?: boolean;
}): TicketFieldValidation {
  let qtyError: string | null = null;
  let limitPriceError: string | null = null;
  let stopPriceError: string | null = null;
  let stopLossError: string | null = null;
  let takeProfitError: string | null = null;
  let trailingStopError: string | null = null;
  let riskPctError: string | null = null;

  const limitNum = args.limitPrice.trim() ? Number(args.limitPrice) : null;
  const stopNum = args.stopPrice.trim() ? Number(args.stopPrice) : null;
  const slNum = args.stopLoss.trim() ? Number(args.stopLoss) : null;
  const tpNum = args.takeProfit.trim() ? Number(args.takeProfit) : null;
  const trNum = args.trailingStopPct.trim() ? Number(args.trailingStopPct) : null;

  const effectiveEntry =
    args.orderType === 'limit' || args.orderType === 'stop_limit'
      ? limitNum != null && Number.isFinite(limitNum) && limitNum > 0
        ? limitNum
        : args.quote?.price ?? null
      : args.orderType === 'stop_market'
        ? stopNum != null && Number.isFinite(stopNum) && stopNum > 0
          ? stopNum
          : args.quote?.price ?? null
        : args.quote?.price ?? null;

  if (!(Number.isFinite(args.qty) && args.qty > 0)) {
    qtyError = 'Size must be greater than 0.';
  }

  const riskCheck = validateRiskPct(args.riskPctInput);
  if (!riskCheck.valid) {
    riskPctError = riskCheck.error;
  }

  if (args.orderType === 'limit' || args.orderType === 'stop_limit') {
    if (!(limitNum != null && Number.isFinite(limitNum) && limitNum > 0)) {
      limitPriceError = 'Enter a valid positive Limit price.';
    }
  }
  if (args.orderType === 'stop_market' || args.orderType === 'stop_limit') {
    if (!(stopNum != null && Number.isFinite(stopNum) && stopNum > 0)) {
      stopPriceError = 'Enter a valid positive Stop trigger price.';
    }
  }

  const requireProtection =
    args.requireProtection !== undefined
      ? args.requireProtection && !args.unprotectedConfirmed
      : !args.unprotectedConfirmed;

  if (args.trailingStopPct.trim()) {
    if (!(trNum != null && Number.isFinite(trNum) && trNum > 0 && trNum <= 50)) {
      trailingStopError = 'Trailing Stop % must be between 0 and 50.';
    }
  }

  const hasTrailing = trNum != null && Number.isFinite(trNum) && trNum > 0 && trNum <= 50;

  if (!args.stopLoss.trim()) {
    if (requireProtection && !hasTrailing) {
      stopLossError = 'Enter a Stop Loss price (or enable unprotected override).';
    }
  } else if (!(slNum != null && Number.isFinite(slNum) && slNum > 0)) {
    stopLossError = 'Stop Loss must be a positive price.';
  }

  if (!args.takeProfit.trim()) {
    if (requireProtection) {
      takeProfitError = 'Enter a Take Profit price (or enable unprotected override).';
    }
  } else if (!(tpNum != null && Number.isFinite(tpNum) && tpNum > 0)) {
    takeProfitError = 'Take Profit must be a positive price.';
  }

  const eps = effectiveEntry != null ? Math.max(1e-8, Math.abs(effectiveEntry) * 1e-7) : 1e-8;
  const slValidNum = slNum != null && Number.isFinite(slNum) && slNum > 0 ? slNum : null;
  const tpValidNum = tpNum != null && Number.isFinite(tpNum) && tpNum > 0 ? tpNum : null;

  if (effectiveEntry != null && effectiveEntry > 0) {
    if (slValidNum != null && Math.abs(slValidNum - effectiveEntry) <= eps) {
      stopLossError = 'Stop Loss cannot equal entry price.';
    }
    if (tpValidNum != null && Math.abs(tpValidNum - effectiveEntry) <= eps) {
      takeProfitError = 'Take Profit cannot equal entry price.';
    }
  }

  // Side-specific geometry validation
  let buySideError: string | null = null;
  let sellSideError: string | null = null;

  if (effectiveEntry != null && effectiveEntry > 0) {
    if (slValidNum != null) {
      if (slValidNum >= effectiveEntry - eps) {
        buySideError = 'For Buy, Stop Loss must be below entry price.';
      }
      if (slValidNum <= effectiveEntry + eps) {
        sellSideError = 'For Sell, Stop Loss must be above entry price.';
      }
    }
    if (tpValidNum != null) {
      if (tpValidNum <= effectiveEntry + eps) {
        buySideError = buySideError ?? 'For Buy, Take Profit must be above entry price.';
      }
      if (tpValidNum >= effectiveEntry - eps) {
        sellSideError = sellSideError ?? 'For Sell, Take Profit must be below entry price.';
      }
    }
  }

  // Surface inline side-mismatch warnings directly next to the offending field
  if (effectiveEntry != null && effectiveEntry > 0) {
    const chosenSide = args.orderSide ?? null;
    if (chosenSide === 'buy') {
      if (!stopLossError && slValidNum != null && slValidNum >= effectiveEntry - eps) {
        stopLossError = 'Wrong side for Buy: Stop Loss must be below entry.';
      }
      if (!takeProfitError && tpValidNum != null && tpValidNum <= effectiveEntry + eps) {
        takeProfitError = 'Wrong side for Buy: Take Profit must be above entry.';
      }
    } else if (chosenSide === 'sell') {
      if (!stopLossError && slValidNum != null && slValidNum <= effectiveEntry + eps) {
        stopLossError = 'Wrong side for Sell: Stop Loss must be above entry.';
      }
      if (!takeProfitError && tpValidNum != null && tpValidNum >= effectiveEntry - eps) {
        takeProfitError = 'Wrong side for Sell: Take Profit must be below entry.';
      }
    } else if (buySideError && sellSideError) {
      // Both Buy and Sell are geometrically impossible (e.g. SL and TP on same side of entry)
      if (!stopLossError && slValidNum != null && tpValidNum != null) {
        stopLossError = 'SL and TP are on the same side of entry — fix one before trading.';
      }
    }
  }

  // Global environment gates
  let baseBlock: string | null = null;
  if (args.submitting) baseBlock = 'Submitting order...';
  else if (!args.accountsLoaded || !args.hasAccount) baseBlock = 'Loading paper account...';
  else if (!args.symbol.trim()) baseBlock = 'Select a symbol first.';
  else if (args.barsLoading || !args.quote || !(args.quote.price > 0)) {
    baseBlock = 'Waiting for live quote...';
  } else if (args.quote.stale) {
    baseBlock = `Quote is stale (${args.quote.staleReason || 'fallback data'}) — trading disabled.`;
  } else if (args.orderType === 'market' && args.quote.marketOpen === false) {
    baseBlock = 'Market is closed — use a Limit or Stop order, or wait for session open.';
  }

  const fieldBlock =
    qtyError ??
    riskPctError ??
    limitPriceError ??
    stopPriceError ??
    stopLossError ??
    takeProfitError ??
    trailingStopError;

  const commonBlock = baseBlock ?? fieldBlock;

  const buyReason = commonBlock ?? buySideError;
  const sellReason = commonBlock ?? sellSideError;
  const buyReady = buyReason === null;
  const sellReady = sellReason === null;

  const activeReason =
    args.orderSide === 'buy'
      ? buyReason
      : args.orderSide === 'sell'
        ? sellReason
        : commonBlock ?? (buyReady || sellReady ? null : buySideError ?? sellSideError);

  return {
    effectiveEntry,
    qtyError,
    limitPriceError,
    stopPriceError,
    stopLossError,
    takeProfitError,
    trailingStopError,
    riskPctError,
    buyReady,
    sellReady,
    buyReason,
    sellReason,
    ready: activeReason === null,
    reason: activeReason,
  };
}

export function evaluateOrderReadiness(args: {
  accountsLoaded: boolean;
  hasAccount: boolean;
  symbol: string;
  quote: QuoteData | null;
  barsLoading: boolean;
  orderSide?: 'buy' | 'sell' | null;
  orderType: 'market' | 'limit' | 'stop_market' | 'stop_limit';
  qty: number;
  limitPrice: string;
  stopPrice: string;
  stopLoss: string;
  takeProfit: string;
  trailingStopPct: string;
  riskPctInput: string;
  riskMode: 'mt5_free' | 'strict';
  unprotectedConfirmed: boolean;
  submitting: boolean;
  requireProtection?: boolean;
}): { ready: boolean; reason: string | null } {
  const v = validateTicketFields({
    ...args,
    requireProtection:
      args.requireProtection !== undefined ? args.requireProtection : args.riskMode === 'strict',
  });
  return { ready: v.ready, reason: v.reason };
}

const TICKET_KEY_PREFIX = 'vibe_ticket_state:';
const TAB_SESSION_KEY = 'vibe_tab_session_id';

export function getTicketSessionId(): string {
  try {
    let id = window.sessionStorage.getItem(TAB_SESSION_KEY);
    if (!id) {
      id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      window.sessionStorage.setItem(TAB_SESSION_KEY, id);
    }
    return id;
  } catch {
    return 'default_session';
  }
}

export function hasOrderDraftFields(state: Partial<TicketPersistedState> | null | undefined): boolean {
  if (!state) return false;
  return Boolean(
    (state.orderType && state.orderType !== 'market') ||
      (state.stopLoss && state.stopLoss.trim()) ||
      (state.takeProfit && state.takeProfit.trim()) ||
      (state.limitPrice && state.limitPrice.trim()) ||
      (state.stopPrice && state.stopPrice.trim()) ||
      (state.trailingStopPct && state.trailingStopPct.trim()),
  );
}

export interface LoadedTicketResult {
  state: Partial<TicketPersistedState>;
  restoredDraftAt: number | null;
  draftExpired: boolean;
}

export function parsePersistedTicketState(
  parsed: Partial<TicketPersistedState> | null,
  options?: { nowMs?: number; currentSessionId?: string; ttlMs?: number },
): LoadedTicketResult | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DRAFT_TTL_MS;
  const currentSessionId = options?.currentSessionId;
  const hasDraft = hasOrderDraftFields(parsed);

  if (!hasDraft) {
    return { state: parsed, restoredDraftAt: null, draftExpired: false };
  }

  const savedAt = typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : null;
  const tooOld = savedAt == null || nowMs - savedAt > ttlMs;
  const differentSession =
    Boolean(currentSessionId) &&
    Boolean(parsed.sessionId) &&
    parsed.sessionId !== currentSessionId;

  if (tooOld || differentSession) {
    // Expire stale order draft while retaining safe symbol/timeframe/risk preferences
    return {
      state: {
        symbol: parsed.symbol,
        timeframe: parsed.timeframe,
        riskPctInput: parsed.riskPctInput,
        orderType: 'market',
        orderSide: 'buy',
        stopLoss: '',
        takeProfit: '',
        limitPrice: '',
        stopPrice: '',
        trailingStopPct: '',
        unitsQtyManual: false,
      },
      restoredDraftAt: null,
      draftExpired: true,
    };
  }

  return {
    state: parsed,
    restoredDraftAt: savedAt,
    draftExpired: false,
  };
}

export function loadPersistedTicketState(accountId?: string | null): Partial<TicketPersistedState> | null {
  return loadPersistedTicketWithMeta(accountId)?.state ?? null;
}

export function loadPersistedTicketWithMeta(accountId?: string | null): LoadedTicketResult | null {
  try {
    const key = accountId ? `${TICKET_KEY_PREFIX}${accountId}` : `${TICKET_KEY_PREFIX}last`;
    const raw =
      window.localStorage.getItem(key) ??
      (accountId ? window.localStorage.getItem(`${TICKET_KEY_PREFIX}last`) : null);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TicketPersistedState>;
    const result = parsePersistedTicketState(parsed, {
      nowMs: Date.now(),
      currentSessionId: getTicketSessionId(),
    });
    if (result?.draftExpired) {
      // Rewrite storage without the expired draft so it cannot come back
      savePersistedTicketState(accountId, {
        symbol: result.state.symbol ?? 'EURUSD=X',
        timeframe: result.state.timeframe ?? '1h',
        orderSide: 'buy',
        orderType: 'market',
        lots: '',
        unitsQty: '',
        unitsQtyManual: false,
        riskPctInput: result.state.riskPctInput ?? '1.0',
        stopLoss: '',
        takeProfit: '',
        limitPrice: '',
        stopPrice: '',
        trailingStopPct: '',
      });
    }
    return result;
  } catch {
    return null;
  }
}

export function savePersistedTicketState(
  accountId: string | null | undefined,
  state: TicketPersistedState,
): void {
  try {
    const withMeta: TicketPersistedState = {
      ...state,
      savedAt: state.savedAt ?? Date.now(),
      sessionId: state.sessionId ?? getTicketSessionId(),
    };
    const payload = JSON.stringify(withMeta);
    window.localStorage.setItem(`${TICKET_KEY_PREFIX}last`, payload);
    if (accountId) {
      window.localStorage.setItem(`${TICKET_KEY_PREFIX}${accountId}`, payload);
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function clearPersistedTicketDraft(
  accountId: string | null | undefined,
  keep: { symbol: string; timeframe: string; riskPctInput: string },
): void {
  savePersistedTicketState(accountId, {
    symbol: keep.symbol,
    timeframe: keep.timeframe,
    orderSide: 'buy',
    orderType: 'market',
    lots: '',
    unitsQty: '',
    unitsQtyManual: false,
    riskPctInput: keep.riskPctInput,
    stopLoss: '',
    takeProfit: '',
    limitPrice: '',
    stopPrice: '',
    trailingStopPct: '',
  });
}
