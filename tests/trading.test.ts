import test from "node:test";
import assert from "node:assert/strict";
import { runBacktest } from "../server/backtest/engine.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { computeJournalAnalytics } from "../server/journal/coach.ts";
import { buildSystemPromptForIntent, classifyChatIntent } from "../server/agent/agent.ts";
import { detectMarket } from "../server/market/detect.ts";
import { searchSymbols } from "../server/market/search.ts";
import { marketClock } from "../server/market/time.ts";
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
  deriveGradeAndQuality,
} from "../server/signals/engine.ts";
import { computeSignalStats, evaluatePath } from "../server/signals/outcomes.ts";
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
  evaluateOrderReadiness,
  fmtInputPrice,
  fmtInputQty,
  validateRiskPct,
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





