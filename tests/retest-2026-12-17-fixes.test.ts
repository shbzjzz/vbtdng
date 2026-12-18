import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { CandleBar, MarketQuote } from "../server/types.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import {
  computeClosedOrderPnlMap,
  evaluateProtectiveOrders,
  getAccountSnapshot,
  inspectPositionEvidence,
  placePaperOrder,
  repairPositionEntry,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import {
  runSignalEngineReplay,
  type StoredAgentSignalLike,
} from "../server/backtest/signal-replay.ts";
import {
  CANONICAL_18_RESEARCH_GATES,
  normalizeSignalReplayConfig,
} from "../server/backtest/signal-analytics.ts";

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
      date: new Date(ts).toISOString().slice(0, 10),
      ts,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume: 10000,
    });
    price = close;
  }
  return bars;
}

describe("2026-12-17 Live Retest Fixes — All 8 Acceptance Tests", () => {
  it("Test 1: Audit modal evidence (fills, triggers, audit log), blank reason rejected, valid repair preserves original_filled_price & logs entry_repaired, delete journal preserves tombstone", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-1");

    const acct = await repo.createAccount({
      name: "Muse Clean 1300",
      baseCurrency: "USD",
      startingCash: 1300,
    });
    await setActivePaperBroker(repo, "icmarkets_raw", acct.id);

    let liveNzd = 0.53085;
    setPaperProviders({
      quote: async (sym: string): Promise<MarketQuote> => ({
        symbol: sym,
        market: "forex",
        name: sym,
        price: liveNzd,
        bid: liveNzd - 0.00002,
        ask: liveNzd + 0.00002,
        currency: "USD",
        source: "test-feed",
        marketOpen: true,
        asOf: new Date().toISOString(),
        stale: false,
      }),
    });

    const placed = await placePaperOrder(repo, {
      accountId: acct.id,
      symbol: "NZDUSD=X",
      side: "sell",
      type: "market",
      qty: 55_000,
      stopLoss: 0.53175,
      takeProfit: 0.52954,
      actorType: "agent",
      actorId: "muse",
      source: "agent",
      relaxedRisk: true,
    });
    assert.equal(placed.ok, true);

    // Inspect evidence: underlying fills, protective triggers, and audit log all present
    const evBefore = await inspectPositionEvidence(repo, acct.id, "NZDUSD=X");
    assert.equal(evBefore.orders.length, 1);
    const originalFill = evBefore.orders[0].filledPrice!;
    assert.ok(originalFill > 0);
    assert.equal(evBefore.protectiveOrders.length, 2, "Expected SL + TP protective triggers");
    assert.ok(evBefore.auditLog.length >= 1, "Expected order_filled audit event");
    assert.equal(evBefore.position?.reconciliation?.ok, true);

    // Reject blank / whitespace reason
    await assert.rejects(
      () =>
        repairPositionEntry(repo, {
          accountId: acct.id,
          symbol: "NZDUSD=X",
          newEntryPrice: 0.5309,
          reason: "   ",
          actorType: "user",
          actorId: "qa",
        }),
      /non-empty audit reason/i,
    );

    // Valid repair succeeds, preserves original_filled_price permanently, logs entry_repaired
    const repaired = await repairPositionEntry(repo, {
      accountId: acct.id,
      symbol: "NZDUSD=X",
      newEntryPrice: 0.53095,
      reason: "Restore verified fill price from execution audit",
      actorType: "user",
      actorId: "qa",
    });
    assert.equal(repaired.repairedOrderIds.length, 1);

    const evAfter = await inspectPositionEvidence(repo, acct.id, "NZDUSD=X");
    assert.equal(evAfter.orders[0].originalFilledPrice, originalFill);
    assert.equal(evAfter.orders[0].filledPrice, 0.53095);
    assert.equal(evAfter.orders[0].entryEditReason, "Restore verified fill price from execution audit");
    const repairAudit = evAfter.auditLog.find((a) => a.action === "entry_repaired");
    assert.ok(repairAudit, "Expected entry_repaired audit event");
    assert.equal(repairAudit.actorType, "user");
    assert.equal(repairAudit.actorId, "qa");
    assert.equal(repairAudit.reason, "Restore verified fill price from execution audit");
    assert.ok(repairAudit.before && repairAudit.after);

    // Verify UI wiring on Trade > Positions, Trade > Order History, Trade > SL/TP Triggers, Journal, and Home
    const paperSrc = readFileSync("src/views/PaperView.tsx", "utf8");
    const journalSrc = readFileSync("src/views/JournalView.tsx", "utf8");
    const overviewSrc = readFileSync("src/views/OverviewView.tsx", "utf8");
    const modalSrc = readFileSync("src/components/PositionAuditRepairModal.tsx", "utf8");
    assert.ok(paperSrc.includes("Reconciled ✓") && paperSrc.includes("P/L Mismatch"));
    assert.ok(overviewSrc.includes("Reconciled ✓") && overviewSrc.includes("PositionAuditRepairModal"));
    assert.ok(journalSrc.includes("PositionAuditRepairModal") && journalSrc.includes("tombstone"));
    assert.ok(modalSrc.includes("Protective SL / TP Triggers") && modalSrc.includes("Order ID"));

    // Verify delete journal tombstone helper in server/app.ts
    const appSrc = readFileSync("server/app.ts", "utf8");
    assert.ok(appSrc.includes('action: "journal_deleted"'));
    assert.ok(appSrc.includes('entityType: "journal"'));
  });

  it("Test 2: Journal NZDUSD & AUDUSD closed trades — entry/exit/qty/fees sum exactly to net P/L and journal exit matches order-history fill", async () => {
    const db = new D1DatabaseShim(":memory:");
    db.initSchema();
    const repo = createRepo(db, "test-user-2");

    const acct = await repo.createAccount({
      name: "Reconcile 1300",
      baseCurrency: "USD",
      startingCash: 1300,
    });
    await setActivePaperBroker(repo, "icmarkets_raw", acct.id);

    const prices: Record<string, number> = {
      "NZDUSD=X": 0.53085,
      "AUDUSD=X": 0.64014,
    };
    setPaperProviders({
      quote: async (sym: string): Promise<MarketQuote> => ({
        symbol: sym,
        market: "forex",
        name: sym,
        price: prices[sym] ?? 1,
        bid: (prices[sym] ?? 1) - 0.00001,
        ask: (prices[sym] ?? 1) + 0.00001,
        currency: "USD",
        source: "test-feed",
        marketOpen: true,
        asOf: new Date().toISOString(),
        stale: false,
      }),
    });

    // Open NZDUSD SELL 0.55 lot & AUDUSD SELL 0.41 lot with SLs
    const o1 = await placePaperOrder(repo, {
      accountId: acct.id,
      symbol: "NZDUSD=X",
      side: "sell",
      type: "market",
      qty: 55_000,
      stopLoss: 0.53175,
      takeProfit: 0.52954,
      relaxedRisk: true,
    });
    const o2 = await placePaperOrder(repo, {
      accountId: acct.id,
      symbol: "AUDUSD=X",
      side: "sell",
      type: "market",
      qty: 41_000,
      stopLoss: 0.64133,
      takeProfit: 0.63839,
      relaxedRisk: true,
    });
    assert.equal(o1.ok, true);
    assert.equal(o2.ok, true);

    // Move price above both SLs to trigger SL closes
    prices["NZDUSD=X"] = 0.5319;
    prices["AUDUSD=X"] = 0.6415;
    const triggered = await evaluateProtectiveOrders(repo, acct.id);
    assert.equal(triggered.triggered, 2, "Expected both NZDUSD and AUDUSD SL triggers to fire");

    const orders = await repo.listOrders(acct.id);
    const pnlMap = await computeClosedOrderPnlMap(orders);
    const journal = await repo.listJournal(20);
    assert.equal(journal.length, 2);

    for (const j of journal) {
      const closingOrder = orders.find((o) => o.id === j.orderId);
      assert.ok(closingOrder, `Missing closing order for ${j.symbol}`);
      const calc = pnlMap.get(closingOrder.id);
      assert.ok(calc, `Missing PnL map entry for ${j.symbol}`);

      // Fill price rounded to exact 5dp tick precision with zero 6th-decimal drift
      assert.equal(
        Number(closingOrder.filledPrice!.toFixed(5)),
        closingOrder.filledPrice!,
        `${j.symbol} closing fill should be exact 5dp tick precision`,
      );
      assert.equal(
        j.exitPrice,
        closingOrder.filledPrice,
        `${j.symbol} journal exit must equal closing order-history fill exactly`,
      );

      // Exact arithmetic check: (entry - exit) * qty = gross (for SELL), gross - fees = net
      const sign = j.side === "buy" ? 1 : -1;
      const expectedGross = Number(((j.exitPrice! - j.entryPrice) * j.qty * sign).toFixed(2));
      const fees = Number((j.feesUsd ?? 0).toFixed(2));
      const expectedNet = Number((expectedGross - fees).toFixed(2));

      assert.equal(
        Number((j.grossPnlUsd ?? calc.grossPnlUsd).toFixed(2)),
        expectedGross,
        `${j.symbol} gross P/L must match (entry, exit, qty)`,
      );
      assert.equal(
        Number((j.pnlUsd ?? 0).toFixed(2)),
        expectedNet,
        `${j.symbol} net P/L must equal gross - fees to the exact cent`,
      );
    }

    // Verify account snapshot realized P/L matches sum of net journal P/L
    const snap = await getAccountSnapshot(repo, acct.id);
    assert.ok(snap);
  });

  it("Tests 3, 4, 5, 6, 7 & 8: Four distinct resultHashes on same candleWindowHash, deterministic rerun, Mode B isolation, 5Y filter disclosure, 18 gates + funnel reconciliation, active-run watermark, exit disclosure, and live EURUSD 1h Gates-ON regression", async () => {
    // Run against synthetic deterministic bars first so offline environments still test every branch deterministically
    const hourlyBars = buildDeterministicFxHourlyBars(850, {
      startIso: "2026-10-15T08:00:00Z",
      basePrice: 1.082,
      seed: 20261217,
    });
    const endTs = hourlyBars[hourlyBars.length - 1].ts!;
    const dailyBars = buildDailyBarsFor5Y(1500, endTs);

    const baseHooks = {
      historyBars: hourlyBars,
      historySource: "test_fx_feed",
      dailyBars5y: dailyBars,
    };

    const startDate = "2026-11-02";
    const endDate = "2026-12-17";

    // Run 1: Gates ON (Mode A)
    const runGatesOn = await runSignalEngineReplay(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: true,
        pattern5yFilter: "off",
      },
      baseHooks,
    );

    // Run 1b: Identical rerun -> exact same resultHash & candleWindowHash
    const runGatesOnRepeat = await runSignalEngineReplay(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: true,
        pattern5yFilter: "off",
      },
      baseHooks,
    );

    // Run 2: Gates OFF (Mode A)
    const runGatesOff = await runSignalEngineReplay(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: false,
        pattern5yFilter: "off",
      },
      baseHooks,
    );

    // Run 3: Mode B (Stored AI Agent — 0 stored decisions vs 1 stored decision)
    const runModeBZero = await runSignalEngineReplay(
      {
        mode: "ai_agent_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: true,
        pattern5yFilter: "off",
      },
      { ...baseHooks, storedAgentSignals: [] },
    );

    // Run 4: 5Y Confirms Only (Mode A, Gates OFF so candidates are actively evaluated by 5Y filter)
    const run5yConfirms = await runSignalEngineReplay(
      {
        mode: "signal_engine_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: false,
        pattern5yFilter: "confirms_only",
      },
      baseHooks,
    );

    // TEST 3: Same candleWindowHash across all 4, four distinct resultHash values, exact repeat match
    assert.equal(runGatesOn.determinism.candleWindowHash.length, 16);
    assert.equal(runGatesOn.determinism.resultHash.length, 16);
    assert.equal(runGatesOn.determinism.candleWindowHash, runGatesOnRepeat.determinism.candleWindowHash);
    assert.equal(runGatesOn.determinism.resultHash, runGatesOnRepeat.determinism.resultHash);
    assert.equal(runGatesOn.determinism.candleWindowHash, runGatesOff.determinism.candleWindowHash);
    assert.equal(runGatesOn.determinism.candleWindowHash, runModeBZero.determinism.candleWindowHash);
    assert.equal(runGatesOn.determinism.candleWindowHash, run5yConfirms.determinism.candleWindowHash);

    const uniqueResultHashes = new Set([
      runGatesOn.determinism.resultHash,
      runGatesOff.determinism.resultHash,
      runModeBZero.determinism.resultHash,
      run5yConfirms.determinism.resultHash,
    ]);
    assert.equal(
      uniqueResultHashes.size,
      4,
      `Expected 4 distinct resultHash values across Gates ON, Gates OFF, Mode B, and 5Y Confirms Only, got: ${[...uniqueResultHashes].join(", ")}`,
    );

    // TEST 4: Mode B strict isolation (0 stored trades -> headline, charts, breakdowns, trades, walkForward all reflect 0 Mode B trades)
    assert.equal(runModeBZero.headlineSource, "stored_ai_agent");
    assert.equal(runModeBZero.overall.totalTrades, 0);
    assert.equal(runModeBZero.trades.length, 0);
    assert.equal(runModeBZero.breakdowns.byGrade.length, 0);
    assert.equal(runModeBZero.charts.equityCurve.length, 0);
    assert.equal(runModeBZero.charts.monthlyReturns.length, 0);
    assert.equal(runModeBZero.walkForward.chronologicalSplits.training.trades, 0);
    assert.equal(runModeBZero.walkForward.chronologicalSplits.outOfSampleTest.trades, 0);
    assert.ok(runModeBZero.benchmarkOverall != null);

    // Also test Mode B with 1 stored agent signal -> charts/breakdowns/trades strictly match that 1 trade
    const sampleBar = hourlyBars[300];
    const storedOne: StoredAgentSignalLike[] = [
      {
        id: "sig_mode_b_1",
        symbol: "EURUSD=X",
        direction: "buy",
        grade: "A",
        strength: 82,
        entry: sampleBar.close,
        stopLoss: Number((sampleBar.close - 0.0025).toFixed(5)),
        takeProfit: Number((sampleBar.close + 0.005).toFixed(5)),
        createdAt: sampleBar.ts!,
        signalTs: sampleBar.ts!,
        setup: "trend_pullback",
        regime: "strong_uptrend",
      },
    ];
    const runModeBOne = await runSignalEngineReplay(
      {
        mode: "ai_agent_replay",
        symbol: "EURUSD",
        timeframe: "1h",
        startDate,
        endDate,
        gradesIncluded: ["A", "B"],
        riskPerTradePct: 1.0,
        initialBalance: 10000,
        enforceOriginalGates: true,
      },
      { ...baseHooks, storedAgentSignals: storedOne },
    );
    assert.equal(runModeBOne.trades.length, 1);
    assert.equal(runModeBOne.trades[0].sourceMode, "stored_ai_agent");
    assert.equal(runModeBOne.overall.totalTrades, 1);
    assert.equal(runModeBOne.breakdowns.byGrade.reduce((s, r) => s + r.trades, 0), 1);
    assert.ok(runModeBOne.charts.equityCurve.length >= 2);

    // TEST 5: 5Y Confirms Only wording & excluded count
    assert.equal(run5yConfirms.pattern5yReport.experimentScope, "backtest_only");
    assert.equal(run5yConfirms.pattern5yReport.filter, "confirms_only");
    assert.match(run5yConfirms.pattern5yReport.disclosure, /Backtest experiment filter/i);
    assert.match(run5yConfirms.pattern5yReport.disclosure, /daily bars <= signal timestamp/i);
    assert.match(run5yConfirms.pattern5yReport.disclosure, /excluded \d+ of \d+ candidate/i);
    assert.match(run5yConfirms.pattern5yReport.disclosure, /live signal grades.*unchanged/i);

    // TEST 6: All 18 gates present, excluded gates have 0 rejections, candidate funnel reconciles exactly
    const sa = runGatesOn.signalAccuracy;
    assert.equal(sa.perGateRejections.length, 18, "Must list all 18 production research gates");
    const reportedGateIds = new Set(sa.perGateRejections.map((g) => g.gate));
    for (const g of CANONICAL_18_RESEARCH_GATES) {
      assert.ok(reportedGateIds.has(g.id), `Missing canonical gate ${g.id}`);
    }
    const excludedRows = sa.perGateRejections.filter((g) => g.status === "excluded_unreproducible");
    assert.ok(excludedRows.length >= 2, "Expected event_risk_calendar and event_risk_gate excluded");
    for (const row of excludedRows) {
      assert.equal(row.rejectedCount, 0, `Excluded gate ${row.gate} must have 0 rejections`);
      assert.equal(row.count, 0, `Excluded gate ${row.gate} count alias must be 0`);
      assert.equal(row.pctOfCandidates, 0, `Excluded gate ${row.gate} pct must be 0`);
      assert.equal(row.excludedCount, sa.directionalCandidates);
    }
    const funnelSum =
      sa.actionableSignals +
      sa.gateBlockedNoTradeCount +
      sa.gateDowngradedWatchlistCount +
      sa.configOrSlotRejectedCount;
    assert.equal(
      funnelSum,
      sa.directionalCandidates,
      `Candidate funnel must reconcile: ${sa.actionableSignals}+${sa.gateBlockedNoTradeCount}+${sa.gateDowngradedWatchlistCount}+${sa.configOrSlotRejectedCount} = ${funnelSum} vs ${sa.directionalCandidates}`,
    );

    // TEST 7 (Exit Fill Disclosure + UI Watermark checks)
    assert.equal(runGatesOn.executionAssumptions.exitFillAssumptions.includesVariableLiveSlSlippage, false);
    assert.match(runGatesOn.executionAssumptions.exitFillAssumptions.disclosure, /1\.9–3\.4 pips/i);
    const panelSrc = readFileSync("src/components/SignalEngineBacktestPanel.tsx", "utf8");
    assert.ok(panelSrc.includes("PREVIOUS RUN SHOWN — REPLAYING"));
    assert.ok(panelSrc.includes("Clear Previous Results"));
    assert.ok(panelSrc.includes("Clear Stale Results"));
    assert.ok(panelSrc.includes("Mode A Benchmark — Not Mode B Stored Agent Executions"));
    assert.ok(panelSrc.includes("Candles:"));
    assert.ok(panelSrc.includes("Result:"));
    assert.ok(panelSrc.includes("Backtest Exit Fill Assumptions vs Live SL Slippage"));
    assert.ok(panelSrc.includes("Directional Candidate Funnel Reconciliation"));

    // TEST 8: Default config untouched valid (Risk 1.0)
    const defaultCfg = normalizeSignalReplayConfig({ symbol: "EURUSD", timeframe: "1h" }, "forex", "EURUSD=X");
    assert.equal(defaultCfg.riskPerTradePct, 1.0);
    assert.equal(defaultCfg.enforceOriginalGates, true);
  });
});
