import type { FxConversionMeta } from '../../shared/fx-math';
export type { FxConversionMeta };

export type Grade = 'A' | 'B' | 'C' | 'D';

export type MarketRegime =
  | 'trending_bull'
  | 'trending_bear'
  | 'ranging'
  | 'volatile'
  | 'breakout';

export type AppView =
  | 'overview'
  | 'agent'
  | 'signals'
  | 'paper'
  | 'backtest'
  | 'journal'
  | 'settings';

export type PaperTab = 'charts' | 'portfolio';

export interface AuthUser {
  id: string;
  username: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  passwordUpgradeRecommended?: boolean;
  invitedByInvite?: boolean;
  inviteOutcome?: string | null;
}

export interface AuthState {
  authenticated: boolean;
  firstRun?: boolean;
  user: AuthUser | null;
}

export interface SessionInfo {
  tokenHash: string;
  tokenPrefix: string;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  device?: string;
  createdAt: number;
  lastSeenAt: number | null;
  expiresAt: number;
  revokedAt: number | null;
  isCurrent: boolean;
}

export interface RegistrationInvite {
  id: string;
  codePreview: string;
  createdBy: string;
  usedBy: string | null;
  usedAt: number | null;
  expiresAt: number;
  createdAt: number;
}

export interface WorkspaceUserSummary {
  id: string;
  username: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  passwordUpdatedAt: number | null;
  createdAt: number;
}

export interface PasswordResetAuditEntry {
  id: string;
  actorUserId: string;
  actorUsername: string;
  targetUserId: string;
  targetUsername: string;
  reason: string | null;
  revokedSessions: number;
  createdAt: number;
}

export interface GlobalKillSwitchState {
  engaged: boolean;
  engagedAt: string | null;
  engagedBy: string | null;
  engagedByUsername: string | null;
  reason: string | null;
}

export interface KillSwitchAuditEntry {
  id: string;
  action: 'engage' | 'release';
  actorUserId: string;
  actorUsername: string;
  reason: string | null;
  createdAt: number;
}

export interface VaultStatus {
  ready: boolean;
  status: 'ready' | 'missing_for_existing_vault' | 'invalid_key';
  error: string | null;
  envManaged: boolean;
  canRotate: boolean;
  encryptedConnections?: number;
  encryptedUsers?: number;
}

export interface QuoteData {
  symbol: string;
  market?: string;
  name?: string;
  price: number;
  prevClose?: number | null;
  change?: number | null;
  changePct?: number | null;
  currency?: string;
  source?: string;
  lagSec?: number | null;
  bid?: number | null;
  ask?: number | null;
  dayHigh?: number | null;
  dayLow?: number | null;
  marketOpen?: boolean;
  sessionLabel?: string;
  asOf?: string | null;
  stale?: boolean;
  staleReason?: string | null;
  cached?: boolean;
  fetchedAt?: string;
  fxConversion?: FxConversionMeta | null;
}

export interface VerifyResult {
  symbol: string;
  status: string;
  freshSources: number;
  pricedSources?: number;
  spreadPct?: number | null;
  disagreementDetail?: string | null;
  sources?: Array<{
    source: string;
    label?: string;
    price?: number;
    lagSec?: number | null;
    asOf?: string | null;
    stale?: boolean;
    note?: string;
    error?: string;
  }>;
}

export interface CandleBar {
  date: string;
  ts?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  partial?: boolean;
}

export interface SentimentHeadline {
  title: string;
  source?: string;
  url: string;
  published?: string;
  sentiment?: number;
  matched?: boolean;
}

export interface EconomicEventItem {
  title: string;
  currency?: string;
  impact?: string;
  time?: string;
  minutesTo?: number;
  forecast?: string;
  previous?: string;
}

export interface SentimentData {
  score: number;
  label: string;
  confidence: number;
  newsCount: number;
  matchedCount: number;
  buzzCount: number;
  eventRisk?: string | null;
  nextEvent?: EconomicEventItem | null;
  upcomingHighImpact?: EconomicEventItem[];
  news?: SentimentHeadline[];
}

export interface SignalCandidate {
  id?: string;
  symbol: string;
  market: string;
  name?: string;
  timeframe: string;
  direction: 'buy' | 'sell' | 'neutral';
  strength: number;
  qualityScore?: number | null;
  regime?: MarketRegime | string | null;
  grade: Grade;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  riskReward: number;
  stopAtr?: number;
  timeHorizon?: string;
  setup: string | null;
  setupLabel?: string;
  trigger?: string | null;
  confluence?: number | null;
  prob?: number | null;
  probCalibration?: 'calibrated_pooled' | 'calibrated_symbol' | 'uncalibrated_low_sample' | null;
  edgeR?: number | null;
  grossEdgeR?: number | null;
  spreadCostR?: number | null;
  measuredSlippageR?: number | null;
  totalCostR?: number | null;
  netEdgeR?: number | null;
  slippageSource?: string | null;
  slippageSampleSize?: number | null;
  slippageBps?: number | null;
  spreadAtSignalPct?: number | null;
  costPct?: number | null;
  costR?: number | null;
  rawGrade?: Grade | null;
  gradeCappedReason?: string | null;
  gradeCalibrationLabel?: string | null;
  gradeResolvedN?: number | null;
  gradeProofLabel?: string | null;
  gradeProven?: boolean;
  uncalibrated?: boolean;
  taken?: boolean;
  gateStates?: Record<string, boolean> | null;
  sentimentScore?: number;
  sentimentLabel?: string;
  sentimentSummary?: string;
  matchedNewsCount?: number;
  newsCount?: number;
  price?: number;
  changePct?: number | null;
  rationale?: string;
  analyzedAt?: string | number | null;
  quoteAsOf?: string | null;
  barsAsOf?: string | null;
  dataSource?: string | null;
  watchOnly?: boolean;
  blockedBy?: string | null;
  divergencePct?: number | null;
  dataQuality?: {
    status?: string;
    freshSources?: number;
    blockedBy?: string | null;
    note?: string | null;
    marketOpen?: boolean;
    sessionLabel?: string;
    quoteSource?: string | null;
    stale?: boolean;
    staleReason?: string | null;
    livePrice?: number | null;
    driftPct?: number | null;
  } | null;
  factors?: Array<{
    name: string;
    detail: string;
    score: number;
    weight: number;
    passed?: boolean;
    status?: 'kept' | 'zero_weighted';
    removedReason?: string;
  }>;
  tradePlan?: {
    status?: string;
    timing?: string;
    times?: {
      recommended?: { utc?: string; local?: string };
      validUntil?: { utc?: string; local?: string };
    };
  } | null;
  indicators?: {
    atr14?: number | null;
    ema20?: number | null;
    ema50?: number | null;
    ema200?: number | null;
    rsi14?: number | null;
    adx14?: number | null;
    macdHist?: number | null;
  } | null;
  newsUsed?: SentimentHeadline[];
  status?: string;
  outcome?: string;
  exitReason?: string | null;
  netR?: number | null;
  rMultiple?: number | null;
  pnlPct?: number | null;
  planStatus?: string | null;
  createdAt?: string | number;
  pattern5y?: Pattern5yConfirmation | null;
  regimeAnalysis?: {
    regime: string;
    confidence: number;
    reasons: string[];
  } | null;
  regimeSuitability?: {
    suitability: 'ideal' | 'acceptable' | 'penalized' | 'avoid';
    scoreAdjustment: number;
    reason: string;
  } | null;
  mtfAlignment?: {
    alignmentScore: number;
    alignmentState: 'full_alignment' | 'partial_alignment' | 'counter_trend' | 'conflicting';
    conflictWarnings: string[];
    summary: string;
    higherTf?: { timeframe: string; bias: string; strength: number };
    middleTf?: { timeframe: string; bias: string; strength: number };
    executionTf?: { timeframe: string; bias: string; strength: number };
  } | null;
  eventRiskGate?: {
    level: 'normal' | 'caution' | 'high_risk' | 'block_new_entry';
    blocksNewEntry: boolean;
    blocksProtectiveExits: false;
    nextEventMinutes: number | null;
    nextEventTitle: string | null;
    reasons: string[];
  } | null;
  netRiskReward?: number | null;
  entryQuality?: 'optimal' | 'acceptable' | 'extended' | null;
  recommendedExitStrategy?: string | null;
  gateReasons?: string[];
  rejectionReasons?: string[];
}

export type Pattern5yAgreementState = 'confirmed' | 'contradicts' | 'neutral' | 'stale' | 'computing';

export interface FreshnessGateResult {
  gateVersion: string;
  status: 'fresh' | 'market_closed' | 'quote_stale' | 'no_live_quote';
  stale: boolean;
  marketOpen: boolean;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  staleLimitSec: number;
  barCloseAsOf: string | null;
  barCloseAgeSec: number | null;
  cacheAgeSec: number;
  cacheTtlSec: number;
  anchoredToBarClose: boolean;
  failedInput: 'market_closed' | 'no_live_quote' | 'quote_stale' | 'quote_provider_stale' | null;
  reason: string | null;
}

export interface Pattern5yVerdict {
  symbol: string;
  bias: 'buy' | 'sell' | 'neutral';
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  expectedReturnPct: number;
  k: number;
  yearsCovered: number;
  barsAnalyzed: number;
  isShortHistory: boolean;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  quoteSource: string;
  barCloseAgeSec?: number | null;
  stale: boolean;
  marketOpen: boolean;
  staleReason: string | null;
  computedAt: string;
  cacheAgeSec: number;
  cacheTtlSec?: number;
  cached: boolean;
  gateVersion?: string;
  freshnessGate?: FreshnessGateResult;
  belowBaseRate?: boolean;
  walkForwardHitRatePct?: number | null;
  walkForwardBaseRatePct?: number | null;
}

export interface Pattern5yConfirmation {
  state: Pattern5yAgreementState;
  rawState: Pattern5yAgreementState;
  timeframeEligible: boolean;
  belowBaseRate?: boolean;
  badgeLabel: string | null;
  contextText: string;
  methodNote: string;
  gateVersion?: string;
  freshnessGate?: FreshnessGateResult | null;
  verdict: Pattern5yVerdict | null;
}

export interface Shadow5yLogEntry {
  id: string;
  signalId: string | null;
  loggedAtDubai: string;
  symbol: string;
  timeframe: string;
  direction: string;
  grade: string | null;
  qualityScore: number | null;
  edgeR: number | null;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  bias5y: string | null;
  bullishPct: number | null;
  bearishPct: number | null;
  sidewaysPct: number | null;
  expectedReturnPct: number | null;
  kAnalogs: number | null;
  yearsCovered: number | null;
  agreementState: Pattern5yAgreementState;
  rawAgreementState: string | null;
  timeframeEligible: boolean;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  stale: boolean;
  marketOpen: boolean;
  source: string;
  gateVersion?: string | null;
  preFix?: boolean;
  createdAt: number;
}

export interface Pattern5yOutcomeBucket {
  n: number;
  wins: number;
  losses: number;
  expired: number;
  winRate: number | null;
  avgR: number | null;
  netR: number | null;
  totalNetR?: number | null;
  profitFactor: number | null;
}

export interface Pattern5yStatsBreakdown {
  all: {
    confirmed: Pattern5yOutcomeBucket;
    contradicts: Pattern5yOutcomeBucket;
    neutral: Pattern5yOutcomeBucket;
    stale: Pattern5yOutcomeBucket;
    preFixExcluded?: Pattern5yOutcomeBucket;
    untracked: Pattern5yOutcomeBucket;
  };
  gradeAB: {
    confirmed: Pattern5yOutcomeBucket;
    contradicts: Pattern5yOutcomeBucket;
    neutral: Pattern5yOutcomeBucket;
    stale: Pattern5yOutcomeBucket;
    preFixExcluded?: Pattern5yOutcomeBucket;
    untracked: Pattern5yOutcomeBucket;
  };
  minSampleForGradeInfluence: number;
  confirmedResolvedCount: number;
  readyForGradeInfluence: boolean;
  excludedPreFixSignals?: number;
  excludedPreFixSnapshots?: number;
  postFixShadowSnapshots?: number;
  preFixExclusionNote?: string | null;
  methodNote: string;
}

export interface SignalCardData {
  symbol: string;
  direction: 'buy' | 'sell';
  grade: Grade;
  qualityScore?: number;
  regime?: string;
  setup: string;
  timeframe: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  riskReward?: number;
  prob?: number | null;
  probCalibration?: string | null;
  edgeR?: number | null;
  grossEdgeR?: number | null;
  spreadCostR?: number | null;
  measuredSlippageR?: number | null;
  totalCostR?: number | null;
  netEdgeR?: number | null;
  slippageSource?: string | null;
  slippageSampleSize?: number | null;
  slippageBps?: number | null;
  rawGrade?: Grade | null;
  gradeCappedReason?: string | null;
  gradeCalibrationLabel?: string | null;
  gradeResolvedN?: number | null;
  gradeProofLabel?: string | null;
  gradeProven?: boolean;
  uncalibrated?: boolean;
  confluence?: number;
  strength?: number;
  blockedBy?: string | null;
  quoteAsOf?: string | null;
  priceSource?: string | null;
  marketOpen?: boolean;
  stale?: boolean;
  staleReason?: string | null;
  watchOnly?: boolean;
  pattern5y?: Pattern5yConfirmation | null;
}

export interface SegmentResearchMetrics {
  resolvedTrades: number;
  wins: number;
  losses: number;
  expired: number;
  winRate: number | null;
  wilsonInterval: { lower: number; upper: number; level: number } | null;
  avgWinR: number | null;
  avgLossR: number | null;
  grossExpectancyR: number | null;
  netExpectancyR: number | null;
  totalNetR: number | null;
  profitFactor: number | null;
  maxDrawdownR: number;
  maxConsecutiveLosses: number;
  sampleSizeAdequate: boolean;
  minimumSampleRequired: number;
  oosMetrics: {
    resolvedTrades: number;
    wins: number;
    losses: number;
    winRate: number | null;
    netExpectancyR: number | null;
    profitFactor: number | null;
    maxDrawdownR: number;
  } | null;
}

export interface CalibrationReportSummary {
  minimumSampleSize: number;
  totalInputRows: number;
  unresolvedExcluded: number;
  duplicatesRemoved: number;
  overlappingRemoved: number;
  resolvedEvaluated: number;
  overall: SegmentResearchMetrics;
  segments: {
    byMarket: Record<string, SegmentResearchMetrics>;
    bySymbol: Record<string, SegmentResearchMetrics>;
    bySetup: Record<string, SegmentResearchMetrics>;
    byTimeframe: Record<string, SegmentResearchMetrics>;
    byDirection: Record<string, SegmentResearchMetrics>;
    byRegime: Record<string, SegmentResearchMetrics>;
    byGrade: Record<string, SegmentResearchMetrics>;
    byVolatility: Record<string, SegmentResearchMetrics>;
    bySession: Record<string, SegmentResearchMetrics>;
    byEntryQuality: Record<string, SegmentResearchMetrics>;
  };
  calibration: {
    status: 'calibrated' | 'degraded' | 'insufficient_evidence';
    method: 'isotonic' | 'logistic' | 'none';
    selectionMethodSource?: 'validation_slice' | 'none';
    trainCount: number;
    purgedTrainCount?: number;
    valCount?: number;
    purgedBeforeTestCount?: number;
    testCount: number;
    embargoMs?: number;
    oosBrierScore: number | null;
    oosRawBrierScore: number | null;
    brierDeltaVsRaw?: number | null;
    degradedVsRaw?: boolean;
    oosEce: number | null;
    disclaimer: string;
  };
}

export interface ResearchMonitoringSummary {
  evaluatedAt: string;
  status: 'healthy' | 'degraded' | 'warning';
  resolvedSampleSize: number;
  rollingSampleSize?: number;
  baselineSampleSize?: number;
  rollingExpectancyR: number | null;
  baselineExpectancyR: number | null;
  oosExpectancyR: number | null;
  maxDrawdownR: number;
  calibrationEce: number | null;
  calibrationBrier: number | null;
  calibrationDegradedVsRaw?: boolean;
  dataQualityScorePct: number | null;
  warnings: Array<{
    code: string;
    severity: 'info' | 'warning' | 'critical';
    scope: string;
    message: string;
    observed: number | null;
    threshold: number | null;
  }>;
  shadowProposals: Array<{
    id: string;
    mode: 'shadow';
    appliedToProduction: false;
    target: string;
    currentValue: string;
    proposedValue: string;
    rationale: string;
    requiredSampleBeforePromotion: number;
  }>;
  note: string;
}

export interface SlippageDistributionBucket {
  sampleSize: number;
  slSampleSize: number;
  source: string;
  medianBps: number;
  p75Bps: number;
  meanBps: number;
  maxBps: number;
  medianR: number;
  p75R: number;
  meanR: number;
  maxR: number;
}

export interface MeasuredSlippageProfile {
  computedAt?: string;
  totalSamples: number;
  slSamples: number;
  overall: SlippageDistributionBucket;
  byMarket?: Record<string, SlippageDistributionBucket>;
  bySymbol: Record<string, SlippageDistributionBucket>;
}

export interface GradeCalibrationPolicy {
  monitorStatus: 'healthy' | 'warning' | 'degraded' | 'insufficient_evidence' | string;
  calibrationDegraded: boolean;
  maxAllowedGrade: 'A' | 'B';
  monotonicVerified: boolean;
  gradeOrderingInverted: boolean;
  label: string | null;
  resolvedByGrade: Record<Grade, number>;
  expectancyByGrade: Record<Grade, number | null>;
  rollingThresholds: {
    source: string;
    minQualityA: number;
    minQualityB: number;
    minNetEdgeA: number;
    minNetEdgeB: number;
  };
}

export interface SignalStatsBucket {
  n: number;
  wins: number;
  losses: number;
  expired: number;
  winRate: number | null;
  wilsonLower?: number | null;
  avgR: number | null;
  netR: number | null;
  totalNetR?: number | null;
  profitFactor: number | null;
  avgWinR?: number | null;
  avgLossR?: number | null;
}

export interface WindowedSignalStatsBucket extends SignalStatsBucket {
  last30: SignalStatsBucket;
  allTime: SignalStatsBucket;
  proven: boolean;
  proofTarget: number;
  remainingForProof: number;
  proofLabel: string;
}

export interface GateMeasuredEffectRow {
  gate: string;
  passedCount: number;
  passedExpectancyR: number | null;
  blockedCount: number;
  blockedExpectancyR: number | null;
  benefitR: number | null;
  blockRatePct: number;
  advisoryOnly: boolean;
  statusLabel: string;
}

export interface FactorAuditRow {
  factor: string;
  passedN: number;
  passedAvgNetR: number | null;
  failedN: number;
  failedAvgNetR: number | null;
  predictiveSpreadR: number | null;
  status: 'kept' | 'zero_weighted';
}

export interface SignalStats {
  n?: number;
  totalSignals?: number;
  resolved?: number;
  open?: number;
  wins?: number;
  losses?: number;
  expired?: number;
  winRate?: number | null;
  wilsonLower?: number | null;
  wilsonInterval?: { lower: number; upper: number; level: number } | null;
  avgR?: number | null;
  netR?: number | null;
  totalNetR?: number | null;
  avgWinR?: number | null;
  avgLossR?: number | null;
  maxDrawdownR?: number;
  maxConsecutiveLosses?: number;
  profitFactor?: number | null;
  calibrationReport?: CalibrationReportSummary;
  byGrade?: Record<string, WindowedSignalStatsBucket>;
  bySymbolTimeframe?: Record<string, WindowedSignalStatsBucket>;
  bySetup?: Record<string, SignalStatsBucket>;
  byDirection?: Record<string, SignalStatsBucket>;
  byTimeframe?: Record<string, SignalStatsBucket>;
  byMarket?: Record<string, SignalStatsBucket>;
  bySymbol?: Record<string, SignalStatsBucket>;
  last30d?: SignalStatsBucket;
  last30Signals?: SignalStatsBucket;
  gateEffects?: GateMeasuredEffectRow[];
  factorAudit?: FactorAuditRow[];
  measuredSlippage?: MeasuredSlippageProfile | null;
  byPattern5y?: Pattern5yStatsBreakdown;
}

export interface SmallAccountPreTradeCheckResult {
  defaultRiskPct: number;
  warnThresholdPct: number;
  plannedRiskUsd: number | null;
  plannedRiskPct: number | null;
  highRiskWarning: string | null;
  reentryGuard: {
    blocked: boolean;
    sameDaySlCount: number;
    overrideQualified: boolean;
    requiredMinNetEdgeR: number;
    requiredTimeframes: string[];
    reason: string | null;
    lastSlExit: {
      symbol: string;
      side: 'buy' | 'sell';
      closedAt: number;
      exitReason: string | null;
      rMultiple: number | null;
    } | null;
  };
  correlation: {
    hasOverlap: boolean;
    groups: Array<{
      currency: string;
      direction: 'LONG' | 'SHORT';
      label: string;
      existingPositions: Array<{ symbol: string; side: 'buy' | 'sell'; qty: number; riskUsd: number }>;
      proposedSymbol: string;
      proposedSide: 'buy' | 'sell';
      proposedRiskUsd: number;
      combinedRiskUsd: number;
      combinedRiskPct: number;
    }>;
    maxCombinedRiskUsd: number;
    maxCombinedRiskPct: number;
    warning: string | null;
  };
  blocked: boolean;
  warnings: string[];
}

export interface ProtectiveOrder {
  id: string;
  accountId: string;
  symbol: string;
  side: 'buy' | 'sell';
  kind: 'sl' | 'tp' | 'trailing_stop' | 'breakeven' | 'oco';
  qty: number;
  triggerPrice: number;
  trailDistance: number | null;
  highWaterMark: number | null;
  ocoGroupId: string | null;
  parentOrderId: string | null;
  status: 'active' | 'triggered' | 'canceled';
  triggeredOrderId: string | null;
  note: string | null;
  createdAt: number;
  triggeredAt: number | null;
}

export interface PositionReconciliationCheck {
  ok: boolean;
  expectedUnrealizedPnl: number;
  reportedUnrealizedPnl: number;
  diffUsd: number;
  formula: string;
  fillOrderIds: string[];
  originalAvgCost: number | null;
  entryPriceModified: boolean;
  lastEntryEditAt: number | null;
  lastEntryEditReason: string | null;
}

export interface PaperAuditLogEntry {
  id: string;
  userId: string | null;
  accountId: string;
  symbol: string | null;
  entityType: 'order' | 'position' | 'protection' | 'journal';
  entityId: string;
  action: string;
  actorType: 'user' | 'agent' | 'automation' | 'system';
  actorId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  createdAt: number;
}

export interface PositionEvidenceResponse {
  accountId?: string;
  accountName?: string;
  symbol: string;
  position: PaperPosition | null;
  orders: PaperOrder[];
  protectiveOrders?: ProtectiveOrder[];
  auditLog: PaperAuditLogEntry[];
}

export interface PaperPosition {
  symbol: string;
  market: string;
  qty: number;
  avgCost: number;
  lastPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  openedAt?: number;
  valuationStatus?: 'exact' | 'incomplete';
  valuationCurrency?: string;
  conversionRate?: number | null;
  valuationNote?: string | null;
  reconciliation?: PositionReconciliationCheck;
}

export interface PaperBrokerProfile {
  id: string;
  name: string;
  brand: string;
  accountType: string;
  platform: string;
  spreadBps: {
    forex: number;
    metals: number;
    crypto: number;
    us: number;
    hk: number;
    a_share: number;
    global: number;
  };
  commissionPerLotPerSideUsd: number;
  feeBps: number;
  slippageBps: number;
  fxLeverage: number;
  cfdLeverage: number;
  depositBonusPct: number;
  marginCallPct: number;
  stopOutPct: number;
  swapBpsPerDay: number;
  notes: string;
}

export interface PaperAccount {
  id: string;
  name: string;
  baseCurrency: string;
  cash: number;
  balance?: number;
  creditBonus?: number;
  equity?: number;
  startingCash: number;
  positions: PaperPosition[];
  protectiveOrders?: ProtectiveOrder[];
  nav: number;
  totalPnl: number;
  totalPnlPct: number;
  partialValuation?: boolean;
  navUsd?: number | null;
  equityUsd?: number | null;
  totalPnlUsd?: number | null;
  totalPnlPctExact?: number | null;
  openOrders: number;
  realizedPnl: number;
  realizedPnlUsd?: number | null;
  unrealizedPnlUsd?: number | null;
  exactUsdPnl?: boolean;
  openEntryFeesUsd?: number;
  forexNotional: number;
  exposureUsd?: number | null;
  marginUsed?: number;
  marginUsedUsd?: number | null;
  freeMargin?: number;
  freeMarginUsd?: number | null;
  marginLevelPct?: number | null;
  leverage: number | null;
  valuationNote?: string | null;
  brokerId?: string;
  brokerProfile?: PaperBrokerProfile;
}

export interface PaperOrder {
  id: string;
  accountId: string;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop_market' | 'stop_limit';
  qty: number;
  limitPrice?: number | null;
  stopPrice?: number | null;
  filledPrice?: number | null;
  originalFilledPrice?: number | null;
  entryEditedAt?: number | null;
  entryEditReason?: string | null;
  actorType?: 'user' | 'agent' | 'automation' | 'system' | null;
  actorId?: string | null;
  filledQty?: number | null;
  fee?: number | null;
  feeUsd?: number | null;
  feeCurrency?: string | null;
  slippage?: number | null;
  spreadCost?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  trailingStopPct?: number | null;
  attachedStopLoss?: number | null;
  attachedTakeProfit?: number | null;
  attachedTrailingStopPct?: number | null;
  exitReason?: string | null;
  rMultiple?: number | null;
  status: string;
  note?: string | null;
  source?: string | null;
  timeInForce?: 'GTC' | 'DAY' | 'GTD' | string | null;
  expiresAt?: string | number | null;
  createdAt?: string | number;
  filledAt?: string | number | null;
}

export interface RiskLimits {
  userId: string;
  maxRiskPerTradePct: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxOpenPositions: number;
  maxLeverage: number;
  maxSymbolExposurePct: number;
  blockDuringHighImpactNews: boolean;
  updatedAt: number;
}

export interface RiskDashboardSummary {
  totalNav: number;
  totalCash: number;
  totalStartingCash: number;
  totalRealizedPnl: number;
  totalUnrealizedPnl: number;
  dailyPnlUsd: number;
  dailyPnlPct: number;
  peakNavUsd: number;
  drawdownPct: number;
  totalExposureUsd: number;
  forexNotionalUsd: number;
  marginUsedUsd: number;
  freeMarginUsd: number;
  marginLevelPct: number | null;
  marginStatus: 'healthy' | 'warning' | 'stop_out';
  leverage: number;
  openPositionsCount: number;
  symbolExposure: Array<{
    symbol: string;
    market: string;
    qty: number;
    notionalUsd: number;
    exposurePct: number;
    unrealizedPnl: number;
    breached?: boolean;
  }>;
  limits: RiskLimits;
  riskMode?: 'mt5_free' | 'strict';
  breaches: string[];
}

export interface PositionSizingResult {
  symbol: string;
  isForex: boolean;
  entry: number;
  stopLoss: number;
  stopDistance: number;
  pipSize: number;
  pipsToStop: number | null;
  pipValueUsdPerLot: number | null;
  convToUsd: number;
  quoteToUsd?: number;
  baseToUsd?: number;
  conversionRateLabel?: string;
  fxConversion?: FxConversionMeta;
  marginLeverage?: number;
  leverageSourceLabel?: string;
  exposureCapMode?: 'strict' | 'advisory';
  advisoryExposureExceeded?: boolean;
  exact: boolean;
  qty: number;
  lots: number | null;
  riskPctRequested: number;
  riskPctActual: number;
  riskAmountUsd: number;
  notionalUsd: number;
  marginRequiredUsd: number;
  rrRatio: number | null;
  exposurePctAfter?: number;
  appliedCaps?: string[];
  affordable: boolean;
  warnings: string[];
}

export interface NotificationTradeSetup {
  symbol: string;
  side: 'buy' | 'sell';
  entry?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  grade?: string | null;
  timeframe?: string | null;
  note?: string;
}

export interface NotificationItem {
  id: string;
  type?: string;
  kind?: string;
  title: string;
  body?: string | null;
  refId?: string | null;
  symbol?: string | null;
  read: boolean;
  createdAt?: string | number;
  tradeSetup?: NotificationTradeSetup | null;
}

export interface NotificationPreferences {
  minGrade: Grade;
  quietHoursEnabled: boolean;
  quietStartUtc: number;
  quietEndUtc: number;
  categories: {
    signal: boolean;
    outcome: boolean;
    paper_fill: boolean;
    sl_tp: boolean;
    margin: boolean;
    risk: boolean;
    calendar: boolean;
  };
  browserPush: boolean;
  telegramEnabled: boolean;
  telegramChatIdConfigured: boolean;
  telegramBotConfigured: boolean;
  updatedAt: number;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string | number;
  updatedAt: string | number;
  messageCount: number;
  summary?: string | null;
}

export interface ToolTraceItem {
  name: string;
  args?: Record<string, unknown>;
  summary: string;
  meta?: {
    signalCards?: SignalCardData[];
    byGrade?: Record<Grade, SignalCandidate[]>;
    [key: string]: unknown;
  } | null;
}

export interface AttachmentPositionItem {
  raw?: string;
  symbol: string;
  qtyText?: string | null;
  qty?: number | null;
  avgPrice?: number | null;
  lastPrice?: number | null;
  pnl?: number | null;
  pnlPct?: number | null;
}

export interface AttachmentAnalysis {
  kind?: string;
  summary?: string;
  instrument?: string | null;
  timeframe?: string | null;
  trend?: string | null;
  positions?: AttachmentPositionItem[];
  levels?: Array<{ price: number; type: string }>;
  totals?: { balance?: number | null; equity?: number | null; floatingPnl?: number | null } | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  previewUrl?: string;
  createdAt?: string | number;
  analysis?: AttachmentAnalysis | null;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string | number;
  clientId?: string | null;
  status?: 'done' | 'pending' | 'error' | null;
  toolName?: string | null;
  toolMeta?:
    | string
    | ToolTraceItem[]
    | { signalCards?: SignalCardData[]; sources?: unknown[]; toolTrace?: ToolTraceItem[] }
    | null;
  attachments?: ChatAttachment[];
}

export interface AgentMemory {
  id: string;
  kind: string;
  content: string;
  entities: string[];
  pinned?: boolean;
  source?: string;
  createdAt?: string | number;
}

export interface ScanTask {
  id: string;
  name: string;
  symbols: string[];
  timeframe: string;
  intervalMin: number;
  minStrength: number;
  active: boolean;
  lastRunAt?: string | number | null;
  lastError?: string | null;
  autoTrade?: boolean;
  autoTradeAccountId?: string | null;
  autoTradeMinGrade?: 'A' | 'B';
  autoTradeRiskPct?: number;
  autoTradeMaxTradesPerRun?: number;
  lastRunSummary?: string | null;
}

export interface HistoricalPatternMatch {
  startDate: string;
  endDate: string;
  similarityPct: number;
  priceCorrPct: number;
  rsiAtMatch: number | null;
  macdHistAtMatch: number | null;
  macdState: 'bullish' | 'bearish' | 'neutral';
  return20Pct: number;
  maxFavorablePct: number;
  maxAdversePct: number;
  outcome: 'bullish' | 'bearish' | 'sideways';
  isOutlier: boolean;
  forwardPathPct: number[];
}

export interface ForecastPoint {
  step: number;
  projectedPrice: number;
  lowBandPrice: number;
  highBandPrice: number;
  expectedPct: number;
}

export interface PatternKeyLevel {
  price: number;
  type: 'support' | 'resistance';
  touches: number;
  strength: number;
  distancePct: number;
}

export interface AnalogSensitivityPoint {
  k: number;
  actualCount: number;
  expectedReturnPct: number;
  bullishPct: number;
  bearishPct: number;
  sidewaysPct: number;
  bias: 'buy' | 'sell' | 'neutral';
}

export interface WalkForwardValidationSummary {
  samples: number;
  directionalCalls: number;
  directionalHitRatePct: number | null;
  baseRateBullPct: number | null;
  naiveMajorityRatePct: number | null;
  edgeVsBasePct: number | null;
  calibrated: boolean;
  belowBaseRate?: boolean;
  calibrationLabel: string;
}

export interface HistoricalPatternReport {
  symbol: string;
  market: string;
  timeframe: string;
  analyzedAt: string;
  currentPrice: number;
  quoteSource: string;
  quoteAsOf: string | null;
  quoteAgeSec: number | null;
  quoteCached: boolean;
  anchoredToBarClose: boolean;
  barCloseAgeSec?: number | null;
  cacheAgeSec?: number;
  cacheTtlSec?: number;
  cacheComputedAt?: string;
  patternCached?: boolean;
  marketOpen: boolean;
  stale: boolean;
  staleReason: string | null;
  freshnessGate?: FreshnessGateResult;
  history: {
    barsAnalyzed: number;
    yearsCovered: number;
    targetYears: number;
    isShortHistory: boolean;
    windowLabel: string;
    confidenceLevel: 'standard' | 'reduced';
    confidenceNote: string | null;
    backtestAlignmentNote: string;
    fromDate: string;
    toDate: string;
    source: string;
    windowBars: number;
    forecastHorizonBars: number;
  };
  indicators: {
    rsi14: number | null;
    rsiState: 'overbought' | 'oversold' | 'bullish' | 'bearish' | 'neutral';
    macd: number | null;
    macdSignal: number | null;
    macdHist: number | null;
    macdState: 'bullish_cross' | 'bearish_cross' | 'bullish' | 'bearish' | 'neutral';
    atr14: number;
    atrPct: number;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    patternLabel: string;
  };
  keyLevels: PatternKeyLevel[];
  nearestSupport: number | null;
  nearestResistance: number | null;
  supportNote: string | null;
  resistanceNote: string | null;
  recentCloses: Array<{ date: string; close: number }>;
  matches: HistoricalPatternMatch[];
  forecast: {
    horizonBars: number;
    bias: 'buy' | 'sell' | 'neutral';
    biasDerivation: string;
    momentumAlignment: 'confirming' | 'diverging' | 'neutral';
    momentumNote: string;
    bullishProbPct: number;
    bearishProbPct: number;
    sidewaysProbPct: number;
    expectedReturnPct: number;
    rawExpectedReturnPct: number;
    outlierDampened: boolean;
    expectedTargetPrice: number;
    medianMaxUpPct: number;
    medianMaxDownPct: number;
    extremeMaxUpPct: number;
    extremeMaxDownPct: number;
    path: ForecastPoint[];
  };
  tradePlan: {
    direction: 'buy' | 'sell' | 'neutral';
    entry: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    riskReward: number | null;
    stopAtr: number | null;
    tpAtr: number | null;
    slDistancePct: number | null;
    tpDistancePct: number | null;
    derivationBasis: 'projection_and_sr' | 'blocked_no_levels';
    slSource: string | null;
    tpSource: string | null;
    reachabilityNote: string;
    tradeable: boolean;
    blockedReason: string | null;
    changeVerdictCondition: string | null;
  };
  methodology: {
    similarityFormula: string;
    weightingRule: string;
    analogCountUsed: number;
    totalCandidatesScanned: number;
    sensitivity: AnalogSensitivityPoint[];
    pricePercentile: {
      pct: number;
      windowLow: number;
      windowHigh: number;
      label: string;
    };
    outlierDisclosure: string | null;
    walkForward: WalkForwardValidationSummary;
  };
  gradeImpact: {
    affectsGrade: boolean;
    label: string;
    detail: string;
  };
  report: {
    headline: string;
    patternSummary: string;
    indicatorSummary: string;
    analogSummary: string;
    forecastSummary: string;
    riskNote: string;
  };
}

export interface MarketSessionSummary {
  asOf: string;
  fxOpen: boolean;
  fxSessions: Array<{ name: string; open: boolean; localTime?: string; hoursUtc?: string }>;
  openSessionNames: string[];
  label: string;
}

export interface MacroOverview {
  asOf?: string;
  calendarTotalLoaded?: number;
  fearGreed?: { value: number; label: string; updatedAt?: string; source?: string } | null;
  calendar?: EconomicEventItem[];
  fxSessions?: Array<{ name: string; open: boolean; localTime?: string; hoursUtc?: string }>;
  sessionSummary?: MarketSessionSummary;
}

export type BacktestStrategyId =
  | 'sma_cross'
  | 'rsi'
  | 'buy_hold'
  | 'macd_cross'
  | 'bb_mean_reversion';

export interface BacktestMetrics {
  totalReturnPct: number;
  benchmarkReturnPct: number;
  excessReturnPct: number;
  annualizedReturnPct?: number;
  annualizedVolPct?: number;
  maxDrawdownPct: number;
  sharpe: number;
  sortino?: number | null;
  calmar?: number | null;
  winRatePct?: number | null;
  winRateInclOpenPct?: number | null;
  profitFactor?: number | null;
  tradeCount: number;
  closedTradeCount?: number;
  openTradeCount?: number;
  openUnrealizedPnl?: number;
  avgHoldBars?: number | null;
  totalFees?: number;
  totalSlippageAndSpread?: number;
  finalEquity: number;
  bars: number;
}

export interface BacktestSliceSummary {
  bars: number;
  firstDate: string;
  lastDate: string;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  winRatePct: number | null;
  tradeCount: number;
}

export interface WalkForwardFold {
  fold: number;
  trainRange: string;
  testRange: string;
  testReturnPct: number;
  benchmarkReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  tradeCount: number;
}

export interface MonteCarloSummary {
  runs: number;
  tradesSampled: number;
  returnP5Pct: number;
  returnMedianPct: number;
  returnP95Pct: number;
  maxDrawdownP5Pct: number;
  maxDrawdownMedianPct: number;
  maxDrawdownP95Pct: number;
  probabilityOfLossPct: number;
}

export interface SensitivityPoint {
  label: string;
  totalReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  tradeCount: number;
}

export interface BacktestResultPayload {
  metrics: BacktestMetrics;
  equity: Array<{ date: string; strategy: number; benchmark?: number; drawdown?: number }>;
  trades: Array<{
    side?: 'long' | 'short';
    entryDate: string;
    exitDate: string | null;
    entryPrice: number;
    exitPrice: number;
    qty?: number;
    pnl?: number;
    returnPct: number;
    bars?: number;
    reason?: string;
  }>;
  inSample?: BacktestSliceSummary | null;
  outOfSample?: BacktestSliceSummary | null;
  walkForward?: WalkForwardFold[];
  monteCarlo?: MonteCarloSummary | null;
  sensitivity?: SensitivityPoint[];
  warnings?: string[];
  executionModel?: {
    lookAheadFree?: boolean;
    fillConvention?: string;
    feeBps?: number;
    slippageBps?: number;
    spreadBps?: number;
  } | null;
}

export interface BacktestRun {
  id: string;
  symbol: string;
  market?: string;
  strategy: BacktestStrategyId | string;
  timeframe?: string;
  params?: Record<string, unknown>;
  result: BacktestResultPayload | null;
  createdAt?: string | number;
}

export interface JournalEntry {
  id: string;
  userId: string;
  accountId: string | null;
  orderId: string | null;
  symbol: string;
  market: string;
  side: 'buy' | 'sell';
  qty: number;
  entryPrice: number;
  exitPrice: number | null;
  grossPnlUsd?: number | null;
  feeUsd?: number | null;
  feesUsd?: number | null;
  slippageUsd?: number | null;
  spreadCostUsd?: number | null;
  pnlUsd: number | null;
  rMultiple: number | null;
  strategyTag: string | null;
  setupTag: string | null;
  sessionLabel: string | null;
  emotion: string | null;
  mistakes: string[];
  notes: string | null;
  openedAt: number;
  closedAt: number | null;
  createdAt: number;
}

export interface JournalBucket {
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlUsd: number;
  avgR: number | null;
}

export interface JournalAnalytics {
  totalTrades: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlUsd: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
  avgR: number | null;
  avgRSampleCount?: number;
  expectancyUsd: number;
  bySymbol: Record<string, JournalBucket>;
  byStrategy: Record<string, JournalBucket>;
  bySession: Record<string, JournalBucket>;
  byWeekday: Record<string, JournalBucket>;
  byEmotion: Record<string, JournalBucket>;
  topMistakes: Array<{ mistake: string; count: number; netPnlUsd: number }>;
}

export interface BrokerDefinition {
  id: string;
  name: string;
  region?: string;
  verificationSupport: 'verified_rest_read' | 'format_validated_only';
  liveExecutionEnabled: boolean;
  capabilities: string[];
  fields: Array<{ key: string; label: string; placeholder?: string; secret?: boolean }>;
  notes?: string;
}

export interface BrokerConnection {
  id: string;
  brokerId: string;
  name: string;
  environment: 'paper' | 'live';
  status: string;
  lastTestedAt?: number | null;
  lastTestMessage?: string | null;
  maskedCredentials?: Record<string, string>;
  decryptError?: string | null;
  broker?: BrokerDefinition | null;
  createdAt?: number;
}
