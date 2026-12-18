import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CandleBar } from "../server/types.ts";
import {
  runSignalEngineReplay,
  type StoredAgentSignalLike,
} from "../server/backtest/signal-replay.ts";
import { analyzeSymbol } from "../server/signals/engine.ts";
import { resampleCausalBars } from "../server/signals/mtf.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import { SIGNAL_REPLAY_ENGINE_VERSION } from "../shared/backtest-types.ts";

/**
 * Generates deterministic weekday-only FX hourly candles (Mon–Fri, never weekends)
 * with trending swings, pullbacks, breakouts, and ranges so the real production
 * signal engine naturally triggers genuine setups across multiple market regimes.
 */
function buildSyntheticFxHourlyBars(
  count: number,
  options: {
    startIso?: string;
    basePrice?: number;
    volatility?: number;
    seed?: number;
    injectAmbiguousBarAt?: number;
    injectGapDownAt?: number;
  } = {},
): CandleBar[] {
  const startMs = Date.parse(options.startIso ?? "2026-01-05T08:00:00Z"); // Monday 08:00 UTC
  const basePrice = options.basePrice ?? 1.08;
  const vol = options.volatility ?? 0.0014;
  let state = options.seed ?? 42;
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
    // Keep strictly inside London/NY FX trading hours (Mon-Fri, skip Friday >=22:00 UTC & weekends)
    const closed = wd === 6 || (wd === 0 && hr < 22) || (wd === 5 && hr >= 22);
    if (closed) {
      ts += 3_600_000;
      continue;
    }

    const i = bars.length;
    // Switch macro regime from uptrend (first ~72% of bars) to downtrend (final ~28%)
    const trendDir = i < Math.floor(count * 0.72) ? 1 : -1;
    const isTransition = i >= Math.floor(count * 0.72) && i < Math.floor(count * 0.72) + 12;

    let open = price;
    if (options.injectGapDownAt === i) {
      open = price - vol * 12;
    }

    let delta = 0;
    let upperWick = vol * (0.25 + rand() * 0.35);
    let lowerWick = vol * (0.25 + rand() * 0.35);
    let volume = Math.round(1100 + rand() * 700);

    if (isTransition) {
      // Clear regime flip into downtrend so HTF & EMAs cross cleanly
      delta = -vol * (1.2 + rand() * 0.4);
      volume = Math.round(2200 + rand() * 800);
    } else if (hr === 8 || hr === 9 || hr === 10) {
      // Counter-trend London open pullback into the 20-EMA zone
      delta = -trendDir * vol * (1.05 + rand() * 0.35);
    } else if (hr === 11) {
      // Strong London/NY trend-resumption / breakout candle closing near extreme
      delta = trendDir * vol * (3.1 + rand() * 0.8);
      if (trendDir === 1) {
        lowerWick = vol * 0.25;
        upperWick = vol * 0.12;
      } else {
        upperWick = vol * 0.25;
        lowerWick = vol * 0.12;
      }
      volume = Math.round(3200 + rand() * 900);
    } else {
      // Steady directional follow-through with realistic micro noise
      delta = trendDir * vol * 0.24 + (rand() - 0.5) * vol * 0.35;
    }

    const close = Math.max(basePrice * 0.4, open + delta);
    let high = Math.max(open, close) + upperWick;
    let low = Math.min(open, close) - lowerWick;

    if (options.injectAmbiguousBarAt === i) {
      high = open + vol * 25;
      low = open - vol * 25;
    }

    bars.push({
      date: new Date(ts).toISOString(),
      ts,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume,
    });

    price = close;
    ts += 3_600_000;
  }

  return bars;
}

describe("AI Agent / Signal Engine Historical Backtest — 20 Mandatory Integrity Tests", () => {
  const sharedBars = buildSyntheticFxHourlyBars(320, { seed: 101 });
  const evalStartIso = sharedBars[165].date.slice(0, 10);
  const evalEndIso = sharedBars[sharedBars.length - 1].date.slice(0, 10);

  it("1 & 19. Historical signals use ONLY data <= t AND directly invoke production analyzeSymbol", async () => {
    const observations: Array<{
      barIndex: number;
      ts: number;
      barsPassedCount: number;
      lastBarPassedTs: number;
      setup: string | null;
      grade: string | null;
      entry: number | null;
    }> = [];

    const result = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      {
        historyBars: sharedBars,
        historySource: "synthetic_test",
        onEngineEvaluated: (info) => {
          observations.push({
            barIndex: info.barIndex,
            ts: info.ts,
            barsPassedCount: info.barsPassedCount,
            lastBarPassedTs: info.lastBarPassedTs,
            setup: info.candidate?.setup ?? null,
            grade: info.candidate?.grade ?? null,
            entry: info.candidate?.entry ?? null,
          });
        },
      },
    );

    assert.ok(observations.length > 50, "Expected production signal engine to evaluate every bar");
    for (const obs of observations) {
      assert.ok(
        obs.lastBarPassedTs <= obs.ts,
        `Look-ahead violation: lastBarPassedTs (${obs.lastBarPassedTs}) > bar ts (${obs.ts})`,
      );
    }

    // Proof #19: pick a middle evaluated bar and call production analyzeSymbol directly on the causal prefix
    const probe = observations[Math.floor(observations.length / 2)];
    const causalPrefix = sharedBars.slice(0, probe.barIndex + 1);
    const bar = sharedBars[probe.barIndex];
    const barCloseDate = new Date((bar.ts ?? 0) + 3_600_000);
    const directCandidate = await analyzeSymbol("EURUSD", {
      timeframe: "1h",
      now: barCloseDate,
      history: {
        symbol: "EURUSD=X",
        market: "forex",
        bars: causalPrefix,
        source: "synthetic_test",
        lagSec: 0,
      },
      quote: {
        symbol: "EURUSD=X",
        market: "forex",
        price: bar.close,
        bid: bar.close - bar.close * 0.00006,
        ask: bar.close + bar.close * 0.00006,
        source: "historical_replay:synthetic_test",
        asOf: barCloseDate.toISOString(),
        lagSec: 0,
        stale: false,
        marketOpen: true,
      },
      verify: {
        status: "verified",
        freshSources: 1,
        spreadPct: 0.012,
        consensus: bar.close,
      },
      sentiment: null,
      pooled: new Map(),
      includeSentiment: false,
    });

    assert.equal(probe.setup, directCandidate?.setup ?? null);
    assert.equal(probe.grade, directCandidate?.grade ?? null);
    assert.equal(probe.entry, directCandidate?.entry ?? null);
    assert.equal(result.executionAssumptions.paperOnly, true);
  });

  it("2. Mutating future candles (> t) produces bitwise-identical earlier decisions (zero look-ahead proof)", async () => {
    const cutoffIdx = 230;
    const mutatedBars = sharedBars.map((b, i) =>
      i > cutoffIdx
        ? {
            ...b,
            open: Number((b.open * 1.45).toFixed(5)),
            high: Number((b.high * 1.65).toFixed(5)),
            low: Number((b.low * 0.72).toFixed(5)),
            close: Number((b.close * 1.55).toFixed(5)),
          }
        : b,
    );

    const baseCfg = {
      symbol: "EURUSD",
      timeframe: "1h" as const,
      startDate: evalStartIso,
      endDate: evalEndIso,
      gradesIncluded: ["A", "B", "C", "D"] as Array<"A" | "B" | "C" | "D">,
      enforceOriginalGates: false,
    };

    const runA = await runSignalEngineReplay(baseCfg, { historyBars: sharedBars });
    const runB = await runSignalEngineReplay(baseCfg, { historyBars: mutatedBars });

    // Strip post-hoc forwardHorizons (which intentionally measure post-decision +5/+10/+20 outcomes)
    const beforeA = runA.decisions
      .filter((d) => d.barIndex <= cutoffIdx)
      .map(({ forwardHorizons: _fh, ...rest }) => rest);
    const beforeB = runB.decisions
      .filter((d) => d.barIndex <= cutoffIdx)
      .map(({ forwardHorizons: _fh, ...rest }) => rest);

    assert.ok(beforeA.length > 20, "Need meaningful pre-cutoff decision sample");
    assert.deepEqual(
      beforeA,
      beforeB,
      "Future candle mutation leaked into earlier historical decisions!",
    );
  });

  it("3. Higher-timeframe causal resampling uses ONLY completed candles closed at/before t", () => {
    const cutoff = 200;
    const prefix = sharedBars.slice(0, cutoff + 1);
    const htfPrefix = resampleCausalBars(prefix, 4);

    // Mutate bars strictly after cutoff
    const mutatedFull = sharedBars.map((b, i) =>
      i > cutoff ? { ...b, high: b.high * 3, low: b.low * 0.2, close: b.close * 2 } : b,
    );
    const htfFullUpToCutoff = resampleCausalBars(mutatedFull, 4, cutoff);

    assert.ok(htfPrefix.length > 20);
    assert.equal(htfPrefix.length, htfFullUpToCutoff.length);
    for (let i = 0; i < htfPrefix.length; i++) {
      assert.equal(htfPrefix[i].close, htfFullUpToCutoff[i].close);
      assert.equal(htfPrefix[i].high, htfFullUpToCutoff[i].high);
      assert.equal(htfPrefix[i].low, htfFullUpToCutoff[i].low);
    }
  });

  it("4 & 5. Historical calendar is NOT replaced by live calendar and missing data is explicitly disclosed", async () => {
    const resNoCal = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        enforceOriginalGates: true,
        unavailableDataPolicy: "mark_incomplete_continue",
      },
      { historyBars: sharedBars },
    );

    assert.equal(resNoCal.dataQuality.components.historicalCalendar.available, false);
    assert.equal(resNoCal.dataQuality.components.historicalNews.available, false);
    assert.equal(resNoCal.dataQuality.components.historicalSentiment.available, false);
    assert.equal(resNoCal.dataQuality.isIncompleteDataExperiment, true);
    assert.ok(resNoCal.dataQuality.unreproducibleGates.includes("event_risk_calendar"));
    assert.ok(resNoCal.dataQuality.unreproducibleGates.includes("event_risk_gate"));
    assert.ok(resNoCal.dataQuality.unreproducibleGates.includes("historical_news_sentiment"));
    assert.ok(resNoCal.decisions.every((d) => d.eventRiskCondition === "unavailable_historical"));

    // Now provide real historical calendar snapshots marking high-impact event risk on every bar
    const resHighEvent = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        enforceOriginalGates: true,
        unavailableDataPolicy: "mark_incomplete_continue",
      },
      {
        historyBars: sharedBars,
        historicalCalendarAt: () => ({
          available: true,
          eventRisk: "high",
          upcomingHighImpactCount: 1,
          note: "Historical NFP release window",
        }),
      },
    );

    assert.equal(resHighEvent.dataQuality.components.historicalCalendar.available, true);
    assert.equal(resHighEvent.trades.length, 0, "High-impact historical calendar must block trades");
    assert.ok(resHighEvent.decisions.every((d) => d.eventRiskCondition === "high_risk"));
  });

  it("6 & 7. Production gates are enforced (strict_block refuses trades) and WAIT/NO_TRADE/REJECTED/BLOCKED_BY_GATE decisions are retained", async () => {
    const strictRes = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        enforceOriginalGates: true,
        unavailableDataPolicy: "strict_block",
      },
      { historyBars: sharedBars },
    );

    assert.equal(
      strictRes.trades.length,
      0,
      "strict_block policy must refuse every trade when historical economic calendar is unavailable",
    );
    assert.ok(
      strictRes.decisions.length > 50,
      "All bar decisions must be retained even when zero trades execute",
    );
    const outcomesSeen = new Set(strictRes.decisions.map((d) => d.outcome));
    assert.ok(
      outcomesSeen.has("BLOCKED_BY_GATE") ||
        outcomesSeen.has("WAIT") ||
        outcomesSeen.has("NO_TRADE"),
      "Non-trade decisions (WAIT / NO_TRADE / BLOCKED_BY_GATE) must be retained",
    );
    assert.ok(strictRes.decisions.every((d) => typeof d.reason === "string" && d.reason.length > 0));
  });

  it("8 & 9. Trade entries occur strictly AFTER signal bar and SL/TP/gap execution is chronologically valid", async () => {
    const gapBars = buildSyntheticFxHourlyBars(320, { seed: 202, injectGapDownAt: 220 });
    const res = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: gapBars[165].date.slice(0, 10),
        endDate: gapBars[gapBars.length - 1].date.slice(0, 10),
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
        entryPolicy: "next_bar_open",
      },
      { historyBars: gapBars },
    );

    assert.ok(res.trades.length > 0, "Expected trades in ungated synthetic replay");
    for (const tr of res.trades) {
      assert.ok(
        tr.entryBarIndex > tr.signalBarIndex,
        `Entry bar (${tr.entryBarIndex}) must be strictly after signal bar (${tr.signalBarIndex})`,
      );
      assert.ok(tr.entryTs > tr.signalTs, "Entry timestamp must be strictly after signal timestamp");
      assert.ok(
        tr.exitBarIndex >= tr.entryBarIndex,
        "Exit bar must be at or after entry bar",
      );
      if (tr.direction === "buy") {
        assert.ok(tr.stopLoss < tr.entryPrice && tr.takeProfit > tr.entryPrice);
      } else {
        assert.ok(tr.stopLoss > tr.entryPrice && tr.takeProfit < tr.entryPrice);
      }
    }
  });

  it("10. Same-candle SL/TP ambiguity is handled conservatively (stop-first + ambiguousSameBar flag)", async () => {
    // First locate a bar where an open position will exist, then widen that bar to hit BOTH SL & TP
    const baseRun = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      { historyBars: sharedBars },
    );
    assert.ok(baseRun.trades.length > 0, "Expected at least one trade");
    const firstTrade = baseRun.trades[0];
    const targetIdx = firstTrade.entryBarIndex;

    const spikedBars = sharedBars.map((b, i) =>
      i === targetIdx
        ? {
            ...b,
            high: Number((b.open + 0.08).toFixed(5)),
            low: Number((b.open - 0.08).toFixed(5)),
          }
        : b,
    );

    const ambigRun = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      { historyBars: spikedBars },
    );

    const ambigTrade = ambigRun.trades.find((t) => t.entryBarIndex === targetIdx);
    assert.ok(ambigTrade, "Expected trade entering on ambiguous spike bar");
    assert.equal(ambigTrade.ambiguousSameBar, true, "Must flag ambiguousSameBar=true");
    assert.equal(
      ambigTrade.exitReason,
      "stop_loss",
      "Same-candle SL/TP ambiguity must settle conservatively as stop_loss",
    );
    assert.ok(ambigTrade.netPnlUsd < 0, "Stop-first settlement must produce a loss");
    assert.ok(ambigRun.overall.ambiguousSameBarTrades >= 1);
  });

  it("11. Spread, commission, and slippage measurably affect net P/L and R-multiple", async () => {
    const common = {
      symbol: "EURUSD",
      timeframe: "1h" as const,
      startDate: evalStartIso,
      endDate: evalEndIso,
      gradesIncluded: ["A", "B", "C", "D"] as Array<"A" | "B" | "C" | "D">,
      enforceOriginalGates: false,
    };

    const zeroCost = await runSignalEngineReplay(
      { ...common, spreadModel: "fixed_bps", spreadBps: 0, slippageBps: 0, commissionPerLotUsd: 0, feeBps: 0 },
      { historyBars: sharedBars },
    );
    const realCost = await runSignalEngineReplay(
      { ...common, spreadModel: "fixed_bps", spreadBps: 3.0, slippageBps: 1.5, commissionPerLotUsd: 10, feeBps: 0 },
      { historyBars: sharedBars },
    );

    assert.ok(zeroCost.trades.length > 0 && realCost.trades.length > 0);
    assert.equal(zeroCost.overall.totalTradingCostsUsd, 0);
    assert.ok(realCost.overall.totalTradingCostsUsd > 0, "Trading costs must be > 0");
    assert.ok(
      realCost.overall.totalSpreadCostUsd > 0 &&
        realCost.overall.totalSlippageCostUsd > 0 &&
        realCost.overall.totalCommissionCostUsd > 0,
      "Spread, slippage, and commission must all be tracked separately",
    );
    // Compare first matching trade net R
    assert.ok(
      realCost.trades[0].rMultipleNet < zeroCost.trades[0].rMultipleNet,
      "Net R-multiple must strictly decrease when spread/slippage/commission are applied",
    );
  });

  it("12. Position sizing invokes production risk service with historical FX conversion (including cross-pair AUDJPY)", async () => {
    const audjpyBars = buildSyntheticFxHourlyBars(320, {
      basePrice: 103.5,
      volatility: 0.14,
      seed: 303,
    });
    const usdjpyBars = audjpyBars.map((b) => ({
      ...b,
      open: 160.0,
      high: 160.2,
      low: 159.8,
      close: 160.0,
    }));

    const resWithConv = await runSignalEngineReplay(
      {
        symbol: "AUDJPY",
        timeframe: "1h",
        startDate: audjpyBars[165].date.slice(0, 10),
        endDate: audjpyBars[audjpyBars.length - 1].date.slice(0, 10),
        initialBalance: 10_000,
        riskPerTradePct: 1.0,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      {
        historyBars: audjpyBars,
        conversionHistories: { "USDJPY=X": usdjpyBars },
      },
    );

    assert.ok(resWithConv.trades.length > 0, "Cross-pair replay with historical USDJPY=X must execute");
    const first = resWithConv.trades[0];
    // Conversion rate must be 1 / 160 = 0.00625 USD per JPY (NOT 1.0!)
    assert.ok(
      Math.abs(first.conversionRateUsed - 1 / 160) < 0.0005,
      `Expected historical JPY->USD conversion ~0.00625, got ${first.conversionRateUsed}`,
    );
    // Risk amount should match ~1% of $10,000 (~$100 within lot rounding tolerance)
    assert.ok(
      first.riskAmountUsd > 50 && first.riskAmountUsd <= 115,
      `Expected production risk sizing ~$100 (1% of $10k), got $${first.riskAmountUsd}`,
    );
  });

  it("13, 14, 15 & 16. Walk-forward partitions are strictly chronological, calibration never leaks future data, OOS stays isolated, and low samples are flagged", async () => {
    const res = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
      },
      { historyBars: sharedBars },
    );

    const wf = res.walkForward;
    assert.equal(wf.shufflingUsed, false);
    assert.equal(wf.calibrationUsedFutureData, false);
    assert.ok(wf.walkForwardFolds.length >= 2, "Expected at least 2 chronological walk-forward folds");

    for (let i = 0; i < wf.walkForwardFolds.length; i++) {
      const f = wf.walkForwardFolds[i];
      assert.ok(
        f.trainStart <= f.trainEnd && f.trainEnd <= f.testStart && f.testStart <= f.testEnd,
        `Fold ${f.fold} dates must be strictly chronological`,
      );
      if (i > 0) {
        assert.ok(
          wf.walkForwardFolds[i - 1].testEnd <= f.testStart,
          "Walk-forward OOS test windows must be non-overlapping and strictly chronological",
        );
      }
    }

    // Split dates must be chronological
    const { training, validation, outOfSampleTest } = wf.chronologicalSplits;
    assert.ok(training.endDate! <= validation.startDate!);
    assert.ok(validation.endDate! <= outOfSampleTest.startDate!);

    // Verify sample adequacy labelling on any subgroup with < 20 trades
    const allSubgroups = [
      ...res.breakdowns.byGrade,
      ...res.breakdowns.byRegime,
      ...res.breakdowns.byDirection,
    ];
    for (const sg of allSubgroups) {
      assert.equal(
        sg.sampleAdequate,
        sg.trades >= 20,
        `Subgroup ${sg.label} sampleAdequate mismatch for n=${sg.trades}`,
      );
    }
  });

  it("17. Saved backtests preserve engine version, configuration, data completeness, and compare cleanly", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test_user_1");

    const run1 = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
        spreadBps: 1.0,
      },
      { historyBars: sharedBars },
    );
    const run2 = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
        spreadBps: 4.0,
      },
      { historyBars: sharedBars },
    );

    const saved1 = await repo.saveSignalReplayRun({ name: "Baseline 1bps", result: run1 });
    const saved2 = await repo.saveSignalReplayRun({ name: "Stress 4bps", result: run2 });

    assert.equal(saved1.summary.engineVersion, SIGNAL_REPLAY_ENGINE_VERSION);
    assert.equal(saved1.summary.completenessScorePct, run1.dataQuality.completenessScorePct);
    assert.equal((saved1.summary.config as { spreadBps?: number }).spreadBps, 1.0);

    const listed = await repo.listSignalReplayRuns(10);
    assert.equal(listed.length, 2);

    const compared = await repo.getSignalReplayRunsByIds([saved1.summary.id, saved2.summary.id]);
    assert.equal(compared.length, 2);
    assert.equal(compared[0].result.configFingerprint, run1.configFingerprint);
    assert.equal(compared[1].result.configFingerprint, run2.configFingerprint);

    const deleted = await repo.deleteSignalReplayRun(saved2.summary.id);
    assert.equal(deleted, true);
    assert.equal((await repo.listSignalReplayRuns(10)).length, 1);
  });

  it("18. Re-running identical deterministic inputs produces identical results", async () => {
    const cfg = {
      symbol: "EURUSD",
      timeframe: "1h" as const,
      startDate: evalStartIso,
      endDate: evalEndIso,
      gradesIncluded: ["A", "B", "C", "D"] as Array<"A" | "B" | "C" | "D">,
      enforceOriginalGates: false,
    };

    const r1 = await runSignalEngineReplay(cfg, { historyBars: sharedBars });
    const r2 = await runSignalEngineReplay(cfg, { historyBars: sharedBars });

    assert.equal(r1.configFingerprint, r2.configFingerprint);
    assert.deepEqual(r1.overall, r2.overall);
    assert.deepEqual(r1.trades, r2.trades);
    assert.deepEqual(r1.decisions, r2.decisions);
  });

  it("20. Mode B honestly distinguishes missing stored AI agent logs vs persisted historical signals without fabricating Gemini calls", async () => {
    // Case A: zero stored historical agent signals
    const emptyModeB = await runSignalEngineReplay(
      {
        mode: "ai_agent_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        enforceOriginalGates: false,
        gradesIncluded: ["A", "B", "C", "D"],
      },
      { historyBars: sharedBars, storedAgentSignals: [] },
    );

    assert.equal(emptyModeB.aiAgentReplay.requested, true);
    assert.equal(emptyModeB.aiAgentReplay.storedAgentDecisionsFound, 0);
    assert.equal(emptyModeB.aiAgentReplay.replayedTrades, 0);
    assert.ok(emptyModeB.aiAgentReplay.honestSummary.toLowerCase().includes("never fabricated"));

    // Case B: real persisted historical agent signal stored in DB within date window
    const targetBar = sharedBars[190];
    const storedSignal: StoredAgentSignalLike = {
      id: "sig_hist_1",
      symbol: "EURUSD=X",
      direction: "buy",
      strength: 82,
      qualityScore: 82,
      regime: "strong_uptrend",
      grade: "A",
      setup: "trend_pullback",
      entry: targetBar.close,
      stopLoss: Number((targetBar.close - 0.004).toFixed(5)),
      takeProfit: Number((targetBar.close + 0.008).toFixed(5)),
      prob: 0.62,
      rationale: "Stored historical agent BUY recommendation",
      signalTs: targetBar.ts!,
      createdAt: targetBar.ts!,
    };

    const withStoredModeB = await runSignalEngineReplay(
      {
        mode: "ai_agent_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: evalStartIso,
        endDate: evalEndIso,
        enforceOriginalGates: false,
        gradesIncluded: ["A", "B", "C", "D"],
      },
      { historyBars: sharedBars, storedAgentSignals: [storedSignal] },
    );

    assert.equal(withStoredModeB.aiAgentReplay.storedAgentDecisionsFound, 1);
    assert.equal(withStoredModeB.aiAgentReplay.replayedTrades, 1);
    assert.ok(withStoredModeB.aiAgentReplay.storedAgentMetrics != null);
    assert.equal(withStoredModeB.aiAgentReplay.storedAgentTrades[0].sourceMode, "stored_ai_agent");
  });
});
