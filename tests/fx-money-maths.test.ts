import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFxConversionMeta,
  computeOrderMetricsShared,
  computePnlUsdShared,
  formatCurrencyToUsdLabel,
  parseFxPairShared,
} from "../shared/fx-math.ts";
import {
  buildRiskDashboard,
  calculatePositionSize,
  getRiskQuoteProvider,
  resolveFxPairConversion,
  setRiskQuoteProvider,
} from "../server/risk/manager.ts";
import { computeOrderCostBreakdown, buildPositionChartLevels } from "../src/lib/ticket.ts";
import { evaluateCandleFreshness } from "../src/components/CandlestickChart.tsx";
import { computeSignalStats } from "../server/signals/outcomes.ts";
import { buildCalibrationReport, type CalibrationSignalSample } from "../server/signals/calibration.ts";
import { detectMarket } from "../server/market/detect.ts";
import type { PaperBrokerProfile, ProtectiveOrder } from "../src/lib/types.ts";

// Live market snapshot from 2026-12-16 retest
const LIVE_RATES: Record<string, number> = {
  "USDJPY=X": 162.08,
  "AUDUSD=X": 0.6402,
  "EURUSD=X": 1.0713,
  "USDCHF=X": 0.8716,
  "GBPUSD=X": 1.264,
  "AUDJPY=X": 103.7636, // 0.6402 * 162.08
  "EURJPY=X": 173.6363, // 1.0713 * 162.08
  "EURAUD=X": 1.673383, // 1.0713 / 0.6402
  "GBPCHF=X": 1.1017, // 1.264 * 0.8716
  "EURCHF=X": 0.9337, // 1.0713 * 0.8716
};

const ONYS_STANDARD_BROKER: PaperBrokerProfile = {
  id: "onys_kapital_standard",
  name: "Onys Kapital Standard",
  brand: "Onys Kapital",
  accountType: "Standard",
  platform: "MT5",
  commissionPerLotPerSideUsd: 0,
  feeBps: 0,
  spreadBps: { forex: 1, metals: 8, crypto: 15, us: 5, hk: 5, a_share: 5, global: 6 },
  slippageBps: 0,
  fxLeverage: 500,
  cfdLeverage: 100,
  marginCallPct: 100,
  stopOutPct: 50,
  depositBonusPct: 0,
  swapBpsPerDay: 0,
  notes: "Onys Kapital Standard 1:500 FX leverage",
};

function installMockRiskQuotes(): () => void {
  const prev = getRiskQuoteProvider();
  setRiskQuoteProvider(async (sym: string) => {
    const upper = sym.toUpperCase();
    const price = LIVE_RATES[upper];
    if (price != null) {
      return { price, asOf: new Date().toISOString(), stale: false, source: "mock_live" };
    }
    throw new Error(`No mock quote for ${upper}`);
  });
  return () => setRiskQuoteProvider(prev);
}

// ---------------------------------------------------------------------------
// UNIT TESTS: Shared FX conversion maths across USD-base, JPY-cross, AUD-cross, CHF-quote
// ---------------------------------------------------------------------------

test("shared/fx-math: unit conversion across USD-base, JPY-cross, AUD-cross, and CHF-quote pairs", () => {
  // 1. USD-base: USDJPY
  const usdjpyPair = parseFxPairShared("USDJPY=X");
  assert.deepEqual(usdjpyPair, { base: "USD", quote: "JPY" });
  const usdjpyMeta = buildFxConversionMeta({
    symbol: "USDJPY=X",
    entryPrice: LIVE_RATES["USDJPY=X"],
  });
  assert.ok(Math.abs(usdjpyMeta.quoteToUsd - 1 / 162.08) < 1e-9);
  assert.equal(usdjpyMeta.baseToUsd, 1);
  assert.match(usdjpyMeta.conversionRateLabel, /JPY→USD @ 1\/162\.08/);

  // 2. USD-base: USDCHF
  const usdchfMeta = buildFxConversionMeta({
    symbol: "USDCHF=X",
    entryPrice: LIVE_RATES["USDCHF=X"],
  });
  assert.ok(Math.abs(usdchfMeta.quoteToUsd - 1 / 0.8716) < 1e-9);
  assert.equal(usdchfMeta.baseToUsd, 1);
  assert.match(usdchfMeta.conversionRateLabel, /CHF→USD @ 1\/0\.8716/);

  // 3. JPY-cross: AUDJPY
  const audjpyMeta = buildFxConversionMeta({
    symbol: "AUDJPY=X",
    entryPrice: LIVE_RATES["AUDJPY=X"],
    quoteToUsd: 1 / LIVE_RATES["USDJPY=X"],
    quoteRateRaw: LIVE_RATES["USDJPY=X"],
    quoteRatePair: "USDJPY=X",
    baseToUsd: LIVE_RATES["AUDUSD=X"],
    baseRateRaw: LIVE_RATES["AUDUSD=X"],
    baseRatePair: "AUDUSD=X",
  });
  assert.ok(Math.abs(audjpyMeta.quoteToUsd - 1 / 162.08) < 1e-9);
  assert.ok(Math.abs(audjpyMeta.baseToUsd - 0.6402) < 1e-9);
  assert.match(audjpyMeta.conversionRateLabel, /JPY→USD @ 1\/162\.08/);
  assert.match(audjpyMeta.conversionRateLabel, /AUD→USD @ 0\.6402/);

  // 4. AUD-cross: EURAUD
  const euraudMeta = buildFxConversionMeta({
    symbol: "EURAUD=X",
    entryPrice: LIVE_RATES["EURAUD=X"],
    quoteToUsd: LIVE_RATES["AUDUSD=X"],
    quoteRateRaw: LIVE_RATES["AUDUSD=X"],
    quoteRatePair: "AUDUSD=X",
    baseToUsd: LIVE_RATES["EURUSD=X"],
    baseRateRaw: LIVE_RATES["EURUSD=X"],
    baseRatePair: "EURUSD=X",
  });
  assert.ok(Math.abs(euraudMeta.quoteToUsd - 0.6402) < 1e-9);
  assert.ok(Math.abs(euraudMeta.baseToUsd - 1.0713) < 1e-9);
  assert.match(euraudMeta.conversionRateLabel, /AUD→USD @ 0\.6402/);
  assert.match(euraudMeta.conversionRateLabel, /EUR→USD @ 1\.0713/);

  // 5. CHF-quote: GBPCHF & EURCHF
  const gbpchfMeta = buildFxConversionMeta({
    symbol: "GBPCHF=X",
    entryPrice: LIVE_RATES["GBPCHF=X"],
    quoteToUsd: 1 / LIVE_RATES["USDCHF=X"],
    quoteRateRaw: LIVE_RATES["USDCHF=X"],
    quoteRatePair: "USDCHF=X",
    baseToUsd: LIVE_RATES["GBPUSD=X"],
    baseRateRaw: LIVE_RATES["GBPUSD=X"],
    baseRatePair: "GBPUSD=X",
  });
  const gbpchfMetrics = computeOrderMetricsShared({
    symbol: "GBPCHF=X",
    side: "buy",
    qty: 10_000, // 0.10 lot
    entryPrice: LIVE_RATES["GBPCHF=X"],
    stopLoss: LIVE_RATES["GBPCHF=X"] - 0.004, // 40 pips = 40 CHF
    equity: 98_200,
    spreadBps: 1,
    commissionPerLotPerSideUsd: 0,
    feeBps: 0,
    leverage: 500,
    fxConversion: gbpchfMeta,
  });
  // Price risk = 10,000 * 0.004 / 0.8716 = $45.89
  assert.ok(Math.abs((gbpchfMetrics.priceRiskUsd ?? 0) - (10_000 * 0.004) / 0.8716) < 0.02);
  // Notional = 10,000 * 1.264 = $12,640
  assert.ok(Math.abs(gbpchfMetrics.notionalUsd - 12_640) < 0.05);
  // P/L helper check for EURCHF: +0.0025 move on 0.10 lot = +25 CHF / 0.8716 = +$28.68
  const eurchfPnl = computePnlUsdShared({
    signedQty: 10_000,
    entryPrice: 0.9337,
    exitOrMarkPrice: 0.9362,
    quoteToUsd: 1 / 0.8716,
  });
  assert.ok(Math.abs(eurchfPnl - 25 / 0.8716) < 0.02);
  assert.equal(
    formatCurrencyToUsdLabel("CHF", 1 / 0.8716, { pairSymbol: "USDCHF=X", rawPrice: 0.8716 }),
    "CHF→USD @ 1/0.8716",
  );
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 1: AUDJPY SELL 0.38, SL dist 0.146 @ live 2026-12-16 rates
// ---------------------------------------------------------------------------

test("Acceptance 1: AUDJPY SELL 0.38 (SL dist 0.146) converts risk, notional, spread, and 1:500 margin to USD", async () => {
  const restore = installMockRiskQuotes();
  try {
    const entry = LIVE_RATES["AUDJPY=X"]; // 103.7636
    const sl = Number((entry + 0.146).toFixed(4)); // SELL SL above entry
    const fxConv = await resolveFxPairConversion("AUDJPY=X", entry);

    assert.equal(fxConv.exact, true);
    assert.ok(Math.abs(fxConv.quoteToUsd - 1 / 162.08) < 1e-9);
    assert.ok(Math.abs(fxConv.baseToUsd - 0.6402) < 1e-9);

    const breakdown = computeOrderCostBreakdown({
      symbol: "AUDJPY=X",
      market: "forex",
      side: "sell",
      qty: 38_000, // 0.38 lots
      entryPrice: entry,
      stopLoss: sl,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: fxConv,
    });

    const expectedPriceRisk = (38_000 * 0.146) / 162.08; // $34.23
    const expectedNotional = 38_000 * 0.6402; // $24,327.60
    const expectedSpread = (expectedNotional * 1) / 10_000 / 2; // half-spread 1bp => ~$1.22
    const expectedTotalRisk = expectedPriceRisk + expectedSpread; // ~$35.45
    const expectedMargin = expectedNotional / 500; // $48.66

    assert.ok(
      Math.abs((breakdown.priceRiskUsd ?? 0) - expectedPriceRisk) < 0.05,
      `Expected price risk ≈ $${expectedPriceRisk.toFixed(2)}, got $${breakdown.priceRiskUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.notionalUsd - expectedNotional) < 1.0,
      `Expected notional ≈ $${expectedNotional.toFixed(2)}, got $${breakdown.notionalUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.spreadCostUsd - expectedSpread) < 0.05,
      `Expected spread ≈ $${expectedSpread.toFixed(2)}, got $${breakdown.spreadCostUsd}`,
    );
    assert.ok(
      Math.abs((breakdown.riskUsd ?? 0) - expectedTotalRisk) < 0.05,
      `Expected total risk ≈ $${expectedTotalRisk.toFixed(2)}, got $${breakdown.riskUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.marginUsd - expectedMargin) < 0.05,
      `Expected 1:500 margin ≈ $${expectedMargin.toFixed(2)}, got $${breakdown.marginUsd}`,
    );
    assert.match(breakdown.conversionRateLabel, /JPY→USD @ 1\/162\.08/);
    assert.match(breakdown.conversionRateLabel, /AUD→USD @ 0\.6402/);
    assert.match(breakdown.leverageSourceLabel, /1:500/);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 2: EURJPY SELL 0.10, SL dist 0.252 @ live 2026-12-16 rates
// ---------------------------------------------------------------------------

test("Acceptance 2: EURJPY SELL 0.10 (SL dist 0.252) converts risk, notional, spread, and 1:500 margin to USD", async () => {
  const restore = installMockRiskQuotes();
  try {
    const entry = LIVE_RATES["EURJPY=X"]; // 173.6363
    const sl = Number((entry + 0.252).toFixed(4));
    const fxConv = await resolveFxPairConversion("EURJPY=X", entry);

    const breakdown = computeOrderCostBreakdown({
      symbol: "EURJPY=X",
      market: "forex",
      side: "sell",
      qty: 10_000, // 0.10 lots
      entryPrice: entry,
      stopLoss: sl,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: fxConv,
    });

    const expectedPriceRisk = (10_000 * 0.252) / 162.08; // $15.55
    const expectedNotional = 10_000 * 1.0713; // $10,713.00
    const expectedSpread = (expectedNotional * 1) / 10_000 / 2; // ~$0.54
    const expectedMargin = expectedNotional / 500; // $21.43

    assert.ok(
      Math.abs((breakdown.priceRiskUsd ?? 0) - expectedPriceRisk) < 0.05,
      `Expected price risk ≈ $${expectedPriceRisk.toFixed(2)}, got $${breakdown.priceRiskUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.notionalUsd - expectedNotional) < 1.0,
      `Expected notional ≈ $${expectedNotional.toFixed(2)}, got $${breakdown.notionalUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.spreadCostUsd - expectedSpread) < 0.05,
      `Expected spread ≈ $${expectedSpread.toFixed(2)}, got $${breakdown.spreadCostUsd}`,
    );
    assert.ok(
      Math.abs(breakdown.marginUsd - expectedMargin) < 0.05,
      `Expected 1:500 margin ≈ $${expectedMargin.toFixed(2)}, got $${breakdown.marginUsd}`,
    );
    assert.match(breakdown.conversionRateLabel, /JPY→USD @ 1\/162\.08/);
    assert.match(breakdown.conversionRateLabel, /EUR→USD @ 1\.0713/);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 3: EURAUD 0.10 conversion + BigBasket Auto-Size @ 0.5% Risk in MT5 Free Mode
// ---------------------------------------------------------------------------

test("Acceptance 3: EURAUD 0.10 converts to USD AND Auto-Size on BigBasket ($98,200, 0.5% risk) returns ~0.96-0.97 lots (never below 0.01)", async () => {
  const restore = installMockRiskQuotes();
  try {
    const entry = LIVE_RATES["EURAUD=X"]; // 1.673383
    const slDist = 0.00791;
    const sl = Number((entry - slDist).toFixed(6));
    const fxConv = await resolveFxPairConversion("EURAUD=X", entry);

    // Part A: 0.10 lot confirmation metrics
    const breakdown010 = computeOrderCostBreakdown({
      symbol: "EURAUD=X",
      market: "forex",
      side: "buy",
      qty: 10_000,
      entryPrice: entry,
      stopLoss: sl,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: fxConv,
    });
    const expectedPriceRisk010 = 10_000 * slDist * 0.6402; // $50.64
    const expectedNotional010 = 10_000 * 1.0713; // $10,713.00
    const expectedMargin010 = expectedNotional010 / 500; // $21.43

    assert.ok(Math.abs((breakdown010.priceRiskUsd ?? 0) - expectedPriceRisk010) < 0.05);
    assert.ok(Math.abs(breakdown010.notionalUsd - expectedNotional010) < 1.0);
    assert.ok(Math.abs(breakdown010.marginUsd - expectedMargin010) < 0.05);

    // Part B: Auto-size on BigBasket ($98,200 equity, MT5 Free Mode, existing exposure already > 25%)
    const sized = await calculatePositionSize({
      symbol: "EURAUD=X",
      nav: 98_200,
      cash: 98_200,
      riskPct: 0.5,
      entry,
      stopLoss: sl,
      takeProfit: Number((entry + slDist * 2).toFixed(6)),
      marginLeverage: 500,
      brokerName: ONYS_STANDARD_BROKER.name,
      maxSymbolExposurePct: null, // MT5 Free Mode: advisory only, not hard-capped
      advisoryMaxSymbolExposurePct: 25,
      existingSymbolNotionalUsd: 32_000, // already 32.6% > 25% advisory cap
      riskMode: "mt5_free",
    });

    // Target risk = 0.5% of $98,200 = $491.00
    // Per 0.01 lot (1,000 units) risk = 1,000 * 0.00791 * 0.6402 = $5.063982
    // Floor(491 / 5.063982) = 96 micro-lots => 0.96 lots (96,000 units)
    assert.equal(sized.exposureCapMode, "advisory");
    assert.equal(sized.advisoryExposureExceeded, true, "Should still flag advisory exposure warning");
    assert.ok(
      !sized.appliedCaps.some((c) => /exposure/i.test(c)),
      "MT5 Free Mode must NOT hard-cap lots via 25% exposure cap",
    );
    assert.ok(
      sized.lots != null && sized.lots >= 0.95 && sized.lots <= 0.98,
      `Expected 0.96–0.97 lots on $98,200 @ 0.5% risk, got ${sized.lots} (qty=${sized.qty})`,
    );
    assert.ok(
      sized.riskAmountUsd >= 480 && sized.riskAmountUsd <= 495,
      `Expected riskAmountUsd ≈ $486–$491, got $${sized.riskAmountUsd}`,
    );
    const expectedSizedNotional = sized.qty * 1.0713;
    const expectedSizedMargin = expectedSizedNotional / 500;
    assert.ok(Math.abs(sized.notionalUsd - expectedSizedNotional) < 2.0);
    assert.ok(Math.abs(sized.marginRequiredUsd - expectedSizedMargin) < 0.1);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 4 (NO REGRESSION): USDJPY 0.24 & USDCHF 0.10 exact match
// ---------------------------------------------------------------------------

test("Acceptance 4 (No Regression): USDJPY BUY 0.24 ($32.01 risk) and USDCHF BUY 0.10 ($28.99 risk) match hand calc exactly", async () => {
  const restore = installMockRiskQuotes();
  try {
    // USDJPY BUY 0.24: risk $32.01 => SL dist = 32.01 * 162.08 / 24,000 = 0.2161742
    const usdjpyEntry = 162.08;
    const usdjpySlDist = (32.01 * 162.08) / 24_000;
    const usdjpyConv = await resolveFxPairConversion("USDJPY=X", usdjpyEntry);
    const usdjpyBreakdown = computeOrderCostBreakdown({
      symbol: "USDJPY=X",
      market: "forex",
      side: "buy",
      qty: 24_000,
      entryPrice: usdjpyEntry,
      stopLoss: usdjpyEntry - usdjpySlDist,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: usdjpyConv,
    });
    assert.ok(Math.abs((usdjpyBreakdown.priceRiskUsd ?? 0) - 32.01) < 0.02);
    assert.ok(Math.abs(usdjpyBreakdown.notionalUsd - 24_000) < 0.05);
    assert.ok(Math.abs(usdjpyBreakdown.marginUsd - 48.0) < 0.05);

    // USDCHF BUY 0.10: risk $28.99 => SL dist = 28.99 * 0.8716 / 10,000 = 0.0025267684
    const usdchfEntry = 0.8716;
    const usdchfSlDist = (28.99 * 0.8716) / 10_000;
    const usdchfConv = await resolveFxPairConversion("USDCHF=X", usdchfEntry);
    const usdchfBreakdown = computeOrderCostBreakdown({
      symbol: "USDCHF=X",
      market: "forex",
      side: "buy",
      qty: 10_000,
      entryPrice: usdchfEntry,
      stopLoss: usdchfEntry - usdchfSlDist,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: usdchfConv,
    });
    assert.ok(Math.abs((usdchfBreakdown.priceRiskUsd ?? 0) - 28.99) < 0.02);
    assert.ok(Math.abs(usdchfBreakdown.notionalUsd - 10_000) < 0.05);
    assert.ok(Math.abs(usdchfBreakdown.marginUsd - 20.0) < 0.05);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 5: Margin parity across Ticket, Auto-Size, and Confirmation Modal
// ---------------------------------------------------------------------------

test("Acceptance 5: Ticket, Auto-Size, and Confirmation Modal compute identical margin to the penny", async () => {
  const restore = installMockRiskQuotes();
  try {
    const entry = LIVE_RATES["AUDJPY=X"];
    const sl = Number((entry + 0.146).toFixed(4));
    const fxConv = await resolveFxPairConversion("AUDJPY=X", entry);

    // 1. Auto-size picks qty & margin using broker leverage (1:500)
    const sized = await calculatePositionSize({
      symbol: "AUDJPY=X",
      nav: 98_200,
      cash: 98_200,
      riskPct: 0.5,
      entry,
      stopLoss: sl,
      marginLeverage: ONYS_STANDARD_BROKER.fxLeverage,
      brokerName: ONYS_STANDARD_BROKER.name,
      maxSymbolExposurePct: null,
      advisoryMaxSymbolExposurePct: 25,
      riskMode: "mt5_free",
    });

    // 2. Ticket preview & 3. Confirmation modal both call computeOrderCostBreakdown with same broker & fxConversion
    const ticketBreakdown = computeOrderCostBreakdown({
      symbol: "AUDJPY=X",
      market: "forex",
      side: "sell",
      qty: sized.qty,
      entryPrice: entry,
      stopLoss: sl,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: fxConv,
    });
    const confirmBreakdown = computeOrderCostBreakdown({
      symbol: "AUDJPY=X",
      market: "forex",
      side: "sell",
      qty: sized.qty,
      entryPrice: entry,
      stopLoss: sl,
      equity: 98_200,
      broker: ONYS_STANDARD_BROKER,
      fxConversion: sized.fxConversion ?? fxConv,
    });

    assert.equal(ticketBreakdown.marginUsd, confirmBreakdown.marginUsd);
    assert.ok(
      Math.abs(sized.marginRequiredUsd - ticketBreakdown.marginUsd) <= 0.01,
      `Auto-size margin ($${sized.marginRequiredUsd}) must match Ticket/Confirm margin ($${ticketBreakdown.marginUsd})`,
    );
    assert.equal(sized.marginLeverage, 500);
    assert.equal(ticketBreakdown.leverage, 500);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 6: Home-row chart levels (Entry + split SL/TP tranches) & Candle Freshness
// ---------------------------------------------------------------------------

test("Acceptance 6: buildPositionChartLevels includes Entry + all split SL/TP tranches; candle freshness flags stale candles", () => {
  const createdMs = Date.parse("2026-12-16T07:00:00.000Z");
  const makePo = (
    id: string,
    kind: ProtectiveOrder["kind"],
    triggerPrice: number,
    status: ProtectiveOrder["status"],
    offsetMs: number,
  ): ProtectiveOrder => ({
    id,
    accountId: "acc-1",
    symbol: "AUDJPY=X",
    side: "buy",
    kind,
    qty: 19_000,
    triggerPrice,
    trailDistance: null,
    highWaterMark: null,
    ocoGroupId: null,
    parentOrderId: null,
    status,
    triggeredOrderId: null,
    note: null,
    createdAt: createdMs + offsetMs,
    triggeredAt: null,
  });

  const protectives: ProtectiveOrder[] = [
    makePo("sl-1", "sl", 103.91, "active", 0),
    makePo("sl-2", "sl", 104.05, "active", 1000),
    makePo("tp-1", "tp", 103.45, "active", 2000),
    makePo("tp-2", "tp", 103.10, "active", 3000),
    makePo("inactive-sl", "sl", 105.0, "canceled", -1000),
  ];

  const levels = buildPositionChartLevels({
    symbol: "AUDJPY=X",
    entryPrice: 103.7636,
    protectiveOrders: protectives,
  });

  assert.equal(levels.entry, 103.7636);
  assert.equal(levels.stopLoss, 103.91);
  assert.equal(levels.takeProfit, 103.45);
  assert.equal(levels.tranches.length, 4, "Should include all 4 active split SL/TP tranches");
  assert.deepEqual(
    levels.tranches.map((t) => t.label),
    ["SL 1", "SL 2", "TP 1", "TP 2"],
  );

  // Candle freshness: 1h candles stuck 6 hours behind a live open-market quote must flag stale
  const staleCheck = evaluateCandleFreshness({
    bars: [
      {
        ts: Date.parse("2026-12-16T02:00:00.000Z"),
        date: "2026-12-16T02:00:00.000Z",
        open: 103.5,
        high: 103.8,
        low: 103.4,
        close: 103.7,
        volume: 1000,
      },
    ],
    timeframe: "1h",
    quoteAsOf: "2026-12-16T08:05:00.000Z",
    marketOpen: true,
  });
  assert.equal(staleCheck.stale, true);
  assert.ok(staleCheck.candleLagSec != null && staleCheck.candleLagSec >= 6 * 3600);

  // Fresh 1h candle within current hour must NOT be flagged stale
  const freshCheck = evaluateCandleFreshness({
    bars: [
      {
        ts: Date.parse("2026-12-16T07:00:00.000Z"),
        date: "2026-12-16T07:00:00.000Z",
        open: 103.6,
        high: 103.8,
        low: 103.5,
        close: 103.76,
        volume: 1000,
      },
    ],
    timeframe: "1h",
    quoteAsOf: "2026-12-16T08:05:00.000Z",
    marketOpen: true,
  });
  assert.equal(freshCheck.stale, false);
});

// ---------------------------------------------------------------------------
// ACCEPTANCE TEST 7: Calibration / Track Record math & DEGRADED preservation
// ---------------------------------------------------------------------------

test("Acceptance 7: Avg Net R = Total Net R / n, segment n sums equal cleaned header n, regime propagates, DEGRADED stays suppressed", () => {
  const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);
  const grades = ["A", "B", "C", "D"];
  const regimes = ["trending_up", "trending_down", "ranging", "volatile_expansion"];

  const outcomeRows: Parameters<typeof computeSignalStats>[0] = [];
  const calibSamples: CalibrationSignalSample[] = [];

  for (let i = 0; i < 40; i++) {
    const isWin = i % 3 === 0;
    const isExp = i % 10 === 9;
    const status = isExp ? "expired" : isWin ? "win" : "loss";
    const rMultiple = isExp ? 0 : isWin ? 1.8 : -1.0;
    const costR = 0.08;
    const netR = rMultiple - costR;
    // Deliberately inverted probability in OOS test slice so calibration degrades vs raw
    const prob = i < 28 ? (isWin ? 0.72 : 0.35) : (isWin ? 0.32 : 0.78);
    const createdAt = baseMs + i * 24 * 3_600_000; // spaced 1 day apart so non-overlapping
    const exitTs = createdAt + 4 * 3_600_000;
    const symbol = i % 2 === 0 ? "EURUSD=X" : "USDJPY=X";
    const timeframe = i % 2 === 0 ? "4h" : "1d";
    const grade = grades[i % grades.length];
    const regime = regimes[i % regimes.length];

    outcomeRows.push({
      id: `sig-${i}`,
      symbol,
      market: "forex",
      direction: i % 2 === 0 ? "buy" : "sell",
      timeframe,
      setup: "Breakout",
      grade,
      status,
      rMultiple,
      netR,
      pnlPct: netR * 0.5,
      exitReason: isExp ? "expired" : isWin ? "tp" : "sl",
      exitTs,
      createdAt,
      regime,
      qualityScore: 70 + (i % 20),
      prob,
      signalTs: createdAt,
      pattern5y: {
        state: i % 3 === 0 ? "confirmed" : i % 3 === 1 ? "contradicts" : "neutral",
        gateVersion: "v2_quote_only",
      },
    } as Parameters<typeof computeSignalStats>[0][number]);

    calibSamples.push({
      id: `sig-${i}`,
      symbol,
      market: "forex",
      setup: "Breakout",
      timeframe,
      direction: i % 2 === 0 ? "buy" : "sell",
      grade,
      status,
      regime,
      rawScore: 70 + (i % 20),
      rawProb: prob,
      rMultiple,
      netR,
      costR,
      createdAt,
      signalTs: createdAt,
      exitTs,
    });
  }

  // 1. Check computeSignalStats: 5Y outcome buckets satisfy Avg Net R === Total Net R / n
  const stats = computeSignalStats(outcomeRows, 0, baseMs + 60 * 86_400_000);
  const all5y = stats.byPattern5y.all;
  for (const key of ["confirmed", "contradicts", "neutral"] as const) {
    const b = all5y[key];
    if (b.n > 0) {
      assert.ok(b.netR != null && b.totalNetR != null);
      const expectedAvg = b.totalNetR / b.n;
      assert.ok(
        Math.abs(b.netR - expectedAvg) < 0.015,
        `5Y bucket ${key}: Avg Net R (${b.netR}) must equal Total Net R / n (${expectedAvg.toFixed(4)})`,
      );
    }
  }

  // 2. Check buildCalibrationReport: segment n sums == cleaned header n, regime populated, DEGRADED stays suppressed
  const report = buildCalibrationReport(calibSamples);
  const sumSegment = (rec: Record<string, { resolvedTrades: number }>) =>
    Object.values(rec).reduce((s, r) => s + r.resolvedTrades, 0);

  assert.equal(sumSegment(report.segments.byGrade), report.resolvedEvaluated);
  assert.equal(sumSegment(report.segments.byTimeframe), report.resolvedEvaluated);
  assert.equal(sumSegment(report.segments.byRegime), report.resolvedEvaluated);
  assert.equal(sumSegment(report.segments.bySymbol), report.resolvedEvaluated);

  // Regime must NOT be all "unknown"
  const regimeKeys = Object.keys(report.segments.byRegime);
  assert.ok(regimeKeys.some((k) => k !== "unknown"), `Expected real regimes, got ${regimeKeys.join(",")}`);

  // Every segment row must satisfy netExpectancyR === totalNetR / resolvedTrades
  for (const group of [
    report.segments.byGrade,
    report.segments.byTimeframe,
    report.segments.byRegime,
    report.segments.bySymbol,
  ]) {
    for (const [k, seg] of Object.entries(group)) {
      if (seg.resolvedTrades > 0 && seg.netExpectancyR != null && seg.totalNetR != null) {
        const expected = seg.totalNetR / seg.resolvedTrades;
        assert.ok(
          Math.abs(seg.netExpectancyR - expected) < 0.015,
          `Segment ${k}: netExpectancyR (${seg.netExpectancyR}) must equal totalNetR / n (${expected.toFixed(4)})`,
        );
      }
    }
  }

  // Calibration disclaimer explicitly notes decided W/L count vs all-resolved OOS count
  assert.match(report.calibration.disclaimer, /decided W\/L.*excl\. expired/i);

  // When calibration degrades Brier on OOS test set, status must remain degraded (suppressed)
  if (report.calibration.degradedVsRaw) {
    assert.equal(report.calibration.status, "degraded", "Degraded calibration must stay suppressed");
  }
});

// ---------------------------------------------------------------------------
// EXTRA REGRESSION TESTS: Bug 5 (Exposure Cap consistency) & Bug 7e (Backtest FX canonical)
// ---------------------------------------------------------------------------

test("Regression Bug 5 & Bug 7e: Risk dashboard uses consistent equity & labels Advisory vs Hard-blocked; EURUSD canonicalizes to EURUSD=X", () => {
  const limits = {
    userId: "u-1",
    updatedAt: Date.now(),
    maxRiskPerTradePct: 2,
    maxDailyLossPct: 5,
    maxDrawdownPct: 12,
    maxOpenPositions: 10,
    maxLeverage: 30,
    maxSymbolExposurePct: 25,
    blockDuringHighImpactNews: true,
  };
  const accounts = [
    {
      id: "acc-bigbasket",
      name: "BigBasket",
      nav: 98_200,
      equity: 98_200,
      cash: 98_200,
      startingCash: 100_000,
      realizedPnl: -1_800,
      forexNotional: 28_000,
      fxLeverage: 500,
      positions: [
        {
          symbol: "AUDJPY=X",
          market: "forex",
          qty: 43_736,
          avgCost: 103.76,
          lastPrice: 103.76,
          marketValue: 28_000,
          unrealizedPnl: 0,
        },
      ],
    },
  ];

  const dashMt5 = buildRiskDashboard({
    accounts,
    limits,
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
    riskMode: "mt5_free",
  });
  // 28,000 / 98,200 = 28.51% > 25% -> Advisory in MT5 Free Mode
  assert.equal(dashMt5.breaches.length, 1);
  assert.match(dashMt5.breaches[0], /advisory only — MT5 Free Mode/);
  assert.match(dashMt5.breaches[0], /28\.5%/);

  const dashStrict = buildRiskDashboard({
    accounts,
    limits,
    todayRealizedPnlUsd: 0,
    peakNavUsd: 100_000,
    riskMode: "strict",
  });
  assert.equal(dashStrict.breaches.length, 1);
  assert.match(dashStrict.breaches[0], /hard-blocked — Strict Mode/);

  // Bug 7e: Backtest symbol normalization
  assert.equal(detectMarket("EURUSD").canonical, "EURUSD=X");
  assert.equal(detectMarket("AUDJPY").canonical, "AUDJPY=X");
});
