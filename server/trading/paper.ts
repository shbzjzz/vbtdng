import { randomUUID } from "node:crypto";
import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote } from "../market/gateway.ts";
import { fxSessions, marketClock } from "../market/time.ts";
import type { AppRepo } from "../repo.ts";
import {
  checkPreTradeRisk,
  evaluateSmallAccountPreTradeCheck,
  FOREX_LEVERAGE,
  fxPair,
  getRiskQuoteProvider,
  quoteCurrencyToUsd,
  resolveFxPairConversion,
  resolveInstrumentConversionToUsd,
  setRiskQuoteProvider,
  type SmallAccountPreTradeCheckResult,
} from "../risk/manager.ts";
import { computePnlUsdShared } from "../../shared/fx-math.ts";
import type {
  MarketKind,
  PaperActorType,
  PositionReconciliationCheck,
  ProtectiveOrder,
} from "../types.ts";
import { dispatchNotification } from "../alerts/service.ts";
import {
  computeBrokerCreditBonus,
  computeBrokerFeeUsd,
  getBrokerSpreadBps,
  getPaperBrokerProfile,
  type PaperBrokerProfile,
} from "./brokers.ts";

export const FEE_BPS = 2;
export const SLIPPAGE_BPS = 2;
export const DEFAULT_SPREAD_BPS: Record<string, number> = {
  forex: 1.2,
  crypto: 6.0,
  us: 2.0,
  a_share: 5.0,
  hk: 6.0,
  global: 4.0,
};

let historyProvider = (symbol: string, o: { days?: number; interval?: string; bars?: number }) =>
  getHistory(symbol, o);
let clockProvider: (market: MarketKind, now?: Date) => ReturnType<typeof marketClock> = marketClock;

export function setPaperProviders(opts: {
  quote?: typeof getQuote;
  history?: typeof historyProvider;
  clock?: typeof clockProvider;
}) {
  if (opts.quote) setRiskQuoteProvider(opts.quote);
  if (opts.history) historyProvider = opts.history;
  if (opts.clock) clockProvider = opts.clock;
}

export interface MissingConversionIssue {
  symbol: string;
  conversionPair: string;
  reason: string;
  stage: "order_replay" | "mark_to_market";
  orderId?: string;
}

export interface StaleConversionIssue {
  symbol: string;
  conversionPair: string;
  rate: number;
  source: string | null;
  ageSec: number | null;
  reason: string;
  stage: "order_replay" | "mark_to_market";
}

export interface AccountValuationSummary {
  status: "complete" | "stale" | "incomplete";
  complete: boolean;
  exact: boolean;
  stale: boolean;
  missingConversions: MissingConversionIssue[];
  staleConversions: StaleConversionIssue[];
  warnings: string[];
}

interface PositionAccumulator {
  qty: number;
  avgPrice: number;
  basis: number;
  realized: number;
  cashflow: number;
  openedAt: number;
  entryFeesUsd: number;
  valuationIncomplete: boolean;
  valuationStale: boolean;
  missingConversionPair: string | null;
  missingConversionReason: string | null;
  staleConversionReason: string | null;
  lastConversionSource: string | null;
  lastConversionRate: number | null;
  openFillOrderIds: string[];
  originalAvgPrice: number;
  entryPriceModified: boolean;
  lastEntryEditAt: number | null;
  lastEntryEditReason: string | null;
}

const emptyPosition = (): PositionAccumulator => ({
  qty: 0,
  avgPrice: 0,
  basis: 0,
  realized: 0,
  cashflow: 0,
  openedAt: 0,
  entryFeesUsd: 0,
  valuationIncomplete: false,
  valuationStale: false,
  missingConversionPair: null,
  missingConversionReason: null,
  staleConversionReason: null,
  lastConversionSource: null,
  lastConversionRate: null,
  openFillOrderIds: [],
  originalAvgPrice: 0,
  entryPriceModified: false,
  lastEntryEditAt: null,
  lastEntryEditReason: null,
});

function applyNativeQuantityOnly(
  pos: PositionAccumulator,
  side: "buy" | "sell",
  qty: number,
  price: number,
  filledAt: number,
): void {
  // Never fabricate or contaminate USD realized/cashflow/basis while conversion is incomplete.
  pos.realized = 0;
  pos.cashflow = 0;
  pos.basis = 0;
  pos.entryFeesUsd = 0;

  const signed = side === "buy" ? qty : -qty;
  if (pos.qty !== 0 && Math.sign(pos.qty) !== Math.sign(signed)) {
    const absPos = Math.abs(pos.qty);
    const closed = Math.min(absPos, qty);
    if (qty > closed) {
      // Position reversal: remaining native quantity opens at the reversal fill price
      pos.avgPrice = price;
      pos.openedAt = filledAt;
    }
  } else {
    if (pos.qty === 0) pos.openedAt = filledAt;
    pos.avgPrice = (Math.abs(pos.qty) * pos.avgPrice + qty * price) / (Math.abs(pos.qty) + qty);
  }
  pos.qty += signed;
  if (Math.abs(pos.qty) < 1e-9) {
    pos.qty = 0;
    pos.avgPrice = 0;
    pos.basis = 0;
    pos.openedAt = 0;
  }
}

export function applyFill(
  pos: PositionAccumulator,
  side: "buy" | "sell",
  qty: number,
  price: number,
  fee: number,
  conv: number,
  onMargin: boolean,
  filledAt = Date.now(),
  feeIsUsd = false,
): {
  closedQty: number;
  grossPnlUsd: number;
  feesUsd: number;
  closedRealizedUsd: number;
  entryPriceBeforeClose: number;
} {
  const signed = side === "buy" ? qty : -qty;
  const feeUsd = feeIsUsd ? fee : fee * conv;
  let profit = 0;
  let closedQty = 0;
  let allocEntryFee = 0;
  let exitFeeShare = 0;
  const entryPriceBeforeClose = pos.avgPrice;

  if (pos.qty !== 0 && Math.sign(pos.qty) !== Math.sign(signed)) {
    const absPos = Math.abs(pos.qty);
    const closed = Math.min(absPos, qty);
    closedQty = closed;
    const closeRatio = closed / absPos;
    const fillCloseRatio = closed / qty;
    exitFeeShare = feeUsd * fillCloseRatio;
    const openFeeShare = feeUsd - exitFeeShare;
    allocEntryFee = pos.entryFeesUsd * closeRatio;
    pos.entryFeesUsd -= allocEntryFee;

    const direction = Math.sign(pos.qty);
    profit = closed * (price - pos.avgPrice) * direction * conv;
    // Book realized P&L ONLY on closed legs, net of allocated entry fee + closing leg fee.
    // Opening entry fees remain attached to open positions until closed so realizedPnl === Journal sum.
    pos.realized += profit - allocEntryFee - exitFeeShare;

    const closedBasis = closeRatio * pos.basis;
    pos.basis -= closedBasis;

    // Cashflow for closing leg:
    // - FX (onMargin) or closing a short (direction < 0): collateral held on margin; credit realized profit - exit fee
    // - Closing a spot long (direction > 0, !onMargin): return sale proceeds (closedBasis + profit) - exit fee
    if (onMargin || direction < 0) {
      pos.cashflow += profit - exitFeeShare;
    } else {
      pos.cashflow += closed * price * conv - exitFeeShare;
    }

    if (qty > closed) {
      const rem = qty - closed;
      const newDir = -direction;
      pos.avgPrice = price;
      pos.openedAt = filledAt;
      pos.entryFeesUsd = openFeeShare;
      if (onMargin || newDir < 0) {
        // Flipping into FX or a non-FX short: margined collateral, only deduct opening fee from cash
        pos.basis = 0;
        pos.cashflow -= openFeeShare;
      } else {
        // Flipping into a spot long: pay cash for the newly opened long leg
        pos.basis = rem * price * conv;
        pos.cashflow -= rem * price * conv + openFeeShare;
      }
    }
  } else {
    if (pos.qty === 0) pos.openedAt = filledAt;
    pos.avgPrice = (Math.abs(pos.qty) * pos.avgPrice + qty * price) / (Math.abs(pos.qty) + qty);
    pos.entryFeesUsd += feeUsd;

    if (onMargin || signed < 0) {
      // FX margin or non-FX short sale: short proceeds are held as collateral, never inflating free cash
      pos.cashflow -= feeUsd;
    } else {
      // Spot long purchase
      pos.basis += qty * price * conv;
      pos.cashflow -= qty * price * conv + feeUsd;
    }
  }

  pos.qty += signed;
  if (Math.abs(pos.qty) < 1e-9) {
    pos.qty = 0;
    pos.avgPrice = 0;
    pos.basis = 0;
    pos.openedAt = 0;
    pos.entryFeesUsd = 0;
  }

  const totalClosedFees = closedQty > 0 ? allocEntryFee + exitFeeShare : 0;
  return {
    closedQty,
    grossPnlUsd: profit,
    feesUsd: totalClosedFees,
    closedRealizedUsd: closedQty > 0 ? profit - totalClosedFees : 0,
    entryPriceBeforeClose,
  };
}

type OrderRow = Awaited<ReturnType<AppRepo["listOrders"]>>[number];

const byFillTime = (a: OrderRow, b: OrderRow) =>
  (a.filledAt ?? a.createdAt) - (b.filledAt ?? b.createdAt);

function trackOpenLotMetadata(
  pos: PositionAccumulator,
  prevQty: number,
  order: OrderRow,
): void {
  const newQty = pos.qty;
  const fillQty = order.filledQty ?? order.qty;
  const origPrice = order.originalFilledPrice ?? order.filledPrice ?? 0;
  const isEdited =
    order.entryEditedAt != null ||
    (order.originalFilledPrice != null &&
      order.filledPrice != null &&
      Math.abs(order.originalFilledPrice - order.filledPrice) > 1e-12);

  if (Math.abs(newQty) < 1e-9) {
    pos.openFillOrderIds = [];
    pos.originalAvgPrice = 0;
    pos.entryPriceModified = false;
    pos.lastEntryEditAt = null;
    pos.lastEntryEditReason = null;
    return;
  }

  const prevSign = Math.abs(prevQty) < 1e-9 ? 0 : Math.sign(prevQty);
  const newSign = Math.sign(newQty);
  if (prevSign === 0 || prevSign !== newSign) {
    // Fresh position or reversed into a new open lot
    pos.openFillOrderIds = [order.id];
    pos.originalAvgPrice = origPrice;
    pos.entryPriceModified = isEdited;
    pos.lastEntryEditAt = order.entryEditedAt ?? null;
    pos.lastEntryEditReason = order.entryEditReason ?? null;
  } else if (Math.abs(newQty) > Math.abs(prevQty) + 1e-9) {
    // Added to existing open lot
    pos.openFillOrderIds.push(order.id);
    const totalAbs = Math.abs(prevQty) + fillQty;
    pos.originalAvgPrice =
      totalAbs > 0
        ? (Math.abs(prevQty) * pos.originalAvgPrice + fillQty * origPrice) / totalAbs
        : origPrice;
    if (isEdited) pos.entryPriceModified = true;
    if (order.entryEditedAt != null && (pos.lastEntryEditAt == null || order.entryEditedAt > pos.lastEntryEditAt)) {
      pos.lastEntryEditAt = order.entryEditedAt;
      pos.lastEntryEditReason = order.entryEditReason ?? null;
    }
  }
}

export async function computePositionsDetailed(orders: OrderRow[]): Promise<{
  positions: Map<string, PositionAccumulator>;
  missingConversions: MissingConversionIssue[];
  staleConversions: StaleConversionIssue[];
}> {
  const positions = new Map<string, PositionAccumulator>();
  const missingConversions: MissingConversionIssue[] = [];
  const staleConversions: StaleConversionIssue[] = [];

  for (const o of [...orders].sort(byFillTime)) {
    if (o.status !== "filled" || o.filledPrice == null) continue;
    const sym = detectMarket(o.symbol).canonical;
    const pos = positions.get(sym) ?? emptyPosition();
    positions.set(sym, pos);
    const prevQty = pos.qty;

    // If an earlier fill for this symbol lacked USD conversion, keep the symbol in pure
    // native-quantity mode for the rest of this replay so later partial closes / reversals
    // NEVER compute contaminated realized P&L, cashflow, or basis from a broken starting basis.
    if (pos.valuationIncomplete) {
      missingConversions.push({
        symbol: sym,
        conversionPair: pos.missingConversionPair ?? `${sym}/USD`,
        reason:
          pos.missingConversionReason ??
          "Prior fill for this symbol lacked USD conversion; USD basis/P&L deferred until full conversion recovers.",
        stage: "order_replay",
        orderId: o.id,
      });
      applyNativeQuantityOnly(
        pos,
        o.side,
        o.filledQty ?? o.qty,
        o.filledPrice,
        o.filledAt ?? o.createdAt,
      );
      trackOpenLotMetadata(pos, prevQty, o);
      continue;
    }

    const convRes = await resolveInstrumentConversionToUsd(sym, o.filledPrice, {
      allowStale: true,
    });
    const usableConv = convRes.exact || (convRes.stale && convRes.conv > 0) ? convRes.conv : null;
    if (usableConv == null) {
      // NEVER silently substitute conv = 1. Preserve native qty/avgPrice & flag incomplete valuation.
      pos.valuationIncomplete = true;
      const missingPair = !convRes.exact ? convRes.missingPair : `${sym}/USD`;
      const reason = !convRes.exact ? convRes.reason : "USD conversion unavailable.";
      pos.missingConversionPair = missingPair;
      pos.missingConversionReason = reason;
      missingConversions.push({
        symbol: sym,
        conversionPair: missingPair,
        reason,
        stage: "order_replay",
        orderId: o.id,
      });
      applyNativeQuantityOnly(
        pos,
        o.side,
        o.filledQty ?? o.qty,
        o.filledPrice,
        o.filledAt ?? o.createdAt,
      );
      trackOpenLotMetadata(pos, prevQty, o);
      continue;
    }

    pos.lastConversionRate = usableConv;
    pos.lastConversionSource = convRes.source ?? null;
    if (!convRes.exact && convRes.stale) {
      pos.valuationStale = true;
      pos.staleConversionReason = convRes.reason;
      staleConversions.push({
        symbol: sym,
        conversionPair: convRes.conversionPair ?? convRes.missingPair,
        rate: usableConv,
        source: convRes.source ?? null,
        ageSec: convRes.ageSec ?? null,
        reason: convRes.reason,
        stage: "order_replay",
      });
    }

    applyFill(
      pos,
      o.side,
      o.filledQty ?? o.qty,
      o.filledPrice,
      o.fee,
      usableConv,
      fxPair(sym) !== null,
      o.filledAt ?? o.createdAt,
      o.feeCurrency === "USD",
    );
    trackOpenLotMetadata(pos, prevQty, o);
  }
  return { positions, missingConversions, staleConversions };
}

export async function computePositions(orders: OrderRow[]) {
  const { positions } = await computePositionsDetailed(orders);
  return positions;
}

/**
 * Replays filled orders for an account and returns exact gross/fees/net P&L per closing order ID,
 * used to reconcile legacy Trade Journal rows whose gross_pnl_usd / fees_usd were previously null.
 * Never fabricates USD P&L using conv=1 when a cross-currency conversion rate is unavailable.
 */
export async function computeClosedOrderPnlMap(
  orders: OrderRow[],
): Promise<
  Map<
    string,
    {
      grossPnlUsd: number;
      feesUsd: number;
      netPnlUsd: number;
      entryPrice: number;
      exitPrice: number;
      slippageUsd: number;
      spreadCostUsd: number;
      valuationStatus: "exact" | "stale";
      conversionRate: number;
    }
  >
> {
  const positions = new Map<string, PositionAccumulator>();
  const map = new Map<
    string,
    {
      grossPnlUsd: number;
      feesUsd: number;
      netPnlUsd: number;
      entryPrice: number;
      exitPrice: number;
      slippageUsd: number;
      spreadCostUsd: number;
      valuationStatus: "exact" | "stale";
      conversionRate: number;
    }
  >();
  for (const o of [...orders].sort(byFillTime)) {
    if (o.status !== "filled" || o.filledPrice == null) continue;
    const pos = positions.get(o.symbol) ?? emptyPosition();
    positions.set(o.symbol, pos);
    if (pos.valuationIncomplete) {
      applyNativeQuantityOnly(
        pos,
        o.side,
        o.filledQty ?? o.qty,
        o.filledPrice,
        o.filledAt ?? o.createdAt,
      );
      continue;
    }
    const convRes = await resolveInstrumentConversionToUsd(o.symbol, o.filledPrice, {
      allowStale: true,
    });
    const usableConv = convRes.exact || (convRes.stale && convRes.conv > 0) ? convRes.conv : null;
    if (usableConv == null) {
      pos.valuationIncomplete = true;
      applyNativeQuantityOnly(
        pos,
        o.side,
        o.filledQty ?? o.qty,
        o.filledPrice,
        o.filledAt ?? o.createdAt,
      );
      continue;
    }
    const isStale = !convRes.exact && convRes.stale;
    if (isStale) pos.valuationStale = true;
    const info = applyFill(
      pos,
      o.side,
      o.filledQty ?? o.qty,
      o.filledPrice,
      o.fee,
      usableConv,
      fxPair(o.symbol) !== null,
      o.filledAt ?? o.createdAt,
      o.feeCurrency === "USD",
    );
    if (info.closedQty > 0 && !pos.valuationIncomplete) {
      map.set(o.id, {
        grossPnlUsd: Math.round(info.grossPnlUsd * 100) / 100,
        feesUsd: Math.round(info.feesUsd * 100) / 100,
        netPnlUsd: Math.round((info.grossPnlUsd - info.feesUsd) * 100) / 100,
        entryPrice: info.entryPriceBeforeClose,
        exitPrice: o.filledPrice,
        slippageUsd: Math.round((o.slippage ?? 0) * 100) / 100,
        spreadCostUsd: Math.round((o.spreadCost ?? 0) * 100) / 100,
        valuationStatus: pos.valuationStale || isStale ? "stale" : "exact",
        conversionRate: usableConv,
      });
    }
  }
  return map;
}

export async function getActivePaperBroker(
  store: AppRepo,
  accountId?: string | null,
): Promise<PaperBrokerProfile> {
  if (accountId) {
    const perAcc = await store.getSetting<string | null>(`paper_broker:${accountId}`, null).catch(() => null);
    if (perAcc) return getPaperBrokerProfile(perAcc);
  }
  const userDefault = await store.getSetting<string | null>("paper_broker:default", null).catch(() => null);
  return getPaperBrokerProfile(userDefault);
}

export async function setActivePaperBroker(
  store: AppRepo,
  brokerId: string,
  accountId?: string | null,
): Promise<PaperBrokerProfile> {
  const profile = getPaperBrokerProfile(brokerId);
  await store.setSetting("paper_broker:default", profile.id);
  if (accountId) {
    await store.setSetting(`paper_broker:${accountId}`, profile.id);
  }
  return profile;
}

export async function getPaperRiskMode(store: AppRepo): Promise<"mt5_free" | "strict"> {
  const raw = await store.getSetting<string>("paper_risk_mode", "mt5_free").catch(() => "mt5_free");
  return raw === "strict" ? "strict" : "mt5_free";
}

export async function setPaperRiskMode(
  store: AppRepo,
  mode: "mt5_free" | "strict",
): Promise<"mt5_free" | "strict"> {
  const normalized = mode === "strict" ? "strict" : "mt5_free";
  await store.setSetting("paper_risk_mode", normalized);
  return normalized;
}

export async function snapshotFromAccount(
  account: NonNullable<Awaited<ReturnType<AppRepo["getAccount"]>>>,
  orders: OrderRow[],
  protectiveOrders: ProtectiveOrder[] = [],
  brokerProfile?: PaperBrokerProfile,
) {
  const profile = brokerProfile ?? getPaperBrokerProfile();
  const replay = await computePositionsDetailed(orders);
  const positions = replay.positions;
  const missingConversions: MissingConversionIssue[] = [...replay.missingConversions];
  const staleConversions: StaleConversionIssue[] = [...replay.staleConversions];
  const open = [...positions].filter(([, p]) => p.qty !== 0);
  const live = new Map<string, number>();
  const qp = getRiskQuoteProvider();

  await Promise.all(
    open.map(async ([symbol]) => {
      try {
        live.set(symbol, (await qp(symbol, { fresh: true })).price);
      } catch {
        // fallback to avgPrice when quote feed is temporarily unreachable
      }
    }),
  );

  let realizedTotal = 0;
  let openEntryFeesTotal = 0;
  let cash = account.startingCash;
  let forexNotional = 0;
  let shortNotional = 0;
  let longNonFxNotional = 0;
  let openValue = 0;
  let unrealizedTotal = 0;
  const outPositions: Array<{
    symbol: string;
    market: string;
    qty: number;
    avgCost: number;
    lastPrice: number;
    marketValue: number;
    marketValueUsd: number | null;
    unrealizedPnl: number;
    unrealizedPnlUsd: number | null;
    unrealizedPct: number | null;
    openEntryFeesUsd: number;
    openedAt: number;
    valuationStatus: "complete" | "stale" | "incomplete";
    conversionRate: number | null;
    conversionSource: string | null;
    missingConversionPair: string | null;
    valuationNote: string | null;
    originalAvgCost: number | null;
    entryPriceModified: boolean;
    lastEntryEditAt: number | null;
    lastEntryEditReason: string | null;
    fillOrderIds: string[];
    reconciliation?: PositionReconciliationCheck;
  }> = [];

  for (const [symbol, pos] of positions) {
    if (!pos.valuationIncomplete) {
      realizedTotal += pos.realized;
      cash += pos.cashflow;
    }
    if (!pos.qty) continue;
    if (!pos.valuationIncomplete) {
      openEntryFeesTotal += pos.entryFeesUsd;
    }
    const price = live.get(symbol) ?? pos.avgPrice;
    const convRes = await resolveInstrumentConversionToUsd(symbol, price, { allowStale: true });
    const usableConv = convRes.exact || (convRes.stale && convRes.conv > 0) ? convRes.conv : null;

    if (usableConv == null || pos.valuationIncomplete) {
      const missingPair = !convRes.exact
        ? convRes.missingPair
        : (pos.missingConversionPair ?? `${symbol}/USD`);
      const reason = !convRes.exact
        ? convRes.reason
        : (pos.missingConversionReason ?? "USD conversion unavailable.");
      if (usableConv == null) {
        missingConversions.push({
          symbol,
          conversionPair: missingPair,
          reason,
          stage: "mark_to_market",
        });
      }
      outPositions.push({
        symbol,
        market: detectMarket(symbol).market,
        qty: pos.qty,
        avgCost: pos.avgPrice,
        lastPrice: price,
        marketValue: 0,
        marketValueUsd: null,
        unrealizedPnl: 0,
        unrealizedPnlUsd: null,
        unrealizedPct: null,
        openEntryFeesUsd: pos.valuationIncomplete ? 0 : pos.entryFeesUsd,
        openedAt: pos.openedAt,
        valuationStatus: "incomplete",
        conversionRate: null,
        conversionSource: null,
        missingConversionPair: missingPair,
        valuationNote: reason,
        originalAvgCost: pos.originalAvgPrice > 0 ? pos.originalAvgPrice : pos.avgPrice,
        entryPriceModified: pos.entryPriceModified,
        lastEntryEditAt: pos.lastEntryEditAt,
        lastEntryEditReason: pos.lastEntryEditReason,
        fillOrderIds: [...pos.openFillOrderIds],
      });
      continue;
    }

    const isStaleMtm = !convRes.exact && convRes.stale;
    if (isStaleMtm) {
      staleConversions.push({
        symbol,
        conversionPair: convRes.conversionPair ?? convRes.missingPair,
        rate: usableConv,
        source: convRes.source ?? null,
        ageSec: convRes.ageSec ?? null,
        reason: convRes.reason,
        stage: "mark_to_market",
      });
    }

    const isFx = fxPair(symbol) !== null;
    const fxMeta = isFx
      ? await resolveFxPairConversion(symbol, price, { allowStale: true }).catch(() => null)
      : null;
    const notional =
      isFx && fxMeta && fxMeta.baseToUsd > 0
        ? Math.abs(pos.qty) * fxMeta.baseToUsd
        : Math.abs(pos.qty) * price * usableConv;
    const isShort = !isFx && pos.qty < 0;
    const isMargined = isFx || isShort;
    const unrealizedPnl = isMargined
      ? computePnlUsdShared({
          signedQty: pos.qty,
          entryPrice: pos.avgPrice,
          exitOrMarkPrice: price,
          quoteToUsd: usableConv,
        })
      : pos.qty * price * usableConv - pos.basis;
    openValue += isMargined ? unrealizedPnl : pos.basis + unrealizedPnl;
    unrealizedTotal += unrealizedPnl;
    if (isFx) forexNotional += notional;
    else if (isShort) shortNotional += notional;
    else longNonFxNotional += notional;

    const posStale = pos.valuationStale || isStaleMtm;
    // Independent floating P/L self-check: (current - entry) * signedUnits * conversion
    const expectedFloating = (price - pos.avgPrice) * pos.qty * usableConv;
    const floatingDiff = Math.round((unrealizedPnl - expectedFloating) * 10_000) / 10_000;
    const reconciliationCheck: PositionReconciliationCheck = {
      ok: Math.abs(floatingDiff) <= 0.05,
      expectedUnrealizedPnl: Math.round(expectedFloating * 100) / 100,
      reportedUnrealizedPnl: Math.round(unrealizedPnl * 100) / 100,
      diffUsd: floatingDiff,
      formula: `(${price} - ${pos.avgPrice}) * ${pos.qty} * ${usableConv}`,
      fillOrderIds: [...pos.openFillOrderIds],
      originalAvgCost: pos.originalAvgPrice > 0 ? pos.originalAvgPrice : pos.avgPrice,
      entryPriceModified: pos.entryPriceModified,
      lastEntryEditAt: pos.lastEntryEditAt,
      lastEntryEditReason: pos.lastEntryEditReason,
    };

    outPositions.push({
      symbol,
      market: detectMarket(symbol).market,
      qty: pos.qty,
      avgCost: pos.avgPrice,
      lastPrice: price,
      marketValue: notional,
      marketValueUsd: notional,
      unrealizedPnl,
      unrealizedPnlUsd: unrealizedPnl,
      unrealizedPct: notional > 0 ? (unrealizedPnl / notional) * 100 : 0,
      openEntryFeesUsd: pos.entryFeesUsd,
      openedAt: pos.openedAt,
      valuationStatus: posStale ? "stale" : "complete",
      conversionRate: usableConv,
      conversionSource: convRes.source ?? pos.lastConversionSource,
      missingConversionPair: null,
      valuationNote: posStale ? (!convRes.exact ? convRes.reason : pos.staleConversionReason) : null,
      originalAvgCost: pos.originalAvgPrice > 0 ? pos.originalAvgPrice : pos.avgPrice,
      entryPriceModified: pos.entryPriceModified,
      lastEntryEditAt: pos.lastEntryEditAt,
      lastEntryEditReason: pos.lastEntryEditReason,
      fillOrderIds: [...pos.openFillOrderIds],
      reconciliation: reconciliationCheck,
    });
  }

  // Deduplicate warnings cleanly
  const dedupMissing = new Map<string, MissingConversionIssue>();
  for (const m of missingConversions) {
    const k = `${m.symbol}:${m.conversionPair}:${m.stage}`;
    if (!dedupMissing.has(k)) dedupMissing.set(k, m);
  }
  const dedupStale = new Map<string, StaleConversionIssue>();
  for (const s of staleConversions) {
    const k = `${s.symbol}:${s.conversionPair}:${s.stage}`;
    if (!dedupStale.has(k)) dedupStale.set(k, s);
  }
  const uniqueMissing = [...dedupMissing.values()];
  const uniqueStale = [...dedupStale.values()];
  const valuationWarnings: string[] = [
    ...uniqueMissing.map(
      (m) => `Incomplete USD valuation for ${m.symbol}: missing ${m.conversionPair} (${m.reason})`,
    ),
    ...uniqueStale.map(
      (s) =>
        `Stale FX conversion for ${s.symbol} (${s.conversionPair}${s.ageSec != null ? `, ${s.ageSec}s old` : ""}): ${s.reason}`,
    ),
  ];
  const valuationStatus: AccountValuationSummary["status"] =
    uniqueMissing.length > 0 ? "incomplete" : uniqueStale.length > 0 ? "stale" : "complete";
  const valuation: AccountValuationSummary = {
    status: valuationStatus,
    complete: valuationStatus !== "incomplete",
    exact: valuationStatus === "complete",
    stale: valuationStatus === "stale",
    missingConversions: uniqueMissing,
    staleConversions: uniqueStale,
    warnings: valuationWarnings,
  };

  const nav = cash + openValue;
  const creditBonus = computeBrokerCreditBonus(account.startingCash, profile);
  const equity = nav + creditBonus;
  const balance = account.startingCash + realizedTotal - openEntryFeesTotal;
  const fxLev = profile.fxLeverage > 0 ? profile.fxLeverage : FOREX_LEVERAGE;
  const marginUsed =
    profile.cfdLeverage > 1
      ? forexNotional / fxLev + (shortNotional + longNonFxNotional) / profile.cfdLeverage
      : forexNotional / fxLev + shortNotional * 0.5;
  const freeMarginVal = Math.max(0, equity - marginUsed);
  const totalExposure =
    forexNotional + shortNotional + (profile.cfdLeverage > 1 ? longNonFxNotional : 0);
  const rawMarginLevelPct = marginUsed > 0 ? (equity / marginUsed) * 100 : null;
  const rawLeverage = equity > 0 ? totalExposure / equity : null;
  const totalPnlVal = nav - account.startingCash;
  const totalPnlPctVal = account.startingCash > 0 ? (totalPnlVal / account.startingCash) * 100 : 0;
  const activeProtective = protectiveOrders.filter((p) => p.status === "active");
  const expectedNav = account.startingCash + realizedTotal + unrealizedTotal - openEntryFeesTotal;
  const exactComplete = valuation.complete;

  return {
    id: account.id,
    name: account.name,
    baseCurrency: account.baseCurrency,
    cash,
    balance,
    creditBonus,
    equity,
    startingCash: account.startingCash,
    positions: outPositions.sort((a, b) => b.marketValue - a.marketValue),
    protectiveOrders: activeProtective,
    nav,
    totalPnl: totalPnlVal,
    totalPnlPct: totalPnlPctVal,
    // Exact USD totals are explicitly null whenever valuation is incomplete so callers
    // never mistake a partial account valuation for exact USD NAV / equity / P&L / margin.
    partialValuation: !exactComplete,
    navUsd: exactComplete ? nav : null,
    equityUsd: exactComplete ? equity : null,
    totalPnlUsd: exactComplete ? totalPnlVal : null,
    totalPnlPctExact: exactComplete ? totalPnlPctVal : null,
    openOrders: orders.filter((o) => o.status === "pending").length,
    realizedPnl: realizedTotal,
    realizedPnlUsd: exactComplete ? realizedTotal : null,
    unrealizedPnlUsd: exactComplete ? unrealizedTotal : null,
    exactUsdPnl: valuation.exact,
    openEntryFeesUsd: openEntryFeesTotal,
    forexNotional,
    exposureUsd: exactComplete ? totalExposure : null,
    marginUsed,
    marginUsedUsd: exactComplete ? marginUsed : null,
    freeMargin: freeMarginVal,
    freeMarginUsd: exactComplete ? freeMarginVal : null,
    marginLevelPct: exactComplete ? rawMarginLevelPct : null,
    leverage: exactComplete ? rawLeverage : null,
    valuationNote: valuationWarnings.length > 0 ? valuationWarnings.join(" | ") : null,
    brokerId: profile.id,
    brokerProfile: profile,
    valuation,
    reconciliation: {
      status: valuationStatus,
      complete: exactComplete,
      exact: valuation.exact,
      startingCash: account.startingCash,
      realizedPnl: exactComplete ? realizedTotal : null,
      unrealizedPnl: exactComplete ? unrealizedTotal : null,
      openEntryFeesUsd: exactComplete ? openEntryFeesTotal : null,
      cash: exactComplete ? cash : null,
      nav: exactComplete ? nav : null,
      equity: exactComplete ? equity : null,
      creditBonus,
      navDiscrepancyUsd: exactComplete ? Math.round((nav - expectedNav) * 10_000) / 10_000 : null,
    },
  };
}

export async function getAccountSnapshot(store: AppRepo, accountId: string) {
  const account = await store.getAccount(accountId);
  if (!account) return null;
  const [orders, protective, brokerProfile] = await Promise.all([
    store.listOrders(accountId),
    store.listProtectiveOrders(accountId, true),
    getActivePaperBroker(store, accountId),
  ]);
  return snapshotFromAccount(account, orders, protective, brokerProfile);
}

export function estimateSpreadAndSlippage(
  market: string,
  side: "buy" | "sell",
  refPrice: number,
  qty: number,
  bid?: number | null,
  ask?: number | null,
  brokerProfile?: PaperBrokerProfile,
  symbol?: string,
): { executionPrice: number; spreadCostPerUnit: number; slippagePerUnit: number } {
  const spreadBps = brokerProfile
    ? getBrokerSpreadBps(brokerProfile, market, symbol)
    : (DEFAULT_SPREAD_BPS[market] ?? 4);
  let halfSpread = refPrice * (spreadBps / 20_000);
  // When using an explicit non-default broker profile, honor that broker's configured spread model consistently;
  // for default sim, prefer tighter live bid/ask if provided.
  if (
    (!brokerProfile || brokerProfile.id === "vibe_default") &&
    bid != null &&
    ask != null &&
    ask > bid &&
    bid > 0
  ) {
    halfSpread = Math.min(refPrice * 0.01, (ask - bid) / 2);
  }
  const notionalApprox = qty * refPrice;
  const sizeImpactBps = notionalApprox > 250_000 ? 4 : notionalApprox > 50_000 ? 2 : 0;
  const baseSlipBps = brokerProfile ? brokerProfile.slippageBps : SLIPPAGE_BPS;
  const slipFraction = (baseSlipBps + sizeImpactBps) / 10_000;
  const slippagePerUnit = refPrice * slipFraction;
  const dir = side === "buy" ? 1 : -1;
  const rawExecPrice = refPrice + dir * (halfSpread + slippagePerUnit);
  const pair = symbol ? fxPair(symbol) : null;
  const decimals = pair
    ? pair.quote === "JPY"
      ? 3
      : 5
    : Math.abs(rawExecPrice) >= 1000
      ? 2
      : Math.abs(rawExecPrice) >= 1
        ? 4
        : 6;
  const mult = 10 ** decimals;
  const executionPrice = Math.round(rawExecPrice * mult) / mult;
  return {
    executionPrice,
    spreadCostPerUnit: halfSpread,
    slippagePerUnit,
  };
}

async function bookFill(
  store: AppRepo,
  order: OrderRow,
  price: number,
  meta: {
    slippageCostUsd?: number;
    spreadCostUsd?: number;
    exitReason?: string | null;
    protectiveOrderId?: string | null;
    stopLossForJournal?: number | null;
    allowStaleConversion?: boolean;
  } = {},
) {
  const convRes = await resolveInstrumentConversionToUsd(order.symbol, price, {
    allowStale: Boolean(meta.allowStaleConversion || meta.protectiveOrderId),
  });
  const conv =
    convRes.exact || ((meta.allowStaleConversion || meta.protectiveOrderId) && convRes.stale && convRes.conv > 0)
      ? convRes.conv
      : null;
  if (conv == null || !Number.isFinite(conv) || !(conv > 0)) {
    return { fee: 0, filled: false, rMultiple: null, closedQty: 0 };
  }
  const brokerProfile = await getActivePaperBroker(store, order.accountId);
  const notionalUsd = price * order.qty * conv;
  // Always compute and persist commission fees in account base USD using the active broker profile (BUG-26)
  const feeUsd = computeBrokerFeeUsd({
    profile: brokerProfile,
    symbol: order.symbol,
    isForex: fxPair(order.symbol) !== null,
    qty: order.qty,
    notionalUsd,
  });
  const others = (await store.listOrders(order.accountId)).filter((o) => o.id !== order.id);
  const pos = (await computePositions(others)).get(order.symbol) ?? emptyPosition();
  const openedAtBeforeClose = pos.openedAt;
  const before = pos.cashflow;
  const filledAt = Date.now();
  const fillInfo = applyFill(
    pos,
    order.side,
    order.qty,
    price,
    feeUsd,
    conv,
    fxPair(order.symbol) !== null,
    filledAt,
    true,
  );

  let stopLossRef = meta.stopLossForJournal ?? null;
  if (fillInfo.closedQty > 0 && !stopLossRef) {
    const activeProt = await store.listProtectiveOrders(order.accountId, true).catch(() => []);
    const slProt = activeProt.find(
      (p) =>
        p.symbol === order.symbol &&
        (p.kind === "sl" || p.kind === "trailing_stop" || p.kind === "breakeven") &&
        p.triggerPrice > 0,
    );
    if (slProt) stopLossRef = slProt.triggerPrice;
  }

  let rMultiple: number | null = null;
  if (fillInfo.closedQty > 0 && stopLossRef) {
    const riskPerUnit = Math.abs(fillInfo.entryPriceBeforeClose - stopLossRef);
    if (riskPerUnit > 0) {
      const closedSign = order.side === "sell" ? 1 : -1;
      rMultiple =
        ((price - fillInfo.entryPriceBeforeClose) * closedSign) / riskPerUnit;
    }
  }

  const ok = await store.fillOrder(order.id, {
    filledPrice: price,
    filledQty: order.qty,
    fee: feeUsd,
    feeCurrency: "USD",
    slippage: meta.slippageCostUsd ?? 0,
    spreadCost: meta.spreadCostUsd ?? 0,
    exitReason: meta.exitReason ?? null,
    rMultiple,
    filledAt,
  });
  if (!ok) return { fee: 0, filled: false, rMultiple: null, closedQty: 0 };

  await store.updateCash(order.accountId, pos.cashflow - before);

  const actorType: PaperActorType =
    (order.actorType as PaperActorType | null) ??
    (order.source === "agent"
      ? "agent"
      : order.source === "stop_out" || order.source.startsWith("protective_")
        ? "system"
        : order.source === "automation" || order.source === "signal_task"
          ? "automation"
          : "user");

  await store
    .appendPaperAudit({
      accountId: order.accountId,
      symbol: order.symbol,
      entityType: fillInfo.closedQty > 0 && Math.abs(pos.qty) < 1e-9 ? "position" : "order",
      entityId: order.id,
      action: fillInfo.closedQty > 0 && Math.abs(pos.qty) < 1e-9 ? "position_closed" : "order_filled",
      actorType,
      actorId: order.actorId ?? store.userId ?? null,
      before: {
        status: order.status,
        positionQtyBefore: pos.qty - (order.side === "buy" ? order.qty : -order.qty),
        entryPriceBeforeClose: fillInfo.closedQty > 0 ? fillInfo.entryPriceBeforeClose : null,
      },
      after: {
        status: "filled",
        side: order.side,
        qty: order.qty,
        filledPrice: price,
        originalFilledPrice: price,
        feeUsd,
        closedQty: fillInfo.closedQty,
        remainingQty: pos.qty,
        avgCostAfter: pos.avgPrice,
        exitReason: meta.exitReason ?? null,
      },
      reason: order.note ?? (meta.exitReason ? `Filled (${meta.exitReason})` : `Filled via ${order.source}`),
    })
    .catch(() => null);

  // Atomically cancel any remaining SL/TP/trailing triggers when a manual close flattens the position (BUG-07)
  if (!meta.protectiveOrderId && fillInfo.closedQty > 0 && Math.abs(pos.qty) < 1e-9) {
    await store.cancelProtectiveOrdersForSymbol(order.accountId, order.symbol).catch(() => null);
  }

  // Auto-log closed positions into the Trade Journal with Gross / Fees / Net breakdown (BUG-18)
  if (fillInfo.closedQty > 0) {
    const activeSessions = fxSessions(new Date(filledAt))
      .filter((s) => s.open)
      .map((s) => s.name)
      .join("+");
    const grossRounded = Math.round(fillInfo.grossPnlUsd * 100) / 100;
    const feesRounded = Math.round(fillInfo.feesUsd * 100) / 100;
    const netRounded = Math.round((fillInfo.grossPnlUsd - fillInfo.feesUsd) * 100) / 100;
    await store
      .insertJournalEntry({
        accountId: order.accountId,
        orderId: order.id,
        symbol: order.symbol,
        market: order.market,
        side: order.side === "sell" ? "buy" : "sell", // original trade direction
        qty: fillInfo.closedQty,
        entryPrice: fillInfo.entryPriceBeforeClose,
        exitPrice: price,
        grossPnlUsd: grossRounded,
        feesUsd: feesRounded,
        pnlUsd: netRounded,
        rMultiple: rMultiple != null ? Math.round(rMultiple * 100) / 100 : null,
        strategyTag: order.source ?? "paper",
        setupTag: meta.exitReason ?? null,
        sessionLabel: activeSessions || "Regular",
        emotion: null,
        mistakes: [],
        notes: order.note ?? (meta.exitReason ? `Auto-logged (${meta.exitReason})` : null),
        openedAt: openedAtBeforeClose || order.createdAt,
        closedAt: filledAt,
      })
      .catch(() => null);
  }

  return {
    fee: feeUsd,
    filled: true,
    rMultiple,
    closedQty: fillInfo.closedQty,
    closedRealizedUsd: fillInfo.closedRealizedUsd,
  };
}

async function attachProtectiveOrdersForOrder(
  store: AppRepo,
  input: {
    accountId: string;
    orderId: string;
    symbol: string;
    side: "buy" | "sell";
    qty: number;
    fillPrice: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    trailingStopPct?: number | null;
  },
): Promise<ProtectiveOrder[]> {
  const created: ProtectiveOrder[] = [];
  const exitSide: "buy" | "sell" = input.side === "buy" ? "sell" : "buy";
  const hasSl = input.stopLoss != null && Number.isFinite(input.stopLoss) && input.stopLoss > 0;
  const hasTp =
    input.takeProfit != null && Number.isFinite(input.takeProfit) && input.takeProfit > 0;
  const hasTrail =
    input.trailingStopPct != null && Number.isFinite(input.trailingStopPct) && input.trailingStopPct > 0;
  const ocoGroupId = (hasSl || hasTrail) && hasTp ? `oco_${randomUUID().slice(0, 8)}` : null;

  if (hasSl) {
    created.push(
      await store.createProtectiveOrder({
        accountId: input.accountId,
        symbol: input.symbol,
        side: exitSide,
        kind: hasTrail ? "trailing_stop" : "sl",
        qty: input.qty,
        triggerPrice: input.stopLoss as number,
        trailDistance: hasTrail
          ? Math.abs(input.fillPrice * ((input.trailingStopPct as number) / 100))
          : null,
        highWaterMark: input.fillPrice,
        ocoGroupId,
        parentOrderId: input.orderId,
        note: "Attached stop-loss",
      }),
    );
  } else if (hasTrail) {
    const dist = input.fillPrice * ((input.trailingStopPct as number) / 100);
    const trigger = input.side === "buy" ? input.fillPrice - dist : input.fillPrice + dist;
    created.push(
      await store.createProtectiveOrder({
        accountId: input.accountId,
        symbol: input.symbol,
        side: exitSide,
        kind: "trailing_stop",
        qty: input.qty,
        triggerPrice: trigger,
        trailDistance: dist,
        highWaterMark: input.fillPrice,
        ocoGroupId,
        parentOrderId: input.orderId,
        note: `Trailing stop (${input.trailingStopPct}%)`,
      }),
    );
  }

  if (hasTp) {
    created.push(
      await store.createProtectiveOrder({
        accountId: input.accountId,
        symbol: input.symbol,
        side: exitSide,
        kind: "tp",
        qty: input.qty,
        triggerPrice: input.takeProfit as number,
        ocoGroupId,
        parentOrderId: input.orderId,
        note: "Attached take-profit",
      }),
    );
  }

  return created;
}

export interface PlacePaperOrderInput {
  accountId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit" | "stop_market" | "stop_limit";
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  trailingStopPct?: number | null;
  breakevenTriggerPct?: number | null;
  timeInForce?: "GTC" | "DAY" | "GTD";
  expiresAt?: number | null;
  note?: string;
  source?: string;
  actorType?: PaperActorType;
  actorId?: string | null;
  allowUnprotected?: boolean;
  bypassRiskCheck?: boolean;
  /** MT5-style relaxed paper execution: optional SL/TP, non-blocking risk advisories, broker leverage & bonus margin */
  relaxedRisk?: boolean;
  /** Internal-only flag allowing risk-reducing protective exits & emergency margin stop-out liquidation during a kill-switch halt */
  internalProtectiveExit?: boolean;
  /** Optional signal metadata used to validate strict same-day post-SL re-entry override (+0.60R net edge + 5Y confirmed on 4H/1D). */
  signalContext?: {
    netEdgeR?: number | null;
    pattern5yState?: string | null;
    timeframe?: string | null;
  } | null;
}

export async function placePaperOrder(store: AppRepo, input: PlacePaperOrderInput) {
  if (!input.internalProtectiveExit) {
    const blocked = await store.isTradingBlocked();
    if (blocked.blocked) {
      return { ok: false, message: blocked.reason ?? "Trading is currently blocked." };
    }
  }

  const account = await store.getAccount(input.accountId);
  if (!account) return { ok: false, message: "Account not found" };
  if (!(input.qty > 0) || !Number.isFinite(input.qty)) {
    return { ok: false, message: "Quantity must be a positive number" };
  }

  const detected = detectMarket(input.symbol);
  const symbol = detected.canonical;
  const pair = fxPair(symbol);
  const clk = clockProvider(detected.market);
  const brokerProfile = await getActivePaperBroker(store, input.accountId);
  const warnings: string[] = [];

  if (input.type === "limit" && !(input.limitPrice && input.limitPrice > 0)) {
    return { ok: false, message: "Limit orders require a positive limit price" };
  }
  if (
    (input.type === "stop_market" || input.type === "stop_limit") &&
    !(input.stopPrice && input.stopPrice > 0)
  ) {
    return { ok: false, message: "Stop orders require a positive stop trigger price" };
  }
  if (input.type === "stop_limit" && !(input.limitPrice && input.limitPrice > 0)) {
    return { ok: false, message: "Stop-limit orders require both a stop trigger price and a limit price" };
  }

  // Block market orders when market session is closed in strict mode (BUG-30);
  // in relaxed MT5 paper mode, allow paper testing with an informational warning.
  if (input.type === "market" && !clk.open && !input.bypassRiskCheck) {
    if (input.relaxedRisk) {
      warnings.push(`Market session is currently ${clk.label}; paper order filled at latest reference price.`);
    } else {
      return {
        ok: false,
        message: `Market closed (${clk.label}): market orders for ${symbol} cannot execute while the session is closed. Place a pending limit or stop order instead.`,
      };
    }
  }

  const qp = getRiskQuoteProvider();
  let quote: Awaited<ReturnType<typeof qp>>;
  try {
    quote = await qp(symbol, { fresh: true });
  } catch (e) {
    return {
      ok: false,
      message: `No price is available for ${symbol} (${e instanceof Error ? e.message : "data source unavailable"})`,
    };
  }

  const livePrice = quote.price;

  // Validate stop trigger side relative to live price so breakout stops cannot be inverted
  if (input.type === "stop_market" || input.type === "stop_limit") {
    const sp = input.stopPrice as number;
    if (input.side === "buy" && sp <= livePrice) {
      return {
        ok: false,
        message: `Invalid BUY stop: stop trigger (${fmtPrice(sp, pair)}) must be above live price (${fmtPrice(livePrice, pair)}). Use a Limit order to buy below market.`,
      };
    }
    if (input.side === "sell" && sp >= livePrice) {
      return {
        ok: false,
        message: `Invalid SELL stop: stop trigger (${fmtPrice(sp, pair)}) must be below live price (${fmtPrice(livePrice, pair)}). Use a Limit order to sell above market.`,
      };
    }
  }

  const refPrice =
    input.type === "limit"
      ? (input.limitPrice as number)
      : input.type === "stop_limit"
        ? (input.limitPrice as number)
        : input.type === "stop_market"
          ? (input.stopPrice as number)
          : livePrice;
  const conv = (await quoteCurrencyToUsd(symbol, refPrice).catch(() => null)) ?? null;
  if (conv == null) {
    return {
      ok: false,
      message: `Paper trading cannot value ${symbol}: its quote currency has no USD rate`,
    };
  }

  const orders = await store.listOrders(input.accountId);
  const protective = await store.listProtectiveOrders(input.accountId, true);
  const snapshot = await snapshotFromAccount(account, orders, protective, brokerProfile);

  const held = snapshot.positions.find((p) => p.symbol === symbol)?.qty ?? 0;
  const signedQty = input.side === "buy" ? input.qty : -input.qty;
  const isClosingOnly =
    held !== 0 &&
    Math.sign(held) !== Math.sign(signedQty) &&
    input.qty <= Math.abs(held) + 1e-9;

  // SL & TP geometry validation (always enforced when SL/TP are provided);
  // mandatory SL/TP only enforced when relaxedRisk is not active (BUG-09 preserved for strict mode)
  const hasSl = input.stopLoss != null && Number.isFinite(input.stopLoss) && input.stopLoss > 0;
  const hasTp =
    input.takeProfit != null && Number.isFinite(input.takeProfit) && input.takeProfit > 0;
  const hasTrail =
    input.trailingStopPct != null &&
    Number.isFinite(input.trailingStopPct) &&
    input.trailingStopPct > 0;

  if (!isClosingOnly && !input.bypassRiskCheck) {
    if (hasSl) {
      const sl = input.stopLoss as number;
      if (input.side === "buy" && sl >= refPrice) {
        return {
          ok: false,
          message: `Invalid stop-loss: BUY stop-loss (${sl}) must be below entry (${refPrice}).`,
        };
      }
      if (input.side === "sell" && sl <= refPrice) {
        return {
          ok: false,
          message: `Invalid stop-loss: SELL stop-loss (${sl}) must be above entry (${refPrice}).`,
        };
      }
    }
    if (hasTp) {
      const tp = input.takeProfit as number;
      if (input.side === "buy" && tp <= refPrice) {
        return {
          ok: false,
          message: `Invalid take-profit: BUY take-profit (${tp}) must be above entry (${refPrice}).`,
        };
      }
      if (input.side === "sell" && tp >= refPrice) {
        return {
          ok: false,
          message: `Invalid take-profit: SELL take-profit (${tp}) must be below entry (${refPrice}).`,
        };
      }
    }
    if (!input.relaxedRisk && !input.allowUnprotected && (!(hasSl || hasTrail) || !hasTp)) {
      return {
        ok: false,
        message:
          "Stop-loss (or trailing stop) and take-profit are required on opening orders. Set valid SL/TP levels or explicitly confirm paper-only unprotected override.",
      };
    }
  }

  // Risk Limits: advisory warnings in MT5 relaxed mode; hard gate in strict mode
  if (!input.bypassRiskCheck) {
    const limits = await store.getRiskLimits();
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const todayRealized = (await store.listJournal(200))
      .filter((j) => (j.closedAt ?? 0) >= todayStart.getTime())
      .reduce((s, j) => s + (j.pnlUsd ?? 0), 0);

    const riskCheck = checkPreTradeRisk({
      limits,
      snapshot,
      todayRealizedPnlUsd: todayRealized,
      peakNavUsd: Math.max(snapshot.nav, account.startingCash),
      symbol,
      side: input.side,
      qty: input.qty,
      price: refPrice,
      convToUsd: conv,
      stopLoss: input.stopLoss,
    });
    if (!riskCheck.allowed) {
      if (input.relaxedRisk) {
        warnings.push(...riskCheck.reasons);
      } else {
        return {
          ok: false,
          message: `Risk limit blocked order: ${riskCheck.reasons[0]}`,
          riskReasons: riskCheck.reasons,
        };
      }
    }
  }

  // Small-account risk guardrails: same-day post-SL re-entry block + currency-direction correlation + >2% risk warning
  let smallAccountCheck: SmallAccountPreTradeCheckResult | null = null;
  if (!isClosingOnly && !input.bypassRiskCheck && !input.internalProtectiveExit) {
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const recentSlExitsToday = await store
      .listRecentSlExits(input.accountId, todayStart.getTime())
      .catch(() => []);
    const slBySym = new Map<string, number>();
    for (const pr of protective) {
      if (
        pr.status === "active" &&
        (pr.kind === "sl" || pr.kind === "trailing_stop" || pr.kind === "breakeven") &&
        pr.triggerPrice > 0
      ) {
        slBySym.set(detectMarket(pr.symbol).canonical, pr.triggerPrice);
      }
    }
    smallAccountCheck = evaluateSmallAccountPreTradeCheck({
      equityUsd: snapshot.equity,
      openPositions: snapshot.positions.map((p) => ({
        symbol: p.symbol,
        qty: p.qty,
        avgCost: p.avgCost,
        lastPrice: p.lastPrice,
        marketValue: p.marketValue,
        stopLoss: slBySym.get(detectMarket(p.symbol).canonical) ?? null,
        convToUsd: p.conversionRate ?? 1,
      })),
      recentSlExitsToday,
      proposed: {
        symbol,
        side: input.side,
        qty: input.qty,
        entryPrice: refPrice,
        stopLoss: hasSl ? (input.stopLoss as number) : null,
        convToUsd: conv,
      },
      signalContext: input.signalContext ?? null,
    });
    if (smallAccountCheck.reentryGuard.blocked) {
      return {
        ok: false,
        message:
          smallAccountCheck.reentryGuard.reason ??
          `Same-day re-entry blocked for ${input.side.toUpperCase()} ${symbol} after stop-loss.`,
        reentryBlocked: true,
        preTradeCheck: smallAccountCheck,
        warnings: smallAccountCheck.warnings,
      };
    }
    if (smallAccountCheck.warnings.length > 0) {
      warnings.push(...smallAccountCheck.warnings);
    }
  }

  const effectiveFxLev = brokerProfile.fxLeverage > 0 ? brokerProfile.fxLeverage : FOREX_LEVERAGE;
  const equityForMargin = Math.max(snapshot.equity, 0);

  if (pair) {
    const fxMeta = await resolveFxPairConversion(symbol, refPrice, { allowStale: true }).catch(() => null);
    const unitNotional =
      fxMeta && fxMeta.baseToUsd > 0 ? fxMeta.baseToUsd : refPrice * conv;
    const after = Math.abs(held + signedQty) * unitNotional;
    const exposure = snapshot.forexNotional - Math.abs(held) * unitNotional + after;
    const maximum = equityForMargin * effectiveFxLev;
    if (exposure > maximum + 1e-6) {
      return {
        ok: false,
        message: `Insufficient margin (${brokerProfile.name} 1:${effectiveFxLev}): FX notional ${usd(exposure)} exceeds max ${usd(maximum)}`,
      };
    }
  } else if (brokerProfile.cfdLeverage > 1) {
    // MT5 CFD margin check using broker leverage & tradable credit bonus
    if (!isClosingOnly) {
      const orderNotional = input.qty * refPrice * conv;
      const requiredMargin = orderNotional / brokerProfile.cfdLeverage;
      const estFee = computeBrokerFeeUsd({
        profile: brokerProfile,
        symbol,
        isForex: false,
        qty: input.qty,
        notionalUsd: orderNotional,
      });
      if (requiredMargin + estFee > snapshot.freeMargin + 1e-6) {
        return {
          ok: false,
          message: `Insufficient Free Margin (${brokerProfile.name} 1:${brokerProfile.cfdLeverage}): need ${usd(requiredMargin + estFee)}, have ${usd(snapshot.freeMargin)}`,
        };
      }
    }
  } else if (input.side === "buy") {
    if (held >= 0) {
      const estFee = computeBrokerFeeUsd({
        profile: brokerProfile,
        symbol,
        isForex: false,
        qty: input.qty,
        notionalUsd: input.qty * refPrice * conv,
      });
      const cost = input.qty * refPrice * (1 + brokerProfile.slippageBps / 10_000) * conv + estFee;
      if (cost > snapshot.cash + snapshot.creditBonus + 1e-6) {
        return {
          ok: false,
          message: `Insufficient funds: need ${usd(cost)}, have ${usd(snapshot.cash + snapshot.creditBonus)}`,
        };
      }
    }
  } else if (input.side === "sell") {
    // Allow shorting if margin equity covers initial requirement for non-FX shorts
    if (held <= 0) {
      const shortNotional = input.qty * refPrice * conv;
      const maxShortNotional = equityForMargin * 4;
      if (shortNotional > maxShortNotional) {
        return {
          ok: false,
          message: `Short margin cap exceeded: ${usd(shortNotional)} vs max ${usd(maxShortNotional)}`,
        };
      }
    }
  }

  const baseNote =
    !isClosingOnly && !input.relaxedRisk && input.allowUnprotected && (!(hasSl || hasTrail) || !hasTp)
      ? `${input.note ? `${input.note} | ` : ""}[UNPROTECTED OVERRIDE]`
      : input.note ?? null;
  const tifTag =
    input.type !== "market" && (input.timeInForce === "DAY" || input.timeInForce === "GTD" || input.expiresAt)
      ? `[TIF:${input.timeInForce || "GTD"}${input.expiresAt && Number.isFinite(input.expiresAt) ? `|EXP:${Math.round(input.expiresAt)}` : ""}]`
      : null;
  const orderNote = tifTag ? (baseNote ? `${baseNote} | ${tifTag}` : tifTag) : baseNote;

  // Final execution-boundary kill switch check right before committing an order.
  // Internal protective exits / emergency stop-out liquidations that strictly close/reduce risk remain permitted.
  const allowDuringHalt = Boolean(input.internalProtectiveExit && isClosingOnly);
  if (!allowDuringHalt) {
    const finalBlock = await store.isTradingBlocked();
    if (finalBlock.blocked) {
      return { ok: false, message: finalBlock.reason ?? "Trading is currently blocked." };
    }
  }

  let order: Awaited<ReturnType<AppRepo["createOrder"]>>;
  try {
    order = await store.createOrder({
      accountId: input.accountId,
      symbol,
      market: detected.market,
      side: input.side,
      type: input.type,
      qty: input.qty,
      limitPrice: input.limitPrice ?? null,
      stopPrice: input.stopPrice ?? null,
      attachedStopLoss: hasSl ? (input.stopLoss as number) : null,
      attachedTakeProfit: hasTp ? (input.takeProfit as number) : null,
      attachedTrailingStopPct: hasTrail ? (input.trailingStopPct as number) : null,
      note: orderNote,
      source: input.source ?? "manual",
      actorType: input.actorType,
      actorId: input.actorId,
      internalProtectiveExit: allowDuringHalt,
    });
    await store
      .appendPaperAudit({
        accountId: input.accountId,
        symbol,
        entityType: "order",
        entityId: order.id,
        action: "order_created",
        actorType: (order.actorType as PaperActorType) ?? "user",
        actorId: order.actorId ?? store.userId ?? null,
        before: null,
        after: {
          side: order.side,
          type: order.type,
          qty: order.qty,
          limitPrice: order.limitPrice,
          stopPrice: order.stopPrice,
          attachedStopLoss: order.attachedStopLoss,
          attachedTakeProfit: order.attachedTakeProfit,
          source: order.source,
        },
        reason: order.note ?? `Order created via ${order.source}`,
      })
      .catch(() => null);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "Order rejected at execution boundary.",
    };
  }

  const attachProtective = (fillPrice: number) =>
    attachProtectiveOrdersForOrder(store, {
      accountId: input.accountId,
      orderId: order.id,
      symbol,
      side: input.side,
      qty: input.qty,
      fillPrice,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      trailingStopPct: input.trailingStopPct,
    });

  if (input.type === "stop_market" || input.type === "stop_limit") {
    const sp = input.stopPrice as number;
    const typeLabel = input.type === "stop_limit" ? "Stop-Limit" : "Stop";
    const priceDesc =
      input.type === "stop_limit"
        ? `trigger ${fmtPrice(sp, pair)} → limit ${fmtPrice(input.limitPrice as number, pair)}`
        : `trigger ${fmtPrice(sp, pair)}`;
    const msg = !clk.open
      ? `Market closed (${clk.label}): ${typeLabel} ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} (${priceDesc}) queued as pending until market reopens`
      : `${typeLabel} ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} (${priceDesc}) is pending`;
    await dispatchNotification(store, {
      category: "paper_fill",
      title: `Pending ${typeLabel}: ${input.side.toUpperCase()} ${symbol}`,
      body: `${describe(symbol, input.qty, pair)} (${priceDesc})`,
      refId: order.id,
    }).catch(() => null);
    return {
      ok: true,
      message: msg,
      orderId: order.id,
      marketClosed: !clk.open,
    };
  }

  if (input.type === "limit") {
    // Never fill limit orders when the market is closed (BUG-30)
    if (!clk.open) {
      await dispatchNotification(store, {
        category: "paper_fill",
        title: `Pending limit queued: ${input.side.toUpperCase()} ${symbol}`,
        body: `${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)} (queued while market closed)`,
        refId: order.id,
      }).catch(() => null);
      return {
        ok: true,
        message: `Market closed (${clk.label}): Limit ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)} queued as pending until market reopens`,
        orderId: order.id,
        marketClosed: true,
      };
    }
    const marketable = input.side === "buy" ? livePrice <= refPrice : livePrice >= refPrice;
    if (!marketable) {
      await dispatchNotification(store, {
        category: "paper_fill",
        title: `Pending limit placed: ${input.side.toUpperCase()} ${symbol}`,
        body: `${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)}`,
        refId: order.id,
      }).catch(() => null);
      return {
        ok: true,
        message: `Limit ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)} is pending`,
        orderId: order.id,
      };
    }
    const est = estimateSpreadAndSlippage(
      detected.market,
      input.side,
      livePrice,
      input.qty,
      quote.bid,
      quote.ask,
      brokerProfile,
      symbol,
    );
    const fillPrice =
      input.side === "buy"
        ? Math.min(est.executionPrice, refPrice)
        : Math.max(est.executionPrice, refPrice);
    const booked = await bookFill(store, order, fillPrice, {
      spreadCostUsd: est.spreadCostPerUnit * input.qty * conv,
      slippageCostUsd: est.slippagePerUnit * input.qty * conv,
    });
    if (!booked.filled) {
      return { ok: false, message: `The limit order for ${symbol} could not be filled` };
    }
    const attached = await attachProtective(fillPrice);
    if (!isClosingOnly && booked.closedQty === 0) {
      await store.markSignalTaken(symbol, input.side).catch(() => null);
    }
    const limitRealized = booked.closedRealizedUsd ?? 0;
    const pnlText =
      booked.closedQty > 0
        ? ` · Realized P&L ${limitRealized >= 0 ? "+" : "-"}$${Math.abs(limitRealized).toFixed(2)}`
        : "";
    await dispatchNotification(store, {
      category: "paper_fill",
      title: `Paper fill: ${input.side.toUpperCase()} ${symbol}`,
      body: `Filled ${describe(symbol, input.qty, pair)} @ ${fmtPrice(fillPrice, pair)}${pnlText}`,
      refId: order.id,
    }).catch(() => null);
    return {
      ok: true,
      message: `Limit ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} filled @ ${fmtPrice(fillPrice, pair)} — fee ${usd(booked.fee)} (${brokerProfile.brand})`,
      orderId: order.id,
      protectiveOrders: attached,
      warnings,
      preTradeCheck: smallAccountCheck,
      fill: { price: fillPrice, qty: input.qty, fee: booked.fee },
    };
  }

  const est = estimateSpreadAndSlippage(
    detected.market,
    input.side,
    refPrice,
    input.qty,
    quote.bid,
    quote.ask,
    brokerProfile,
    symbol,
  );
  const booked = await bookFill(store, order, est.executionPrice, {
    spreadCostUsd: est.spreadCostPerUnit * input.qty * conv,
    slippageCostUsd: est.slippagePerUnit * input.qty * conv,
  });
  if (!booked.filled) {
    return { ok: false, message: `The order for ${symbol} could not be filled` };
  }
  const attached = await attachProtective(est.executionPrice);
  if (!isClosingOnly && booked.closedQty === 0) {
    await store.markSignalTaken(symbol, input.side).catch(() => null);
  }
  const mktRealized = booked.closedRealizedUsd ?? 0;
  const pnlText =
    booked.closedQty > 0
      ? ` · Realized P&L ${mktRealized >= 0 ? "+" : "-"}$${Math.abs(mktRealized).toFixed(2)}`
      : "";
  await dispatchNotification(store, {
    category: "paper_fill",
    title: booked.closedQty > 0 ? `Position closed: ${symbol}` : `Paper fill: ${input.side.toUpperCase()} ${symbol}`,
    body: `Filled ${describe(symbol, input.qty, pair)} @ ${fmtPrice(est.executionPrice, pair)}${pnlText}`,
    refId: order.id,
  }).catch(() => null);

  return {
    ok: true,
    message: `${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} filled @ ${fmtPrice(est.executionPrice, pair)} — fee ${usd(booked.fee)} (${brokerProfile.brand})`,
    orderId: order.id,
    protectiveOrders: attached,
    warnings,
    preTradeCheck: smallAccountCheck,
    fill: { price: est.executionPrice, qty: input.qty, fee: booked.fee },
  };
}

export async function refreshLimitOrders(store: AppRepo, accountId: string): Promise<number> {
  const blocked = await store.isTradingBlocked();
  if (blocked.blocked) return 0;
  const account = await store.getAccount(accountId);
  if (!account) return 0;

  const qp = getRiskQuoteProvider();
  const brokerProfile = await getActivePaperBroker(store, accountId);
  let filled = 0;

  const nowMs = Date.now();
  for (const order of await store.listPendingLimitOrders(accountId)) {
    // Expire pending orders whose time-in-force / expiry timestamp has elapsed
    if (order.expiresAt != null && Number.isFinite(order.expiresAt) && order.expiresAt <= nowMs) {
      const expired = await store.expireOrder(order.id).catch(() => false);
      if (expired) {
        await dispatchNotification(store, {
          category: "paper_fill",
          title: `Pending order expired: ${order.side.toUpperCase()} ${order.symbol}`,
          body: `${order.type.replace("_", " ")} order (${order.timeInForce ?? "GTD"}) expired unfilled.`,
          refId: order.id,
        }).catch(() => null);
      }
      continue;
    }

    // Skip orders for closed markets (BUG-30)
    const clk = clockProvider(order.market as MarketKind);
    if (!clk.open) continue;

    let quote: Awaited<ReturnType<typeof qp>>;
    try {
      quote = await qp(order.symbol, { fresh: true });
    } catch {
      continue;
    }
    const price = quote.price;
    if (!(price > 0)) continue;

    let fillPrice: number | null = null;
    let spreadCostUsd = 0;
    let slippageCostUsd = 0;
    const convEst = await quoteCurrencyToUsd(order.symbol, price).catch(() => null);
    if (convEst == null || !Number.isFinite(convEst) || !(convEst > 0)) continue;

    if (order.type === "limit") {
      const limit = order.limitPrice ?? 0;
      if (!(limit > 0)) continue;
      if (!(order.side === "buy" ? price <= limit : price >= limit)) continue;
      const est = estimateSpreadAndSlippage(
        order.market,
        order.side,
        price,
        order.qty,
        quote.bid,
        quote.ask,
        brokerProfile,
        order.symbol,
      );
      fillPrice =
        order.side === "buy"
          ? Math.min(est.executionPrice, limit)
          : Math.max(est.executionPrice, limit);
      spreadCostUsd = est.spreadCostPerUnit * order.qty * convEst;
      slippageCostUsd = est.slippagePerUnit * order.qty * convEst;
    } else if (order.type === "stop_market") {
      const sp = order.stopPrice ?? 0;
      if (!(sp > 0)) continue;
      const triggered = order.side === "buy" ? price >= sp : price <= sp;
      if (!triggered) continue;
      const est = estimateSpreadAndSlippage(
        order.market,
        order.side,
        price,
        order.qty,
        quote.bid,
        quote.ask,
        brokerProfile,
        order.symbol,
      );
      fillPrice = est.executionPrice;
      spreadCostUsd = est.spreadCostPerUnit * order.qty * convEst;
      slippageCostUsd = est.slippagePerUnit * order.qty * convEst;
    } else if (order.type === "stop_limit") {
      const sp = order.stopPrice ?? 0;
      const lim = order.limitPrice ?? 0;
      if (!(sp > 0) || !(lim > 0)) continue;
      const triggered = order.side === "buy" ? price >= sp : price <= sp;
      if (!triggered) continue;
      const limitSatisfied = order.side === "buy" ? price <= lim : price >= lim;
      if (!limitSatisfied) {
        // Stop triggered, convert to resting limit order at limitPrice so it fills on pullback.
        const nextNote = `${order.note ? `${order.note} | ` : ""}[Stop ${sp} triggered -> active limit ${lim}]`;
        await store.updatePendingOrder(order.id, { type: "limit", note: nextNote });
        await dispatchNotification(store, {
          category: "paper_fill",
          title: `Stop-Limit triggered: ${order.side.toUpperCase()} ${order.symbol}`,
          body: `Stop ${sp} hit — resting as limit @ ${lim}`,
          refId: order.id,
        }).catch(() => null);
        continue;
      }
      const est = estimateSpreadAndSlippage(
        order.market,
        order.side,
        price,
        order.qty,
        quote.bid,
        quote.ask,
        brokerProfile,
        order.symbol,
      );
      fillPrice =
        order.side === "buy"
          ? Math.min(est.executionPrice, lim)
          : Math.max(est.executionPrice, lim);
      spreadCostUsd = est.spreadCostPerUnit * order.qty * convEst;
      slippageCostUsd = est.slippagePerUnit * order.qty * convEst;
    } else {
      continue;
    }

    if (fillPrice == null || !(fillPrice > 0)) continue;

    // Re-check global kill switch immediately before filling any pending opening order
    const preFillBlock = await store.isTradingBlocked();
    if (preFillBlock.blocked) break;

    const conv = await quoteCurrencyToUsd(order.symbol, fillPrice).catch(() => null);
    if (conv == null || !Number.isFinite(conv) || !(conv > 0)) continue;
    if (!fxPair(order.symbol) && order.side === "buy") {
      const snap = await snapshotFromAccount(
        account,
        await store.listOrders(accountId),
        [],
        brokerProfile,
      );
      const notional = fillPrice * order.qty * conv;
      const estFee = computeBrokerFeeUsd({
        profile: brokerProfile,
        symbol: order.symbol,
        isForex: false,
        qty: order.qty,
        notionalUsd: notional,
      });
      if (brokerProfile.cfdLeverage > 1) {
        if (notional / brokerProfile.cfdLeverage + estFee > snap.freeMargin) continue;
      } else if (notional + estFee > snap.cash + snap.creditBonus) {
        continue;
      }
    }
    const booked = await bookFill(store, order, fillPrice, { spreadCostUsd, slippageCostUsd });
    if (booked.filled) {
      filled++;
      if (
        order.attachedStopLoss != null ||
        order.attachedTakeProfit != null ||
        order.attachedTrailingStopPct != null
      ) {
        await attachProtectiveOrdersForOrder(store, {
          accountId,
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          qty: order.qty,
          fillPrice,
          stopLoss: order.attachedStopLoss,
          takeProfit: order.attachedTakeProfit,
          trailingStopPct: order.attachedTrailingStopPct,
        }).catch(() => null);
      }
      const typeLabel =
        order.type === "stop_market"
          ? "Stop"
          : order.type === "stop_limit"
            ? "Stop-Limit"
            : "Limit";
      await dispatchNotification(store, {
        category: "paper_fill",
        title: `Pending ${typeLabel} filled: ${order.side.toUpperCase()} ${order.symbol}`,
        body: `Filled ${order.qty} ${order.symbol} @ ${fillPrice}`,
        refId: order.id,
      }).catch(() => null);
    }
  }
  return filled;
}

export async function evaluateProtectiveOrders(
  store: AppRepo,
  accountId: string,
): Promise<{ triggered: number; stopOuts: number }> {
  const account = await store.getAccount(accountId);
  if (!account) return { triggered: 0, stopOuts: 0 };

  const active = await store.listProtectiveOrders(accountId, true);
  const qp = getRiskQuoteProvider();
  let triggered = 0;

  // Fetch current positions & live quotes once per symbol
  const orders = await store.listOrders(accountId);
  const positions = await computePositions(orders);
  const quotes = new Map<string, number>();

  for (const po of active) {
    if (!quotes.has(po.symbol)) {
      try {
        quotes.set(po.symbol, (await qp(po.symbol, { fresh: true })).price);
      } catch {
        continue;
      }
    }
  }

  for (const po of active) {
    // Re-check status in case an OCO sibling just canceled it
    const currentList = await store.listProtectiveOrders(accountId, true);
    const livePo = currentList.find((x) => x.id === po.id);
    if (!livePo || livePo.status !== "active") continue;

    const price = quotes.get(po.symbol);
    if (price == null || !(price > 0)) continue;

    const pos = positions.get(po.symbol);
    if (!pos || Math.abs(pos.qty) < 1e-9) {
      await store.updateProtectiveOrder(po.id, { status: "canceled" });
      continue;
    }

    const closingLong = po.side === "sell";
    let triggerPrice = po.triggerPrice;

    // Ratchet trailing stop if price moved favorably
    if (po.kind === "trailing_stop" && po.trailDistance && po.trailDistance > 0) {
      const hwm = po.highWaterMark ?? price;
      if (closingLong && price > hwm) {
        const nextTrigger = price - po.trailDistance;
        if (nextTrigger > triggerPrice) {
          triggerPrice = nextTrigger;
          await store.updateProtectiveOrder(po.id, {
            highWaterMark: price,
            triggerPrice: nextTrigger,
          });
        }
      } else if (!closingLong && price < hwm) {
        const nextTrigger = price + po.trailDistance;
        if (nextTrigger < triggerPrice) {
          triggerPrice = nextTrigger;
          await store.updateProtectiveOrder(po.id, {
            highWaterMark: price,
            triggerPrice: nextTrigger,
          });
        }
      }
    }

    const isSlLike =
      po.kind === "sl" || po.kind === "trailing_stop" || po.kind === "breakeven";
    const hit = isSlLike
      ? closingLong
        ? price <= triggerPrice
        : price >= triggerPrice
      : closingLong
        ? price >= triggerPrice
        : price <= triggerPrice;

    if (!hit) continue;

    const closeQty = Math.min(po.qty, Math.abs(pos.qty));
    const exitOrder = await store.createOrder({
      accountId,
      symbol: po.symbol,
      market: detectMarket(po.symbol).market,
      side: po.side,
      type: "market",
      qty: closeQty,
      limitPrice: null,
      protectiveOrderId: po.id,
      note: `Protective ${po.kind.toUpperCase()} triggered @ ${triggerPrice}`,
      source: `protective_${po.kind}`,
    });

    const conv = await quoteCurrencyToUsd(po.symbol, price, { allowStale: true }).catch(() => null);
    if (conv == null || !Number.isFinite(conv) || !(conv > 0)) continue;
    const est = estimateSpreadAndSlippage(
      detectMarket(po.symbol).market,
      po.side,
      price,
      closeQty,
      undefined,
      undefined,
      undefined,
      po.symbol,
    );
    const slSibling = currentList.find(
      (x) =>
        x.symbol === po.symbol &&
        x.status === "active" &&
        (x.kind === "sl" || x.kind === "trailing_stop" || x.kind === "breakeven"),
    );

    const res = await bookFill(store, exitOrder, est.executionPrice, {
      spreadCostUsd: est.spreadCostPerUnit * closeQty * conv,
      slippageCostUsd: est.slippagePerUnit * closeQty * conv,
      exitReason: po.kind,
      protectiveOrderId: po.id,
      stopLossForJournal: slSibling?.triggerPrice ?? triggerPrice,
      allowStaleConversion: true,
    });

    if (res.filled) {
      await store.updateProtectiveOrder(po.id, {
        status: "triggered",
        triggeredOrderId: exitOrder.id,
        triggeredAt: Date.now(),
      });
      if (po.ocoGroupId) {
        await store.cancelOcoSiblings(accountId, po.ocoGroupId, po.id);
      }
      triggered++;
      const protRealized = res.closedRealizedUsd ?? 0;
      const pnlLabel =
        res.closedQty > 0
          ? ` · Realized P&L ${protRealized >= 0 ? "+" : "-"}$${Math.abs(protRealized).toFixed(2)}`
          : "";
      await dispatchNotification(store, {
        category: "sl_tp",
        title: `${po.kind.toUpperCase()} triggered on ${po.symbol}`,
        body: `Closed ${closeQty} ${po.symbol} @ ${est.executionPrice.toFixed(4)}${pnlLabel}`,
        refId: po.id,
      }).catch(() => null);
    }
  }

  // Margin Call & Stop-Out check on leveraged positions using active broker profile thresholds
  let stopOuts = 0;
  const freshSnap = await getAccountSnapshot(store, accountId);
  if (freshSnap && freshSnap.marginLevelPct != null) {
    const stopOutPct = freshSnap.brokerProfile?.stopOutPct ?? 50;
    const marginCallPct = freshSnap.brokerProfile?.marginCallPct ?? 100;
    if (freshSnap.marginLevelPct <= stopOutPct && freshSnap.positions.length > 0) {
      const leveragedPositions = freshSnap.positions
        .filter((p) => (freshSnap.brokerProfile?.cfdLeverage ?? 1) > 1 || fxPair(p.symbol) !== null)
        .sort((a, b) => a.unrealizedPnl - b.unrealizedPnl);
      const victim = leveragedPositions[0];
      if (victim) {
        const closeSide: "buy" | "sell" = victim.qty > 0 ? "sell" : "buy";
        const closeRes = await placePaperOrder(store, {
          accountId,
          symbol: victim.symbol,
          side: closeSide,
          type: "market",
          qty: Math.abs(victim.qty),
          note: `Margin Stop-Out liquidation (margin level ${freshSnap.marginLevelPct.toFixed(1)}% <= ${stopOutPct}%)`,
          source: "stop_out",
          bypassRiskCheck: true,
          internalProtectiveExit: true,
        });
        if (closeRes.ok) {
          stopOuts++;
          await store.cancelProtectiveOrdersForSymbol(accountId, victim.symbol);
          await dispatchNotification(store, {
            category: "margin",
            force: true,
            title: `MARGIN STOP-OUT: ${victim.symbol} liquidated`,
            body: `Margin level dropped to ${freshSnap.marginLevelPct.toFixed(1)}% (<=${stopOutPct}% on ${freshSnap.brokerProfile?.name ?? "broker"}). Closed ${victim.symbol}.`,
            refId: `${accountId}:${victim.symbol}`,
          }).catch(() => null);
        }
      }
    } else if (freshSnap.marginLevelPct <= marginCallPct) {
      await dispatchNotification(store, {
        category: "margin",
        force: true,
        title: `Margin Call Warning (${freshSnap.marginLevelPct.toFixed(1)}%)`,
        body: `Account ${freshSnap.name} margin level is below ${marginCallPct}%. Reduce exposure or add funds.`,
        refId: `margin_call:${accountId}`,
      }).catch(() => null);
    }
  }

  return { triggered, stopOuts };
}

export async function navHistory(store: AppRepo, accountId: string, days = 120) {
  const account = await store.getAccount(accountId);
  if (!account) return [];
  const filled = (await store.listOrders(accountId))
    .filter((o) => o.status === "filled" && o.filledPrice != null)
    .sort(byFillTime);
  const createdDate = new Date(account.createdAt).toISOString().slice(0, 10);
  const symbols = [...new Set(filled.map((o) => o.symbol))];
  const priceSeries = new Map<string, Map<string, number>>();

  await Promise.allSettled(
    symbols.map(async (symbol) => {
      const m = new Map<string, number>();
      try {
        for (const b of (await historyProvider(symbol, { days })).bars) {
          m.set(b.date.slice(0, 10), b.close);
        }
      } catch {
        // ignore missing symbol history
      }
      priceSeries.set(symbol, m);
    }),
  );

  const priceAt = (symbol: string, date: string): number | null => {
    const m = priceSeries.get(symbol);
    if (!m?.size) return null;
    if (m.get(date) != null) return m.get(date) ?? null;
    let best: number | null = null;
    let bestDate = "";
    for (const [d, p] of m) {
      if (d < date && d > bestDate) {
        bestDate = d;
        best = p;
      }
    }
    return best;
  };

  const fixed = new Map<string, number | null>();
  for (const symbol of symbols) {
    const pair = fxPair(symbol);
    if (!pair || (pair.base !== "USD" && pair.quote !== "USD")) {
      const rate = await quoteCurrencyToUsd(symbol, 1, { allowStale: true }).catch(() => null);
      fixed.set(symbol, rate != null && Number.isFinite(rate) && rate > 0 ? rate : null);
    }
  }

  const convAt = (symbol: string, price: number): number | null => {
    const pair = fxPair(symbol);
    if (!pair) return fixed.get(symbol) ?? null;
    if (pair.quote === "USD") return 1;
    if (pair.base === "USD") return price > 0 ? 1 / price : null;
    return fixed.get(symbol) ?? null;
  };

  const allDates = new Set<string>();
  for (const m of priceSeries.values()) {
    for (const d of m.keys()) allDates.add(d);
  }
  const dates = [...allDates].sort().filter((d) => d >= createdDate).slice(-days);
  if (!dates.length) dates.push(createdDate);

  const out: Array<{ date: string; nav: number; incomplete?: boolean }> = [];
  const positions = new Map<string, PositionAccumulator>();
  let next = 0;

  for (const date of dates) {
    let dayIncomplete = false;
    while (
      next < filled.length &&
      new Date(filled[next].filledAt ?? filled[next].createdAt)
        .toISOString()
        .slice(0, 10) <= date
    ) {
      const o = filled[next++];
      const pos = positions.get(o.symbol) ?? emptyPosition();
      positions.set(o.symbol, pos);
      const conv = pos.valuationIncomplete ? null : convAt(o.symbol, o.filledPrice as number);
      if (conv == null || pos.valuationIncomplete) {
        pos.valuationIncomplete = true;
        dayIncomplete = true;
        applyNativeQuantityOnly(
          pos,
          o.side,
          o.filledQty ?? o.qty,
          o.filledPrice as number,
          o.filledAt ?? o.createdAt,
        );
        continue;
      }
      applyFill(
        pos,
        o.side,
        o.filledQty ?? o.qty,
        o.filledPrice as number,
        o.fee,
        conv,
        fxPair(o.symbol) !== null,
        o.filledAt ?? o.createdAt,
        o.feeCurrency === "USD",
      );
    }
    let nav = account.startingCash;
    for (const [symbol, pos] of positions) {
      if (!pos.valuationIncomplete) {
        nav += pos.cashflow;
      } else {
        dayIncomplete = true;
      }
      if (!pos.qty) continue;
      const price = priceAt(symbol, date) ?? pos.avgPrice;
      const conv = convAt(symbol, price);
      if (conv == null || pos.valuationIncomplete) {
        dayIncomplete = true;
        continue;
      }
      const isMargined = fxPair(symbol) !== null || pos.qty < 0;
      nav += isMargined ? pos.qty * (price - pos.avgPrice) * conv : pos.qty * price * conv;
    }
    out.push(dayIncomplete ? { date, nav, incomplete: true } : { date, nav });
  }
  return out;
}

const usd = (v: number) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD`;

function fmtPrice(price: number, pair: { base: string; quote: string } | null): string {
  if (pair) return price.toFixed(pair.quote === "JPY" ? 3 : 5);
  return price >= 1000 ? price.toFixed(2) : price >= 1 ? price.toFixed(4) : price.toFixed(6);
}

function describe(
  symbol: string,
  qty: number,
  pair: { base: string; quote: string } | null,
): string {
  if (!pair) return `${qty} ${symbol}`;
  const lots = qty / 100_000;
  return `${lots.toFixed(2).replace(/\.?0+$/, "")} ${lots === 1 ? "lot" : "lots"} ${symbol} (${qty.toLocaleString("en-US")} units)`;
}

/**
 * Forensically inspects all database evidence for an open (or historical) position on a symbol:
 * - Current position snapshot & floating P/L reconciliation self-check
 * - Every underlying paper_orders row (including immutable original_filled_price vs current filled_price)
 * - Active protective SL/TP triggers
 * - Complete paper_audit_log timeline
 */
export async function inspectPositionEvidence(
  store: AppRepo,
  accountId: string,
  rawSymbol: string,
) {
  const canonical = detectMarket(rawSymbol).canonical;
  const account = await store.getAccount(accountId);
  if (!account) throw new Error("Account not found.");
  const [orders, protective, audit] = await Promise.all([
    store.listOrders(accountId),
    store.listProtectiveOrders(accountId, false),
    store.listPaperAudit(accountId, { symbol: canonical, limit: 200 }),
  ]);
  const brokerProfile = await getActivePaperBroker(store, accountId);
  const snapshot = await snapshotFromAccount(account, orders, protective, brokerProfile);
  const position = snapshot.positions.find((p) => p.symbol === canonical) ?? null;
  const symbolOrders = orders.filter(
    (o) => detectMarket(o.symbol).canonical === canonical,
  );
  const symbolProtective = protective.filter(
    (p) => detectMarket(p.symbol).canonical === canonical,
  );
  return {
    accountId,
    accountName: account.name,
    symbol: canonical,
    position,
    orders: symbolOrders,
    protectiveOrders: symbolProtective,
    auditLog: audit,
  };
}

/**
 * Audited user repair path for restoring/correcting an open position's entry price.
 * Preserves original_filled_price permanently, advances entry_edited_at with mandatory reason,
 * updates only the active open lot's filled order(s), and appends paper_audit_log entries.
 */
export async function repairPositionEntry(
  store: AppRepo,
  input: {
    accountId: string;
    symbol: string;
    newEntryPrice: number;
    reason: string;
    actorType?: PaperActorType;
    actorId?: string | null;
    orderId?: string | null;
  },
) {
  const canonical = detectMarket(input.symbol).canonical;
  const cleanReason = String(input.reason ?? "").trim();
  if (!cleanReason) {
    throw new Error("A non-empty audit reason is required to repair an entry price.");
  }
  if (!Number.isFinite(input.newEntryPrice) || input.newEntryPrice <= 0) {
    throw new Error("New entry price must be a positive finite number.");
  }
  const account = await store.getAccount(input.accountId);
  if (!account) throw new Error("Account not found.");
  const orders = await store.listOrders(input.accountId);
  const { positions } = await computePositionsDetailed(orders);
  const pos = positions.get(canonical);
  if (!pos || Math.abs(pos.qty) < 1e-9) {
    throw new Error(`No open position found for ${canonical} on this account.`);
  }

  const targetOrderIds = input.orderId
    ? [input.orderId]
    : pos.openFillOrderIds.length > 0
      ? pos.openFillOrderIds
      : orders
          .filter(
            (o) =>
              o.status === "filled" &&
              detectMarket(o.symbol).canonical === canonical,
          )
          .slice(-1)
          .map((o) => o.id);

  if (targetOrderIds.length === 0) {
    throw new Error(`No filled order found to repair for ${canonical}.`);
  }

  const repairedOrders = [];
  for (const oid of targetOrderIds) {
    const updated = await store.repairFilledOrderEntry({
      orderId: oid,
      newFilledPrice: input.newEntryPrice,
      reason: cleanReason,
      actorType: input.actorType ?? "user",
      actorId: input.actorId ?? store.userId ?? null,
    });
    if (updated) repairedOrders.push(updated);
  }

  const snapshot = await getAccountSnapshot(store, input.accountId);
  const evidence = await inspectPositionEvidence(store, input.accountId, canonical);
  return {
    ok: true,
    repairedOrderIds: repairedOrders.map((o) => o.id),
    repairedOrders,
    snapshot,
    evidence,
  };
}
