import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import type { Content, FunctionDeclaration, Part, Schema } from "@google/genai";

export interface ChatImagePart {
  mimeType: string;
  data: string;
}

export interface ChatMessage {
  role: string;
  content: string | null;
  images?: ChatImagePart[];
  tool_calls?: ToolCallResult[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCallResult {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatCompletionResult {
  choices: Array<{
    message: {
      content: string | null;
      tool_calls: ToolCallResult[];
    };
  }>;
}

export type GeminiTaskTier = "fast" | "standard" | "deep_research";

export interface ChatCompletionOptions {
  thinkingLevel?: "low" | "medium";
  taskTier?: GeminiTaskTier;
  timeoutMs?: number;
  onDelta?: (text: string) => void;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  source?: string;
  published?: string;
}

// Active, non-deprecated Gemini models supported by the platform
export const APPROVED_GEMINI_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-4-argon",
] as const;

const APPROVED_MODEL_SET = new Set<string>(APPROVED_GEMINI_MODELS);

const DEPRECATED_MODEL_PATTERN = /^(?:gemini-1\.|gemini-2\.|gemini-pro|models\/gemini-1\.|models\/gemini-2\.)/i;

// Default pool uses active non-deprecated free/standard models; paid models are only attempted if explicitly configured via env
const DEFAULT_MODEL_POOL = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
];

export function validateGeminiModel(model?: string | null): {
  valid: boolean;
  normalized: string | null;
  reason?: string;
} {
  const trimmed = String(model ?? "").trim();
  if (!trimmed) return { valid: false, normalized: null, reason: "empty model name" };
  if (DEPRECATED_MODEL_PATTERN.test(trimmed)) {
    return {
      valid: false,
      normalized: null,
      reason: `Deprecated model "${trimmed}" is disallowed; use active Gemini 3.5/4 models.`,
    };
  }
  if (!APPROVED_MODEL_SET.has(trimmed)) {
    return {
      valid: false,
      normalized: null,
      reason: `Unrecognized model "${trimmed}" is not in the approved Gemini allowlist.`,
    };
  }
  return { valid: true, normalized: trimmed };
}

export interface AgentModelConfig {
  fast: string[];
  standard: string[];
  deep_research: string[];
  rejectedConfiguredModels: Array<{ envVar: string; value: string; reason: string }>;
}

export function resolveAgentModelConfig(
  env: Record<string, string | undefined> = process.env,
): AgentModelConfig {
  const rejected: AgentModelConfig["rejectedConfiguredModels"] = [];
  const checkEnv = (envVar: string): string | null => {
    const raw = env[envVar]?.trim();
    if (!raw) return null;
    const res = validateGeminiModel(raw);
    if (!res.valid) {
      rejected.push({ envVar, value: raw, reason: res.reason ?? "invalid model" });
      return null;
    }
    return res.normalized;
  };

  const configuredFast = checkEnv("GEMINI_FAST_MODEL");
  const configuredMain = checkEnv("GEMINI_MODEL");
  const configuredResearch = checkEnv("GEMINI_RESEARCH_MODEL");

  const uniq = (list: Array<string | null | undefined>) => {
    const out: string[] = [];
    for (const m of list) {
      if (m && !out.includes(m)) out.push(m);
    }
    return out;
  };

  return {
    fast: uniq([configuredFast, "gemini-3.5-flash-lite", "gemini-4-hydrogen", ...DEFAULT_MODEL_POOL]),
    standard: uniq([configuredMain, ...DEFAULT_MODEL_POOL]),
    deep_research: uniq([configuredResearch, configuredMain, ...DEFAULT_MODEL_POOL]),
    rejectedConfiguredModels: rejected,
  };
}

export function selectModelsForTask(
  taskTier: GeminiTaskTier = "standard",
  preferredModel?: string | null,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const cfg = resolveAgentModelConfig(env);
  const tierList = cfg[taskTier] ?? cfg.standard;
  const ordered: string[] = [];
  const pushValid = (m?: string | null) => {
    if (!m) return;
    const v = validateGeminiModel(m);
    if (v.valid && v.normalized && !ordered.includes(v.normalized)) {
      ordered.push(v.normalized);
    }
  };
  pushValid(preferredModel);
  for (const m of tierList) pushValid(m);
  return ordered.length ? ordered : [...DEFAULT_MODEL_POOL];
}

const modelCooldownUntil = new Map<string, number>();
let lastHealthyModel: string | null = null;
let searchGroundingCooldownUntil = 0;
const inflightWebSearch = new Map<string, Promise<WebSearchHit[]>>();

interface PreservedTurn {
  model: string;
  content: Content;
}

const rawContentByToolCalls = new WeakMap<object, PreservedTurn>();

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured. Add it in Settings > Secrets.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function getCandidateModels(
  preferredModel?: string | null,
  taskTier: GeminiTaskTier = "standard",
): string[] {
  const ordered = selectModelsForTask(taskTier, preferredModel);
  if (lastHealthyModel && !ordered.includes(lastHealthyModel)) {
    ordered.push(lastHealthyModel);
  }

  const now = Date.now();
  const ready = ordered.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  // Keep temporarily cooled-down models at the tail as last-resort fallbacks instead of dropping them,
  // excluding only long-cooled 404/NOT_FOUND models (>10 min remaining).
  const cooledFallback = ordered
    .filter((m) => {
      const until = modelCooldownUntil.get(m) ?? 0;
      return until > now && until - now <= 10 * 60_000;
    })
    .sort((a, b) => (modelCooldownUntil.get(a) ?? 0) - (modelCooldownUntil.get(b) ?? 0));

  const combined = [...ready, ...cooledFallback];
  return combined.length > 0 ? combined : ordered;
}

export function isHighDemandError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 503 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes('"code":503') ||
    msg.includes('"code":500') ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("DEADLINE_EXCEEDED") ||
    /high demand|overloaded|temporarily unavailable|service unavailable|try again later|internal error/i.test(
      msg,
    )
  );
}

function classifyAndCooldownModel(model: string, err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);

  if (isHighDemandError(err)) {
    // Short 45s cooldown so healthy alternate model is preferred first,
    // while still keeping this model eligible as fallback if needed.
    modelCooldownUntil.set(model, Date.now() + 45_000);
    return true;
  }
  if (status === 429 || msg.includes('"code":429') || msg.includes("RESOURCE_EXHAUSTED")) {
    const isDaily = msg.includes("PerDay") || msg.includes("free_tier") || msg.includes("limit: 0");
    modelCooldownUntil.set(model, Date.now() + (isDaily ? 30 * 60_000 : 20_000));
    return true;
  }
  if (
    status === 404 ||
    status === 403 ||
    msg.includes('"code":404') ||
    msg.includes('"code":403') ||
    msg.includes("NOT_FOUND") ||
    msg.includes("PERMISSION_DENIED")
  ) {
    modelCooldownUntil.set(model, Date.now() + 60 * 60_000);
    return true;
  }
  if (
    msg.includes("fetch failed") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT") ||
    msg.includes("timed out") ||
    msg.includes("AbortError")
  ) {
    return true;
  }
  return false;
}

function isRateLimitError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 429 ||
    msg.includes('"code":429') ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    /429|Too Many Requests/i.test(msg)
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function runWithModelFailover<T>(
  preferredModel: string | null,
  invoke: (model: string) => Promise<T>,
  opts?: { candidates?: string[]; baseDelayMs?: number },
): Promise<{ model: string; result: T }> {
  let candidates: string[];
  if (opts?.candidates) {
    const valid: string[] = [];
    const rejected: string[] = [];
    for (const raw of opts.candidates) {
      const check = validateGeminiModel(raw);
      if (check.valid && check.normalized) {
        if (!valid.includes(check.normalized)) valid.push(check.normalized);
      } else {
        rejected.push(`${raw} (${check.reason ?? "unapproved"})`);
      }
    }
    if (!valid.length) {
      throw new Error(
        `No approved Gemini models in failover candidate list. Rejected: ${rejected.join(", ") || "none"}`,
      );
    }
    candidates = valid;
  } else {
    candidates = getCandidateModels(preferredModel);
  }
  const baseDelayMs = opts?.baseDelayMs ?? 500;
  let lastErr: unknown;

  // Pass 1: try each candidate model (with 1 fast retry on transient spikes);
  // if all models hit high-demand/503, wait briefly and do Pass 2 across all candidates.
  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) {
      const passDelay = baseDelayMs * 2 + Math.floor(Math.random() * Math.max(50, baseDelayMs));
      await new Promise((r) => setTimeout(r, passDelay));
    }
    let sawRetryable = false;

    for (const model of candidates) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = await invoke(model);
          lastHealthyModel = model;
          modelCooldownUntil.delete(model);
          return { model, result };
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isDailyQuota = msg.includes("PerDay") || msg.includes("limit: 0");
          const isTransientNetwork =
            msg.includes("fetch failed") ||
            msg.includes("ECONNRESET") ||
            msg.includes("ETIMEDOUT");
          const isTransientSpike =
            (isRateLimitError(err) && !isDailyQuota) ||
            isHighDemandError(err) ||
            isTransientNetwork;

          if (isTransientSpike) {
            sawRetryable = true;
          }

          // Retry once on the same model for transient spikes before failing over to next model
          if (attempt === 0 && isTransientSpike && pass === 0) {
            const jitterMs =
              baseDelayMs + Math.floor(Math.random() * Math.max(50, Math.round(baseDelayMs * 0.7)));
            await new Promise((r) => setTimeout(r, jitterMs));
            continue;
          }

          const shouldFailover = classifyAndCooldownModel(model, err);
          if (!shouldFailover) {
            throw err;
          }
          const status = (err as { status?: number })?.status ?? "unavailable";
          console.warn(`[gemini] model ${model} returned ${status} (pass ${pass + 1}) — failing over`);
          break;
        }
      }
    }

    if (!sawRetryable) break;
  }

  if (isRateLimitError(lastErr)) {
    throw new Error(
      "AI assistant is temporarily busy due to upstream rate limits. Please wait a few seconds and retry.",
    );
  }
  if (isHighDemandError(lastErr)) {
    throw new Error(
      "AI model servers are experiencing brief high demand right now. Please tap retry in a few seconds — all your market data and charts remain live.",
    );
  }
  throw lastErr instanceof Error ? lastErr : new Error("All Gemini models failed");
}

function toGeminiType(rawType?: string): Type {
  switch ((rawType ?? "").toLowerCase()) {
    case "string":
      return Type.STRING;
    case "number":
      return Type.NUMBER;
    case "integer":
      return Type.INTEGER;
    case "boolean":
      return Type.BOOLEAN;
    case "array":
      return Type.ARRAY;
    case "object":
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

interface RawJsonSchema {
  type?: string;
  description?: string;
  enum?: unknown[];
  items?: RawJsonSchema;
  properties?: Record<string, unknown>;
  required?: string[];
}

function toGeminiSchema(node: RawJsonSchema): Schema {
  const schema: Schema = {
    type: toGeminiType(node?.type),
  };
  if (node?.description) {
    schema.description = String(node.description);
  }
  if (Array.isArray(node?.enum)) {
    schema.enum = node.enum.map(String);
  }
  if (node?.type === "array" && node?.items) {
    schema.items = toGeminiSchema(node.items);
  }
  if (node?.type === "object" && node?.properties) {
    const props: Record<string, Schema> = {};
    for (const [k, v] of Object.entries(node.properties)) {
      props[k] = toGeminiSchema(v as RawJsonSchema);
    }
    schema.properties = props;
    if (Array.isArray(node.required) && node.required.length > 0) {
      schema.required = node.required;
    }
  }
  return schema;
}

interface RawToolSchema {
  type?: string;
  function?: {
    name?: string;
    description?: string;
    parameters?: RawJsonSchema;
  };
}

function convertTools(tools: RawToolSchema[]): FunctionDeclaration[] {
  const decls: FunctionDeclaration[] = [];
  for (const tool of tools) {
    const fn = tool?.function;
    if (!fn?.name) continue;
    const props = fn.parameters?.properties ?? {};
    const hasProps = Object.keys(props).length > 0;
    decls.push({
      name: String(fn.name),
      description: String(fn.description ?? ""),
      ...(hasProps && fn.parameters ? { parameters: toGeminiSchema(fn.parameters) } : {}),
    });
  }
  return decls;
}

function safeParseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return {};
  }
}

function findPreferredModelForMessages(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const tc = messages[i]?.tool_calls;
    if (tc && tc.length > 0) {
      const preserved = rawContentByToolCalls.get(tc);
      if (preserved?.model) return preserved.model;
    }
  }
  return null;
}

function resolveThinkingConfig(model: string, level: "low" | "medium") {
  if (model.startsWith("gemini-4")) {
    return {
      thinkingConfig: {
        thinkingLevel: level === "medium" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
      },
    };
  }
  if (model.startsWith("gemini-3")) {
    return {
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
    };
  }
  return {};
}

function buildContents(
  messages: ChatMessage[],
): { systemInstruction?: string; contents: Content[] } {
  const systemParts: string[] = [];
  const rawContents: Content[] = [];

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "system") {
      if (m.content) systemParts.push(m.content);
      continue;
    }

    if (m.role === "user") {
      const userParts: Part[] = [];
      if (Array.isArray(m.images)) {
        for (const img of m.images) {
          if (img?.mimeType && img?.data) {
            userParts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.data,
              },
            });
          }
        }
      }
      userParts.push({ text: m.content ?? "" });
      rawContents.push({
        role: "user",
        parts: userParts,
      });
      continue;
    }

    if (m.role === "assistant") {
      if (m.tool_calls && m.tool_calls.length > 0) {
        const preserved = rawContentByToolCalls.get(m.tool_calls);
        if (preserved?.content) {
          rawContents.push(preserved.content);
          continue;
        }
        const parts: Part[] = [];
        if (m.content) parts.push({ text: m.content });
        m.tool_calls.forEach((call, idx) => {
          parts.push({
            functionCall: {
              id: call.id,
              name: call.function.name,
              args: safeParseJsonObject(call.function.arguments),
            },
            ...(idx === 0 ? { thoughtSignature: "skip_thought_signature_validator" } : {}),
          } as Part);
        });
        rawContents.push({ role: "model", parts });
      } else {
        rawContents.push({
          role: "model",
          parts: [{ text: m.content ?? "" }],
        });
      }
      continue;
    }

    if (m.role === "tool") {
      const toolParts: Part[] = [];
      let j = i;
      while (j < messages.length && messages[j].role === "tool") {
        const tm = messages[j];
        let responseObj: Record<string, unknown>;
        try {
          const parsed = JSON.parse(tm.content || "{}");
          responseObj =
            parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : { result: parsed };
        } catch {
          responseObj = { result: String(tm.content ?? "") };
        }
        toolParts.push({
          functionResponse: {
            id: tm.tool_call_id,
            name: tm.name ?? "tool",
            response: responseObj,
          },
        });
        j++;
      }
      i = j - 1;
      rawContents.push({ role: "user", parts: toolParts });
    }
  }

  const contents: Content[] = [];
  for (const turn of rawContents) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts = [...(prev.parts ?? []), ...(turn.parts ?? [])];
    } else {
      contents.push({ role: turn.role, parts: [...(turn.parts ?? [])] });
    }
  }

  const systemInstruction = systemParts.length > 0 ? systemParts.join("\n\n") : undefined;
  return { systemInstruction, contents };
}

export async function geminiChatCompletion(
  messages: ChatMessage[],
  tools: RawToolSchema[] = [],
  options: ChatCompletionOptions = {},
): Promise<ChatCompletionResult> {
  const ai = getClient();
  const functionDeclarations = convertTools(tools);
  const preferredModel = findPreferredModelForMessages(messages);
  const thinkingLevel = options.thinkingLevel ?? "low";
  const taskTier = options.taskTier ?? (thinkingLevel === "medium" ? "deep_research" : "standard");
  const candidateModels = getCandidateModels(preferredModel, taskTier);
  const timeoutMs = options.timeoutMs ?? 32_000;

  // Use streaming when caller supplies onDelta so final answers appear incrementally in real time.
  if (options.onDelta) {
    const { model: usedModel, result } = await runWithModelFailover(
      preferredModel,
      async (model) => {
      const { systemInstruction, contents } = buildContents(messages);
      const stream = await withTimeout(
        ai.models.generateContentStream({
          model,
          contents,
          config: {
            ...(systemInstruction ? { systemInstruction } : {}),
            ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
            ...resolveThinkingConfig(model, thinkingLevel),
          },
        }),
        timeoutMs,
        `Gemini stream (${model})`,
      );

      let textAcc = "";
      const allParts: Part[] = [];
      const collectedCalls: ToolCallResult[] = [];
      let callIdx = 0;

      const consume = (async () => {
        for await (const chunk of stream) {
          const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
          for (const p of chunkParts) {
            allParts.push(p);
            if (typeof p.text === "string" && !(p as { thought?: boolean }).thought) {
              if (p.text.length > 0) {
                textAcc += p.text;
                // Only stream text to the UI if this turn has not turned into a function-call turn
                if (collectedCalls.length === 0) {
                  options.onDelta?.(p.text);
                }
              }
            }
          }
          const rawCalls = chunk.functionCalls ?? [];
          for (const fc of rawCalls) {
            collectedCalls.push({
              id: fc.id || `call_${callIdx++}_${Date.now()}`,
              type: "function",
              function: {
                name: String(fc.name ?? ""),
                arguments: JSON.stringify(fc.args ?? {}),
              },
            });
          }
        }
        return { textAcc, allParts, collectedCalls };
      })();

      return withTimeout(consume, timeoutMs, `Gemini response (${model})`);
    }, { candidates: candidateModels });

    if (result.collectedCalls.length > 0 && result.allParts.length > 0) {
      rawContentByToolCalls.set(result.collectedCalls, {
        model: usedModel,
        content: { role: "model", parts: result.allParts },
      });
    }

    return {
      choices: [
        {
          message: {
            content: result.textAcc.trim() ? result.textAcc : null,
            tool_calls: result.collectedCalls,
          },
        },
      ],
    };
  }

  const { model: usedModel, result: response } = await runWithModelFailover(
    preferredModel,
    (model) => {
      const { systemInstruction, contents } = buildContents(messages);
      return withTimeout(
        ai.models.generateContent({
          model,
          contents,
          config: {
            ...(systemInstruction ? { systemInstruction } : {}),
            ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
            ...resolveThinkingConfig(model, thinkingLevel),
          },
        }),
        timeoutMs,
        `Gemini completion (${model})`,
      );
    },
    { candidates: candidateModels },
  );

  const candidateContent = response.candidates?.[0]?.content;
  const parts = candidateContent?.parts ?? [];
  const textContent =
    parts
      .filter((p) => typeof p.text === "string" && !(p as { thought?: boolean }).thought)
      .map((p) => p.text as string)
      .join("") || null;

  const rawCalls = response.functionCalls ?? [];
  const toolCalls: ToolCallResult[] = rawCalls.map((fc, idx) => ({
    id: fc.id || `call_${idx}_${Date.now()}`,
    type: "function",
    function: {
      name: String(fc.name ?? ""),
      arguments: JSON.stringify(fc.args ?? {}),
    },
  }));

  if (toolCalls.length > 0 && candidateContent) {
    rawContentByToolCalls.set(toolCalls, { model: usedModel, content: candidateContent });
  }

  return {
    choices: [
      {
        message: {
          content: textContent,
          tool_calls: toolCalls,
        },
      },
    ],
  };
}

function decodeHtmlAndXml(raw: string): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const decoded = unwrapped
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return decoded.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function unwrapSearchUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes("bing.com") && u.searchParams.has("url")) {
      return u.searchParams.get("url") || rawUrl;
    }
    if (u.hostname.includes("duckduckgo.com") && u.searchParams.has("uddg")) {
      return u.searchParams.get("uddg") || rawUrl;
    }
  } catch {
    // keep rawUrl
  }
  return rawUrl;
}

function parseRssSearchHits(xml: string, defaultSource: string, limit: number): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  const rx = /<item>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(xml)) && hits.length < limit) {
    const block = match[1];
    const title = decodeHtmlAndXml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
    const rawUrl = decodeHtmlAndXml(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "");
    const url = unwrapSearchUrl(rawUrl);
    const desc = decodeHtmlAndXml(block.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? "");
    const published = decodeHtmlAndXml(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "");
    const source = decodeHtmlAndXml(
      block.match(/<(?:News:)?[Ss]ource[^>]*>([\s\S]*?)<\/(?:News:)?[Ss]ource>/)?.[1] ??
        defaultSource,
    );
    if (!title || !url) continue;
    hits.push({
      title,
      url,
      snippet: (desc && desc !== title ? desc : title).slice(0, 600),
      source: source || defaultSource,
      ...(published ? { published } : {}),
    });
  }
  return hits;
}

async function fallbackLiveWebSearch(query: string, limit: number): Promise<WebSearchHit[]> {
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

  const [bingRes, gnewsRes] = await Promise.allSettled([
    fetch(`https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`, {
      headers: { "User-Agent": ua },
      signal: AbortSignal.timeout(5_000),
    }).then((r) => (r.ok ? r.text() : "")),
    fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      {
        headers: { "User-Agent": ua },
        signal: AbortSignal.timeout(5_000),
      },
    ).then((r) => (r.ok ? r.text() : "")),
  ]);

  const combined: WebSearchHit[] = [];
  if (bingRes.status === "fulfilled" && bingRes.value) {
    combined.push(...parseRssSearchHits(bingRes.value, "Bing News", limit));
  }
  if (gnewsRes.status === "fulfilled" && gnewsRes.value) {
    combined.push(...parseRssSearchHits(gnewsRes.value, "Google News", limit));
  }

  const seen = new Set<string>();
  const deduped: WebSearchHit[] = [];
  for (const hit of combined) {
    const key = hit.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(hit);
    if (deduped.length >= limit) break;
  }

  return deduped;
}

export async function geminiWebSearch(query: string, num = 8): Promise<WebSearchHit[]> {
  const limit = Math.max(1, Math.min(num, 10));
  const key = `${query.trim().toLowerCase()}|${limit}`;
  const existing = inflightWebSearch.get(key);
  if (existing) return existing;

  const work = (async () => {
    if (Date.now() > searchGroundingCooldownUntil && process.env.GEMINI_API_KEY?.trim()) {
      try {
        const ai = getClient();
        const envModelCheck = validateGeminiModel(process.env.GEMINI_MODEL?.trim());
        const searchModel =
          (envModelCheck.valid && envModelCheck.normalized) ||
          lastHealthyModel ||
          selectModelsForTask("standard")[0];
        const response = await withTimeout(
          ai.models.generateContent({
            model: searchModel,
            contents: `Search the web for current news, data, and analysis on: ${query}. Provide concise factual findings with dates and sources.`,
            config: {
              tools: [{ googleSearch: {} }],
              ...resolveThinkingConfig(searchModel, "low"),
            },
          }),
          7_000,
          "Gemini web search",
        );

        const meta = response.candidates?.[0]?.groundingMetadata;
        const chunks = Array.isArray(meta?.groundingChunks) ? meta.groundingChunks : [];
        const supports = Array.isArray(meta?.groundingSupports) ? meta.groundingSupports : [];

        const snippetsByChunk = new Map<number, string[]>();
        for (const sup of supports) {
          const segText = sup?.segment?.text;
          const indices = sup?.groundingChunkIndices;
          if (!segText || !Array.isArray(indices)) continue;
          for (const idx of indices) {
            const list = snippetsByChunk.get(idx) ?? [];
            list.push(segText);
            snippetsByChunk.set(idx, list);
          }
        }

        const seen = new Set<string>();
        const hits: WebSearchHit[] = [];

        for (let i = 0; i < chunks.length; i++) {
          const web = chunks[i]?.web;
          const url = web?.uri ? String(web.uri).trim() : "";
          const title = web?.title ? String(web.title).trim() : "";
          if (!url || !title || seen.has(url)) continue;
          seen.add(url);

          let source: string | undefined;
          try {
            const host = new URL(url).hostname.replace(/^www\./, "");
            if (host && !host.includes("vertexaisearch")) {
              source = host;
            }
          } catch {
            // ignore invalid URL
          }

          const matchedSnippets = snippetsByChunk.get(i);
          const snippet = matchedSnippets?.length
            ? matchedSnippets.join(" ").slice(0, 600)
            : (response.text ?? title).slice(0, 400);

          hits.push({
            title,
            url,
            snippet,
            ...(source ? { source } : {}),
          });

          if (hits.length >= limit) break;
        }

        if (hits.length > 0) {
          return hits;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
          searchGroundingCooldownUntil = Date.now() + 30 * 60_000;
        }
        console.warn("[search] Gemini search grounding unavailable, using live news search");
      }
    }

    return fallbackLiveWebSearch(query, limit);
  })().finally(() => {
    inflightWebSearch.delete(key);
  });

  inflightWebSearch.set(key, work);
  return work;
}

export async function geminiAnalyzeImage(dataUrl: string, prompt: string): Promise<string> {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif))(?:;[^,;]+)*;base64,([\s\S]+)$/i.exec(
    String(dataUrl ?? "").trim(),
  );
  if (!match) {
    throw new Error("Unsupported image: use PNG, JPEG, WebP, or GIF");
  }
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const data = match[2].replace(/\s+/g, "");
  const ai = getClient();

  const { result: response } = await runWithModelFailover(null, (model) =>
    withTimeout(
      ai.models.generateContent({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          ...resolveThinkingConfig(model, "medium"),
        },
      }),
      30_000,
      `Gemini vision (${model})`,
    ),
  );

  const content = response.text?.trim();
  if (!content) {
    throw new Error("vision model returned no content");
  }
  return content;
}

export interface GeminiModelDiagnosticItem {
  model: string;
  tiers: GeminiTaskTier[];
  approved: boolean;
  status: "available" | "quota_limited" | "unavailable" | "not_configured" | "error";
  latencyMs: number | null;
  statusCode: number | null;
  detail: string;
}

export interface GeminiModelDiagnosticsReport {
  checkedAt: string;
  apiKeyConfigured: boolean;
  liveProbeExecuted: boolean;
  models: GeminiModelDiagnosticItem[];
  rejectedConfiguredModels: Array<{ envVar: string; value: string; reason: string }>;
}

export function sanitizeDiagnosticError(raw: unknown, secretKey?: string | null): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? "unknown error");
  if (secretKey && secretKey.trim().length >= 6) {
    msg = msg.split(secretKey.trim()).join("[REDACTED]");
  }
  msg = msg
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");
  return msg.slice(0, 260);
}

/**
 * Live model availability diagnostic that tests actual API access to each configured
 * approved Gemini model without ever exposing GEMINI_API_KEY or secret credentials.
 */
export async function diagnoseConfiguredGeminiModels(opts?: {
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  probe?: (
    model: string,
  ) => Promise<{ ok: boolean; statusCode?: number; detail?: string; error?: string }>;
}): Promise<GeminiModelDiagnosticsReport> {
  const env = opts?.env ?? process.env;
  const apiKey = env.GEMINI_API_KEY?.trim() ?? "";
  const apiKeyConfigured = apiKey.length > 0;
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const cfg = resolveAgentModelConfig(env);

  const tierMap = new Map<string, Set<GeminiTaskTier>>();
  const addTier = (tier: GeminiTaskTier, list: string[]) => {
    for (const m of list) {
      const set = tierMap.get(m) ?? new Set<GeminiTaskTier>();
      set.add(tier);
      tierMap.set(m, set);
    }
  };
  addTier("fast", cfg.fast);
  addTier("standard", cfg.standard);
  addTier("deep_research", cfg.deep_research);

  const uniqueModels = [...tierMap.keys()];
  const checkedAt = new Date().toISOString();

  if (!apiKeyConfigured && !opts?.probe) {
    return {
      checkedAt,
      apiKeyConfigured: false,
      liveProbeExecuted: false,
      models: uniqueModels.map((model) => ({
        model,
        tiers: [...(tierMap.get(model) ?? [])],
        approved: validateGeminiModel(model).valid,
        status: "not_configured",
        latencyMs: null,
        statusCode: null,
        detail: "GEMINI_API_KEY is not configured in environment.",
      })),
      rejectedConfiguredModels: cfg.rejectedConfiguredModels,
    };
  }

  const ai = !opts?.probe
    ? new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      })
    : null;

  const models: GeminiModelDiagnosticItem[] = await Promise.all(
    uniqueModels.map(async (model): Promise<GeminiModelDiagnosticItem> => {
      const tiers = [...(tierMap.get(model) ?? [])];
      const check = validateGeminiModel(model);
      if (!check.valid) {
        return {
          model,
          tiers,
          approved: false,
          status: "unavailable",
          latencyMs: 0,
          statusCode: null,
          detail: check.reason ?? "Model rejected by allowlist",
        };
      }

      const t0 = Date.now();
      try {
        if (opts?.probe) {
          const r = await withTimeout(opts.probe(model), timeoutMs, `Model probe (${model})`);
          const latencyMs = Date.now() - t0;
          if (r.ok) {
            return {
              model,
              tiers,
              approved: true,
              status: "available",
              latencyMs,
              statusCode: r.statusCode ?? 200,
              detail: sanitizeDiagnosticError(r.detail ?? "Model responded cleanly.", apiKey),
            };
          }
          const code = r.statusCode ?? null;
          const status: GeminiModelDiagnosticItem["status"] =
            code === 429
              ? "quota_limited"
              : code === 404 || code === 403 || code === 503
                ? "unavailable"
                : "error";
          return {
            model,
            tiers,
            approved: true,
            status,
            latencyMs,
            statusCode: code,
            detail: sanitizeDiagnosticError(r.error ?? r.detail ?? "Probe returned non-ok status.", apiKey),
          };
        }

        const resp = await withTimeout(
          (ai as GoogleGenAI).models.generateContent({
            model,
            contents: "Reply with OK.",
            config: {
              maxOutputTokens: 8,
              ...resolveThinkingConfig(model, "low"),
            },
          }),
          timeoutMs,
          `Gemini diagnostic (${model})`,
        );
        const latencyMs = Date.now() - t0;
        const okText = (resp.text ?? "").trim();
        return {
          model,
          tiers,
          approved: true,
          status: "available",
          latencyMs,
          statusCode: 200,
          detail: okText ? `Live API access verified (${latencyMs}ms).` : `Live API responded (${latencyMs}ms).`,
        };
      } catch (err) {
        const latencyMs = Date.now() - t0;
        const statusCode =
          typeof (err as { status?: number })?.status === "number"
            ? ((err as { status?: number }).status as number)
            : null;
        const status: GeminiModelDiagnosticItem["status"] = isRateLimitError(err)
          ? "quota_limited"
          : statusCode === 404 || statusCode === 403 || isHighDemandError(err)
            ? "unavailable"
            : "error";
        return {
          model,
          tiers,
          approved: true,
          status,
          latencyMs,
          statusCode,
          detail: sanitizeDiagnosticError(err, apiKey),
        };
      }
    }),
  );

  return {
    checkedAt,
    apiKeyConfigured: apiKeyConfigured || Boolean(opts?.probe),
    liveProbeExecuted: true,
    models,
    rejectedConfiguredModels: cfg.rejectedConfiguredModels,
  };
}
