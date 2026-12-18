import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CandleBar, MarketQuote } from "../server/types.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import {
  computeMeasuredSlippageProfile,
  MIN_NET_EDGE_FOR_AB,
} from "../server/signals/costs.ts";
import {
  buildGradeCalibrationPolicy,
  GRADE_PROOF_SAMPLE_MIN,
} from "../server/signals/calibration.ts";
import {
  computeSignalStats,
  evaluateOpenSignals,
} from "../server/signals/outcomes.ts";
import { computeContext, TF_PARAMS } from "../server/signals/setups.ts";
import {
  applySignalAccuracyPolicy,
  clearUnifiedSignalCache,
  confluenceFactors,
  detectSignalSourceDisagreement,
  getUnifiedSignals,
  getUnifiedSymbolSignals,
  signalCard,
  type SignalCandidate,
} from "../server/signals/engine.ts";
import {
  evaluatePatternAgreement,
  PATTERN_5Y_GATE_VERSION,
} from "../server/signals/pattern-analog.ts";
import {
  runSignalEngineReplay,
  type StoredAgentSignalLike,
} from "../server/backtest/signal-replay.ts";
import {
  computeGradeOrderingDiagnostics,
  normalizeSignalReplayConfig,
} from "../server/backtest/signal-analytics.ts";
import {
  evaluateSmallAccountPreTradeCheck,
  SMALL_ACCOUNT_DEFAULT_RISK_PCT,
  SMALL_ACCOUNT_WARN_RISK_PCT,
} from "../server/risk/manager.ts";
import {
  placePaperOrder,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";

function buildDeterministicFxHourlyBars(
  count: number,
  options: { startIso?: string; basePrice?: number; volatility?: number; seed?: number } = {},
): CandleBar[] {
  const startMs = Date.parse(options.startIso ?? "2026-10-15T08:00:00Z");
  const basePrice = options.basePrice ?? 1.08;
  const vol = options.volatility ?? 0.0014;
  let state = options.seed ?? 2026;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  const bars: CandleBar[] = [];
  let ts = startMs;
  let price = basePrice;

  while (bars.length < count) {
    const d = new Date(ts);
    const wd = d.getUTCDay();
    const hr = d.getUTCHours();
    const closed = wd === 6 || (wd === 0 && hr < 22) || (wd === 5 && hr >= 22);
    if (closed) {
      ts += 3_600_000;
      continue;
    }
    const i = bars.length;
    const cycle = Math.floor(i / 260) % 2;
    const trendDir = cycle === 0 ? 1 : -1;
    const inFlip = i % 260 >= 248;

    const open = price;
    let delta = 0;
    let upperWick = vol * (0.22 + rand() * 0.3);
    let lowerWick = vol * (0.22 + rand() * 0.3);

    if (inFlip) {
      delta = -trendDir * vol * (0.55 + rand() * 0.25);
    } else if (i % 19 === 14) {
      delta = -trendDir * vol * 0.52;
    } else if (i % 19 === 15) {
      delta = -trendDir * vol * 0.28;
      if (trendDir > 0) lowerWick = vol * 0.65;
      else upperWick = vol * 0.65;
    } else if (i % 19 === 16) {
      delta = trendDir * vol * 1.15;
    } else {
      delta = trendDir * vol * (0.14 + rand() * 0.38) + (rand() - 0.5) * vol * 0.32;
    }

    const close = Math.max(0.1, Number((open + delta).toFixed(5)));
    const high = Number((Math.max(open, close) + upperWick).toFixed(5));
    const low = Number(Math.max(0.05, Math.min(open, close) - lowerWick).toFixed(5));
    bars.push({
      date: new Date(ts).toISOString().replace("T", " ").slice(0, 19),
      ts,
      open,
      high,
      low,
      close,
      volume: Math.round(1200 + rand() * 1600),
    });
    price = close;
    ts += 3_600_000;
  }
  return bars;
}

function makeBaseCandidate(overrides: Partial<SignalCandidate> = {}): SignalCandidate {
  const isoNow = new Date().toISOString();
  return {
    symbol: "NZDUSD=X",
    market: "forex",
    name: "NZD/USD",
    timeframe: "1d",
    direction: "sell",
    strength: 82,
    qualityScore: 84,
    regime: "trending_bear",
    grade: "A",
    entry: 0.53085,
    stopLoss: 0.53175,
    takeProfit: 0.52954,
    riskReward: 1.46,
    stopAtr: 1.5,
    timeHorizon: "2-5 days",
    setup: "trend_pullback",
    setupLabel: "Trend Pullback",
    trigger: "rejection_close",
    triggerBar: isoNow,
    signalTs: Date.now(),
    tradePlan: null,
    indicators: {
      atr14: 0.0006,
      atrPct: 0.11,
      ema20: 0.5312,
      ema50: 0.5325,
      ema200: 0.535,
      rsi14: 44,
      adx14: 26,
      macdHist: -0.0002,
      roc10: -0.35,
    },
    confluence: 5,
    factors: [
      { name: "Higher-timeframe trend (1w)", detail: "EMA20 < EMA50", score: 1, weight: 25, passed: true, status: "kept" },
      { name: "Liquidity session", detail: "Zero-weighted", score: 0, weight: 0, passed: false, status: "zero_weighted" },
      { name: "Trigger bar close", detail: "Zero-weighted", score: 0, weight: 0, passed: false, status: "zero_weighted" },
      { name: "Momentum agreement", detail: "Zero-weighted", score: 0, weight: 0, passed: false, status: "zero_weighted" },
      { name: "News sentiment (entity-matched)", detail: "Zero-weighted", score: 0, weight: 0, passed: false, status: "zero_weighted" },
    ],
    validation: [],
    prob: 0.62,
    probCalibration: "uncalibrated_low_sample",
    edgeR: 0.55,
    grossEdgeR: 0.55,
    costPct: 0.00015,
    costR: 0.08,
    spreadAtSignalPct: 0.015,
    quoteAsOf: isoNow,
    barsAsOf: isoNow,
    divergencePct: 0.01,
    sentimentScore: 0,
    sentimentLabel: "neutral",
    sentimentSummary: "n/a",
    sentimentConfidence: 0.1,
    newsCount: 0,
    matchedNewsCount: 0,
    buzzCount: 0,
    upcomingEvents: 0,
    eventRisk: "low",
    dataQuality: {
      status: "ok",
      freshSources: 2,
      spreadPct: 0.015,
      quoteLagSec: 2,
      quoteSource: "test",
      barsLagSec: 5,
      historySource: "test",
      bars: 250,
      marketOpen: true,
      phase: "regular",
      sessionLabel: "London/NY",
      stale: false,
      staleReason: null,
      blockedBy: null,
      note: null,
    },
    marketOpen: true,
    sessionLabel: "London/NY",
    levels: [{ price: 0.5295, type: "support", touches: 2, strength: 0.8 }],
    rationale: "Test candidate",
    price: 0.53085,
    changePct: -0.2,
    dataSource: "test",
    analyzedAt: isoNow,
    newsUsed: [],
    pattern5y: null,
    ...overrides,
  };
}

describe("Signal Accuracy Acceptance Suite (Tests 1–7)", () => {
  it("Test 1: Signal ledger logs ALL A/B/C/D signals and resolves the 3 Grade A stops net of measured slippage (-1.21R / -1.28R / -1.21R)", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-acc");
    const now = Date.UTC(2026, 11, 17, 12, 0, 0);

    // Seed measured paper SL slippage matching live 2026-12-17 evidence:
    // NZDUSD SL filled 0.21R beyond SL, AUDUSD SL filled 0.28R beyond SL.
    const measuredProfile = computeMeasuredSlippageProfile([
      {
        symbol: "NZDUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "buy",
        triggerPrice: 0.53175,
        filledPrice: 0.53194,
        plannedRiskPrice: 0.53175 - 0.53085,
        filledAt: now - 4 * 3_600_000,
      },
      {
        symbol: "NZDUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "buy",
        triggerPrice: 0.53175,
        filledPrice: 0.53194,
        plannedRiskPrice: 0.53175 - 0.53085,
        filledAt: now - 3 * 3_600_000,
      },
      {
        symbol: "AUDUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "buy",
        triggerPrice: 0.64133,
        filledPrice: 0.64166,
        plannedRiskPrice: 0.64133 - 0.64014,
        filledAt: now - 3 * 3_600_000,
      },
    ]);

    assert.ok(measuredProfile.bySymbol["NZDUSD=X"], "NZDUSD measured slippage bucket must exist");
    assert.ok(measuredProfile.bySymbol["AUDUSD=X"], "AUDUSD measured slippage bucket must exist");

    // Insert ALL grades A, B, C, D (taken + untaken)
    const sig1 = await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "NZDUSD=X",
          grade: "A",
          timeframe: "1h",
          entry: 0.53085,
          stopLoss: 0.53175,
          takeProfit: 0.52954,
          signalTs: now - 3 * 3_600_000,
        }),
        taken: true,
      },
      source: "agent",
    });
    const sig2 = await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "AUDUSD=X",
          grade: "A",
          timeframe: "1h",
          entry: 0.64014,
          stopLoss: 0.64133,
          takeProfit: 0.63839,
          signalTs: now - 3 * 3_600_000,
        }),
        taken: true,
      },
      source: "agent",
    });
    const sig3 = await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "NZDUSD=X",
          grade: "A",
          timeframe: "4h",
          entry: 0.53085,
          stopLoss: 0.53175,
          takeProfit: 0.52954,
          signalTs: now - 2 * 3_600_000,
        }),
        taken: true,
      },
      source: "agent",
    });
    // Also log B, C, D signals (untaken) to verify all grades are stored and resolved/pending
    await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "EURUSD=X",
          grade: "B",
          timeframe: "1h",
          direction: "buy",
          entry: 1.0713,
          stopLoss: 1.0695,
          takeProfit: 1.074,
          signalTs: now - 2 * 3_600_000,
        }),
        taken: false,
      },
      source: "scan",
    });
    await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "GBPUSD=X",
          grade: "C",
          timeframe: "1h",
          direction: "buy",
          entry: 1.265,
          stopLoss: 1.262,
          takeProfit: 1.27,
          signalTs: now - 1 * 3_600_000,
        }),
        taken: false,
      },
      source: "scan",
    });
    await repo.insertSignal({
      cand: {
        ...makeBaseCandidate({
          symbol: "USDCHF=X",
          grade: "D",
          timeframe: "1d",
          direction: "sell",
          entry: 0.8716,
          stopLoss: 0.875,
          takeProfit: 0.865,
          signalTs: now - 30 * 60_000,
        }),
        taken: false,
      },
      source: "scan",
    });

    const evalRes = await evaluateOpenSignals(
      repo,
      async (sym) => {
        if (sym === "NZDUSD=X") {
          return {
            bars: [
              { date: new Date(now - 3_600_000).toISOString(), ts: now - 3_600_000, open: 0.53085, high: 0.5321, low: 0.5307, close: 0.5319, volume: 1000 },
            ],
          };
        }
        if (sym === "AUDUSD=X") {
          return {
            bars: [
              { date: new Date(now - 3_600_000).toISOString(), ts: now - 3_600_000, open: 0.64014, high: 0.6418, low: 0.64, close: 0.6416, volume: 1000 },
            ],
          };
        }
        if (sym === "EURUSD=X") {
          return {
            bars: [
              { date: new Date(now - 3_600_000).toISOString(), ts: now - 3_600_000, open: 1.0713, high: 1.0745, low: 1.071, close: 1.0742, volume: 1000 },
            ],
          };
        }
        if (sym === "USDCHF=X") {
          return {
            bars: [
              { date: new Date(now - 10 * 60_000).toISOString(), ts: now - 10 * 60_000, open: 0.8716, high: 0.8722, low: 0.871, close: 0.8715, volume: 500 },
            ],
          };
        }
        // GBPUSD remains inside SL/TP -> pending
        return {
          bars: [
            { date: new Date(now - 10 * 60_000).toISOString(), ts: now - 10 * 60_000, open: 1.2655, high: 1.2665, low: 1.2645, close: 1.266, volume: 500 },
          ],
        };
      },
      { now, slippageProfile: measuredProfile },
    );

    assert.equal(evalRes.checked, 6);
    assert.equal(evalRes.resolved, 4);

    const allRows = await repo.listSignals({ limit: 50 });
    const byId = new Map(allRows.map((r) => [r.id, r]));
    const r1 = byId.get(sig1.id)!;
    const r2 = byId.get(sig2.id)!;
    const r3 = byId.get(sig3.id)!;

    assert.equal(r1.status, "loss");
    assert.equal(r2.status, "loss");
    assert.equal(r3.status, "loss");
    // Net R includes spread + measured SL slippage (~ -1.21R, -1.28R, -1.21R)
    assert.ok((r1.netR ?? 0) <= -1.15 && (r1.netR ?? 0) >= -1.45, `Expected NZDUSD netR near -1.21R, got ${r1.netR}`);
    assert.ok((r2.netR ?? 0) <= -1.20 && (r2.netR ?? 0) >= -1.50, `Expected AUDUSD netR near -1.28R, got ${r2.netR}`);
    assert.ok((r3.netR ?? 0) <= -1.15 && (r3.netR ?? 0) >= -1.45, `Expected NZDUSD #2 netR near -1.21R, got ${r3.netR}`);

    const resolvedRows = await repo.resolvedSignals();
    const openRows = await repo.listOpen(50);
    assert.equal(openRows.length, 2, "Remaining C/D signals stay pending in ledger");
    const stats = computeSignalStats(resolvedRows, openRows.length, now, { slippageProfile: measuredProfile });
    assert.equal(stats.byGrade.A.n, 3);
    assert.equal(stats.byGrade.A.proven, false);
    assert.equal(stats.byGrade.A.proofLabel, `n=3/${GRADE_PROOF_SAMPLE_MIN} — unproven`);
    assert.ok(stats.bySymbolTimeframe["NZDUSD=X · 1h"], "Per-symbol/timeframe stats must exist");
    assert.equal(stats.last30Signals.n, 4, "Last-30 stats must be populated");
  });

  it("Test 2: Calibration DEGRADED caps ALL grades at B, emits zero Grade A, and labels every card uncalibrated with n/100 proof", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-cal");

    const degradedPolicy = buildGradeCalibrationPolicy({
      resolvedSignals: [],
      monitorStatus: "degraded",
    });
    assert.equal(degradedPolicy.calibrationDegraded, true);
    assert.equal(degradedPolicy.maxAllowedGrade, "B");
    assert.equal(degradedPolicy.label, "uncalibrated — calibration degraded");

    const strongRawA = makeBaseCandidate({
      symbol: "EURUSD=X",
      timeframe: "4h",
      grade: "A",
      qualityScore: 92,
      grossEdgeR: 0.95,
      edgeR: 0.95,
      entry: 1.08,
      stopLoss: 1.074,
      takeProfit: 1.095,
    });

    const governed = applySignalAccuracyPolicy(strongRawA, {
      calibrationPolicy: degradedPolicy,
    });

    assert.notEqual(governed.grade, "A", "No signal may display Grade A when calibration is DEGRADED");
    assert.equal(governed.grade, "B");
    assert.equal(governed.gradeCappedFrom, "A");
    assert.equal(governed.gradeCalibrationLabel, "uncalibrated — calibration degraded");
    assert.equal(governed.gradeProven, false);
    assert.equal(governed.gradeProofLabel, "n=0/100 — unproven");
    assert.equal(governed.prob, null, "Uncalibrated/unproven win-rate claim must be suppressed");

    const card = await signalCard(repo, governed);
    assert.ok(card, "signalCard must return card for directional candidate");
    assert.equal(card.grade, "B");
    assert.equal(card.gradeCalibrationLabel, "uncalibrated — calibration degraded");
    assert.equal(card.gradeProofLabel, "n=0/100 — unproven");
    assert.equal(card.gradeProven, false);
  });

  it("Test 3: A +0.10R gross-edge signal is suppressed from A/B with net edge <= 0 after measured slippage, never Grade A", () => {
    const now = Date.UTC(2026, 11, 17, 12, 0, 0);
    const measuredProfile = computeMeasuredSlippageProfile([
      {
        symbol: "NZDUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "buy",
        triggerPrice: 0.53175,
        filledPrice: 0.53194,
        plannedRiskPrice: 0.53175 - 0.53085,
        filledAt: now - 3_600_000,
      },
      {
        symbol: "AUDUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "buy",
        triggerPrice: 0.64133,
        filledPrice: 0.64166,
        plannedRiskPrice: 0.64133 - 0.64014,
        filledAt: now - 3_600_000,
      },
    ]);

    const healthyPolicy = buildGradeCalibrationPolicy({
      resolvedSignals: [],
      monitorStatus: "healthy",
    });

    const thinEdgeCand = makeBaseCandidate({
      symbol: "NZDUSD=X",
      timeframe: "1d",
      grade: "A",
      qualityScore: 86,
      grossEdgeR: 0.10,
      edgeR: 0.10,
      entry: 0.53085,
      stopLoss: 0.53175,
      takeProfit: 0.52954,
    });

    const result = applySignalAccuracyPolicy(thinEdgeCand, {
      calibrationPolicy: healthyPolicy,
      slippageProfile: measuredProfile,
    });

    assert.equal(result.grossEdgeR, 0.1);
    assert.ok((result.measuredSlippageR ?? 0) >= 0.2, `Expected measured slippage >= 0.20R, got ${result.measuredSlippageR}`);
    assert.ok((result.netEdgeR ?? 1) <= 0, `Expected netEdgeR <= 0 after slippage, got ${result.netEdgeR}`);
    assert.ok(result.grade === "C" || result.grade === "D", `Thin +0.10R signal must be suppressed from A/B (got Grade ${result.grade})`);
    assert.equal(MIN_NET_EDGE_FOR_AB, 0.4);
  });

  it("Test 4: Mode B with A+B filter executes 0 Grade C/D trades and excludedByGradeFilter equals stored C/D count", async () => {
    const bars = buildDeterministicFxHourlyBars(320, { startIso: "2026-10-20T00:00:00Z", basePrice: 1.08 });
    const t = (idx: number) => bars[idx].ts!;
    const storedSignals: StoredAgentSignalLike[] = [
      { id: "sig-a", symbol: "EURUSD=X", direction: "buy", grade: "A", qualityScore: 84, entry: bars[180].close, stopLoss: bars[180].close - 0.0025, takeProfit: bars[180].close + 0.0045, createdAt: t(180) },
      { id: "sig-b", symbol: "EURUSD=X", direction: "sell", grade: "B", qualityScore: 70, entry: bars[210].close, stopLoss: bars[210].close + 0.0025, takeProfit: bars[210].close - 0.0045, createdAt: t(210) },
      { id: "sig-c1", symbol: "EURUSD=X", direction: "sell", grade: "C", qualityScore: 52, entry: bars[230].close, stopLoss: bars[230].close + 0.0025, takeProfit: bars[230].close - 0.0045, createdAt: t(230) },
      { id: "sig-c2", symbol: "EURUSD=X", direction: "buy", grade: "C", qualityScore: 50, entry: bars[250].close, stopLoss: bars[250].close - 0.0025, takeProfit: bars[250].close + 0.0045, createdAt: t(250) },
      { id: "sig-d1", symbol: "EURUSD=X", direction: "sell", grade: "D", qualityScore: 38, entry: bars[270].close, stopLoss: bars[270].close + 0.0025, takeProfit: bars[270].close - 0.0045, createdAt: t(270) },
    ];

    const config = normalizeSignalReplayConfig(
      {
        mode: "ai_agent_replay",
        symbol: "EURUSD=X",
        timeframe: "1h",
        startDate: bars[160].date.slice(0, 10),
        endDate: bars[bars.length - 1].date.slice(0, 10),
        gradesIncluded: ["A", "B"],
        enforceOriginalGates: true,
      },
      "forex",
      "EURUSD=X",
    );

    const result = await runSignalEngineReplay(config, {
      historyBars: bars,
      storedAgentSignals: storedSignals,
    });

    const executedGrades = result.trades.map((tr) => tr.grade);
    const cdExecuted = executedGrades.filter((g) => g === "C" || g === "D");
    assert.equal(cdExecuted.length, 0, `Mode B under A+B filter must execute 0 Grade C/D trades, got ${cdExecuted.join(",")}`);
    assert.equal(result.aiAgentReplay.storedDecisionsBeforeGradeFilter, 5);
    assert.equal(result.aiAgentReplay.excludedByGradeFilter, 3);
    assert.deepEqual(result.aiAgentReplay.excludedByGradeBreakdown, { C: 2, D: 1 });
  });

  it("Test 5: EURUSD 1h backtest gates-ON vs gates-OFF completeness, grade split, ordering audit, distinct hashes, and deterministic repeat", async () => {
    const bars = buildDeterministicFxHourlyBars(650, { startIso: "2026-10-01T00:00:00Z", basePrice: 1.075 });
    const startDate = bars[220].date.slice(0, 10);
    const endDate = bars[bars.length - 1].date.slice(0, 10);

    const measuredProfile = computeMeasuredSlippageProfile([
      {
        symbol: "EURUSD=X",
        market: "forex",
        kind: "stop_loss",
        side: "sell",
        triggerPrice: 1.07,
        filledPrice: 1.0697,
        plannedRiskPrice: 1.072 - 1.07,
        filledAt: Date.UTC(2026, 11, 17, 10, 0, 0),
      },
    ]);

    const cfgOn = normalizeSignalReplayConfig(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD=X",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: true,
      },
      "forex",
      "EURUSD=X",
    );
    const cfgOff = normalizeSignalReplayConfig(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD=X",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      "forex",
      "EURUSD=X",
    );

    const runOn1 = await runSignalEngineReplay(cfgOn, { historyBars: bars, measuredSlippageProfile: measuredProfile });
    const runOn2 = await runSignalEngineReplay(cfgOn, { historyBars: bars, measuredSlippageProfile: measuredProfile });
    const runOff = await runSignalEngineReplay(cfgOff, { historyBars: bars, measuredSlippageProfile: measuredProfile });

    // Completeness < 95% must suppress headline expectancy and mark non-decision-grade
    assert.equal(runOn1.dataQuality.minDecisionGradeCompletenessPct, 95);
    if (runOn1.dataQuality.completenessScorePct < 95) {
      assert.equal(runOn1.dataQuality.decisionGrade, false);
      assert.equal(runOn1.dataQuality.suppressHeadlineExpectancy, true);
    }

    // Repeat run must be strictly identical
    assert.equal(runOn1.determinism.candleWindowHash, runOn2.determinism.candleWindowHash);
    assert.equal(runOn1.determinism.resultHash, runOn2.determinism.resultHash);

    // Gates ON vs OFF must produce distinct result hashes
    assert.notEqual(runOn1.determinism.resultHash, runOff.determinism.resultHash);

    // Measured slippage distribution reported in exit assumptions
    assert.ok(runOn1.executionAssumptions.exitFillAssumptions.measuredSlippageDistribution);

    // High-confidence grade-ordering inversion banner check (D > A on n >= 30)
    const invCheck = computeGradeOrderingDiagnostics([
      { key: "A", label: "Grade A", trades: 32, wins: 12, losses: 20, breakeven: 0, winRatePct: 37.5, netPnlUsd: -400, profitFactor: 0.6, avgR: -0.25, expectancyR: -0.25, maxDrawdownPct: 5, sampleAdequate: true, minimumSampleRequired: 30 },
      { key: "D", label: "Grade D", trades: 30, wins: 22, losses: 8, breakeven: 0, winRatePct: 73.3, netPnlUsd: 900, profitFactor: 4.0, avgR: 0.55, expectancyR: 0.55, maxDrawdownPct: 2, sampleAdequate: true, minimumSampleRequired: 30 },
    ]);
    assert.equal(invCheck.monotonic, false);
    assert.equal(invCheck.invertedHighConfidence, true);
    assert.equal(invCheck.auditBanner, "grade ordering inverted — do not trust grades");

    // Verify 5Y below-base-rate context-only labeling
    const nowIso = new Date().toISOString();
    const belowBase5y = evaluatePatternAgreement({
      direction: "sell",
      timeframe: "1d",
      verdict: {
        symbol: "NZDUSD=X",
        market: "forex",
        bias: "sell",
        bullishPct: 25,
        bearishPct: 60,
        sidewaysPct: 15,
        expectedReturnPct: -0.8,
        k: 12,
        yearsCovered: 5,
        barsAnalyzed: 1200,
        windowLabel: "5y",
        isShortHistory: false,
        quoteAsOf: nowIso,
        quoteAgeSec: 5,
        quoteSource: "test",
        quoteCached: false,
        anchoredToBarClose: true,
        barCloseAgeSec: 5,
        marketOpen: true,
        stale: false,
        staleReason: null,
        computedAt: nowIso,
        cached: false,
        cacheAgeSec: 0,
        cacheTtlSec: 300,
        biasDerivation: "analog_median",
        gateVersion: PATTERN_5Y_GATE_VERSION,
        freshnessGate: {
          gateVersion: PATTERN_5Y_GATE_VERSION,
          status: "fresh",
          stale: false,
          marketOpen: true,
          quoteAsOf: nowIso,
          quoteAgeSec: 5,
          staleLimitSec: 600,
          barCloseAsOf: nowIso,
          barCloseAgeSec: 5,
          cacheAgeSec: 0,
          cacheTtlSec: 300,
          anchoredToBarClose: true,
          failedInput: null,
          reason: null,
        },
        belowBaseRate: true,
        walkForwardHitRatePct: 16.7,
        baseRatePct: 52.9,
        edgeVsBasePct: -36.2,
      },
    });
    assert.equal(belowBase5y.belowBaseRate, true);
    assert.ok(belowBase5y.belowBaseRateLabel?.includes("below base rate — context only"));
    assert.ok(belowBase5y.contextText.includes("below base rate — context only"));
  });

  it("Test 6: Unified signal source parity across 5 symbols — Agent, Scanner, and Deep return identical grade, gross/net edge, and 5Y state", async () => {
    clearUnifiedSignalCache();
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-parity");

    const symbols = ["EURUSD=X", "GBPUSD=X", "AUDUSD=X", "NZDUSD=X", "USDCHF=X"];
    const basePrices: Record<string, number> = {
      "EURUSD=X": 1.0713,
      "GBPUSD=X": 1.264,
      "AUDUSD=X": 0.6402,
      "NZDUSD=X": 0.53085,
      "USDCHF=X": 0.8716,
    };

    const customAnalyze = async (sym: string, tf: string): Promise<SignalCandidate> => {
      const p = basePrices[sym] ?? 1.0;
      return makeBaseCandidate({
        symbol: sym,
        timeframe: tf,
        entry: p,
        stopLoss: Number((p * 1.002).toFixed(5)),
        takeProfit: Number((p * 0.996).toFixed(5)),
        grossEdgeR: 0.65,
        edgeR: 0.65,
        qualityScore: 81,
        grade: "A",
        pattern5y: {
          state: "neutral",
          rawState: "neutral",
          timeframeEligible: tf === "4h" || tf === "1d",
          belowBaseRate: true,
          belowBaseRateLabel: "below base rate — context only",
          badgeLabel: null,
          contextText: "5Y context: Neutral · below base rate — context only",
          methodNote: "Shadow only",
          gateVersion: PATTERN_5Y_GATE_VERSION,
          verdict: null,
        },
      });
    };

    const degradedPolicy = buildGradeCalibrationPolicy({ resolvedSignals: [], monitorStatus: "degraded" });
    const slippageProfile = computeMeasuredSlippageProfile([]);

    // Scanner call
    const scannerBundle = await getUnifiedSignals(repo, symbols, {
      timeframes: ["1h"],
      calibrationPolicy: degradedPolicy,
      slippageProfile,
      analyzeFn: customAnalyze,
    });

    // Deep & Agent calls for each of the 5 symbols
    for (const sym of symbols) {
      const scanMatch = scannerBundle.candidates.find((c) => c.symbol === sym && c.timeframe === "1h");
      assert.ok(scanMatch, `Scanner missing ${sym}`);

      const deepBundle = await getUnifiedSymbolSignals(repo, sym, {
        timeframes: ["1h"],
        calibrationPolicy: degradedPolicy,
        slippageProfile,
        analyzeFn: customAnalyze,
      });
      const deepMatch = deepBundle.candidates[0];
      assert.ok(deepMatch, `Deep missing ${sym}`);

      const agentCard = await signalCard(repo, deepMatch);
      assert.ok(agentCard, `Agent card missing ${sym}`);

      // Exact parity across Scanner, Deep, and Agent
      assert.equal(scanMatch.grade, deepMatch.grade);
      assert.equal(deepMatch.grade, agentCard.grade);
      assert.equal(scanMatch.netEdgeR, deepMatch.netEdgeR);
      assert.equal(deepMatch.netEdgeR, agentCard.netEdgeR);
      assert.equal(scanMatch.grossEdgeR, deepMatch.grossEdgeR);
      assert.equal(scanMatch.pattern5y?.state ?? null, deepMatch.pattern5y?.state ?? null);
      assert.equal(deepMatch.pattern5y?.state ?? null, agentCard.pattern5y?.state ?? null);

      const diff = detectSignalSourceDisagreement("scanner", scanMatch, "deep", deepMatch);
      assert.equal(diff.hasDisagreement, false, `Unexpected disagreement for ${sym}`);
    }

    // Disagreement detector must flag mismatched grade/edge/5Y explicitly
    const s1 = scannerBundle.candidates[0];
    const mismatched = { ...s1, grade: "D" as const };
    const disagreement = detectSignalSourceDisagreement("scanner", s1, "agent", mismatched);
    assert.equal(disagreement.hasDisagreement, true);
    assert.ok(disagreement.differences.some((d) => d.includes("grade mismatch")));

    // Verify 4 noisy factors are zero-weighted while structural factors are kept
    const bars = buildDeterministicFxHourlyBars(260, { basePrice: 1.08 });
    const ctx = computeContext(bars, TF_PARAMS["1h"], { timeframe: "1h", market: "forex", price: bars[259].close });
    const facs = confluenceFactors(
      ctx,
      259,
      { id: "trend_pullback", dir: 1, trigger: "rejection_close" },
      "1h",
      "forex",
      {
        score: 0.4,
        label: "bullish",
        confidence: 0.8,
        newsScore: 0.4,
        newsCount: 5,
        matchedCount: 3,
        buzzScore: 0.2,
        buzzCount: 5,
        events: [],
        upcomingHighImpact: [],
        calendarAvailable: true,
        calendarStatus: "available",
        eventRisk: "low",
        eventRiskGate: {
          level: "normal",
          blocksNewEntry: false,
          blocksProtectiveExits: false,
          nextEventMinutes: null,
          nextEventTitle: null,
          nextEventCurrency: null,
          reasons: [],
          relevantDrivers: [],
        },
        newsConflict: {
          hasConflict: false,
          bullishCount: 0,
          bearishCount: 0,
          factCount: 0,
          opinionCount: 0,
          speculationCount: 0,
          summary: "none",
        },
        relevantDrivers: [],
        nextEvent: null,
        fearGreed: null,
        news: [],
        sources: ["test"],
        fetchedAt: new Date().toISOString(),
      },
      0.002,
      bars[259].close,
    );
    const zeroWeightedNames = facs.filter((f) => f.weight === 0).map((f) => f.name).sort();
    const keptNames = facs.filter((f) => f.weight > 0).map((f) => f.name).sort();
    assert.deepEqual(zeroWeightedNames, [
      "Liquidity session",
      "Momentum agreement",
      "News sentiment (entity-matched)",
      "Trigger bar close",
    ]);
    assert.ok(keptNames.length >= 4, `Expected kept core inputs >= 4, got ${keptNames.join(", ")}`);
  });

  it("Test 7: Same-day NZDUSD SELL re-entry after SL is blocked unless netEdgeR >= +0.60R AND 5Y confirmed on 4h/1d, plus LONG USD correlation risk shown", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-risk");
    const now = Date.UTC(2026, 11, 17, 13, 0, 0);

    // 1. Direct pre-trade check unit verification (Muse Clean 1300 scenario: $1,300 equity)
    // Open position: SELL AUDUSD 0.41 lot (41,000 units), SL 0.64133 vs entry 0.64014 -> ~$48.79 risk
    // Proposed order: SELL NZDUSD 0.55 lot (55,000 units), SL 0.53175 vs entry 0.53085 -> ~$49.50 risk
    const checkBlocked = evaluateSmallAccountPreTradeCheck({
      equityUsd: 1300,
      openPositions: [
        { symbol: "AUDUSD=X", qty: -41_000, avgCost: 0.64014, lastPrice: 0.64014, stopLoss: 0.64133, convToUsd: 1 },
      ],
      proposed: {
        symbol: "NZDUSD=X",
        side: "sell",
        qty: 55_000,
        entryPrice: 0.53085,
        stopLoss: 0.53175,
        convToUsd: 1,
        riskPctOverride: 3.81,
      },
      recentSlExitsToday: [
        { symbol: "NZDUSD=X", direction: "sell", closedAt: now - 30 * 60_000, exitReason: "stop_loss", rMultiple: -1.21 },
      ],
      signalContext: { netEdgeR: 0.45, pattern5yState: "neutral", timeframe: "1h" },
    });

    assert.equal(checkBlocked.defaultRiskPct, SMALL_ACCOUNT_DEFAULT_RISK_PCT);
    assert.equal(checkBlocked.warnThresholdPct, SMALL_ACCOUNT_WARN_RISK_PCT);
    assert.equal(checkBlocked.reentryGuard.blocked, true);
    assert.equal(checkBlocked.blocked, true);
    assert.ok(checkBlocked.highRiskWarning?.includes("2%"));
    assert.equal(checkBlocked.correlation.hasOverlap, true);
    const longUsdGroup = checkBlocked.correlation.groups.find((g) => g.label === "LONG USD");
    assert.ok(longUsdGroup, "SELL AUDUSD + SELL NZDUSD must flag LONG USD correlation");
    assert.ok(longUsdGroup.combinedRiskUsd > 95 && longUsdGroup.combinedRiskUsd < 102, `Expected combined risk ~$98.29, got ${longUsdGroup.combinedRiskUsd}`);
    assert.ok(longUsdGroup.combinedRiskPct > 7.2 && longUsdGroup.combinedRiskPct < 7.9, `Expected combined risk ~7.56%, got ${longUsdGroup.combinedRiskPct}`);

    // Override fails if timeframe is 1h even when netEdgeR >= +0.60R and 5Y confirmed
    const checkWrongTf = evaluateSmallAccountPreTradeCheck({
      equityUsd: 1300,
      openPositions: [],
      proposed: {
        symbol: "NZDUSD=X",
        side: "sell",
        qty: 15_000,
        entryPrice: 0.53085,
        stopLoss: 0.53175,
        convToUsd: 1,
        riskPctOverride: 1.0,
      },
      recentSlExitsToday: [
        { symbol: "NZDUSD=X", direction: "sell", closedAt: now - 30 * 60_000, exitReason: "stop_loss", rMultiple: -1.21 },
      ],
      signalContext: { netEdgeR: 0.72, pattern5yState: "confirmed", timeframe: "1h" },
    });
    assert.equal(checkWrongTf.reentryGuard.blocked, true);

    // Override succeeds ONLY when netEdgeR >= +0.60R AND 5Y confirmed AND timeframe in 4h/1d
    const checkOverrideOk = evaluateSmallAccountPreTradeCheck({
      equityUsd: 1300,
      openPositions: [],
      proposed: {
        symbol: "NZDUSD=X",
        side: "sell",
        qty: 15_000,
        entryPrice: 0.53085,
        stopLoss: 0.53175,
        convToUsd: 1,
        riskPctOverride: 1.0,
      },
      recentSlExitsToday: [
        { symbol: "NZDUSD=X", direction: "sell", closedAt: now - 30 * 60_000, exitReason: "stop_loss", rMultiple: -1.21 },
      ],
      signalContext: { netEdgeR: 0.68, pattern5yState: "confirmed", timeframe: "4h" },
    });
    assert.equal(checkOverrideOk.reentryGuard.blocked, false);
    assert.equal(checkOverrideOk.reentryGuard.overrideQualified, true);

    // 2. Live paper order engine enforcement: after an SL exit today on NZDUSD SELL, a second SELL is blocked
    const quotes: Record<string, MarketQuote> = {
      "NZDUSD=X": { symbol: "NZDUSD=X", market: "forex", name: "NZDUSD", price: 0.53085, bid: 0.53083, ask: 0.53087, currency: "USD", stale: false, source: "test", marketOpen: true, asOf: new Date().toISOString() },
      "AUDUSD=X": { symbol: "AUDUSD=X", market: "forex", name: "AUDUSD", price: 0.64014, bid: 0.64012, ask: 0.64016, currency: "USD", stale: false, source: "test", marketOpen: true, asOf: new Date().toISOString() },
    };
    setPaperProviders({
      quote: async (sym) => quotes[sym] ?? quotes["NZDUSD=X"],
    });

    const acc = await repo.createAccount({
      name: "Muse Clean 1300",
      baseCurrency: "USD",
      startingCash: 1300,
    });
    await setActivePaperBroker(repo, "icmarkets_raw", acc.id);

    // Record an opening NZDUSD SELL followed by a same-day BUY SL close (flat position, SL exit today)
    const openSellOrder = await repo.createOrder({
      accountId: acc.id,
      symbol: "NZDUSD=X",
      market: "forex",
      side: "sell",
      type: "market",
      qty: 55_000,
      limitPrice: null,
      note: "Initial NZDUSD sell entry",
      source: "agent",
    });
    await repo.fillOrder(openSellOrder.id, {
      filledPrice: 0.53085,
      filledQty: 55_000,
      fee: 1.9,
      filledAt: Date.now() - 40 * 60_000,
    });
    const slCloseOrder = await repo.createOrder({
      accountId: acc.id,
      symbol: "NZDUSD=X",
      market: "forex",
      side: "buy",
      type: "market",
      qty: 55_000,
      limitPrice: null,
      note: "Protective stop_loss fill",
      source: "protective_sl",
      exitReason: "stop_loss",
      internalProtectiveExit: true,
    });
    await repo.fillOrder(slCloseOrder.id, {
      filledPrice: 0.53194,
      filledQty: 55_000,
      fee: 1.9,
      filledAt: Date.now() - 10 * 60_000,
      exitReason: "stop_loss",
      rMultiple: -1.21,
    });

    const blockedOrder = await placePaperOrder(repo, {
      accountId: acc.id,
      symbol: "NZDUSD=X",
      side: "sell",
      type: "market",
      qty: 55_000,
      stopLoss: 0.53175,
      takeProfit: 0.52954,
      relaxedRisk: true,
      signalContext: { netEdgeR: 0.42, pattern5yState: "neutral", timeframe: "1h" },
    });
    assert.equal(blockedOrder.ok, false);
    assert.equal(blockedOrder.reentryBlocked, true);
    assert.ok(blockedOrder.message.includes("Same-day") || blockedOrder.message.includes("blocked"));
  });
});
