/**
 * Historical Data Quality, Performance Analytics, Subgroup Breakdowns,
 * Signal Accuracy, and Strictly Chronological Walk-Forward Validation
 * for the VBTDNG AI Agent / Signal Engine Backtest module.
 */

import { createHash } from "node:crypto";
import type { CandleBar, MarketKind } from "../types.ts";
import { intervalMs } from "../market/time.ts";
import { MTF_HIERARCHY, resampleCausalBars } from "../signals/mtf.ts";
import {
  computeBrierScore,
  fitIsotonicCalibrator,
  fitLogisticCalibrator,
  predictIsotonic,
  predictLogistic,
} from "../signals/calibration.ts";
import {
  MIN_MTF_ALIGNMENT_SCORE,
  MIN_NET_RISK_REWARD,
} from "../agent/research.ts";
import type {
  EquityPoint,
  ExitSplitSummary,
  GradeOrderingDiagnostics,
  HistoricalDataQualityReport,
  MissingInputGateMapping,
  MonthlyReturnPoint,
  PartitionMetricsSummary,
  Pattern5yBacktestFilter,
  PerGateRejectionRow,
  RDistributionBin,
  SignalAccuracyMetrics,
  SignalReplayConfig,
  SignalReplayDecisionRecord,
  SignalReplayGrade,
  SignalReplayOverallMetrics,
  SignalReplayTimeframe,
  SignalReplayTrade,
  SubgroupMetricRow,
  WalkForwardFoldSummary,
  WalkForwardValidationReport,
} from "../../shared/backtest-types.ts";

export const MIN_SUBGROUP_SAMPLE = 20;
export const MIN_OVERALL_SAMPLE = 20;

const VALID_TIMEFRAMES: SignalReplayTimeframe[] = ["15m", "30m", "1h", "4h", "1d"];
const VALID_GRADES: SignalReplayGrade[] = ["A", "B", "C", "D"];

function round(v: number, digits = 2): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function defaultSpreadBpsForMarket(market: MarketKind, symbol: string): number {
  const s = symbol.toUpperCase();
  if (market === "forex") {
    if (s.startsWith("XAU") || s.startsWith("XAG")) return 4.0; // ~4 bps gold/silver
    if (["EURUSD", "USDJPY", "GBPUSD", "USDCHF", "AUDUSD", "USDCAD"].some((p) => s.startsWith(p))) {
      return 1.2; // ~1.2 bps (~1.2 pips on EURUSD)
    }
    return 2.2; // FX crosses
  }
  if (market === "crypto") return 8.0;
  if (market === "us") return 3.0;
  return 6.0;
}

export function normalizeSignalReplayConfig(
  raw: Partial<SignalReplayConfig>,
  market: MarketKind,
  canonicalSymbol: string,
): SignalReplayConfig {
  const mode = raw.mode === "ai_agent_replay" ? "ai_agent_replay" : "signal_engine_replay";
  const timeframe: SignalReplayTimeframe = VALID_TIMEFRAMES.includes(
    raw.timeframe as SignalReplayTimeframe,
  )
    ? (raw.timeframe as SignalReplayTimeframe)
    : "1h";

  const todayIso = new Date().toISOString().slice(0, 10);
  const defaultLookbackDays = timeframe === "1d" ? 365 : timeframe === "4h" ? 180 : 45;
  const defaultStartIso = new Date(Date.now() - defaultLookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const startDate =
    typeof raw.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate)
      ? raw.startDate
      : defaultStartIso;
  const endDate =
    typeof raw.endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.endDate)
      ? raw.endDate
      : todayIso;

  const initialBalance = Math.min(
    100_000_000,
    Math.max(100, Number(raw.initialBalance ?? 10_000) || 10_000),
  );
  const accountCurrency =
    raw.accountCurrency === "EUR" || raw.accountCurrency === "GBP" ? raw.accountCurrency : "USD";
  const riskPerTradePct = Math.min(
    20,
    Math.max(0.05, Number(raw.riskPerTradePct ?? 1.0) || 1.0),
  );
  const maxSimultaneousPositions = Math.min(
    20,
    Math.max(1, Math.round(Number(raw.maxSimultaneousPositions ?? 1) || 1)),
  );
  const maxDailyTrades = Math.min(
    50,
    Math.max(1, Math.round(Number(raw.maxDailyTrades ?? 3) || 3)),
  );
  const spreadModel =
    raw.spreadModel === "fixed_bps" || raw.spreadModel === "atr_scaled"
      ? raw.spreadModel
      : "market_default";
  const defaultSpread = defaultSpreadBpsForMarket(market, canonicalSymbol);
  const spreadBps =
    raw.spreadBps != null && Number.isFinite(Number(raw.spreadBps)) && Number(raw.spreadBps) >= 0
      ? Math.min(200, Number(raw.spreadBps))
      : defaultSpread;
  const slippageBps =
    raw.slippageBps != null &&
    Number.isFinite(Number(raw.slippageBps)) &&
    Number(raw.slippageBps) >= 0
      ? Math.min(200, Number(raw.slippageBps))
      : market === "forex"
        ? 0.5
        : market === "crypto"
          ? 4.0
          : 2.0;
  const commissionPerLotUsd =
    raw.commissionPerLotUsd != null &&
    Number.isFinite(Number(raw.commissionPerLotUsd)) &&
    Number(raw.commissionPerLotUsd) >= 0
      ? Math.min(200, Number(raw.commissionPerLotUsd))
      : market === "forex"
        ? 7.0
        : 0;
  const feeBps =
    raw.feeBps != null && Number.isFinite(Number(raw.feeBps)) && Number(raw.feeBps) >= 0
      ? Math.min(200, Number(raw.feeBps))
      : market === "forex"
        ? 0
        : market === "crypto"
          ? 6.0
          : 1.0;
  const leverage = Math.min(
    500,
    Math.max(1, Number(raw.leverage ?? (market === "forex" ? 100 : 1)) || (market === "forex" ? 100 : 1)),
  );
  const entryPolicy =
    raw.entryPolicy === "next_bar_open_plus_delay" ||
    raw.entryPolicy === "limit_at_signal_entry"
      ? raw.entryPolicy
      : "next_bar_open";
  const gradesRaw = Array.isArray(raw.gradesIncluded)
    ? raw.gradesIncluded.filter((g): g is SignalReplayGrade =>
        VALID_GRADES.includes(g as SignalReplayGrade),
      )
    : [];
  const gradesIncluded: SignalReplayGrade[] = gradesRaw.length > 0 ? gradesRaw : ["A", "B"];
  const directionFilter =
    raw.directionFilter === "buy" || raw.directionFilter === "sell"
      ? raw.directionFilter
      : "both";
  const regimesIncluded = Array.isArray(raw.regimesIncluded)
    ? raw.regimesIncluded.map((r) => String(r).trim()).filter(Boolean)
    : [];
  const enforceOriginalGates = raw.enforceOriginalGates !== false;
  const unavailableDataPolicy =
    raw.unavailableDataPolicy === "strict_block"
      ? "strict_block"
      : "mark_incomplete_continue";
  const exitManagement =
    raw.exitManagement === "recommended_by_regime" ||
    raw.exitManagement === "partial_profit" ||
    raw.exitManagement === "breakeven_move" ||
    raw.exitManagement === "trailing_stop"
      ? raw.exitManagement
      : "signal_fixed_sl_tp";
  const maxHoldBars =
    raw.maxHoldBars != null &&
    Number.isFinite(Number(raw.maxHoldBars)) &&
    Number(raw.maxHoldBars) >= 2
      ? Math.min(500, Math.round(Number(raw.maxHoldBars)))
      : null;
  const signalExpiryBars = Math.min(
    30,
    Math.max(1, Math.round(Number(raw.signalExpiryBars ?? 3) || 3)),
  );
  const minMtfAlignmentScore = Math.min(
    100,
    Math.max(
      0,
      raw.minMtfAlignmentScore != null && Number.isFinite(Number(raw.minMtfAlignmentScore))
        ? Number(raw.minMtfAlignmentScore)
        : MIN_MTF_ALIGNMENT_SCORE,
    ),
  );
  const minNetRr = Math.min(
    10,
    Math.max(
      0.5,
      raw.minNetRr != null && Number.isFinite(Number(raw.minNetRr))
        ? Number(raw.minNetRr)
        : MIN_NET_RISK_REWARD,
    ),
  );

  const pattern5yFilter: Pattern5yBacktestFilter =
    raw.pattern5yFilter === "confirms_only" || raw.pattern5yFilter === "exclude_contradicts"
      ? raw.pattern5yFilter
      : "off";

  return {
    mode,
    symbol: canonicalSymbol,
    startDate: startDate <= endDate ? startDate : endDate,
    endDate: endDate >= startDate ? endDate : startDate,
    timeframe,
    initialBalance,
    accountCurrency,
    riskPerTradePct,
    maxSimultaneousPositions,
    maxDailyTrades,
    spreadModel,
    spreadBps,
    slippageBps,
    commissionPerLotUsd,
    feeBps,
    leverage,
    entryPolicy,
    gradesIncluded,
    directionFilter,
    regimesIncluded,
    enforceOriginalGates,
    unavailableDataPolicy,
    exitManagement,
    maxHoldBars,
    signalExpiryBars,
    minMtfAlignmentScore,
    minNetRr,
    allowValidatedCounterTrend: raw.allowValidatedCounterTrend === true,
    pattern5yFilter,
  };
}

export function computeConfigFingerprint(config: SignalReplayConfig, engineVersion: string): string {
  const payload = JSON.stringify({ engineVersion, ...config });
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

/**
 * Inspects historical candle continuity, duplicates, anomalies, HTF coverage,
 * and availability of non-price historical data components (calendar, news, sentiment, tick spread, stored agent logs).
 */
export function analyzeHistoricalDataQuality(params: {
  symbol: string;
  market: MarketKind;
  timeframe: SignalReplayTimeframe;
  dataSource: string;
  rawBars: CandleBar[];
  warmupCount: number;
  evalBars: CandleBar[];
  requestedStartDate?: string;
  requestedEndDate?: string;
  historicalSpreadAvailable: boolean;
  historicalNewsCoveragePct: number;
  historicalCalendarCoveragePct: number;
  historicalSentimentCoveragePct: number;
  storedAgentDecisionsCount: number;
}): HistoricalDataQualityReport {
  const {
    symbol,
    market,
    timeframe,
    dataSource,
    rawBars,
    warmupCount,
    evalBars,
    historicalSpreadAvailable,
    historicalNewsCoveragePct,
    historicalCalendarCoveragePct,
    historicalSentimentCoveragePct,
    storedAgentDecisionsCount,
  } = params;

  const stepMs = intervalMs(timeframe);
  const seenTs = new Set<number>();
  let duplicateTimestampsCount = 0;
  let incompleteCandlesCount = 0;
  let ohlcAnomaliesCount = 0;

  for (const b of rawBars) {
    const ts = b.ts ?? Date.parse(b.date);
    if (seenTs.has(ts)) duplicateTimestampsCount++;
    seenTs.add(ts);
    if (b.partial) incompleteCandlesCount++;
    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.high < Math.max(b.open, b.close) - 1e-12 ||
      b.low > Math.min(b.open, b.close) + 1e-12 ||
      b.close <= 0
    ) {
      ohlcAnomaliesCount++;
    }
  }

  let expectedCandlesInRange = evalBars.length;
  let missingCandlesCount = 0;
  if (evalBars.length >= 2) {
    let missing = 0;
    for (let i = 1; i < evalBars.length; i++) {
      const prevTs = evalBars[i - 1].ts ?? Date.parse(evalBars[i - 1].date);
      const curTs = evalBars[i].ts ?? Date.parse(evalBars[i].date);
      const delta = curTs - prevTs;
      if (delta <= stepMs * 1.1) continue;
      // Ignore standard weekend gaps (~48-56h for FX/equities) on intraday or daily bars
      const prevDay = new Date(prevTs).getUTCDay();
      const curDay = new Date(curTs).getUTCDay();
      const isWeekendGap =
        market !== "crypto" &&
        ((prevDay === 5 && (curDay === 0 || curDay === 1)) ||
          (prevDay === 6 && curDay === 1) ||
          (timeframe === "1d" && delta <= 4 * 86_400_000));
      if (!isWeekendGap) {
        const missedBetween = Math.max(0, Math.floor(delta / stepMs) - 1);
        missing += missedBetween;
      }
    }
    missingCandlesCount = missing;
    expectedCandlesInRange = evalBars.length + missingCandlesCount;
  }

  const hierarchy = MTF_HIERARCHY[timeframe] ?? {
    executionTf: timeframe,
    middleTf: "4h",
    higherTf: "1d",
    middleFactor: 4,
    higherFactor: 24,
  };
  const middleBars = resampleCausalBars(rawBars, hierarchy.middleFactor);
  const higherBars = resampleCausalBars(rawBars, hierarchy.higherFactor);

  const candleCoverage =
    expectedCandlesInRange > 0
      ? round((evalBars.length / expectedCandlesInRange) * 100, 1)
      : 0;
  const mtfAvailable = middleBars.length >= 25 && higherBars.length >= 15;
  const regimeAvailable = rawBars.length >= 60;

  const unreproducibleGates: string[] = [];
  const missingInputsDetail: MissingInputGateMapping[] = [];

  if (historicalCalendarCoveragePct < 50) {
    unreproducibleGates.push("event_risk_calendar", "event_risk_gate");
    missingInputsDetail.push({
      input: "Historical Economic Calendar",
      status: "unavailable",
      affectedGates: ["event_risk_calendar", "event_risk_gate"],
      note: "No historical economic calendar archive exists for this window; live calendar is never substituted.",
    });
  }
  if (historicalNewsCoveragePct < 50 || historicalSentimentCoveragePct < 50) {
    unreproducibleGates.push("historical_news_sentiment");
    missingInputsDetail.push({
      input: "Historical News & Sentiment",
      status: "unavailable",
      affectedGates: ["historical_news_sentiment"],
      note: "No historical news/sentiment snapshots exist for this window; live headlines/sentiment are never injected.",
    });
  }
  if (!historicalSpreadAvailable) {
    unreproducibleGates.push("historical_tick_spread_verification");
    missingInputsDetail.push({
      input: "Historical Tick Bid/Ask Spread",
      status: "modeled",
      affectedGates: ["spread_acceptable", "historical_tick_spread_verification"],
      note: "Historical tick-by-tick bid/ask quotes are unavailable; deterministic configured spread & slippage model applied.",
    });
  }

  // Weighted completeness score (price + MTF + regime = 65%, spread/calendar/news/sentiment = 35%)
  const weightedScore =
    (evalBars.length > 0 ? Math.min(1, candleCoverage / 100) * 35 : 0) +
    (mtfAvailable ? 15 : 5) +
    (regimeAvailable ? 15 : 5) +
    (historicalSpreadAvailable ? 10 : 0) +
    (historicalCalendarCoveragePct / 100) * 12 +
    (historicalNewsCoveragePct / 100) * 8 +
    (historicalSentimentCoveragePct / 100) * 5;
  const completenessScorePct = round(Math.min(100, Math.max(0, weightedScore)), 1);
  const minDecisionGradeCompletenessPct = 95;
  const decisionGrade = completenessScorePct >= minDecisionGradeCompletenessPct;
  const suppressHeadlineExpectancy = !decisionGrade;
  const isIncompleteDataExperiment = unreproducibleGates.length > 0 || !decisionGrade;

  const firstEval = evalBars[0];
  const lastEval = evalBars[evalBars.length - 1];
  const firstEvalTs = firstEval ? (firstEval.ts ?? Date.parse(firstEval.date)) : null;
  const lastEvalTs = lastEval ? (lastEval.ts ?? Date.parse(lastEval.date)) : null;
  const actualStartDate = firstEvalTs != null ? new Date(firstEvalTs).toISOString().slice(0, 10) : null;
  const actualEndDate = lastEvalTs != null ? new Date(lastEvalTs).toISOString().slice(0, 10) : null;
  const requestedStartDate = params.requestedStartDate ?? actualStartDate ?? "";
  const requestedEndDate = params.requestedEndDate ?? actualEndDate ?? "";
  const reqStartMs = Date.parse(`${requestedStartDate}T00:00:00Z`);
  const reqEndMs = Date.parse(`${requestedEndDate}T23:59:59Z`);
  const requestedSpanDays =
    Number.isFinite(reqStartMs) && Number.isFinite(reqEndMs) && reqEndMs >= reqStartMs
      ? Math.max(1, Math.round((reqEndMs - reqStartMs) / 86_400_000))
      : 0;
  const actualSpanDays =
    firstEvalTs != null && lastEvalTs != null && lastEvalTs >= firstEvalTs
      ? Math.max(1, Math.round((lastEvalTs - firstEvalTs) / 86_400_000))
      : 0;

  const startGapDays =
    Number.isFinite(reqStartMs) && firstEvalTs != null
      ? Math.floor((firstEvalTs - reqStartMs) / 86_400_000)
      : 0;
  const endGapDays =
    Number.isFinite(reqEndMs) && lastEvalTs != null
      ? Math.floor((reqEndMs - lastEvalTs) / 86_400_000)
      : 0;
  const truncated =
    requestedSpanDays > 0 &&
    (startGapDays > 3 ||
      endGapDays > 3 ||
      (requestedSpanDays >= 10 && actualSpanDays < requestedSpanDays * 0.85));

  let truncationReason: string | null = null;
  if (truncated) {
    const reasons: string[] = [];
    if (startGapDays > 3) {
      reasons.push(
        `evaluated history starts on ${actualStartDate} (${startGapDays}d after requested ${requestedStartDate}; provider ${timeframe} lookback + ${warmupCount} warmup bars)`,
      );
    }
    if (endGapDays > 3) {
      reasons.push(
        `evaluated history ends on ${actualEndDate} (${endGapDays}d before requested ${requestedEndDate})`,
      );
    }
    if (reasons.length === 0) {
      reasons.push(
        `evaluated span (${actualSpanDays}d) is shorter than requested span (${requestedSpanDays}d)`,
      );
    }
    truncationReason = `Date range truncated: requested ${requestedStartDate} → ${requestedEndDate} (${requestedSpanDays}d), actually evaluated ${actualStartDate ?? "n/a"} → ${actualEndDate ?? "n/a"} (${actualSpanDays}d) — ${reasons.join("; ")}.`;
  }

  const disclosures: string[] = [];
  if (!decisionGrade) {
    disclosures.push(
      `Data completeness is ${completenessScorePct}% (below ${minDecisionGradeCompletenessPct}% decision-grade threshold): headline expectancy is suppressed until historical data completeness reaches >= ${minDecisionGradeCompletenessPct}%.`,
    );
  }
  if (truncationReason) {
    disclosures.push(truncationReason);
  }
  if (historicalCalendarCoveragePct < 50) {
    disclosures.push(
      "Historical economic calendar snapshots were unavailable for this window. Current/live calendar data was NOT substituted; event-risk gating could not be historically reproduced.",
    );
  }
  if (historicalNewsCoveragePct < 50 || historicalSentimentCoveragePct < 50) {
    disclosures.push(
      "Historical news headlines and sentiment snapshots were unavailable for this window. Live headlines/sentiment were NOT injected to avoid look-ahead contamination.",
    );
  }
  if (!historicalSpreadAvailable) {
    disclosures.push(
      "Historical tick-by-tick bid/ask spreads were unavailable; deterministic modeled spread and slippage assumptions were applied.",
    );
  }
  if (missingCandlesCount > 0) {
    disclosures.push(
      `Detected ${missingCandlesCount} missing candle interval(s) inside the requested date window (out of ${expectedCandlesInRange} expected bars).`,
    );
  }
  if (duplicateTimestampsCount > 0) {
    disclosures.push(
      `Deduplicated ${duplicateTimestampsCount} duplicate candle timestamp(s) prior to replay.`,
    );
  }

  return {
    symbol,
    market,
    timeframe,
    dataSource,
    timezone: "UTC",
    totalCandlesFetched: rawBars.length,
    warmupCandles: warmupCount,
    evaluationCandles: evalBars.length,
    requestedStartDate,
    requestedEndDate,
    actualStartDate,
    actualEndDate,
    requestedSpanDays,
    actualSpanDays,
    truncated,
    truncationReason,
    startTimestamp: firstEvalTs != null ? new Date(firstEvalTs).toISOString() : null,
    endTimestamp: lastEvalTs != null ? new Date(lastEvalTs).toISOString() : null,
    expectedCandlesInRange,
    missingCandlesCount,
    duplicateTimestampsCount,
    incompleteCandlesCount,
    ohlcAnomaliesCount,
    higherTimeframes: {
      middleTf: hierarchy.middleTf,
      middleCompletedBars: middleBars.length,
      higherTf: hierarchy.higherTf,
      higherCompletedBars: higherBars.length,
      causalResamplingOnly: true,
    },
    components: {
      priceCandles: {
        available: evalBars.length > 0,
        source: dataSource,
        coveragePct: candleCoverage,
        note: `${evalBars.length} evaluation candles (+${warmupCount} warmup) in UTC`,
      },
      causalMtf: {
        available: mtfAvailable,
        source: `causal_resample(${hierarchy.middleTf}, ${hierarchy.higherTf})`,
        coveragePct: mtfAvailable ? 100 : 35,
        note: `${middleBars.length} completed ${hierarchy.middleTf} bars, ${higherBars.length} completed ${hierarchy.higherTf} bars`,
      },
      causalRegime: {
        available: regimeAvailable,
        source: "server/signals/regime.ts (7-state causal classifier)",
        coveragePct: regimeAvailable ? 100 : 0,
        note: regimeAvailable ? "Full causal regime history available" : "Insufficient warmup bars",
      },
      historicalSpread: {
        available: historicalSpreadAvailable,
        source: historicalSpreadAvailable ? "historical_bid_ask" : "modeled_spread_assumption",
        coveragePct: historicalSpreadAvailable ? 100 : 0,
        note: historicalSpreadAvailable
          ? "Historical bid/ask quotes available"
          : "Unavailable — using deterministic configured spread model",
      },
      historicalNews: {
        available: historicalNewsCoveragePct >= 50,
        source: historicalNewsCoveragePct > 0 ? "historical_news_archive" : "unavailable",
        coveragePct: round(historicalNewsCoveragePct, 1),
        note:
          historicalNewsCoveragePct >= 50
            ? "Historical news archive available"
            : "Unavailable — live news never substituted",
      },
      historicalCalendar: {
        available: historicalCalendarCoveragePct >= 50,
        source: historicalCalendarCoveragePct > 0 ? "historical_calendar_archive" : "unavailable",
        coveragePct: round(historicalCalendarCoveragePct, 1),
        note:
          historicalCalendarCoveragePct >= 50
            ? "Historical economic calendar snapshots available"
            : "Unavailable — current calendar never substituted",
      },
      historicalSentiment: {
        available: historicalSentimentCoveragePct >= 50,
        source: historicalSentimentCoveragePct > 0 ? "historical_sentiment_archive" : "unavailable",
        coveragePct: round(historicalSentimentCoveragePct, 1),
        note:
          historicalSentimentCoveragePct >= 50
            ? "Historical sentiment snapshots available"
            : "Unavailable — live sentiment never substituted",
      },
      historicalAgentDecisions: {
        available: storedAgentDecisionsCount > 0,
        source: storedAgentDecisionsCount > 0 ? "database_signals_log" : "none_stored_in_window",
        coveragePct: storedAgentDecisionsCount > 0 ? 100 : 0,
        note:
          storedAgentDecisionsCount > 0
            ? `${storedAgentDecisionsCount} persisted historical decision(s) found in window`
            : "No persisted AI agent decisions stored for this symbol/date window",
      },
    },
    missingInputsDetail,
    unreproducibleGates,
    completenessScorePct,
    minDecisionGradeCompletenessPct,
    decisionGrade,
    suppressHeadlineExpectancy,
    isIncompleteDataExperiment,
    disclosures,
  };
}

export function computeOverallMetrics(
  trades: SignalReplayTrade[],
  initialBalanceUsd: number,
  equityCurve: EquityPoint[],
): SignalReplayOverallMetrics {
  const totalTrades = trades.length;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let ambiguousSameBarTrades = 0;
  let grossProfitUsd = 0;
  let grossLossUsd = 0;
  let netPnlUsd = 0;
  let totalSpreadCostUsd = 0;
  let totalSlippageCostUsd = 0;
  let totalCommissionCostUsd = 0;
  let sumR = 0;
  let sumWinUsd = 0;
  let sumLossUsd = 0;
  let sumWinR = 0;
  let sumLossR = 0;
  let sumAchievedRr = 0;
  let achievedRrCount = 0;
  let sumHoldingBars = 0;
  let sumHoldingHours = 0;

  let curWinStreak = 0;
  let curLossStreak = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;

  const exitSplit: ExitSplitSummary = {
    takeProfit: 0,
    stopLoss: 0,
    expired: 0,
    breakeven: 0,
    trailing: 0,
    other: 0,
  };

  const tradeReturns: number[] = [];
  let runningEq = Math.max(1, initialBalanceUsd);

  for (const t of trades) {
    const ret = runningEq > 0 ? t.netPnlUsd / runningEq : 0;
    tradeReturns.push(ret);
    runningEq = Math.max(1, runningEq + t.netPnlUsd);

    netPnlUsd += t.netPnlUsd;
    totalSpreadCostUsd += t.spreadCostUsd;
    totalSlippageCostUsd += t.slippageCostUsd;
    totalCommissionCostUsd += t.commissionCostUsd;
    sumR += t.rMultipleNet;
    sumHoldingBars += t.holdingBars;
    sumHoldingHours += t.holdingHours;
    if (t.ambiguousSameBar) ambiguousSameBarTrades++;

    if (
      t.exitReason === "take_profit" ||
      t.exitReason === "gap_take_profit" ||
      t.exitReason === "partial_then_tp"
    ) {
      exitSplit.takeProfit++;
    } else if (
      t.exitReason === "stop_loss" ||
      t.exitReason === "gap_stop_loss" ||
      t.exitReason === "partial_then_sl"
    ) {
      exitSplit.stopLoss++;
    } else if (t.exitReason === "time_expiry" || t.exitReason === "end_of_test") {
      exitSplit.expired++;
    } else if (t.exitReason === "breakeven_stop" || t.exitReason === "partial_then_be") {
      exitSplit.breakeven++;
    } else if (t.exitReason === "trailing_stop") {
      exitSplit.trailing++;
    } else {
      exitSplit.other++;
    }

    if (t.outcome === "win") {
      wins++;
      const winVal = Math.max(0, t.netPnlUsd);
      grossProfitUsd += winVal;
      sumWinUsd += winVal;
      sumWinR += t.rMultipleNet;
      curWinStreak++;
      curLossStreak = 0;
      if (curWinStreak > maxConsecutiveWins) maxConsecutiveWins = curWinStreak;
    } else if (t.outcome === "loss") {
      losses++;
      const lossVal = Math.abs(Math.min(0, t.netPnlUsd));
      grossLossUsd += lossVal;
      sumLossUsd += lossVal;
      sumLossR += Math.abs(Math.min(0, t.rMultipleNet));
      curLossStreak++;
      curWinStreak = 0;
      if (curLossStreak > maxConsecutiveLosses) maxConsecutiveLosses = curLossStreak;
    } else {
      breakeven++;
      curWinStreak = 0;
      curLossStreak = 0;
    }

    if (Number.isFinite(t.achievedRr)) {
      sumAchievedRr += t.achievedRr;
      achievedRrCount++;
    }
  }

  // Annualized trade-return Sharpe ratio (require n >= 5 and non-degenerate variance to avoid tiny-sample blowup)
  let sharpeRatio: number | null = null;
  if (tradeReturns.length >= 5) {
    const mean = tradeReturns.reduce((a, b) => a + b, 0) / tradeReturns.length;
    const variance =
      tradeReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / (tradeReturns.length - 1);
    const std = Math.sqrt(Math.max(0, variance));
    if (std > 1e-5) {
      const firstTs = trades[0].entryTs;
      const lastTs = trades[trades.length - 1].exitTs;
      const spanDays = Math.max(1, (lastTs - firstTs) / 86_400_000);
      const tradesPerYear = Math.min(252, Math.max(1, (tradeReturns.length / spanDays) * 252));
      sharpeRatio = round((mean / std) * Math.sqrt(tradesPerYear), 2);
    }
  }

  let peak = initialBalanceUsd;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  for (const pt of equityCurve) {
    if (pt.equity > peak) peak = pt.equity;
    const ddUsd = Math.max(0, peak - pt.equity);
    const ddPct = peak > 0 ? (ddUsd / peak) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
  }

  const finalBalanceUsd = initialBalanceUsd + netPnlUsd;
  const netReturnPct = initialBalanceUsd > 0 ? (netPnlUsd / initialBalanceUsd) * 100 : 0;
  const profitFactor =
    grossLossUsd > 1e-9
      ? round(grossProfitUsd / grossLossUsd, 2)
      : grossProfitUsd > 0
        ? null
        : null;
  const winRatePct = totalTrades > 0 ? round((wins / totalTrades) * 100, 2) : null;
  const avgR = totalTrades > 0 ? round(sumR / totalTrades, 3) : null;

  return {
    initialBalanceUsd: round(initialBalanceUsd, 2),
    finalBalanceUsd: round(finalBalanceUsd, 2),
    netPnlUsd: round(netPnlUsd, 2),
    netReturnPct: round(netReturnPct, 2),
    grossProfitUsd: round(grossProfitUsd, 2),
    grossLossUsd: round(grossLossUsd, 2),
    profitFactor,
    winRatePct,
    totalTrades,
    winningTrades: wins,
    losingTrades: losses,
    breakevenTrades: breakeven,
    ambiguousSameBarTrades,
    avgR,
    expectancyR: avgR,
    sharpeRatio,
    avgWinUsd: wins > 0 ? round(sumWinUsd / wins, 2) : null,
    avgLossUsd: losses > 0 ? round(-sumLossUsd / losses, 2) : null,
    avgWinR: wins > 0 ? round(sumWinR / wins, 2) : null,
    avgLossR: losses > 0 ? round(-sumLossR / losses, 2) : null,
    exitSplit,
    maxDrawdownPct: round(maxDrawdownPct, 2),
    maxDrawdownUsd: round(maxDrawdownUsd, 2),
    maxConsecutiveWins,
    maxConsecutiveLosses,
    avgHoldingBars: totalTrades > 0 ? round(sumHoldingBars / totalTrades, 1) : 0,
    avgHoldingHours: totalTrades > 0 ? round(sumHoldingHours / totalTrades, 1) : 0,
    avgAchievedRr: achievedRrCount > 0 ? round(sumAchievedRr / achievedRrCount, 2) : null,
    totalSpreadCostUsd: round(totalSpreadCostUsd, 2),
    totalSlippageCostUsd: round(totalSlippageCostUsd, 2),
    totalCommissionCostUsd: round(totalCommissionCostUsd, 2),
    totalTradingCostsUsd: round(
      totalSpreadCostUsd + totalSlippageCostUsd + totalCommissionCostUsd,
      2,
    ),
    sampleAdequate: totalTrades >= MIN_OVERALL_SAMPLE,
    minimumSampleRequired: MIN_OVERALL_SAMPLE,
  };
}

function summarizeSubgroup(
  key: string,
  label: string,
  trades: SignalReplayTrade[],
  initialBalanceUsd: number,
  note?: string,
): SubgroupMetricRow {
  const n = trades.length;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netPnl = 0;
  let sumR = 0;

  let eq = initialBalanceUsd;
  let peak = initialBalanceUsd;
  let maxDdPct = 0;

  for (const t of trades) {
    netPnl += t.netPnlUsd;
    sumR += t.rMultipleNet;
    if (t.outcome === "win") {
      wins++;
      grossProfit += Math.max(0, t.netPnlUsd);
    } else if (t.outcome === "loss") {
      losses++;
      grossLoss += Math.abs(Math.min(0, t.netPnlUsd));
    } else {
      breakeven++;
    }
    eq += t.netPnlUsd;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  const sampleAdequate = n >= MIN_SUBGROUP_SAMPLE;
  return {
    key,
    label,
    trades: n,
    wins,
    losses,
    breakeven,
    winRatePct: n > 0 ? round((wins / n) * 100, 1) : null,
    avgR: n > 0 ? round(sumR / n, 3) : null,
    expectancyR: n > 0 ? round(sumR / n, 3) : null,
    profitFactor: grossLoss > 1e-9 ? round(grossProfit / grossLoss, 2) : null,
    netPnlUsd: round(netPnl, 2),
    maxDrawdownPct: round(maxDdPct, 2),
    sampleAdequate,
    minimumSampleRequired: MIN_SUBGROUP_SAMPLE,
    note: sampleAdequate
      ? note
      : `${note ? `${note} · ` : ""}Low sample (n=${n} < ${MIN_SUBGROUP_SAMPLE}) — not statistically conclusive`,
  };
}

function groupByKey<T>(
  items: T[],
  keyFn: (item: T) => { key: string; label: string; note?: string },
): Map<string, { label: string; note?: string; items: T[] }> {
  const map = new Map<string, { label: string; note?: string; items: T[] }>();
  for (const item of items) {
    const { key, label, note } = keyFn(item);
    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      map.set(key, { label, note, items: [item] });
    }
  }
  return map;
}

function confidenceBucketOf(score: number): { key: string; label: string } {
  if (score >= 90) return { key: "90-100", label: "90–100 (Uncalibrated Score)" };
  if (score >= 75) return { key: "75-89", label: "75–89 (Uncalibrated Score)" };
  if (score >= 60) return { key: "60-74", label: "60–74 (Uncalibrated Score)" };
  if (score >= 40) return { key: "40-59", label: "40–59 (Uncalibrated Score)" };
  return { key: "0-39", label: "0–39 (Uncalibrated Score)" };
}

function probabilityBucketOf(prob: number): { key: string; label: string } {
  const pct = prob * 100;
  if (pct >= 65) return { key: "65%+", label: "65%+ Calibrated Prob" };
  if (pct >= 55) return { key: "55-64%", label: "55–64% Calibrated Prob" };
  if (pct >= 45) return { key: "45-54%", label: "45–54% Calibrated Prob" };
  return { key: "<45%", label: "<45% Calibrated Prob" };
}

function sessionBucketUtc(ts: number): { key: string; label: string } {
  const h = new Date(ts).getUTCHours();
  if (h >= 0 && h < 7) return { key: "asia_00_07", label: "00:00–07:00 UTC (Asia)" };
  if (h >= 7 && h < 13) return { key: "london_07_13", label: "07:00–13:00 UTC (London)" };
  if (h >= 13 && h < 17) return { key: "overlap_13_17", label: "13:00–17:00 UTC (London/NY)" };
  if (h >= 17 && h < 21) return { key: "ny_17_21", label: "17:00–21:00 UTC (New York)" };
  return { key: "rollover_21_24", label: "21:00–24:00 UTC (Rollover/Sydney)" };
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function computeSignalBreakdowns(
  trades: SignalReplayTrade[],
  initialBalanceUsd: number,
) {
  const toRows = (
    grouped: Map<string, { label: string; note?: string; items: SignalReplayTrade[] }>,
  ): SubgroupMetricRow[] =>
    [...grouped.entries()].map(([key, g]) =>
      summarizeSubgroup(key, g.label, g.items, initialBalanceUsd, g.note),
    );

  const byGradeOrder: SignalReplayGrade[] = ["A", "B", "C", "D"];
  const byGradeMap = groupByKey(trades, (t) => ({
    key: t.grade,
    label: `Grade ${t.grade}`,
  }));
  const byGrade = byGradeOrder
    .filter((g) => byGradeMap.has(g))
    .map((g) => {
      const entry = byGradeMap.get(g)!;
      return summarizeSubgroup(g, entry.label, entry.items, initialBalanceUsd);
    });

  const byDirection = (["buy", "sell"] as const)
    .map((dir) => {
      const subset = trades.filter((t) => t.direction === dir);
      return summarizeSubgroup(dir, dir.toUpperCase(), subset, initialBalanceUsd);
    })
    .filter((row) => row.trades > 0);

  const byConfidenceBucket = toRows(
    groupByKey(trades, (t) => {
      const b = confidenceBucketOf(t.qualityScore);
      return { ...b, note: "Signal quality score (uncalibrated)" };
    }),
  );

  const calibratedTrades = trades.filter(
    (t) => t.calibratedProb != null && Number.isFinite(t.calibratedProb),
  );
  const byProbabilityBucket = toRows(
    groupByKey(calibratedTrades, (t) => probabilityBucketOf(t.calibratedProb as number)),
  );

  const byMtfAlignment = toRows(
    groupByKey(trades, (t) => ({
      key: t.mtfState || "unavailable",
      label: (t.mtfState || "unavailable").replace(/_/g, " "),
    })),
  );

  const byRegime = toRows(
    groupByKey(trades, (t) => ({
      key: t.regime || "unknown",
      label: (t.regime || "unknown").replace(/_/g, " "),
    })),
  );

  const byEventRisk = toRows(
    groupByKey(trades, (t) => ({
      key: t.eventRiskCondition,
      label:
        t.eventRiskCondition === "unavailable_historical"
          ? "Event Risk Unavailable Historically"
          : t.eventRiskCondition.replace(/_/g, " "),
    })),
  );

  const byTimeOfDay = toRows(groupByKey(trades, (t) => sessionBucketUtc(t.signalTs)));

  const byWeekday = toRows(
    groupByKey(trades, (t) => {
      const wd = new Date(t.signalTs).getUTCDay();
      return { key: String(wd), label: WEEKDAY_NAMES[wd] ?? "Unknown" };
    }),
  ).sort((a, b) => Number(a.key) - Number(b.key));

  return {
    byGrade,
    byDirection,
    byConfidenceBucket,
    byProbabilityBucket,
    byMtfAlignment,
    byRegime,
    byEventRisk,
    byTimeOfDay,
    byWeekday,
  };
}

export function computeGradeOrderingDiagnostics(
  byGrade: SubgroupMetricRow[],
): GradeOrderingDiagnostics {
  const order: SignalReplayGrade[] = ["A", "B", "C", "D"];
  const map = new Map<string, SubgroupMetricRow>();
  for (const row of byGrade) map.set(row.key, row);

  const present = order
    .map((g) => map.get(g))
    .filter((r): r is SubgroupMetricRow => Boolean(r && r.trades > 0));
  const gradeARow = map.get("A");
  const gradeACount = gradeARow?.trades ?? 0;
  const totalTrades = present.reduce((s, r) => s + r.trades, 0);
  const sampleTooSmall = totalTrades < MIN_OVERALL_SAMPLE || gradeACount < 5;

  const summaryParts = present.map(
    (r) =>
      `${r.key}: n=${r.trades}, exp=${r.expectancyR != null ? `${r.expectancyR >= 0 ? "+" : ""}${r.expectancyR.toFixed(2)}R` : "n/a"}, win=${r.winRatePct != null ? `${r.winRatePct}%` : "n/a"}`,
  );

  if (present.length === 0) {
    return {
      monotonic: true,
      invertedHighConfidence: false,
      auditBanner: null,
      warning: null,
      gradeACount: 0,
      sampleTooSmall: true,
      detail: "No executed trades to evaluate grade ranking.",
    };
  }

  // High-confidence inversion audit: D or C exceeds A on n >= 30
  const gradeCRow = map.get("C");
  const gradeDRow = map.get("D");
  let invertedHighConfidence = false;
  let highConfDetail: string | null = null;
  if (gradeARow && gradeARow.expectancyR != null) {
    for (const lowerRow of [gradeDRow, gradeCRow]) {
      if (
        lowerRow &&
        lowerRow.trades > 0 &&
        lowerRow.expectancyR != null &&
        lowerRow.expectancyR > gradeARow.expectancyR + 0.01 &&
        (totalTrades >= 30 || gradeARow.trades >= 30 || lowerRow.trades >= 30)
      ) {
        invertedHighConfidence = true;
        highConfDetail = `Grade ${lowerRow.key} (${lowerRow.expectancyR >= 0 ? "+" : ""}${lowerRow.expectancyR.toFixed(2)}R, n=${lowerRow.trades}) outperformed Grade A (${gradeARow.expectancyR >= 0 ? "+" : ""}${gradeARow.expectancyR.toFixed(2)}R, n=${gradeARow.trades}) on n=${totalTrades}`;
        break;
      }
    }
  }

  let invertedPair: string | null = highConfDetail;
  if (!invertedPair) {
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const hi = present[i];
        const lo = present[j];
        if (
          hi.expectancyR != null &&
          lo.expectancyR != null &&
          lo.expectancyR > hi.expectancyR + 0.02
        ) {
          invertedPair = `Grade ${lo.key} (${lo.expectancyR >= 0 ? "+" : ""}${lo.expectancyR.toFixed(2)}R, n=${lo.trades}) outperformed Grade ${hi.key} (${hi.expectancyR >= 0 ? "+" : ""}${hi.expectancyR.toFixed(2)}R, n=${hi.trades})`;
          break;
        }
      }
      if (invertedPair) break;
    }
  }

  if (invertedHighConfidence) {
    return {
      monotonic: false,
      invertedHighConfidence: true,
      auditBanner: "grade ordering inverted — do not trust grades",
      warning: "grade ordering inverted — do not trust grades",
      gradeACount,
      sampleTooSmall,
      detail: `${invertedPair}. Breakdown: ${summaryParts.join(" | ")}.`,
    };
  }

  if (invertedPair) {
    return {
      monotonic: false,
      invertedHighConfidence: false,
      auditBanner: "Grades do not rank quality in this sample.",
      warning: "Grades do not rank quality in this sample.",
      gradeACount,
      sampleTooSmall,
      detail: `${invertedPair}. Breakdown: ${summaryParts.join(" | ")}.`,
    };
  }

  if (gradeACount === 0 && present.length >= 1) {
    return {
      monotonic: false,
      invertedHighConfidence: false,
      auditBanner: "Grades do not rank quality in this sample.",
      warning: "Grades do not rank quality in this sample.",
      gradeACount: 0,
      sampleTooSmall: true,
      detail: `Grade A sample is 0 in this window. Breakdown: ${summaryParts.join(" | ")}.`,
    };
  }

  return {
    monotonic: true,
    invertedHighConfidence: false,
    auditBanner: null,
    warning: null,
    gradeACount,
    sampleTooSmall,
    detail: `Observed grade ordering is non-inverted (${summaryParts.join(" | ")})${sampleTooSmall ? " — sample size remains small." : "."}`,
  };
}

export const CANONICAL_18_RESEARCH_GATES: ReadonlyArray<{
  id: string;
  defaultNote: string;
}> = [
  { id: "exact_timeframe_match", defaultNote: "Requested timeframe candle history matched." },
  { id: "critical_data_available", defaultNote: "Quote, candle history, and signal analysis available." },
  { id: "quote_freshness", defaultNote: "Quote freshness & session open check." },
  { id: "quote_verification", defaultNote: "Multi-source quote verification check." },
  { id: "spread_acceptable", defaultNote: "Spread below asset-class threshold (modeled spread in historical replay)." },
  { id: "event_risk_calendar", defaultNote: "Historical economic calendar availability check." },
  { id: "event_risk_gate", defaultNote: "High-impact scheduled event proximity gate." },
  { id: "directional_setup", defaultNote: "Directional BUY/SELL setup required." },
  { id: "grade_qualification", defaultNote: "Signal grade must be A or B." },
  { id: "regime_suitability", defaultNote: "Strategy must match current market regime." },
  { id: "mtf_availability", defaultNote: "Causal multi-timeframe context availability." },
  { id: "mtf_alignment_state", defaultNote: "Rejects conflicting or unvalidated counter-trend MTF alignment." },
  { id: "mtf_alignment_score", defaultNote: "MTF alignment score must meet minimum threshold." },
  { id: "historical_oos_evidence", defaultNote: "Historical out-of-sample evidence availability." },
  { id: "oos_sample_size", defaultNote: "OOS sample size adequacy check." },
  { id: "oos_net_expectancy", defaultNote: "Positive net expectancy (edgeR) requirement." },
  { id: "stop_and_target_valid", defaultNote: "Valid stop-loss and take-profit geometry." },
  { id: "net_risk_reward", defaultNote: "Net risk/reward ratio after modeled trading costs." },
];

export function computeSignalAccuracy(
  decisions: SignalReplayDecisionRecord[],
  trades: SignalReplayTrade[],
  opts?: {
    enforceOriginalGates?: boolean;
    excludedUnreproducibleGates?: string[];
    unavailableDataPolicy?: "mark_incomplete_continue" | "strict_block";
  },
): SignalAccuracyMetrics {
  const gatesEnforced = opts?.enforceOriginalGates !== false;
  const excludedUnreproducibleGates = opts?.excludedUnreproducibleGates ?? [];
  const unavailableDataPolicy = opts?.unavailableDataPolicy ?? "mark_incomplete_continue";
  const excludedSet = new Set(excludedUnreproducibleGates);
  const parityStatus: SignalAccuracyMetrics["parityStatus"] = !gatesEnforced
    ? "ungated"
    : excludedUnreproducibleGates.length > 0
      ? "partial_parity"
      : "full_parity";

  const counts = {
    BUY: 0,
    SELL: 0,
    WAIT: 0,
    NO_TRADE: 0,
    REJECTED: 0,
    BLOCKED_BY_GATE: 0,
  };

  let tpFirst = 0;
  let slFirst = 0;
  let expired = 0;
  let actionableOutcomesTotal = 0;

  let waitTotal = 0;
  let waitOpportunityCount = 0;

  let h5Hits = 0;
  let h5Total = 0;
  let h10Hits = 0;
  let h10Total = 0;
  let h20Hits = 0;
  let h20Total = 0;

  let directionalCandidates = 0;
  let gateBlockedNoTradeCount = 0;
  let gateDowngradedWatchlistCount = 0;
  let configOrSlotRejectedCount = 0;
  let strictWouldBlockCount = 0;

  const gateStats = new Map<
    string,
    {
      passedCount: number;
      rejectedCount: number;
      excludedCount: number;
      passedR: number[];
      blockedR: number[];
      reproducible: boolean;
      sampleReason: string;
      hasRejectionReason: boolean;
    }
  >();

  for (const g of CANONICAL_18_RESEARCH_GATES) {
    const isExcluded = excludedSet.has(g.id);
    gateStats.set(g.id, {
      passedCount: 0,
      rejectedCount: 0,
      excludedCount: 0,
      passedR: [],
      blockedR: [],
      reproducible: !isExcluded,
      sampleReason: isExcluded
        ? "Excluded from partial-parity replay — historical input unavailable (not counted as a rejection)."
        : g.defaultNote,
      hasRejectionReason: false,
    });
  }

  const estimateCandidateCounterfactualR = (d: SignalReplayDecisionRecord): number | null => {
    const fh = d.forwardHorizons;
    if (!fh) return null;
    const sign = d.rawDirection === "buy" ? 1 : d.rawDirection === "sell" ? -1 : 0;
    if (sign === 0) return null;
    if (fh.simulatedTpBeforeSl === "tp") {
      return d.netRr != null && Number.isFinite(d.netRr) && d.netRr > 0 ? d.netRr : 1.5;
    }
    if (fh.simulatedTpBeforeSl === "sl" || fh.simulatedTpBeforeSl === "ambiguous_sl") {
      return -1.0;
    }
    if (
      fh.simulatedTpBeforeSl === "expired" &&
      d.entryPlanned != null &&
      d.stopLossPlanned != null &&
      fh.bars20ReturnPct != null
    ) {
      const risk = Math.abs(d.entryPlanned - d.stopLossPlanned);
      if (risk > 0) {
        const move = sign * (fh.bars20ReturnPct / 100) * d.entryPlanned;
        return Math.max(-1.5, Math.min(2.5, move / risk));
      }
    }
    return null;
  };

  for (const d of decisions) {
    counts[d.outcome]++;
    const isDirectionalCandidate =
      d.rawDirection !== "neutral" && Boolean(d.setup) && d.setup !== "directional_bias";
    if (isDirectionalCandidate) {
      directionalCandidates++;
      if (d.outcome === "BLOCKED_BY_GATE") {
        gateBlockedNoTradeCount++;
      } else if (d.outcome === "WAIT") {
        gateDowngradedWatchlistCount++;
      } else if (d.outcome === "REJECTED") {
        configOrSlotRejectedCount++;
      }

      if (d.strictLiveVerdict !== "TRADE") strictWouldBlockCount++;
      const cfR = estimateCandidateCounterfactualR(d);

      const checksByGate = new Map(d.gateChecks.map((gc) => [gc.gate, gc]));
      for (const g of CANONICAL_18_RESEARCH_GATES) {
        const stat = gateStats.get(g.id)!;
        const gc = checksByGate.get(g.id);
        const isUnreproExcluded =
          unavailableDataPolicy !== "strict_block" &&
          (excludedSet.has(g.id) || (gc != null && !gc.reproducibleHistorically));

        if (isUnreproExcluded) {
          stat.reproducible = false;
          stat.excludedCount++;
          stat.sampleReason =
            "Excluded from partial-parity replay — historical input unavailable (0 rejections counted).";
        } else if (gc) {
          if (gc.passed) {
            stat.passedCount++;
            if (cfR != null) stat.passedR.push(cfR);
          } else {
            stat.rejectedCount++;
            if (cfR != null) stat.blockedR.push(cfR);
            if (!stat.hasRejectionReason) {
              stat.sampleReason = gc.detail;
              stat.hasRejectionReason = true;
            }
          }
        } else {
          // Gate not emitted on this bar (treat as passed unless excluded)
          stat.passedCount++;
          if (cfR != null) stat.passedR.push(cfR);
        }
      }
    }

    const fh = d.forwardHorizons;
    if (d.outcome === "BUY" || d.outcome === "SELL") {
      if (fh?.simulatedTpBeforeSl) {
        actionableOutcomesTotal++;
        if (fh.simulatedTpBeforeSl === "tp") tpFirst++;
        else if (fh.simulatedTpBeforeSl === "sl" || fh.simulatedTpBeforeSl === "ambiguous_sl") {
          slFirst++;
        } else if (fh.simulatedTpBeforeSl === "expired") {
          expired++;
        }
      }
      if (fh?.bars5DirectionalHit != null) {
        h5Total++;
        if (fh.bars5DirectionalHit) h5Hits++;
      }
      if (fh?.bars10DirectionalHit != null) {
        h10Total++;
        if (fh.bars10DirectionalHit) h10Hits++;
      }
      if (fh?.bars20DirectionalHit != null) {
        h20Total++;
        if (fh.bars20DirectionalHit) h20Hits++;
      }
    } else if (d.outcome === "WAIT") {
      waitTotal++;
      if (fh?.waitMissedValidOpportunity) waitOpportunityCount++;
    }
  }

  const actionableSignals = counts.BUY + counts.SELL;
  const totalGateFilteredCount = gateBlockedNoTradeCount + gateDowngradedWatchlistCount;
  const gateOrderIndex = new Map(CANONICAL_18_RESEARCH_GATES.map((g, i) => [g.id, i]));

  const perGateRejections: PerGateRejectionRow[] = CANONICAL_18_RESEARCH_GATES.map((g) => {
    const stat = gateStats.get(g.id)!;
    const isExcluded = !stat.reproducible && stat.excludedCount > 0;
    const status: PerGateRejectionRow["status"] = isExcluded
      ? "excluded_unreproducible"
      : gatesEnforced
        ? "enforced"
        : "shadow_gates_off";
    const effectiveRejected = isExcluded ? 0 : stat.rejectedCount;
    const blockRatePct =
      !isExcluded && directionalCandidates > 0
        ? round((effectiveRejected / directionalCandidates) * 100, 1)
        : 0;
    const passedExp =
      stat.passedR.length > 0
        ? round(stat.passedR.reduce((s, v) => s + v, 0) / stat.passedR.length, 3)
        : null;
    const blockedExp =
      stat.blockedR.length > 0
        ? round(stat.blockedR.reduce((s, v) => s + v, 0) / stat.blockedR.length, 3)
        : null;
    const benefitR =
      passedExp != null && blockedExp != null ? round(passedExp - blockedExp, 3) : null;
    let advisoryOnly = false;
    let advisoryReason: string | null = null;
    if (!isExcluded) {
      if (directionalCandidates >= 10 && blockRatePct > 90) {
        advisoryOnly = true;
        advisoryReason = `Blocks ${blockRatePct}% of directional candidates (>90% threshold) — advisory only`;
      } else if (
        stat.passedR.length >= 5 &&
        stat.blockedR.length >= 5 &&
        benefitR != null &&
        benefitR <= 0
      ) {
        advisoryOnly = true;
        advisoryReason = `No positive expectancy benefit (passed ${passedExp?.toFixed(2)}R vs blocked ${blockedExp?.toFixed(2)}R) — advisory only`;
      }
    }
    return {
      gate: g.id,
      count: effectiveRejected,
      passedCount: isExcluded ? 0 : stat.passedCount,
      rejectedCount: effectiveRejected,
      excludedCount: stat.excludedCount,
      pctOfCandidates: blockRatePct,
      reproducible: !isExcluded,
      status,
      sampleReason:
        !isExcluded && effectiveRejected === 0 && directionalCandidates > 0
          ? `Passed on all ${stat.passedCount}/${directionalCandidates} candidate(s) (0 rejections).`
          : stat.sampleReason,
      measuredEffect: {
        passedResolved: stat.passedR.length,
        passedExpectancyR: passedExp,
        blockedResolved: stat.blockedR.length,
        blockedExpectancyR: blockedExp,
        benefitR,
        blockRatePct,
        advisoryOnly,
        advisoryReason,
      },
    };
  }).sort((a, b) => {
    // Excluded gates at the bottom; otherwise highest rejections first, then canonical order
    const aExcl = a.status === "excluded_unreproducible" ? 1 : 0;
    const bExcl = b.status === "excluded_unreproducible" ? 1 : 0;
    if (aExcl !== bExcl) return aExcl - bExcl;
    if (b.rejectedCount !== a.rejectedCount) return b.rejectedCount - a.rejectedCount;
    return (gateOrderIndex.get(a.gate) ?? 99) - (gateOrderIndex.get(b.gate) ?? 99);
  });

  const avgMfeR =
    trades.length > 0
      ? round(trades.reduce((s, t) => s + t.mfeR, 0) / trades.length, 2)
      : null;
  const avgMaeR =
    trades.length > 0
      ? round(trades.reduce((s, t) => s + t.maeR, 0) / trades.length, 2)
      : null;

  const signalOutcomeUniverseNote =
    `TP/SL/Expired % is measured across all ${actionableOutcomesTotal} actionable signal bar(s) (raw planned entry/SL/TP forward horizon), independent of position-slot caps; ${trades.length} trade(s) were executed under portfolio constraints.`;

  return {
    totalBarsEvaluated: decisions.length,
    totalDecisions: decisions.length,
    counts,
    directionalCandidates,
    actionableSignals,
    actionableEvaluatedCount: actionableOutcomesTotal,
    gateBlockedNoTradeCount,
    gateDowngradedWatchlistCount,
    configOrSlotRejectedCount,
    executedTrades: trades.length,
    signalOutcomeUniverseNote,
    gatesEnforced,
    parityStatus,
    excludedUnreproducibleGates,
    tpBeforeSlPct:
      actionableOutcomesTotal > 0 ? round((tpFirst / actionableOutcomesTotal) * 100, 1) : null,
    slBeforeTpPct:
      actionableOutcomesTotal > 0 ? round((slFirst / actionableOutcomesTotal) * 100, 1) : null,
    expiredPct:
      actionableOutcomesTotal > 0 ? round((expired / actionableOutcomesTotal) * 100, 1) : null,
    gateRejectedPct:
      gatesEnforced && directionalCandidates > 0
        ? round((totalGateFilteredCount / directionalCandidates) * 100, 1)
        : null,
    gateBlockedNoTradePct:
      gatesEnforced && directionalCandidates > 0
        ? round((gateBlockedNoTradeCount / directionalCandidates) * 100, 1)
        : null,
    gateDowngradedWatchlistPct:
      gatesEnforced && directionalCandidates > 0
        ? round((gateDowngradedWatchlistCount / directionalCandidates) * 100, 1)
        : null,
    wouldBeGateBlockedPct:
      directionalCandidates > 0
        ? round((strictWouldBlockCount / directionalCandidates) * 100, 1)
        : null,
    configFilteredPct:
      directionalCandidates > 0
        ? round((configOrSlotRejectedCount / directionalCandidates) * 100, 1)
        : null,
    perGateRejections,
    waitDecisionsWithOpportunityPct:
      waitTotal > 0 ? round((waitOpportunityCount / waitTotal) * 100, 1) : null,
    waitOpportunityCount,
    directionalAccuracy: {
      bars5Pct: h5Total > 0 ? round((h5Hits / h5Total) * 100, 1) : null,
      bars5Sample: h5Total,
      bars10Pct: h10Total > 0 ? round((h10Hits / h10Total) * 100, 1) : null,
      bars10Sample: h10Total,
      bars20Pct: h20Total > 0 ? round((h20Hits / h20Total) * 100, 1) : null,
      bars20Sample: h20Total,
    },
    avgMfeR,
    avgMaeR,
    sampleAdequate: actionableSignals >= MIN_OVERALL_SAMPLE,
  };
}

export function computeMonthlyReturns(
  trades: SignalReplayTrade[],
  initialBalanceUsd: number,
): MonthlyReturnPoint[] {
  const byMonth = new Map<string, { pnl: number; trades: number; startBalance: number }>();
  let runningBalance = initialBalanceUsd;
  for (const t of trades) {
    const month = t.exitTimestamp.slice(0, 7);
    const cur = byMonth.get(month);
    if (cur) {
      cur.pnl += t.netPnlUsd;
      cur.trades++;
    } else {
      byMonth.set(month, {
        pnl: t.netPnlUsd,
        trades: 1,
        startBalance: Math.max(1, runningBalance),
      });
    }
    runningBalance += t.netPnlUsd;
  }

  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({
      month,
      returnPct: round((v.pnl / v.startBalance) * 100, 2),
      netPnlUsd: round(v.pnl, 2),
      trades: v.trades,
    }));
}

export function computeRDistribution(trades: SignalReplayTrade[]): RDistributionBin[] {
  const bins: RDistributionBin[] = [
    { label: "< -1.5R", minR: -Infinity, maxR: -1.5, count: 0 },
    { label: "-1.5 to -1.0R", minR: -1.5, maxR: -1.0, count: 0 },
    { label: "-1.0 to -0.5R", minR: -1.0, maxR: -0.5, count: 0 },
    { label: "-0.5 to 0R", minR: -0.5, maxR: 0, count: 0 },
    { label: "0 to +0.5R", minR: 0, maxR: 0.5, count: 0 },
    { label: "+0.5 to +1.0R", minR: 0.5, maxR: 1.0, count: 0 },
    { label: "+1.0 to +2.0R", minR: 1.0, maxR: 2.0, count: 0 },
    { label: "+2.0R+", minR: 2.0, maxR: Infinity, count: 0 },
  ];
  for (const t of trades) {
    const r = t.rMultipleNet;
    const hit = bins.find((b) => r >= b.minR && r < b.maxR) ?? bins[bins.length - 1];
    hit.count++;
  }
  return bins;
}

function summarizePartition(
  label: string,
  barsSlice: CandleBar[],
  tradesSlice: SignalReplayTrade[],
  initialBalanceUsd: number,
): PartitionMetricsSummary {
  if (barsSlice.length === 0) {
    return {
      label,
      startDate: null,
      endDate: null,
      bars: 0,
      trades: 0,
      wins: 0,
      losses: 0,
      winRatePct: null,
      netPnlUsd: 0,
      netReturnPct: 0,
      profitFactor: null,
      expectancyR: null,
      maxDrawdownPct: 0,
      sampleAdequate: false,
      status: "unavailable",
      note: "Insufficient bars to create this chronological partition.",
    };
  }

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netPnl = 0;
  let sumR = 0;
  let eq = initialBalanceUsd;
  let peak = initialBalanceUsd;
  let maxDdPct = 0;

  for (const t of tradesSlice) {
    netPnl += t.netPnlUsd;
    sumR += t.rMultipleNet;
    if (t.outcome === "win") {
      wins++;
      grossProfit += Math.max(0, t.netPnlUsd);
    } else if (t.outcome === "loss") {
      losses++;
      grossLoss += Math.abs(Math.min(0, t.netPnlUsd));
    }
    eq += t.netPnlUsd;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  const n = tradesSlice.length;
  const sampleAdequate = n >= 10;
  const firstBar = barsSlice[0];
  const lastBar = barsSlice[barsSlice.length - 1];

  return {
    label,
    startDate: new Date(firstBar.ts ?? Date.parse(firstBar.date)).toISOString().slice(0, 10),
    endDate: new Date(lastBar.ts ?? Date.parse(lastBar.date)).toISOString().slice(0, 10),
    bars: barsSlice.length,
    trades: n,
    wins,
    losses,
    winRatePct: n > 0 ? round((wins / n) * 100, 1) : null,
    netPnlUsd: round(netPnl, 2),
    netReturnPct: initialBalanceUsd > 0 ? round((netPnl / initialBalanceUsd) * 100, 2) : 0,
    profitFactor: grossLoss > 1e-9 ? round(grossProfit / grossLoss, 2) : null,
    expectancyR: n > 0 ? round(sumR / n, 3) : null,
    maxDrawdownPct: round(maxDdPct, 2),
    sampleAdequate,
    status: n === 0 ? "unavailable" : sampleAdequate ? "available" : "insufficient_sample",
    note:
      n === 0
        ? "No trades executed in this chronological window."
        : sampleAdequate
          ? undefined
          : `Small out-of-sample count (n=${n} < 10) — treat cautiously.`,
  };
}

/**
 * Computes strictly chronological Train (60%) / Validation (20%) / Out-of-Sample Test (20%) splits
 * plus expanding-window Walk-Forward folds where calibration is fit ONLY on past resolved trades
 * (strictly exitTs < testStartTs) and evaluated ONLY on unseen future test trades.
 */
export function computeWalkForwardValidation(
  evalBars: CandleBar[],
  trades: SignalReplayTrade[],
  initialBalanceUsd: number,
): WalkForwardValidationReport {
  const warnings: string[] = [];
  const nBars = evalBars.length;

  // 1. Chronological 60 / 20 / 20 split (ZERO shuffling)
  const trainEndIdx = Math.floor(nBars * 0.6);
  const valEndIdx = Math.floor(nBars * 0.8);
  const trainBars = evalBars.slice(0, trainEndIdx);
  const valBars = evalBars.slice(trainEndIdx, valEndIdx);
  const oosBars = evalBars.slice(valEndIdx);

  const trainEndTs =
    trainBars.length > 0
      ? (trainBars[trainBars.length - 1].ts ?? Date.parse(trainBars[trainBars.length - 1].date))
      : 0;
  const valEndTs =
    valBars.length > 0
      ? (valBars[valBars.length - 1].ts ?? Date.parse(valBars[valBars.length - 1].date))
      : trainEndTs;

  // Strictly assign trades by entry timestamp (and purge overlapping trades from training if needed)
  const trainTrades = trades.filter((t) => t.exitTs <= trainEndTs);
  const valTrades = trades.filter((t) => t.entryTs > trainEndTs && t.exitTs <= valEndTs);
  const oosTrades = trades.filter((t) => t.entryTs > valEndTs);

  const training = summarizePartition("Training / Development (60%)", trainBars, trainTrades, initialBalanceUsd);
  const validation = summarizePartition("Validation (20%)", valBars, valTrades, initialBalanceUsd);
  const outOfSampleTest = summarizePartition("Out-of-Sample Test (20%)", oosBars, oosTrades, initialBalanceUsd);

  // 2. Expanding-window chronological walk-forward folds (up to 4 independent unseen OOS windows)
  const walkForwardFolds: WalkForwardFoldSummary[] = [];
  const aggregatedOosTrades: SignalReplayTrade[] = [];
  const aggregatedOosBars: CandleBar[] = [];

  if (nBars >= 60) {
    const numFolds = nBars >= 200 ? 4 : nBars >= 120 ? 3 : 2;
    const initialTrainBars = Math.floor(nBars * 0.45);
    const remainingBars = nBars - initialTrainBars;
    const foldStep = Math.max(10, Math.floor(remainingBars / numFolds));

    for (let f = 0; f < numFolds; f++) {
      const fTrainEnd = initialTrainBars + f * foldStep;
      const fTestStart = fTrainEnd;
      const fTestEnd = f === numFolds - 1 ? nBars : Math.min(nBars, fTestStart + foldStep);
      if (fTestStart >= nBars || fTestEnd <= fTestStart) break;

      const fTrainSlice = evalBars.slice(0, fTrainEnd);
      const fTestSlice = evalBars.slice(fTestStart, fTestEnd);
      if (!fTrainSlice.length || !fTestSlice.length) continue;

      const fTrainStartTs = fTrainSlice[0].ts ?? Date.parse(fTrainSlice[0].date);
      const fTrainEndTs =
        fTrainSlice[fTrainSlice.length - 1].ts ??
        Date.parse(fTrainSlice[fTrainSlice.length - 1].date);
      const fTestStartTs = fTestSlice[0].ts ?? Date.parse(fTestSlice[0].date);
      const fTestEndTs =
        fTestSlice[fTestSlice.length - 1].ts ??
        Date.parse(fTestSlice[fTestSlice.length - 1].date);

      // Strictly causal separation: training trades MUST have exited BEFORE testStartTs!
      const fTrainTrades = trades.filter((t) => t.exitTs < fTestStartTs);
      // Test trades MUST enter within [fTestStartTs, fTestEndTs]
      const fTestTrades = trades.filter(
        (t) => t.entryTs >= fTestStartTs && t.entryTs <= fTestEndTs,
      );

      aggregatedOosBars.push(...fTestSlice);
      aggregatedOosTrades.push(...fTestTrades);

      // Strictly causal calibration fit ONLY on fTrainTrades, evaluated ONLY on fTestTrades
      let calibrationMethod: "isotonic" | "logistic" | "none" = "none";
      let calibrationBrierOos: number | null = null;
      if (fTrainTrades.length >= 12 && fTestTrades.length >= 3) {
        const trainPairs = fTrainTrades.map((t) => ({
          score: Math.max(0.05, Math.min(0.95, t.qualityScore / 100)),
          label: t.outcome === "win" ? (1 as const) : (0 as const),
          ts: t.exitTs,
        }));
        const iso = fitIsotonicCalibrator(trainPairs);
        const log = fitLogisticCalibrator(trainPairs);
        const testPairs = fTestTrades.map((t) => ({
          score: Math.max(0.05, Math.min(0.95, t.qualityScore / 100)),
          label: t.outcome === "win" ? (1 as const) : (0 as const),
        }));
        const isoPreds = testPairs.map((p) => ({
          prob: predictIsotonic(iso, p.score),
          label: p.label,
        }));
        const logPreds = testPairs.map((p) => ({
          prob: predictLogistic(log, p.score),
          label: p.label,
        }));
        const isoBrier = computeBrierScore(isoPreds);
        const logBrier = computeBrierScore(logPreds);
        if (isoBrier <= logBrier) {
          calibrationMethod = "isotonic";
          calibrationBrierOos = round(isoBrier, 4);
        } else {
          calibrationMethod = "logistic";
          calibrationBrierOos = round(logBrier, 4);
        }
      }

      const part = summarizePartition(`Fold ${f + 1}`, fTestSlice, fTestTrades, initialBalanceUsd);
      walkForwardFolds.push({
        fold: f + 1,
        trainStart: new Date(fTrainStartTs).toISOString().slice(0, 10),
        trainEnd: new Date(fTrainEndTs).toISOString().slice(0, 10),
        testStart: new Date(fTestStartTs).toISOString().slice(0, 10),
        testEnd: new Date(fTestEndTs).toISOString().slice(0, 10),
        trainBars: fTrainSlice.length,
        testBars: fTestSlice.length,
        trainTrades: fTrainTrades.length,
        testTrades: part.trades,
        testWins: part.wins,
        testLosses: part.losses,
        testWinRatePct: part.winRatePct,
        testNetPnlUsd: part.netPnlUsd,
        testExpectancyR: part.expectancyR,
        testProfitFactor: part.profitFactor,
        testMaxDrawdownPct: part.maxDrawdownPct,
        calibrationMethod,
        calibrationBrierOos,
        sampleAdequate: part.sampleAdequate,
      });
    }
  } else {
    warnings.push(
      `Walk-forward validation requires at least 60 evaluation candles (received ${nBars}).`,
    );
  }

  const aggregatedOos = summarizePartition(
    "Aggregated Chronological OOS",
    aggregatedOosBars,
    aggregatedOosTrades,
    initialBalanceUsd,
  );

  const OOS_MIN_SAMPLE_FOR_ROBUSTNESS = 30;
  let robustnessScorePct: number | null = null;
  let robustnessSuppressedReason: string | null = null;

  if (outOfSampleTest.trades < OOS_MIN_SAMPLE_FOR_ROBUSTNESS) {
    robustnessScorePct = null;
    robustnessSuppressedReason = `Insufficient OOS sample (n = ${outOfSampleTest.trades} < ${OOS_MIN_SAMPLE_FOR_ROBUSTNESS}) — robustness score suppressed.`;
  } else if (
    training.expectancyR != null &&
    outOfSampleTest.expectancyR != null &&
    Math.abs(training.expectancyR) > 1e-6
  ) {
    const ratio =
      training.expectancyR > 0
        ? (outOfSampleTest.expectancyR / training.expectancyR) * 100
        : outOfSampleTest.expectancyR > 0
          ? 100
          : 0;
    robustnessScorePct = round(Math.max(0, Math.min(100, ratio)), 1);
  } else {
    robustnessScorePct = null;
    robustnessSuppressedReason =
      "Training expectancy is near zero — robustness ratio not defined.";
  }

  if (outOfSampleTest.trades < OOS_MIN_SAMPLE_FOR_ROBUSTNESS) {
    warnings.push(
      `Out-of-sample chronological split has only n=${outOfSampleTest.trades} trade(s) (minimum ${OOS_MIN_SAMPLE_FOR_ROBUSTNESS} required for robustness scoring) — robustness % suppressed.`,
    );
  }

  return {
    chronologicalSplits: {
      training,
      validation,
      outOfSampleTest,
    },
    walkForwardFolds,
    independentTestWindows: walkForwardFolds.length,
    aggregatedOos,
    strategyParametersRefit: false,
    oosMinSampleForRobustness: OOS_MIN_SAMPLE_FOR_ROBUSTNESS,
    robustnessScorePct,
    robustnessSuppressedReason,
    calibrationUsedFutureData: false,
    shufflingUsed: false,
    warnings,
  };
}
