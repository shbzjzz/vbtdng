export type Grade = 'A' | 'B' | 'C' | 'D';

export type AppView = 'agent' | 'signals' | 'paper' | 'backtest' | 'settings';

export type PaperTab = 'charts' | 'portfolio';

export interface AuthState {
  authenticated: boolean;
  firstRun?: boolean;
  userId?: string;
  username?: string;
  owner?: boolean;
}

export interface QuoteData {
  symbol: string;
  market?: string;
  name?: string;
  price: number;
  changePct?: number | null;
  currency?: string;
  source?: string;
  lagSec?: number | null;
  bid?: number | null;
  ask?: number | null;
  dayHigh?: number | null;
  dayLow?: number | null;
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
  confluence: number;
  prob?: number | null;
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
  analyzedAt?: string;
  dataQuality?: {
    status?: string;
    freshSources?: number;
    blockedBy?: string | null;
    note?: string | null;
    marketOpen?: boolean;
    sessionLabel?: string;
  };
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
  // Stored ledger fields
  status?: string;
  outcome?: string;
  netR?: number | null;
  rMultiple?: number | null;
  pnlPct?: number | null;
  planStatus?: string | null;
  planText?: string | null;
  createdAt?: string;
}

export interface SignalCardData {
  symbol: string;
  direction: 'buy' | 'sell';
  grade: Grade;
  setup: string;
  timeframe: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  riskReward?: number;
  prob?: number | null;
  edgeR?: number | null;
  confluence?: number;
  strength?: number;
  blockedBy?: string | null;
  sizing?: {
    accountId: string;
    accountName: string;
    qty: number;
    riskUsd?: number;
    affordable: boolean;
  } | null;
  plan?: {
    status?: string;
    times?: {
      recommended?: { utc?: string; local?: string };
    };
  } | null;
}

export interface SignalStats {
  n?: number;
  resolved?: number;
  open?: number;
  wins?: number;
  losses?: number;
  expired?: number;
  winRate?: number | null;
  wilsonLower?: number | null;
  avgR?: number | null;
  netR?: number | null;
  profitFactor?: number | null;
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
}

export interface PaperAccount {
  id: string;
  name: string;
  baseCurrency: string;
  cash: number;
  startingCash: number;
  positions: PaperPosition[];
  nav: number;
  totalPnl: number;
  totalPnlPct: number;
  openOrders: number;
  realizedPnl: number;
  forexNotional: number;
  leverage: number | null;
}

export interface PaperOrder {
  id: string;
  accountId: string;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit';
  qty: number;
  limitPrice?: number | null;
  filledPrice?: number | null;
  filledQty?: number | null;
  fee?: number | null;
  feeUsd?: number | null;
  status: string;
  note?: string | null;
  source?: string | null;
  createdAt?: string;
  filledAt?: string | null;
}

export interface NotificationItem {
  id: string;
  kind?: string;
  title: string;
  body?: string | null;
  symbol?: string | null;
  read: boolean;
  createdAt?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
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
  live?: {
    price: number;
    source: string;
    lagSec?: number | null;
    pnlVsAvg?: number | null;
    pnlPctVsAvg?: number | null;
  } | null;
  liveError?: string | null;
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
  chart?: {
    symbol: string;
    timeframe: string;
    price?: number | null;
    engine?: {
      direction?: string;
      grade?: string;
      strength?: number;
      setupLabel?: string;
    } | null;
  } | null;
  unreadable?: string[];
}

export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  previewUrl?: string;
  createdAt?: string;
  analysis?: AttachmentAnalysis | null;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  toolName?: string | null;
  toolMeta?: ToolTraceItem[] | null;
  attachments?: ChatAttachment[];
}

export interface AgentMemory {
  id: string;
  kind: string;
  content: string;
  entities: string[];
  pinned?: boolean;
  source?: string;
  createdAt?: string;
}

export interface ScanTask {
  id: string;
  name: string;
  symbols: string[];
  timeframe: string;
  intervalMin: number;
  minStrength: number;
  active: boolean;
  lastRunAt?: string | null;
  lastError?: string | null;
}

export interface MacroOverview {
  fearGreed?: { value: number; label: string; updatedAt?: string } | null;
  calendar?: EconomicEventItem[];
  fxSessions?: Array<{ name: string; open: boolean; hoursUtc?: string }>;
  markets?: Record<string, unknown>;
}

export interface BacktestMetrics {
  totalReturnPct?: number;
  benchmarkReturnPct?: number;
  excessReturnPct?: number;
  maxDrawdownPct?: number;
  sharpe?: number;
  sortino?: number | null;
  winRatePct?: number | null;
  profitFactor?: number | null;
  tradeCount?: number;
  totalFees?: number;
  finalEquity?: number;
  bars?: number;
}

export interface BacktestRun {
  id: string;
  title?: string;
  symbol: string;
  strategy: string;
  metrics: BacktestMetrics | null;
  equity?: Array<{ date: string; strategy: number; benchmark?: number; drawdown?: number }>;
  trades?: Array<{
    entryDate: string;
    exitDate: string | null;
    entryPrice: number;
    exitPrice: number;
    qty?: number;
    pnl?: number;
    returnPct: number;
    reason?: string;
  }>;
  createdAt?: string;
}

export interface BrokerDefinition {
  id: string;
  name: string;
  capabilities: string[];
  fields: Array<{ key: string; label: string; secret?: boolean }>;
}

export interface BrokerConnection {
  id: string;
  name: string;
  broker: string;
  brokerName: string;
  environment: 'paper' | 'live';
  status: string;
  lastTestedAt?: string | null;
  lastTestOk?: boolean | null;
  lastTestMsg?: string | null;
  credentials?: Record<string, string>;
}
