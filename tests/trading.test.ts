import test from "node:test";
import assert from "node:assert/strict";
import { runBacktest } from "../server/backtest/engine.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { computeJournalAnalytics, dedupeJournalEntries } from "../server/journal/coach.ts";
import { buildSystemPromptForIntent, classifyChatIntent } from "../server/agent/agent.ts";
import { extractNotificationTradeSetup } from "../server/alerts/service.ts";
import { detectMarket, toBinanceSymbol } from "../server/market/detect.ts";
import { searchSymbols } from "../server/market/search.ts";
import { getMarketSessionSummary, marketClock } from "../server/market/time.ts";
import { createRepo } from "../server/repo.ts";
import {
  buildRiskDashboard,
  calculatePositionSize,
  checkPreTradeRisk,
  pipSizeForSymbol,
  setRiskQuoteProvider,
} from "../server/risk/manager.ts";
import { COST_MODEL_BY_MARKET } from "../server/signals/costs.ts";
import {
  analyzeSymbol,
  applyLiveQuoteGuard,
  attachPattern5yConfirmation,
  computeRealisticLevels,
  deriveGradeAndQuality,
  type SignalCandidate,
} from "../server/signals/engine.ts";
import {
  computeHistoricalPatternAnalysis,
  deriveCoherentBias,
  evaluateFreshnessGate,
  evaluatePatternAgreement,
  formatProjectionPct,
  FRESHNESS_STALE_LIMIT_SEC,
  PATTERN_5Y_GATE_VERSION,
  PATTERN_CACHE_TTL_SEC,
  PATTERN_MIN_PROJECTION_PCT,
  roundProjectionPct,
  type Pattern5yVerdict,
} from "../server/signals/pattern-analog.ts";
import { evaluatePatternAgreementClient, formatProjectionPctClient } from "../src/components/Pattern5yBadge.tsx";
import { computeSignalStats, evaluatePath, runTaskNow } from "../server/signals/outcomes.ts";
import {
  evaluateProtectiveOrders,
  getAccountSnapshot,
  getActivePaperBroker,
  placePaperOrder,
  refreshLimitOrders,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import { runWithModelFailover } from "../server/gemini.ts";
import { stripTrailingFlatBars } from "../server/market/gateway.ts";
import { formatFriendlyAgentError } from "../server/app.ts";
import { resolveUniverseSymbols } from "../server/signals/universe.ts";
import {
  computeDefaultOrderSize,
  computeOrderCostBreakdown,
  DRAFT_TTL_MS,
  evaluateOrderReadiness,
  fmtInputPrice,
  fmtInputQty,
  formatDisplaySymbol,
  parsePersistedTicketState,
  validateRiskPct,
  validateTicketFields,
} from "../src/lib/ticket.ts";
import type { CandleBar, MarketKind, RiskLimits } from "../server/types.ts";

const OPEN_CLOCK = (market: MarketKind) => ({
  market,
  open: true,
  phase: "open" as const,
  label: "Test open session",
  localTime: "12:00",
  timezone: "UTC",
});
const CLOSED_CLOCK = (market: MarketKind) => ({
  market,
  open: false,
  phase: "closed" as const,
  label: "Weekend closed",
  localTime: "12:00",
  timezone: "UTC",
});

function makeSyntheticBars(
  count: number,
  opts: { startPrice?: number; trendPerBar?: number; amplitude?: number; startTs?: number } = {},
): CandleBar[] {
  const start = opts.startPrice ?? 100;
  const trend = opts.trendPerBar ?? 0.25;
  const amp = opts.amplitude ?? 2.2;
  const startTs = opts.startTs ?? Date.UTC(2025, 0, 1);
  const bars: CandleBar[] = [];
  let prevClose = start;
  for (let i = 0; i < count; i++) {
    const cyc = Math.sin(i / 4.5) * amp;
    const close = Math.max(2, start + i * trend + cyc);
    const open = prevClose;
    const high = Math.max(open, close) + 0.6;
    const low = Math.min(open, close) - 0.6;
    const ts = startTs + i * 3_600_000;
    bars.push({
      date: new Date(ts).toISOString(),
      ts,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: 100_000 + (i % 7) * 5_000,
    });
    prevClose = close;
  }
  return bars;
}

test("FX and cross-currency pip valuation & position sizing", async () => {
  setRiskQuoteProvider(async (symbol) => {
    const s = symbol.toUpperCase();
    if (s === "GBPUSD=X") return { price: 1.25, currency: "USD" };
    if (s === "USDJPY=X") return { price: 150.0, currency: "JPY" };
    return { price: 1.1, currency: "USD" };
  });

  assert.equal(pipSizeForSymbol("EURUSD=X"), 0.0001);
  assert.equal(pipSizeForSymbol("USDJPY=X"), 0.01);

  // EURUSD: $10/pip per standard lot. 1% of $100k = $1,000. 50 pips stop -> 2.00 lots = 200,000 units
  const eurusd = await calculatePositionSize({
    symbol: "EURUSD=X",
    entry: 1.1000,
    stopLoss: 1.0950,
    takeProfit: 1.1100,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(eurusd.isForex, true);
  assert.equal(eurusd.pipsToStop, 50);
  assert.equal(eurusd.pipValueUsdPerLot, 10);
  assert.equal(eurusd.lots, 2);
  assert.equal(eurusd.qty, 200_000);
  assert.equal(eurusd.rrRatio, 2);

  // EURGBP cross pair converted via GBPUSD=1.25 -> pip value/lot = $12.50
  const eurgbp = await calculatePositionSize({
    symbol: "EURGBP=X",
    entry: 0.8550,
    stopLoss: 0.8510,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(eurgbp.pipValueUsdPerLot, 12.5);
  assert.equal(eurgbp.pipsToStop, 40);
  assert.equal(eurgbp.lots, 2);
});

test("pre-trade risk limits gate oversized risk, max positions, daily loss, and symbol concentration (BUG-08/24)", () => {
  const limits: RiskLimits = {
    userId: "u1",
    maxRiskPerTradePct: 1.5,
    maxDailyLossPct: 4.0,
    maxDrawdownPct: 12.0,
    maxOpenPositions: 2,
    maxLeverage: 10,
    maxSymbolExposurePct: 40,
    blockDuringHighImpactNews: true,
    updatedAt: Date.now(),
  };

  const baseSnap = {
    id: "acc_1",
    name: "Sim",
    startingCash: 100_000,
    realizedPnl: 0,
    nav: 100_000,
    cash: 100_000,
    forexNotional: 0,
    positions: [
      { symbol: "AAPL", market: "us", qty: 100, avgCost: 100, lastPrice: 100, marketValue: 10_000, unrealizedPnl: 0 },
      { symbol: "MSFT", market: "us", qty: 100, avgCost: 100, lastPrice: 100, marketValue: 10_000, unrealizedPnl: 0 },
    ],
  };

  // Max open positions reached (2) when trying to open 3rd symbol
  const posLimit = checkPreTradeRisk({
    limits,
    snapshot: baseSnap,
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
    symbol: "NVDA",
    side: "buy",
    qty: 10,
    price: 100,
    convToUsd: 1,
    stopLoss: 98,
  });
  assert.equal(posLimit.allowed, false);
  assert.match(posLimit.reasons.join(" "), /open positions/i);

  // Excessive per-trade risk (>1.5% of $100k = $1,500)
  const riskBreach = checkPreTradeRisk({
    limits,
    snapshot: { ...baseSnap, positions: [] },
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
    symbol: "NVDA",
    side: "buy",
    qty: 100,
    price: 100,
    convToUsd: 1,
    stopLoss: 70, // $3,000 risk = 3%
  });
  assert.equal(riskBreach.allowed, false);
  assert.match(riskBreach.reasons.join(" "), /risk per trade/i);

  // Daily loss breached (-5% vs 4% limit)
  const dailyLoss = checkPreTradeRisk({
    limits,
    snapshot: { ...baseSnap, positions: [] },
    todayRealizedPnlUsd: -5000,
    peakNavUsd: 100_000,
    symbol: "NVDA",
    side: "buy",
    qty: 10,
    price: 100,
    convToUsd: 1,
    stopLoss: 99,
  });
  assert.equal(dailyLoss.allowed, false);
  assert.match(dailyLoss.reasons.join(" "), /daily loss/i);

  // BUG-08 / BUG-24: Symbol concentration blocks FX & non-FX orders exceeding maxSymbolExposurePct (40%)
  const concFx = checkPreTradeRisk({
    limits,
    snapshot: { ...baseSnap, positions: [] },
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
    symbol: "EURUSD=X",
    side: "buy",
    qty: 50_000, // $55,000 notional = 55% > 40%
    price: 1.1,
    convToUsd: 1,
    stopLoss: 1.095,
  });
  assert.equal(concFx.allowed, false);
  assert.match(concFx.reasons.join(" "), /exposure|concentration/i);

  const dash = buildRiskDashboard({
    accounts: [
      {
        ...baseSnap,
        forexNotional: 100_000,
        positions: [
          {
            symbol: "EURUSD=X",
            market: "forex",
            qty: 90_000,
            avgCost: 1.1,
            lastPrice: 1.1,
            marketValue: 99_000,
            unrealizedPnl: 0,
          },
        ],
      },
    ],
    limits,
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
  });
  assert.equal(dash.symbolExposure[0].breached, true);
  assert.ok(dash.breaches.some((b) => /concentration/i.test(b)));
});

test("paper engine supports spread/slippage, SL/TP/trailing OCO, margin stop-out, and auto-journals closed trades", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_1");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 20,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let liveAapl = 100;
  let liveEur = 1.1;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => {
      if (symbol.includes("EUR")) {
        return { symbol, market: "forex", price: liveEur, currency: "USD", source: "mock" };
      }
      return { symbol, market: "us", price: liveAapl, currency: "USD", source: "mock" };
    },
  });

  try {
    const acc = await repo.createAccount({ name: "Sim", baseCurrency: "USD", startingCash: 100_000 });

    // Place equity buy with SL and TP (creates OCO protective orders)
    const entry = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: 100,
      stopLoss: 95,
      takeProfit: 110,
    });
    assert.equal(entry.ok, true);

    let snap = await getAccountSnapshot(repo, acc.id);
    assert.equal(snap?.positions.length, 1);
    assert.equal(snap?.protectiveOrders.length, 2);

    // Move AAPL above TP -> TP triggers, cancels OCO SL, closes position, logs to Trade Journal
    liveAapl = 111;
    const protRes = await evaluateProtectiveOrders(repo, acc.id);
    assert.equal(protRes.triggered, 1);

    snap = await getAccountSnapshot(repo, acc.id);
    assert.equal(snap?.positions.length, 0);
    assert.equal(snap?.protectiveOrders.length, 0);
    assert.ok((snap?.realizedPnl ?? 0) > 800);

    const journal = await repo.listJournal(20);
    assert.equal(journal.length, 1);
    assert.equal(journal[0].symbol, "AAPL");
    // BUG-18: journal stores gross, fees, and net = gross - fees
    assert.ok(journal[0].grossPnlUsd != null && journal[0].feesUsd != null);
    assert.ok(Math.abs((journal[0].grossPnlUsd! - journal[0].feesUsd!) - journal[0].pnlUsd!) < 0.02);
    assert.ok((journal[0].pnlUsd ?? 0) > 800);
    const analytics = computeJournalAnalytics(journal);
    assert.equal(analytics.wins, 1);
    assert.equal(analytics.winRatePct, 100);

    // Margin stop-out test on leveraged FX trade (synthetic bypass to construct 15x stress scenario)
    const fxAcc = await repo.createAccount({ name: "FX", baseCurrency: "USD", startingCash: 10_000 });
    liveEur = 1.0;
    const fxOrder = await placePaperOrder(repo, {
      accountId: fxAcc.id,
      symbol: "EURUSD=X",
      side: "buy",
      type: "market",
      qty: 150_000, // $150k notional -> $7,500 margin used @ 20x
      allowUnprotected: true,
      bypassRiskCheck: true,
    });
    assert.equal(fxOrder.ok, true);

    // Drop EURUSD so equity falls below 50% of $7,500 ($3,750) -> loss ~$6,500 -> equity ~$3,500
    liveEur = 0.955;
    const stopOutCheck = await evaluateProtectiveOrders(repo, fxAcc.id);
    assert.equal(stopOutCheck.stopOuts, 1);
    const fxAfter = await getAccountSnapshot(repo, fxAcc.id);
    assert.equal(fxAfter?.positions.length, 0);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("BUG-06 & BUG-33: short-sale accounting keeps cash accurate, reserves margin, and reconciles round-trip", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_short");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 10,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let price = 100;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => ({ symbol, market: "us", price, currency: "USD", source: "mock" }),
  });

  try {
    const acc = await repo.createAccount({ name: "ShortAcct", baseCurrency: "USD", startingCash: 10_000 });
    const shortRes = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "NVDA",
      side: "sell",
      type: "market",
      qty: 50, // $5,000 short notional
      stopLoss: 110,
      takeProfit: 90,
    });
    assert.equal(shortRes.ok, true);

    const openSnap = await getAccountSnapshot(repo, acc.id);
    assert.ok(openSnap);
    const totalUnreal = openSnap.positions.reduce((s, p) => s + p.unrealizedPnl, 0);
    // Short sale must NOT inflate cash above startingCash ($10,000)
    assert.ok(openSnap.cash <= 10_000);
    assert.ok(openSnap.cash > 9_990);
    assert.ok(Math.abs(openSnap.nav - (openSnap.cash + totalUnreal)) < 0.05);
    assert.ok(openSnap.marginUsed > 2400 && openSnap.marginUsed < 2600);
    assert.ok(openSnap.marginLevelPct != null && openSnap.marginLevelPct > 300);

    // Price moves in favor (100 -> 90) -> cover short
    price = 90;
    const coverRes = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "NVDA",
      side: "buy",
      type: "market",
      qty: 50,
    });
    assert.equal(coverRes.ok, true);

    const closedSnap = await getAccountSnapshot(repo, acc.id);
    assert.ok(closedSnap);
    assert.equal(closedSnap.positions.length, 0);
    // BUG-07: closing manually must cancel remaining active SL/TP protective orders
    assert.equal(closedSnap.protectiveOrders.length, 0);
    // Cash and NAV reconcile to startingCash + realizedPnl - fees (~$10,495)
    assert.ok(Math.abs(closedSnap.nav - closedSnap.cash) < 0.02);
    assert.ok(closedSnap.nav > 10_480 && closedSnap.nav < 10_510);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("BUG-09, BUG-26, BUG-30, BUG-32: mandatory SL/TP, USD-normalized FX fees, closed-market blocking, and limit-order attached SL/TP", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_prot");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 20,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let liveEurJpy = 160.0;
  let liveUsdJpy = 150.0;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => {
      if (symbol === "USDJPY=X") {
        return { symbol, market: "forex", price: liveUsdJpy, currency: "JPY", source: "mock" };
      }
      if (symbol === "JPYUSD=X") {
        return { symbol, market: "forex", price: 1 / liveUsdJpy, currency: "USD", source: "mock" };
      }
      return { symbol, market: "forex", price: liveEurJpy, currency: "JPY", source: "mock" };
    },
  });

  try {
    const acc = await repo.createAccount({ name: "FXProt", baseCurrency: "USD", startingCash: 100_000 });

    // BUG-09: Opening without SL/TP is rejected unless allowUnprotected=true
    const missingProt = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURJPY=X",
      side: "buy",
      type: "market",
      qty: 10_000,
    });
    assert.equal(missingProt.ok, false);
    assert.match(missingProt.message, /stop-?loss|take-?profit|protective/i);

    // BUG-09: Inverted SL/TP geometry (SL above entry for BUY) is rejected
    const badGeom = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURJPY=X",
      side: "buy",
      type: "market",
      qty: 10_000,
      stopLoss: 162.0,
      takeProfit: 165.0,
    });
    assert.equal(badGeom.ok, false);
    assert.match(badGeom.message, /below/i);

    // BUG-26: EURJPY fee must be stored in USD (~$2.13), NOT JPY (~¥320)
    const fxFill = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURJPY=X",
      side: "buy",
      type: "market",
      qty: 10_000,
      stopLoss: 158.0,
      takeProfit: 164.0,
    });
    assert.equal(fxFill.ok, true);
    const orders = await repo.listOrders(acc.id);
    assert.equal(orders[0].feeCurrency, "USD");
    assert.ok(orders[0].fee > 0.5 && orders[0].fee < 10, `expected USD fee ~$2.13, got ${orders[0].fee}`);

    // BUG-30: Closed market blocks market orders and keeps marketable limit orders pending
    setPaperProviders({ clock: CLOSED_CLOCK });
    const closedMkt = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURJPY=X",
      side: "buy",
      type: "market",
      qty: 10_000,
      stopLoss: 158.0,
      takeProfit: 164.0,
    });
    assert.equal(closedMkt.ok, false);
    assert.match(closedMkt.message, /closed/i);

    // Marketable BUY limit @ 161 (above live 160) stays pending when market is closed
    const closedLim = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURJPY=X",
      side: "buy",
      type: "limit",
      qty: 10_000,
      limitPrice: 161.0,
      stopLoss: 159.0,
      takeProfit: 165.0,
    });
    assert.equal(closedLim.ok, true);
    assert.equal(await refreshLimitOrders(repo, acc.id), 0);

    // BUG-32: Once market reopens and limit fills, persisted attached SL/TP create active OCO orders
    setPaperProviders({ clock: OPEN_CLOCK });
    const filledCount = await refreshLimitOrders(repo, acc.id);
    assert.equal(filledCount, 1);
    const activeProt = await repo.listProtectiveOrders(acc.id, true);
    assert.ok(activeProt.some((p) => p.parentOrderId === closedLim.orderId && p.kind === "sl"));
    assert.ok(activeProt.some((p) => p.parentOrderId === closedLim.orderId && p.kind === "tp"));
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("BUG-01, BUG-05, BUG-12: signal engine blocks divergent quotes, enforces grade/edge coherence, and deduplicates open signals", async () => {
  const bars = makeSyntheticBars(260, { startPrice: 100, trendPerBar: 0.3, amplitude: 1.4 });
  const now = new Date(bars[bars.length - 1].ts! + 60_000);
  const lastClose = bars[bars.length - 1].close;

  // BUG-01: Quote diverging >8% from confirmed bar close or marked divergent must not emit a tradeable signal
  const divergentSig = await analyzeSymbol("BTC-USDT", {
    timeframe: "1h",
    now,
    history: {
      symbol: "BTC-USDT",
      market: "crypto",
      bars,
      currency: "USD",
      source: "mock",
      lagSec: 5,
    },
    quote: {
      symbol: "BTC-USDT",
      market: "crypto",
      price: lastClose * 2.1,
      currency: "USD",
      source: "mock",
      lagSec: 2,
      changePct: 110,
    },
    verify: { status: "divergent", freshSources: 1, spreadPct: 105 },
    pooled: new Map(),
    includeSentiment: false,
  });
  assert.ok(divergentSig !== null);
  assert.equal(divergentSig.direction, "neutral");
  assert.equal(divergentSig.grade, "D");
  assert.equal(divergentSig.qualityScore, 0);
  assert.equal(divergentSig.dataQuality.status, "divergent");
  assert.ok(Boolean(divergentSig.dataQuality.blockedBy));

  // Normal verified signal
  const sig = await analyzeSymbol("BTC-USDT", {
    timeframe: "1h",
    now,
    history: {
      symbol: "BTC-USDT",
      market: "crypto",
      bars,
      currency: "USD",
      source: "mock",
      lagSec: 5,
    },
    quote: {
      symbol: "BTC-USDT",
      market: "crypto",
      price: lastClose,
      currency: "USD",
      source: "mock",
      lagSec: 2,
      changePct: 1.2,
    },
    verify: { status: "verified", freshSources: 2, spreadPct: 0.05 },
    pooled: new Map(),
    includeSentiment: false,
  });

  assert.ok(sig !== null);
  assert.ok(typeof sig.qualityScore === "number" && sig.qualityScore >= 0 && sig.qualityScore <= 100);
  assert.ok(["trending_bull", "trending_bear", "ranging", "volatile", "breakout"].includes(sig.regime));
  // BUG-05: Grade/Quality/Edge monotonic coherence
  if (sig.grade === "A") {
    assert.ok(sig.qualityScore >= 75 && (sig.edgeR ?? 0) >= 0.05);
  }
  if (sig.edgeR != null && sig.edgeR < 0) {
    assert.ok(sig.grade === "C" || sig.grade === "D");
  }

  // BUG-12: insertSignal deduplicates open signals with same symbol/tf/direction/setup
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_sig");
  try {
    const first = await repo.insertSignal({ cand: sig, source: "manual" });
    const second = await repo.insertSignal({ cand: sig, source: "manual" });
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.id, first.id);
    assert.equal(await repo.countOpenSignals(), 1);
  } finally {
    db.close();
  }
});

test("BUG-19, BUG-20, BUG-21: backtest engine uses shared cost model, $10k default capital, reports open trades, and zero look-ahead", () => {
  const bars = makeSyntheticBars(320, { startPrice: 50, trendPerBar: 0.18, amplitude: 3.5 });
  const result = runBacktest(bars, "macd_cross", {
    allowShorts: true,
    stopLossPct: 4,
    takeProfitPct: 9,
    timeframe: "1d",
    market: "us",
  });

  assert.equal(result.metrics.initialCapital, 10_000);
  assert.equal(result.executionModel.lookAheadFree, true);
  assert.equal(result.executionModel.feeBps, COST_MODEL_BY_MARKET.us.feeBps);
  assert.equal(typeof result.metrics.openTradeCount, "number");
  assert.equal(typeof result.metrics.openUnrealizedPnl, "number");
  assert.equal(result.equity.length, bars.length - 1);
  assert.ok(result.inSample !== null);
  assert.ok(result.outOfSample !== null);
  assert.ok(result.walkForward.length >= 1);
  assert.ok(result.sensitivity.length >= 3);
  if (result.trades.length >= 3) {
    assert.ok(result.monteCarlo !== null);
    assert.equal(result.monteCarlo?.runs, 200);
  }
});

test("Bug 1 & Bug 5: GOLD resolves to GC=F, stale/drifted quotes are marked stale & untradeable, and negative edge never gets Grade A/B", async () => {
  const gold = detectMarket("GOLD");
  assert.equal(gold.canonical, "GC=F");
  assert.equal(gold.market, "global");

  const barrick = detectMarket("GOLD:US");
  assert.equal(barrick.market, "us");

  // Bug 5: deterministic grade/quality mapping — negative edge is NEVER A or B
  const negEdge = deriveGradeAndQuality({ rawQualityScore: 82, edgeR: -0.14 });
  assert.ok(negEdge.grade === "C" || negEdge.grade === "D");
  assert.ok(negEdge.qualityScore <= 59);

  const q58Neg = deriveGradeAndQuality({ rawQualityScore: 58, edgeR: -0.14 });
  assert.equal(q58Neg.grade, "C");

  const strongPos = deriveGradeAndQuality({ rawQualityScore: 82, edgeR: 0.25, costR: 0.05 });
  assert.equal(strongPos.grade, "A");

  // Bug 1: stale quote in analyzeSymbol marks candidate stale & untradeable Grade D
  const bars = makeSyntheticBars(240, { startPrice: 200, trendPerBar: 0.2, amplitude: 1.5 });
  const lastClose = bars[bars.length - 1].close;
  const staleSig = await analyzeSymbol("MSFT", {
    timeframe: "1h",
    now: new Date(bars[bars.length - 1].ts! + 60_000),
    history: {
      symbol: "MSFT",
      market: "us",
      bars,
      currency: "USD",
      source: "mock",
      lagSec: 10,
    },
    quote: {
      symbol: "MSFT",
      market: "us",
      price: lastClose,
      currency: "USD",
      source: "history-bar-close",
      lagSec: 600,
      stale: true,
      staleReason: "Live quote unavailable; fell back to bar close",
    },
    verify: { status: "unverified", freshSources: 0, spreadPct: null },
    pooled: new Map(),
    includeSentiment: false,
  });
  assert.ok(staleSig !== null);
  assert.equal(staleSig.dataQuality.stale, true);
  assert.ok(Boolean(staleSig.dataQuality.blockedBy));
  assert.equal(staleSig.grade, "D");

  // Bug 1: applyLiveQuoteGuard catches >1.5% drift between cached signal entry and live quote
  const guarded = applyLiveQuoteGuard(
    {
      symbol: "MSFT",
      entry: 485.89,
      price: 485.89,
      grade: "B",
      qualityScore: 68,
      edgeR: 0.22,
      costR: 0.05,
    },
    {
      symbol: "MSFT",
      market: "us",
      price: 439.91,
      currency: "USD",
      source: "yahoo",
      asOf: new Date().toISOString(),
    },
  );
  assert.equal(guarded.dataQuality?.stale, true);
  assert.equal(guarded.grade, "D");
  assert.ok((guarded.driftPct ?? 0) > 1.5);
});

test("Bug 2 & Bug 9: paper positions survive restart unchanged, and realized P&L reconciles with Trade Journal", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo1 = createRepo(db, "user_persist");
  await repo1.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 10,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let price = 100;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => ({ symbol, market: "crypto", price, currency: "USD", source: "mock" }),
  });

  try {
    const acc = await repo1.createAccount({ name: "PersistAcct", baseCurrency: "USD", startingCash: 10_000 });
    const open = await placePaperOrder(repo1, {
      accountId: acc.id,
      symbol: "LINK-USDT",
      side: "buy",
      type: "market",
      qty: 22.957,
      stopLoss: 90,
      takeProfit: 120,
    });
    assert.equal(open.ok, true);

    const beforeRestart = await getAccountSnapshot(repo1, acc.id);
    assert.ok(beforeRestart);
    // Bug 9: opening fee must NOT make realizedPnl negative while trade is still open
    assert.equal(beforeRestart.realizedPnl, 0);
    assert.ok((beforeRestart.openEntryFeesUsd ?? 0) > 0);

    // Bug 2: simulate restart by creating a fresh repo on the same database
    const repo2 = createRepo(db, "user_persist");
    const afterRestart = await getAccountSnapshot(repo2, acc.id);
    assert.ok(afterRestart);
    assert.equal(afterRestart.positions.length, 1);
    assert.equal(afterRestart.positions[0].qty, beforeRestart.positions[0].qty);
    assert.equal(afterRestart.positions[0].avgCost, beforeRestart.positions[0].avgCost);
    assert.equal(afterRestart.cash, beforeRestart.cash);
    assert.equal(afterRestart.protectiveOrders.length, beforeRestart.protectiveOrders.length);

    // Close the position and confirm account.realizedPnl === sum(journal.pnlUsd)
    price = 110;
    const close = await placePaperOrder(repo2, {
      accountId: acc.id,
      symbol: "LINK-USDT",
      side: "sell",
      type: "market",
      qty: 22.957,
    });
    assert.equal(close.ok, true);

    const closedSnap = await getAccountSnapshot(repo2, acc.id);
    const journal = await repo2.listJournal(20);
    assert.equal(journal.length, 1);
    const sumJournalNet = journal.reduce((s, j) => s + (j.pnlUsd ?? 0), 0);
    assert.ok(
      Math.abs((closedSnap?.realizedPnl ?? 0) - sumJournalNet) < 0.05,
      `realizedPnl ${closedSnap?.realizedPnl} should match journal net ${sumJournalNet}`,
    );
    assert.ok(
      Math.abs((closedSnap?.nav ?? 0) - (10_000 + (closedSnap?.realizedPnl ?? 0))) < 0.05,
      `NAV ${closedSnap?.nav} should reconcile to startingCash + realizedPnl`,
    );
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("Bug 6: bar-0 gap beyond TP expires instead of fake win, open signals deduplicate across setups, and ledger stats reconcile", async () => {
  const startTs = Date.UTC(2026, 0, 1, 12, 0, 0);
  const bars: CandleBar[] = [
    {
      date: new Date(startTs).toISOString(),
      ts: startTs,
      open: 115, // opens already above TP=110
      high: 116,
      low: 114,
      close: 115.5,
      volume: 1000,
    },
  ];
  const res = evaluatePath(
    {
      signalTs: startTs,
      createdAt: startTs,
      direction: "buy",
      stopLoss: 95,
      takeProfit: 110,
      market: "us",
      timeframe: "1h",
    },
    bars,
    "15m",
    startTs + 3_600_000,
  );
  assert.equal(res.status, "expired");
  assert.equal(res.exitReason, "gap_beyond_tp");
  assert.equal(res.rMultiple, 0);

  // Deduplication across setups & exact stats math
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_ledger");
  try {
    const baseCand = {
      symbol: "AAPL",
      market: "us" as const,
      timeframe: "1h",
      direction: "buy" as const,
      grade: "B" as const,
      qualityScore: 68,
      strength: 70,
      score: 70,
      confidence: 65,
      setup: "trend_pullback",
      regime: "trending_bull" as const,
      price: 200,
      entry: 200,
      stopLoss: 195,
      takeProfit: 210,
      riskReward: 2,
      rr: 2,
      winProb: 56,
      edgeR: 0.45,
      costR: 0.05,
      atr: 3,
      rsi: 55,
      adx: 28,
      reasons: [],
      risks: [],
      rationale: "Trend pullback setup",
      analyzedAt: new Date().toISOString(),
      tradePlan: { entry: 200, stopLoss: 195, takeProfit: 210 },
      dataQuality: { status: "verified" as const, freshSources: 2, spreadPct: 0.02, lagSec: 2, blockedBy: null },
    };
    const r1 = await repo.insertSignal({ cand: baseCand, source: "manual" });
    const r2 = await repo.insertSignal({ cand: { ...baseCand, setup: "breakout_retest" }, source: "manual" });
    assert.equal(r1.duplicate, false);
    assert.equal(r2.duplicate, true);
    assert.equal(r2.id, r1.id);

    const nowTs = Date.now();
    const stats = computeSignalStats(
      [
        {
          id: "s1",
          symbol: "AAPL",
          market: "us",
          direction: "buy",
          timeframe: "1h",
          setup: "trend_pullback",
          grade: "A",
          strength: 78,
          status: "win",
          rMultiple: 1.5,
          netR: 1.5,
          pnlPct: 3.0,
          exitReason: "tp",
          exitTs: nowTs,
          createdAt: nowTs - 60_000,
        },
        {
          id: "s1", // duplicate ID must be ignored
          symbol: "AAPL",
          market: "us",
          direction: "buy",
          timeframe: "1h",
          setup: "trend_pullback",
          grade: "A",
          strength: 78,
          status: "win",
          rMultiple: 1.5,
          netR: 1.5,
          pnlPct: 3.0,
          exitReason: "tp",
          exitTs: nowTs,
          createdAt: nowTs - 60_000,
        },
        {
          id: "s2",
          symbol: "MSFT",
          market: "us",
          direction: "buy",
          timeframe: "1h",
          setup: "trend_pullback",
          grade: "B",
          strength: 66,
          status: "loss",
          rMultiple: -1.0,
          netR: -1.0,
          pnlPct: -2.0,
          exitReason: "sl",
          exitTs: nowTs,
          createdAt: nowTs - 60_000,
        },
      ],
      1,
    );
    assert.equal(stats.n, 2);
    assert.equal(stats.wins, 1);
    assert.equal(stats.losses, 1);
    assert.equal(stats.open, 1);
    assert.equal(stats.winRate, 50);
    assert.equal(stats.profitFactor, 1.5);
    assert.equal(stats.totalNetR, 0.5);
  } finally {
    db.close();
  }
});

test("Bug 8: backtest computes winRateInclOpenPct so an open losing position is never hidden behind 100% closed win rate", () => {
  // Construct deterministic series: flat -> rally (closes 1 winning SMA cross) -> dip & rally & sharp drop (leaves 1 open losing trade at end)
  const prices: number[] = [
    ...Array(30).fill(100),
    ...Array.from({ length: 25 }, (_, i) => 100 + i * 2), // up to 148
    ...Array.from({ length: 20 }, (_, i) => 148 - i * 1.5), // down to 119.5 (closes trade 1 in profit)
    ...Array.from({ length: 20 }, (_, i) => 120 + i * 2), // up to 158 (opens trade 2)
    ...Array.from({ length: 6 }, (_, i) => 158 - i * 5), // sudden drop to 133 at end (open losing trade)
  ];
  const startTs = Date.UTC(2025, 0, 1);
  const bars: CandleBar[] = prices.map((p, i) => ({
    date: new Date(startTs + i * 86_400_000).toISOString().slice(0, 10),
    ts: startTs + i * 86_400_000,
    open: p,
    high: p + 0.5,
    low: p - 0.5,
    close: p,
    volume: 100_000,
  }));

  const res = runBacktest(bars, "sma_cross", {
    fast: 5,
    slow: 15,
    timeframe: "1d",
    market: "us",
    initialCapital: 10_000,
  });
  assert.ok(res.metrics.closedTradeCount >= 1);
  if (res.metrics.openTradeCount > 0 && (res.metrics.openUnrealizedPnl ?? 0) < 0) {
    assert.ok(res.metrics.winRateInclOpenPct != null);
    assert.ok(res.metrics.winRateInclOpenPct < (res.metrics.winRatePct ?? 101));
  }
});

test("Bug 13: calculatePositionSize enforces 25% maxSymbolExposurePct cap accounting for existing exposure", async () => {
  setRiskQuoteProvider(async () => ({ price: 100, currency: "USD" }));
  const sized = await calculatePositionSize({
    symbol: "AAPL",
    side: "buy",
    entry: 100,
    stopLoss: 99, // tight 1% stop would normally size to $100k notional (100% NAV)
    takeProfit: 103,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 5,
    maxSymbolExposurePct: 25,
    existingSymbolNotionalUsd: 15_000, // already 15% exposed -> max remaining is $10,000 (100 shares)
  });
  assert.ok(sized.qty <= 100.0001, `expected qty <= 100, got ${sized.qty}`);
  assert.ok((sized.exposurePctAfter ?? 0) <= 25.05);
  assert.ok((sized.appliedCaps ?? []).some((c) => /exposure/i.test(c)));
});

test("Bug 11, 15 & 18: stop_market & stop_limit orders trigger cleanly, support pending SL/TP editing, and dispatch notifications", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_stops");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 10,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let livePrice = 100;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => ({ symbol, market: "us", price: livePrice, currency: "USD", source: "mock" }),
  });

  try {
    const acc = await repo.createAccount({ name: "StopAcct", baseCurrency: "USD", startingCash: 50_000 });

    // Buy stop_market above current price (100) -> queues pending
    const stopRes = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "stop_market",
      qty: 10,
      stopPrice: 105,
      stopLoss: 101,
      takeProfit: 115,
    });
    assert.equal(stopRes.ok, true);
    assert.ok(stopRes.orderId);

    // Bug 11: Edit attached SL/TP on pending stop order
    const updated = await repo.updatePendingOrder(stopRes.orderId, {
      attachedStopLoss: 102,
      attachedTakeProfit: 118,
    });
    assert.equal(updated?.attachedStopLoss, 102);
    assert.equal(updated?.attachedTakeProfit, 118);

    // Does not trigger while price is 103 < 105
    livePrice = 103;
    assert.equal(await refreshLimitOrders(repo, acc.id), 0);

    // Crosses stopPrice (106 >= 105) -> fills and creates OCO SL (102) & TP (118)
    livePrice = 106;
    assert.equal(await refreshLimitOrders(repo, acc.id), 1);

    const snap = await getAccountSnapshot(repo, acc.id);
    assert.equal(snap?.positions.length, 1);
    assert.equal(snap?.positions[0].qty, 10);
    const prot = snap?.protectiveOrders ?? [];
    assert.ok(prot.some((p) => p.kind === "sl" && p.triggerPrice === 102));
    assert.ok(prot.some((p) => p.kind === "tp" && p.triggerPrice === 118));

    // Bug 18: order placement and stop trigger both dispatched notifications
    const notifs = await repo.listNotifications(20);
    assert.ok(notifs.length >= 2);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("Symbol search resolves gold futures, crypto, and FX quickly and accurately", async () => {
  const goldHits = await searchSymbols("gold");
  assert.ok(goldHits.length >= 1, "expected gold search results");
  assert.equal(goldHits[0].symbol, "GC=F", `expected GC=F first for 'gold', got ${goldHits[0].symbol}`);

  const btcHits = await searchSymbols("btc");
  assert.ok(btcHits.some((h) => h.symbol === "BTC-USDT"), "expected BTC-USDT in btc results");

  const fxHits = await searchSymbols("eurusd");
  assert.ok(fxHits.some((h) => h.symbol === "EURUSD=X"), "expected EURUSD=X in eurusd results");
});

test("Agent prompt enforces scope and avoids redundant multi-tool storms on signal requests", () => {
  const quoteIntent = classifyChatIntent("What is the current price of BTC?");
  assert.equal(quoteIntent.wantsSignalsAny, false);
  const basePrompt = buildSystemPromptForIntent(quoteIntent);
  assert.match(basePrompt, /Reply ONLY to What Was Asked/i);
  assert.doesNotMatch(basePrompt, /Signal Scan & Trade Setup Protocol/i);

  const scanIntent = classifyChatIntent("Scan the markets for the best Grade A signals");
  assert.equal(scanIntent.wantsMarketScan, true);
  assert.equal(scanIntent.wantsSignalsAny, true);
  const scanPrompt = buildSystemPromptForIntent(scanIntent);
  assert.match(scanPrompt, /Call scan_signals ONCE/i);
  assert.match(scanPrompt, /do NOT redundantly call/i);
});

test("MT5 broker profiles (Onys Kapital Standard & Raw ECN) apply exact fees, leverage, stop-out, and bonus credit", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_onys");

  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => {
      if (symbol.includes("EURUSD")) {
        return { symbol, market: "forex", price: 1.1, currency: "USD", source: "mock" };
      }
      return { symbol, market: "crypto", price: 50_000, currency: "USD", source: "mock" };
    },
  });

  try {
    const acc = await repo.createAccount({ name: "OnysTest", baseCurrency: "USD", startingCash: 10_000 });

    // Switch to Onys Kapital Standard: $0 commission, 1:500 FX leverage, +20% tradable credit bonus, 20% stop-out
    const stdBroker = await setActivePaperBroker(repo, "onys_kapital_std", acc.id);
    assert.equal(stdBroker.id, "onys_kapital_std");
    const active = await getActivePaperBroker(repo, acc.id);
    assert.equal(active.id, "onys_kapital_std");

    const snapBefore = await getAccountSnapshot(repo, acc.id);
    assert.ok(snapBefore);
    assert.equal(snapBefore.creditBonus, 2000);
    assert.equal(snapBefore.equity, 12_000);
    assert.equal(snapBefore.brokerProfile?.fxLeverage, 500);
    assert.equal(snapBefore.brokerProfile?.stopOutPct, 20);

    // Open 1.00 lot EURUSD (100,000 units = $110,000 notional -> $220 margin @ 1:500, $0 commission)
    const stdOrder = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURUSD=X",
      side: "buy",
      type: "market",
      qty: 100_000,
      relaxedRisk: true,
    });
    assert.equal(stdOrder.ok, true);
    const stdOrders = await repo.listOrders(acc.id);
    const stdRow = stdOrders.find((o) => o.id === stdOrder.orderId);
    assert.ok(stdRow);
    assert.equal(stdRow.fee, 0, "Onys Kapital Standard should charge $0 commission");

    const snapStd = await getAccountSnapshot(repo, acc.id);
    assert.ok(snapStd);
    // Margin used on $110k notional @ 1:500 should be ~$220
    assert.ok(snapStd.marginUsed > 210 && snapStd.marginUsed < 230, `expected ~$220 margin, got ${snapStd.marginUsed}`);

    // Switch to Onys Kapital Raw ECN: $3.50/lot/side commission, 0% deposit bonus
    await setActivePaperBroker(repo, "onys_kapital_raw", acc.id);
    const rawOrder = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURUSD=X",
      side: "sell",
      type: "market",
      qty: 100_000, // closes the 1.00 lot long
      relaxedRisk: true,
    });
    assert.equal(rawOrder.ok, true);
    const rawOrders = await repo.listOrders(acc.id);
    const rawRow = rawOrders.find((o) => o.id === rawOrder.orderId);
    assert.ok(rawRow);
    assert.equal(rawRow.fee, 3.5, "Onys Kapital Raw ECN should charge $3.50 per side for 1.00 lot");

    const snapRaw = await getAccountSnapshot(repo, acc.id);
    assert.ok(snapRaw);
    assert.equal(snapRaw.creditBonus, 0);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("MT5 relaxed risk mode allows opening trades without SL/TP or tight limit blocks while still rejecting inverted SL", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_relaxed");

  // Configure strict risk limits (2% max risk, 10% max symbol exposure)
  await repo.setRiskLimits({
    maxRiskPerTradePct: 2,
    maxDailyLossPct: 5,
    maxDrawdownPct: 10,
    maxOpenPositions: 2,
    maxLeverage: 5,
    maxSymbolExposurePct: 10,
    blockDuringHighImpactNews: true,
  });

  setPaperProviders({
    clock: CLOSED_CLOCK,
    quote: async (symbol) => ({ symbol, market: "us", price: 100, currency: "USD", source: "mock" }),
  });

  try {
    const acc = await repo.createAccount({ name: "MT5Free", baseCurrency: "USD", startingCash: 10_000 });

    // Even when exceeding maxSymbolExposurePct (50% > 10%), without SL/TP, and with market closed:
    // relaxedRisk: true allows the paper trade with non-blocking advisory warnings
    const okRes = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: 50, // $5,000 notional = 50% > 10% maxSymbolExposurePct
      relaxedRisk: true,
    });
    assert.equal(okRes.ok, true, `Expected relaxedRisk order to succeed, got: ${okRes.message}`);
    assert.ok((okRes.warnings?.length ?? 0) >= 1, "Expected non-blocking advisory warnings");

    // Still rejects invalid inverted SL geometry (BUY with SL above entry)
    const badSl = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "MSFT",
      side: "buy",
      type: "market",
      qty: 5,
      stopLoss: 110, // above entry 100
      relaxedRisk: true,
    });
    assert.equal(badSl.ok, false);
    assert.match(badSl.message, /below/i);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});

test("Gemini runWithModelFailover retries and fails over on 503 high-demand and throws clean user-friendly error if all fail", async () => {
  const attempts: string[] = [];
  const res = await runWithModelFailover(
    null,
    async (model) => {
      attempts.push(model);
      if (model === "gemini-4-hydrogen") {
        const err = new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary.","status":"UNAVAILABLE"}}');
        (err as { status?: number }).status = 503;
        throw err;
      }
      return `ok-from-${model}`;
    },
    { candidates: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"], baseDelayMs: 5 },
  );
  assert.equal(res.model, "gemini-3.5-flash-lite");
  assert.equal(res.result, "ok-from-gemini-3.5-flash-lite");
  assert.ok(attempts.includes("gemini-4-hydrogen") && attempts.includes("gemini-3.5-flash-lite"));

  // When every candidate fails with 503 across both passes, error must be clean (never raw JSON)
  await assert.rejects(
    async () => {
      await runWithModelFailover(
        null,
        async () => {
          const err = new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
          (err as { status?: number }).status = 503;
          throw err;
        },
        { candidates: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"], baseDelayMs: 5 },
      );
    },
    (err: Error) => {
      assert.doesNotMatch(err.message, /\{"error":/);
      assert.match(err.message, /busy|high demand|try again/i);
      return true;
    },
  );
});

test("P0-1: order ticket safety — BTC default sizing, risk % validation, precision rounding, readiness gate, and cost breakdown", () => {
  // Risk % validation accepts 0.1–10 including 1.0 and 5, rejects out-of-range
  assert.equal(validateRiskPct("0.1").valid, true);
  assert.equal(validateRiskPct("1.0").valid, true);
  assert.equal(validateRiskPct("5").valid, true);
  assert.equal(validateRiskPct("10").valid, true);
  assert.equal(validateRiskPct("0").valid, false);
  assert.equal(validateRiskPct("15").valid, false);
  assert.equal(validateRiskPct("abc").valid, false);

  // Float rounding eliminates raw float noise like 0.10000000149011612
  assert.equal(fmtInputQty(0.10000000149011612, "BTC-USD"), "0.1");
  assert.equal(fmtInputPrice(1.1000000000000001, "EURUSD=X"), "1.10000");

  // BTC-USD default sizing must NEVER be 1 whole coin (~$48k+ on a $10k account); must respect risk & 25% exposure cap
  const btcSized = computeDefaultOrderSize({
    symbol: "BTC-USD",
    price: 68_000,
    equity: 10_000,
    riskPct: 1,
    maxSymbolExposurePct: 25,
    defaultStopPct: 2,
  });
  assert.ok(btcSized.qty > 0 && btcSized.qty < 0.04, `expected BTC default qty < 0.04 (~25% cap), got ${btcSized.qty}`);
  assert.ok(btcSized.qty * 68_000 <= 2_500.01, "default notional must stay within 25% exposure cap");

  // Order readiness gate disables Buy/Sell while loading, missing account, stale quote, or missing SL/TP
  const loadingGate = evaluateOrderReadiness({
    accountsLoaded: false,
    hasAccount: false,
    symbol: "BTC-USD",
    quote: null,
    barsLoading: true,
    orderType: "market",
    qty: 0.02,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "66000",
    takeProfit: "72000",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "strict",
    unprotectedConfirmed: false,
    submitting: false,
  });
  assert.equal(loadingGate.ready, false);
  assert.ok(Boolean(loadingGate.reason));

  const validGate = evaluateOrderReadiness({
    accountsLoaded: true,
    hasAccount: true,
    symbol: "BTC-USD",
    quote: { symbol: "BTC-USD", price: 68_000, marketOpen: true, stale: false },
    barsLoading: false,
    orderType: "market",
    qty: btcSized.qty,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "66000",
    takeProfit: "72000",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "strict",
    unprotectedConfirmed: false,
    submitting: false,
  });
  assert.equal(validGate.ready, true);

  // Cost breakdown includes notional, risk $, % equity, margin, fee, and spread cost
  const costs = computeOrderCostBreakdown({
    symbol: "BTC-USD",
    market: "crypto",
    side: "buy",
    qty: 0.03,
    entryPrice: 68_000,
    stopLoss: 66_000,
    equity: 10_000,
    broker: null,
  });
  assert.ok(Math.abs(costs.notionalUsd - 2040) < 0.01);
  assert.ok((costs.riskUsd ?? 0) >= 60);
  assert.ok((costs.riskPctOfEquity ?? 0) >= 0.6);
  assert.ok(costs.marginUsd > 0);
  assert.ok(costs.estFeeUsd > 0);
  assert.ok(costs.spreadCostUsd > 0);
});

test("P0-3: closed-market equities/FX get Grade D Q0 + Dubai timestamp, 0R edge cannot be A/B, and ledger totals sum cleanly", async () => {
  // 0R / rounded-to-0R expectancy cannot receive Grade A or B
  const zeroEdge = deriveGradeAndQuality({ rawQualityScore: 84, edgeR: 0 });
  assert.equal(zeroEdge.grade, "C");
  const tinyZeroDisplayEdge = deriveGradeAndQuality({ rawQualityScore: 72, edgeR: 0.004 });
  assert.equal(tinyZeroDisplayEdge.grade, "C");

  // Closed-market override forces Grade D Q0
  const closedOverride = deriveGradeAndQuality({ rawQualityScore: 88, edgeR: 0.4, marketClosed: true });
  assert.equal(closedOverride.grade, "D");
  assert.equal(closedOverride.qualityScore, 0);

  // Weekend analyzeSymbol on MSFT produces Grade D Q0 and "Market closed — price as of ... GMT+4"
  const bars = makeSyntheticBars(240, { startPrice: 430, trendPerBar: 0.1, amplitude: 1.2 });
  const saturdayUtc = new Date(Date.UTC(2026, 11, 12, 16, 0, 0));
  const closedEq = await analyzeSymbol("MSFT", {
    timeframe: "1h",
    now: saturdayUtc,
    history: {
      symbol: "MSFT",
      market: "us",
      bars,
      currency: "USD",
      source: "yahoo",
      lagSec: 120,
    },
    quote: {
      symbol: "MSFT",
      market: "us",
      price: bars[bars.length - 1].close,
      currency: "USD",
      source: "yahoo",
      asOf: new Date(Date.UTC(2026, 11, 11, 21, 0, 0)).toISOString(),
      lagSec: 120,
    },
    verify: { status: "verified", freshSources: 1, spreadPct: 0.02 },
    pooled: new Map(),
    includeSentiment: false,
  });
  assert.ok(closedEq !== null);
  assert.equal(closedEq.grade, "D");
  assert.equal(closedEq.qualityScore, 0);
  assert.equal(closedEq.direction, "neutral");
  assert.match(closedEq.dataQuality.staleReason ?? "", /Market closed — price as of .*GMT\+4/);

  // Ledger totals: resolved + open === totalSignals, Net R / win rate / PF from resolved rows only
  const nowTs = Date.now();
  const stats = computeSignalStats(
    [
      {
        id: "r1",
        symbol: "EURUSD=X",
        market: "forex",
        direction: "buy",
        timeframe: "1h",
        setup: "trend_pullback",
        grade: "A",
        strength: 80,
        status: "win",
        rMultiple: 2.0,
        netR: 1.9,
        pnlPct: 1.5,
        exitReason: "tp",
        exitTs: nowTs,
        createdAt: nowTs - 120_000,
      },
      {
        id: "r2",
        symbol: "USDCHF=X",
        market: "forex",
        direction: "sell",
        timeframe: "1h",
        setup: "trend_pullback",
        grade: "B",
        strength: 68,
        status: "loss",
        rMultiple: -1.0,
        netR: -1.0,
        pnlPct: -0.8,
        exitReason: "sl",
        exitTs: nowTs,
        createdAt: nowTs - 60_000,
      },
      {
        id: "r3",
        symbol: "BTC-USDT",
        market: "crypto",
        direction: "buy",
        timeframe: "1h",
        setup: "breakout_retest",
        grade: "B",
        strength: 65,
        status: "expired",
        rMultiple: 0,
        netR: 0,
        pnlPct: 0,
        exitReason: "timeout",
        exitTs: nowTs,
        createdAt: nowTs - 30_000,
      },
    ],
    4,
  );
  assert.equal(stats.resolved, 3);
  assert.equal(stats.open, 4);
  assert.equal(stats.totalSignals, 7);
  assert.equal(stats.resolved + stats.open, stats.totalSignals);
  assert.equal(stats.winRate, 50);
  assert.equal(stats.totalNetR, 0.9);
  assert.equal(stats.profitFactor, 1.9);
});

test("P1-4 & P1-5: stripTrailingFlatBars, pending order expiry, manual close R-multiple/avgRSampleCount, memory edit, and friendly agent errors", async () => {
  // Flat trailing zero-volume synthetic bars are stripped
  const baseTs = Date.UTC(2026, 11, 11, 18, 0, 0);
  const rawBars: CandleBar[] = [
    { date: new Date(baseTs).toISOString(), ts: baseTs, open: 1.1, high: 1.105, low: 1.098, close: 1.102, volume: 500 },
    { date: new Date(baseTs + 3_600_000).toISOString(), ts: baseTs + 3_600_000, open: 1.102, high: 1.102, low: 1.102, close: 1.102, volume: 0 },
    { date: new Date(baseTs + 7_200_000).toISOString(), ts: baseTs + 7_200_000, open: 1.102, high: 1.102, low: 1.102, close: 1.102, volume: 0 },
  ];
  const cleaned = stripTrailingFlatBars(rawBars);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].ts, baseTs);

  // Pending order expiry + manual close R-multiple from active SL + avgRSampleCount + memory edit
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_p14");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 10,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let price = 100;
  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => ({ symbol, market: "us", price, currency: "USD", source: "mock" }),
  });

  try {
    const acc = await repo.createAccount({ name: "P14Acct", baseCurrency: "USD", startingCash: 25_000 });

    // Place a pending limit order with an already-past expiresAt -> refreshLimitOrders marks it expired
    const expLim = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "limit",
      qty: 10,
      limitPrice: 80,
      stopLoss: 75,
      takeProfit: 95,
      timeInForce: "DAY",
      expiresAt: Date.now() - 60_000,
    });
    assert.equal(expLim.ok, true);
    await refreshLimitOrders(repo, acc.id);
    const ordersAfterExp = await repo.listOrders(acc.id);
    const expiredRow = ordersAfterExp.find((o) => o.id === expLim.orderId);
    assert.equal(expiredRow?.status, "expired");
    assert.equal(expiredRow?.timeInForce, "DAY");

    // Open position with SL=95, manually close at 110 -> Journal records non-null rMultiple (~+3R) & avgRSampleCount === 1
    const open = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: 20,
      stopLoss: 95,
      takeProfit: 120,
    });
    assert.equal(open.ok, true);
    price = 110;
    const manualClose = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "sell",
      type: "market",
      qty: 20,
    });
    assert.equal(manualClose.ok, true);

    const journal = await repo.listJournal(10);
    assert.equal(journal.length, 1);
    assert.ok(journal[0].rMultiple != null && journal[0].rMultiple > 1.8 && journal[0].rMultiple <= 2.1, `expected ~+2R, got ${journal[0].rMultiple}`);
    const analytics = computeJournalAnalytics(journal);
    assert.equal(analytics.avgRSampleCount, 1);
    assert.ok(analytics.avgR != null && analytics.avgR > 1.8);

    // P1-5: User-editable agent memory
    const mem = await repo.insertMemory({ kind: "note", content: "Old preference", entities: [] });
    const edited = await repo.updateMemory(mem.id, { kind: "preference", content: "Risk 1.5% max per trade" });
    assert.equal(edited?.kind, "preference");
    assert.equal(edited?.content, "Risk 1.5% max per trade");
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }

  // P1-5: Raw 503 JSON error is sanitized to user-friendly guidance
  const friendly = formatFriendlyAgentError(
    new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'),
  );
  assert.doesNotMatch(friendly, /\{"error":/);
  assert.match(friendly, /busy|retry|high demand|try again/i);

  // Universe "all" includes USDCHF=X
  assert.ok(resolveUniverseSymbols("all").includes("USDCHF=X"));
});

test("Realistic SL & TP placement anchors tightly to ATR, recent reach, and front-runs nearby S/R barriers", () => {
  // Build 120 hourly bars oscillating between ~98.5 support and ~102.5 resistance (ATR ~1.0)
  const startTs = Date.UTC(2026, 0, 1);
  const bars: CandleBar[] = [];
  for (let i = 0; i < 120; i++) {
    const wave = Math.sin((i / 18) * Math.PI * 2);
    const close = 100.5 + wave * 1.6;
    const high = Math.min(102.5, close + 0.45);
    const low = Math.max(98.5, close - 0.45);
    bars.push({
      date: new Date(startTs + i * 3_600_000).toISOString(),
      ts: startTs + i * 3_600_000,
      open: close - 0.1,
      high,
      low,
      close,
      volume: 10_000,
    });
  }
  const entry = 100.0;
  const atrVal = 1.0;

  const buyLevels = computeRealisticLevels({
    bars,
    price: entry,
    atr: atrVal,
    dir: 1,
    pullbackBars: 10,
    horizonBars: 24,
    baseRr: 1.6,
    market: "us",
    symbol: "TEST",
  });

  // Stop must be tightly clamped (<= 1.5x ATR, not 2.5-3.5x ATR)
  assert.ok(buyLevels.stopLoss < entry, "SL must be below entry for buy");
  assert.ok(buyLevels.stopAtr >= 0.7 && buyLevels.stopAtr <= 1.5, `expected tight stopAtr 0.7–1.5, got ${buyLevels.stopAtr}`);

  // TP must be reachable (<= 2.4x ATR) and front-run the 102.5 resistance zone
  assert.ok(buyLevels.takeProfit > entry, "TP must be above entry for buy");
  assert.ok(buyLevels.tpAtr <= 2.45, `expected reachable tpAtr <= 2.45, got ${buyLevels.tpAtr}`);
  assert.ok(buyLevels.takeProfit <= 102.5, `expected TP <= 102.5 resistance barrier, got ${buyLevels.takeProfit}`);
  assert.ok(buyLevels.riskReward >= 1.1, `expected positive R:R >= 1.1, got ${buyLevels.riskReward}`);
  assert.ok(buyLevels.levelNote.length > 5);

  const sellLevels = computeRealisticLevels({
    bars,
    price: 101.2,
    atr: atrVal,
    dir: -1,
    pullbackBars: 10,
    horizonBars: 24,
    baseRr: 1.6,
    market: "us",
    symbol: "TEST",
  });
  assert.ok(sellLevels.stopLoss > 101.2, "SL must be above entry for sell");
  assert.ok(sellLevels.takeProfit < 101.2, "TP must be below entry for sell");
  assert.ok(sellLevels.stopAtr <= 1.5, `expected tight short stopAtr <= 1.5, got ${sellLevels.stopAtr}`);
  assert.ok(sellLevels.tpAtr <= 2.45, `expected reachable short tpAtr <= 2.45, got ${sellLevels.tpAtr}`);
});

test("5-Year Historical Pattern Analog computes RSI/MACD/S&R matches, 20-candle forecast, and reachable Entry/SL/TP", () => {
  // Build 750 synthetic daily bars with repeating 60-day bullish cycle waves
  const startTs = Date.UTC(2023, 0, 1);
  const bars: CandleBar[] = [];
  let base = 100;
  for (let i = 0; i < 750; i++) {
    const phase = i % 60;
    let delta = 0;
    if (phase < 10) delta = -0.35;
    else if (phase < 20) delta = 0.2;
    else if (phase < 40) delta = 0.45;
    else delta = -0.1;
    base = Math.max(40, base + delta);
    const high = base + 1.1;
    const low = base - 1.1;
    bars.push({
      date: new Date(startTs + i * 86_400_000).toISOString().slice(0, 10),
      ts: startTs + i * 86_400_000,
      open: base - delta * 0.4,
      high,
      low,
      close: Number(base.toFixed(4)),
      volume: 100_000,
    });
  }
  const trimmed = bars.slice(0, 740); // index 739 -> phase 19, right before repeating 20-candle rally
  const lastClose = trimmed[trimmed.length - 1].close;

  const report = computeHistoricalPatternAnalysis({
    symbol: "BTC-USDT",
    market: "crypto",
    bars: trimmed,
    historySource: "mock_5y",
    quote: {
      symbol: "BTC-USDT",
      market: "crypto",
      price: lastClose,
      currency: "USD",
      source: "binance",
      asOf: new Date().toISOString(),
      marketOpen: true,
      stale: false,
    },
    windowBars: 20,
    forecastHorizonBars: 20,
  });

  assert.equal(report.symbol, "BTC-USDT");
  assert.ok(report.history.barsAnalyzed === trimmed.length);
  assert.ok(report.indicators.rsi14 != null && report.indicators.rsi14 > 0 && report.indicators.rsi14 < 100);
  assert.ok(report.indicators.macd != null);
  assert.ok(report.keyLevels.length > 0, "expected key S/R levels");
  assert.ok(report.matches.length >= 3, `expected >= 3 historical analog matches, got ${report.matches.length}`);
  assert.ok(report.matches[0].similarityPct >= 75, `expected high top similarity, got ${report.matches[0].similarityPct}`);
  assert.equal(report.forecast.path.length, 20, "expected 20-candle forecast trajectory");
  assert.equal(report.forecast.bias, "buy", "repeating post-pullback rally should produce bullish 20-candle forecast");
  assert.ok(report.tradePlan.tradeable, "open fresh crypto quote with bullish bias should be tradeable");
  assert.ok(report.tradePlan.entry != null && report.tradePlan.stopLoss != null && report.tradePlan.takeProfit != null);
  assert.ok(report.tradePlan.stopLoss < report.tradePlan.entry);
  assert.ok(report.tradePlan.takeProfit > report.tradePlan.entry);
  assert.ok((report.tradePlan.stopAtr ?? 0) <= 1.6, `expected reachable stopAtr <= 1.6, got ${report.tradePlan.stopAtr}`);
  assert.ok((report.tradePlan.tpAtr ?? 0) <= 2.5, `expected reachable tpAtr <= 2.5, got ${report.tradePlan.tpAtr}`);
  assert.ok(report.report.headline.length > 10 && report.report.forecastSummary.length > 10);

  // Closed-market equity quote must hard-block tradePlan with NO exact entry/SL/TP levels
  const closedReport = computeHistoricalPatternAnalysis({
    symbol: "AAPL",
    market: "us",
    bars: trimmed,
    historySource: "yahoo",
    quote: {
      symbol: "AAPL",
      market: "us",
      price: lastClose,
      currency: "USD",
      source: "yahoo",
      asOf: new Date().toISOString(),
      marketOpen: false,
      stale: true,
      staleReason: "Market closed",
    },
  });
  assert.equal(closedReport.tradePlan.tradeable, false);
  assert.equal(closedReport.tradePlan.entry, null);
  assert.equal(closedReport.tradePlan.stopLoss, null);
  assert.equal(closedReport.tradePlan.takeProfit, null);
  assert.equal(closedReport.tradePlan.derivationBasis, "blocked_no_levels");
  assert.ok(closedReport.tradePlan.blockedReason && /closed|stale/i.test(closedReport.tradePlan.blockedReason));
  assert.ok(closedReport.tradePlan.changeVerdictCondition && closedReport.tradePlan.changeVerdictCondition.length > 10);
});

test("Paper Auto-Trade tasks execute qualifying Grade A/B paper orders with SL/TP, prevent duplicates, and obey Kill Switch", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_autotrade");

  await repo.setRiskLimits({
    maxRiskPerTradePct: 5,
    maxDailyLossPct: 25,
    maxDrawdownPct: 30,
    maxOpenPositions: 10,
    maxLeverage: 10,
    maxSymbolExposurePct: 25,
    blockDuringHighImpactNews: false,
  });

  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => ({
      symbol,
      market: "crypto",
      price: symbol === "ETH-USDT" ? 2000 : 100,
      currency: "USD",
      source: "mock",
    }),
  });
  setRiskQuoteProvider(async (symbol) => ({
    price: symbol === "ETH-USDT" ? 2000 : 100,
    currency: "USD",
  }));

  try {
    const acc = await repo.createAccount({ name: "AutoBotPaper", baseCurrency: "USD", startingCash: 20_000 });
    const task = await repo.createTask({
      name: "Crypto Grade B+ Auto-Trader",
      symbols: ["BTC-USDT", "ETH-USDT"],
      timeframe: "1h",
      intervalMin: 30,
      minStrength: 60,
      active: true,
      autoTrade: true,
      autoTradeAccountId: acc.id,
      autoTradeMinGrade: "B",
      autoTradeRiskPct: 1,
      autoTradeMaxTradesPerRun: 1,
    });
    assert.ok(task, "expected task to be created");

    // Verify auto-trade config persists across reads
    const listed = await repo.listTasks();
    const persisted = listed.find((t) => t.id === task.id);
    assert.ok(persisted);
    assert.equal(persisted.autoTrade, true);
    assert.equal(persisted.autoTradeAccountId, acc.id);
    assert.equal(persisted.autoTradeMinGrade, "B");
    assert.equal(persisted.autoTradeRiskPct, 1);

    const makeSignal = (overrides: Partial<SignalCandidate>): SignalCandidate => ({
      symbol: "BTC-USDT",
      market: "crypto",
      timeframe: "1h",
      timeHorizon: "1–3 days",
      direction: "buy",
      strength: 80,
      qualityScore: 80,
      grade: "A",
      regime: "trending_bull",
      entry: 100,
      stopLoss: 98.5,
      takeProfit: 102.5,
      riskReward: 1.67,
      stopAtr: 1.1,
      setup: "trend_pullback",
      setupLabel: "Trend Pullback",
      trigger: "EMA20 reclaim",
      triggerBar: null,
      signalTs: Date.now(),
      tradePlan: null,
      indicators: null,
      confluence: 4,
      factors: [],
      validation: [],
      prob: 0.58,
      probCalibration: "calibrated_pooled",
      edgeR: 0.45,
      costPct: 0.1,
      costR: 0.05,
      quoteAsOf: new Date().toISOString(),
      barsAsOf: new Date().toISOString(),
      divergencePct: 0,
      sentimentScore: 0.2,
      sentimentLabel: "bullish",
      sentimentSummary: "Positive momentum",
      sentimentConfidence: 0.6,
      newsCount: 2,
      matchedNewsCount: 2,
      buzzCount: 1,
      upcomingEvents: 0,
      eventRisk: null,
      dataQuality: {
        status: "verified",
        freshSources: 2,
        spreadPct: 0.02,
        quoteLagSec: 1,
        quoteSource: "binance",
        barsLagSec: 5,
        historySource: "binance",
        bars: 120,
        marketOpen: true,
        phase: "open",
        sessionLabel: "24/7",
        stale: false,
        staleReason: null,
        blockedBy: null,
        note: null,
      },
      marketOpen: true,
      sessionLabel: "24/7",
      levels: [],
      rationale: "Mock high-conviction signal",
      price: 100,
      changePct: 1.2,
      dataSource: "binance",
      analyzedAt: new Date().toISOString(),
      newsUsed: [],
      ...overrides,
    });

    // Run 1: Grade C and Stale Grade A must NOT execute any paper trade
    const run1 = await runTaskNow(repo, task.id, {
      analyzeFn: async (sym) =>
        sym === "BTC-USDT"
          ? makeSignal({ symbol: sym, grade: "C", qualityScore: 52, strength: 52 })
          : makeSignal({
              symbol: sym,
              grade: "A",
              entry: 2000,
              stopLoss: 1960,
              takeProfit: 2065,
              dataQuality: {
                status: "stale",
                freshSources: 0,
                spreadPct: null,
                quoteLagSec: 999,
                quoteSource: "binance",
                barsLagSec: 999,
                historySource: "binance",
                bars: 120,
                marketOpen: true,
                phase: "open",
                sessionLabel: "24/7",
                stale: true,
                staleReason: "Stale feed",
                blockedBy: "stale_quote",
                note: "Stale feed",
              },
            }),
    });
    assert.equal(run1.autoTrades.filter((t) => t.ok).length, 0);

    // Run 2: Fresh Grade A positive-expectancy signal auto-executes 1 paper order with SL & TP
    const run2 = await runTaskNow(repo, task.id, {
      analyzeFn: async (sym) =>
        sym === "BTC-USDT"
          ? makeSignal({ symbol: "BTC-USDT" })
          : makeSignal({ symbol: "ETH-USDT", grade: "B", qualityScore: 68, entry: 2000, stopLoss: 1970, takeProfit: 2048 }),
    });
    const executed2 = run2.autoTrades.filter((t) => t.ok);
    assert.equal(
      executed2.length,
      1,
      `expected 1 auto-trade (maxTradesPerRun=1), got ${executed2.length}; summary=${run2.summary}; error=${run2.error}; autoTrades=${JSON.stringify(run2.autoTrades)}`,
    );
    assert.equal(executed2[0].symbol, "BTC-USDT");

    const snapAfter = await getAccountSnapshot(repo, acc.id);
    assert.ok(snapAfter);
    assert.equal(snapAfter.positions.length, 1);
    assert.equal(snapAfter.positions[0].symbol, "BTC-USDT");
    assert.ok((snapAfter.protectiveOrders ?? []).some((p) => p.kind === "sl" && p.triggerPrice === 98.5));
    assert.ok((snapAfter.protectiveOrders ?? []).some((p) => p.kind === "tp" && p.triggerPrice === 102.5));

    // Verify lastRunSummary was saved onto the task
    const afterTask = await repo.getTask(task.id);
    assert.ok(afterTask?.lastRunSummary && /Auto-traded 1/i.test(afterTask.lastRunSummary));

    // Run 3: Duplicate position guard prevents re-entering BTC-USDT
    const run3 = await runTaskNow(repo, task.id, {
      analyzeFn: async (sym) =>
        sym === "BTC-USDT"
          ? makeSignal({ symbol: "BTC-USDT" })
          : makeSignal({ symbol: "ETH-USDT", grade: "C", qualityScore: 48, strength: 48 }),
    });
    assert.equal(run3.autoTrades.filter((t) => t.ok).length, 0);
    assert.ok(/already open/i.test(run3.summary));

    // Run 4: Global Kill Switch blocks auto-trading on ETH-USDT
    await repo.setGlobalKillSwitch({
      engaged: true,
      actorUserId: "user_autotrade",
      actorUsername: "autotrade",
      reason: "Emergency test stop",
    });
    const run4 = await runTaskNow(repo, task.id, {
      analyzeFn: async (sym) =>
        sym === "ETH-USDT"
          ? makeSignal({ symbol: "ETH-USDT", entry: 2000, stopLoss: 1970, takeProfit: 2048 })
          : makeSignal({ symbol: "BTC-USDT", grade: "C", qualityScore: 45, strength: 45 }),
    });
    assert.equal(run4.autoTrades.filter((t) => t.ok).length, 0);
    assert.ok(/kill switch/i.test(run4.summary));
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }

  // Verify Agent intent classification routes 5-year pattern & auto-trade task prompts properly
  const patternIntent = classifyChatIntent(
    "Analyze BTC-USDT chart pattern against the last five years using RSI, MACD, S/R and predict the next 20 candles",
  );
  assert.equal(patternIntent.wantsSymbolSetup, true);

  const autoTaskIntent = classifyChatIntent(
    "Create an auto-trade task to monitor BTC-USDT and EURUSD=X and auto trade when there is a good signal",
  );
  assert.equal(autoTaskIntent.wantsSignalTask, true);
});

test("5Y Pattern Bug #1: Stale-anchor hard-blocks trade plan (no exact entry/SL/TP) when quote drops or ages out", () => {
  const startTs = Date.UTC(2022, 0, 1);
  const bars: CandleBar[] = [];
  let base = 1.08;
  for (let i = 0; i < 600; i++) {
    const phase = i % 60;
    const delta = phase < 10 ? -0.0015 : phase < 40 ? 0.0018 : -0.0005;
    base = Math.max(0.8, base + delta);
    bars.push({
      date: new Date(startTs + i * 86_400_000).toISOString().slice(0, 10),
      ts: startTs + i * 86_400_000,
      open: base - delta * 0.4,
      high: base + 0.004,
      low: base - 0.004,
      close: Number(base.toFixed(5)),
      volume: 100_000,
    });
  }
  const trimmed = bars.slice(0, 560);

  // Case A: Live quote unavailable (null) -> falls back to bar close ONLY for chart context, MUST hard-block plan
  const noQuoteReport = computeHistoricalPatternAnalysis({
    symbol: "EURUSD=X",
    market: "forex",
    bars: trimmed,
    historySource: "yahoo",
    quote: null,
  });
  assert.equal(noQuoteReport.stale, true);
  assert.equal(noQuoteReport.anchoredToBarClose, true);
  assert.equal(noQuoteReport.tradePlan.tradeable, false);
  assert.equal(noQuoteReport.tradePlan.entry, null);
  assert.equal(noQuoteReport.tradePlan.stopLoss, null);
  assert.equal(noQuoteReport.tradePlan.takeProfit, null);
  assert.match(noQuoteReport.staleReason ?? "", /Stale — Do Not Trade|unavailable/i);
  assert.ok(noQuoteReport.tradePlan.changeVerdictCondition);

  // Case B: Gold quote 607s old (exceeds 360s global staleness limit) -> MUST hard-block with disclosed age
  const agedGoldReport = computeHistoricalPatternAnalysis({
    symbol: "GC=F",
    market: "global",
    bars: trimmed,
    historySource: "yahoo",
    quote: {
      symbol: "GC=F",
      market: "global",
      price: trimmed[trimmed.length - 1].close,
      currency: "USD",
      source: "yahoo",
      asOf: new Date(Date.now() - 607_000).toISOString(),
      lagSec: 607,
      cached: true,
      marketOpen: true,
      stale: false,
    },
  });
  assert.equal(agedGoldReport.stale, true);
  assert.equal(agedGoldReport.quoteCached, true);
  assert.ok((agedGoldReport.quoteAgeSec ?? 0) >= 607);
  assert.equal(agedGoldReport.tradePlan.tradeable, false);
  assert.equal(agedGoldReport.tradePlan.entry, null);
  assert.equal(agedGoldReport.tradePlan.stopLoss, null);
  assert.equal(agedGoldReport.tradePlan.takeProfit, null);
  assert.match(agedGoldReport.staleReason ?? "", /607s|stale/i);
});

test("5Y Pattern Bug #2: Coherent bias derivation rejects ties, flat plurality, sign mismatches, and dampens single-outlier dominance", () => {
  // 1. USDCHF-like contradiction: Bull 39 / Bear 41 / Flat 20, -0.03% projection -> MUST be neutral
  const usdchfCase = deriveCoherentBias({
    bullishPct: 39,
    bearishPct: 41,
    sidewaysPct: 20,
    expectedReturnPct: -0.03,
    atrPct: 0.55,
    sampleCount: 10,
  });
  assert.equal(usdchfCase.bias, "neutral");

  // 2. GBPUSD-like exact tie: Bull 40 / Bear 40 / Flat 20, -1.5% -> MUST be neutral
  const gbpusdTie = deriveCoherentBias({
    bullishPct: 40,
    bearishPct: 40,
    sidewaysPct: 20,
    expectedReturnPct: -1.5,
    atrPct: 0.6,
    sampleCount: 10,
  });
  assert.equal(gbpusdTie.bias, "neutral");
  assert.match(gbpusdTie.derivation, /40%.*40%|below/i);

  // 3. BTC-USD-like Flat plurality: Flat 44 / Bull 37 / Bear 19, +1.0% -> MUST be neutral
  const btcFlatPlurality = deriveCoherentBias({
    bullishPct: 37,
    bearishPct: 19,
    sidewaysPct: 44,
    expectedReturnPct: 1.0,
    atrPct: 2.0,
    sampleCount: 10,
  });
  assert.equal(btcFlatPlurality.bias, "neutral");
  assert.match(btcFlatPlurality.derivation, /sideways|flat|plurality/i);

  // 4. Sign conflict: Bull 65 / Bear 20 / Flat 15, but weighted return is negative (-0.9%) -> MUST be neutral
  const conflictCase = deriveCoherentBias({
    bullishPct: 65,
    bearishPct: 20,
    sidewaysPct: 15,
    expectedReturnPct: -0.9,
    atrPct: 1.2,
    sampleCount: 10,
  });
  assert.equal(conflictCase.bias, "neutral");
  assert.match(conflictCase.derivation, /disagree|neutral/i);

  // 5. Clear coherent alignment: Bull 68 / Bear 22 / Flat 10, +2.4% (ATR 1.2%) -> MUST be buy
  const coherentBuy = deriveCoherentBias({
    bullishPct: 68,
    bearishPct: 22,
    sidewaysPct: 10,
    expectedReturnPct: 2.4,
    atrPct: 1.2,
    sampleCount: 10,
  });
  assert.equal(coherentBuy.bias, "buy");

  // 6. Single extreme negative outlier inside an otherwise strongly bullish analog cluster is winsorized
  const startTs = Date.UTC(2021, 0, 1);
  const bars: CandleBar[] = [];
  let px = 100;
  for (let i = 0; i < 900; i++) {
    const phase = i % 60;
    const cycleNum = Math.floor(i / 60);
    let delta = 0;
    if (phase < 10) delta = -0.3;
    else if (phase < 20) delta = 0.25;
    else if (phase < 40) {
      delta = cycleNum === 3 ? -2.2 : 0.4;
    } else delta = -0.05;
    px = Math.max(25, px + delta);
    bars.push({
      date: new Date(startTs + i * 86_400_000).toISOString().slice(0, 10),
      ts: startTs + i * 86_400_000,
      open: px - delta * 0.3,
      high: px + 0.9,
      low: px - 0.9,
      close: Number(px.toFixed(4)),
      volume: 100_000,
    });
  }
  const trimmed = bars.slice(0, 860);
  const outlierReport = computeHistoricalPatternAnalysis({
    symbol: "AAPL",
    market: "us",
    bars: trimmed,
    historySource: "yahoo",
    quote: {
      symbol: "AAPL",
      market: "us",
      price: trimmed[trimmed.length - 1].close,
      currency: "USD",
      source: "yahoo",
      asOf: new Date().toISOString(),
      lagSec: 5,
      marketOpen: true,
      stale: false,
    },
  });
  assert.ok(
    outlierReport.forecast.bias === "buy" ||
      (outlierReport.forecast.bias === "neutral" && outlierReport.forecast.biasDerivation.length > 10),
  );
  if (outlierReport.forecast.bias === "buy") {
    assert.ok(outlierReport.forecast.bullishProbPct >= 45);
    assert.ok(outlierReport.forecast.expectedReturnPct > 0);
  }
});

test("5Y Pattern Bugs #3, #4, #5, #6, #7, #8: True 5Y trim, short-history warning, XAUUSD/BTC-USD routing, methodology transparency, and grade independence", () => {
  // Bug #4: XAUUSD=X, XAUUSD, XAU/USD map to GC=F (never FX); XAGUSD=X maps to SI=F; BTC-USD maps to BTCUSDT
  for (const sym of ["XAUUSD=X", "XAUUSD", "XAU/USD", "GOLD", "XAU"]) {
    const det = detectMarket(sym);
    assert.equal(det.market, "global", `expected ${sym} -> global`);
    assert.equal(det.canonical, "GC=F", `expected ${sym} -> GC=F`);
  }
  const silverDet = detectMarket("XAGUSD=X");
  assert.equal(silverDet.market, "global");
  assert.equal(silverDet.canonical, "SI=F");
  assert.equal(toBinanceSymbol("crypto", "BTC-USD"), "BTCUSDT");

  // Bug #3a: 8 years of daily bars MUST be trimmed to true 5 calendar years (~<= 5.1y)
  const eightYearStart = Date.UTC(2018, 0, 1);
  const longBars: CandleBar[] = [];
  let p = 100;
  for (let i = 0; i < 2920; i++) {
    const d = new Date(eightYearStart + i * 86_400_000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    p = Math.max(40, p + Math.sin(i / 15) * 0.6 + 0.02);
    longBars.push({
      date: d.toISOString().slice(0, 10),
      ts: d.getTime(),
      open: p - 0.1,
      high: p + 0.8,
      low: p - 0.8,
      close: Number(p.toFixed(4)),
      volume: 100_000,
    });
  }
  const fiveYearReport = computeHistoricalPatternAnalysis({
    symbol: "EURUSD=X",
    market: "forex",
    bars: longBars,
    historySource: "yahoo",
    quote: {
      symbol: "EURUSD=X",
      market: "forex",
      price: longBars[longBars.length - 1].close,
      currency: "USD",
      source: "yahoo",
      asOf: new Date().toISOString(),
      lagSec: 10,
      marketOpen: true,
      stale: false,
    },
  });
  assert.ok(fiveYearReport.history.yearsCovered <= 5.1, `expected <= 5.1y after trim, got ${fiveYearReport.history.yearsCovered}`);
  assert.ok(fiveYearReport.history.yearsCovered >= 4.7, `expected ~5.0y after trim, got ${fiveYearReport.history.yearsCovered}`);
  assert.equal(fiveYearReport.history.isShortHistory, false);
  assert.equal(fiveYearReport.history.confidenceLevel, "standard");
  assert.match(fiveYearReport.history.backtestAlignmentNote, /1,500/);

  // Bug #3b: Short history (~1.1y / 280 daily bars) MUST flag isShortHistory + reduced confidence
  const shortBars = longBars.slice(-280);
  const shortReport = computeHistoricalPatternAnalysis({
    symbol: "NEWCOIN-USD",
    market: "crypto",
    bars: shortBars,
    historySource: "binance",
    quote: {
      symbol: "NEWCOIN-USD",
      market: "crypto",
      price: shortBars[shortBars.length - 1].close,
      currency: "USD",
      source: "binance",
      asOf: new Date().toISOString(),
      lagSec: 2,
      marketOpen: true,
      stale: false,
    },
  });
  assert.equal(shortReport.history.isShortHistory, true);
  assert.equal(shortReport.history.confidenceLevel, "reduced");
  assert.ok(shortReport.history.confidenceNote && /reduced confidence/i.test(shortReport.history.confidenceNote));
  assert.match(shortReport.history.windowLabel, /<5y/i);

  // Bugs #6, #7, #8: Methodology transparency, walk-forward, sensitivity k=5/10/15, grade independence, no double-minus
  assert.deepEqual(
    fiveYearReport.methodology.sensitivity.map((s) => s.k),
    [5, 10, 15],
  );
  assert.ok(fiveYearReport.methodology.pricePercentile.pct >= 0 && fiveYearReport.methodology.pricePercentile.pct <= 100);
  assert.equal(fiveYearReport.methodology.walkForward.calibrated, false);
  assert.match(fiveYearReport.methodology.walkForward.calibrationLabel, /uncalibrated/i);
  assert.ok(fiveYearReport.methodology.walkForward.samples >= 10);
  assert.equal(fiveYearReport.gradeImpact.affectsGrade, false);
  assert.match(fiveYearReport.gradeImpact.label, /Context only.*does not affect A–D grades/i);

  // Verify zero double-minus ("--") in any report text
  const allText = Object.values(fiveYearReport.report).join(" ");
  assert.equal(allText.includes("--"), false, `Unexpected double-minus found in report text: ${allText}`);

  // If WAIT / neutral, tradePlan MUST NOT emit exact entry/SL/TP levels
  if (!fiveYearReport.tradePlan.tradeable) {
    assert.equal(fiveYearReport.tradePlan.entry, null);
    assert.equal(fiveYearReport.tradePlan.stopLoss, null);
    assert.equal(fiveYearReport.tradePlan.takeProfit, null);
    assert.ok(fiveYearReport.tradePlan.changeVerdictCondition);
  }
});

test("5Y Confirmation Engine: agreement rules (4H/1D badges vs 15M/1H context vs stale/closed), zero grade impact, shadow logging, and Ledger outcome split", async () => {
  const makeVerdict = (patch: Partial<Pattern5yVerdict> = {}): Pattern5yVerdict => ({
    symbol: "EURUSD=X",
    market: "forex",
    bias: "sell",
    bullishPct: 24,
    bearishPct: 58,
    sidewaysPct: 18,
    expectedReturnPct: -1.17,
    k: 10,
    yearsCovered: 5.0,
    barsAnalyzed: 1295,
    isShortHistory: false,
    windowLabel: "5.0y · 1,295 daily bars",
    quoteAsOf: new Date().toISOString(),
    quoteAgeSec: 8,
    barCloseAgeSec: 32400,
    quoteSource: "yahoo",
    quoteCached: false,
    anchoredToBarClose: false,
    stale: false,
    marketOpen: true,
    staleReason: null,
    gateVersion: PATTERN_5Y_GATE_VERSION,
    freshnessGate: evaluateFreshnessGate({
      market: patch.market ?? "forex",
      quote: {
        symbol: patch.symbol ?? "EURUSD=X",
        market: patch.market ?? "forex",
        price: 1.085,
        change: 0,
        changePct: 0,
        source: "yahoo",
        asOf: new Date(Date.now() - ((patch.quoteAgeSec ?? 8) * 1000)).toISOString(),
        asOfTs: Date.now() - ((patch.quoteAgeSec ?? 8) * 1000),
        marketOpen: patch.marketOpen ?? true,
        stale: patch.stale ?? false,
        lagSec: patch.quoteAgeSec ?? 8,
      },
      lastBarTs: Date.now() - ((patch.barCloseAgeSec ?? 32400) * 1000),
      cacheComputedAtMs: Date.now() - ((patch.cacheAgeSec ?? 12) * 1000),
      // Fixed open weekday UTC timestamp (Tuesday 12:00 UTC) so test never flakes on weekends
      now: new Date(Date.UTC(2026, 11, 15, 12, 0, 0)),
    }),
    biasDerivation: "Bearish 58% plurality with -1.17% projection",
    computedAt: new Date().toISOString(),
    cacheAgeSec: 12,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    cached: true,
    ...patch,
  });

  // 1. 4H/1D Confirmed SELL (Bearish 58%, proj -1.17%, |proj| >= 0.25%)
  const confSell = evaluatePatternAgreement({
    direction: "sell",
    timeframe: "4h",
    verdict: makeVerdict(),
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(confSell.state, "confirmed");
  assert.equal(confSell.timeframeEligible, true);
  assert.equal(confSell.badgeLabel, "5Y ✓ Confirms SELL · Bearish 58% · proj -1.17% · 5.0y");

  // 2. 4H/1D Confirmed BUY
  const bullVerdict = makeVerdict({
    bias: "buy",
    bullishPct: 59,
    bearishPct: 21,
    sidewaysPct: 20,
    expectedReturnPct: 0.85,
  });
  const confBuy = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "1d",
    verdict: bullVerdict,
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(confBuy.state, "confirmed");
  assert.equal(confBuy.badgeLabel, "5Y ✓ Confirms BUY · Bullish 59% · proj +0.85% · 5.0y");

  // 3. 4H/1D Contradicts (SELL signal vs Bullish 5Y +0.85%)
  const contra = evaluatePatternAgreement({
    direction: "sell",
    timeframe: "4h",
    verdict: bullVerdict,
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(contra.state, "contradicts");
  assert.equal(contra.badgeLabel, "5Y ⚠ Contradicts · Bullish 59% · proj +0.85% · 5.0y");

  // 4. Neutral 5Y or |proj| < 0.25% NEVER confirms
  const neutBias = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "4h",
    verdict: makeVerdict({ bias: "neutral", bullishPct: 40, bearishPct: 40, sidewaysPct: 20, expectedReturnPct: 0.05 }),
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(neutBias.state, "neutral");
  assert.equal(neutBias.badgeLabel, null);

  const belowThresh = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "1d",
    verdict: makeVerdict({ bias: "buy", bullishPct: 55, bearishPct: 25, sidewaysPct: 20, expectedReturnPct: PATTERN_MIN_PROJECTION_PCT - 0.05 }),
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(belowThresh.state, "neutral");
  assert.equal(belowThresh.badgeLabel, null);

  // 5. 15M & 1H show context text only — NEVER emit a confirmation/contradiction badge or state
  for (const tf of ["15m", "1h"]) {
    const intra = evaluatePatternAgreement({
      direction: "sell",
      timeframe: tf,
      verdict: makeVerdict(),
      signalStale: false,
      signalMarketOpen: true,
    });
    assert.equal(intra.timeframeEligible, false);
    assert.equal(intra.state, "neutral");
    assert.equal(intra.rawState, "confirmed");
    assert.equal(intra.badgeLabel, null);
    assert.match(intra.contextText, /^5Y context \(5\.0y\): Bearish 58% · proj -1\.17%$/);
  }

  // 6. Stale or closed symbol -> "5Y: Stale/Closed — no confirmation" (never a directional badge)
  const closedAgree = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "4h",
    verdict: makeVerdict({ marketOpen: false, stale: true }),
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(closedAgree.state, "stale");
  assert.equal(closedAgree.badgeLabel, null);
  assert.equal(closedAgree.contextText, "5Y: Stale/Closed — no confirmation");

  const sigStaleAgree = evaluatePatternAgreement({
    direction: "sell",
    timeframe: "1d",
    verdict: makeVerdict(),
    signalStale: true,
    signalMarketOpen: true,
  });
  assert.equal(sigStaleAgree.state, "stale");
  assert.equal(sigStaleAgree.badgeLabel, null);

  // 7. Computing state
  const compAgree = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "4h",
    verdict: null,
    signalStale: false,
    signalMarketOpen: true,
    computing: true,
  });
  assert.equal(compAgree.state, "computing");
  assert.equal(compAgree.contextText, "5Y: computing…");

  // 8. Client-side agreement evaluator matches server 1-to-1 across all cases
  const parityInputs = [
    { direction: "sell" as const, timeframe: "4h", verdict: makeVerdict(), signalStale: false, signalMarketOpen: true },
    { direction: "sell" as const, timeframe: "4h", verdict: bullVerdict, signalStale: false, signalMarketOpen: true },
    { direction: "buy" as const, timeframe: "15m", verdict: bullVerdict, signalStale: false, signalMarketOpen: true },
    { direction: "buy" as const, timeframe: "1d", verdict: makeVerdict({ marketOpen: false, stale: true }), signalStale: false, signalMarketOpen: true },
  ];
  for (const inp of parityInputs) {
    const srv = evaluatePatternAgreement(inp);
    const cli = evaluatePatternAgreementClient(inp);
    assert.equal(cli.state, srv.state);
    assert.equal(cli.rawState, srv.rawState);
    assert.equal(cli.timeframeEligible, srv.timeframeEligible);
    assert.equal(cli.badgeLabel, srv.badgeLabel);
    assert.equal(cli.contextText, srv.contextText);
  }

  // 9. Zero grade/quality/edge/eligibility influence when attaching 5Y confirmation (enable=false vs enable=true)
  const baseCand = {
    symbol: "TEST5Y=X",
    market: "forex",
    timeframe: "4h",
    direction: "sell",
    grade: "B",
    strength: 72,
    qualityScore: 70,
    regime: "trending_down",
    setup: "trend_pullback",
    setupLabel: "Trend pullback",
    entry: 1.085,
    stopLoss: 1.09,
    takeProfit: 1.075,
    riskReward: 2.0,
    timeHorizon: "2-5 days",
    stopAtr: 1.1,
    trigger: "test",
    triggerBar: new Date().toISOString(),
    signalTs: Date.now(),
    confluence: 0.72,
    prob: 0.58,
    probCalibration: "calibrated_pooled",
    edgeR: 0.42,
    costPct: 0.0005,
    costR: 0.05,
    dataQuality: { stale: false, marketOpen: true },
    marketOpen: true,
    sessionLabel: "London",
    eventRisk: "low",
    factors: [],
    sentimentScore: 0,
    sentimentLabel: "neutral",
    sentimentSummary: "",
    sentimentConfidence: 0.5,
    newsCount: 0,
    matchedNewsCount: 0,
    buzzCount: 0,
    upcomingEvents: 0,
    levels: [],
    newsUsed: [],
    validation: [],
    rationale: "test",
    price: 1.085,
    changePct: -0.1,
    dataSource: "yahoo",
    analyzedAt: new Date().toISOString(),
    tradePlan: null,
  } as unknown as SignalCandidate;

  const offRes = await attachPattern5yConfirmation([baseCand], { enable: false });
  assert.equal(offRes.candidates[0].grade, "B");
  assert.equal(offRes.candidates[0].qualityScore, 70);
  assert.equal(offRes.candidates[0].edgeR, 0.42);
  assert.equal(offRes.candidates[0].pattern5y, undefined);

  // 10. Shadow logging + backfill + Ledger outcome split (All Grades vs Grade A/B Only, 100-signal threshold)
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_5y_shadow");
  try {
    const ins = await repo.insertSignal({
      cand: { ...baseCand, pattern5y: compAgree },
      source: "scan",
    });
    assert.equal(ins.duplicate, false);
    const logId = await repo.logShadow5yEntry({
      signalId: ins.id,
      loggedAtDubai: "2026-12-15 12:25:00 Asia/Dubai",
      symbol: baseCand.symbol,
      timeframe: baseCand.timeframe,
      direction: baseCand.direction,
      grade: baseCand.grade,
      qualityScore: baseCand.qualityScore,
      edgeR: baseCand.edgeR,
      entry: baseCand.entry,
      stopLoss: baseCand.stopLoss,
      takeProfit: baseCand.takeProfit,
      agreementState: "computing",
      rawAgreementState: "computing",
      timeframeEligible: true,
      stale: false,
      marketOpen: true,
      source: "scan",
      gateVersion: PATTERN_5Y_GATE_VERSION,
    });
    assert.ok(logId.startsWith("sh5y_"));

    // Backfill once verdict resolves
    await repo.backfillComputingShadow5y(baseCand.symbol, (dir, tf, st, open) => {
      const ag = evaluatePatternAgreement({
        direction: dir,
        timeframe: tf,
        verdict: makeVerdict({ symbol: baseCand.symbol }),
        signalStale: st,
        signalMarketOpen: open,
      });
      return {
        state: ag.state,
        rawState: ag.rawState,
        timeframeEligible: ag.timeframeEligible,
        verdict: ag.verdict,
        full: ag,
      };
    });

    const logs = await repo.listShadow5yLogs(10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].agreementState, "confirmed");
    assert.equal(logs[0].bias5y, "sell");
    assert.equal(logs[0].expectedReturnPct, -1.17);
    assert.match(logs[0].loggedAtDubai, /Asia\/Dubai/);

    const fetchedSig = await repo.getSignal(ins.id);
    assert.equal((fetchedSig as { pattern5y?: { state?: string } } | null)?.pattern5y?.state, "confirmed");
  } finally {
    db.close();
  }

  // 11. computeSignalStats().byPattern5y splits resolved outcomes cleanly across All vs Grade A/B Only
  const nowTs = Date.now();
  const ledgerStats = computeSignalStats(
    [
      {
        id: "s1",
        symbol: "EURUSD=X",
        market: "forex",
        direction: "sell",
        timeframe: "4h",
        setup: "trend_pullback",
        grade: "A",
        strength: 82,
        status: "win",
        rMultiple: 2.0,
        netR: 1.9,
        pnlPct: 1.4,
        exitReason: "tp",
        exitTs: nowTs,
        createdAt: nowTs - 10_000,
        pattern5y: confSell,
      },
      {
        id: "s2",
        symbol: "GBPUSD=X",
        market: "forex",
        direction: "sell",
        timeframe: "4h",
        setup: "trend_pullback",
        grade: "C",
        strength: 52,
        status: "loss",
        rMultiple: -1.0,
        netR: -1.0,
        pnlPct: -0.7,
        exitReason: "sl",
        exitTs: nowTs,
        createdAt: nowTs - 9_000,
        pattern5y: confSell,
      },
      {
        id: "s3",
        symbol: "USDJPY=X",
        market: "forex",
        direction: "sell",
        timeframe: "4h",
        setup: "breakout_retest",
        grade: "B",
        strength: 68,
        status: "loss",
        rMultiple: -1.0,
        netR: -1.0,
        pnlPct: -0.6,
        exitReason: "sl",
        exitTs: nowTs,
        createdAt: nowTs - 8_000,
        pattern5y: contra,
      },
      {
        id: "s4",
        symbol: "AUDUSD=X",
        market: "forex",
        direction: "buy",
        timeframe: "15m",
        setup: "trend_pullback",
        grade: "B",
        strength: 64,
        status: "win",
        rMultiple: 1.5,
        netR: 1.4,
        pnlPct: 0.9,
        exitReason: "tp",
        exitTs: nowTs,
        createdAt: nowTs - 7_000,
        pattern5y: evaluatePatternAgreement({
          direction: "buy",
          timeframe: "15m",
          verdict: bullVerdict,
          signalStale: false,
          signalMarketOpen: true,
        }),
      },
    ],
    2,
  );

  assert.equal(ledgerStats.byPattern5y.all.confirmed.n, 2);
  assert.equal(ledgerStats.byPattern5y.all.confirmed.winRate, 50);
  assert.equal(ledgerStats.byPattern5y.gradeAB.confirmed.n, 1);
  assert.equal(ledgerStats.byPattern5y.gradeAB.confirmed.winRate, 100);
  assert.equal(ledgerStats.byPattern5y.gradeAB.contradicts.n, 1);
  assert.equal(ledgerStats.byPattern5y.gradeAB.contradicts.winRate, 0);
  // 15m signal stays in neutral bucket, NEVER confirmed!
  assert.equal(ledgerStats.byPattern5y.all.neutral.n, 1);
  assert.equal(ledgerStats.byPattern5y.gradeAB.neutral.n, 1);
  assert.equal(ledgerStats.byPattern5y.minSampleForGradeInfluence, 100);
  assert.equal(ledgerStats.byPattern5y.confirmedResolvedCount, 2);
  assert.equal(ledgerStats.byPattern5y.readyForGradeInfluence, false);
  assert.match(ledgerStats.byPattern5y.methodNote, /100\+/);
});

test("5Y Freshness Gate: separates 4 ages, deterministic projection %, 15M/1H context-only on stale, and pre-fix shadow exclusion", async () => {
  // Deterministic Tuesday 12:00 UTC (Forex open, US pre-market closed!)
  const tuesdayNoonUtc = new Date(Date.UTC(2026, 11, 15, 12, 0, 0));
  const nowMs = tuesdayNoonUtc.getTime();
  const oldDailyBarTs = nowMs - 31_946 * 1000;

  // 1. Fresh live quote (77s old) + old daily bar close (31,946s old) + warm 5Y cache (480s < 900s TTL) -> FRESH, NEVER stale!
  const fxFreshGate = evaluateFreshnessGate({
    market: "forex",
    quote: {
      symbol: "NZDUSD=X",
      market: "forex",
      price: 0.5812,
      change: 0.001,
      changePct: 0.17,
      source: "yahoo",
      asOf: new Date(nowMs - 77_000).toISOString(),
      asOfTs: nowMs - 77_000,
      lagSec: 77,
      stale: false,
      marketOpen: true,
    },
    lastBarTs: oldDailyBarTs,
    cacheComputedAtMs: nowMs - 480_000,
    now: tuesdayNoonUtc,
  });
  assert.equal(fxFreshGate.status, "fresh");
  assert.equal(fxFreshGate.stale, false);
  assert.equal(fxFreshGate.failedInput, null);
  assert.equal(fxFreshGate.quoteAgeSec, 77);
  assert.equal(fxFreshGate.barCloseAgeSec, 31946);
  assert.equal(fxFreshGate.cacheAgeSec, 480);
  assert.equal(fxFreshGate.staleLimitSec, FRESHNESS_STALE_LIMIT_SEC.forex);
  assert.equal(fxFreshGate.reason, null);

  // 2. Stale live quote (> market threshold) -> status: quote_stale with exact failed input + age/limit reason
  const fxStaleGate = evaluateFreshnessGate({
    market: "forex",
    quote: {
      symbol: "NZDUSD=X",
      market: "forex",
      price: 0.5812,
      change: 0.001,
      changePct: 0.17,
      source: "yahoo",
      asOf: new Date(nowMs - 725_000).toISOString(),
      asOfTs: nowMs - 725_000,
      lagSec: 725,
      stale: true,
      marketOpen: true,
    },
    lastBarTs: oldDailyBarTs,
    cacheComputedAtMs: nowMs - 10_000,
    now: tuesdayNoonUtc,
  });
  assert.equal(fxStaleGate.status, "quote_stale");
  assert.equal(fxStaleGate.stale, true);
  assert.equal(fxStaleGate.failedInput, "quote_stale");
  assert.match(fxStaleGate.reason ?? "", /725s/);
  assert.match(fxStaleGate.reason ?? "", /600s/);

  // 3. Closed market (even with a 5s quote!) -> distinct market_closed status
  const closedGate = evaluateFreshnessGate({
    market: "us",
    quote: {
      symbol: "AAPL",
      market: "us",
      price: 245.5,
      change: 1.2,
      changePct: 0.49,
      source: "yahoo",
      asOf: new Date(nowMs - 5_000).toISOString(),
      asOfTs: nowMs - 5_000,
      lagSec: 5,
      stale: false,
      marketOpen: false,
    },
    lastBarTs: nowMs - 40_000_000,
    cacheComputedAtMs: nowMs - 15_000,
    now: tuesdayNoonUtc,
  });
  assert.equal(closedGate.status, "market_closed");
  assert.equal(closedGate.stale, true);
  assert.equal(closedGate.failedInput, "market_closed");
  assert.match(closedGate.reason ?? "", /market closed/i);

  // 4. Missing live quote / anchored to bar close -> distinct no_live_quote status
  const noQuoteGate = evaluateFreshnessGate({
    market: "forex",
    quote: null,
    lastBarTs: oldDailyBarTs,
    cacheComputedAtMs: nowMs,
    now: tuesdayNoonUtc,
  });
  assert.equal(noQuoteGate.status, "no_live_quote");
  assert.equal(noQuoteGate.stale, true);
  assert.equal(noQuoteGate.failedInput, "no_live_quote");

  // 5. Stale/Closed wording + 15M/1H context-only (no badge button) parity between server and client
  const baseStaleVerdict: Pattern5yVerdict = {
    symbol: "NZDUSD=X",
    market: "forex",
    bias: "buy",
    bullishPct: 49,
    bearishPct: 11,
    sidewaysPct: 40,
    expectedReturnPct: 0.92,
    k: 10,
    yearsCovered: 5.0,
    barsAnalyzed: 1295,
    isShortHistory: false,
    windowLabel: "5.0y · 1,295 daily bars",
    quoteAsOf: new Date(nowMs - 725_000).toISOString(),
    quoteAgeSec: 725,
    barCloseAgeSec: 31946,
    quoteSource: "yahoo",
    quoteCached: true,
    anchoredToBarClose: false,
    stale: true,
    marketOpen: true,
    staleReason: fxStaleGate.reason,
    gateVersion: PATTERN_5Y_GATE_VERSION,
    freshnessGate: fxStaleGate,
    biasDerivation: "Bullish 49% plurality with +0.92% projection",
    computedAt: tuesdayNoonUtc.toISOString(),
    cacheAgeSec: 10,
    cacheTtlSec: PATTERN_CACHE_TTL_SEC,
    cached: true,
  };

  const stale4hSrv = evaluatePatternAgreement({
    direction: "sell",
    timeframe: "4h",
    verdict: baseStaleVerdict,
    signalStale: false,
    signalMarketOpen: true,
  });
  const stale4hCli = evaluatePatternAgreementClient({
    direction: "sell",
    timeframe: "4h",
    verdict: baseStaleVerdict,
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(stale4hSrv.state, "stale");
  assert.equal(stale4hSrv.badgeLabel, null);
  assert.equal(stale4hSrv.contextText, "5Y: Stale/Closed — no confirmation");
  assert.equal(stale4hCli.contextText, stale4hSrv.contextText);
  assert.equal(stale4hCli.state, stale4hSrv.state);
  assert.equal(stale4hSrv.gateVersion, PATTERN_5Y_GATE_VERSION);

  for (const tf of ["15m", "1h"]) {
    const staleIntraSrv = evaluatePatternAgreement({
      direction: "sell",
      timeframe: tf,
      verdict: baseStaleVerdict,
      signalStale: false,
      signalMarketOpen: true,
    });
    const staleIntraCli = evaluatePatternAgreementClient({
      direction: "sell",
      timeframe: tf,
      verdict: baseStaleVerdict,
      signalStale: false,
      signalMarketOpen: true,
    });
    assert.equal(staleIntraSrv.timeframeEligible, false);
    assert.equal(staleIntraSrv.badgeLabel, null);
    assert.equal(staleIntraSrv.contextText, "5Y context: Stale/Closed — no confirmation");
    assert.equal(staleIntraCli.timeframeEligible, false);
    assert.equal(staleIntraCli.contextText, staleIntraSrv.contextText);
  }

  // 6. Deterministic projection % across live quote ticks (eliminates +0.92% vs +0.93% drift)
  // Build ~5 years of synthetic daily bars ending ~9 hours before tuesdayNoonUtc
  const nineHoursAgo = nowMs - 9 * 3600 * 1000;
  const barCount = 1300;
  const dayMs = 86_400_000;
  const bars: CandleBar[] = [];
  let px = 0.62;
  for (let i = 0; i < barCount; i++) {
    const ts = nineHoursAgo - (barCount - 1 - i) * dayMs;
    const wave = Math.sin(i / 14) * 0.008 + Math.cos(i / 31) * 0.005;
    const open = px;
    const close = Math.max(0.45, 0.62 + wave + (i % 7 === 0 ? 0.003 : -0.0004));
    const high = Math.max(open, close) + 0.004;
    const low = Math.min(open, close) - 0.004;
    bars.push({ ts, date: new Date(ts).toISOString().slice(0, 10), open, high, low, close, volume: 10000 });
    px = close;
  }

  const runTickA = computeHistoricalPatternAnalysis({
    symbol: "NZDUSD=X",
    market: "forex",
    bars,
    historySource: "yahoo",
    quote: {
      symbol: "NZDUSD=X",
      market: "forex",
      price: px * 1.0012,
      change: px * 0.0012,
      changePct: 0.12,
      asOf: new Date(nowMs - 45_000).toISOString(),
      asOfTs: nowMs - 45_000,
      source: "yahoo",
      cached: false,
      lagSec: 45,
      stale: false,
      marketOpen: true,
    },
    now: tuesdayNoonUtc,
  });
  const runTickB = computeHistoricalPatternAnalysis({
    symbol: "NZDUSD=X",
    market: "forex",
    bars,
    historySource: "yahoo",
    quote: {
      symbol: "NZDUSD=X",
      market: "forex",
      price: px * 0.9965,
      change: -px * 0.0035,
      changePct: -0.35,
      asOf: new Date(nowMs - 62_000).toISOString(),
      asOfTs: nowMs - 62_000,
      source: "yahoo",
      cached: true,
      lagSec: 62,
      stale: false,
      marketOpen: true,
    },
    now: tuesdayNoonUtc,
  });

  // Both must be FRESH despite daily bar close being ~9h (~32,400s) old!
  assert.equal(runTickA.stale, false, `Expected fresh report with 45s quote, got staleReason=${runTickA.staleReason}`);
  assert.equal(runTickB.stale, false, `Expected fresh report with 62s quote, got staleReason=${runTickB.staleReason}`);
  assert.ok((runTickA.barCloseAgeSec ?? 0) > 25_000, "Daily bar close age should still be tracked (~9h)");
  assert.equal(runTickA.freshnessGate.status, "fresh");
  assert.equal(runTickB.freshnessGate.status, "fresh");
  // Exact same projection % across ticks (zero rounding drift!)
  assert.equal(runTickA.forecast.expectedReturnPct, runTickB.forecast.expectedReturnPct);
  assert.equal(runTickA.forecast.bullishProbPct, runTickB.forecast.bullishProbPct);
  assert.equal(runTickA.forecast.bearishProbPct, runTickB.forecast.bearishProbPct);
  assert.equal(runTickA.forecast.sidewaysProbPct, runTickB.forecast.sidewaysProbPct);
  assert.equal(
    formatProjectionPct(runTickA.forecast.expectedReturnPct),
    formatProjectionPctClient(runTickA.forecast.expectedReturnPct),
  );
  assert.equal(roundProjectionPct(0.924), 0.92);
  assert.equal(roundProjectionPct(-0.926), -0.93);

  // 7. Pre-fix shadow log flagging & Ledger exclusion
  const postFixConfirmed = evaluatePatternAgreement({
    direction: "buy",
    timeframe: "4h",
    verdict: {
      ...baseStaleVerdict,
      stale: false,
      staleReason: null,
      quoteAgeSec: 30,
      freshnessGate: fxFreshGate,
    },
    signalStale: false,
    signalMarketOpen: true,
  });
  assert.equal(postFixConfirmed.state, "confirmed");
  assert.equal(postFixConfirmed.gateVersion, PATTERN_5Y_GATE_VERSION);

  // Legacy pre-fix signal (no gateVersion on pattern5y — e.g. falsely stamped stale before the fix)
  const legacyPreFixStale = {
    state: "stale" as const,
    rawState: "stale" as const,
    timeframeEligible: true,
    badgeLabel: null,
    contextText: "5Y: Stale — no confirmation",
    verdict: null,
    // no gateVersion!
  };

  const statsWithPreFix = computeSignalStats(
    [
      {
        id: "post_1",
        symbol: "USDCHF=X",
        market: "forex",
        direction: "buy",
        timeframe: "4h",
        setup: "trend_pullback",
        grade: "A",
        strength: 80,
        status: "win",
        rMultiple: 1.8,
        netR: 1.7,
        pnlPct: 1.2,
        exitReason: "tp",
        exitTs: nowMs,
        createdAt: nowMs - 10_000,
        pattern5y: postFixConfirmed,
      },
      {
        id: "legacy_1",
        symbol: "NZDUSD=X",
        market: "forex",
        direction: "sell",
        timeframe: "4h",
        setup: "trend_pullback",
        grade: "B",
        strength: 70,
        status: "loss",
        rMultiple: -1.0,
        netR: -1.0,
        pnlPct: -0.7,
        exitReason: "sl",
        exitTs: nowMs,
        createdAt: nowMs - 20_000,
        pattern5y: legacyPreFixStale,
      },
    ],
    0,
    nowMs,
    { preFixShadowSnapshots: 40, postFixShadowSnapshots: 2 },
  );

  assert.equal(statsWithPreFix.byPattern5y.all.confirmed.n, 1);
  assert.equal(statsWithPreFix.byPattern5y.all.stale.n, 0, "Pre-fix stale rows must NOT pollute post-fix stale bucket");
  assert.equal(statsWithPreFix.byPattern5y.all.preFixExcluded.n, 1);
  assert.equal(statsWithPreFix.byPattern5y.excludedPreFixSignals, 1);
  assert.equal(statsWithPreFix.byPattern5y.excludedPreFixSnapshots, 40);
  assert.equal(statsWithPreFix.byPattern5y.postFixShadowSnapshots, 2);
  assert.equal(statsWithPreFix.byPattern5y.confirmedResolvedCount, 1);
  assert.ok(statsWithPreFix.byPattern5y.preFixExclusionNote?.includes("40"));

  // Repo SQLite check: legacy NULL gate_version row is flagged preFix: true; v2_quote_only is preFix: false
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_5y_gate_v2");
  try {
    await repo.logShadow5yEntry({
      signalId: "sig_legacy",
      loggedAtDubai: "2026-12-15 12:55:00 Asia/Dubai",
      symbol: "NZDUSD=X",
      timeframe: "4h",
      direction: "sell",
      grade: "B",
      qualityScore: 68,
      edgeR: 0.35,
      entry: 0.58,
      stopLoss: 0.585,
      takeProfit: 0.57,
      agreementState: "stale",
      rawAgreementState: "stale",
      timeframeEligible: true,
      stale: true,
      marketOpen: true,
      source: "scan",
      gateVersion: "v1_legacy",
    });
    // Simulate a pre-migration row where gate_version column was NULL
    await db
      .prepare("UPDATE pattern_5y_shadow_log SET gate_version = NULL WHERE signal_id = ?")
      .bind("sig_legacy")
      .run();
    await repo.logShadow5yEntry({
      signalId: "sig_postfix",
      loggedAtDubai: "2026-12-15 13:15:00 Asia/Dubai",
      symbol: "USDCHF=X",
      timeframe: "4h",
      direction: "buy",
      grade: "A",
      qualityScore: 81,
      edgeR: 0.5,
      entry: 0.88,
      stopLoss: 0.875,
      takeProfit: 0.89,
      agreementState: "confirmed",
      rawAgreementState: "confirmed",
      timeframeEligible: true,
      stale: false,
      marketOpen: true,
      source: "scan",
      gateVersion: PATTERN_5Y_GATE_VERSION,
    });

    const breakdown = await repo.countShadow5yLogBreakdown();
    assert.deepEqual(breakdown, { total: 2, postFix: 1, preFix: 1 });

    const logs = await repo.listShadow5yLogs(10);
    assert.equal(logs.length, 2);
    const postRow = logs.find((r) => r.signalId === "sig_postfix");
    const preRow = logs.find((r) => r.signalId === "sig_legacy");
    assert.equal(postRow?.preFix, false);
    assert.equal(postRow?.gateVersion, PATTERN_5Y_GATE_VERSION);
    assert.equal(preRow?.preFix, true);
    assert.equal(preRow?.gateVersion, null);
  } finally {
    db.close();
  }
});

test("Simplified-UI #5, #7, #11: pre-submit ticket validation, stale draft expiry, and display symbol formatting", () => {
  // #11 Clean symbol display formatting
  assert.equal(formatDisplaySymbol("EURUSD=X"), "EURUSD");
  assert.equal(formatDisplaySymbol("GBPJPY=X"), "GBPJPY");
  assert.equal(formatDisplaySymbol("GC=F"), "GOLD");
  assert.equal(formatDisplaySymbol("SI=F"), "SILVER");
  assert.equal(formatDisplaySymbol("CL=F"), "WTI OIL");
  assert.equal(formatDisplaySymbol("BTC-USDT"), "BTC-USDT");
  assert.equal(formatDisplaySymbol("AAPL"), "AAPL");

  // #7 Inline pre-submit validation (wrong-side SL/TP, empty SL/TP, equal to entry, non-positive lots)
  const freshQuote = {
    symbol: "EURUSD=X",
    market: "forex" as const,
    price: 1.1000,
    stale: false,
    marketOpen: true,
    asOf: new Date().toISOString(),
  };

  // Wrong-side SL & TP on BUY (SL above entry, TP below entry)
  const wrongBuy = validateTicketFields({
    accountsLoaded: true,
    hasAccount: true,
    symbol: "EURUSD=X",
    quote: freshQuote,
    barsLoading: false,
    orderSide: "buy",
    orderType: "market",
    qty: 10000,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "1.1050",
    takeProfit: "1.0950",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "mt5_free",
    unprotectedConfirmed: false,
    submitting: false,
    requireProtection: true,
  });
  assert.equal(wrongBuy.buyReady, false);
  assert.ok(wrongBuy.stopLossError && /below entry/i.test(wrongBuy.stopLossError));
  assert.ok(wrongBuy.takeProfitError && /above entry/i.test(wrongBuy.takeProfitError));

  // SL == entry and TP == entry
  const equalEntry = validateTicketFields({
    accountsLoaded: true,
    hasAccount: true,
    symbol: "EURUSD=X",
    quote: freshQuote,
    barsLoading: false,
    orderSide: "sell",
    orderType: "market",
    qty: 10000,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "1.1000",
    takeProfit: "1.1000",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "mt5_free",
    unprotectedConfirmed: false,
    submitting: false,
    requireProtection: true,
  });
  assert.equal(equalEntry.sellReady, false);
  assert.ok(equalEntry.stopLossError && /cannot equal entry/i.test(equalEntry.stopLossError));
  assert.ok(equalEntry.takeProfitError && /cannot equal entry/i.test(equalEntry.takeProfitError));

  // Empty SL/TP & non-positive qty
  const emptyFields = validateTicketFields({
    accountsLoaded: true,
    hasAccount: true,
    symbol: "EURUSD=X",
    quote: freshQuote,
    barsLoading: false,
    orderSide: "buy",
    orderType: "market",
    qty: 0,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "",
    takeProfit: "",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "mt5_free",
    unprotectedConfirmed: false,
    submitting: false,
    requireProtection: true,
  });
  assert.equal(emptyFields.buyReady, false);
  assert.ok(emptyFields.qtyError);
  assert.ok(emptyFields.stopLossError);
  assert.ok(emptyFields.takeProfitError);

  // Valid BUY passes immediately
  const validBuy = validateTicketFields({
    accountsLoaded: true,
    hasAccount: true,
    symbol: "EURUSD=X",
    quote: freshQuote,
    barsLoading: false,
    orderSide: "buy",
    orderType: "market",
    qty: 10000,
    limitPrice: "",
    stopPrice: "",
    stopLoss: "1.0950",
    takeProfit: "1.1100",
    trailingStopPct: "",
    riskPctInput: "1.0",
    riskMode: "mt5_free",
    unprotectedConfirmed: false,
    submitting: false,
    requireProtection: true,
  });
  assert.equal(validBuy.buyReady, true);
  assert.equal(validBuy.stopLossError, null);
  assert.equal(validBuy.takeProfitError, null);
  assert.equal(validBuy.qtyError, null);

  // #5 Stale draft expiry & cross-session clearing
  const now = 1_750_000_000_000;
  const expiredParsed = parsePersistedTicketState(
    {
      symbol: "EURUSD=X",
      timeframe: "4h",
      orderType: "limit",
      lots: "0.25",
      limitPrice: "1.0900",
      stopLoss: "1.0850",
      takeProfit: "1.1050",
      riskPctInput: "1.5",
      savedAt: now - DRAFT_TTL_MS - 10_000,
      sessionId: "sess_A",
    },
    { nowMs: now, currentSessionId: "sess_A" },
  );
  assert.ok(expiredParsed);
  assert.equal(expiredParsed.draftExpired, true);
  assert.equal(expiredParsed.restoredDraftAt, null);
  assert.equal(expiredParsed.state.orderType, "market");
  assert.equal(expiredParsed.state.limitPrice, "");
  assert.equal(expiredParsed.state.stopLoss, "");
  assert.equal(expiredParsed.state.takeProfit, "");
  assert.equal(expiredParsed.state.symbol, "EURUSD=X");
  assert.equal(expiredParsed.state.riskPctInput, "1.5");

  // Different session also clears stale limit draft
  const crossSession = parsePersistedTicketState(
    {
      symbol: "GBPUSD=X",
      orderType: "limit",
      limitPrice: "1.2500",
      stopLoss: "1.2450",
      takeProfit: "1.2600",
      savedAt: now - 5_000,
      sessionId: "sess_OLD",
    },
    { nowMs: now, currentSessionId: "sess_NEW" },
  );
  assert.ok(crossSession);
  assert.equal(crossSession.draftExpired, true);
  assert.equal(crossSession.restoredDraftAt, null);
  assert.equal(crossSession.state.limitPrice, "");

  // Fresh same-session draft restores with visible timestamp
  const freshDraft = parsePersistedTicketState(
    {
      symbol: "GBPUSD=X",
      orderType: "limit",
      limitPrice: "1.2500",
      stopLoss: "1.2450",
      takeProfit: "1.2600",
      savedAt: now - 60_000,
      sessionId: "sess_LIVE",
    },
    { nowMs: now, currentSessionId: "sess_LIVE" },
  );
  assert.ok(freshDraft);
  assert.equal(freshDraft.draftExpired, false);
  assert.equal(freshDraft.restoredDraftAt, now - 60_000);
  assert.equal(freshDraft.state.limitPrice, "1.2500");
});

test("Simplified-UI #19, #21, Acceptance #10: journal deduplication, shared market session clock, and notification trade setup extraction", async () => {
  // #19 Journal deduplication at write time (repo) and read/analytics time (coach)
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_dedupe_journal");
  try {
    const baseTs = 1_750_000_000_000;
    const baseEntry = {
      accountId: "acc_main",
      orderId: "ord_aapl_close_1",
      symbol: "AAPL",
      market: "us",
      side: "sell" as const,
      qty: 10,
      entryPrice: 200,
      exitPrice: 210,
      grossPnlUsd: 101,
      feesUsd: 1,
      pnlUsd: 100,
      rMultiple: 2.0,
      strategyTag: "paper_close",
      setupTag: "breakout",
      sessionLabel: "New York",
      emotion: null,
      mistakes: [] as string[],
      notes: "Closed AAPL",
      openedAt: baseTs - 3_600_000,
      closedAt: baseTs,
    };
    const first = await repo.insertJournalEntry(baseEntry);
    // Re-insert same orderId AND same closed-trade signature without orderId (simulating duplicate writes)
    const dupByOrder = await repo.insertJournalEntry(baseEntry);
    const dupBySig = await repo.insertJournalEntry({ ...baseEntry, orderId: null });
    assert.equal(dupByOrder.id, first.id);
    assert.equal(dupBySig.id, first.id);
    const listed = await repo.listJournal(50);
    assert.equal(listed.length, 1);

    // Even if legacy DB already has 4 duplicate AAPL rows, dedupeJournalEntries + computeJournalAnalytics collapse them to 1
    const legacyDupes = [0, 1, 2, 3].map((i) => ({
      id: `j_dup_${i}`,
      userId: "user_dedupe_journal",
      accountId: "acc_main",
      orderId: "ord_legacy_aapl",
      symbol: "AAPL",
      market: "us",
      side: "sell" as const,
      qty: 5,
      entryPrice: 200,
      exitPrice: 210,
      grossPnlUsd: 51,
      feesUsd: 1,
      pnlUsd: 50,
      rMultiple: 1.5,
      strategyTag: "paper_close",
      setupTag: "breakout",
      sessionLabel: "New York",
      emotion: null,
      mistakes: [] as string[],
      notes: null,
      openedAt: baseTs - 3_600_000,
      closedAt: baseTs + i * 1000,
      createdAt: baseTs + i * 1000,
    }));
    const deduped = dedupeJournalEntries(legacyDupes);
    assert.equal(deduped.length, 1);
    const analytics = computeJournalAnalytics(legacyDupes);
    assert.equal(analytics.totalTrades, 1);
    assert.equal(analytics.netPnlUsd, 50);
    assert.equal(analytics.avgR, 1.5);
  } finally {
    db.close();
  }

  // #21 Shared Market Session Summary consistency (weekend vs open weekday)
  const saturday = new Date("2026-12-12T10:00:00Z"); // Saturday UTC
  const weekendSummary = getMarketSessionSummary(saturday);
  assert.equal(weekendSummary.fxOpen, false);
  assert.equal(weekendSummary.label, "Closed");
  assert.ok(weekendSummary.fxSessions.every((s) => !s.open));

  const tuesdayLondonNy = new Date("2026-12-15T14:00:00Z"); // Tuesday 14:00 UTC -> London + New York overlap
  const weekdaySummary = getMarketSessionSummary(tuesdayLondonNy);
  assert.equal(weekdaySummary.fxOpen, true);
  assert.ok(weekdaySummary.openSessionNames.includes("London"));
  assert.ok(weekdaySummary.openSessionNames.includes("New York"));
  assert.equal(weekdaySummary.label, "London + New York");
  assert.equal(weekdaySummary.asOf, tuesdayLondonNy.toISOString());

  // Acceptance #10: Notification Trade Setup extraction
  const fromSignal = extractNotificationTradeSetup({
    type: "signal",
    title: "Grade A BUY EURUSD=X",
    body: "Entry 1.1000 | SL 1.0950 | TP 1.1100",
    signal: {
      symbol: "EURUSD=X",
      direction: "buy",
      entry: 1.1,
      stopLoss: 1.095,
      takeProfit: 1.11,
      grade: "A",
      timeframe: "4h",
    },
  });
  assert.deepEqual(fromSignal, {
    symbol: "EURUSD=X",
    side: "buy",
    entry: 1.1,
    stopLoss: 1.095,
    takeProfit: 1.11,
    grade: "A",
    timeframe: "4h",
    note: "Grade A · 4h",
  });

  const fromTextOnly = extractNotificationTradeSetup({
    type: "signal",
    title: "SELL USDJPY=X 4H signal",
    body: "Entry 154.20 · SL 154.90 · TP 152.80",
  });
  assert.equal(fromTextOnly?.symbol, "USDJPY=X");
  assert.equal(fromTextOnly?.side, "sell");
  assert.equal(fromTextOnly?.entry, 154.2);
  assert.equal(fromTextOnly?.stopLoss, 154.9);
  assert.equal(fromTextOnly?.takeProfit, 152.8);
});

test("Release Gate P0: FX position sizing distinguishes exact math vs unavailable cross rates and never falls back to conv=1", async () => {
  // 1. Even when external quote provider is completely unavailable, EURUSD (quote=USD) and USDJPY (base=USD) resolve exactly
  setRiskQuoteProvider(async () => {
    throw new Error("market data provider offline");
  });

  const eurusd = await calculatePositionSize({
    symbol: "EURUSD=X",
    entry: 1.1000,
    stopLoss: 1.0950,
    takeProfit: 1.1100,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(eurusd.exact, true);
  assert.equal(eurusd.affordable, true);
  assert.equal(eurusd.convToUsd, 1);
  assert.equal(eurusd.pipValueUsdPerLot, 10);
  assert.equal(eurusd.lots, 2);
  assert.equal(eurusd.qty, 200_000);

  // USDJPY at 150.00 -> convToUsd = 1 / 150, pip value per lot = 100,000 * 0.01 / 150 = $6.6667
  const usdjpy = await calculatePositionSize({
    symbol: "USDJPY=X",
    entry: 150.0,
    stopLoss: 149.5, // 50 pips
    takeProfit: 151.0,
    riskPct: 1.0, // $1,000 risk -> 1000 / (50 * 6.6667) = 3.00 lots
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(usdjpy.exact, true);
  assert.equal(usdjpy.affordable, true);
  assert.ok(Math.abs(usdjpy.convToUsd - 1 / 150) < 1e-6);
  assert.ok(Math.abs((usdjpy.pipValueUsdPerLot ?? 0) - 6.67) < 0.05);
  assert.equal(usdjpy.lots, 3);
  assert.equal(usdjpy.qty, 300_000);

  // 2. Cross pairs WITHOUT available quote conversion MUST fail closed: qty=0, lots=0, affordable=false, exact=false, warning names pair
  for (const [symbol, entry, stopLoss, expectedMissing] of [
    ["EURGBP=X", 0.855, 0.851, "GBP/USD"],
    ["GBPJPY=X", 190.0, 189.5, "JPY/USD"],
    ["EURCHF=X", 0.96, 0.955, "CHF/USD"],
    ["AUDCAD=X", 0.90, 0.895, "CAD/USD"],
  ] as const) {
    const res = await calculatePositionSize({
      symbol,
      entry,
      stopLoss,
      riskPct: 1.0,
      nav: 100_000,
      cash: 100_000,
      leverageLimit: 20,
    });
    assert.equal(res.qty, 0, `${symbol} must return qty=0 when ${expectedMissing} is unavailable`);
    assert.equal(res.lots, 0, `${symbol} must return lots=0 when ${expectedMissing} is unavailable`);
    assert.equal(res.affordable, false, `${symbol} must not be affordable without exact conversion`);
    assert.equal(res.exact, false, `${symbol} must set exact=false without conversion`);
    assert.equal(res.pipValueUsdPerLot, null);
    assert.ok(
      res.warnings.some((w) => w.includes(expectedMissing)),
      `${symbol} warnings should mention ${expectedMissing}, got: ${res.warnings.join("; ")}`,
    );
  }

  // 3. Invalid (zero / NaN) cross rate returned by quote provider also fails closed
  setRiskQuoteProvider(async () => ({ price: 0, currency: "USD" }));
  const badZeroCross = await calculatePositionSize({
    symbol: "GBPJPY=X",
    entry: 190.0,
    stopLoss: 189.5,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(badZeroCross.qty, 0);
  assert.equal(badZeroCross.lots, 0);
  assert.equal(badZeroCross.exact, false);
  assert.equal(badZeroCross.affordable, false);

  // 4. Cross pairs WITH valid cross quotes calculate exact pip values and sizes
  setRiskQuoteProvider(async (symbol) => {
    const s = symbol.toUpperCase();
    if (s === "GBPUSD=X") return { price: 1.25, currency: "USD" };
    if (s === "USDJPY=X") return { price: 150.0, currency: "JPY" };
    if (s === "USDCHF=X") return { price: 0.90, currency: "CHF" };
    throw new Error(`unexpected symbol ${s}`);
  });

  const eurgbpOk = await calculatePositionSize({
    symbol: "EURGBP=X",
    entry: 0.855,
    stopLoss: 0.851,
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
  });
  assert.equal(eurgbpOk.exact, true);
  assert.equal(eurgbpOk.affordable, true);
  assert.equal(eurgbpOk.pipValueUsdPerLot, 12.5);
  assert.equal(eurgbpOk.lots, 2);

  const gbpjpyOk = await calculatePositionSize({
    symbol: "GBPJPY=X",
    entry: 190.0,
    stopLoss: 189.5, // 50 pips, pipValue ~$6.667 -> $1000 / (50 * 6.6667) = 3.00 lots (notional capped by margin/exposure? $190*300k/150 = $380k -> capped by 25% exposure = $25k -> ~19,736 units -> 0.19 lots)
    riskPct: 1.0,
    nav: 100_000,
    cash: 100_000,
    leverageLimit: 20,
    maxSymbolExposurePct: 100,
  });
  assert.equal(gbpjpyOk.exact, true);
  assert.equal(gbpjpyOk.affordable, true);
  assert.ok(Math.abs((gbpjpyOk.pipValueUsdPerLot ?? 0) - 6.67) < 0.05);
  assert.ok((gbpjpyOk.lots ?? 0) > 0);
});

test("Release Gate P0: kill switch is enforced at execution boundary across auto-trade tasks, async entry, and limit fills while allowing protective exits and stop-outs", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db, "user_ks_exec");
  await repo.setRiskLimits({
    maxRiskPerTradePct: 50,
    maxDailyLossPct: 90,
    maxDrawdownPct: 90,
    maxOpenPositions: 10,
    maxLeverage: 20,
    maxSymbolExposurePct: 100,
    blockDuringHighImpactNews: false,
  });

  let liveEur = 1.1;
  let liveGbp = 1.25;
  let liveAapl = 100;
  let triggerKillSwitchDuringQuote = false;

  setRiskQuoteProvider(async (symbol) => {
    if (symbol.includes("GBP")) return { price: liveGbp, currency: "USD" };
    if (symbol.includes("EUR")) return { price: liveEur, currency: "USD" };
    return { price: liveAapl, currency: "USD" };
  });

  setPaperProviders({
    clock: OPEN_CLOCK,
    quote: async (symbol) => {
      if (triggerKillSwitchDuringQuote) {
        triggerKillSwitchDuringQuote = false;
        await repo.setGlobalKillSwitch({
          engaged: true,
          reason: "Mid-flight emergency halt",
          actorUserId: "user_ks_exec",
          actorUsername: "owner",
        });
      }
      if (symbol.includes("GBP")) {
        return { symbol, market: "forex", price: liveGbp, currency: "USD", source: "mock" };
      }
      if (symbol.includes("EUR")) {
        return { symbol, market: "forex", price: liveEur, currency: "USD", source: "mock" };
      }
      return { symbol, market: "us", price: liveAapl, currency: "USD", source: "mock" };
    },
  });

  try {
    const acc = await repo.createAccount({ name: "KillSwitchAcct", baseCurrency: "USD", startingCash: 100_000 });

    // 1. Open one protected equity position + one pending limit order BEFORE kill switch engages
    const initOrder = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: 20,
      stopLoss: 95,
      takeProfit: 110,
    });
    assert.equal(initOrder.ok, true);

    const pendingLim = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "EURUSD=X",
      side: "buy",
      type: "limit",
      qty: 10_000,
      limitPrice: 1.08,
      stopLoss: 1.07,
      takeProfit: 1.11,
    });
    assert.equal(pendingLim.ok, true);

    // Also open an unprotected leveraged FX position on a second account to verify stop-out still liquidates under kill switch
    const stopOutAcc = await repo.createAccount({ name: "StopOutUnderKS", baseCurrency: "USD", startingCash: 10_000 });
    liveEur = 1.0;
    const fxRisky = await placePaperOrder(repo, {
      accountId: stopOutAcc.id,
      symbol: "EURUSD=X",
      side: "buy",
      type: "market",
      qty: 150_000,
      allowUnprotected: true,
      bypassRiskCheck: true,
    });
    assert.equal(fxRisky.ok, true);
    liveEur = 1.1;

    // 2. Create a scheduled auto-trade task scanning 2 Grade A symbols; engage kill switch mid-task during symbol #1
    const task = await repo.createTask({
      name: "AutoTaskKS",
      symbols: ["EURUSD=X", "GBPUSD=X"],
      timeframe: "4h",
      intervalMin: 15,
      minStrength: 60,
      autoTrade: true,
      autoTradeAccountId: acc.id,
      autoTradeMinGrade: "B",
      autoTradeRiskPct: 1,
      autoTradeMaxTradesPerRun: 2,
    });
    assert.ok(task);

    const taskRes = await runTaskNow(repo, task.id, {
      analyzeFn: async (symbol) => {
        // Engage global kill switch while task is already running!
        await repo.setGlobalKillSwitch({
          engaged: true,
          reason: "Activated during running auto-trade task",
          actorUserId: "user_ks_exec",
          actorUsername: "owner",
        });
        const entry = symbol === "EURUSD=X" ? 1.1 : 1.25;
        return {
          symbol,
          market: "forex",
          timeframe: "4h",
          direction: "buy",
          grade: "A",
          qualityScore: 86,
          strength: 86,
          score: 86,
          confidence: 80,
          setup: "trend_pullback",
          regime: "trending_bull",
          price: entry,
          entry,
          stopLoss: Number((entry - 0.005).toFixed(5)),
          takeProfit: Number((entry + 0.01).toFixed(5)),
          riskReward: 2,
          rr: 2,
          winProb: 60,
          edgeR: 0.45,
          costR: 0.05,
          atr: 0.004,
          rsi: 55,
          adx: 30,
          reasons: ["test"],
          risks: [],
          rationale: "test",
          timeHorizon: "1–3 days",
          sentimentSummary: "test",
          analyzedAt: new Date().toISOString(),
          marketOpen: true,
          tradePlan: null,
          dataQuality: { status: "verified", freshSources: 2, spreadPct: 0.01, lagSec: 1, blockedBy: null },
        } as unknown as SignalCandidate;
      },
    });
    assert.equal(taskRes.autoTrades.filter((t) => t.ok).length, 0, "auto-trade task must place 0 orders once kill switch engages mid-run");
    assert.match(taskRes.summary, /kill switch|paused|blocked/i);

    // 3. Pending limit order must NOT fill while kill switch is engaged even when price crosses limit
    liveEur = 1.075;
    assert.equal(await refreshLimitOrders(repo, acc.id), 0, "pending limit fill must be blocked while kill switch is engaged");

    // 4. Async race: kill switch engages AFTER initial check during quote fetch -> execution boundary blocks order
    await repo.setGlobalKillSwitch({
      engaged: false,
      reason: null,
      actorUserId: "user_ks_exec",
      actorUsername: "owner",
    });
    triggerKillSwitchDuringQuote = true;
    const beforeCount = (await repo.listOrders(acc.id)).length;
    const raceOrder = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "GBPUSD=X",
      side: "buy",
      type: "market",
      qty: 10_000,
      stopLoss: 1.24,
      takeProfit: 1.27,
    });
    assert.equal(raceOrder.ok, false, "order must be rejected at execution boundary if kill switch engages mid-flight");
    assert.match(raceOrder.message, /kill switch/i);
    assert.equal((await repo.listOrders(acc.id)).length, beforeCount, "0 orders written when blocked at boundary");

    // 5. While kill switch IS engaged, protective SL/TP exit MUST STILL execute to close open risk safely
    liveAapl = 94; // crosses SL=95
    const protRes = await evaluateProtectiveOrders(repo, acc.id);
    assert.equal(protRes.triggered, 1, "protective SL exit must still execute while kill switch is engaged");
    const accAfterSl = await getAccountSnapshot(repo, acc.id);
    assert.equal(accAfterSl?.positions.length, 0);

    // 6. Emergency margin stop-out MUST STILL liquidate underwater leveraged position while kill switch is engaged
    liveEur = 0.955;
    const stopOutRes = await evaluateProtectiveOrders(repo, stopOutAcc.id);
    assert.equal(stopOutRes.stopOuts, 1, "emergency margin stop-out must still execute while kill switch is engaged");
    const stopOutAfter = await getAccountSnapshot(repo, stopOutAcc.id);
    assert.equal(stopOutAfter?.positions.length, 0);
  } finally {
    setPaperProviders({ clock: marketClock });
    db.close();
  }
});











