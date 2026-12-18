import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote } from "../market/gateway.ts";
import { fmtZoned } from "../market/time.ts";
import { verifyPrice } from "../market/verify.ts";
import type { AppRepo } from "../repo.ts";
import {
  analyzeDeepMtf,
  getUnifiedSymbolSignals,
  type SignalCandidate,
} from "../signals/engine.ts";
import { compareExitStrategiesOos, type ExitStrategyComparisonReport } from "../signals/exits.ts";
import { evaluateMtfAlignment, type MtfAlignmentReport } from "../signals/mtf.ts";
import {
  analyzeHistoricalPattern,
  type HistoricalPatternReport,
} from "../signals/pattern-analog.ts";
import { classifyMarketRegime, type RegimeClassification } from "../signals/regime.ts";
import {
  getSentiment,
  validateCalendarEventsPayload,
  type CalendarAvailabilityStatus,
  type EventRiskGate,
  type SentimentResult,
} from "../signals/sentiment.ts";
import { computeContext, TF_PARAMS } from "../signals/setups.ts";
import { roundTripCost } from "../signals/costs.ts";
import { getAccountSnapshot } from "../trading/paper.ts";
import type { MarketKind } from "../types.ts";

export interface ToolRunOutput {
  summary: string;
  data: unknown;
  ok?: boolean;
  error?: string;
  meta?: Record<string, any>;
}

export interface OrchestratorToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface OrchestratorResult {
  call: OrchestratorToolCall;
  output: ToolRunOutput;
  ok: boolean;
  error?: string;
  cached: boolean;
  retried: boolean;
  blockedByGuard: boolean;
  durationMs: number;
}

export const MUTATING_TOOLS = new Set([
  "place_paper_order",
  "create_signal_task",
  "run_signal_task",
  "remember",
  "forget",
  "verify_signals",
]);

/**
 * Evidence-based minimum MTF alignment score required for a TRADE verdict.
 * Scores < 50 represent counter-trend or conflicting HTF/MTF structures; 55+
 * requires higher-TF non-conflict with at least partial structural agreement.
 */
export const MIN_MTF_ALIGNMENT_SCORE = 55;

/**
 * Minimum resolved out-of-sample replay trades required to establish defensible
 * historical evidence for a TRADE verdict on the selected setup.
 */
export const MIN_TRADE_OOS_TRADES = 10;

/**
 * Minimum net reward/risk ratio AFTER round-trip transaction costs required
 * for a TRADE verdict.
 */
export const MIN_NET_RISK_REWARD = 1.15;

/**
 * Market-specific maximum acceptable spread (%) for tradeable quote verification.
 */
export const MAX_SPREAD_PCT_BY_MARKET: Record<string, number> = {
  forex: 0.15,
  us: 0.35,
  hk: 0.45,
  a_share: 0.45,
  global: 0.45,
  crypto: 0.5,
};

const ACCEPTABLE_VERIFY_STATUSES = new Set([
  "verified",
  "ok",
  "single_source",
]);

const COUNTER_TREND_PERMITTED_SETUPS = new Set([
  "mean_reversion",
]);

export const HISTORICAL_EVIDENCE_POLICY =
  `TRADE verdicts require exact timeframe match, valid OOS replay history (>= ${MIN_TRADE_OOS_TRADES} resolved OOS trades) with strictly positive net expectancy after costs, MTF alignment >= ${MIN_MTF_ALIGNMENT_SCORE}/100 (no conflicting or unvalidated counter-trend), verified fresh quote within spread limits, valid SL/TP with net R:R >= ${MIN_NET_RISK_REWARD.toFixed(2)}, and cleared event-risk calendar. A statistically calibrated probability is NOT required when OOS replay criteria pass, but uncalibrated estimates are never represented as proven probabilities.`;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function isTransientToolError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /timed out|timeout|ECONNRESET|ETIMEDOUT|fetch failed|502|503|504|temporarily unavailable/i.test(
    msg,
  );
}

const CRITICAL_DECISION_KEYS = [
  "ok",
  "error",
  "symbol",
  "market",
  "timeframe",
  "requestedTimeframe",
  "selectedTimeframe",
  "verdict",
  "verdictDirection",
  "decision",
  "verdictReasons",
  "tradePlan",
  "factsRetrieved",
  "missingInformation",
  "confidenceLimitations",
  "historicalValidation",
  "eventRisk",
];

function extractCriticalDecisionSnapshot(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const obj = data as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  let found = 0;
  for (const key of CRITICAL_DECISION_KEYS) {
    if (key in obj && obj[key] !== undefined) {
      picked[key] = shrinkValue(obj[key], 1);
      found++;
    }
  }
  if ("mtfAlignment" in obj && obj.mtfAlignment && typeof obj.mtfAlignment === "object") {
    const m = obj.mtfAlignment as Record<string, unknown>;
    picked.mtfAlignment = {
      alignmentState: m.alignmentState,
      alignmentScore: m.alignmentScore,
      conflictWarnings: m.conflictWarnings,
      summary: m.summary,
    };
    found++;
  }
  return found > 0 ? picked : null;
}

/**
 * Truncates oversized tool payloads before feeding them back to the LLM while
 * preserving error flags, summary metrics, and critical decision fields.
 */
export function summarizeToolPayload(
  output: ToolRunOutput,
  maxChars = 16_000,
): string {
  const envelope: Record<string, unknown> = {
    ok: output.ok ?? !(output.error || (output.data && typeof output.data === "object" && "error" in (output.data as Record<string, unknown>))),
    ...(output.error ? { error: output.error } : {}),
    summary: output.summary,
    data: output.data,
  };
  const full = JSON.stringify(envelope);
  if (full.length <= maxChars) return full;

  const compactData = shrinkValue(output.data, 0);
  const compactStr = JSON.stringify({
    ok: envelope.ok,
    ...(output.error ? { error: output.error } : {}),
    summary: output.summary,
    data: compactData,
    truncated: true,
    originalLength: full.length,
  });
  if (compactStr.length <= maxChars) return compactStr;

  const criticalFields = extractCriticalDecisionSnapshot(output.data);
  if (criticalFields) {
    const criticalPayload = JSON.stringify({
      ok: envelope.ok,
      ...(output.error ? { error: output.error } : {}),
      summary: output.summary,
      criticalFields,
      truncated: true,
      originalLength: full.length,
    });
    if (criticalPayload.length <= maxChars) return criticalPayload;
  }

  return JSON.stringify({
    ok: envelope.ok,
    ...(output.error ? { error: output.error } : {}),
    summary: output.summary,
    ...(criticalFields
      ? {
          verdict: criticalFields.verdict,
          decision: criticalFields.decision,
          tradePlan: criticalFields.tradePlan,
          missingInformation: criticalFields.missingInformation,
        }
      : {}),
    dataPreview: compactStr.slice(0, Math.max(1200, maxChars - 800)),
    truncated: true,
  });
}

function shrinkValue(val: unknown, depth: number): unknown {
  if (val == null || typeof val !== "object") return val;
  if (depth >= 4) return "[nested]";
  if (Array.isArray(val)) {
    if (val.length > 18) {
      return [
        ...val.slice(0, 10).map((x) => shrinkValue(x, depth + 1)),
        `... (${val.length - 12} items omitted) ...`,
        ...val.slice(-2).map((x) => shrinkValue(x, depth + 1)),
      ];
    }
    return val.map((x) => shrinkValue(x, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (k === "bars" && Array.isArray(v) && v.length > 20) {
      out[k] = {
        totalBars: v.length,
        first: v[0],
        last5: v.slice(-5),
      };
      continue;
    }
    out[k] = shrinkValue(v, depth + 1);
  }
  return out;
}

/**
 * Per-turn ToolOrchestrator providing:
 * - Parallel batch execution for read-only tools with in-flight coalescing
 * - Strict sequential execution + idempotency guard for mutating tools (never retried on timeout)
 * - In-turn read-only deduplication/memoization
 * - Safe single retry on transient errors (read-only tools only)
 * - Per-tool timeout enforcement
 * - Total tool call budget & infinite-loop guard
 * - Explicit ok/error flags so tool errors are never interpreted as successful research
 */
export class ToolOrchestrator {
  private readonly cache = new Map<string, ToolRunOutput>();
  private readonly inflight = new Map<string, Promise<OrchestratorResult>>();
  private readonly failureCounts = new Map<string, number>();
  private readonly mutatingAttempted = new Map<
    string,
    { status: "succeeded" | "failed_or_timed_out"; summary: string }
  >();
  private totalExecuted = 0;
  private readonly maxCallsPerTurn: number;
  private readonly defaultTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly executor: (name: string, args: Record<string, unknown>) => Promise<ToolRunOutput>;

  constructor(options: {
    executor: (name: string, args: Record<string, unknown>) => Promise<ToolRunOutput>;
    maxCallsPerTurn?: number;
    defaultTimeoutMs?: number;
    retryDelayMs?: number;
  }) {
    this.executor = options.executor;
    this.maxCallsPerTurn = options.maxCallsPerTurn ?? 16;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 20_000;
    this.retryDelayMs = options.retryDelayMs ?? 150;
  }

  getStats() {
    return {
      totalExecuted: this.totalExecuted,
      cacheSize: this.cache.size,
      maxCallsPerTurn: this.maxCallsPerTurn,
    };
  }

  private timeoutFor(name: string): number {
    if (
      name === "scan_signals" ||
      name === "deep_analysis" ||
      name === "deep_research_asset" ||
      name === "run_backtest"
    ) {
      return Math.max(this.defaultTimeoutMs, 38_000);
    }
    return this.defaultTimeoutMs;
  }

  private async runWithTimeout(
    name: string,
    args: Record<string, unknown>,
    limitMs: number,
  ): Promise<ToolRunOutput> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.executor(name, args),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Tool ${name} timed out after ${Math.round(limitMs / 1000)}s`)),
            limitMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async executeOne(call: OrchestratorToolCall): Promise<OrchestratorResult> {
    const start = Date.now();
    const isMutating = MUTATING_TOOLS.has(call.name);
    const key = `${call.name}|${stableStringify(call.args)}`;

    // Mutating tool idempotency guard: never allow duplicate side effects in the same turn,
    // including after an ambiguous timeout where the prior operation may still commit.
    if (isMutating && this.mutatingAttempted.has(key)) {
      const prior = this.mutatingAttempted.get(key)!;
      const errMsg = `Duplicate mutating call ${call.name} blocked (prior attempt ${prior.status}) to prevent duplicate side effects.`;
      return {
        call,
        ok: false,
        error: "mutating_idempotency_guard",
        output: {
          ok: false,
          error: "mutating_idempotency_guard",
          summary: errMsg,
          data: {
            error: "mutating_idempotency_guard",
            tool: call.name,
            priorStatus: prior.status,
            priorSummary: prior.summary,
          },
        },
        cached: false,
        retried: false,
        blockedByGuard: true,
        durationMs: Date.now() - start,
      };
    }

    // Deduplication cache for read-only tools in the same turn
    if (!isMutating && this.cache.has(key)) {
      const cachedOut = this.cache.get(key) as ToolRunOutput;
      return {
        call,
        ok: cachedOut.ok ?? true,
        error: cachedOut.error,
        output: cachedOut,
        cached: true,
        retried: false,
        blockedByGuard: false,
        durationMs: Date.now() - start,
      };
    }

    // Coalesce identical in-flight read-only calls inside parallel batches
    if (!isMutating && this.inflight.has(key)) {
      const shared = await this.inflight.get(key)!;
      return {
        ...shared,
        call,
        cached: true,
        durationMs: Date.now() - start,
      };
    }

    // Loop guard: block repeating an identical failing call more than once
    if ((this.failureCounts.get(key) ?? 0) >= 2) {
      return {
        call,
        ok: false,
        error: "loop_guard_blocked",
        output: {
          ok: false,
          error: "loop_guard_blocked",
          summary: `Loop guard: skipped repeating failed call ${call.name} with identical arguments.`,
          data: { error: "loop_guard_blocked", tool: call.name },
        },
        cached: false,
        retried: false,
        blockedByGuard: true,
        durationMs: Date.now() - start,
      };
    }

    // Call budget guard
    if (this.totalExecuted >= this.maxCallsPerTurn) {
      return {
        call,
        ok: false,
        error: "tool_budget_exceeded",
        output: {
          ok: false,
          error: "tool_budget_exceeded",
          summary: `Tool call budget reached (${this.maxCallsPerTurn} calls/turn) — synthesize answer from collected evidence.`,
          data: { error: "tool_budget_exceeded", limit: this.maxCallsPerTurn },
        },
        cached: false,
        retried: false,
        blockedByGuard: true,
        durationMs: Date.now() - start,
      };
    }

    this.totalExecuted++;
    const limitMs = this.timeoutFor(call.name);

    const runPromise = (async (): Promise<OrchestratorResult> => {
      let retried = false;
      const maxAttempts = isMutating ? 1 : 2;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const out = await this.runWithTimeout(call.name, call.args, limitMs);
          const payloadHasError =
            out.ok === false ||
            Boolean(out.error) ||
            (out.data != null &&
              typeof out.data === "object" &&
              !Array.isArray(out.data) &&
              typeof (out.data as Record<string, unknown>).error === "string" &&
              (out.data as Record<string, unknown>).error !== "");
          const normalizedOut: ToolRunOutput = {
            ...out,
            ok: !payloadHasError,
            ...(payloadHasError
              ? {
                  error:
                    out.error ??
                    String((out.data as Record<string, unknown>)?.error ?? "tool_error"),
                }
              : {}),
          };

          if (isMutating) {
            this.mutatingAttempted.set(key, {
              status: payloadHasError ? "failed_or_timed_out" : "succeeded",
              summary: normalizedOut.summary,
            });
          } else if (!payloadHasError) {
            this.cache.set(key, normalizedOut);
          } else {
            this.failureCounts.set(key, (this.failureCounts.get(key) ?? 0) + 1);
          }

          return {
            call,
            ok: !payloadHasError,
            error: normalizedOut.error,
            output: normalizedOut,
            cached: false,
            retried,
            blockedByGuard: false,
            durationMs: Date.now() - start,
          };
        } catch (err) {
          if (!isMutating && attempt === 0 && isTransientToolError(err)) {
            retried = true;
            if (this.retryDelayMs > 0) {
              await new Promise((r) => setTimeout(r, this.retryDelayMs));
            }
            continue;
          }
          this.failureCounts.set(key, (this.failureCounts.get(key) ?? 0) + 1);
          const msg = err instanceof Error ? err.message : String(err);
          if (isMutating) {
            this.mutatingAttempted.set(key, {
              status: "failed_or_timed_out",
              summary: `Tool failed: ${msg}`,
            });
          }
          return {
            call,
            ok: false,
            error: msg,
            output: {
              ok: false,
              error: msg,
              summary: `Tool failed: ${msg}`,
              data: { error: msg, tool: call.name },
            },
            cached: false,
            retried,
            blockedByGuard: false,
            durationMs: Date.now() - start,
          };
        }
      }

      return {
        call,
        ok: false,
        error: "unknown",
        output: {
          ok: false,
          error: "unknown",
          summary: "Tool failed unexpectedly",
          data: { error: "unknown", tool: call.name },
        },
        cached: false,
        retried,
        blockedByGuard: false,
        durationMs: Date.now() - start,
      };
    })();

    if (!isMutating) {
      this.inflight.set(key, runPromise);
    }
    try {
      return await runPromise;
    } finally {
      if (!isMutating) {
        this.inflight.delete(key);
      }
    }
  }

  async executeBatch(
    calls: OrchestratorToolCall[],
    callbacks?: {
      onStart?: (call: OrchestratorToolCall) => void;
      onEnd?: (res: OrchestratorResult) => void;
    },
  ): Promise<OrchestratorResult[]> {
    // Run read-only tools in parallel (with in-flight deduplication);
    // run mutating batches sequentially to guarantee order and prevent race side effects.
    const hasMutating = calls.some((c) => MUTATING_TOOLS.has(c.name));
    if (!hasMutating) {
      return Promise.all(
        calls.map(async (call) => {
          callbacks?.onStart?.(call);
          const res = await this.executeOne(call);
          callbacks?.onEnd?.(res);
          return res;
        }),
      );
    }

    const results: OrchestratorResult[] = [];
    for (const call of calls) {
      callbacks?.onStart?.(call);
      const res = await this.executeOne(call);
      callbacks?.onEnd?.(res);
      results.push(res);
    }
    return results;
  }
}

export type ResearchGateId =
  | "exact_timeframe_match"
  | "critical_data_available"
  | "quote_freshness"
  | "quote_verification"
  | "spread_acceptable"
  | "event_risk_calendar"
  | "event_risk_gate"
  | "directional_setup"
  | "grade_qualification"
  | "regime_suitability"
  | "mtf_availability"
  | "mtf_alignment_state"
  | "mtf_alignment_score"
  | "historical_oos_evidence"
  | "oos_sample_size"
  | "oos_net_expectancy"
  | "stop_and_target_valid"
  | "net_risk_reward";

export interface ResearchGateResult {
  id: ResearchGateId;
  passed: boolean;
  blocking: boolean;
  observed: string | number | boolean | null;
  threshold: string | number | boolean | null;
  reason: string;
}

export interface ResearchDecision {
  verdict: "TRADE" | "WATCHLIST" | "NO TRADE";
  direction: "buy" | "sell" | "neutral";
  requestedTimeframe: string;
  evaluatedTimeframe: string | null;
  timeframeMatched: boolean;
  protectiveExitsBlocked: false;
  gates: ResearchGateResult[];
  failedGates: ResearchGateId[];
  rejectionReasons: string[];
  historicalEvidencePolicy: string;
  probabilityCalibrated: boolean;
}

export interface StructuredResearchReport {
  symbol: string;
  market: string;
  timeframe: string;
  requestedTimeframe: string;
  selectedTimeframe: string | null;
  generatedAtUtc: string;
  generatedAtLocal: string;
  timezone: string;
  dataSources: string[];
  factsRetrieved: {
    price: number | null;
    quoteSource: string | null;
    quoteAsOf: string | null;
    quoteLagSec: number | null;
    quoteStale: boolean;
    marketOpen: boolean;
    verificationStatus: string;
    spreadPct: number | null;
  };
  calculatedIndicators: SignalCandidate["indicators"] | null;
  marketRegime: RegimeClassification | null;
  mtfAlignment: MtfAlignmentReport | null;
  bullishEvidence: string[];
  bearishEvidence: string[];
  historicalValidation: {
    setup: string | null;
    grade: string;
    qualityScore: number;
    edgeR: number | null;
    prob: number | null;
    probCalibration: string;
    oosTrades: number;
    oosWinRate: number | null;
    oosNetExpectancyR: number | null;
    oosGrossExpectancyR: number | null;
    profitFactor: number | null;
    costR: number | null;
    note: string;
  };
  exitStrategyComparison: ExitStrategyComparisonReport | null;
  pattern5yContext: {
    available: boolean;
    bias: string | null;
    expectedReturnPct: number | null;
    yearsCovered: number | null;
    stale: boolean;
    note: string;
  };
  eventRisk: {
    gate: EventRiskGate | null;
    calendarAvailable: boolean;
    newsLabel: string | null;
    newsConflict: string | null;
    relevantDrivers: string[];
  };
  portfolioImpact: {
    alreadyHeld: boolean;
    existingQty: number;
    existingAccount: string | null;
    riskLimitMaxPct: number | null;
  };
  missingInformation: string[];
  decision: ResearchDecision;
  verdict: "trade" | "watchlist" | "no_trade";
  verdictDirection: "buy" | "sell" | "neutral";
  verdictReasons: string[];
  tradePlan: {
    tradeable: boolean;
    entry: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    riskReward: number | null;
    netRiskReward: number | null;
    recommendedExitStrategy: string | null;
  };
  confidenceLimitations: string[];
  separationNote: string;
}

export interface EvaluateResearchDecisionInput {
  market: MarketKind;
  requestedTimeframe: string;
  availableTimeframes: string[];
  chosen: SignalCandidate | null;
  quote: {
    price: number;
    stale?: boolean;
    marketOpen?: boolean;
  } | null;
  verifyStatus: string;
  spreadPct: number | null;
  mtfAlignment: MtfAlignmentReport | null;
  eventGate: EventRiskGate | null;
  calendarAvailable: boolean;
  calendarStatus?: CalendarAvailabilityStatus;
  calendarReason?: string | null;
  hasCriticalHistory: boolean;
  missingInformation: string[];
  allowValidatedCounterTrend?: boolean;
  minAlignmentScore?: number;
  minOosTrades?: number;
  minNetRr?: number;
  maxSpreadPct?: number;
}

const VALID_EVENT_GATE_LEVELS = new Set([
  "normal",
  "caution",
  "high_risk",
  "block_new_entry",
]);

const VALID_REGIME_SUITABILITIES = new Set([
  "ideal",
  "acceptable",
  "favorable",
  "neutral",
  "penalized",
  "avoid",
]);

const ACCEPTABLE_MTF_STATES = new Set([
  "full_alignment",
  "partial_alignment",
]);

/**
 * Strictly validates real economic calendar retrieval and payload integrity.
 * Never allows a candidate's eventRiskGate or missing/errored/incomplete
 * calendar payloads to satisfy calendar availability.
 */
export function resolveCalendarAvailability(
  sentiment: SentimentResult | null | undefined,
): {
  available: boolean;
  status: CalendarAvailabilityStatus;
  reason: string;
} {
  if (!sentiment || typeof sentiment !== "object") {
    return {
      available: false,
      status: "unavailable",
      reason: "Economic calendar and sentiment data are unavailable.",
    };
  }
  if (sentiment.calendarStatus === "error") {
    return {
      available: false,
      status: "error",
      reason: `Economic calendar retrieval failed (${sentiment.calendarError || "upstream calendar error"}).`,
    };
  }
  if (sentiment.calendarStatus === "incomplete") {
    return {
      available: false,
      status: "incomplete",
      reason: `Economic calendar response was incomplete or malformed (${sentiment.calendarError || "incomplete payload"}).`,
    };
  }
  if (sentiment.calendarStatus === "unavailable" || sentiment.calendarAvailable !== true) {
    return {
      available: false,
      status: "unavailable",
      reason: "Economic calendar data is unavailable.",
    };
  }
  const validated = validateCalendarEventsPayload(sentiment.events);
  if (!validated.valid) {
    return {
      available: false,
      status: "incomplete",
      reason: validated.reason ?? "Economic calendar payload is incomplete or malformed.",
    };
  }
  return {
    available: true,
    status: "available",
    reason: "Economic calendar retrieved and validated.",
  };
}

function deriveNetRiskReward(
  chosen: SignalCandidate | null,
  market: MarketKind,
): number | null {
  if (!chosen) return null;
  // Fail closed if netRiskReward is explicitly provided but malformed (e.g. NaN, Infinity, <= 0)
  if (chosen.netRiskReward !== undefined && chosen.netRiskReward !== null) {
    if (
      typeof chosen.netRiskReward !== "number" ||
      !Number.isFinite(chosen.netRiskReward) ||
      chosen.netRiskReward <= 0
    ) {
      return null;
    }
    return chosen.netRiskReward;
  }
  const { entry, stopLoss, takeProfit, direction } = chosen;
  if (
    typeof entry !== "number" ||
    typeof stopLoss !== "number" ||
    typeof takeProfit !== "number" ||
    !Number.isFinite(entry) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(takeProfit) ||
    entry <= 0 ||
    stopLoss <= 0 ||
    takeProfit <= 0 ||
    (direction !== "buy" && direction !== "sell")
  ) {
    return null;
  }
  const isBuy = direction === "buy";
  const risk = isBuy ? entry - stopLoss : stopLoss - entry;
  const reward = isBuy ? takeProfit - entry : entry - takeProfit;
  if (!(risk > 0) || !(reward > 0)) return null;
  let costPct: number;
  if (chosen.costPct !== undefined && chosen.costPct !== null) {
    if (typeof chosen.costPct !== "number" || !Number.isFinite(chosen.costPct) || chosen.costPct < 0) {
      return null;
    }
    costPct = chosen.costPct;
  } else {
    costPct = roundTripCost(market);
  }
  const costAbs = entry * costPct;
  const netReward = reward - costAbs;
  const netRisk = risk + costAbs;
  return netRisk > 0 ? Math.round((netReward / netRisk) * 1000) / 1000 : null;
}

/**
 * Deterministic, structured decision engine for Deep Research verdicts.
 * Enforces every required safety, timeframe, MTF alignment, OOS evidence,
 * spread/verification, SL/TP, net R:R, and event-risk gate before permitting TRADE.
 * Never blocks protective exits (`protectiveExitsBlocked: false`).
 */
export function evaluateResearchDecision(
  input: EvaluateResearchDecisionInput,
): ResearchDecision {
  const {
    market,
    requestedTimeframe,
    availableTimeframes,
    chosen,
    quote,
    verifyStatus,
    spreadPct,
    mtfAlignment,
    eventGate,
    calendarAvailable,
    hasCriticalHistory,
  } = input;

  const minAlignmentScore = input.minAlignmentScore ?? MIN_MTF_ALIGNMENT_SCORE;
  const minOosTrades = input.minOosTrades ?? MIN_TRADE_OOS_TRADES;
  const minNetRr = input.minNetRr ?? MIN_NET_RISK_REWARD;
  const maxSpreadPct =
    input.maxSpreadPct ?? MAX_SPREAD_PCT_BY_MARKET[market] ?? 0.35;

  const gates: ResearchGateResult[] = [];
  const addGate = (g: ResearchGateResult) => gates.push(g);

  // 1. Exact timeframe match (never silently substitute another timeframe)
  const validRequestedTf =
    typeof requestedTimeframe === "string" && requestedTimeframe.trim().length > 0;
  const timeframeMatched = Boolean(
    validRequestedTf &&
      chosen &&
      typeof chosen.timeframe === "string" &&
      chosen.timeframe === requestedTimeframe,
  );
  addGate({
    id: "exact_timeframe_match",
    passed: timeframeMatched,
    blocking: true,
    observed: chosen?.timeframe ?? null,
    threshold: requestedTimeframe,
    reason: timeframeMatched
      ? `Candidate matches requested timeframe (${requestedTimeframe}).`
      : availableTimeframes.length > 0
        ? `No candidate available for requested timeframe ${requestedTimeframe} (available: ${availableTimeframes.join(", ")}); refusing to substitute another timeframe.`
        : `No candidate available for requested timeframe ${requestedTimeframe}.`,
  });

  // 2. Critical data availability (live quote + candle history + candidate)
  const hasQuotePrice = Boolean(
    quote != null &&
      typeof quote.price === "number" &&
      Number.isFinite(quote.price) &&
      quote.price > 0,
  );
  const criticalOk = hasQuotePrice && hasCriticalHistory === true && chosen != null;
  const missingParts: string[] = [];
  if (!hasQuotePrice) missingParts.push("live quote");
  if (hasCriticalHistory !== true) missingParts.push(`${requestedTimeframe} candle history`);
  if (!chosen) missingParts.push(`${requestedTimeframe} signal analysis`);
  addGate({
    id: "critical_data_available",
    passed: criticalOk,
    blocking: true,
    observed: criticalOk ? "complete" : missingParts.join(", "),
    threshold: "quote + history + signal",
    reason: criticalOk
      ? "Critical market quote, candle history, and signal data are available."
      : `Missing critical data: ${missingParts.join(", ")}.`,
  });

  // 3. Quote freshness & market open (strict fail-closed: undefined stale/marketOpen fails)
  const quoteFresh = Boolean(
    hasQuotePrice &&
      quote?.stale === false &&
      quote?.marketOpen === true &&
      chosen?.dataQuality?.stale !== true &&
      chosen?.marketOpen !== false,
  );
  const freshnessObserved = !hasQuotePrice
    ? "missing_quote"
    : quote?.stale === undefined || quote?.marketOpen === undefined
      ? "unknown_freshness_or_session"
      : quoteFresh
        ? "fresh_open"
        : "stale_or_closed";
  addGate({
    id: "quote_freshness",
    passed: quoteFresh,
    blocking: true,
    observed: freshnessObserved,
    threshold: "fresh_open",
    reason: quoteFresh
      ? "Live quote is fresh and market session is open."
      : freshnessObserved === "unknown_freshness_or_session"
        ? "Quote freshness or market-open state is missing/unknown — fail-closed, do not trade."
        : "Live quote is stale, unavailable, or market session is closed — do not trade.",
  });

  // 4. Quote verification status
  const normVerify =
    typeof verifyStatus === "string" && verifyStatus.trim().length > 0
      ? verifyStatus.trim().toLowerCase()
      : "unknown";
  const verifyPassed = ACCEPTABLE_VERIFY_STATUSES.has(normVerify);
  addGate({
    id: "quote_verification",
    passed: verifyPassed,
    blocking: true,
    observed: normVerify,
    threshold: [...ACCEPTABLE_VERIFY_STATUSES].join("|"),
    reason: verifyPassed
      ? `Quote verification passed (${normVerify}).`
      : `Quote verification failed or unverified (status: ${normVerify}).`,
  });

  // 5. Spread acceptable (strict fail-closed: missing, null, NaN, negative, or excessive spread MUST block TRADE)
  const maxSpreadValid =
    typeof maxSpreadPct === "number" && Number.isFinite(maxSpreadPct) && maxSpreadPct >= 0;
  let spreadPassed = false;
  let spreadObserved: number | string | null = null;
  let spreadReason: string;

  if (spreadPct === undefined || spreadPct === null) {
    spreadObserved = null;
    spreadReason =
      "Quote spread is missing or unavailable — cannot verify execution cost safety; do not trade.";
  } else if (typeof spreadPct !== "number" || !Number.isFinite(spreadPct)) {
    spreadObserved = String(spreadPct);
    spreadReason = `Quote spread is malformed or non-finite (${String(spreadPct)}) — do not trade.`;
  } else if (spreadPct < 0) {
    spreadObserved = spreadPct;
    spreadReason = `Quote spread is negative (${spreadPct}%) — invalid market quote; do not trade.`;
  } else if (!maxSpreadValid) {
    spreadObserved = spreadPct;
    spreadReason = "Maximum acceptable spread threshold is invalid — fail-closed.";
  } else if (spreadPct > maxSpreadPct) {
    spreadObserved = spreadPct;
    spreadReason = `Quote spread ${spreadPct.toFixed(3)}% exceeds maximum acceptable ${maxSpreadPct.toFixed(2)}% for ${market}.`;
  } else {
    spreadPassed = true;
    spreadObserved = spreadPct;
    spreadReason = `Quote spread ${spreadPct.toFixed(3)}% is within ${maxSpreadPct.toFixed(2)}% limit.`;
  }
  addGate({
    id: "spread_acceptable",
    passed: spreadPassed,
    blocking: true,
    observed: spreadObserved,
    threshold: maxSpreadValid ? maxSpreadPct : "invalid",
    reason: spreadReason,
  });

  // 6. Economic calendar availability (strictly separate from eventGate; candidate eventRiskGate can NEVER bypass)
  const calOk = calendarAvailable === true;
  const calStatusObserved = calOk
    ? "available"
    : (input.calendarStatus && input.calendarStatus !== "available"
        ? input.calendarStatus
        : "unavailable");
  addGate({
    id: "event_risk_calendar",
    passed: calOk,
    blocking: true,
    observed: calStatusObserved,
    threshold: "available",
    reason: calOk
      ? "Economic calendar data retrieved and validated."
      : input.calendarReason && input.calendarReason.trim().length > 0
        ? `${input.calendarReason} — cannot clear scheduled macro event risk; protective exits remain unrestricted.`
        : "Economic calendar data unavailable — cannot clear scheduled macro event risk; protective exits remain unrestricted.",
  });

  // 7. Event-risk entry block (strict fail-closed: missing or malformed eventGate fails; never blocks protective exits)
  const eventGateValid = Boolean(
    eventGate != null &&
      typeof eventGate === "object" &&
      typeof eventGate.level === "string" &&
      VALID_EVENT_GATE_LEVELS.has(eventGate.level) &&
      typeof eventGate.blocksNewEntry === "boolean",
  );
  const eventCleared = Boolean(
    eventGateValid &&
      eventGate!.blocksNewEntry === false &&
      eventGate!.level !== "block_new_entry",
  );
  addGate({
    id: "event_risk_gate",
    passed: eventCleared,
    blocking: true,
    observed: eventGateValid ? eventGate!.level : "missing_or_malformed",
    threshold: "normal|caution|high_risk (blocksNewEntry=false)",
    reason: !eventGateValid
      ? "Event-risk gate decision is missing or malformed — cannot confirm macro event clearance; protective exits remain unrestricted."
      : eventCleared
        ? `Event-risk gate allows new entries (${eventGate!.level}); protective exits remain unrestricted.`
        : `High-impact scheduled event blocks new entries (${eventGate!.reasons?.join("; ") || eventGate!.nextEventTitle || "imminent release"}); protective exits remain unrestricted.`,
  });

  // 8. Directional setup present
  const hasDirection = Boolean(
    chosen &&
      (chosen.direction === "buy" || chosen.direction === "sell") &&
      typeof chosen.setup === "string" &&
      chosen.setup.trim().length > 0,
  );
  addGate({
    id: "directional_setup",
    passed: hasDirection,
    blocking: true,
    observed: chosen?.direction ?? "neutral",
    threshold: "buy|sell",
    reason: hasDirection
      ? `Directional setup identified (${chosen!.direction.toUpperCase()} ${chosen!.setup}).`
      : "No directional buy/sell setup present.",
  });

  // 9. Grade qualification (A or B required for TRADE)
  const gradeAB = Boolean(
    chosen &&
      (chosen.grade === "A" || chosen.grade === "B") &&
      typeof chosen.qualityScore === "number" &&
      Number.isFinite(chosen.qualityScore),
  );
  addGate({
    id: "grade_qualification",
    passed: gradeAB,
    blocking: true,
    observed: chosen?.grade ?? "D",
    threshold: "A|B",
    reason: gradeAB
      ? `Setup qualifies at Grade ${chosen!.grade} (Q${chosen!.qualityScore}).`
      : `Grade ${chosen?.grade ?? "D"} does not qualify for TRADE (requires Grade A or B).`,
  });

  // 10. Regime suitability (strict fail-closed: missing or malformed suitability fails)
  const regimeSuitabilityVal = chosen?.regimeSuitability?.suitability;
  const regimeValid =
    typeof regimeSuitabilityVal === "string" &&
    VALID_REGIME_SUITABILITIES.has(regimeSuitabilityVal);
  const regimeOk = regimeValid && regimeSuitabilityVal !== "avoid";
  addGate({
    id: "regime_suitability",
    passed: regimeOk,
    blocking: true,
    observed: regimeValid ? regimeSuitabilityVal : "missing_or_malformed",
    threshold: "favorable|neutral|penalized",
    reason: !regimeValid
      ? "Regime suitability evaluation is missing or malformed — fail-closed, do not trade."
      : regimeOk
        ? `Regime suitability acceptable (${regimeSuitabilityVal}).`
        : `Setup is unsuitable in current market regime (${chosen?.regimeSuitability?.reason ?? "avoid"}).`,
  });

  // 11-13. Multi-timeframe alignment availability, state, and minimum score
  const mtfAvailable = Boolean(
    mtfAlignment != null &&
      typeof mtfAlignment === "object" &&
      typeof mtfAlignment.alignmentState === "string" &&
      mtfAlignment.alignmentState.trim().length > 0 &&
      typeof mtfAlignment.alignmentScore === "number" &&
      Number.isFinite(mtfAlignment.alignmentScore),
  );
  addGate({
    id: "mtf_availability",
    passed: mtfAvailable,
    blocking: true,
    observed: mtfAvailable ? "available" : "missing_or_malformed",
    threshold: "available",
    reason: mtfAvailable
      ? `Multi-timeframe alignment available (${mtfAlignment!.hierarchy?.higherTf ?? mtfAlignment!.higherTf?.timeframe ?? "HTF"} / ${mtfAlignment!.hierarchy?.middleTf ?? mtfAlignment!.middleTf?.timeframe ?? "MTF"} / ${mtfAlignment!.hierarchy?.executionTf ?? mtfAlignment!.executionTf?.timeframe ?? requestedTimeframe}).`
      : "Multi-timeframe alignment data is unavailable or malformed — cannot confirm higher-timeframe context.",
  });

  const primaryStats =
    chosen?.validation?.find(
      (v) => v && v.setupId === chosen.setup && (v.dir === 1) === (chosen.direction === "buy"),
    ) ?? null;

  const oosStats = primaryStats?.outOfSample ?? null;
  const oosTradesValid =
    oosStats != null &&
    typeof oosStats.trades === "number" &&
    Number.isFinite(oosStats.trades) &&
    oosStats.trades >= 0;
  const oosTrades = oosTradesValid ? oosStats!.trades : 0;
  const oosNetExp: number | null =
    oosStats != null &&
    typeof oosStats.expectancyR === "number" &&
    Number.isFinite(oosStats.expectancyR)
      ? oosStats.expectancyR
      : null;
  const costR =
    chosen?.costR != null && typeof chosen.costR === "number" && Number.isFinite(chosen.costR)
      ? Math.max(0, chosen.costR)
      : 0;
  const oosGrossExp: number | null =
    oosNetExp != null ? Math.round((oosNetExp + costR) * 1000) / 1000 : null;

  const counterTrendExplicitlyValidated = Boolean(
    input.allowValidatedCounterTrend === true &&
      chosen?.setup &&
      COUNTER_TREND_PERMITTED_SETUPS.has(chosen.setup) &&
      oosTradesValid &&
      oosTrades >= minOosTrades &&
      oosNetExp != null &&
      oosNetExp > 0,
  );

  const mtfState = mtfAvailable ? mtfAlignment!.alignmentState : null;
  const mtfStateKnown =
    mtfState != null &&
    (ACCEPTABLE_MTF_STATES.has(mtfState) ||
      mtfState === "conflicting" ||
      mtfState === "counter_trend");
  const mtfStatePassed = Boolean(
    mtfAvailable &&
      mtfState != null &&
      (ACCEPTABLE_MTF_STATES.has(mtfState) ||
        (mtfState === "counter_trend" && counterTrendExplicitlyValidated)),
  );
  addGate({
    id: "mtf_alignment_state",
    passed: mtfStatePassed,
    blocking: true,
    observed: mtfState ?? "missing",
    threshold: counterTrendExplicitlyValidated
      ? "full_alignment|partial_alignment|validated_counter_trend"
      : "full_alignment|partial_alignment",
    reason: !mtfAvailable
      ? "MTF alignment state missing or malformed."
      : !mtfStateKnown
        ? `Unrecognized MTF alignment state ("${mtfState}") rejected — fail-closed.`
        : mtfState === "conflicting"
          ? `Conflicting multi-timeframe alignment rejected (${mtfAlignment!.conflictWarnings.join("; ") || mtfAlignment!.summary}).`
          : mtfState === "counter_trend" && !counterTrendExplicitlyValidated
            ? `Counter-trend setup against higher timeframe (${mtfAlignment!.higherTf?.timeframe ?? "HTF"} ${mtfAlignment!.higherTf?.bias ?? "bias"}) rejected without separately validated counter-trend permission.`
            : `Multi-timeframe alignment state acceptable (${mtfState}).`,
  });

  const mtfScore = mtfAvailable ? mtfAlignment!.alignmentScore : null;
  const mtfScorePassed = Boolean(
    mtfAvailable &&
      mtfScore != null &&
      Number.isFinite(mtfScore) &&
      mtfScore >= minAlignmentScore &&
      mtfScore <= 100,
  );
  addGate({
    id: "mtf_alignment_score",
    passed: mtfScorePassed,
    blocking: true,
    observed: mtfScore,
    threshold: minAlignmentScore,
    reason: !mtfAvailable
      ? "MTF alignment score unavailable or malformed."
      : mtfScorePassed
        ? `MTF alignment score ${mtfScore}/100 meets minimum ${minAlignmentScore}/100.`
        : `MTF alignment score ${mtfScore}/100 is outside acceptable range (${minAlignmentScore}..100).`,
  });

  // 14-16. Historical OOS evidence, sample size, and net expectancy after costs
  const hasOosEvidence = Boolean(
    primaryStats != null && oosStats != null && oosTradesValid && oosNetExp != null,
  );
  addGate({
    id: "historical_oos_evidence",
    passed: hasOosEvidence,
    blocking: true,
    observed: hasOosEvidence ? "present" : "missing_or_malformed",
    threshold: "present",
    reason: hasOosEvidence
      ? `Historical out-of-sample replay evidence found for setup "${chosen?.setup}".`
      : "Valid historical out-of-sample evidence for the selected setup is missing or malformed.",
  });

  const oosSamplePassed = hasOosEvidence && (
    oosTrades >= minOosTrades ||
    Boolean(
      primaryStats?.pooled?.validated &&
        typeof primaryStats.pooled.outOfSample?.trades === "number" &&
        primaryStats.pooled.outOfSample.trades >= minOosTrades,
    )
  );
  const effectiveOosTrades = primaryStats?.pooled?.validated
    ? Math.max(oosTrades, primaryStats.pooled.outOfSample?.trades ?? 0)
    : oosTrades;
  addGate({
    id: "oos_sample_size",
    passed: oosSamplePassed,
    blocking: true,
    observed: oosTradesValid ? effectiveOosTrades : null,
    threshold: minOosTrades,
    reason: oosSamplePassed
      ? `Resolved OOS sample (${effectiveOosTrades} trades${effectiveOosTrades > oosTrades ? ` via validated pooled multi-symbol OOS, ${oosTrades} on symbol` : ""}) meets minimum threshold (${minOosTrades}).`
      : `Insufficient resolved OOS sample (${oosTrades}/${minOosTrades} trades) for a TRADE verdict.`,
  });

  // Strict fail-closed: BOTH OOS net expectancy AND candidate net edgeR (after costs) must be finite and > 0
  const candidateNetEdge =
    (chosen?.netEdgeR ?? chosen?.edgeR) != null &&
    typeof (chosen?.netEdgeR ?? chosen?.edgeR) === "number" &&
    Number.isFinite((chosen?.netEdgeR ?? chosen?.edgeR) as number)
      ? ((chosen?.netEdgeR ?? chosen?.edgeR) as number)
      : null;
  const oosNetPositive = Boolean(
    hasOosEvidence &&
      oosNetExp != null &&
      oosNetExp > 0 &&
      candidateNetEdge != null &&
      candidateNetEdge > 0,
  );
  const netExpObserved =
    oosNetExp != null && candidateNetEdge != null
      ? Math.min(oosNetExp, candidateNetEdge)
      : (oosNetExp ?? candidateNetEdge);
  addGate({
    id: "oos_net_expectancy",
    passed: oosNetPositive,
    blocking: true,
    observed: netExpObserved,
    threshold: "> 0R net",
    reason: oosNetPositive
      ? `Positive OOS net expectancy after costs (+${oosNetExp!.toFixed(2)}R; candidate net edge +${candidateNetEdge!.toFixed(2)}R; gross ${oosGrossExp != null ? `+${oosGrossExp.toFixed(2)}R` : "n/a"}, cost ${costR.toFixed(2)}R).`
      : oosNetExp == null
        ? "Out-of-sample net expectancy is unavailable or non-finite."
        : oosNetExp <= 0
          ? `Out-of-sample net expectancy after costs is non-positive (${oosNetExp.toFixed(2)}R${oosGrossExp != null && oosGrossExp > 0 ? `; gross +${oosGrossExp.toFixed(2)}R eroded by ${costR.toFixed(2)}R costs` : ""}).`
          : candidateNetEdge == null
            ? "Candidate net edgeR after costs is missing or non-finite — fail-closed."
            : `Candidate net edge after costs is non-positive (${candidateNetEdge.toFixed(2)}R).`,
  });

  // 17. Valid stop-loss and take-profit levels
  const entry = chosen?.entry;
  const sl = chosen?.stopLoss;
  const tp = chosen?.takeProfit;
  const levelsNumeric = Boolean(
    chosen &&
      typeof entry === "number" &&
      typeof sl === "number" &&
      typeof tp === "number" &&
      Number.isFinite(entry) &&
      Number.isFinite(sl) &&
      Number.isFinite(tp) &&
      entry > 0 &&
      sl > 0 &&
      tp > 0,
  );
  const levelsOrdered = Boolean(
    levelsNumeric &&
      ((chosen!.direction === "buy" && (sl as number) < (entry as number) && (tp as number) > (entry as number)) ||
        (chosen!.direction === "sell" && (sl as number) > (entry as number) && (tp as number) < (entry as number))),
  );
  addGate({
    id: "stop_and_target_valid",
    passed: levelsOrdered,
    blocking: true,
    observed: levelsOrdered
      ? `entry=${entry}, sl=${sl}, tp=${tp}`
      : `invalid(entry=${entry ?? "null"}, sl=${sl ?? "null"}, tp=${tp ?? "null"})`,
    threshold: "finite ordered SL/TP",
    reason: levelsOrdered
      ? "Entry, stop-loss, and take-profit levels are valid and properly ordered."
      : "Stop-loss and/or take-profit levels are missing, non-finite, or inverted relative to entry.",
  });

  // 18. Net reward/risk >= required minimum after costs
  const netRr = deriveNetRiskReward(chosen, market);
  const netRrPassed = Boolean(
    levelsOrdered && netRr != null && Number.isFinite(netRr) && netRr >= minNetRr,
  );
  addGate({
    id: "net_risk_reward",
    passed: netRrPassed,
    blocking: true,
    observed: netRr,
    threshold: minNetRr,
    reason: netRrPassed
      ? `Net reward/risk (${netRr!.toFixed(2)}R after costs) meets minimum ${minNetRr.toFixed(2)}R.`
      : `Net reward/risk (${netRr != null ? `${netRr.toFixed(2)}R` : "unavailable or malformed"}) is below required minimum ${minNetRr.toFixed(2)}R after costs.`,
  });

  const failed = gates.filter((g) => !g.passed);
  const failedIds = failed.map((g) => g.id);
  const failedSet = new Set<ResearchGateId>(failedIds);

  // Hard no-trade failures that CANNOT be upgraded even to WATCHLIST
  const hardNoTradeGates: ResearchGateId[] = [
    "exact_timeframe_match",
    "critical_data_available",
    "quote_freshness",
    "quote_verification",
    "spread_acceptable",
    "event_risk_calendar",
    "event_risk_gate",
    "directional_setup",
    "regime_suitability",
    "mtf_availability",
    "historical_oos_evidence",
    "oos_net_expectancy",
    "stop_and_target_valid",
    "net_risk_reward",
  ];

  const hasHardFailure = hardNoTradeGates.some((id) => failedSet.has(id));
  const isDisqualifyingMtf = !mtfStateKnown || mtfState === "conflicting";

  let verdict: ResearchDecision["verdict"];
  if (failed.length === 0) {
    verdict = "TRADE";
  } else if (
    !hasHardFailure &&
    !isDisqualifyingMtf &&
    chosen != null &&
    (chosen.grade === "A" || chosen.grade === "B" || chosen.grade === "C")
  ) {
    verdict = "WATCHLIST";
  } else {
    verdict = "NO TRADE";
  }

  const rejectionReasons = failed.map((g) => `[${g.id}] ${g.reason}`);
  const probabilityCalibrated = Boolean(
    chosen && chosen.probCalibration !== "uncalibrated_low_sample",
  );

  return {
    verdict,
    direction: verdict === "NO TRADE" ? "neutral" : (chosen?.direction ?? "neutral"),
    requestedTimeframe,
    evaluatedTimeframe: chosen?.timeframe ?? null,
    timeframeMatched,
    protectiveExitsBlocked: false,
    gates,
    failedGates: failedIds,
    rejectionReasons,
    historicalEvidencePolicy: HISTORICAL_EVIDENCE_POLICY,
    probabilityCalibrated,
  };
}

/**
 * Executes the 13-step structured quantitative research workflow for a single
 * instrument, assembling a verified StructuredResearchReport without fabricating
 * missing data, substituting timeframes, or conflating uncalibrated scores with
 * statistical edge.
 */
export async function runDeepResearchWorkflow(
  rawSymbol: string,
  options: {
    timeframe?: string;
    tz?: string;
    repo?: AppRepo;
    allowValidatedCounterTrend?: boolean;
    minAlignmentScore?: number;
    minOosTrades?: number;
    minNetRr?: number;
    deps?: {
      analyzeDeepMtf?: typeof analyzeDeepMtf;
      getHistory?: typeof getHistory;
      getQuote?: typeof getQuote;
      verifyPrice?: typeof verifyPrice;
      getSentiment?: typeof getSentiment;
      analyzeHistoricalPattern?: typeof analyzeHistoricalPattern;
    };
  } = {},
): Promise<StructuredResearchReport> {
  const detected = detectMarket(rawSymbol);
  const symbol = detected.canonical;
  const requestedTimeframe =
    options.timeframe && options.timeframe in TF_PARAMS ? options.timeframe : "1h";
  const tz = options.tz || "Asia/Dubai";
  const now = new Date();
  const missingInformation: string[] = [];
  const dataSources = new Set<string>();

  const deepFn =
    options.deps?.analyzeDeepMtf ??
    ((sym: string, o?: { includeSentiment?: boolean }) =>
      options.repo
        ? getUnifiedSymbolSignals(options.repo, sym, {
            includeSentiment: o?.includeSentiment,
            source: "agent_research",
          })
        : analyzeDeepMtf(sym, o));
  const histFn = options.deps?.getHistory ?? getHistory;
  const patternFn = options.deps?.analyzeHistoricalPattern ?? analyzeHistoricalPattern;

  // Step 1-5: Gather multi-timeframe analysis, verified quote, sentiment/calendar, 5Y pattern, and portfolio state in parallel
  const [deepRes, patternRes, execHistRes, portfolioRes] = await Promise.allSettled([
    deepFn(symbol, { includeSentiment: true }),
    patternFn(symbol),
    histFn(symbol, { interval: requestedTimeframe, bars: 500 }),
    options.repo
      ? Promise.all([options.repo.listAccounts(), options.repo.getRiskLimits()])
      : Promise.resolve(null),
  ]);

  const deep = deepRes.status === "fulfilled" ? deepRes.value : null;
  const pattern: HistoricalPatternReport | null =
    patternRes.status === "fulfilled" ? patternRes.value : null;
  const execHist = execHistRes.status === "fulfilled" ? execHistRes.value : null;

  if (!deep) missingInformation.push("Multi-timeframe signal analysis unavailable for this symbol.");
  if (!pattern) missingInformation.push("5-Year historical pattern comparison unavailable.");
  if (!execHist || !execHist.bars?.length) {
    missingInformation.push(`Execution timeframe (${requestedTimeframe}) candle history unavailable.`);
  }

  const candidates = deep?.candidates ?? [];
  const availableTimeframes = [...new Set(candidates.map((c) => c.timeframe))];
  // STRICT TIMEFRAME INTEGRITY: Only accept a candidate for the exact requested timeframe.
  const chosen: SignalCandidate | null =
    candidates.find((c) => c.timeframe === requestedTimeframe) ?? null;

  if (deep && !chosen) {
    missingInformation.push(
      `No candidate found for exact requested timeframe ${requestedTimeframe}${
        availableTimeframes.length ? ` (available: ${availableTimeframes.join(", ")})` : ""
      }.`,
    );
  }

  const quote = deep?.quote ?? null;
  const verify = deep?.verify ?? null;
  const sentiment: SentimentResult | null = deep?.sentiment ?? null;

  if (quote?.source) dataSources.add(quote.source);
  if (execHist?.source) dataSources.add(execHist.source);
  for (const s of sentiment?.sources ?? []) dataSources.add(s);

  const quoteStale = Boolean(
    !quote ||
      !Number.isFinite(quote.price) ||
      quote.price <= 0 ||
      quote.stale ||
      chosen?.dataQuality?.stale ||
      chosen?.marketOpen === false ||
      quote.marketOpen === false,
  );
  if (!quote) missingInformation.push("Live quote unavailable; cannot anchor actionable trade levels.");
  const calendarCheck = resolveCalendarAvailability(sentiment);
  const calendarAvailable = calendarCheck.available;
  if (!calendarAvailable) {
    missingInformation.push(calendarCheck.reason);
  }

  // Step 6-8: Regime, 3-tier MTF alignment, and OOS exit strategy comparison
  let regimeInfo: RegimeClassification | null = chosen?.regimeAnalysis ?? null;
  let mtfInfo: MtfAlignmentReport | null = chosen?.mtfAlignment ?? null;
  let exitComparison: ExitStrategyComparisonReport | null = null;
  const hasCriticalHistory = Boolean(
    (execHist && execHist.bars.length >= 60) || (chosen && (chosen.dataQuality?.bars ?? 0) >= 60),
  );

  if (execHist && execHist.bars.length >= 120) {
    const confirmed = execHist.bars.filter((b) => !b.partial);
    const params = TF_PARAMS[requestedTimeframe];
    const ctx = computeContext(confirmed, params, {
      timeframe: requestedTimeframe,
      market: detected.market,
      price: quote?.price ?? confirmed[confirmed.length - 1]?.close,
    });
    if (!regimeInfo) regimeInfo = classifyMarketRegime(ctx, ctx.i);
    if (!mtfInfo) {
      mtfInfo = evaluateMtfAlignment({
        executionTf: requestedTimeframe,
        direction: chosen?.direction ?? "neutral",
        executionBars: confirmed,
      });
    }
    if (chosen?.setup && (chosen.direction === "buy" || chosen.direction === "sell")) {
      exitComparison = compareExitStrategiesOos(
        ctx,
        chosen.setup,
        chosen.direction === "buy" ? 1 : -1,
        {
          rr: params.rr,
          atrMult: 1.5,
          maxHold: params.maxHold,
          costPct: roundTripCost(detected.market),
        },
        { oosOnly: true },
      );
    }
  }

  // Step 9: Separate bullish vs bearish evidence
  const bullishEvidence: string[] = [];
  const bearishEvidence: string[] = [];

  for (const f of chosen?.factors ?? []) {
    if (f.score >= 0.2) bullishEvidence.push(`${f.name}: ${f.detail}`);
    else if (f.score <= -0.2) bearishEvidence.push(`${f.name}: ${f.detail}`);
  }
  if (mtfInfo) {
    if (mtfInfo.higherTf.bias === "bullish") {
      bullishEvidence.push(`Higher TF (${mtfInfo.higherTf.timeframe}) bias is bullish (${mtfInfo.higherTf.strength}/100)`);
    } else if (mtfInfo.higherTf.bias === "bearish") {
      bearishEvidence.push(`Higher TF (${mtfInfo.higherTf.timeframe}) bias is bearish (${mtfInfo.higherTf.strength}/100)`);
    }
  }
  if (sentiment && sentiment.matchedCount > 0) {
    if (sentiment.score >= 0.15) {
      bullishEvidence.push(`News sentiment bullish (${sentiment.score.toFixed(2)}, ${sentiment.matchedCount} matched headlines)`);
    } else if (sentiment.score <= -0.15) {
      bearishEvidence.push(`News sentiment bearish (${sentiment.score.toFixed(2)}, ${sentiment.matchedCount} matched headlines)`);
    }
  }
  if (pattern && !pattern.stale && pattern.forecast?.bias && pattern.forecast.bias !== "neutral") {
    const line = `5Y analog context (${pattern.history?.windowLabel ?? "5Y"}, context only): ${pattern.forecast.bias} (${pattern.forecast.expectedReturnPct >= 0 ? "+" : ""}${pattern.forecast.expectedReturnPct.toFixed(2)}% over 20 candles)`;
    if (pattern.forecast.bias === "buy") bullishEvidence.push(line);
    else bearishEvidence.push(line);
  }

  // Step 10: Portfolio exposure check
  let alreadyHeld = false;
  let existingQty = 0;
  let existingAccount: string | null = null;
  let riskLimitMaxPct: number | null = null;
  if (portfolioRes.status === "fulfilled" && portfolioRes.value && options.repo) {
    const [accounts, limits] = portfolioRes.value;
    riskLimitMaxPct = limits.maxRiskPerTradePct;
    for (const acc of accounts) {
      const snap = await getAccountSnapshot(options.repo, acc.id).catch(() => null);
      const pos = snap?.positions.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
      if (pos && Math.abs(pos.qty) > 1e-8) {
        alreadyHeld = true;
        existingQty = pos.qty;
        existingAccount = acc.name;
        break;
      }
    }
  }

  // Step 11-13: Structured Decision Gate Evaluation
  const primaryStats =
    chosen?.validation?.find(
      (v) => v && v.setupId === chosen.setup && (v.dir === 1) === (chosen.direction === "buy"),
    ) ?? null;

  const eventGate = sentiment?.eventRiskGate ?? chosen?.eventRiskGate ?? null;
  const verifyStatus = verify?.status ?? chosen?.dataQuality?.status ?? "unknown";
  const spreadPct = verify?.spreadPct ?? chosen?.dataQuality?.spreadPct ?? null;

  const decision = evaluateResearchDecision({
    market: detected.market,
    requestedTimeframe,
    availableTimeframes,
    chosen,
    quote,
    verifyStatus,
    spreadPct,
    mtfAlignment: mtfInfo,
    eventGate,
    calendarAvailable,
    calendarStatus: calendarCheck.status,
    calendarReason: calendarCheck.reason,
    hasCriticalHistory,
    missingInformation,
    allowValidatedCounterTrend: options.allowValidatedCounterTrend,
    minAlignmentScore: options.minAlignmentScore,
    minOosTrades: options.minOosTrades,
    minNetRr: options.minNetRr,
  });

  const confidenceLimitations: string[] = [];
  if (chosen?.probCalibration === "uncalibrated_low_sample") {
    confidenceLimitations.push(
      `Low calibration sample (${primaryStats?.outOfSample?.trades ?? 0} OOS trades) — setup probability is NOT statistically calibrated and must not be treated as a proven win probability.`,
    );
  }
  if (pattern?.stale) {
    confidenceLimitations.push("5Y historical pattern reference is stale and excluded from confirmation.");
  }
  if (sentiment?.newsConflict?.hasConflict) {
    confidenceLimitations.push(sentiment.newsConflict.summary);
  }
  if (missingInformation.length) {
    confidenceLimitations.push(...missingInformation);
  }

  const verdict: StructuredResearchReport["verdict"] =
    decision.verdict === "TRADE"
      ? "trade"
      : decision.verdict === "WATCHLIST"
        ? "watchlist"
        : "no_trade";

  const verdictReasons: string[] =
    decision.verdict === "TRADE"
      ? [
          `TRADE approved on ${requestedTimeframe}: ${chosen!.direction.toUpperCase()} Grade ${chosen!.grade} (Q${chosen!.qualityScore}, MTF ${mtfInfo!.alignmentState} ${mtfInfo!.alignmentScore}/100, OOS net +${(primaryStats!.outOfSample!.expectancyR).toFixed(2)}R over ${primaryStats!.outOfSample!.trades} trades).`,
        ]
      : decision.verdict === "WATCHLIST"
        ? [
            `WATCHLIST on ${requestedTimeframe} (Grade ${chosen!.grade}, Q${chosen!.qualityScore}) — non-fatal gates pending: ${decision.rejectionReasons.join(" | ")}`,
          ]
        : decision.rejectionReasons.length > 0
          ? [...decision.rejectionReasons]
          : ["No validated positive-expectancy setup currently meets entry criteria."];

  const tradeable = decision.verdict === "TRADE" && chosen != null;
  const computedNetRr = deriveNetRiskReward(chosen, detected.market);
  const oosNetExp =
    primaryStats?.outOfSample && Number.isFinite(primaryStats.outOfSample.expectancyR)
      ? primaryStats.outOfSample.expectancyR
      : null;
  const costRVal = chosen?.costR ?? null;
  const oosGrossExp =
    oosNetExp != null && costRVal != null
      ? Math.round((oosNetExp + Math.max(0, costRVal)) * 1000) / 1000
      : null;

  return {
    symbol,
    market: detected.market,
    timeframe: chosen?.timeframe ?? requestedTimeframe,
    requestedTimeframe,
    selectedTimeframe: chosen?.timeframe ?? null,
    generatedAtUtc: now.toISOString(),
    generatedAtLocal: `${fmtZoned(now.getTime(), tz)} (${tz})`,
    timezone: tz,
    dataSources: [...dataSources],
    factsRetrieved: {
      price: quote?.price ?? chosen?.price ?? null,
      quoteSource: quote?.source ?? chosen?.dataSource ?? null,
      quoteAsOf: quote?.asOf ?? chosen?.quoteAsOf ?? null,
      quoteLagSec: quote?.lagSec ?? chosen?.dataQuality?.quoteLagSec ?? null,
      quoteStale,
      marketOpen: chosen?.marketOpen ?? quote?.marketOpen ?? false,
      verificationStatus: verifyStatus,
      spreadPct,
    },
    calculatedIndicators: chosen?.indicators ?? null,
    marketRegime: regimeInfo,
    mtfAlignment: mtfInfo,
    bullishEvidence,
    bearishEvidence,
    historicalValidation: {
      setup: chosen?.setup ?? null,
      grade: chosen?.grade ?? "D",
      qualityScore: chosen?.qualityScore ?? 0,
      edgeR: chosen?.edgeR ?? null,
      prob: chosen?.prob ?? null,
      probCalibration: chosen?.probCalibration ?? "uncalibrated_low_sample",
      oosTrades: primaryStats?.outOfSample?.trades ?? 0,
      oosWinRate: primaryStats?.outOfSample?.trades ? primaryStats.outOfSample.winRate : null,
      oosNetExpectancyR: oosNetExp,
      oosGrossExpectancyR: oosGrossExp,
      profitFactor: primaryStats?.profitFactor ?? null,
      costR: costRVal,
      note:
        chosen?.probCalibration === "uncalibrated_low_sample"
          ? "Uncalibrated probability — treat quality score as structural fit, NOT a proven win probability."
          : "Backed by out-of-sample replay after round-trip trading costs.",
    },
    exitStrategyComparison: exitComparison,
    pattern5yContext: {
      available: Boolean(pattern),
      bias: pattern?.forecast?.bias ?? null,
      expectedReturnPct: pattern?.forecast?.expectedReturnPct ?? null,
      yearsCovered: pattern?.history?.yearsCovered ?? null,
      stale: Boolean(pattern?.stale),
      note: "5-Year historical pattern comparison is context only and does not alter A–D grades.",
    },
    eventRisk: {
      gate: eventGate,
      calendarAvailable,
      newsLabel: sentiment?.label ?? null,
      newsConflict: sentiment?.newsConflict?.summary ?? null,
      relevantDrivers: sentiment?.relevantDrivers ?? [],
    },
    portfolioImpact: {
      alreadyHeld,
      existingQty,
      existingAccount,
      riskLimitMaxPct,
    },
    missingInformation,
    decision,
    verdict,
    verdictDirection: decision.direction,
    verdictReasons,
    tradePlan: {
      tradeable,
      entry: tradeable ? chosen!.entry : null,
      stopLoss: tradeable ? chosen!.stopLoss : null,
      takeProfit: tradeable ? chosen!.takeProfit : null,
      riskReward: tradeable ? chosen!.riskReward : null,
      netRiskReward: tradeable ? computedNetRr : null,
      recommendedExitStrategy: tradeable
        ? (exitComparison?.bestOverall ?? chosen!.recommendedExitStrategy ?? null)
        : null,
    },
    confidenceLimitations,
    separationNote:
      "Facts (quotes/events/positions), deterministic calculations (indicators/regimes/OOS stats), and verdict interpretation are separated; no live broker execution is enabled (paper trading only).",
  };
}
