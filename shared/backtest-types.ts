/**
 * Shared TypeScript types for the Genuine AI Agent / Signal Engine Historical Backtesting System.
 * Used identically by backend replay/analytics engines, persistence layer, API routes, and frontend UI.
 */

export const SIGNAL_REPLAY_ENGINE_VERSION = "v1.0.0-signal-engine-replay";

export type SignalReplayMode = "signal_engine_replay" | "ai_agent_replay";

export type SignalReplayTimeframe = "15m" | "30m" | "1h" | "4h" | "1d";

export type SignalReplayGrade = "A" | "B" | "C" | "D";

export type SignalReplayDirectionFilter = "both" | "buy" | "sell";

export type SignalReplaySpreadModel = "market_default" | "fixed_bps" | "atr_scaled";

export type SignalReplayEntryPolicy =
  | "next_bar_open"
  | "next_bar_open_plus_delay"
  | "limit_at_signal_entry";

export type SignalReplayUnavailableDataPolicy =
  | "mark_incomplete_continue"
  | "strict_block";

export type SignalReplayExitManagement =
  | "signal_fixed_sl_tp"
  | "recommended_by_regime"
  | "partial_profit"
  | "breakeven_move"
  | "trailing_stop";

export type SignalReplayDecisionOutcome =
  | "BUY"
  | "SELL"
  | "WAIT"
  | "NO_TRADE"
  | "REJECTED"
  | "BLOCKED_BY_GATE";

export type Pattern5yBacktestFilter = "off" | "confirms_only" | "exclude_contradicts";

export interface SignalReplayConfig {
  mode: SignalReplayMode;
  symbol: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  timeframe: SignalReplayTimeframe;
  initialBalance: number;
  accountCurrency: "USD" | "EUR" | "GBP";
  riskPerTradePct: number;
  maxSimultaneousPositions: number;
  maxDailyTrades: number;
  spreadModel: SignalReplaySpreadModel;
  spreadBps: number;
  slippageBps: number;
  commissionPerLotUsd: number;
  feeBps: number;
  leverage: number;
  entryPolicy: SignalReplayEntryPolicy;
  gradesIncluded: SignalReplayGrade[];
  directionFilter: SignalReplayDirectionFilter;
  regimesIncluded: string[]; // empty = all regimes
  enforceOriginalGates: boolean;
  unavailableDataPolicy: SignalReplayUnavailableDataPolicy;
  exitManagement: SignalReplayExitManagement;
  maxHoldBars?: number | null;
  signalExpiryBars: number;
  minMtfAlignmentScore: number;
  minNetRr: number;
  allowValidatedCounterTrend: boolean;
  pattern5yFilter: Pattern5yBacktestFilter;
}

export interface HistoricalDataComponentStatus {
  available: boolean;
  source: string;
  coveragePct: number;
  note: string;
}

export interface MissingInputGateMapping {
  input: string;
  status: "unavailable" | "modeled" | "available";
  affectedGates: string[];
  note: string;
}

export interface HistoricalDataQualityReport {
  symbol: string;
  market: string;
  timeframe: SignalReplayTimeframe;
  dataSource: string;
  timezone: string;
  totalCandlesFetched: number;
  warmupCandles: number;
  evaluationCandles: number;
  requestedStartDate: string;
  requestedEndDate: string;
  actualStartDate: string | null;
  actualEndDate: string | null;
  requestedSpanDays: number;
  actualSpanDays: number;
  truncated: boolean;
  truncationReason: string | null;
  startTimestamp: string | null;
  endTimestamp: string | null;
  expectedCandlesInRange: number;
  missingCandlesCount: number;
  duplicateTimestampsCount: number;
  incompleteCandlesCount: number;
  ohlcAnomaliesCount: number;
  higherTimeframes: {
    middleTf: string;
    middleCompletedBars: number;
    higherTf: string;
    higherCompletedBars: number;
    causalResamplingOnly: boolean;
  };
  components: {
    priceCandles: HistoricalDataComponentStatus;
    causalMtf: HistoricalDataComponentStatus;
    causalRegime: HistoricalDataComponentStatus;
    historicalSpread: HistoricalDataComponentStatus;
    historicalNews: HistoricalDataComponentStatus;
    historicalCalendar: HistoricalDataComponentStatus;
    historicalSentiment: HistoricalDataComponentStatus;
    historicalAgentDecisions: HistoricalDataComponentStatus;
  };
  missingInputsDetail: MissingInputGateMapping[];
  unreproducibleGates: string[];
  completenessScorePct: number;
  minDecisionGradeCompletenessPct: number;
  decisionGrade: boolean;
  suppressHeadlineExpectancy: boolean;
  isIncompleteDataExperiment: boolean;
  disclosures: string[];
}

export interface ReplayGateCheck {
  gate: string;
  passed: boolean;
  reproducibleHistorically: boolean;
  detail: string;
}

export interface SignalReplayDecisionRecord {
  id: string;
  barIndex: number;
  timestamp: string;
  ts: number;
  symbol: string;
  timeframe: SignalReplayTimeframe;
  sourceMode: "signal_engine" | "stored_ai_agent";
  outcome: SignalReplayDecisionOutcome;
  strictLiveVerdict: "TRADE" | "WATCHLIST" | "NO TRADE";
  rawDirection: "buy" | "sell" | "neutral";
  grade: SignalReplayGrade;
  qualityScore: number;
  calibratedProb: number | null;
  probCalibrated: boolean;
  setup: string | null;
  setupLabel: string;
  regime: string;
  volatilityCategory: string;
  mtfState: string;
  mtfScore: number | null;
  edgeR: number | null;
  netRr: number | null;
  entryPlanned: number | null;
  stopLossPlanned: number | null;
  takeProfitPlanned: number | null;
  eventRiskCondition: "available_normal" | "caution" | "high_risk" | "unavailable_historical";
  gateChecks: ReplayGateCheck[];
  failedGates: string[];
  unreproducibleGates: string[];
  reason: string;
  executedTradeId: string | null;
  forwardHorizons?: {
    bars5ReturnPct: number | null;
    bars10ReturnPct: number | null;
    bars20ReturnPct: number | null;
    bars5DirectionalHit: boolean | null;
    bars10DirectionalHit: boolean | null;
    bars20DirectionalHit: boolean | null;
    waitMissedValidOpportunity: boolean | null;
    simulatedTpBeforeSl: "tp" | "sl" | "expired" | "ambiguous_sl" | null;
  };
}

export interface SignalReplayTrade {
  id: string;
  decisionId: string;
  symbol: string;
  market: string;
  timeframe: SignalReplayTimeframe;
  sourceMode: "signal_engine" | "stored_ai_agent";
  direction: "buy" | "sell";
  grade: SignalReplayGrade;
  qualityScore: number;
  calibratedProb: number | null;
  setup: string | null;
  setupLabel: string;
  regime: string;
  mtfState: string;
  mtfScore: number | null;
  eventRiskCondition: "available_normal" | "caution" | "high_risk" | "unavailable_historical";
  exitStrategyUsed: string;
  signalBarIndex: number;
  signalTimestamp: string;
  signalTs: number;
  entryBarIndex: number;
  entryTimestamp: string;
  entryTs: number;
  exitBarIndex: number;
  exitTimestamp: string;
  exitTs: number;
  holdingBars: number;
  holdingHours: number;
  plannedEntry: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitPrice: number;
  exitReason:
    | "take_profit"
    | "stop_loss"
    | "breakeven_stop"
    | "trailing_stop"
    | "partial_then_tp"
    | "partial_then_be"
    | "partial_then_sl"
    | "time_expiry"
    | "end_of_test"
    | "gap_stop_loss"
    | "gap_take_profit";
  ambiguousSameBar: boolean;
  qty: number;
  lots: number | null;
  riskAmountUsd: number;
  riskPctActual: number;
  notionalUsd: number;
  conversionRateUsed: number;
  conversionLabel: string;
  grossPnlUsd: number;
  spreadCostUsd: number;
  slippageCostUsd: number;
  commissionCostUsd: number;
  totalCostUsd: number;
  netPnlUsd: number;
  rMultipleGross: number;
  rMultipleNet: number;
  achievedRr: number;
  mfeR: number;
  maeR: number;
  outcome: "win" | "loss" | "breakeven";
  balanceAfterUsd: number;
  gateChecks: ReplayGateCheck[];
  unreproducibleGates: string[];
  reason: string;
}

export interface SubgroupMetricRow {
  key: string;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number | null;
  avgR: number | null;
  expectancyR: number | null;
  profitFactor: number | null;
  netPnlUsd: number;
  maxDrawdownPct: number;
  sampleAdequate: boolean;
  minimumSampleRequired: number;
  note?: string;
}

export interface PerGateRejectionRow {
  gate: string;
  count: number; // alias for rejectedCount (0 for excluded_unreproducible gates)
  passedCount: number;
  rejectedCount: number;
  excludedCount: number;
  pctOfCandidates: number;
  reproducible: boolean;
  status: "enforced" | "excluded_unreproducible" | "shadow_gates_off";
  sampleReason: string;
  measuredEffect?: {
    passedResolved: number;
    passedExpectancyR: number | null;
    blockedResolved: number;
    blockedExpectancyR: number | null;
    benefitR: number | null;
    blockRatePct: number;
    advisoryOnly: boolean;
    advisoryReason: string | null;
  };
}

export interface SignalAccuracyMetrics {
  totalBarsEvaluated: number;
  totalDecisions: number;
  counts: {
    BUY: number;
    SELL: number;
    WAIT: number;
    NO_TRADE: number;
    REJECTED: number;
    BLOCKED_BY_GATE: number;
  };
  directionalCandidates: number;
  actionableSignals: number;
  actionableEvaluatedCount: number;
  gateBlockedNoTradeCount: number;
  gateDowngradedWatchlistCount: number;
  configOrSlotRejectedCount: number;
  executedTrades: number;
  signalOutcomeUniverseNote: string;
  gatesEnforced: boolean;
  parityStatus: "full_parity" | "partial_parity" | "ungated";
  excludedUnreproducibleGates: string[];
  tpBeforeSlPct: number | null;
  slBeforeTpPct: number | null;
  expiredPct: number | null;
  gateRejectedPct: number | null;
  gateBlockedNoTradePct: number | null;
  gateDowngradedWatchlistPct: number | null;
  wouldBeGateBlockedPct: number | null;
  configFilteredPct: number | null;
  perGateRejections: PerGateRejectionRow[];
  waitDecisionsWithOpportunityPct: number | null;
  waitOpportunityCount: number;
  directionalAccuracy: {
    bars5Pct: number | null;
    bars5Sample: number;
    bars10Pct: number | null;
    bars10Sample: number;
    bars20Pct: number | null;
    bars20Sample: number;
  };
  avgMfeR: number | null;
  avgMaeR: number | null;
  sampleAdequate: boolean;
}

export interface PartitionMetricsSummary {
  label: string;
  startDate: string | null;
  endDate: string | null;
  bars: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnlUsd: number;
  netReturnPct: number;
  profitFactor: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
  sampleAdequate: boolean;
  status: "available" | "insufficient_sample" | "unavailable";
  note?: string;
}

export interface WalkForwardFoldSummary {
  fold: number;
  trainStart: string;
  trainEnd: string;
  testStart: string;
  testEnd: string;
  trainBars: number;
  testBars: number;
  trainTrades: number;
  testTrades: number;
  testWins: number;
  testLosses: number;
  testWinRatePct: number | null;
  testNetPnlUsd: number;
  testExpectancyR: number | null;
  testProfitFactor: number | null;
  testMaxDrawdownPct: number;
  calibrationMethod: "isotonic" | "logistic" | "none";
  calibrationBrierOos: number | null;
  sampleAdequate: boolean;
}

export interface WalkForwardValidationReport {
  chronologicalSplits: {
    training: PartitionMetricsSummary;
    validation: PartitionMetricsSummary;
    outOfSampleTest: PartitionMetricsSummary;
  };
  walkForwardFolds: WalkForwardFoldSummary[];
  independentTestWindows: number;
  aggregatedOos: PartitionMetricsSummary;
  strategyParametersRefit: false;
  oosMinSampleForRobustness: number;
  robustnessScorePct: number | null;
  robustnessSuppressedReason: string | null;
  calibrationUsedFutureData: false;
  shufflingUsed: false;
  warnings: string[];
}

export interface EquityPoint {
  date: string;
  ts: number;
  equity: number;
  drawdownPct: number;
  tradeId?: string;
}

export interface MonthlyReturnPoint {
  month: string; // YYYY-MM
  returnPct: number;
  netPnlUsd: number;
  trades: number;
}

export interface RDistributionBin {
  label: string;
  minR: number;
  maxR: number;
  count: number;
}

export interface ExitSplitSummary {
  takeProfit: number;
  stopLoss: number;
  expired: number;
  breakeven: number;
  trailing: number;
  other: number;
}

export interface SignalReplayOverallMetrics {
  initialBalanceUsd: number;
  finalBalanceUsd: number;
  netPnlUsd: number;
  netReturnPct: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
  winRatePct: number | null;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakevenTrades: number;
  ambiguousSameBarTrades: number;
  avgR: number | null;
  expectancyR: number | null;
  sharpeRatio: number | null;
  avgWinUsd: number | null;
  avgLossUsd: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  exitSplit: ExitSplitSummary;
  maxDrawdownPct: number;
  maxDrawdownUsd: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  avgHoldingBars: number;
  avgHoldingHours: number;
  avgAchievedRr: number | null;
  totalSpreadCostUsd: number;
  totalSlippageCostUsd: number;
  totalCommissionCostUsd: number;
  totalTradingCostsUsd: number;
  sampleAdequate: boolean;
  minimumSampleRequired: number;
}

export interface GradeOrderingDiagnostics {
  monotonic: boolean;
  invertedHighConfidence: boolean;
  auditBanner: string | null;
  warning: string | null;
  gradeACount: number;
  sampleTooSmall: boolean;
  detail: string;
}

export interface Pattern5yBacktestReport {
  filter: Pattern5yBacktestFilter;
  experimentScope: "backtest_only";
  shadowMode: true;
  available: boolean;
  dailyBarsLoaded: number;
  evaluatedSignals: number;
  confirmedSignals: number;
  contradictedSignals: number;
  neutralSignals: number;
  filteredOutCount: number;
  disclosure: string;
}

export interface DeterminismMetadata {
  deterministic: true;
  candleWindowHash: string;
  resultHash: string;
  totalCandlesUsed: number;
  firstBarTs: number | null;
  lastBarTs: number | null;
}

export interface AiAgentReplayReport {
  requested: boolean;
  storedAgentDecisionsFound: number;
  storedDecisionsBeforeGradeFilter: number;
  excludedByGradeFilter: number;
  excludedByGradeBreakdown: Record<string, number>;
  excludedByDirectionFilter: number;
  replayedTrades: number;
  dataGaps: string[];
  honestSummary: string;
  fallbackSignalEngineReplayIncluded: boolean;
  storedAgentMetrics: SignalReplayOverallMetrics | null;
  storedAgentTrades: SignalReplayTrade[];
}

export interface SignalReplayResult {
  engineVersion: string;
  configFingerprint: string;
  runAt: string;
  durationMs: number;
  mode: SignalReplayMode;
  headlineSource: "signal_engine" | "stored_ai_agent";
  config: SignalReplayConfig;
  executionAssumptions: {
    entryPolicy: SignalReplayEntryPolicy;
    spreadModel: SignalReplaySpreadModel;
    spreadBps: number;
    slippageBps: number;
    commissionPerLotUsd: number;
    feeBps: number;
    sameBarAmbiguityPolicy: "conservative_stop_first";
    exitManagement: SignalReplayExitManagement;
    riskServiceUsed: "server/risk/manager.ts:calculatePositionSize";
    signalEngineUsed: "server/signals/engine.ts:analyzeSymbol + server/agent/research.ts:evaluateResearchDecision";
    paperOnly: true;
    exitFillAssumptions: {
      tpFillModel: string;
      slFillModel: string;
      modeledSlSlippageBps: number;
      modeledSpreadBps: number;
      includesVariableLiveSlSlippage: false;
      measuredSlippageDistribution?: {
        source: "measured_paper_fills" | "market_prior_fallback";
        sampleSize: number;
        slSampleSize: number;
        medianBps: number;
        p75Bps: number;
        meanBps: number;
        meanR: number;
        appliedToStopExits: boolean;
        note: string;
      };
      disclosure: string;
    };
  };
  dataQuality: HistoricalDataQualityReport;
  overall: SignalReplayOverallMetrics;
  benchmarkOverall?: SignalReplayOverallMetrics | null;
  benchmarkTradeCount?: number | null;
  signalAccuracy: SignalAccuracyMetrics;
  gradeOrderingCheck: GradeOrderingDiagnostics;
  pattern5yReport: Pattern5yBacktestReport;
  determinism: DeterminismMetadata;
  breakdowns: {
    byGrade: SubgroupMetricRow[];
    byDirection: SubgroupMetricRow[];
    byConfidenceBucket: SubgroupMetricRow[];
    byProbabilityBucket: SubgroupMetricRow[];
    byMtfAlignment: SubgroupMetricRow[];
    byRegime: SubgroupMetricRow[];
    byEventRisk: SubgroupMetricRow[];
    byTimeOfDay: SubgroupMetricRow[];
    byWeekday: SubgroupMetricRow[];
  };
  walkForward: WalkForwardValidationReport;
  charts: {
    equityCurve: EquityPoint[];
    monthlyReturns: MonthlyReturnPoint[];
    rDistribution: RDistributionBin[];
  };
  aiAgentReplay: AiAgentReplayReport;
  trades: SignalReplayTrade[];
  decisions: SignalReplayDecisionRecord[];
  warnings: string[];
}

export interface SavedSignalReplayRunSummary {
  id: string;
  name: string;
  mode: SignalReplayMode;
  symbol: string;
  market: string;
  timeframe: SignalReplayTimeframe;
  startDate: string;
  endDate: string;
  engineVersion: string;
  dataSource: string;
  completenessScorePct: number;
  isIncompleteDataExperiment: boolean;
  netReturnPct: number;
  netPnlUsd: number;
  profitFactor: number | null;
  winRatePct: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
  totalTrades: number;
  config: SignalReplayConfig;
  createdAt: number;
}

export interface SignalReplayJobState {
  jobId: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  progressPct: number;
  phase: string;
  processedBars: number;
  totalBars: number;
  startedAt: number;
  updatedAt: number;
  error?: string;
  savedRunId?: string | null;
  result?: SignalReplayResult | null;
}

export interface SignalReplayComparison {
  runs: Array<{
    summary: SavedSignalReplayRunSummary;
    overall: SignalReplayOverallMetrics;
    signalAccuracy: SignalAccuracyMetrics;
    dataQuality: HistoricalDataQualityReport;
    executionAssumptions: SignalReplayResult["executionAssumptions"];
    walkForwardOos: PartitionMetricsSummary;
  }>;
}
