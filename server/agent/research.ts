import { detectMarket } from "../market/detect.ts";
import { getHistory, getQuote } from "../market/gateway.ts";
import { fmtZoned } from "../market/time.ts";
import { verifyPrice } from "../market/verify.ts";
import type { AppRepo } from "../repo.ts";
import { analyzeDeepMtf, type SignalCandidate } from "../signals/engine.ts";
import { compareExitStrategiesOos, type ExitStrategyComparisonReport } from "../signals/exits.ts";
import { evaluateMtfAlignment, type MtfAlignmentReport } from "../signals/mtf.ts";
import {
  analyzeHistoricalPattern,
  type HistoricalPatternReport,
} from "../signals/pattern-analog.ts";
import { classifyMarketRegime, type RegimeClassification } from "../signals/regime.ts";
import { getSentiment, type EventRiskGate, type SentimentResult } from "../signals/sentiment.ts";
import { computeContext, TF_PARAMS } from "../signals/setups.ts";
import { roundTripCost } from "../signals/costs.ts";
import { getAccountSnapshot } from "../trading/paper.ts";

export interface ToolRunOutput {
  summary: string;
  data: unknown;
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
  cached: boolean;
  retried: boolean;
  blockedByGuard: boolean;
  durationMs: number;
}

const MUTATING_TOOLS = new Set([
  "place_paper_order",
  "create_signal_task",
  "run_signal_task",
  "remember",
  "forget",
  "verify_signals",
]);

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

/**
 * Truncates oversized tool payloads before feeding them back to the LLM while
 * preserving summary metrics, numbers, and key structured fields.
 */
export function summarizeToolPayload(
  output: ToolRunOutput,
  maxChars = 16_000,
): string {
  const full = JSON.stringify({ summary: output.summary, data: output.data });
  if (full.length <= maxChars) return full;

  const compactData = shrinkValue(output.data, 0);
  const compactStr = JSON.stringify({
    summary: output.summary,
    data: compactData,
    truncated: true,
    originalLength: full.length,
  });
  if (compactStr.length <= maxChars) return compactStr;

  return JSON.stringify({
    summary: output.summary,
    dataPreview: compactStr.slice(0, Math.max(2000, maxChars - 300)),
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
 * - Parallel batch execution
 * - In-turn read-only deduplication/memoization
 * - Safe single retry on transient errors (read-only tools only)
 * - Per-tool timeout enforcement
 * - Total tool call budget & infinite-loop guard
 */
export class ToolOrchestrator {
  private readonly cache = new Map<string, ToolRunOutput>();
  private readonly failureCounts = new Map<string, number>();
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

    // Deduplication cache for read-only tools in the same turn
    if (!isMutating && this.cache.has(key)) {
      return {
        call,
        output: this.cache.get(key) as ToolRunOutput,
        cached: true,
        retried: false,
        blockedByGuard: false,
        durationMs: Date.now() - start,
      };
    }

    // Loop guard: block repeating an identical failing call more than once
    if ((this.failureCounts.get(key) ?? 0) >= 2) {
      return {
        call,
        output: {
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
        output: {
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
    let retried = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await this.runWithTimeout(call.name, call.args, limitMs);
        if (!isMutating) {
          this.cache.set(key, out);
        }
        return {
          call,
          output: out,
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
        return {
          call,
          output: {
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
      output: { summary: "Tool failed unexpectedly", data: { error: "unknown" } },
      cached: false,
      retried,
      blockedByGuard: false,
      durationMs: Date.now() - start,
    };
  }

  async executeBatch(
    calls: OrchestratorToolCall[],
    callbacks?: {
      onStart?: (call: OrchestratorToolCall) => void;
      onEnd?: (res: OrchestratorResult) => void;
    },
  ): Promise<OrchestratorResult[]> {
    // Run read-only tools in parallel; run mutating tools sequentially to preserve order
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

export interface StructuredResearchReport {
  symbol: string;
  market: string;
  timeframe: string;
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

/**
 * Executes the 13-step structured quantitative research workflow for a single
 * instrument, assembling a verified StructuredResearchReport without fabricating
 * missing data or conflating uncalibrated scores with statistical edge.
 */
export async function runDeepResearchWorkflow(
  rawSymbol: string,
  options: {
    timeframe?: string;
    tz?: string;
    repo?: AppRepo;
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
  const timeframe = options.timeframe && options.timeframe in TF_PARAMS ? options.timeframe : "1h";
  const tz = options.tz || "Asia/Dubai";
  const now = new Date();
  const missingInformation: string[] = [];
  const dataSources = new Set<string>();

  const deepFn = options.deps?.analyzeDeepMtf ?? analyzeDeepMtf;
  const histFn = options.deps?.getHistory ?? getHistory;
  const patternFn = options.deps?.analyzeHistoricalPattern ?? analyzeHistoricalPattern;

  // Step 1-5: Gather multi-timeframe analysis, verified quote, sentiment/calendar, 5Y pattern, and portfolio state in parallel
  const [deepRes, patternRes, execHistRes, portfolioRes] = await Promise.allSettled([
    deepFn(symbol, { includeSentiment: true }),
    patternFn(symbol),
    histFn(symbol, { interval: timeframe, bars: 500 }),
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
  if (!execHist) missingInformation.push(`Execution timeframe (${timeframe}) candle history unavailable.`);

  const candidates = deep?.candidates ?? [];
  const chosen: SignalCandidate | null =
    candidates.find((c) => c.timeframe === timeframe) ??
    candidates.find((c) => c.direction !== "neutral") ??
    candidates[0] ??
    null;

  const quote = deep?.quote ?? null;
  const verify = deep?.verify ?? null;
  const sentiment: SentimentResult | null = deep?.sentiment ?? null;

  if (quote?.source) dataSources.add(quote.source);
  if (execHist?.source) dataSources.add(execHist.source);
  for (const s of sentiment?.sources ?? []) dataSources.add(s);

  const quoteStale = Boolean(
    !quote || quote.stale || chosen?.dataQuality?.stale || chosen?.marketOpen === false,
  );
  if (!quote) missingInformation.push("Live quote unavailable; cannot anchor actionable trade levels.");
  if (!sentiment) missingInformation.push("News sentiment and economic calendar data unavailable.");

  // Step 6-8: Regime, 3-tier MTF alignment, and OOS exit strategy comparison
  let regimeInfo: RegimeClassification | null = chosen?.regimeAnalysis ?? null;
  let mtfInfo: MtfAlignmentReport | null = chosen?.mtfAlignment ?? null;
  let exitComparison: ExitStrategyComparisonReport | null = null;

  if (execHist && execHist.bars.length >= 120) {
    const confirmed = execHist.bars.filter((b) => !b.partial);
    const params = TF_PARAMS[timeframe];
    const ctx = computeContext(confirmed, params, {
      timeframe,
      market: detected.market,
      price: quote?.price ?? confirmed[confirmed.length - 1]?.close,
    });
    if (!regimeInfo) regimeInfo = classifyMarketRegime(ctx, ctx.i);
    if (!mtfInfo) {
      mtfInfo = evaluateMtfAlignment({
        executionTf: timeframe,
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

  // Step 11-13: Verdict synthesis — disciplined NO TRADE whenever stale, blocked, negative edge, or unaligned
  const primaryStats =
    chosen?.validation?.find(
      (v) => v && v.setupId === chosen.setup && (v.dir === 1) === (chosen.direction === "buy"),
    ) ?? null;

  const eventGate = sentiment?.eventRiskGate ?? null;
  const verdictReasons: string[] = [];
  const confidenceLimitations: string[] = [];

  if (quoteStale) verdictReasons.push("Live quote is stale, unavailable, or market is closed — do not trade.");
  if (eventGate?.blocksNewEntry) verdictReasons.push(...eventGate.reasons);
  if (chosen?.rejectionReasons?.length) verdictReasons.push(...chosen.rejectionReasons);

  if (chosen?.probCalibration === "uncalibrated_low_sample") {
    confidenceLimitations.push(
      `Low out-of-sample trade count (${primaryStats?.outOfSample?.trades ?? 0}) — setup probability is NOT statistically calibrated.`,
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

  let verdict: StructuredResearchReport["verdict"] = "no_trade";
  const hasDirection = chosen != null && (chosen.direction === "buy" || chosen.direction === "sell");
  const edgePositive = chosen?.edgeR != null && chosen.edgeR > 0;
  const gradeAB = chosen?.grade === "A" || chosen?.grade === "B";

  if (
    !quoteStale &&
    !eventGate?.blocksNewEntry &&
    hasDirection &&
    gradeAB &&
    edgePositive &&
    chosen?.regimeSuitability?.suitability !== "avoid"
  ) {
    verdict = "trade";
    verdictReasons.unshift(
      `Actionable paper setup (${chosen.direction.toUpperCase()} Grade ${chosen.grade}, Q${chosen.qualityScore}, edge +${chosen.edgeR!.toFixed(2)}R after costs).`,
    );
  } else if (!quoteStale && hasDirection && chosen?.grade === "C") {
    verdict = "watchlist";
    verdictReasons.unshift(
      `Developing watchlist setup (Grade C, Q${chosen.qualityScore}) — wait for stronger confirmation or positive net expectancy.`,
    );
  } else {
    verdict = "no_trade";
    if (!verdictReasons.length) {
      verdictReasons.push("No validated positive-expectancy setup currently meets entry criteria.");
    }
  }

  const tradeable = verdict === "trade" && !quoteStale && chosen != null;

  return {
    symbol,
    market: detected.market,
    timeframe,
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
      verificationStatus: verify?.status ?? "unknown",
      spreadPct: verify?.spreadPct ?? chosen?.dataQuality?.spreadPct ?? null,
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
      profitFactor: primaryStats?.profitFactor ?? null,
      costR: chosen?.costR ?? null,
      note:
        chosen?.probCalibration === "uncalibrated_low_sample"
          ? "Uncalibrated low sample — treat quality score as structural fit, NOT a statistically calibrated probability."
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
    verdict,
    verdictDirection: verdict === "no_trade" ? "neutral" : (chosen?.direction ?? "neutral"),
    verdictReasons,
    tradePlan: {
      tradeable,
      entry: tradeable ? chosen!.entry : null,
      stopLoss: tradeable ? chosen!.stopLoss : null,
      takeProfit: tradeable ? chosen!.takeProfit : null,
      riskReward: tradeable ? chosen!.riskReward : null,
      netRiskReward: tradeable ? (chosen!.netRiskReward ?? null) : null,
      recommendedExitStrategy: tradeable
        ? (exitComparison?.bestOverall ?? chosen!.recommendedExitStrategy ?? null)
        : null,
    },
    confidenceLimitations,
    separationNote:
      "Facts (quotes/events/positions), deterministic calculations (indicators/regimes/OOS stats), and verdict interpretation are separated; no live broker execution is enabled (paper trading only).",
  };
}
