import { isFxSymbol } from './api';
import type { PaperBrokerProfile, QuoteData } from './types';

export interface TicketPersistedState {
  symbol: string;
  timeframe: string;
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
    // Default FX lot size sized conservatively to risk % and exposure cap
    const riskUsd = safeEquity * (riskPct / 100);
    // Assume ~30 pips default stop (~$300/lot on USD-quoted pairs)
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

  // Never default high-priced instruments (like BTC-USD) to 1 whole unit if that exceeds exposure cap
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
  riskUsd: number | null;
  riskPctOfEquity: number | null;
  estFeeUsd: number;
  spreadCostUsd: number;
  marginUsd: number;
  leverage: number;
  totalEstCostUsd: number;
}

export function computeOrderCostBreakdown(args: {
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  entryPrice: number;
  stopLoss: number | null;
  equity: number;
  broker: PaperBrokerProfile | null;
  market?: string;
}): OrderCostBreakdown {
  const { symbol, qty, entryPrice, stopLoss, equity, broker, market } = args;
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
      ? 1.2
      : 2.0;

  // Approximate USD conversion for FX quote currencies when quote is not USD
  const isUsdBaseFx = fx && upper.startsWith('USD') && !upper.startsWith('USDUSD');
  const convToUsd = isUsdBaseFx && entryPrice > 0 ? 1 / entryPrice : 1;
  const notionalUsd = Math.max(0, qty * entryPrice * convToUsd);

  const spreadCostUsd = notionalUsd * (spreadBps / 20_000);
  const estFeeUsd = broker
    ? fx
      ? broker.commissionPerLotPerSideUsd > 0
        ? (qty / 100_000) * broker.commissionPerLotPerSideUsd
        : (notionalUsd * broker.feeBps) / 10_000
      : (notionalUsd * broker.feeBps) / 10_000
    : (notionalUsd * 2) / 10_000;

  const leverage = broker
    ? fx
      ? broker.fxLeverage
      : broker.cfdLeverage > 1
        ? broker.cfdLeverage
        : 1
    : fx
      ? 50
      : 1;
  const marginUsd = leverage > 0 ? notionalUsd / leverage : notionalUsd;

  const riskUsd =
    stopLoss != null && Number.isFinite(stopLoss) && stopLoss > 0 && entryPrice > 0
      ? Math.abs(entryPrice - stopLoss) * qty * convToUsd + estFeeUsd + spreadCostUsd
      : null;

  const safeEquity = Number.isFinite(equity) && equity > 0 ? equity : 0;
  const riskPctOfEquity = riskUsd != null && safeEquity > 0 ? (riskUsd / safeEquity) * 100 : null;
  const notionalPctOfEquity = safeEquity > 0 ? (notionalUsd / safeEquity) * 100 : null;

  return {
    entryPrice,
    notionalUsd: roundToPrecision(notionalUsd, 2),
    notionalPctOfEquity: notionalPctOfEquity != null ? roundToPrecision(notionalPctOfEquity, 2) : null,
    riskUsd: riskUsd != null ? roundToPrecision(riskUsd, 2) : null,
    riskPctOfEquity: riskPctOfEquity != null ? roundToPrecision(riskPctOfEquity, 2) : null,
    estFeeUsd: roundToPrecision(estFeeUsd, 2),
    spreadCostUsd: roundToPrecision(spreadCostUsd, 2),
    marginUsd: roundToPrecision(marginUsd, 2),
    leverage,
    totalEstCostUsd: roundToPrecision(estFeeUsd + spreadCostUsd, 2),
  };
}

export function evaluateOrderReadiness(args: {
  accountsLoaded: boolean;
  hasAccount: boolean;
  symbol: string;
  quote: QuoteData | null;
  barsLoading: boolean;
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
}): { ready: boolean; reason: string | null } {
  if (args.submitting) return { ready: false, reason: 'Submitting order...' };
  if (!args.accountsLoaded || !args.hasAccount) {
    return { ready: false, reason: 'Loading paper account...' };
  }
  if (!args.symbol.trim()) return { ready: false, reason: 'Select a symbol first.' };
  if (args.barsLoading || !args.quote || !(args.quote.price > 0)) {
    return { ready: false, reason: 'Waiting for live quote...' };
  }
  if (args.quote.stale) {
    return {
      ready: false,
      reason: `Quote is stale (${args.quote.staleReason || 'fallback data'}) — trading disabled.`,
    };
  }
  if (args.orderType === 'market' && args.quote.marketOpen === false) {
    return {
      ready: false,
      reason: 'Market is closed — use a Limit or Stop order, or wait for session open.',
    };
  }
  if (!(args.qty > 0)) {
    return { ready: false, reason: 'Enter a valid positive quantity.' };
  }
  const riskCheck = validateRiskPct(args.riskPctInput);
  if (!riskCheck.valid) {
    return { ready: false, reason: riskCheck.error };
  }
  if (args.orderType === 'limit' || args.orderType === 'stop_limit') {
    const lp = Number(args.limitPrice);
    if (!(Number.isFinite(lp) && lp > 0)) {
      return { ready: false, reason: 'Enter a valid positive Limit price.' };
    }
  }
  if (args.orderType === 'stop_market' || args.orderType === 'stop_limit') {
    const sp = Number(args.stopPrice);
    if (!(Number.isFinite(sp) && sp > 0)) {
      return { ready: false, reason: 'Enter a valid positive Stop trigger price.' };
    }
  }
  if (args.stopLoss.trim()) {
    const sl = Number(args.stopLoss);
    if (!(Number.isFinite(sl) && sl > 0)) {
      return { ready: false, reason: 'Stop Loss must be a positive price.' };
    }
  }
  if (args.takeProfit.trim()) {
    const tp = Number(args.takeProfit);
    if (!(Number.isFinite(tp) && tp > 0)) {
      return { ready: false, reason: 'Take Profit must be a positive price.' };
    }
  }
  if (args.trailingStopPct.trim()) {
    const tr = Number(args.trailingStopPct);
    if (!(Number.isFinite(tr) && tr > 0 && tr <= 50)) {
      return { ready: false, reason: 'Trailing Stop % must be between 0 and 50.' };
    }
  }
  if (args.riskMode === 'strict' && !args.unprotectedConfirmed) {
    const hasSl = (args.stopLoss.trim() && Number(args.stopLoss) > 0) ||
      (args.trailingStopPct.trim() && Number(args.trailingStopPct) > 0);
    const hasTp = args.takeProfit.trim() && Number(args.takeProfit) > 0;
    if (!hasSl || !hasTp) {
      return { ready: false, reason: 'Strict Risk Mode requires Stop Loss and Take Profit.' };
    }
  }
  return { ready: true, reason: null };
}

const TICKET_KEY_PREFIX = 'vibe_ticket_state:';

export function loadPersistedTicketState(accountId?: string | null): Partial<TicketPersistedState> | null {
  try {
    const key = accountId ? `${TICKET_KEY_PREFIX}${accountId}` : `${TICKET_KEY_PREFIX}last`;
    const raw =
      window.localStorage.getItem(key) ??
      (accountId ? window.localStorage.getItem(`${TICKET_KEY_PREFIX}last`) : null);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TicketPersistedState>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function savePersistedTicketState(
  accountId: string | null | undefined,
  state: TicketPersistedState,
): void {
  try {
    const payload = JSON.stringify(state);
    window.localStorage.setItem(`${TICKET_KEY_PREFIX}last`, payload);
    if (accountId) {
      window.localStorage.setItem(`${TICKET_KEY_PREFIX}${accountId}`, payload);
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}
