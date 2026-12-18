import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { CandleBar, MarketQuote } from "../server/types.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import {
  evaluateProtectiveOrders,
  getAccountSnapshot,
  inspectPositionEvidence,
  placePaperOrder,
  refreshLimitOrders,
  repairPositionEntry,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import { analyzeSymbol } from "../server/signals/engine.ts";
import {
  runSignalEngineReplay,
  type StoredAgentSignalLike,
} from "../server/backtest/signal-replay.ts";
import {
  computeGradeOrderingDiagnostics,
  normalizeSignalReplayConfig,
} from "../server/backtest/signal-analytics.ts";
import { checkPositionReconciliationUi } from "../src/components/PositionAuditRepairModal.tsx";

function buildDeterministicFxHourlyBars(
  count: number,
  options: { startIso?: string; basePrice?: number; volatility?: number; seed?: number } = {},
): CandleBar[] {
  const startMs = Date.parse(options.startIso ?? "2025-09-01T08:00:00Z");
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
    let volume = Math.round(1200 + rand() * 700);

    if (inFlip) {
      delta = -trendDir * vol * (1.1 + rand() * 0.45);
      volume = Math.round(2300 + rand() * 800);
    } else if (hr === 8 || hr === 9 || hr === 10) {
      delta = -trendDir * vol * (1.05 + rand() * 0.35);
    } else if (hr === 11) {
      delta = trendDir * vol * (3.1 + rand() * 0.8);
      if (trendDir === 1) {
        lowerWick = vol * 0.22;
        upperWick = vol * 0.12;
      } else {
        upperWick = vol * 0.22;
        lowerWick = vol * 0.12;
      }
      volume = Math.round(3400 + rand() * 900);
    } else {
      delta = trendDir * vol * 0.24 + (rand() - 0.5) * vol * 0.32;
    }

    const close = Math.max(basePrice * 0.5, open + delta);
    const high = Math.max(open, close) + upperWick;
    const low = Math.min(open, close) - lowerWick;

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

function buildDailyBarsFor5Y(days: number, endTs: number): CandleBar[] {
  const bars: CandleBar[] = [];
  const startTs = endTs - days * 86_400_000;
  let price = 1.07;
  let state = 777;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
  for (let i = 0; i < days; i++) {
    const ts = startTs + i * 86_400_000;
    const d = new Date(ts);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const seasonalDrift = Math.sin((d.getUTCMonth() / 12) * Math.PI * 2) * 0.0018;
    const open = price;
    const close = Math.max(0.85, open + seasonalDrift + (rand() - 0.5) * 0.004);
    const high = Math.max(open, close) + 0.0025;
    const low = Math.min(open, close) - 0.0025;
    bars.push({
      date: d.toISOString().slice(0, 10),
      ts,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume: 10_000,
    });
    price = close;
  }
  return bars;
}

describe("2026-12-17 Retest Mandatory 7 Acceptance Tests (Bug A + Bug B)", () => {
  it("Acceptance Test 1: Default Risk % input satisfies HTML5 step/min validation without editing", () => {
    const cfg = normalizeSignalReplayConfig({}, "forex", "EURUSD");
    assert.equal(cfg.riskPerTradePct, 1.0);
    assert.equal(cfg.enforceOriginalGates, true);
    assert.equal(cfg.pattern5yFilter, "off");

    const panelSrc = readFileSync("src/components/SignalEngineBacktestPanel.tsx", "utf8");
    const riskInputMatch = panelSrc.match(
      /Risk \/ Trade \(%\)[\s\S]{0,250}<input[\s\S]{0,200}step="([0-9.]+)"[\s\S]{0,120}min=\{([0-9.]+)\}[\s\S]{0,120}max=\{([0-9.]+)\}/,
    );
    assert.ok(riskInputMatch, "Risk / Trade (%) numeric input must specify step, min, and max");
    const step = Number(riskInputMatch[1]);
    const min = Number(riskInputMatch[2]);
    const max = Number(riskInputMatch[3]);

    for (const candidate of [cfg.riskPerTradePct, 0.05, 0.25, 0.5, 1.0, 1.5, 2.0]) {
      assert.ok(candidate >= min && candidate <= max, `${candidate} must be within [${min}, ${max}]`);
      const stepOffset = (candidate - min) / step;
      assert.ok(
        Math.abs(stepOffset - Math.round(stepOffset)) < 1e-9,
        `Risk % ${candidate} failed HTML5 step validation (min=${min}, step=${step})`,
      );
    }
  });

  it("Acceptance Test 2: Gates ON EURUSD 1h returns trades > 0 with per-gate rejections, partial_parity, excluded gates, and strict_block missing-inputs list", async () => {
    const res = await runSignalEngineReplay({
      symbol: "EURUSD",
      timeframe: "1h",
      gradesIncluded: ["A", "B", "C", "D"],
      enforceOriginalGates: true,
      unavailableDataPolicy: "mark_incomplete_continue",
    });

    assert.ok(
      res.signalAccuracy.directionalCandidates > 0,
      `Expected Production Gates ON on live EURUSD 1h to evaluate > 0 directional candidates, got ${res.signalAccuracy.directionalCandidates}`,
    );
    const funnelTotal =
      res.signalAccuracy.actionableSignals +
      res.signalAccuracy.gateBlockedNoTradeCount +
      res.signalAccuracy.gateDowngradedWatchlistCount +
      res.signalAccuracy.configOrSlotRejectedCount;
    assert.equal(funnelTotal, res.signalAccuracy.directionalCandidates, "Directional candidate funnel must reconcile");
    assert.equal(res.signalAccuracy.gatesEnforced, true);
    assert.equal(res.signalAccuracy.parityStatus, "partial_parity");
    assert.ok(
      res.signalAccuracy.excludedUnreproducibleGates.includes("event_risk_calendar"),
      "Excluded gates must list event_risk_calendar",
    );
    assert.ok(
      res.signalAccuracy.excludedUnreproducibleGates.includes("event_risk_gate"),
      "Excluded gates must list event_risk_gate",
    );
    assert.ok(
      res.signalAccuracy.perGateRejections.length > 0,
      "Expected non-empty perGateRejections table when Gates ON",
    );

    // Verify exact missing inputs & affected gates mapping
    const missingNames = res.dataQuality.missingInputsDetail.map((m) => m.input);
    assert.ok(missingNames.includes("Historical Economic Calendar"));
    assert.ok(missingNames.includes("Historical News & Sentiment"));
    assert.ok(missingNames.includes("Historical Tick Bid/Ask Spread"));
    for (const item of res.dataQuality.missingInputsDetail) {
      assert.ok(item.affectedGates.length > 0, `Missing input ${item.input} must list affected gates`);
    }

    // Strict Live Parity must refuse trades and cite the exact missing inputs
    const bars = buildDeterministicFxHourlyBars(360, { seed: 314 });
    const strictRes = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: bars[180].date.slice(0, 10),
        endDate: bars[bars.length - 1].date.slice(0, 10),
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: true,
        unavailableDataPolicy: "strict_block",
      },
      { historyBars: bars, historySource: "deterministic_fx_test" },
    );
    assert.equal(strictRes.overall.totalTrades, 0);
    assert.ok(
      strictRes.warnings.some((w) => w.includes("Historical Economic Calendar")),
      "strict_block warning must name exact missing inputs",
    );
    assert.ok(
      strictRes.decisions.some((d) => d.outcome === "BLOCKED_BY_GATE"),
      "strict_block must record BLOCKED_BY_GATE decisions",
    );
  });

  it("Acceptance Test 3: Determinism — running identical config + candle window twice returns byte-identical headline and grade breakdown", async () => {
    const bars = buildDeterministicFxHourlyBars(800, { seed: 909 });
    const cfg = {
      symbol: "EURUSD",
      timeframe: "1h" as const,
      startDate: bars[580].date.slice(0, 10),
      endDate: bars[bars.length - 1].date.slice(0, 10),
      gradesIncluded: ["A", "B", "C", "D"] as Array<"A" | "B" | "C" | "D">,
      enforceOriginalGates: false,
      unavailableDataPolicy: "mark_incomplete_continue" as const,
    };

    const run1 = await runSignalEngineReplay(cfg, {
      historyBars: bars,
      historySource: "determinism_test",
    });
    const run2 = await runSignalEngineReplay(cfg, {
      historyBars: bars,
      historySource: "determinism_test",
    });

    assert.equal(JSON.stringify(run1.overall), JSON.stringify(run2.overall));
    assert.equal(
      JSON.stringify(run1.breakdowns.byGrade),
      JSON.stringify(run2.breakdowns.byGrade),
    );
    assert.equal(run1.determinism.candleWindowHash, run2.determinism.candleWindowHash);
    assert.equal(run1.determinism.candleWindowHash.length, 16);
    assert.equal(run1.determinism.deterministic, true);
  });

  it("Acceptance Test 4: Forced abort/timeout fails cleanly and UI surfaces STALE RESULTS state", async () => {
    const bars = buildDeterministicFxHourlyBars(650, { seed: 555 });
    const ac = new AbortController();

    await assert.rejects(
      () =>
        runSignalEngineReplay(
          {
            symbol: "EURUSD",
            timeframe: "1h",
            startDate: bars[480].date.slice(0, 10),
            endDate: bars[bars.length - 1].date.slice(0, 10),
            enforceOriginalGates: false,
          },
          {
            historyBars: bars,
            historySource: "abort_test",
            abortSignal: ac.signal,
            onProgress: (p) => {
              if (p.processedBars >= 5) ac.abort();
            },
          },
        ),
      /Backtest cancelled by user/i,
    );

    const panelSrc = readFileSync("src/components/SignalEngineBacktestPanel.tsx", "utf8");
    assert.ok(
      panelSrc.includes("STALE RESULTS — SHOWN NUMBERS ARE FROM AN EARLIER RUN"),
      "UI must render explicit STALE RESULTS banner when a subsequent run fails or times out",
    );
    assert.ok(
      panelSrc.includes("Clear Stale Results"),
      "UI must provide a Clear Stale Results button",
    );
  });

  it("Acceptance Test 5: Requested range longer than available data reports exact evaluated dates and truncation warning", async () => {
    const bars = buildDeterministicFxHourlyBars(320, {
      startIso: "2026-11-01T08:00:00Z",
      seed: 111,
    });

    const res = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: "2025-12-01",
        endDate: "2026-12-15",
        enforceOriginalGates: false,
      },
      { historyBars: bars, historySource: "short_window_test" },
    );

    assert.equal(res.dataQuality.truncated, true);
    assert.equal(res.dataQuality.requestedStartDate, "2025-12-01");
    assert.equal(res.dataQuality.requestedEndDate, "2026-12-15");
    assert.ok(res.dataQuality.actualStartDate && res.dataQuality.actualStartDate > "2025-12-01");
    assert.ok(res.dataQuality.truncationReason && res.dataQuality.truncationReason.includes("truncated"));
    assert.ok(
      res.warnings.some((w) => w.includes("Date range truncated")),
      "Warnings must include explicit date range truncation notice",
    );
  });

  it("Acceptance Test 6: Mode B headline equals disclosure, OOS n<30 suppresses robustness %, Grade Ordering warns on inversion, Sharpe/AvgWin/AvgLoss/ExitSplit/GateOFF/Causal 5Y work", async () => {
    const bars = buildDeterministicFxHourlyBars(420, {
      startIso: "2026-06-01T08:00:00Z",
      seed: 222,
    });
    const dailyBars = buildDailyBarsFor5Y(1500, bars[bars.length - 1].ts ?? Date.now());
    const startDate = bars[220].date.slice(0, 10);
    const endDate = bars[bars.length - 1].date.slice(0, 10);

    // 6a. Mode B with 0 stored agent signals -> headline MUST be 0 trades (NOT Mode A's trades)
    const modeBEmpty = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        mode: "ai_agent_replay",
        startDate,
        endDate,
        enforceOriginalGates: false,
      },
      { historyBars: bars, historySource: "mode_b_test", storedAgentSignals: [] },
    );
    assert.equal(modeBEmpty.headlineSource, "stored_ai_agent");
    assert.equal(modeBEmpty.overall.totalTrades, 0);
    assert.equal(modeBEmpty.aiAgentReplay?.replayedTrades, 0);
    assert.ok(modeBEmpty.benchmarkOverall != null, "Mode A benchmark should remain available separately");

    // 6b. Mode B with 2 stored agent signals -> headline overall === storedAgentMetrics
    const b1 = bars[240];
    const b2 = bars[300];
    const storedSignals: StoredAgentSignalLike[] = [
      {
        id: "sig-1",
        symbol: "EURUSD",
        direction: "buy",
        setup: "Pullback",
        grade: "A",
        strength: 84,
        entry: b1.close,
        stopLoss: Number((b1.close - 0.0022).toFixed(5)),
        takeProfit: Number((b1.close + 0.0044).toFixed(5)),
        createdAt: b1.ts ?? Date.parse(b1.date),
        signalTs: b1.ts ?? Date.parse(b1.date),
      },
      {
        id: "sig-2",
        symbol: "EURUSD",
        direction: "sell",
        setup: "Breakout",
        grade: "B",
        strength: 76,
        entry: b2.close,
        stopLoss: Number((b2.close + 0.0022).toFixed(5)),
        takeProfit: Number((b2.close - 0.0044).toFixed(5)),
        createdAt: b2.ts ?? Date.parse(b2.date),
        signalTs: b2.ts ?? Date.parse(b2.date),
      },
    ];
    const modeBWithSignals = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        mode: "ai_agent_replay",
        startDate,
        endDate,
        enforceOriginalGates: false,
      },
      { historyBars: bars, historySource: "mode_b_test", storedAgentSignals: storedSignals },
    );
    assert.equal(modeBWithSignals.headlineSource, "stored_ai_agent");
    assert.equal(
      modeBWithSignals.overall.totalTrades,
      modeBWithSignals.aiAgentReplay?.replayedTrades,
    );
    assert.equal(
      JSON.stringify(modeBWithSignals.overall),
      JSON.stringify(modeBWithSignals.aiAgentReplay?.storedAgentMetrics),
    );

    // 6c. Chronological Split (60/20/20): strategyParametersRefit === false & OOS n < 30 suppresses robustness %
    assert.equal(modeBWithSignals.walkForward.strategyParametersRefit, false);
    if (modeBWithSignals.walkForward.chronologicalSplits.outOfSampleTest.trades < 30) {
      assert.equal(modeBWithSignals.walkForward.robustnessScorePct, null);
      assert.ok(
        modeBWithSignals.walkForward.robustnessSuppressedReason?.includes("n < 30") ||
          modeBWithSignals.walkForward.robustnessSuppressedReason?.includes("30"),
        "OOS n < 30 must disclose suppression reason",
      );
    }

    // 6d. Grade ordering honesty check flags inverted grades
    const invertedCheck = computeGradeOrderingDiagnostics([
      {
        key: "A",
        label: "Grade A",
        trades: 0,
        wins: 0,
        losses: 0,
        breakeven: 0,
        winRatePct: 0,
        netPnlUsd: 0,
        avgR: 0,
        expectancyR: 0,
        profitFactor: null,
        maxDrawdownPct: 0,
        sampleAdequate: false,
        minimumSampleRequired: 10,
      },
      {
        key: "B",
        label: "Grade B",
        trades: 6,
        wins: 2,
        losses: 4,
        breakeven: 0,
        winRatePct: 33.3,
        netPnlUsd: -120,
        avgR: -0.25,
        expectancyR: -0.25,
        profitFactor: 0.6,
        maxDrawdownPct: 2.1,
        sampleAdequate: false,
        minimumSampleRequired: 10,
      },
      {
        key: "C",
        label: "Grade C",
        trades: 8,
        wins: 5,
        losses: 3,
        breakeven: 0,
        winRatePct: 62.5,
        netPnlUsd: 210,
        avgR: 0.42,
        expectancyR: 0.42,
        profitFactor: 1.8,
        maxDrawdownPct: 1.2,
        sampleAdequate: false,
        minimumSampleRequired: 10,
      },
    ]);
    assert.equal(invertedCheck.monotonic, false);
    assert.equal(invertedCheck.gradeACount, 0);
    assert.equal(invertedCheck.warning, "Grades do not rank quality in this sample.");
    assert.ok(invertedCheck.detail.length > 0);

    // 6e. Overview KPIs (Sharpe, AvgWin/AvgLoss, ExitSplit), Gates OFF label, and Causal 5Y shadow filter
    const modeAWith5Y = await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B", "C", "D"],
        enforceOriginalGates: false,
        pattern5yFilter: "confirms_only",
      },
      {
        historyBars: bars,
        dailyBars5y: dailyBars,
        historySource: "mode_a_5y_test",
      },
    );
    assert.equal(modeAWith5Y.signalAccuracy.gatesEnforced, false);
    assert.equal(modeAWith5Y.signalAccuracy.gateRejectedPct, null);
    assert.equal(typeof modeAWith5Y.signalAccuracy.wouldBeGateBlockedPct, "number");
    assert.ok("sharpeRatio" in modeAWith5Y.overall);
    assert.ok("avgWinUsd" in modeAWith5Y.overall);
    assert.ok("avgLossUsd" in modeAWith5Y.overall);
    assert.ok("avgWinR" in modeAWith5Y.overall);
    assert.ok("avgLossR" in modeAWith5Y.overall);
    assert.ok(modeAWith5Y.overall.exitSplit != null);
    assert.equal(modeAWith5Y.pattern5yReport?.shadowMode, true);
    assert.equal(modeAWith5Y.pattern5yReport?.filter, "confirms_only");
    assert.equal(modeAWith5Y.pattern5yReport?.available, true);
  });

  it("Acceptance Test 7 (Bug A): Open position entry prices are immutable across scans/quotes/backtests, floating P/L reconciles, DB trigger blocks silent mutations, and audited repair works", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const userId = "user-musetest";
    const repo = createRepo(db, userId);

    const account = await repo.createAccount({
      name: "Muse Clean 1300",
      baseCurrency: "USD",
      startingCash: 1300,
    });
    await setActivePaperBroker(repo, "icmarkets_raw", account.id);

    // Deterministic live quotes matching the Muse Clean 1300 incident
    const quotes: Record<string, number> = {
      NZDUSD: 0.53085,
      AUDUSD: 0.64014,
      EURUSD: 1.08,
    };

    const makeQuote = (symbol: string): MarketQuote => {
      const clean = symbol.toUpperCase().replace("=X", "");
      const price = quotes[clean] ?? 1.0;
      return {
        symbol,
        name: symbol,
        market: "forex",
        currency: "USD",
        price,
        change: 0,
        changePct: 0,
        volume: 1000,
        bid: price,
        ask: price,
        asOf: new Date().toISOString(),
        lagSec: 0,
        stale: false,
        marketOpen: true,
        source: "test_quote",
      };
    };

    setPaperProviders({
      quote: async (sym: string) => makeQuote(sym.toUpperCase()),
      clock: () => ({
        market: "forex",
        open: true,
        phase: "open" as const,
        label: "Open",
        localTime: "12:20",
        timezone: "UTC",
        nextChange: null,
        sessions: [],
      }),
    });

    // Place the two Muse market sells with explicit SL/TP
    const nzdRes = await placePaperOrder(repo, {
      accountId: account.id,
      symbol: "NZDUSD",
      side: "sell",
      qty: 55_000, // 0.55 lot
      type: "market",
      source: "agent",
      actorType: "agent",
      actorId: "muse",
      stopLoss: 0.53175,
      takeProfit: 0.52954,
      note: "Muse Clean 1300 sell NZDUSD",
      bypassRiskCheck: true,
    });
    assert.equal(nzdRes.ok, true, nzdRes.message);
    assert.ok(nzdRes.orderId && nzdRes.fill?.price);

    const audRes = await placePaperOrder(repo, {
      accountId: account.id,
      symbol: "AUDUSD",
      side: "sell",
      qty: 41_000, // 0.41 lot
      type: "market",
      source: "agent",
      actorType: "agent",
      actorId: "muse",
      stopLoss: 0.64133,
      takeProfit: 0.63839,
      note: "Muse Clean 1300 sell AUDUSD",
      bypassRiskCheck: true,
    });
    assert.equal(audRes.ok, true, audRes.message);
    assert.ok(audRes.orderId && audRes.fill?.price);

    const nzdEntry = Number(nzdRes.fill!.price);
    const audEntry = Number(audRes.fill!.price);
    assert.ok(nzdEntry > 0.52 && nzdEntry < 0.54);
    assert.ok(audEntry > 0.63 && audEntry < 0.65);

    // Move market quotes significantly (like 12:59 Dubai refresh) and run scanner, limit refresh, SL/TP eval, and backtest
    quotes.NZDUSD = 0.53145;
    quotes.AUDUSD = 0.64095;

    await refreshLimitOrders(repo, account.id);
    await evaluateProtectiveOrders(repo, account.id);
    const sampleBars = buildDeterministicFxHourlyBars(260, { seed: 77 });
    await analyzeSymbol("NZDUSD", {
      timeframe: "1h",
      history: { symbol: "NZDUSD=X", market: "forex", bars: sampleBars, source: "test", lagSec: 0 },
      quote: makeQuote("NZDUSD=X") as any,
      pooled: new Map(),
      includeSentiment: false,
    });
    await runSignalEngineReplay(
      {
        symbol: "EURUSD",
        timeframe: "1h",
        startDate: sampleBars[200].date.slice(0, 10),
        endDate: sampleBars[sampleBars.length - 1].date.slice(0, 10),
        enforceOriginalGates: false,
      },
      { historyBars: sampleBars, historySource: "post_fill_backtest" },
    );

    const snap = await getAccountSnapshot(repo, account.id);
    assert.ok(snap);
    assert.equal(snap.positions.length, 2);

    const nzdPos = snap.positions.find((p) => p.symbol.startsWith("NZDUSD"))!;
    const audPos = snap.positions.find((p) => p.symbol.startsWith("AUDUSD"))!;
    assert.ok(nzdPos && audPos);

    // 1. Entry price, size, direction, SL/TP unchanged
    assert.equal(nzdPos.avgCost, nzdEntry);
    assert.equal(audPos.avgCost, audEntry);
    assert.equal(nzdPos.qty, -55_000);
    assert.equal(audPos.qty, -41_000);
    assert.equal(nzdPos.entryPriceModified, false);
    assert.equal(audPos.entryPriceModified, false);

    // 2. Floating P/L reconciles to exact hand formula on backend AND UI check
    const expectedNzdFloat = (0.53145 - nzdEntry) * -55_000;
    const expectedAudFloat = (0.64095 - audEntry) * -41_000;
    assert.ok(Math.abs(nzdPos.unrealizedPnl - expectedNzdFloat) < 0.02);
    assert.ok(Math.abs(audPos.unrealizedPnl - expectedAudFloat) < 0.02);
    assert.equal(nzdPos.reconciliation?.ok, true);
    assert.equal(audPos.reconciliation?.ok, true);

    const uiCheckOk = checkPositionReconciliationUi(nzdPos as any);
    assert.equal(uiCheckOk.ok, true);

    // Tampered floating P/L must be caught by UI reconciliation check
    const uiCheckMismatch = checkPositionReconciliationUi({
      ...(nzdPos as any),
      unrealizedPnl: nzdPos.unrealizedPnl + 5.0,
    });
    assert.equal(uiCheckMismatch.ok, false);
    assert.ok(uiCheckMismatch.message?.includes("mismatch"));

    // 3. Audit log contains only original order_created / order_filled rows (no edits)
    const auditBefore = await repo.listPaperAudit(account.id, { limit: 100 });
    assert.ok(auditBefore.some((a) => a.action === "order_filled" && a.symbol?.startsWith("NZDUSD")));
    assert.ok(auditBefore.some((a) => a.action === "order_filled" && a.symbol?.startsWith("AUDUSD")));
    assert.ok(
      auditBefore.every((a) => a.action !== "entry_repaired"),
      "No entry_repaired event should exist prior to explicit user repair",
    );

    // 4. Attempting to call repo.fillOrder a second time on an already-filled order MUST return false
    const secondFill = await repo.fillOrder(nzdRes.orderId!, {
      filledPrice: 0.57386,
      filledQty: 55_000,
      fee: 0,
      filledAt: Date.now(),
    });
    assert.equal(secondFill, false, "Already-filled order must not be fillable again");

    // 5. Direct silent SQL mutation of filled_price is REJECTED by SQLite immutability trigger
    await assert.rejects(
      async () => {
        await db
          .prepare("UPDATE paper_orders SET filled_price = ? WHERE id = ?")
          .bind(0.57386, nzdRes.orderId!)
          .run();
      },
      /IMMUTABLE_ENTRY_PRICE_VIOLATION/,
    );

    // 6. Audited repair with blank reason MUST fail
    await assert.rejects(
      () =>
        repairPositionEntry(repo, {
          accountId: account.id,
          symbol: "NZDUSD",
          newEntryPrice: 0.53085,
          reason: "   ",
        }),
      /non-empty audit reason/i,
    );

    // 7. Audited repair with valid reason succeeds, preserves original_filled_price, and logs entry_repaired
    const repairResult = await repairPositionEntry(repo, {
      accountId: account.id,
      symbol: "NZDUSD",
      newEntryPrice: 0.53085,
      reason: "Restore verified broker fill price 0.53085 from 12:20 Dubai confirmation",
      actorType: "user",
      actorId: userId,
    });
    assert.equal(repairResult.ok, true);
    const evidence = await inspectPositionEvidence(repo, account.id, "NZDUSD");
    assert.equal(evidence.position?.avgCost, 0.53085);
    assert.equal(evidence.position?.originalAvgCost, nzdEntry);
    assert.equal(evidence.position?.entryPriceModified, true);
    assert.equal(evidence.orders[0].originalFilledPrice, nzdEntry);
    assert.equal(evidence.orders[0].filledPrice, 0.53085);
    assert.ok(
      evidence.auditLog.some(
        (a) =>
          a.action === "entry_repaired" &&
          a.reason?.includes("Restore verified broker fill price 0.53085"),
      ),
      "Audited repair must append entry_repaired record to paper_audit_log",
    );
  });
});
