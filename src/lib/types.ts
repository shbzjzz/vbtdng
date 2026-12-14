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
  passwordHashFormat: string;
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
}

export interface VerifyResult {
  symbol: string;
  status: string;
  freshSources: number;
  spreadPct?: number | null;
  sources?: Array<{
    source: string;
    price?: number;
    lagSec?: number;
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
  costPct?: number | null;
  costR?: number | null;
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
  confluence?: number;
  strength?: number;
  blockedBy?: string | null;
  quoteAsOf?: string | null;
  priceSource?: string | null;
  stale?: boolean;
  staleReason?: string | null;
  watchOnly?: boolean;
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
  avgR?: number | null;
  netR?: number | null;
  totalNetR?: number | null;
  profitFactor?: number | null;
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
  openOrders: number;
  realizedPnl: number;
  openEntryFeesUsd?: number;
  forexNotional: number;
  marginUsed?: number;
  freeMargin?: number;
  marginLevelPct?: number | null;
  leverage: number | null;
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
  telegramChatId: string | null;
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
}

export interface MacroOverview {
  asOf?: string;
  calendarTotalLoaded?: number;
  fearGreed?: { value: number; label: string; updatedAt?: string; source?: string } | null;
  calendar?: EconomicEventItem[];
  fxSessions?: Array<{ name: string; open: boolean; hoursUtc?: string }>;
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
