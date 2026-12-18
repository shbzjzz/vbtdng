export type MarketKind = "forex" | "crypto" | "us" | "a_share" | "hk" | "global";

export type Grade = "A" | "B" | "C" | "D";

export type MarketRegime =
  | "trending_bull"
  | "trending_bear"
  | "ranging"
  | "volatile"
  | "breakout";

export interface D1Meta {
  changes: number;
  last_row_id: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1LikeDatabase {
  engine: "postgres" | "sqlite";
  ready?: boolean;
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<{ count: number; duration: number }>;
  ping?(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  close(): Promise<void> | void;
}

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  mfaSecret: string | null;
  mfaRecoveryHashes: string[];
  passwordUpdatedAt: number | null;
  createdAt: number;
}

export interface AuthUser {
  id: string;
  username: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  passwordUpgradeRecommended: boolean;
  invitedByInvite?: boolean;
  inviteOutcome?: string | null;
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

export interface GlobalKillSwitchState {
  engaged: boolean;
  engagedAt: string | null;
  engagedBy: string | null;
  engagedByUsername: string | null;
  reason: string | null;
}

export interface KillSwitchAuditEntry {
  id: string;
  action: "engage" | "release";
  actorUserId: string;
  actorUsername: string;
  reason: string | null;
  createdAt: number;
}

export interface RegistrationInvite {
  id: string;
  codeHash?: string;
  codePreview: string;
  createdBy: string;
  usedBy: string | null;
  usedAt: number | null;
  expiresAt: number;
  createdAt: number;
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

export type ProtectiveOrderKind = "sl" | "tp" | "trailing_stop" | "breakeven" | "oco";

export interface ProtectiveOrder {
  id: string;
  accountId: string;
  symbol: string;
  side: "buy" | "sell";
  kind: ProtectiveOrderKind;
  qty: number;
  triggerPrice: number;
  trailDistance: number | null;
  highWaterMark: number | null;
  ocoGroupId: string | null;
  parentOrderId: string | null;
  status: "active" | "triggered" | "canceled";
  triggeredOrderId: string | null;
  note: string | null;
  createdAt: number;
  triggeredAt: number | null;
}

export type PaperActorType = "user" | "agent" | "automation" | "system";

export interface PaperAuditLogEntry {
  id: string;
  userId: string | null;
  accountId: string;
  symbol: string | null;
  entityType: "order" | "position" | "protection" | "journal";
  entityId: string;
  action:
    | "order_created"
    | "order_filled"
    | "order_canceled"
    | "order_expired"
    | "order_edited"
    | "entry_repaired"
    | "position_closed"
    | "protection_created"
    | "protection_updated"
    | "protection_canceled"
    | "protection_triggered"
    | "journal_deleted";
  actorType: PaperActorType;
  actorId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  createdAt: number;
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

export interface JournalEntry {
  id: string;
  userId: string;
  accountId: string | null;
  orderId: string | null;
  symbol: string;
  market: string;
  side: "buy" | "sell";
  qty: number;
  entryPrice: number;
  exitPrice: number | null;
  grossPnlUsd?: number | null;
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

export interface NotificationPreferences {
  userId: string;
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
  telegramBotTokenEncrypted: string | null;
  updatedAt: number;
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

export interface MarketQuote {
  symbol: string;
  market: MarketKind;
  name?: string;
  price: number;
  prevClose?: number | null;
  change?: number | null;
  changePct?: number | null;
  currency?: string;
  bid?: number | null;
  ask?: number | null;
  dayHigh?: number | null;
  dayLow?: number | null;
  volume?: number | null;
  asOf?: string | null;
  asOfTs?: number | null;
  lagSec?: number | null;
  source: string;
  stale?: boolean;
  staleReason?: string | null;
  cached?: boolean;
  fetchedAt?: string;
  marketOpen?: boolean;
  sessionLabel?: string;
}

export interface WorkspaceUserSummary {
  id: string;
  username: string;
  isOwner: boolean;
  mfaEnabled: boolean;
  invitedByInvite: boolean;
  passwordUpgradeRecommended: boolean;
  passwordUpdatedAt: number | null;
  createdAt: number;
}

export interface PasswordResetAuditEntry {
  id: string;
  targetUserId: string;
  targetUsername: string;
  actorUserId: string;
  actorUsername: string;
  reason: string | null;
  sessionsRevoked: number;
  createdAt: number;
}

export interface SchedulerHealthState {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  startedAt: string | null;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  runCount: number;
}

export interface ServerEnv {
  DB: D1LikeDatabase;
  VAULT_KEY: string;
  VAULT_STATUS: "ready" | "missing_for_existing_vault" | "invalid_key";
  VAULT_ERROR: string | null;
  ALLOWED_ORIGINS?: string;
  DATA_DIR: string;
  NODE_ENV?: string;
  SCHEDULER_STATE?: SchedulerHealthState;
}
