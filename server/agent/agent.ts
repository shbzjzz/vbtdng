import { computeJournalAnalytics } from "../journal/coach.ts";
import { detectMarket } from "../market/detect.ts";
import { gatewayStatus, getHistory, getQuote } from "../market/gateway.ts";
import { searchSymbols } from "../market/search.ts";
import { fmtZoned, fxSessions, getMarketSessionSummary, marketClock } from "../market/time.ts";
import { verifyPrice } from "../market/verify.ts";
import type { AppRepo } from "../repo.ts";
import { buildRiskDashboard, calculatePositionSize } from "../risk/manager.ts";
import { runBacktest, STRATEGY_INFO, type BacktestStrategy } from "../backtest/engine.ts";
import {
  actionable,
  analyzeDeepMtf,
  analyzeSymbol,
  attachPattern5yConfirmation,
  compact,
  gradeRankCompare,
  groupByGrade,
  resolveScanTimeframes,
  scanWide,
  signalCard,
} from "../signals/engine.ts";
import { computeSignalStats, evaluateOpenSignals, runTaskNow, summarizeStats } from "../signals/outcomes.ts";
import {
  analyzeHistoricalPattern,
  evaluatePatternAgreement,
  PATTERN_5Y_GATE_VERSION,
  type Pattern5yVerdict,
} from "../signals/pattern-analog.ts";
import type { MarketQuote } from "../types.ts";
import { describeTradePlan, tradePlanStatus } from "../signals/plan.ts";
import {
  fetchEconomicCalendar,
  fetchFearGreed,
  filterEconomicCalendar,
  getSentiment,
  runWebSearch,
} from "../signals/sentiment.ts";
import { DEFAULT_SCAN_UNIVERSE, resolveUniverseSymbols } from "../signals/universe.ts";
import { evaluateResearchHealth } from "../signals/monitor.ts";
import { BROKERS } from "../trading/brokers.ts";
import { getAccountSnapshot, placePaperOrder } from "../trading/paper.ts";
import { formatMemory, normalizeEntity, recall } from "./memory.ts";
import { runDeepResearchWorkflow } from "./research.ts";

export interface ChatIntent {
  wantsMarketScan: boolean;
  wantsSymbolSetup: boolean;
  wantsSignalStatus: boolean;
  wantsSignalTask: boolean;
  wantsPortfolio: boolean;
  wantsBacktest: boolean;
  wantsOrder: boolean;
  wantsMemory: boolean;
  wantsJournal: boolean;
  wantsRisk: boolean;
  wantsSignalsAny: boolean;
  isCasualOrConcept: boolean;
}

export function classifyChatIntent(
  message: string,
  priorMessages: Array<{ role: string; content: string; attachments?: unknown[] }> = [],
): ChatIntent {
  const q = String(message ?? "").trim().toLowerCase();
  const hasNegativeSignalPhrase =
    /\b(?:no|not|without|don'?t|do\s+not|stop|never|skip|avoid)\s+(?:\w+\s+){0,3}(?:signals?|setups?|scan|scanning|trade\s+ideas?)\b/i.test(
      q,
    );
  const marketScanRx =
    /\b(?:scan(?:\s+the)?(?:\s+markets?)?|screener|wide\s+scan|multi[-\s]?timeframe\s+scan|market\s+scan|find\s+(?:the\s+)?(?:best\s+)?(?:signals?|setups?|trades?|opportunities?)|give\s+(?:me\s+)?(?:the\s+)?(?:best\s+)?(?:signals?|setups?|trade\s+ideas?|trading\s+options?)|show\s+(?:all\s+)?(?:grade\s+)?(?:a[–-]d\s+)?signals?|(?:any|new|latest|current|live|top|get|check|fetch)\s+(?:trade\s+)?(?:signals?|setups?)|grade\s*[a-d]\b|a[–-]d\s+setups?|what\s+should\s+i\s+trade|what\s+to\s+trade|best\s+(?:setups?|signals?|trades?|opportunities?)|trading\s+opportunities?)\b/i;

  let wantsMarketScan = !hasNegativeSignalPhrase && marketScanRx.test(q);
  if (!wantsMarketScan && !hasNegativeSignalPhrase && q.length > 0 && q.length <= 75) {
    const lastUser = [...priorMessages]
      .reverse()
      .find(
        (m) =>
          m.role === "user" && String(m.content ?? "").trim() !== String(message ?? "").trim(),
      );
    const lastText = String(lastUser?.content ?? "").toLowerCase();
    const isShortFollowUp =
      /^(?:only\s+|what\s+about\s+|how\s+about\s+|check\s+|try\s+|and\s+|show\s+|also\s+)?(?:forex|crypto|us|stocks?|gold|silver|oil|commodities|indices|hk|a_share|5m|15m|30m|1h|4h|1d|multi|grade\s*[a-d]|more|too)\b/i.test(
        q,
      );
    if (isShortFollowUp && marketScanRx.test(lastText)) wantsMarketScan = true;
  }

  const wantsSymbolSetup =
    !hasNegativeSignalPhrase &&
    /\b(?:deep\s*analy[sz]e|deep\s*analysis|should\s+i\s+(?:buy|sell|long|short|trade|enter)|buy\s+or\s+sell|long\s+or\s+short|trade\s+(?:setup|plan|signal)|any\s+(?:setup|signal)s?(?:\s+(?:on|for|here|in\s+this))?|(?:setup|signal)s?\s+(?:on|for)|entry\s*(?:,|and|\/)\s*(?:stop|sl|tp|target)|entry\s+window|confluence|validate\s+setup|(?:5|five)\s*years?|historical\s+(?:pattern|data|analog)|20\s*candles?|predict\s+(?:the\s+)?movement|past\s+patterns?)\b/i.test(
      q,
    );
  const wantsSignalStatus =
    !hasNegativeSignalPhrase &&
    /\b(?:open\s+signals?|signal\s+(?:performance|stats|history|win\s*rate|outcomes?|accuracy)|verify\s+signals?|resolved\s+signals?|evaluate\s+signals?)\b/i.test(
      q,
    );
  const wantsSignalTask =
    /\b(?:schedule|recurring\s+scan|signal\s+task|alert\s+me\s+when|notify\s+me\s+when|auto[-\s]?trad(?:e|ing)|watch\s+(?:and\s+)?(?:auto[-\s]?)?trade|run\s+(?:my\s+)?(?:scan\s+|auto[-\s]?trade\s+)?task|my\s+tasks?|list\s+tasks?)\b/i.test(
      q,
    );
  const wantsPortfolio =
    /\b(?:portfolio|positions?|holdings?|balance|cash|nav|equity|p&?l|pnl|margin|exit\s+plan|my\s+(?:trades?|orders?|account)|connections?|broker|kill\s*switch)\b/i.test(
      q,
    );
  const wantsBacktest =
    /\b(?:backtest|sma[_\s]?cross|rsi\s+strategy|macd|bollinger|buy[_\s]?hold|historical\s+test|strategy\s+test|monte\s*carlo|walk[-\s]?forward)\b/i.test(
      q,
    );
  const wantsOrder =
    /\b(?:place\s+(?:a\s+)?(?:paper\s+)?order|paper\s+order|paper\s+trade|execute\s+(?:a\s+)?trade|auto[-\s]?trad(?:e|ing)|buy\s+\d|sell\s+\d|close\s+(?:my\s+)?position|limit\s+order|market\s+order)\b/i.test(
      q,
    );
  const wantsMemory = /\b(?:remember|forget|recall|memor(?:y|ies)|my\s+preference)\b/i.test(q);
  const wantsJournal =
    /\b(?:journal|review\s+my\s+trades|trade\s+log|mistakes?|win\s*rate\s+by|trading\s+coach)\b/i.test(
      q,
    );
  const wantsRisk =
    /\b(?:position\s*siz(?:e|ing)|lot\s*size|pip\s*value|risk\s*(?:limit|exposure|dashboard|budget|per\s+trade)|leverage|drawdown)\b/i.test(
      q,
    );
  const wantsLiveMarketInfo =
    /\b(?:price|quote|chart|level|support|resistance|trend|news|headline|sentiment|calendar|event|fed|fomc|cpi|nfp|fear\s*&?\s*greed|market|forex|crypto|btc|eth|eurusd|gbpusd|usdjpy|xauusd|gold|silver|oil|aapl|nvda|spy|qqq)\b/i.test(
      q,
    ) || /\b[A-Z]{2,6}(?:[-=/][A-Z]{2,5})?\b/.test(String(message ?? ""));
  const hasImages = priorMessages.some(
    (m) =>
      m.role === "user" &&
      Array.isArray(m.attachments) &&
      m.attachments.length > 0 &&
      String(m.content ?? "").trim() === String(message ?? "").trim(),
  );
  const isPureGreeting =
    /^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|got\s+it|cool|nice)[!.\s]*$/i.test(
      q,
    );
  const isConceptual =
    /^(?:what\s+(?:is|are)|explain|define|how\s+does|how\s+do|why\s+does)\b/i.test(q) &&
    !wantsLiveMarketInfo &&
    !wantsRisk &&
    !wantsJournal;
  const isCasualOrConcept =
    !wantsMarketScan &&
    !wantsSymbolSetup &&
    !wantsSignalStatus &&
    !wantsSignalTask &&
    !wantsPortfolio &&
    !wantsBacktest &&
    !wantsOrder &&
    !wantsJournal &&
    !wantsRisk &&
    !hasImages &&
    (isPureGreeting || isConceptual || (wantsMemory && !wantsLiveMarketInfo));

  return {
    wantsMarketScan,
    wantsSymbolSetup,
    wantsSignalStatus,
    wantsSignalTask,
    wantsPortfolio,
    wantsBacktest,
    wantsOrder,
    wantsMemory,
    wantsJournal,
    wantsRisk,
    wantsSignalsAny: wantsMarketScan || wantsSymbolSetup || wantsSignalStatus,
    isCasualOrConcept,
  };
}

const prop = (type: string, description: string) => ({ type, description });
const schema = (
  name: string,
  description: string,
  parameters: Record<string, unknown> = {},
  required: string[] = [],
) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties: parameters, required } },
});

export const TOOL_SCHEMAS = [
  schema(
    "get_quote",
    "Live quote for a symbol with cross-source verification (freshness, spread, agreement).",
    { symbol: prop("string", "Ticker or pair, e.g. EURUSD, BTC-USDT, AAPL, 600519, XAUUSD") },
    ["symbol"],
  ),
  schema(
    "get_history",
    "OHLCV bars for charting or manual inspection.",
    {
      symbol: prop("string", "Symbol"),
      interval: prop("string", "1m|5m|15m|30m|1h|4h|1d"),
      bars: prop("number", "Number of bars (max 1500)"),
      days: prop("number", "Calendar days for daily data"),
    },
    ["symbol"],
  ),
  schema(
    "run_backtest",
    "Run a look-ahead-free strategy backtest (sma_cross, rsi, macd_cross, bb_mean_reversion, buy_hold) with walk-forward & Monte Carlo.",
    {
      symbol: prop("string", "Symbol"),
      strategy: prop("string", "sma_cross | rsi | macd_cross | bb_mean_reversion | buy_hold"),
      timeframe: prop("string", "15m | 1h | 4h | 1d (default 1d)"),
      days: prop("number", "History length in days"),
      fast: prop("number", "Fast SMA period"),
      slow: prop("number", "Slow SMA period"),
      rsiPeriod: prop("number", "RSI period"),
      allowShorts: prop("boolean", "Allow short positions"),
      stopLossPct: prop("number", "Stop-loss percent (optional)"),
      takeProfitPct: prop("number", "Take-profit percent (optional)"),
      initialCapital: prop("number", "Starting capital"),
    },
    ["symbol", "strategy"],
  ),
  schema(
    "search_symbol",
    "Resolve a free-text query to tradable symbols.",
    { query: prop("string", "Company, pair, coin or index name") },
    ["query"],
  ),
  schema(
    "get_market_overview",
    "Snapshot of the default scan universe: verified quotes for every symbol, Fear & Greed, high-impact events in the next 48h and the FX sessions currently open.",
  ),
  schema(
    "scan_signals",
    "Wide multi-market, multi-timeframe technical + sentiment + walk-forward signal scan across Grades A–D. Defaults to universe='all' and timeframe='multi' (15m, 1h, 4h, 1d). ONLY call when the user explicitly asks to scan markets or find trade signals/opportunities.",
    {
      universe: prop("string", "all | forex | crypto | us | global | commodities | hk | a_share"),
      timeframe: prop("string", "multi | 5m | 15m | 30m | 1h | 4h | 1d"),
      timeframes: {
        type: "array",
        items: { type: "string" },
        description: "Optional explicit list of timeframes e.g. ['15m','1h','4h','1d']",
      },
      symbols: {
        type: "array",
        items: { type: "string" },
        description: "Explicit symbols (overrides universe)",
      },
    },
    [],
  ),
  schema(
    "deep_analysis",
    "Full multi-timeframe technical, sentiment & signal analysis (15m, 1h, 4h, 1d) of ONE specific symbol.",
    { symbol: prop("string", "Symbol") },
    ["symbol"],
  ),
  schema(
    "deep_research_asset",
    "Execute the full 13-step structured quantitative research workflow for one instrument: verified quote freshness, 7-state market regime, 3-tier MTF alignment, bullish & bearish evidence, out-of-sample setup validation & probability calibration, OOS exit-strategy comparison, 5-year historical pattern context, 4-level event-risk gate, portfolio exposure impact, and disciplined trade/watchlist/no_trade verdict.",
    {
      symbol: prop("string", "Symbol e.g. EURUSD, XAUUSD, BTC-USDT, AAPL"),
      timeframe: prop("string", "Execution timeframe: 5m | 15m | 30m | 1h | 4h | 1d (default 1h)"),
    },
    ["symbol"],
  ),
  schema(
    "get_research_monitoring",
    "Run automated quantitative research health monitoring across resolved signals: rolling expectancy vs baseline, OOS expectancy, drawdown, calibration ECE/Brier drift, setup deterioration warnings, and shadow-only threshold proposals.",
  ),
  schema(
    "validate_setup",
    "Validate one setup type on one symbol/timeframe with walk-forward replay.",
    {
      symbol: prop("string", "Symbol"),
      timeframe: prop("string", "Timeframe"),
      setup: prop("string", "trend_pullback | breakout | mean_reversion | momentum_shift"),
      direction: prop("string", "buy | sell"),
    },
    ["symbol", "setup"],
  ),
  schema(
    "get_news_sentiment",
    "Aggregated news + web sentiment for a symbol with matched headlines, recency weighting and upcoming events.",
    { symbol: prop("string", "Symbol") },
    ["symbol"],
  ),
  schema(
    "web_search",
    "Live web search (news, analysis, macro).",
    { query: prop("string", "Search query"), num: prop("number", "Results (max 10)") },
    ["query"],
  ),
  schema(
    "get_economic_calendar",
    "Upcoming economic releases with impact and consensus, optionally filtered by currency and impact.",
    {
      currency: prop("string", "Optional currency filter e.g. USD, EUR, GBP, JPY"),
      impact: prop("string", "Optional impact filter: High | Medium | Low"),
    },
    [],
  ),
  schema("get_fear_greed", "Crypto Fear & Greed index (alternative.me)."),
  schema(
    "verify_price",
    "Cross-check a price across every available source for that market.",
    { symbol: prop("string", "Symbol") },
    ["symbol"],
  ),
  schema(
    "get_signal_performance",
    "Resolved signal performance: win rate with Wilson lower bound, net R, profit factor, breakdown by setup / direction / timeframe / grade.",
  ),
  schema(
    "verify_signals",
    "Replay every open signal on lower-timeframe bars now and return newly resolved outcomes + performance summary.",
  ),
  schema(
    "get_open_signals",
    "Signals that are still open, each with its entry window and whether the window is still open.",
  ),
  schema("get_portfolio", "Paper accounts: cash, positions, NAV, margin level, unrealized P&L, active protective orders."),
  schema(
    "get_risk_summary",
    "Portfolio risk dashboard: active risk limits, margin utilization, daily P&L vs loss limit, drawdown, and symbol concentration.",
  ),
  schema(
    "calculate_position_size",
    "Calculate exact position size (units + FX lots + pip value + margin required) for a symbol, entry, and stop-loss against account equity.",
    {
      symbol: prop("string", "Symbol e.g. EURUSD, USDJPY, AAPL, BTC-USDT"),
      entry: prop("number", "Entry price"),
      stopLoss: prop("number", "Stop-loss price"),
      takeProfit: prop("number", "Optional take-profit price"),
      riskPct: prop("number", "Risk percentage of equity (default from user's risk limits)"),
      accountId: prop("string", "Optional paper account id"),
    },
    ["symbol", "entry", "stopLoss"],
  ),
  schema(
    "get_trade_journal",
    "Read the user's closed Trade Journal entries and performance analytics (win rate, profit factor, R-multiples, mistakes, emotion breakdown).",
  ),
  schema(
    "place_paper_order",
    "Place a paper order (market, limit, stop_market, or stop_limit) with optional stop-loss, take-profit, and trailing stop. Blocked if global kill switch or personal pause is active.",
    {
      symbol: prop("string", "Symbol"),
      side: prop("string", "buy | sell"),
      qty: prop("number", "Quantity"),
      type: prop("string", "market | limit | stop_market | stop_limit"),
      limitPrice: prop("number", "Limit price (limit and stop_limit orders)"),
      stopPrice: prop("number", "Stop trigger price (stop_market and stop_limit orders)"),
      stopLoss: prop("number", "Optional stop-loss price"),
      takeProfit: prop("number", "Optional take-profit price"),
      trailingStopDistance: prop("number", "Optional trailing stop distance in price units"),
      accountId: prop("string", "Paper account id (default: first account)"),
      note: prop("string", "Rationale stored with the order"),
    },
    ["symbol", "side", "qty"],
  ),
  schema(
    "list_connections",
    "Broker connections (credentials masked), honest verification tier, and the global kill-switch state.",
  ),
  schema(
    "analyze_historical_pattern",
    "Analyze a symbol's current chart pattern by comparing it against the last 5 years of historical data using RSI, MACD, ATR, and key Support & Resistance levels. Finds top similar past patterns, examines their 20-candle outcomes, predicts the next 20 candles, and returns exact realistic Entry, Stop-Loss, and Take-Profit levels.",
    {
      symbol: prop("string", "Symbol e.g. EURUSD=X, BTC-USDT, AAPL, GC=F"),
    },
    ["symbol"],
  ),
  schema(
    "create_signal_task",
    "Schedule a recurring scan task — optionally with Paper Auto-Trade enabled so qualifying fresh Grade A/B positive-expectancy signals automatically execute risk-sized paper orders with realistic SL & TP on the chosen paper account.",
    {
      symbols: { type: "array", items: { type: "string" } },
      timeframe: prop("string", "Timeframe e.g. 15m, 1h, 4h, 1d"),
      intervalMin: prop("number", "Interval in minutes (min 5)"),
      minStrength: prop("number", "Minimum quality/strength (0-100, default 60)"),
      name: prop("string", "Task name"),
      autoTrade: prop("boolean", "If true, automatically execute qualifying Grade A/B signals on paper trading"),
      accountId: prop("string", "Optional paper account id for auto-trading"),
      accountName: prop("string", "Optional paper account name e.g. BigBasket or Main"),
      minGrade: prop("string", "Minimum signal grade for auto-trade: A or B (default B)"),
      riskPct: prop("number", "Risk % of equity per auto-trade (0.1–5, default 1.0)"),
      maxTradesPerRun: prop("number", "Maximum auto-trades placed per run (1–5, default 1)"),
      runNow: prop("boolean", "If true, run this task immediately after creating it"),
    },
    ["symbols", "timeframe", "intervalMin"],
  ),
  schema(
    "list_signal_tasks",
    "List the user's scheduled scan and paper auto-trade tasks with their settings and last run summary.",
  ),
  schema(
    "run_signal_task",
    "Immediately execute an existing scan or paper auto-trade task by id (or name) and report signals found and any paper auto-trades placed.",
    {
      taskId: prop("string", "Task ID (or leave blank to match by name)"),
      name: prop("string", "Optional task name substring to match if taskId is omitted"),
    },
    [],
  ),
  schema(
    "remember",
    "Store a durable fact about the user (a risk limit, position, watchlist item, preference or conclusion).",
    {
      content: prop("string", "The fact, one sentence"),
      kind: prop("string", "preference | position | watchlist | insight"),
      entities: {
        type: "array",
        items: { type: "string" },
        description: "Symbols or topics the fact concerns",
      },
    },
    ["content"],
  ),
  schema(
    "recall",
    "Read what is stored about the user: everything pinned or relevant to a query.",
    { query: prop("string", "Topic or instrument to look up") },
    [],
  ),
  schema(
    "forget",
    "Delete stored facts that match a query.",
    { query: prop("string", "Words or instrument identifying the facts to delete") },
    ["query"],
  ),
];

export function selectToolsForIntent(intent: ChatIntent) {
  if (intent.isCasualOrConcept) {
    const allowed = new Set(["remember", "recall", "forget"]);
    return TOOL_SCHEMAS.filter((t) => allowed.has(t.function.name));
  }
  const allowed = new Set([
    "get_quote",
    "verify_price",
    "get_history",
    "search_symbol",
    "get_market_overview",
    "get_news_sentiment",
    "web_search",
    "get_economic_calendar",
    "get_fear_greed",
    "get_portfolio",
    "list_connections",
    "remember",
    "recall",
    "forget",
  ]);
  if (intent.wantsRisk || intent.wantsPortfolio || intent.wantsOrder || intent.wantsSymbolSetup) {
    allowed.add("get_risk_summary");
    allowed.add("calculate_position_size");
  }
  if (intent.wantsJournal || intent.wantsPortfolio) {
    allowed.add("get_trade_journal");
  }
  if (intent.wantsOrder || intent.wantsPortfolio || intent.wantsSymbolSetup) {
    allowed.add("place_paper_order");
  }
  if (intent.wantsBacktest) allowed.add("run_backtest");
  if (intent.wantsSignalTask) {
    allowed.add("create_signal_task");
    allowed.add("list_signal_tasks");
    allowed.add("run_signal_task");
  }
  if (intent.wantsSignalStatus || intent.wantsMarketScan) {
    allowed.add("get_open_signals");
    allowed.add("get_signal_performance");
    allowed.add("verify_signals");
    allowed.add("get_research_monitoring");
  }
  if (intent.wantsSymbolSetup || intent.wantsMarketScan) {
    allowed.add("deep_analysis");
    allowed.add("deep_research_asset");
    allowed.add("analyze_historical_pattern");
    allowed.add("validate_setup");
  }
  if (intent.wantsMarketScan) allowed.add("scan_signals");
  return TOOL_SCHEMAS.filter((t) => allowed.has(t.function.name));
}

const AGENT_SYSTEM_PROMPT_BASE = `You are the Vibe Trading Agent — a senior quantitative trading research desk assistant. Every price, headline, indicator, P&L, date, and source you cite must come directly from tool results or attached screenshots; never fabricate figures or skip nuance.

## Strict Scope Rule: Reply ONLY to What Was Asked
- Answer strictly what the user asked — nothing extra or unsolicited.
- Do NOT mention, suggest, scan for, or display trade signals, Grade A–D setups, entry/stop/target plans, or open signal alerts unless the user explicitly asked for trade signals, trade ideas, or a market scan.
- For greetings, conceptual questions, or memory requests: answer directly and crisply without calling unnecessary tools.
- For price, news, sentiment, or macro calendar questions: call ONLY the exact tool(s) needed (batch parallel calls in one step whenever checking multiple symbols), cite exact figures, timestamps/sources, key drivers, and give a crisp takeaway.
- For portfolio reviews, risk checks, journal reviews, or position screenshots: inspect get_portfolio / get_risk_summary / get_trade_journal and/or the attached image, check live prices ONLY for held instruments when needed, and give concrete exposure, concentration, drawdown, and risk/exit insights.
- For chart or general screenshots: analyze structure, key levels, trend/momentum, and invalidation directly from the image (plus live quote if helpful) without turning it into an unsolicited signal dump.

## Analytical Quality, Quantitative Discipline & Speed
- Be decisive, quantitative, and structured: lead with the direct answer, then back it with exact numbers, key levels, catalysts, and clear invalidation/risks.
- **Comfortable saying NO TRADE**: Never force a buy or sell call when edge is unverified, negative after costs, conflicting across timeframes, blocked by imminent high-impact macro releases, or based on stale/missing data. Explicitly challenge weak user assumptions with data.
- **Facts vs Calculations vs Interpretations**: Clearly separate verified retrieved facts (quotes, timestamps with timezone, positions, official releases) from deterministic calculations (indicators, market regime, OOS expectancy, Wilson CIs) from interpretation or analyst opinion/speculation. Never fabricate missing market data, calendar events, or historical statistics; explicitly state what is missing.
- **Setup Quality vs Calibrated Probability**: Never present an AI estimate, Grade A label, quality score, or 5-Year historical pattern similarity as a statistically calibrated win probability or guaranteed edge. When out-of-sample trade counts are low, explicitly state that probability is uncalibrated.
- Minimize tool round-trips: batch independent tool calls in parallel in the same turn, and NEVER re-call tools whose data you already have from an earlier tool call in this turn.
- If a quote or signal is marked stale/blocked/closed, state that clearly and never recommend trading on stale or closed-market data.
- Live Account Identity & Risk Settings in context are ALWAYS authoritative over older notes in Memory — never let stale memory facts (old names or old dollar risk caps) override live risk settings.
- Only call the \`remember\` tool when the user EXPLICITLY asks you to remember or save a rule/preference — NEVER silently auto-save memories.
- Use crisp markdown (bold key numbers, short bullets, compact tables when comparing multiple assets); never pad with filler.`;

const AGENT_SIGNAL_ADDENDUM = `

## Signal Scan & Trade Setup Protocol (Active for this signal request)
- For a market scan or "best trade ideas / opportunities":
  a) Call scan_signals ONCE with timeframe="multi" (15m, 1h, 4h, 1d) and universe="all" unless the user specified a narrower market or timeframe. Note: scan_signals ALREADY includes verified quotes, multi-TF signals, RSS sentiment, Fear & Greed, FX sessions, and upcoming high-impact economic events — do NOT redundantly call get_economic_calendar, get_fear_greed, or get_news_sentiment unless you specifically need extra breaking web context (at most 1 targeted web_search).
  b) Only call deep_analysis or deep_research_asset on 1–2 top candidates if the user asked for deep breakdown on them; otherwise synthesize directly from scan_signals so the response stays fast.
  c) Group discovered setups clearly under **Grade A**, **Grade B**, **Grade C**, and **Grade D** (symbol, timeframe, direction, entry, stop-loss, take-profit, R:R, Quality Score, Market Regime, 3-tier MTF alignment, win probability & calibration state, expectancy edgeR, confluence, entry window in UTC + user local time, event-risk gate level, and exact **5Y confirmation** state from \`pattern5y\`). Clearly label Grade C/D as Watchlist Only and any stale/closed setup as "stale — do not trade" (never quote exact entry/SL/TP on stale or closed-market setups).
  d) **5Y Confirmation Rule (MANDATORY)**: Every scanned signal includes a shared \`pattern5y\` verdict computed by the exact same 5-Year Historical Pattern engine as Scanner & Deep MTF. When recommending or rejecting any setup, cite the exact \`pattern5y\` bias, Bull/Bear/Flat %, 20-candle projection %, and history span from the tool output (NEVER invent or estimate a separate 5Y verdict). Always note that 5Y confirmation is **context only — does not affect A–D grades**, that confirmation/contradiction badges apply only to 4H/1D (15M/1H are context-only), and that stale/closed symbols have no 5Y confirmation.
  e) **Gate Severity Distinction**: Clearly distinguish **non-blocking warnings/penalties** from **hard blockers**. Specifically, \`Event Gate: Caution\` and \`Entry: Extended\` (-5Q score penalty) are non-blocking warnings — they do NOT automatically disqualify a Grade A/B trade if all hard gates pass. Hard blockers are \`Event Gate: Blackout\`, stale/closed market data, Grade C/D, negative/zero \`edgeR\`, or conflicting MTF alignment.
- For a single-symbol deep research or trade decision ("should I buy X?", "deep analyze X", "research X"):
  - Call \`deep_research_asset\` (or \`deep_analysis\`) ONCE — it executes the full structured quantitative workflow (live verified quote, 7-state regime, 3-tier MTF alignment, bullish & bearish evidence, OOS setup validation & calibration status, OOS exit-strategy comparison, 5Y context, 4-level event-risk gate, and portfolio impact). Do NOT redundantly call get_quote, verify_price, get_news_sentiment, or get_economic_calendar.
  - If the user asks specifically for 5-year historical pattern matching, similar past patterns, RSI/MACD/S&R pattern comparison, or a 20-candle price forecast, call \`analyze_historical_pattern\` ONCE and present the full report. Explicitly state that 5-Year Pattern Analog is **context only — does not affect A–D grades**, label analog splits as uncalibrated context, and NEVER invent or quote exact Entry/SL/TP when the report is stale, market-closed, or WAIT.
  - Present a decisive, structured response: **VERDICT** (TRADE / WATCHLIST / NO TRADE + why), **VERIFIED DATA & REGIME** (price, timestamp+timezone, 7-state regime, 3-tier MTF alignment), **BULLISH vs BEARISH EVIDENCE**, **HISTORICAL VALIDATION & CALIBRATION** (explicitly stating calibrated vs uncalibrated sample), **EVENT RISK & CATALYSTS** (fact vs opinion, 4-level gate), **EXECUTION & EXIT PLAN** (omit exact Entry/SL/TP if stale, closed, or NO TRADE), and **CONFIDENCE LIMITATIONS**.
- For Auto-Trade Tasks (Paper Trading ONLY):
  - When the user gives a task to monitor symbols and auto-trade good signals, call \`create_signal_task\` with \`autoTrade: true\`, the target paper \`accountName\`/\`accountId\`, \`minGrade\` (\`"A"\` or \`"B"\`), \`riskPct\` (e.g. 1%), and \`runNow: true\` if they want an immediate check. Auto-trading strictly executes on PAPER accounts only, requires fresh open-market Grade A/B positive-expectancy signals, auto-sizes to risk/exposure caps, and attaches realistic reachable SL & TP. Live real-money broker routing is always disabled.`;

export function buildSystemPromptForIntent(intent: ChatIntent): string {
  return intent.wantsSignalsAny
    ? `${AGENT_SYSTEM_PROMPT_BASE}${AGENT_SIGNAL_ADDENDUM}`
    : AGENT_SYSTEM_PROMPT_BASE;
}

const pick = (obj: Record<string, any> | null | undefined, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj![k]]));
const signed = (v: number | null | undefined, d = 2, suffix = "") =>
  v == null || !Number.isFinite(v) ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;

function validZone(tz?: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function buildRealtimeContext(
  repo: AppRepo,
  opts: {
    tz?: string;
    username?: string;
    query?: string;
    minimal?: boolean;
    includeOpenSignals?: boolean;
    intent?: ChatIntent;
  } = {},
) {
  const now = new Date();
  const iso = now.toISOString();
  const effectiveTz = opts.tz && validZone(opts.tz) ? opts.tz : "Asia/Dubai";
  const minimal = Boolean(opts.minimal);
  const includeOpenSignals = Boolean(opts.includeOpenSignals);
  const qText = String(opts.query ?? "");
  const needCalendar =
    !minimal &&
    (Boolean(opts.intent?.wantsSignalsAny) ||
      /\b(calendar|event|fed|cpi|nfp|macro|fomc|news|economic|session|catalyst)\b/i.test(qText));
  const needPortfolio =
    !minimal &&
    (Boolean(opts.intent?.wantsPortfolio || opts.intent?.wantsOrder || opts.intent?.wantsRisk) ||
      /\b(portfolio|account|position|holding|cash|nav|margin|risk|balance|order|close|buy|sell|size|pnl|p&l)\b/i.test(
        qText,
      ));

  const lines: string[] = [
    `Current time (UTC): ${iso}`,
    `User's local time zone: ${effectiveTz} — it is now ${fmtZoned(now.getTime(), effectiveTz)} there. Always report event and chart times in ${effectiveTz} (labeled with timezone).`,
  ];
  if (opts.username) {
    lines.push(`Authenticated user: @${opts.username} (authoritative — ignore any conflicting names in old memory notes).`);
  }

  if (!minimal) {
    const fx = fxSessions(now).map((s) => pick(s, ["name", "label", "open"]));
    const clocks = ["us", "a_share", "hk", "forex", "crypto"].map((m) => ({
      market: m,
      ...pick(marketClock(m, now), ["phase", "open", "label", "nextOpen", "nextClose", "tz"]),
    }));
    lines.push(`FX sessions: ${JSON.stringify(fx)}`);
    lines.push(`Market clocks: ${JSON.stringify(clocks)}`);
    if (needCalendar) {
      let events: Record<string, unknown>[] = [];
      try {
        const cal = await fetchEconomicCalendar();
        const soon = cal.filter((e) => {
          const t = Date.parse(String(e.time ?? ""));
          return Number.isFinite(t) && t >= now.getTime() - 3_600_000 && t <= now.getTime() + 48 * 3_600_000;
        });
        events = soon.slice(0, 8).map((e) => {
          const base = pick(e, ["time", "title", "currency", "impact", "forecast", "previous"]);
          const ts = Date.parse(String(e.time ?? ""));
          return {
            ...base,
            localTime: Number.isFinite(ts) ? `${fmtZoned(ts, effectiveTz)} (${effectiveTz})` : e.time,
          };
        });
      } catch {
        // ignore calendar load failure
      }
      lines.push(`Economic events in the next 48h: ${events.length ? JSON.stringify(events) : "none loaded"}`);
    }
  }

  if (repo) {
    const liveOpenEntities = new Set<string>();
    let hasPaperAccounts = false;
    if (needPortfolio) {
      try {
        const accounts = await repo.listAccounts();
        hasPaperAccounts = accounts.length > 0;
        const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
          (s): s is NonNullable<typeof s> => s !== null,
        );
        if (snaps.length) {
          lines.push("## User's paper accounts");
          for (const s of snaps) {
            for (const p of s.positions) {
              liveOpenEntities.add(normalizeEntity(p.symbol));
            }
            const positions = s.positions.length
              ? s.positions
                  .map(
                    (p) =>
                      `${p.symbol} ${p.qty} @ ${p.avgCost} (now ${p.lastPrice}, ${signed(p.unrealizedPnl)} ${s.baseCurrency})`,
                  )
                  .join("; ")
              : "no open positions";
            lines.push(
              `- ${s.name} (${s.baseCurrency}): NAV ${s.nav.toFixed(2)}, cash ${s.cash.toFixed(2)}, marginLevel ${
                s.marginLevelPct != null ? `${s.marginLevelPct.toFixed(0)}%` : "n/a"
              }, total P&L ${signed(s.totalPnl)} (${signed(s.totalPnlPct, 2, "%")}), ${s.openOrders} pending order(s). Positions: ${positions}`,
            );
          }
        }
      } catch {
        // ignore account read failure
      }
    }

    if (includeOpenSignals) {
      try {
        const open = (await repo.listSignals({ limit: 12, status: "open" })).filter(
          (s) => s.direction !== "neutral" && s.tradePlan,
        );
        if (open.length) {
          lines.push("## Signals still inside their entry window");
          for (const s of open) {
            const plan = s.tradePlan;
            if (!plan) continue;
            lines.push(
              `- ${s.direction.toUpperCase()} ${s.symbol} ${s.timeframe} grade ${s.grade} quality ${s.qualityScore ?? "-"} strength ${s.strength}, entry ${s.entry}, stop ${s.stopLoss}, target ${s.takeProfit}: ${describeTradePlan(plan, now.getTime())} [${tradePlanStatus(plan, now.getTime())}]`,
            );
          }
        }
      } catch {
        // ignore signal list failure
      }
    }

    try {
      const ks = await repo.getGlobalKillSwitch();
      if (ks.engaged) {
        lines.push(
          `## Global Kill Switch\nENGAGED by ${ks.engagedByUsername ?? "owner"} (${ks.reason ?? "emergency halt"}) — trading is disabled; do not place orders.`,
        );
      } else {
        const pause = await repo.getPersonalPause();
        if (pause.paused) {
          lines.push("## Personal Trading Pause\nACTIVE — trading is paused for this user.");
        }
      }
    } catch {
      // ignore
    }

    try {
      const limits = await repo.getRiskLimits();
      lines.push(
        `## Live Risk Settings (Authoritative — always prefer over older Memory notes)\n` +
          `- Max risk per trade: ${limits.maxRiskPerTradePct}% of equity\n` +
          `- Max daily loss: ${limits.maxDailyLossPct}%\n` +
          `- Max drawdown: ${limits.maxDrawdownPct}%\n` +
          `- Max per-symbol exposure: ${limits.maxSymbolExposurePct}%\n` +
          `- Max leverage: ${limits.maxLeverage}x · Max open positions: ${limits.maxOpenPositions}`,
      );
    } catch {
      // ignore
    }

    try {
      let memories = await repo.listMemories();
      // Reconcile stale "position" memories against live open paper positions (BUG-11)
      if (!minimal && hasPaperAccounts && memories.length) {
        const stalePos = memories.filter(
          (m) =>
            m.kind === "position" &&
            !m.pinned &&
            m.entities.length > 0 &&
            !m.entities.some((e) => liveOpenEntities.has(normalizeEntity(e))),
        );
        if (stalePos.length) {
          await Promise.all(stalePos.map((m) => repo.deleteMemory(m.id).catch(() => {})));
          const staleIds = new Set(stalePos.map((m) => m.id));
          memories = memories.filter((m) => !staleIds.has(m.id));
        }
      }
      if (memories.length) {
        lines.push(
          `## Memory (user-saved notes; lower precedence than Live Risk Settings & Live Portfolio above)\n${formatMemory(recall(memories, opts.query ?? "", 12))}`,
        );
      }
    } catch {
      // ignore
    }
  }

  return { formatted: lines.join("\n") };
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: { repo: AppRepo; signalCount?: number; tz?: string },
) {
  const { repo } = ctx;
  const str = (k: string) => (args[k] == null ? "" : String(args[k]));
  const num = (k: string, d = 0) => {
    const v = Number(args[k]);
    return args[k] != null && Number.isFinite(v) ? v : d;
  };
  const opt = (k: string) => {
    const v = Number(args[k]);
    return args[k] != null && Number.isFinite(v) ? v : undefined;
  };

  switch (name) {
    case "get_quote": {
      const q = await getQuote(str("symbol"), { fresh: true });
      const v = await verifyPrice(str("symbol")).catch(() => null);
      return {
        summary: `${q.symbol} ${q.price} (${(q.changePct ?? 0) >= 0 ? "+" : ""}${(q.changePct ?? 0).toFixed(2)}%) via ${q.source}${
          q.lagSec != null ? `, ${q.lagSec}s old` : ""
        }`,
        data: { quote: q, verification: v },
        meta: { symbol: q.symbol, price: q.price, source: q.source, verified: v?.status ?? "unknown" },
      };
    }

    case "get_history": {
      const h = await getHistory(str("symbol"), {
        interval: str("interval") || undefined,
        bars: num("bars", 300),
        days: opt("days"),
        fresh: true,
      });
      const last = h.bars[h.bars.length - 1];
      return {
        summary: `${h.symbol}: ${h.bars.length} bars (${h.interval ?? "1d"}) from ${h.source}, last close ${last?.close} at ${last?.date}`,
        data: { ...h, bars: h.bars.slice(-400) },
        meta: { bars: h.bars.length, source: h.source },
      };
    }

    case "run_backtest": {
      const strategy = str("strategy") as BacktestStrategy;
      if (!(strategy in STRATEGY_INFO)) {
        return { summary: `Unknown strategy ${strategy}`, data: { error: "unknown strategy" } };
      }
      const tf = ["15m", "1h", "4h", "1d"].includes(str("timeframe")) ? str("timeframe") : "1d";
      const days = Math.min(Math.max(num("days", 365), 30), 3650);
      const h = await getHistory(str("symbol"), {
        days,
        interval: tf,
        bars: tf === "1d" ? undefined : 800,
        fresh: true,
      });
      const params = Object.fromEntries(
        Object.entries({
          fast: opt("fast"),
          slow: opt("slow"),
          rsiPeriod: opt("rsiPeriod"),
          initialCapital: opt("initialCapital") ?? 10_000,
          allowShorts: args.allowShorts === true,
          stopLossPct: opt("stopLossPct"),
          takeProfitPct: opt("takeProfitPct"),
          timeframe: tf,
          market: h.market,
        }).filter(([, v]) => v != null),
      );
      const r = runBacktest(h.bars, strategy, params);
      const row = await repo.insertBacktest({
        symbol: h.symbol,
        market: h.market,
        strategy,
        timeframe: tf,
        params,
        result: r,
      });
      return {
        summary: `${strategy} on ${h.symbol} (${h.bars.length} ${tf} bars): return ${r.metrics.totalReturnPct.toFixed(2)}%, Sharpe ${r.metrics.sharpe.toFixed(2)}, max DD ${r.metrics.maxDrawdownPct.toFixed(2)}%`,
        data: r,
        meta: {
          bars: h.bars.length,
          runCard: { id: row.id, title: `${strategy} · ${h.symbol} (${tf})` },
        },
      };
    }

    case "search_symbol": {
      const q = str("query").trim();
      const hits = await searchSymbols(q).catch(() => []);
      if (hits.length) {
        return {
          summary: `${hits.length} symbol(s) for "${q}": ${hits.slice(0, 5).map((h) => `${h.symbol} (${h.name})`).join(", ")}`,
          data: { results: hits },
        };
      }
      const d = detectMarket(q);
      return {
        summary: `1 candidate symbol for "${q}": ${d.canonical}`,
        data: { results: [{ symbol: d.canonical, market: d.market, name: q }] },
      };
    }

    case "get_market_overview": {
      const symbols = [
        ...(DEFAULT_SCAN_UNIVERSE.forex ?? []),
        ...(DEFAULT_SCAN_UNIVERSE.crypto ?? []),
        ...(DEFAULT_SCAN_UNIVERSE.us ?? []),
      ];
      const [quotes, fg, cal] = await Promise.allSettled([
        Promise.all(
          symbols.map(async (s) => {
            try {
              const q = await getQuote(s, { fresh: true });
              return { symbol: q.symbol, price: q.price, changePct: q.changePct, source: q.source, lagSec: q.lagSec };
            } catch (e) {
              return { symbol: s, error: e instanceof Error ? e.message : "failed" };
            }
          }),
        ),
        fetchFearGreed(),
        fetchEconomicCalendar(),
      ]);
      const fgV = fg.status === "fulfilled" ? fg.value : null;
      const calV = (cal.status === "fulfilled" ? cal.value : []).slice(0, 10);
      return {
        summary: `${symbols.length} quotes · Fear & Greed ${
          fgV ? `${fgV.value} (${fgV.label})` : "n/a"
        } · ${calV.length} calendar events`,
        data: {
          quotes,
          fearGreed: fgV,
          calendar: calV,
          fxSessions: fxSessions(new Date()),
          markets: gatewayStatus(),
        },
      };
    }

    case "scan_signals": {
      const explicit =
        Array.isArray(args.symbols) && args.symbols.length ? args.symbols.map(String) : null;
      const uni = str("universe") || "all";
      const symbols = explicit?.length ? explicit : resolveUniverseSymbols(uni);
      const tfArg = str("timeframe") || "multi";
      const tfs = resolveScanTimeframes(
        tfArg,
        Array.isArray(args.timeframes) ? args.timeframes.map(String) : undefined,
      );
      const t0 = Date.now();
      const snapKey = `scan_snapshot:${repo.userId ?? "global"}`;
      const quotesBySymbol = new Map<string, MarketQuote | null>();
      const [cands, fg, cal, cachedSnap] = await Promise.all([
        scanWide(symbols, {
          timeframe: tfArg,
          timeframes: tfs,
          includeSentiment: true,
          quotesOut: quotesBySymbol,
        }),
        fetchFearGreed().catch(() => null),
        fetchEconomicCalendar().catch(() => []),
        repo.kvGet<Record<string, any>>(snapKey).catch(() => null),
      ]);
      let ranked = cands.filter((c) => c.direction !== "neutral").sort(gradeRankCompare);
      // If live scan returned 0 directional setups (e.g. transient upstream timeout) but a recent (<15m) Scanner snapshot exists for matching universe, surface those verified setups instead of falsely claiming none exist.
      if (
        ranked.length === 0 &&
        cachedSnap &&
        Array.isArray(cachedSnap.candidates) &&
        cachedSnap.candidates.length > 0 &&
        typeof cachedSnap.scannedAt === "string" &&
        Date.now() - Date.parse(cachedSnap.scannedAt) < 15 * 60_000
      ) {
        const allowedSet = new Set(symbols.map((s) => detectMarket(s).canonical));
        ranked = cachedSnap.candidates
          .filter(
            (c: any) =>
              c &&
              c.direction !== "neutral" &&
              (uni === "all" || allowedSet.has(detectMarket(String(c.symbol ?? "")).canonical)),
          )
          .sort(gradeRankCompare);
      }
      const onPatternResolved = (canonical: string, verdict: Pattern5yVerdict) => {
        void repo
          .backfillComputingShadow5y(canonical, (direction, timeframe, signalStale, signalMarketOpen) => {
            const ag = evaluatePatternAgreement({
              direction,
              timeframe,
              verdict,
              signalStale,
              signalMarketOpen,
            });
            return {
              state: ag.state,
              rawState: ag.rawState,
              timeframeEligible: ag.timeframeEligible,
              verdict: ag.verdict,
              full: ag,
            };
          })
          .catch(() => {});
      };
      const { candidates: rankedWith5y, pendingSymbols: pendingPatternSymbols } =
        await attachPattern5yConfirmation(ranked, {
          maxWaitMs: 4500,
          concurrency: 6,
          quotesBySymbol,
          onResolved: onPatternResolved,
        });
      ranked = rankedWith5y;

      const compactRanked = ranked.map(compact);
      const byGrade = groupByGrade(compactRanked);
      const cardPicks: typeof ranked = [];
      for (const gk of ["A", "B", "C", "D"] as const) {
        for (const item of ranked.filter((c) => c.grade === gk).slice(0, 8)) cardPicks.push(item);
      }
      const cards = [];
      for (const c of cardPicks.slice(0, 24)) {
        cards.push(await signalCard(repo, c, ctx.tz || "Asia/Dubai").catch(() => null));
      }
      const nowMs = Date.now();
      const scannedAt = new Date(nowMs).toISOString();
      const scannedAtDubai = `${fmtZoned(nowMs, "Asia/Dubai")} Asia/Dubai`;
      if (ranked.length > 0) {
        await repo
          .kvSet(
            snapKey,
            {
              scannedAt,
              universe: uni,
              scannedSymbols: symbols.length,
              timeframes: tfs,
              totalAnalyzed: cands.length,
              byGrade: groupByGrade(ranked),
              candidates: ranked,
              pendingPatternSymbols,
            },
            30 * 60_000,
          )
          .catch(() => {});
        await Promise.all(
          ranked.slice(0, 40).map((cand) => {
            const p5 = cand.pattern5y;
            const v = p5?.verdict ?? null;
            return repo
              .logShadow5yEntry({
                loggedAtDubai: scannedAtDubai,
                symbol: cand.symbol,
                timeframe: cand.timeframe,
                direction: cand.direction,
                grade: cand.grade,
                qualityScore: cand.qualityScore,
                edgeR: cand.edgeR,
                entry: cand.entry,
                stopLoss: cand.stopLoss,
                takeProfit: cand.takeProfit,
                bias5y: v?.bias ?? null,
                bullishPct: v?.bullishPct ?? null,
                bearishPct: v?.bearishPct ?? null,
                sidewaysPct: v?.sidewaysPct ?? null,
                expectedReturnPct: v?.expectedReturnPct ?? null,
                kAnalogs: v?.k ?? null,
                yearsCovered: v?.yearsCovered ?? null,
                agreementState: p5?.state ?? "neutral",
                rawAgreementState: p5?.rawState ?? null,
                timeframeEligible: Boolean(p5?.timeframeEligible),
                quoteAsOf: v?.quoteAsOf ?? cand.quoteAsOf ?? null,
                quoteAgeSec: v?.quoteAgeSec ?? cand.dataQuality?.quoteLagSec ?? null,
                stale: Boolean(p5?.state === "stale" || cand.dataQuality?.stale || v?.stale),
                marketOpen: Boolean(cand.marketOpen && (v ? v.marketOpen : true)),
                source: "agent_scan",
                gateVersion: PATTERN_5Y_GATE_VERSION,
              })
              .catch(() => {});
          }),
        );
      }

      const upcomingHigh = cal
        .filter((e) => {
          const ts = Date.parse(String(e.time ?? ""));
          return (
            Number.isFinite(ts) &&
            ts >= nowMs - 1_800_000 &&
            ts <= nowMs + 24 * 3_600_000 &&
            /high/i.test(String(e.impact ?? ""))
          );
        })
        .slice(0, 6);

      return {
        summary: `Wide scan (${scannedAt}): ${cands.length} checks across ${symbols.length} symbols × [${tfs.join(", ")}] in ${((Date.now() - t0) / 1000).toFixed(1)}s · Grade A: ${byGrade.A.length}, Grade B: ${byGrade.B.length}, Grade C: ${byGrade.C.length}, Grade D: ${byGrade.D.length}`,
        data: {
          scannedAt,
          timeframes: tfs,
          universe: uni,
          scannedSymbols: symbols.length,
          byGrade: {
            A: byGrade.A.slice(0, 8),
            B: byGrade.B.slice(0, 8),
            C: byGrade.C.slice(0, 8),
            D: byGrade.D.slice(0, 8),
          },
          best: compactRanked.slice(0, 24),
          pendingPatternSymbols,
          macro: (() => {
            const summary = getMarketSessionSummary(new Date(nowMs));
            return {
              fearGreed: fg,
              fxSessions: summary.fxSessions,
              sessionSummary: summary,
              upcomingHighImpact: upcomingHigh,
            };
          })(),
        },
        meta: {
          scannedAt,
          scanned: symbols.length,
          timeframes: tfs,
          analyzed: cands.length,
          gradeAB: byGrade.A.length + byGrade.B.length,
          grades: {
            A: byGrade.A.length,
            B: byGrade.B.length,
            C: byGrade.C.length,
            D: byGrade.D.length,
          },
          signalCards: cards.filter((c) => c !== null),
        },
      };
    }

    case "deep_analysis": {
      const symbol = str("symbol");
      const deep = await analyzeDeepMtf(symbol, { includeSentiment: true });
      const list = deep.candidates;
      if (!list.length) return { summary: `Could not analyze ${symbol} (no data)`, data: { error: "no data" } };
      const rankedBase = [...list].sort(gradeRankCompare);
      const quotesMap = deep.quote
        ? new Map([[detectMarket(deep.symbol).canonical, deep.quote]])
        : undefined;
      const { candidates: ranked } = await attachPattern5yConfirmation(rankedBase, {
        maxWaitMs: 4500,
        concurrency: 2,
        quotesBySymbol: quotesMap,
      });
      const best = ranked.find(actionable) ?? ranked[0];
      const compactList = ranked.map(compact);
      const byGrade = groupByGrade(compactList);
      const nowMs = Date.now();
      const card = await signalCard(repo, best, ctx.tz, nowMs).catch(() => null);
      const tfCards = [];
      for (const item of ranked.filter((x) => x.direction !== "neutral")) {
        const sc = await signalCard(repo, item, ctx.tz, nowMs).catch(() => null);
        if (sc) tfCards.push(sc);
      }
      return {
        summary: `${deep.symbol}${deep.quote ? ` @ ${deep.quote.price} (${deep.quote.source})` : ""}: ${list
          .map((c) =>
            c.direction === "neutral"
              ? `${c.timeframe} no setup`
              : `${c.timeframe} ${c.direction.toUpperCase()} Grade ${c.grade} Q${c.qualityScore}`,
          )
          .join(" · ")}`,
        data: {
          quote: deep.quote,
          byGrade,
          analyses: compactList,
          sentiment: deep.sentiment,
          verification: deep.verify,
          signalCard: card,
        },
        meta: {
          best: {
            timeframe: best.timeframe,
            direction: best.direction,
            grade: best.grade,
            qualityScore: best.qualityScore,
            regime: best.regime,
            edgeR: best.edgeR,
            prob: best.prob,
            actionable: actionable(best),
          },
          grades: {
            A: byGrade.A.length,
            B: byGrade.B.length,
            C: byGrade.C.length,
            D: byGrade.D.length,
          },
          signalCard: card,
          signalCards: tfCards.length ? tfCards : card ? [card] : [],
        },
      };
    }

    case "validate_setup": {
      const tf = str("timeframe") || "1h";
      const c = await analyzeSymbol(str("symbol"), { timeframe: tf, includeSentiment: false });
      const setup = str("setup");
      const val = c?.validation?.filter((v) => v && v.setupId === setup) ?? c?.validation ?? [];
      return {
        summary: `${str("symbol")} ${tf}: ${setup} — ${
          val.length ? val.map((v) => JSON.stringify(v)).join(" | ").slice(0, 600) : "no statistics available"
        }`,
        data: { validation: val, candidate: c ? compact(c) : null },
      };
    }

    case "get_news_sentiment": {
      const s = await getSentiment(str("symbol"));
      return {
        summary: `${str("symbol")} sentiment ${s.score >= 0 ? "+" : ""}${s.score.toFixed(2)} (${s.label}) from ${s.news.length} headlines · ${s.news
          .slice(0, 3)
          .map((n) => n.title)
          .join(" | ")}`,
        data: s,
        meta: { score: s.score, label: s.label, news: s.news.length },
      };
    }

    case "web_search": {
      const hits = await runWebSearch(str("query"), Math.min(num("num", 8), 10));
      return {
        summary: `${hits.length} results for "${str("query")}"${
          hits.length ? ` · ${hits.slice(0, 2).map((h) => h.title).join(" | ")}` : ""
        }`,
        data: hits,
        meta: {
          count: hits.length,
          query: str("query"),
          sources: hits.map((h) => ({ title: h.title, url: h.url, source: h.source ?? null })),
        },
      };
    }

    case "get_economic_calendar": {
      const allEvents = await fetchEconomicCalendar();
      const filtered = filterEconomicCalendar(allEvents, {
        currency: str("currency") || undefined,
        impact: str("impact") || undefined,
      });
      return { summary: `${filtered.length} calendar events`, data: filtered.slice(0, 40) };
    }

    case "get_fear_greed": {
      const fg = await fetchFearGreed();
      return {
        summary: fg ? `Fear & Greed ${fg.value} (${fg.label})` : "Fear & Greed unavailable",
        data: fg,
      };
    }

    case "verify_price": {
      const v = await verifyPrice(str("symbol"));
      return {
        summary: `${str("symbol")} verification: ${v.status}${
          v.spreadPct != null ? `, spread ${(v.spreadPct * 100).toFixed(3)}%` : ""
        }`,
        data: v,
      };
    }

    case "get_signal_performance": {
      const rows = await repo.resolvedSignals(1000);
      const stats = computeSignalStats(rows, await repo.countOpenSignals());
      return { summary: summarizeStats(stats), data: stats };
    }

    case "verify_signals": {
      const r = await evaluateOpenSignals(
        repo,
        (symbol, o) => getHistory(symbol, { interval: o.interval, bars: o.bars, fresh: true }),
        { maxSignals: 80 },
      );
      const rows = await repo.resolvedSignals(1000);
      const stats = computeSignalStats(rows, await repo.countOpenSignals());
      return {
        summary: `Checked ${r.checked}, resolved ${r.resolved} (${r.wins} wins / ${r.losses} losses / ${r.expired} time exits). ${summarizeStats(stats)}`,
        data: { evaluation: r, stats },
        meta: { ...r },
      };
    }

    case "get_open_signals": {
      const now = Date.now();
      const open = (await repo.listSignals({ limit: 40, status: "open" })).filter(
        (s) => s.direction !== "neutral",
      );
      const live = open.map((s) => ({
        id: s.id,
        symbol: s.symbol,
        timeframe: s.timeframe,
        direction: s.direction,
        grade: s.grade,
        qualityScore: s.qualityScore,
        strength: s.strength,
        entry: s.entry,
        stopLoss: s.stopLoss,
        takeProfit: s.takeProfit,
        edgeR: s.edgeR,
        window: s.tradePlan ? describeTradePlan(s.tradePlan, now) : null,
        windowStatus: s.tradePlan ? tradePlanStatus(s.tradePlan, now) : null,
        createdAt: new Date(s.createdAt).toISOString(),
      }));
      return {
        summary: `${open.length} open signal(s), ${
          live.filter((s) => s.windowStatus === "open" || s.windowStatus === "pending").length
        } inside their entry window`,
        data: { signals: live },
      };
    }

    case "get_portfolio": {
      const accounts = await repo.listAccounts();
      const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
        (s): s is NonNullable<typeof s> => s !== null,
      );
      const ks = await repo.getGlobalKillSwitch();
      return {
        summary: `${accounts.length} paper account(s), NAV ${snaps
          .reduce((a, s) => a + s.nav, 0)
          .toFixed(2)} · global kill switch ${ks.engaged ? "ENGAGED" : "off"}`,
        data: { accounts: snaps, killSwitch: ks },
      };
    }

    case "get_risk_summary": {
      const [accounts, limits, journal] = await Promise.all([
        repo.listAccounts(),
        repo.getRiskLimits(),
        repo.listJournal(200),
      ]);
      const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
        (s): s is NonNullable<typeof s> => s !== null,
      );
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const todayRealizedPnlUsd = journal
        .filter((j) => (j.closedAt ?? 0) >= todayStart.getTime())
        .reduce((s, j) => s + (j.pnlUsd ?? 0), 0);
      const peakNavUsd = snaps.reduce(
        (s, a) => s + Math.max(a.nav, a.startingCash),
        0,
      );
      const dashboard = buildRiskDashboard({
        accounts: snaps.map((s) => ({
          id: s.id,
          name: s.name,
          nav: s.nav,
          cash: s.cash,
          startingCash: s.startingCash,
          realizedPnl: s.realizedPnl,
          forexNotional: s.forexNotional,
          positions: s.positions,
        })),
        limits,
        todayRealizedPnlUsd,
        peakNavUsd,
      });
      return {
        summary: `Risk margin status ${dashboard.marginStatus}: NAV $${dashboard.totalNav.toFixed(2)}, leverage ${dashboard.leverage.toFixed(2)}x/${limits.maxLeverage}x, DD ${dashboard.drawdownPct.toFixed(2)}%/${limits.maxDrawdownPct}%`,
        data: { dashboard, limits },
      };
    }

    case "calculate_position_size": {
      const limits = await repo.getRiskLimits();
      const accounts = await repo.listAccounts();
      const targetId = str("accountId") || accounts[0]?.id;
      const snap = targetId ? await getAccountSnapshot(repo, targetId) : null;
      const canonical = detectMarket(str("symbol")).canonical;
      const existingPos = snap?.positions.find((p) => p.symbol === canonical);
      const sizing = await calculatePositionSize({
        symbol: str("symbol"),
        entry: num("entry"),
        stopLoss: num("stopLoss"),
        takeProfit: opt("takeProfit"),
        riskPct: opt("riskPct") ?? limits.maxRiskPerTradePct,
        maxRiskPerTradePct: limits.maxRiskPerTradePct,
        maxSymbolExposurePct: limits.maxSymbolExposurePct,
        existingSymbolNotionalUsd: existingPos ? Math.abs(existingPos.marketValue) : 0,
        nav: snap?.nav ?? 100_000,
        cash: snap?.freeMargin ?? 100_000,
        leverageLimit: limits.maxLeverage,
      });
      return {
        summary: `${sizing.symbol}: ${sizing.qty} units${
          sizing.lots != null ? ` (${sizing.lots} lots)` : ""
        }, risk $${sizing.riskAmountUsd.toFixed(2)}, exposure ${sizing.exposurePctAfter.toFixed(1)}% NAV, est margin $${sizing.marginRequiredUsd.toFixed(2)}`,
        data: sizing,
      };
    }

    case "get_trade_journal": {
      const entries = await repo.listJournal(100);
      const analytics = computeJournalAnalytics(entries);
      return {
        summary: `Journal: ${analytics.closedTrades} closed trades, win rate ${analytics.winRatePct}%, net P&L $${analytics.netPnlUsd.toFixed(2)}`,
        data: { analytics, recentEntries: entries.slice(0, 20) },
      };
    }

    case "place_paper_order": {
      const block = await repo.isTradingBlocked();
      if (block.blocked) {
        return { summary: block.reason ?? "Trading blocked", data: { ok: false, error: block.reason } };
      }
      let accountId = str("accountId");
      if (!accountId) {
        const list = await repo.listAccounts();
        accountId =
          list[0]?.id ??
          (await repo.createAccount({ name: "Main", baseCurrency: "USD", startingCash: 100_000 })).id;
      }
      const trailDist = opt("trailingStopDistance");
      const trailPctArg = opt("trailingStopPct");
      let trailingStopPct = trailPctArg ?? null;
      if (trailingStopPct == null && trailDist != null && trailDist > 0) {
        try {
          const q = await getQuote(str("symbol"), { fresh: true });
          if (q.price > 0) trailingStopPct = (trailDist / q.price) * 100;
        } catch {
          trailingStopPct = null;
        }
      }
      const rawType = str("type");
      const orderType =
        rawType === "limit" || rawType === "stop_market" || rawType === "stop_limit"
          ? rawType
          : "market";
      const r = await placePaperOrder(repo, {
        accountId,
        symbol: str("symbol"),
        side: str("side") === "sell" ? "sell" : "buy",
        type: orderType,
        qty: num("qty", 0),
        limitPrice: opt("limitPrice"),
        stopPrice: opt("stopPrice"),
        stopLoss: opt("stopLoss") ?? null,
        takeProfit: opt("takeProfit") ?? null,
        trailingStopPct,
        allowUnprotected: false,
        note: str("note") || "agent",
        source: "agent",
      });
      const snap = r.ok ? await getAccountSnapshot(repo, accountId).catch(() => null) : null;
      return {
        summary: r.message,
        data: { ...r, account: snap },
        meta: {
          ok: r.ok,
          order: r.ok
            ? {
                side: str("side"),
                symbol: str("symbol"),
                qty: num("qty", 0),
                fill: r.fill ?? null,
                accountId,
              }
            : null,
          paperChanged: r.ok,
        },
      };
    }

    case "list_connections": {
      const [conns, ks] = await Promise.all([repo.listConnections(), repo.getGlobalKillSwitch()]);
      return {
        summary: `${conns.length} connection(s) · global kill switch ${ks.engaged ? "ENGAGED" : "off"}`,
        data: {
          connections: conns.map((c) => ({
            id: c.id,
            brokerId: c.brokerId,
            name: c.name,
            environment: c.environment,
            status: c.status,
            mandate: JSON.parse(c.mandate),
          })),
          killSwitch: ks,
          brokers: BROKERS.map((b) => ({
            id: b.id,
            name: b.name,
            verificationSupport: b.verificationSupport,
            liveExecutionEnabled: b.liveExecutionEnabled,
            fields: b.fields,
          })),
        },
      };
    }

    case "analyze_historical_pattern": {
      const sym = str("symbol");
      if (!sym) return { summary: "Symbol is required", data: { error: "symbol required" } };
      const report = await analyzeHistoricalPattern(sym);
      const planNote = report.tradePlan.tradeable
        ? `${report.tradePlan.direction.toUpperCase()} entry ${report.tradePlan.entry} · SL ${report.tradePlan.stopLoss} · TP ${report.tradePlan.takeProfit} (${report.tradePlan.riskReward?.toFixed(2)}R)`
        : report.stale
          ? `STALE — DO NOT TRADE (${report.staleReason ?? "live quote unavailable"})`
          : `WAIT — no exact levels (${report.tradePlan.blockedReason ?? "neutral consensus"})`;
      return {
        summary: `${report.report.headline} · ${report.history.windowLabel} · ${planNote} · ${report.gradeImpact.label}`,
        data: report,
      };
    }

    case "create_signal_task": {
      const symbols = (Array.isArray(args.symbols) ? args.symbols : []).map(String).filter(Boolean).slice(0, 12);
      if (!symbols.length) {
        return { summary: "At least one symbol is required to create a task", data: { ok: false } };
      }
      const autoTrade = Boolean(args.autoTrade);
      let autoTradeAccountId = str("accountId") || null;
      const requestedAccName = str("accountName");
      if (autoTrade && !autoTradeAccountId) {
        const accounts = await repo.listAccounts();
        const byName = requestedAccName
          ? accounts.find((a) => a.name.toLowerCase() === requestedAccName.toLowerCase()) ??
            accounts.find((a) => a.name.toLowerCase().includes(requestedAccName.toLowerCase()))
          : null;
        autoTradeAccountId = (byName ?? accounts[0])?.id ?? null;
      }
      const minGrade = str("minGrade").toUpperCase() === "A" ? "A" : "B";
      const riskPct = Math.max(0.1, Math.min(5, num("riskPct", 1)));
      const maxTradesPerRun = Math.max(1, Math.min(5, Math.round(num("maxTradesPerRun", 1))));

      const t = await repo.createTask({
        name:
          str("name") ||
          `${autoTrade ? "Auto-Trade " : ""}${symbols.join(", ")} (${str("timeframe") || "1h"})`,
        symbols,
        timeframe: str("timeframe") || "1h",
        intervalMin: Math.max(5, num("intervalMin", 60)),
        minStrength: num("minStrength", minGrade === "A" ? 75 : 60),
        autoTrade,
        autoTradeAccountId,
        autoTradeMinGrade: minGrade,
        autoTradeRiskPct: riskPct,
        autoTradeMaxTradesPerRun: maxTradesPerRun,
      });

      let immediateRun: Awaited<ReturnType<typeof runTaskNow>> | null = null;
      if (t && Boolean(args.runNow)) {
        immediateRun = await runTaskNow(repo, t.id);
        await repo.finishTask(t.id, {
          error: immediateRun.error ?? null,
          nextRunAt: Date.now() + Math.max(5, t.intervalMin) * 60_000,
        });
      }

      const paperChanged = Boolean(immediateRun?.autoTrades?.some((tr) => tr.ok));
      return {
        summary: `Task "${t?.name}" created (${symbols.join(", ")} ${t?.timeframe} every ${t?.intervalMin}m${
          autoTrade ? ` · Paper Auto-Trade ON (≥Grade ${minGrade}, ${riskPct}% risk)` : ""
        })${immediateRun ? ` · Ran now: ${immediateRun.summary}` : ""}`,
        data: { task: t, immediateRun },
        meta: { paperChanged },
      };
    }

    case "list_signal_tasks": {
      const tasks = await repo.listTasks();
      const autoCount = tasks.filter((t) => t.autoTrade).length;
      return {
        summary: `${tasks.length} task(s) (${autoCount} with Paper Auto-Trade enabled)`,
        data: { tasks },
      };
    }

    case "run_signal_task": {
      const tasks = await repo.listTasks();
      const targetId = str("taskId");
      const targetName = str("name").toLowerCase();
      const found = targetId
        ? tasks.find((t) => t.id === targetId)
        : targetName
          ? tasks.find((t) => (t.name ?? "").toLowerCase().includes(targetName))
          : tasks[0];
      if (!found) {
        return { summary: "No matching task found", data: { ok: false, error: "Task not found" } };
      }
      const result = await runTaskNow(repo, found.id);
      await repo.finishTask(found.id, {
        error: result.error ?? null,
        nextRunAt: Date.now() + Math.max(5, found.intervalMin) * 60_000,
      });
      const paperChanged = result.autoTrades.some((tr) => tr.ok);
      return {
        summary: `Ran "${found.name || found.id}": ${result.summary}`,
        data: { task: found, result },
        meta: { paperChanged },
      };
    }

    case "remember": {
      const content = str("content").trim().slice(0, 400);
      if (!content) return { summary: "Nothing to remember (empty content)", data: { ok: false } };
      const kinds = new Set(["preference", "position", "watchlist", "insight"]);
      const kind = kinds.has(str("kind")) ? str("kind") : "note";
      const entities = [
        ...new Set(
          (Array.isArray(args.entities) ? args.entities.map(String) : [])
            .map(normalizeEntity)
            .filter(Boolean),
        ),
      ];
      const existing = await repo.listMemories();
      const stale =
        kind === "position"
          ? existing.filter(
              (m) => m.kind === "position" && m.entities.some((e) => entities.includes(e)),
            )
          : [];
      for (const m of stale) await repo.deleteMemory(m.id);
      const row = await repo.insertMemory({ kind, content, entities, source: "chat" });
      return {
        summary: `Remembered (${row.kind}): ${content}${
          stale.length ? ` — replaced ${stale.length} outdated position fact(s)` : ""
        }`,
        data: { ok: true, memory: row },
        meta: { memoryChanged: true },
      };
    }

    case "recall": {
      const all = await repo.listMemories();
      const hits = recall(all, str("query"), 20);
      await repo.touchMemory(hits.map((m) => m.id)).catch(() => undefined);
      return {
        summary: `${all.length} fact(s) stored, ${hits.length} relevant to "${str("query") || "all"}"`,
        data: {
          total: all.length,
          memories: hits.map((m) => ({
            kind: m.kind,
            content: m.content,
            entities: m.entities,
            pinned: m.pinned,
            createdAt: new Date(m.createdAt).toISOString(),
          })),
        },
      };
    }

    case "forget": {
      const q = str("query").trim();
      const tokens = q
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 1);
      const all = await repo.listMemories();
      const hits = all.filter((m) => {
        const text = `${m.content} ${m.entities.join(" ")}`.toLowerCase();
        return (
          tokens.some((t) => text.includes(t)) ||
          (tokens.length === 1 && m.entities.includes(normalizeEntity(tokens[0])))
        );
      });
      for (const m of hits) await repo.deleteMemory(m.id);
      return {
        summary: hits.length
          ? `Forgot ${hits.length} fact(s): ${hits.map((m) => m.content.slice(0, 60)).join("; ")}`
          : `Nothing stored matches "${q}"`,
        data: { removed: hits.length },
        meta: { memoryChanged: true },
      };
    }

    case "deep_research_asset": {
      const sym = str("symbol");
      if (!sym) return { summary: "Symbol is required", data: { error: "symbol required" } };
      const tf = str("timeframe") || "1h";
      const report = await runDeepResearchWorkflow(sym, {
        timeframe: tf,
        tz: ctx.tz || "Asia/Dubai",
        repo,
      });
      return {
        summary: `${report.symbol} (${report.requestedTimeframe}): decision ${report.decision.verdict} (${report.verdictDirection}) · failed gates ${
          report.decision.failedGates.length
        } · regime ${report.marketRegime?.regime ?? "unknown"} · MTF ${
          report.mtfAlignment?.alignmentState ?? "unknown"
        } (${report.mtfAlignment?.alignmentScore ?? 0}/100) · event gate ${
          report.eventRisk.gate?.level ?? "unknown"
        }`,
        data: report,
      };
    }

    case "get_research_monitoring": {
      const resolved = await repo.resolvedSignals(1000);
      const openCount = await repo.countOpenSignals();
      const stats = computeSignalStats(resolved, openCount);
      const monitor = evaluateResearchHealth({
        resolvedSignals: resolved.map((r) => ({
          id: r.id,
          symbol: r.symbol,
          market: r.market,
          setup: r.setup ?? null,
          timeframe: r.timeframe,
          direction: r.direction,
          grade: r.grade ?? null,
          status: r.status,
          rMultiple: r.rMultiple ?? null,
          netR: r.netR ?? null,
          createdAt: r.createdAt,
          signalTs: r.createdAt,
          exitTs: r.exitTs ?? null,
        })),
        calibrationReport: stats.calibrationReport,
      });
      return {
        summary: `Research monitor (${monitor.status.toUpperCase()}): ${monitor.resolvedSampleSize} resolved signals · ${monitor.warnings.length} warning(s) · ${monitor.shadowProposals.length} shadow proposal(s)`,
        data: monitor,
      };
    }

    default:
      throw new Error(`Unknown tool ${name}`);
  }
}
