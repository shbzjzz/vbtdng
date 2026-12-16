import test from "node:test";
import assert from "node:assert/strict";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import {
  clearFxRateCache,
  setFxRateTtlMs,
  setRiskQuoteProvider,
} from "../server/risk/manager.ts";
import {
  computeClosedOrderPnlMap,
  computePositionsDetailed,
  getAccountSnapshot,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import {
  evaluateResearchDecision,
  MAX_SPREAD_PCT_BY_MARKET,
  MIN_MTF_ALIGNMENT_SCORE,
  MIN_NET_RISK_REWARD,
  MIN_TRADE_OOS_TRADES,
  resolveCalendarAvailability,
  runDeepResearchWorkflow,
  summarizeToolPayload,
  ToolOrchestrator,
  type EvaluateResearchDecisionInput,
} from "../server/agent/research.ts";
import {
  buildCalibrationReport,
  calibrateProbability,
  evaluateWalkForwardCalibration,
  purgeOverlappingTrainingRows,
  type CalibrationSignalSample,
} from "../server/signals/calibration.ts";
import {
  diagnoseConfiguredGeminiModels,
  runWithModelFailover,
} from "../server/gemini.ts";
import { evaluateResearchHealth } from "../server/signals/monitor.ts";
import { getQuote } from "../server/market/gateway.ts";
import { marketClock } from "../server/market/time.ts";
import type { SignalCandidate } from "../server/signals/engine.ts";
import type { MtfAlignmentReport } from "../server/signals/mtf.ts";
import type { EventRiskGate } from "../server/signals/sentiment.ts";
import type { MarketKind } from "../server/types.ts";

// ---------------------------------------------------------------------------
// Helpers for P0 Deep Research Decision Gate Tests
// ---------------------------------------------------------------------------

function makeValidCandidate(overrides: Partial<SignalCandidate> = {}): SignalCandidate {
  const setup = overrides.setup ?? "ema_pullback";
  const direction = overrides.direction ?? "buy";
  const dir: 1 | -1 = direction === "sell" ? -1 : 1;
  return {
    symbol: "EURUSD=X",
    market: "forex",
    timeframe: "1h",
    direction,
    grade: "A",
    qualityScore: 84,
    edgeR: 0.42,
    prob: 0.62,
    probCalibration: "calibrated",
    setup,
    regime: "trending_bull",
    regimeV2: "strong_uptrend",
    regimeSuitability: {
      suitability: "favorable",
      scoreAdjustment: 4,
      reason: "Aligned with uptrend",
    },
    entry: 1.1000,
    stopLoss: 1.0950,
    takeProfit: 1.1100,
    riskReward: 2.0,
    netRiskReward: 1.92,
    costPct: 0.0002,
    costR: 0.07,
    indicators: {
      rsi14: 54,
      macdHist: 0.0004,
      adx14: 28,
      atr14: 0.0025,
      ema20: 1.099,
      ema50: 1.096,
      ema200: 1.090,
      volRatio: 1.2,
    },
    validation: [
      {
        setupId: setup,
        dir,
        rr: 2.0,
        atrMult: 1.5,
        costPct: 0.0002,
        all: {
          trades: 60,
          wins: 38,
          losses: 22,
          timeouts: 0,
          winRate: 63.3,
          expectancyR: 0.42,
          profitFactor: 1.9,
          avgBarsHeld: 6,
        },
        outOfSample: {
          trades: 24,
          wins: 15,
          losses: 9,
          timeouts: 0,
          winRate: 62.5,
          expectancyR: 0.38,
          profitFactor: 1.85,
          avgBarsHeld: 6,
        },
      },
    ],
    ...overrides,
  } as unknown as SignalCandidate;
}

function makeValidMtf(overrides: Partial<MtfAlignmentReport> = {}): MtfAlignmentReport {
  return {
    hierarchy: { executionTf: "1h", middleTf: "4h", higherTf: "1d" },
    executionTf: { timeframe: "1h", bias: "bullish", strength: 76, emaSlope: 0.002, rsi: 56 },
    middleTf: { timeframe: "4h", bias: "bullish", strength: 74, emaSlope: 0.002, rsi: 58 },
    higherTf: { timeframe: "1d", bias: "bullish", strength: 80, emaSlope: 0.003, rsi: 60 },
    alignmentState: "full_alignment",
    alignmentScore: 84,
    scoreAdjustment: 6,
    conflictWarnings: [],
    summary: "Aligned with 4h and 1d bullish trend",
    ...overrides,
  } as unknown as MtfAlignmentReport;
}

function makeNormalEventGate(overrides: Partial<EventRiskGate> = {}): EventRiskGate {
  return {
    level: "normal",
    blocksNewEntry: false,
    blocksProtectiveExits: false,
    reasons: ["No high-impact event within caution window."],
    nearestEvent: null,
    upcomingHighImpact: [],
    ...overrides,
  } as EventRiskGate;
}

function makeValidDecisionInput(
  overrides: Partial<EvaluateResearchDecisionInput> = {},
): EvaluateResearchDecisionInput {
  return {
    market: "forex",
    requestedTimeframe: "1h",
    availableTimeframes: ["15m", "1h", "4h"],
    chosen: makeValidCandidate(),
    quote: {
      price: 1.1000,
      stale: false,
      marketOpen: true,
    },
    verifyStatus: "verified",
    spreadPct: 0.02,
    mtfAlignment: makeValidMtf(),
    eventGate: makeNormalEventGate(),
    calendarAvailable: true,
    hasCriticalHistory: true,
    missingInformation: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// P0 — Deep Research TRADE Verdict Gates (All 13+ Required Cases)
// ---------------------------------------------------------------------------

test("P0 Research Gates: valid all-gates-passing setup earns TRADE verdict", () => {
  const decision = evaluateResearchDecision(makeValidDecisionInput());
  assert.equal(decision.verdict, "TRADE");
  assert.equal(decision.direction, "buy");
  assert.equal(decision.timeframeMatched, true);
  assert.equal(decision.protectiveExitsBlocked, false);
  assert.equal(decision.failedGates.length, 0);
});

test("P0 Research Gates (1): conflicting MTF with Grade A is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ grade: "A" }),
      mtfAlignment: makeValidMtf({
        alignmentState: "conflicting",
        alignmentScore: 70,
        conflictWarnings: ["4h bearish vs 1d bullish"],
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("mtf_alignment_state"));
});

test("P0 Research Gates (2): counter-trend with Grade A is rejected without validated counter-trend permission", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ grade: "A", setup: "ema_pullback" }),
      mtfAlignment: makeValidMtf({
        alignmentState: "counter_trend",
        alignmentScore: 60,
        conflictWarnings: ["Counter to 1d downtrend"],
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("mtf_alignment_state"));

  // Verify explicit separately-validated counter-trend mean_reversion strategy exception works
  const permitted = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ grade: "A", setup: "mean_reversion" }),
      mtfAlignment: makeValidMtf({
        alignmentState: "counter_trend",
        alignmentScore: 60,
      }),
      allowValidatedCounterTrend: true,
    }),
  );
  assert.equal(permitted.verdict, "TRADE");
  assert.equal(permitted.failedGates.includes("mtf_alignment_state"), false);
});

test("P0 Research Gates (3): missing MTF data is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      mtfAlignment: null,
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("mtf_availability"));
});

test("P0 Research Gates (4): MTF alignment score below threshold is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      mtfAlignment: makeValidMtf({
        alignmentState: "partial_alignment",
        alignmentScore: MIN_MTF_ALIGNMENT_SCORE - 5,
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("mtf_alignment_score"));
});

test("P0 Research Gates (5): insufficient OOS sample is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({
        validation: [
          {
            setupId: "ema_pullback",
            dir: 1,
            rr: 2.0,
            atrMult: 1.5,
            costPct: 0.0002,
            all: { trades: 15, wins: 10, losses: 5, timeouts: 0, winRate: 66.7, expectancyR: 0.45, profitFactor: 2.1, avgBarsHeld: 5 },
            outOfSample: {
              trades: MIN_TRADE_OOS_TRADES - 3,
              wins: 5,
              losses: 2,
              timeouts: 0,
              winRate: 71.4,
              expectancyR: 0.45,
              profitFactor: 2.1,
              avgBarsHeld: 5,
            },
          },
        ] as any,
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("oos_sample_size"));
});

test("P0 Research Gates (6): negative OOS expectancy is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({
        edgeR: -0.18,
        validation: [
          {
            setupId: "ema_pullback",
            dir: 1,
            rr: 2.0,
            atrMult: 1.5,
            costPct: 0.0002,
            all: { trades: 40, wins: 15, losses: 25, timeouts: 0, winRate: 37.5, expectancyR: -0.18, profitFactor: 0.72, avgBarsHeld: 6 },
            outOfSample: {
              trades: 22,
              wins: 8,
              losses: 14,
              timeouts: 0,
              winRate: 36.4,
              expectancyR: -0.22,
              profitFactor: 0.72,
              avgBarsHeld: 6,
            },
          },
        ] as any,
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("oos_net_expectancy"));
});

test("P0 Research Gates (7): positive gross expectancy but negative net expectancy after costs is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({
        edgeR: 0.05,
        costR: 0.13, // implies gross expectancy = -0.04 + 0.13 = +0.09R, net = -0.04R after costs!
        validation: [
          {
            setupId: "ema_pullback",
            dir: 1,
            rr: 2.0,
            atrMult: 1.5,
            costPct: 0.0005,
            all: { trades: 45, wins: 22, losses: 23, timeouts: 0, winRate: 48.9, expectancyR: 0.05, profitFactor: 1.05, avgBarsHeld: 6 },
            outOfSample: {
              trades: 25,
              wins: 12,
              losses: 13,
              timeouts: 0,
              winRate: 48,
              expectancyR: -0.04, // negative AFTER costs
              profitFactor: 0.94,
              avgBarsHeld: 6,
            },
          },
        ] as any,
      }),
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("oos_net_expectancy"));
});

test("P0 Research Gates (8): excessive spread is rejected", () => {
  const decision = evaluateResearchDecision(
    makeValidDecisionInput({
      market: "forex",
      spreadPct: 0.45, // exceeds 0.15% forex threshold
    }),
  );
  assert.notEqual(decision.verdict, "TRADE");
  assert.ok(decision.failedGates.includes("spread_acceptable"));
});

test("P0 Research Gates (9): failed quote verification is rejected", () => {
  for (const badStatus of ["divergent", "failed", "unverified", "error"]) {
    const decision = evaluateResearchDecision(
      makeValidDecisionInput({ verifyStatus: badStatus }),
    );
    assert.notEqual(decision.verdict, "TRADE", `Status ${badStatus} must block TRADE`);
    assert.ok(decision.failedGates.includes("quote_verification"));
  }
});

test("P0 Research Gates (10): missing or inverted stop-loss / take-profit is rejected", () => {
  const missingSl = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ stopLoss: 0 }),
    }),
  );
  assert.notEqual(missingSl.verdict, "TRADE");
  assert.ok(missingSl.failedGates.includes("stop_and_target_valid"));

  // Inverted BUY levels (SL above entry, TP below entry)
  const invertedBuy = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({
        direction: "buy",
        entry: 1.1000,
        stopLoss: 1.1050,
        takeProfit: 1.0900,
      }),
    }),
  );
  assert.notEqual(invertedBuy.verdict, "TRADE");
  assert.ok(invertedBuy.failedGates.includes("stop_and_target_valid"));
});

test("P0 Research Gates (11): invalid net reward/risk below minimum is rejected", () => {
  const lowRr = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({
        entry: 1.1000,
        stopLoss: 1.0950,
        takeProfit: 1.1040, // 0.80 gross R:R, even lower net
        riskReward: 0.8,
        netRiskReward: MIN_NET_RISK_REWARD - 0.35,
      }),
    }),
  );
  assert.notEqual(lowRr.verdict, "TRADE");
  assert.ok(lowRr.failedGates.includes("net_risk_reward"));
});

test("P0 Research Gates (12): wrong requested timeframe is NEVER silently substituted", async () => {
  // Direct gate evaluation
  const direct = evaluateResearchDecision(
    makeValidDecisionInput({
      requestedTimeframe: "1h",
      availableTimeframes: ["4h"],
      chosen: makeValidCandidate({ timeframe: "4h" }),
    }),
  );
  assert.notEqual(direct.verdict, "TRADE");
  assert.equal(direct.timeframeMatched, false);
  assert.ok(direct.failedGates.includes("exact_timeframe_match"));

  // End-to-end workflow verification: analyzeDeepMtf returns only 4h, caller asks for 1h
  const report = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: {
      analyzeDeepMtf: async () => ({
        symbol: "EURUSD=X",
        market: "forex",
        quote: {
          symbol: "EURUSD=X",
          market: "forex",
          price: 1.1000,
          asOf: new Date().toISOString(),
          source: "mock",
          lagSec: 3,
          stale: false,
          marketOpen: true,
        },
        results: [makeValidCandidate({ timeframe: "4h" })],
        best: makeValidCandidate({ timeframe: "4h" }),
        overall: "buy",
      }) as any,
      getHistory: async () => ({
        symbol: "EURUSD=X",
        market: "forex",
        interval: "1h",
        bars: [],
        source: "mock",
      }) as any,
      analyzeHistoricalPattern: async () => {
        throw new Error("skip 5y");
      },
      verifyPrice: async () => ({
        status: "verified",
        spreadPct: 0.02,
      }) as any,
      getSentiment: async () => ({
        calendarAvailable: true,
        eventGate: makeNormalEventGate(),
        news: [],
        relevantDrivers: ["Fed/ECB"],
      }) as any,
    },
  });

  assert.equal(report.requestedTimeframe, "1h");
  assert.equal(report.selectedTimeframe, null);
  assert.equal(report.decision.verdict, "NO TRADE");
  assert.equal(report.decision.timeframeMatched, false);
  assert.equal(report.tradePlan.tradeable, false);
});

test("P0 Research Gates (13): missing economic calendar data and high-impact event block reject TRADE without blocking protective exits", () => {
  const missingCal = evaluateResearchDecision(
    makeValidDecisionInput({
      calendarAvailable: false,
      eventGate: null,
    }),
  );
  assert.notEqual(missingCal.verdict, "TRADE");
  assert.ok(missingCal.failedGates.includes("event_risk_calendar"));
  assert.equal(missingCal.protectiveExitsBlocked, false);

  const highImpactBlock = evaluateResearchDecision(
    makeValidDecisionInput({
      calendarAvailable: true,
      eventGate: makeNormalEventGate({
        level: "block_new_entry",
        blocksNewEntry: true,
        blocksProtectiveExits: false,
        reasons: ["US CPI release in 15m"],
      }),
    }),
  );
  assert.notEqual(highImpactBlock.verdict, "TRADE");
  assert.ok(highImpactBlock.failedGates.includes("event_risk_gate"));
  assert.equal(highImpactBlock.protectiveExitsBlocked, false);
});

// ---------------------------------------------------------------------------
// P0 — Spread Gate Strict Fail-Closed Suite (All 7 Required Cases)
// ---------------------------------------------------------------------------

test("P0 Spread Gate: missing, null, NaN, negative, exact-max, above-max, and valid spreads", () => {
  const maxForex = MAX_SPREAD_PCT_BY_MARKET.forex; // 0.15%

  // 1) Missing spread (undefined) MUST block TRADE
  const missingSpread = evaluateResearchDecision(
    makeValidDecisionInput({
      market: "forex",
      spreadPct: undefined as unknown as number | null,
    }),
  );
  assert.equal(missingSpread.verdict, "NO TRADE");
  assert.ok(missingSpread.failedGates.includes("spread_acceptable"));
  assert.ok(
    missingSpread.rejectionReasons.some((r) => /missing|unavailable/i.test(r)),
    `Expected missing/unavailable spread reason, got: ${missingSpread.rejectionReasons.join(" | ")}`,
  );

  // 2) null spread MUST block TRADE
  const nullSpread = evaluateResearchDecision(
    makeValidDecisionInput({ market: "forex", spreadPct: null }),
  );
  assert.equal(nullSpread.verdict, "NO TRADE");
  assert.ok(nullSpread.failedGates.includes("spread_acceptable"));
  assert.ok(
    nullSpread.rejectionReasons.some((r) => /missing|unavailable/i.test(r)),
    `Expected missing/unavailable spread reason for null, got: ${nullSpread.rejectionReasons.join(" | ")}`,
  );

  // 3) NaN (and Infinity) spread MUST block TRADE
  for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const nanSpread = evaluateResearchDecision(
      makeValidDecisionInput({ market: "forex", spreadPct: badVal }),
    );
    assert.equal(nanSpread.verdict, "NO TRADE");
    assert.ok(nanSpread.failedGates.includes("spread_acceptable"));
    assert.ok(
      nanSpread.rejectionReasons.some((r) => /malformed|non-finite/i.test(r)),
      `Expected malformed/non-finite reason for ${String(badVal)}, got: ${nanSpread.rejectionReasons.join(" | ")}`,
    );
  }

  // 4) Negative spread MUST block TRADE
  const negSpread = evaluateResearchDecision(
    makeValidDecisionInput({ market: "forex", spreadPct: -0.01 }),
  );
  assert.equal(negSpread.verdict, "NO TRADE");
  assert.ok(negSpread.failedGates.includes("spread_acceptable"));
  assert.ok(
    negSpread.rejectionReasons.some((r) => /negative/i.test(r)),
    `Expected negative spread reason, got: ${negSpread.rejectionReasons.join(" | ")}`,
  );

  // 5) Spread exactly at permitted maximum MUST pass spread gate and earn TRADE
  const exactMaxSpread = evaluateResearchDecision(
    makeValidDecisionInput({ market: "forex", spreadPct: maxForex }),
  );
  assert.equal(exactMaxSpread.verdict, "TRADE");
  assert.equal(exactMaxSpread.failedGates.includes("spread_acceptable"), false);

  // 6) Spread just above permitted maximum MUST block TRADE
  const aboveMaxSpread = evaluateResearchDecision(
    makeValidDecisionInput({ market: "forex", spreadPct: maxForex + 0.001 }),
  );
  assert.equal(aboveMaxSpread.verdict, "NO TRADE");
  assert.ok(aboveMaxSpread.failedGates.includes("spread_acceptable"));
  assert.ok(
    aboveMaxSpread.rejectionReasons.some((r) => /exceeds maximum/i.test(r)),
    `Expected exceeds maximum reason, got: ${aboveMaxSpread.rejectionReasons.join(" | ")}`,
  );

  // 7) Valid spread below maximum MUST pass spread gate and earn TRADE
  const validSpread = evaluateResearchDecision(
    makeValidDecisionInput({ market: "forex", spreadPct: 0.02 }),
  );
  assert.equal(validSpread.verdict, "TRADE");
  assert.equal(validSpread.failedGates.includes("spread_acceptable"), false);
});

// ---------------------------------------------------------------------------
// P0 — Economic Calendar Availability & Separation Suite (All 6 Required Cases)
// ---------------------------------------------------------------------------

test("P0 Calendar Gate: cannot be bypassed by candidate eventRiskGate; handles unavailable, error, incomplete, clear, and blocking events", async () => {
  const buildWorkflowDeps = (sentimentOverride: any, candidateEventGate?: EventRiskGate) => {
    const candidate = makeValidCandidate({
      timeframe: "1h",
      mtfAlignment: makeValidMtf(),
      dataQuality: {
        status: "verified",
        stale: false,
        spreadPct: 0.02,
        bars: 200,
        quoteLagSec: 2,
      } as any,
      marketOpen: true,
      eventRiskGate: candidateEventGate,
    } as any);

    return {
      analyzeDeepMtf: async () => ({
        symbol: "EURUSD=X",
        market: "forex",
        quote: {
          symbol: "EURUSD=X",
          market: "forex",
          price: 1.1000,
          asOf: new Date().toISOString(),
          source: "mock",
          lagSec: 2,
          stale: false,
          marketOpen: true,
        },
        verify: {
          status: "verified",
          spreadPct: 0.02,
        },
        sentiment: sentimentOverride,
        candidates: [candidate],
        overall: "buy",
      }) as any,
      getHistory: async () => ({
        symbol: "EURUSD=X",
        market: "forex",
        interval: "1h",
        bars: [],
        source: "mock",
      }) as any,
      analyzeHistoricalPattern: async () => {
        throw new Error("skip 5y");
      },
    };
  };

  // 1) Calendar unavailable + candidate eventRiskGate present -> MUST NOT bypass event_risk_calendar!
  const case1 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps(
      {
        calendarAvailable: false,
        calendarStatus: "unavailable",
        calendarError: null,
        events: [],
        eventRiskGate: makeNormalEventGate(),
        sources: ["Google News RSS"],
        matchedCount: 0,
        score: 0,
        label: "neutral",
        relevantDrivers: ["Fed/ECB"],
      },
      makeNormalEventGate(), // candidate ALSO has normal eventRiskGate -> MUST NOT bypass!
    ),
  });
  assert.equal(case1.eventRisk.calendarAvailable, false);
  assert.equal(case1.decision.verdict, "NO TRADE");
  assert.ok(case1.decision.failedGates.includes("event_risk_calendar"));
  assert.equal(case1.decision.failedGates.includes("event_risk_gate"), false, "Calendar availability and event risk gate must remain distinct");
  assert.equal(case1.decision.protectiveExitsBlocked, false);
  assert.equal(case1.tradePlan.tradeable, false);

  // 2) Calendar unavailable + sentiment completely unavailable (null) -> fails both calendar & event gate
  const case2 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps(null, undefined),
  });
  assert.equal(case2.eventRisk.calendarAvailable, false);
  assert.equal(case2.decision.verdict, "NO TRADE");
  assert.ok(case2.decision.failedGates.includes("event_risk_calendar"));
  assert.ok(case2.decision.failedGates.includes("event_risk_gate"));
  assert.equal(case2.decision.protectiveExitsBlocked, false);

  // 3) Calendar available + no high-impact event -> passes both calendar & event-risk gates and earns TRADE
  const case3 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps({
      calendarAvailable: true,
      calendarStatus: "available",
      calendarError: null,
      events: [
        {
          time: new Date(Date.now() + 24 * 3_600_000).toISOString(),
          currency: "USD",
          impact: "Low",
          title: "Minor housing survey",
        },
      ],
      eventRiskGate: makeNormalEventGate(),
      sources: ["Google News RSS", "ForexFactory calendar"],
      matchedCount: 0,
      score: 0,
      label: "neutral",
      relevantDrivers: ["Fed/ECB"],
    }),
  });
  assert.equal(case3.eventRisk.calendarAvailable, true);
  assert.equal(case3.decision.verdict, "TRADE");
  assert.equal(case3.decision.failedGates.length, 0);
  assert.equal(case3.decision.protectiveExitsBlocked, false);
  assert.equal(case3.tradePlan.tradeable, true);

  // 4) Calendar available + imminent high-impact event -> passes calendar gate, fails event_risk_gate, exits unrestricted
  const case4 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps({
      calendarAvailable: true,
      calendarStatus: "available",
      calendarError: null,
      events: [
        {
          time: new Date(Date.now() + 15 * 60_000).toISOString(),
          currency: "USD",
          impact: "High",
          title: "US CPI m/m",
        },
      ],
      eventRiskGate: makeNormalEventGate({
        level: "block_new_entry",
        blocksNewEntry: true,
        blocksProtectiveExits: false,
        reasons: ["US CPI m/m in 15m"],
      }),
      sources: ["Google News RSS", "ForexFactory calendar"],
      matchedCount: 0,
      score: 0,
      label: "neutral",
      relevantDrivers: ["Fed/ECB"],
    }),
  });
  assert.equal(case4.eventRisk.calendarAvailable, true);
  assert.equal(case4.decision.verdict, "NO TRADE");
  assert.equal(case4.decision.failedGates.includes("event_risk_calendar"), false);
  assert.ok(case4.decision.failedGates.includes("event_risk_gate"));
  assert.equal(case4.decision.protectiveExitsBlocked, false);

  // 5) Calendar retrieval error -> blocks TRADE on event_risk_calendar even when candidate has eventRiskGate
  const case5 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps(
      {
        calendarAvailable: false,
        calendarStatus: "error",
        calendarError: "forexfactory 503",
        events: [],
        eventRiskGate: makeNormalEventGate(),
        sources: ["Google News RSS"],
        matchedCount: 0,
        score: 0,
        label: "neutral",
        relevantDrivers: ["Fed/ECB"],
      },
      makeNormalEventGate(),
    ),
  });
  assert.equal(case5.eventRisk.calendarAvailable, false);
  assert.equal(case5.decision.verdict, "NO TRADE");
  assert.ok(case5.decision.failedGates.includes("event_risk_calendar"));
  assert.ok(
    case5.decision.rejectionReasons.some((r) => /forexfactory 503|retrieval failed/i.test(r)),
  );
  assert.equal(case5.decision.protectiveExitsBlocked, false);

  // 6) Incomplete / malformed calendar response -> blocks TRADE on event_risk_calendar
  const incompleteStatus = resolveCalendarAvailability({
    calendarAvailable: true,
    calendarStatus: "available",
    events: [{ time: "", currency: "USD", impact: "High", title: "" }] as any,
  } as any);
  assert.equal(incompleteStatus.available, false);
  assert.equal(incompleteStatus.status, "incomplete");

  const case6 = await runDeepResearchWorkflow("EURUSD=X", {
    timeframe: "1h",
    deps: buildWorkflowDeps(
      {
        calendarAvailable: true,
        calendarStatus: "available",
        calendarError: null,
        events: "not-an-array" as any, // corrupted/incomplete response
        eventRiskGate: makeNormalEventGate(),
        sources: ["Google News RSS"],
        matchedCount: 0,
        score: 0,
        label: "neutral",
        relevantDrivers: ["Fed/ECB"],
      },
      makeNormalEventGate(),
    ),
  });
  assert.equal(case6.eventRisk.calendarAvailable, false);
  assert.equal(case6.decision.verdict, "NO TRADE");
  assert.ok(case6.decision.failedGates.includes("event_risk_calendar"));
  assert.equal(case6.decision.protectiveExitsBlocked, false);
});

// ---------------------------------------------------------------------------
// P0 — Fail-Open Gate Audit Regression Suite (All Remaining Blocking Gates)
// ---------------------------------------------------------------------------

test("P0 Fail-Open Gate Audit: undefined, null, NaN, and malformed inputs fail closed across every blocking gate; WATCHLIST vs NO TRADE remain distinct", () => {
  // Gate 3: undefined quote.stale or quote.marketOpen MUST fail closed (not default to fresh/open!)
  const missingStaleFlag = evaluateResearchDecision(
    makeValidDecisionInput({ quote: { price: 1.1000, marketOpen: true } }),
  );
  assert.equal(missingStaleFlag.verdict, "NO TRADE");
  assert.ok(missingStaleFlag.failedGates.includes("quote_freshness"));

  const missingOpenFlag = evaluateResearchDecision(
    makeValidDecisionInput({ quote: { price: 1.1000, stale: false } }),
  );
  assert.equal(missingOpenFlag.verdict, "NO TRADE");
  assert.ok(missingOpenFlag.failedGates.includes("quote_freshness"));

  // Gate 7: null or malformed eventGate MUST fail closed even if calendarAvailable=true
  const nullEventGate = evaluateResearchDecision(
    makeValidDecisionInput({ calendarAvailable: true, eventGate: null }),
  );
  assert.equal(nullEventGate.verdict, "NO TRADE");
  assert.ok(nullEventGate.failedGates.includes("event_risk_gate"));
  assert.equal(nullEventGate.protectiveExitsBlocked, false);

  const malformedEventGate = evaluateResearchDecision(
    makeValidDecisionInput({
      calendarAvailable: true,
      eventGate: { level: "unknown_level", blocksNewEntry: false } as any,
    }),
  );
  assert.equal(malformedEventGate.verdict, "NO TRADE");
  assert.ok(malformedEventGate.failedGates.includes("event_risk_gate"));

  // Gate 10: missing or malformed regimeSuitability MUST fail closed
  const missingRegime = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ regimeSuitability: undefined }),
    }),
  );
  assert.equal(missingRegime.verdict, "NO TRADE");
  assert.ok(missingRegime.failedGates.includes("regime_suitability"));

  // Gate 11-13: unknown MTF alignmentState or NaN alignmentScore MUST fail closed
  const unknownMtfState = evaluateResearchDecision(
    makeValidDecisionInput({
      mtfAlignment: makeValidMtf({ alignmentState: "unknown_state" as any }),
    }),
  );
  assert.equal(unknownMtfState.verdict, "NO TRADE");
  assert.ok(unknownMtfState.failedGates.includes("mtf_alignment_state"));

  const nanMtfScore = evaluateResearchDecision(
    makeValidDecisionInput({
      mtfAlignment: makeValidMtf({ alignmentScore: Number.NaN }),
    }),
  );
  assert.equal(nanMtfScore.verdict, "NO TRADE");
  assert.ok(nanMtfScore.failedGates.includes("mtf_availability"));
  assert.ok(nanMtfScore.failedGates.includes("mtf_alignment_score"));

  // Gate 14 & 16: missing/NaN candidate edgeR or NaN OOS expectancy MUST fail closed
  const missingEdgeR = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ edgeR: undefined as any }),
    }),
  );
  assert.equal(missingEdgeR.verdict, "NO TRADE");
  assert.ok(missingEdgeR.failedGates.includes("oos_net_expectancy"));

  const nanEdgeR = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ edgeR: Number.NaN }),
    }),
  );
  assert.equal(nanEdgeR.verdict, "NO TRADE");
  assert.ok(nanEdgeR.failedGates.includes("oos_net_expectancy"));

  // Gate 18: explicit malformed netRiskReward (NaN / negative) MUST fail closed instead of silently recomputing
  const nanNetRr = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ netRiskReward: Number.NaN }),
    }),
  );
  assert.equal(nanNetRr.verdict, "NO TRADE");
  assert.ok(nanNetRr.failedGates.includes("net_risk_reward"));

  // WATCHLIST vs NO TRADE distinction:
  // Grade C with all hard data/spread/calendar/MTF/OOS/levels/RR gates passing -> WATCHLIST
  const gradeCWatchlist = evaluateResearchDecision(
    makeValidDecisionInput({
      chosen: makeValidCandidate({ grade: "C", qualityScore: 68 }),
    }),
  );
  assert.equal(gradeCWatchlist.verdict, "WATCHLIST");
  assert.deepEqual(gradeCWatchlist.failedGates, ["grade_qualification"]);
  assert.equal(gradeCWatchlist.direction, "buy");

  // Missing MTF availability MUST be NO TRADE (never WATCHLIST)
  const missingMtfNoTrade = evaluateResearchDecision(
    makeValidDecisionInput({ mtfAlignment: null }),
  );
  assert.equal(missingMtfNoTrade.verdict, "NO TRADE");
  assert.equal(missingMtfNoTrade.direction, "neutral");
});

// ---------------------------------------------------------------------------
// P0 — Calibration Purging, Embargo, Nested Selection & Degradation Detection
// ---------------------------------------------------------------------------

test("P0 Calibration: overlapping train/test exit dates are strictly purged with embargo (no leakage)", () => {
  const baseTs = Date.UTC(2025, 0, 1);
  // Create 80 trades spaced 12h apart, where the last 10 training trades have huge 15-day exitTs
  // extending deep into the validation & test periods!
  const samples: CalibrationSignalSample[] = Array.from({ length: 80 }, (_, idx) => {
    const score = 35 + ((idx * 17) % 60);
    const win = score >= 62 ? idx % 4 !== 0 : idx % 4 === 0;
    const entryTs = baseTs + idx * 12 * 3_600_000;
    // Indices 30..39 (tail of 50% train slice) stay open for 20 days -> overlapping val/test!
    const holdHours = idx >= 30 && idx < 40 ? 20 * 24 : 4;
    return {
      id: `purge-${idx}`,
      symbol: `SYM-${idx}`, // distinct symbol per trade so same-symbol dedupe keeps all 80 rows for split purging
      market: "forex",
      setup: "ema_pullback",
      timeframe: "1h",
      direction: "buy",
      grade: score >= 75 ? "A" : "B",
      status: win ? "win" : "loss",
      rawScore: score,
      rMultiple: win ? 1.6 : -1.0,
      netR: win ? 1.52 : -1.08,
      createdAt: entryTs,
      signalTs: entryTs,
      exitTs: entryTs + holdHours * 3_600_000,
    };
  });

  // Direct purge helper check
  const valStartTs = samples[40].signalTs as number;
  const directPurge = purgeOverlappingTrainingRows(samples.slice(0, 40), valStartTs, 3_600_000);
  assert.equal(directPurge.purgedCount, 10, "All 10 trades whose exitTs extends past valStartTs must be purged");
  assert.equal(directPurge.kept.length, 30);

  // Full report must report purged training rows and keep trainedThroughTs <= val/test cutoff
  const report = buildCalibrationReport(samples, { minSample: 25, embargoMs: 3_600_000 });
  assert.ok(report.calibration.purgedTrainCount >= 10);
  assert.ok(report.calibration.purgedBeforeTestCount >= 10);
  assert.equal(report.calibration.selectionMethodSource, "validation_slice");
  assert.ok(report.calibration.valCount > 0 && report.calibration.testCount > 0);
  if (report.calibration.isotonicModel?.trainedThroughTs != null) {
    const testStartTs = samples[56].signalTs as number;
    assert.ok(
      report.calibration.isotonicModel.trainedThroughTs <= testStartTs - 3_600_000,
      "Trained model must never include any outcome resolved after testStartTs - embargoMs",
    );
  }

  // Walk-forward folds must also report purgedCount > 0 when exits overlap fold boundaries
  const wf = evaluateWalkForwardCalibration(samples, 3, 15, 3_600_000);
  assert.ok(wf.length > 0);
  assert.ok(
    wf.some((f) => f.purgedCount > 0),
    "Walk-forward evaluation must purge training rows whose exitTs overlaps fold testStartTs",
  );
});

test("P0 Calibration: method selection uses validation slice only and NEVER reuses final test labels", () => {
  const baseTs = Date.UTC(2025, 0, 1);
  const makeBatch = (flipTestLabels: boolean): CalibrationSignalSample[] =>
    Array.from({ length: 80 }, (_, idx) => {
      const score = 35 + ((idx * 19) % 60);
      let win = score >= 62 ? idx % 4 !== 0 : idx % 4 === 0;
      if (flipTestLabels && idx >= 56) {
        win = !win; // Flip EVERY final test label!
      }
      return {
        id: `nest-${idx}`,
        symbol: idx % 2 === 0 ? "EURUSD=X" : "AAPL",
        market: idx % 2 === 0 ? "forex" : "us",
        setup: "ema_pullback",
        timeframe: "1h",
        direction: "buy",
        grade: score >= 75 ? "A" : "B",
        status: win ? "win" : "loss",
        rawScore: score,
        rMultiple: win ? 1.6 : -1.0,
        netR: win ? 1.52 : -1.08,
        createdAt: baseTs + idx * 24 * 3_600_000,
        signalTs: baseTs + idx * 24 * 3_600_000,
        exitTs: baseTs + (idx * 24 + 4) * 3_600_000,
      };
    });

  const repOriginal = buildCalibrationReport(makeBatch(false), { minSample: 25 });
  const repFlippedTest = buildCalibrationReport(makeBatch(true), { minSample: 25 });

  assert.equal(repOriginal.calibration.selectionMethodSource, "validation_slice");
  assert.equal(repFlippedTest.calibration.selectionMethodSource, "validation_slice");
  assert.equal(
    repOriginal.calibration.method,
    repFlippedTest.calibration.method,
    "Mutating final test labels MUST NOT change which calibration method was selected",
  );
  assert.equal(repOriginal.calibration.valIsoBrier, repFlippedTest.calibration.valIsoBrier);
  assert.equal(repOriginal.calibration.valLogBrier, repFlippedTest.calibration.valLogBrier);

  // Flipping test labels causes calibrated model to underperform raw baseline or detect degradation honestly
  assert.notEqual(repOriginal.calibration.oosBrierScore, repFlippedTest.calibration.oosBrierScore);
});

test("P0 Calibration: detects calibration degradation vs raw baseline and suppresses degraded / low-sample segment probabilities", () => {
  const baseTs = Date.UTC(2025, 0, 1);
  // Train & Val have INVERTED labels relative to rawScore, while final Test matches rawScore perfectly ->
  // calibrated model trained on inverted history will perform MUCH WORSE than rawScore on final Test!
  const degradedSamples: CalibrationSignalSample[] = Array.from({ length: 80 }, (_, idx) => {
    const highScore = idx % 2 === 0;
    const rawScore = highScore ? 85 : 20;
    const win = idx < 56 ? !highScore : highScore; // regime inversion in test set!
    return {
      id: `deg-${idx}`,
      symbol: "EURUSD=X",
      market: "forex",
      setup: "breakout",
      timeframe: "1h",
      direction: "buy",
      grade: highScore ? "A" : "C",
      status: win ? "win" : "loss",
      rawScore,
      rMultiple: win ? 1.5 : -1.0,
      netR: win ? 1.45 : -1.05,
      createdAt: baseTs + idx * 24 * 3_600_000,
      signalTs: baseTs + idx * 24 * 3_600_000,
      exitTs: baseTs + (idx * 24 + 4) * 3_600_000,
    };
  });

  const degReport = buildCalibrationReport(degradedSamples, { minSample: 25 });
  assert.equal(degReport.calibration.degradedVsRaw, true);
  assert.equal(degReport.calibration.status, "degraded");
  assert.ok(
    (degReport.calibration.oosBrierScore ?? 0) > (degReport.calibration.oosRawBrierScore ?? 1),
  );
  const sup = calibrateProbability({ rawScore: 85, report: degReport });
  assert.equal(sup.calibrated, false);
  assert.equal(sup.status, "degraded");
  assert.equal(sup.calibratedProb, null);

  // Healthy calibrated report still suppresses segmented calibration when segment sample size < minimumSampleSize
  const healthySamples: CalibrationSignalSample[] = Array.from({ length: 80 }, (_, idx) => {
    const score = 35 + ((idx * 19) % 60);
    const win = score >= 62 ? idx % 4 !== 0 : idx % 4 === 0;
    return {
      id: `ok-${idx}`,
      symbol: "EURUSD=X",
      market: "forex",
      setup: "ema_pullback",
      timeframe: "1h",
      direction: "buy",
      grade: score >= 75 ? "A" : "B",
      status: win ? "win" : "loss",
      rawScore: score,
      rMultiple: win ? 1.7 : -1.0,
      netR: win ? 1.62 : -1.08,
      createdAt: baseTs + idx * 24 * 3_600_000,
      signalTs: baseTs + idx * 24 * 3_600_000,
      exitTs: baseTs + (idx * 24 + 4) * 3_600_000,
    };
  });
  const healthyReport = buildCalibrationReport(healthySamples, { minSample: 25 });
  assert.equal(healthyReport.calibration.status, "calibrated");

  const smallSegmentCal = calibrateProbability({
    rawScore: 85,
    report: healthyReport,
    segmentDecided: 7,
    segmentWins: 5,
    segmentLabel: "setup:rare_pattern",
  });
  assert.equal(smallSegmentCal.calibrated, false);
  assert.equal(smallSegmentCal.status, "insufficient_evidence");
  assert.equal(smallSegmentCal.calibratedProb, null);
});

// ---------------------------------------------------------------------------
// P1 — Paper Valuation Integrity Across Partial Close & Reversal with Missing Conversion
// ---------------------------------------------------------------------------

test("P1 Paper Valuation: incomplete valuation never emits exact USD NAV/equity/margin/discrepancy, avoids contamination across partial close & reversal, and recovers cleanly", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const repo = createRepo(db);
  clearFxRateCache();
  setFxRateTtlMs(5 * 60_000);

  let gbpLookupCall = 0;
  let mode: "fail_first_only" | "fail_all" | "healthy" = "fail_first_only";
  const prices: Record<string, number> = {
    "EURGBP=X": 0.8700,
    "GBPUSD=X": 1.3000,
  };

  setPaperProviders({
    quote: async (sym) => {
      const p = prices[sym.toUpperCase()];
      if (p == null) throw new Error(`Missing ${sym}`);
      return { symbol: sym, price: p, market: "forex", source: "audit" };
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
    if (s === "GBPUSD=X" || s === "USDGBP=X") {
      gbpLookupCall++;
      if (mode === "fail_all") throw new Error("GBPUSD feed offline");
      // Order 1 triggers first GBPUSD + USDGBP attempt (2 calls inside quoteCurrencyToUsd); fail those then succeed on later calls!
      if (mode === "fail_first_only" && gbpLookupCall <= 2) {
        throw new Error("Transient GBPUSD outage on Order 1");
      }
    }
    const p = prices[s];
    if (p == null) throw new Error(`Missing ${sym}`);
    return { price: p };
  });

  try {
    const acc = await repo.createAccount({
      name: "Incomplete Valuation Audit",
      startingCash: 50_000,
      baseCurrency: "USD",
    });
    await setActivePaperBroker(repo, "onys_kapital_raw", acc.id);

    const t0 = Date.now() - 60_000;
    // Insert 3 chronological filled EURGBP=X orders directly:
    //   1) BUY  10,000 @ 0.8500 (open long)
    //   2) SELL  4,000 @ 0.8600 (partial close: +6,000 long left)
    //   3) SELL 10,000 @ 0.8700 (position reversal: closes 6,000 long & flips to -4,000 short @ 0.8700!)
    const orders = [
      { id: "ord-1", side: "buy", qty: 10_000, price: 0.8500, fee: 0.35, filledAt: t0 },
      { id: "ord-2", side: "sell", qty: 4_000, price: 0.8600, fee: 0.14, filledAt: t0 + 10_000 },
      { id: "ord-3", side: "sell", qty: 10_000, price: 0.8700, fee: 0.35, filledAt: t0 + 20_000 },
    ];
    for (const o of orders) {
      await db
        .prepare(
          `INSERT INTO paper_orders (id, account_id, symbol, market, side, type, qty, filled_qty, filled_price, fee, fee_currency, status, created_at, filled_at)
           VALUES (?, ?, 'EURGBP=X', 'forex', ?, 'market', ?, ?, ?, ?, 'USD', 'filled', ?, ?)`,
        )
        .bind(o.id, acc.id, o.side, o.qty, o.qty, o.price, o.fee, o.filledAt, o.filledAt)
        .run();
    }

    // Scenario A: Order 1 conversion fails, while Orders 2 (partial close) & 3 (reversal) would succeed if re-queried.
    // Must NEVER fabricate contaminated USD realized P&L / basis / cashflow!
    gbpLookupCall = 0;
    mode = "fail_first_only";
    clearFxRateCache();

    const storedOrders = await repo.listOrders(acc.id);
    const replay = await computePositionsDetailed(storedOrders);
    const pos = replay.positions.get("EURGBP=X");
    assert.ok(pos);
    assert.equal(pos.valuationIncomplete, true);
    assert.equal(pos.qty, -4_000, "Native quantity after partial close + reversal must be -4,000");
    assert.equal(pos.avgPrice, 0.8700, "Native average price after reversal must equal reversal price 0.8700");
    assert.equal(pos.realized, 0, "Incomplete symbol must not fabricate realized USD P&L");
    assert.equal(pos.cashflow, 0, "Incomplete symbol must not contaminate USD cashflow");
    assert.equal(pos.basis, 0, "Incomplete symbol must not contaminate USD basis");

    // Closed order P&L map must also withhold contaminated entries
    gbpLookupCall = 0;
    clearFxRateCache();
    const closedMap = await computeClosedOrderPnlMap(storedOrders);
    assert.equal(closedMap.size, 0, "Closed order P&L map must omit fills derived from incomplete basis");

    // Account snapshot while incomplete must set all exact USD totals & reconciliation fields to null
    gbpLookupCall = 0;
    mode = "fail_all";
    clearFxRateCache();
    const incompleteSnap = await getAccountSnapshot(repo, acc.id);
    assert.ok(incompleteSnap);
    assert.equal(incompleteSnap.valuation.status, "incomplete");
    assert.equal(incompleteSnap.partialValuation, true);
    assert.equal(incompleteSnap.navUsd, null);
    assert.equal(incompleteSnap.equityUsd, null);
    assert.equal(incompleteSnap.totalPnlUsd, null);
    assert.equal(incompleteSnap.realizedPnlUsd, null);
    assert.equal(incompleteSnap.unrealizedPnlUsd, null);
    assert.equal(incompleteSnap.marginUsedUsd, null);
    assert.equal(incompleteSnap.freeMarginUsd, null);
    assert.equal(incompleteSnap.marginLevelPct, null);
    assert.equal(incompleteSnap.leverage, null);
    assert.equal(incompleteSnap.exposureUsd, null);
    assert.equal(incompleteSnap.reconciliation.status, "incomplete");
    assert.equal(incompleteSnap.reconciliation.complete, false);
    assert.equal(incompleteSnap.reconciliation.navDiscrepancyUsd, null);
    assert.equal(incompleteSnap.positions.length, 1);
    assert.equal(incompleteSnap.positions[0].qty, -4_000);
    assert.equal(incompleteSnap.positions[0].avgCost, 0.8700);
    assert.equal(incompleteSnap.positions[0].valuationStatus, "incomplete");

    // Scenario B: Conversion feed recovers -> full replay produces exact USD P&L and 0.00 NAV discrepancy!
    mode = "healthy";
    clearFxRateCache();
    prices["EURGBP=X"] = 0.8650; // short -4,000 @ 0.8700 now +0.0050 GBP/EUR in profit = +20 GBP = +$26 USD unrealized
    const recoveredSnap = await getAccountSnapshot(repo, acc.id);
    assert.ok(recoveredSnap);
    assert.equal(recoveredSnap.valuation.status, "complete");
    assert.equal(recoveredSnap.partialValuation, false);
    assert.ok(recoveredSnap.navUsd != null && recoveredSnap.equityUsd != null);
    assert.ok(recoveredSnap.marginUsedUsd != null && recoveredSnap.leverage != null);
    assert.equal(recoveredSnap.reconciliation.status, "complete");
    assert.ok(
      recoveredSnap.reconciliation.navDiscrepancyUsd != null &&
        Math.abs(recoveredSnap.reconciliation.navDiscrepancyUsd) < 0.01,
      `Expected exact NAV reconciliation after recovery, got ${recoveredSnap.reconciliation.navDiscrepancyUsd}`,
    );
    // Realized profit: 4,000 * 0.01 * 1.30 = $52 + 6,000 * 0.02 * 1.30 = $156 => $208 gross minus allocated fees (~$0.70)
    assert.ok(
      (recoveredSnap.realizedPnlUsd ?? 0) > 206 && (recoveredSnap.realizedPnlUsd ?? 0) < 209,
      `Expected ~$207.30 realized USD P&L, got ${recoveredSnap.realizedPnlUsd}`,
    );
    // Unrealized profit on -4,000 @ 0.8700 -> 0.8650 = +20 GBP * 1.30 = +$26 USD
    assert.ok(
      Math.abs((recoveredSnap.unrealizedPnlUsd ?? 0) - 26) < 0.1,
      `Expected ~$26 unrealized USD P&L, got ${recoveredSnap.unrealizedPnlUsd}`,
    );
  } finally {
    setRiskQuoteProvider((symbol, opts) => getQuote(symbol, opts));
    setPaperProviders({ clock: marketClock });
    clearFxRateCache();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// P1 — Agent Orchestration, Payload Truncation, Model Failover & Diagnostics
// ---------------------------------------------------------------------------

test("P1 Agent Integrity: parallel read coalescing, mutating timeout idempotency guard, error flags & critical truncation preservation", async () => {
  const counts: Record<string, number> = {};
  const orch = new ToolOrchestrator({
    maxCallsPerTurn: 10,
    defaultTimeoutMs: 60,
    retryDelayMs: 5,
    executor: async (name) => {
      counts[name] = (counts[name] ?? 0) + 1;
      if (name === "get_quote") {
        await new Promise((r) => setTimeout(r, 15));
        return { summary: "EURUSD 1.1000", data: { price: 1.1 } };
      }
      if (name === "place_paper_order") {
        // Simulate timeout on mutating tool!
        await new Promise((r) => setTimeout(r, 140));
        return { summary: "late order", data: { id: "ord-late" } };
      }
      throw new Error("upstream service error");
    },
  });

  // 1) Parallel identical read-only calls coalesce into ONE execution
  const parallel = await orch.executeBatch([
    { id: "r1", name: "get_quote", args: { symbol: "EURUSD=X" } },
    { id: "r2", name: "get_quote", args: { symbol: "EURUSD=X" } },
  ]);
  assert.equal(counts["get_quote"], 1, "Identical parallel read-only calls must coalesce into 1 execution");
  assert.equal(parallel[0].ok, true);
  assert.equal(parallel[1].ok, true);

  // 2) Mutating tool timeout NEVER retries and blocks duplicate mutating call in the same turn
  const mut1 = await orch.executeBatch([
    { id: "m1", name: "place_paper_order", args: { symbol: "EURUSD=X", side: "buy", qty: 1000 } },
  ]);
  assert.equal(counts["place_paper_order"], 1, "Timed-out mutating tool MUST NOT be retried");
  assert.equal(mut1[0].ok, false);
  assert.equal(mut1[0].retried, false);

  const mut2 = await orch.executeBatch([
    { id: "m2", name: "place_paper_order", args: { symbol: "EURUSD=X", side: "buy", qty: 1000 } },
  ]);
  assert.equal(counts["place_paper_order"], 1, "Duplicate mutating call after timeout must be blocked by idempotency guard");
  assert.equal(mut2[0].blockedByGuard, true);
  assert.equal(mut2[0].ok, false);

  // 3) Tool errors explicitly carry ok: false and survive summarizeToolPayload
  const errBatch = await orch.executeBatch([{ id: "e1", name: "broken_tool", args: {} }]);
  assert.equal(errBatch[0].ok, false);
  const errPayload = JSON.parse(summarizeToolPayload(errBatch[0].output, 1200));
  assert.equal(errPayload.ok, false);
  assert.ok(typeof errPayload.error === "string" && errPayload.error.length > 0);

  // 4) Truncated research payload preserves verdict, decision, tradePlan, missingInformation
  const hugeReport = {
    summary: "EURUSD=X (1h): decision NO TRADE",
    ok: true,
    data: {
      symbol: "EURUSD=X",
      requestedTimeframe: "1h",
      selectedTimeframe: null,
      verdict: "no_trade",
      decision: {
        verdict: "NO TRADE",
        failedGates: ["mtf_not_conflicting", "spread_acceptable"],
        rejectionReasons: ["MTF conflicting", "Spread too wide"],
      },
      tradePlan: { tradeable: false, entry: null, stopLoss: null, takeProfit: null },
      missingInformation: ["Economic calendar unavailable"],
      giantNoise: "Z".repeat(30_000),
    },
  };
  const compact = summarizeToolPayload(hugeReport, 2000);
  assert.ok(compact.length <= 2500);
  assert.ok(compact.includes("NO TRADE"));
  assert.ok(compact.includes("mtf_not_conflicting"));
  assert.ok(compact.includes("Economic calendar unavailable"));
});

test("P1 Gemini Failover & Live Model Diagnostic: rejects unapproved candidates and never leaks API keys", async () => {
  // 1) Failover MUST reject deprecated / unapproved models even when explicitly passed via opts.candidates
  await assert.rejects(
    () =>
      runWithModelFailover(
        null,
        async (model) => model,
        { candidates: ["gemini-1.5-pro", "gemini-2.0-flash", "unknown-model-xyz"] },
      ),
    /No approved Gemini models/i,
  );

  // Mixed list filters out deprecated models and invokes only approved models
  const invoked: string[] = [];
  const res = await runWithModelFailover(
    null,
    async (model) => {
      invoked.push(model);
      return "ok";
    },
    { candidates: ["gemini-1.5-pro", "gemini-4-hydrogen"] },
  );
  assert.deepEqual(invoked, ["gemini-4-hydrogen"]);
  assert.equal(res.model, "gemini-4-hydrogen");

  // 2) Live model diagnostic probes configured models, reports rejected env models, and redacts API key from errors
  const fakeSecretKey = "AIzaSySecretKeyMaterial1234567890";
  const diag = await diagnoseConfiguredGeminiModels({
    env: {
      GEMINI_API_KEY: fakeSecretKey,
      GEMINI_MODEL: "gemini-4-hydrogen",
      GEMINI_FAST_MODEL: "gemini-1.5-flash", // deprecated -> must appear in rejectedConfiguredModels
    },
    probe: async (model) => {
      if (model === "gemini-4-hydrogen") {
        return { ok: true, statusCode: 200, detail: "Healthy response" };
      }
      return {
        ok: false,
        statusCode: 429,
        error: `Quota exceeded for key=${fakeSecretKey} using ${fakeSecretKey}`,
      };
    },
  });

  assert.equal(diag.liveProbeExecuted, true);
  assert.equal(diag.apiKeyConfigured, true);
  assert.equal(diag.rejectedConfiguredModels.length, 1);
  assert.equal(diag.rejectedConfiguredModels[0].value, "gemini-1.5-flash");
  const h = diag.models.find((m) => m.model === "gemini-4-hydrogen");
  assert.ok(h && h.status === "available" && h.approved);
  const serialized = JSON.stringify(diag);
  assert.equal(serialized.includes(fakeSecretKey), false, "API key MUST NEVER appear in diagnostic output");
});

// ---------------------------------------------------------------------------
// P1 — Research Monitor Accuracy & Minimum Sample Guards
// ---------------------------------------------------------------------------

test("P1 Research Monitor: cleans duplicates, compares strictly prior baseline, flags calibration degradation vs raw, and respects minimum sample guards", () => {
  const baseTs = Date.UTC(2025, 0, 1);

  // Tiny sample checks MUST NOT falsely trigger data_quality_degradation, drawdown_exceeded, or cost_drift
  const tinySamples: CalibrationSignalSample[] = Array.from({ length: 3 }, (_, idx) => ({
    id: `tiny-${idx}`,
    symbol: "EURUSD=X",
    market: "forex",
    setup: "breakout",
    timeframe: "1h",
    direction: "buy",
    grade: "B",
    status: "loss",
    rawScore: 65,
    rMultiple: -2.5,
    netR: -2.5, // 7.5R drawdown on only 3 trades -> below min drawdown sample (5)
    createdAt: baseTs + idx * 24 * 3_600_000,
    exitTs: baseTs + (idx * 24 + 4) * 3_600_000,
  }));

  const tinyHealth = evaluateResearchHealth({
    resolvedSignals: tinySamples,
    historicalMaxDrawdownRangeR: 5.0,
    marketDataQuality: { totalChecks: 1, staleOrFailedChecks: 1 }, // 1/1 = 100% stale, but n=1 < 5
    costTelemetry: { baselineCostR: 0.05, recentCostR: 0.20, sampleSize: 3 },
  });
  const tinyCodes = new Set(tinyHealth.warnings.map((w) => w.code));
  assert.equal(tinyCodes.has("data_quality_degradation"), false);
  assert.equal(tinyCodes.has("drawdown_exceeded"), false);
  assert.equal(tinyCodes.has("cost_drift"), false);

  // Degraded calibration (OOS Brier worse than raw baseline) MUST fire critical calibration_drift
  const degradedSamples: CalibrationSignalSample[] = Array.from({ length: 80 }, (_, idx) => {
    const highScore = idx % 2 === 0;
    const win = idx < 56 ? !highScore : highScore;
    return {
      id: `mdeg-${idx}`,
      symbol: "EURUSD=X",
      market: "forex",
      setup: "breakout",
      timeframe: "1h",
      direction: "buy",
      grade: highScore ? "A" : "C",
      status: win ? "win" : "loss",
      rawScore: highScore ? 85 : 20,
      rMultiple: win ? 1.5 : -1.0,
      netR: win ? 1.45 : -1.05,
      createdAt: baseTs + idx * 24 * 3_600_000,
      signalTs: baseTs + idx * 24 * 3_600_000,
      exitTs: baseTs + (idx * 24 + 4) * 3_600_000,
    };
  });
  // Add duplicate IDs to verify monitor deduplicates inputs before rolling/baseline calculations
  const withDupes = [...degradedSamples, degradedSamples[79], degradedSamples[78]];
  const degHealth = evaluateResearchHealth({ resolvedSignals: withDupes });
  assert.equal(degHealth.resolvedSampleSize, 80);
  assert.equal(degHealth.rollingSampleSize, 20);
  assert.equal(degHealth.baselineSampleSize, 60);
  assert.equal(degHealth.calibrationDegradedVsRaw, true);
  assert.ok(
    degHealth.warnings.some((w) => w.code === "calibration_drift" && w.severity === "critical"),
    "Monitor must emit critical calibration_drift when OOS Brier degrades vs raw baseline",
  );
  for (const p of degHealth.shadowProposals) {
    assert.equal(p.mode, "shadow");
    assert.equal(p.appliedToProduction, false);
  }
});
