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

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  source?: string;
  published?: string;
}

const DEFAULT_MODEL_POOL = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash",
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
];

const modelCooldownUntil = new Map<string, number>();
let lastHealthyModel: string | null = null;
let searchGroundingCooldownUntil = 0;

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

function getCandidateModels(preferredModel?: string | null): string[] {
  const envModel = process.env.GEMINI_MODEL?.trim();
  const ordered: string[] = [];
  const pushUnique = (m?: string | null) => {
    if (m && !ordered.includes(m)) ordered.push(m);
  };

  pushUnique(preferredModel);
  pushUnique(envModel);
  pushUnique(lastHealthyModel);
  for (const m of DEFAULT_MODEL_POOL) {
    pushUnique(m);
  }

  const now = Date.now();
  const ready = ordered.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  return ready.length > 0 ? ready : ordered;
}

function classifyAndCooldownModel(model: string, err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);

  if (status === 503 || msg.includes('"code":503') || msg.includes("UNAVAILABLE")) {
    modelCooldownUntil.set(model, Date.now() + 3 * 60_000);
    return true;
  }
  if (status === 429 || msg.includes('"code":429') || msg.includes("RESOURCE_EXHAUSTED")) {
    const isDaily = msg.includes("PerDay") || msg.includes("free_tier") || msg.includes("limit: 0");
    modelCooldownUntil.set(model, Date.now() + (isDaily ? 30 * 60_000 : 30_000));
    return true;
  }
  if (status === 404 || msg.includes('"code":404') || msg.includes("NOT_FOUND")) {
    modelCooldownUntil.set(model, Date.now() + 60 * 60_000);
    return true;
  }
  if (msg.includes("fetch failed") || msg.includes("ECONNRESET") || msg.includes("ETIMEDOUT")) {
    return true;
  }
  return false;
}

function isRateLimitError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return status === 429 || msg.includes('"code":429') || msg.includes("RESOURCE_EXHAUSTED") || /429|Too Many Requests/i.test(msg);
}

async function runWithModelFailover<T>(
  preferredModel: string | null,
  invoke: (model: string) => Promise<T>,
): Promise<{ model: string; result: T }> {
  const candidates = getCandidateModels(preferredModel);
  let lastErr: unknown;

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
        const isTransient429 =
          attempt === 0 &&
          isRateLimitError(err) &&
          !msg.includes("PerDay") &&
          !msg.includes("limit: 0");
        if (isTransient429) {
          const jitterMs = 450 + Math.floor(Math.random() * 400);
          await new Promise((r) => setTimeout(r, jitterMs));
          continue;
        }
        const shouldFailover = classifyAndCooldownModel(model, err);
        if (!shouldFailover) {
          throw err;
        }
        const status = (err as { status?: number })?.status ?? "unavailable";
        console.warn(`[gemini] model ${model} returned ${status} — failing over`);
        break;
      }
    }
  }

  if (isRateLimitError(lastErr)) {
    throw new Error(
      "AI assistant is temporarily busy due to upstream rate limits. Please wait a few seconds and retry.",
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
): Promise<ChatCompletionResult> {
  const ai = getClient();
  const functionDeclarations = convertTools(tools);
  const preferredModel = findPreferredModelForMessages(messages);

  const { model: usedModel, result: response } = await runWithModelFailover(
    preferredModel,
    (model) => {
      const { systemInstruction, contents } = buildContents(messages);
      const supportsThinkingLevel = model.startsWith("gemini-4") || model.startsWith("gemini-3");
      return ai.models.generateContent({
        model,
        contents,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
          ...(supportsThinkingLevel ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        },
      });
    },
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
      signal: AbortSignal.timeout(8000),
    }).then((r) => (r.ok ? r.text() : "")),
    fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      {
        headers: { "User-Agent": ua },
        signal: AbortSignal.timeout(8000),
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

  if (Date.now() > searchGroundingCooldownUntil && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const ai = getClient();
      const searchModel = process.env.GEMINI_MODEL?.trim() || lastHealthyModel || "gemini-3.5-flash";
      const response = await ai.models.generateContent({
        model: searchModel,
        contents: `Search the web for current news, data, and analysis on: ${query}. Provide concise factual findings with dates and sources.`,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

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

  const { result: response } = await runWithModelFailover(null, (model) => {
    const supportsThinkingLevel = model.startsWith("gemini-4") || model.startsWith("gemini-3");
    return ai.models.generateContent({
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
      ...(supportsThinkingLevel
        ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } }
        : {}),
    });
  });

  const content = response.text?.trim();
  if (!content) {
    throw new Error("vision model returned no content");
  }
  return content;
}
