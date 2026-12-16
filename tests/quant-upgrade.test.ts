import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import {
  clearFxRateCache,
  resolveInstrumentConversionToUsd,
  seedFxRateCache,
  setFxRateTtlMs,
  setRiskQuoteProvider,
} from "../server/risk/manager.ts";
import {
  getAccountSnapshot,
  placePaperOrder,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import {
  classifyMarketRegime,
  evaluateSetupSuitabilityInRegime,
} from "../server/signals/regime.ts";
import { computeContext, detectSetupsAt, TF_PARAMS } from "../server/signals/setups.ts";
import {
  evaluateMtfAlignment,
  MTF_HIERARCHY,
  resampleCausalBars,
} from "../server/signals/mtf.ts";
import {
  buildCalibrationReport,
  calibrateProbability,
  computeBrierScore,
  computeEce,
  prepareCalibrationDataset,
  wilsonConfidenceInterval,
  type CalibrationSignalSample,
} from "../server/signals/calibration.ts";
import { computeRealisticLevels } from "../server/signals/engine.ts";
import { compareExitStrategiesOos } from "../server/signals/exits.ts";
import {
  classifyNewsEvidence,
  detectConflictingReports,
  evaluateEventRiskGate,
  resolveEntity,
} from "../server/signals/sentiment.ts";
import {
  APPROVED_GEMINI_MODELS,
  resolveAgentModelConfig,
  validateGeminiModel,
} from "../server/gemini.ts";
import {
  runDeepResearchWorkflow,
  summarizeToolPayload,
  ToolOrchestrator,
} from "../server/agent/research.ts";
import { evaluateResearchHealth } from "../server/signals/monitor.ts";
import { computeHistoricalPatternAnalysis } from "../server/signals/pattern-analog.ts";
import { createServerApp } from "../server/app.ts";
import { clearAuthRateLimiters } from "../server/security/auth.ts";
import { configureVaultKey, generateVaultKey } from "../server/security/vault.ts";
import { getQuote } from "../server/market/gateway.ts";
import { marketClock } from "../server/market/time.ts";
import type { CandleBar, MarketKind } from "../server/types.ts";

function makeBars(
  count: number,
  fn: (i: number, prevClose: number) => { close: number; spread?: number; vol?: number },
  startPrice = 100,
  stepMs = 3_600_000,
): CandleBar[] {
  const startTs = Date.UTC(2025, 0, 1);
  const out: CandleBar[] = [];
  let prev = startPrice;
  for (let i = 0; i < count; i++) {
    const { close, spread = 0.6, vol = 100_000 } = fn(i, prev);
    const open = prev;
    const high = Math.max(open, close) + spread;
    const low = Math.max(0.01, Math.min(open, close) - spread);
    const ts = startTs + i * stepMs;
    out.push({
      date: new Date(ts).toISOString(),
      ts,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume: vol,
    });
    prev = close;
  }
  return out;
}

// ---------------------------------------------------------------------------
// MILESTONE 1: Paper trading FX & cross-currency valuation accuracy
// ---------------------------------------------------------------------------

test("M1: FX & HKD cross-currency conversions reconcile exact USD P&L without silent parity fallback", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db);
  clearFxRateCache();
  setFxRateTtlMs(5 * 60_000);

  const fxPrices: Record<string, number> = {
    "EURUSD=X": 1.1000,
    "USDJPY=X": 150.0,
    "EURGBP=X": 0.8500,
    "GBPUSD=X": 1.2800,
    "GBPJPY=X": 192.0,
    "EURCHF=X": 0.9600,
    "USDCHF=X": 0.8800,
    "0700.HK": 390.0,
    "HKDUSD=X": 1 / 7.8,
    "USDHKD=X": 7.8,
  };

  setPaperProviders({
    quote: async (sym) => {
      const p = fxPrices[sym.toUpperCase()];
      if (p == null) throw new Error(`No quote for ${sym}`);
      return { symbol: sym, price: p, market: sym.endsWith(".HK") ? "hk" : "forex", source: "mock" };
    },
    clock: (market: MarketKind) => ({
      market,
      open: true,
      phase: "open",
      label: "Test open",
      localTime: "12:00",
      timezone: "UTC",
    }),
  });
  setRiskQuoteProvider(async (sym) => {
    const p = fxPrices[sym.toUpperCase()];
    if (p == null) throw new Error(`Missing FX quote for ${sym}`);
    return { price: p };
  });

  // Verify exact conversion rates for all required FX pairs & HKD equity
  const eurusdConv = await resolveInstrumentConversionToUsd("EURUSD=X", 1.1);
  assert.equal(eurusdConv.exact, true);
  assert.equal(eurusdConv.conv, 1);

  const usdjpyConv = await resolveInstrumentConversionToUsd("USDJPY=X", 150.0);
  assert.equal(usdjpyConv.exact, true);
  assert.ok(Math.abs((usdjpyConv.conv ?? 0) - 1 / 150) < 1e-6);

  const eurgbpConv = await resolveInstrumentConversionToUsd("EURGBP=X", 0.85);
  assert.equal(eurgbpConv.exact, true);
  assert.ok(Math.abs((eurgbpConv.conv ?? 0) - 1.28) < 1e-6);

  const gbpjpyConv = await resolveInstrumentConversionToUsd("GBPJPY=X", 192.0);
  assert.equal(gbpjpyConv.exact, true);
  assert.ok(Math.abs((gbpjpyConv.conv ?? 0) - 1 / 150) < 1e-6);

  const eurchfConv = await resolveInstrumentConversionToUsd("EURCHF=X", 0.96);
  assert.equal(eurchfConv.exact, true);
  assert.ok(Math.abs((eurchfConv.conv ?? 0) - 1 / 0.88) < 1e-6);

  const hkConv = await resolveInstrumentConversionToUsd("0700.HK", 390.0);
  assert.equal(hkConv.exact, true);
  assert.ok(Math.abs((hkConv.conv ?? 0) - 1 / 7.8) < 1e-4);

  // Place and close an EURGBP=X trade and verify exact USD reconciliation
  const acc = await repo.createAccount({ name: "FX Accuracy Test", startingCash: 100_000, baseCurrency: "USD" });
  await setActivePaperBroker(repo, "onys_kapital_raw", acc.id);
  const openRes = await placePaperOrder(repo, {
    accountId: acc.id,
    symbol: "EURGBP=X",
    side: "buy",
    qty: 10_000,
    type: "market",
    relaxedRisk: true,
  });
  assert.equal(openRes.ok, true, openRes.message);

  // Price moves +0.0100 GBP per EUR -> +100 GBP -> +128 USD before spread/commission
  fxPrices["EURGBP=X"] = 0.8600;
  const openSnap = await getAccountSnapshot(repo, acc.id);
  assert.ok(openSnap);
  assert.equal(openSnap.valuation.status, "complete");
  assert.equal(openSnap.valuation.missingConversions.length, 0);
  assert.equal(openSnap.positions.length, 1);
  assert.equal(openSnap.positions[0].valuationStatus, "complete");
  assert.ok(openSnap.positions[0].unrealizedPnl > 110 && openSnap.positions[0].unrealizedPnl < 135);
  assert.ok(openSnap.reconciliation.navDiscrepancyUsd != null);
  assert.ok(Math.abs(openSnap.reconciliation.navDiscrepancyUsd) < 0.05);

  // Close position and verify realized P&L + NAV reconciliation
  const closeRes = await placePaperOrder(repo, {
    accountId: acc.id,
    symbol: "EURGBP=X",
    side: "sell",
    qty: 10_000,
    type: "market",
    relaxedRisk: true,
  });
  assert.equal(closeRes.ok, true, closeRes.message);
  const closedSnap = await getAccountSnapshot(repo, acc.id);
  assert.ok(closedSnap);
  assert.equal(closedSnap.positions.length, 0);
  assert.equal(closedSnap.valuation.status, "complete");
  assert.ok(closedSnap.realizedPnl > 110 && closedSnap.realizedPnl < 135);
  assert.ok(closedSnap.reconciliation.navDiscrepancyUsd != null);
  assert.ok(Math.abs(closedSnap.reconciliation.navDiscrepancyUsd) < 0.05);
  assert.ok(Math.abs(closedSnap.nav - (100_000 + closedSnap.realizedPnl)) < 0.05);

  setRiskQuoteProvider((symbol, opts) => getQuote(symbol, opts));
  setPaperProviders({ clock: marketClock });
  clearFxRateCache();
  db.close();
});

test("M1: Missing conversion never falls back to 1.0 parity, detects stale cache, and recovers cleanly", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db);
  clearFxRateCache();
  setFxRateTtlMs(5 * 60_000);

  let allowGbpUsd = true;
  const prices: Record<string, number> = {
    "EURGBP=X": 0.85,
    "GBPUSD=X": 1.30,
  };

  setPaperProviders({
    quote: async (sym) => {
      const s = sym.toUpperCase();
      if (prices[s] == null) throw new Error(`Missing ${s}`);
      return { symbol: sym, price: prices[s], market: "forex", source: "mock" };
    },
    clock: (market: MarketKind) => ({
      market,
      open: true,
      phase: "open",
      label: "Test open",
      localTime: "12:00",
      timezone: "UTC",
    }),
  });
  setRiskQuoteProvider(async (sym) => {
    const s = sym.toUpperCase();
    if ((s === "GBPUSD=X" || s === "USDGBP=X") && !allowGbpUsd) {
      throw new Error(`FX feed disabled for ${sym}`);
    }
    if (prices[s] == null) throw new Error(`Missing FX quote for ${sym}`);
    return { price: prices[s] };
  });

  const acc = await repo.createAccount({ name: "Missing FX Test", startingCash: 50_000, baseCurrency: "USD" });
  await setActivePaperBroker(repo, "onys_kapital_raw", acc.id);
  const openRes = await placePaperOrder(repo, {
    accountId: acc.id,
    symbol: "EURGBP=X",
    side: "buy",
    qty: 10_000,
    type: "market",
    relaxedRisk: true,
  });
  assert.equal(openRes.ok, true, openRes.message);

  // 1) Simulate stale cache: seed old GBPUSD rate (2 hours old) and block fresh fetch
  allowGbpUsd = false;
  clearFxRateCache();
  prices["EURGBP=X"] = 0.86;
  seedFxRateCache("GBP", {
    rate: 1.30,
    source: "GBPUSD=X",
    fetchedAt: Date.now() - 2 * 60 * 60_000,
    conversionPair: "GBP/USD",
  });
  const staleSnap = await getAccountSnapshot(repo, acc.id);
  assert.ok(staleSnap);
  assert.equal(staleSnap.valuation.status, "stale");
  assert.ok(staleSnap.valuation.staleConversions.some((c) => /GBP/i.test(c.conversionPair)));
  assert.equal(staleSnap.positions[0].valuationStatus, "stale");
  assert.equal(staleSnap.positions[0].qty, 10_000);

  // 2) Clear cache completely while conversion provider is down -> status MUST be "incomplete" (never silent 1.0 parity)
  clearFxRateCache();
  const incompleteSnap = await getAccountSnapshot(repo, acc.id);
  assert.ok(incompleteSnap);
  assert.equal(incompleteSnap.valuation.status, "incomplete");
  assert.ok(incompleteSnap.valuation.missingConversions.some((c) => /GBP/i.test(c.conversionPair)));
  assert.equal(incompleteSnap.positions[0].valuationStatus, "incomplete");
  assert.equal(incompleteSnap.positions[0].unrealizedPnlUsd, null);
  assert.equal(incompleteSnap.positions[0].qty, 10_000);

  // 3) Provider recovers -> valuation automatically returns to "complete" with exact USD P&L
  allowGbpUsd = true;
  const recoveredSnap = await getAccountSnapshot(repo, acc.id);
  assert.ok(recoveredSnap);
  assert.equal(recoveredSnap.valuation.status, "complete");
  assert.equal(recoveredSnap.valuation.missingConversions.length, 0);
  assert.equal(recoveredSnap.positions[0].valuationStatus, "complete");
  assert.ok(recoveredSnap.positions[0].unrealizedPnlUsd != null && recoveredSnap.positions[0].unrealizedPnlUsd > 115);

  setRiskQuoteProvider((symbol, opts) => getQuote(symbol, opts));
  setPaperProviders({ clock: marketClock });
  clearFxRateCache();
  db.close();
});

// ---------------------------------------------------------------------------
// MILESTONE 2: Regime-aware signal engine & strict zero look-ahead
// ---------------------------------------------------------------------------

test("M2: Regime classifier distinguishes trends, ranges, volatility expansion/contraction with zero look-ahead", () => {
  const tfp = TF_PARAMS["1h"];

  // Strong uptrend
  const uptrend = makeBars(180, (i) => ({ close: 100 + i * 0.65 + Math.sin(i / 6) * 0.35, spread: 0.3 }));
  const upCtx = computeContext(uptrend, tfp);
  const upRegime = classifyMarketRegime(upCtx, uptrend.length - 1);
  assert.equal(upRegime.regime, "strong_uptrend");
  assert.equal(upRegime.legacyRegime, "trending_bull");

  // Strong downtrend (geometric decay so % volatility stays stable while price trends down)
  const downtrend = makeBars(
    180,
    (i) => {
      const base = 250 * Math.pow(0.9965, i);
      const close = base * (1 + Math.sin(i / 6) * 0.002);
      return { close, spread: close * 0.0018 };
    },
    250,
  );
  const downCtx = computeContext(downtrend, tfp);
  const downRegime = classifyMarketRegime(downCtx, downtrend.length - 1);
  assert.equal(downRegime.regime, "strong_downtrend");
  assert.equal(downRegime.legacyRegime, "trending_bear");

  // Range-bound chop
  const rangeBars = makeBars(180, (i) => ({ close: 100 + Math.sin(i * 0.9) * 1.1, spread: 0.45 }));
  const rangeCtx = computeContext(rangeBars, tfp);
  const rangeRegime = classifyMarketRegime(rangeCtx, rangeBars.length - 1);
  assert.ok(
    rangeRegime.regime === "range_bound" || rangeRegime.regime === "volatility_contraction",
    `expected range_bound or volatility_contraction, got ${rangeRegime.regime}`,
  );

  // Volatility expansion (calm history followed by sudden massive bars at the end)
  const volExpBars = makeBars(180, (i) => {
    if (i < 165) return { close: 100 + Math.sin(i / 3) * 0.35, spread: 0.15 };
    return { close: 100 + (i % 2 === 0 ? 7.5 : -7.5), spread: 5.0 };
  });
  const volExpCtx = computeContext(volExpBars, tfp);
  const volExpRegime = classifyMarketRegime(volExpCtx, volExpBars.length - 1);
  assert.equal(volExpRegime.regime, "volatility_expansion");

  // Volatility contraction (noisy history followed by ultra-tight compression)
  const volConBars = makeBars(180, (i) => {
    if (i < 135) return { close: 100 + Math.sin(i * 1.1) * 3.8, spread: 1.8 };
    return { close: 100 + Math.sin(i * 0.5) * 0.08, spread: 0.04 };
  });
  const volConCtx = computeContext(volConBars, tfp);
  const volConRegime = classifyMarketRegime(volConCtx, volConBars.length - 1);
  assert.equal(volConRegime.regime, "volatility_contraction");

  // STRICT ZERO LOOK-AHEAD INVARIANT:
  const k = 120;
  const prefixBars = uptrend.slice(0, k + 1);
  const mutatedFullBars = [
    ...prefixBars,
    ...makeBars(
      40,
      (j) => ({ close: Math.max(5, 170 - j * 4.2 + (j % 2 === 0 ? 9 : -9)), spread: 6.5 }),
      prefixBars[prefixBars.length - 1].close,
    ),
  ];
  const prefixCtx = computeContext(prefixBars, tfp);
  const fullCtx = computeContext(mutatedFullBars, tfp);
  const regPrefix = classifyMarketRegime(prefixCtx, k);
  const regFull = classifyMarketRegime(fullCtx, k);
  assert.deepEqual(regPrefix, regFull, "Regime classification at bar k must never depend on future bars");

  const setupsPrefix = detectSetupsAt(prefixCtx, k);
  const setupsFull = detectSetupsAt(fullCtx, k);
  assert.deepEqual(setupsPrefix, setupsFull, "Setup detection at bar k must never depend on future bars");

  // Regime suitability check: short mean reversion in strong_uptrend should be penalized/avoided
  const mismatch = evaluateSetupSuitabilityInRegime({
    setupId: "mean_reversion",
    direction: -1,
    regime: upRegime,
  });
  assert.ok(mismatch.suitability === "avoid" || mismatch.suitability === "penalized");
  assert.ok(mismatch.scoreAdjustment < 0);

  // Historically losing setup in a regime receives extra historical penalty
  const losingHist = evaluateSetupSuitabilityInRegime({
    setupId: "ema_pullback",
    direction: 1,
    regime: upRegime,
    regimePerformance: {
      trades: 20,
      wins: 4,
      losses: 16,
      winRate: 20,
      expectancyR: -0.45,
      profitFactor: 0.4,
    },
  });
  assert.equal(losingHist.suitability, "avoid");
  assert.ok(losingHist.scoreAdjustment <= -10);
});

// ---------------------------------------------------------------------------
// MILESTONE 3: Multi-timeframe alignment hierarchy
// ---------------------------------------------------------------------------

test("M3: Multi-timeframe alignment distinguishes aligned vs counter-trend and resamples causally", () => {
  assert.equal(MTF_HIERARCHY["15m"].higherTf, "4h");
  assert.equal(MTF_HIERARCHY["1h"].middleTf, "4h");
  assert.equal(MTF_HIERARCHY["1h"].higherTf, "1d");

  const base1h = makeBars(400, (i) => ({ close: 100 + i * 0.2 + Math.sin(i / 5) * 0.4, spread: 0.3 }));
  const cutoff = 280;
  const resampledPrefix = resampleCausalBars(base1h.slice(0, cutoff + 1), 4, cutoff);
  const mutated = [
    ...base1h.slice(0, cutoff + 1),
    ...makeBars(60, (j) => ({ close: 200 - j * 3, spread: 4.0 }), base1h[cutoff].close),
  ];
  const resampledMutated = resampleCausalBars(mutated, 4, cutoff);
  assert.deepEqual(resampledPrefix, resampledMutated);

  const bull1h = makeBars(500, (i) => ({ close: 100 + i * 0.35 + Math.sin(i / 8) * 0.4, spread: 0.25 }));
  const alignedBuy = evaluateMtfAlignment({
    executionTf: "1h",
    executionBars: bull1h,
    direction: "buy",
  });
  assert.equal(alignedBuy.higherTf.bias, "bullish");
  assert.equal(alignedBuy.alignmentState, "full_alignment");
  assert.ok(alignedBuy.alignmentScore >= 75);
  assert.ok(alignedBuy.scoreAdjustment > 0);
  assert.equal(alignedBuy.conflictWarnings.length, 0);

  const counterSell = evaluateMtfAlignment({
    executionTf: "1h",
    executionBars: bull1h,
    direction: "sell",
  });
  assert.equal(counterSell.alignmentState, "counter_trend");
  assert.ok(counterSell.alignmentScore < alignedBuy.alignmentScore);
  assert.ok(counterSell.scoreAdjustment < 0);
  assert.ok(counterSell.conflictWarnings.length > 0);
});

// ---------------------------------------------------------------------------
// MILESTONE 4: Genuine historical probability calibration & uncertainty
// ---------------------------------------------------------------------------

test("M4: Probability calibration suppresses low-sample claims and computes OOS Brier, ECE, Wilson CI, and drawdown", () => {
  // Wilson 95% CI sanity check (0..1 bounds: 12/20 -> ~[0.386, 0.781])
  const ci = wilsonConfidenceInterval(12, 20);
  assert.ok(ci != null);
  assert.ok(ci.lower > 0.35 && ci.lower < 0.42);
  assert.ok(ci.upper > 0.75 && ci.upper < 0.83);
  assert.equal(ci.level, 0.95);

  const baseTs = Date.UTC(2025, 0, 1);
  const rawSamples: CalibrationSignalSample[] = [
    { id: "s1", symbol: "EURUSD=X", market: "forex", setup: "ema_pullback", timeframe: "1h", direction: "buy", grade: "A", status: "win", rawScore: 80, rMultiple: 1.8, netR: 1.72, createdAt: baseTs, exitTs: baseTs + 4 * 3_600_000 },
    { id: "s1", symbol: "EURUSD=X", market: "forex", setup: "ema_pullback", timeframe: "1h", direction: "buy", grade: "A", status: "win", rawScore: 80, rMultiple: 1.8, netR: 1.72, createdAt: baseTs, exitTs: baseTs + 4 * 3_600_000 },
    { id: "s2", symbol: "EURUSD=X", market: "forex", setup: "ema_pullback", timeframe: "1h", direction: "buy", grade: "A", status: "win", rawScore: 80, rMultiple: 1.8, netR: 1.72, createdAt: baseTs + 1 * 3_600_000, exitTs: baseTs + 5 * 3_600_000 },
    { id: "s3", symbol: "EURUSD=X", market: "forex", setup: "ema_pullback", timeframe: "1h", direction: "buy", grade: "B", status: "open", rawScore: 70, rMultiple: null, netR: null, createdAt: baseTs + 10 * 3_600_000 },
  ];
  const cleaned = prepareCalibrationDataset(rawSamples);
  assert.equal(cleaned.clean.length, 1);
  assert.equal(cleaned.duplicatesRemoved, 1);
  assert.equal(cleaned.overlappingRemoved, 1);
  assert.equal(cleaned.unresolvedExcluded, 1);

  const smallBatch: CalibrationSignalSample[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `low-${idx}`,
    symbol: "EURUSD=X",
    market: "forex",
    setup: "ema_pullback",
    timeframe: "1h",
    direction: "buy",
    grade: "B",
    status: idx % 2 === 0 ? "win" : "loss",
    rawScore: 55 + idx * 3,
    rMultiple: idx % 2 === 0 ? 1.6 : -1.0,
    netR: idx % 2 === 0 ? 1.52 : -1.08,
    createdAt: baseTs + idx * 12 * 3_600_000,
    exitTs: baseTs + (idx * 12 + 4) * 3_600_000,
  }));
  const lowReport = buildCalibrationReport(smallBatch, { minSample: 25 });
  assert.equal(lowReport.calibration.status, "insufficient_evidence");
  const lowCal = calibrateProbability({ rawScore: 80, report: lowReport });
  assert.equal(lowCal.calibrated, false);
  assert.equal(lowCal.calibratedProb, null);
  assert.equal(lowCal.status, "insufficient_evidence");

  const largeBatch: CalibrationSignalSample[] = Array.from({ length: 80 }, (_, idx) => {
    const score = 35 + ((idx * 19) % 60);
    const win = score >= 62 ? idx % 4 !== 0 : idx % 4 === 0;
    return {
      id: `cal-${idx}`,
      symbol: idx % 2 === 0 ? "EURUSD=X" : "AAPL",
      market: idx % 2 === 0 ? "forex" : "us",
      setup: idx % 3 === 0 ? "breakout" : "ema_pullback",
      timeframe: idx % 2 === 0 ? "1h" : "4h",
      direction: idx % 2 === 0 ? "buy" : "sell",
      regime: idx % 2 === 0 ? "strong_uptrend" : "range_bound",
      grade: score >= 75 ? "A" : score >= 60 ? "B" : "C",
      status: win ? "win" : "loss",
      rawScore: score,
      rMultiple: win ? 1.75 : -1.0,
      netR: win ? 1.68 : -1.07,
      createdAt: baseTs + idx * 24 * 3_600_000,
      exitTs: baseTs + (idx * 24 + 6) * 3_600_000,
    };
  });
  const fullReport = buildCalibrationReport(largeBatch, { minSample: 25 });
  assert.equal(fullReport.calibration.status, "calibrated");
  assert.ok(fullReport.calibration.isotonicModel != null);
  assert.ok(fullReport.calibration.logisticModel != null);
  assert.ok(fullReport.calibration.oosBrierScore != null && fullReport.calibration.oosBrierScore >= 0 && fullReport.calibration.oosBrierScore <= 1);
  assert.ok(fullReport.calibration.oosEce != null && fullReport.calibration.oosEce >= 0 && fullReport.calibration.oosEce <= 1);
  assert.ok(fullReport.overall.oosMetrics != null && fullReport.overall.oosMetrics.resolvedTrades > 0);
  assert.ok(fullReport.calibration.walkForwardFolds.length > 0);
  assert.ok(fullReport.segments.bySetup["ema_pullback"].resolvedTrades > 0);
  assert.ok(fullReport.segments.byRegime["strong_uptrend"].resolvedTrades > 0);
  assert.ok(fullReport.segments.bySymbol["EURUSD=X"].resolvedTrades > 0);

  const highScoreProb = calibrateProbability({ rawScore: 88, report: fullReport });
  const lowScoreProb = calibrateProbability({ rawScore: 40, report: fullReport });
  assert.equal(highScoreProb.calibrated, true);
  assert.ok((highScoreProb.calibratedProb ?? 0) > (lowScoreProb.calibratedProb ?? 1));

  assert.equal(computeBrierScore([{ prob: 1, label: 1 }, { prob: 0, label: 0 }]), 0);
  assert.equal(computeEce([{ prob: 0.5, label: 1 }, { prob: 0.5, label: 0 }]), 0);
});

// ---------------------------------------------------------------------------
// MILESTONE 5: Entry/Exit quality & OOS exit strategy comparison
// ---------------------------------------------------------------------------

test("M5: Entry/exit level sizing adapts to volatility regime, computes net R:R, and compares exit strategies strictly OOS", () => {
  const tfp = TF_PARAMS["1h"];
  const trendBars = makeBars(240, (i) => ({
    close: 100 + i * 0.25 + Math.sin(i / 4) * 1.6,
    spread: 0.55,
  }));
  const ctx = computeContext(trendBars, tfp);
  const price = trendBars[trendBars.length - 1].close;
  const atr = ctx.atr[trendBars.length - 1] ?? 1.2;

  const expLevels = computeRealisticLevels({
    bars: trendBars,
    price,
    atr,
    dir: 1,
    market: "forex",
    symbol: "EURUSD=X",
    regime: "volatility_expansion",
    costPct: 0.0003,
  });
  const conLevels = computeRealisticLevels({
    bars: trendBars,
    price,
    atr,
    dir: 1,
    market: "forex",
    symbol: "EURUSD=X",
    regime: "volatility_contraction",
    costPct: 0.0003,
  });

  assert.ok(expLevels.stopLoss < price && expLevels.takeProfit > price);
  assert.ok(Math.abs(price - expLevels.stopLoss) >= Math.abs(price - conLevels.stopLoss) * 0.99);
  assert.ok(expLevels.netRiskReward > 0 && expLevels.netRiskReward <= expLevels.riskReward);
  assert.ok(["optimal", "acceptable", "extended"].includes(expLevels.entryQuality));
  assert.ok(["low", "moderate", "elevated"].includes(expLevels.gapRisk));
  assert.ok(["high", "moderate", "thin"].includes(expLevels.sessionLiquidity));
  assert.ok(expLevels.recommendedExitStrategy.length > 0);

  const oosComparison = compareExitStrategiesOos(ctx, "ema_pullback", 1, {
    atrMult: 1.5,
    rr: tfp.rr,
    maxHold: tfp.maxHold,
    costPct: 0.0004,
  });
  assert.equal(oosComparison.oosOnly, true);
  assert.ok(oosComparison.strategies.fixed_target != null);
  assert.ok(oosComparison.strategies.partial_profit != null);
  assert.ok(oosComparison.strategies.breakeven_move != null);
  assert.ok(oosComparison.strategies.trailing_stop != null);
  assert.ok(oosComparison.strategies.time_based_exit != null);
});

// ---------------------------------------------------------------------------
// MILESTONE 6: News & Event-Risk Intelligence
// ---------------------------------------------------------------------------

test("M6: Event-risk gate classifies 4 risk levels, distinguishes facts/opinions/speculation, and never blocks protective exits", () => {
  const eurEntity = resolveEntity("EURUSD=X");
  assert.ok(eurEntity.drivers.some((d) => /central bank|ecb|fed|cpi|nfp/i.test(d)));
  const goldEntity = resolveEntity("GC=F");
  assert.ok(goldEntity.drivers.some((d) => /real yields|usd|inflation/i.test(d)));
  const oilEntity = resolveEntity("CL=F");
  assert.ok(oilEntity.drivers.some((d) => /opec|inventory|supply/i.test(d)));

  assert.equal(classifyNewsEvidence("Fed cuts rates by 25bps in official statement"), "confirmed_fact");
  assert.equal(classifyNewsEvidence("Goldman Sachs analysts raise price target on Apple"), "analyst_opinion");
  assert.equal(classifyNewsEvidence("Bitcoin could surge amid rumor of sovereign buying"), "speculation");

  const conflict = detectConflictingReports([
    { sentiment: 0.65, matched: true, evidenceType: "confirmed_fact" },
    { sentiment: -0.55, matched: true, evidenceType: "analyst_opinion" },
  ]);
  assert.equal(conflict.hasConflict, true);
  assert.equal(conflict.factCount, 1);
  assert.equal(conflict.opinionCount, 1);

  const now = new Date("2026-12-16T12:00:00Z");

  const blockGate = evaluateEventRiskGate({
    events: [{ time: "2026-12-16T12:15:00Z", currency: "USD", impact: "High", title: "US CPI y/y" }],
    relevantCurrencies: ["EUR", "USD"],
    now,
  });
  assert.equal(blockGate.level, "block_new_entry");
  assert.equal(blockGate.blocksNewEntry, true);
  assert.equal(blockGate.blocksProtectiveExits, false);

  const highGate = evaluateEventRiskGate({
    events: [{ time: "2026-12-16T13:00:00Z", currency: "USD", impact: "High", title: "FOMC Rate Decision" }],
    relevantCurrencies: ["EUR", "USD"],
    now,
  });
  assert.equal(highGate.level, "high_risk");
  assert.equal(highGate.blocksNewEntry, false);
  assert.equal(highGate.blocksProtectiveExits, false);

  const cautionGate = evaluateEventRiskGate({
    events: [{ time: "2026-12-16T14:30:00Z", currency: "EUR", impact: "High", title: "ECB Press Conference" }],
    relevantCurrencies: ["EUR", "USD"],
    now,
  });
  assert.equal(cautionGate.level, "caution");
  assert.equal(cautionGate.blocksNewEntry, false);
  assert.equal(cautionGate.blocksProtectiveExits, false);

  const normalGate = evaluateEventRiskGate({
    events: [{ time: "2026-12-16T12:10:00Z", currency: "JPY", impact: "High", title: "BoJ Rate Decision" }],
    relevantCurrencies: ["EUR", "USD"],
    now,
  });
  assert.equal(normalGate.level, "normal");
  assert.equal(normalGate.blocksNewEntry, false);
  assert.equal(normalGate.blocksProtectiveExits, false);
});

// ---------------------------------------------------------------------------
// MILESTONE 7: Gemini model selection & Agent tool orchestration
// ---------------------------------------------------------------------------

test("M7: Gemini model config rejects deprecated 1.5/2.0 models and ToolOrchestrator enforces dedup, retry, timeout, and loop guards", async () => {
  assert.equal(validateGeminiModel("gemini-1.5-pro").valid, false);
  assert.equal(validateGeminiModel("gemini-2.0-flash").valid, false);
  assert.equal(validateGeminiModel("gemini-pro").valid, false);
  assert.equal(validateGeminiModel("gemini-4-hydrogen").valid, true);
  assert.equal(validateGeminiModel("gemini-3.5-flash-lite").valid, true);
  assert.ok(APPROVED_GEMINI_MODELS.includes("gemini-4-hydrogen"));

  const cfg = resolveAgentModelConfig({
    GEMINI_MODEL: "gemini-1.5-pro",
    GEMINI_FAST_MODEL: "gemini-2.0-flash",
    GEMINI_RESEARCH_MODEL: "gemini-4-hydrogen",
  });
  assert.equal(cfg.rejectedConfiguredModels.length, 2);
  assert.ok(cfg.standard.every((m) => validateGeminiModel(m).valid));
  assert.equal(cfg.deep_research[0], "gemini-4-hydrogen");

  const callCounts: Record<string, number> = {};
  const orch = new ToolOrchestrator({
    maxCallsPerTurn: 6,
    defaultTimeoutMs: 120,
    retryDelayMs: 5,
    executor: async (name, args) => {
      callCounts[name] = (callCounts[name] ?? 0) + 1;
      if (name === "flaky_quote") {
        if (callCounts[name] === 1) throw new Error("503 temporarily unavailable");
        return { summary: `Recovered ${String(args.symbol)}`, data: { price: 1.1 } };
      }
      if (name === "slow_tool") {
        await new Promise((r) => setTimeout(r, 250));
        return { summary: "too late", data: {} };
      }
      if (name === "always_fails") {
        throw new Error("invalid instrument parameter");
      }
      return { summary: `OK ${name}`, data: { args, n: callCounts[name] } };
    },
  });

  const batch1 = await orch.executeBatch([
    { id: "1", name: "get_quote", args: { symbol: "EURUSD=X" } },
    { id: "2", name: "flaky_quote", args: { symbol: "AAPL" } },
  ]);
  assert.equal(batch1[0].cached, false);
  assert.equal(batch1[1].retried, true);
  assert.match(batch1[1].output.summary, /Recovered AAPL/);

  const batch2 = await orch.executeBatch([
    { id: "3", name: "get_quote", args: { symbol: "EURUSD=X" } },
  ]);
  assert.equal(batch2[0].cached, true);
  assert.equal(callCounts["get_quote"], 1);

  const slowRes = await orch.executeBatch([{ id: "4", name: "slow_tool", args: {} }]);
  assert.match(slowRes[0].output.summary, /timed out/i);

  await orch.executeBatch([{ id: "5", name: "always_fails", args: { x: 1 } }]);
  await orch.executeBatch([{ id: "6", name: "always_fails", args: { x: 1 } }]);
  const guarded = await orch.executeBatch([{ id: "7", name: "always_fails", args: { x: 1 } }]);
  assert.equal(guarded[0].blockedByGuard, true);

  const hugePayload = {
    summary: "Key metric summary",
    data: { bars: Array.from({ length: 500 }, (_, i) => ({ i, close: 100 + i, note: "x".repeat(40) })) },
  };
  const compact = summarizeToolPayload(hugePayload, 2500);
  assert.ok(compact.length <= 2600);
  assert.ok(compact.includes("Key metric summary"));
});

test("M7: Deep research workflow refuses trade and reports missing data honestly when quote/history are missing", async () => {
  const report = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: {
      analyzeDeepMtf: async () => {
        throw new Error("live feed offline");
      },
      getHistory: async () => {
        throw new Error("candle history offline");
      },
      analyzeHistoricalPattern: async () => {
        throw new Error("5y history offline");
      },
    },
  });

  assert.equal(report.verdict, "no_trade");
  assert.equal(report.tradePlan.tradeable, false);
  assert.equal(report.tradePlan.entry, null);
  assert.ok(report.missingInformation.length >= 2);
  assert.equal(report.factsRetrieved.quoteStale, true);
});

// ---------------------------------------------------------------------------
// MILESTONE 8 & 9: Automated research monitoring, shadow proposals & HTTP endpoints
// ---------------------------------------------------------------------------

test("M9: Research monitor detects degradation, drawdown, data quality & cost drift and emits shadow-only proposals", () => {
  const baseTs = Date.UTC(2025, 0, 1);
  const samples: CalibrationSignalSample[] = Array.from({ length: 50 }, (_, idx) => {
    const win = idx < 30 ? idx % 3 !== 0 : idx % 5 === 0;
    return {
      id: `mon-${idx}`,
      symbol: "EURUSD=X",
      market: "forex",
      setup: "breakout",
      timeframe: "1h",
      direction: "buy",
      regime: idx < 30 ? "strong_uptrend" : "range_bound",
      grade: "B",
      status: win ? "win" : "loss",
      rawScore: 68,
      rMultiple: win ? 1.5 : -1.0,
      netR: win ? 1.42 : -1.08,
      createdAt: baseTs + idx * 24 * 3_600_000,
      exitTs: baseTs + (idx * 24 + 5) * 3_600_000,
    };
  });

  const health = evaluateResearchHealth({
    resolvedSignals: samples,
    historicalMaxDrawdownRangeR: 5.0,
    marketDataQuality: { totalChecks: 40, staleOrFailedChecks: 15 },
    costTelemetry: { baselineCostR: 0.06, recentCostR: 0.14 },
  });

  assert.equal(health.status, "degraded");
  const codes = new Set(health.warnings.map((w) => w.code));
  assert.ok(codes.has("negative_oos_expectancy"));
  assert.ok(codes.has("drawdown_exceeded"));
  assert.ok(codes.has("data_quality_degradation"));
  assert.ok(codes.has("cost_drift"));
  assert.ok(health.shadowProposals.length > 0);
  for (const p of health.shadowProposals) {
    assert.equal(p.mode, "shadow");
    assert.equal(p.appliedToProduction, false);
  }
});

test("M8/M9: Authenticated /api/signals/research-metrics and /api/signals/monitoring return structured metrics", async () => {
  clearAuthRateLimiters();
  const dir = mkdtempSync(join(tmpdir(), "vibe-quant-"));
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const key = generateVaultKey();
  configureVaultKey(key, "ready", null);

  const app = createServerApp({
    DB: db,
    DATA_DIR: dir,
    ALLOWED_ORIGINS: "https://trusted.example",
    VAULT_KEY: key,
    VAULT_STATUS: "ready",
    VAULT_ERROR: null,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const setupRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "register", username: "quantadmin", password: "StrongPassword123!" }),
    });
    assert.equal(setupRes.status, 201);
    const cookies = setupRes.headers.getSetCookie ? setupRes.headers.getSetCookie() : [];
    const cookie = cookies.find((c) => c.startsWith("vt_session="))?.split(";")[0] ?? "";
    assert.ok(cookie.length > 0);

    const metricsRes = await fetch(`${baseUrl}/api/signals/research-metrics`, {
      headers: { Cookie: cookie },
    });
    assert.equal(metricsRes.status, 200);
    const metricsBody = (await metricsRes.json()) as Record<string, any>;
    assert.ok(metricsBody.calibrationReport != null);
    assert.ok(metricsBody.monitoring != null);
    assert.equal(typeof metricsBody.monitoring.status, "string");

    const monRes = await fetch(`${baseUrl}/api/signals/monitoring`, {
      headers: { Cookie: cookie },
    });
    assert.equal(monRes.status, 200);
    const monBody = (await monRes.json()) as Record<string, any>;
    assert.ok(monBody.monitoring != null);
    assert.ok(Array.isArray(monBody.monitoring.warnings));
    assert.ok(Array.isArray(monBody.monitoring.shadowProposals));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M10: 5-Year historical pattern analyzer maintains zero future leakage in analog matching", () => {
  const bars = makeBars(
    1320,
    (i) => ({
      close: 100 + Math.sin(i / 18) * 6 + Math.cos(i / 47) * 4 + i * 0.012,
      spread: 0.7,
    }),
    100,
    24 * 3_600_000,
  );
  const lastBar = bars[bars.length - 1];
  const lastTs = lastBar.ts ?? Date.parse(lastBar.date);
  const nowMs = lastTs + 30_000;
  const report = computeHistoricalPatternAnalysis({
    symbol: "EURUSD=X",
    market: "forex",
    bars,
    historySource: "mock",
    quote: {
      symbol: "EURUSD=X",
      market: "forex",
      price: lastBar.close,
      asOf: new Date(nowMs).toISOString(),
      source: "test",
      lagSec: 5,
      stale: false,
      marketOpen: true,
    },
    now: new Date(nowMs),
  });

  assert.ok(report.matches.length > 0);
  const currentWindowStartTs = bars[bars.length - 30].ts ?? Date.parse(bars[bars.length - 30].date);
  for (const analog of report.matches) {
    const analogEndTs = Date.parse(analog.endDate);
    assert.ok(
      analogEndTs < currentWindowStartTs,
      `Analog endDate ${analog.endDate} must strictly precede current pattern window`,
    );
  }
});
