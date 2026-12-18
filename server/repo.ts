import { randomUUID } from "node:crypto";
import type {
  D1LikeDatabase,
  GlobalKillSwitchState,
  JournalEntry,
  KillSwitchAuditEntry,
  NotificationPreferences,
  PaperActorType,
  PaperAuditLogEntry,
  ProtectiveOrder,
  RegistrationInvite,
  RiskLimits,
} from "./types.ts";
import { intervalMs } from "./market/time.ts";
import { newToken, sha256Hex } from "./security/auth.ts";
import { deriveGradeAndQuality } from "./signals/engine.ts";

const parse = <T>(raw: unknown, fallback: T): T => {
  if (raw == null) return fallback;
  if (typeof raw !== "string") return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const bool = (v: unknown) => v === 1 || v === true || v === "1";
const num = (v: unknown) => (v == null ? null : Number(v));
const str = (v: unknown) => (v == null ? null : String(v));
const num0 = (v: unknown) => (v == null ? 0 : Number(v));

function triggerBarTs(label: string | null | undefined): number | null {
  if (!label) return null;
  const t = Date.parse(
    label.includes("T") || label.includes("Z") ? label : `${label.replace(" ", "T")}Z`,
  );
  return Number.isFinite(t) ? t : null;
}

export function defaultRiskLimits(userId: string): RiskLimits {
  return {
    userId,
    maxRiskPerTradePct: 1.0,
    maxDailyLossPct: 3.0,
    maxDrawdownPct: 10.0,
    maxOpenPositions: 6,
    maxLeverage: 10.0,
    maxSymbolExposurePct: 25.0,
    blockDuringHighImpactNews: true,
    updatedAt: 0,
  };
}

export function defaultNotificationPreferences(
  userId: string,
): NotificationPreferences {
  return {
    userId,
    minGrade: "C",
    quietHoursEnabled: false,
    quietStartUtc: 22,
    quietEndUtc: 6,
    categories: {
      signal: true,
      outcome: true,
      paper_fill: true,
      sl_tp: true,
      margin: true,
      risk: true,
      calendar: true,
    },
    browserPush: false,
    telegramEnabled: false,
    telegramChatId: null,
    telegramBotTokenEncrypted: null,
    updatedAt: 0,
  };
}

const TIF_EXP_RE = /\[TIF:(GTC|DAY|GTD)(?:\|EXP:(\d+))?\]/i;

function parseOrderTif(note: string | null): {
  timeInForce: "GTC" | "DAY" | "GTD";
  expiresAt: number | null;
} {
  if (!note) return { timeInForce: "GTC", expiresAt: null };
  const m = TIF_EXP_RE.exec(note);
  if (!m) return { timeInForce: "GTC", expiresAt: null };
  const tif = (m[1]?.toUpperCase() || "GTC") as "GTC" | "DAY" | "GTD";
  const exp = m[2] ? Number(m[2]) : null;
  return {
    timeInForce: tif,
    expiresAt: exp != null && Number.isFinite(exp) ? exp : null,
  };
}

function orderFromRow(r: Record<string, unknown>) {
  const note = str(r.note);
  const { timeInForce, expiresAt } = parseOrderTif(note);
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    symbol: String(r.symbol),
    market: String(r.market),
    side: String(r.side) as "buy" | "sell",
    type: String(r.type) as "market" | "limit" | "stop_market" | "stop_limit",
    qty: num0(r.qty),
    limitPrice: num(r.limit_price),
    stopPrice: num(r.stop_price),
    status: String(r.status),
    filledPrice: num(r.filled_price),
    filledQty: num(r.filled_qty),
    fee: num0(r.fee),
    feeCurrency: str(r.fee_currency) ?? "LEGACY",
    slippage: num0(r.slippage),
    spreadCost: num0(r.spread_cost),
    swapCost: num0(r.swap_cost),
    exitReason: str(r.exit_reason),
    rMultiple: num(r.r_multiple),
    protectiveOrderId: str(r.protective_order_id),
    attachedStopLoss: num(r.attached_stop_loss),
    attachedTakeProfit: num(r.attached_take_profit),
    attachedTrailingStopPct: num(r.attached_trailing_stop_pct),
    originalFilledPrice: num(r.original_filled_price),
    entryEditedAt: num(r.entry_edited_at),
    entryEditReason: str(r.entry_edit_reason),
    actorType: (str(r.actor_type) as PaperActorType | null) ?? null,
    actorId: str(r.actor_id),
    timeInForce,
    expiresAt,
    note,
    source: String(r.source ?? "manual"),
    createdAt: num0(r.created_at),
    filledAt: num(r.filled_at),
  };
}

function protectiveFromRow(r: Record<string, unknown>): ProtectiveOrder {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    symbol: String(r.symbol),
    side: String(r.side) as "buy" | "sell",
    kind: String(r.kind) as ProtectiveOrder["kind"],
    qty: num0(r.qty),
    triggerPrice: num0(r.trigger_price),
    trailDistance: num(r.trail_distance),
    highWaterMark: num(r.high_water_mark),
    ocoGroupId: str(r.oco_group_id),
    parentOrderId: str(r.parent_order_id),
    status: String(r.status) as ProtectiveOrder["status"],
    triggeredOrderId: str(r.triggered_order_id),
    note: str(r.note),
    createdAt: num0(r.created_at),
    triggeredAt: num(r.triggered_at),
  };
}

function journalFromRow(r: Record<string, unknown>): JournalEntry {
  return {
    id: String(r.id),
    userId: String(r.user_id ?? ""),
    accountId: str(r.account_id),
    orderId: str(r.order_id),
    symbol: String(r.symbol),
    market: String(r.market),
    side: String(r.side) as "buy" | "sell",
    qty: num0(r.qty),
    entryPrice: num0(r.entry_price),
    exitPrice: num(r.exit_price),
    grossPnlUsd: num(r.gross_pnl_usd),
    feesUsd: num(r.fees_usd),
    pnlUsd: num(r.pnl_usd),
    rMultiple: num(r.r_multiple),
    strategyTag: str(r.strategy_tag),
    setupTag: str(r.setup_tag),
    sessionLabel: str(r.session_label),
    emotion: str(r.emotion),
    mistakes: parse<string[]>(r.mistakes, []),
    notes: str(r.notes),
    openedAt: num0(r.opened_at),
    closedAt: num(r.closed_at),
    createdAt: num0(r.created_at),
  };
}

function accountFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    userId: str(r.user_id),
    name: String(r.name),
    baseCurrency: String(r.base_currency ?? "USD"),
    cash: num0(r.cash),
    startingCash: num0(r.starting_cash),
    createdAt: num0(r.created_at),
  };
}

function taskFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    userId: str(r.user_id),
    name: str(r.name),
    symbols: parse<string[]>(r.symbols, []),
    timeframe: String(r.timeframe ?? "1h"),
    intervalMin: num0(r.interval_min) || 60,
    minStrength: num0(r.min_strength),
    active: bool(r.active),
    lastRunAt: num(r.last_run_at),
    nextRunAt: num(r.next_run_at),
    runCount: num0(r.run_count),
    claimedAt: num(r.claimed_at),
    claimedBy: str(r.claimed_by),
    lastError: str(r.last_error),
    createdAt: num0(r.created_at),
  };
}

function connectionFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    brokerId: String(r.broker_id),
    name: String(r.name),
    environment: (r.environment === "live" ? "live" : "paper") as "paper" | "live",
    credentials: String(r.credentials),
    mandate: String(r.mandate ?? "{}"),
    status: String(r.status ?? "untested"),
    lastTestedAt: num(r.last_tested_at),
    lastTestMessage: str(r.last_test_message),
    createdAt: num0(r.created_at),
  };
}

function notificationFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    type: String(r.type),
    title: String(r.title),
    body: str(r.body),
    refId: str(r.ref_id),
    read: bool(r.read),
    createdAt: num0(r.created_at),
  };
}

function memoryFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    kind: String(r.kind),
    content: String(r.content),
    entities: parse<string[]>(r.entities, []),
    source: String(r.source ?? "chat"),
    createdAt: num0(r.created_at),
    lastUsedAt: num(r.last_used_at),
    useCount: num0(r.use_count),
    pinned: bool(r.pinned),
  };
}

function attachmentFromRow(r: Record<string, unknown>, withData: boolean) {
  const data = r.data;
  return {
    id: String(r.id),
    sessionId: String(r.session_id),
    messageId: str(r.message_id),
    name: String(r.name),
    mime: String(r.mime),
    size: num0(r.size),
    data:
      withData && data != null
        ? data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer)
        : null,
    analysis: parse<Record<string, unknown> | null>(r.analysis, null),
    createdAt: num0(r.created_at),
  };
}

function backtestFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    symbol: String(r.symbol),
    market: String(r.market),
    strategy: String(r.strategy),
    timeframe: str(r.timeframe),
    params: String(r.params ?? "{}"),
    result: String(r.result),
    createdAt: num0(r.created_at),
  };
}

function signalReplaySummaryFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    name: String(r.name),
    mode: String(r.mode) as "signal_engine_replay" | "ai_agent_replay",
    symbol: String(r.symbol),
    market: String(r.market),
    timeframe: String(r.timeframe) as "15m" | "30m" | "1h" | "4h" | "1d",
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    engineVersion: String(r.engine_version),
    dataSource: String(r.data_source),
    completenessScorePct: num0(r.completeness_score_pct),
    isIncompleteDataExperiment: Boolean(num0(r.is_incomplete_data)),
    netReturnPct: num0(r.net_return_pct),
    netPnlUsd: num0(r.net_pnl_usd),
    profitFactor: num(r.profit_factor),
    winRatePct: num(r.win_rate_pct),
    expectancyR: num(r.expectancy_r),
    maxDrawdownPct: num0(r.max_drawdown_pct),
    totalTrades: num0(r.total_trades),
    config: parse<Record<string, unknown>>(r.config_json, {}),
    createdAt: num0(r.created_at),
  };
}

function signalFromRow(r: Record<string, unknown>) {
  const dq = parse<Record<string, unknown> | null>(r.data_quality, null);
  const rawQuality = num(r.quality_score) ?? num0(r.strength);
  const edgeR = num(r.edge_r);
  const costR = num(r.cost_r);
  const setup = str(r.setup);
  const blocked = Boolean(dq?.blockedBy);
  const stale = Boolean(dq?.stale);
  const marketClosed = dq?.marketOpen === false;
  const normalized = deriveGradeAndQuality({
    rawQualityScore: rawQuality,
    edgeR,
    costR,
    watchOnly: setup === "directional_bias",
    blocked,
    stale,
    marketClosed,
  });
  const GRADE_ORDER: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };
  const storedGrade = str(r.grade);
  const effectiveGrade =
    storedGrade &&
    GRADE_ORDER[storedGrade] &&
    GRADE_ORDER[storedGrade] < GRADE_ORDER[normalized.grade]
      ? (storedGrade as "A" | "B" | "C" | "D")
      : normalized.grade;
  return {
    id: String(r.id),
    symbol: String(r.symbol),
    market: String(r.market),
    timeframe: String(r.timeframe),
    direction: String(r.direction),
    strength: num0(r.strength),
    qualityScore: normalized.qualityScore,
    regime: str(r.regime),
    grade: effectiveGrade,
    setup,
    setupLabel: str(r.setup_label),
    entry: num0(r.entry),
    stopLoss: num0(r.stop_loss),
    takeProfit: num0(r.take_profit),
    riskReward: num0(r.risk_reward),
    timeHorizon: String(r.time_horizon ?? "intraday"),
    stopAtr: num(r.stop_atr),
    trigger: str(r.trigger),
    triggerBar: str(r.trigger_bar),
    signalTs: num(r.signal_ts),
    confluence: num(r.confluence),
    prob: num(r.prob),
    edgeR,
    grossEdgeR: num(r.gross_edge_r),
    measuredSlippageR: num(r.measured_slippage_r),
    spreadAtSignalPct: num(r.spread_at_signal_pct),
    gateStates: parse<Record<string, boolean> | null>(r.gate_states, null),
    taken: bool(r.taken),
    costPct: num(r.cost_pct),
    costR,
    dataQuality: dq,
    pattern5y: parse<Record<string, unknown> | null>(r.pattern_5y, null),
    sessionLabel: str(r.session_label),
    eventRisk: str(r.event_risk),
    factors: parse(r.factors, []),
    sentiment: parse(r.sentiment, null),
    levels: parse(r.levels, []),
    newsUsed: parse(r.news_used, []),
    validation: parse(r.validation, []),
    rationale: str(r.rationale),
    source: String(r.source ?? "manual"),
    taskId: str(r.task_id),
    ...(() => {
      const rawStatus = String(r.status ?? "open");
      const rawExitReason = str(r.exit_reason);
      const rawRMultiple = num(r.r_multiple);
      const rawNetR = num(r.net_r);
      const rawPnlPct = num(r.pnl_pct);
      const isLegacyZeroGapWin =
        rawStatus === "win" &&
        rawRMultiple === 0 &&
        (rawPnlPct ?? 0) === 0 &&
        (rawNetR ?? 0) <= 0;
      return {
        status: isLegacyZeroGapWin ? "expired" : rawStatus,
        exitReason: isLegacyZeroGapWin ? "gap_beyond_tp" : rawExitReason,
        pnlPct: rawPnlPct,
        rMultiple: rawRMultiple,
        netR: isLegacyZeroGapWin ? 0 : rawNetR,
      };
    })(),
    exitTs: num(r.exit_ts),
    exitPrice: num(r.exit_price),
    entryPrice: num(r.entry_price),
    barsHeld: num(r.bars_held),
    maxFavorable: num(r.max_favorable),
    maxAdverse: num(r.max_adverse),
    mfeR: num(r.mfe_r),
    maeR: num(r.mae_r),
    evalInterval: str(r.eval_interval),
    checkedAt: num(r.checked_at),
    createdAt: num0(r.created_at),
    analyzedAt: num(r.analyzed_at),
    tradePlan: parse(r.plan, null),
    indicators: parse(r.indicators, null),
  };
}

function dedupeSignalRows<
  T extends { id: string; symbol: string; timeframe: string; direction: string; status: string },
>(rows: T[]): T[] {
  const seenIds = new Set<string>();
  const seenOpenKeys = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    if (row.status === "open") {
      const openKey = `${row.symbol}|${row.timeframe}|${row.direction}`;
      if (seenOpenKeys.has(openKey)) continue;
      seenOpenKeys.add(openKey);
    }
    out.push(row);
  }
  return out;
}

const SIGNAL_WITH_PLAN =
  "SELECT s.*, p.plan AS plan, p.indicators AS indicators FROM signals s LEFT JOIN signal_plans p ON p.signal_id = s.id";

function chatSessionFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    title: String(r.title),
    createdAt: num0(r.created_at),
    updatedAt: num(r.updated_at) ?? num0(r.created_at),
    messageCount: num0(r.message_count),
    summary: str(r.summary),
  };
}

function chatMessageFromRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    sessionId: String(r.session_id),
    role: String(r.role),
    content: String(r.content),
    toolName: str(r.tool_name),
    toolArgs: str(r.tool_args),
    toolMeta: str(r.tool_meta),
    clientId: str(r.client_id),
    status: String(r.status ?? "done") as "pending" | "done" | "error",
    createdAt: num0(r.created_at),
    attachments: parse<any[]>(r.attachments, []),
  };
}

export function createRepo(db: D1LikeDatabase, userId: string | null = null) {
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
  const first = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]) =>
    (await db.prepare(sql).bind(...args).first<T>()) ?? null;
  const all = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]) =>
    (await db.prepare(sql).bind(...args).all<T>()).results;
  const uid = () => randomUUID();
  const now = () => Date.now();

  // Only market_data_order and user_trading_pause are user-scoped.
  // global_kill_switch is strictly global across all users.
  const USER_SETTINGS = new Set(["market_data_order", "user_trading_pause"]);
  const settingKey = (key: string) =>
    userId && USER_SETTINGS.has(key) ? `user:${userId}:${key}` : key;

  const changed = async (r: { meta?: { changes?: number } }, id: string, status: string) => {
    const raw = r?.meta?.changes;
    if (raw !== undefined && raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return n > 0;
    }
    const row = await first<{ status?: string }>("SELECT status FROM paper_orders WHERE id = ?", id);
    return row?.status === status;
  };

  const repo = {
    db,
    userId,

    // --- Global Kill Switch (genuinely global, owner-enforced) ---
    async getGlobalKillSwitch(): Promise<GlobalKillSwitchState> {
      const r = await first<{ value: string }>(
        "SELECT value FROM settings WHERE key = ?",
        "global_kill_switch",
      );
      return parse<GlobalKillSwitchState>(r?.value, {
        engaged: false,
        engagedAt: null,
        engagedBy: null,
        engagedByUsername: null,
        reason: null,
      });
    },

    async setGlobalKillSwitch(input: {
      engaged: boolean;
      actorUserId: string;
      actorUsername: string;
      reason?: string | null;
    }): Promise<GlobalKillSwitchState> {
      const ts = now();
      const value: GlobalKillSwitchState = input.engaged
        ? {
            engaged: true,
            engagedAt: new Date(ts).toISOString(),
            engagedBy: input.actorUserId,
            engagedByUsername: input.actorUsername,
            reason: input.reason?.trim().slice(0, 240) || "Manual emergency halt",
          }
        : {
            engaged: false,
            engagedAt: null,
            engagedBy: null,
            engagedByUsername: null,
            reason: input.reason?.trim().slice(0, 240) || "Released by owner",
          };

      await db.batch([
        db
          .prepare(
            "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          )
          .bind("global_kill_switch", JSON.stringify(value), ts),
        db
          .prepare(
            "INSERT INTO kill_switch_audit (id, action, actor_user_id, actor_username, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(
            uid(),
            input.engaged ? "engage" : "release",
            input.actorUserId,
            input.actorUsername,
            value.reason,
            ts,
          ),
      ]);
      return value;
    },

    async listKillSwitchAudit(limit = 20): Promise<KillSwitchAuditEntry[]> {
      const rows = await all<Record<string, unknown>>(
        "SELECT * FROM kill_switch_audit ORDER BY created_at DESC LIMIT ?",
        Math.min(Math.max(limit, 1), 100),
      );
      return rows.map((r) => ({
        id: String(r.id),
        action: String(r.action) as "engage" | "release",
        actorUserId: String(r.actor_user_id),
        actorUsername: String(r.actor_username),
        reason: str(r.reason),
        createdAt: num0(r.created_at),
      }));
    },

    async getPersonalPause(): Promise<{ paused: boolean; pausedAt: string | null }> {
      return this.getSetting("user_trading_pause", { paused: false, pausedAt: null });
    },

    async setPersonalPause(paused: boolean): Promise<{ paused: boolean; pausedAt: string | null }> {
      const value = paused
        ? { paused: true, pausedAt: new Date().toISOString() }
        : { paused: false, pausedAt: null };
      await this.setSetting("user_trading_pause", value);
      return value;
    },

    async isTradingBlocked(): Promise<{ blocked: boolean; reason: string | null }> {
      const g = await this.getGlobalKillSwitch();
      if (g.engaged) {
        return {
          blocked: true,
          reason: `Global trading kill switch is engaged${g.reason ? ` (${g.reason})` : ""}`,
        };
      }
      if (userId) {
        const p = await this.getPersonalPause();
        if (p.paused) {
          return {
            blocked: true,
            reason: "Personal trading pause is active in Settings",
          };
        }
      }
      return { blocked: false, reason: null };
    },

    // --- Owner Registration Invites ---
    async createInvite(createdBy: string, expiresInHours = 48): Promise<{
      invite: RegistrationInvite;
      code: string;
    }> {
      const code = `VIBE-${newToken().slice(0, 12).toUpperCase()}`;
      const id = uid();
      const ts = now();
      const expiresAt = ts + Math.max(1, expiresInHours) * 3_600_000;
      const preview = `${code.slice(0, 9)}...${code.slice(-3)}`;
      await run(
        "INSERT INTO registration_invites (id, code_hash, code_preview, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        sha256Hex(code),
        preview,
        createdBy,
        expiresAt,
        ts,
      );
      return {
        code,
        invite: {
          id,
          codePreview: preview,
          createdBy,
          usedBy: null,
          usedAt: null,
          expiresAt,
          createdAt: ts,
        },
      };
    },

    async listInvites(): Promise<RegistrationInvite[]> {
      const rows = await all<Record<string, unknown>>(
        "SELECT id, code_preview, created_by, used_by, used_at, expires_at, created_at FROM registration_invites ORDER BY created_at DESC LIMIT 50",
      );
      return rows.map((r) => ({
        id: String(r.id),
        codePreview: String(r.code_preview),
        createdBy: String(r.created_by),
        usedBy: str(r.used_by),
        usedAt: num(r.used_at),
        expiresAt: num0(r.expires_at),
        createdAt: num0(r.created_at),
      }));
    },

    async deleteInvite(id: string): Promise<void> {
      await run("DELETE FROM registration_invites WHERE id = ?", id);
    },

    // --- Risk Limits ---
    async getRiskLimits(): Promise<RiskLimits> {
      const targetUser = userId ?? "__global__";
      const r = await first<Record<string, unknown>>(
        "SELECT * FROM risk_limits WHERE user_id = ?",
        targetUser,
      );
      if (!r) return defaultRiskLimits(targetUser);
      return {
        userId: String(r.user_id),
        maxRiskPerTradePct: num0(r.max_risk_per_trade_pct) || 1.0,
        maxDailyLossPct: num0(r.max_daily_loss_pct) || 3.0,
        maxDrawdownPct: num0(r.max_drawdown_pct) || 10.0,
        maxOpenPositions: num0(r.max_open_positions) || 6,
        maxLeverage: num0(r.max_leverage) || 10.0,
        maxSymbolExposurePct: num0(r.max_symbol_exposure_pct) || 25.0,
        blockDuringHighImpactNews: bool(r.block_high_impact_news),
        updatedAt: num0(r.updated_at),
      };
    },

    async setRiskLimits(patch: Partial<RiskLimits>): Promise<RiskLimits> {
      const targetUser = userId ?? "__global__";
      const cur = await this.getRiskLimits();
      const clamp = (v: unknown, min: number, max: number, fb: number) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
      };
      const next: RiskLimits = {
        userId: targetUser,
        maxRiskPerTradePct: clamp(patch.maxRiskPerTradePct, 0.1, 10, cur.maxRiskPerTradePct),
        maxDailyLossPct: clamp(patch.maxDailyLossPct, 0.5, 50, cur.maxDailyLossPct),
        maxDrawdownPct: clamp(patch.maxDrawdownPct, 1, 80, cur.maxDrawdownPct),
        maxOpenPositions: Math.round(clamp(patch.maxOpenPositions, 1, 50, cur.maxOpenPositions)),
        maxLeverage: clamp(patch.maxLeverage, 1, 50, cur.maxLeverage),
        maxSymbolExposurePct: clamp(patch.maxSymbolExposurePct, 5, 100, cur.maxSymbolExposurePct),
        blockDuringHighImpactNews:
          patch.blockDuringHighImpactNews !== undefined
            ? Boolean(patch.blockDuringHighImpactNews)
            : cur.blockDuringHighImpactNews,
        updatedAt: now(),
      };

      await run(
        `INSERT INTO risk_limits (
          user_id, max_risk_per_trade_pct, max_daily_loss_pct, max_drawdown_pct,
          max_open_positions, max_leverage, max_symbol_exposure_pct, block_high_impact_news, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          max_risk_per_trade_pct = excluded.max_risk_per_trade_pct,
          max_daily_loss_pct = excluded.max_daily_loss_pct,
          max_drawdown_pct = excluded.max_drawdown_pct,
          max_open_positions = excluded.max_open_positions,
          max_leverage = excluded.max_leverage,
          max_symbol_exposure_pct = excluded.max_symbol_exposure_pct,
          block_high_impact_news = excluded.block_high_impact_news,
          updated_at = excluded.updated_at`,
        next.userId,
        next.maxRiskPerTradePct,
        next.maxDailyLossPct,
        next.maxDrawdownPct,
        next.maxOpenPositions,
        next.maxLeverage,
        next.maxSymbolExposurePct,
        next.blockDuringHighImpactNews ? 1 : 0,
        next.updatedAt,
      );
      return next;
    },

    // --- Paper Accounts & Orders ---
    async listAccounts() {
      if (userId) {
        return (
          await all<Record<string, unknown>>(
            "SELECT * FROM paper_accounts WHERE user_id = ? ORDER BY created_at ASC",
            userId,
          )
        ).map(accountFromRow);
      }
      return (
        await all<Record<string, unknown>>("SELECT * FROM paper_accounts ORDER BY created_at ASC")
      ).map(accountFromRow);
    },

    async getAccount(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM paper_accounts WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM paper_accounts WHERE id = ?", id);
      return r ? accountFromRow(r) : null;
    },

    async createAccount({
      name,
      baseCurrency,
      startingCash,
    }: {
      name: string;
      baseCurrency: string;
      startingCash: number;
    }) {
      const row = {
        id: uid(),
        userId,
        name,
        baseCurrency,
        cash: startingCash,
        startingCash,
        createdAt: now(),
      };
      await run(
        "INSERT INTO paper_accounts (id, user_id, name, base_currency, cash, starting_cash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        row.id,
        userId,
        row.name,
        row.baseCurrency,
        row.cash,
        row.startingCash,
        row.createdAt,
      );
      return row;
    },

    async deleteAccount(id: string) {
      if (userId && !(await this.getAccount(id))) return;
      await run("DELETE FROM paper_protective_orders WHERE account_id = ?", id);
      await run("DELETE FROM paper_orders WHERE account_id = ?", id);
      await run("DELETE FROM paper_accounts WHERE id = ?", id);
    },

    async listOrders(accountId: string) {
      if (userId && !(await this.getAccount(accountId))) return [];
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM paper_orders WHERE account_id = ? ORDER BY created_at ASC, id ASC",
          accountId,
        )
      ).map(orderFromRow);
    },

    async getOrder(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT o.* FROM paper_orders o JOIN paper_accounts a ON a.id = o.account_id WHERE o.id = ? AND a.user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM paper_orders WHERE id = ?", id);
      return r ? orderFromRow(r) : null;
    },

    async listPendingLimitOrders(accountId: string) {
      if (userId && !(await this.getAccount(accountId))) return [];
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM paper_orders WHERE account_id = ? AND status = 'pending' ORDER BY created_at ASC",
          accountId,
        )
      ).map(orderFromRow);
    },

    async createOrder(input: {
      accountId: string;
      symbol: string;
      market: string;
      side: "buy" | "sell";
      type: "market" | "limit" | "stop_market" | "stop_limit";
      qty: number;
      limitPrice: number | null;
      stopPrice?: number | null;
      note: string | null;
      source: string;
      exitReason?: string | null;
      protectiveOrderId?: string | null;
      attachedStopLoss?: number | null;
      attachedTakeProfit?: number | null;
      attachedTrailingStopPct?: number | null;
      feeCurrency?: string | null;
      actorType?: PaperActorType;
      actorId?: string | null;
      internalProtectiveExit?: boolean;
    }) {
      if (userId && !(await this.getAccount(input.accountId))) {
        throw new Error("Account not found");
      }
      const isInternalProtectiveExit =
        input.internalProtectiveExit === true ||
        input.source === "stop_out" ||
        (typeof input.source === "string" && input.source.startsWith("protective_"));
      if (!isInternalProtectiveExit) {
        const blocked = await this.isTradingBlocked();
        if (blocked.blocked) {
          throw new Error(blocked.reason ?? "Trading is currently blocked.");
        }
      }
      const { timeInForce, expiresAt } = parseOrderTif(input.note ?? null);
      const { internalProtectiveExit: _internalFlag, ...orderFields } = input;
      const inferredActorType: PaperActorType =
        input.actorType ??
        (input.source === "agent"
          ? "agent"
          : input.source === "stop_out" || (typeof input.source === "string" && input.source.startsWith("protective_"))
            ? "system"
            : input.source === "automation" || input.source === "signal_task"
              ? "automation"
              : "user");
      const row = {
        id: uid(),
        ...orderFields,
        stopPrice: input.stopPrice ?? null,
        status: "pending",
        filledPrice: null,
        filledQty: null,
        originalFilledPrice: null,
        entryEditedAt: null,
        entryEditReason: null,
        actorType: inferredActorType,
        actorId: input.actorId ?? userId ?? null,
        fee: 0,
        feeCurrency: input.feeCurrency ?? "USD",
        slippage: 0,
        spreadCost: 0,
        swapCost: 0,
        exitReason: input.exitReason ?? null,
        rMultiple: null,
        protectiveOrderId: input.protectiveOrderId ?? null,
        attachedStopLoss: input.attachedStopLoss ?? null,
        attachedTakeProfit: input.attachedTakeProfit ?? null,
        attachedTrailingStopPct: input.attachedTrailingStopPct ?? null,
        timeInForce,
        expiresAt,
        createdAt: now(),
        filledAt: null,
      };
      await run(
        `INSERT INTO paper_orders (
          id, account_id, symbol, market, side, type, qty, limit_price, stop_price, status,
          fee, fee_currency, slippage, spread_cost, swap_cost, exit_reason, protective_order_id,
          attached_stop_loss, attached_take_profit, attached_trailing_stop_pct,
          actor_type, actor_id, note, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.accountId,
        row.symbol,
        row.market,
        row.side,
        row.type,
        row.qty,
        row.limitPrice,
        row.stopPrice,
        row.status,
        row.fee,
        row.feeCurrency,
        row.slippage,
        row.spreadCost,
        row.swapCost,
        row.exitReason,
        row.protectiveOrderId,
        row.attachedStopLoss,
        row.attachedTakeProfit,
        row.attachedTrailingStopPct,
        row.actorType,
        row.actorId,
        row.note,
        row.source,
        row.createdAt,
      );
      return row;
    },

    async updatePendingOrder(
      id: string,
      patch: Partial<{
        type: "limit" | "stop_market" | "stop_limit";
        limitPrice: number | null;
        stopPrice: number | null;
        attachedStopLoss: number | null;
        attachedTakeProfit: number | null;
        attachedTrailingStopPct: number | null;
        note: string | null;
      }>,
    ) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.type !== undefined) sets.push("type = ?"), vals.push(patch.type);
      if (patch.limitPrice !== undefined) sets.push("limit_price = ?"), vals.push(patch.limitPrice);
      if (patch.stopPrice !== undefined) sets.push("stop_price = ?"), vals.push(patch.stopPrice);
      if (patch.attachedStopLoss !== undefined)
        sets.push("attached_stop_loss = ?"), vals.push(patch.attachedStopLoss);
      if (patch.attachedTakeProfit !== undefined)
        sets.push("attached_take_profit = ?"), vals.push(patch.attachedTakeProfit);
      if (patch.attachedTrailingStopPct !== undefined)
        sets.push("attached_trailing_stop_pct = ?"), vals.push(patch.attachedTrailingStopPct);
      if (patch.note !== undefined) sets.push("note = ?"), vals.push(patch.note);
      if (!sets.length) return this.getOrder(id);
      vals.push(id);
      if (userId) {
        vals.push(userId);
        await run(
          `UPDATE paper_orders SET ${sets.join(", ")} WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)`,
          ...vals,
        );
      } else {
        await run(
          `UPDATE paper_orders SET ${sets.join(", ")} WHERE id = ? AND status = 'pending'`,
          ...vals,
        );
      }
      return this.getOrder(id);
    },

    async fillOrder(
      id: string,
      fill: {
        filledPrice: number;
        filledQty: number;
        fee: number;
        feeCurrency?: string;
        filledAt: number;
        slippage?: number;
        spreadCost?: number;
        swapCost?: number;
        exitReason?: string | null;
        rMultiple?: number | null;
      },
    ) {
      const feeCurrency = fill.feeCurrency ?? "USD";
      const r = userId
        ? await run(
            `UPDATE paper_orders
             SET status = 'filled',
                 filled_price = ?,
                 original_filled_price = COALESCE(original_filled_price, ?),
                 filled_qty = ?,
                 fee = ?,
                 fee_currency = ?,
                 slippage = ?,
                 spread_cost = ?,
                 swap_cost = ?,
                 exit_reason = COALESCE(?, exit_reason),
                 r_multiple = ?,
                 filled_at = ?
             WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)`,
            fill.filledPrice,
            fill.filledPrice,
            fill.filledQty,
            fill.fee,
            feeCurrency,
            fill.slippage ?? 0,
            fill.spreadCost ?? 0,
            fill.swapCost ?? 0,
            fill.exitReason ?? null,
            fill.rMultiple ?? null,
            fill.filledAt,
            id,
            userId,
          )
        : await run(
            `UPDATE paper_orders
             SET status = 'filled',
                 filled_price = ?,
                 original_filled_price = COALESCE(original_filled_price, ?),
                 filled_qty = ?,
                 fee = ?,
                 fee_currency = ?,
                 slippage = ?,
                 spread_cost = ?,
                 swap_cost = ?,
                 exit_reason = COALESCE(?, exit_reason),
                 r_multiple = ?,
                 filled_at = ?
             WHERE id = ? AND status = 'pending'`,
            fill.filledPrice,
            fill.filledPrice,
            fill.filledQty,
            fill.fee,
            feeCurrency,
            fill.slippage ?? 0,
            fill.spreadCost ?? 0,
            fill.swapCost ?? 0,
            fill.exitReason ?? null,
            fill.rMultiple ?? null,
            fill.filledAt,
            id,
          );
      return await changed(r, id, "filled");
    },

    async appendPaperAudit(input: {
      accountId: string;
      symbol?: string | null;
      entityType: PaperAuditLogEntry["entityType"];
      entityId: string;
      action: PaperAuditLogEntry["action"];
      actorType: PaperActorType;
      actorId?: string | null;
      before?: Record<string, unknown> | null;
      after?: Record<string, unknown> | null;
      reason?: string | null;
    }): Promise<PaperAuditLogEntry> {
      const entry: PaperAuditLogEntry = {
        id: uid(),
        userId: userId ?? null,
        accountId: input.accountId,
        symbol: input.symbol ?? null,
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        actorType: input.actorType,
        actorId: input.actorId ?? userId ?? null,
        before: input.before ?? null,
        after: input.after ?? null,
        reason: input.reason ?? null,
        createdAt: now(),
      };
      await run(
        `INSERT INTO paper_audit_log (
          id, user_id, account_id, symbol, entity_type, entity_id,
          action, actor_type, actor_id, before_json, after_json, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        entry.id,
        entry.userId,
        entry.accountId,
        entry.symbol,
        entry.entityType,
        entry.entityId,
        entry.action,
        entry.actorType,
        entry.actorId,
        entry.before ? JSON.stringify(entry.before) : null,
        entry.after ? JSON.stringify(entry.after) : null,
        entry.reason,
        entry.createdAt,
      );
      return entry;
    },

    async listPaperAudit(
      accountId: string,
      opts?: { symbol?: string | null; limit?: number },
    ): Promise<PaperAuditLogEntry[]> {
      if (userId && !(await this.getAccount(accountId))) return [];
      const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 500);
      const rows = opts?.symbol
        ? await all<Record<string, unknown>>(
            `SELECT * FROM paper_audit_log
             WHERE account_id = ? AND symbol = ?
             ORDER BY created_at DESC LIMIT ?`,
            accountId,
            opts.symbol,
            limit,
          )
        : await all<Record<string, unknown>>(
            `SELECT * FROM paper_audit_log
             WHERE account_id = ?
             ORDER BY created_at DESC LIMIT ?`,
            accountId,
            limit,
          );
      return rows.map((r) => ({
        id: String(r.id),
        userId: str(r.user_id),
        accountId: String(r.account_id),
        symbol: str(r.symbol),
        entityType: String(r.entity_type) as PaperAuditLogEntry["entityType"],
        entityId: String(r.entity_id),
        action: String(r.action) as PaperAuditLogEntry["action"],
        actorType: String(r.actor_type) as PaperActorType,
        actorId: str(r.actor_id),
        before: parse<Record<string, unknown> | null>(r.before_json, null),
        after: parse<Record<string, unknown> | null>(r.after_json, null),
        reason: str(r.reason),
        createdAt: num0(r.created_at),
      }));
    },

    async repairFilledOrderEntry(input: {
      orderId: string;
      newFilledPrice: number;
      reason: string;
      actorType?: PaperActorType;
      actorId?: string | null;
    }) {
      const cleanReason = String(input.reason ?? "").trim().slice(0, 400);
      if (!cleanReason) {
        throw new Error("A non-empty audit reason is required to edit a filled order's entry price.");
      }
      if (!Number.isFinite(input.newFilledPrice) || input.newFilledPrice <= 0) {
        throw new Error("New entry price must be a positive finite number.");
      }
      const existing = await this.getOrder(input.orderId);
      if (!existing) throw new Error("Filled order not found.");
      if (existing.status !== "filled") {
        throw new Error("Only filled orders can have their entry price repaired.");
      }
      const editTs = Math.max(now(), (existing.entryEditedAt ?? 0) + 1);
      const r = userId
        ? await run(
            `UPDATE paper_orders
             SET filled_price = ?,
                 original_filled_price = COALESCE(original_filled_price, filled_price),
                 entry_edited_at = ?,
                 entry_edit_reason = ?
             WHERE id = ? AND status = 'filled'
               AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)`,
            input.newFilledPrice,
            editTs,
            cleanReason,
            input.orderId,
            userId,
          )
        : await run(
            `UPDATE paper_orders
             SET filled_price = ?,
                 original_filled_price = COALESCE(original_filled_price, filled_price),
                 entry_edited_at = ?,
                 entry_edit_reason = ?
             WHERE id = ? AND status = 'filled'`,
            input.newFilledPrice,
            editTs,
            cleanReason,
            input.orderId,
          );
      const updatedCount = Number(r?.meta?.changes ?? 0);
      if (updatedCount <= 0) {
        throw new Error("Entry price repair did not update any filled order.");
      }
      const updated = await this.getOrder(input.orderId);
      await this.appendPaperAudit({
        accountId: existing.accountId,
        symbol: existing.symbol,
        entityType: "order",
        entityId: existing.id,
        action: "entry_repaired",
        actorType: input.actorType ?? "user",
        actorId: input.actorId ?? userId ?? null,
        before: {
          filledPrice: existing.filledPrice,
          originalFilledPrice: existing.originalFilledPrice ?? existing.filledPrice,
          entryEditedAt: existing.entryEditedAt,
          entryEditReason: existing.entryEditReason,
        },
        after: {
          filledPrice: updated?.filledPrice ?? input.newFilledPrice,
          originalFilledPrice: updated?.originalFilledPrice ?? existing.originalFilledPrice ?? existing.filledPrice,
          entryEditedAt: editTs,
          entryEditReason: cleanReason,
        },
        reason: cleanReason,
      });
      return updated;
    },

    async cancelOrder(id: string) {
      const r = userId
        ? await run(
            "UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)",
            id,
            userId,
          )
        : await run(
            "UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND status = 'pending'",
            id,
          );
      return await changed(r, id, "canceled");
    },

    async expireOrder(id: string) {
      const r = userId
        ? await run(
            "UPDATE paper_orders SET status = 'expired', exit_reason = 'expired' WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)",
            id,
            userId,
          )
        : await run(
            "UPDATE paper_orders SET status = 'expired', exit_reason = 'expired' WHERE id = ? AND status = 'pending'",
            id,
          );
      return await changed(r, id, "expired");
    },

    async updateCash(accountId: string, delta: number) {
      if (userId) {
        await run(
          "UPDATE paper_accounts SET cash = cash + ? WHERE id = ? AND user_id = ?",
          delta,
          accountId,
          userId,
        );
      } else {
        await run("UPDATE paper_accounts SET cash = cash + ? WHERE id = ?", delta, accountId);
      }
    },

    // --- Paper Protective Orders (SL / TP / Trailing / Breakeven / OCO) ---
    async listProtectiveOrders(accountId: string, activeOnly = false): Promise<ProtectiveOrder[]> {
      if (userId && !(await this.getAccount(accountId))) return [];
      const sql = activeOnly
        ? "SELECT * FROM paper_protective_orders WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC"
        : "SELECT * FROM paper_protective_orders WHERE account_id = ? ORDER BY created_at DESC LIMIT 100";
      return (await all<Record<string, unknown>>(sql, accountId)).map(protectiveFromRow);
    },

    async getProtectiveOrder(id: string): Promise<ProtectiveOrder | null> {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT p.* FROM paper_protective_orders p JOIN paper_accounts a ON a.id = p.account_id WHERE p.id = ? AND a.user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>(
            "SELECT * FROM paper_protective_orders WHERE id = ?",
            id,
          );
      return r ? protectiveFromRow(r) : null;
    },

    async createProtectiveOrder(input: {
      accountId: string;
      symbol: string;
      side: "buy" | "sell";
      kind: ProtectiveOrder["kind"];
      qty: number;
      triggerPrice: number;
      trailDistance?: number | null;
      highWaterMark?: number | null;
      ocoGroupId?: string | null;
      parentOrderId?: string | null;
      note?: string | null;
    }): Promise<ProtectiveOrder> {
      if (userId && !(await this.getAccount(input.accountId))) {
        throw new Error("Account not found");
      }
      const id = uid();
      const ts = now();
      await run(
        `INSERT INTO paper_protective_orders (
          id, account_id, symbol, side, kind, qty, trigger_price,
          trail_distance, high_water_mark, oco_group_id, parent_order_id,
          status, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        id,
        input.accountId,
        input.symbol,
        input.side,
        input.kind,
        input.qty,
        input.triggerPrice,
        input.trailDistance ?? null,
        input.highWaterMark ?? null,
        input.ocoGroupId ?? null,
        input.parentOrderId ?? null,
        input.note ?? null,
        ts,
      );
      const created = await first<Record<string, unknown>>(
        "SELECT * FROM paper_protective_orders WHERE id = ?",
        id,
      );
      return protectiveFromRow(created!);
    },

    async updateProtectiveOrder(
      id: string,
      patch: Partial<{
        triggerPrice: number;
        highWaterMark: number;
        status: ProtectiveOrder["status"];
        triggeredOrderId: string | null;
        triggeredAt: number | null;
      }>,
    ): Promise<void> {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.triggerPrice !== undefined) sets.push("trigger_price = ?"), vals.push(patch.triggerPrice);
      if (patch.highWaterMark !== undefined)
        sets.push("high_water_mark = ?"), vals.push(patch.highWaterMark);
      if (patch.status !== undefined) sets.push("status = ?"), vals.push(patch.status);
      if (patch.triggeredOrderId !== undefined)
        sets.push("triggered_order_id = ?"), vals.push(patch.triggeredOrderId);
      if (patch.triggeredAt !== undefined) sets.push("triggered_at = ?"), vals.push(patch.triggeredAt);
      if (!sets.length) return;
      vals.push(id);
      if (userId) {
        vals.push(userId);
        await run(
          `UPDATE paper_protective_orders SET ${sets.join(", ")} WHERE id = ? AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)`,
          ...vals,
        );
      } else {
        await run(`UPDATE paper_protective_orders SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
    },

    async cancelOcoSiblings(accountId: string, ocoGroupId: string, excludeId: string): Promise<void> {
      await run(
        "UPDATE paper_protective_orders SET status = 'canceled' WHERE account_id = ? AND oco_group_id = ? AND id != ? AND status = 'active'",
        accountId,
        ocoGroupId,
        excludeId,
      );
    },

    async cancelProtectiveOrdersForSymbol(accountId: string, symbol: string): Promise<void> {
      if (userId && !(await this.getAccount(accountId))) return;
      await run(
        "UPDATE paper_protective_orders SET status = 'canceled' WHERE account_id = ? AND symbol = ? AND status = 'active'",
        accountId,
        symbol,
      );
    },

    async listPaperSlippageRecords(limit = 500): Promise<
      Array<{
        symbol: string;
        market: string;
        kind: "stop_loss" | "take_profit" | "trailing_stop" | "breakeven" | "market" | "limit";
        side: "buy" | "sell";
        triggerPrice: number | null;
        filledPrice: number;
        recordedSlippagePrice: number | null;
        plannedRiskPrice: number | null;
        filledAt: number;
      }>
    > {
      const lim = Math.min(Math.max(limit, 1), 1000);
      const acctFilter = userId
        ? "AND o.account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)"
        : "";
      const args: unknown[] = userId ? [userId, lim] : [lim];

      // 1) Triggered protective orders (SL / TP / Trailing / Breakeven) joined to closing & parent entry orders
      const protRows = await all<Record<string, unknown>>(
        `SELECT p.symbol, o.market, p.kind, p.side, p.trigger_price, o.filled_price,
                o.slippage, o.filled_at, parent.filled_price AS parent_entry_price,
                parent.attached_stop_loss AS parent_sl
         FROM paper_protective_orders p
         JOIN paper_orders o ON o.id = p.triggered_order_id
         LEFT JOIN paper_orders parent ON parent.id = p.parent_order_id
         WHERE p.status = 'triggered' AND o.status = 'filled' AND o.filled_price IS NOT NULL
         ${acctFilter}
         ORDER BY o.filled_at DESC LIMIT ?`,
        ...args,
      );

      const out: Array<{
        symbol: string;
        market: string;
        kind: "stop_loss" | "take_profit" | "trailing_stop" | "breakeven" | "market" | "limit";
        side: "buy" | "sell";
        triggerPrice: number | null;
        filledPrice: number;
        recordedSlippagePrice: number | null;
        plannedRiskPrice: number | null;
        filledAt: number;
      }> = [];

      const seenOrderIds = new Set<string>();
      for (const r of protRows) {
        const filledPrice = num(r.filled_price);
        if (!(filledPrice != null && filledPrice > 0)) continue;
        const triggerPrice = num(r.trigger_price);
        const parentEntry = num(r.parent_entry_price);
        const parentSl = num(r.parent_sl) ?? triggerPrice;
        const plannedRisk =
          parentEntry != null && parentSl != null && Math.abs(parentEntry - parentSl) > 0
            ? Math.abs(parentEntry - parentSl)
            : null;
        const rawKind = String(r.kind ?? "stop_loss");
        const kind = (
          ["stop_loss", "take_profit", "trailing_stop", "breakeven"].includes(rawKind)
            ? rawKind
            : "stop_loss"
        ) as "stop_loss" | "take_profit" | "trailing_stop" | "breakeven";
        out.push({
          symbol: String(r.symbol),
          market: String(r.market ?? "forex"),
          kind,
          side: String(r.side) === "sell" ? "sell" : "buy",
          triggerPrice,
          filledPrice,
          recordedSlippagePrice: num(r.slippage),
          plannedRiskPrice: plannedRisk,
          filledAt: num0(r.filled_at),
        });
      }

      // 2) Filled orders with explicit non-zero recorded slippage (excluding those already captured)
      const orderRows = await all<Record<string, unknown>>(
        `SELECT o.id, o.symbol, o.market, o.type, o.side, o.filled_price, o.slippage,
                o.attached_stop_loss, o.exit_reason, o.filled_at, o.protective_order_id
         FROM paper_orders o
         WHERE o.status = 'filled' AND o.filled_price IS NOT NULL
           AND o.slippage > 0 AND o.protective_order_id IS NULL
         ${acctFilter}
         ORDER BY o.filled_at DESC LIMIT ?`,
        ...args,
      );
      for (const r of orderRows) {
        const oid = String(r.id);
        if (seenOrderIds.has(oid)) continue;
        seenOrderIds.add(oid);
        const filledPrice = num(r.filled_price);
        if (!(filledPrice != null && filledPrice > 0)) continue;
        const attachedSl = num(r.attached_stop_loss);
        const plannedRisk =
          attachedSl != null && Math.abs(filledPrice - attachedSl) > 0
            ? Math.abs(filledPrice - attachedSl)
            : null;
        const exitReason = str(r.exit_reason);
        const kind =
          exitReason === "stop_loss"
            ? "stop_loss"
            : exitReason === "take_profit"
              ? "take_profit"
              : String(r.type) === "limit"
                ? "limit"
                : "market";
        out.push({
          symbol: String(r.symbol),
          market: String(r.market ?? "forex"),
          kind,
          side: String(r.side) === "sell" ? "sell" : "buy",
          triggerPrice: null,
          filledPrice,
          recordedSlippagePrice: num(r.slippage),
          plannedRiskPrice: plannedRisk,
          filledAt: num0(r.filled_at),
        });
      }

      return out;
    },

    async listRecentSlExits(
      accountId: string,
      sinceMs: number,
    ): Promise<
      Array<{
        orderId: string;
        symbol: string;
        direction: "buy" | "sell";
        closedDirection: "buy" | "sell";
        exitReason: string;
        closedAt: number;
        rMultiple: number | null;
        exitPrice: number | null;
      }>
    > {
      if (userId && !(await this.getAccount(accountId))) return [];
      const rows = await all<Record<string, unknown>>(
        `SELECT o.id AS order_id, o.symbol, o.side AS closing_side, o.exit_reason, o.filled_at, o.r_multiple, o.filled_price
         FROM paper_orders o
         WHERE o.account_id = ?
           AND o.status = 'filled'
           AND o.filled_at >= ?
           AND o.exit_reason IN ('stop_loss', 'trailing_stop', 'margin_stop_out')
         ORDER BY o.filled_at DESC LIMIT 100`,
        accountId,
        sinceMs,
      );
      return rows.map((r) => {
        // Closing order side is OPPOSITE to the position direction that was stopped out:
        // e.g. a SELL position is closed by a BUY SL order -> closedDirection = 'sell'.
        const closingSide = String(r.closing_side) === "sell" ? "sell" : "buy";
        const closedDirection: "buy" | "sell" = closingSide === "buy" ? "sell" : "buy";
        return {
          orderId: String(r.order_id ?? ""),
          symbol: String(r.symbol).toUpperCase(),
          direction: closedDirection,
          closedDirection,
          exitReason: String(r.exit_reason ?? "stop_loss"),
          closedAt: num0(r.filled_at),
          rMultiple: num(r.r_multiple),
          exitPrice: num(r.filled_price),
        };
      });
    },

    // --- Trade Journal ---
    async listJournal(limit = 100): Promise<JournalEntry[]> {
      const rows = userId
        ? await all<Record<string, unknown>>(
            "SELECT * FROM trade_journal WHERE user_id = ? ORDER BY COALESCE(closed_at, opened_at) DESC LIMIT ?",
            userId,
            Math.min(limit, 500),
          )
        : await all<Record<string, unknown>>(
            "SELECT * FROM trade_journal ORDER BY COALESCE(closed_at, opened_at) DESC LIMIT ?",
            Math.min(limit, 500),
          );
      return rows.map(journalFromRow);
    },

    async insertJournalEntry(
      input: Omit<JournalEntry, "id" | "userId" | "createdAt"> & { userId?: string | null },
    ): Promise<JournalEntry> {
      const id = uid();
      const ts = now();
      const targetUser = input.userId ?? userId ?? "";
      // Prevent duplicate journal rows for the same closing order or identical trade signature
      if (input.orderId) {
        const existingByOrder = targetUser
          ? await first<Record<string, unknown>>(
              "SELECT * FROM trade_journal WHERE user_id = ? AND order_id = ? LIMIT 1",
              targetUser,
              input.orderId,
            )
          : await first<Record<string, unknown>>(
              "SELECT * FROM trade_journal WHERE order_id = ? LIMIT 1",
              input.orderId,
            );
        if (existingByOrder) return journalFromRow(existingByOrder);
      }
      if (input.closedAt != null && input.exitPrice != null && input.pnlUsd != null) {
        const windowStart = input.closedAt - 60_000;
        const windowEnd = input.closedAt + 60_000;
        const candidates = targetUser
          ? await all<Record<string, unknown>>(
              `SELECT * FROM trade_journal
               WHERE user_id = ? AND UPPER(symbol) = UPPER(?) AND side = ?
                 AND closed_at >= ? AND closed_at <= ?
               LIMIT 10`,
              targetUser,
              input.symbol,
              input.side,
              windowStart,
              windowEnd,
            )
          : await all<Record<string, unknown>>(
              `SELECT * FROM trade_journal
               WHERE UPPER(symbol) = UPPER(?) AND side = ?
                 AND closed_at >= ? AND closed_at <= ?
               LIMIT 10`,
              input.symbol,
              input.side,
              windowStart,
              windowEnd,
            );
        const dup = candidates.map(journalFromRow).find(
          (c) =>
            (c.accountId ?? null) === (input.accountId ?? null) &&
            Math.abs(c.qty - input.qty) < 1e-6 &&
            Math.abs(c.entryPrice - input.entryPrice) < 1e-6 &&
            c.exitPrice != null &&
            Math.abs(c.exitPrice - input.exitPrice!) < 1e-6 &&
            c.pnlUsd != null &&
            Math.abs(c.pnlUsd - input.pnlUsd!) < 0.01,
        );
        if (dup) return dup;
      }

      await run(
        `INSERT INTO trade_journal (
          id, user_id, account_id, order_id, symbol, market, side, qty,
          entry_price, exit_price, gross_pnl_usd, fees_usd, pnl_usd, r_multiple, strategy_tag, setup_tag,
          session_label, emotion, mistakes, notes, opened_at, closed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        targetUser || null,
        input.accountId,
        input.orderId,
        input.symbol,
        input.market,
        input.side,
        input.qty,
        input.entryPrice,
        input.exitPrice,
        input.grossPnlUsd ?? null,
        input.feesUsd ?? null,
        input.pnlUsd,
        input.rMultiple,
        input.strategyTag,
        input.setupTag,
        input.sessionLabel,
        input.emotion,
        JSON.stringify(input.mistakes ?? []),
        input.notes,
        input.openedAt,
        input.closedAt,
        ts,
      );
      const r = await first<Record<string, unknown>>("SELECT * FROM trade_journal WHERE id = ?", id);
      return journalFromRow(r!);
    },

    async updateJournalEntry(
      id: string,
      patch: Partial<{
        strategyTag: string | null;
        setupTag: string | null;
        emotion: string | null;
        mistakes: string[];
        notes: string | null;
      }>,
    ): Promise<JournalEntry | null> {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.strategyTag !== undefined) sets.push("strategy_tag = ?"), vals.push(patch.strategyTag);
      if (patch.setupTag !== undefined) sets.push("setup_tag = ?"), vals.push(patch.setupTag);
      if (patch.emotion !== undefined) sets.push("emotion = ?"), vals.push(patch.emotion);
      if (patch.mistakes !== undefined)
        sets.push("mistakes = ?"), vals.push(JSON.stringify(patch.mistakes));
      if (patch.notes !== undefined) sets.push("notes = ?"), vals.push(patch.notes);
      if (sets.length > 0) {
        vals.push(id);
        if (userId) {
          vals.push(userId);
          await run(`UPDATE trade_journal SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`, ...vals);
        } else {
          await run(`UPDATE trade_journal SET ${sets.join(", ")} WHERE id = ?`, ...vals);
        }
      }
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM trade_journal WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM trade_journal WHERE id = ?", id);
      return r ? journalFromRow(r) : null;
    },

    async getJournalEntry(id: string): Promise<JournalEntry | null> {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM trade_journal WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM trade_journal WHERE id = ?", id);
      return r ? journalFromRow(r) : null;
    },

    async deleteJournalEntry(id: string): Promise<void> {
      if (userId) {
        await run("DELETE FROM trade_journal WHERE id = ? AND user_id = ?", id, userId);
      } else {
        await run("DELETE FROM trade_journal WHERE id = ?", id);
      }
    },

    // --- Notification Preferences ---
    async getNotificationPreferences(targetUserId?: string): Promise<NotificationPreferences> {
      const uidTarget = targetUserId ?? userId ?? "__global__";
      const r = await first<Record<string, unknown>>(
        "SELECT * FROM notification_preferences WHERE user_id = ?",
        uidTarget,
      );
      if (!r) return defaultNotificationPreferences(uidTarget);
      const def = defaultNotificationPreferences(uidTarget);
      const cats = parse<Partial<NotificationPreferences["categories"]>>(r.categories, {});
      return {
        userId: String(r.user_id),
        minGrade: (["A", "B", "C", "D"].includes(String(r.min_grade))
          ? String(r.min_grade)
          : "C") as NotificationPreferences["minGrade"],
        quietHoursEnabled: bool(r.quiet_hours_enabled),
        quietStartUtc: num0(r.quiet_start_utc),
        quietEndUtc: num0(r.quiet_end_utc),
        categories: { ...def.categories, ...cats },
        browserPush: bool(r.browser_push),
        telegramEnabled: bool(r.telegram_enabled),
        telegramChatId: str(r.telegram_chat_id),
        telegramBotTokenEncrypted: str(r.telegram_bot_token_enc),
        updatedAt: num0(r.updated_at),
      };
    },

    async setNotificationPreferences(
      patch: Partial<NotificationPreferences>,
    ): Promise<NotificationPreferences> {
      const uidTarget = userId ?? "__global__";
      const cur = await this.getNotificationPreferences(uidTarget);
      const next: NotificationPreferences = {
        userId: uidTarget,
        minGrade: patch.minGrade ?? cur.minGrade,
        quietHoursEnabled:
          patch.quietHoursEnabled !== undefined ? patch.quietHoursEnabled : cur.quietHoursEnabled,
        quietStartUtc:
          patch.quietStartUtc !== undefined
            ? Math.max(0, Math.min(23, Math.round(Number(patch.quietStartUtc))))
            : cur.quietStartUtc,
        quietEndUtc:
          patch.quietEndUtc !== undefined
            ? Math.max(0, Math.min(23, Math.round(Number(patch.quietEndUtc))))
            : cur.quietEndUtc,
        categories: { ...cur.categories, ...(patch.categories ?? {}) },
        browserPush: patch.browserPush !== undefined ? patch.browserPush : cur.browserPush,
        telegramEnabled:
          patch.telegramEnabled !== undefined ? patch.telegramEnabled : cur.telegramEnabled,
        telegramChatId:
          patch.telegramChatId !== undefined ? patch.telegramChatId : cur.telegramChatId,
        telegramBotTokenEncrypted:
          patch.telegramBotTokenEncrypted !== undefined
            ? patch.telegramBotTokenEncrypted
            : cur.telegramBotTokenEncrypted,
        updatedAt: now(),
      };

      await run(
        `INSERT INTO notification_preferences (
          user_id, min_grade, quiet_hours_enabled, quiet_start_utc, quiet_end_utc,
          categories, browser_push, telegram_enabled, telegram_chat_id, telegram_bot_token_enc, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          min_grade = excluded.min_grade,
          quiet_hours_enabled = excluded.quiet_hours_enabled,
          quiet_start_utc = excluded.quiet_start_utc,
          quiet_end_utc = excluded.quiet_end_utc,
          categories = excluded.categories,
          browser_push = excluded.browser_push,
          telegram_enabled = excluded.telegram_enabled,
          telegram_chat_id = excluded.telegram_chat_id,
          telegram_bot_token_enc = excluded.telegram_bot_token_enc,
          updated_at = excluded.updated_at`,
        next.userId,
        next.minGrade,
        next.quietHoursEnabled ? 1 : 0,
        next.quietStartUtc,
        next.quietEndUtc,
        JSON.stringify(next.categories),
        next.browserPush ? 1 : 0,
        next.telegramEnabled ? 1 : 0,
        next.telegramChatId,
        next.telegramBotTokenEncrypted,
        next.updatedAt,
      );
      return next;
    },

    // --- Settings & KV ---
    async getSetting<T>(key: string, fallback: T): Promise<T> {
      const r = await first<{ value: string }>(
        "SELECT value FROM settings WHERE key = ?",
        settingKey(key),
      );
      return r ? parse<T>(r.value, fallback) : fallback;
    },

    async setSetting(key: string, value: unknown) {
      await run(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        settingKey(key),
        JSON.stringify(value),
        now(),
      );
    },

    async kvGet<T = unknown>(key: string): Promise<T | null> {
      const r = await first<{ value: string; expires_at: number }>(
        "SELECT value, expires_at FROM kv_cache WHERE key = ?",
        key,
      );
      if (!r) return null;
      if (Number(r.expires_at) > 0 && Number(r.expires_at) < now()) {
        await run("DELETE FROM kv_cache WHERE key = ?", key);
        return null;
      }
      return parse<T | null>(r.value, null);
    },

    async kvSet(key: string, value: unknown, ttlMs: number) {
      await run(
        "INSERT INTO kv_cache (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
        key,
        JSON.stringify(value),
        now() + ttlMs,
      );
    },

    // --- Signals ---
    async insertSignal({
      cand,
      source = "manual",
      taskId = null,
      id,
    }: {
      cand: any;
      source?: string;
      taskId?: string | null;
      id?: string;
    }) {
      const sid = id ?? uid();
      const ts = now();
      const dq = cand.dataQuality ?? null;
      const labelTs = triggerBarTs(cand.triggerBar);
      const signalTs =
        cand.signalTs ?? (labelTs != null ? labelTs + intervalMs(cand.timeframe) : null);
      const dupWhere: string[] = [
        "s.symbol = ?",
        "s.timeframe = ?",
        "s.direction = ?",
      ];
      const dupArgs: unknown[] = [cand.symbol, cand.timeframe, cand.direction];
      if (userId != null) {
        dupWhere.push("s.user_id = ?");
        dupArgs.push(userId);
      } else {
        dupWhere.push("s.user_id IS NULL");
      }
      if (signalTs != null) {
        dupWhere.push("(s.signal_ts = ? OR s.status = 'open')");
        dupArgs.push(signalTs);
      } else {
        dupWhere.push("s.status = 'open'");
      }
      const dup = await first<Record<string, unknown>>(
        `${SIGNAL_WITH_PLAN} WHERE ${dupWhere.join(" AND ")} ORDER BY s.created_at DESC LIMIT 1`,
        ...dupArgs,
      );
      if (dup) {
        const existingP5 = (dup as Record<string, unknown>).pattern_5y
          ? parse<Record<string, unknown> | null>((dup as Record<string, unknown>).pattern_5y, null)
          : null;
        const incomingP5 = (cand as { pattern5y?: { state?: string } | null }).pattern5y ?? null;
        if (incomingP5 && (!existingP5 || existingP5.state === "computing") && incomingP5.state !== "computing") {
          await run(
            "UPDATE signals SET pattern_5y = ? WHERE id = ?",
            JSON.stringify(incomingP5),
            String(dup.id),
          ).catch(() => {});
          dup.pattern_5y = JSON.stringify(incomingP5);
        }
        return { ...signalFromRow(dup), duplicate: true };
      }
      const pattern5yJson = (cand as { pattern5y?: unknown }).pattern5y
        ? JSON.stringify((cand as { pattern5y?: unknown }).pattern5y)
        : null;
      const gateStatesJson = (cand as { gateStates?: unknown }).gateStates
        ? JSON.stringify((cand as { gateStates?: unknown }).gateStates)
        : null;
      const grossEdgeR = (cand as { grossEdgeR?: number | null }).grossEdgeR ?? cand.edgeR ?? null;
      const measuredSlippageR = (cand as { measuredSlippageR?: number | null }).measuredSlippageR ?? null;
      const spreadAtSignalPct =
        (cand as { spreadAtSignalPct?: number | null }).spreadAtSignalPct ??
        (dq?.spreadPct != null ? Number(dq.spreadPct) : null);
      const takenFlag = (cand as { taken?: boolean }).taken ? 1 : 0;
      await db.batch([
        db
          .prepare(
            `INSERT INTO signals (
              id, user_id, symbol, market, timeframe, direction, strength, quality_score, regime, grade, setup, setup_label,
              entry, stop_loss, take_profit, risk_reward, time_horizon, stop_atr, trigger, trigger_bar, signal_ts,
              confluence, prob, edge_r, gross_edge_r, measured_slippage_r, spread_at_signal_pct, gate_states, taken,
              cost_pct, cost_r, data_quality, session_label, event_risk, factors,
              sentiment, levels, news_used, validation, rationale, source, task_id, pattern_5y, status, created_at, analyzed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
          )
          .bind(
            sid,
            userId,
            cand.symbol,
            cand.market,
            cand.timeframe,
            cand.direction,
            cand.strength,
            cand.qualityScore ?? null,
            cand.regime ?? null,
            cand.grade,
            cand.setup,
            cand.setupLabel,
            cand.entry,
            cand.stopLoss,
            cand.takeProfit,
            cand.riskReward,
            cand.timeHorizon,
            cand.stopAtr,
            cand.trigger,
            cand.triggerBar,
            signalTs,
            cand.confluence,
            cand.prob,
            cand.edgeR,
            grossEdgeR,
            measuredSlippageR,
            spreadAtSignalPct,
            gateStatesJson,
            takenFlag,
            cand.costPct,
            cand.costR,
            JSON.stringify(dq),
            cand.sessionLabel,
            cand.eventRisk,
            JSON.stringify(cand.factors ?? []),
            JSON.stringify({
              score: cand.sentimentScore,
              label: cand.sentimentLabel,
              summary: cand.sentimentSummary,
              confidence: cand.sentimentConfidence,
              newsCount: cand.newsCount,
              matchedNewsCount: cand.matchedNewsCount,
              buzzCount: cand.buzzCount,
              upcomingEvents: cand.upcomingEvents,
              eventRisk: cand.eventRisk,
            }),
            JSON.stringify(cand.levels ?? []),
            JSON.stringify(cand.newsUsed ?? []),
            JSON.stringify(cand.validation ?? []),
            cand.rationale,
            source,
            taskId,
            pattern5yJson,
            ts,
            Date.parse(cand.analyzedAt) || ts,
          ),
        db
          .prepare(
            "INSERT INTO signal_plans (signal_id, plan, indicators, created_at) VALUES (?, ?, ?, ?)",
          )
          .bind(
            sid,
            JSON.stringify(cand.tradePlan),
            cand.indicators ? JSON.stringify(cand.indicators) : null,
            ts,
          ),
      ]);
      const inserted = await this.getSignal(sid);
      return { ...inserted!, duplicate: false };
    },

    async markSignalTaken(symbol: string, direction: string): Promise<void> {
      const sym = symbol.toUpperCase();
      const dir = direction.toLowerCase();
      if (userId) {
        await run(
          "UPDATE signals SET taken = 1 WHERE user_id = ? AND UPPER(symbol) = ? AND LOWER(direction) = ? AND status = 'open'",
          userId,
          sym,
          dir,
        );
      } else {
        await run(
          "UPDATE signals SET taken = 1 WHERE UPPER(symbol) = ? AND LOWER(direction) = ? AND status = 'open'",
          sym,
          dir,
        );
      }
    },

    async updateSignalPattern5y(signalId: string, pattern5y: unknown) {
      const json = pattern5y ? JSON.stringify(pattern5y) : null;
      if (userId) {
        await run("UPDATE signals SET pattern_5y = ? WHERE id = ? AND user_id = ?", json, signalId, userId);
      } else {
        await run("UPDATE signals SET pattern_5y = ? WHERE id = ?", json, signalId);
      }
    },

    async logShadow5yEntry(entry: {
      signalId?: string | null;
      loggedAtDubai: string;
      symbol: string;
      timeframe: string;
      direction: string;
      grade?: string | null;
      qualityScore?: number | null;
      edgeR?: number | null;
      entry: number;
      stopLoss: number;
      takeProfit: number;
      bias5y?: string | null;
      bullishPct?: number | null;
      bearishPct?: number | null;
      sidewaysPct?: number | null;
      expectedReturnPct?: number | null;
      kAnalogs?: number | null;
      yearsCovered?: number | null;
      agreementState: string;
      rawAgreementState?: string | null;
      timeframeEligible: boolean;
      quoteAsOf?: string | null;
      quoteAgeSec?: number | null;
      stale: boolean;
      marketOpen: boolean;
      source?: string | null;
      gateVersion?: string | null;
    }) {
      const id = `sh5y_${uid()}`;
      const nowTs = Date.now();
      await run(
        `INSERT INTO pattern_5y_shadow_log (
          id, user_id, signal_id, logged_at_dubai, symbol, timeframe, direction, grade, quality_score, edge_r,
          entry, stop_loss, take_profit, bias_5y, bullish_pct, bearish_pct, sideways_pct, expected_return_pct,
          k_analogs, years_covered, agreement_state, raw_agreement_state, timeframe_eligible,
          quote_as_of, quote_age_sec, stale, market_open, source, gate_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        userId,
        entry.signalId ?? null,
        entry.loggedAtDubai,
        entry.symbol,
        entry.timeframe,
        entry.direction,
        entry.grade ?? null,
        entry.qualityScore ?? null,
        entry.edgeR ?? null,
        entry.entry,
        entry.stopLoss,
        entry.takeProfit,
        entry.bias5y ?? null,
        entry.bullishPct ?? null,
        entry.bearishPct ?? null,
        entry.sidewaysPct ?? null,
        entry.expectedReturnPct ?? null,
        entry.kAnalogs ?? null,
        entry.yearsCovered ?? null,
        entry.agreementState,
        entry.rawAgreementState ?? null,
        entry.timeframeEligible ? 1 : 0,
        entry.quoteAsOf ?? null,
        entry.quoteAgeSec ?? null,
        entry.stale ? 1 : 0,
        entry.marketOpen ? 1 : 0,
        entry.source ?? "scan",
        entry.gateVersion ?? "v2_quote_only",
        nowTs,
      );
      return id;
    },

    async backfillComputingShadow5y(
      symbol: string,
      evaluateFor: (direction: "buy" | "sell" | "neutral", timeframe: string, signalStale: boolean, signalMarketOpen: boolean) => {
        state: string;
        rawState: string;
        timeframeEligible: boolean;
        verdict: {
          bias: string;
          bullishPct: number;
          bearishPct: number;
          sidewaysPct: number;
          expectedReturnPct: number;
          k: number;
          yearsCovered: number;
          quoteAsOf: string | null;
          quoteAgeSec: number | null;
          stale: boolean;
          marketOpen: boolean;
        } | null;
        full: unknown;
      },
    ) {
      const openRows = userId
        ? await all<Record<string, unknown>>(
            "SELECT id, direction, timeframe, data_quality, pattern_5y FROM signals WHERE user_id = ? AND symbol = ? AND status = 'open' ORDER BY created_at DESC LIMIT 20",
            userId,
            symbol,
          )
        : await all<Record<string, unknown>>(
            "SELECT id, direction, timeframe, data_quality, pattern_5y FROM signals WHERE symbol = ? AND status = 'open' ORDER BY created_at DESC LIMIT 20",
            symbol,
          );
      for (const r of openRows) {
        const cur = parse<{ state?: string } | null>(r.pattern_5y, null);
        if (cur && cur.state && cur.state !== "computing") continue;
        const dq = parse<{ stale?: boolean; marketOpen?: boolean } | null>(r.data_quality, null);
        const res = evaluateFor(
          String(r.direction) as "buy" | "sell" | "neutral",
          String(r.timeframe),
          Boolean(dq?.stale),
          dq?.marketOpen !== false,
        );
        if (res.state === "computing") continue;
        await run("UPDATE signals SET pattern_5y = ? WHERE id = ?", JSON.stringify(res.full), String(r.id)).catch(() => {});
      }
      const shadowRows = userId
        ? await all<Record<string, unknown>>(
            "SELECT id, direction, timeframe, stale, market_open FROM pattern_5y_shadow_log WHERE user_id = ? AND symbol = ? AND agreement_state = 'computing' ORDER BY created_at DESC LIMIT 30",
            userId,
            symbol,
          )
        : await all<Record<string, unknown>>(
            "SELECT id, direction, timeframe, stale, market_open FROM pattern_5y_shadow_log WHERE symbol = ? AND agreement_state = 'computing' ORDER BY created_at DESC LIMIT 30",
            symbol,
          );
      for (const sr of shadowRows) {
        const res = evaluateFor(
          String(sr.direction) as "buy" | "sell" | "neutral",
          String(sr.timeframe),
          Boolean(sr.stale),
          sr.market_open !== 0,
        );
        if (res.state === "computing") continue;
        const v = res.verdict;
        await run(
          `UPDATE pattern_5y_shadow_log
             SET bias_5y = ?, bullish_pct = ?, bearish_pct = ?, sideways_pct = ?, expected_return_pct = ?,
                 k_analogs = ?, years_covered = ?, agreement_state = ?, raw_agreement_state = ?,
                 timeframe_eligible = ?, quote_as_of = ?, quote_age_sec = ?, stale = ?, market_open = ?,
                 gate_version = ?
           WHERE id = ?`,
          v?.bias ?? null,
          v?.bullishPct ?? null,
          v?.bearishPct ?? null,
          v?.sidewaysPct ?? null,
          v?.expectedReturnPct ?? null,
          v?.k ?? null,
          v?.yearsCovered ?? null,
          res.state,
          res.rawState,
          res.timeframeEligible ? 1 : 0,
          v?.quoteAsOf ?? null,
          v?.quoteAgeSec ?? null,
          v?.stale ? 1 : 0,
          v?.marketOpen === false ? 0 : 1,
          "v2_quote_only",
          String(sr.id),
        ).catch(() => {});
      }
    },

    async countShadow5yLogBreakdown() {
      const rows = userId
        ? await all<{ gate_version: string | null; cnt: number }>(
            "SELECT gate_version, COUNT(*) AS cnt FROM pattern_5y_shadow_log WHERE user_id = ? GROUP BY gate_version",
            userId,
          )
        : await all<{ gate_version: string | null; cnt: number }>(
            "SELECT gate_version, COUNT(*) AS cnt FROM pattern_5y_shadow_log GROUP BY gate_version",
          );
      let postFix = 0;
      let preFix = 0;
      for (const r of rows) {
        const n = Number(r.cnt ?? 0);
        if (String(r.gate_version ?? "") === "v2_quote_only") postFix += n;
        else preFix += n;
      }
      return { total: postFix + preFix, postFix, preFix };
    },

    async listShadow5yLogs(limit = 100) {
      const lim = Math.min(Math.max(limit, 1), 500);
      const rows = userId
        ? await all<Record<string, unknown>>(
            "SELECT * FROM pattern_5y_shadow_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            userId,
            lim,
          )
        : await all<Record<string, unknown>>(
            "SELECT * FROM pattern_5y_shadow_log ORDER BY created_at DESC LIMIT ?",
            lim,
          );
      return rows.map((r) => {
        const gateVersion = str(r.gate_version);
        return {
          id: String(r.id),
          signalId: str(r.signal_id),
          loggedAtDubai: String(r.logged_at_dubai ?? ""),
          symbol: String(r.symbol),
          timeframe: String(r.timeframe),
          direction: String(r.direction),
          grade: str(r.grade),
          qualityScore: num(r.quality_score),
          edgeR: num(r.edge_r),
          entry: num0(r.entry),
          stopLoss: num0(r.stop_loss),
          takeProfit: num0(r.take_profit),
          bias5y: str(r.bias_5y),
          bullishPct: num(r.bullish_pct),
          bearishPct: num(r.bearish_pct),
          sidewaysPct: num(r.sideways_pct),
          expectedReturnPct: num(r.expected_return_pct),
          kAnalogs: num(r.k_analogs),
          yearsCovered: num(r.years_covered),
          agreementState: String(r.agreement_state ?? "neutral"),
          rawAgreementState: str(r.raw_agreement_state),
          timeframeEligible: Boolean(r.timeframe_eligible),
          quoteAsOf: str(r.quote_as_of),
          quoteAgeSec: num(r.quote_age_sec),
          stale: Boolean(r.stale),
          marketOpen: r.market_open !== 0,
          source: str(r.source),
          gateVersion,
          preFix: gateVersion !== "v2_quote_only",
          createdAt: num0(r.created_at),
        };
      });
    },

    async listSignals({
      limit = 50,
      status,
      symbol,
    }: { limit?: number; status?: string; symbol?: string } = {}) {
      const where: string[] = [];
      const args: unknown[] = [];
      if (userId) {
        where.push("s.user_id = ?");
        args.push(userId);
      }
      if (status && status !== "all") {
        where.push("s.status = ?");
        args.push(status);
      }
      if (symbol) {
        where.push("s.symbol = ?");
        args.push(symbol);
      }
      const fetchLimit = Math.min(Math.max(limit * 4, 250), 2000);
      args.push(fetchLimit);
      const raw = (
        await all<Record<string, unknown>>(
          `${SIGNAL_WITH_PLAN} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.created_at DESC LIMIT ?`,
          ...args,
        )
      ).map(signalFromRow);
      return dedupeSignalRows(raw).slice(0, Math.min(Math.max(limit, 1), 500));
    },

    async getSignal(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            `${SIGNAL_WITH_PLAN} WHERE s.id = ? AND s.user_id = ?`,
            id,
            userId,
          )
        : await first<Record<string, unknown>>(`${SIGNAL_WITH_PLAN} WHERE s.id = ?`, id);
      return r ? signalFromRow(r) : null;
    },

    async deleteSignal(id?: string) {
      if (id) {
        if (userId && !(await this.getSignal(id))) return;
        await run("DELETE FROM signal_plans WHERE signal_id = ?", id);
        await run("DELETE FROM signals WHERE id = ?", id);
      } else if (userId) {
        await run(
          "DELETE FROM signal_plans WHERE signal_id IN (SELECT id FROM signals WHERE user_id = ?)",
          userId,
        );
        await run("DELETE FROM signals WHERE user_id = ?", userId);
      }
    },

    async countOpenSignals() {
      const rows = userId
        ? await all<{ symbol: string; timeframe: string; direction: string }>(
            "SELECT DISTINCT symbol, timeframe, direction FROM signals WHERE status = ? AND user_id = ?",
            "open",
            userId,
          )
        : await all<{ symbol: string; timeframe: string; direction: string }>(
            "SELECT DISTINCT symbol, timeframe, direction FROM signals WHERE status = ?",
            "open",
          );
      return rows.length;
    },

    async listOpen(limit: number) {
      const rows = userId
        ? await all<Record<string, unknown>>(
            "SELECT * FROM signals WHERE status = 'open' AND user_id = ? ORDER BY created_at ASC LIMIT ?",
            userId,
            Math.min(Math.max(limit, 1), 500),
          )
        : await all<Record<string, unknown>>(
            "SELECT * FROM signals WHERE status = 'open' ORDER BY created_at ASC LIMIT ?",
            Math.min(Math.max(limit, 1), 500),
          );
      return rows.map((r) => {
        const s = signalFromRow(r);
        return {
          id: s.id,
          symbol: s.symbol,
          market: s.market,
          timeframe: s.timeframe,
          direction: s.direction,
          entry: s.entry,
          stopLoss: s.stopLoss,
          takeProfit: s.takeProfit,
          riskReward: s.riskReward,
          timeHorizon: s.timeHorizon,
          createdAt: s.createdAt,
          signalTs: s.signalTs,
          setup: s.setup,
          grade: s.grade,
          strength: s.strength,
          maxFavorable: s.maxFavorable,
          maxAdverse: s.maxAdverse,
          spreadAtSignalPct: s.spreadAtSignalPct,
          measuredSlippageR: s.measuredSlippageR,
          grossEdgeR: s.grossEdgeR,
          edgeR: s.edgeR,
        };
      });
    },

    async patch(id: string, p: Record<string, unknown>) {
      const sets = [
        "max_favorable = ?",
        "max_adverse = ?",
        "mfe_r = ?",
        "mae_r = ?",
        "checked_at = ?",
        "eval_interval = ?",
        "status = ?",
      ];
      const vals: unknown[] = [
        p.maxFavorable ?? null,
        p.maxAdverse ?? null,
        p.mfeR ?? null,
        p.maeR ?? null,
        p.checkedAt ?? null,
        p.evalInterval ?? null,
        p.status ?? null,
      ];
      const opt = (col: string, v: unknown) => {
        if (v === undefined) return;
        sets.push(`${col} = ?`);
        vals.push(v);
      };
      opt("exit_reason", p.exitReason ?? null);
      opt("exit_price", p.exitPrice ?? null);
      opt("exit_ts", p.exitTs ?? null);
      opt("pnl_pct", p.pnlPct ?? null);
      opt("r_multiple", p.rMultiple ?? null);
      opt("net_r", p.netR ?? null);
      opt("measured_slippage_r", p.measuredSlippageR);
      opt("bars_held", p.barsHeld ?? null);
      opt("entry_price", p.entryPrice ?? null);
      vals.push(id);
      if (userId) {
        vals.push(userId);
        await run(`UPDATE signals SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`, ...vals);
      } else {
        await run(`UPDATE signals SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
    },

    async resolvedSignals(limit = 500) {
      const rows = userId
        ? await all<Record<string, unknown>>(
            "SELECT * FROM signals WHERE user_id = ? AND status IN ('win','loss','expired') ORDER BY exit_ts DESC NULLS LAST, created_at DESC LIMIT ?",
            userId,
            Math.min(Math.max(limit, 1), 5000),
          )
        : await all<Record<string, unknown>>(
            "SELECT * FROM signals WHERE status IN ('win','loss','expired') ORDER BY exit_ts DESC NULLS LAST, created_at DESC LIMIT ?",
            Math.min(Math.max(limit, 1), 5000),
          );
      const mapped = rows.map((r) => {
        const s = signalFromRow(r);
        return {
          id: s.id,
          status: s.status,
          direction: s.direction,
          timeframe: s.timeframe,
          setup: s.setup,
          grade: s.grade,
          regime: s.regime ?? null,
          qualityScore: s.qualityScore ?? null,
          prob: s.prob ?? null,
          symbol: s.symbol,
          market: s.market,
          entry: s.entry,
          stopLoss: s.stopLoss,
          takeProfit: s.takeProfit,
          edgeR: s.edgeR,
          grossEdgeR: s.grossEdgeR,
          measuredSlippageR: s.measuredSlippageR,
          spreadAtSignalPct: s.spreadAtSignalPct,
          gateStates: s.gateStates,
          taken: s.taken,
          factors: s.factors,
          rMultiple: s.rMultiple,
          netR: s.netR,
          pnlPct: s.pnlPct,
          exitReason: s.exitReason,
          createdAt: s.createdAt,
          signalTs: s.signalTs ?? s.createdAt,
          exitTs: s.exitTs,
          strength: s.strength,
          pattern5y: s.pattern5y ?? null,
        };
      });
      return dedupeSignalRows(mapped);
    },

    async getSignalsByIds(ids: string[]) {
      const unique = Array.from(new Set(ids.filter((x) => typeof x === "string" && x.trim().length > 0))).slice(0, 100);
      if (!unique.length) return [];
      const placeholders = unique.map(() => "?").join(", ");
      const rows = userId
        ? await all<Record<string, unknown>>(
            `SELECT * FROM signals WHERE user_id = ? AND id IN (${placeholders})`,
            userId,
            ...unique,
          )
        : await all<Record<string, unknown>>(
            `SELECT * FROM signals WHERE id IN (${placeholders})`,
            ...unique,
          );
      return rows.map(signalFromRow);
    },

    // --- Scan Tasks ---
    async _loadTaskConfig(id: string): Promise<{
      autoTrade: boolean;
      autoTradeAccountId: string | null;
      autoTradeMinGrade: "A" | "B";
      autoTradeRiskPct: number;
      autoTradeMaxTradesPerRun: number;
      lastRunSummary: string | null;
    }> {
      const cfg = (await this.kvGet(`task_cfg:${id}`).catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const rawGrade = String(cfg?.autoTradeMinGrade ?? "B").toUpperCase();
      const rawRisk = Number(cfg?.autoTradeRiskPct ?? 1);
      const rawMax = Number(cfg?.autoTradeMaxTradesPerRun ?? 1);
      return {
        autoTrade: Boolean(cfg?.autoTrade),
        autoTradeAccountId:
          typeof cfg?.autoTradeAccountId === "string" && cfg.autoTradeAccountId.trim()
            ? cfg.autoTradeAccountId.trim()
            : null,
        autoTradeMinGrade: rawGrade === "A" ? "A" : "B",
        autoTradeRiskPct: Number.isFinite(rawRisk) ? Math.max(0.1, Math.min(5, rawRisk)) : 1,
        autoTradeMaxTradesPerRun: Number.isFinite(rawMax)
          ? Math.max(1, Math.min(5, Math.round(rawMax)))
          : 1,
        lastRunSummary:
          typeof cfg?.lastRunSummary === "string" && cfg.lastRunSummary.trim()
            ? cfg.lastRunSummary
            : null,
      };
    },

    async _saveTaskConfig(
      id: string,
      patch: Partial<{
        autoTrade: boolean;
        autoTradeAccountId: string | null;
        autoTradeMinGrade: "A" | "B";
        autoTradeRiskPct: number;
        autoTradeMaxTradesPerRun: number;
        lastRunSummary: string | null;
      }>,
    ) {
      const prev = await this._loadTaskConfig(id);
      const next = {
        ...prev,
        ...patch,
        autoTradeMinGrade: (patch.autoTradeMinGrade ?? prev.autoTradeMinGrade) === "A" ? "A" : "B",
        autoTradeRiskPct: Math.max(
          0.1,
          Math.min(5, Number(patch.autoTradeRiskPct ?? prev.autoTradeRiskPct) || 1),
        ),
        autoTradeMaxTradesPerRun: Math.max(
          1,
          Math.min(5, Math.round(Number(patch.autoTradeMaxTradesPerRun ?? prev.autoTradeMaxTradesPerRun) || 1)),
        ),
      };
      // Store with a 5-year TTL in kv so it works seamlessly on both Postgres & SQLite with zero DDL changes
      await this.kvSet(`task_cfg:${id}`, next, 5 * 365 * 86_400_000);
      return next;
    },

    async listTasks() {
      const rows = userId
        ? (
            await all<Record<string, unknown>>(
              "SELECT * FROM scan_tasks WHERE user_id = ? ORDER BY created_at DESC",
              userId,
            )
          ).map(taskFromRow)
        : (
            await all<Record<string, unknown>>("SELECT * FROM scan_tasks ORDER BY created_at DESC")
          ).map(taskFromRow);
      return Promise.all(
        rows.map(async (t) => ({
          ...t,
          ...(await this._loadTaskConfig(t.id)),
        })),
      );
    },

    async getTask(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM scan_tasks WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM scan_tasks WHERE id = ?", id);
      if (!r) return null;
      const base = taskFromRow(r);
      return {
        ...base,
        ...(await this._loadTaskConfig(base.id)),
      };
    },

    async createTask(input: {
      name?: string;
      symbols?: string[];
      timeframe?: string;
      intervalMin?: number;
      minStrength?: number;
      active?: boolean;
      autoTrade?: boolean;
      autoTradeAccountId?: string | null;
      autoTradeMinGrade?: "A" | "B";
      autoTradeRiskPct?: number;
      autoTradeMaxTradesPerRun?: number;
    }) {
      const id = uid();
      const ts = now();
      await run(
        "INSERT INTO scan_tasks (id, user_id, name, symbols, timeframe, interval_min, min_strength, active, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        userId,
        input.name ?? null,
        JSON.stringify(input.symbols ?? []),
        input.timeframe ?? "1h",
        input.intervalMin ?? 60,
        input.minStrength ?? 60,
        input.active === false ? 0 : 1,
        ts,
        ts,
      );
      if (
        input.autoTrade !== undefined ||
        input.autoTradeAccountId !== undefined ||
        input.autoTradeMinGrade !== undefined ||
        input.autoTradeRiskPct !== undefined ||
        input.autoTradeMaxTradesPerRun !== undefined
      ) {
        await this._saveTaskConfig(id, {
          autoTrade: Boolean(input.autoTrade),
          autoTradeAccountId: input.autoTradeAccountId ?? null,
          autoTradeMinGrade: input.autoTradeMinGrade === "A" ? "A" : "B",
          autoTradeRiskPct: input.autoTradeRiskPct ?? 1,
          autoTradeMaxTradesPerRun: input.autoTradeMaxTradesPerRun ?? 1,
        });
      }
      return await this.getTask(id);
    },

    async updateTask(id: string, patch: Record<string, unknown>) {
      if (userId && !(await this.getTask(id))) return null;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const map: Record<string, string> = {
        name: "name",
        timeframe: "timeframe",
        intervalMin: "interval_min",
        minStrength: "min_strength",
      };
      const cfgPatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (k === "symbols") {
          sets.push("symbols = ?");
          vals.push(JSON.stringify(v));
          continue;
        }
        if (k === "active") {
          sets.push("active = ?");
          vals.push(v ? 1 : 0);
          continue;
        }
        if (
          k === "autoTrade" ||
          k === "autoTradeAccountId" ||
          k === "autoTradeMinGrade" ||
          k === "autoTradeRiskPct" ||
          k === "autoTradeMaxTradesPerRun" ||
          k === "lastRunSummary"
        ) {
          cfgPatch[k] = v;
          continue;
        }
        if (k in map) {
          sets.push(`${map[k]} = ?`);
          vals.push(v);
        }
      }
      if (sets.length) {
        vals.push(id);
        await run(`UPDATE scan_tasks SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
      if (Object.keys(cfgPatch).length > 0) {
        await this._saveTaskConfig(id, cfgPatch as any);
      }
      return this.getTask(id);
    },

    async saveTaskRunSummary(id: string, summary: string) {
      await this._saveTaskConfig(id, { lastRunSummary: summary.slice(0, 300) });
    },

    async deleteTask(id: string) {
      if (userId) await run("DELETE FROM scan_tasks WHERE id = ? AND user_id = ?", id, userId);
      else await run("DELETE FROM scan_tasks WHERE id = ?", id);
      await run("DELETE FROM kv WHERE k = ?", `task_cfg:${id}`).catch(() => {});
    },

    async claimDueTasks(limit: number, workerId: string) {
      const ts = now();
      const stale = ts - 15 * 60_000;
      const due = userId
        ? await all<{ id: string }>(
            "SELECT id FROM scan_tasks WHERE user_id = ? AND active = 1 AND next_run_at <= ? AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY next_run_at ASC LIMIT ?",
            userId,
            ts,
            stale,
            Math.min(limit, 10),
          )
        : await all<{ id: string }>(
            "SELECT id FROM scan_tasks WHERE active = 1 AND next_run_at <= ? AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY next_run_at ASC LIMIT ?",
            ts,
            stale,
            Math.min(limit, 10),
          );
      const claimed = [];
      for (const r of due) {
        const res = await run(
          "UPDATE scan_tasks SET claimed_at = ?, claimed_by = ? WHERE id = ? AND (claimed_at IS NULL OR claimed_at < ?)",
          ts,
          workerId,
          r.id,
          stale,
        );
        if ((res.meta.changes ?? 0) > 0) {
          const t = await this.getTask(String(r.id));
          if (t) claimed.push(t);
        }
      }
      return claimed;
    },

    async finishTask(id: string, { error, nextRunAt }: { error: string | null; nextRunAt: number }) {
      await run(
        "UPDATE scan_tasks SET last_run_at = ?, next_run_at = ?, run_count = run_count + 1, claimed_at = NULL, claimed_by = NULL, last_error = ? WHERE id = ?",
        now(),
        nextRunAt,
        error ?? null,
        id,
      );
    },

    // --- Notifications ---
    async listNotifications(limit = 50) {
      if (userId) {
        return (
          await all<Record<string, unknown>>(
            "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            userId,
            Math.min(limit, 200),
          )
        ).map(notificationFromRow);
      }
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?",
          Math.min(limit, 200),
        )
      ).map(notificationFromRow);
    },

    async countUnreadNotifications(): Promise<number> {
      const r = userId
        ? await first<{ n: number }>(
            "SELECT COUNT(*) AS n FROM notifications WHERE read = 0 AND user_id = ?",
            userId,
          )
        : await first<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE read = 0");
      return Number(r?.n ?? 0);
    },

    async createNotification({
      type,
      title,
      body,
      refId,
      targetUserId,
    }: {
      type: string;
      title: string;
      body?: string | null;
      refId?: string | null;
      targetUserId?: string | null;
    }) {
      const owner = targetUserId ?? userId;
      const ts = now();
      if (type === "signal") {
        const cutoff = ts - 2 * 3_600_000;
        const existing = owner
          ? await first<Record<string, unknown>>(
              `SELECT * FROM notifications
               WHERE user_id = ? AND type = 'signal' AND created_at >= ?
                 AND (title = ? OR (ref_id IS NOT NULL AND ref_id = ?))
               ORDER BY created_at DESC LIMIT 1`,
              owner,
              cutoff,
              title,
              refId ?? "",
            )
          : await first<Record<string, unknown>>(
              `SELECT * FROM notifications
               WHERE user_id IS NULL AND type = 'signal' AND created_at >= ?
                 AND (title = ? OR (ref_id IS NOT NULL AND ref_id = ?))
               ORDER BY created_at DESC LIMIT 1`,
              cutoff,
              title,
              refId ?? "",
            );
        if (existing) return notificationFromRow(existing);
      }
      const id = uid();
      await run(
        "INSERT INTO notifications (id, user_id, type, title, body, ref_id, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
        id,
        owner,
        type,
        title,
        body ?? null,
        refId ?? null,
        ts,
      );
      const r = await first<Record<string, unknown>>("SELECT * FROM notifications WHERE id = ?", id);
      return r ? notificationFromRow(r) : null;
    },

    /**
     * Atomically claims a notification deduplication slot using the database
     * PRIMARY KEY constraint on notification_dedup(dedup_key). Works safely
     * across concurrent requests and multiple server instances.
     */
    async claimNotificationDedup(input: {
      dedupKey: string;
      userId?: string | null;
      category: string;
      windowMs: number;
      nowMs?: number;
    }): Promise<boolean> {
      const ts = input.nowMs ?? now();
      const expiresAt = ts + Math.max(1000, input.windowMs);
      // Clear expired entry for this specific key first (safe under concurrency)
      await run(
        "DELETE FROM notification_dedup WHERE dedup_key = ? AND expires_at <= ?",
        input.dedupKey,
        ts,
      );
      const inserted = await run(
        `INSERT INTO notification_dedup (dedup_key, user_id, category, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(dedup_key) DO NOTHING`,
        input.dedupKey,
        input.userId ?? userId ?? null,
        input.category,
        expiresAt,
        ts,
      );
      if (Number(inserted.meta.changes ?? 0) > 0) {
        // Opportunistic cleanup of old expired dedup keys
        await run("DELETE FROM notification_dedup WHERE expires_at <= ?", ts).catch(() => {});
        return true;
      }
      return false;
    },

    async markNotificationsRead(ids?: string[]) {
      const cleanIds = Array.isArray(ids)
        ? ids.map((id) => String(id).trim()).filter(Boolean).slice(0, 100)
        : [];
      if (cleanIds.length > 0) {
        const placeholders = cleanIds.map(() => "?").join(",");
        if (userId) {
          await run(
            `UPDATE notifications SET read = 1 WHERE read = 0 AND user_id = ? AND id IN (${placeholders})`,
            userId,
            ...cleanIds,
          );
        } else {
          await run(
            `UPDATE notifications SET read = 1 WHERE read = 0 AND id IN (${placeholders})`,
            ...cleanIds,
          );
        }
        return;
      }
      if (userId) {
        await run("UPDATE notifications SET read = 1 WHERE read = 0 AND user_id = ?", userId);
      } else {
        await run("UPDATE notifications SET read = 1 WHERE read = 0");
      }
    },

    async deleteNotification(id?: string) {
      if (id) {
        if (userId) await run("DELETE FROM notifications WHERE id = ? AND user_id = ?", id, userId);
        else await run("DELETE FROM notifications WHERE id = ?", id);
      } else if (userId) {
        await run("DELETE FROM notifications WHERE user_id = ?", userId);
      } else {
        await run("DELETE FROM notifications");
      }
    },

    // --- Broker Connections ---
    async listConnections() {
      if (userId) {
        return (
          await all<Record<string, unknown>>(
            "SELECT * FROM broker_connections WHERE user_id = ? ORDER BY created_at DESC",
            userId,
          )
        ).map(connectionFromRow);
      }
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM broker_connections ORDER BY created_at DESC",
        )
      ).map(connectionFromRow);
    },

    async getConnection(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM broker_connections WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>(
            "SELECT * FROM broker_connections WHERE id = ?",
            id,
          );
      return r ? connectionFromRow(r) : null;
    },

    async createConnection({
      brokerId,
      name,
      environment,
      credentials,
      mandate,
    }: {
      brokerId: string;
      name: string;
      environment: string;
      credentials: string;
      mandate: string;
    }) {
      const id = uid();
      await run(
        "INSERT INTO broker_connections (id, user_id, broker_id, name, environment, credentials, mandate, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        userId,
        brokerId,
        name,
        environment,
        credentials,
        mandate,
        "untested",
        now(),
      );
      return await this.getConnection(id);
    },

    async updateConnection(id: string, patch: Record<string, unknown>) {
      if (userId && !(await this.getConnection(id))) return null;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const map: Record<string, string> = {
        name: "name",
        environment: "environment",
        credentials: "credentials",
        mandate: "mandate",
        status: "status",
        lastTestedAt: "last_tested_at",
        lastTestMessage: "last_test_message",
      };
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in map) || v === undefined) continue;
        sets.push(`${map[k]} = ?`);
        vals.push(v);
      }
      if (sets.length) {
        vals.push(id);
        await run(`UPDATE broker_connections SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
      return this.getConnection(id);
    },

    async deleteConnection(id: string) {
      if (userId) {
        await run("DELETE FROM broker_connections WHERE id = ? AND user_id = ?", id, userId);
      } else {
        await run("DELETE FROM broker_connections WHERE id = ?", id);
      }
    },

    // --- Backtests ---
    async insertBacktest({
      symbol,
      market,
      strategy,
      timeframe,
      params,
      result,
    }: {
      symbol: string;
      market: string;
      strategy: string;
      timeframe: string;
      params: unknown;
      result: unknown;
    }) {
      const id = uid();
      await run(
        "INSERT INTO backtest_runs (id, user_id, symbol, market, strategy, timeframe, params, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        userId,
        symbol,
        market,
        strategy,
        timeframe,
        JSON.stringify(params ?? {}),
        JSON.stringify(result),
        now(),
      );
      return (
        (await this.getBacktest(id)) ?? {
          id,
          symbol,
          market,
          strategy,
          timeframe,
          params: "{}",
          result: "{}",
          createdAt: now(),
        }
      );
    },

    async listBacktests(limit = 50) {
      if (userId) {
        return (
          await all<Record<string, unknown>>(
            "SELECT * FROM backtest_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            userId,
            Math.min(limit, 200),
          )
        ).map(backtestFromRow);
      }
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT ?",
          Math.min(limit, 200),
        )
      ).map(backtestFromRow);
    },

    async getBacktest(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM backtest_runs WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM backtest_runs WHERE id = ?", id);
      return r ? backtestFromRow(r) : null;
    },

    // --- Saved AI Agent / Signal Engine Replay Backtests ---
    async saveSignalReplayRun({
      name,
      result,
    }: {
      name: string;
      result: import("../shared/backtest-types.ts").SignalReplayResult;
    }) {
      const id = uid();
      const createdAt = now();
      const cleanName = name.trim().slice(0, 120) || `${result.config.symbol} ${result.config.timeframe} Replay`;
      await run(
        `INSERT INTO signal_replay_runs (
          id, user_id, name, mode, symbol, market, timeframe, start_date, end_date,
          engine_version, config_fingerprint, data_source, completeness_score_pct,
          is_incomplete_data, net_return_pct, net_pnl_usd, profit_factor, win_rate_pct,
          expectancy_r, max_drawdown_pct, total_trades, config_json, result_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        userId,
        cleanName,
        result.mode,
        result.config.symbol,
        result.dataQuality.market,
        result.config.timeframe,
        result.config.startDate,
        result.config.endDate,
        result.engineVersion,
        result.configFingerprint,
        result.dataQuality.dataSource,
        result.dataQuality.completenessScorePct,
        result.dataQuality.isIncompleteDataExperiment ? 1 : 0,
        result.overall.netReturnPct,
        result.overall.netPnlUsd,
        result.overall.profitFactor,
        result.overall.winRatePct,
        result.overall.expectancyR,
        result.overall.maxDrawdownPct,
        result.overall.totalTrades,
        JSON.stringify(result.config),
        JSON.stringify(result),
        createdAt,
      );
      return (await this.getSignalReplayRun(id))!;
    },

    async listSignalReplayRuns(limit = 50) {
      const lim = Math.min(Math.max(1, limit), 200);
      const rows = userId
        ? await all<Record<string, unknown>>(
            `SELECT id, name, mode, symbol, market, timeframe, start_date, end_date,
                    engine_version, data_source, completeness_score_pct, is_incomplete_data,
                    net_return_pct, net_pnl_usd, profit_factor, win_rate_pct, expectancy_r,
                    max_drawdown_pct, total_trades, config_json, created_at
             FROM signal_replay_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
            userId,
            lim,
          )
        : await all<Record<string, unknown>>(
            `SELECT id, name, mode, symbol, market, timeframe, start_date, end_date,
                    engine_version, data_source, completeness_score_pct, is_incomplete_data,
                    net_return_pct, net_pnl_usd, profit_factor, win_rate_pct, expectancy_r,
                    max_drawdown_pct, total_trades, config_json, created_at
             FROM signal_replay_runs ORDER BY created_at DESC LIMIT ?`,
            lim,
          );
      return rows.map(signalReplaySummaryFromRow);
    },

    async getSignalReplayRun(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM signal_replay_runs WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>(
            "SELECT * FROM signal_replay_runs WHERE id = ?",
            id,
          );
      if (!r) return null;
      return {
        summary: signalReplaySummaryFromRow(r),
        result: parse<import("../shared/backtest-types.ts").SignalReplayResult | null>(
          r.result_json,
          null,
        ),
      };
    },

    async deleteSignalReplayRun(id: string) {
      if (userId) {
        const res = await run(
          "DELETE FROM signal_replay_runs WHERE id = ? AND user_id = ?",
          id,
          userId,
        );
        return (res.meta?.changes ?? 0) > 0;
      }
      const res = await run("DELETE FROM signal_replay_runs WHERE id = ?", id);
      return (res.meta?.changes ?? 0) > 0;
    },

    async getSignalReplayRunsByIds(ids: string[]) {
      const clean = [...new Set(ids.map((x) => String(x).trim()).filter(Boolean))].slice(0, 8);
      if (!clean.length) return [];
      const out: Array<{
        summary: ReturnType<typeof signalReplaySummaryFromRow>;
        result: import("../shared/backtest-types.ts").SignalReplayResult;
      }> = [];
      for (const id of clean) {
        const item = await this.getSignalReplayRun(id);
        if (item?.result) out.push({ summary: item.summary, result: item.result });
      }
      return out;
    },

    // --- Chat Sessions & Attachments ---
    async listSessions() {
      const sql = userId
        ? `SELECT s.id, s.title, s.created_at,
                (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count,
                (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS updated_at,
                (SELECT x.content FROM chat_messages x WHERE x.id = 'summary:' || s.id) AS summary
         FROM chat_sessions s WHERE s.user_id = ? ORDER BY updated_at DESC NULLS LAST, s.created_at DESC`
        : `SELECT s.id, s.title, s.created_at,
                (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count,
                (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS updated_at,
                (SELECT x.content FROM chat_messages x WHERE x.id = 'summary:' || s.id) AS summary
         FROM chat_sessions s ORDER BY updated_at DESC NULLS LAST, s.created_at DESC`;
      return (userId
        ? await all<Record<string, unknown>>(sql, userId)
        : await all<Record<string, unknown>>(sql)
      ).map(chatSessionFromRow);
    },

    async createSession(title: string) {
      const id = uid();
      await run(
        "INSERT INTO chat_sessions (id, user_id, title, created_at) VALUES (?, ?, ?, ?)",
        id,
        userId,
        title.slice(0, 80),
        now(),
      );
      return (await this.getSession(id))!;
    },

    async getSession(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM chat_sessions WHERE id = ?", id);
      return r ? chatSessionFromRow(r) : null;
    },

    async deleteSession(id: string) {
      if (userId && !(await this.getSession(id))) return;
      await run("DELETE FROM chat_attachments WHERE session_id = ?", id);
      await run("DELETE FROM chat_messages WHERE session_id = ?", id);
      await run("DELETE FROM chat_sessions WHERE id = ?", id);
    },

    async listMessages(sessionId: string) {
      if (userId && !(await this.getSession(sessionId))) return [];
      const rows = await all<Record<string, unknown>>(
        "SELECT * FROM chat_messages WHERE session_id = ? AND role IN ('user', 'assistant') ORDER BY created_at ASC, id ASC",
        sessionId,
      );
      const msgs = rows.map(chatMessageFromRow);
      if (!msgs.length) return msgs;
      const atts = (
        await all<Record<string, unknown>>(
          "SELECT id, session_id, message_id, name, mime, size, analysis, created_at FROM chat_attachments WHERE session_id = ? AND message_id IS NOT NULL ORDER BY created_at ASC",
          sessionId,
        )
      ).map((r) => attachmentFromRow(r, false));
      for (const m of msgs) m.attachments = atts.filter((a) => a.messageId === m.id);
      return msgs;
    },

    async insertMessage({
      sessionId,
      role,
      content,
      toolName,
      toolArgs,
      toolMeta,
      clientId,
      status,
    }: {
      sessionId: string;
      role: string;
      content: string;
      toolName?: string | null;
      toolArgs?: string | null;
      toolMeta?: string | null;
      clientId?: string | null;
      status?: "pending" | "done" | "error";
    }) {
      if (userId && !(await this.getSession(sessionId))) throw new Error("session not found");
      const id = uid();
      const ts = now();
      const msgStatus = status ?? "done";
      await run(
        "INSERT INTO chat_messages (id, session_id, role, content, tool_name, tool_args, tool_meta, client_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        sessionId,
        role,
        content,
        toolName ?? null,
        toolArgs ?? null,
        toolMeta ?? null,
        clientId ?? null,
        msgStatus,
        ts,
      );
      return {
        id,
        sessionId,
        role,
        content,
        toolName: toolName ?? null,
        toolArgs: toolArgs ?? null,
        toolMeta: toolMeta ?? null,
        clientId: clientId ?? null,
        status: msgStatus,
        createdAt: ts,
        attachments: [],
      };
    },

    async findMessageByClientId(sessionId: string, clientId: string, role?: string) {
      if (!clientId) return null;
      if (userId && !(await this.getSession(sessionId))) return null;
      const r = role
        ? await first<Record<string, unknown>>(
            "SELECT * FROM chat_messages WHERE session_id = ? AND client_id = ? AND role = ? ORDER BY created_at DESC LIMIT 1",
            sessionId,
            clientId,
            role,
          )
        : await first<Record<string, unknown>>(
            "SELECT * FROM chat_messages WHERE session_id = ? AND client_id = ? ORDER BY created_at DESC LIMIT 1",
            sessionId,
            clientId,
          );
      return r ? chatMessageFromRow(r) : null;
    },

    async updateMessage(
      id: string,
      patch: {
        content?: string;
        status?: "pending" | "done" | "error";
        toolMeta?: string | null;
        toolName?: string | null;
        toolArgs?: string | null;
      },
    ) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.content !== undefined) sets.push("content = ?"), vals.push(patch.content);
      if (patch.status !== undefined) sets.push("status = ?"), vals.push(patch.status);
      if (patch.toolMeta !== undefined) sets.push("tool_meta = ?"), vals.push(patch.toolMeta);
      if (patch.toolName !== undefined) sets.push("tool_name = ?"), vals.push(patch.toolName);
      if (patch.toolArgs !== undefined) sets.push("tool_args = ?"), vals.push(patch.toolArgs);
      if (!sets.length) return;
      vals.push(id);
      if (userId) {
        vals.push(userId);
        await run(
          `UPDATE chat_messages SET ${sets.join(", ")} WHERE id = ? AND session_id IN (SELECT id FROM chat_sessions WHERE user_id = ?)`,
          ...vals,
        );
      } else {
        await run(`UPDATE chat_messages SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
    },

    async renameSession(id: string, title: string) {
      if (userId) {
        await run(
          "UPDATE chat_sessions SET title = ? WHERE id = ? AND user_id = ?",
          title.slice(0, 80),
          id,
          userId,
        );
      } else {
        await run("UPDATE chat_sessions SET title = ? WHERE id = ?", title.slice(0, 80), id);
      }
    },

    async getSummary(sessionId: string) {
      if (userId && !(await this.getSession(sessionId))) return null;
      const r = await first<{ content: string }>(
        "SELECT content FROM chat_messages WHERE id = ?",
        `summary:${sessionId}`,
      );
      return r ? String(r.content) : null;
    },

    async setSummary(sessionId: string, content: string) {
      if (userId && !(await this.getSession(sessionId))) return;
      await run(
        "INSERT INTO chat_messages (id, session_id, role, content, created_at) VALUES (?, ?, 'summary', ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content, created_at = excluded.created_at",
        `summary:${sessionId}`,
        sessionId,
        content,
        now(),
      );
    },

    async insertAttachment({
      sessionId,
      name,
      mime,
      size,
      data,
    }: {
      sessionId: string;
      name: string;
      mime: string;
      size: number;
      data: Uint8Array;
    }) {
      if (userId && !(await this.getSession(sessionId))) throw new Error("session not found");
      const id = uid();
      await run(
        "INSERT INTO chat_attachments (id, session_id, message_id, name, mime, size, data, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
        id,
        sessionId,
        name.slice(0, 120),
        mime,
        size,
        data,
        now(),
      );
      return await this.getAttachment(id);
    },

    async getAttachment(id: string) {
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT a.* FROM chat_attachments a JOIN chat_sessions s ON s.id = a.session_id WHERE a.id = ? AND s.user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM chat_attachments WHERE id = ?", id);
      return r ? attachmentFromRow(r, true) : null;
    },

    async attachToMessage(attachmentIds: string[], sessionId: string, messageId: string) {
      if (userId && !(await this.getSession(sessionId))) return;
      for (const aid of attachmentIds) {
        await run(
          "UPDATE chat_attachments SET message_id = ? WHERE id = ? AND session_id = ? AND message_id IS NULL",
          messageId,
          aid,
          sessionId,
        );
      }
    },

    async setAttachmentAnalysis(id: string, analysis: unknown) {
      if (userId && !(await this.getAttachment(id))) return;
      await run("UPDATE chat_attachments SET analysis = ? WHERE id = ?", JSON.stringify(analysis), id);
    },

    // --- Agent Memory ---
    async listMemories() {
      if (userId) {
        return (
          await all<Record<string, unknown>>(
            "SELECT * FROM agent_memory WHERE user_id = ? ORDER BY pinned DESC, created_at DESC",
            userId,
          )
        ).map(memoryFromRow);
      }
      return (
        await all<Record<string, unknown>>(
          "SELECT * FROM agent_memory ORDER BY pinned DESC, created_at DESC",
        )
      ).map(memoryFromRow);
    },

    async insertMemory({
      kind,
      content,
      entities,
      source,
      pinned,
    }: {
      kind: string;
      content: string;
      entities?: string[];
      source?: string;
      pinned?: boolean;
    }) {
      const id = uid();
      const ts = now();
      await run(
        "INSERT INTO agent_memory (id, user_id, kind, content, entities, source, created_at, pinned) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        userId,
        kind,
        content,
        JSON.stringify(entities ?? []),
        source ?? "chat",
        ts,
        pinned ? 1 : 0,
      );
      const r = await first<Record<string, unknown>>("SELECT * FROM agent_memory WHERE id = ?", id);
      return r
        ? memoryFromRow(r)
        : {
            id,
            kind,
            content,
            entities: entities ?? [],
            source: source ?? "chat",
            createdAt: ts,
            lastUsedAt: null,
            useCount: 0,
            pinned: Boolean(pinned),
          };
    },

    async touchMemory(ids: string[]) {
      const ts = now();
      for (const id of ids) {
        if (userId) {
          await run(
            "UPDATE agent_memory SET last_used_at = ?, use_count = use_count + 1 WHERE id = ? AND user_id = ?",
            ts,
            id,
            userId,
          );
        } else {
          await run(
            "UPDATE agent_memory SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?",
            ts,
            id,
          );
        }
      }
    },

    async setMemoryPinned(id: string, pinned: boolean) {
      if (userId) {
        await run(
          "UPDATE agent_memory SET pinned = ? WHERE id = ? AND user_id = ?",
          pinned ? 1 : 0,
          id,
          userId,
        );
      } else {
        await run("UPDATE agent_memory SET pinned = ? WHERE id = ?", pinned ? 1 : 0, id);
      }
    },

    async updateMemory(
      id: string,
      patch: { content?: string; kind?: string; pinned?: boolean },
    ) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (typeof patch.content === "string" && patch.content.trim()) {
        sets.push("content = ?");
        vals.push(patch.content.trim().slice(0, 400));
      }
      if (typeof patch.kind === "string" && patch.kind.trim()) {
        sets.push("kind = ?");
        vals.push(patch.kind.trim().slice(0, 40));
      }
      if (typeof patch.pinned === "boolean") {
        sets.push("pinned = ?");
        vals.push(patch.pinned ? 1 : 0);
      }
      if (!sets.length) return null;
      vals.push(id);
      if (userId) {
        vals.push(userId);
        await run(
          `UPDATE agent_memory SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`,
          ...vals,
        );
      } else {
        await run(`UPDATE agent_memory SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
      const r = userId
        ? await first<Record<string, unknown>>(
            "SELECT * FROM agent_memory WHERE id = ? AND user_id = ?",
            id,
            userId,
          )
        : await first<Record<string, unknown>>("SELECT * FROM agent_memory WHERE id = ?", id);
      return r ? memoryFromRow(r) : null;
    },

    async deleteMemory(id: string) {
      if (userId) await run("DELETE FROM agent_memory WHERE id = ? AND user_id = ?", id, userId);
      else await run("DELETE FROM agent_memory WHERE id = ?", id);
    },

    // --- Pooled Stats ---
    async loadPooledStats(market: string, timeframe: string) {
      const rows = await all<{ stats: string }>(
        "SELECT stats FROM setup_stats WHERE market = ? AND timeframe = ?",
        market,
        timeframe,
      );
      const map = new Map<string, any>();
      for (const r of rows) {
        const s = parse<any>(r.stats, null);
        if (s && s.key) map.set(s.key, s);
      }
      return map;
    },

    async savePooledStats(market: string, timeframe: string, stats: any[]) {
      const ts = now();
      const stmts = [
        db
          .prepare("DELETE FROM setup_stats WHERE market = ? AND timeframe = ?")
          .bind(market, timeframe),
      ];
      for (const s of stats) {
        stmts.push(
          db
            .prepare(
              "INSERT INTO setup_stats (market, timeframe, stats_key, stats, updated_at) VALUES (?, ?, ?, ?, ?)",
            )
            .bind(market, timeframe, s.key, JSON.stringify(s), ts),
        );
      }
      await db.batch(stmts);
    },
  };

  return repo;
}

export type Repo = ReturnType<typeof createRepo>;
export type AppRepo = Repo;
