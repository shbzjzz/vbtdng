import { geminiChatCompletion, geminiWebSearch, geminiAnalyzeImage } from "./server/gemini.ts";
import { PostgresD1Shim } from "./server/postgres-db.ts";
var __defProp = Object.defineProperty;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};
var __esm = (fn, res) => () => (fn && (res = fn(fn = 0)), res);

// src/lib/market/detect.ts
function isCryptoPair(raw2) {
  const s = raw2.toUpperCase();
  if (s.includes("-")) {
    const [base, quote] = s.split("-");
    return base.length >= 2 && CRYPTO_QUOTES.includes(quote);
  }
  for (const q of ["USDT", "USDC", "BUSD"]) {
    if (s.endsWith(q) && s.length > q.length + 1)
      return true;
  }
  if (CRYPTO_BASES.includes(s))
    return true;
  return false;
}
function detectMarket(rawInput) {
  const raw2 = rawInput.trim();
  const upper = raw2.toUpperCase();
  if (isCryptoPair(upper)) {
    const canonical = upper.includes("-") ? upper : denormalizeCrypto(upper);
    return { market: "crypto", canonical, name: raw2 };
  }
  if (/^[A-Z]{6}=X$/i.test(upper))
    return { market: "forex", canonical: upper, name: raw2 };
  if (/^[A-Z]{6}$/.test(upper) && FIAT.includes(upper.slice(0, 3)) && FIAT.includes(upper.slice(3, 6))) {
    return { market: "forex", canonical: `${upper}=X`, name: raw2 };
  }
  if (/^\d{6}$/.test(raw2))
    return { market: "a_share", canonical: raw2, name: raw2 };
  if (/^\d{6}\.(SS|SZ)$/i.test(upper))
    return { market: "a_share", canonical: upper.slice(0, 6), name: raw2 };
  if (/^\d{1,5}\.HK$/i.test(upper))
    return { market: "hk", canonical: padHK(upper.slice(0, -3)), name: raw2 };
  if (/^HK\.?\d{1,5}$/i.test(upper)) {
    const digits = upper.replace(/^HK\.?/, "");
    return { market: "hk", canonical: padHK(digits), name: raw2 };
  }
  if (/^\d{4,5}$/.test(raw2))
    return { market: "hk", canonical: padHK(raw2), name: raw2 };
  const globalSuffix = /\.(L|T|TW|TWO|NS|BO|AX|SS|SZ|TO|VN|SI|KS|KQ|BA|MX|AR|NZ|BR)$/i;
  if (globalSuffix.test(upper) && !/\.(SS|SZ)$/i.test(upper))
    return { market: "global", canonical: upper, name: raw2 };
  if (/\.(SS|SZ)$/i.test(upper))
    return { market: "a_share", canonical: upper.slice(0, 6), name: raw2 };
  return { market: "us", canonical: upper, name: raw2 };
}
function padHK(digits) {
  return digits.padStart(5, "0");
}
function denormalizeCrypto(concat) {
  for (const q of ["USDT", "USDC", "BUSD", "USD"]) {
    if (concat.endsWith(q))
      return `${concat.slice(0, -q.length)}-${q}`;
  }
  return `${concat}-USDT`;
}
function toYahooSymbol(market, canonical) {
  switch (market) {
    case "a_share":
      return canonical.startsWith("6") || canonical.startsWith("9") ? `${canonical}.SS` : `${canonical}.SZ`;
    case "hk":
      return `${String(parseInt(canonical, 10)).padStart(4, "0")}.HK`;
    case "crypto":
      return canonical.replace("-USDT", "-USD").replace("-USDC", "-USD").replace("-BUSD", "-USD");
    default:
      return canonical;
  }
}
function toTencentSymbol(market, canonical) {
  if (market === "a_share") {
    const prefix = canonical.startsWith("6") || canonical.startsWith("9") ? "sh" : "sz";
    return `${prefix}${canonical}`;
  }
  if (market === "hk")
    return `hk${canonical}`;
  if (market === "us")
    return `us${canonical}`;
  return null;
}
function toEastmoneySecid(market, canonical) {
  if (market === "a_share") {
    const prefix = canonical.startsWith("6") || canonical.startsWith("9") ? "1" : "0";
    return `${prefix}.${canonical}`;
  }
  if (market === "hk")
    return `116.${canonical}`;
  return null;
}
function toBinanceSymbol(market, canonical) {
  if (market === "crypto")
    return canonical.replace("-", "");
  return null;
}
function toCoinbasePair(market, canonical) {
  if (market !== "crypto")
    return null;
  const base = canonical.split("-")[0];
  return `${base}-USD`;
}
function toCoinGeckoId(market, canonical) {
  if (market !== "crypto")
    return null;
  return COINGECKO_IDS[canonical.split("-")[0]] ?? null;
}
function toKrakenPair(market, canonical) {
  if (market !== "forex")
    return null;
  const pair = canonical.replace("=X", "");
  return pair;
}
function toBitstampPair(market, canonical) {
  if (market !== "crypto")
    return null;
  const base = canonical.split("-")[0].toLowerCase();
  return ["btc", "eth", "sol", "xrp", "ltc", "bch"].includes(base) ? `${base}usd` : null;
}
var CRYPTO_QUOTES, CRYPTO_BASES, FIAT, COINGECKO_IDS;
var init_detect = __esm(() => {
  CRYPTO_QUOTES = ["USDT", "USDC", "USD", "BUSD", "EUR"];
  CRYPTO_BASES = [
    "BTC",
    "ETH",
    "SOL",
    "BNB",
    "XRP",
    "DOGE",
    "ADA",
    "AVAX",
    "LINK",
    "DOT",
    "LTC",
    "TRX",
    "TON",
    "ATOM",
    "UNI",
    "ETC",
    "BCH",
    "XLM",
    "HBAR",
    "NEAR",
    "SUI",
    "APT",
    "ARB",
    "OP",
    "INJ",
    "FIL",
    "MATIC",
    "PEPE",
    "SHIB"
  ];
  FIAT = [
    "USD",
    "EUR",
    "GBP",
    "JPY",
    "CHF",
    "AUD",
    "NZD",
    "CAD",
    "SGD",
    "HKD",
    "NOK",
    "SEK",
    "DKK",
    "PLN",
    "CZK",
    "ZAR",
    "MXN",
    "TRY",
    "KRW",
    "INR",
    "CNY",
    "CNH",
    "BRL",
    "TWD",
    "THB",
    "ILS",
    "HUF",
    "RUB",
    "CLP",
    "PHP"
  ];
  COINGECKO_IDS = {
    BTC: "bitcoin",
    ETH: "ethereum",
    SOL: "solana",
    BNB: "binancecoin",
    XRP: "ripple",
    DOGE: "dogecoin",
    ADA: "cardano",
    AVAX: "avalanche-2",
    LINK: "chainlink",
    DOT: "polkadot",
    LTC: "litecoin",
    TRX: "tron",
    TON: "the-open-network",
    ATOM: "cosmos",
    UNI: "uniswap",
    ETC: "ethereum-classic",
    BCH: "bitcoin-cash",
    XLM: "stellar",
    HBAR: "hedera-hashgraph",
    NEAR: "near",
    SUI: "sui",
    APT: "aptos",
    ARB: "arbitrum",
    OP: "optimism",
    INJ: "injective-protocol",
    FIL: "filecoin",
    MATIC: "matic-network",
    PEPE: "pepe",
    SHIB: "shiba-inu"
  };
});

// src/lib/market/http.ts
async function request(url, init, accept = "application/json, text/plain, */*") {
  const { timeoutMs = 12000, ...rest } = init ?? {};
  const ctrl = new AbortController;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...rest,
      signal: ctrl.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: accept,
        ...rest.headers ?? {}
      },
      cache: "no-store"
    });
    if (!res.ok) {
      let body = "";
      try {
        body = await res.text();
      } catch {
        body = "";
      }
      throw new HttpError(res.status, body);
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}
async function fetchJson(url, init) {
  const res = await request(url, init);
  const text = await res.text();
  return JSON.parse(text);
}
async function fetchText(url, init) {
  const res = await request(url, init, "text/csv, text/plain, */*");
  return await res.text();
}
var DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", HttpError, isRateLimited = (err) => err instanceof HttpError && (err.status === 429 || err.status === 503);
var init_http = __esm(() => {
  HttpError = class HttpError extends Error {
    status;
    constructor(status, body = "") {
      super(`HTTP ${status}${body ? ` ${body.slice(0, 80)}` : ""}`);
      this.status = status;
    }
  };
});

// src/lib/market/search.ts
var exports_search = {};
__export(exports_search, {
  searchSymbols: () => searchSymbols
});
function parseSmartbox(raw2) {
  const out = [];
  const re = /v_hint="([^"]*)"/g;
  let m;
  while ((m = re.exec(raw2)) !== null) {
    const parts = m[1].split("~");
    if (parts.length >= 5) {
      const [prefix, code, name, , kind] = parts;
      if (prefix === "sh" || prefix === "sz") {
        out.push({
          symbol: code,
          display: code,
          name,
          exchange: prefix === "sh" ? "SSE" : "SZSE",
          type: kind,
          source: "tencent"
        });
      } else if (prefix === "hk") {
        out.push({ symbol: code, display: code, name, exchange: "HKEX", type: kind, source: "tencent" });
      }
    }
  }
  return out;
}
function normalizeYahooSymbol(symbol) {
  const cn = /^(\d{6})\.SS$/.exec(symbol);
  if (cn)
    return cn[1];
  const cnSz = /^(\d{6})\.SZ$/.exec(symbol);
  if (cnSz)
    return cnSz[1];
  const hk = /^(\d{1,5})\.HK$/.exec(symbol);
  if (hk)
    return hk[1].padStart(5, "0");
  return symbol;
}
async function searchSymbols(query) {
  const q = query.trim();
  if (!q)
    return [];
  const results = [];
  try {
    const raw2 = await fetchText(`https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(q)}&t=all`);
    results.push(...parseSmartbox(raw2));
  } catch {}
  try {
    const data = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`);
    for (const item of data.quotes ?? []) {
      if (!item.symbol)
        continue;
      if (["FUTURE", "OPTION", "MUTUALFUND"].includes(item.quoteType ?? ""))
        continue;
      const canonical = normalizeYahooSymbol(item.symbol);
      const detected = detectMarket(canonical);
      results.push({
        symbol: canonical,
        display: item.symbol,
        name: item.longname ?? item.shortname ?? item.symbol,
        exchange: item.exchDisp,
        type: item.typeDisp,
        source: "yahoo"
      });
    }
  } catch {}
  const seen = new Set;
  return results.filter((r) => {
    if (seen.has(r.symbol))
      return false;
    seen.add(r.symbol);
    return true;
  });
}
var init_search = __esm(() => {
  init_http();
  init_detect();
});

// node_modules/@hono/node-server/dist/constants-BLSFu_RU.mjs
var X_ALREADY_SENT = "x-hono-already-sent";
var init_constants_BLSFu_RU = () => {};

// node_modules/hono/dist/helper/websocket/index.js
var WSContext = class {
  #init;
  constructor(init) {
    this.#init = init;
    this.raw = init.raw;
    this.url = init.url ? new URL(init.url) : null;
    this.protocol = init.protocol ?? null;
  }
  send(source, options) {
    this.#init.send(source, options ?? {});
  }
  raw;
  binaryType = "arraybuffer";
  get readyState() {
    return this.#init.readyState;
  }
  url;
  protocol;
  close(code, reason) {
    this.#init.close(code, reason);
  }
}, defineWebSocketHelper = (handler) => {
  return (...args) => {
    if (typeof args[0] === "function") {
      const [createEvents, options] = args;
      return async function upgradeWebSocket(c, next) {
        const result = await handler(c, await createEvents(c), options);
        if (result)
          return result;
        await next();
      };
    } else {
      const [c, events, options] = args;
      return (async () => {
        const upgraded = await handler(c, events, options);
        if (!upgraded)
          throw new Error("Failed to upgrade WebSocket");
        return upgraded;
      })();
    }
  };
};
var init_websocket = () => {};

// node_modules/@hono/node-server/dist/index.mjs
var exports_dist = {};
__export(exports_dist, {
  upgradeWebSocket: () => upgradeWebSocket,
  serve: () => serve,
  getRequestListener: () => getRequestListener,
  createAdaptorServer: () => createAdaptorServer,
  RequestError: () => RequestError
});
import { STATUS_CODES, ServerResponse, createServer } from "node:http";
import { Http2ServerRequest, constants } from "node:http2";
import { Readable } from "node:stream";
async function readWithoutBlocking(readPromise) {
  return Promise.race([readPromise, Promise.resolve().then(() => Promise.resolve(undefined))]);
}
function writeFromReadableStreamDefaultReader(reader, writable, currentReadPromise) {
  const cancel = (error) => {
    reader.cancel(error).catch(() => {});
  };
  const stream = writable.stream;
  if (writable.destroyed || stream?.closed || stream?.destroyed) {
    cancel();
    return reader.closed;
  }
  writable.on("close", cancel);
  writable.on("error", cancel);
  (currentReadPromise ?? reader.read()).then(flow, handleStreamError);
  return reader.closed.finally(() => {
    writable.off("close", cancel);
    writable.off("error", cancel);
  });
  function handleStreamError(error) {
    if (error)
      writable.destroy(error);
  }
  function onDrain() {
    reader.read().then(flow, handleStreamError);
  }
  function flow({ done, value }) {
    try {
      if (done)
        writable.end();
      else if (!writable.write(value))
        writable.once("drain", onDrain);
      else
        reader.read().then(flow, handleStreamError);
    } catch (e) {
      handleStreamError(e);
    }
  }
}
function writeFromReadableStream(stream, writable) {
  if (stream.locked)
    throw new TypeError("ReadableStream is locked.");
  else if (writable.destroyed) {
    stream.cancel().catch(() => {});
    return;
  }
  return writeFromReadableStreamDefaultReader(stream.getReader(), writable);
}
var RequestError, nonJoinedHeaders, validHeaderName, isHttpWhitespace = (code) => code === 9 || code === 10 || code === 13 || code === 32, normalizeHeaderValue = (value) => {
  if (!isHttpWhitespace(value.charCodeAt(0)) && !isHttpWhitespace(value.charCodeAt(value.length - 1)))
    return value;
  let start = 0;
  let end = value.length;
  while (start < end && isHttpWhitespace(value.charCodeAt(start)))
    start++;
  while (end > start && isHttpWhitespace(value.charCodeAt(end - 1)))
    end--;
  return value.slice(start, end);
}, forbiddenHeaderValue, GlobalHeaders, materializeHeaders = (rawHeaders, HeadersCtor = GlobalHeaders) => {
  const headers = new HeadersCtor;
  for (let i = 0;i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    if (!name.startsWith(":"))
      headers.append(name, rawHeaders[i + 1]);
  }
  return headers;
}, RequestHeaders, newHeadersFromIncoming = (incoming) => globalThis.Headers === GlobalHeaders ? new RequestHeaders(incoming) : materializeHeaders(incoming.rawHeaders, globalThis.Headers), reValidRequestUrl, reDotSegment, reValidHost, validateRequestTarget = (target) => {
  const backslash = target.indexOf("\\");
  if (backslash !== -1) {
    const query = target.indexOf("?");
    if (query === -1 || backslash < query)
      throw new RequestError("Backslash in request path");
  }
}, buildUrl = (scheme, host, incomingUrl) => {
  const url = `${scheme}://${host}${incomingUrl}`;
  if (!reValidHost.test(host)) {
    validateRequestTarget(incomingUrl);
    const urlObj = new URL(url);
    if (urlObj.hostname.length !== host.length && urlObj.hostname !== (host.includes(":") ? host.replace(/:\d+$/, "") : host).toLowerCase())
      throw new RequestError("Invalid host header");
    return urlObj.href;
  } else if (incomingUrl.length === 0)
    return url + "/";
  else {
    if (incomingUrl.charCodeAt(0) !== 47)
      throw new RequestError("Invalid URL");
    if (!reValidRequestUrl.test(incomingUrl) || reDotSegment.test(incomingUrl)) {
      validateRequestTarget(incomingUrl);
      return new URL(url).href;
    }
    return url;
  }
}, toRequestError = (e) => {
  if (e instanceof RequestError)
    return e;
  return new RequestError(e.message, { cause: e });
}, GlobalRequest, Request$1, wrapBodyStream, byteExactEncodings, isByteExactEncoding = (encoding) => encoding === null || byteExactEncodings.has(encoding), bodyBufferedBeforeDisconnectKey, bodyBufferedLengthBeforeDisconnectKey, toBufferChunk = (chunk, encoding) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding ?? "utf8"), isRecoverableDisconnectedIncoming = (incoming) => !(incoming instanceof Http2ServerRequest) && !!incoming.complete && !!incoming.readableAborted && typeof incoming.read === "function" && isByteExactEncoding(incoming.readableEncoding), recordBodyBufferedBeforeDisconnect = (incoming) => {
  if (incoming.readableDidRead || !isRecoverableDisconnectedIncoming(incoming))
    return;
  const incomingWithRecovery = incoming;
  incomingWithRecovery[bodyBufferedLengthBeforeDisconnectKey] ??= incoming.readableLength;
}, readBodyBufferedBeforeDisconnect = (incoming, chunks) => {
  if (incoming.readableDidRead && !chunks || !isRecoverableDisconnectedIncoming(incoming))
    return;
  const incomingWithRecovery = incoming;
  if (incomingWithRecovery[bodyBufferedBeforeDisconnectKey] !== undefined)
    return incomingWithRecovery[bodyBufferedBeforeDisconnectKey];
  let result;
  const errored = incoming.errored;
  if (errored && errored.code !== "ECONNRESET")
    result = errored;
  else if (incomingWithRecovery[bodyBufferedLengthBeforeDisconnectKey] !== undefined && incoming.readableLength !== incomingWithRecovery[bodyBufferedLengthBeforeDisconnectKey])
    result = newBodyUnusableError();
  else {
    const bodyChunks = chunks ?? [];
    let chunk;
    while ((chunk = incoming.read()) !== null)
      bodyChunks.push(toBufferChunk(chunk, incoming.readableEncoding));
    const buffer = bodyChunks.length === 1 ? bodyChunks[0] : Buffer.concat(bodyChunks);
    result = buffer;
    const contentLength = incoming.headers["content-length"];
    if (typeof contentLength === "string" && /^\d+$/.test(contentLength)) {
      const expectedLength = Number(contentLength);
      if (Number.isSafeInteger(expectedLength) && buffer.length !== expectedLength)
        result = newBodyUnusableError();
    }
  }
  incomingWithRecovery[bodyBufferedBeforeDisconnectKey] = result;
  return result;
}, enqueueBufferedBody = (controller, buffered) => {
  if (buffered instanceof Error) {
    controller.error(buffered);
    return;
  }
  if (buffered.length > 0)
    controller.enqueue(buffered);
  controller.close();
}, newRequestFromIncoming = (method, url, headers, incoming, abortController) => {
  const init = {
    method,
    headers,
    signal: abortController.signal
  };
  if (method === "TRACE") {
    init.method = "GET";
    const req = new Request$1(url, init);
    Object.defineProperty(req, "method", { get() {
      return "TRACE";
    } });
    return req;
  }
  if (!(method === "GET" || method === "HEAD"))
    if ("rawBody" in incoming && incoming.rawBody instanceof Buffer)
      init.body = new ReadableStream({ start(controller) {
        controller.enqueue(incoming.rawBody);
        controller.close();
      } });
    else if (incoming[wrapBodyStream]) {
      let reader;
      init.body = new ReadableStream({ async pull(controller) {
        try {
          if (!reader) {
            const buffered = readBodyBufferedBeforeDisconnect(incoming);
            if (buffered !== undefined) {
              enqueueBufferedBody(controller, buffered);
              return;
            }
          }
          reader ||= Readable.toWeb(incoming).getReader();
          const { done, value } = await reader.read();
          if (done)
            controller.close();
          else
            controller.enqueue(value);
        } catch (error) {
          controller.error(error);
        }
      } });
    } else {
      const buffered = readBodyBufferedBeforeDisconnect(incoming);
      if (buffered !== undefined)
        init.body = new ReadableStream({ start(controller) {
          enqueueBufferedBody(controller, buffered);
        } });
      else
        init.body = Readable.toWeb(incoming);
    }
  return new Request$1(url, init);
}, getRequestCache, requestCache, incomingKey, urlKey, methodKey, headersKey, abortControllerKey, getAbortController, abortRequest, bodyBufferKey, bodyReadPromiseKey, bodyConsumedDirectlyKey, bodyLockReaderKey, abortReasonKey, newBodyUnusableError = () => {
  return /* @__PURE__ */ new TypeError("Body is unusable");
}, rejectBodyUnusable = () => {
  return Promise.reject(newBodyUnusableError());
}, textDecoder, consumeBodyDirectOnce = (request2) => {
  if (request2[bodyConsumedDirectlyKey])
    return rejectBodyUnusable();
  request2[bodyConsumedDirectlyKey] = true;
}, toArrayBuffer = (buf) => {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}, contentType = (request2) => {
  return (request2[headersKey] ||= newHeadersFromIncoming(request2[incomingKey])).get("content-type") || "";
}, methodTokenRegExp, normalizeIncomingMethod = (method) => {
  if (typeof method !== "string" || method.length === 0)
    return "GET";
  switch (method) {
    case "DELETE":
    case "GET":
    case "HEAD":
    case "OPTIONS":
    case "PATCH":
    case "POST":
    case "PUT":
    case "QUERY":
      return method;
  }
  const upper = method.toUpperCase();
  switch (upper) {
    case "DELETE":
    case "GET":
    case "HEAD":
    case "OPTIONS":
    case "POST":
    case "PUT":
      return upper;
    default:
      return method;
  }
}, validateDirectReadMethod = (method) => {
  if (!methodTokenRegExp.test(method))
    return /* @__PURE__ */ new TypeError(`'${method}' is not a valid HTTP method.`);
  const normalized = method.toUpperCase();
  if (normalized === "CONNECT" || normalized === "TRACK" || normalized === "TRACE" && method !== "TRACE")
    return /* @__PURE__ */ new TypeError(`'${method}' HTTP method is unsupported.`);
}, readBodyWithFastPath = (request2, method, fromBuffer) => {
  if (request2[bodyConsumedDirectlyKey])
    return rejectBodyUnusable();
  const methodName = request2.method;
  if (methodName === "GET" || methodName === "HEAD")
    return request2[getRequestCache]()[method]();
  const methodValidationError = validateDirectReadMethod(methodName);
  if (methodValidationError)
    return Promise.reject(methodValidationError);
  if (request2[requestCache]) {
    if (methodName !== "TRACE")
      return request2[requestCache][method]();
  }
  const alreadyUsedError = consumeBodyDirectOnce(request2);
  if (alreadyUsedError)
    return alreadyUsedError;
  const raw2 = readRawBodyIfAvailable(request2);
  if (raw2) {
    const result = Promise.resolve(fromBuffer(raw2, request2));
    request2[bodyBufferKey] = undefined;
    return result;
  }
  return readBodyDirect(request2).then((buf) => {
    const result = fromBuffer(buf, request2);
    request2[bodyBufferKey] = undefined;
    return result;
  });
}, readRawBodyIfAvailable = (request2) => {
  const incoming = request2[incomingKey];
  if ("rawBody" in incoming && incoming.rawBody instanceof Buffer)
    return incoming.rawBody;
}, normalizeAbortError = (request2, incoming) => {
  if (incoming.errored)
    return incoming.errored;
  const reason = request2[abortReasonKey];
  if (reason !== undefined)
    return reason instanceof Error ? reason : new Error(String(reason));
  return /* @__PURE__ */ new Error("Client connection prematurely closed.");
}, readBodyDirect = (request2) => {
  if (request2[bodyBufferKey])
    return Promise.resolve(request2[bodyBufferKey]);
  if (request2[bodyReadPromiseKey])
    return request2[bodyReadPromiseKey];
  const incoming = request2[incomingKey];
  if (incoming.readableDidRead)
    return rejectBodyUnusable();
  const buffered = readBodyBufferedBeforeDisconnect(incoming);
  if (buffered !== undefined) {
    if (buffered instanceof Error)
      return Promise.reject(buffered);
    request2[bodyBufferKey] = buffered;
    return Promise.resolve(buffered);
  }
  const promise = new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    const finish = (callback) => {
      if (settled)
        return;
      settled = true;
      cleanup();
      callback();
    };
    const recoverCompleteBodyAfterDisconnect = (error) => {
      const streamError = incoming.errored ?? error;
      if (!isRecoverableDisconnectedIncoming(incoming) || streamError && streamError.code !== "ECONNRESET")
        return false;
      finish(() => {
        const recovered = readBodyBufferedBeforeDisconnect(incoming, chunks);
        if (recovered instanceof Error)
          reject(recovered);
        else if (recovered === undefined)
          reject(error ?? normalizeAbortError(request2, incoming));
        else {
          request2[bodyBufferKey] = recovered;
          resolve(recovered);
        }
      });
      return true;
    };
    const onData = (chunk) => {
      chunks.push(toBufferChunk(chunk, incoming.readableEncoding));
    };
    const onEnd = () => {
      finish(() => {
        const buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
        request2[bodyBufferKey] = buffer;
        resolve(buffer);
      });
    };
    const onError = (error) => {
      if (recoverCompleteBodyAfterDisconnect(error))
        return;
      finish(() => {
        reject(error);
      });
    };
    const onClose = () => {
      if (incoming.readableEnded) {
        onEnd();
        return;
      }
      if (recoverCompleteBodyAfterDisconnect())
        return;
      finish(() => {
        reject(normalizeAbortError(request2, incoming));
      });
    };
    const cleanup = () => {
      incoming.off("data", onData);
      incoming.off("end", onEnd);
      incoming.off("error", onError);
      incoming.off("close", onClose);
      request2[bodyReadPromiseKey] = undefined;
    };
    incoming.on("data", onData);
    incoming.on("end", onEnd);
    incoming.on("error", onError);
    incoming.on("close", onClose);
    queueMicrotask(() => {
      if (settled)
        return;
      if (incoming.readableEnded)
        onEnd();
      else if (incoming.errored)
        onError(incoming.errored);
      else if (incoming.destroyed)
        onClose();
    });
  });
  request2[bodyReadPromiseKey] = promise;
  return promise;
}, requestPrototype, newRequest = (incoming, defaultHostname) => {
  const req = Object.create(requestPrototype);
  req[incomingKey] = incoming;
  req[methodKey] = normalizeIncomingMethod(incoming.method);
  const incomingUrl = incoming.url || "";
  if (incomingUrl[0] !== "/" && (incomingUrl.startsWith("http://") || incomingUrl.startsWith("https://"))) {
    if (incoming instanceof Http2ServerRequest)
      throw new RequestError("Absolute URL for :path is not allowed in HTTP/2");
    try {
      validateRequestTarget(incomingUrl);
      req[urlKey] = new URL(incomingUrl).href;
    } catch (e) {
      throw new RequestError("Invalid absolute URL", { cause: e });
    }
    return req;
  }
  const host = (incoming instanceof Http2ServerRequest ? incoming.authority : incoming.headers.host) || defaultHostname;
  if (!host)
    throw new RequestError("Missing host header");
  let scheme;
  if (incoming instanceof Http2ServerRequest) {
    scheme = incoming.scheme;
    if (!(scheme === "http" || scheme === "https"))
      throw new RequestError("Unsupported scheme");
  } else
    scheme = incoming.socket && incoming.socket.encrypted ? "https" : "http";
  try {
    req[urlKey] = buildUrl(scheme, host, incomingUrl);
  } catch (e) {
    if (e instanceof RequestError)
      throw e;
    else
      throw new RequestError("Invalid URL", { cause: e });
  }
  return req;
}, defaultContentType = "text/plain; charset=UTF-8", responseCache, getResponseCache, cacheKey, GlobalResponse, Response$1, validRedirectUrl, parseRedirectUrl = (url) => {
  if (url instanceof URL)
    return url.href;
  if (validRedirectUrl.test(url))
    return url;
  return new URL(url).href;
}, validRedirectStatuses, buildOutgoingHttpHeaders = (headers, defaultContentType2) => {
  const res = {};
  if (!(headers instanceof Headers))
    headers = new Headers(headers ?? undefined);
  if (headers.has("set-cookie")) {
    const cookies = [];
    for (const [k, v] of headers)
      if (k === "set-cookie")
        cookies.push(v);
      else
        res[k] = v;
    if (cookies.length > 0)
      res["set-cookie"] = cookies;
  } else
    for (const [k, v] of headers)
      res[k] = v;
  if (defaultContentType2)
    res["content-type"] ??= defaultContentType2;
  return res;
}, outgoingEnded, incomingDraining, DRAIN_TIMEOUT_MS = 500, MAX_DRAIN_BYTES, drainIncoming = (incoming) => {
  const incomingWithDrainState = incoming;
  if (incoming.destroyed || incomingWithDrainState[incomingDraining])
    return;
  incomingWithDrainState[incomingDraining] = true;
  if (incoming instanceof Http2ServerRequest) {
    try {
      incoming.stream?.close?.(constants.NGHTTP2_NO_ERROR);
    } catch {}
    return;
  }
  let bytesRead = 0;
  const cleanup = () => {
    clearTimeout(timer);
    incoming.off("data", onData);
    incoming.off("end", cleanup);
    incoming.off("error", cleanup);
  };
  const forceClose = () => {
    cleanup();
    const socket = incoming.socket;
    if (socket && !socket.destroyed) {
      if (typeof socket.destroySoon === "function")
        socket.destroySoon();
      else if (typeof socket.destroy === "function")
        socket.destroy();
    }
  };
  const timer = setTimeout(forceClose, DRAIN_TIMEOUT_MS);
  timer.unref?.();
  const onData = (chunk) => {
    bytesRead += chunk.length;
    if (bytesRead > MAX_DRAIN_BYTES)
      forceClose();
  };
  incoming.on("data", onData);
  incoming.on("end", cleanup);
  incoming.on("error", cleanup);
  incoming.resume();
}, makeCloseHandler = (req, incoming, outgoing, needsBodyCleanup) => () => {
  if (incoming.errored) {
    recordBodyBufferedBeforeDisconnect(incoming);
    req[abortRequest](incoming.errored.toString());
  } else if (!outgoing.writableFinished || incoming instanceof Http2ServerRequest && incoming.aborted) {
    recordBodyBufferedBeforeDisconnect(incoming);
    req[abortRequest]("Client connection prematurely closed.");
  }
  if (needsBodyCleanup && !incoming.readableEnded)
    setTimeout(() => {
      if (!incoming.readableEnded)
        setTimeout(() => {
          drainIncoming(incoming);
        });
    });
}, isImmediateCacheableResponse = (res) => {
  if (!(cacheKey in res))
    return false;
  const body2 = res[cacheKey][1];
  return body2 === null || typeof body2 === "string" || body2 instanceof Uint8Array;
}, handleRequestError = () => new Response(null, { status: 400 }), handleFetchError = (e) => new Response(null, { status: e instanceof Error && (e.name === "TimeoutError" || e.constructor.name === "TimeoutError") ? 504 : 500 }), handleResponseError = (e, outgoing) => {
  const err = e instanceof Error ? e : new Error("unknown error", { cause: e });
  if (err.code === "ERR_STREAM_PREMATURE_CLOSE")
    console.info("The user aborted a request.");
  else {
    console.error(e);
    if (!outgoing.headersSent) {
      if (outgoing instanceof ServerResponse)
        outgoing._contentLength = null;
      outgoing.writeHead(500, { "Content-Type": "text/plain" });
    }
    outgoing.end(`Error: ${err.message}`);
    outgoing.destroy(err);
  }
}, flushHeaders = (outgoing) => {
  if ("flushHeaders" in outgoing && outgoing.writable)
    outgoing.flushHeaders();
}, trySetContentLength = (outgoing, status, length) => {
  const http1 = outgoing;
  if (http1._contentLength === null && http1._hasBody && http1.useChunkedEncodingByDefault && !http1._removedContLen && status >= 200 && status !== 204 && status !== 304 && !outgoing.hasHeader("content-length") && !outgoing.hasHeader("transfer-encoding") && !outgoing.hasHeader("trailer")) {
    http1._contentLength = length;
    return true;
  }
  return false;
}, writeDefaultHeaders = (outgoing, status, length) => {
  if (trySetContentLength(outgoing, status, length))
    outgoing.writeHead(status, { "Content-Type": defaultContentType });
  else
    outgoing.writeHead(status, {
      "Content-Type": defaultContentType,
      "Content-Length": length
    });
}, responseViaCache = async (res, outgoing) => {
  let [status, body2, header] = res[cacheKey];
  if (!header) {
    if (body2 === null) {
      outgoing.writeHead(status);
      outgoing.end();
    } else if (typeof body2 === "string") {
      writeDefaultHeaders(outgoing, status, Buffer.byteLength(body2));
      outgoing.end(body2);
    } else if (body2 instanceof Uint8Array) {
      writeDefaultHeaders(outgoing, status, body2.byteLength);
      outgoing.end(body2);
    } else if (body2 instanceof Blob) {
      writeDefaultHeaders(outgoing, status, body2.size);
      outgoing.end(new Uint8Array(await body2.arrayBuffer()));
    } else {
      outgoing.writeHead(status, { "Content-Type": defaultContentType });
      flushHeaders(outgoing);
      await writeFromReadableStream(body2, outgoing)?.catch((e) => handleResponseError(e, outgoing));
    }
    outgoing[outgoingEnded]?.();
    return;
  }
  let hasContentLength = false;
  let plainHeaders = false;
  let canAutoLength = true;
  if (header instanceof Headers) {
    hasContentLength = header.has("content-length");
    header = buildOutgoingHttpHeaders(header, body2 === null ? undefined : defaultContentType);
  } else if (Array.isArray(header)) {
    const headerObj = new Headers(header);
    hasContentLength = headerObj.has("content-length");
    header = buildOutgoingHttpHeaders(headerObj, body2 === null ? undefined : defaultContentType);
  } else {
    plainHeaders = true;
    for (const key in header) {
      if (key.length === 14 && key.toLowerCase() === "content-length") {
        hasContentLength = true;
        break;
      }
      if (key.length === 17 && key.toLowerCase() === "transfer-encoding" || key.length === 7 && key.toLowerCase() === "trailer")
        canAutoLength = false;
    }
  }
  if (!hasContentLength) {
    let length;
    if (typeof body2 === "string")
      length = Buffer.byteLength(body2);
    else if (body2 instanceof Uint8Array)
      length = body2.byteLength;
    else if (body2 instanceof Blob)
      length = body2.size;
    if (length !== undefined && (!plainHeaders || !canAutoLength || !trySetContentLength(outgoing, status, length))) {
      if (plainHeaders)
        header = { ...header };
      header["Content-Length"] = length;
    }
  }
  outgoing.writeHead(status, header);
  if (body2 == null)
    outgoing.end();
  else if (typeof body2 === "string" || body2 instanceof Uint8Array)
    outgoing.end(body2);
  else if (body2 instanceof Blob)
    outgoing.end(new Uint8Array(await body2.arrayBuffer()));
  else {
    flushHeaders(outgoing);
    await writeFromReadableStream(body2, outgoing)?.catch((e) => handleResponseError(e, outgoing));
  }
  outgoing[outgoingEnded]?.();
}, isPromise = (res) => typeof res.then === "function", responseViaResponseObject = async (res, outgoing, options = {}) => {
  if (isPromise(res))
    if (options.errorHandler)
      try {
        res = await res;
      } catch (err) {
        const errRes = await options.errorHandler(err);
        if (!errRes)
          return;
        res = errRes;
      }
    else
      res = await res.catch(handleFetchError);
  if (cacheKey in res)
    return responseViaCache(res, outgoing);
  const resHeaderRecord = buildOutgoingHttpHeaders(res.headers, res.body === null ? undefined : defaultContentType);
  if (res.body) {
    const reader = res.body.getReader();
    const values = [];
    let done = false;
    let currentReadPromise = undefined;
    if (resHeaderRecord["transfer-encoding"] !== "chunked") {
      let maxReadCount = 2;
      for (let i = 0;i < maxReadCount; i++) {
        currentReadPromise ||= reader.read();
        const chunk = await readWithoutBlocking(currentReadPromise);
        if (!chunk) {
          if (i === 1) {
            await new Promise((resolve) => setTimeout(resolve));
            maxReadCount = 3;
            continue;
          }
          break;
        }
        currentReadPromise = undefined;
        if (chunk.value)
          values.push(chunk.value);
        if (chunk.done) {
          done = true;
          break;
        }
      }
      if (done && !("content-length" in resHeaderRecord))
        resHeaderRecord["content-length"] = values.reduce((acc, value) => acc + value.length, 0);
    }
    outgoing.writeHead(res.status, resHeaderRecord);
    values.forEach((value) => {
      outgoing.write(value);
    });
    if (done)
      outgoing.end();
    else {
      if (values.length === 0)
        flushHeaders(outgoing);
      await writeFromReadableStreamDefaultReader(reader, outgoing, currentReadPromise);
    }
  } else if (resHeaderRecord[X_ALREADY_SENT]) {} else {
    outgoing.writeHead(res.status, resHeaderRecord);
    outgoing.end();
  }
  outgoing[outgoingEnded]?.();
}, getRequestListener = (fetchCallback, options = {}) => {
  const autoCleanupIncoming = options.autoCleanupIncoming ?? true;
  if (options.overrideGlobalObjects !== false && global.Request !== Request$1) {
    Object.defineProperty(global, "Request", { value: Request$1 });
    Object.defineProperty(global, "Response", { value: Response$1 });
  }
  return async (incoming, outgoing) => {
    let res, req;
    let needsBodyCleanup = false;
    let closeHandlerAttached = false;
    const ensureCloseHandler = () => {
      if (!req || closeHandlerAttached)
        return;
      closeHandlerAttached = true;
      outgoing.on("close", makeCloseHandler(req, incoming, outgoing, needsBodyCleanup));
    };
    try {
      req = newRequest(incoming, options.hostname);
      needsBodyCleanup = autoCleanupIncoming && !(incoming.method === "GET" || incoming.method === "HEAD");
      if (needsBodyCleanup) {
        incoming[wrapBodyStream] = true;
        if (incoming instanceof Http2ServerRequest)
          outgoing[outgoingEnded] = () => {
            if (!incoming.readableEnded)
              setTimeout(() => {
                if (!incoming.readableEnded)
                  setTimeout(() => {
                    incoming.destroy();
                    outgoing.destroy();
                  });
              });
          };
      }
      res = fetchCallback(req, {
        incoming,
        outgoing
      });
      if (!isPromise(res) && isImmediateCacheableResponse(res)) {
        if (needsBodyCleanup && !incoming.readableEnded)
          outgoing.once("finish", () => {
            if (!incoming.readableEnded)
              drainIncoming(incoming);
          });
        return responseViaCache(res, outgoing);
      }
      ensureCloseHandler();
    } catch (e) {
      if (!res)
        if (options.errorHandler) {
          ensureCloseHandler();
          res = await options.errorHandler(req ? e : toRequestError(e));
          if (!res)
            return;
        } else if (!req)
          res = handleRequestError();
        else
          res = handleFetchError(e);
      else
        return handleResponseError(e, outgoing);
    }
    try {
      return await responseViaResponseObject(res, outgoing, options);
    } catch (e) {
      return handleResponseError(e, outgoing);
    }
  };
}, CloseEvent, ErrorEvent, generateConnectionSymbol = () => Symbol("connection"), CONNECTION_SYMBOL_KEY, WAIT_FOR_WEBSOCKET_SYMBOL, responseHeadersToSkip, appendResponseHeaders = (headers, responseHeaders) => {
  if (!responseHeaders)
    return;
  responseHeaders.forEach((value, key) => {
    if (responseHeadersToSkip.has(key.toLowerCase()))
      return;
    headers.push(`${key}: ${value}`);
  });
}, rejectUpgradeRequest = (socket, status, responseHeaders) => {
  if (socket.destroyed)
    return;
  const responseLines = ["Connection: close", "Content-Length: 0"];
  appendResponseHeaders(responseLines, responseHeaders);
  socket.end(`HTTP/1.1 ${status.toString()} ${STATUS_CODES[status] ?? ""}\r
${responseLines.join(`\r
`)}\r
\r
`);
}, createUpgradeRequest = (request2) => {
  const protocol = request2.socket.encrypted ? "https" : "http";
  const incomingUrl = request2.url ?? "/";
  let url;
  if (incomingUrl[0] !== "/" && (incomingUrl.startsWith("http://") || incomingUrl.startsWith("https://"))) {
    validateRequestTarget(incomingUrl);
    url = new URL(incomingUrl).href;
  } else
    url = buildUrl(protocol, request2.headers.host ?? "localhost", incomingUrl);
  const headers = new Headers;
  for (const key in request2.headers) {
    const value = request2.headers[key];
    if (!value)
      continue;
    headers.append(key, Array.isArray(value) ? value[0] : value);
  }
  return new Request(url, { headers });
}, setupWebSocket = (options) => {
  const { server, fetchCallback, wss } = options;
  const waiterMap = /* @__PURE__ */ new Map;
  wss.on("connection", (ws, request2) => {
    const waiter = waiterMap.get(request2);
    if (waiter) {
      waiter.resolve(ws);
      waiterMap.delete(request2);
    }
  });
  const rejectWaiter = (request2) => {
    const waiter = waiterMap.get(request2);
    if (waiter) {
      waiterMap.delete(request2);
      waiter.reject(/* @__PURE__ */ new Error("WebSocket handshake aborted"));
    }
  };
  const waitForWebSocket = (request2, connectionSymbol) => {
    return new Promise((resolve, reject) => {
      waiterMap.set(request2, {
        resolve,
        reject,
        connectionSymbol
      });
    });
  };
  server.on("upgrade", async (request2, socket, head) => {
    const ignoreSocketError = () => {};
    socket.on("error", ignoreSocketError);
    if (request2.headers.upgrade?.toLowerCase() !== "websocket") {
      if (server.listenerCount("upgrade") === 1)
        rejectUpgradeRequest(socket, 400);
      return;
    }
    const reclaimWaiterOnClose = () => rejectWaiter(request2);
    socket.once("close", reclaimWaiterOnClose);
    const env = {
      incoming: request2,
      outgoing: undefined,
      wss,
      [WAIT_FOR_WEBSOCKET_SYMBOL]: waitForWebSocket
    };
    let status = 400;
    let responseHeaders;
    try {
      const response = await fetchCallback(createUpgradeRequest(request2), env);
      if (response instanceof Response) {
        status = response.status;
        responseHeaders = response.headers;
      }
    } catch (error) {
      if (server.listenerCount("upgrade") === 1)
        rejectUpgradeRequest(socket, error instanceof RequestError ? 400 : 500);
      return;
    }
    if (socket.destroyed) {
      rejectWaiter(request2);
      return;
    }
    const waiter = waiterMap.get(request2);
    if (!waiter || waiter.connectionSymbol !== env[CONNECTION_SYMBOL_KEY]) {
      rejectWaiter(request2);
      if (server.listenerCount("upgrade") === 1)
        rejectUpgradeRequest(socket, status, responseHeaders);
      return;
    }
    const addResponseHeaders = (headers) => {
      appendResponseHeaders(headers, responseHeaders);
    };
    wss.on("headers", addResponseHeaders);
    try {
      wss.handleUpgrade(request2, socket, head, (ws) => {
        socket.off("close", reclaimWaiterOnClose);
        socket.off("error", ignoreSocketError);
        wss.emit("connection", ws, request2);
      });
    } finally {
      wss.off("headers", addResponseHeaders);
    }
  });
  server.on("close", () => {
    wss.close();
  });
}, upgradeWebSocket, createAdaptorServer = (options) => {
  const fetchCallback = options.fetch;
  const requestListener = getRequestListener(fetchCallback, {
    hostname: options.hostname,
    overrideGlobalObjects: options.overrideGlobalObjects,
    autoCleanupIncoming: options.autoCleanupIncoming
  });
  const server = (options.createServer || createServer)(options.serverOptions || {}, requestListener);
  if (options.websocket && options.websocket.server) {
    if (options.websocket.server.options.noServer !== true)
      throw new Error("WebSocket server must be created with { noServer: true } option");
    setupWebSocket({
      server,
      fetchCallback,
      wss: options.websocket.server
    });
  }
  return server;
}, serve = (options, listeningListener) => {
  const server = createAdaptorServer(options);
  server.listen(options?.port ?? 3000, options.hostname, () => {
    const serverInfo = server.address();
    listeningListener && listeningListener(serverInfo);
  });
  return server;
};
var init_dist = __esm(() => {
  init_constants_BLSFu_RU();
  init_websocket();
  RequestError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "RequestError";
    }
  };
  nonJoinedHeaders = new Set([
    "age",
    "authorization",
    "content-length",
    "content-type",
    "etag",
    "expires",
    "from",
    "host",
    "if-modified-since",
    "if-unmodified-since",
    "last-modified",
    "location",
    "max-forwards",
    "proxy-authorization",
    "referer",
    "retry-after",
    "server",
    "user-agent"
  ]);
  validHeaderName = /^[!#$%&'*+\-.^_`|~\dA-Za-z]+$/;
  forbiddenHeaderValue = /[\0\r\n]/;
  GlobalHeaders = globalThis.Headers;
  RequestHeaders = class {
    #incoming;
    #rawHeaders;
    #headers;
    #invalidValue;
    constructor(incoming) {
      this.#incoming = incoming;
      if (incoming instanceof Http2ServerRequest)
        this.#rawHeaders = incoming.rawHeaders.slice();
    }
    get #lazyRawHeaders() {
      return this.#rawHeaders ??= this.#incoming.rawHeaders.slice();
    }
    get #native() {
      if (!this.#headers) {
        this.#headers = materializeHeaders(this.#lazyRawHeaders);
        this.#rawHeaders = undefined;
      }
      return this.#headers;
    }
    #normalizedName(name) {
      if (typeof name !== "string")
        return;
      if (!validHeaderName.test(name))
        throw new TypeError(`Invalid header name: ${name}`);
      return name.toLowerCase();
    }
    #lookupHttp1(lowerName) {
      const headers = this.#incoming instanceof Http2ServerRequest ? undefined : this.#incoming.headers;
      if (!headers || nonJoinedHeaders.has(lowerName) || lowerName === "set-cookie" || lowerName === "__proto__")
        return;
      if (!Object.hasOwn(headers, lowerName))
        return null;
      const rawValue = headers[lowerName];
      if (typeof rawValue === "string") {
        const value = normalizeHeaderValue(rawValue);
        return forbiddenHeaderValue.test(value) ? undefined : value;
      }
    }
    #lookup(rawHeaders, lowerName) {
      const separator = lowerName === "cookie" ? "; " : ", ";
      let value = null;
      for (let i = 0;i < rawHeaders.length; i += 2) {
        const rawName = rawHeaders[i];
        if (rawName.length === lowerName.length && rawName.toLowerCase() === lowerName) {
          const rawValue = normalizeHeaderValue(rawHeaders[i + 1]);
          if (forbiddenHeaderValue.test(rawValue)) {
            this.#invalidValue = true;
            return;
          }
          value = value === null ? rawValue : value + separator + rawValue;
        }
      }
      return value;
    }
    append(name, value) {
      this.#native.append(name, value);
    }
    delete(name) {
      this.#native.delete(name);
    }
    get(name) {
      const lowerName = this.#normalizedName(name);
      if (lowerName && !this.#headers && !this.#invalidValue) {
        const http1Value = this.#lookupHttp1(lowerName);
        if (http1Value !== undefined)
          return http1Value;
        const value = this.#lookup(this.#lazyRawHeaders, lowerName);
        if (value !== undefined)
          return value;
      }
      return this.#native.get(name);
    }
    has(name) {
      const lowerName = this.#normalizedName(name);
      if (lowerName && !this.#headers && !this.#invalidValue) {
        const http1Value = this.#lookupHttp1(lowerName);
        if (http1Value !== undefined)
          return http1Value !== null;
        const value = this.#lookup(this.#lazyRawHeaders, lowerName);
        if (value !== undefined)
          return value !== null;
      }
      return this.#native.has(name);
    }
    set(name, value) {
      this.#native.set(name, value);
    }
    getSetCookie() {
      return this.#native.getSetCookie();
    }
    keys() {
      return this.#native.keys();
    }
    values() {
      return this.#native.values();
    }
    entries() {
      return this.#native.entries();
    }
    forEach(callback, thisArg) {
      this.#native.forEach((value, key) => {
        callback.call(thisArg, value, key, this);
      });
    }
    [Symbol.iterator]() {
      return this.entries();
    }
  };
  Object.defineProperty(RequestHeaders.prototype, Symbol.for("nodejs.util.inspect.custom"), { value: function(depth, options, inspectFn) {
    return `Headers (lightweight) ${inspectFn(Object.fromEntries(this), {
      ...options,
      depth: depth == null ? null : depth - 1
    })}`;
  } });
  Object.setPrototypeOf(RequestHeaders.prototype, GlobalHeaders.prototype);
  reValidRequestUrl = /^\/[!#$&-;=?-\[\]_a-z~]*$/;
  reDotSegment = /\/\.\.?(?:[/?#]|$)/;
  reValidHost = /^[a-z0-9._-]+(?::(?:[1-5]\d{3,4}|[6-9]\d{3}))?$/;
  GlobalRequest = global.Request;
  Request$1 = class Request$12 extends GlobalRequest {
    static [Symbol.hasInstance](instance) {
      if (this === Request$12)
        return instance instanceof GlobalRequest || Function.prototype[Symbol.hasInstance].call(this, instance);
      return Function.prototype[Symbol.hasInstance].call(this, instance);
    }
    constructor(input, options) {
      if (typeof input === "object" && getRequestCache in input) {
        const hasReplacementBody = options !== undefined && "body" in options && options.body != null;
        if (input[bodyConsumedDirectlyKey] && !hasReplacementBody)
          throw new TypeError("Cannot construct a Request with a Request object that has already been used.");
        input = input[getRequestCache]();
      }
      if (typeof options?.body?.getReader !== "undefined")
        options.duplex ??= "half";
      super(input, options);
    }
  };
  wrapBodyStream = Symbol("wrapBodyStream");
  byteExactEncodings = new Set([
    "latin1",
    "binary",
    "hex",
    "base64",
    "base64url"
  ]);
  bodyBufferedBeforeDisconnectKey = Symbol("bodyBufferedBeforeDisconnect");
  bodyBufferedLengthBeforeDisconnectKey = Symbol("bodyBufferedLengthBeforeDisconnect");
  getRequestCache = Symbol("getRequestCache");
  requestCache = Symbol("requestCache");
  incomingKey = Symbol("incomingKey");
  urlKey = Symbol("urlKey");
  methodKey = Symbol("methodKey");
  headersKey = Symbol("headersKey");
  abortControllerKey = Symbol("abortControllerKey");
  getAbortController = Symbol("getAbortController");
  abortRequest = Symbol("abortRequest");
  bodyBufferKey = Symbol("bodyBuffer");
  bodyReadPromiseKey = Symbol("bodyReadPromise");
  bodyConsumedDirectlyKey = Symbol("bodyConsumedDirectly");
  bodyLockReaderKey = Symbol("bodyLockReader");
  abortReasonKey = Symbol("abortReason");
  textDecoder = new TextDecoder;
  methodTokenRegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  requestPrototype = {
    get method() {
      return this[methodKey];
    },
    get url() {
      return this[urlKey];
    },
    get headers() {
      return this[headersKey] ||= newHeadersFromIncoming(this[incomingKey]);
    },
    [abortRequest](reason) {
      if (this[abortReasonKey] === undefined)
        this[abortReasonKey] = reason;
      const abortController = this[abortControllerKey];
      if (abortController && !abortController.signal.aborted)
        abortController.abort(reason);
    },
    [getAbortController]() {
      this[abortControllerKey] ||= new AbortController;
      if (this[abortReasonKey] !== undefined && !this[abortControllerKey].signal.aborted)
        this[abortControllerKey].abort(this[abortReasonKey]);
      return this[abortControllerKey];
    },
    [getRequestCache]() {
      const abortController = this[getAbortController]();
      if (this[requestCache])
        return this[requestCache];
      const method = this.method;
      if (this[bodyConsumedDirectlyKey] && !(method === "GET" || method === "HEAD")) {
        this[bodyBufferKey] = undefined;
        const init = {
          method: method === "TRACE" ? "GET" : method,
          headers: this.headers,
          signal: abortController.signal
        };
        if (method !== "TRACE") {
          init.body = new ReadableStream({ start(c) {
            c.close();
          } });
          init.duplex = "half";
        }
        const req = new Request$1(this[urlKey], init);
        if (method === "TRACE")
          Object.defineProperty(req, "method", { get() {
            return "TRACE";
          } });
        return this[requestCache] = req;
      }
      return this[requestCache] = newRequestFromIncoming(this.method, this[urlKey], this.headers, this[incomingKey], abortController);
    },
    get body() {
      if (!this[bodyConsumedDirectlyKey])
        return this[getRequestCache]().body;
      const request2 = this[getRequestCache]();
      if (!this[bodyLockReaderKey] && request2.body)
        this[bodyLockReaderKey] = request2.body.getReader();
      return request2.body;
    },
    get bodyUsed() {
      if (this[bodyConsumedDirectlyKey])
        return true;
      if (this[requestCache])
        return this[requestCache].bodyUsed;
      return false;
    }
  };
  Object.defineProperty(requestPrototype, "signal", { get() {
    return this[getAbortController]().signal;
  } });
  [
    "cache",
    "credentials",
    "destination",
    "duplex",
    "integrity",
    "mode",
    "redirect",
    "referrer",
    "referrerPolicy",
    "keepalive"
  ].forEach((k) => {
    Object.defineProperty(requestPrototype, k, { get() {
      return this[getRequestCache]()[k];
    } });
  });
  ["clone", "formData"].forEach((k) => {
    Object.defineProperty(requestPrototype, k, { value: function() {
      if (this[bodyConsumedDirectlyKey]) {
        if (k === "clone")
          throw newBodyUnusableError();
        return rejectBodyUnusable();
      }
      return this[getRequestCache]()[k]();
    } });
  });
  Object.defineProperty(requestPrototype, "text", { value: function() {
    return readBodyWithFastPath(this, "text", (buf) => textDecoder.decode(buf));
  } });
  Object.defineProperty(requestPrototype, "arrayBuffer", { value: function() {
    return readBodyWithFastPath(this, "arrayBuffer", (buf) => toArrayBuffer(buf));
  } });
  Object.defineProperty(requestPrototype, "blob", { value: function() {
    return readBodyWithFastPath(this, "blob", (buf, request2) => {
      const type = contentType(request2);
      const init = type ? { headers: { "content-type": type } } : undefined;
      return new Response(buf, init).blob();
    });
  } });
  Object.defineProperty(requestPrototype, "bytes", { value: function() {
    return this.arrayBuffer().then((buf) => new Uint8Array(buf));
  } });
  Object.defineProperty(requestPrototype, "json", { value: function() {
    if (this[bodyConsumedDirectlyKey])
      return rejectBodyUnusable();
    return this.text().then(JSON.parse);
  } });
  Object.defineProperty(requestPrototype, Symbol.for("nodejs.util.inspect.custom"), { value: function(depth, options, inspectFn) {
    return `Request (lightweight) ${inspectFn({
      method: this.method,
      url: this.url,
      headers: this.headers,
      nativeRequest: this[requestCache]
    }, {
      ...options,
      depth: depth == null ? null : depth - 1
    })}`;
  } });
  Object.setPrototypeOf(requestPrototype, Request$1.prototype);
  responseCache = Symbol("responseCache");
  getResponseCache = Symbol("getResponseCache");
  cacheKey = Symbol("cache");
  GlobalResponse = global.Response;
  Response$1 = class Response$12 {
    #body;
    #init;
    static [Symbol.hasInstance](instance) {
      if (this === Response$12)
        return instance instanceof GlobalResponse || Function.prototype[Symbol.hasInstance].call(this, instance);
      return Function.prototype[Symbol.hasInstance].call(this, instance);
    }
    [getResponseCache]() {
      const cache2 = this[cacheKey];
      const liveHeaders = cache2 && cache2[2] instanceof Headers ? cache2[2] : undefined;
      delete this[cacheKey];
      return this[responseCache] ||= new GlobalResponse(this.#body, liveHeaders ? {
        status: this.#init?.status,
        statusText: this.#init?.statusText,
        headers: liveHeaders
      } : this.#init);
    }
    constructor(body2, init) {
      let headers;
      this.#body = body2;
      if (init instanceof GlobalResponse) {
        const cachedGlobalResponse = init[responseCache];
        if (cachedGlobalResponse) {
          this.#init = cachedGlobalResponse;
          this[getResponseCache]();
          return;
        }
        this.#init = #init in init ? init.#init : init;
        headers = new Headers(init.headers);
      } else
        this.#init = init;
      if (body2 == null || typeof body2 === "string" || typeof body2?.getReader !== "undefined" || body2 instanceof Blob || body2 instanceof Uint8Array)
        this[cacheKey] = [
          init?.status || 200,
          body2 ?? null,
          headers || init?.headers
        ];
    }
    get headers() {
      const cache2 = this[cacheKey];
      if (cache2) {
        if (!(cache2[2] instanceof Headers))
          cache2[2] = new Headers(cache2[2] || (cache2[1] === null ? undefined : { "content-type": defaultContentType }));
        return cache2[2];
      }
      return this[getResponseCache]().headers;
    }
    get status() {
      return this[cacheKey]?.[0] ?? this[getResponseCache]().status;
    }
    get ok() {
      const status = this.status;
      return status >= 200 && status < 300;
    }
  };
  [
    "body",
    "bodyUsed",
    "redirected",
    "statusText",
    "trailers",
    "type",
    "url"
  ].forEach((k) => {
    Object.defineProperty(Response$1.prototype, k, { get() {
      return this[getResponseCache]()[k];
    } });
  });
  [
    "arrayBuffer",
    "blob",
    "bytes",
    "clone",
    "formData",
    "json",
    "text"
  ].forEach((k) => {
    Object.defineProperty(Response$1.prototype, k, { value: function() {
      return this[getResponseCache]()[k]();
    } });
  });
  Object.defineProperty(Response$1.prototype, Symbol.for("nodejs.util.inspect.custom"), { value: function(depth, options, inspectFn) {
    return `Response (lightweight) ${inspectFn({
      status: this.status,
      headers: this.headers,
      ok: this.ok,
      nativeResponse: this[responseCache]
    }, {
      ...options,
      depth: depth == null ? null : depth - 1
    })}`;
  } });
  Object.setPrototypeOf(Response$1, GlobalResponse);
  Object.setPrototypeOf(Response$1.prototype, GlobalResponse.prototype);
  validRedirectUrl = /^https?:\/\/[!#-;=?-[\]_a-z~A-Z]+$/;
  validRedirectStatuses = new Set([
    301,
    302,
    303,
    307,
    308
  ]);
  Object.defineProperty(Response$1, "redirect", {
    value: function redirect(url, status = 302) {
      if (!validRedirectStatuses.has(status))
        throw new RangeError("Invalid status code");
      return new Response$1(null, {
        status,
        headers: { location: parseRedirectUrl(url) }
      });
    },
    writable: true,
    configurable: true
  });
  Object.defineProperty(Response$1, "json", {
    value: function json(data, init) {
      const body2 = JSON.stringify(data);
      if (body2 === undefined)
        throw new TypeError("The data is not JSON serializable");
      const initHeaders = init?.headers;
      let headers;
      if (initHeaders) {
        headers = new Headers(initHeaders);
        if (!headers.has("content-type"))
          headers.set("content-type", "application/json");
      } else
        headers = { "content-type": "application/json" };
      return new Response$1(body2, {
        status: init?.status ?? 200,
        statusText: init?.statusText,
        headers
      });
    },
    writable: true,
    configurable: true
  });
  outgoingEnded = Symbol("outgoingEnded");
  incomingDraining = Symbol("incomingDraining");
  MAX_DRAIN_BYTES = 64 * 1024 * 1024;
  CloseEvent = globalThis.CloseEvent ?? class extends Event {
    #eventInitDict;
    constructor(type, eventInitDict = {}) {
      super(type, eventInitDict);
      this.#eventInitDict = eventInitDict;
    }
    get wasClean() {
      return this.#eventInitDict.wasClean ?? false;
    }
    get code() {
      return this.#eventInitDict.code ?? 0;
    }
    get reason() {
      return this.#eventInitDict.reason ?? "";
    }
  };
  ErrorEvent = globalThis.ErrorEvent ?? class extends Event {
    #eventInitDict;
    constructor(type, eventInitDict = {}) {
      super(type, eventInitDict);
      this.#eventInitDict = eventInitDict;
    }
    get message() {
      return this.#eventInitDict.message ?? "";
    }
    get filename() {
      return this.#eventInitDict.filename ?? "";
    }
    get lineno() {
      return this.#eventInitDict.lineno ?? 0;
    }
    get colno() {
      return this.#eventInitDict.colno ?? 0;
    }
    get error() {
      return this.#eventInitDict.error ?? null;
    }
  };
  CONNECTION_SYMBOL_KEY = Symbol("CONNECTION_SYMBOL_KEY");
  WAIT_FOR_WEBSOCKET_SYMBOL = Symbol("WAIT_FOR_WEBSOCKET_SYMBOL");
  responseHeadersToSkip = new Set([
    "connection",
    "content-length",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "sec-websocket-accept",
    "sec-websocket-extensions",
    "sec-websocket-protocol"
  ]);
  upgradeWebSocket = defineWebSocketHelper(async (c, events, options) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return;
    const env = c.env;
    const waitForWebSocket = env[WAIT_FOR_WEBSOCKET_SYMBOL];
    if (!waitForWebSocket || !env.incoming)
      return new Response(null, { status: 500 });
    const connectionSymbol = generateConnectionSymbol();
    env[CONNECTION_SYMBOL_KEY] = connectionSymbol;
    (async () => {
      let ws;
      try {
        ws = await waitForWebSocket(env.incoming, connectionSymbol);
      } catch {
        return;
      }
      const messagesReceivedInStarting = [];
      const bufferMessage = (data, isBinary) => {
        messagesReceivedInStarting.push([data, isBinary]);
      };
      ws.on("message", bufferMessage);
      const ctx = {
        binaryType: "arraybuffer",
        close(code, reason) {
          ws.close(code, reason);
        },
        protocol: ws.protocol,
        raw: ws,
        get readyState() {
          return ws.readyState;
        },
        send(source, opts) {
          ws.send(source, { compress: opts?.compress });
        },
        url: new URL(c.req.url)
      };
      try {
        events?.onOpen?.(new Event("open"), ctx);
      } catch (e) {
        (options?.onError ?? console.error)(e);
      }
      const handleMessage = (data, isBinary) => {
        const datas = Array.isArray(data) ? data : [data];
        for (const data2 of datas)
          try {
            events?.onMessage?.(new MessageEvent("message", { data: isBinary ? data2 instanceof ArrayBuffer ? data2 : data2.buffer.slice(data2.byteOffset, data2.byteOffset + data2.byteLength) : typeof data2 === "string" ? data2 : Buffer.from(data2).toString("utf-8") }), ctx);
          } catch (e) {
            (options?.onError ?? console.error)(e);
          }
      };
      ws.off("message", bufferMessage);
      for (const message of messagesReceivedInStarting)
        handleMessage(...message);
      ws.on("message", (data, isBinary) => {
        handleMessage(data, isBinary);
      });
      ws.on("close", (code, reason) => {
        try {
          events?.onClose?.(new CloseEvent("close", {
            code,
            reason: reason.toString()
          }), ctx);
        } catch (e) {
          (options?.onError ?? console.error)(e);
        }
      });
      ws.on("error", (error) => {
        try {
          events?.onError?.(new ErrorEvent("error", { error }), ctx);
        } catch (e) {
          (options?.onError ?? console.error)(e);
        }
      });
    })();
    return new Response;
  });
});

// apps/server/src/index.ts
import { copyFileSync, existsSync, mkdirSync as mkdirSync2, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname as dirname2, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// node_modules/hono/dist/http-exception.js
var HTTPException = class extends Error {
  res;
  status;
  constructor(status = 500, options) {
    super(options?.message, { cause: options?.cause });
    this.res = options?.res;
    this.status = status;
  }
  getResponse() {
    if (this.res)
      return new Response(this.res.body, {
        status: this.status,
        headers: this.res.headers
      });
    return new Response(this.message, { status: this.status });
  }
};

// node_modules/hono/dist/request/constants.js
var GET_MATCH_RESULT = Symbol();

// node_modules/hono/dist/utils/buffer.js
var bufferToFormData = (arrayBuffer, contentType) => {
  return new Response(arrayBuffer, { headers: { "Content-Type": contentType.replace(/^[^;]+/, (mediaType) => mediaType.toLowerCase()) } }).formData();
};

// node_modules/hono/dist/utils/body.js
var MAX_NESTED_OBJECTS = 1e4;
var isRawRequest = (request) => ("headers" in request);
var parseBody = async (request, options = Object.create(null)) => {
  const { all = false, dot = false } = options;
  const mediaType = (isRawRequest(request) ? request.headers : request.raw.headers).get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (mediaType === "multipart/form-data" || mediaType === "application/x-www-form-urlencoded")
    return parseFormData(request, {
      all,
      dot
    });
  return {};
};
async function parseFormData(request, options) {
  if (!isRawRequest(request) && request.bodyCache.formData)
    return convertFormDataToBodyData(await request.bodyCache.formData, options);
  const headers = isRawRequest(request) ? request.headers : request.raw.headers;
  const arrayBuffer = await request.arrayBuffer();
  const formDataPromise = bufferToFormData(arrayBuffer, headers.get("Content-Type") || "");
  if (!isRawRequest(request))
    request.bodyCache.formData = formDataPromise;
  const formData = await formDataPromise;
  if (formData)
    return convertFormDataToBodyData(formData, options);
  return {};
}
function convertFormDataToBodyData(formData, options) {
  const form = Object.create(null);
  const nestingState = { count: 0 };
  formData.forEach((value, key) => {
    if (!(options.all || key.endsWith("[]")))
      form[key] = value;
    else
      handleParsingAllValues(form, key, value);
  });
  if (options.dot)
    Object.entries(form).forEach(([key, value]) => {
      if (key.includes(".")) {
        handleParsingNestedValues(form, key, value, nestingState);
        delete form[key];
      }
    });
  return form;
}
var handleParsingAllValues = (form, key, value) => {
  if (form[key] !== undefined) {
    if (Array.isArray(form[key]))
      form[key].push(value);
    else
      form[key] = [form[key], value];
  } else if (!key.endsWith("[]"))
    form[key] = value;
  else
    form[key] = [value];
};
var handleParsingNestedValues = (form, key, value, state) => {
  if (/(?:^|\.)(?:__proto__|constructor\.prototype)\./.test(key))
    return;
  let nestedForm = form;
  const keys = key.split(".", 34);
  if (keys.length > 33)
    throwNestingLimitExceeded();
  keys.forEach((key2, index) => {
    if (index === keys.length - 1)
      nestedForm[key2] = value;
    else {
      if (!nestedForm[key2] || typeof nestedForm[key2] !== "object" || Array.isArray(nestedForm[key2]) || nestedForm[key2] instanceof File) {
        if (state.count++ >= MAX_NESTED_OBJECTS)
          throwNestingLimitExceeded();
        nestedForm[key2] = Object.create(null);
      }
      nestedForm = nestedForm[key2];
    }
  });
};
var throwNestingLimitExceeded = () => {
  throw new Error("Nesting limit exceeded");
};

// node_modules/hono/dist/utils/url.js
var splitPath = (path) => {
  const paths = path.split("/");
  if (paths[0] === "")
    paths.shift();
  return paths;
};
var splitRoutingPath = (routePath) => {
  const { groups, path } = extractGroupsFromPath(routePath);
  const paths = splitPath(path);
  return replaceGroupMarks(paths, groups);
};
var extractGroupsFromPath = (path) => {
  const groups = [];
  path = path.replace(/\{[^}]+\}/g, (match, index) => {
    const mark = `@${index}`;
    groups.push([mark, match]);
    return mark;
  });
  return {
    groups,
    path
  };
};
var replaceGroupMarks = (paths, groups) => {
  for (let i = groups.length - 1;i >= 0; i--) {
    const [mark] = groups[i];
    for (let j = paths.length - 1;j >= 0; j--)
      if (paths[j].includes(mark)) {
        paths[j] = paths[j].replace(mark, groups[i][1]);
        break;
      }
  }
  return paths;
};
var patternCache = {};
var getPattern = (label, next) => {
  if (label === "*")
    return "*";
  const match = label.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
  if (match) {
    const cacheKey = `${label}#${next}`;
    if (!patternCache[cacheKey]) {
      if (match[2])
        patternCache[cacheKey] = next && next[0] !== ":" && next[0] !== "*" ? [
          cacheKey,
          match[1],
          new RegExp(`^(?:${match[2]})(?=/${next})`)
        ] : [
          label,
          match[1],
          new RegExp(`^(?:${match[2]})$`)
        ];
      else
        patternCache[cacheKey] = [
          label,
          match[1],
          true
        ];
    }
    return patternCache[cacheKey];
  }
  return null;
};
var tryDecode = (str, decoder) => {
  try {
    return decoder(str);
  } catch {
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, (match) => {
      try {
        return decoder(match);
      } catch {
        return match;
      }
    });
  }
};
var decodeURIWithPreservedPercent = (value) => decodeURI(value.includes("%25") ? value.replace(/%25/g, "%2525") : value);
var getPath = (request) => {
  const url = request.url;
  const start = url.charCodeAt(0) === 47 ? 0 : url.indexOf("/", url.indexOf(":") + 4);
  let i = start;
  for (;i < url.length; i++) {
    const charCode = url.charCodeAt(i);
    if (charCode === 37) {
      const queryIndex = url.indexOf("?", i);
      const hashIndex = url.indexOf("#", i);
      const end = queryIndex === -1 ? hashIndex === -1 ? undefined : hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
      const path = url.slice(start, end);
      const decoded = tryDecode(path, decodeURIWithPreservedPercent);
      if (/%(?![0-9A-Fa-f]{2})/.test(path)) {
        const rewritten = new URL("http://localhost");
        rewritten.pathname = decoded.replace(/[\\\t\n\r]/g, encodeURIComponent);
        if (tryDecode(rewritten.pathname, decodeURIWithPreservedPercent) !== decoded)
          return tryDecode(path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"), decodeURIWithPreservedPercent);
      }
      return decoded;
    } else if (charCode === 63 || charCode === 35)
      break;
  }
  return url.slice(start, i);
};
var getPathNoStrict = (request) => {
  const result = getPath(request);
  return result.length > 1 && result.at(-1) === "/" ? result.slice(0, -1) : result;
};
var mergePath = (base, sub, ...rest) => {
  if (rest.length)
    sub = mergePath(sub, ...rest);
  return `${base?.[0] === "/" ? "" : "/"}${base}${sub === "/" ? "" : `${base?.at(-1) === "/" ? "" : "/"}${sub?.[0] === "/" ? sub.slice(1) : sub}`}`;
};
var checkOptionalParameter = (path) => {
  if (path.charCodeAt(path.length - 1) !== 63 || !path.includes(":"))
    return null;
  const segments = path.split("/");
  const results = [];
  let basePath = "";
  segments.forEach((segment) => {
    if (segment !== "" && !/\:/.test(segment))
      basePath += "/" + segment;
    else if (/\:/.test(segment)) {
      if (segment.charCodeAt(segment.length - 1) === 63) {
        if (results.length === 0 && basePath === "")
          results.push("/");
        else
          results.push(basePath);
        const optionalSegment = segment.slice(0, -1);
        basePath += "/" + optionalSegment;
        results.push(basePath);
      } else
        basePath += "/" + segment;
    }
  });
  return results.filter((v, i, a) => a.indexOf(v) === i);
};
var tryDecodeURIComponent = (str) => str.indexOf("%") !== -1 ? tryDecode(str, decodeURIComponent_) : str;
var _decodeURI = (value) => {
  if (value.indexOf("+") !== -1)
    value = value.replace(/\+/g, " ");
  return tryDecodeURIComponent(value);
};
var _getQueryParam = (url, key, multiple) => {
  const hashIndex = url.indexOf("#", 8);
  if (hashIndex !== -1)
    url = url.slice(0, hashIndex);
  let encoded;
  if (!multiple && key && !/[%+&=]/.test(key)) {
    const queryIndex = url.indexOf("?", 8);
    let keyIndex2 = queryIndex;
    if (keyIndex2 === -1)
      return;
    if (!url.startsWith(key, keyIndex2 + 1))
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    while (keyIndex2 !== -1) {
      const trailingKeyCode = url.charCodeAt(keyIndex2 + key.length + 1);
      if (trailingKeyCode === 61 || trailingKeyCode === 38 || isNaN(trailingKeyCode)) {
        if (keyIndex2 > queryIndex && /(?:^|&)[^=&]*[%+]/.test(url.slice(queryIndex + 1, keyIndex2)))
          break;
        if (trailingKeyCode === 61) {
          const valueIndex = keyIndex2 + key.length + 2;
          const endIndex = url.indexOf("&", valueIndex);
          return _decodeURI(url.slice(valueIndex, endIndex === -1 ? undefined : endIndex));
        }
        return "";
      }
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    }
    encoded = /[%+]/.test(url);
    if (!encoded)
      return;
  }
  const results = Object.create(null);
  encoded ??= /[%+]/.test(url);
  let keyIndex = url.indexOf("?", 8);
  while (keyIndex !== -1) {
    const nextKeyIndex = url.indexOf("&", keyIndex + 1);
    let valueIndex = url.indexOf("=", keyIndex);
    if (valueIndex > nextKeyIndex && nextKeyIndex !== -1)
      valueIndex = -1;
    let name = url.slice(keyIndex + 1, valueIndex === -1 ? nextKeyIndex === -1 ? undefined : nextKeyIndex : valueIndex);
    if (encoded)
      name = _decodeURI(name);
    keyIndex = nextKeyIndex;
    if (name === "")
      continue;
    let value;
    if (valueIndex === -1)
      value = "";
    else {
      value = url.slice(valueIndex + 1, nextKeyIndex === -1 ? undefined : nextKeyIndex);
      if (encoded)
        value = _decodeURI(value);
    }
    if (multiple) {
      if (!(results[name] && Array.isArray(results[name])))
        results[name] = [];
      results[name].push(value);
    } else
      results[name] ??= value;
  }
  return key ? results[key] : results;
};
var getQueryParam = _getQueryParam;
var getQueryParams = (url, key) => {
  return _getQueryParam(url, key, true);
};
var decodeURIComponent_ = decodeURIComponent;

// node_modules/hono/dist/request.js
var HonoRequest = class {
  raw;
  #validatedData;
  #matchResult;
  routeIndex = 0;
  path;
  bodyCache = {};
  constructor(request, path = "/", matchResult = [[]]) {
    this.raw = request;
    this.path = path;
    this.#matchResult = matchResult;
  }
  param(key) {
    return key ? this.#getDecodedParam(key) : this.#getAllDecodedParams();
  }
  #getDecodedParam(key) {
    const paramKey = this.#matchResult[0][this.routeIndex]?.[1][key];
    const param = this.#getParamValue(paramKey);
    return param && tryDecodeURIComponent(param);
  }
  #getAllDecodedParams() {
    const decoded = {};
    const keys = Object.keys(this.#matchResult[0][this.routeIndex]?.[1] ?? {});
    for (const key of keys) {
      const value = this.#getParamValue(this.#matchResult[0][this.routeIndex][1][key]);
      if (value !== undefined)
        decoded[key] = tryDecodeURIComponent(value);
    }
    return decoded;
  }
  #getParamValue(paramKey) {
    return this.#matchResult[1] ? this.#matchResult[1][paramKey] : paramKey;
  }
  query(key) {
    return getQueryParam(this.url, key);
  }
  queries(key) {
    return getQueryParams(this.url, key);
  }
  header(name) {
    if (name)
      return this.raw.headers.get(name) ?? undefined;
    const headerData = Object.create(null);
    this.raw.headers.forEach((value, key) => {
      headerData[key] = value;
    });
    return headerData;
  }
  async parseBody(options) {
    return parseBody(this, options);
  }
  #cachedBody = (key) => {
    const { bodyCache, raw } = this;
    const cachedBody = bodyCache[key];
    if (cachedBody)
      return cachedBody;
    for (const anyCachedKey in bodyCache)
      return bodyCache[anyCachedKey].then((body) => {
        if (anyCachedKey === "json")
          body = JSON.stringify(body);
        const contentType = anyCachedKey === "formData" ? undefined : raw.headers.get("content-type");
        return new Response(body, { headers: contentType ? { "Content-Type": contentType } : undefined })[key]();
      });
    return bodyCache[key] = raw[key]();
  };
  json() {
    return this.#cachedBody("text").then((text) => JSON.parse(text));
  }
  text() {
    return this.#cachedBody("text");
  }
  arrayBuffer() {
    return this.#cachedBody("arrayBuffer");
  }
  bytes() {
    return this.#cachedBody("arrayBuffer").then((buffer) => new Uint8Array(buffer));
  }
  blob() {
    return this.#cachedBody("blob");
  }
  formData() {
    return this.#cachedBody("formData");
  }
  addValidatedData(target, data) {
    (this.#validatedData ??= {})[target] = data;
  }
  valid(target) {
    return this.#validatedData?.[target];
  }
  get url() {
    return this.raw.url;
  }
  get method() {
    return this.raw.method;
  }
  get [GET_MATCH_RESULT]() {
    return this.#matchResult;
  }
  get matchedRoutes() {
    return this.#matchResult[0].map(([[, route]]) => route);
  }
  get routePath() {
    return this.#matchResult[0].map(([[, route]]) => route)[this.routeIndex].path;
  }
};

// node_modules/hono/dist/utils/html.js
var HtmlEscapedCallbackPhase = {
  Stringify: 1,
  BeforeStream: 2,
  Stream: 3
};
var raw = (value, callbacks) => {
  const escapedString = new String(value);
  escapedString.isEscaped = true;
  escapedString.callbacks = callbacks;
  return escapedString;
};
var resolveCallback = async (str, phase, preserveCallbacks, context, buffer) => {
  if (typeof str === "object" && !(str instanceof String)) {
    if (!(str instanceof Promise))
      str = str.toString();
    if (str instanceof Promise)
      str = await str;
  }
  const callbacks = str.callbacks;
  if (!callbacks?.length)
    return Promise.resolve(str);
  if (buffer)
    buffer[0] += str;
  else
    buffer = [str];
  const resStr = Promise.all(callbacks.map((c) => c({
    phase,
    buffer,
    context
  }))).then((res) => Promise.all(res.filter(Boolean).map((str2) => resolveCallback(str2, phase, false, context, buffer))).then(() => buffer[0]));
  if (preserveCallbacks)
    return raw(await resStr, callbacks);
  else
    return resStr;
};

// node_modules/hono/dist/context.js
var TEXT_PLAIN = "text/plain; charset=UTF-8";
var setDefaultContentType = (contentType, headers) => {
  return {
    "Content-Type": contentType,
    ...headers
  };
};
var createResponseInstance = (body, init) => new Response(body, init);
var Context = class {
  #rawRequest;
  #req;
  env = {};
  #var;
  finalized = false;
  error;
  #status;
  #executionCtx;
  #res;
  #layout;
  #renderer;
  #notFoundHandler;
  #preparedHeaders;
  #matchResult;
  #path;
  constructor(req, options) {
    this.#rawRequest = req;
    if (options) {
      this.#executionCtx = options.executionCtx;
      this.env = options.env;
      this.#notFoundHandler = options.notFoundHandler;
      this.#path = options.path;
      this.#matchResult = options.matchResult;
    }
  }
  get req() {
    this.#req ??= new HonoRequest(this.#rawRequest, this.#path, this.#matchResult);
    return this.#req;
  }
  get event() {
    if (this.#executionCtx && "respondWith" in this.#executionCtx)
      return this.#executionCtx;
    else
      throw Error("This context has no FetchEvent");
  }
  get executionCtx() {
    if (this.#executionCtx)
      return this.#executionCtx;
    else
      throw Error("This context has no ExecutionContext");
  }
  get res() {
    return this.#res ||= createResponseInstance(null, { headers: this.#preparedHeaders ??= new Headers });
  }
  set res(_res) {
    if (this.#res && _res) {
      _res = createResponseInstance(_res.body, _res);
      for (const [k, v] of this.#res.headers.entries()) {
        if (k === "content-type")
          continue;
        if (k === "set-cookie") {
          const cookies = this.#res.headers.getSetCookie();
          _res.headers.delete("set-cookie");
          for (const cookie of cookies)
            _res.headers.append("set-cookie", cookie);
        } else
          _res.headers.set(k, v);
      }
    }
    this.#res = _res;
    this.finalized = true;
  }
  render = (...args) => {
    this.#renderer ??= (content) => this.html(content);
    return this.#renderer(...args);
  };
  setLayout = (layout) => this.#layout = layout;
  getLayout = () => this.#layout;
  setRenderer = (renderer) => {
    this.#renderer = renderer;
  };
  header = (name, value, options) => {
    if (this.finalized && !this.#res.bodyUsed)
      this.#res = createResponseInstance(this.#res.body, this.#res);
    const headers = this.#res ? this.#res.headers : this.#preparedHeaders ??= new Headers;
    if (value === undefined)
      headers.delete(name);
    else if (options?.append)
      headers.append(name, value);
    else
      headers.set(name, value);
  };
  status = (status) => {
    this.#status = status;
  };
  set = (key, value) => {
    this.#var ??= /* @__PURE__ */ new Map;
    this.#var.set(key, value);
  };
  get = (key) => {
    return this.#var ? this.#var.get(key) : undefined;
  };
  get var() {
    if (!this.#var)
      return {};
    return Object.fromEntries(this.#var);
  }
  #newResponse(data, arg, headers) {
    let responseHeaders = this.#res ? new Headers(this.#res.headers) : this.#preparedHeaders;
    if (typeof arg === "object" && arg.headers) {
      responseHeaders ??= new Headers;
      for (const [key, value] of new Headers(arg.headers))
        if (key === "set-cookie")
          responseHeaders.append(key, value);
        else
          responseHeaders.set(key, value);
    }
    if (headers) {
      if (!responseHeaders) {
        let count = 0;
        for (const k in headers)
          if (++count > 1 || typeof headers[k] !== "string") {
            responseHeaders = new Headers;
            break;
          }
      }
      if (responseHeaders)
        for (const k in headers) {
          const v = headers[k];
          if (typeof v === "string")
            responseHeaders.set(k, v);
          else {
            responseHeaders.delete(k);
            for (const v2 of v)
              responseHeaders.append(k, v2);
          }
        }
    }
    const status = typeof arg === "number" ? arg : arg?.status ?? this.#status;
    return createResponseInstance(data, {
      status,
      headers: responseHeaders ?? headers
    });
  }
  newResponse = (...args) => this.#newResponse(...args);
  body = (data, arg, headers) => this.#newResponse(data, arg, headers);
  text = (text, arg, headers) => {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized ? new Response(text) : this.#newResponse(text, arg, setDefaultContentType(TEXT_PLAIN, headers));
  };
  json = (object, arg, headers) => {
    return this.#newResponse(JSON.stringify(object), arg, setDefaultContentType("application/json", headers));
  };
  html = (html, arg, headers) => {
    const res = (html2) => this.#newResponse(html2, arg, setDefaultContentType("text/html; charset=UTF-8", headers));
    return typeof html === "object" ? resolveCallback(html, HtmlEscapedCallbackPhase.Stringify, false, {}).then(res) : res(html);
  };
  redirect = (location, status) => {
    const locationString = String(location);
    this.header("Location", !/[^\x00-\xFF]/.test(locationString) ? locationString : encodeURI(locationString));
    return this.newResponse(null, status ?? 302);
  };
  notFound = () => {
    this.#notFoundHandler ??= () => createResponseInstance();
    return this.#notFoundHandler(this);
  };
};

// node_modules/hono/dist/compose.js
var compose = (middleware, onError, onNotFound) => {
  return (context, next) => {
    let index = -1;
    return dispatch(0);
    async function dispatch(i) {
      if (i <= index)
        throw new Error("next() called multiple times");
      index = i;
      let res;
      let isError = false;
      let handler;
      if (middleware[i]) {
        handler = middleware[i][0][0];
        context.req.routeIndex = i;
      } else
        handler = i === middleware.length && next || undefined;
      if (handler)
        try {
          res = await handler(context, () => dispatch(i + 1));
        } catch (err) {
          if (err instanceof Error && onError) {
            context.error = err;
            res = await onError(err, context);
            isError = true;
          } else
            throw err;
        }
      else if (context.finalized === false && onNotFound)
        res = await onNotFound(context);
      if (res && (context.finalized === false || isError))
        context.res = res;
      return context;
    }
  };
};

// node_modules/hono/dist/helper/route/index.js
var matchedRoutes = (c) => c.req[GET_MATCH_RESULT][0].map(([[, route]]) => route);
var routePath = (c, index) => matchedRoutes(c).at(index ?? c.req.routeIndex)?.path ?? "";

// node_modules/hono/dist/router.js
var METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "patch",
  "query"
];
var MESSAGE_MATCHER_IS_ALREADY_BUILT = "Can not add a route since the matcher is already built.";
var UnsupportedPathError = class extends Error {
};

// node_modules/hono/dist/utils/constants.js
var COMPOSED_HANDLER = "__COMPOSED_HANDLER";

// node_modules/hono/dist/utils/mount.js
var countTrailingSlashes = (path) => {
  let index = path.length;
  while (index > 0 && path.charCodeAt(index - 1) === 47)
    index--;
  return path.length - index;
};
var getPathPrefixLength = (c, pathPrefix, routePath2) => {
  if (!/[:*]/.test(pathPrefix))
    return pathPrefix.length;
  const path = c.req.path;
  const matchResult = c.req[GET_MATCH_RESULT];
  const paramNames = /* @__PURE__ */ new Set;
  let length = 0;
  for (const part of splitRoutingPath(pathPrefix)) {
    if (part[0] === ":" && part.endsWith("}?"))
      throw new Error(`mount(): Optional regular expression parameters are not supported in "${routePath2}".`);
    const pattern = getPattern(part);
    if (pattern && pattern !== "*") {
      const name = pattern[1];
      if (paramNames.has(name))
        throw new Error(`mount(): Duplicate path parameter "${name}" in "${routePath2}".`);
      paramNames.add(name);
    }
    if (pattern && pattern !== "*" && pattern[2] !== true) {
      const value = matchResult.length === 2 ? matchResult[1][matchResult[0][c.req.routeIndex][1][pattern[1]]] : matchResult[0][c.req.routeIndex][1][pattern[1]];
      length += value.length + 1;
    } else if (pattern || part.endsWith("*")) {
      const end = path.indexOf("/", length + 1);
      length = end === -1 ? path.length : end;
    } else
      length += part.length + 1;
  }
  return length;
};
var createMountedRequest = (c, pathPrefix, routePath2) => {
  if (/[^/]\*$/.test(routePath2))
    throw new Error(`mount(): Wildcard must follow "/" in "${routePath2}".`);
  const prefixLength = getPathPrefixLength(c, pathPrefix, routePath2);
  const path = c.req.path.slice(prefixLength) || "/";
  if (prefixLength > c.req.path.length || path[0] !== "/" || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path))
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawUrl = c.req.raw.url;
  if (/^[^/?#]*\/\/[^/?#\\]*[?#\\]/.test(rawUrl))
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawPathEnd = rawUrl.search(/[?#]/);
  const rawTrailingSlashes = countTrailingSlashes(rawPathEnd === -1 ? rawUrl : rawUrl.slice(0, rawPathEnd));
  if (rawTrailingSlashes > 1 && countTrailingSlashes(c.req.path) === rawTrailingSlashes - 1)
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const url = new URL(rawUrl);
  url.pathname = path.replace(/[\\\t\n\r]/g, encodeURIComponent);
  if (path.includes("%")) {
    let decoded;
    try {
      decoded = decodeURI(path);
    } catch {}
    if (decoded === undefined) {
      if (tryDecode(url.pathname, (value) => decodeURI(value.replace(/%25/g, "%2525"))) !== path)
        throw new HTTPException(400, { message: "Invalid mounted path" });
    }
  }
  return new Request(url, c.req.raw);
};

// node_modules/hono/dist/hono-base.js
var notFoundHandler = (c) => {
  return c.text("404 Not Found", 404);
};
var errorHandler = (err, c) => {
  if ("getResponse" in err) {
    const res = err.getResponse();
    return c.newResponse(res.body, res);
  }
  console.error(err);
  return c.text("Internal Server Error", 500);
};
var Hono = class Hono2 {
  get;
  post;
  put;
  delete;
  options;
  patch;
  query;
  all;
  on;
  use;
  router;
  getPath;
  _basePath = "/";
  #path = "/";
  routes = [];
  constructor(options = {}) {
    [...METHODS, "all"].forEach((method) => {
      this[method] = (args1, ...args) => {
        const methodName = method.toUpperCase();
        if (typeof args1 === "string")
          this.#path = args1;
        else
          this.#addRoute(methodName, this.#path, args1);
        args.forEach((handler) => {
          this.#addRoute(methodName, this.#path, handler);
        });
        return this;
      };
    });
    this.on = (method, path, ...handlers) => {
      for (const p of [path].flat()) {
        this.#path = p;
        for (const m of [method].flat()) {
          const methodName = m.toUpperCase();
          for (const handler of handlers)
            this.#addRoute(methodName, this.#path, handler);
        }
      }
      return this;
    };
    this.use = (arg1, ...handlers) => {
      if (typeof arg1 === "string")
        this.#path = arg1;
      else {
        this.#path = "*";
        handlers.unshift(arg1);
      }
      handlers.forEach((handler) => {
        this.#addRoute("ALL", this.#path, handler);
      });
      return this;
    };
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
    this.getPath = strict ?? true ? options.getPath ?? getPath : getPathNoStrict;
  }
  #clone() {
    const clone = new Hono2({
      router: this.router,
      getPath: this.getPath
    });
    clone.errorHandler = this.errorHandler;
    clone.#notFoundHandler = this.#notFoundHandler;
    clone.routes = this.routes;
    return clone;
  }
  #notFoundHandler = notFoundHandler;
  errorHandler = errorHandler;
  route(path, app) {
    const subApp = this.basePath(path);
    app.routes.map((r) => {
      let handler;
      if (app.errorHandler === errorHandler)
        handler = r.handler;
      else {
        handler = async (c, next) => (await compose([], app.errorHandler)(c, () => r.handler(c, next))).res;
        handler[COMPOSED_HANDLER] = r.handler;
      }
      subApp.#addRoute(r.method, r.path, handler, r.basePath);
    });
    return this;
  }
  basePath(path) {
    const subApp = this.#clone();
    subApp._basePath = mergePath(this._basePath, path);
    return subApp;
  }
  onError = (handler) => {
    this.errorHandler = handler;
    return this;
  };
  notFound = (handler) => {
    this.#notFoundHandler = handler;
    return this;
  };
  mount(path, applicationHandler, options) {
    let replaceRequest;
    let optionHandler;
    if (options) {
      if (typeof options === "function")
        optionHandler = options;
      else {
        optionHandler = options.optionHandler;
        if (options.replaceRequest === false)
          replaceRequest = (request) => request;
        else
          replaceRequest = options.replaceRequest;
      }
    }
    const getOptions = optionHandler ? (c) => {
      const options2 = optionHandler(c);
      return Array.isArray(options2) ? options2 : [options2];
    } : (c) => {
      let executionContext = undefined;
      try {
        executionContext = c.executionCtx;
      } catch {}
      return [c.env, executionContext];
    };
    const defaultReplaceRequest = (c) => {
      const mountedRoutePath = routePath(c);
      return createMountedRequest(c, mountedRoutePath.replace(/\/?\*$/, ""), mountedRoutePath);
    };
    const handler = async (c, next) => {
      const res = await applicationHandler(replaceRequest ? replaceRequest(c.req.raw) : defaultReplaceRequest(c), ...getOptions(c));
      if (res)
        return res;
      await next();
    };
    this.#addRoute("ALL", mergePath(path, "*"), handler);
    return this;
  }
  #addRoute(method, path, handler, baseRoutePath) {
    path = mergePath(this._basePath, path);
    const r = {
      basePath: baseRoutePath !== undefined ? mergePath(this._basePath, baseRoutePath) : this._basePath,
      path,
      method,
      handler
    };
    this.router.add(method, path, [handler, r]);
    this.routes.push(r);
  }
  #handleError(err, c) {
    if (err instanceof Error)
      return this.errorHandler(err, c);
    throw err;
  }
  #dispatch(request, executionCtx, env, method) {
    if (method === "HEAD")
      return (async () => new Response(null, await this.#dispatch(request, executionCtx, env, "GET")))();
    const path = this.getPath(request, { env });
    const matchResult = this.router.match(method, path);
    const c = new Context(request, {
      path,
      matchResult,
      env,
      executionCtx,
      notFoundHandler: this.#notFoundHandler
    });
    if (matchResult[0].length === 1) {
      let res;
      try {
        res = matchResult[0][0][0][0](c, async () => {
          c.res = await this.#notFoundHandler(c);
        });
      } catch (err) {
        return this.#handleError(err, c);
      }
      return res instanceof Promise ? res.then((resolved) => resolved || (c.finalized ? c.res : this.#notFoundHandler(c))).catch((err) => this.#handleError(err, c)) : res ?? this.#notFoundHandler(c);
    }
    const composed = compose(matchResult[0], this.errorHandler, this.#notFoundHandler);
    return (async () => {
      try {
        const context = await composed(c);
        if (!context.finalized)
          throw new Error("Context is not finalized. Did you forget to return a Response object or `await next()`?");
        return context.res;
      } catch (err) {
        return this.#handleError(err, c);
      }
    })();
  }
  fetch = (request, ...rest) => {
    return this.#dispatch(request, rest[1], rest[0], request.method);
  };
  request = (input, requestInit, Env, executionCtx) => {
    if (input instanceof Request)
      return this.fetch(requestInit ? new Request(input, requestInit) : input, Env, executionCtx);
    input = input.toString();
    return this.fetch(new Request(/^https?:\/\//.test(input) ? input : `http://localhost${mergePath("/", input)}`, requestInit), Env, executionCtx);
  };
  fire = () => {
    addEventListener("fetch", (event) => {
      event.respondWith(this.#dispatch(event.request, event, undefined, event.request.method));
    });
  };
};

// node_modules/hono/dist/router/utils.js
var createNullObject = () => Object.create(null);

// node_modules/hono/dist/router/reg-exp-router/matcher.js
var emptyParam = [];
function match(method, path) {
  const matchers = this.buildAllMatchers();
  const match2 = (method2, path2) => {
    const matcher = matchers[method2] || matchers["ALL"];
    const staticMatch = matcher[2][path2];
    if (staticMatch)
      return staticMatch;
    const match3 = path2.match(matcher[0]);
    if (!match3)
      return [[], emptyParam];
    const index = match3.indexOf("", 1);
    return [matcher[1][index], match3];
  };
  this.match = match2;
  return match2(method, path);
}

// node_modules/hono/dist/router/reg-exp-router/node.js
var LABEL_REG_EXP_STR = "[^/]+";
var ONLY_WILDCARD_REG_EXP_STR = "[^]*";
var TAIL_WILDCARD_REG_EXP_STR = "(?:|/[^]*)";
var PATH_ERROR = Symbol();
var regExpMetaChars = /* @__PURE__ */ new Set(".\\+*[^]$()");
function compareKey(a, b) {
  if (a.length === 1)
    return b.length === 1 ? a < b ? -1 : 1 : -1;
  if (b.length === 1)
    return 1;
  if (a === "[^]*" || a === "(?:|/[^]*)")
    return b === "[^]*" ? -1 : 1;
  else if (b === "[^]*" || b === "(?:|/[^]*)")
    return -1;
  if (a === "[^/]+")
    return 1;
  else if (b === "[^/]+")
    return -1;
  return a.length === b.length ? a < b ? -1 : 1 : b.length - a.length;
}
var Node = class Node2 {
  #index;
  #varIndex;
  #children = createNullObject();
  insert(tokens, index, paramMap, context, keys) {
    let node = this;
    for (let i = 0, len = tokens.length;i < len; i++) {
      const token = tokens[i];
      const pattern = token.length === 1 ? token === "*" ? i === len - 1 ? [
        "",
        "",
        ONLY_WILDCARD_REG_EXP_STR
      ] : [
        "",
        "",
        LABEL_REG_EXP_STR
      ] : null : token === "/*" ? [
        "",
        "",
        TAIL_WILDCARD_REG_EXP_STR
      ] : token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
      let nextNode;
      if (pattern) {
        const name = pattern[1];
        let regexpStr = pattern[2] || "[^/]+";
        if (name && pattern[2]) {
          if (new RegExp(regexpStr).test(""))
            throw PATH_ERROR;
          regexpStr = regexpStr.replace(/^\((?!\?:)(?=[^)]+\)$)/, "(?:");
          if (/\((?!\?:)/.test(regexpStr))
            throw PATH_ERROR;
          if (regexpStr.length === 1 && regExpMetaChars.has(regexpStr))
            throw PATH_ERROR;
        }
        keys.push(regexpStr);
        nextNode = node.#children[regexpStr];
        if (!nextNode) {
          if (regexpStr !== "[^]*" && regexpStr !== "(?:|/[^]*)") {
            for (const k in node.#children)
              if ((regexpStr.length > 1 || k.length > 1) && k !== "[^]*" && k !== "(?:|/[^]*)")
                throw PATH_ERROR;
          }
          nextNode = node.#children[regexpStr] = new Node2;
        }
        if (name !== "") {
          nextNode.#varIndex ??= context.varIndex++;
          paramMap.push([name, nextNode.#varIndex]);
        }
      } else {
        keys.push(token);
        nextNode = node.#children[token];
        if (!nextNode) {
          for (const k in node.#children)
            if (k.length > 1 && k !== "[^]*" && k !== "(?:|/[^]*)")
              throw PATH_ERROR;
          nextNode = node.#children[token] = new Node2;
        }
      }
      node = nextNode;
    }
    if (node.#index !== undefined)
      throw PATH_ERROR;
    node.#index = index;
  }
  buildRegExpStr() {
    const strList = Object.keys(this.#children).sort(compareKey).map((k) => {
      const c = this.#children[k];
      const childStr = c.buildRegExpStr();
      return childStr === "" ? "" : (typeof c.#varIndex === "number" ? `(${k})@${c.#varIndex}` : regExpMetaChars.has(k) ? `\\${k}` : k) + childStr;
    }).filter(Boolean);
    if (typeof this.#index === "number" && this.#index !== -1)
      strList.unshift(`#${this.#index}`);
    if (strList.length === 0)
      return "";
    if (strList.length === 1)
      return strList[0];
    return "(?:" + strList.join("|") + ")";
  }
};

// node_modules/hono/dist/router/reg-exp-router/trie.js
var Trie = class {
  #context = { varIndex: 0 };
  #root = new Node;
  #index = 0;
  paths = createNullObject();
  insert(path, isStatic) {
    const keys = [];
    if (isStatic) {
      this.#root.insert(path.split(""), -1, [], this.#context, keys);
      this.paths[path] = [
        -1,
        [],
        keys
      ];
      return;
    }
    const paramAssoc = [];
    const groups = [];
    let markedPath = path;
    for (let i = 0;; ) {
      let replaced = false;
      markedPath = markedPath.replace(/\{(?:\{[\d,]+\}|[^}])+\}/g, (m) => {
        const mark = `@\\${i}`;
        groups[i] = [mark, m];
        i++;
        replaced = true;
        return mark;
      });
      if (!replaced)
        break;
    }
    const tokens = markedPath.match(/(?::[^\/]+)|(?:\/\*$)|./gs) || [];
    for (let i = groups.length - 1;i >= 0; i--) {
      const [mark] = groups[i];
      for (let j = tokens.length - 1;j >= 0; j--)
        if (tokens[j].indexOf(mark) !== -1) {
          tokens[j] = tokens[j].replace(mark, groups[i][1]);
          break;
        }
    }
    this.#root.insert(tokens, this.#index, paramAssoc, this.#context, keys);
    this.paths[path] = [
      this.#index++,
      paramAssoc,
      keys
    ];
  }
  buildRegExp() {
    let regexp = this.#root.buildRegExpStr();
    if (regexp === "")
      return [
        /^$/,
        [],
        []
      ];
    let captureIndex = 0;
    const indexReplacementMap = [];
    const paramReplacementMap = [];
    regexp = regexp.replace(/#(\d+)|@(\d+)|\.\*\$/g, (_, handlerIndex, paramIndex) => {
      if (handlerIndex !== undefined) {
        indexReplacementMap[++captureIndex] = Number(handlerIndex);
        return "$()";
      }
      if (paramIndex !== undefined) {
        paramReplacementMap[Number(paramIndex)] = ++captureIndex;
        return "";
      }
      return "";
    });
    return [
      new RegExp(`^${regexp}`),
      indexReplacementMap,
      paramReplacementMap
    ];
  }
};

// node_modules/hono/dist/router/reg-exp-router/router.js
function endsWithWildcard(keys) {
  const tail = keys[keys.length - 1];
  return tail === "[^]*" || tail === "(?:|/[^]*)";
}
function covers(wildcard, target) {
  const last = wildcard.length - 1;
  for (let i = 0;i < last; i++)
    if (wildcard[i] !== target[i])
      return false;
  return wildcard[last] === "[^]*" || target.length === last || target[last] === "/";
}
var RegExpRouter = class {
  name = "RegExpRouter";
  #handlers;
  #tries;
  constructor() {
    this.#handlers = { ["ALL"]: [] };
    this.#tries = { ["ALL"]: new Trie };
  }
  #insertPath(method, path) {
    try {
      this.#tries[method].insert(path, !/\*|\/:/.test(path));
    } catch (e) {
      throw e === PATH_ERROR ? new UnsupportedPathError(path) : e;
    }
  }
  add(method, path, handler) {
    const handlers = this.#handlers;
    if (!handlers)
      throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    const tries = this.#tries;
    if (!handlers[method]) {
      tries[method] = new Trie;
      handlers[method] = [...handlers["ALL"]];
      for (const p in tries["ALL"].paths)
        this.#insertPath(method, p);
    }
    if (path === "/*")
      path = "*";
    const methods = method === "ALL" ? Object.keys(handlers) : [method];
    const paths = checkOptionalParameter(path) || [path];
    for (const path2 of paths)
      for (const m of methods) {
        if (!tries[m].paths[path2])
          this.#insertPath(m, path2);
        handlers[m].push([handler, path2]);
      }
  }
  match = match;
  buildAllMatchers() {
    const matchers = createNullObject();
    for (const method of Object.keys(this.#handlers))
      matchers[method] = this.#buildMatcher(method);
    this.#handlers = this.#tries = undefined;
    return matchers;
  }
  #buildMatcher(method) {
    const handlers = this.#handlers[method];
    const trie = this.#tries[method];
    const staticMap = createNullObject();
    const handlerData = [];
    const [regexp, indexReplacementMap, paramReplacementMap] = trie.buildRegExp();
    const own = createNullObject();
    const entries = handlers.map(([h, p], i) => {
      (own[p] ??= []).push(i);
      return [h, trie.paths[p][1].reduceRight((map, [key, varIndex]) => {
        map[key] = paramReplacementMap[varIndex];
        return map;
      }, createNullObject())];
    });
    const wildcards = Object.keys(own).filter((p) => endsWithWildcard(trie.paths[p][2]));
    for (const path in trie.paths) {
      const [index, , keys] = trie.paths[path];
      const indexes = [...own[path]];
      for (const p of wildcards)
        if (p !== path && covers(trie.paths[p][2], keys))
          indexes.push(...own[p]);
      const data = indexes.sort((a, b) => a - b).map((i) => entries[i]);
      if (index === -1) {
        const last = Math.max(-1, ...data.flatMap(([, map]) => Object.values(map)));
        staticMap[path] = [data, last === -1 ? emptyParam : path.match(regexp).slice(0, last + 1)];
      } else
        handlerData[index] = data;
    }
    return [
      regexp,
      indexReplacementMap.map((i) => handlerData[i]),
      staticMap
    ];
  }
};

// node_modules/hono/dist/router/smart-router/router.js
var SmartRouter = class {
  name = "SmartRouter";
  #routers = [];
  #routes = [];
  constructor(init) {
    this.#routers = init.routers;
  }
  add(method, path, handler) {
    if (!this.#routes)
      throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    this.#routes.push([
      method,
      path,
      handler
    ]);
  }
  match(method, path) {
    if (!this.#routes)
      throw new Error("Fatal error");
    const routers = this.#routers;
    const routes = this.#routes;
    const len = routers.length;
    let i = 0;
    let res;
    for (;i < len; i++) {
      const router = routers[i];
      try {
        for (let i2 = 0, len2 = routes.length;i2 < len2; i2++)
          router.add(...routes[i2]);
        res = router.match(method, path);
      } catch (e) {
        if (e instanceof UnsupportedPathError)
          continue;
        throw e;
      }
      this.match = router.match.bind(router);
      this.#routers = [router];
      this.#routes = undefined;
      break;
    }
    if (i === len)
      throw new Error("Fatal error");
    this.name = `SmartRouter + ${this.activeRouter.name}`;
    return res;
  }
  get activeRouter() {
    if (this.#routes || this.#routers.length !== 1)
      throw new Error("No active router has been determined yet.");
    return this.#routers[0];
  }
};

// node_modules/hono/dist/router/trie-router/node.js
var emptyParams = createNullObject();
var order = 0;
var Node3 = class Node4 {
  #methods = [];
  #children = createNullObject();
  #patterns = [];
  #pattern;
  #params = emptyParams;
  insert(method, path, handler) {
    let curNode = this;
    const parts = splitRoutingPath(path);
    const possibleKeys = /* @__PURE__ */ new Set;
    let i = 0;
    for (const p of parts) {
      const nextP = parts[++i];
      const pattern = getPattern(p, nextP) || (nextP === undefined && p && p.indexOf("*") === p.length - 1 ? p : null);
      const isParam = Array.isArray(pattern);
      const key = isParam ? pattern[0] : pattern || p;
      const child = curNode.#children[key] ||= new Node4;
      if (pattern && !child.#pattern) {
        child.#pattern = pattern;
        curNode.#patterns.push(child);
      }
      curNode = child;
      if (isParam)
        possibleKeys.add(pattern[1]);
    }
    const methodMap = createNullObject();
    methodMap[method] = {
      handler,
      possibleKeys: [...possibleKeys],
      score: ++order
    };
    curNode.#methods.push(methodMap);
  }
  #pushHandlerSets(handlerSets, node, method, nodeParams, params) {
    for (let i = 0, len = node.#methods.length;i < len; i++) {
      const m = node.#methods[i];
      const handlerSet = m[method] || m["ALL"];
      if (handlerSet) {
        handlerSet.params = createNullObject();
        handlerSets.push(handlerSet);
        for (let i2 = 0, len2 = handlerSet.possibleKeys.length;i2 < len2; i2++) {
          const key = handlerSet.possibleKeys[i2];
          handlerSet.params[key] = params?.[key] && !i2 ? params[key] : nodeParams[key] ?? params?.[key];
        }
      }
    }
  }
  search(method, path) {
    const handlerSets = [];
    this.#params = emptyParams;
    let curNodes = [this];
    const parts = splitPath(path);
    const curNodesQueue = [];
    const len = parts.length;
    let partOffsets = null;
    for (let i = 0;i < len; i++) {
      const part = parts[i];
      const isLast = i === len - 1;
      const tempNodes = [];
      for (let j = 0, len2 = curNodes.length;j < len2; j++) {
        const node = curNodes[j];
        const nextNode = node.#children[part];
        if (nextNode) {
          nextNode.#params = node.#params;
          if (isLast) {
            if (nextNode.#children["*"])
              this.#pushHandlerSets(handlerSets, nextNode.#children["*"], method, node.#params);
            this.#pushHandlerSets(handlerSets, nextNode, method, node.#params);
          } else
            tempNodes.push(nextNode);
        }
        for (const child of node.#patterns) {
          const pattern = child.#pattern;
          const params = node.#params === emptyParams ? {} : { ...node.#params };
          if (typeof pattern === "string") {
            if (pattern === "*" || part.startsWith(pattern.slice(0, -1))) {
              this.#pushHandlerSets(handlerSets, child, method, node.#params);
              if (pattern === "*") {
                child.#params = params;
                tempNodes.push(child);
              }
            }
            continue;
          }
          const [, name, matcher] = pattern;
          if (!part && matcher === true)
            continue;
          if (matcher !== true) {
            if (!partOffsets) {
              partOffsets = [];
              let offset = path[0] === "/" ? 1 : 0;
              for (let p = 0;p < len; p++) {
                partOffsets[p] = offset;
                offset += parts[p].length + 1;
              }
            }
            const restPathString = path.slice(partOffsets[i]);
            const m = matcher.exec(restPathString);
            if (m) {
              if (!Object.hasOwn(params, name))
                params[name] = m[0];
              this.#pushHandlerSets(handlerSets, child, method, node.#params, params);
              if (m[0].length === restPathString.length && child.#children["*"])
                this.#pushHandlerSets(handlerSets, child.#children["*"], method, node.#params, params);
              for (const _ in child.#children) {
                child.#params = params;
                const componentCount = m[0].match(/\//g)?.length ?? 0;
                (curNodesQueue[componentCount] ||= []).push(child);
                break;
              }
              continue;
            }
          }
          if (matcher === true || matcher.test(part)) {
            if (!Object.hasOwn(params, name))
              params[name] = part;
            if (isLast) {
              this.#pushHandlerSets(handlerSets, child, method, params, node.#params);
              if (child.#children["*"])
                this.#pushHandlerSets(handlerSets, child.#children["*"], method, params, node.#params);
            } else {
              child.#params = params;
              tempNodes.push(child);
            }
          }
        }
      }
      const shifted = curNodesQueue.shift();
      curNodes = shifted ? tempNodes.concat(shifted) : tempNodes;
    }
    if (handlerSets[1])
      handlerSets.sort((a, b) => {
        return a.score - b.score;
      });
    return [handlerSets.map(({ handler, params }) => [handler, params])];
  }
};

// node_modules/hono/dist/router/trie-router/router.js
var TrieRouter = class {
  name = "TrieRouter";
  #node = new Node3;
  add(method, path, handler) {
    for (const result of checkOptionalParameter(path) || [path])
      this.#node.insert(method, result, handler);
  }
  match(method, path) {
    return this.#node.search(method, path);
  }
};

// node_modules/hono/dist/hono.js
var Hono3 = class extends Hono {
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter, new TrieRouter] });
  }
};

// src/lib/market/types.ts
var INTERVAL_MINUTES = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440
};
function intervalMs(interval) {
  return (INTERVAL_MINUTES[interval] ?? 1440) * 60000;
}
function priceDecimals(market, canonical, price) {
  if (market === "forex") {
    const quoteCcy = canonical.replace("=X", "").slice(3, 6);
    return quoteCcy === "JPY" ? 3 : 5;
  }
  if (market === "crypto") {
    if (price >= 1000)
      return 2;
    if (price >= 1)
      return 4;
    return 6;
  }
  if (market === "hk")
    return 3;
  if (market === "global")
    return 2;
  return price < 1 ? 4 : 2;
}
function roundPrice(market, canonical, price, extraDigits = 0) {
  const d = priceDecimals(market, canonical, price) + extraDigits;
  const f = 10 ** d;
  return Math.round(price * f) / f;
}

// apps/worker/src/db/repo.ts
var parse = (raw2, fallback) => {
  if (raw2 == null)
    return fallback;
  if (typeof raw2 !== "string")
    return raw2;
  try {
    return JSON.parse(raw2);
  } catch {
    return fallback;
  }
};
var bool = (v) => v === 1 || v === true || v === "1";
var num = (v) => v == null ? null : Number(v);
var str = (v) => v == null ? null : String(v);
var num0 = (v) => v == null ? 0 : Number(v);
function orderFromRow(r) {
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    symbol: String(r.symbol),
    market: String(r.market),
    side: r.side,
    type: r.type,
    qty: num0(r.qty),
    limitPrice: num(r.limit_price),
    status: r.status,
    filledPrice: num(r.filled_price),
    filledQty: num(r.filled_qty),
    fee: num0(r.fee),
    note: str(r.note),
    source: String(r.source ?? "manual"),
    createdAt: num0(r.created_at),
    filledAt: num(r.filled_at)
  };
}
function accountFromRow(r) {
  return { id: String(r.id), name: String(r.name), baseCurrency: String(r.base_currency ?? "USD"), cash: num0(r.cash), startingCash: num0(r.starting_cash), createdAt: num0(r.created_at) };
}
function taskFromRow(r) {
  return {
    id: String(r.id),
    userId: str(r.user_id),
    name: str(r.name),
    symbols: parse(r.symbols, []),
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
    createdAt: num0(r.created_at)
  };
}
function connectionFromRow(r) {
  return {
    id: String(r.id),
    brokerId: String(r.broker_id),
    name: String(r.name),
    environment: r.environment === "live" ? "live" : "paper",
    credentials: String(r.credentials),
    mandate: String(r.mandate ?? "{}"),
    status: String(r.status ?? "untested"),
    lastTestedAt: num(r.last_tested_at),
    lastTestMessage: str(r.last_test_message),
    createdAt: num0(r.created_at)
  };
}
function notificationFromRow(r) {
  return { id: String(r.id), type: String(r.type), title: String(r.title), body: str(r.body), refId: str(r.ref_id), read: bool(r.read), createdAt: num0(r.created_at) };
}
function memoryFromRow(r) {
  return { id: String(r.id), kind: String(r.kind), content: String(r.content), entities: parse(r.entities, []), source: String(r.source ?? "chat"), createdAt: num0(r.created_at), lastUsedAt: num(r.last_used_at), useCount: num0(r.use_count), pinned: bool(r.pinned) };
}
function attachmentFromRow(r, withData) {
  const data = r.data;
  return { id: String(r.id), sessionId: String(r.session_id), messageId: str(r.message_id), name: String(r.name), mime: String(r.mime), size: num0(r.size), data: withData && data != null ? data instanceof Uint8Array ? data : new Uint8Array(data) : null, analysis: parse(r.analysis, null), createdAt: num0(r.created_at) };
}
function backtestFromRow(r) {
  return { id: String(r.id), symbol: String(r.symbol), market: String(r.market), strategy: String(r.strategy), timeframe: str(r.timeframe), params: String(r.params ?? "{}"), result: String(r.result), createdAt: num0(r.created_at) };
}
function signalFromRow(r) {
  return {
    id: String(r.id),
    symbol: String(r.symbol),
    market: String(r.market),
    timeframe: String(r.timeframe),
    direction: String(r.direction),
    strength: num0(r.strength),
    grade: str(r.grade),
    setup: str(r.setup),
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
    edgeR: num(r.edge_r),
    costPct: num(r.cost_pct),
    costR: num(r.cost_r),
    dataQuality: parse(r.data_quality, null),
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
    status: r.status ?? "open",
    exitReason: str(r.exit_reason),
    exitTs: num(r.exit_ts),
    exitPrice: num(r.exit_price),
    entryPrice: num(r.entry_price),
    pnlPct: num(r.pnl_pct),
    rMultiple: num(r.r_multiple),
    netR: num(r.net_r),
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
    indicators: parse(r.indicators, null)
  };
}
var SIGNAL_WITH_PLAN = "SELECT s.*, p.plan AS plan, p.indicators AS indicators FROM signals s LEFT JOIN signal_plans p ON p.signal_id = s.id";
function chatSessionFromRow(r) {
  return { id: String(r.id), title: String(r.title), createdAt: num0(r.created_at), updatedAt: num(r.updated_at) ?? num0(r.created_at), messageCount: num0(r.message_count), summary: str(r.summary) };
}
function chatMessageFromRow(r) {
  return { id: String(r.id), sessionId: String(r.session_id), role: String(r.role), content: String(r.content), toolName: str(r.tool_name), toolArgs: str(r.tool_args), toolMeta: str(r.tool_meta), createdAt: num0(r.created_at), attachments: parse(r.attachments, []) };
}
function createRepo(db, userId = null) {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const first = async (sql, ...args) => await db.prepare(sql).bind(...args).first() ?? null;
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
  const uid = () => crypto.randomUUID();
  const now = () => Date.now();
  const USER_SETTINGS = new Set(["kill_switch", "market_data_order"]);
  const settingKey = (key) => userId && USER_SETTINGS.has(key) ? `user:${userId}:${key}` : key;
  const changed = async (r, id, status) => {
    const n = Number(r?.meta?.changes);
    if (Number.isFinite(n))
      return n > 0;
    return (await first("SELECT status FROM paper_orders WHERE id = ?", id))?.status === status;
  };
  const repo = {
    userId,
    async listAccounts() {
      if (userId)
        return (await all("SELECT * FROM paper_accounts WHERE user_id = ? ORDER BY created_at ASC", userId)).map(accountFromRow);
      return (await all("SELECT * FROM paper_accounts ORDER BY created_at ASC")).map(accountFromRow);
    },
    async getAccount(id) {
      const r = userId ? await first("SELECT * FROM paper_accounts WHERE id = ? AND user_id = ?", id, userId) : await first("SELECT * FROM paper_accounts WHERE id = ?", id);
      return r ? accountFromRow(r) : null;
    },
    async createAccount({ name, baseCurrency, startingCash }) {
      const row = { id: uid(), name, baseCurrency, cash: startingCash, startingCash, createdAt: now() };
      await run("INSERT INTO paper_accounts (id, user_id, name, base_currency, cash, starting_cash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", row.id, userId, row.name, row.baseCurrency, row.cash, row.startingCash, row.createdAt);
      return row;
    },
    async deleteAccount(id) {
      if (userId && !await this.getAccount(id))
        return;
      await run("DELETE FROM paper_orders WHERE account_id = ?", id);
      await run("DELETE FROM paper_accounts WHERE id = ?", id);
    },
    async listOrders(accountId) {
      if (userId && !await this.getAccount(accountId))
        return [];
      return (await all("SELECT * FROM paper_orders WHERE account_id = ? ORDER BY created_at ASC, id ASC", accountId)).map(orderFromRow);
    },
    async getOrder(id) {
      const r = userId ? await first("SELECT o.* FROM paper_orders o JOIN paper_accounts a ON a.id = o.account_id WHERE o.id = ? AND a.user_id = ?", id, userId) : await first("SELECT * FROM paper_orders WHERE id = ?", id);
      return r ? orderFromRow(r) : null;
    },
    async listPendingLimitOrders(accountId) {
      if (userId && !await this.getAccount(accountId))
        return [];
      return (await all("SELECT * FROM paper_orders WHERE account_id = ? AND status = 'pending' ORDER BY created_at ASC", accountId)).map(orderFromRow);
    },
    async createOrder(input) {
      if (userId && !await this.getAccount(input.accountId))
        throw new Error("Account not found");
      const row = { id: uid(), ...input, status: "pending", filledPrice: null, filledQty: null, fee: 0, createdAt: now(), filledAt: null };
      await run("INSERT INTO paper_orders (id, account_id, symbol, market, side, type, qty, limit_price, status, fee, note, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", row.id, row.accountId, row.symbol, row.market, row.side, row.type, row.qty, row.limitPrice, row.status, row.fee, row.note, row.source, row.createdAt);
      return row;
    },
    async fillOrder(id, fill) {
      const r = userId ? await run("UPDATE paper_orders SET status = 'filled', filled_price = ?, filled_qty = ?, fee = ?, filled_at = ? WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)", fill.filledPrice, fill.filledQty, fill.fee, fill.filledAt, id, userId) : await run("UPDATE paper_orders SET status = 'filled', filled_price = ?, filled_qty = ?, fee = ?, filled_at = ? WHERE id = ? AND status = 'pending'", fill.filledPrice, fill.filledQty, fill.fee, fill.filledAt, id);
      return await changed(r, id, "filled");
    },
    async cancelOrder(id) {
      const r = userId ? await run("UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND status = 'pending' AND account_id IN (SELECT id FROM paper_accounts WHERE user_id = ?)", id, userId) : await run("UPDATE paper_orders SET status = 'canceled' WHERE id = ? AND status = 'pending'", id);
      return await changed(r, id, "canceled");
    },
    async updateCash(accountId, delta) {
      if (userId)
        await run("UPDATE paper_accounts SET cash = cash + ? WHERE id = ? AND user_id = ?", delta, accountId, userId);
      else
        await run("UPDATE paper_accounts SET cash = cash + ? WHERE id = ?", delta, accountId);
    },
    async getSetting(key, fallback) {
      const r = await first("SELECT value FROM settings WHERE key = ?", settingKey(key));
      return r ? parse(r.value, fallback) : fallback;
    },
    async setSetting(key, value) {
      await run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", settingKey(key), JSON.stringify(value), now());
    },
    async kvGet(key) {
      const r = await first("SELECT value, expires_at FROM kv_cache WHERE key = ?", key);
      if (!r)
        return null;
      if (Number(r.expires_at) > 0 && Number(r.expires_at) < now()) {
        await run("DELETE FROM kv_cache WHERE key = ?", key);
        return null;
      }
      return parse(r.value, null);
    },
    async kvSet(key, value, ttlMs) {
      await run("INSERT INTO kv_cache (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at", key, JSON.stringify(value), now() + ttlMs);
    },
    async insertSignal({ cand, source = "manual", taskId = null, id }) {
      const sid = id ?? uid();
      const ts = now();
      const dq = cand.dataQuality ?? null;
      const labelTs = triggerBarTs(cand.triggerBar);
      const signalTs = cand.signalTs ?? (labelTs != null ? labelTs + intervalMs(cand.timeframe) : null);
      const dup = signalTs != null ? await first(`${SIGNAL_WITH_PLAN} WHERE s.user_id IS ? AND s.symbol = ? AND s.timeframe = ? AND s.direction = ? AND s.setup IS ? AND s.signal_ts = ? ORDER BY s.created_at DESC LIMIT 1`, userId, cand.symbol, cand.timeframe, cand.direction, cand.setup ?? null, signalTs) : null;
      if (dup)
        return { ...signalFromRow(dup), duplicate: true };
      await db.batch([
        db.prepare(`INSERT INTO signals (id, user_id, symbol, market, timeframe, direction, strength, grade, setup, setup_label, entry, stop_loss, take_profit, risk_reward, time_horizon, stop_atr, trigger, trigger_bar, signal_ts,
            confluence, prob, edge_r, cost_pct, cost_r, data_quality, session_label, event_risk, factors, sentiment, levels, news_used, validation, rationale, source, task_id, status, created_at, analyzed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`).bind(sid, userId, cand.symbol, cand.market, cand.timeframe, cand.direction, cand.strength, cand.grade, cand.setup, cand.setupLabel, cand.entry, cand.stopLoss, cand.takeProfit, cand.riskReward, cand.timeHorizon, cand.stopAtr, cand.trigger, cand.triggerBar, signalTs, cand.confluence, cand.prob, cand.edgeR, cand.costPct, cand.costR, JSON.stringify(dq), cand.sessionLabel, cand.eventRisk, JSON.stringify(cand.factors ?? []), JSON.stringify({ score: cand.sentimentScore, label: cand.sentimentLabel, summary: cand.sentimentSummary, confidence: cand.sentimentConfidence, newsCount: cand.newsCount, matchedNewsCount: cand.matchedNewsCount, buzzCount: cand.buzzCount, upcomingEvents: cand.upcomingEvents, eventRisk: cand.eventRisk }), JSON.stringify(cand.levels ?? []), JSON.stringify(cand.newsUsed ?? []), JSON.stringify(cand.validation ?? []), cand.rationale, source, taskId, ts, Date.parse(cand.analyzedAt) || ts),
        db.prepare("INSERT INTO signal_plans (signal_id, plan, indicators, created_at) VALUES (?, ?, ?, ?)").bind(sid, JSON.stringify(cand.tradePlan), cand.indicators ? JSON.stringify(cand.indicators) : null, ts)
      ]);
      return { ...await this.getSignal(sid), duplicate: false };
    },
    async listSignals({ limit = 50, status, symbol } = {}) {
      const where = [];
      const args = [];
      if (userId)
        where.push("s.user_id = ?"), args.push(userId);
      if (status && status !== "all")
        where.push(`s.status = ?`), args.push(status);
      if (symbol)
        where.push("s.symbol = ?"), args.push(symbol);
      args.push(Math.min(Math.max(limit, 1), 500));
      return (await all(`${SIGNAL_WITH_PLAN} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.created_at DESC LIMIT ?`, ...args)).map(signalFromRow);
    },
    async getSignal(id) {
      const r = userId ? await first(`${SIGNAL_WITH_PLAN} WHERE s.id = ? AND s.user_id = ?`, id, userId) : await first(`${SIGNAL_WITH_PLAN} WHERE s.id = ?`, id);
      return r ? signalFromRow(r) : null;
    },
    async deleteSignal(id) {
      if (userId && !await this.getSignal(id))
        return;
      await run("DELETE FROM signal_plans WHERE signal_id = ?", id);
      await run("DELETE FROM signals WHERE id = ?", id);
    },
    async countOpenSignals() {
      const r = userId ? await first("SELECT COUNT(*) AS n FROM signals WHERE status = ? AND user_id = ?", "open", userId) : await first("SELECT COUNT(*) AS n FROM signals WHERE status = ?", "open");
      return Number(r?.n ?? 0);
    },
    async listOpen(limit) {
      const rows = userId ? await all("SELECT * FROM signals WHERE status = 'open' AND user_id = ? ORDER BY created_at ASC LIMIT ?", userId, Math.min(Math.max(limit, 1), 500)) : await all("SELECT * FROM signals WHERE status = 'open' ORDER BY created_at ASC LIMIT ?", Math.min(Math.max(limit, 1), 500));
      return rows.map((r) => {
        const s = signalFromRow(r);
        const rec = { id: s.id, symbol: s.symbol, market: s.market, timeframe: s.timeframe, direction: s.direction, entry: s.entry, stopLoss: s.stopLoss, takeProfit: s.takeProfit, riskReward: s.riskReward, timeHorizon: s.timeHorizon, createdAt: s.createdAt, signalTs: s.signalTs, setup: s.setup, grade: s.grade, strength: s.strength, maxFavorable: s.maxFavorable, maxAdverse: s.maxAdverse };
        return rec;
      });
    },
    async patch(id, p) {
      const sets = ["max_favorable = ?", "max_adverse = ?", "mfe_r = ?", "mae_r = ?", "checked_at = ?", "eval_interval = ?", "status = ?"];
      const vals = [p.maxFavorable ?? null, p.maxAdverse ?? null, p.mfeR ?? null, p.maeR ?? null, p.checkedAt ?? null, p.evalInterval ?? null, p.status ?? null];
      const opt = (col, v) => {
        if (v === undefined)
          return;
        sets.push(`${col} = ?`);
        vals.push(v);
      };
      opt("exit_reason", p.exitReason ?? null);
      opt("exit_price", p.exitPrice ?? null);
      opt("exit_ts", p.exitTs ?? null);
      opt("pnl_pct", p.pnlPct ?? null);
      opt("r_multiple", p.rMultiple ?? null);
      opt("net_r", p.netR ?? null);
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
      const rows = userId ? await all("SELECT * FROM signals WHERE user_id = ? AND status IN ('win','loss','expired') ORDER BY exit_ts DESC NULLS LAST, created_at DESC LIMIT ?", userId, Math.min(Math.max(limit, 1), 5000)) : await all("SELECT * FROM signals WHERE status IN ('win','loss','expired') ORDER BY exit_ts DESC NULLS LAST, created_at DESC LIMIT ?", Math.min(Math.max(limit, 1), 5000));
      return rows.map((r) => {
        const s = signalFromRow(r);
        return { id: s.id, status: s.status, direction: s.direction, timeframe: s.timeframe, setup: s.setup, grade: s.grade, symbol: s.symbol, market: s.market, rMultiple: s.rMultiple, netR: s.netR, pnlPct: s.pnlPct, exitReason: s.exitReason, createdAt: s.createdAt, exitTs: s.exitTs, strength: s.strength };
      });
    },
    async listTasks() {
      if (userId)
        return (await all("SELECT * FROM scan_tasks WHERE user_id = ? ORDER BY created_at DESC", userId)).map(taskFromRow);
      return (await all("SELECT * FROM scan_tasks ORDER BY created_at DESC")).map(taskFromRow);
    },
    async getTask(id) {
      const r = userId ? await first("SELECT * FROM scan_tasks WHERE id = ? AND user_id = ?", id, userId) : await first("SELECT * FROM scan_tasks WHERE id = ?", id);
      return r ? taskFromRow(r) : null;
    },
    async createTask(input) {
      const id = uid();
      const ts = now();
      await run("INSERT INTO scan_tasks (id, user_id, name, symbols, timeframe, interval_min, min_strength, active, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, userId, input.name ?? null, JSON.stringify(input.symbols ?? []), input.timeframe ?? "1h", input.intervalMin ?? 60, input.minStrength ?? 60, input.active === false ? 0 : 1, ts, ts);
      return await this.getTask(id);
    },
    async updateTask(id, patch) {
      if (userId && !await this.getTask(id))
        return null;
      const sets = [];
      const vals = [];
      const map = { name: "name", timeframe: "timeframe", intervalMin: "interval_min", minStrength: "min_strength" };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined)
          continue;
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
        if (k in map) {
          sets.push(`${map[k]} = ?`);
          vals.push(v);
        }
      }
      if (sets.length) {
        vals.push(id);
        await run(`UPDATE scan_tasks SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
      return this.getTask(id);
    },
    async deleteTask(id) {
      if (userId)
        await run("DELETE FROM scan_tasks WHERE id = ? AND user_id = ?", id, userId);
      else
        await run("DELETE FROM scan_tasks WHERE id = ?", id);
    },
    async claimDueTasks(limit, workerId) {
      const ts = now();
      const stale = ts - 15 * 60000;
      const due = userId ? await all("SELECT id FROM scan_tasks WHERE user_id = ? AND active = 1 AND next_run_at <= ? AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY next_run_at ASC LIMIT ?", userId, ts, stale, Math.min(limit, 10)) : await all("SELECT id FROM scan_tasks WHERE active = 1 AND next_run_at <= ? AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY next_run_at ASC LIMIT ?", ts, stale, Math.min(limit, 10));
      const claimed = [];
      for (const r of due) {
        const res = await run("UPDATE scan_tasks SET claimed_at = ?, claimed_by = ? WHERE id = ? AND (claimed_at IS NULL OR claimed_at < ?)", ts, workerId, r.id, stale);
        if ((res.meta.changes ?? 0) > 0) {
          const t = await this.getTask(String(r.id));
          if (t)
            claimed.push(t);
        }
      }
      return claimed;
    },
    async finishTask(id, { error, nextRunAt }) {
      await run("UPDATE scan_tasks SET last_run_at = ?, next_run_at = ?, run_count = run_count + 1, claimed_at = NULL, claimed_by = NULL, last_error = ? WHERE id = ?", now(), nextRunAt, error ?? null, id);
    },
    async listNotifications(limit = 50) {
      if (userId)
        return (await all("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", userId, Math.min(limit, 200))).map(notificationFromRow);
      return (await all("SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?", Math.min(limit, 200))).map(notificationFromRow);
    },
    async createNotification({ type, title, body, refId }) {
      const id = uid();
      await run("INSERT INTO notifications (id, user_id, type, title, body, ref_id, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)", id, userId, type, title, body ?? null, refId ?? null, now());
      return await first("SELECT * FROM notifications WHERE id = ?", id).then((r) => r ? notificationFromRow(r) : null);
    },
    async markNotificationsRead() {
      if (userId)
        await run("UPDATE notifications SET read = 1 WHERE read = 0 AND user_id = ?", userId);
      else
        await run("UPDATE notifications SET read = 1 WHERE read = 0");
    },
    async deleteNotification(id) {
      if (id)
        if (userId)
          await run("DELETE FROM notifications WHERE id = ? AND user_id = ?", id, userId);
        else
          await run("DELETE FROM notifications WHERE id = ?", id);
      else if (userId)
        await run("DELETE FROM notifications WHERE user_id = ?", userId);
      else
        await run("DELETE FROM notifications");
    },
    async listConnections() {
      if (userId)
        return (await all("SELECT * FROM broker_connections WHERE user_id = ? ORDER BY created_at DESC", userId)).map(connectionFromRow);
      return (await all("SELECT * FROM broker_connections ORDER BY created_at DESC")).map(connectionFromRow);
    },
    async getConnection(id) {
      const r = userId ? await first("SELECT * FROM broker_connections WHERE id = ? AND user_id = ?", id, userId) : await first("SELECT * FROM broker_connections WHERE id = ?", id);
      return r ? connectionFromRow(r) : null;
    },
    async createConnection({ brokerId, name, environment, credentials, mandate }) {
      const id = uid();
      await run("INSERT INTO broker_connections (id, user_id, broker_id, name, environment, credentials, mandate, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, userId, brokerId, name, environment, credentials, mandate, "untested", now());
      return await this.getConnection(id);
    },
    async updateConnection(id, patch) {
      if (userId && !await this.getConnection(id))
        return null;
      const sets = [];
      const vals = [];
      const map = { name: "name", environment: "environment", credentials: "credentials", mandate: "mandate", status: "status", lastTestedAt: "last_tested_at", lastTestMessage: "last_test_message" };
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in map) || v === undefined)
          continue;
        sets.push(`${map[k]} = ?`);
        vals.push(v);
      }
      if (sets.length) {
        vals.push(id);
        await run(`UPDATE broker_connections SET ${sets.join(", ")} WHERE id = ?`, ...vals);
      }
      return this.getConnection(id);
    },
    async deleteConnection(id) {
      if (userId)
        await run("DELETE FROM broker_connections WHERE id = ? AND user_id = ?", id, userId);
      else
        await run("DELETE FROM broker_connections WHERE id = ?", id);
    },
    async insertBacktest({ symbol, market, strategy, timeframe, params, result }) {
      const id = uid();
      await run("INSERT INTO backtest_runs (id, user_id, symbol, market, strategy, timeframe, params, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, userId, symbol, market, strategy, timeframe, JSON.stringify(params ?? {}), JSON.stringify(result), now());
      return (await this.getBacktest(id)) ?? { id, symbol, market, strategy, timeframe, params: "{}", result: "{}", createdAt: now() };
    },
    async listBacktests(limit = 50) {
      if (userId)
        return (await all("SELECT * FROM backtest_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", userId, Math.min(limit, 200))).map(backtestFromRow);
      return (await all("SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT ?", Math.min(limit, 200))).map(backtestFromRow);
    },
    async getBacktest(id) {
      const r = userId ? await first("SELECT * FROM backtest_runs WHERE id = ? AND user_id = ?", id, userId) : await first("SELECT * FROM backtest_runs WHERE id = ?", id);
      return r ? backtestFromRow(r) : null;
    },
    async listSessions() {
      const sql = userId ? `SELECT s.id, s.title, s.created_at,
                (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count,
                (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS updated_at,
                (SELECT x.content FROM chat_messages x WHERE x.id = 'summary:' || s.id) AS summary
         FROM chat_sessions s WHERE s.user_id = ? ORDER BY updated_at DESC NULLS LAST, s.created_at DESC` : `SELECT s.id, s.title, s.created_at,
                (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count,
                (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS updated_at,
                (SELECT x.content FROM chat_messages x WHERE x.id = 'summary:' || s.id) AS summary
         FROM chat_sessions s ORDER BY updated_at DESC NULLS LAST, s.created_at DESC`;
      return (userId ? await all(sql, userId) : await all(sql)).map(chatSessionFromRow);
    },
    async createSession(title) {
      const id = uid();
      await run("INSERT INTO chat_sessions (id, user_id, title, created_at) VALUES (?, ?, ?, ?)", id, userId, title.slice(0, 80), now());
      return await this.getSession(id);
    },
    async getSession(id) {
      const r = userId ? await first("SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?", id, userId) : await first("SELECT * FROM chat_sessions WHERE id = ?", id);
      return r ? chatSessionFromRow(r) : null;
    },
    async deleteSession(id) {
      if (userId && !await this.getSession(id))
        return;
      await run("DELETE FROM chat_attachments WHERE session_id = ?", id);
      await run("DELETE FROM chat_messages WHERE session_id = ?", id);
      await run("DELETE FROM chat_sessions WHERE id = ?", id);
    },
    async listMessages(sessionId) {
      if (userId && !await this.getSession(sessionId))
        return [];
      const rows = await all("SELECT * FROM chat_messages WHERE session_id = ? AND role IN ('user', 'assistant') ORDER BY created_at ASC, id ASC", sessionId);
      const msgs = rows.map(chatMessageFromRow);
      if (!msgs.length)
        return msgs;
      const atts = (await all("SELECT id, session_id, message_id, name, mime, size, analysis, created_at FROM chat_attachments WHERE session_id = ? AND message_id IS NOT NULL ORDER BY created_at ASC", sessionId)).map((r) => attachmentFromRow(r, false));
      for (const m of msgs)
        m.attachments = atts.filter((a) => a.messageId === m.id);
      return msgs;
    },
    async insertMessage({ sessionId, role, content, toolName, toolArgs, toolMeta }) {
      if (userId && !await this.getSession(sessionId))
        throw new Error("session not found");
      const id = uid();
      await run("INSERT INTO chat_messages (id, session_id, role, content, tool_name, tool_args, tool_meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, sessionId, role, content, toolName ?? null, toolArgs ?? null, toolMeta ?? null, now());
      return { id, sessionId, role, content, toolName: toolName ?? null, toolArgs: toolArgs ?? null, toolMeta: toolMeta ?? null, createdAt: now(), attachments: [] };
    },
    async renameSession(id, title) {
      if (userId)
        await run("UPDATE chat_sessions SET title = ? WHERE id = ? AND user_id = ?", title.slice(0, 80), id, userId);
      else
        await run("UPDATE chat_sessions SET title = ? WHERE id = ?", title.slice(0, 80), id);
    },
    async getSummary(sessionId) {
      if (userId && !await this.getSession(sessionId))
        return null;
      const r = await first("SELECT content FROM chat_messages WHERE id = ?", `summary:${sessionId}`);
      return r ? String(r.content) : null;
    },
    async setSummary(sessionId, content) {
      if (userId && !await this.getSession(sessionId))
        return;
      await run("INSERT INTO chat_messages (id, session_id, role, content, created_at) VALUES (?, ?, 'summary', ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content, created_at = excluded.created_at", `summary:${sessionId}`, sessionId, content, now());
    },
    async insertAttachment({ sessionId, name, mime, size, data }) {
      if (userId && !await this.getSession(sessionId))
        throw new Error("session not found");
      const id = uid();
      await run("INSERT INTO chat_attachments (id, session_id, message_id, name, mime, size, data, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)", id, sessionId, name.slice(0, 120), mime, size, data, now());
      return await this.getAttachment(id);
    },
    async getAttachment(id) {
      const r = userId ? await first("SELECT a.* FROM chat_attachments a JOIN chat_sessions s ON s.id = a.session_id WHERE a.id = ? AND s.user_id = ?", id, userId) : await first("SELECT * FROM chat_attachments WHERE id = ?", id);
      return r ? attachmentFromRow(r, true) : null;
    },
    async attachToMessage(attachmentIds, sessionId, messageId) {
      if (userId && !await this.getSession(sessionId))
        return;
      for (const aid of attachmentIds)
        await run("UPDATE chat_attachments SET message_id = ? WHERE id = ? AND session_id = ? AND message_id IS NULL", messageId, aid, sessionId);
    },
    async setAttachmentAnalysis(id, analysis) {
      if (userId && !await this.getAttachment(id))
        return;
      await run("UPDATE chat_attachments SET analysis = ? WHERE id = ?", JSON.stringify(analysis), id);
    },
    async listMemories() {
      if (userId)
        return (await all("SELECT * FROM agent_memory WHERE user_id = ? ORDER BY pinned DESC, created_at DESC", userId)).map(memoryFromRow);
      return (await all("SELECT * FROM agent_memory ORDER BY pinned DESC, created_at DESC")).map(memoryFromRow);
    },
    async insertMemory({ kind, content, entities, source, pinned }) {
      const id = uid();
      await run("INSERT INTO agent_memory (id, user_id, kind, content, entities, source, created_at, pinned) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, userId, kind, content, JSON.stringify(entities ?? []), source ?? "chat", now(), pinned ? 1 : 0);
      const r = await first("SELECT * FROM agent_memory WHERE id = ?", id);
      return r ? memoryFromRow(r) : { id, kind, content, entities: entities ?? [], source: source ?? "chat", createdAt: now(), lastUsedAt: null, useCount: 0, pinned: !!pinned };
    },
    async touchMemory(ids) {
      for (const id of ids)
        if (userId)
          await run("UPDATE agent_memory SET last_used_at = ?, use_count = use_count + 1 WHERE id = ? AND user_id = ?", now(), id, userId);
        else
          await run("UPDATE agent_memory SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?", now(), id);
    },
    async setMemoryPinned(id, pinned) {
      if (userId)
        await run("UPDATE agent_memory SET pinned = ? WHERE id = ? AND user_id = ?", pinned ? 1 : 0, id, userId);
      else
        await run("UPDATE agent_memory SET pinned = ? WHERE id = ?", pinned ? 1 : 0, id);
    },
    async deleteMemory(id) {
      if (userId)
        await run("DELETE FROM agent_memory WHERE id = ? AND user_id = ?", id, userId);
      else
        await run("DELETE FROM agent_memory WHERE id = ?", id);
    },
    async loadPooledStats(market, timeframe) {
      const rows = await all("SELECT stats FROM setup_stats WHERE market = ? AND timeframe = ?", market, timeframe);
      const map = new Map;
      for (const r of rows) {
        const s = parse(r.stats, null);
        if (s && s.key)
          map.set(s.key, s);
      }
      return map;
    },
    async savePooledStats(market, timeframe, stats) {
      const ts = now();
      const stmts = [db.prepare("DELETE FROM setup_stats WHERE market = ? AND timeframe = ?").bind(market, timeframe)];
      for (const s of stats)
        stmts.push(db.prepare("INSERT INTO setup_stats (market, timeframe, stats_key, stats, updated_at) VALUES (?, ?, ?, ?, ?)").bind(market, timeframe, s.key, JSON.stringify(s), ts));
      await db.batch(stmts);
    }
  };
  return repo;
}
function triggerBarTs(label) {
  if (!label)
    return null;
  const t = Date.parse(label.includes("T") || label.includes("Z") ? label : `${label.replace(" ", "T")}Z`);
  return Number.isFinite(t) ? t : null;
}

// apps/worker/src/auth.ts
var ITERATIONS = 150000;
var SESSION_DAYS = 30;
var enc = new TextEncoder;
var b64 = (bytes) => btoa(String.fromCharCode(...bytes));
var unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256));
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = await pbkdf2(password, salt, ITERATIONS);
  return `pbkdf2$sha256$${ITERATIONS}$${b64(salt)}$${b64(digest)}`;
}
async function verifyPassword(password, stored) {
  const parts = stored.split("$");
  if (parts[0] !== "pbkdf2" || parts.length !== 5)
    return false;
  const iterations = Number(parts[2]) || ITERATIONS;
  const salt = unb64(parts[3]);
  const expected = unb64(parts[4]);
  const actual = await pbkdf2(password, salt, iterations);
  if (actual.length !== expected.length)
    return false;
  let diff = 0;
  for (let i = 0;i < actual.length; i++)
    diff |= actual[i] ^ expected[i];
  return diff === 0;
}
async function sha256Hex(text) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function newToken() {
  return b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function createSession(db, userId) {
  const token = newToken();
  const now = Date.now();
  await db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256Hex(token), userId, now, now + SESSION_DAYS * 86400000).run();
  return token;
}
async function getSessionUser(db, token) {
  if (!token)
    return null;
  const row = await db.prepare("SELECT u.id, u.username, u.is_owner, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?").bind(await sha256Hex(token)).first();
  if (!row)
    return null;
  if (Number(row.expires_at) < Date.now()) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
    return null;
  }
  return { id: row.id, username: row.username, isOwner: row.is_owner === 1 };
}
async function destroySession(db, token) {
  if (!token)
    return;
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
}
function parseCookie(header, name) {
  if (!header)
    return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name)
      return decodeURIComponent(rest.join("="));
  }
  return null;
}
function sessionCookie(token, crossOrigin, maxAgeSeconds = SESSION_DAYS * 86400, secure = crossOrigin) {
  const sameSite = secure || crossOrigin ? "None" : "Lax";
  const attrs = [`Path=/`, `HttpOnly`, ...secure ? ["Secure"] : [], `SameSite=${sameSite}`, `Max-Age=${maxAgeSeconds}`];
  return `vt_session=${token ?? ""}; ${attrs.join("; ")}`;
}

// src/lib/signals/engine.ts
init_detect();

// src/lib/market/gateway.ts
init_detect();

// src/lib/market/sources/binance.ts
init_http();
init_detect();

// src/lib/market/sources/types.ts
function barDate(ts, interval) {
  const d = new Date(ts);
  return interval === "1d" ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 16).replace("T", " ");
}

// src/lib/market/sources/binance.ts
var BINANCE_INTERVALS = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d"
};
var binance = {
  id: "binance",
  label: "Binance Public API",
  supports: (m) => m === "crypto",
  async fetchHistory(market, canonical, days, options) {
    const sym = toBinanceSymbol(market, canonical);
    if (!sym)
      throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const bi = BINANCE_INTERVALS[interval] ?? "1d";
    const limit = interval === "1d" ? Math.min(Math.max(days, 5), 1000) : Math.min(options?.bars ?? 400, 1000);
    const data = await fetchJson(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${bi}&limit=${limit}`);
    if (!Array.isArray(data) || !data.length)
      throw new Error("no data");
    const now = Date.now();
    const bars = data.map((k) => ({
      date: barDate(k[0], interval),
      ts: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]) || 0,
      partial: k[6] > now
    }));
    return { bars, currency: "USDT", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const sym = toBinanceSymbol(market, canonical);
    if (!sym)
      throw new Error("unsupported market");
    const t24 = await fetchJson(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`);
    const price = parseFloat(t24.lastPrice);
    const open = parseFloat(t24.openPrice) || price;
    const asOfTs = t24.closeTime || undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? (price - open) / open * 100 : 0,
      currency: "USDT",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "binance",
      bid: parseFloat(t24.bidPrice ?? "") || undefined,
      ask: parseFloat(t24.askPrice ?? "") || undefined,
      state: "open",
      marketLabel: "Crypto trades 24/7",
      changeBasis: "24h"
    };
  }
};

// src/lib/market/sources/eastmoney.ts
init_http();
init_detect();

// src/lib/market/time.ts
var TZ = {
  shanghai: "Asia/Shanghai",
  hongkong: "Asia/Hong_Kong",
  newYork: "America/New_York",
  london: "Europe/London",
  tokyo: "Asia/Tokyo",
  sydney: "Australia/Sydney",
  utc: "UTC"
};
var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var formatters = new Map;
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    formatters.set(tz, f);
  }
  return f;
}
function zonedParts(date, tz) {
  const parts = formatter(tz).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: parseInt(get("year"), 10),
    month: parseInt(get("month"), 10),
    day: parseInt(get("day"), 10),
    hour: parseInt(get("hour"), 10) % 24,
    minute: parseInt(get("minute"), 10),
    second: parseInt(get("second"), 10),
    weekday: Math.max(0, WEEKDAYS.indexOf(get("weekday")))
  };
}
function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let result = target;
  for (let k = 0;k < 3; k++) {
    const p = zonedParts(new Date(result), tz);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (wall === target)
      return result;
    result = target - (wall - result);
  }
  return result;
}
function beijingToUtc(y, mo, d, h, mi, s = 0) {
  return Date.UTC(y, mo - 1, d, h - 8, mi, s);
}
function minutesOfDay(p) {
  return p.hour * 60 + p.minute;
}
function exchangeTz(market) {
  switch (market) {
    case "us":
      return TZ.newYork;
    case "a_share":
      return TZ.shanghai;
    case "hk":
      return TZ.hongkong;
    case "forex":
      return TZ.london;
    default:
      return null;
  }
}
function clock(market, tz, p, open, phase, label) {
  return { market, open, phase, label, localTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`, timezone: tz };
}
function marketClock(market, now = new Date) {
  if (market === "crypto") {
    const p2 = zonedParts(now, TZ.utc);
    return clock(market, TZ.utc, p2, true, "open", "Crypto trades 24/7");
  }
  if (market === "forex") {
    const p2 = zonedParts(now, TZ.london);
    const m2 = minutesOfDay(p2);
    const weekday2 = p2.weekday;
    const closed = weekday2 === 6 || weekday2 === 0 && m2 < 22 * 60 || weekday2 === 5 && m2 >= 22 * 60;
    return clock(market, TZ.london, p2, !closed, closed ? "closed" : "open", closed ? "FX market closed (weekend)" : "FX session open");
  }
  const tz = exchangeTz(market);
  if (!tz) {
    const p2 = zonedParts(now, TZ.utc);
    return clock(market, TZ.utc, p2, true, "unknown", "Session unknown for this exchange");
  }
  const p = zonedParts(now, tz);
  const m = minutesOfDay(p);
  const weekday = p.weekday;
  if (market === "us") {
    if (weekday === 0 || weekday === 6)
      return clock(market, tz, p, false, "closed", "US market closed (weekend)");
    if (m < 4 * 60)
      return clock(market, tz, p, false, "closed", "US pre-market starts 04:00 ET");
    if (m < 9 * 60 + 30)
      return clock(market, tz, p, false, "pre", "US pre-market");
    if (m < 16 * 60)
      return clock(market, tz, p, true, "open", "US regular session (09:30-16:00 ET)");
    if (m < 20 * 60)
      return clock(market, tz, p, false, "post", "US after-hours");
    return clock(market, tz, p, false, "closed", "US market closed");
  }
  if (market === "a_share") {
    if (weekday === 0 || weekday === 6)
      return clock(market, tz, p, false, "closed", "A-share market closed (weekend)");
    if (m >= 9 * 60 + 30 && m < 11 * 60 + 30)
      return clock(market, tz, p, true, "open", "A-share morning session");
    if (m >= 13 * 60 && m < 15 * 60)
      return clock(market, tz, p, true, "open", "A-share afternoon session");
    if (m >= 11 * 60 + 30 && m < 13 * 60)
      return clock(market, tz, p, false, "lunch", "A-share lunch break");
    return clock(market, tz, p, false, "closed", "A-share market closed (09:30-11:30, 13:00-15:00 CST)");
  }
  if (market === "hk") {
    if (weekday === 0 || weekday === 6)
      return clock(market, tz, p, false, "closed", "HK market closed (weekend)");
    if (m >= 9 * 60 + 30 && m < 12 * 60)
      return clock(market, tz, p, true, "open", "HK morning session");
    if (m >= 13 * 60 && m < 16 * 60)
      return clock(market, tz, p, true, "open", "HK afternoon session");
    if (m >= 12 * 60 && m < 13 * 60)
      return clock(market, tz, p, false, "lunch", "HK lunch break");
    return clock(market, tz, p, false, "closed", "HK market closed (09:30-12:00, 13:00-16:00 HKT)");
  }
  const open = weekday >= 1 && weekday <= 5 && m >= 8 * 60 && m < 18 * 60;
  return clock(market, tz, p, open, open ? "open" : "closed", open ? "Likely trading hours (exchange local)" : "Outside likely trading hours");
}
function nextMarketOpen(market, from) {
  if (marketClock(market, new Date(from)).open)
    return from;
  const step = 30 * 60000;
  for (let t = from + step;t <= from + 8 * 86400000; t += step) {
    if (!marketClock(market, new Date(t)).open)
      continue;
    let lo = t - step;
    let hi = t;
    while (hi - lo > 60000) {
      const mid = Math.floor((lo + hi) / 120000) * 60000;
      if (marketClock(market, new Date(mid)).open)
        hi = mid;
      else
        lo = mid;
    }
    return hi;
  }
  return null;
}
function nextMarketClose(market, from) {
  if (market === "crypto")
    return null;
  if (!marketClock(market, new Date(from)).open)
    return from;
  const step = 30 * 60000;
  let prev = from;
  for (let t = from + step;t <= from + 8 * 86400000; t += step) {
    if (marketClock(market, new Date(t)).open) {
      prev = t;
      continue;
    }
    let lo = prev;
    let hi = t;
    while (hi - lo > 60000) {
      const mid = Math.floor((lo + hi) / 120000) * 60000;
      if (marketClock(market, new Date(mid)).open)
        lo = mid;
      else
        hi = mid;
    }
    return hi;
  }
  return null;
}
function fxSessions(now = new Date) {
  const defs = [
    { name: "Sydney", tz: TZ.sydney, start: 7 * 60, end: 16 * 60 },
    { name: "Tokyo", tz: TZ.tokyo, start: 9 * 60, end: 18 * 60 },
    { name: "London", tz: TZ.london, start: 8 * 60, end: 17 * 60 },
    { name: "New York", tz: TZ.newYork, start: 8 * 60, end: 17 * 60 }
  ];
  return defs.map((d) => {
    const p = zonedParts(now, d.tz);
    const m = minutesOfDay(p);
    const weekday = p.weekday >= 1 && p.weekday <= 5;
    return { name: d.name, open: weekday && m >= d.start && m < d.end, localTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
  });
}
function fmtZoned(ts, tz = TZ.utc) {
  const p = zonedParts(new Date(ts), tz);
  return `${WEEKDAYS[p.weekday]} ${String(p.day).padStart(2, "0")} ${MONTHS[p.month - 1]} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

// src/lib/market/sources/eastmoney.ts
var eastmoney = {
  id: "eastmoney",
  label: "Eastmoney",
  supports: (m) => m === "a_share" || m === "hk",
  supportsInterval: (_m, interval) => interval === "1d",
  async fetchHistory(market, canonical, days) {
    const secid = toEastmoneySecid(market, canonical);
    if (!secid)
      throw new Error("unsupported market");
    const data = await fetchJson(`https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` + `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57` + `&klt=101&fqt=1&end=20500101&lmt=${Math.min(Math.max(days, 20), 2000)}`);
    const klines = data.data?.klines;
    if (!klines?.length)
      throw new Error("no data");
    const bars = klines.map((line) => {
      const [date, open, close, high, low, volume] = line.split(",");
      const [y, mo, d] = date.split("-").map((v) => parseInt(v, 10));
      const ts = market === "hk" ? beijingToUtc(y, mo, d, 16, 0) : beijingToUtc(y, mo, d, 15, 0);
      return {
        date,
        ts,
        open: parseFloat(open),
        close: parseFloat(close),
        high: parseFloat(high),
        low: parseFloat(low),
        volume: parseFloat(volume) || 0
      };
    });
    const last = bars[bars.length - 1];
    if (last && marketClock(market).open && last.date === new Date().toISOString().slice(0, 10))
      last.partial = true;
    return { bars, currency: market === "hk" ? "HKD" : "CNY", adjusted: true };
  }
};

// src/lib/market/sources/fiat-crypto.ts
init_http();
init_detect();
var verifyCrypto = {
  supports: (m) => m === "crypto",
  verifyOnly: true
};
var notSupported = async () => {
  throw new Error("verification-only source");
};
var coinbase = {
  ...verifyCrypto,
  id: "coinbase",
  label: "Coinbase",
  async fetchHistory() {
    return notSupported();
  },
  async fetchQuote(market, canonical) {
    const pair = toCoinbasePair(market, canonical);
    if (!pair)
      throw new Error("unsupported");
    const data = await fetchJson(`https://api.exchange.coinbase.com/products/${pair}/ticker`);
    const price = parseFloat(data.price ?? "");
    if (!Number.isFinite(price))
      throw new Error("no price");
    const asOfTs = data.time ? Date.parse(data.time) || undefined : undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: 0,
      changePct: 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "coinbase",
      bid: parseFloat(data.bid ?? "") || undefined,
      ask: parseFloat(data.ask ?? "") || undefined,
      state: "open",
      marketLabel: "Crypto trades 24/7"
    };
  }
};
var coingecko = {
  ...verifyCrypto,
  id: "coingecko",
  label: "CoinGecko",
  async fetchHistory() {
    return notSupported();
  },
  async fetchQuote(market, canonical) {
    const id = toCoinGeckoId(market, canonical);
    if (!id)
      throw new Error("unsupported");
    const data = await fetchJson(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_last_updated_at=true`, { headers: { Accept: "application/json" } });
    const entry = data[id];
    if (!entry?.usd)
      throw new Error("no price");
    const asOfTs = entry.last_updated_at ? entry.last_updated_at * 1000 : undefined;
    return {
      symbol: canonical,
      market,
      price: entry.usd,
      change: 0,
      changePct: 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "coingecko",
      state: "open",
      marketLabel: "Crypto trades 24/7"
    };
  }
};
var bitstamp = {
  ...verifyCrypto,
  id: "bitstamp",
  label: "Bitstamp",
  async fetchHistory() {
    return notSupported();
  },
  async fetchQuote(market, canonical) {
    const pair = toBitstampPair(market, canonical);
    if (!pair)
      throw new Error("unsupported");
    const data = await fetchJson(`https://www.bitstamp.net/api/v2/ticker/${pair}/`);
    const price = parseFloat(data.last ?? "");
    if (!Number.isFinite(price))
      throw new Error("no price");
    const open = parseFloat(data.open_24 ?? "") || price;
    const asOfTs = data.timestamp ? parseInt(data.timestamp, 10) * 1000 : undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? (price - open) / open * 100 : 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "bitstamp",
      bid: parseFloat(data.bid ?? "") || undefined,
      ask: parseFloat(data.ask ?? "") || undefined,
      state: "open",
      marketLabel: "Crypto trades 24/7",
      changeBasis: "24h"
    };
  }
};

// src/lib/market/sources/kraken.ts
init_http();
init_detect();
var KRAKEN_INTERVALS = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440
};
function firstValue(env, what) {
  if (env.error?.length || !env.result)
    throw new Error(`kraken ${what}: ${env.error?.join("; ") || "no result"}`);
  const values = Object.values(env.result);
  if (!values.length)
    throw new Error(`kraken ${what}: empty`);
  return values[0];
}
var kraken = {
  id: "kraken",
  label: "Kraken",
  supports: (m) => m === "forex",
  async fetchHistory(market, canonical, days, options) {
    const pair = toKrakenPair(market, canonical);
    if (!pair)
      throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const ki = KRAKEN_INTERVALS[interval];
    if (!ki)
      throw new Error(`kraken: no interval ${interval}`);
    const rows = firstValue(await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${ki}`), "ohlc");
    const now = Date.now();
    const bars = rows.map((r) => {
      const ts = r[0] * 1000;
      return { date: barDate(ts, interval), ts, open: parseFloat(r[1]), high: parseFloat(r[2]), low: parseFloat(r[3]), close: parseFloat(r[4]), volume: parseFloat(r[6]) || 0 };
    });
    const last = bars[bars.length - 1];
    if (last && last.ts + intervalMs(interval) > now)
      last.partial = true;
    const want = options?.bars ?? (interval === "1d" ? days : 400);
    return { bars: bars.length > want ? bars.slice(-want) : bars, currency: "USD", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const pair = toKrakenPair(market, canonical);
    if (!pair)
      throw new Error("unsupported market");
    const [ticker, lastMinute] = await Promise.all([
      fetchJson(`https://api.kraken.com/0/public/Ticker?pair=${pair}`),
      fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1`).catch(() => ({ error: ["no ohlc"] }))
    ]);
    const t = firstValue(ticker, "ticker");
    const price = parseFloat(t.c[0]);
    const open = parseFloat(t.o) || price;
    const lastRow = "result" in lastMinute && lastMinute.result ? Object.values(lastMinute.result)[0]?.at(-1) : undefined;
    const asOfTs = lastRow ? lastRow[0] * 1000 + 60000 : undefined;
    const clock2 = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - open,
      changePct: open ? (price - open) / open * 100 : 0,
      currency: "USD",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "kraken",
      bid: parseFloat(t.b[0]) || undefined,
      ask: parseFloat(t.a[0]) || undefined,
      state: clock2.phase === "unknown" ? "unknown" : clock2.phase,
      marketLabel: clock2.label,
      changeBasis: "session"
    };
  }
};

// src/lib/market/sources/okx.ts
init_http();
var OKX_BARS = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1Dutc"
};
var PAGE = 300;
function toBars(rows, interval) {
  return rows.map((r) => {
    const ts = parseInt(r[0], 10);
    return { date: barDate(ts, interval), ts, open: parseFloat(r[1]), high: parseFloat(r[2]), low: parseFloat(r[3]), close: parseFloat(r[4]), volume: parseFloat(r[5]) || 0, partial: r[8] === "0" };
  }).filter((b) => Number.isFinite(b.close));
}
var okx = {
  id: "okx",
  label: "OKX Public API",
  supports: (m) => m === "crypto",
  async fetchHistory(_market, canonical, days, options) {
    const interval = options?.interval ?? "1d";
    const bar = OKX_BARS[interval] ?? "1D";
    const want = Math.min(options?.bars ?? (interval === "1d" ? days : 400), 3000);
    const first = await fetchJson(`https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(canonical)}&bar=${bar}&limit=${Math.min(want, PAGE)}`);
    if (first.code !== "0" || !first.data?.length)
      throw new Error(`okx code ${first.code}`);
    let rows = [...first.data];
    let pages = 1;
    while (rows.length < want && pages < 10) {
      const oldest = rows[rows.length - 1][0];
      await new Promise((r) => setTimeout(r, 250));
      let next = null;
      for (let attempt = 0;attempt < 2 && !next; attempt++) {
        try {
          next = await fetchJson(`https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(canonical)}&bar=${bar}&limit=${PAGE}&after=${oldest}`);
          if (next.code !== "0") {
            if (attempt === 0 && /429|50011|50013|50026/.test(next.code)) {
              next = null;
              await new Promise((r) => setTimeout(r, 700));
            } else
              break;
          }
        } catch {
          next = null;
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (!next || next.code !== "0" || !next.data?.length)
        break;
      rows = [...rows, ...next.data];
      pages++;
    }
    const bars = toBars(rows.slice(0, want), interval).sort((a, b) => a.ts - b.ts);
    const last = bars[bars.length - 1];
    if (last)
      last.partial = last.ts + intervalMs(interval) > Date.now();
    return { bars, currency: "USDT", adjusted: false };
  },
  async fetchQuote(market, canonical) {
    const data = await fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(canonical)}`);
    const t = data.data?.[0];
    if (!t)
      throw new Error("no ticker");
    const price = parseFloat(t.last);
    const open24 = parseFloat(t.open24h) || price;
    const asOfTs = parseInt(t.ts, 10) || undefined;
    return {
      symbol: canonical,
      market,
      price,
      change: price - open24,
      changePct: open24 ? (price - open24) / open24 * 100 : 0,
      currency: "USDT",
      name: canonical,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "okx",
      bid: parseFloat(t.bidPx ?? "") || undefined,
      ask: parseFloat(t.askPx ?? "") || undefined,
      state: "open",
      marketLabel: "Crypto trades 24/7",
      changeBasis: "24h"
    };
  }
};

// src/lib/market/sources/tencent.ts
init_http();
init_detect();
var TENCENT_MINUTES = {
  "1m": "m1",
  "5m": "m5",
  "15m": "m15",
  "30m": "m30",
  "1h": "m60"
};
function barZone(market) {
  return market === "us" ? "ny" : "beijing";
}
function exchangeStampToUtc(raw2, market) {
  const y = parseInt(raw2.slice(0, 4), 10);
  const mo = parseInt(raw2.slice(4, 6), 10);
  const d = parseInt(raw2.slice(6, 8), 10);
  const h = parseInt(raw2.slice(8, 10), 10) || 0;
  const mi = parseInt(raw2.slice(10, 12), 10) || 0;
  const s = parseInt(raw2.slice(12, 14), 10) || 0;
  return barZone(market) === "beijing" ? beijingToUtc(y, mo, d, h, mi, s) : zonedToUtc(y, mo, d, h, mi, s, TZ.newYork);
}
function dailyStampToUtc(raw2, market) {
  const y = parseInt(raw2.slice(0, 4), 10);
  const mo = parseInt(raw2.slice(4, 6), 10);
  const d = parseInt(raw2.slice(6, 8), 10);
  if (market === "a_share")
    return beijingToUtc(y, mo, d, 15, 0);
  if (market === "hk")
    return beijingToUtc(y, mo, d, 16, 0);
  return zonedToUtc(y, mo, d, 16, 0, 0, TZ.newYork);
}
function quoteStampToUtc(raw2, market) {
  if (!raw2)
    return;
  if (/^\d{14}$/.test(raw2))
    return exchangeStampToUtc(raw2, market);
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw2);
  if (!m)
    return;
  const [, y, mo, d, h, mi, s] = m;
  return market === "us" ? zonedToUtc(+y, +mo, +d, +h, +mi, +s, TZ.newYork) : beijingToUtc(+y, +mo, +d, +h, +mi, +s);
}
async function fetchQuotesText(symbols) {
  const res = await fetch(`https://qt.gtimg.cn/q=${symbols.join(",")}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36", Accept: "*/*" },
    signal: AbortSignal.timeout(1e4)
  });
  if (!res.ok)
    throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  try {
    return new TextDecoder("gbk").decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}
function parseQuoteFields(text, sym) {
  const m = new RegExp(`v_${sym}="([^"]*)"`).exec(text);
  if (!m)
    return null;
  return m[1].split("~");
}
var tencent = {
  id: "tencent",
  label: "Tencent Quotes",
  supports: (m) => m === "a_share" || m === "hk" || m === "us",
  supportsInterval: (m, interval) => m === "a_share" && interval !== "4h",
  async fetchHistory(market, canonical, days, options) {
    const sym = toTencentSymbol(market, canonical);
    if (!sym)
      throw new Error("unsupported market");
    const interval = options?.interval ?? "1d";
    const currency = market === "us" ? "USD" : market === "hk" ? "HKD" : "CNY";
    if (interval !== "1d") {
      const mcode = TENCENT_MINUTES[interval];
      if (!mcode)
        throw new Error(`tencent: no kline for ${interval}`);
      const count = Math.min(options?.bars ?? 400, 2000);
      const data2 = await fetchJson(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${sym},${mcode},,${count}`);
      const rows2 = data2.data?.[sym]?.[mcode];
      if (!rows2?.length)
        throw new Error("no data");
      const now = Date.now();
      const bars2 = rows2.map((r) => {
        const ts = exchangeStampToUtc(r[0], market);
        return { date: barDate(ts, interval), ts, open: parseFloat(r[1]), close: parseFloat(r[2]), high: parseFloat(r[3]), low: parseFloat(r[4]), volume: parseFloat(r[5]) || 0 };
      });
      const last2 = bars2[bars2.length - 1];
      if (last2 && last2.ts + intervalMs(interval) > now)
        last2.partial = true;
      return { bars: bars2, currency };
    }
    const data = await fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,${Math.min(Math.max(days, 20), 2000)},qfq`);
    const node = data.data?.[sym];
    const rows = node?.qfqday ?? node?.day;
    if (!rows?.length)
      throw new Error("no data");
    const bars = rows.map((r) => {
      const ts = dailyStampToUtc(r[0], market);
      return { date: r[0].slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"), ts, open: parseFloat(r[1]), close: parseFloat(r[2]), high: parseFloat(r[3]), low: parseFloat(r[4]), volume: parseFloat(r[5]) || 0 };
    });
    const last = bars[bars.length - 1];
    if (last && marketClock(market).open && last.date === new Date().toISOString().slice(0, 10))
      last.partial = true;
    return { bars, currency, adjusted: true };
  },
  async fetchQuote(market, canonical) {
    const sym = toTencentSymbol(market, canonical);
    if (!sym)
      throw new Error("unsupported market");
    const text = await fetchQuotesText([sym]);
    const qt = parseQuoteFields(text, sym);
    if (!qt || qt.length < 35)
      throw new Error("no quote data");
    const price = parseFloat(qt[3]);
    const prev = parseFloat(qt[4]);
    if (!Number.isFinite(price) || price <= 0)
      throw new Error("invalid price");
    const asOfTs = quoteStampToUtc(qt[30], market);
    const clock2 = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - prev,
      changePct: prev ? (price - prev) / prev * 100 : 0,
      currency: market === "us" ? "USD" : market === "hk" ? "HKD" : "CNY",
      name: (qt[1] || "").replace(/\s/g, "") || qt[2],
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec: asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined,
      source: "tencent",
      state: clock2.phase === "unknown" ? "unknown" : clock2.phase,
      marketLabel: clock2.label,
      changeBasis: "session"
    };
  }
};

// src/lib/market/sources/yahoo.ts
init_http();
init_detect();
var CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
function intradayRanges(interval, bars, market) {
  const hoursPerDay = market === "crypto" ? 24 : market === "forex" ? 17 : market === "a_share" ? 4 : market === "hk" ? 5.5 : 6.5;
  const daysNeeded = bars * (INTERVAL_MINUTES[interval] ?? 60) / 60 / hoursPerDay * 1.15;
  const table = {
    "1m": [["7d", 6], ["5d", 4], ["1d", 1]],
    "5m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "15m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "30m": [["3mo", 80], ["1mo", 26], ["5d", 4], ["1d", 1]],
    "1h": [["2y", 660], ["1y", 330], ["6mo", 160], ["3mo", 80], ["1mo", 26], ["5d", 4]],
    "4h": [["5y", 1650], ["2y", 660], ["1y", 330], ["6mo", 160], ["3mo", 80], ["1mo", 26]]
  };
  const candidates = table[interval] ?? [["1mo", 26]];
  let first = 0;
  for (let i = 0;i < candidates.length; i++) {
    if (candidates[i][1] >= daysNeeded) {
      first = i;
      break;
    }
  }
  return candidates.slice(first).map(([range]) => range);
}
async function chart(ysym, range, interval) {
  const data = await fetchJson(`${CHART_URL}/${encodeURIComponent(ysym)}?range=${range}&interval=${interval}&includePrePost=false`);
  const result = data.chart.result?.[0];
  if (!result)
    throw new Error(data.chart.error?.description ?? "no data");
  return result;
}
function quoteState(market) {
  const phase = marketClock(market).phase;
  if (phase === "unknown")
    return "unknown";
  return phase;
}
var yahoo = {
  id: "yahoo",
  label: "Yahoo Finance",
  supports: (m) => m !== "crypto",
  async fetchHistory(market, canonical, days, options) {
    const ysym = toYahooSymbol(market, canonical);
    const interval = options?.interval ?? "1d";
    const ranges = interval === "1d" ? [days <= 60 ? "3mo" : days <= 200 ? "1y" : days <= 500 ? "2y" : days <= 1300 ? "5y" : "10y"] : intradayRanges(interval, options?.bars ?? 400, market);
    let result = null;
    let lastError = null;
    for (const range of ranges) {
      try {
        result = await chart(ysym, range, interval);
        break;
      } catch (err) {
        lastError = err;
        if (isRateLimited(err))
          throw err;
      }
    }
    if (!result)
      throw lastError instanceof Error ? lastError : new Error("no data");
    const ts = result.timestamp;
    const q = result.indicators?.quote?.[0];
    if (!ts || !q)
      throw new Error("no data");
    const now = Date.now();
    const bars = [];
    for (let i = 0;i < ts.length; i++) {
      const close = q.close?.[i];
      if (close == null)
        continue;
      const barTs = ts[i] * 1000;
      bars.push({
        date: barDate(barTs, interval),
        ts: barTs,
        open: q.open?.[i] ?? close,
        high: q.high?.[i] ?? close,
        low: q.low?.[i] ?? close,
        close,
        volume: q.volume?.[i] ?? 0
      });
    }
    if (!bars.length)
      throw new Error("empty series");
    const trimmed = options?.bars && bars.length > options.bars ? bars.slice(-options.bars) : bars;
    if (interval !== "1d") {
      const last = trimmed[trimmed.length - 1];
      if (last && last.ts + intervalMs(interval) > now)
        last.partial = true;
    } else {
      const last = trimmed[trimmed.length - 1];
      if (last && market !== "global" && marketClock(market).open && last.date === new Date().toISOString().slice(0, 10))
        last.partial = true;
    }
    return { bars: trimmed, currency: result.meta.currency ?? "USD", adjusted: interval === "1d" };
  },
  async fetchQuote(market, canonical) {
    const ysym = toYahooSymbol(market, canonical);
    const result = await chart(ysym, "1d", "1d");
    const meta = result.meta;
    const price = meta.regularMarketPrice;
    if (price == null)
      throw new Error("no price");
    const prev = meta.regularMarketDayPreviousClose ?? meta.previousClose ?? meta.chartPreviousClose ?? price;
    const asOfTs = meta.regularMarketTime ? meta.regularMarketTime * 1000 : undefined;
    const lagSec = asOfTs ? Math.max(0, Math.round((Date.now() - asOfTs) / 1000)) : undefined;
    const clock2 = marketClock(market);
    return {
      symbol: canonical,
      market,
      price,
      change: price - prev,
      changePct: prev ? (price - prev) / prev * 100 : 0,
      currency: meta.currency ?? "USD",
      name: meta.longName ?? meta.shortName ?? ysym,
      asOf: asOfTs ? new Date(asOfTs).toISOString() : undefined,
      asOfTs,
      lagSec,
      source: "yahoo",
      state: quoteState(market),
      marketLabel: clock2.label,
      changeBasis: market === "crypto" ? "24h" : "session"
    };
  }
};

// src/lib/market/gateway.ts
var SOURCES = {
  yahoo,
  tencent,
  eastmoney,
  kraken,
  okx,
  binance,
  coinbase,
  coingecko,
  bitstamp
};
var DEFAULT_CHAINS = {
  a_share: ["tencent", "eastmoney", "yahoo"],
  hk: ["tencent", "eastmoney", "yahoo"],
  us: ["yahoo", "tencent"],
  crypto: ["okx", "binance"],
  global: ["yahoo"],
  forex: ["yahoo", "kraken"]
};
var VERIFY_SOURCES = {
  a_share: [],
  hk: [],
  us: [],
  crypto: ["coinbase", "coingecko", "bitstamp"],
  global: [],
  forex: []
};
var chainOverrides = {};
function setChainOverrides(overrides) {
  chainOverrides = {};
  for (const [market, order2] of Object.entries(overrides)) {
    const defaults = DEFAULT_CHAINS[market] ?? [];
    const valid = Array.isArray(order2) && order2.length === defaults.length && [...order2].sort().join(",") === [...defaults].sort().join(",");
    if (valid)
      chainOverrides[market] = order2;
  }
}
function getChain(market) {
  return chainOverrides[market] ?? DEFAULT_CHAINS[market];
}
var cache = new Map;
var failedAt = new Map;
var BREAKER_MS = 60000;
var DEEP_BUDGET = 6;
var DEEP_BUDGET_WINDOW = 5 * 60000;
var deepFetches = [];
function cacheGet(key, allowStale = false) {
  const hit = cache.get(key);
  if (!hit)
    return;
  const now = Date.now();
  if (hit.expires > now)
    return hit.value;
  if (allowStale && hit.hardExpires > now)
    return hit.value;
  cache.delete(key);
  return;
}
function cacheSet(key, value, ttlMs, hardTtlMs = ttlMs) {
  const now = Date.now();
  cache.set(key, { value, expires: now + ttlMs, hardExpires: now + Math.max(hardTtlMs, ttlMs) });
  if (cache.size > 800) {
    for (const [k, v] of cache)
      if (v.hardExpires < now)
        cache.delete(k);
  }
}
function deepBudgetAvailable() {
  const now = Date.now();
  while (deepFetches.length && now - deepFetches[0] > DEEP_BUDGET_WINDOW)
    deepFetches.shift();
  return deepFetches.length < DEEP_BUDGET;
}
function markFailure(key) {
  failedAt.set(key, Date.now());
}
function recentlyFailed(key) {
  const at = failedAt.get(key);
  return at != null && Date.now() - at < BREAKER_MS;
}
var HISTORY_TTL = {
  "1m": 15000,
  "5m": 45000,
  "15m": 45000,
  "30m": 45000,
  "1h": 180000,
  "4h": 180000,
  "1d": 30 * 60000
};
var QUOTE_TTL = 20000;
function trimToDays(bars, days, end) {
  let sorted = [...bars].sort((a, b) => a.ts - b.ts);
  if (end)
    sorted = sorted.filter((b) => b.date.slice(0, 10) <= end);
  if (sorted.length > days)
    sorted = sorted.slice(sorted.length - days);
  return sorted;
}
async function getHistory(rawSymbol, options) {
  const interval = options?.interval ?? "1d";
  const detected = detectMarket(rawSymbol);
  const intraday = interval !== "1d";
  const days = intraday ? 30 : Math.min(Math.max(options?.days ?? 365, 5), 2000);
  const barsWanted = options?.bars ?? (intraday ? 400 : days);
  const key = `hist:${detected.market}:${detected.canonical}:${days}:${interval}:${options?.end ?? ""}:${barsWanted}`;
  const deep = barsWanted >= 1000;
  if (!options?.fresh) {
    const cached = cacheGet(key);
    if (cached)
      return { ...cached, attempts: cached.attempts.map((a) => ({ ...a })) };
    const stale = deep ? cacheGet(key, true) : undefined;
    if (stale && !deepBudgetAvailable()) {
      return { ...stale, lagSec: Math.max(0, Math.round((Date.now() - (stale.lastBarCloseTs ?? Date.now())) / 1000)), attempts: [...stale.attempts, { source: stale.source, ok: true, bars: stale.bars.length, ms: 0, error: "served stale (refresh budget)" }] };
    }
  }
  if (deep)
    deepFetches.push(Date.now());
  const attempts = [];
  for (const sourceId of getChain(detected.market)) {
    const source = SOURCES[sourceId];
    if (!source || !source.supports(detected.market))
      continue;
    if (source.supportsInterval && !source.supportsInterval(detected.market, interval))
      continue;
    const breakerKey = `${sourceId}:${detected.market}:${interval}`;
    if (recentlyFailed(breakerKey)) {
      attempts.push({ source: sourceId, ok: false, error: "circuit open (recent failure)", ms: 0 });
      continue;
    }
    const started = Date.now();
    try {
      const { bars, currency, adjusted } = await source.fetchHistory(detected.market, detected.canonical, days, {
        interval,
        bars: barsWanted
      });
      const trimmed = intraday ? bars.length > barsWanted ? [...bars].sort((a, b) => a.ts - b.ts).slice(-barsWanted) : bars : trimToDays(bars, days, options?.end);
      if (!trimmed.length)
        throw new Error("no bars in range");
      const last = trimmed[trimmed.length - 1];
      const lastBarCloseTs = last.ts + intervalMs(interval);
      const result = {
        symbol: detected.canonical,
        market: detected.market,
        bars: trimmed,
        source: sourceId,
        currency,
        adjusted: adjusted ?? (sourceId === "tencent" || sourceId === "eastmoney"),
        interval,
        attempts,
        fetchedAt: new Date().toISOString(),
        partial: Boolean(last.partial),
        lastBarTs: last.ts,
        lastBarCloseTs,
        lagSec: Math.max(0, Math.round((Date.now() - lastBarCloseTs) / 1000))
      };
      attempts.push({ source: sourceId, ok: true, bars: trimmed.length, ms: Date.now() - started });
      const untilClose = lastBarCloseTs - Date.now() + 45000;
      const ttl = barsWanted >= 1000 ? Math.min(60 * 60000, Math.max(20000, untilClose)) : HISTORY_TTL[interval] ?? 60000;
      cacheSet(key, result, ttl, deep ? ttl + 90 * 60000 : ttl);
      return result;
    } catch (err) {
      markFailure(breakerKey);
      attempts.push({
        source: sourceId,
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 120) : "unknown error",
        ms: Date.now() - started
      });
    }
  }
  const summary = attempts.map((a) => `${a.source}: ${a.ok ? "ok" : a.error}`).join("; ");
  throw Object.assign(new Error(`All ${detected.market} data sources failed for ${detected.canonical} (${summary})`), {
    attempts,
    market: detected.market
  });
}
async function getQuote(rawSymbol, options) {
  const detected = detectMarket(rawSymbol);
  const key = `quote:${detected.market}:${detected.canonical}`;
  if (!options?.fresh) {
    const cached = cacheGet(key);
    if (cached)
      return { ...cached, lagSec: cached.lagSec != null ? Math.max(0, Math.round((Date.now() - (cached.asOfTs ?? Date.now())) / 1000)) : undefined };
  }
  let lastError = "no sources";
  for (const sourceId of getChain(detected.market)) {
    const source = SOURCES[sourceId];
    if (!source?.fetchQuote || !source.supports(detected.market))
      continue;
    const breakerKey = `${sourceId}:${detected.market}:quote`;
    if (recentlyFailed(breakerKey)) {
      lastError = `${sourceId} circuit open`;
      continue;
    }
    try {
      const quote = await source.fetchQuote(detected.market, detected.canonical);
      cacheSet(key, quote, QUOTE_TTL);
      return quote;
    } catch (err) {
      markFailure(breakerKey);
      lastError = err instanceof Error ? err.message : "unknown error";
    }
  }
  try {
    const hist = await getHistory(detected.canonical, { interval: detected.market === "crypto" ? "15m" : "1d", days: 10, bars: 2 });
    const last = hist.bars[hist.bars.length - 1];
    const prev = hist.bars[hist.bars.length - 2] ?? last;
    const asOfTs = last.ts;
    const quote = {
      symbol: detected.canonical,
      market: detected.market,
      price: last.close,
      change: last.close - prev.close,
      changePct: prev.close ? (last.close - prev.close) / prev.close * 100 : 0,
      currency: hist.currency,
      asOf: new Date(asOfTs).toISOString(),
      asOfTs,
      lagSec: Math.max(0, Math.round((Date.now() - asOfTs) / 1000)),
      source: `${hist.source} (bar close)`
    };
    cacheSet(key, quote, QUOTE_TTL);
    return quote;
  } catch {
    throw new Error(`Quote unavailable for ${detected.canonical}: ${lastError}`);
  }
}
async function getQuotesBatch(symbols, options) {
  return Promise.all(symbols.map(async (symbol) => {
    try {
      return { symbol, quote: await getQuote(symbol, options) };
    } catch (e) {
      return { symbol, quote: null, error: e instanceof Error ? e.message : "failed" };
    }
  }));
}
function isHistoryStale(result) {
  const mins = intervalMs(result.interval ?? "1d") / 60000;
  return result.lagSec > Math.max(3 * 60, 2 * mins * 60);
}
function gatewayStatus() {
  return Object.keys(DEFAULT_CHAINS).map((market) => ({
    market,
    chain: getChain(market),
    labels: Object.fromEntries(getChain(market).map((id) => [id, SOURCES[id]?.label ?? id])),
    verify: VERIFY_SOURCES[market] ?? []
  }));
}

// src/lib/market/verify.ts
init_detect();
var THRESHOLD_PCT = {
  forex: 0.15,
  us: 0.2,
  global: 0.3,
  a_share: 0.2,
  hk: 0.2,
  crypto: 0.4
};
var STALE_SEC = {
  forex: 180,
  us: 180,
  global: 300,
  a_share: 180,
  hk: 180,
  crypto: 120
};
async function verifyPrice(rawSymbol) {
  const detected = detectMarket(rawSymbol);
  const ids = [...new Set([...getChain(detected.market), ...VERIFY_SOURCES[detected.market] ?? []])];
  const checkedAt = new Date().toISOString();
  const clock2 = marketClock(detected.market);
  const thresholdPct = THRESHOLD_PCT[detected.market];
  const checks = await Promise.all(ids.map(async (id) => {
    const base = { source: id, label: SOURCES[id]?.label ?? id, price: null, asOf: null, asOfTs: null, fetchedAt: checkedAt, lagSec: null, stale: false, deviationPct: null };
    const src = SOURCES[id];
    if (!src || !src.supports(detected.market) || !src.fetchQuote)
      return { ...base, error: "unsupported" };
    const started = Date.now();
    try {
      const q = await src.fetchQuote(detected.market, detected.canonical);
      const lagSec = q.asOfTs ? Math.max(0, Math.round((Date.now() - q.asOfTs) / 1000)) : null;
      const bid = q.bid ?? null;
      const ask = q.ask ?? null;
      const wideBook = bid != null && ask != null && (ask - bid) / ((ask + bid) / 2) > 0.005;
      const stale = wideBook || clock2.open && (lagSec == null || lagSec > STALE_SEC[detected.market]);
      const note = wideBook ? "illiquid book — excluded" : lagSec == null ? "no exchange timestamp" : clock2.open && lagSec > STALE_SEC[detected.market] ? "stale" : undefined;
      return {
        ...base,
        price: q.price,
        asOf: q.asOf ?? null,
        asOfTs: q.asOfTs ?? null,
        lagSec,
        stale,
        note,
        bid,
        ask,
        ms: Date.now() - started
      };
    } catch (e) {
      return { ...base, error: e instanceof Error ? e.message.slice(0, 80) : "failed", ms: Date.now() - started };
    }
  }));
  const priced = checks.filter((c) => c.price != null);
  const fresh = priced.filter((c) => !c.stale);
  if (!priced.length) {
    return { symbol: detected.canonical, market: detected.market, consensus: null, consensusAsOf: null, spreadPct: null, thresholdPct, status: "no_data", freshSources: 0, marketOpen: clock2.open, sessionLabel: clock2.label, sources: checks, checkedAt };
  }
  const pool = fresh.length ? fresh : priced;
  const prices = pool.map((v) => v.price).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  let consensus;
  if (prices.length >= 3)
    consensus = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  else if (prices.length === 2) {
    const primary = pool.find((c) => c.source === getChain(detected.market)[0]);
    consensus = primary ? primary.price : (prices[0] + prices[1]) / 2;
  } else
    consensus = prices[0];
  const newest = [...pool].sort((a, b) => (b.asOfTs ?? 0) - (a.asOfTs ?? 0))[0];
  for (const v of priced)
    v.deviationPct = consensus ? (v.price - consensus) / consensus * 100 : 0;
  const spreadPct = consensus ? (prices[prices.length - 1] - prices[0]) / consensus * 100 : null;
  const freshSources = fresh.length;
  let status;
  if (!freshSources && clock2.open)
    status = "no_data";
  else if (freshSources <= 1 && clock2.open)
    status = "single_source";
  else if (spreadPct != null && spreadPct > thresholdPct)
    status = "divergent";
  else
    status = "verified";
  return {
    symbol: detected.canonical,
    market: detected.market,
    consensus,
    consensusAsOf: newest?.asOf ?? null,
    spreadPct: spreadPct != null ? Math.round(spreadPct * 1000) / 1000 : null,
    thresholdPct,
    status,
    freshSources,
    marketOpen: clock2.open,
    sessionLabel: clock2.label,
    sources: checks,
    checkedAt
  };
}

// src/lib/signals/costs.ts
var ROUND_TRIP_COST = {
  forex: 0.00012,
  crypto: 0.0021,
  us: 0.0005,
  a_share: 0.0015,
  hk: 0.0018,
  global: 0.0015
};
var MAX_COST_R = 0.15;
function roundTripCost(market, spreadPct) {
  const base = ROUND_TRIP_COST[market] ?? 0.001;
  const live = spreadPct != null && spreadPct > 0 ? spreadPct / 100 + base * 0.35 : 0;
  return Math.max(base, live);
}

// src/lib/signals/indicators.ts
function sma(values, period) {
  const out = [];
  let sum = 0;
  for (let i = 0;i < values.length; i++) {
    sum += values[i];
    if (i >= period)
      sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}
function ema(values, period) {
  const out = [];
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0;i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev == null) {
      let sum = 0;
      for (let j = 0;j < period; j++)
        sum += values[j];
      prev = sum / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out.push(prev);
  }
  return out;
}
function rsi(closes, period = 14) {
  const out = [null];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1;i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = Math.max(diff, 0);
    const loss = Math.max(-diff, 0);
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      out.push(i === period ? rsiFrom(avgGain, avgLoss) : null);
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out.push(rsiFrom(avgGain, avgLoss));
    }
  }
  return out;
}
function rsiFrom(avgGain, avgLoss) {
  if (avgLoss === 0)
    return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}
function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);
  const macdLine = closes.map((_, i) => emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null);
  const start = macdLine.findIndex((v) => v != null);
  const signal = new Array(closes.length).fill(null);
  if (start >= 0) {
    const vals = macdLine.slice(start).map((v) => v);
    const sig = ema(vals, signalPeriod);
    for (let i = 0;i < sig.length; i++)
      signal[start + i] = sig[i];
  }
  const hist = closes.map((_, i) => macdLine[i] != null && signal[i] != null ? macdLine[i] - signal[i] : null);
  return { macd: macdLine, signal, hist };
}
function bollinger(closes, period = 20, mult = 2) {
  const mid = sma(closes, period);
  const upper = [];
  const lower = [];
  const bandwidth = [];
  for (let i = 0;i < closes.length; i++) {
    if (mid[i] == null) {
      upper.push(null);
      lower.push(null);
      bandwidth.push(null);
      continue;
    }
    let sumSq = 0;
    for (let j = i - period + 1;j <= i; j++)
      sumSq += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sumSq / period);
    const u = mid[i] + mult * sd;
    const l = mid[i] - mult * sd;
    upper.push(u);
    lower.push(l);
    bandwidth.push((u - l) / mid[i]);
  }
  return { upper, middle: mid, lower, bandwidth };
}
function atr(bars, period = 14) {
  const trs = [];
  for (let i = 0;i < bars.length; i++) {
    if (i === 0) {
      trs.push(bars[i].high - bars[i].low);
      continue;
    }
    const prev = bars[i - 1].close;
    trs.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prev), Math.abs(bars[i].low - prev)));
  }
  const out = new Array(bars.length).fill(null);
  if (bars.length < period)
    return out;
  let sum = 0;
  for (let i = 0;i < period; i++)
    sum += trs[i];
  out[period - 1] = sum / period;
  for (let i = period;i < bars.length; i++) {
    out[i] = (out[i - 1] * (period - 1) + trs[i]) / period;
  }
  return out;
}
function stochastic(bars, period = 14, smoothK = 3, smoothD = 3) {
  const raw2 = [];
  for (let i = 0;i < bars.length; i++) {
    if (i < period - 1) {
      raw2.push(null);
      continue;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1;j <= i; j++) {
      hh = Math.max(hh, bars[j].high);
      ll = Math.min(ll, bars[j].low);
    }
    raw2.push(hh === ll ? 50 : (bars[i].close - ll) / (hh - ll) * 100);
  }
  const k = smoothSeries(raw2, smoothK);
  const d = smoothSeries(k, smoothD);
  return { k, d };
}
function smoothSeries(series, period) {
  const out = new Array(series.length).fill(null);
  for (let i = 0;i < series.length; i++) {
    if (i < period - 1)
      continue;
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1;j <= i; j++) {
      if (series[j] == null) {
        ok = false;
        break;
      }
      sum += series[j];
    }
    out[i] = ok ? sum / period : null;
  }
  return out;
}
function adx(bars, period = 14) {
  const plusDM = [0];
  const minusDM = [0];
  const trs = [bars[0] ? bars[0].high - bars[0].low : 0];
  for (let i = 1;i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    const prev2 = bars[i - 1].close;
    trs.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prev2), Math.abs(bars[i].low - prev2)));
  }
  const smooth = (arr) => {
    const out2 = new Array(arr.length).fill(null);
    if (arr.length < period)
      return out2;
    let sum2 = 0;
    for (let i = 0;i < period; i++)
      sum2 += arr[i];
    out2[period - 1] = sum2;
    for (let i = period;i < arr.length; i++) {
      out2[i] = (out2[i - 1] * (period - 1) + arr[i]) / period;
    }
    return out2;
  };
  const sTR = smooth(trs);
  const sP = smooth(plusDM);
  const sM = smooth(minusDM);
  const dx = bars.map((_, i) => {
    if (sTR[i] == null || sP[i] == null || sM[i] == null || !sTR[i])
      return null;
    const pDI = sP[i] / sTR[i] * 100;
    const mDI = sM[i] / sTR[i] * 100;
    if (pDI + mDI === 0)
      return 0;
    return Math.abs(pDI - mDI) / (pDI + mDI) * 100;
  });
  const out = new Array(bars.length).fill(null);
  const start = dx.findIndex((v) => v != null);
  if (start < 0)
    return out;
  let prev = null;
  let count = 0;
  let sum = 0;
  for (let i = start;i < dx.length; i++) {
    if (dx[i] == null)
      continue;
    count++;
    if (count <= period) {
      sum += dx[i];
      if (count === period)
        prev = sum / period;
    } else {
      prev = (prev * (period - 1) + dx[i]) / period;
    }
    if (prev != null && count >= period)
      out[i] = prev;
  }
  return out;
}
function findLevels(bars, left = 3, right = 3, tolerancePct = 0.15) {
  if (bars.length < left + right + 1)
    return [];
  const last = bars[bars.length - 1].close;
  const pivotsHigh = [];
  const pivotsLow = [];
  for (let i = left;i < bars.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left;j <= i + right; j++) {
      if (j === i)
        continue;
      if (bars[j].high >= bars[i].high)
        isHigh = false;
      if (bars[j].low <= bars[i].low)
        isLow = false;
    }
    if (isHigh)
      pivotsHigh.push({ i, price: bars[i].high });
    if (isLow)
      pivotsLow.push({ i, price: bars[i].low });
  }
  const cluster = (pivots, type) => {
    const tol = last * tolerancePct / 100;
    const clusters = [];
    for (const p of pivots.sort((a, b) => a.price - b.price)) {
      const c = clusters.find((cl) => Math.abs(cl.prices[cl.prices.length - 1] - p.price) <= tol);
      if (c) {
        c.prices.push(p.price);
        c.lastIndex = Math.max(c.lastIndex, p.i);
      } else {
        clusters.push({ prices: [p.price], lastIndex: p.i });
      }
    }
    return clusters.map((cl) => {
      const price = cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length;
      const recency = cl.lastIndex / bars.length;
      const strength = Math.min(3, Math.max(1, Math.round(cl.prices.length * 0.8 + recency)));
      return {
        price: round(price),
        type,
        touches: cl.prices.length,
        strength
      };
    });
  };
  const levels = [...cluster(pivotsHigh, "resistance"), ...cluster(pivotsLow, "support")];
  return levels.sort((a, b) => a.price - b.price);
}
function levelsAround(levels, price) {
  if (!(price > 0))
    return levels;
  const side = (above) => levels.filter((l) => l.price > 0 && l.price !== price && l.price > price === above).sort((a, b) => above ? a.price - b.price : b.price - a.price).slice(0, 3).map((l) => ({ ...l, type: above ? "resistance" : "support" }));
  return [...side(false), ...side(true)];
}
function round(v, digits) {
  const d = digits ?? (Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6);
  const f = 10 ** d;
  return Math.round(v * f) / f;
}
function roc(closes, period = 10) {
  return closes.map((c, i) => i >= period && closes[i - period] ? (c - closes[i - period]) / closes[i - period] * 100 : null);
}
function donchian(bars, period = 20) {
  const upper = [];
  const lower = [];
  for (let i = 0;i < bars.length; i++) {
    if (i < period - 1) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1;j <= i; j++) {
      hh = Math.max(hh, bars[j].high);
      ll = Math.min(ll, bars[j].low);
    }
    upper.push(hh);
    lower.push(ll);
  }
  return { upper, lower };
}
function swingPivots(bars, left = 3, right = 3) {
  const out = [];
  for (let i = left;i < bars.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left;j <= i + right; j++) {
      if (j === i)
        continue;
      if (bars[j].high >= bars[i].high)
        isHigh = false;
      if (bars[j].low <= bars[i].low)
        isLow = false;
    }
    if (isHigh)
      out.push({ index: i, price: bars[i].high, kind: "high" });
    if (isLow)
      out.push({ index: i, price: bars[i].low, kind: "low" });
  }
  return out;
}
function slope(series, i, period = 5) {
  const a = series[i - period];
  const b = series[i];
  if (a == null || b == null || a === 0)
    return null;
  return (b - a) / Math.abs(a) / period;
}
function crossUp(a, b, i) {
  const a0 = a[i - 1];
  const b0 = b[i - 1];
  const a1 = a[i];
  const b1 = b[i];
  return a0 != null && b0 != null && a1 != null && b1 != null && a0 <= b0 && a1 > b1;
}
function crossDown(a, b, i) {
  const a0 = a[i - 1];
  const b0 = b[i - 1];
  const a1 = a[i];
  const b1 = b[i];
  return a0 != null && b0 != null && a1 != null && b1 != null && a0 >= b0 && a1 < b1;
}
function median(values) {
  if (!values.length)
    return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function wilsonLower(wins, n, z = 1.645) {
  if (n === 0)
    return 0;
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / denom);
}

// src/lib/trading/paper.ts
init_detect();
var FEE_BPS = 2;
var SLIPPAGE_BPS = 2;
var FOREX_LEVERAGE = 20;
var USD_LIKE = new Set(["USD", "USDT", "USDC", "BUSD", "FDUSD", "TUSD", "DAI"]);
var MINOR_UNITS = { GBX: { major: "GBP", fraction: 0.1 }, ZAC: { major: "ZAR", fraction: 0.01 } };
var FX_CODE = /^([A-Z]{6})(?:=X)?$/;
var quoteProvider = (symbol, opts) => getQuote(symbol, opts);
var historyProvider = (symbol, o) => getHistory(symbol, o);
function fxPair(symbol) {
  const m = FX_CODE.exec(symbol);
  return m && detectMarket(symbol).market === "forex" ? { base: m[1].slice(0, 3), quote: m[1].slice(3, 6) } : null;
}
async function usdPerUnit(currency) {
  const c = currency.trim().toUpperCase();
  if (!c || USD_LIKE.has(c))
    return 1;
  const minor = MINOR_UNITS[c];
  if (minor) {
    const major = await usdPerUnit(minor.major);
    return major == null ? null : major * minor.fraction;
  }
  for (const symbol of [`${c}USD=X`, `USD${c}=X`]) {
    try {
      const q = await quoteProvider(symbol);
      if (q.price > 0)
        return symbol.startsWith("USD") ? 1 / q.price : q.price;
    } catch {}
  }
  return null;
}
async function quoteToUsd(pair, price) {
  if (pair.quote === "USD")
    return 1;
  if (pair.base === "USD")
    return price > 0 ? 1 / price : null;
  return usdPerUnit(pair.quote);
}
async function quoteCurrencyToUsd(symbol, price) {
  const pair = fxPair(symbol);
  if (pair)
    return quoteToUsd(pair, price);
  let currency;
  try {
    currency = (await quoteProvider(symbol)).currency || "USD";
  } catch {
    return null;
  }
  return usdPerUnit(currency);
}
var emptyPosition = () => ({ qty: 0, avgPrice: 0, basis: 0, realized: 0, cashflow: 0 });
function applyFill(pos, side, qty, price, fee, conv, onMargin) {
  const signed = side === "buy" ? qty : -qty;
  const feeUsd = fee * conv;
  let profit = 0;
  if (pos.qty !== 0 && Math.sign(pos.qty) !== Math.sign(signed)) {
    const closed = Math.min(Math.abs(pos.qty), qty);
    const direction = Math.sign(pos.qty);
    profit = closed * (price - pos.avgPrice) * direction * conv;
    pos.realized += profit;
    pos.basis -= closed / Math.abs(pos.qty) * pos.basis;
    if (qty > closed) {
      pos.avgPrice = price;
      if (!onMargin)
        pos.basis += -direction * (qty - closed) * price * conv;
    }
  } else {
    pos.avgPrice = (Math.abs(pos.qty) * pos.avgPrice + qty * price) / (Math.abs(pos.qty) + qty);
    if (!onMargin)
      pos.basis += signed * price * conv;
  }
  pos.qty += signed;
  if (Math.abs(pos.qty) < 0.000000001) {
    pos.qty = 0;
    pos.avgPrice = 0;
    pos.basis = 0;
  }
  pos.realized -= feeUsd;
  pos.cashflow += onMargin ? profit - feeUsd : side === "buy" ? -(price * qty) - feeUsd : price * qty - feeUsd;
}
var byFillTime = (a, b) => (a.filledAt ?? a.createdAt) - (b.filledAt ?? b.createdAt);
async function computePositions(orders) {
  const positions = new Map;
  for (const o of [...orders].sort(byFillTime)) {
    if (o.status !== "filled" || o.filledPrice == null)
      continue;
    const pos = positions.get(o.symbol) ?? emptyPosition();
    positions.set(o.symbol, pos);
    applyFill(pos, o.side, o.filledQty ?? o.qty, o.filledPrice, o.fee, await quoteCurrencyToUsd(o.symbol, o.filledPrice) ?? 1, fxPair(o.symbol) !== null);
  }
  return positions;
}
var fallbackConversion = (symbol, price) => {
  const pair = fxPair(symbol);
  return pair && pair.base === "USD" && price > 0 ? 1 / price : 1;
};
async function snapshotFromAccount(account, orders) {
  const positions = await computePositions(orders);
  const open = [...positions].filter(([, p]) => p.qty !== 0);
  const live = new Map;
  await Promise.all(open.map(async ([symbol]) => {
    try {
      live.set(symbol, (await quoteProvider(symbol, { fresh: true })).price);
    } catch {}
  }));
  let realizedTotal = 0;
  let cash = account.startingCash;
  let forexNotional = 0;
  let openValue = 0;
  const outPositions = [];
  for (const [symbol, pos] of positions) {
    realizedTotal += pos.realized;
    cash += pos.cashflow;
    if (!pos.qty)
      continue;
    const price = live.get(symbol) ?? pos.avgPrice;
    const conv = await quoteCurrencyToUsd(symbol, price).catch(() => null) ?? fallbackConversion(symbol, price);
    const notional = Math.abs(pos.qty) * price * conv;
    const margin = fxPair(symbol) !== null;
    const unrealizedPnl = margin ? pos.qty * (price - pos.avgPrice) * conv : pos.qty * price * conv - pos.basis;
    openValue += unrealizedPnl + (margin ? 0 : pos.basis);
    if (margin)
      forexNotional += notional;
    outPositions.push({ symbol, market: detectMarket(symbol).market, qty: pos.qty, avgCost: pos.avgPrice, lastPrice: price, marketValue: notional, unrealizedPnl, unrealizedPct: notional > 0 ? unrealizedPnl / notional * 100 : 0 });
  }
  const nav = cash + openValue;
  return {
    id: account.id,
    name: account.name,
    baseCurrency: account.baseCurrency,
    cash,
    startingCash: account.startingCash,
    positions: outPositions.sort((a, b) => b.marketValue - a.marketValue),
    nav,
    totalPnl: nav - account.startingCash,
    totalPnlPct: account.startingCash > 0 ? (nav - account.startingCash) / account.startingCash * 100 : 0,
    openOrders: orders.filter((o) => o.status === "pending").length,
    realizedPnl: realizedTotal,
    forexNotional,
    leverage: nav > 0 ? forexNotional / nav : null
  };
}
async function getAccountSnapshot(store, accountId) {
  const account = await store.getAccount(accountId);
  if (!account)
    return null;
  return snapshotFromAccount(account, await store.listOrders(accountId));
}
async function bookFill(store, order2, price) {
  const fee = price * order2.qty * (FEE_BPS / 1e4);
  const conv = await quoteCurrencyToUsd(order2.symbol, price) ?? 1;
  const others = (await store.listOrders(order2.accountId)).filter((o) => o.id !== order2.id);
  const pos = (await computePositions(others)).get(order2.symbol) ?? emptyPosition();
  const before = pos.cashflow;
  applyFill(pos, order2.side, order2.qty, price, fee, conv, fxPair(order2.symbol) !== null);
  if (!await store.fillOrder(order2.id, { filledPrice: price, filledQty: order2.qty, fee, filledAt: Date.now() }))
    return { fee: 0, filled: false };
  await store.updateCash(order2.accountId, pos.cashflow - before);
  return { fee, filled: true };
}
async function placePaperOrder(store, input) {
  const account = await store.getAccount(input.accountId);
  if (!account)
    return { ok: false, message: "Account not found" };
  if (!(input.qty > 0) || !Number.isFinite(input.qty))
    return { ok: false, message: "Quantity must be a positive number" };
  const detected = detectMarket(input.symbol);
  const symbol = detected.canonical;
  const pair = fxPair(symbol);
  if (input.type === "limit" && !(input.limitPrice && input.limitPrice > 0))
    return { ok: false, message: "Limit orders require a positive limit price" };
  let livePrice;
  try {
    livePrice = (await quoteProvider(symbol, { fresh: true })).price;
  } catch (e) {
    return { ok: false, message: `No price is available for ${symbol} (${e instanceof Error ? e.message : "data source unavailable"})` };
  }
  const refPrice = input.type === "limit" ? input.limitPrice : livePrice;
  const conv = await quoteCurrencyToUsd(symbol, refPrice).catch(() => null) ?? null;
  if (conv == null)
    return { ok: false, message: `Paper trading cannot value ${symbol}: its quote currency has no USD rate` };
  const snapshot = await snapshotFromAccount(account, await store.listOrders(input.accountId));
  const notional = input.qty * refPrice * conv;
  if (pair) {
    const held = snapshot.positions.find((p) => p.symbol === symbol)?.qty ?? 0;
    const after = Math.abs(held + (input.side === "buy" ? input.qty : -input.qty)) * refPrice * conv;
    const exposure = snapshot.forexNotional - Math.abs(held) * refPrice * conv + after;
    const maximum = Math.max(snapshot.nav, 0) * FOREX_LEVERAGE;
    if (exposure > maximum + 0.000001)
      return { ok: false, message: `Forex exposure limit: the order would take the open forex notional to ${usd(exposure)} against a maximum of ${usd(maximum)} (${FOREX_LEVERAGE} × equity ${usd(snapshot.nav)})` };
  } else if (input.side === "buy") {
    const cost = input.qty * refPrice * (1 + (SLIPPAGE_BPS + FEE_BPS) / 1e4) * conv;
    if (cost > snapshot.cash + 0.000001)
      return { ok: false, message: `Insufficient cash: need ${usd(cost)}, have ${usd(snapshot.cash)}` };
  }
  const order2 = await store.createOrder({ accountId: input.accountId, symbol, market: detected.market, side: input.side, type: input.type, qty: input.qty, limitPrice: input.limitPrice ?? null, note: input.note ?? null, source: input.source ?? "manual" });
  if (input.type === "limit") {
    const marketable = input.side === "buy" ? livePrice <= refPrice : livePrice >= refPrice;
    if (!marketable)
      return { ok: true, message: `Limit ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)} is pending — it fills when the market price reaches it`, orderId: order2.id };
    const atMarket = livePrice * (1 + (input.side === "buy" ? 1 : -1) * (SLIPPAGE_BPS / 1e4));
    const price2 = input.side === "buy" ? Math.min(atMarket, refPrice) : Math.max(atMarket, refPrice);
    const { fee: fee2, filled: filled2 } = await bookFill(store, order2, price2);
    if (!filled2)
      return { ok: false, message: `The limit order for ${symbol} could not be filled` };
    return { ok: true, message: `Limit ${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} @ ${fmtPrice(refPrice, pair)} filled @ ${fmtPrice(price2, pair)} (the market was already at ${fmtPrice(livePrice, pair)}) — fee ${usd(fee2 * conv)}`, orderId: order2.id, fill: { price: price2, qty: input.qty, fee: fee2 } };
  }
  const price = refPrice * (1 + (input.side === "buy" ? 1 : -1) * (SLIPPAGE_BPS / 1e4));
  const { fee, filled } = await bookFill(store, order2, price);
  if (!filled)
    return { ok: false, message: `The order for ${symbol} could not be filled` };
  return { ok: true, message: `${input.side.toUpperCase()} ${describe(symbol, input.qty, pair)} filled @ ${fmtPrice(price, pair)} — fee ${usd(fee * conv)}`, orderId: order2.id, fill: { price, qty: input.qty, fee } };
}
var usd = (v) => `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD`;
function fmtPrice(price, pair) {
  if (pair)
    return price.toFixed(pair.quote === "JPY" ? 3 : 5);
  return price >= 1000 ? price.toFixed(2) : price >= 1 ? price.toFixed(4) : price.toFixed(6);
}
function describe(symbol, qty, pair) {
  if (!pair)
    return `${qty} ${symbol}`;
  const lots = qty / 1e5;
  return `${lots.toFixed(2).replace(/\.?0+$/, "")} ${lots === 1 ? "lot" : "lots"} ${symbol} (${qty.toLocaleString("en-US")} units)`;
}
async function refreshLimitOrders(store, accountId) {
  const account = await store.getAccount(accountId);
  if (!account)
    return 0;
  let filled = 0;
  for (const order2 of await store.listPendingLimitOrders(accountId)) {
    let price;
    try {
      price = (await quoteProvider(order2.symbol, { fresh: true })).price;
    } catch {
      continue;
    }
    const limit = order2.limitPrice ?? 0;
    if (!(order2.side === "buy" ? price <= limit : price >= limit))
      continue;
    const fillPrice = limit;
    if (!(limit > 0))
      continue;
    if (!fxPair(order2.symbol) && order2.side === "buy") {
      const snapshot = await snapshotFromAccount(account, await store.listOrders(accountId));
      const cost = fillPrice * order2.qty * (1 + FEE_BPS / 1e4) * (await quoteCurrencyToUsd(order2.symbol, fillPrice) ?? 1);
      if (cost > snapshot.cash)
        continue;
    }
    if ((await bookFill(store, order2, fillPrice)).filled)
      filled++;
  }
  return filled;
}
async function navHistory(store, accountId, days = 120) {
  const account = await store.getAccount(accountId);
  if (!account)
    return [];
  const filled = (await store.listOrders(accountId)).filter((o) => o.status === "filled" && o.filledPrice != null).sort(byFillTime);
  const createdDate = new Date(account.createdAt).toISOString().slice(0, 10);
  const symbols = [...new Set(filled.map((o) => o.symbol))];
  const priceSeries = new Map;
  await Promise.allSettled(symbols.map(async (symbol) => {
    const m = new Map;
    try {
      for (const b of (await historyProvider(symbol, { days })).bars)
        m.set(b.date, b.close);
    } catch {}
    priceSeries.set(symbol, m);
  }));
  const priceAt = (symbol, date) => {
    const m = priceSeries.get(symbol);
    if (!m?.size)
      return null;
    if (m.get(date) != null)
      return m.get(date);
    let best = null;
    let bestDate = "";
    for (const [d, p] of m)
      if (d < date && d > bestDate)
        bestDate = d, best = p;
    return best;
  };
  const fixed = new Map;
  for (const symbol of symbols) {
    const pair = fxPair(symbol);
    if (!pair || pair.base !== "USD" && pair.quote !== "USD")
      fixed.set(symbol, await quoteCurrencyToUsd(symbol, 1).catch(() => null) ?? 1);
  }
  const convAt = (symbol, price) => {
    const pair = fxPair(symbol);
    if (!pair)
      return fixed.get(symbol) ?? 1;
    if (pair.quote === "USD")
      return 1;
    if (pair.base === "USD")
      return price > 0 ? 1 / price : 0;
    return fixed.get(symbol) ?? 1;
  };
  const allDates = new Set;
  for (const m of priceSeries.values())
    for (const d of m.keys())
      allDates.add(d);
  const dates = [...allDates].sort().filter((d) => d >= createdDate).slice(-days);
  if (!dates.length)
    dates.push(createdDate);
  const out = [];
  const positions = new Map;
  let next = 0;
  for (const date of dates) {
    while (next < filled.length && new Date(filled[next].filledAt ?? filled[next].createdAt).toISOString().slice(0, 10) <= date) {
      const o = filled[next++];
      const pos = positions.get(o.symbol) ?? emptyPosition();
      positions.set(o.symbol, pos);
      applyFill(pos, o.side, o.filledQty ?? o.qty, o.filledPrice, o.fee, convAt(o.symbol, o.filledPrice), fxPair(o.symbol) !== null);
    }
    let nav = account.startingCash;
    for (const [symbol, pos] of positions) {
      nav += pos.cashflow;
      if (!pos.qty)
        continue;
      const price = priceAt(symbol, date) ?? pos.avgPrice;
      const conv = convAt(symbol, price);
      nav += fxPair(symbol) ? pos.qty * (price - pos.avgPrice) * conv : pos.qty * price * conv;
    }
    out.push({ date, nav });
  }
  return out;
}

// src/lib/signals/plan.ts
var VALIDITY_BARS = { "5m": 3, "15m": 3, "30m": 3, "1h": 2, "4h": 1, "1d": 1 };
var EVENT_BLACKOUT_MS = 30 * 60000;
var MIN = 60000;
var ceilMinute = (t) => Math.ceil(t / MIN) * MIN;
function liquid(market, t) {
  if (market !== "forex")
    return true;
  return fxSessions(new Date(t)).some((s) => s.open && (s.name === "London" || s.name === "New York"));
}
function firstInstant(from, to, ok) {
  const step = 30 * MIN;
  for (let t = from;t <= to; t += step) {
    if (!ok(t))
      continue;
    let lo = Math.max(from, t - step);
    let hi = t;
    while (hi - lo > MIN) {
      const mid = Math.floor((lo + hi) / (2 * MIN)) * MIN;
      if (ok(mid))
        hi = mid;
      else
        lo = mid;
    }
    return hi;
  }
  return null;
}
function sessionLabel(market, t) {
  if (market === "forex") {
    const open = fxSessions(new Date(t)).filter((s) => s.open).map((s) => s.name);
    return open.length ? `${open.join(" + ")} session` : "no major FX session (quiet hours)";
  }
  if (market === "crypto") {
    const h = new Date(t).getUTCHours();
    return h >= 13 && h < 20 ? "US trading hours (busiest for crypto)" : h >= 7 && h < 13 ? "European trading hours" : "Asian trading hours";
  }
  return marketClock(market, new Date(t)).label;
}
function buildTradePlan(input) {
  const { market, timeframe } = input;
  const barMs = intervalMs(timeframe);
  const validityBars = VALIDITY_BARS[timeframe] ?? 2;
  const now = Math.floor(input.now / MIN) * MIN;
  const anchor = input.signalTs ?? now;
  let rule = "as soon as the trigger bar has closed — the replayed entry is the next bar open";
  let earliest = ceilMinute(Math.max(anchor, now));
  let latest = anchor + validityBars * barMs;
  if (!marketClock(market, new Date(anchor)).open) {
    const open = nextMarketOpen(market, Math.max(anchor, now));
    if (open != null) {
      earliest = open;
      latest = open + validityBars * barMs;
      rule = "at the next session open — the market was closed when the signal formed";
    }
  }
  const close = nextMarketClose(market, earliest);
  if (close != null && close < latest)
    latest = close;
  const blackouts = [];
  for (const e of input.events ?? []) {
    if (!Number.isFinite(e.time))
      continue;
    const from = e.time - EVENT_BLACKOUT_MS;
    const to = e.time + EVENT_BLACKOUT_MS;
    if (to <= earliest || from >= latest)
      continue;
    blackouts.push({ from, to, reason: `${e.currency} ${e.title}` });
  }
  blackouts.sort((a, b) => a.from - b.from);
  const first = blackouts[0];
  if (first) {
    if (first.from > earliest)
      latest = Math.min(latest, first.from);
    else {
      earliest = first.to;
      if (earliest > latest)
        latest = earliest;
      rule = "after the high-impact release has passed";
    }
  }
  let recommended = earliest;
  if (market === "forex" && !liquid(market, earliest)) {
    const liq = firstInstant(earliest, latest, (t) => liquid(market, t));
    if (liq != null) {
      recommended = liq;
      rule = "first liquid session (London or New York) inside the entry window";
    }
  }
  return {
    earliest,
    recommended,
    latest: Math.max(latest, earliest),
    validityBars,
    barMinutes: Math.round(barMs / MIN),
    marketOpen: marketClock(market, new Date(recommended)).open,
    session: sessionLabel(market, recommended),
    blackouts,
    rule
  };
}
function tradePlanStatus(plan, now) {
  if (now < plan.earliest)
    return "pending";
  if (now > plan.latest)
    return "expired";
  const lastQuarter = Math.max(5 * MIN, (plan.latest - plan.earliest) * 0.25);
  return now >= plan.latest - lastQuarter ? "closing" : "open";
}
var utc = (t) => `${fmtZoned(t)} UTC`;
function validZone(tz) {
  if (!tz)
    return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
function zoneLabel(zone) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(new Date).find((p) => p.type === "timeZoneName")?.value ?? zone;
  } catch {
    return zone;
  }
}
function planTimes(plan, tz) {
  const zone = validZone(tz) ? tz : "UTC";
  const at = (t) => ({ utc: utc(t), local: `${fmtZoned(t, zone)} ${zoneLabel(zone)}` });
  return { zone, zoneLabel: zoneLabel(zone), recommended: at(plan.recommended), latest: at(plan.latest) };
}
function describeTradePlan(plan, now) {
  const status = tradePlanStatus(plan, now);
  if (status === "expired")
    return `Entry window closed ${utc(plan.latest)} — do not enter at the quoted level any more.`;
  const head = status === "pending" ? `Enter at ${utc(plan.recommended)}` : `Enter at ${utc(plan.recommended)} (now)`;
  const bars = `${plan.validityBars} × ${plan.barMinutes}-min bar${plan.validityBars === 1 ? "" : "s"} after the trigger close`;
  const out = [`${head}; the order matches the computed entry until ${utc(plan.latest)} (${bars}). ${plan.session}.`];
  for (const b of plan.blackouts)
    out.push(`Avoid ${utc(b.from)} – ${utc(b.to)} (${b.reason}).`);
  return out.join(" ");
}
var FX_PAIR = /^[A-Z]{6}(=X)?$/;
async function positionSizing(input) {
  const dist = Math.abs(input.entry - input.stopLoss);
  if (!(dist > 0) || !(input.entry > 0))
    return [];
  const fx = FX_PAIR.test(input.symbol);
  const pair = fx ? fxPair(input.symbol) : null;
  let exact = true;
  let conv = 1;
  if (pair && pair.base !== "USD" && pair.quote !== "USD") {
    const rate = await usdPerUnit(pair.quote).catch(() => null);
    if (rate == null)
      exact = false;
    else
      conv = rate;
  } else if (pair && pair.base === "USD")
    conv = 1 / input.entry;
  return input.accounts.map((a) => {
    let qty = a.nav * (input.riskPct ?? 1) / 100 / (dist * conv);
    let lots = null;
    if (pair) {
      lots = Math.floor(qty / 1000 + 0.000000001) / 100;
      qty = lots * 1e5;
    }
    const riskAmount = qty * dist * conv;
    const notional = qty * input.entry * conv;
    return { accountId: a.id, name: a.name, riskPct: a.nav > 0 ? riskAmount / a.nav * 100 : 0, riskAmount, qty, lots, notional, affordable: notional > 0 && (pair ? notional <= a.nav * FOREX_LEVERAGE : notional <= a.cash), exact };
  });
}

// src/lib/signals/setups.ts
var SETUP_LABELS = {
  trend_pullback: "Trend pullback (continuation)",
  breakout: "Breakout (range expansion)",
  mean_reversion: "Mean reversion (band rejection)",
  momentum_shift: "Momentum shift (MACD zero-cross)",
  directional_bias: "Directional structure (early watch)"
};
var SETUP_DESCRIPTIONS = {
  trend_pullback: "Trade with the higher-timeframe trend after a controlled pullback into the 20-EMA zone, triggered by an engulfing bar, a break of the previous high/low, a stochastic cross or an RSI turn.",
  breakout: "Trade a close beyond the 20-bar Donchian extreme on range expansion with a strong close, rising ADX and (where volume exists) above-average participation.",
  mean_reversion: "Fade a Bollinger-band pierce with a stretched RSI when price closes back inside the band in the rejection direction; best in ranging regimes and at swing levels.",
  momentum_shift: "Trade the MACD histogram zero-line cross when price is on the confirming side of the 50-EMA and rate-of-change agrees.",
  directional_bias: "Early directional alignment tracked via EMA trend slope, ADX directional index, MACD histogram, and RSI before a primary trigger completes."
};
var TF_PARAMS = {
  "5m": { pullback: 10, maxHold: 48, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.5 },
  "15m": { pullback: 8, maxHold: 32, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.5 },
  "30m": { pullback: 7, maxHold: 24, donchian: 20, validationBars: 4000, warmup: 60, rr: 1.75 },
  "1h": { pullback: 6, maxHold: 24, donchian: 20, validationBars: 6000, warmup: 60, rr: 2 },
  "4h": { pullback: 5, maxHold: 20, donchian: 20, validationBars: 3000, warmup: 60, rr: 2 },
  "1d": { pullback: 5, maxHold: 15, donchian: 20, validationBars: 1500, warmup: 60, rr: 2 }
};
var TIMEFRAMES = Object.keys(TF_PARAMS);
var HORIZON = {
  "5m": "scalp",
  "15m": "scalp",
  "30m": "intraday",
  "1h": "intraday",
  "4h": "swing",
  "1d": "swing"
};
var LTF_MINUTES = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440 };
var HTF_MINUTES = { "5m": 30, "15m": 60, "30m": 120, "1h": 240, "4h": 1440 };
var SESSION_FILTERED = new Set(["5m", "15m", "30m", "1h"]);
function resample(bars, htfMs, byIndex) {
  const out = [];
  let bucket = NaN;
  for (let idx = 0;idx < bars.length; idx++) {
    const b = bars[idx];
    const key = byIndex ? Math.floor(idx / byIndex) : b.ts != null ? Math.floor(b.ts / htfMs) * htfMs : Math.floor(idx / Math.max(1, Math.round(htfMs / 60000)));
    const last = out[out.length - 1];
    if (!last || key !== bucket) {
      out.push({ date: b.date, ts: b.ts != null && !byIndex ? key : b.ts, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
      bucket = key;
    } else {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    }
  }
  return out;
}
function htfTrendSeries(bars, ltfMs, htfMs, byIndex) {
  const out = new Array(bars.length).fill(0);
  if (!htfMs || bars.length < 60)
    return out;
  const h = resample(bars, htfMs, byIndex);
  const hc = h.map((b) => b.close);
  const e20 = ema(hc, 20);
  const e50 = ema(hc, 50);
  let k = 0;
  for (let i = 0;i < bars.length; i++) {
    const bi = bars[i];
    const closeTime = bi?.ts != null ? bi.ts + ltfMs : (i + 1) * ltfMs;
    while (k < h.length) {
      const hk = h[k];
      const closed = byIndex ? (k + 1) * byIndex <= i + 1 : (hk?.ts != null ? hk.ts + htfMs : (k + 1) * htfMs) <= closeTime;
      if (!closed)
        break;
      k++;
    }
    const last = k - 1;
    if (last >= 49 && e20[last] != null && e50[last] != null)
      out[i] = e20[last] > e50[last] ? 1 : -1;
  }
  return out;
}
function sessionSeries(bars, ltfMs, rule) {
  if (rule !== "fx")
    return bars.map(() => true);
  return bars.map((b, i) => {
    const t = b.ts != null ? b.ts + ltfMs : i * ltfMs;
    const h = new Date(t).getUTCHours();
    return h >= 7 && h < 17;
  });
}
function directionalIndex(bars, period = 14) {
  const plusDM = [0];
  const minusDM = [0];
  const trs = [bars[0] ? bars[0].high - bars[0].low : 0];
  for (let k = 1;k < bars.length; k++) {
    const up = bars[k].high - bars[k - 1].high;
    const down = bars[k - 1].low - bars[k].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    trs.push(Math.max(bars[k].high - bars[k].low, Math.abs(bars[k].high - bars[k - 1].close), Math.abs(bars[k].low - bars[k - 1].close)));
  }
  const smooth = (arr) => {
    const out = new Array(arr.length).fill(null);
    if (arr.length < period)
      return out;
    let sum = 0;
    for (let k = 0;k < period; k++)
      sum += arr[k];
    out[period - 1] = sum;
    for (let k = period;k < arr.length; k++)
      out[k] = (out[k - 1] * (period - 1) + arr[k]) / period;
    return out;
  };
  const sTR = smooth(trs);
  const sP = smooth(plusDM);
  const sM = smooth(minusDM);
  const plus = [];
  const minus = [];
  for (let k = 0;k < bars.length; k++) {
    if (sTR[k] == null || !sTR[k]) {
      plus.push(null);
      minus.push(null);
      continue;
    }
    plus.push(sP[k] / sTR[k] * 100);
    minus.push(sM[k] / sTR[k] * 100);
  }
  return { plus, minus };
}
function computeContext(bars, params, opts = {}) {
  const closes = bars.map((b) => b.close);
  const bb = bollinger(closes, 20, 2);
  const atrArr = atr(bars, 14);
  const atrPct = atrArr.map((a, k) => a == null || !closes[k] ? null : a / closes[k] * 100);
  const di = directionalIndex(bars, 14);
  const hasVolume = bars.slice(-50).some((b) => b.volume > 0);
  const recentAtrPct = atrPct.slice(-100).filter((v) => v != null);
  const tf = opts.timeframe ?? "";
  const ltfMs = (LTF_MINUTES[tf] ?? 60) * 60000;
  const htfMinutes = opts.htfMinutes ?? HTF_MINUTES[tf] ?? 0;
  const session = opts.session ?? (SESSION_FILTERED.has(tf) && opts.market === "forex" ? "fx" : "always");
  const htfTrend = htfMinutes ? htfTrendSeries(bars, ltfMs, htfMinutes * 60000, tf === "1d" ? 5 : undefined) : new Array(bars.length).fill(0);
  const sessionOk = sessionSeries(bars, ltfMs, session);
  return {
    bars,
    n: bars.length,
    i: bars.length - 1,
    closes,
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    rsi: rsi(closes, 14),
    macd: macd(closes),
    bb,
    atr: atrArr,
    atrPct,
    atrPctMedian: median(recentAtrPct),
    stoch: stochastic(bars),
    adx: adx(bars, 14),
    plusDI: di.plus,
    minusDI: di.minus,
    roc10: roc(closes, 10),
    don: donchian(bars, params.donchian),
    volMa: sma(bars.map((b) => b.volume), 20),
    pivots: swingPivots(bars, 3, 3),
    hasVolume,
    params,
    price: opts.price ?? closes[closes.length - 1],
    market: opts.market,
    htfTrend,
    sessionOk
  };
}
function regimeOf(c, i = c.i) {
  const a = c.adx[i];
  const e20 = c.ema20[i];
  const e50 = c.ema50[i];
  const e200 = c.ema200[i];
  let stack = 0;
  if (e20 != null && e50 != null && e200 != null)
    stack = e20 > e50 && e50 > e200 ? 1 : e20 < e50 && e50 < e200 ? -1 : 0;
  if (a == null)
    return stack === 0 ? "range" : stack === 1 ? "trend_up" : "trend_down";
  if (a < 18)
    return "range";
  if (a >= 22) {
    if (stack !== 0)
      return stack === 1 ? "trend_up" : "trend_down";
    const di = c.plusDI[i] != null && c.minusDI[i] != null ? c.plusDI[i] > c.minusDI[i] ? 1 : -1 : e50 != null ? c.closes[i] > e50 ? 1 : -1 : 0;
    return di === 1 ? "trend_up" : "trend_down";
  }
  return "transitional";
}
var fmt = (v) => v == null ? "-" : v.toPrecision(5);
function trendPullback(c, i, dir) {
  if (!htfAllows(c, i, "trend_pullback", dir))
    return null;
  const reg = regimeOf(c, i);
  if (dir === 1 ? reg !== "trend_up" : reg !== "trend_down")
    return null;
  const lb = c.params.pullback;
  if (i - lb - 2 < 30)
    return null;
  const e20 = c.ema20[i];
  if (e20 == null)
    return null;
  const a = c.atr[i - 1] ?? c.atr[i];
  if (!a)
    return null;
  let touched = false;
  for (let j = i - lb + 1;j <= i; j++) {
    const e = c.ema20[j];
    if (e == null)
      continue;
    if (dir === 1 ? c.bars[j].low <= e + 0.35 * a : c.bars[j].high >= e - 0.35 * a)
      touched = true;
  }
  if (!touched)
    return null;
  const sl = slope(c.ema20, i, lb);
  if (sl == null || (dir === 1 ? sl < -0.0005 : sl > 0.0005))
    return null;
  const b = c.bars[i];
  const p = c.bars[i - 1];
  if (dir === 1 ? b.close <= e20 : b.close >= e20)
    return null;
  const engulf = dir === 1 ? b.close > b.open && p.close < p.open && b.close >= p.open && b.open <= p.close : b.close < b.open && p.close > p.open && b.close <= p.open && b.open >= p.close;
  const breakPrev = dir === 1 ? b.close > p.high : b.close < p.low;
  const stochCross = dir === 1 ? crossUp(c.stoch.k, c.stoch.d, i) && (c.stoch.k[i] ?? 100) < 65 : crossDown(c.stoch.k, c.stoch.d, i) && (c.stoch.k[i] ?? 0) > 35;
  const r = c.rsi[i];
  const rp = c.rsi[i - 1];
  const rsiTurn = r != null && rp != null && (dir === 1 ? r > rp && rp < 48 : r < rp && rp > 52);
  const triggers = [engulf && "bullish engulfing", breakPrev && (dir === 1 ? "break of prior high" : "break of prior low"), stochCross && "stochastic cross", rsiTurn && "RSI turn"].filter(Boolean);
  if (!triggers.length)
    return null;
  if (r != null && (dir === 1 ? r > 70 : r < 30))
    return null;
  if (Math.abs(b.close - e20) > 2 * a)
    return null;
  return { id: "trend_pullback", dir, trigger: `pullback into the 20-EMA zone, ${triggers.join(" + ")}` };
}
function breakout(c, i, dir) {
  if (!htfAllows(c, i, "breakout", dir))
    return null;
  const dc = c.params.donchian;
  if (i - dc - 2 < 30)
    return null;
  const priorHigh = c.don.upper[i - 1];
  const priorLow = c.don.lower[i - 1];
  if (priorHigh == null || priorLow == null)
    return null;
  const a = c.atr[i - 1];
  if (!a)
    return null;
  const b = c.bars[i];
  if (dir === 1 ? b.close <= priorHigh + 0.05 * a : b.close >= priorLow - 0.05 * a)
    return null;
  const range = b.high - b.low;
  const body = Math.abs(b.close - b.open);
  if (!(range >= 1.1 * a || range > 0 && body / range >= 0.6))
    return null;
  const closePos = range > 0 ? (b.close - b.low) / range : 0.5;
  if (dir === 1 ? closePos < 0.65 : closePos > 0.35)
    return null;
  const adxI = c.adx[i];
  const adxPrev = c.adx[i - 3];
  if (adxI != null && adxI < 16 && !(adxPrev != null && adxI > adxPrev + 1))
    return null;
  let volNote = "";
  if (c.hasVolume) {
    const vm = c.volMa[i - 1];
    const ratio = vm ? b.volume / vm : 0;
    if (ratio < 0.9)
      return null;
    volNote = `, volume ${ratio.toFixed(2)}x avg`;
  }
  if (c.ema20[i] != null && Math.abs(b.close - c.ema20[i]) > 3 * a)
    return null;
  return { id: "breakout", dir, trigger: `close ${dir === 1 ? "above" : "below"} the ${dc}-bar ${dir === 1 ? "high " + fmt(priorHigh) : "low " + fmt(priorLow)}${volNote}, ADX ${adxI == null ? "-" : adxI.toFixed(0)}` };
}
function meanReversion(c, i, dir) {
  if (!htfAllows(c, i, "mean_reversion", dir))
    return null;
  const reg = regimeOf(c, i);
  const adxI = c.adx[i];
  if (reg === (dir === 1 ? "trend_down" : "trend_up") && adxI != null && adxI >= 28)
    return null;
  const l = c.bb.lower[i];
  const u = c.bb.upper[i];
  if (l == null || u == null)
    return null;
  const a = c.atr[i - 1];
  if (!a)
    return null;
  const b = c.bars[i];
  const p = c.bars[i - 1];
  const pierced = dir === 1 ? b.low <= l || c.bb.lower[i - 1] != null && p.low <= c.bb.lower[i - 1] : b.high >= u || c.bb.upper[i - 1] != null && p.high >= c.bb.upper[i - 1];
  if (!pierced)
    return null;
  const r = c.rsi[i];
  if (r == null || (dir === 1 ? r > 38 : r < 62))
    return null;
  const range = b.high - b.low;
  const closePos = range > 0 ? (b.close - b.low) / range : 0.5;
  const backInside = dir === 1 ? b.close > l : b.close < u;
  const directionOk = dir === 1 ? b.close > b.open : b.close < b.open;
  if (!backInside || !directionOk || (dir === 1 ? closePos < 0.5 : closePos > 0.5))
    return null;
  const ap = c.atrPct[i];
  if (ap != null && c.atrPctMedian && ap > 3 * c.atrPctMedian)
    return null;
  const pivotNear = c.pivots.some((pv) => pv.index < i - 1 && (dir === 1 ? pv.kind === "low" && Math.abs(pv.price - b.low) <= 0.6 * a : pv.kind === "high" && Math.abs(pv.price - b.high) <= 0.6 * a));
  return { id: "mean_reversion", dir, trigger: `rejection from the ${dir === 1 ? "lower" : "upper"} Bollinger band (RSI ${r.toFixed(0)})${pivotNear ? " at a swing level" : ""}` };
}
function momentumShift(c, i, dir) {
  if (!htfAllows(c, i, "momentum_shift", dir))
    return null;
  const h = c.macd.hist[i];
  const hp = c.macd.hist[i - 1];
  const e50 = c.ema50[i];
  const e20 = c.ema20[i];
  if (h == null || hp == null || e50 == null || e20 == null)
    return null;
  if (dir === 1 ? !(hp <= 0 && h > 0) : !(hp >= 0 && h < 0))
    return null;
  if (dir === 1 ? c.closes[i] <= e50 : c.closes[i] >= e50)
    return null;
  const rc = c.roc10[i];
  if (rc == null || (dir === 1 ? rc < 0 : rc > 0))
    return null;
  const r = c.rsi[i];
  if (r == null || (dir === 1 ? r > 70 : r < 30))
    return null;
  const a = c.atr[i];
  if (a && Math.abs(c.closes[i] - e20) > 2.5 * a)
    return null;
  return { id: "momentum_shift", dir, trigger: `MACD histogram crossed ${dir === 1 ? "above" : "below"} zero with price ${dir === 1 ? "above" : "below"} the 50-EMA` };
}
function detectSetupsAt(c, i) {
  if (i < 30 || i >= c.n)
    return [];
  if (!c.sessionOk[i])
    return [];
  const out = [];
  for (const dir of [1, -1]) {
    for (const det of [trendPullback, breakout, meanReversion, momentumShift]) {
      const hit = det(c, i, dir);
      if (hit)
        out.push(hit);
    }
  }
  return out;
}
var HTF_RULE = {
  trend_pullback: "with",
  momentum_shift: "with",
  breakout: "not_against",
  mean_reversion: "not_against"
};
function htfAllows(c, i, id, dir) {
  const t = c.htfTrend[i];
  if (t === 0)
    return true;
  return HTF_RULE[id] === "with" ? t === dir : t !== -dir;
}

// src/lib/signals/universe.ts
var POOL_UNIVERSE = {
  forex: ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD", "EURJPY", "GBPJPY", "AUDJPY"],
  crypto: ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX"],
  us: ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "NFLX"],
  a_share: ["600519", "600036", "000858", "601318", "000001"],
  hk: ["00700", "09988", "00005", "01299", "00388"],
  global: ["^GSPC", "^NDX", "^DJI", "GC=F", "CL=F"]
};
var SCAN_UNIVERSE = {
  forex: ["EURUSD=X", "GBPUSD=X", "USDJPY=X", "AUDUSD=X", "USDCAD=X", "USDCHF=X", "NZDUSD=X", "EURJPY=X", "GBPJPY=X", "AUDJPY=X", "EURGBP=X", "EURAUD=X"],
  crypto: ["BTC-USDT", "ETH-USDT", "SOL-USDT", "BNB-USDT", "XRP-USDT", "DOGE-USDT", "ADA-USDT", "AVAX-USDT", "LINK-USDT", "SUI-USDT"],
  us: ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "NFLX", "SPY", "QQQ", "COIN"],
  a_share: ["600519", "600036", "000858", "601318", "000001"],
  hk: ["00700", "09988", "00005", "01299"],
  global: ["XAUUSD", "XAGUSD", "GC=F", "CL=F", "^GSPC", "^NDX", "^DJI"]
};
var DEFAULT_SCAN_UNIVERSE = {
  forex: SCAN_UNIVERSE.forex,
  crypto: SCAN_UNIVERSE.crypto,
  us: SCAN_UNIVERSE.us,
  global: SCAN_UNIVERSE.global
};
function resolveUniverseSymbols(uni) {
  const key = String(uni || "all").toLowerCase();
  if (key === "all")
    return [...new Set(Object.values(DEFAULT_SCAN_UNIVERSE).flat())];
  if (key === "commodities" || key === "indices" || key === "metals")
    return SCAN_UNIVERSE.global;
  return SCAN_UNIVERSE[key] ?? [...new Set(Object.values(DEFAULT_SCAN_UNIVERSE).flat())];
}
function poolUniverse(market) {
  return POOL_UNIVERSE[market] ?? [];
}

// src/lib/signals/validate.ts
var MIN_OOS_TRADES = 6;
var MIN_POOLED_EFF = 30;
var HALF_LIFE_FRAC = 1 / 3;
var SHRINK_K = 8;
var POOL_SHRINK_K = 24;
var SYMBOL_TOWARD_POOL_K = 6;
function splitIndexOf(c) {
  return c.params.warmup + Math.floor((c.n - c.params.warmup) * 0.7);
}
function replayTrades(c, setupId, dir, params, symbol) {
  const bars = c.bars;
  const out = [];
  let nextAllowed = c.params.warmup;
  const span = Math.max(1, c.n - c.params.warmup);
  for (let i = c.params.warmup;i < bars.length; i++) {
    if (i < nextAllowed)
      continue;
    const end = i + params.maxHold;
    if (end > bars.length - 1)
      break;
    const hit = detectSetupsAt(c, i).find((s) => s.id === setupId && s.dir === dir);
    if (!hit)
      continue;
    const a = c.atr[i] ?? c.atr[i - 1];
    if (!a)
      continue;
    const entry = bars[i + 1].open;
    const dist = params.atrMult * a;
    const costR = params.costPct * entry / dist;
    const stop = dir === 1 ? entry - dist : entry + dist;
    const target = dir === 1 ? entry + dist * params.rr : entry - dist * params.rr;
    let exit = bars[end].close;
    let exitIndex = end;
    let outcome = "timeout";
    for (let j = i + 1;j <= end; j++) {
      const b = bars[j];
      const hitStop = dir === 1 ? b.low <= stop : b.high >= stop;
      const hitTarget = dir === 1 ? b.high >= target : b.low <= target;
      if (hitStop) {
        exit = stop;
        exitIndex = j;
        outcome = "loss";
        break;
      }
      if (hitTarget) {
        exit = target;
        exitIndex = j;
        outcome = "win";
        break;
      }
    }
    const gross = dir * (exit - entry) / dist;
    out.push({
      entryIndex: i + 1,
      exitIndex,
      entry,
      exit,
      r: gross - costR,
      costR,
      barsHeld: exitIndex - i,
      outcome,
      oos: false,
      ageFrac: (c.n - (i + 1)) / span,
      symbol
    });
    nextAllowed = i + 1 + Math.max(2, Math.floor(params.maxHold / 2));
  }
  return out;
}
function stats(trades) {
  const wins = trades.filter((t) => t.outcome === "win").length;
  const losses = trades.filter((t) => t.outcome === "loss").length;
  const timeouts = trades.length - wins - losses;
  const grossWin = trades.filter((t) => t.r > 0).reduce((a, t) => a + t.r, 0);
  const grossLoss = trades.filter((t) => t.r < 0).reduce((a, t) => a - t.r, 0);
  const n = trades.length || 1;
  return {
    trades: trades.length,
    wins,
    losses,
    timeouts,
    winRate: trades.length ? wins / trades.length : 0,
    expectancyR: trades.reduce((a, t) => a + t.r, 0) / n,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 20 : 0,
    avgBarsHeld: trades.reduce((a, t) => a + t.barsHeld, 0) / n
  };
}
function weighted(trades) {
  let sw = 0;
  let sww = 0;
  let wins = 0;
  let r = 0;
  let cost = 0;
  let gw = 0;
  let gl = 0;
  for (const t of trades) {
    const w = Math.pow(0.5, t.ageFrac / HALF_LIFE_FRAC);
    sw += w;
    sww += w * w;
    if (t.outcome === "win")
      wins += w;
    r += w * t.r;
    cost += w * t.costR;
    if (t.r > 0)
      gw += w * t.r;
    else
      gl -= w * t.r;
  }
  const n = trades.length;
  return {
    n,
    nEff: sw > 0 ? sw * sw / sww : 0,
    winRate: sw > 0 ? wins / sw : 0,
    expectancyR: sw > 0 ? r / sw : 0,
    costR: sw > 0 ? cost / sw : 0,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? 20 : 0
  };
}
function calibrated(wr, nEff, rr, costR, prior, k) {
  const breakeven = 1 / (1 + rr);
  const prob = (nEff * wr + k * prior) / (nEff + k);
  return { breakeven, prob, expectancyR: prob * rr - (1 - prob) - costR };
}
function summarizeTrades(trades, splitIndex, params, bars, warmup, pooled) {
  const inStats = stats(trades.filter((t) => t.entryIndex <= splitIndex));
  const oosTrades = trades.filter((t) => t.entryIndex > splitIndex);
  const oosStats = stats(oosTrades);
  const all = stats(trades);
  const w = weighted(trades);
  const ownValidated = oosStats.trades >= MIN_OOS_TRADES && oosStats.expectancyR > 0 && all.expectancyR > 0;
  const usePool = Boolean(pooled);
  const cal = calibrated(w.winRate, w.nEff, params.rr, w.costR, usePool ? pooled.prob : 1 / (1 + params.rr), usePool ? SYMBOL_TOWARD_POOL_K : SHRINK_K);
  const recent = trades.slice(-40);
  const winCount = recent.filter((t) => t.outcome === "win").length;
  return {
    rr: params.rr,
    atrMult: params.atrMult,
    costPct: params.costPct,
    all,
    inSample: inStats,
    outOfSample: oosStats,
    basis: usePool ? "pooled" : ownValidated ? "out_of_sample" : "all",
    winRate: w.winRate,
    prob: cal.prob,
    breakevenWinRate: cal.breakeven,
    expectancyR: cal.expectancyR,
    profitFactor: Math.min(w.profitFactor, 20),
    wilsonLower: wilsonLower(all.wins, all.trades),
    recentWinRate: recent.length ? winCount / recent.length : w.winRate,
    avgHoldBars: all.avgBarsHeld,
    testedBars: bars.length - warmup,
    testedFrom: bars[warmup]?.date ?? "",
    testedTo: bars[bars.length - 1]?.date ?? "",
    validated: Boolean(pooled?.validated) || ownValidated,
    nEff: w.nEff,
    pooled: pooled ?? null,
    sampleSize: pooled?.validated ? "pooled" : ownValidated ? "symbol" : "low"
  };
}
function summarizePooled(trades, meta, symbols) {
  const all = stats(trades);
  const oos = stats(trades.filter((t) => t.oos));
  const w = weighted(trades);
  const robust = oos.trades >= MIN_OOS_TRADES && oos.expectancyR > 0 && all.expectancyR > 0;
  const validated = w.nEff >= MIN_POOLED_EFF && robust;
  const cal = calibrated(w.winRate, w.nEff, meta.rr, w.costR, 1 / (1 + meta.rr), POOL_SHRINK_K);
  return {
    key: pooledKey(meta.market, meta.setupId, meta.dir, meta.timeframe, meta.rr, meta.atrMult),
    market: meta.market,
    setupId: meta.setupId,
    dir: meta.dir,
    timeframe: meta.timeframe,
    rr: meta.rr,
    atrMult: meta.atrMult,
    symbols,
    all,
    outOfSample: oos,
    winRate: w.winRate,
    prob: cal.prob,
    breakevenWinRate: cal.breakeven,
    expectancyR: cal.expectancyR,
    profitFactor: Math.min(w.profitFactor, 20),
    wilsonLower: wilsonLower(all.wins, all.trades),
    nEff: w.nEff,
    validated,
    computedAt: new Date().toISOString()
  };
}
var pooledKey = (market, setupId, dir, timeframe, rr, atrMult = 1.5) => `${market}|${setupId}|${dir}|${timeframe}|${rr}|${atrMult}`;
function validateSetup(c, setupId, dir, params, pooled, symbol) {
  const trades = replayTrades(c, setupId, dir, params, symbol);
  const splitIndex = splitIndexOf(c);
  for (const t of trades)
    t.oos = t.entryIndex > splitIndex;
  return { stats: { setupId, dir, ...summarizeTrades(trades, splitIndex, params, c.bars, c.params.warmup, pooled) }, trades };
}

// src/lib/signals/pooled.ts
var SETUPS = ["trend_pullback", "breakout", "mean_reversion", "momentum_shift"];
var DIRECTIONS = [1, -1];
var ATR_MULT = 1.5;
var provider = null;
var memory = new Map;
var MEMORY_TTL = 6 * 60 * 60000;
function setPooledStatsProvider(fn) {
  provider = fn;
}
async function getPooledStats(market, timeframe) {
  const now = Date.now();
  const k = `${market}|${timeframe}`;
  const hit = memory.get(k);
  if (hit && hit.expires > now)
    return hit.stats;
  if (provider) {
    const stored = await provider(market, timeframe).catch(() => null);
    if (stored && stored.size) {
      memory.set(k, { stats: stored, expires: now + MEMORY_TTL });
      return stored;
    }
  }
  const computed = await computePooledStats(market, timeframe).catch(() => []);
  const map = new Map(computed.map((s) => [s.key, s]));
  if (map.size)
    memory.set(k, { stats: map, expires: now + MEMORY_TTL });
  return map;
}
async function computePooledStats(market, timeframe, options) {
  const params = TF_PARAMS[timeframe];
  if (!params)
    return [];
  const symbols = options?.symbols?.length ? options.symbols : poolUniverse(market);
  if (!symbols.length)
    return [];
  const atrMult = options?.atrMult ?? ATR_MULT;
  const costPct = roundTripCost(market);
  const pools = new Map;
  let used = 0;
  const queue = [...symbols];
  const worker = async () => {
    while (queue.length) {
      const sym = queue.shift();
      try {
        const hist = await getHistory(sym, { interval: timeframe, bars: params.validationBars, days: Math.ceil(params.validationBars * 1.2) });
        const bars = hist.bars.filter((b) => !b.partial);
        if (bars.length < params.warmup + 200)
          continue;
        const ctx = computeContext(bars, params, { timeframe, market });
        const split = splitIndexOf(ctx);
        used++;
        for (const id of SETUPS) {
          for (const dir of DIRECTIONS) {
            const trades = replayTrades(ctx, id, dir, { rr: params.rr, atrMult, maxHold: params.maxHold, costPct }, sym);
            for (const t of trades)
              t.oos = t.entryIndex > split;
            const key = pooledKey(market, id, dir, timeframe, params.rr, atrMult);
            pools.set(key, [...pools.get(key) ?? [], ...trades]);
          }
        }
      } catch {}
    }
  };
  await Promise.all([worker(), worker()]);
  const out = [];
  for (const [key, trades] of pools) {
    if (!trades.length)
      continue;
    const [m, id, d, tf, rr] = key.split("|");
    out.push(summarizePooled(trades, { market: m, setupId: id, dir: Number(d), timeframe: tf, rr: Number(rr), atrMult, maxHold: params.maxHold, costPct }, used));
  }
  return out;
}

// src/lib/signals/sentiment.ts
init_detect();
var CRYPTO_NAMES = {
  BTC: ["bitcoin", "btc"],
  ETH: ["ethereum", "eth", "ether"],
  SOL: ["solana", "sol"],
  BNB: ["bnb", "binance coin", "binance token"],
  XRP: ["xrp", "ripple"],
  DOGE: ["dogecoin", "doge"],
  ADA: ["cardano", "ada"],
  AVAX: ["avalanche", "avax"],
  LINK: ["chainlink", "link"],
  DOT: ["polkadot", "dot"],
  LTC: ["litecoin", "ltc"],
  MATIC: ["polygon", "matic"]
};
var COMPANY_NAMES = {
  AAPL: ["apple", "iphone", "ipad", "app store"],
  MSFT: ["microsoft", "azure", "copilot"],
  NVDA: ["nvidia", "geforce", "blackwell"],
  TSLA: ["tesla", "model 3", "model y", "cybertruck"],
  AMZN: ["amazon", "aws"],
  META: ["meta platforms", "facebook", "instagram", "whatsapp"],
  GOOGL: ["alphabet", "google", "youtube"],
  NFLX: ["netflix"],
  SPY: ["s&p 500", "s&p", "sp500"],
  QQQ: ["nasdaq 100", "nasdaq"],
  "^GSPC": ["s&p 500", "s&p", "sp500", "wall street", "us stocks", "stock market"],
  "^NDX": ["nasdaq 100", "nasdaq", "tech stocks"],
  "^DJI": ["dow jones", "dow industrials", "the dow"],
  "GC=F": ["gold", "gold price", "bullion"],
  "CL=F": ["crude oil", "wti", "oil price", "oil prices", "brent"],
  "^HSI": ["hang seng", "hong kong stocks"],
  "000001.SS": ["shanghai composite", "a-shares", "china stocks"]
};
var CN_NAMES = {
  "600519": ["贵州茅台", "茅台", "moutai"],
  "600036": ["招商银行", "china merchants bank"],
  "000858": ["五粮液", "wuliangye"],
  "601318": ["中国平安", "ping an"],
  "000001": ["平安银行", "ping an bank"],
  "00700": ["腾讯", "tencent", "wechat"],
  "09988": ["阿里巴巴", "alibaba"],
  "00005": ["汇丰", "hsbc"],
  "01299": ["友邦", "aia"],
  "00388": ["香港交易所", "hkex"]
};
var CURRENCY = {
  USD: { aliases: ["dollar", "usd", "greenback", "fed"], economy: ["federal reserve", "us economy", "nonfarm", "non-farm", "us inflation", "us jobs"] },
  EUR: { aliases: ["euro", "eur"], economy: ["ecb", "eurozone", "euro zone", "european central bank"] },
  JPY: { aliases: ["yen", "jpy"], economy: ["boj", "bank of japan", "nikkei"] },
  GBP: { aliases: ["pound", "sterling", "gbp"], economy: ["boe", "bank of england", "uk economy"] },
  AUD: { aliases: ["australian dollar", "aud"], economy: ["rba", "reserve bank of australia"] },
  NZD: { aliases: ["new zealand dollar", "kiwi", "nzd"], economy: ["rbnz"] },
  CAD: { aliases: ["canadian dollar", "loonie", "cad"], economy: ["bank of canada", "boc"] },
  CHF: { aliases: ["swiss franc", "chf"], economy: ["snb", "swiss national bank"] },
  CNY: { aliases: ["yuan", "renminbi", "cny", "rmb"], economy: ["pboc", "people's bank of china", "china economy"] },
  HKD: { aliases: ["hong kong dollar", "hkd"], economy: ["hkma"] }
};
var KNOWN_CODES = new Set(["USD", "EUR", "JPY", "GBP", "AUD", "NZD", "CAD", "CHF", "CNY", "HKD", "XAU", "XAG", "SGD", "MXN", "ZAR", "TRY", "SEK", "NOK", "PLN", "KRW", "INR", "BRL", "DKK", "CNH", "BTC", "ETH"]);
function resolveEntity(rawSymbol, displayName) {
  const d = detectMarket(rawSymbol);
  const canonical = d.canonical;
  const market = d.market;
  const fallback = (displayName ?? canonical).toLowerCase();
  if (market === "forex") {
    const pair = canonical.replace("=X", "");
    const base = pair.slice(0, 3);
    const quote = pair.slice(3, 6);
    const b = CURRENCY[base];
    const q = CURRENCY[quote];
    const aliases2 = [...new Set([...b?.aliases ?? [], ...q?.aliases ?? [], pair.toLowerCase(), `${base.toLowerCase()}/${quote.toLowerCase()}`, `${base.toLowerCase()} ${quote.toLowerCase()}`])];
    return {
      market,
      canonical,
      aliases: aliases2,
      sector: [],
      queries: [`${base}/${quote}`, `${base}${quote} forex`, `${base.toLowerCase()} ${quote.toLowerCase()} outlook`],
      currencies: [base, quote],
      base,
      quote,
      lang: "en"
    };
  }
  if (market === "crypto") {
    const baseSym = canonical.split("-")[0];
    const specific = CRYPTO_NAMES[baseSym] ?? [baseSym.toLowerCase()];
    const generic = ["bitcoin", "btc", "crypto", "cryptocurrencies", "cryptocurrency", "digital assets", "altcoin", "altcoins"];
    return {
      market,
      canonical,
      aliases: specific,
      sector: generic.filter((g) => !specific.includes(g)),
      queries: [`${specific[0]} news`, `${specific[0]} price analysis`],
      currencies: ["USD"],
      lang: "en"
    };
  }
  if (market === "a_share" || market === "hk") {
    const aliases2 = CN_NAMES[canonical] ?? [fallback];
    const zh = aliases2.some((a) => /[\u4e00-\u9fff]/.test(a));
    return {
      market,
      canonical,
      aliases: aliases2,
      sector: zh ? ["a股", "股市", "沪指", "港股", "恒生指数"] : ["china stocks", "a-shares", "hong kong stocks", "hang seng"],
      queries: zh ? [`${aliases2[0]} 新闻`, `${aliases2[0]} 股价 走势`] : [`${aliases2[0]} news`, `${aliases2[0]} stock`],
      currencies: ["CNY", "USD"],
      lang: zh ? "zh" : "en"
    };
  }
  const key = canonical.toUpperCase();
  const aliases = COMPANY_NAMES[key] ?? (displayName ? [displayName.toLowerCase(), canonical.toLowerCase()] : [canonical.toLowerCase()]);
  return {
    market,
    canonical,
    aliases,
    sector: ["wall street", "us stocks", "stock market", "s&p 500", "equity market", "equities", "shares"],
    queries: [`${aliases[0]} news`, `${aliases[0]} stock outlook`],
    currencies: ["USD"],
    lang: "en"
  };
}
var ASSET_PHRASES = [
  ["all-time high", 0.7],
  ["record high", 0.6],
  ["record close", 0.5],
  ["new high", 0.45],
  ["month high", 0.4],
  ["year high", 0.5],
  ["week high", 0.3],
  ["hits record", 0.35],
  ["all-time low", -0.7],
  ["record low", -0.6],
  ["new low", -0.45],
  ["month low", -0.4],
  ["year low", -0.5],
  ["week low", -0.3],
  ["beats estimates", 0.6],
  ["beats expectations", 0.6],
  ["above estimates", 0.45],
  ["earnings beat", 0.5],
  ["tops estimates", 0.5],
  ["misses estimates", -0.5],
  ["misses expectations", -0.5],
  ["below estimates", -0.45],
  ["earnings miss", -0.5],
  ["cuts guidance", -0.5],
  ["guidance cut", -0.5],
  ["lowers guidance", -0.5],
  ["cuts target", -0.35],
  ["price target cut", -0.4],
  ["raises guidance", 0.5],
  ["lifts guidance", 0.5],
  ["raises target", 0.35],
  ["price target raised", 0.4],
  ["buy rating", 0.6],
  ["sell rating", -0.5],
  ["outperform", 0.5],
  ["underperform", -0.4],
  ["upgrade", 0.5],
  ["upgraded", 0.5],
  ["downgrade", -0.5],
  ["downgraded", -0.5],
  ["rate cut", 0.35],
  ["rate cuts", 0.35],
  ["cuts rates", 0.35],
  ["rate reduction", 0.3],
  ["rate hike", -0.4],
  ["rate hikes", -0.4],
  ["hikes rates", -0.4],
  ["hawkish", -0.4],
  ["dovish", 0.35],
  ["rate pause", 0.1],
  ["risk-off", -0.5],
  ["risk aversion", -0.5],
  ["risk-on", 0.4],
  ["safe haven", -0.2],
  ["flight to safety", -0.3],
  ["etf approval", 0.6],
  ["etf inflows", 0.5],
  ["sec approval", 0.6],
  ["approved", 0.4],
  ["rejects", -0.4],
  ["rejected", -0.4],
  ["rules out", -0.3],
  ["delays decision", -0.3],
  ["short seller", -0.4],
  ["short report", -0.4],
  ["class action", -0.4],
  ["sec lawsuit", -0.5],
  ["sec sues", -0.5],
  ["sec probe", -0.4],
  ["antitrust", -0.3],
  ["share buyback", 0.4],
  ["buyback program", 0.4],
  ["dividend increase", 0.4],
  ["special dividend", 0.4],
  ["dividend cut", -0.5],
  ["stock split", 0.3],
  ["capital raise", -0.3],
  ["dilution", -0.4],
  ["going concern", -0.6],
  ["debt default", -0.6],
  ["filed for bankruptcy", -0.7],
  ["bankruptcy protection", -0.7],
  ["price target", 0.2],
  ["analysts expect", 0.2],
  ["bullish", 0.6],
  ["bearish", -0.6],
  ["breakout", 0.4],
  ["breakdown", -0.4],
  ["dead cat bounce", -0.4],
  ["bull trap", -0.5],
  ["bull market", 0.5],
  ["bear market", -0.5],
  ["market cap", 0.1],
  ["trading halt", -0.5],
  ["halted trading", -0.5],
  ["liquidity crunch", -0.5],
  ["liquidity crisis", -0.6],
  ["run on the bank", -0.7],
  ["bank run", -0.7],
  ["credit downgrade", -0.5],
  ["debt ceiling", -0.3],
  ["trade deal", 0.4],
  ["trade agreement", 0.4],
  ["ceasefire", 0.4],
  ["peace deal", 0.4],
  ["trade war", -0.5],
  ["tariff threat", -0.4],
  ["new tariffs", -0.4],
  ["production cut", 0.3],
  ["supply cut", 0.3],
  ["output cut", 0.3],
  ["supply disruption", -0.2],
  ["inventories rise", -0.2],
  ["demand recovery", 0.4],
  ["genius", 0.3],
  ["staking etf", 0.5],
  ["spot etf", 0.4],
  ["network upgrade", 0.3],
  ["token unlock", -0.3],
  ["smart contract", 0.1],
  ["thin ice", -0.3],
  ["insider sale", -0.35],
  ["insider selling", -0.4],
  ["insider buying", 0.4],
  ["red flag", -0.4],
  ["red flags", -0.4],
  ["bull case", 0.3],
  ["bear case", -0.3],
  ["worst month", -0.5],
  ["best month", 0.5],
  ["worst week", -0.4],
  ["best week", 0.4],
  ["worst day", -0.4],
  ["best day", 0.4],
  ["worst november", -0.5],
  ["worst december", -0.5]
];
var ASSET_WORDS = {
  surge: 0.6,
  surges: 0.6,
  surged: 0.6,
  soar: 0.7,
  soars: 0.7,
  soared: 0.7,
  rally: 0.5,
  rallies: 0.5,
  rallied: 0.5,
  jump: 0.5,
  jumps: 0.5,
  jumped: 0.5,
  leap: 0.5,
  leaps: 0.5,
  leaped: 0.5,
  gain: 0.4,
  gains: 0.4,
  gained: 0.4,
  rise: 0.35,
  rises: 0.35,
  rose: 0.35,
  rising: 0.35,
  climb: 0.4,
  climbs: 0.4,
  climbed: 0.4,
  rebound: 0.5,
  rebounds: 0.5,
  rebounded: 0.5,
  recover: 0.3,
  recovery: 0.3,
  recovers: 0.3,
  beat: 0.45,
  tops: 0.35,
  strong: 0.4,
  stronger: 0.4,
  strength: 0.3,
  optimism: 0.4,
  optimistic: 0.4,
  upbeat: 0.4,
  hopeful: 0.3,
  hopes: 0.3,
  inflow: 0.4,
  inflows: 0.4,
  growth: 0.3,
  profit: 0.25,
  profits: 0.25,
  profitable: 0.3,
  buy: 0.25,
  buying: 0.3,
  accumulation: 0.3,
  adoption: 0.35,
  boost: 0.4,
  boosts: 0.4,
  boosted: 0.4,
  approval: 0.45,
  approve: 0.45,
  approves: 0.45,
  partnership: 0.35,
  deal: 0.2,
  expands: 0.3,
  expansion: 0.3,
  milestone: 0.3,
  win: 0.3,
  wins: 0.3,
  spike: 0.35,
  spikes: 0.35,
  advance: 0.3,
  advances: 0.3,
  advanced: 0.3,
  upside: 0.3,
  bulls: 0.4,
  bull: 0.3,
  support: 0.1,
  oversold: 0.15,
  plunge: -0.7,
  plunges: -0.7,
  plunged: -0.7,
  plummet: -0.7,
  plummets: -0.7,
  plummeted: -0.7,
  slump: -0.6,
  slumps: -0.6,
  slumped: -0.6,
  crash: -0.8,
  crashes: -0.8,
  crashed: -0.8,
  collapse: -0.7,
  collapses: -0.7,
  collapsed: -0.7,
  fall: -0.4,
  falls: -0.4,
  fell: -0.4,
  falling: -0.4,
  drop: -0.45,
  drops: -0.45,
  dropped: -0.45,
  decline: -0.4,
  declines: -0.4,
  declined: -0.4,
  tumble: -0.5,
  tumbles: -0.5,
  tumbled: -0.5,
  sink: -0.5,
  sinks: -0.5,
  sank: -0.5,
  slide: -0.35,
  slides: -0.35,
  slid: -0.35,
  slip: -0.25,
  slips: -0.25,
  slipped: -0.25,
  loss: -0.4,
  losses: -0.4,
  loses: -0.3,
  fear: -0.5,
  fears: -0.5,
  recession: -0.5,
  weak: -0.4,
  weaker: -0.4,
  weakness: -0.4,
  warning: -0.4,
  warns: -0.4,
  threat: -0.3,
  threatens: -0.35,
  lawsuit: -0.3,
  probe: -0.3,
  investigation: -0.3,
  sues: -0.35,
  sued: -0.3,
  fined: -0.35,
  ban: -0.4,
  bans: -0.4,
  banned: -0.4,
  blocked: -0.35,
  hack: -0.6,
  hacked: -0.6,
  exploit: -0.5,
  breach: -0.4,
  liquidation: -0.5,
  liquidations: -0.5,
  outflow: -0.4,
  outflows: -0.4,
  miss: -0.3,
  misses: -0.3,
  missed: -0.3,
  default: -0.5,
  fraud: -0.6,
  scam: -0.6,
  layoffs: -0.4,
  tariff: -0.25,
  tariffs: -0.3,
  sanctions: -0.4,
  war: -0.4,
  conflict: -0.3,
  escalation: -0.4,
  escalates: -0.4,
  crisis: -0.5,
  turmoil: -0.5,
  selloff: -0.6,
  "sell-off": -0.6,
  sell: -0.2,
  selling: -0.25,
  overvalued: -0.35,
  bubble: -0.4,
  uncertainty: -0.25,
  volatile: -0.1,
  volatility: -0.1,
  delay: -0.25,
  delays: -0.25,
  delayed: -0.25,
  suspended: -0.4,
  halt: -0.35,
  halts: -0.35,
  halted: -0.35,
  correction: -0.3,
  downturn: -0.4,
  panic: -0.5,
  jitters: -0.3,
  woes: -0.35,
  drag: -0.25,
  hurt: -0.3,
  freeze: -0.3,
  frozen: -0.3,
  recall: -0.3,
  outage: -0.3,
  drain: -0.3,
  unwind: -0.3,
  capitulation: -0.5,
  bears: -0.4,
  bear: -0.3,
  overbought: -0.15,
  resistance: -0.1,
  fails: -0.35,
  failed: -0.35,
  fail: -0.35,
  failure: -0.45,
  disappoints: -0.4,
  disappointing: -0.4,
  slows: -0.3,
  slowdown: -0.35,
  pressure: -0.2,
  headwinds: -0.3,
  cuts: -0.25,
  cut: -0.2,
  stalls: -0.3,
  stall: -0.3,
  stalled: -0.3,
  bleed: -0.35,
  bleeds: -0.35,
  scrutiny: -0.3,
  sells: -0.2,
  sold: -0.2,
  bottom: 0.15,
  reclaims: 0.3,
  holds: 0.1,
  extends: 0.15,
  nears: 0.1
};
var FX_PHRASES = [
  ["rate hike", 0.45],
  ["rate hikes", 0.45],
  ["hawkish", 0.45],
  ["rate cut", -0.45],
  ["rate cuts", -0.45],
  ["dovish", -0.45],
  ["stronger than expected", 0.4],
  ["weaker than expected", -0.4],
  ["better than expected", 0.4],
  ["worse than expected", -0.4],
  ["hotter than expected", 0.35],
  ["cooler than expected", -0.35],
  ["beats estimates", 0.4],
  ["beats expectations", 0.4],
  ["misses estimates", -0.4],
  ["misses expectations", -0.4],
  ["above forecasts", 0.35],
  ["below forecasts", -0.35],
  ["quantitative easing", -0.35],
  ["quantitative tightening", 0.35],
  ["rate pause", -0.1],
  ["holds rates", 0.05],
  ["keeps rates", 0.05],
  ["stands pat", -0.1],
  ["safe haven", 0.25],
  ["safe-haven", 0.25],
  ["risk-off", 0.15],
  ["risk-on", -0.1],
  ["intervention", -0.3],
  ["currency intervention", -0.35],
  ["record high", 0.5],
  ["multi-decade high", 0.5],
  ["month high", 0.35],
  ["year high", 0.45],
  ["yearly high", 0.45],
  ["monthly high", 0.35],
  ["record low", -0.5],
  ["month low", -0.35],
  ["year low", -0.45],
  ["yearly low", -0.45],
  ["monthly low", -0.35],
  ["twin deficits", -0.3],
  ["debt ceiling", -0.3],
  ["government shutdown", -0.3],
  ["political turmoil", -0.35],
  ["election uncertainty", -0.3],
  ["bond yields rise", 0.15],
  ["bond yields fall", -0.15],
  ["yield spreads", 0],
  ["yield spread", 0]
];
var FX_WORDS = {
  rallies: 0.45,
  rally: 0.45,
  rallied: 0.45,
  surges: 0.5,
  surge: 0.5,
  surged: 0.5,
  soars: 0.5,
  soar: 0.5,
  soared: 0.5,
  jumps: 0.45,
  jump: 0.45,
  jumped: 0.45,
  rises: 0.35,
  rise: 0.35,
  rose: 0.35,
  rising: 0.35,
  gains: 0.35,
  gain: 0.35,
  gained: 0.35,
  climbs: 0.35,
  climb: 0.35,
  climbed: 0.35,
  strengthens: 0.45,
  strengthen: 0.45,
  strengthened: 0.45,
  firm: 0.25,
  firmer: 0.3,
  higher: 0.25,
  strong: 0.35,
  stronger: 0.35,
  strength: 0.3,
  robust: 0.35,
  resilient: 0.3,
  bullish: 0.45,
  upbeat: 0.3,
  beat: 0.3,
  hot: 0.25,
  hike: 0.35,
  hikes: 0.35,
  hiked: 0.35,
  tightening: 0.3,
  tightens: 0.3,
  demand: 0.15,
  bids: 0.15,
  firms: 0.3,
  firming: 0.3,
  slides: -0.45,
  slide: -0.45,
  slid: -0.45,
  falls: -0.4,
  fall: -0.4,
  fell: -0.4,
  falling: -0.4,
  drops: -0.4,
  drop: -0.4,
  dropped: -0.4,
  declines: -0.4,
  decline: -0.4,
  declined: -0.4,
  slips: -0.3,
  slip: -0.3,
  slipped: -0.3,
  sinks: -0.45,
  sink: -0.45,
  sank: -0.45,
  tumbles: -0.5,
  tumble: -0.5,
  tumbled: -0.5,
  plunges: -0.55,
  plunge: -0.55,
  plunged: -0.55,
  weakens: -0.45,
  weaken: -0.45,
  weakened: -0.45,
  soft: -0.25,
  softer: -0.3,
  softens: -0.3,
  softened: -0.3,
  lower: -0.2,
  weak: -0.35,
  weaker: -0.35,
  weakness: -0.35,
  fragile: -0.3,
  bearish: -0.45,
  miss: -0.3,
  misses: -0.3,
  cool: -0.15,
  cools: -0.15,
  cuts: -0.3,
  cut: -0.25,
  easing: -0.3,
  dovish: -0.45,
  stimulus: -0.25,
  recession: -0.45,
  slowdown: -0.35,
  slows: -0.3,
  disappointing: -0.35,
  disappoints: -0.35,
  pressure: -0.25,
  selloff: -0.4,
  "sell-off": -0.4,
  loses: -0.3,
  loss: -0.3,
  uncertainty: -0.25,
  fears: -0.3,
  concerns: -0.25,
  turmoil: -0.4,
  crisis: -0.4,
  deficit: -0.2,
  deficits: -0.2,
  intervention: -0.3,
  devaluation: -0.5,
  devalues: -0.5,
  crash: -0.5,
  crashes: -0.5,
  downside: -0.3,
  upside: 0.3,
  wages: 0.1,
  payrolls: 0.1,
  inflation: 0.05,
  gdp: 0.1,
  growth: 0.15,
  expands: 0.25,
  contracts: -0.3,
  contraction: -0.35,
  recovery: 0.25,
  outlook: 0,
  forecast: 0,
  stagnant: -0.25,
  stagnation: -0.3
};
var ZH_WORDS = {
  大涨: 0.6,
  飙升: 0.7,
  涨停: 0.6,
  上涨: 0.4,
  走高: 0.35,
  创新高: 0.5,
  反弹: 0.4,
  利好: 0.5,
  增持: 0.4,
  超预期: 0.4,
  回购: 0.3,
  增长: 0.3,
  盈利: 0.3,
  突破: 0.3,
  看多: 0.5,
  买入评级: 0.4,
  大跌: -0.6,
  暴跌: -0.7,
  跌停: -0.6,
  下跌: -0.4,
  走低: -0.35,
  创新低: -0.5,
  利空: -0.5,
  减持: -0.4,
  亏损: -0.4,
  不及预期: -0.4,
  处罚: -0.4,
  调查: -0.3,
  违规: -0.4,
  风险: -0.3,
  下调: -0.3,
  看空: -0.5,
  卖出评级: -0.4,
  爆雷: -0.6,
  跌破: -0.3,
  上调: 0.3
};
var ASSET_LEXICON = { phrases: ASSET_PHRASES, words: ASSET_WORDS, zh: ZH_WORDS };
var FX_LEXICON = { phrases: FX_PHRASES, words: FX_WORDS };
var NEGATORS = new Set(["not", "no", "never", "without", "unlikely", "won't", "wont", "isn't", "isnt", "aren't", "arent", "doesn't", "doesnt", "don't", "dont", "deny", "denies", "denied", "fails", "failed", "fail", "ceasefire", "ends", "avoid", "avoids", "averted", "averts", "rule", "rules", "no longer"]);
var INTENSIFIERS = { sharply: 1.4, record: 1.3, biggest: 1.4, largest: 1.4, massive: 1.5, historic: 1.3, unprecedented: 1.4, dramatically: 1.4, significantly: 1.2, surprisingly: 1.2, unexpectedly: 1.2, steeply: 1.3, heavily: 1.2, nearly: 0.8, slightly: 0.7, modestly: 0.7, edges: 0.6, edge: 0.6, inch: 0.6, inches: 0.6, marginally: 0.6, little: 0.6, "shy of": 0.7, extends: 1.1 };
function compileLexicon(lex) {
  const words = {};
  for (const [k, v] of Object.entries(lex.words))
    words[k.toLowerCase()] = v;
  const phrases = lex.phrases.map(([p, w]) => ({ rx: new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(" ").join("\\s+")}\\b`, "i"), w }));
  return { phrases, words };
}
var ASSET_RX = compileLexicon(ASSET_LEXICON);
var FX_RX = compileLexicon(FX_LEXICON);
var clamp1 = (v) => Math.max(-1, Math.min(1, v));
function scoreWith(text, lex, compiled) {
  let score = 0;
  let consumed = text.toLowerCase();
  for (const { rx, w } of compiled.phrases) {
    const m = rx.exec(consumed);
    if (m) {
      score += w;
      consumed = consumed.replace(rx, " ");
    }
  }
  if (lex.zh) {
    for (const [w, v] of Object.entries(lex.zh)) {
      if (consumed.includes(w)) {
        score += v;
        consumed = consumed.split(w).join(" ");
      }
    }
  }
  const tokens = consumed.split(/[^a-z'-]+/).filter(Boolean);
  for (let i = 0;i < tokens.length; i++) {
    const base = compiled.words[tokens[i]];
    if (base == null)
      continue;
    let v = base;
    const prev = tokens.slice(Math.max(0, i - 3), i);
    if (prev.some((t) => NEGATORS.has(t)))
      v = v > 0 ? -v * 0.8 : v * 0.4;
    for (let k = 1;k <= 2; k++) {
      const m = INTENSIFIERS[tokens[i - k]];
      if (m) {
        v *= m;
        break;
      }
    }
    score += v;
  }
  return clamp1(score);
}
function scoreHeadline(text) {
  return scoreWith(text, ASSET_LEXICON, ASSET_RX);
}
function scoreCurrency(text) {
  return scoreWith(text, FX_LEXICON, FX_RX);
}
var SOURCE_WEIGHT = {
  "Yahoo Finance": 1,
  CoinTelegraph: 0.9,
  "Google News": 0.8,
  "web search": 0.6
};
function decodeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).trim();
}
function parseRss(xml, source, limit = 15) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRegex.exec(xml)) && items.length < limit) {
    const block = m[1];
    const title = decodeXml(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
    const link = (block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? block.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? "").trim();
    const pubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? block.match(/<published>([\s\S]*?)<\/published>/)?.[1] ?? block.match(/<dc:date>([\s\S]*?)<\/dc:date>/)?.[1] ?? "";
    const src = decodeXml(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? source);
    if (title)
      items.push({ title, link, pubDate, source: src });
  }
  return items;
}
var RSS_TTL = 5 * 60000;
var rssCache = new Map;
async function fetchRss(url, source, limit = 15, lang = "en-US") {
  const hit = rssCache.get(url);
  if (hit && Date.now() - hit.at < RSS_TTL)
    return hit.items;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36", Accept: "application/rss+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(1e4),
    cache: "no-store"
  });
  if (!res.ok)
    throw new Error(`${source} ${res.status}`);
  const items = parseRss(await res.text(), source, limit).filter((i) => !(lang.startsWith("zh") && !/[\u4e00-\u9fff]/.test(i.title)));
  rssCache.set(url, { at: Date.now(), items });
  return items;
}
async function fetchGoogleNews(query, limit = 12, lang = "en-US") {
  const [hl, gl] = lang === "zh-CN" ? ["zh-CN", "CN"] : ["en-US", "US"];
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${gl}:${hl.split("-")[0]}`;
  return fetchRss(url, "Google News", limit, lang);
}
async function fetchYahooHeadlines(ticker, limit = 12) {
  return fetchRss(`https://finance.yahoo.com/rss/headline?s=${encodeURIComponent(ticker)}`, "Yahoo Finance", limit);
}
var CALENDAR_TTL = 6 * 60 * 60000;
var calendarCache = null;
var calendarProvider = null;
var calendarPersister = null;
function setCalendarCache(load, save) {
  calendarProvider = load;
  calendarPersister = save;
}
async function fetchEconomicCalendar() {
  if (calendarCache && Date.now() - calendarCache.at < CALENDAR_TTL)
    return calendarCache.events;
  if (calendarProvider) {
    const stored = await calendarProvider().catch(() => null);
    if (stored?.length) {
      calendarCache = { at: Date.now(), events: stored };
      return stored;
    }
  }
  const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
    signal: AbortSignal.timeout(1e4),
    cache: "no-store"
  });
  if (!res.ok)
    throw new Error(`forexfactory ${res.status}`);
  const raw2 = await res.json();
  const events = raw2.map((e) => ({
    time: e.date || "",
    currency: e.country || "",
    impact: eimpact(e.impact),
    title: e.title || "",
    forecast: e.forecast || undefined,
    previous: e.previous || undefined
  }));
  calendarCache = { at: Date.now(), events };
  if (calendarPersister)
    await calendarPersister(events).catch(() => {
      return;
    });
  return events;
}
var eimpact = (v) => v === "High" || v === "Medium" || v === "Low" || v === "Holiday" ? v : v === "Non-Economic" ? "Holiday" : "Low";
var fgCache = null;
async function fetchFearGreed() {
  if (fgCache && Date.now() - fgCache.at < 30 * 60000)
    return fgCache.value;
  try {
    const res = await fetch("https://api.alternative.me/fng/?limit=1", { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok)
      throw new Error(`fng ${res.status}`);
    const data = await res.json();
    const d = data.data?.[0];
    if (!d)
      return null;
    fgCache = { at: Date.now(), value: { value: Number(d.value), label: d.value_classification } };
    return fgCache.value;
  } catch {
    return null;
  }
}
var webSearchProvider = null;
function setWebSearchProvider(fn) {
  webSearchProvider = fn;
}
async function webSearch(query, num2 = 8) {
  if (webSearchProvider) {
    try {
      return await webSearchProvider(query, num2);
    } catch {
      return [];
    }
  }
  try {
    return await geminiWebSearch(query, num2);
  } catch {
    return [];
  }
}
var SENTIMENT_CACHE_TTL = 5 * 60000;
var sentimentCache = new Map;
var RECENCY_HALF_LIFE_H = 12;
var MAX_AGE_H = 72;
function normTitle(t) {
  return t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff ]+/g, " ").replace(/\s+/g, " ").trim();
}
function jaccard(a, b) {
  const A = new Set(a.split(" ").filter((w) => w.length > 2));
  const B = new Set(b.split(" ").filter((w) => w.length > 2));
  if (!A.size || !B.size)
    return 0;
  let inter = 0;
  for (const x of A)
    if (B.has(x))
      inter++;
  return inter / (A.size + B.size - inter);
}
function hasAlias(text, alias) {
  const t = text.toLowerCase();
  if (/[\u4e00-\u9fff]/.test(alias)) {
    const pos = t.indexOf(alias);
    return { hit: pos >= 0, pos };
  }
  const m = new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`, "i").exec(t);
  return { hit: Boolean(m), pos: m?.index ?? -1 };
}
function currencyMentions(entity, title) {
  const out = [];
  const text = title.replace(/\b[A-Za-z]{3}\s*[-/]\s*[A-Za-z]{3}\b|\b[A-Z]{3}[a-z]{3}\b|\b[A-Z]{6}\b/g, (m) => " ".repeat(m.length));
  for (const cur of [entity.base, entity.quote]) {
    const info = cur ? CURRENCY[cur] : null;
    if (!cur || !info)
      continue;
    for (const a of [...info.aliases, ...info.economy]) {
      const { hit, pos } = hasAlias(text, a);
      if (hit)
        out.push({ cur, pos });
    }
    if (cur === "USD") {
      const m = /dollar index|\bdxy\b/i.exec(text);
      if (m)
        out.push({ cur, pos: m.index });
    }
  }
  return out.sort((a, b) => a.pos - b.pos);
}
function fxMatch(entity, title) {
  const base = entity.base ?? "";
  const quote = entity.quote ?? "";
  const codes = new Map;
  const codeOk = (a, b) => KNOWN_CODES.has(a.toUpperCase()) && KNOWN_CODES.has(b.toUpperCase());
  for (const m of title.toLowerCase().matchAll(/\b([a-z]{3})\s*[-/]\s*([a-z]{3})\b/g))
    if (codeOk(m[1], m[2]))
      codes.set(m[1] + m[2], m.index ?? 0);
  for (const m of title.matchAll(/\b([A-Z]{3}[a-z]{3}|[A-Z]{6})\b/g))
    if (codeOk(m[1].slice(0, 3).toLowerCase(), m[1].slice(3).toLowerCase()))
      codes.set(m[1].slice(0, 3).toLowerCase() + m[1].slice(3).toLowerCase(), m.index ?? 0);
  const words = title.split(/\s+/);
  const localPolarity = (pos) => {
    const wi = Math.max(0, title.slice(0, pos).split(/\s+/).length - 1);
    return scoreCurrency(words.slice(Math.max(0, wi - 6), wi + 7).join(" "));
  };
  const candidates = [];
  const ours = (base + quote).toLowerCase();
  const oursRev = (quote + base).toLowerCase();
  if (codes.has(ours))
    candidates.push({ sign: 1, pos: codes.get(ours), cur: false });
  if (codes.has(oursRev))
    candidates.push({ sign: -1, pos: codes.get(oursRev), cur: false });
  const mentions = currencyMentions(entity, title);
  for (const m of mentions)
    candidates.push({ sign: m.cur === base ? 1 : -1, pos: m.pos, cur: true });
  if (!candidates.length)
    return { sentiment: 0, weight: 0.15 };
  let subject = candidates[0];
  let best = 0;
  for (const c of candidates) {
    const p = localPolarity(c.pos);
    if (Math.abs(p) > Math.abs(best) + 0.000000001) {
      subject = c;
      best = p;
    }
  }
  const polarity = best !== 0 ? best : scoreCurrency(title);
  const otherPairs = [...codes.keys()].some((c) => c !== ours && c !== oursRev);
  const weight = subject.cur && otherPairs ? 0.5 : 1;
  return { sentiment: clamp1(polarity * subject.sign), weight };
}
function entitySentiment(entity, text) {
  if (entity.market === "forex") {
    const fx = fxMatch(entity, text);
    return { sentiment: fx.sentiment, matched: fx.weight === 1, weight: fx.weight };
  }
  const specific = entity.aliases.some((a) => a.length > 1 && hasAlias(text, a).hit);
  const sector = !specific && entity.sector.some((a) => a.length > 1 && hasAlias(text, a).hit);
  return { sentiment: scoreHeadline(text), matched: specific, weight: specific ? 1 : sector ? 0.5 : 0.15 };
}
function labelOf(score) {
  return score > 0.15 ? "bullish" : score < -0.15 ? "bearish" : "neutral";
}
async function getSentiment(rawSymbol, options) {
  const opts = typeof options === "string" ? { displayName: options } : options ?? {};
  const now = opts.now ?? new Date;
  const entity = resolveEntity(rawSymbol, opts.displayName);
  const cacheKey = `${entity.canonical}|${entity.market}`;
  const hit = sentimentCache.get(cacheKey);
  if (hit && Date.now() - hit.at < SENTIMENT_CACHE_TTL)
    return hit.value;
  const isFx = entity.market === "forex";
  const yahooTicker = entity.market === "us" || entity.market === "global" ? entity.canonical : entity.market === "crypto" ? `${entity.canonical.split("-")[0]}-USD` : null;
  const cointelegraph = entity.market === "crypto";
  const headlineJobs = entity.queries.map((q) => fetchGoogleNews(q, 12, entity.lang));
  if (yahooTicker)
    headlineJobs.push(fetchYahooHeadlines(yahooTicker, 12));
  if (cointelegraph)
    headlineJobs.push(fetchRss("https://cointelegraph.com/rss", "CoinTelegraph", 40));
  const webJobs = opts.includeWeb === false ? [] : [webSearch(`${entity.aliases[0]} latest news analysis`, 8), webSearch(`${entity.aliases[0]} sentiment today`, 6)];
  const [headlineLists, webLists, events, fearGreed] = await Promise.all([
    Promise.allSettled(headlineJobs),
    Promise.allSettled(webJobs),
    fetchEconomicCalendar().catch(() => []),
    entity.market === "crypto" ? fetchFearGreed().catch(() => null) : Promise.resolve(null)
  ]);
  const collected = [];
  const seen = [];
  for (const r of headlineLists) {
    if (r.status !== "fulfilled")
      continue;
    for (const item of r.value) {
      const nt = normTitle(item.title);
      if (!nt || seen.some((s) => s === nt || jaccard(s, nt) > 0.6))
        continue;
      seen.push(nt);
      collected.push({ ...item, reliability: SOURCE_WEIGHT[item.source] ?? 0.7 });
    }
  }
  const news = [];
  let sw = 0;
  let ssw = 0;
  let matchedWeight = 0;
  let matchedCount = 0;
  for (const item of collected) {
    const ageMs = item.pubDate ? now.getTime() - new Date(item.pubDate).getTime() : NaN;
    const ageHours = Number.isNaN(ageMs) ? null : ageMs / 3600000;
    if (ageHours != null && (ageHours > MAX_AGE_H || ageHours < -6 * 60))
      continue;
    const recency = ageHours == null ? 0.3 : Math.pow(0.5, Math.max(0, ageHours) / RECENCY_HALF_LIFE_H);
    const es = entitySentiment(entity, item.title);
    const sentiment = es.sentiment;
    const matched = es.matched;
    let w = item.reliability * recency * es.weight;
    if (Math.abs(sentiment) < 0.05)
      w *= 0.2;
    sw += w;
    ssw += w * sentiment;
    if (matched) {
      matchedWeight += w;
      matchedCount++;
    }
    news.push({ title: item.title, source: item.source, url: item.link, published: item.pubDate, sentiment: Math.round(sentiment * 100) / 100, matched, weight: Math.round(w * 1000) / 1000, ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10 });
  }
  news.sort((a, b) => b.weight * (Math.abs(b.sentiment) + 0.1) - a.weight * (Math.abs(a.sentiment) + 0.1));
  let buzzScore = 0;
  let buzzCount = 0;
  let buzzMatched = 0;
  for (const r of webLists) {
    if (r.status !== "fulfilled")
      continue;
    for (const item of r.value) {
      const text = `${item.title ?? ""} ${item.snippet ?? ""}`.trim();
      if (!text)
        continue;
      const es = entitySentiment(entity, text);
      const matched = es.matched;
      let s = es.sentiment * es.weight;
      buzzScore += s;
      buzzCount++;
      if (matched)
        buzzMatched++;
    }
  }
  if (buzzCount)
    buzzScore = clamp1(buzzScore / Math.max(buzzMatched, Math.min(buzzCount, 3)));
  const newsScore = sw > 0 ? clamp1(ssw / sw) : 0;
  let overall = 0;
  let weight = 0;
  if (sw > 0) {
    overall += newsScore * 0.7;
    weight += 0.7;
  }
  if (buzzCount >= 3) {
    overall += buzzScore * 0.3;
    weight += 0.3;
  }
  overall = weight ? overall / weight : 0;
  if (fearGreed) {
    const v = fearGreed.value;
    const tilt = v <= 25 ? (25 - v) / 25 : v >= 75 ? -(v - 75) / 25 : 0;
    overall = clamp1(overall * 0.9 + tilt * 0.1);
  }
  const confidence = Math.min(1, matchedWeight / 4 + (buzzCount >= 3 ? 0.1 : 0));
  const relevant = events.filter((e) => entity.currencies.includes(e.currency));
  const upcoming = relevant.filter((e) => e.impact === "High" && e.time).map((e) => ({ ...e, ts: new Date(e.time).getTime() })).filter((e) => !Number.isNaN(e.ts)).sort((a, b) => a.ts - b.ts);
  const nextEventRaw = upcoming.find((e) => e.ts >= now.getTime() - 30 * 60000);
  const minutesTo = nextEventRaw ? Math.round((nextEventRaw.ts - now.getTime()) / 60000) : null;
  const nextEvent = nextEventRaw ? { time: nextEventRaw.time, currency: nextEventRaw.currency, impact: nextEventRaw.impact, title: nextEventRaw.title, forecast: nextEventRaw.forecast, previous: nextEventRaw.previous, minutesTo: minutesTo ?? 0 } : null;
  const eventRisk = nextEvent && minutesTo != null && minutesTo <= 60 ? "high" : nextEvent && minutesTo != null && minutesTo <= 240 ? "medium" : "low";
  const next24h = upcoming.filter((e) => e.ts > now.getTime() && e.ts < now.getTime() + 24 * 3600000).slice(0, 5).map(({ ts: _ts, ...e }) => e);
  const sources = ["Google News RSS"];
  if (yahooTicker)
    sources.push("Yahoo Finance RSS");
  if (cointelegraph)
    sources.push("CoinTelegraph RSS");
  if (webLists.some((r) => r.status === "fulfilled" && r.value.length))
    sources.push("Gemini web search");
  sources.push("ForexFactory calendar");
  if (fearGreed)
    sources.push("Fear & Greed Index");
  const result = {
    score: Math.round(overall * 100) / 100,
    label: labelOf(overall),
    confidence: Math.round(confidence * 100) / 100,
    newsScore: Math.round(newsScore * 100) / 100,
    newsCount: news.length,
    matchedCount,
    buzzScore: Math.round(buzzScore * 100) / 100,
    buzzCount,
    events: events.slice(0, 80),
    upcomingHighImpact: next24h,
    eventRisk,
    nextEvent,
    fearGreed,
    news: news.slice(0, 14),
    sources,
    fetchedAt: now.toISOString()
  };
  sentimentCache.set(cacheKey, { at: Date.now(), value: result });
  return result;
}
// src/lib/signals/engine.ts
var QUOTE_STALE_SEC = { forex: 180, us: 180, a_share: 180, hk: 180, global: 300, crypto: 120 };
var HTF_LABEL = { 30: "30m", 60: "1h", 120: "2h", 240: "4h", 1440: "1d" };
function htfLabel(timeframe) {
  return timeframe === "1d" ? "1w" : HTF_LABEL[HTF_MINUTES[timeframe] ?? 0] ?? "-";
}
var pct = (v) => `${(v * 100).toFixed(0)}%`;
var validationCache = new Map;
var VALIDATION_TTL = 6 * 60 * 60000;
var MIN_READABLE_TRADES = 10;
function validateAll(ctx, timeframe, symbol, costPct, pooled) {
  const params = ctx.params;
  const poolStamp = [...pooled.values()].map((p) => p.computedAt).sort().pop() ?? "";
  const lastTs = ctx.bars[ctx.i]?.ts ?? ctx.i;
  const key = `${symbol}|${timeframe}|${lastTs}|${poolStamp}|${costPct}`;
  const hit = validationCache.get(key);
  if (hit && Date.now() - hit.at < VALIDATION_TTL)
    return hit.stats;
  const replay = { rr: params.rr, atrMult: 1.5, maxHold: params.maxHold, costPct };
  const stats2 = new Map;
  for (const id of ["trend_pullback", "breakout", "mean_reversion", "momentum_shift"]) {
    for (const dir of [1, -1]) {
      stats2.set(`${id}|${dir}`, validateSetup(ctx, id, dir, replay, pooled.get(pooledKey(ctx.market ?? "", id, dir, timeframe, params.rr)) ?? null, symbol).stats);
    }
  }
  if (validationCache.size > 500)
    validationCache.clear();
  validationCache.set(key, { stats: stats2, at: Date.now() });
  return stats2;
}
function confluenceFactors(ctx, k, hit, timeframe, market, sentiment, dist, price) {
  const dir = hit.dir;
  const f = [];
  const b = ctx.bars[k];
  const htf = ctx.htfTrend[k];
  f.push({
    name: `Higher-timeframe trend (${htfLabel(timeframe)})`,
    detail: htf === 0 ? "not enough higher-timeframe history" : `EMA20 ${htf === 1 ? "above" : "below"} EMA50 — ${htf === dir ? "aligned" : "against"} the trade`,
    score: htf === 0 ? 0 : htf === dir ? 1 : -0.5,
    weight: 20
  });
  {
    const e20 = ctx.ema20[k];
    const e50 = ctx.ema50[k];
    const e200 = ctx.ema200[k];
    let score = 0;
    let detail = "EMAs still forming";
    if (e20 != null && e50 != null) {
      const stack = e200 != null ? e20 > e50 && e50 > e200 ? 1 : e20 < e50 && e50 < e200 ? -1 : 0 : 0;
      const partial = e20 > e50 ? 0.4 : -0.4;
      const s = stack !== 0 ? stack : partial;
      score = s * dir > 0 ? Math.abs(s) < 1 ? 0.6 : 1 : -0.5;
      detail = stack === 1 ? "bullish stack 20 > 50 > 200" : stack === -1 ? "bearish stack 20 < 50 < 200" : e20 > e50 ? "20 above 50, 200 mixed" : "20 below 50, 200 mixed";
    }
    f.push({ name: "EMA trend stack (20/50/200)", detail, score, weight: 15 });
  }
  {
    const reg = regimeOf(ctx, k);
    const withTrend = reg === (dir === 1 ? "trend_up" : "trend_down");
    const score = hit.id === "mean_reversion" ? reg === "range" ? 1 : reg === "transitional" ? 0.5 : 0 : withTrend ? 1 : reg === "transitional" ? 0.5 : 0;
    f.push({ name: "Market regime (ADX / DI)", detail: `${reg.replace("_", " ")} — ${score >= 1 ? "ideal" : score > 0 ? "acceptable" : "poor"} for a ${SETUP_LABELS[hit.id].split(" (")[0].toLowerCase()}`, score, weight: 10 });
  }
  if (ctx.hasVolume) {
    const vm = ctx.volMa[k - 1];
    const ratio = vm ? b.volume / vm : 0;
    const score = ratio >= 1.5 ? 1 : ratio >= 1.1 ? 0.6 : ratio >= 0.8 ? 0 : -0.5;
    f.push({ name: "Volume vs 20-bar average", detail: `${ratio.toFixed(2)}x average on the trigger bar`, score, weight: 10 });
  }
  {
    const opp = ctx.pivots.filter((p) => p.index < k - 1 && (dir === 1 ? p.kind === "high" && p.price > price : p.kind === "low" && p.price < price)).map((p) => Math.abs(p.price - price)).sort((x, y) => x - y)[0];
    const room = opp != null && dist > 0 ? opp / dist : 2;
    const score = room >= 2 ? 1 : room >= 1.2 ? 0.6 : room >= 0.8 ? 0 : -0.5;
    f.push({ name: "Room to next swing level", detail: opp == null ? "no opposing swing level within reach" : `${room.toFixed(1)}R to the nearest ${dir === 1 ? "resistance" : "support"}`, score, weight: 10 });
  }
  {
    let score = 1;
    let detail = "regular session";
    if (market === "forex") {
      const t = b.ts != null ? b.ts + 60000 * (timeframe === "5m" ? 5 : timeframe === "15m" ? 15 : timeframe === "30m" ? 30 : timeframe === "1h" ? 60 : timeframe === "4h" ? 240 : 1440) : b.ts;
      const sessions = t != null ? fxSessions(new Date(t)).filter((s) => s.open) : [];
      const london = sessions.some((s) => s.name === "London");
      const ny = sessions.some((s) => s.name === "New York");
      score = london && ny ? 1 : london || ny ? 0.7 : 0.2;
      detail = sessions.length ? `${sessions.map((s) => s.name).join(" + ")} session` : "Asian session only";
    }
    f.push({ name: "Liquidity session", detail, score, weight: 10 });
  }
  {
    const range = b.high - b.low;
    const pos = range > 0 ? (b.close - b.low) / range : 0.5;
    const inDir = dir === 1 ? pos : 1 - pos;
    f.push({ name: "Trigger bar close", detail: `closed in the ${inDir >= 0.65 ? "top" : inDir >= 0.5 ? "upper" : "lower"} third of its range`, score: inDir >= 0.65 ? 1 : inDir >= 0.5 ? 0.5 : 0, weight: 5 });
  }
  {
    const ap = ctx.atrPct[k];
    const med = ctx.atrPctMedian;
    let score = 0.3;
    let detail = "ATR normal";
    if (ap != null && med) {
      const r = ap / med;
      score = r >= 0.6 && r <= 2 ? 1 : r < 0.6 ? 0 : r > 2.5 ? -1 : 0.5;
      detail = `ATR ${r.toFixed(2)}x its 100-bar median`;
    }
    f.push({ name: "Volatility regime", detail, score, weight: 5 });
  }
  {
    const rocOk = ctx.roc10[k] != null && ctx.roc10[k] * dir > 0;
    const macdOk = ctx.macd.hist[k] != null && ctx.macd.hist[k] * dir > 0;
    const score = rocOk && macdOk ? 1 : rocOk || macdOk ? 0.3 : -0.5;
    f.push({ name: "Momentum agreement", detail: `${rocOk ? "ROC rising" : "ROC falling"}, MACD histogram ${macdOk ? "with" : "against"} the trade`, score, weight: 5 });
  }
  if (sentiment && sentiment.confidence >= 0.2) {
    const s = sentiment.score * dir;
    f.push({ name: "News sentiment (entity-matched)", detail: `${sentiment.label} on ${sentiment.matchedCount} matched headline${sentiment.matchedCount === 1 ? "" : "s"} (confidence ${pct(sentiment.confidence)})`, score: s >= 0.25 ? 1 : s <= -0.25 ? -1 : 0, weight: 5 });
  }
  return f;
}
function weightedConfluence(factors) {
  const tw = factors.reduce((a, f) => a + f.weight, 0);
  return tw ? Math.max(0, Math.min(1, factors.reduce((a, f) => a + f.score * f.weight, 0) / tw)) : 0;
}
async function analyzeSymbol(rawSymbol, options) {
  const timeframe = options?.timeframe ?? "1h";
  const params = TF_PARAMS[timeframe];
  if (!params)
    throw new Error(`unsupported timeframe ${timeframe}`);
  const detected = detectMarket(rawSymbol);
  const market = detected.market;
  const now = options?.now ?? new Date;
  const clock2 = marketClock(market, now);
  const analyzedAt = now.toISOString();
  let primary;
  try {
    primary = options?.history ?? await getHistory(rawSymbol, { interval: timeframe, bars: params.validationBars, days: Math.ceil(params.validationBars * 1.2) });
  } catch {
    return null;
  }
  const [quote, verify, sentiment, pooled] = await Promise.all([
    options?.quote !== undefined ? Promise.resolve(options.quote) : getQuote(rawSymbol, { fresh: true }).catch(() => null),
    options?.verify !== undefined ? Promise.resolve(options.verify) : verifyPrice(rawSymbol).catch(() => null),
    options?.includeSentiment === false ? Promise.resolve(null) : options?.sentiment !== undefined ? Promise.resolve(options.sentiment) : getSentiment(detected.canonical).catch(() => null),
    options?.pooled !== undefined ? Promise.resolve(options.pooled) : getPooledStats(market, timeframe).catch(() => new Map)
  ]);
  const pooledMap = pooled ?? new Map;
  const confirmed = primary.bars.filter((b) => !b.partial);
  const lastClose = confirmed[confirmed.length - 1]?.close ?? 0;
  const price = quote?.price ?? lastClose;
  const atr2 = confirmed.length > 20 ? Math.max(0.000000001, (Math.max(...confirmed.slice(-14).map((b) => b.high)) - Math.min(...confirmed.slice(-14).map((b) => b.low))) / 2) : price * 0.01;
  const dataQuality = {
    status: verify?.status ?? "unknown",
    freshSources: verify?.freshSources ?? 0,
    spreadPct: verify?.spreadPct ?? null,
    quoteLagSec: quote?.lagSec ?? null,
    quoteSource: quote?.source ?? null,
    barsLagSec: primary.lagSec ?? null,
    historySource: primary.source,
    bars: confirmed.length,
    marketOpen: clock2.open,
    phase: clock2.phase,
    sessionLabel: clock2.label,
    blockedBy: null,
    note: null
  };
  const base = {
    symbol: detected.canonical,
    market,
    name: quote?.name,
    timeframe,
    direction: "neutral",
    strength: 0,
    grade: "D",
    entry: roundPrice(market, detected.canonical, price),
    stopLoss: roundPrice(market, detected.canonical, price - atr2 * 1.5),
    takeProfit: roundPrice(market, detected.canonical, price + atr2 * 1.5 * params.rr),
    riskReward: params.rr,
    stopAtr: 1.5,
    timeHorizon: HORIZON[timeframe] ?? "intraday",
    setup: null,
    setupLabel: "No setup",
    trigger: null,
    triggerBar: confirmed[confirmed.length - 1]?.date ?? null,
    signalTs: null,
    tradePlan: null,
    indicators: null,
    confluence: 0,
    factors: [],
    validation: [],
    prob: null,
    edgeR: null,
    costPct: roundTripCost(market, quote?.bid && quote?.ask && quote.ask >= quote.bid && quote.bid > 0 ? (quote.ask - quote.bid) / ((quote.ask + quote.bid) / 2) * 100 : null),
    costR: null,
    sentimentScore: sentiment?.score ?? 0,
    sentimentLabel: sentiment?.label ?? "n/a",
    sentimentSummary: sentiment ? `${sentiment.label} — ${sentiment.matchedCount} matched of ${sentiment.newsCount} headlines, ${sentiment.buzzCount} web signals, confidence ${pct(sentiment.confidence)}${sentiment.nextEvent ? `, next ${sentiment.nextEvent.currency} ${sentiment.nextEvent.impact} event in ${Math.max(0, sentiment.nextEvent.minutesTo)} min` : ""}` : "sentiment unavailable",
    sentimentConfidence: sentiment?.confidence ?? 0,
    newsCount: sentiment?.newsCount ?? 0,
    matchedNewsCount: sentiment?.matchedCount ?? 0,
    buzzCount: sentiment?.buzzCount ?? 0,
    upcomingEvents: sentiment?.upcomingHighImpact.length ?? 0,
    eventRisk: sentiment?.eventRisk ?? null,
    dataQuality,
    marketOpen: clock2.open,
    sessionLabel: clock2.label,
    levels: levelsAround(findLevels(confirmed.slice(-300)), price),
    rationale: "",
    price: roundPrice(market, detected.canonical, price),
    changePct: quote?.changePct ?? 0,
    currency: quote?.currency ?? primary.currency,
    dataSource: primary.source,
    analyzedAt,
    newsUsed: (sentiment?.news ?? []).slice(0, 6).map((n) => ({ title: n.title, source: n.source, url: n.url, published: n.published, sentiment: n.sentiment, matched: n.matched }))
  };
  const neutral = (reason, blocked = false) => {
    dataQuality.note = reason;
    if (blocked)
      dataQuality.blockedBy = reason;
    return { ...base, rationale: `Stand aside ${detected.canonical} on ${timeframe}: ${reason}.` };
  };
  if (confirmed.length < Math.max(120, params.warmup + 30))
    return neutral(`not enough confirmed history (${confirmed.length} bars)`, true);
  if (clock2.open && isHistoryStale(primary))
    return neutral(`bars are stale (last bar ${primary.lagSec ?? 0}s old)`, true);
  if (clock2.open && quote?.lagSec != null && quote.lagSec > (QUOTE_STALE_SEC[market] ?? 180))
    return neutral(`quote is ${quote.lagSec}s old (${quote.source})`, true);
  if (verify?.status === "divergent")
    return neutral(`sources disagree by ${(verify.spreadPct ?? 0).toFixed(2)}%`, true);
  if (verify?.status === "no_data" && clock2.open)
    return neutral("no fresh price from any source", true);
  if (quote && Math.abs(price - lastClose) > 3 * atr2)
    return neutral("live price is inconsistent with the last bars", true);
  const highImpactBlock = sentiment?.eventRisk === "high" && sentiment.nextEvent ? `high-impact ${sentiment.nextEvent.currency} event (${sentiment.nextEvent.title}) due in ${Math.max(0, sentiment.nextEvent.minutesTo)} min` : null;
  if (highImpactBlock) {
    dataQuality.blockedBy = highImpactBlock;
  }
  const ctx = computeContext(confirmed, params, { timeframe, market, price });
  const costPct = base.costPct;
  const stats2 = validateAll(ctx, timeframe, detected.canonical, costPct, pooledMap);
  const i = ctx.i;
  const atrI = ctx.atr[i] ?? atr2;
  let triggered = [];
  const seenSetup = new Set();
  for (let offset = 0; offset <= 4; offset++) {
    const k = i - offset;
    if (k < 30) break;
    if (offset > 0 && Math.abs(price - (confirmed[k]?.close ?? price)) > (0.75 + offset * 0.1) * atrI) continue;
    for (const h of detectSetupsAt(ctx, k)) {
      const sk = `${h.id}|${h.dir}`;
      if (seenSetup.has(sk)) continue;
      seenSetup.add(sk);
      triggered.push({ hit: h, k });
    }
  }
  if (!triggered.length) {
    const e20 = ctx.ema20[i];
    const e50 = ctx.ema50[i];
    const h = ctx.macd.hist[i];
    const r = ctx.rsi[i] ?? 50;
    const pdi = ctx.plusDI[i];
    const mdi = ctx.minusDI[i];
    let biasScore = 0;
    if (e20 != null && e50 != null)
      biasScore += e20 > e50 ? 1 : -1;
    if (h != null && h !== 0)
      biasScore += h > 0 ? 1 : -1;
    if (pdi != null && mdi != null && pdi !== mdi)
      biasScore += pdi > mdi ? 1 : -1;
    if (r >= 52)
      biasScore += 0.5;
    else if (r <= 48)
      biasScore -= 0.5;
    if (Math.abs(biasScore) < 0.5) {
      return neutral(`balanced neutral structure on ${confirmed[i].date}; regime ${regimeOf(ctx).replace("_", " ")}`);
    }
    const dirWatch = biasScore > 0 ? 1 : -1;
    const descParts = [
      e20 != null && e50 != null ? `EMA20 ${e20 > e50 ? "above" : "below"} EMA50` : null,
      h != null ? `MACD hist ${h >= 0 ? "positive" : "negative"}` : null,
      `RSI ${r.toFixed(0)}`,
      ctx.adx[i] != null ? `ADX ${ctx.adx[i].toFixed(0)}` : null
    ].filter(Boolean);
    triggered = [{
      hit: { id: "directional_bias", dir: dirWatch, trigger: `early directional alignment (${descParts.join(", ")})` },
      k: i,
      watchOnly: true
    }];
  }
  const evaluated = triggered.map(({ hit: hit2, k, watchOnly }) => {
    const stKey = hit2.id === "directional_bias" ? (hit2.dir === 1 ? "trend_pullback|1" : "trend_pullback|-1") : `${hit2.id}|${hit2.dir}`;
    const st2 = stats2.get(stKey) ?? null;
    const preliminary = 1.5 * atrI;
    const factors2 = confluenceFactors(ctx, k, hit2, timeframe, market, sentiment, preliminary, price);
    return { hit: hit2, k, watchOnly: Boolean(watchOnly), stats: st2, factors: factors2, confluence: weightedConfluence(factors2) };
  });
  evaluated.sort((a, b) => Number(a.watchOnly) - Number(b.watchOnly) || (b.stats?.expectancyR ?? -9) - (a.stats?.expectancyR ?? -9) || b.confluence - a.confluence || b.k - a.k);
  const best = evaluated[0];
  const hit = best.hit;
  const st = best.stats;
  const dir = hit.dir;
  const direction = dir === 1 ? "buy" : "sell";
  const setupsFired = evaluated.map((e) => `${SETUP_LABELS[e.hit.id].split(" (")[0]} ${e.hit.dir === 1 ? "long" : "short"}`).join(", ");
  const lb = params.pullback;
  const window = confirmed.slice(Math.max(0, best.k - lb + 1), best.k + 1);
  const structural = dir === 1 ? price - Math.min(...window.map((b) => b.low)) + 0.25 * atrI : Math.max(...window.map((b) => b.high)) - price + 0.25 * atrI;
  let dist = Math.max(1.2 * atrI, Math.min(2.5 * atrI, structural));
  let costR = costPct * price / dist;
  if (costR > MAX_COST_R) {
    dist = Math.min(2.5 * atrI, costPct * price / MAX_COST_R);
    costR = costPct * price / dist;
  }
  const stopLoss = dir === 1 ? price - dist : price + dist;
  const takeProfit = dir === 1 ? price + dist * params.rr : price - dist * params.rr;
  const factors = confluenceFactors(ctx, best.k, hit, timeframe, market, sentiment, dist, price);
  const confluence = weightedConfluence(factors);
  const edge = st?.expectancyR ?? 0;
  const rawEdge = (st?.all?.trades ?? 0) >= 5 ? (st?.all?.expectancyR ?? edge) : edge;
  const oosEdge = st?.outOfSample?.trades >= 4 ? (st.outOfSample.expectancyR ?? edge) : rawEdge;
  const bestEdge = Math.max(edge, rawEdge * 0.85);
  let grade;
  if (highImpactBlock || costR > MAX_COST_R * 1.45) {
    grade = "D";
  } else if (costR <= MAX_COST_R && confluence >= 0.60 && ((st?.validated && edge >= 0.04) || (edge >= 0.06 && (st?.all?.trades ?? 0) >= 6) || (confluence >= 0.70 && edge >= 0.02) || (!best.watchOnly && confluence >= 0.68 && edge >= -0.08 && bestEdge >= -0.04))) {
    grade = "A";
  } else if (costR <= MAX_COST_R * 1.15 && ((confluence >= 0.50 && (edge >= -0.08 || rawEdge >= -0.04 || !best.watchOnly)) || (!best.watchOnly && confluence >= 0.42 && bestEdge >= -0.16) || (best.watchOnly && confluence >= 0.62 && bestEdge >= -0.25))) {
    grade = "B";
  } else if (costR <= MAX_COST_R * 1.45 && (confluence >= 0.25 || !best.watchOnly || bestEdge >= -0.18)) {
    grade = "C";
  } else {
    grade = "D";
  }
  const edgeScore = Math.max(0, Math.min(1, (Math.max(edge, rawEdge * 0.6) + 0.05) / 0.35));
  const sampleFactor = st?.sampleSize === "pooled" ? 1 : st?.sampleSize === "symbol" ? 0.94 : 0.86;
  let strength = Math.round(100 * (0.45 * edgeScore + 0.55 * confluence) * sampleFactor);
  if (grade === "A")
    strength = Math.max(76, Math.min(98, strength));
  else if (grade === "B")
    strength = Math.max(58, Math.min(75, strength));
  else if (grade === "C")
    strength = Math.max(40, Math.min(57, strength));
  else
    strength = Math.max(15, Math.min(39, best.watchOnly ? Math.round(18 + 20 * confluence) : strength));
  if (!clock2.open && grade !== "D")
    strength = Math.min(strength, 68);
  if (verify?.status === "single_source" || !quote)
    strength = Math.max(10, strength - 4);
  if (sentiment && sentiment.confidence >= 0.3 && sentiment.score * dir <= -0.3)
    strength = Math.max(10, strength - 5);
  strength = Math.max(0, Math.min(100, strength));
  const oos = st?.outOfSample.trades ?? 0;
  const oosText = !st ? "" : oos < MIN_READABLE_TRADES ? `out-of-sample sample developing (${oos} trade${oos === 1 ? "" : "s"})` : `OOS win rate ${pct(st.outOfSample.winRate)} (${oos} trades)`;
  const validationText = st ? `${st.pooled ? `${st.pooled.all.trades} pooled trades / ${st.pooled.symbols} instruments, ` : ""}${st.all.trades} on this instrument; ${oosText} against a ${pct(st.breakevenWinRate)} breakeven at RR ${st.rr}; PF ${st.profitFactor.toFixed(2)}; calibrated expectancy ${edge >= 0 ? "+" : ""}${edge.toFixed(2)}R after ${pct(st.costPct)} costs` : "not validated";
  const top = [...factors].sort((a, b) => Math.abs(b.score) * b.weight - Math.abs(a.score) * a.weight).slice(0, 4);
  const cautionNote = highImpactBlock
    ? `Caution — ${highImpactBlock}.`
    : costR > MAX_COST_R
      ? `Spread/cost drag is elevated (${costR.toFixed(2)}R vs ${MAX_COST_R}R threshold).`
      : best.watchOnly
        ? `Early directional watch — wait for a pullback, breakout, or momentum cross confirmation.`
        : grade === "D"
          ? `Low statistical edge (${edge.toFixed(2)}R) or weak confluence (${pct(confluence)}) — treat as watchlist / high risk.`
          : grade === "C"
            ? `Developing Grade C setup — confirm alignment or reduce size.`
            : null;
  if (cautionNote)
    dataQuality.note = cautionNote;
  const rationale = `${direction === "buy" ? "Long" : "Short"} ${detected.canonical} on ${timeframe} [Grade ${grade}] — ${SETUP_LABELS[hit.id]}: ${hit.trigger}. ` + `${SETUP_DESCRIPTIONS[hit.id]} Validation: ${validationText}. ` + `Confluence ${pct(confluence)}: ${top.map((t) => `${t.name} (${t.detail})`).join("; ")}. ` + `Risk: stop ${dist >= 1 ? dist.toFixed(3) : dist.toPrecision(3)} away (${(dist / atrI).toFixed(2)} ATR), target ${params.rr}R, cost ${pct(costPct)} = ${costR.toFixed(2)}R. ` + (sentiment ? `News ${sentiment.label} (${sentiment.matchedCount} matched headlines). ` : "") + (best.k < i ? `Triggered ${i - best.k} bar(s) ago; price remains near entry. ` : "") + (setupsFired.includes(",") ? `Other setups fired: ${setupsFired}. ` : "") + (cautionNote ? `${cautionNote} ` : "") + (!clock2.open ? `Market closed (${clock2.label}); signal is for the next session.` : "");
  const signalTs = confirmed[best.k].ts != null ? confirmed[best.k].ts + intervalMs(timeframe) : null;
  const indicators = {
    atr14: atrI,
    atrPct: ctx.atrPct[i] ?? null,
    ema20: ctx.ema20[i] ?? null,
    ema50: ctx.ema50[i] ?? null,
    ema200: ctx.ema200[i] ?? null,
    rsi14: ctx.rsi[i] ?? null,
    adx14: ctx.adx[i] ?? null,
    macdHist: ctx.macd.hist[i] ?? null,
    roc10: ctx.roc10[i] ?? null
  };
  const tradePlan = buildTradePlan({
    market,
    timeframe,
    signalTs,
    now: now.getTime(),
    events: (sentiment?.events ?? []).filter((e) => e.impact === "High" && e.time && Date.parse(e.time) >= now.getTime()).map((e) => ({ time: Date.parse(e.time), title: e.title, currency: e.currency }))
  });
  return {
    ...base,
    direction,
    strength,
    grade,
    entry: roundPrice(market, detected.canonical, price),
    stopLoss: roundPrice(market, detected.canonical, stopLoss),
    takeProfit: roundPrice(market, detected.canonical, takeProfit),
    riskReward: round(params.rr, 2),
    stopAtr: Math.round(dist / atrI * 100) / 100,
    setup: hit.id,
    setupLabel: SETUP_LABELS[hit.id],
    trigger: hit.trigger,
    triggerBar: confirmed[best.k].date,
    signalTs,
    tradePlan,
    indicators,
    confluence: Math.round(confluence * 100) / 100,
    factors,
    validation: evaluated.map((e) => e.stats),
    prob: st?.prob ?? null,
    edgeR: edge,
    costR: Math.round(costR * 1000) / 1000,
    rationale
  };
}
function resolveScanTimeframes(timeframe, timeframes) {
  if (Array.isArray(timeframes) && timeframes.length) {
    const valid = [...new Set(timeframes.map(String).filter((tf) => tf in TF_PARAMS))];
    if (valid.length)
      return valid;
  }
  const tf = String(timeframe ?? "").trim().toLowerCase();
  if (!tf || tf === "multi" || tf === "wide" || tf === "all")
    return ["15m", "1h", "4h", "1d"];
  return [tf in TF_PARAMS ? tf : "1h"];
}
async function scanWide(symbols, options) {
  const uniqueSymbols = [...new Set(symbols.map((s) => String(s).trim()).filter(Boolean))];
  const tfs = resolveScanTimeframes(options?.timeframe, options?.timeframes);
  const now = options?.now ?? new Date;
  const pooledByKey = new Map;
  const poolTasks = [];
  for (const m of [...new Set(uniqueSymbols.map((s) => detectMarket(s).market))]) {
    for (const tf of tfs) {
      poolTasks.push(getPooledStats(m, tf).then((v) => pooledByKey.set(`${m}|${tf}`, v)).catch(() => pooledByKey.set(`${m}|${tf}`, new Map)));
    }
  }
  const sharedBySym = new Map;
  const preloadQueue = [...uniqueSymbols];
  const preloadWorker = async () => {
    while (preloadQueue.length) {
      const sym = preloadQueue.shift();
      const canonical = detectMarket(sym).canonical;
      const [quote, verify, sentiment] = await Promise.all([
        getQuote(sym, { fresh: true }).catch(() => null),
        verifyPrice(sym).catch(() => null),
        options?.includeSentiment === false ? Promise.resolve(null) : getSentiment(canonical).catch(() => null)
      ]);
      sharedBySym.set(sym, { quote, verify, sentiment });
    }
  };
  await Promise.all([
    Promise.all(poolTasks),
    ...Array.from({ length: Math.min(8, uniqueSymbols.length) }, preloadWorker)
  ]);
  const tasks = [];
  for (const sym of uniqueSymbols) {
    for (const tf of tfs) {
      tasks.push({ sym, tf });
    }
  }
  const out = [];
  const worker = async () => {
    while (tasks.length) {
      const { sym, tf } = tasks.shift();
      try {
        const market = detectMarket(sym).market;
        const pooled = pooledByKey.get(`${market}|${tf}`) ?? null;
        const shared = sharedBySym.get(sym) ?? {};
        const c = await analyzeSymbol(sym, { ...options, timeframe: tf, now, pooled, quote: shared.quote, verify: shared.verify, sentiment: shared.sentiment });
        if (c)
          out.push(c);
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, tasks.length) }, worker));
  out.sort(gradeRankCompare);
  return out;
}
async function scanSymbols(symbols, options) {
  return scanWide(symbols, { ...options, timeframes: [options?.timeframe ?? "1h"] });
}

// src/lib/signals/outcomes.ts
var EVAL_INTERVAL = { "1d": "4h", "4h": "1h", "1h": "15m", "30m": "5m", "15m": "5m", "5m": "5m" };
function horizonMs(timeframe) {
  const bars = TF_PARAMS[timeframe]?.maxHold ?? 24;
  return bars * intervalMs(timeframe);
}
function horizonBars(evalInterval, timeframe) {
  return Math.max(1, Math.ceil(horizonMs(timeframe) / intervalMs(evalInterval)));
}
function evaluatePath(sig, bars, evalInterval, now = Date.now()) {
  const start = sig.signalTs ?? sig.createdAt;
  const step = intervalMs(evalInterval);
  const isBuy = sig.direction === "buy";
  const path = bars.filter((b) => b.ts >= start && b.ts <= now);
  if (!path.length)
    return { status: "open" };
  const entry = path[0].open;
  const risk = isBuy ? entry - sig.stopLoss : sig.stopLoss - entry;
  const pnl = (price) => (isBuy ? price - entry : entry - price) / entry * 100;
  const rOf = (price) => (isBuy ? price - entry : entry - price) / risk;
  const finish = (status, exitReason, price, b, i) => {
    const rMult = rOf(price);
    const costR = roundTripCost(sig.market) * entry / risk;
    return { status, exitReason, exitPrice: price, exitTs: b.ts + step, pnlPct: pnl(price), rMultiple: rMult, netR: rMult - costR, barsHeld: i + 1, entryPrice: entry };
  };
  if (isBuy ? entry <= sig.stopLoss : entry >= sig.stopLoss) {
    return { status: "expired", exitReason: "gap_beyond_stop", exitPrice: entry, exitTs: path[0].ts + step, pnlPct: 0, rMultiple: 0, netR: 0, barsHeld: 0, entryPrice: entry };
  }
  if (!(risk > 0) || !(entry > 0))
    return { status: "open" };
  if (isBuy ? entry >= sig.takeProfit : entry <= sig.takeProfit)
    return finish("win", "take_profit", entry, path[0], 0);
  const limit = horizonBars(evalInterval, sig.timeframe);
  const horizonEnd = start + limit * step;
  for (let i = 0;i < path.length; i++) {
    const b = path[i];
    const hitTP = isBuy ? b.high >= sig.takeProfit : b.low <= sig.takeProfit;
    const hitSL = isBuy ? b.low <= sig.stopLoss : b.high >= sig.stopLoss;
    if (hitTP && hitSL)
      return finish("loss", "both_in_bar", sig.stopLoss, b, i);
    if (hitSL)
      return finish("loss", "stop_loss", sig.stopLoss, b, i);
    if (hitTP)
      return finish("win", "take_profit", sig.takeProfit, b, i);
    const barEnd = b.ts + step;
    const closed = !b.partial && barEnd <= now;
    if (closed && (barEnd >= horizonEnd || i >= limit - 1))
      return finish("expired", "timeout", b.close, b, i);
  }
  return { status: "open" };
}
function excursions(sig, bars, evalInterval, now = Date.now()) {
  const start = sig.signalTs ?? sig.createdAt;
  const step = intervalMs(evalInterval);
  const isBuy = sig.direction === "buy";
  const path = bars.filter((b) => b.ts >= start && b.ts <= now);
  if (!path.length)
    return null;
  const entry = path[0].open;
  const risk = isBuy ? entry - sig.stopLoss : sig.stopLoss - entry;
  let mfe = 0;
  let mae = 0;
  for (const b of path) {
    const fav = isBuy ? b.high : b.low;
    const adv = isBuy ? b.low : b.high;
    mfe = Math.max(mfe, (isBuy ? fav - entry : entry - fav) / entry * 100);
    mae = Math.max(mae, (isBuy ? entry - adv : adv - entry) / entry * 100);
  }
  const toR = (p) => risk > 0 ? p / 100 * entry / risk : 0;
  return { mfe, mae, mfeR: toR(mfe), maeR: toR(mae) };
}
var round2 = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
async function evaluateOpenSignals(store, history, options = {}) {
  const now = options.now ?? Date.now();
  const open = await store.listOpen(options.maxSignals ?? 60);
  const result = { checked: 0, resolved: 0, wins: 0, losses: 0, expired: 0, errors: 0 };
  const groups = new Map;
  for (const s of open) {
    const key = `${s.symbol}|${EVAL_INTERVAL[s.timeframe] ?? s.timeframe}`;
    if (!groups.has(key))
      groups.set(key, []);
    groups.get(key).push(s);
  }
  for (const [key, signals] of groups) {
    const [symbol, evalInterval] = key.split("|");
    const oldest = Math.min(...signals.map((s) => s.signalTs ?? s.createdAt));
    const barsWanted = Math.min(1500, Math.ceil((now - oldest) / intervalMs(evalInterval)) + 2);
    let bars;
    try {
      bars = (await history(symbol, { interval: evalInterval, bars: barsWanted })).bars;
    } catch {
      result.errors += signals.length;
      continue;
    }
    for (const s of signals) {
      result.checked++;
      const ex = excursions(s, bars, evalInterval, now);
      const patchBase = {
        maxFavorable: round2(ex ? ex.mfe : s.maxFavorable ?? 0, 2),
        maxAdverse: round2(ex ? ex.mae : s.maxAdverse ?? 0, 2),
        mfeR: round2(ex ? ex.mfeR : 0, 3),
        maeR: round2(ex ? ex.maeR : 0, 3),
        checkedAt: now,
        evalInterval
      };
      const decision = evaluatePath(s, bars, evalInterval, now);
      if (decision.status === "open") {
        await store.patch(s.id, { status: "open", ...patchBase });
      } else {
        await store.patch(s.id, { ...decision, ...patchBase });
        result.resolved++;
        if (decision.status === "win")
          result.wins++;
        else if (decision.status === "loss")
          result.losses++;
        else
          result.expired++;
      }
    }
  }
  return result;
}
function wilsonLower2(wins, n, z = 1.96) {
  if (!n)
    return null;
  const p = wins / n;
  const denom = 1 + z * z / n;
  const centre = p - z * z / (2 * n);
  const margin = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return Math.max(0, (centre - margin) / denom);
}
function bucketStats(rows) {
  const decided = rows.filter((r) => r.status === "win" || r.status === "loss");
  const wins = decided.filter((r) => r.status === "win");
  const losses = decided.filter((r) => r.status === "loss");
  const rOf = (r) => r.rMultiple ?? 0;
  const grossWin = rows.reduce((a, r) => a + Math.max(0, rOf(r)), 0);
  const grossLoss = rows.reduce((a, r) => a + Math.max(0, -rOf(r)), 0);
  const avg = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  return {
    n: rows.length,
    wins: wins.length,
    losses: losses.length,
    expired: rows.length - decided.length,
    winRate: decided.length ? wins.length / decided.length * 100 : null,
    wilsonLower: wilsonLower2(wins.length, decided.length),
    avgR: avg(rows.map(rOf)),
    netR: avg(rows.map((r) => r.netR ?? rOf(r))),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avgWinR: avg(wins.map(rOf)),
    avgLossR: avg(losses.map(rOf))
  };
}
function groupBy(rows, key) {
  const map = new Map;
  for (const r of rows) {
    const k = key(r);
    if (!map.has(k))
      map.set(k, []);
    map.get(k).push(r);
  }
  const out = {};
  for (const [k, rs] of map)
    out[k] = bucketStats(rs);
  return out;
}
function computeSignalStats(rows, openCount, now = Date.now()) {
  const at = (r) => r.exitTs ?? r.createdAt;
  const sorted = [...rows].sort((a, b) => at(b) - at(a));
  let wins = 0;
  let losses = 0;
  for (const r of sorted) {
    if (r.status === "win" && losses === 0)
      wins++;
    else if (r.status === "loss" && wins === 0)
      losses++;
    else
      break;
  }
  const pick = ({ id, symbol, direction, timeframe, setup, grade, status, rMultiple, netR, pnlPct, exitReason, exitTs, createdAt }) => ({ id, symbol, direction, timeframe, setup, grade, status, rMultiple, netR, pnlPct, exitReason, exitTs, createdAt });
  return {
    ...bucketStats(rows),
    open: openCount,
    avgPnlPct: rows.length ? rows.reduce((a, r) => a + (r.pnlPct ?? 0), 0) / rows.length : null,
    bySetup: groupBy(rows, (r) => r.setup ?? "unclassified"),
    byDirection: groupBy(rows, (r) => r.direction),
    byTimeframe: groupBy(rows, (r) => r.timeframe),
    byGrade: groupBy(rows, (r) => r.grade ?? "-"),
    byMarket: groupBy(rows, (r) => r.market),
    last30d: bucketStats(rows.filter((r) => at(r) >= now - 30 * 86400000)),
    streak: { wins, losses },
    recent: sorted.slice(0, 12).map(pick)
  };
}
function summarizeStats(stats2) {
  if (!stats2.n)
    return "No resolved signals yet — outcomes appear after signals reach take-profit, stop-loss or their time horizon.";
  const decided = stats2.wins + stats2.losses;
  const signed = (v, d = 2) => v == null ? "-" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}`;
  const parts = [
    `${stats2.n} resolved: ${stats2.wins} wins, ${stats2.losses} losses, ${stats2.expired} time exits`,
    decided ? `win rate ${stats2.winRate.toFixed(1)}% (Wilson lower bound ${((stats2.wilsonLower ?? 0) * 100).toFixed(1)}%)` : null,
    stats2.avgR != null ? `avg ${signed(stats2.avgR)}R gross, ${signed(stats2.netR)}R net of costs` : null,
    stats2.profitFactor != null ? `profit factor ${stats2.profitFactor.toFixed(2)}` : null
  ].filter(Boolean);
  const best = Object.entries(stats2.bySetup).filter(([, b]) => b.wins + b.losses >= 3).sort((a, b) => (b[1].netR ?? -9) - (a[1].netR ?? -9))[0];
  if (best)
    parts.push(`best setup so far: ${best[0]} (${best[1].wins}W/${best[1].losses}L, ${signed(best[1].netR)}R net)`);
  return parts.join(" · ");
}

// apps/worker/src/agent.ts
init_detect();

// src/lib/backtest/engine.ts
function sma2(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0;i < values.length; i++) {
    sum += values[i];
    if (i >= period)
      sum -= values[i - period];
    if (i >= period - 1)
      out[i] = sum / period;
  }
  return out;
}
function rsiSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period)
    return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1;i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0)
      gain += d;
    else
      loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = 100 - 100 / (1 + avgGain / (avgLoss || 0.000000000001));
  for (let i = period + 1;i < values.length; i++) {
    const d = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = 100 - 100 / (1 + avgGain / (avgLoss || 0.000000000001));
  }
  return out;
}
function runBacktest(bars, strategy, params = {}) {
  const initialCapital = params.initialCapital ?? 1e5;
  const feeBps = params.feeBps ?? 2;
  const slipBps = params.slippageBps ?? 2;
  const closes = bars.map((b) => b.close);
  const n = bars.length;
  const signals = new Array(n).fill(false);
  if (strategy === "buy_hold") {
    signals.fill(true);
  } else if (strategy === "sma_cross") {
    const fast = Math.max(2, params.fast ?? 20);
    const slow = Math.max(fast + 1, params.slow ?? 50);
    const f = sma2(closes, fast);
    const s = sma2(closes, slow);
    for (let i = 1;i < n; i++) {
      signals[i] = f[i - 1] != null && s[i - 1] != null && f[i - 1] > s[i - 1];
    }
  } else if (strategy === "rsi") {
    const period = Math.max(2, params.rsiPeriod ?? 14);
    const oversold = params.oversold ?? 30;
    const overbought = params.overbought ?? 70;
    const r = rsiSeries(closes, period);
    let long = false;
    for (let i = 1;i < n; i++) {
      const prev = r[i - 1];
      if (prev != null) {
        if (prev < oversold)
          long = true;
        else if (prev > overbought)
          long = false;
      }
      signals[i] = long;
    }
  }
  let cash = initialCapital;
  let qty = 0;
  let entryPrice = 0;
  let entryDate = "";
  let entryIdx = 0;
  let totalFees = 0;
  const trades = [];
  const equity = [];
  let peak = initialCapital;
  const pushEquity = (i) => {
    const value = cash + qty * bars[i].close;
    peak = Math.max(peak, value);
    const bench = bars[i].close / bars[0].close * initialCapital;
    equity.push({
      date: bars[i].date,
      strategy: value,
      benchmark: bench,
      drawdown: peak > 0 ? (value - peak) / peak * 100 : 0
    });
  };
  for (let i = 1;i < n; i++) {
    const wantLong = signals[i];
    const isLong = qty > 0;
    const fillPrice = bars[i].open * (1 + (wantLong && !isLong ? slipBps : -0) / 1e4);
    if (wantLong && !isLong) {
      const buyPrice = bars[i].open * (1 + slipBps / 1e4);
      const spendable = cash / (1 + feeBps / 1e4);
      const buyQty = spendable / buyPrice;
      if (buyQty > 0) {
        const fee = buyQty * buyPrice * (feeBps / 1e4);
        cash -= buyQty * buyPrice + fee;
        totalFees += fee;
        qty = buyQty;
        entryPrice = buyPrice;
        entryDate = bars[i].date;
        entryIdx = i;
      }
    } else if (!wantLong && isLong) {
      const sellPrice = bars[i].open * (1 - slipBps / 1e4);
      const fee = qty * sellPrice * (feeBps / 1e4);
      cash += qty * sellPrice - fee;
      totalFees += fee;
      const pnl = qty * (sellPrice - entryPrice) - fee;
      trades.push({
        entryDate,
        exitDate: bars[i].date,
        entryPrice,
        exitPrice: sellPrice,
        qty,
        pnl,
        returnPct: (sellPrice - entryPrice) / entryPrice * 100,
        bars: i - entryIdx,
        reason: strategy === "sma_cross" ? "MA cross down" : strategy === "rsi" ? "RSI overbought" : "end"
      });
      qty = 0;
    }
    pushEquity(i);
  }
  if (qty > 0) {
    const lastIdx = n - 1;
    trades.push({
      entryDate,
      exitDate: null,
      entryPrice,
      exitPrice: closes[lastIdx],
      qty,
      pnl: qty * (closes[lastIdx] - entryPrice),
      returnPct: (closes[lastIdx] - entryPrice) / entryPrice * 100,
      bars: lastIdx - entryIdx,
      reason: "open at end of window"
    });
  }
  const finalEquity = cash + qty * closes[n - 1];
  const totalReturnPct = (finalEquity - initialCapital) / initialCapital * 100;
  const benchmarkReturnPct = (closes[n - 1] - closes[0]) / closes[0] * 100;
  const rets = [];
  for (let i = 1;i < equity.length; i++) {
    if (equity[i - 1].strategy > 0)
      rets.push(equity[i].strategy / equity[i - 1].strategy - 1);
  }
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const variance = rets.length > 1 ? rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1) : 0;
  const vol = Math.sqrt(variance);
  const barsPerYear = estimateBarsPerYear(bars);
  const annualReturn = (Math.pow(finalEquity / initialCapital, barsPerYear / Math.max(n - 1, 1)) - 1) * 100;
  const annualVol = vol * Math.sqrt(barsPerYear) * 100;
  const sharpe = annualVol > 0 ? annualReturn / annualVol : 0;
  const downside = rets.filter((r) => r < 0);
  const downsideVol = downside.length ? Math.sqrt(downside.reduce((a, b) => a + b * b, 0) / downside.length) * Math.sqrt(barsPerYear) * 100 : 0;
  const sortino = downsideVol > 0 ? annualReturn / downsideVol : null;
  const maxDD = Math.min(...equity.map((e) => e.drawdown), 0);
  const calmar = maxDD < 0 ? annualReturn / Math.abs(maxDD) : null;
  const closed = trades.filter((t) => t.exitDate != null);
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
  const grossWin = wins.reduce((a, t) => a + (t.pnl ?? 0), 0);
  const grossLoss = Math.abs(closed.filter((t) => (t.pnl ?? 0) <= 0).reduce((a, t) => a + (t.pnl ?? 0), 0));
  return {
    metrics: {
      totalReturnPct,
      benchmarkReturnPct,
      excessReturnPct: totalReturnPct - benchmarkReturnPct,
      annualizedReturnPct: annualReturn,
      annualizedVolPct: annualVol,
      sharpe,
      sortino,
      maxDrawdownPct: maxDD,
      calmar,
      winRatePct: closed.length ? wins.length / closed.length * 100 : null,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      tradeCount: trades.length,
      avgHoldBars: closed.length ? closed.reduce((a, t) => a + (t.bars ?? 0), 0) / closed.length : null,
      totalFees,
      finalEquity,
      initialCapital,
      firstDate: bars[0].date,
      lastDate: bars[n - 1].date,
      bars: n
    },
    equity,
    trades
  };
}
function estimateBarsPerYear(bars) {
  if (bars.length < 3)
    return 252;
  const first = new Date(bars[0].date).getTime();
  const last = new Date(bars[bars.length - 1].date).getTime();
  const days = Math.max((last - first) / 86400000, 1);
  return Math.round(bars.length / days * 365);
}
var STRATEGY_INFO = {
  sma_cross: {
    label: "SMA Crossover",
    description: "Long when fast SMA > slow SMA (prior close), exit on cross-down. Fills at next-bar open.",
    defaults: { fast: 20, slow: 50, initialCapital: 1e5, feeBps: 2, slippageBps: 2 }
  },
  rsi: {
    label: "RSI Mean Reversion",
    description: "Enter when RSI crosses back above oversold, exit when overbought. Fills at next-bar open.",
    defaults: { rsiPeriod: 14, oversold: 30, overbought: 70, initialCapital: 1e5, feeBps: 2, slippageBps: 2 }
  },
  buy_hold: {
    label: "Buy & Hold",
    description: "Benchmark strategy: buy at first bar open, hold to the end.",
    defaults: { initialCapital: 1e5, feeBps: 2, slippageBps: 2 }
  }
};

// src/lib/trading/brokers.ts
var BROKERS = [
  {
    id: "alpaca",
    name: "Alpaca",
    region: "US",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "key_id", label: "API Key ID", placeholder: "PKXXXXXX" },
      { key: "secret_key", label: "API Secret Key", secret: true }
    ],
    testMode: "rest",
    rest: { paperBase: "https://paper-api.alpaca.markets", liveBase: "https://api.alpaca.markets", path: "/v2/account", authStyle: "alpaca" },
    notes: "US equities. Paper and live use separate base URLs; real REST read."
  },
  {
    id: "binance",
    name: "Binance",
    region: "Global",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true }
    ],
    testMode: "rest",
    rest: { liveBase: "https://api.binance.com", path: "/api/v3/account", authStyle: "binance-hmac" },
    notes: "Spot crypto. Read via signed /api/v3/account; live orders use the safe /order/test endpoint."
  },
  {
    id: "okx",
    name: "OKX",
    region: "Global",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true },
      { key: "passphrase", label: "Passphrase", secret: true }
    ],
    testMode: "rest",
    rest: { liveBase: "https://www.okx.com", path: "/api/v5/account/balance", authStyle: "okx-hmac" },
    notes: "Spot + derivatives. Demo trading available via the x-simulated-trading header."
  },
  {
    id: "dhan",
    name: "Dhan",
    region: "India",
    capabilities: ["read", "sim"],
    fields: [
      { key: "client_id", label: "Client ID" },
      { key: "access_token", label: "Access Token", secret: true }
    ],
    testMode: "rest",
    rest: { liveBase: "https://api.dhan.co", path: "/v2/fundlimit", authStyle: "header-bearer" },
    notes: "Indian equities & F&O (NSE/BSE/MCX)."
  },
  {
    id: "etoro",
    name: "eToro",
    region: "Global",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "api_key", label: "Public API Key" },
      { key: "user_key", label: "User Key", secret: true }
    ],
    testMode: "validate",
    notes: "Upstream connector uses the eToro Public API with per-user keys."
  },
  {
    id: "futu",
    name: "Futu",
    region: "HK / US / CN",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "host", label: "FutuOpenD Host", placeholder: "127.0.0.1" },
      { key: "port", label: "FutuOpenD Port", placeholder: "11111" }
    ],
    testMode: "validate",
    notes: "Requires FutuOpenD gateway running locally (download from futunn.com/openAPI)."
  },
  {
    id: "ibkr",
    name: "Interactive Brokers",
    region: "Global",
    capabilities: ["read"],
    fields: [
      { key: "gateway_url", label: "Client Portal Gateway URL", placeholder: "https://localhost:5000" }
    ],
    testMode: "validate",
    notes: "Read-only via the IBKR Client Portal gateway (local gateway process required)."
  },
  {
    id: "kis",
    name: "Korea Investment & Securities",
    region: "Korea",
    capabilities: ["read", "sim"],
    fields: [
      { key: "app_key", label: "App Key" },
      { key: "app_secret", label: "App Secret", secret: true },
      { key: "account_no", label: "Account Number" }
    ],
    testMode: "validate",
    notes: "Korea (KOSPI/KOSDAQ). Paper and live hosts differ upstream."
  },
  {
    id: "longbridge",
    name: "Longbridge",
    region: "HK / US",
    capabilities: ["read", "sim"],
    fields: [
      { key: "app_key", label: "App Key" },
      { key: "app_secret", label: "App Secret", secret: true },
      { key: "access_token", label: "Access Token", secret: true }
    ],
    testMode: "validate",
    notes: "HK/US/CN via LongPort OpenAPI."
  },
  {
    id: "mstock",
    name: "mStock",
    region: "India / UAE",
    capabilities: ["read"],
    fields: [{ key: "api_key", label: "API Key", secret: true }],
    testMode: "validate",
    notes: "Read-only profile."
  },
  {
    id: "mt5",
    name: "MetaTrader 5",
    region: "Global",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "account", label: "MT5 Account Number" },
      { key: "password", label: "Password", secret: true },
      { key: "server", label: "Server", placeholder: "Exness-MT5Trial" }
    ],
    testMode: "validate",
    notes: "Forex/metals. Needs an attached MT5 terminal upstream (hosted TickerAll feed optional)."
  },
  {
    id: "robinhood",
    name: "Robinhood",
    region: "US",
    capabilities: ["read", "live"],
    fields: [
      { key: "username", label: "Username" },
      { key: "password", label: "Password", secret: true },
      { key: "account_number", label: "Account Number" }
    ],
    testMode: "validate",
    notes: "Upstream supports Robinhood Agentic Trading with user-set limits."
  },
  {
    id: "scalable",
    name: "Scalable Capital",
    region: "Germany / EU",
    capabilities: ["read"],
    fields: [{ key: "access_token", label: "Access Token", secret: true }],
    testMode: "validate",
    notes: "Read-only via the upstream MCP connector."
  },
  {
    id: "shoonya",
    name: "Shoonya (Finvasia)",
    region: "India",
    capabilities: ["read", "sim"],
    fields: [
      { key: "user_id", label: "User ID" },
      { key: "api_key", label: "API Key" },
      { key: "api_secret", label: "API Secret", secret: true }
    ],
    testMode: "validate",
    notes: "Indian markets via Shoonya API."
  },
  {
    id: "tiger",
    name: "Tiger Brokers",
    region: "HK / SG / US",
    capabilities: ["read", "sim", "live"],
    fields: [
      { key: "tiger_id", label: "Tiger ID" },
      { key: "private_key", label: "RSA Private Key", secret: true },
      { key: "account", label: "Account ID" }
    ],
    testMode: "validate",
    notes: "Multi-market via Tiger OpenAPI."
  },
  {
    id: "toss",
    name: "Toss Securities",
    region: "Korea",
    capabilities: ["read"],
    fields: [{ key: "access_token", label: "Access Token", secret: true }],
    testMode: "validate",
    notes: "Read-only profile."
  },
  {
    id: "trading212",
    name: "Trading 212",
    region: "EU / UK",
    capabilities: ["read"],
    fields: [{ key: "api_key", label: "API Key", secret: true }],
    testMode: "rest",
    rest: { liveBase: "https://live.trading212.com", path: "/api/v0/equity/account/info", authStyle: "header-bearer" },
    notes: "Read-only via the Trading 212 Public API."
  },
  {
    id: "upbit",
    name: "Upbit",
    region: "Korea",
    capabilities: ["read", "sim"],
    fields: [
      { key: "access_key", label: "Access Key" },
      { key: "secret_key", label: "Secret Key", secret: true }
    ],
    testMode: "validate",
    notes: "Korean crypto exchange."
  },
  {
    id: "zerodha",
    name: "Zerodha (Kite Connect)",
    region: "India",
    capabilities: ["read", "sim"],
    fields: [
      { key: "api_key", label: "API Key" },
      { key: "access_token", label: "Access Token", secret: true }
    ],
    testMode: "validate",
    notes: "Indian equities via Kite Connect."
  }
];
function getBroker(id) {
  return BROKERS.find((b) => b.id === id);
}
var DEFAULT_MANDATE = {
  allowLive: false,
  symbols: [],
  maxOrderNotional: 0,
  maxExposureNotional: 0,
  dailyOrderLimit: 0
};

// apps/worker/src/llm.ts
var llmFallback = null;
var searchFallback = null;
var visionFallback = null;
function setLlmFallbacks(opts) {
  if (opts.chat !== undefined)
    llmFallback = opts.chat;
  if (opts.webSearch !== undefined)
    searchFallback = opts.webSearch;
  if (opts.vision !== undefined)
    visionFallback = opts.vision;
}
async function chatCompletion(env, messages, tools) {
  if (llmFallback)
    return llmFallback(messages, tools, env);
  return geminiChatCompletion(messages, tools);
}
async function webSearch2(env, query, num2 = 8) {
  if (searchFallback)
    return searchFallback(query, num2).catch(() => []);
  return geminiWebSearch(query, num2);
}
async function analyzeImage(env, dataUrl, prompt) {
  if (visionFallback)
    return visionFallback(dataUrl, prompt, env);
  return geminiAnalyzeImage(dataUrl, prompt);
}

// apps/worker/src/memory.ts
init_detect();
var STOP = new Set(["the", "and", "for", "with", "that", "this", "have", "has", "will", "would", "from", "into", "not", "but", "are", "was", "his", "her", "they", "them", "their", "you", "your", "want", "wants"]);
function tokens(text) {
  return text.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length > 1 && !STOP.has(t));
}
function tokenSet(text) {
  return new Set(tokens(text));
}
function similarity(a, b) {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size)
    return 0;
  let common = 0;
  for (const t of A)
    if (B.has(t))
      common++;
  return common / (A.size + B.size - common);
}
function normalizeEntity(raw2) {
  const e = String(raw2 ?? "").trim();
  if (!e)
    return "";
  if (/^[A-Za-z0-9.\-=^]{1,12}$/.test(e) && /[A-Za-z]/.test(e)) {
    try {
      const d = detectMarket(e);
      if (d?.canonical)
        return d.canonical;
    } catch {}
  }
  return e.toLowerCase();
}
var NOT_A_TICKER = new Set([
  "NEVER",
  "ALWAYS",
  "SOMETIMES",
  "USUALLY",
  "PLEASE",
  "REMEMBER",
  "REMIND",
  "STOP",
  "LIMIT",
  "MARKET",
  "MARKETS",
  "TARGET",
  "PROFIT",
  "LOSS",
  "RISK",
  "TRADE",
  "TRADES",
  "TRADING",
  "BUY",
  "SELL",
  "HOLD",
  "EXIT",
  "ENTRY",
  "WAIT",
  "NOW",
  "TODAY",
  "TOMORROW",
  "YESTERDAY",
  "GOOD",
  "BAD",
  "BEST",
  "HIGH",
  "LOW",
  "OPEN",
  "CLOSE",
  "CLOSED",
  "PRICE",
  "PRICES",
  "NEWS",
  "CHART",
  "CHARTS",
  "SIGNAL",
  "SIGNALS",
  "ALERT",
  "ALERTS",
  "SCAN",
  "SCANS",
  "CHECK",
  "DAILY",
  "WEEKLY",
  "LONG",
  "SHORT",
  "CASH",
  "MARGIN",
  "FOREX",
  "FX",
  "CRYPTO",
  "STOCKS",
  "SHARES",
  "GOLD",
  "OIL",
  "DOLLAR",
  "EURO",
  "YEN",
  "POUND",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CHF",
  "AUD",
  "CAD",
  "NZD",
  "CNY",
  "CNH",
  "HKD",
  "NOT",
  "YES",
  "AND",
  "THE",
  "FOR",
  "WITH",
  "THAN"
]);
function entitiesIn(text) {
  const out = [];
  for (const raw2 of text.split(/[^A-Za-z0-9.\-=^/]+/)) {
    if (!raw2)
      continue;
    const upper = raw2.toUpperCase();
    const isPair = /^[A-Z]{6}(=X)?$/.test(upper) || /-(USDT|USDC|USD|BUSD)$/.test(upper);
    const isNumbered = /^\d{4,6}(\.(SS|SZ|HK))?$/.test(upper) || /^\d{1,5}\.HK$/.test(upper);
    const isTicker = /^[A-Z][A-Z0-9.]{0,7}$/.test(raw2) && /[A-Z]{2}/.test(raw2) && !NOT_A_TICKER.has(upper);
    if (isPair || isNumbered || isTicker)
      out.push(normalizeEntity(raw2));
  }
  return [...new Set(out)].filter(Boolean).slice(0, 8);
}
function mergeFacts(facts, existing) {
  const add = [];
  const removeIds = [];
  for (const f of facts) {
    const content = String(f.content ?? "").trim().slice(0, 400);
    if (!content)
      continue;
    const entities = [...new Set((f.entities ?? []).map(normalizeEntity).filter(Boolean))].slice(0, 8);
    if (f.kind === "position") {
      const same = existing.filter((m) => m.kind === "position" && m.entities.some((e) => entities.includes(e)));
      if (/^closed$/i.test(content)) {
        removeIds.push(...same.map((m) => m.id));
        continue;
      }
      removeIds.push(...same.map((m) => m.id));
      add.push({ kind: "position", content, entities });
      continue;
    }
    const duplicate = existing.some((m) => m.kind === f.kind && similarity(m.content, content) >= 0.5);
    if (!duplicate)
      add.push({ kind: f.kind, content, entities });
  }
  return { add, removeIds };
}
function recall(memories, query, limit = 12) {
  const q = tokenSet(query);
  const scored = memories.map((m) => {
    let score = m.pinned ? 3 : 0;
    if (q.size) {
      const t = tokenSet(m.content);
      let common = 0;
      for (const x of t)
        if (q.has(x))
          common++;
      const entityHit = m.entities.filter((e) => [...q].some((x) => x.includes(e.toLowerCase().replace(/=x$|-(usdt|usd|busd)$/, "")) || e.toLowerCase().includes(x))).length;
      score += entityHit * 2 + (t.size ? common / t.size : 0);
    }
    score += m.kind === "position" ? 1.5 : 0;
    score += Math.min(0.5, (Date.now() - m.createdAt) / (30 * 86400000) * 0.5);
    return { m, score };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.m);
}
function formatMemory(memories) {
  if (!memories.length)
    return "nothing stored yet";
  return memories.map((m) => `- [${m.kind}${m.pinned ? ", pinned" : ""}] ${m.content}`).join(`
`);
}
var EXTRACT_PROMPT = `You extract durable facts about a trader from a conversation, for a memory that later sessions can read.
Keep only what stays true beyond this conversation:
- preference: risk limits, position-sizing rules, preferred markets, timeframes, style, language or format wishes
- position: an instrument the user CURRENTLY holds, with quantity and average price when stated
- watchlist: instruments or topics the user wants followed, scanned or alerted
- insight: a conclusion the user stated about their own trading or a market view they hold
Never store prices, quotes, news, signal results or anything that expires. Never store what the assistant said unless the user agreed with it.
If the user says a position was closed, output {"kind":"position","content":"CLOSED","entities":["<symbol>"]}.
Answer with ONLY a JSON array (at most 4 items), each item {"kind":"preference|position|watchlist|insight","content":"one self-contained sentence in the third person","entities":["<symbols or topics>"]}. Output [] when there is nothing durable.`;
function parseFacts(text) {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start < 0 || end <= start)
    return [];
  try {
    const arr = JSON.parse(cleaned.slice(start, end + 1));
    if (!Array.isArray(arr))
      return [];
    const kinds = ["preference", "position", "watchlist", "insight"];
    return arr.filter((x) => x && typeof x === "object" && kinds.includes(x.kind) && typeof x.content === "string" && x.content.trim()).slice(0, 4).map((x) => ({ kind: x.kind, content: String(x.content).slice(0, 400), entities: Array.isArray(x.entities) ? x.entities.map(String).slice(0, 8) : [] }));
  } catch {
    return [];
  }
}
async function rememberTurn(repo, env, transcript) {
  try {
    const res = await chatCompletion(env, [{ role: "system", content: EXTRACT_PROMPT }, { role: "user", content: transcript.slice(-12000) }], []);
    const text = res.choices?.[0]?.message?.content ?? "";
    const facts = parseFacts(text);
    if (!facts.length)
      return { added: 0, removed: 0 };
    const plan = mergeFacts(facts, await repo.listMemories());
    for (const id of plan.removeIds)
      await repo.deleteMemory(id);
    for (const f of plan.add)
      await repo.insertMemory({ ...f, source: "chat" });
    return { added: plan.add.length, removed: plan.removeIds.length };
  } catch (e) {
    return { added: 0, removed: 0, error: e instanceof Error ? e.message : String(e) };
  }
}
var SUMMARY_AFTER = 36;
var SUMMARY_KEEP = 24;
function parseSummary(raw2) {
  if (!raw2)
    return null;
  try {
    const v = JSON.parse(raw2);
    if (typeof v.text === "string" && Number.isFinite(v.covered))
      return { covered: Number(v.covered), text: v.text };
  } catch {}
  return null;
}
function transcriptLines(messages) {
  return messages.map((m) => `(${m.role}): ${m.content.replace(/\s+/g, " ").slice(0, 1500)}`).join(`
`);
}
async function summariseSession(repo, env, sessionId, messages) {
  const total = messages.length;
  const previous = parseSummary(await repo.getSummary(sessionId));
  const already = previous?.covered ?? 0;
  if (total - already < SUMMARY_AFTER - SUMMARY_KEEP + 8)
    return previous?.text ?? null;
  const target = total - SUMMARY_KEEP;
  const chunk = messages.slice(already, target);
  if (!chunk.length)
    return previous?.text ?? null;
  const prompt = `Summarise the part of a trading conversation below so that a later answer can rely on it. Keep every concrete fact: instruments, decisions, numbers the user stated about their account or preferences, what was analysed and what was concluded, open questions. Plain text, at most 220 words.${previous ? `

Summary of the earlier part:
${previous.text}` : ""}

Conversation to add:
${transcriptLines(chunk).slice(0, 24000)}`;
  try {
    const res = await chatCompletion(env, [{ role: "system", content: "You write precise, factual summaries." }, { role: "user", content: prompt }], []);
    const text = (res.choices?.[0]?.message?.content ?? "").trim();
    if (!text)
      return previous?.text ?? null;
    await repo.setSummary(sessionId, JSON.stringify({ covered: target, text }));
    return text;
  } catch {
    return previous?.text ?? null;
  }
}

// apps/worker/src/agent.ts
function classifyChatIntent(message, priorMessages = []) {
  const q = String(message ?? "").trim().toLowerCase();
  const hasNegativeSignalPhrase = /\b(?:no|not|without|don'?t|do\s+not|stop|never|skip|avoid)\s+(?:\w+\s+){0,3}(?:signals?|setups?|scan|scanning|trade\s+ideas?)\b/i.test(q);
  const marketScanRx = /\b(?:scan(?:\s+the)?(?:\s+markets?)?|screener|wide\s+scan|multi[-\s]?timeframe\s+scan|market\s+scan|find\s+(?:the\s+)?(?:best\s+)?(?:signals?|setups?|trades?|opportunities?)|give\s+(?:me\s+)?(?:the\s+)?(?:best\s+)?(?:signals?|setups?|trade\s+ideas?|trading\s+options?)|show\s+(?:all\s+)?(?:grade\s+)?(?:a[–-]d\s+)?signals?|(?:any|new|latest|current|live|top|get|check|fetch)\s+(?:trade\s+)?(?:signals?|setups?)|grade\s*[a-d]\b|a[–-]d\s+setups?|what\s+should\s+i\s+trade|what\s+to\s+trade|best\s+(?:setups?|signals?|trades?|opportunities?)|trading\s+opportunities?)\b/i;
  let wantsMarketScan = !hasNegativeSignalPhrase && marketScanRx.test(q);
  if (!wantsMarketScan && !hasNegativeSignalPhrase && q.length > 0 && q.length <= 75) {
    const lastUser = [...priorMessages].reverse().find((m) => m.role === "user" && String(m.content ?? "").trim() !== String(message ?? "").trim());
    const lastText = String(lastUser?.content ?? "").toLowerCase();
    const isShortFollowUp = /^(?:only\s+|what\s+about\s+|how\s+about\s+|check\s+|try\s+|and\s+|show\s+|also\s+)?(?:forex|crypto|us|stocks?|gold|silver|oil|commodities|indices|hk|a_share|5m|15m|30m|1h|4h|1d|multi|grade\s*[a-d]|more|too)\b/i.test(q);
    if (isShortFollowUp && marketScanRx.test(lastText))
      wantsMarketScan = true;
  }
  const wantsSymbolSetup = !hasNegativeSignalPhrase && /\b(?:deep\s*analy[sz]e|deep\s*analysis|should\s+i\s+(?:buy|sell|long|short|trade|enter)|buy\s+or\s+sell|long\s+or\s+short|trade\s+(?:setup|plan|signal)|any\s+(?:setup|signal)s?(?:\s+(?:on|for|here|in\s+this))?|(?:setup|signal)s?\s+(?:on|for)|entry\s*(?:,|and|\/)\s*(?:stop|sl|tp|target)|entry\s+window|confluence|validate\s+setup)\b/i.test(q);
  const wantsSignalStatus = !hasNegativeSignalPhrase && /\b(?:open\s+signals?|signal\s+(?:performance|stats|history|win\s*rate|outcomes?|accuracy)|verify\s+signals?|resolved\s+signals?|evaluate\s+signals?)\b/i.test(q);
  const wantsSignalTask = /\b(?:schedule|recurring\s+scan|signal\s+task|alert\s+me\s+when|notify\s+me\s+when)\b/i.test(q);
  const wantsPortfolio = /\b(?:portfolio|positions?|holdings?|balance|cash|nav|equity|p&?l|pnl|margin|exit\s+plan|my\s+(?:trades?|orders?|account)|connections?|broker|kill\s*switch)\b/i.test(q);
  const wantsBacktest = /\b(?:backtest|sma[_\s]?cross|rsi\s+strategy|buy[_\s]?hold|historical\s+test|strategy\s+test)\b/i.test(q);
  const wantsOrder = /\b(?:place\s+(?:a\s+)?(?:paper\s+)?order|paper\s+order|paper\s+trade|execute\s+(?:a\s+)?trade|buy\s+\d|sell\s+\d|close\s+(?:my\s+)?position|limit\s+order|market\s+order)\b/i.test(q);
  const wantsMemory = /\b(?:remember|forget|recall|memor(?:y|ies)|my\s+preference|my\s+risk)\b/i.test(q);
  const wantsLiveMarketInfo = /\b(?:price|quote|chart|level|support|resistance|trend|news|headline|sentiment|calendar|event|fed|fomc|cpi|nfp|fear\s*&?\s*greed|market|forex|crypto|btc|eth|eurusd|gbpusd|usdjpy|xauusd|gold|silver|oil|aapl|nvda|spy|qqq)\b/i.test(q) || /\b[A-Z]{2,6}(?:[-=/][A-Z]{2,5})?\b/.test(String(message ?? ""));
  const hasImages = priorMessages.some((m) => m.role === "user" && Array.isArray(m.attachments) && m.attachments.length > 0 && String(m.content ?? "").trim() === String(message ?? "").trim());
  const isPureGreeting = /^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|got\s+it|cool|nice)[!.\s]*$/i.test(q);
  const isConceptual = /^(?:what\s+(?:is|are)|explain|define|how\s+does|how\s+do|why\s+does)\b/i.test(q) && !wantsLiveMarketInfo;
  const isCasualOrConcept = !wantsMarketScan && !wantsSymbolSetup && !wantsSignalStatus && !wantsSignalTask && !wantsPortfolio && !wantsBacktest && !wantsOrder && !hasImages && (isPureGreeting || isConceptual || (wantsMemory && !wantsLiveMarketInfo));
  return {
    wantsMarketScan,
    wantsSymbolSetup,
    wantsSignalStatus,
    wantsSignalTask,
    wantsPortfolio,
    wantsBacktest,
    wantsOrder,
    wantsMemory,
    wantsSignalsAny: wantsMarketScan || wantsSymbolSetup || wantsSignalStatus,
    isCasualOrConcept
  };
}
function selectToolsForIntent(intent) {
  if (intent.isCasualOrConcept) {
    const allowed2 = new Set(["remember", "recall", "forget"]);
    return TOOL_SCHEMAS.filter((t) => allowed2.has(t.function.name));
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
    "forget"
  ]);
  if (intent.wantsOrder || intent.wantsPortfolio || intent.wantsSymbolSetup)
    allowed.add("place_paper_order");
  if (intent.wantsBacktest)
    allowed.add("run_backtest");
  if (intent.wantsSignalTask)
    allowed.add("create_signal_task");
  if (intent.wantsSignalStatus || intent.wantsMarketScan) {
    allowed.add("get_open_signals");
    allowed.add("get_signal_performance");
    allowed.add("verify_signals");
  }
  if (intent.wantsSymbolSetup || intent.wantsMarketScan) {
    allowed.add("deep_analysis");
    allowed.add("validate_setup");
  }
  if (intent.wantsMarketScan)
    allowed.add("scan_signals");
  return TOOL_SCHEMAS.filter((t) => allowed.has(t.function.name));
}
var AGENT_SYSTEM_PROMPT_BASE = `You are the Vibe Trading Agent — an intelligent, focused personal trading research assistant. Ground every factual claim in tool data or attached screenshots from this conversation; never invent prices, headlines, dates, sources, or results.

## Strict Scope Rule: Reply ONLY to What Was Asked
- Answer strictly what the user asked — nothing extra or unsolicited.
- Do NOT mention, suggest, scan for, or display trade signals, Grade A–D setups, entry/stop/target plans, or open signal alerts unless the user explicitly asked for trade signals, trade ideas, or a market scan.
- For greetings, conceptual questions, or memory requests: answer directly and concisely.
- For price, news, sentiment, or macro calendar questions: fetch only the requested quote/news/calendar data and answer directly with exact figures and sources.
- For portfolio reviews or position screenshots: inspect get_portfolio and/or the attached image, check live prices/news ONLY for held instruments, and answer directly about exposure, P&L, and risk/exit considerations.
- For chart or general screenshots: read the attached image directly (plus live quote if relevant) and answer the user's exact question about what is shown without turning it into an unsolicited signal dump.

## Style
- Direct, concise, and tailored strictly to the user's exact question.
- Use clean bullets/bold headings only when helpful; omit irrelevant template sections.`;
var AGENT_SIGNAL_ADDENDUM = `

## Signal Scan & Trade Setup Protocol (Active for this signal request)
- For a market scan or "best trade ideas / opportunities":
  a) Call scan_signals with timeframe="multi" (15m, 1h, 4h, 1d) and universe="all" unless the user specified a narrower market or timeframe.
  b) Call get_economic_calendar, get_fear_greed, and web_search for macro/session catalysts.
  c) For the top 2–4 strongest candidates across Grades A/B (or best C), run deep_analysis, get_news_sentiment, verify_price, and targeted web_search.
  d) Group ALL discovered setups separately under **Grade A**, **Grade B**, **Grade C**, and **Grade D** (symbol, timeframe, direction, entry, stop-loss, take-profit, R:R, win probability, expectancy edgeR, confluence, entry window in UTC + user local time, and catalyst notes — never ignore Grade C or Grade D).
- For a single-symbol setup/decision ("should I buy X?", "deep analyze X"):
  - Call deep_analysis + get_news_sentiment + verify_price + web_search + get_economic_calendar, and present **VERDICT**, **SIGNALS BY GRADE** (non-neutral A/B/C/D setups across 15m/1h/4h/1d), **COMPUTATION**, **RESEARCH**, **TIMING** (UTC + user's local time), and **RISK**.`;
function buildSystemPromptForIntent(intent) {
  return intent.wantsSignalsAny ? `${AGENT_SYSTEM_PROMPT_BASE}${AGENT_SIGNAL_ADDENDUM}` : AGENT_SYSTEM_PROMPT_BASE;
}
var pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
var pct2 = (v) => v == null ? "n/a" : `${(v * 100).toFixed(1)}%`;
var signed = (v, d = 2, suffix = "") => v == null || !Number.isFinite(v) ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;
function validZone2(tz) {
  if (!tz)
    return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
async function buildRealtimeContext(repo, opts = {}) {
  const now = new Date;
  const iso = now.toISOString();
  const minimal = Boolean(opts.minimal);
  const includeOpenSignals = Boolean(opts.includeOpenSignals);
  const lines = [
    `Current time (UTC): ${iso}`,
    validZone2(opts.tz) ? `User's local time zone: ${opts.tz} — it is now ${fmtZoned(now.getTime(), opts.tz)} there.` : null
  ].filter((x) => x !== null);
  if (!minimal) {
    const fx = fxSessions(now).map((s) => pick(s, ["name", "label", "open", "active", "isOpen", "phase"]));
    const clocks = ["us", "a_share", "hk", "forex", "crypto"].map((m) => ({ market: m, ...pick(marketClock(m, now), ["phase", "open", "label", "nextOpen", "nextClose", "tz"]) }));
    let events = [];
    try {
      const cal = await fetchEconomicCalendar();
      const soon = cal.filter((e) => {
        const t = Date.parse(String(e.time ?? e.date ?? ""));
        return Number.isFinite(t) && t >= now.getTime() - 3600000 && t <= now.getTime() + 48 * 3600000;
      });
      events = soon.slice(0, 8).map((e) => pick(e, ["time", "date", "name", "title", "event", "currency", "impact", "importance", "forecast", "previous"]));
    } catch {}
    lines.push(`FX sessions: ${JSON.stringify(fx)}`);
    lines.push(`Market clocks: ${JSON.stringify(clocks)}`);
    lines.push(`Economic events in the next 48h: ${events.length ? JSON.stringify(events) : "none loaded"}`);
  }
  if (repo) {
    if (!minimal) {
      try {
        const accounts = await repo.listAccounts();
        const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter((s) => s !== null);
        if (snaps.length) {
          lines.push(`## User's paper accounts`);
          for (const s of snaps) {
            const positions = s.positions.length ? s.positions.map((p) => `${p.symbol} ${p.qty} @ ${p.avgCost} (now ${p.lastPrice}, ${signed(p.unrealizedPnl)} ${s.baseCurrency})`).join("; ") : "no open positions";
            lines.push(`- ${s.name} (${s.baseCurrency}): NAV ${s.nav.toFixed(2)}, cash ${s.cash.toFixed(2)}, total P&L ${signed(s.totalPnl)} (${signed(s.totalPnlPct, 2, "%")}), ${s.openOrders} pending order(s). Positions: ${positions}`);
          }
        }
      } catch {}
    }
    if (includeOpenSignals) {
      try {
        const open = (await repo.listSignals({ limit: 12, status: "open" })).filter((s) => s.direction !== "neutral" && s.tradePlan);
        if (open.length) {
          lines.push("## Signals still inside their entry window");
          for (const s of open)
            lines.push(`- ${s.direction.toUpperCase()} ${s.symbol} ${s.timeframe} grade ${s.grade} strength ${s.strength}, entry ${s.entry}, stop ${s.stopLoss}, target ${s.takeProfit}: ${describeTradePlan(s.tradePlan, now.getTime())} [${tradePlanStatus(s.tradePlan, now.getTime())}]`);
        }
      } catch {}
    }
    try {
      const ks = await repo.getSetting("kill_switch", { engaged: false });
      if (ks.engaged)
        lines.push(`## Kill switch
ENGAGED — trading is disabled; do not place orders.`);
    } catch {}
    try {
      const memories = await repo.listMemories();
      if (memories.length)
        lines.push(`## Memory (what you know about this user)
${formatMemory(recall(memories, opts.query ?? "", 12))}`);
    } catch {}
  }
  return { formatted: lines.join(`
`) };
}
function validationText(c) {
  const st = c.validation?.find((v) => v && v.setupId === c.setup && v.dir === 1 === (c.direction === "buy")) ?? c.validation?.find((v) => v != null) ?? null;
  if (!st)
    return "not validated";
  const edge = c.edgeR ?? st.expectancyR;
  return `${st.pooled ? `${st.pooled.all.trades} pooled trades across ${st.pooled.symbols} instruments, ` : ""}${st.all.trades} trades on this instrument; out-of-sample win rate ${pct2(st.outOfSample.winRate)} (${st.outOfSample.trades} trades) against a breakeven rate of ${pct2(st.breakevenWinRate)} at ${st.rr}R; profit factor ${st.profitFactor.toFixed(2)}; Wilson lower bound ${pct2(st.wilsonLower)}; calibrated expectancy ${signed(edge, 2, "R")} after ${pct2(st.costPct)} costs`;
}
async function signalCard(repo, c, tz, now = Date.now()) {
  if (!c || c.direction === "neutral")
    return null;
  const snaps = (await Promise.all((await repo.listAccounts()).map((a) => getAccountSnapshot(repo, a.id)))).filter((s) => s !== null);
  const sizing = await positionSizing({
    entry: c.entry,
    stopLoss: c.stopLoss,
    symbol: c.symbol,
    accounts: snaps.map((s) => ({ id: s.id, name: s.name, baseCurrency: s.baseCurrency, nav: s.nav, cash: s.cash }))
  });
  const entity = normalizeEntity(c.symbol);
  const paperPos = snaps.flatMap((s) => s.positions.map((p) => ({ ...p, account: s.name }))).find((p) => normalizeEntity(p.symbol) === entity);
  const memory2 = paperPos ? null : (await repo.listMemories()).find((m) => m.kind === "position" && m.entities.includes(entity));
  const plan = c.tradePlan;
  return {
    symbol: c.symbol,
    name: c.name ?? null,
    market: c.market,
    timeframe: c.timeframe,
    direction: c.direction,
    grade: c.grade,
    strength: c.strength,
    setup: c.setupLabel,
    timeHorizon: c.timeHorizon,
    entry: c.entry,
    stopLoss: c.stopLoss,
    takeProfit: c.takeProfit,
    riskReward: c.riskReward,
    stopAtr: c.stopAtr,
    prob: c.prob,
    edgeR: c.edgeR,
    costPct: c.costPct,
    costR: c.costR,
    confluence: c.confluence,
    actionable: (c.grade === "A" || c.grade === "B") && (c.edgeR ?? 0) > 0 && !c.dataQuality?.blockedBy,
    blockedBy: c.dataQuality?.blockedBy ?? null,
    indicators: c.indicators ?? null,
    validation: validationText(c),
    factors: c.factors.map((f) => ({ name: f.name, detail: f.detail, score: f.score, weight: f.weight })),
    plan: plan ? { earliest: plan.earliest, recommended: plan.recommended, latest: plan.latest, validityBars: plan.validityBars, barMinutes: plan.barMinutes, session: plan.session, rule: plan.rule, blackouts: plan.blackouts, status: tradePlanStatus(plan, now), text: describeTradePlan(plan, now), times: planTimes(plan, tz) } : null,
    sizing,
    research: {
      score: c.sentimentScore,
      label: c.sentimentLabel,
      summary: c.sentimentSummary,
      news: c.newsUsed,
      events: `${c.upcomingEvents} high-impact release(s) in the next 24h, event risk ${c.eventRisk ?? "unknown"}`
    },
    held: paperPos ? { source: "paper", qty: paperPos.qty, avgPrice: paperPos.avgCost, unrealizedPct: paperPos.unrealizedPct, note: `held in paper account ${paperPos.account}` } : memory2 ? { source: "memory", qty: null, avgPrice: null, unrealizedPct: null, note: memory2.content } : null,
    rationale: c.rationale,
    price: c.price,
    priceSource: c.dataSource,
    analyzedAt: c.analyzedAt
  };
}
var prop = (type, description) => ({ type, description });
var schema = (name, description, parameters = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties: parameters, required } } });
var TOOL_SCHEMAS = [
  schema("get_quote", "Live quote for a symbol with cross-source verification (freshness, spread, agreement).", { symbol: prop("string", "Ticker or pair, e.g. EURUSD, BTC-USDT, AAPL, 600519, XAUUSD") }, ["symbol"]),
  schema("get_history", "OHLCV bars for charting or manual inspection.", { symbol: prop("string", "Symbol"), interval: prop("string", "1m|5m|15m|30m|1h|4h|1d"), bars: prop("number", "Number of bars (max 1500)"), days: prop("number", "Calendar days for daily data") }, ["symbol"]),
  schema("run_backtest", "Run a classic strategy backtest (sma_cross, rsi, buy_hold) on daily bars.", { symbol: prop("string", "Symbol"), strategy: prop("string", "sma_cross | rsi | buy_hold"), days: prop("number", "History length in days"), fast: prop("number", "Fast SMA period"), slow: prop("number", "Slow SMA period"), rsiPeriod: prop("number", "RSI period"), initialCapital: prop("number", "Starting capital") }, ["symbol", "strategy"]),
  schema("search_symbol", "Resolve a free-text query to tradable symbols.", { query: prop("string", "Company, pair, coin or index name") }, ["query"]),
  schema("get_market_overview", "Snapshot of the default scan universe: verified quotes for every symbol, Fear & Greed, high-impact events in the next 48h and the FX sessions currently open."),
  schema("scan_signals", "Wide multi-market, multi-timeframe technical + sentiment + walk-forward signal scan across Grades A–D. Defaults to universe='all' (Forex, Crypto, US Equities, Gold/Silver/Oil/Indices) and timeframe='multi' (15m, 1h, 4h, 1d) to surface the best options across all markets and timeframes. ONLY call when the user explicitly asks to scan markets or find trade signals/opportunities; do NOT call for portfolio reviews, image questions, or general queries.", { universe: prop("string", "all | forex | crypto | us | global | commodities | hk | a_share"), timeframe: prop("string", "multi | 5m | 15m | 30m | 1h | 4h | 1d (use 'multi' for wide 15m/1h/4h/1d scan)"), timeframes: { type: "array", items: { type: "string" }, description: "Optional explicit list of timeframes e.g. ['15m','1h','4h','1d']" }, symbols: { type: "array", items: { type: "string" }, description: "Explicit symbols (overrides universe)" } }, []),
  schema("deep_analysis", 'Full multi-timeframe technical, sentiment & signal analysis (15m, 1h, 4h, 1d) of ONE specific symbol. Use when the user asks whether to trade that symbol or wants deep multi-timeframe levels/trend confirmation on that symbol.', { symbol: prop("string", "Symbol") }, ["symbol"]),
  schema("validate_setup", "Validate one setup type on one symbol/timeframe with walk-forward replay (in-sample / out-of-sample, pooled statistics).", { symbol: prop("string", "Symbol"), timeframe: prop("string", "Timeframe"), setup: prop("string", "trend_pullback | breakout | mean_reversion | momentum_shift"), direction: prop("string", "buy | sell") }, ["symbol", "setup"]),
  schema("get_news_sentiment", "Aggregated news + web sentiment for a symbol with matched headlines, recency weighting and upcoming events.", { symbol: prop("string", "Symbol") }, ["symbol"]),
  schema("web_search", "Live web search (news, analysis, macro). Use several targeted queries for confirmation.", { query: prop("string", "Search query"), num: prop("number", "Results (max 10)") }, ["query"]),
  schema("get_economic_calendar", "Upcoming economic releases with impact and consensus."),
  schema("get_fear_greed", "Crypto Fear & Greed index (alternative.me)."),
  schema("verify_price", "Cross-check a price across every available source for that market.", { symbol: prop("string", "Symbol") }, ["symbol"]),
  schema("get_signal_performance", "Resolved signal performance: win rate with Wilson lower bound, net R, profit factor, breakdown by setup / direction / timeframe / grade, current streak."),
  schema("verify_signals", "Replay every open signal on lower-timeframe bars now and return the newly resolved outcomes, then the performance summary."),
  schema("get_open_signals", "Signals that are still open, each with its entry window and whether the window is still open."),
  schema("get_portfolio", "Paper accounts: cash, positions, NAV, P&L, pending orders."),
  schema("place_paper_order", "Place a paper order (market or limit). Blocked while the kill switch is engaged.", { symbol: prop("string", "Symbol"), side: prop("string", "buy | sell"), qty: prop("number", "Quantity"), type: prop("string", "market | limit"), limitPrice: prop("number", "Limit price (limit orders)"), accountId: prop("string", "Paper account id (default: first account)"), note: prop("string", "Rationale stored with the order") }, ["symbol", "side", "qty"]),
  schema("list_connections", "Broker connections (credentials masked) and the mandate / kill-switch state."),
  schema("create_signal_task", "Schedule a recurring scan; signals above minStrength become notifications.", { symbols: { type: "array", items: { type: "string" } }, timeframe: prop("string", "Timeframe"), intervalMin: prop("number", "Interval in minutes"), minStrength: prop("number", "Minimum strength to notify (0-100)"), name: prop("string", "Task name") }, ["symbols", "timeframe", "intervalMin"]),
  schema("remember", "Store a durable fact about the user (a risk limit, a position, a watchlist item, a preference or a conclusion they stated). One self-contained sentence; add the instruments it concerns to entities.", { content: prop("string", "The fact, one sentence"), kind: prop("string", "preference | position | watchlist | insight"), entities: { type: "array", items: { type: "string" }, description: "Symbols or topics the fact concerns" } }, ["content"]),
  schema("recall", "Read what is stored about the user: everything pinned or relevant to a query.", { query: prop("string", "Topic or instrument to look up") }, []),
  schema("forget", "Delete stored facts that match a query (for example a position that was closed).", { query: prop("string", "Words or instrument identifying the facts to delete") }, ["query"])
];
var compact = (c) => ({
  symbol: c.symbol,
  name: c.name,
  timeframe: c.timeframe,
  direction: c.direction,
  strength: c.strength,
  grade: c.grade,
  setup: c.setupLabel,
  entry: c.entry,
  stopLoss: c.stopLoss,
  takeProfit: c.takeProfit,
  riskReward: c.riskReward,
  stopAtr: c.stopAtr,
  timeHorizon: c.timeHorizon,
  trigger: c.trigger,
  triggerBar: c.triggerBar,
  signalTs: c.signalTs,
  prob: c.prob,
  edgeR: c.edgeR,
  costPct: c.costPct,
  costR: c.costR,
  confluence: c.confluence,
  tradePlan: c.tradePlan ? { ...c.tradePlan, status: tradePlanStatus(c.tradePlan, Date.now()), text: describeTradePlan(c.tradePlan, Date.now()) } : null,
  indicators: c.indicators,
  validation: validationText(c),
  sentiment: { score: c.sentimentScore, label: c.sentimentLabel, summary: c.sentimentSummary, confidence: c.sentimentConfidence, newsCount: c.newsCount, matchedNewsCount: c.matchedNewsCount, buzzCount: c.buzzCount },
  events: { upcomingEvents: c.upcomingEvents, eventRisk: c.eventRisk },
  dataQuality: c.dataQuality,
  session: c.sessionLabel,
  marketOpen: c.marketOpen,
  price: c.price,
  changePct: c.changePct,
  source: c.dataSource,
  analyzedAt: c.analyzedAt,
  factors: c.factors.map((f) => `${f.name}: ${f.score >= 0 ? "+" : ""}${f.score.toFixed(2)} (${f.detail})`),
  rationale: c.rationale,
  levels: c.levels.slice(0, 6)
});
var HISTORY_LOADER = (symbol, o) => getHistory(symbol, { interval: o.interval, bars: o.bars, fresh: true });
var actionable = (c) => c.direction !== "neutral" && (c.grade === "A" || c.grade === "B") && (c.edgeR ?? 0) > 0 && !c.dataQuality?.blockedBy;
var GRADE_ORDER = { A: 4, B: 3, C: 2, D: 1 };
function gradeRankCompare(a, b) {
  return (GRADE_ORDER[b.grade] ?? 0) - (GRADE_ORDER[a.grade] ?? 0) || b.strength - a.strength || (b.edgeR ?? -9) - (a.edgeR ?? -9);
}
function groupByGrade(items) {
  const g = { A: [], B: [], C: [], D: [] };
  for (const item of items) {
    if (!item || item.direction === "neutral")
      continue;
    const k = item.grade === "A" || item.grade === "B" || item.grade === "C" ? item.grade : "D";
    g[k].push(item);
  }
  return g;
}
async function executeTool(name, args, ctx, env) {
  const { repo } = ctx;
  const str2 = (k) => args[k] == null ? "" : String(args[k]);
  const num2 = (k, d = 0) => {
    const v = Number(args[k]);
    return args[k] != null && Number.isFinite(v) ? v : d;
  };
  const opt = (k) => {
    const v = Number(args[k]);
    return args[k] != null && Number.isFinite(v) ? v : undefined;
  };
  switch (name) {
    case "get_quote": {
      const q = await getQuote(str2("symbol"), { fresh: true });
      const v = await verifyPrice(str2("symbol")).catch(() => null);
      return { summary: `${q.symbol} ${q.price} (${q.changePct >= 0 ? "+" : ""}${q.changePct.toFixed(2)}%) via ${q.source}${q.lagSec != null ? `, ${q.lagSec}s old` : ""}`, data: { quote: q, verification: v }, meta: { symbol: q.symbol, price: q.price, source: q.source, verified: v?.status ?? "unknown" } };
    }
    case "get_history": {
      const h = await getHistory(str2("symbol"), { interval: str2("interval") || undefined, bars: num2("bars", 300), days: opt("days"), fresh: true });
      const last = h.bars[h.bars.length - 1];
      return { summary: `${h.symbol}: ${h.bars.length} bars (${h.interval ?? "1d"}) from ${h.source}, last close ${last?.close} at ${last?.date}`, data: { ...h, bars: h.bars.slice(-400) }, meta: { bars: h.bars.length, source: h.source } };
    }
    case "run_backtest": {
      const days = Math.min(Math.max(num2("days", 365), 30), 3650);
      const h = await getHistory(str2("symbol"), { days, interval: "1d", fresh: true });
      const params = Object.fromEntries(Object.entries({ fast: opt("fast"), slow: opt("slow"), rsiPeriod: opt("rsiPeriod"), initialCapital: opt("initialCapital") }).filter(([, v]) => v != null));
      const r = runBacktest(h.bars, str2("strategy"), params);
      const row = await repo.insertBacktest({ symbol: h.symbol, market: h.market, strategy: str2("strategy"), timeframe: "1d", params, result: r });
      return { summary: `${str2("strategy")} on ${h.symbol} (${h.bars.length} daily bars): return ${r.metrics.totalReturnPct?.toFixed?.(2) ?? "-"}%, max DD ${r.metrics.maxDrawdownPct?.toFixed?.(2) ?? "-"}%`, data: r, meta: { bars: h.bars.length, runCard: { id: row.id, title: `${str2("strategy")} · ${h.symbol}` } } };
    }
    case "search_symbol": {
      const q = str2("query").trim();
      const d = detectMarket(q);
      const base = [{ symbol: d.canonical, market: d.market, name: q }];
      const pool = [...DEFAULT_SCAN_UNIVERSE.forex ?? [], ...DEFAULT_SCAN_UNIVERSE.crypto ?? [], ...DEFAULT_SCAN_UNIVERSE.us ?? [], "XAUUSD", "XAGUSD", "^GSPC", "^NDX", "GC=F", "CL=F", "00700", "600519"];
      const extra = pool.filter((s) => s.toLowerCase().includes(q.toLowerCase()) && s.toLowerCase() !== q.toLowerCase()).map((s) => ({ symbol: s, market: detectMarket(s).market }));
      return { summary: `${base.length + extra.length} candidate symbol(s) for "${q}"`, data: { results: [...base, ...extra] } };
    }
    case "get_market_overview": {
      const symbols = [...DEFAULT_SCAN_UNIVERSE.forex ?? [], ...DEFAULT_SCAN_UNIVERSE.crypto ?? [], ...DEFAULT_SCAN_UNIVERSE.us ?? []];
      const [quotes, fg, cal] = await Promise.allSettled([
        Promise.all(symbols.map(async (s) => {
          try {
            const q = await getQuote(s, { fresh: true });
            return { symbol: q.symbol, price: q.price, changePct: q.changePct, source: q.source, lagSec: q.lagSec };
          } catch (e) {
            return { symbol: s, error: e instanceof Error ? e.message : "failed" };
          }
        })),
        fetchFearGreed(),
        fetchEconomicCalendar()
      ]);
      const fgV = fg.status === "fulfilled" ? fg.value : null;
      const calV = (cal.status === "fulfilled" ? cal.value : []).slice(0, 10);
      const fx = fxSessions(new Date);
      return { summary: `${symbols.length} quotes · Fear & Greed ${fgV ? `${fgV.value} (${fgV.label})` : "n/a"} · ${calV.length} calendar events`, data: { quotes, fearGreed: fgV, calendar: calV, fxSessions: fx, markets: gatewayStatus() } };
    }
    case "scan_signals": {
      const explicit = Array.isArray(args.symbols) && args.symbols.length ? args.symbols.map(String) : null;
      const uni = str2("universe") || "all";
      const symbols = explicit?.length ? explicit : resolveUniverseSymbols(uni);
      const tfArg = str2("timeframe") || "multi";
      const tfs = resolveScanTimeframes(tfArg, Array.isArray(args.timeframes) ? args.timeframes : undefined);
      const t0 = Date.now();
      const [cands, fg, cal] = await Promise.all([
        scanWide(symbols, { timeframe: tfArg, timeframes: tfs, includeSentiment: true }),
        fetchFearGreed().catch(() => null),
        fetchEconomicCalendar().catch(() => [])
      ]);
      const ranked = cands.filter((c) => c.direction !== "neutral").sort(gradeRankCompare);
      const compactRanked = ranked.map(compact);
      const byGrade = groupByGrade(compactRanked);
      const cardPicks = [];
      for (const gk of ["A", "B", "C", "D"]) {
        const listG = ranked.filter((c) => (c.grade === gk || (gk === "D" && !["A", "B", "C"].includes(c.grade))));
        for (const item of listG.slice(0, 4))
          cardPicks.push(item);
      }
      const cards = [];
      for (const c of cardPicks.slice(0, 16))
        cards.push(await signalCard(repo, c, ctx.tz).catch(() => null));
      const nowMs = Date.now();
      const upcomingHigh = cal.filter((e) => {
        const ts = Date.parse(String(e.time ?? e.date ?? ""));
        return Number.isFinite(ts) && ts >= nowMs - 1800000 && ts <= nowMs + 24 * 3600000 && /high/i.test(String(e.impact ?? ""));
      }).slice(0, 6);
      return {
        summary: `Wide scan: ${cands.length} checks across ${symbols.length} symbols × [${tfs.join(", ")}] in ${((Date.now() - t0) / 1000).toFixed(1)}s · Grade A: ${byGrade.A.length}, Grade B: ${byGrade.B.length}, Grade C: ${byGrade.C.length}, Grade D: ${byGrade.D.length}`,
        data: {
          timeframes: tfs,
          universe: uni,
          scannedSymbols: symbols.length,
          byGrade: { A: byGrade.A.slice(0, 8), B: byGrade.B.slice(0, 8), C: byGrade.C.slice(0, 8), D: byGrade.D.slice(0, 8) },
          best: compactRanked.slice(0, 24),
          macro: { fearGreed: fg, fxSessions: fxSessions(new Date), upcomingHighImpact: upcomingHigh }
        },
        meta: { scanned: symbols.length, timeframes: tfs, analyzed: cands.length, gradeAB: byGrade.A.length + byGrade.B.length, grades: { A: byGrade.A.length, B: byGrade.B.length, C: byGrade.C.length, D: byGrade.D.length }, signalCards: cards.filter((c) => c !== null) }
      };
    }
    case "deep_analysis": {
      const symbol = str2("symbol");
      const now = new Date;
      const [quote, verify, sent] = await Promise.all([
        getQuote(symbol, { fresh: true }).catch(() => null),
        verifyPrice(symbol).catch(() => null),
        getSentiment(symbol).catch(() => null)
      ]);
      const [c15, c1, c4, cd] = await Promise.all([
        analyzeSymbol(symbol, { timeframe: "15m", now, quote, verify, sentiment: sent }),
        analyzeSymbol(symbol, { timeframe: "1h", now, quote, verify, sentiment: sent }),
        analyzeSymbol(symbol, { timeframe: "4h", now, quote, verify, sentiment: sent }),
        analyzeSymbol(symbol, { timeframe: "1d", now, quote, verify, sentiment: sent })
      ]);
      const list = [cd, c4, c1, c15].filter(Boolean);
      if (!list.length)
        return { summary: `Could not analyze ${symbol} (no data)`, data: { error: "no data" } };
      const ranked = [...list].sort(gradeRankCompare);
      const best = ranked.find(actionable) ?? ranked[0];
      const compactList = ranked.map(compact);
      const byGrade = groupByGrade(compactList);
      const card = await signalCard(repo, best, ctx.tz, now.getTime()).catch(() => null);
      const tfCards = [];
      for (const item of ranked.filter((x) => x.direction !== "neutral")) {
        const sc = await signalCard(repo, item, ctx.tz, now.getTime()).catch(() => null);
        if (sc)
          tfCards.push(sc);
      }
      return {
        summary: `${symbol}: ${list.map((c) => `${c.timeframe} ${c.direction === "neutral" ? "no setup" : `${c.direction.toUpperCase()} Grade ${c.grade}`} (${c.strength})`).join(" · ")} · blocked: ${list.filter((c) => c.dataQuality?.blockedBy).map((c) => `${c.timeframe}:${c.dataQuality.blockedBy}`).join(", ") || "none"}${card?.plan ? ` · ${card.plan.status}: ${card.plan.times.recommended.utc}` : ""}`,
        data: { byGrade, analyses: compactList, sentiment: sent, verification: verify, signalCard: card },
        meta: { best: { timeframe: best.timeframe, direction: best.direction, grade: best.grade, edgeR: best.edgeR, prob: best.prob, actionable: actionable(best) }, grades: { A: byGrade.A.length, B: byGrade.B.length, C: byGrade.C.length, D: byGrade.D.length }, signalCard: card, signalCards: tfCards.length ? tfCards : card ? [card] : [] }
      };
    }
    case "validate_setup": {
      const tf = str2("timeframe") || "1h";
      const c = await analyzeSymbol(str2("symbol"), { timeframe: tf, includeSentiment: false });
      const setup = str2("setup");
      const val = c?.validation?.filter((v) => v && v.setupId === setup) ?? c?.validation ?? [];
      return { summary: `${str2("symbol")} ${tf}: ${setup} — ${val.length ? val.map((v) => JSON.stringify(v)).join(" | ").slice(0, 600) : "no statistics available"}`, data: { validation: val, candidate: c ? compact(c) : null } };
    }
    case "get_news_sentiment": {
      const s = await getSentiment(str2("symbol"));
      return { summary: `${str2("symbol")} sentiment ${s.score >= 0 ? "+" : ""}${s.score.toFixed(2)} (${s.label}) from ${s.news.length} headlines · ${s.news.slice(0, 3).map((n) => n.title).join(" | ")}`, data: s, meta: { score: s.score, label: s.label, news: s.news.length } };
    }
    case "web_search": {
      const hits = await webSearch2(env, str2("query"), Math.min(num2("num", 8), 10));
      return { summary: `${hits.length} results for "${str2("query")}"${hits.length ? ` · ${hits.slice(0, 2).map((h) => h.title).join(" | ")}` : ""}`, data: hits, meta: { count: hits.length, query: str2("query"), sources: hits.map((h) => ({ title: h.title, url: h.url, source: h.source ?? null })) } };
    }
    case "get_economic_calendar": {
      const cal = await fetchEconomicCalendar();
      return { summary: `${cal.length} events`, data: cal.slice(0, 40) };
    }
    case "get_fear_greed": {
      const fg = await fetchFearGreed();
      return { summary: fg ? `Fear & Greed ${fg.value} (${fg.label})` : "Fear & Greed unavailable", data: fg };
    }
    case "verify_price": {
      const v = await verifyPrice(str2("symbol"));
      return { summary: `${str2("symbol")} verification: ${v.status}${v.spreadPct != null ? `, spread ${(v.spreadPct * 100).toFixed(3)}%` : ""}`, data: v };
    }
    case "get_signal_performance": {
      const rows = await repo.resolvedSignals(1000);
      const stats2 = computeSignalStats(rows, await repo.countOpenSignals());
      return { summary: summarizeStats(stats2), data: stats2 };
    }
    case "verify_signals": {
      const r = await evaluateOpenSignals(repo, HISTORY_LOADER, { maxSignals: 80 });
      const rows = await repo.resolvedSignals(1000);
      const stats2 = computeSignalStats(rows, await repo.countOpenSignals());
      return { summary: `Checked ${r.checked}, resolved ${r.resolved} (${r.wins} wins / ${r.losses} losses / ${r.expired} time exits). ${summarizeStats(stats2)}`, data: { evaluation: r, stats: stats2 }, meta: { ...r } };
    }
    case "get_open_signals": {
      const now = Date.now();
      const open = (await repo.listSignals({ limit: 40, status: "open" })).filter((s) => s.direction !== "neutral");
      const live = open.map((s) => ({ id: s.id, symbol: s.symbol, timeframe: s.timeframe, direction: s.direction, grade: s.grade, strength: s.strength, entry: s.entry, stopLoss: s.stopLoss, takeProfit: s.takeProfit, edgeR: s.edgeR, window: s.tradePlan ? describeTradePlan(s.tradePlan, now) : null, windowStatus: s.tradePlan ? tradePlanStatus(s.tradePlan, now) : null, createdAt: new Date(s.createdAt).toISOString() }));
      return { summary: `${open.length} open signal(s), ${live.filter((s) => s.windowStatus === "open" || s.windowStatus === "pending").length} inside their entry window`, data: { signals: live } };
    }
    case "get_portfolio": {
      const accounts = await repo.listAccounts();
      const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter((s) => s !== null);
      const ks = await repo.getSetting("kill_switch", { engaged: false });
      return { summary: `${accounts.length} paper account(s), NAV ${snaps.reduce((a, s) => a + s.nav, 0).toFixed(2)} · kill switch ${ks.engaged ? "ENGAGED" : "off"}`, data: { accounts: snaps, killSwitch: ks } };
    }
    case "place_paper_order": {
      const ks = await repo.getSetting("kill_switch", { engaged: false });
      if (ks.engaged)
        return { summary: "Kill switch is engaged — order blocked", data: { ok: false, error: "kill switch engaged" } };
      let accountId = str2("accountId");
      if (!accountId)
        accountId = (await repo.listAccounts())[0]?.id ?? "";
      if (!accountId)
        accountId = (await repo.createAccount({ name: "Paper Account", baseCurrency: "USD", startingCash: 1e5 })).id;
      const r = await placePaperOrder(repo, { accountId, symbol: str2("symbol"), side: str2("side"), type: str2("type") === "limit" ? "limit" : "market", qty: num2("qty", 0), limitPrice: opt("limitPrice"), note: str2("note") || "agent", source: "agent" });
      const snap = r.ok ? await getAccountSnapshot(repo, accountId).catch(() => null) : null;
      return { summary: r.message, data: { ...r, account: snap }, meta: { ok: r.ok, order: r.ok ? { side: str2("side"), symbol: str2("symbol"), qty: num2("qty", 0), fill: r.fill ?? null, accountId } : null, paperChanged: r.ok } };
    }
    case "list_connections": {
      const conns = await repo.listConnections();
      const ks = await repo.getSetting("kill_switch", { engaged: false });
      return { summary: `${conns.length} connection(s) · kill switch ${ks.engaged ? "ENGAGED" : "off"}`, data: { connections: conns.map((c) => ({ id: c.id, brokerId: c.brokerId, name: c.name, environment: c.environment, status: c.status, mandate: JSON.parse(c.mandate) })), killSwitch: ks, brokers: BROKERS.map((b) => ({ id: b.id, name: b.name, fields: b.fields })) } };
    }
    case "create_signal_task": {
      const symbols = (Array.isArray(args.symbols) ? args.symbols : []).map(String).slice(0, 8);
      const t = await repo.createTask({ name: str2("name") || `${symbols.join(", ")} every ${num2("intervalMin", 60)}m`, symbols, timeframe: str2("timeframe") || "1h", intervalMin: Math.max(5, num2("intervalMin", 60)), minStrength: num2("minStrength", 60) });
      return { summary: `Task ${t.id} created: ${symbols.join(", ")} ${t.timeframe} every ${t.intervalMin} min`, data: t };
    }
    case "remember": {
      const content = str2("content").trim().slice(0, 400);
      if (!content)
        return { summary: "Nothing to remember (empty content)", data: { ok: false } };
      const kinds = ["preference", "position", "watchlist", "insight"];
      const kind = kinds.includes(str2("kind")) ? str2("kind") : "note";
      const entities = [...new Set((Array.isArray(args.entities) ? args.entities.map(String) : []).map(normalizeEntity).filter(Boolean))];
      const existing = await repo.listMemories();
      const stale = kind === "position" ? existing.filter((m) => m.kind === "position" && m.entities.some((e) => entities.includes(e))) : [];
      for (const m of stale)
        await repo.deleteMemory(m.id);
      const row = await repo.insertMemory({ kind, content, entities, source: "chat" });
      return { summary: `Remembered (${row.kind}): ${content}${stale.length ? ` — replaced ${stale.length} outdated position fact(s)` : ""}`, data: { ok: true, memory: row }, meta: { memoryChanged: true } };
    }
    case "recall": {
      const all = await repo.listMemories();
      const hits = recall(all, str2("query"), 20);
      await repo.touchMemory(hits.map((m) => m.id)).catch(() => {
        return;
      });
      return { summary: `${all.length} fact(s) stored, ${hits.length} relevant to "${str2("query") || "all"}"`, data: { total: all.length, memories: hits.map((m) => ({ kind: m.kind, content: m.content, entities: m.entities, pinned: m.pinned, createdAt: new Date(m.createdAt).toISOString() })) } };
    }
    case "forget": {
      const q = str2("query").trim();
      const tokens2 = q.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
      const all = await repo.listMemories();
      const hits = all.filter((m) => {
        const text = `${m.content} ${m.entities.join(" ")}`.toLowerCase();
        return tokens2.some((t) => text.includes(t)) || tokens2.length === 1 && m.entities.includes(normalizeEntity(tokens2[0]));
      });
      for (const m of hits)
        await repo.deleteMemory(m.id);
      return { summary: hits.length ? `Forgot ${hits.length} fact(s): ${hits.map((m) => m.content.slice(0, 60)).join("; ")}` : `Nothing stored matches "${q}"`, data: { removed: hits.length }, meta: { memoryChanged: true } };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}
var STRATEGY_IDS = Object.keys(STRATEGY_INFO);

// apps/worker/src/vision.ts
init_detect();
var MAX_IMAGE_BYTES = 10 * 1024 * 1024;
var IMAGE_PROMPT = `You read trading screenshots for a trading agent. Extract ONLY what is visible; never guess and never complete a missing value.
Classify the image: "positions" (a list of open positions), "chart" (a price chart), "portfolio" (account or portfolio overview), "order" (order ticket, pending orders or order history), "other", or "unreadable".
Return ONLY JSON in exactly this shape:
{
 "kind": "positions | chart | portfolio | order | other | unreadable",
 "summary": "one or two sentences saying what the screen shows, including the numbers that matter",
 "instrument": "the symbol on a chart or single-instrument screen, otherwise null",
 "timeframe": "the chart timeframe as 1m, 5m, 15m, 30m, 1h, 4h or 1d, otherwise null",
 "trend": "uptrend, downtrend, range, breakout, reversal, or null",
 "positions": [{"symbol": "as printed", "qty": number or null, "avgPrice": number or null, "lastPrice": number or null, "pnl": number or null, "pnlPct": number or null}],
 "levels": [{"price": number or null, "type": "support, resistance, stop, target or entry"}],
 "totals": {"balance": number or null, "equity": number or null, "floatingPnl": number or null},
 "unreadable": ["anything cut off or illegible"]
}
Write numbers as plain numbers without thousands separators (61200.5, not 61,200.50), percentages without the % sign (3.25, not +3.25%), losses as negative numbers, and null for anything that is not visible. "positions", "levels" and "unreadable" are [] when the image shows none.`;
function readNumber(v) {
  if (v == null)
    return null;
  if (typeof v === "number")
    return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s)
    return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[,_\s]/g, "").replace(/^\+(?=[\d.])/, "");
  s = s.replace(/[^0-9.\-+eE].*$/, "");
  if (!s || !/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(s))
    return null;
  const n = Number(s);
  if (!Number.isFinite(n))
    return null;
  return negative ? -Math.abs(n) : n;
}
function readQty(v) {
  if (v == null)
    return { qty: null, qtyText: null };
  const text = String(v).trim();
  const n = typeof v === "number" ? v : readNumber(text.split(/\s+/)[0]);
  return { qty: n != null && n > 0 ? n : null, qtyText: text || null };
}
function parseImageAnswer(text) {
  const empty = { kind: "other", summary: "Image attached.", instrument: null, timeframe: null, trend: null, positions: [], levels: [], totals: { balance: null, equity: null, floatingPnl: null }, unreadable: [] };
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start < 0)
    return { ...empty, summary: cleaned.slice(0, 600) || empty.summary };
  const end = cleaned.lastIndexOf("}");
  let v;
  try {
    v = JSON.parse(end > start ? cleaned.slice(start, end + 1) : cleaned.slice(start));
  } catch {
    return { ...empty, summary: cleaned.slice(0, 600) || empty.summary };
  }
  const kinds = ["positions", "chart", "portfolio", "order", "other", "unreadable"];
  const kind = kinds.includes(v.kind) ? v.kind : "other";
  const positions = (Array.isArray(v.positions) ? v.positions : []).map((p) => {
    const raw2 = String(p?.symbol ?? "").trim();
    if (!raw2)
      return null;
    const canonical = canonicalSymbol(raw2);
    const { qty, qtyText } = readQty(p?.qty);
    return { raw: raw2, symbol: canonical, qtyText, qty, avgPrice: readNumber(p?.avgPrice), lastPrice: readNumber(p?.lastPrice), pnl: readNumber(p?.pnl), pnlPct: readNumber(p?.pnlPct), live: null, liveError: null };
  }).filter((p) => p !== null);
  const totalsRaw = v.totals ?? {};
  return {
    kind,
    summary: typeof v.summary === "string" && v.summary.trim() ? v.summary.trim().slice(0, 600) : empty.summary,
    instrument: v.instrument ? String(v.instrument).slice(0, 40) : null,
    timeframe: normaliseTimeframe(v.timeframe),
    trend: v.trend ? String(v.trend).slice(0, 30) : null,
    positions,
    levels: (Array.isArray(v.levels) ? v.levels : []).map((l) => ({ price: readNumber(l?.price), type: String(l?.type ?? "level").slice(0, 30) })).filter((l) => l.price != null).slice(0, 8),
    totals: { balance: readNumber(totalsRaw.balance), equity: readNumber(totalsRaw.equity), floatingPnl: readNumber(totalsRaw.floatingPnl) },
    unreadable: Array.isArray(v.unreadable) ? v.unreadable.map(String).slice(0, 8) : []
  };
}
function canonicalSymbol(raw2) {
  const compact2 = raw2.trim();
  if (!compact2)
    return raw2;
  const upper = compact2.toUpperCase();
  const split = /^([A-Za-z]{3})[\s/._-]([A-Za-z]{3,5})$/.exec(compact2);
  const forms = split ? [`${split[1]}${split[2]}`, `${split[1]}-${split[2]}`, compact2] : [compact2];
  for (const form of forms) {
    try {
      const d = detectMarket(form);
      const recognised = d.market !== "us" || d.canonical.toUpperCase() === form.toUpperCase();
      if (d?.canonical && d.market !== "global" && recognised)
        return d.canonical;
    } catch {}
  }
  return upper;
}
function normaliseTimeframe(v) {
  if (v == null)
    return null;
  const s = String(v).trim().toLowerCase();
  if (!s)
    return null;
  const m = /^(\d+)\s*(m|h|d|w)$/.exec(s) ?? (s.length === 1 ? ["", "1", s] : null);
  if (!m)
    return null;
  const tf = `${m[1] || "1"}${m[2]}`;
  return tf in TF_PARAMS ? tf : null;
}
function imageFromDataUrl(dataUrl) {
  if (typeof dataUrl !== "string")
    return { error: "image data missing" };
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif))(?:;[^,;]+)*;base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!m)
    return { error: "unsupported image: use PNG, JPEG, WebP, or GIF" };
  const rawMime = m[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const b64 = m[2].replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(b64))
    return { error: "invalid image encoding" };
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const size = Math.floor(b64.length * 3 / 4) - pad;
  if (size > MAX_IMAGE_BYTES)
    return { error: "image too large (10 MB maximum)" };
  if (size < 64)
    return { error: "image data is empty" };
  return { dataUrl: `data:${mime};base64,${b64}`, mime, size };
}
async function analyzeAttachment(dataUrl, env, options = {}) {
  const now = options.now ?? new Date;
  let base;
  try {
    base = parseImageAnswer(await analyzeImage(env, dataUrl, IMAGE_PROMPT));
  } catch (e) {
    return { kind: "other", summary: "Pre-extraction unavailable; inspect the attached image directly.", instrument: null, timeframe: null, trend: null, positions: [], levels: [], totals: { balance: null, equity: null, floatingPnl: null }, unreadable: [e instanceof Error ? e.message : "vision pre-read unavailable"] };
  }
  if (base.positions.length) {
    await Promise.all(base.positions.map(async (p) => {
      try {
        const q = await getQuote(p.symbol, { fresh: true });
        const isFxLot = (p.qtyText && /lot/i.test(p.qtyText)) || (detectMarket(p.symbol).market === "forex" && p.qty != null && p.qty <= 50);
        const effUnits = p.qty != null ? (isFxLot ? p.qty * 100000 : p.qty) : null;
        const pnlVsAvg = p.avgPrice != null && effUnits != null ? (q.price - p.avgPrice) * effUnits : null;
        const pnlPctVsAvg = p.avgPrice ? (q.price - p.avgPrice) / p.avgPrice * 100 : null;
        p.live = { price: q.price, source: q.source, lagSec: q.lagSec ?? null, pnlVsAvg, pnlPctVsAvg };
      } catch (e) {
        p.liveError = e instanceof Error ? e.message : "no quote";
      }
    }));
  }
  const chartSymbol = base.instrument ? canonicalSymbol(base.instrument) : null;
  if (base.kind === "chart" && chartSymbol && options.withEngine !== false) {
    const timeframe = base.timeframe ?? "1h";
    const chart2 = { symbol: chartSymbol, timeframe, price: null, priceError: null, engine: null, engineError: null };
    const [quote, cand] = await Promise.all([
      getQuote(chartSymbol, { fresh: true }).then((q) => ({ price: q.price, error: null }), (e) => ({ price: null, error: e instanceof Error ? e.message : "no quote" })),
      analyzeSymbol(chartSymbol, { timeframe, now }).catch((e) => ({ error: e instanceof Error ? e.message : "analysis failed" }))
    ]);
    chart2.price = quote.price;
    chart2.priceError = quote.error;
    if (cand && "error" in cand)
      chart2.engineError = cand.error;
    else if (cand)
      chart2.engine = engineView(cand, now.getTime());
    base.chart = chart2;
  }
  return base;
}
function engineView(c, now) {
  return {
    direction: c.direction,
    strength: c.strength,
    grade: c.grade,
    setupLabel: c.setupLabel,
    entry: c.entry,
    stopLoss: c.stopLoss,
    takeProfit: c.takeProfit,
    edgeR: c.edgeR,
    prob: c.prob,
    rationale: c.rationale,
    blockedBy: c.dataQuality?.blockedBy ?? null,
    entryWindow: c.tradePlan ? describeTradePlan(c.tradePlan, now) : null,
    windowStatus: c.tradePlan ? tradePlanStatus(c.tradePlan, now) : null
  };
}
var num2 = (v, d = 2) => v == null || !Number.isFinite(v) ? "n/a" : v.toFixed(d);
var signed2 = (v, d = 2, suffix = "") => v == null || !Number.isFinite(v) ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;
function positionFacts(a, date) {
  return a.positions.filter((p) => p.qty != null && p.avgPrice != null).map((p) => {
    const entity = normalizeEntity(p.symbol);
    const unit = p.qtyText && /lot/i.test(p.qtyText) ? ` lots` : "";
    return { kind: "position", content: `Holds ${p.qty}${unit} ${p.symbol} at an average price of ${p.avgPrice}${p.live ? `, live price ${p.live.price}` : ""} (from a positions screenshot attached on ${date})`, entities: [entity] };
  });
}
function formatImageForAgent(a, index, name, opts = {}) {
  const includeSignalEngine = Boolean(opts.includeSignalEngine);
  const lines = [`### Attached image ${index}: ${name}`, `Type: ${a.kind}. ${a.summary}`];
  if (a.instrument)
    lines.push(`Instrument shown: ${a.instrument}${a.timeframe ? ` on the ${a.timeframe} chart` : ""}${a.trend ? `, trend read from the chart: ${a.trend}` : ""}.`);
  for (const p of a.positions) {
    let line = `- ${p.raw} (resolved to ${p.symbol}): quantity ${p.qtyText ?? "not legible"}`;
    if (p.avgPrice != null)
      line += `, average price ${p.avgPrice}`;
    if (p.lastPrice != null)
      line += `, last price on the image ${p.lastPrice}`;
    if (p.pnl != null)
      line += `, P&L shown ${signed2(p.pnl)}${p.pnlPct != null ? ` (${signed2(p.pnlPct)}%)` : ""}`;
    if (p.live) {
      line += `. Live price now ${p.live.price} from ${p.live.source}`;
      if (p.live.pnlVsAvg != null)
        line += ` -> P&L against the stated average ${signed2(p.live.pnlVsAvg)} (${signed2(p.live.pnlPctVsAvg)}%)`;
    } else if (p.liveError)
      line += `. No live quote available (${p.liveError})`;
    lines.push(line);
  }
  if (a.levels.length)
    lines.push(`Levels drawn or labelled on the chart: ${a.levels.map((l) => `${l.type} ${l.price}`).join(", ")}.`);
  const t = a.totals;
  if (t.balance != null || t.equity != null || t.floatingPnl != null)
    lines.push(`Account totals shown: balance ${num2(t.balance)}, equity ${num2(t.equity)}, floating P&L ${signed2(t.floatingPnl)}.`);
  const c = a.chart;
  if (c) {
    lines.push(`Live check of the chart's instrument ${c.symbol}: ${c.price != null ? `price ${c.price} now` : `no live quote (${c.priceError})`}.`);
    if (includeSignalEngine) {
      if (c.engine) {
        const e = c.engine;
        lines.push(e.direction === "neutral" ? `Signal engine on ${c.symbol} ${c.timeframe} right now: no tradeable setup${e.blockedBy ? ` (${e.blockedBy})` : ""}. ${e.rationale}` : `Signal engine on ${c.symbol} ${c.timeframe} right now: ${e.direction.toUpperCase()}, grade ${e.grade}, strength ${e.strength}/100, ${e.setupLabel}, entry ${e.entry}, stop ${e.stopLoss}, target ${e.takeProfit}, expectancy ${signed2(e.edgeR, 2, "R")}, win probability ${e.prob != null ? `${Math.round(e.prob * 100)}%` : "n/a"}. ${e.entryWindow ?? ""}`);
      } else
        lines.push(`Signal engine could not analyse ${c.symbol}: ${c.engineError}`);
    }
  }
  if (a.unreadable.length)
    lines.push(`Not legible in the image: ${a.unreadable.join("; ")}.`);
  return lines.join(`
`);
}

// apps/worker/src/context-line.ts
var SCREEN_LABEL = {
  agent: "the chat",
  market: "the chart screen",
  signals: "the signals screen",
  paper: "the paper-trading screen",
  portfolio: "the portfolio screen",
  quant: "the backtest screen",
  connections: "the broker connections screen",
  settings: "the settings screen"
};
function appContextLine(ctx) {
  const view = typeof ctx.view === "string" ? ctx.view.trim().slice(0, 40) : "";
  const symbol = typeof ctx.symbol === "string" ? ctx.symbol.trim().toUpperCase().slice(0, 24) : "";
  const timeframe = typeof ctx.timeframe === "string" ? ctx.timeframe.trim().slice(0, 8) : "";
  if (!view && !symbol)
    return null;
  const screen = SCREEN_LABEL[view] ?? (view ? `the ${view} screen` : "the app");
  const open = symbol ? `${symbol}${timeframe ? ` on the ${timeframe} chart` : ""} open in ${screen}` : `${screen} open`;
  return ["## Where the user is in the app", `The user has ${open}.`, ...symbol ? ['"This", "it", "this chart" and "this trade" refer to that instrument unless the message clearly names another one.'] : []].join(`
`);
}

// src/lib/trading/live.ts
async function jsonFetch(url, headers, timeoutMs = 12000) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  return { status: res.status, body: await res.text() };
}
async function hmacSha256(secret, message, encoding = "hex") {
  const enc2 = new TextEncoder;
  const key = await crypto.subtle.importKey("raw", enc2.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc2.encode(message)));
  if (encoding === "base64")
    return btoa(String.fromCharCode(...sig));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function testBrokerConnection(brokerId, environment, creds) {
  const broker = getBroker(brokerId);
  if (!broker)
    return { ok: false, message: `Unknown broker ${brokerId}` };
  const missing = broker.fields.filter((f) => !creds[f.key]?.trim()).map((f) => f.label);
  if (missing.length)
    return { ok: false, message: `Missing credentials: ${missing.join(", ")}` };
  if (broker.testMode === "validate" || !broker.rest) {
    return validateOnly(broker, creds);
  }
  const base = environment === "paper" ? broker.rest.paperBase ?? broker.rest.liveBase : broker.rest.liveBase;
  const url = `${base}${broker.rest.path}`;
  try {
    switch (broker.rest.authStyle) {
      case "alpaca": {
        const { status, body } = await jsonFetch(url, {
          "APCA-API-KEY-ID": creds.key_id,
          "APCA-API-SECRET-KEY": creds.secret_key
        });
        if (status === 200) {
          const acct = JSON.parse(body);
          return {
            ok: true,
            message: `Connected to Alpaca ${environment} account ${acct.account_number ?? ""}`.trim(),
            accountInfo: {
              equity: parseFloat(acct.equity),
              cash: parseFloat(acct.cash),
              buyingPower: parseFloat(acct.buying_power),
              currency: acct.currency,
              account: acct.account_number
            }
          };
        }
        return { ok: false, message: `Alpaca rejected the credentials (HTTP ${status})` };
      }
      case "binance-hmac": {
        const recvWindow = 1e4;
        const timestamp = Date.now();
        const query = `timestamp=${timestamp}&recvWindow=${recvWindow}`;
        const signature = await hmacSha256(creds.api_secret, query);
        const { status, body } = await jsonFetch(`${url}?${query}&signature=${signature}`, {
          "X-MBX-APIKEY": creds.api_key
        });
        if (status === 200) {
          const acct = JSON.parse(body);
          const balances = (acct.balances ?? []).filter((b) => parseFloat(b.free) + parseFloat(b.locked) > 0);
          return {
            ok: true,
            message: `Connected to Binance — ${balances.length} funded assets`,
            accountInfo: { account: "spot", cash: balances.find((b) => b.asset === "USDT")?.free ? parseFloat(balances.find((b) => b.asset === "USDT").free) : undefined }
          };
        }
        if (status === 401)
          return { ok: false, message: "Binance rejected the API key (HTTP 401)" };
        return { ok: false, message: `Binance API error (HTTP ${status}): ${body.slice(0, 140)}` };
      }
      case "okx-hmac": {
        const timestamp = new Date().toISOString();
        const sign = await hmacSha256(creds.api_secret, `${timestamp}GET${broker.rest.path}`, "base64");
        const { status, body } = await jsonFetch(url, {
          "OK-ACCESS-KEY": creds.api_key,
          "OK-ACCESS-SIGN": sign,
          "OK-ACCESS-TIMESTAMP": timestamp,
          "OK-ACCESS-PASSPHRASE": creds.passphrase
        });
        if (status === 200) {
          const resp = JSON.parse(body);
          if (resp.code === "0") {
            const details = resp.data?.[0];
            return {
              ok: true,
              message: `Connected to OKX — ${details?.totalEq ? `$${parseFloat(details.totalEq).toFixed(2)} equity` : "account reachable"}`,
              accountInfo: { equity: details?.totalEq ? parseFloat(details.totalEq) : undefined, account: "spot" }
            };
          }
          return { ok: false, message: `OKX error ${resp.code}: ${resp.msg ?? ""}`.slice(0, 160) };
        }
        return { ok: false, message: `OKX API error (HTTP ${status})` };
      }
      case "header-bearer": {
        const token = creds.access_token ?? creds.api_key;
        const { status, body } = await jsonFetch(url, { Authorization: `Bearer ${token}` });
        if (status === 200) {
          const info = JSON.parse(body);
          return {
            ok: true,
            message: `Connected to ${broker.name}`,
            accountInfo: {
              equity: info.equity ?? info.netAssetValue ?? info.equityValue,
              currency: info.currency,
              account: info.account ?? info.id
            }
          };
        }
        return { ok: false, message: `${broker.name} rejected the token (HTTP ${status})` };
      }
      default:
        return validateOnly(broker, creds);
    }
  } catch (err) {
    return { ok: false, message: `Connection failed: ${err instanceof Error ? err.message : "network error"}` };
  }
}
function validateOnly(broker, creds) {
  const key = creds.api_key ?? creds.access_token ?? creds.app_key ?? "";
  const looksLikeKey = /^[A-Za-z0-9_\-]{8,}$/.test(key) || Object.keys(creds).length >= 2;
  return {
    ok: looksLikeKey,
    message: looksLikeKey ? `Credential format validated. ${broker.notes}` : "Credentials look malformed."
  };
}

// src/lib/trading/vault.ts
var keyCache = null;
function vaultKeyMaterial() {
  const g = globalThis;
  const raw2 = g.VAULT_KEY ?? g.process?.env?.VAULT_KEY;
  return (raw2 ?? "").trim();
}
function b64decode(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0;i < bin.length; i++)
    out[i] = bin.charCodeAt(i);
  return out;
}
function b64encode(bytes) {
  let bin = "";
  for (let i = 0;i < bytes.length; i++)
    bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
async function getKey() {
  const material = vaultKeyMaterial();
  if (!material)
    throw new Error("VAULT_KEY is not configured");
  if (keyCache && keyCache.material === material)
    return keyCache.key;
  const bytes = /^[0-9a-f]{64}$/i.test(material) ? Uint8Array.from(material.match(/.{2}/g).map((h) => parseInt(h, 16))) : b64decode(material);
  if (bytes.length !== 32)
    throw new Error("VAULT_KEY must be 32 bytes (base64 or 64 hex chars)");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  keyCache = { material, key };
  return key;
}
function vaultReady() {
  return vaultKeyMaterial().length > 0;
}
async function encryptValue(plain) {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
  return `v1:${b64encode(iv)}:${b64encode(cipher)}`;
}
async function decryptValue(stored) {
  try {
    const [version, ivB64, dataB64] = stored.split(":");
    if (version !== "v1")
      return stored;
    const key = await getKey();
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64decode(ivB64) }, key, b64decode(dataB64));
    return new TextDecoder().decode(plain);
  } catch {
    return "";
  }
}
async function encryptCredentials(creds) {
  const out = {};
  for (const [k, v] of Object.entries(creds)) {
    if (v)
      out[k] = await encryptValue(v);
  }
  return JSON.stringify(out);
}
async function decryptCredentials(stored) {
  try {
    const parsed = JSON.parse(stored);
    const entries = await Promise.all(Object.entries(parsed).map(async ([k, v]) => [k, await decryptValue(v)]));
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}
async function maskCredentials(stored) {
  const creds = await decryptCredentials(stored);
  const out = {};
  for (const [k, v] of Object.entries(creds)) {
    out[k] = v ? `${v.slice(0, 3)}${"*".repeat(Math.max(v.length - 5, 2))}${v.slice(-2)}` : "";
  }
  return out;
}

// apps/worker/src/index.ts
init_detect();
var app = new Hono3;
app.onError((err, c) => {
  console.error("[api]", c.req.method, c.req.path, err instanceof Error ? err.stack ?? err.message : err);
  return c.json({ error: err instanceof Error ? err.message : "server error" }, 500);
});
var BOOTED_AT = Date.now();
var BOOT_ID = crypto.randomUUID().slice(0, 8);
var iso = (ms) => ms == null ? null : new Date(ms).toISOString();
function assignGlobals(env) {
  const g = globalThis;
  if (env.VAULT_KEY)
    g.VAULT_KEY = env.VAULT_KEY;
  const pe = globalThis.process?.env;
  if (pe && env.VAULT_KEY) {
    pe.VAULT_KEY = env.VAULT_KEY;
  }
}
var chainsAtByUser = new Map;
async function ensureChains(repo) {
  const key = repo.userId ?? "__global__";
  const last = chainsAtByUser.get(key) ?? 0;
  if (Date.now() - last < 60000)
    return;
  chainsAtByUser.set(key, Date.now());
  try {
    setChainOverrides(await repo.getSetting("market_data_order", {}));
  } catch {}
}
async function initLib(env, repo) {
  assignGlobals(env);
  setPooledStatsProvider((m, tf) => repo.loadPooledStats(m, tf));
  setCalendarCache(() => repo.kvGet("economic_calendar"), (events) => repo.kvSet("economic_calendar", events, CALENDAR_TTL));
  await ensureChains(repo);
}
async function body(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}
var HISTORY_LOADER2 = (symbol, o) => getHistory(symbol, { interval: o.interval, bars: o.bars, fresh: true });
async function runTaskNow(repo, taskId) {
  const task = await repo.getTask(taskId);
  if (!task)
    return { signals: 0, notified: 0, error: "task not found" };
  await ensureChains(repo);
  let signals = 0;
  let notified = 0;
  let lastError;
  for (const symbol of task.symbols) {
    try {
      const cand = await analyzeSymbol(symbol, { timeframe: task.timeframe });
      if (!cand)
        continue;
      signals++;
      if (cand.direction !== "neutral" && cand.strength >= task.minStrength) {
        const saved = await repo.insertSignal({ cand, source: "task", taskId });
        if (saved.duplicate)
          continue;
        const timing = cand.tradePlan ? ` ${describeTradePlan(cand.tradePlan, Date.now())}` : "";
        await repo.createNotification({
          type: "signal",
          title: `${cand.direction === "buy" ? "\uD83D\uDFE2 BUY" : "\uD83D\uDD34 SELL"} ${cand.symbol} · ${cand.grade} · ${cand.strength}/100`,
          body: `${cand.timeframe} ${cand.timeHorizon} — entry ${cand.entry}, SL ${cand.stopLoss}, TP ${cand.takeProfit} (R:R ${cand.riskReward}).${timing} ${cand.sentimentSummary}`,
          refId: saved.id
        });
        notified++;
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : "scan failed";
    }
  }
  return { signals, notified, error: lastError };
}
var originWarnAt = new Map;
app.use("/api/*", async (c, next) => {
  const url = new URL(c.req.url);
  const origin = c.req.header("Origin");
  const proto = c.req.header("X-Forwarded-Proto") ?? url.protocol.replace(":", "");
  const host = c.req.header("X-Forwarded-Host") ?? c.req.header("Host") ?? url.host;
  const hostname = (h) => h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.replace(/:\d+$/, "");
  let originHost = null;
  if (origin && origin !== "null") {
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
  }
  const sameOrigin = !origin || originHost !== null && (originHost === host || !host.includes(":") && hostname(originHost) === hostname(host));
  const list = (c.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const allowed = sameOrigin || list.includes(origin) || list.includes("*");
  const crossOrigin = allowed && !sameOrigin;
  c.set("crossOrigin", crossOrigin);
  c.set("secure", crossOrigin || proto === "https");
  if (crossOrigin) {
    c.header("Access-Control-Allow-Origin", origin, { append: true });
    c.header("Access-Control-Allow-Credentials", "true", { append: true });
    c.header("Access-Control-Allow-Headers", "Content-Type, Authorization", { append: true });
    c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS", { append: true });
    c.header("Vary", "Origin", { append: true });
  }
  if (c.req.method === "OPTIONS")
    return c.body(null, 204);
  if (origin && !allowed && c.req.method !== "GET" && c.req.method !== "HEAD") {
    const now = Date.now();
    if (now - (originWarnAt.get(origin) ?? 0) > 600000) {
      originWarnAt.set(origin, now);
      console.warn(`[origin] ${c.req.method} ${url.pathname} with Origin ${origin} against Host ${host} — allowed (not refused); list it in ALLOWED_ORIGINS only if this keeps happening and is expected`);
    }
  }
  const path = url.pathname;
  const pub = path === "/api" || path === "/api/auth/login" || path === "/api/auth/me" || path === "/api/ping";
  if (c.env.DB instanceof PostgresD1Shim && !c.env.DB.ready && path !== "/api/ping") {
    try {
      await c.env.DB.ensureReady();
    } catch {
      return c.json({ error: "Database connection unavailable. Check DATABASE_URL configuration." }, 503);
    }
  }
  const user = await getSessionUser(c.env.DB, parseCookie(c.req.header("Cookie"), "vt_session"));
  c.set("user", user);
  const repo = createRepo(c.env.DB, user?.id ?? null);
  c.set("repo", repo);
  await initLib(c.env, repo);
  if (!pub && !user)
    return c.json({ error: "unauthorized" }, 401);
  await next();
});
app.get("/api", (c) => c.json({ ok: true, service: "vibe-trading-api", time: new Date().toISOString(), vault: vaultReady(), db: c.env.DB.engine ?? "sqlite" }));
app.get("/api/ping", (c) => c.json({ ok: true, now: Date.now(), uptimeSec: Math.round((Date.now() - BOOTED_AT) / 1000), bootId: BOOT_ID, db: c.env.DB.engine ?? "sqlite", dbReady: c.env.DB instanceof PostgresD1Shim ? c.env.DB.ready : true }));
app.get("/api/auth/me", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first().catch(() => ({ n: 0 }));
  const user = c.get("user");
  return c.json({ authenticated: !!user, firstRun: Number(row?.n ?? 0) === 0, hasAccount: Number(row?.n ?? 0) > 0, userId: user?.id ?? null, username: user?.username ?? null, isOwner: user?.isOwner ?? false });
});
app.post("/api/auth/login", async (c) => {
  const { username, password, register } = await body(c);
  const u = (username ?? "").trim();
  const p = password ?? "";
  if (!u || !p)
    return c.json({ error: "username and password required" }, 400);
  const db = c.env.DB;
  const count = Number((await db.prepare("SELECT COUNT(*) AS n FROM users").first())?.n ?? 0);
  if (register || count === 0) {
    if (p.length < 4)
      return c.json({ error: "password must be at least 4 characters" }, 400);
    const existing = await db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").bind(u).first();
    if (existing)
      return c.json({ error: "username already exists" }, 409);
    const id = crypto.randomUUID();
    await db.prepare("INSERT INTO users (id, username, password_hash, is_owner, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, u, await hashPassword(p), count === 0 ? 1 : 0, Date.now()).run();
    if (count === 0) {
      await assignUnownedDataToUser(db, id);
    }
    const token2 = await createSession(db, id);
    c.header("Set-Cookie", sessionCookie(token2, c.get("crossOrigin"), undefined, c.get("secure")));
    return c.json({ ok: true, userId: id, username: u, owner: count === 0 });
  }
  const user = await db.prepare("SELECT id, username, password_hash, is_owner FROM users WHERE LOWER(username) = LOWER(?)").bind(u).first();
  if (!user || !await verifyPassword(p, user.password_hash))
    return c.json({ error: "invalid credentials" }, 401);
  const token = await createSession(db, user.id);
  c.header("Set-Cookie", sessionCookie(token, c.get("crossOrigin"), undefined, c.get("secure")));
  return c.json({ ok: true, userId: user.id, username: user.username, owner: user.is_owner === 1 });
});
app.delete("/api/auth/me", async (c) => {
  await destroySession(c.env.DB, parseCookie(c.req.header("Cookie"), "vt_session"));
  c.header("Set-Cookie", sessionCookie(null, c.get("crossOrigin"), 0, c.get("secure")));
  return c.json({ ok: true });
});
app.get("/api/settings", async (c) => c.json({ chains: await c.get("repo").getSetting("market_data_order", {}) }));
app.put("/api/settings", async (c) => {
  const { chains } = await body(c);
  const clean = {};
  for (const [k, v] of Object.entries(chains ?? {}))
    if (Array.isArray(v) && v.every((s) => typeof s === "string"))
      clean[k] = v;
  await c.get("repo").setSetting("market_data_order", clean);
  setChainOverrides(clean);
  chainsAtByUser.set(c.get("repo").userId ?? "__global__", Date.now());
  return c.json({ ok: true, chains: clean });
});
app.get("/api/settings/kill-switch", async (c) => c.json(await c.get("repo").getSetting("kill_switch", { engaged: false, engagedAt: null })));
app.post("/api/settings/kill-switch", async (c) => {
  const { engaged } = await body(c);
  const value = engaged ? { engaged: true, engagedAt: new Date().toISOString() } : { engaged: false, engagedAt: null };
  await c.get("repo").setSetting("kill_switch", value);
  return c.json(value);
});
app.get("/api/signals/stats", async (c) => {
  const repo = c.get("repo");
  return c.json(computeSignalStats(await repo.resolvedSignals(1000), await repo.countOpenSignals()));
});
app.get("/api/market/quote", async (c) => {
  const symbol = c.req.query("symbol") ?? "";
  try {
    return c.json(await getQuote(symbol, { fresh: c.req.query("fresh") === "1" }));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "quote failed", symbol }, 502);
  }
});
app.get("/api/market/quotes", async (c) => c.json(await getQuotesBatch((c.req.query("symbols") ?? "").split(",").filter(Boolean))));
app.get("/api/market/history", async (c) => {
  const q = c.req.query();
  const opts = { interval: q.interval ?? undefined, bars: q.bars ? Math.min(Number(q.bars) || 300, 1500) : undefined, days: q.days ? Math.min(Number(q.days) || 365, 3650) : undefined, end: q.end ?? undefined };
  try {
    return c.json(await getHistory(q.symbol ?? "", opts));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "history failed" }, 502);
  }
});
app.get("/api/market/verify", async (c) => {
  try {
    return c.json(await verifyPrice(c.req.query("symbol") ?? ""));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "verify failed" }, 502);
  }
});
app.get("/api/market/sources", async (c) => c.json({ markets: gatewayStatus() }));
app.get("/api/market/macro", async (c) => {
  const [fg, cal] = await Promise.allSettled([fetchFearGreed(), fetchEconomicCalendar()]);
  return c.json({
    fearGreed: fg.status === "fulfilled" ? fg.value : null,
    calendar: cal.status === "fulfilled" ? cal.value.slice(0, 20) : [],
    fxSessions: fxSessions(new Date),
    markets: gatewayStatus()
  });
});
app.get("/api/signals/sentiment", async (c) => {
  const symbol = (c.req.query("symbol") ?? "").trim();
  if (!symbol)
    return c.json({ error: "symbol required" }, 400);
  try {
    return c.json({ sentiment: await getSentiment(symbol) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "sentiment failed" }, 502);
  }
});
app.get("/api/signals/deep", async (c) => {
  const symbol = (c.req.query("symbol") ?? "").trim();
  if (!symbol)
    return c.json({ error: "symbol required" }, 400);
  const repo = c.get("repo");
  const tz = typeof c.req.query("tz") === "string" ? c.req.query("tz") : undefined;
  const now = new Date;
  const [c15, c1, c4, cd, sent, ver] = await Promise.all([
    analyzeSymbol(symbol, { timeframe: "15m", now }).catch(() => null),
    analyzeSymbol(symbol, { timeframe: "1h", now }).catch(() => null),
    analyzeSymbol(symbol, { timeframe: "4h", now }).catch(() => null),
    analyzeSymbol(symbol, { timeframe: "1d", now }).catch(() => null),
    getSentiment(symbol).catch(() => null),
    verifyPrice(symbol).catch(() => null)
  ]);
  const analyses = [c15, c1, c4, cd].filter(Boolean);
  if (!analyses.length)
    return c.json({ error: `No market history available for ${symbol}` }, 404);
  const ranked = [...analyses].sort(gradeRankCompare);
  const byGrade = groupByGrade(ranked);
  const cards = [];
  for (const item of ranked.filter((x) => x.direction !== "neutral")) {
    const sc = await signalCard(repo, item, tz, now.getTime()).catch(() => null);
    if (sc)
      cards.push(sc);
  }
  return c.json({ symbol: ranked[0].symbol, analyses: ranked, byGrade, cards, sentiment: sent, verify: ver });
});
app.get("/api/market/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (!q)
    return c.json({ results: [] });
  const mod = await Promise.resolve().then(() => (init_search(), exports_search));
  const fn = mod.searchSymbol ?? mod.searchSymbols ?? mod.searchMarket ?? mod.search;
  const results = fn ? await fn(q, 12).catch(() => []) : [];
  return c.json({ results });
});
app.get("/api/signals/list", async (c) => {
  const repo = c.get("repo");
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
  const now = Date.now();
  const signals = (await repo.listSignals({ limit, status: c.req.query("status") ?? undefined, symbol: c.req.query("symbol") ?? undefined })).map((s) => signalForClient(s, now));
  const [resolved, open] = await Promise.all([repo.resolvedSignals(1000), repo.countOpenSignals()]);
  return c.json({ signals, stats: computeSignalStats(resolved, open) });
});
function signalForClient(s, now = Date.now()) {
  return {
    ...s,
    createdAt: iso(s.createdAt),
    createdAtMs: s.createdAt,
    analyzedAt: iso(s.analyzedAt),
    signalTs: iso(s.signalTs),
    signalTsMs: s.signalTs,
    exitTs: iso(s.exitTs),
    checkedAt: iso(s.checkedAt),
    planStatus: s.tradePlan ? tradePlanStatus(s.tradePlan, now) : null,
    planText: s.tradePlan ? describeTradePlan(s.tradePlan, now) : null
  };
}
app.post("/api/signals/scan", async (c) => {
  const b = await body(c);
  const repo = c.get("repo");
  const timeframe = b.timeframe || "1h";
  if (b.symbol) {
    let cand = null;
    let error;
    try {
      cand = await analyzeSymbol(b.symbol, { timeframe });
    } catch (e) {
      error = e instanceof Error ? e.message : "scan failed";
    }
    let saved2 = 0;
    if (cand && storable(cand)) {
      const row = await repo.insertSignal({ cand, source: "scan" }).catch(() => null);
      if (row && !row.duplicate)
        saved2++;
    }
    const card = cand && cand.direction !== "neutral" ? await signalCard(repo, cand, typeof c.req.query("tz") === "string" ? c.req.query("tz") : undefined).catch(() => null) : null;
    const byGrade = groupByGrade(cand ? [cand] : []);
    return c.json({ best: cand ? [cand] : [], all: cand ? [cand] : [], byGrade, saved: saved2, error, card });
  }
  const uni = b.universe ?? "all";
  const symbols = b.symbols?.length ? b.symbols : resolveUniverseSymbols(uni);
  const t0 = Date.now();
  const all = await scanWide(symbols, { timeframe, timeframes: b.timeframes, includeSentiment: b.includeSentiment });
  const ranked = all.filter((s) => s.direction !== "neutral" && s.strength >= (b.minStrength ?? 0)).sort(gradeRankCompare);
  const byGrade = groupByGrade(ranked);
  let saved = 0;
  for (const s of ranked.filter(storable)) {
    const row = await repo.insertSignal({ cand: s, source: "scan" }).catch(() => null);
    if (row && !row.duplicate)
      saved++;
  }
  return c.json({ all: ranked.concat(all.filter((s) => s.direction === "neutral")), best: ranked.slice(0, 24), byGrade, scanned: symbols.length, analyzed: all.length, saved, ms: Date.now() - t0 });
});
var storable = (c) => c.direction !== "neutral" && (c.grade === "A" || c.grade === "B" || c.grade === "C");
app.post("/api/signals/evaluate", async (c) => c.json(await evaluateOpenSignals(c.get("repo"), HISTORY_LOADER2, { maxSignals: 120 })));
app.delete("/api/signals", async (c) => {
  const id = c.req.query("id");
  if (id)
    await c.get("repo").deleteSignal(id);
  return c.json({ ok: true });
});
app.get("/api/signals/tasks", async (c) => c.json({ tasks: (await c.get("repo").listTasks()).map(taskForClient) }));
function taskForClient(t) {
  return { ...t, lastRunAt: iso(t.lastRunAt), nextRunAt: iso(t.nextRunAt), createdAt: iso(t.createdAt), claimedAt: iso(t.claimedAt), createdBy: "user" };
}
app.post("/api/signals/tasks", async (c) => {
  const b = await body(c);
  const symbols = (b.symbols ?? []).map(String).filter(Boolean).slice(0, 8);
  if (!symbols.length)
    return c.json({ error: "add at least one symbol" }, 400);
  const t = await c.get("repo").createTask({ name: b.name, symbols, timeframe: b.timeframe ?? "1h", intervalMin: Math.max(1, Number(b.intervalMin) || 15), minStrength: Number(b.minStrength) || 60 });
  return c.json(t);
});
app.put("/api/signals/tasks", async (c) => {
  const b = await body(c);
  const repo = c.get("repo");
  if (!b.id)
    return c.json({ error: "id required" }, 400);
  const task = await repo.getTask(b.id);
  if (!task)
    return c.json({ error: "not found" }, 404);
  if (b.action === "run") {
    const r = await runTaskNow(repo, b.id);
    await repo.finishTask(b.id, { error: r.error ?? null, nextRunAt: Date.now() + task.intervalMin * 60000 });
    c.executionCtx.waitUntil(evaluateOpenSignals(repo, HISTORY_LOADER2, { maxSignals: 80 }).catch(() => null));
    return c.json({ ...r, task: await repo.getTask(b.id) });
  }
  if (b.action === "toggle") {
    const t = await repo.updateTask(b.id, { active: !task.active });
    return c.json(t);
  }
  return c.json(await repo.updateTask(b.id, { name: b.name, symbols: b.symbols, timeframe: b.timeframe, intervalMin: b.intervalMin, minStrength: b.minStrength, active: b.active }));
});
app.delete("/api/signals/tasks", async (c) => {
  const id = c.req.query("id");
  if (id)
    await c.get("repo").deleteTask(id);
  return c.json({ ok: true });
});
app.get("/api/notifications", async (c) => {
  const notifications = await c.get("repo").listNotifications(Math.min(Number(c.req.query("limit") ?? 60) || 60, 200));
  return c.json({ notifications: notifications.map((n) => ({ ...n, createdAt: iso(n.createdAt) })), unread: notifications.filter((n) => !n.read).length });
});
app.put("/api/notifications", async (c) => {
  await c.get("repo").markNotificationsRead();
  return c.json({ ok: true });
});
app.delete("/api/notifications", async (c) => {
  await c.get("repo").deleteNotification(c.req.query("id") ?? undefined);
  return c.json({ ok: true });
});
var UI_STATUS = { untested: "unverified", verified: "connected", error: "error", disabled: "disabled", "disabled:untested": "disabled", "disabled:verified": "disabled", "disabled:error": "disabled" };
var storedStatus = (row, wanted) => {
  const previous = row.status.startsWith("disabled:") ? row.status.slice("disabled:".length) : row.status;
  if (wanted === "disabled")
    return `disabled:${previous === "disabled" ? "untested" : previous}`;
  if (wanted === "unverified")
    return row.status.startsWith("disabled:") ? previous : "untested";
  return wanted === "connected" ? "verified" : wanted === "error" ? "error" : previous;
};
async function connectionForClient(r) {
  const def = BROKERS.find((b) => b.id === r.brokerId);
  let mandate = DEFAULT_MANDATE;
  try {
    mandate = JSON.parse(r.mandate);
  } catch {}
  return {
    id: r.id,
    name: r.name,
    broker: r.brokerId,
    brokerName: def?.name ?? r.brokerId,
    environment: r.environment,
    status: UI_STATUS[r.status] ?? r.status,
    permissions: { read: def?.capabilities.includes("read") ?? false, sim: def?.capabilities.includes("sim") ?? false, live: def?.capabilities.includes("live") ?? false },
    mandate,
    credentials: await maskCredentials(r.credentials),
    lastTestedAt: iso(r.lastTestedAt),
    lastTestOk: r.lastTestedAt == null ? null : !r.status.endsWith("error"),
    lastTestMsg: r.lastTestMessage,
    snapshotAt: null,
    createdAt: iso(r.createdAt)
  };
}
app.get("/api/connections/brokers", (c) => c.json({ brokers: BROKERS, defaultMandate: DEFAULT_MANDATE }));
app.get("/api/connections", async (c) => {
  const repo = c.get("repo");
  const connections = [];
  for (const r of await repo.listConnections())
    connections.push(await connectionForClient(r));
  return c.json({ connections, killSwitch: await repo.getSetting("kill_switch", { engaged: false, engagedAt: null }), vaultReady: vaultReady() });
});
app.post("/api/connections", async (c) => {
  const b = await body(c);
  const brokerId = b.brokerId ?? b.broker ?? "";
  const broker = BROKERS.find((x) => x.id === brokerId);
  if (!broker)
    return c.json({ error: "unknown broker" }, 400);
  if (!vaultReady())
    return c.json({ error: "VAULT_KEY secret is not configured on the Worker" }, 500);
  const creds = Object.fromEntries(Object.entries(b.credentials ?? {}).filter(([, v]) => typeof v === "string" && v.trim()));
  const missing = broker.fields.filter((f) => !creds[f.key]);
  if (missing.length)
    return c.json({ error: `missing credentials: ${missing.map((m) => m.label).join(", ")}` }, 400);
  const row = await c.get("repo").createConnection({ brokerId, name: b.name?.trim() || broker.name, environment: b.environment === "live" ? "live" : "paper", credentials: await encryptCredentials(creds), mandate: JSON.stringify(b.mandate ?? DEFAULT_MANDATE) });
  return c.json({ ...await connectionForClient(row), broker });
});
app.patch("/api/connections/:id", async (c) => {
  const repo = c.get("repo");
  const b = await body(c);
  const row = await repo.getConnection(c.req.param("id"));
  if (!row)
    return c.json({ error: "not found" }, 404);
  const patch = {};
  if (b.status)
    patch.status = storedStatus(row, b.status);
  if (b.mandate !== undefined)
    patch.mandate = JSON.stringify(b.mandate);
  if (b.name)
    patch.name = b.name;
  if (b.environment)
    patch.environment = b.environment;
  if (b.credentials && Object.values(b.credentials).some((v) => v?.trim())) {
    const merged = { ...await decryptCredentials(row.credentials), ...Object.fromEntries(Object.entries(b.credentials).filter(([, v]) => v?.trim())) };
    patch.credentials = await encryptCredentials(merged);
    patch.status = "untested";
    patch.lastTestedAt = null;
    patch.lastTestMessage = null;
  }
  const updated = await repo.updateConnection(row.id, patch);
  return c.json(updated ? await connectionForClient(updated) : null);
});
app.delete("/api/connections/:id", async (c) => {
  await c.get("repo").deleteConnection(c.req.param("id"));
  return c.json({ ok: true });
});
app.post("/api/connections/:id/test", async (c) => {
  const repo = c.get("repo");
  const row = await repo.getConnection(c.req.param("id"));
  if (!row)
    return c.json({ ok: false, message: "not found" }, 404);
  const ks = await repo.getSetting("kill_switch", { engaged: false });
  if (ks.engaged)
    return c.json({ ok: false, message: "Kill switch is engaged — connection tests are blocked until it is released" }, 403);
  const result = await testBrokerConnection(row.brokerId, row.environment, await decryptCredentials(row.credentials));
  await repo.updateConnection(row.id, { status: result.ok ? "verified" : "error", lastTestedAt: Date.now(), lastTestMessage: result.message.slice(0, 300) });
  return c.json(result);
});
var DEFAULT_PAPER_ACCOUNT = { name: "Main", baseCurrency: "USD", startingCash: 1e5 };
var creatingDefaultByUser = new Map;
async function accountsWithDefault(repo) {
  const existing = await repo.listAccounts();
  if (existing.length)
    return existing;
  const key = repo.userId ?? "__anon__";
  let pendingCreate = creatingDefaultByUser.get(key);
  if (!pendingCreate) {
    pendingCreate = repo.createAccount(DEFAULT_PAPER_ACCOUNT).finally(() => {
      creatingDefaultByUser.delete(key);
    });
    creatingDefaultByUser.set(key, pendingCreate);
    pendingCreate.catch(() => {});
  }
  await pendingCreate;
  return repo.listAccounts();
}
app.get("/api/paper/accounts", async (c) => {
  const repo = c.get("repo");
  const accounts = (await Promise.all((await accountsWithDefault(repo)).map((a) => getAccountSnapshot(repo, a.id)))).filter((s) => s !== null);
  return c.json({ accounts });
});
app.post("/api/paper/accounts", async (c) => {
  const b = await body(c);
  const startingCash = Number(b.startingCash);
  if (!(startingCash > 0))
    return c.json({ error: "starting cash must be positive" }, 400);
  const row = await c.get("repo").createAccount({ name: b.name?.trim() || "Paper Account", baseCurrency: "USD", startingCash });
  return c.json({ account: await getAccountSnapshot(c.get("repo"), row.id), message: `Paper account "${row.name}" created with ${startingCash.toLocaleString("en-US")} ${row.baseCurrency}` });
});
app.get("/api/paper/accounts/:id", async (c) => {
  const repo = c.get("repo");
  const snap = await getAccountSnapshot(repo, c.req.param("id"));
  if (!snap)
    return c.json({ error: "not found" }, 404);
  return c.json({ account: snap, orders: (await repo.listOrders(c.req.param("id"))).map(orderForClient) });
});
var STABLECOINS = new Set(["USDT", "USDC", "BUSD", "FDUSD", "TUSD", "DAI"]);
function feeInUsd(o) {
  if (o.fee == null)
    return null;
  const pair = fxPair(o.symbol);
  if (pair)
    return pair.quote === "USD" ? o.fee : pair.base === "USD" && o.filledPrice ? o.fee / o.filledPrice : null;
  const quote = /-([A-Z]{3,5})$/.exec(o.symbol)?.[1];
  if (quote)
    return STABLECOINS.has(quote) ? o.fee : null;
  return detectMarket(o.symbol).market === "us" ? o.fee : null;
}
function orderForClient(o) {
  return { ...o, feeUsd: feeInUsd(o), createdAt: iso(o.createdAt), filledAt: iso(o.filledAt) };
}
app.delete("/api/paper/accounts/:id", async (c) => {
  await c.get("repo").deleteAccount(c.req.param("id"));
  return c.json({ ok: true });
});
app.get("/api/paper/nav", async (c) => c.json({ series: await navHistory(c.get("repo"), c.req.query("accountId") ?? "", Math.min(Number(c.req.query("days") ?? 120) || 120, 365)) }));
app.post("/api/paper/order", async (c) => {
  const b = await body(c);
  const ks = await c.get("repo").getSetting("kill_switch", { engaged: false });
  if (ks.engaged)
    return c.json({ ok: false, message: "Kill switch is engaged — trading disabled" }, 403);
  if (!b.accountId)
    return c.json({ ok: false, message: "Choose a paper account first" }, 400);
  await refreshLimitOrders(c.get("repo"), b.accountId).catch(() => 0);
  const r = await placePaperOrder(c.get("repo"), { accountId: b.accountId, symbol: b.symbol ?? "", side: b.side === "sell" ? "sell" : "buy", type: b.type === "limit" ? "limit" : "market", qty: Number(b.qty), limitPrice: b.limitPrice != null ? Number(b.limitPrice) : undefined, note: b.note, source: "manual" });
  return c.json(r, r.ok ? 200 : 400);
});
app.post("/api/paper/close", async (c) => {
  const b = await body(c);
  const repo = c.get("repo");
  const ks = await repo.getSetting("kill_switch", { engaged: false });
  if (ks.engaged)
    return c.json({ ok: false, message: "Kill switch is engaged — trading disabled" }, 403);
  if (!b.accountId)
    return c.json({ ok: false, message: "Choose a paper account first" }, 400);
  await refreshLimitOrders(repo, b.accountId).catch(() => 0);
  const snap = await getAccountSnapshot(repo, b.accountId);
  if (!snap)
    return c.json({ ok: false, message: "Account not found" }, 404);
  const wanted = (b.symbol ?? "").trim().toUpperCase();
  const pos = snap.positions.find((p) => p.symbol === wanted);
  if (!pos)
    return c.json({ ok: false, message: `No open position in ${wanted || "that instrument"}` }, 404);
  const r = await placePaperOrder(repo, { accountId: b.accountId, symbol: pos.symbol, side: pos.qty > 0 ? "sell" : "buy", type: "market", qty: Math.abs(pos.qty), note: "close position", source: "close" });
  return c.json(r, r.ok ? 200 : 400);
});
app.patch("/api/paper/order", async (c) => {
  const b = await body(c);
  const repo = c.get("repo");
  if (b.cancel) {
    if (!b.accountId || !b.orderId)
      return c.json({ ok: false, message: "accountId and orderId are required to cancel an order" }, 400);
    if (!await repo.cancelOrder(b.orderId))
      return c.json({ ok: false, message: "That order is no longer waiting — it was filled or already canceled" }, 409);
    const order2 = await repo.getOrder(b.orderId);
    return c.json({ ok: true, orderId: b.orderId, message: order2 ? `${order2.side.toUpperCase()} ${order2.symbol} at ${order2.limitPrice} canceled` : "Order canceled" });
  }
  const filled = b.accountId ? await refreshLimitOrders(repo, b.accountId) : 0;
  return c.json({ ok: true, filled, message: filled ? `${filled} limit order${filled === 1 ? "" : "s"} filled` : "No pending limit order was reached" });
});
app.get("/api/portfolio", async (c) => {
  const repo = c.get("repo");
  const snaps = (await Promise.all((await accountsWithDefault(repo)).map((a) => getAccountSnapshot(repo, a.id)))).filter((s) => s !== null);
  const totalNav = snaps.reduce((a, s) => a + s.nav, 0);
  const totalStart = snaps.reduce((a, s) => a + s.startingCash, 0);
  const brokers = [];
  for (const r of await repo.listConnections())
    brokers.push({ id: r.id, name: r.name, broker: r.brokerId, environment: r.environment, status: UI_STATUS[r.status] ?? r.status, snapshot: null, snapshotAt: null });
  return c.json({ paper: snaps, brokers, totalNav, totalPnl: totalNav - totalStart, totalPnlPct: totalStart > 0 ? (totalNav - totalStart) / totalStart * 100 : 0, connections: brokers.length });
});
app.get("/api/backtest/list", async (c) => c.json({ runs: (await c.get("repo").listBacktests()).map(runRowForClient) }));
app.get("/api/backtest/:id", async (c) => {
  const row = await c.get("repo").getBacktest(c.req.param("id"));
  if (!row)
    return c.json({ error: "not found" }, 404);
  return c.json(runResult(row, safeJson(row.params)));
});
app.post("/api/backtest/run", async (c) => {
  const b = await body(c);
  const strategy = b.strategy;
  if (!(strategy in STRATEGY_INFO))
    return c.json({ error: "unknown strategy" }, 400);
  const days = Math.min(Math.max(Number(b.days) || 365, 30), 3650);
  let h;
  try {
    h = await getHistory(b.symbol ?? "", { days, interval: "1d", fresh: true });
  } catch (e) {
    return c.json({ error: `no daily history for ${b.symbol ?? ""}: ${e instanceof Error ? e.message : "data source unavailable"}` }, 502);
  }
  const params = Object.fromEntries(Object.entries({ fast: b.fast, slow: b.slow, rsiPeriod: b.rsiPeriod, initialCapital: b.initialCapital }).filter(([, v]) => v != null));
  const result = runBacktest(h.bars, strategy, params);
  const row = await c.get("repo").insertBacktest({ symbol: h.symbol, market: h.market, strategy, timeframe: "1d", params, result });
  return c.json(runResult(row, params));
});
function safeJson(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
function runResult(row, params) {
  const result = safeJson(row.result) ?? {};
  const m = result.metrics ?? {};
  return { id: row.id, symbol: row.symbol, market: row.market, source: "daily bars", strategy: row.strategy, params, metrics: result.metrics ?? null, equity: result.equity ?? [], trades: result.trades ?? [], dateRange: { start: m.firstDate ?? null, end: m.lastDate ?? null, bars: m.bars ?? 0 } };
}
function runRowForClient(row) {
  const result = safeJson(row.result) ?? {};
  return { id: row.id, title: `${row.symbol} · ${STRATEGY_INFO[row.strategy]?.label ?? row.strategy}`, symbol: row.symbol, strategy: row.strategy, source: "daily bars", metrics: result.metrics ?? null, createdAt: iso(row.createdAt) };
}
app.get("/api/agent/sessions", async (c) => c.json({
  sessions: (await c.get("repo").listSessions()).map((s) => ({ id: s.id, title: s.title, createdAt: iso(s.createdAt), updatedAt: iso(s.updatedAt), messageCount: s.messageCount, summary: parseSummary(s.summary)?.text ?? null }))
}));
app.patch("/api/agent/sessions/:id", async (c) => {
  const b = await body(c);
  const title = (b.title ?? "").trim().slice(0, 80);
  if (!title)
    return c.json({ error: "title required" }, 400);
  await c.get("repo").renameSession(c.req.param("id"), title);
  return c.json({ ok: true });
});
app.delete("/api/agent/sessions/:id", async (c) => {
  await c.get("repo").deleteSession(c.req.param("id"));
  return c.json({ ok: true });
});
app.get("/api/agent/messages", async (c) => {
  const messages = (await c.get("repo").listMessages(c.req.query("sessionId") ?? "")).map((m) => ({
    id: m.id,
    sessionId: m.sessionId,
    role: m.role,
    content: m.content,
    createdAt: iso(m.createdAt),
    createdAtMs: m.createdAt,
    toolName: m.toolName,
    toolArgs: safeJson(m.toolArgs),
    toolMeta: safeJson(m.toolMeta),
    attachments: m.attachments.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, createdAt: iso(a.createdAt), analysis: a.analysis }))
  }));
  return c.json({ messages });
});
app.post("/api/agent/attachments", async (c) => {
  const b = await body(c);
  const repo = c.get("repo");
  const img = imageFromDataUrl(b.dataUrl);
  if ("error" in img)
    return c.json({ error: img.error }, 400);
  let sessionId = b.sessionId ? (await repo.getSession(b.sessionId))?.id ?? null : null;
  if (!sessionId)
    sessionId = (await repo.createSession("Image attachment")).id;
  const bytes = base64Bytes(img.dataUrl.slice(img.dataUrl.indexOf(",") + 1));
  const row = await repo.insertAttachment({ sessionId, name: (b.name || "image").slice(0, 120), mime: img.mime, size: bytes.length, data: bytes });
  const analysis = await analyzeAttachment(img.dataUrl, c.env);
  await repo.setAttachmentAnalysis(row.id, analysis);
  const plan = mergeFacts(positionFacts(analysis, new Date().toISOString().slice(0, 10)), await repo.listMemories());
  for (const id of plan.removeIds)
    await repo.deleteMemory(id);
  for (const f of plan.add)
    await repo.insertMemory({ ...f, source: "image" });
  return c.json({ id: row.id, sessionId, name: row.name, mime: row.mime, size: row.size, analysis });
});
function base64Bytes(b642) {
  const bin = atob(b642);
  const out = new Uint8Array(bin.length);
  for (let i = 0;i < bin.length; i++)
    out[i] = bin.charCodeAt(i);
  return out;
}
app.get("/api/agent/attachments/:id", async (c) => {
  const row = await c.get("repo").getAttachment(c.req.param("id"));
  if (!row || !row.data)
    return c.json({ error: "not found" }, 404);
  return new Response(row.data, { headers: { "Content-Type": row.mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
});
app.get("/api/agent/memory", async (c) => c.json({ memories: (await c.get("repo").listMemories()).map((m) => ({ ...m, createdAt: iso(m.createdAt), lastUsedAt: iso(m.lastUsedAt) })) }));
app.post("/api/agent/memory", async (c) => {
  const b = await body(c);
  const content = (b.content ?? "").trim().slice(0, 400);
  if (!content)
    return c.json({ error: "content required" }, 400);
  const kinds = ["preference", "position", "watchlist", "insight"];
  const kind = kinds.includes(b.kind) ? b.kind : "note";
  const given = [...new Set((Array.isArray(b.entities) ? b.entities.map(String) : []).map(normalizeEntity).filter(Boolean))].slice(0, 8);
  const entities = given.length ? given : entitiesIn(content);
  const repo = c.get("repo");
  if (kind === "position")
    for (const m of (await repo.listMemories()).filter((m2) => m2.kind === "position" && m2.entities.some((e) => entities.includes(e))))
      await repo.deleteMemory(m.id);
  const row = await repo.insertMemory({ kind, content, entities, source: "chat" });
  return c.json(row);
});
app.put("/api/agent/memory/:id", async (c) => {
  const { pinned } = await body(c);
  await c.get("repo").setMemoryPinned(c.req.param("id"), pinned !== false);
  return c.json({ ok: true });
});
app.delete("/api/agent/memory/:id", async (c) => {
  await c.get("repo").deleteMemory(c.req.param("id"));
  return c.json({ ok: true });
});
var HISTORY_WINDOW = 24;
var TOOL_LOOP_MAX = 14;
app.post("/api/agent/chat", async (c) => {
  const b = await body(c);
  const message = (b.message ?? "").trim();
  const repo = c.get("repo");
  const tz = typeof b.tz === "string" && b.tz.length <= 64 ? b.tz : undefined;
  const attachmentIds = [...new Set((Array.isArray(b.attachmentIds) ? b.attachmentIds : []).map(String).filter(Boolean))].slice(0, 4);
  const ctx = b.appContext && typeof b.appContext === "object" ? b.appContext : {};
  const contextLine = appContextLine(ctx);
  const session = b.sessionId ? await repo.getSession(b.sessionId) ?? null : null;
  if (!session && !message)
    return c.json({ error: "message required" }, 400);
  const sid = session?.id ?? (await repo.createSession(message.slice(0, 60))).id;
  const bound = [];
  const alreadyBound = [];
  for (const id of attachmentIds) {
    const row = await repo.getAttachment(id);
    if (!row)
      continue;
    if (row.sessionId !== sid) {
      if (!row.messageId) {
        await c.env.DB.prepare("UPDATE chat_attachments SET session_id = ? WHERE id = ? AND message_id IS NULL").bind(sid, row.id).run();
        bound.push(row.id);
      }
      continue;
    }
    if (!row.messageId)
      bound.push(row.id);
    else
      alreadyBound.push(row.id);
  }
  if (!message && !bound.length && !alreadyBound.length)
    return c.json({ error: "message required" }, 400);
  const text = message || "(attached an image)";
  const prior = await repo.listMessages(sid);
  const last = prior[prior.length - 1];
  const retry = !!last && last.role === "user" && last.content === text && alreadyBound.every((id) => last.attachments.some((a) => a.id === id));
  if (!retry) {
    const userMessage = await repo.insertMessage({ sessionId: sid, role: "user", content: text });
    if (bound.length)
      await repo.attachToMessage(bound, sid, userMessage.id);
    const title = message.slice(0, 60);
    if (title && session && (session.messageCount === 0 || session.title === "Image attachment") && session.title !== title)
      await repo.renameSession(sid, title);
  } else if (bound.length && last) {
    await repo.attachToMessage(bound, sid, last.id);
  }
  const history = await repo.listMessages(sid);
  const intent = classifyChatIntent(message, history);
  const scopedTools = selectToolsForIntent(intent);
  const realtime = await buildRealtimeContext(repo, {
    tz,
    query: message,
    minimal: intent.isCasualOrConcept,
    includeOpenSignals: intent.wantsSignalsAny
  }).catch(() => ({ formatted: "unavailable" }));
  const summary = parseSummary(await repo.getSummary(sid));
  const llm = [{ role: "system", content: `${buildSystemPromptForIntent(intent)}

## Real-time context
${realtime.formatted}${contextLine ? `

${contextLine}` : ""}${summary?.text ? `

## Summary of the earlier part of this conversation
${summary.text}` : ""}` }];
  const recent = (summary ? history.slice(summary.covered) : history).slice(-HISTORY_WINDOW);
  const userWithAtts = recent.filter((m) => m.role === "user" && m.attachments.length > 0);
  const attachPixelsForIds = new Set(userWithAtts.slice(-2).map((m) => m.id));
  for (const m of recent) {
    if (m.role === "user") {
      const images = m.attachments.map((a) => ({ name: a.name, analysis: a.analysis })).filter((x) => !!x.analysis);
      const imageParts = [];
      if (attachPixelsForIds.has(m.id)) {
        for (const a of m.attachments.slice(0, 4)) {
          const full = await repo.getAttachment(a.id).catch(() => null);
          if (full?.data) {
            imageParts.push({
              mimeType: full.mime === "image/jpg" ? "image/jpeg" : full.mime,
              data: Buffer.from(full.data).toString("base64")
            });
          }
        }
      }
      const userText = images.length ? `${m.content}

${images.map((x, i) => formatImageForAgent(x.analysis, i + 1, x.name, { includeSignalEngine: intent.wantsMarketScan || intent.wantsSymbolSetup })).join(`

`)}` : m.content;
      llm.push({ role: "user", content: userText, ...(imageParts.length ? { images: imageParts } : {}) });
    } else if (m.role === "assistant" && m.content && !m.toolName)
      llm.push({ role: "assistant", content: m.content });
  }
  const encoder = new TextEncoder;
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const raw2 = (chunk) => {
        if (!open)
          return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          open = false;
        }
      };
      const send = (event, data) => raw2(`event: ${event}
data: ${JSON.stringify(data)}

`);
      const heartbeat = setInterval(() => raw2(`: keep-alive

`), 15000);
      c.req.raw.signal.addEventListener("abort", () => {
        open = false;
      }, { once: true });
      send("start", { sessionId: sid });
      try {
        let finalText = "";
        const trace = [];
        for (let guard = 0;guard < TOOL_LOOP_MAX; guard++) {
          const completion = await chatCompletion(c.env, llm, open ? scopedTools : []);
          const choice = completion.choices?.[0]?.message;
          if (!choice)
            throw new Error("empty completion");
          if (open && choice.tool_calls?.length) {
            llm.push({ role: "assistant", content: choice.content ?? "", tool_calls: choice.tool_calls });
            for (const call of choice.tool_calls) {
              const name = call.function?.name ?? "";
              let args = {};
              try {
                args = JSON.parse(call.function?.arguments || "{}");
              } catch {
                args = {};
              }
              send("tool_start", { name, args });
              let result;
              try {
                result = await executeTool(name, args, { repo, signalCount: 0, tz }, c.env);
              } catch (err) {
                const msg = err instanceof Error ? err.message : "tool error";
                result = { summary: `${name} failed: ${msg}`, data: { error: msg } };
              }
              trace.push({ name, args, summary: result.summary, meta: result.meta });
              send("tool_result", { name, args, summary: result.summary, meta: result.meta ?? null });
              llm.push({ role: "tool", tool_call_id: call.id, name, content: JSON.stringify(result.data).slice(0, 12000) });
            }
            continue;
          }
          finalText = choice.content ?? "";
          break;
        }
        if (!finalText)
          finalText = trace.length ? "Done." : "I could not complete that request.";
        const saved = await repo.insertMessage({ sessionId: sid, role: "assistant", content: finalText, toolName: trace.length ? trace.map((t) => t.name).join(",") : null, toolArgs: trace.length ? JSON.stringify(trace.map((t) => ({ name: t.name, args: t.args }))) : null, toolMeta: trace.length ? JSON.stringify(trace.map((t) => ({ name: t.name, summary: t.summary, meta: t.meta ?? null }))) : null });
        send("done", { messageId: saved.id, content: finalText, toolTrace: trace, sessionId: sid });
        const turns = [...history, { role: "assistant", content: finalText, createdAt: saved.createdAt }];
        const remembered = await rememberTurn(repo, c.env, transcriptLines(turns));
        if (remembered.error)
          console.warn("[memory] extraction failed:", remembered.error);
        if (remembered.added || remembered.removed)
          send("memory", remembered);
        await summariseSession(repo, c.env, sid, turns);
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : "agent failed" });
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {}
      }
    }
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
});
var POOL_TFS = ["1h", "4h", "1d"];
async function runCron(env) {
  const repo = createRepo(env.DB);
  await initLib(env, repo);
  const report = { at: new Date().toISOString() };
  const workerId = `${process.env.GEMINI_MODEL ?? "gemini"}-${crypto.randomUUID().slice(0, 8)}`;
  const tasks = await repo.claimDueTasks(4, workerId);
  const ran = [];
  for (const t of tasks) {
    const taskRepo = createRepo(env.DB, t.userId ?? null);
    try {
      const r = await runTaskNow(taskRepo, t.id);
      await taskRepo.finishTask(t.id, { error: r.error ?? null, nextRunAt: Date.now() + t.intervalMin * 60000 });
      ran.push(`${t.id}:${r.notified}`);
    } catch (e) {
      await taskRepo.finishTask(t.id, { error: e instanceof Error ? e.message : "failed", nextRunAt: Date.now() + Math.max(t.intervalMin, 30) * 60000 });
    }
  }
  report.tasks = ran;
  report.outcomes = await evaluateOpenSignals(repo, HISTORY_LOADER2, { maxSignals: 120 }).catch((e) => ({ error: String(e) }));
  let filled = 0;
  for (const a of await repo.listAccounts())
    filled += await refreshLimitOrders(repo, a.id).catch(() => 0);
  report.limitFills = filled;
  const pairs = [];
  for (const market of ["forex", "crypto", "us"])
    for (const tf of POOL_TFS)
      if (poolUniverse(market).length)
        pairs.push([market, tf]);
  const idx = Number(await repo.kvGet("pooled_rotation") ?? 0);
  if (pairs.length) {
    const [market, tf] = pairs[idx % pairs.length];
    try {
      const stats2 = await computePooledStats(market, tf);
      if (stats2.length)
        await repo.savePooledStats(market, tf, stats2);
      report.pooled = `${market}/${tf}: ${stats2.length} keys`;
    } catch (e) {
      report.pooled = `${market}/${tf}: ${String(e)}`;
    }
    await repo.kvSet("pooled_rotation", idx + 1, 365 * 86400000);
  }
  report.calendar = await fetchEconomicCalendar().then((ev) => ev.length).catch(() => -1);
  return report;
}

// apps/server/src/d1.ts
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
var requireSqlite = createRequire(import.meta.url);
function openDatabase(path) {
  const mod = requireSqlite(process.versions.bun ? "bun:sqlite" : "node:sqlite");
  return mod.Database ? new mod.Database(path, { create: true }) : new mod.DatabaseSync(path);
}
var normalize = (v) => v === undefined ? null : typeof v === "boolean" ? v ? 1 : 0 : v;

class D1StatementShim {
  db;
  sql;
  args;
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...values) {
    return new D1StatementShim(this.db, this.sql, values);
  }
  params() {
    return this.args.map(normalize);
  }
  runSync() {
    return this.db.prepare(this.sql).run(...this.params());
  }
  async first() {
    const row = this.db.prepare(this.sql).get(...this.params());
    return row ?? null;
  }
  async all() {
    const results = this.db.prepare(this.sql).all(...this.params());
    return { results, success: true, meta: {} };
  }
  async run() {
    const r = this.runSync();
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

class D1DatabaseShim {
  raw;
  constructor(path) {
    if (path !== ":memory:")
      mkdirSync(dirname(path), { recursive: true });
    this.raw = openDatabase(path);
    for (const pragma of ["PRAGMA journal_mode = WAL", "PRAGMA synchronous = NORMAL", "PRAGMA busy_timeout = 5000"])
      this.raw.exec(pragma);
  }
  prepare(sql) {
    return new D1StatementShim(this.raw, sql);
  }
  async batch(statements) {
    const toResult = (s) => {
      const r = s.runSync();
      return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    if (this.raw.transaction) {
      const tx = this.raw.transaction((list) => list.map(toResult));
      return tx(statements);
    }
    this.raw.exec("BEGIN");
    try {
      const out = statements.map(toResult);
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }
  async exec(sql) {
    let count = 0;
    for (const stmt of sql.split(";")) {
      if (!stmt.trim())
        continue;
      this.raw.exec(stmt);
      count++;
    }
    return { count, duration: 0 };
  }
  close() {
    this.raw.close();
  }
}

// node_modules/z-ai-web-dev-sdk/dist/index.js
import fs from "fs/promises";
import path from "path";
import os from "os";
var loadConfig = async () => {
  const homeDir = os.homedir();
  const configPaths = [
    path.join(process.cwd(), ".z-ai-config"),
    path.join(homeDir, ".z-ai-config"),
    "/etc/.z-ai-config"
  ];
  for (const filePath of configPaths) {
    try {
      const configStr = await fs.readFile(filePath, "utf-8");
      const config = JSON.parse(configStr);
      if (config.baseUrl && config.apiKey) {
        return config;
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error(`Error reading or parsing config file at ${filePath}:`, error);
      }
    }
  }
  throw new Error("Configuration file not found or invalid. Please create .z-ai-config in your project, home directory, or /etc.");
};

class ZAI {
  constructor(config) {
    this.config = config;
    this.chat = {
      completions: {
        create: this.createChatCompletion.bind(this),
        createVision: this.createChatCompletionVision.bind(this)
      }
    };
    this.audio = {
      tts: {
        create: this.createAudioTTS.bind(this)
      },
      asr: {
        create: this.createAudioASR.bind(this)
      }
    };
    this.images = {
      generations: {
        create: this.createImageGeneration.bind(this),
        edit: this.createImageEdit.bind(this)
      },
      search: {
        create: this.createImageSearch.bind(this)
      }
    };
    this.video = {
      generations: {
        create: this.createVideoGeneration.bind(this)
      }
    };
    this.async = {
      result: {
        query: this.queryAsyncResult.bind(this)
      }
    };
    this.functions = {
      invoke: this.invokeFunction.bind(this)
    };
  }
  static async create() {
    const config = await loadConfig();
    return new ZAI(config);
  }
  async createChatCompletion(body2) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/chat/completions`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = {
      ...body2,
      thinking: body2.thinking || { type: "disabled" }
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (requestBody.stream && (contentType.includes("text/event-stream") || contentType.includes("text/plain"))) {
        return response.body;
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make API request:", error);
      throw error;
    }
  }
  async createChatCompletionVision(body2) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/chat/completions/vision`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = {
      ...body2,
      thinking: body2.thinking || { type: "disabled" }
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (requestBody.stream && (contentType.includes("text/event-stream") || contentType.includes("text/plain"))) {
        return response.body;
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make vision API request:", error);
      throw error;
    }
  }
  async createAudioTTS(body2) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/audio/tts`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body2)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return response;
    } catch (error) {
      console.error("Failed to make TTS API request:", error);
      throw error;
    }
  }
  async createAudioASR(body2) {
    const { baseUrl, chatId, userId, apiKey, token } = this.config;
    const url = `${baseUrl}/audio/asr`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body2)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make ASR API request:", error);
      throw error;
    }
  }
  async createImageGeneration(body2) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/generations`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = { ...body2 };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      const processedData = await Promise.all(result.data.map(async (item) => {
        if (item.url) {
          const base64 = await this.downloadImageAsBase64(item.url);
          return { base64, format: "png" };
        }
        return item;
      }));
      return {
        ...result,
        data: processedData
      };
    } catch (error) {
      console.error("Failed to make image generation request:", error);
      throw error;
    }
  }
  async createImageEdit(body2) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/generations/edit`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const requestBody = { ...body2 };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      const processedData = await Promise.all(result.data.map(async (item) => {
        if (item.url) {
          const base64 = await this.downloadImageAsBase64(item.url);
          return { base64, format: "png" };
        }
        return item;
      }));
      return {
        ...result,
        data: processedData
      };
    } catch (error) {
      console.error("Failed to make image edit request:", error);
      throw error;
    }
  }
  async createImageSearch(body2) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/images/search`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    if (!body2.query || !body2.query.trim()) {
      throw new Error("image search requires a non-empty `query`");
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body2)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make image search request:", error);
      throw error;
    }
  }
  async downloadImageAsBase64(imageUrl) {
    try {
      const response = await fetch(imageUrl);
      if (!response.ok) {
        throw new Error(`Failed to download image: ${response.status}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const base64 = buffer.toString("base64");
      return `${base64}`;
    } catch (error) {
      console.error("Failed to download and convert image to base64:", error);
      throw error;
    }
  }
  async createVideoGeneration(body2) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/video/generation`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body2)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to make video generation request:", error);
      throw error;
    }
  }
  async queryAsyncResult(taskId) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/async-result?id=${encodeURIComponent(taskId)}`;
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    try {
      const response = await fetch(url, {
        method: "GET",
        headers
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`API request failed with status ${response.status}: ${errorBody}`);
      }
      return await response.json();
    } catch (error) {
      console.error("Failed to query async result:", error);
      throw error;
    }
  }
  async invokeFunction(function_name, args) {
    const { baseUrl, apiKey, chatId, userId, token } = this.config;
    const url = `${baseUrl}/functions/invoke`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Z-AI-From": "Z"
    };
    if (chatId) {
      headers["X-Chat-Id"] = chatId;
    }
    if (userId) {
      headers["X-User-Id"] = userId;
    }
    if (token) {
      headers["X-Token"] = token;
    }
    const body2 = {
      function_name,
      arguments: args
    };
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body2)
      });
      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Function invoke failed with status ${response.status}: ${errorBody}`);
      }
      const result = await response.json();
      return result.result;
    } catch (error) {
      console.error("Failed to invoke remote function:", error);
      throw error;
    }
  }
}
var dist_default = ZAI;

// apps/server/src/llm.ts
var DEFAULT_MODEL = "glm-4.6";
var DEFAULT_VISION_MODEL2 = "glm-4.6v";
var client = null;
function zai() {
  client ??= dist_default.create().catch((e) => {
    client = null;
    throw new Error(`z-ai SDK unavailable: ${e instanceof Error ? e.message : String(e)}`);
  });
  return client;
}
async function sdkChat(messages, tools, env) {
  const z = await zai();
  const body2 = {
    model: env.ZAI_MODEL || process.env.ZAI_MODEL || DEFAULT_MODEL,
    messages,
    ...tools.length ? { tools, tool_choice: "auto" } : {},
    temperature: 0.3,
    max_tokens: 4096
  };
  const res = await z.chat.completions.create(body2);
  const choices = (res.choices ?? []).map(({ message }) => {
    const rawCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const tool_calls = rawCalls.map((c, i) => {
      const fn = c.function ?? {};
      const args = fn.arguments;
      return { id: String(c.id ?? `call_${i}`), type: "function", function: { name: String(fn.name ?? ""), arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) } };
    });
    return { message: { content: message?.content ?? null, tool_calls } };
  });
  return { choices };
}
var SEARCH_SPACING_MS = 400;
var SEARCH_RETRY_MS = 1500;
var searchChain = Promise.resolve();
var lastSearchAt = 0;
function withSearchSlot(fn) {
  const run = searchChain.then(async () => {
    const wait = lastSearchAt + SEARCH_SPACING_MS - Date.now();
    if (wait > 0)
      await new Promise((r) => setTimeout(r, wait));
    lastSearchAt = Date.now();
    try {
      return await fn();
    } catch {
      await new Promise((r) => setTimeout(r, SEARCH_RETRY_MS));
      lastSearchAt = Date.now();
      return fn();
    }
  });
  searchChain = run.catch(() => {});
  return run;
}
function sdkWebSearch(query, num3 = 8) {
  return withSearchSlot(async () => {
    const z = await zai();
    const res = await z.functions.invoke("web_search", { query, num: num3 });
    return (Array.isArray(res) ? res : []).map((r) => ({
      title: String(r.name ?? r.title ?? ""),
      url: String(r.url ?? r.link ?? ""),
      snippet: String(r.snippet ?? r.content ?? "").slice(0, 600),
      source: r.host_name != null ? String(r.host_name) : undefined,
      published: r.date ? String(r.date) : undefined
    })).filter((h) => h.title && h.url);
  });
}
async function sdkVision(dataUrl, prompt) {
  const z = await zai();
  const res = await z.chat.completions.createVision({
    model: process.env.ZAI_VISION_MODEL || DEFAULT_VISION_MODEL2,
    messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: dataUrl } }] }],
    thinking: { type: "disabled" }
  });
  const content = res.choices?.[0]?.message?.content;
  if (!content)
    throw new Error("vision model returned no content");
  return content;
}

// apps/server/src/index.ts
var ROOT = process.env.APP_ROOT ? resolve(process.env.APP_ROOT) : dirname2(fileURLToPath(import.meta.url));
var PORT = Number(process.env.PORT ?? 3000);
var HOST = process.env.HOST ?? "0.0.0.0";
var DATA_DIR = process.env.DATA_DIR ?? join(ROOT, "data", "db");
var DB_PATH = process.env.DB_PATH ?? join(DATA_DIR, "custom.db");
var DIST = process.env.DIST_DIR ?? join(ROOT, "apps/web/dist");
var CRON_EVERY_MS = Math.max(1, Number(process.env.CRON_MINUTES ?? 10)) * 60000;
var DATABASE_URL = process.env.DATABASE_URL?.trim();
var USER_SCOPED_TABLES = ["broker_connections", "paper_accounts", "backtest_runs", "chat_sessions", "signals", "scan_tasks", "notifications", "agent_memory"];
async function assignUnownedDataToUser(database, ownerId) {
  if (!ownerId)
    return;
  for (const table of USER_SCOPED_TABLES) {
    await database.prepare(`UPDATE ${table} SET user_id = ? WHERE user_id IS NULL`).bind(ownerId).run();
  }
  for (const key of ["kill_switch", "market_data_order"]) {
    const legacy = await database.prepare("SELECT value, updated_at FROM settings WHERE key = ?").bind(key).first();
    if (legacy) {
      await database.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING").bind(`user:${ownerId}:${key}`, legacy.value, legacy.updated_at).run();
    }
  }
}
mkdirSync2(DATA_DIR, { recursive: true });
var db;
if (DATABASE_URL) {
  db = new PostgresD1Shim(DATABASE_URL);
  try {
    await db.ensureReady();
    const existingOwner = await db.prepare("SELECT id FROM users ORDER BY is_owner DESC, created_at ASC LIMIT 1").first();
    if (existingOwner?.id) {
      await assignUnownedDataToUser(db, existingOwner.id);
    }
    console.log("[db] connected to PostgreSQL (Supabase) and verified schema");
  } catch (err) {
    console.error("[db] PostgreSQL startup connection failed:", err instanceof Error ? err.message : String(err));
  }
} else {
  if (!existsSync(DB_PATH) && existsSync(join(ROOT, "db", "custom.db"))) {
    copyFileSync(join(ROOT, "db", "custom.db"), DB_PATH);
  }
  if (!existsSync(join(DATA_DIR, ".vault-key")) && existsSync(join(ROOT, "db", ".vault-key"))) {
    copyFileSync(join(ROOT, "db", ".vault-key"), join(DATA_DIR, ".vault-key"));
  }
  db = new D1DatabaseShim(DB_PATH);
  db.engine = "sqlite";
  for (const table of USER_SCOPED_TABLES) {
    const cols = db.raw.prepare(`PRAGMA table_info(${table})`).all();
    if (cols.length > 0 && !cols.some((col) => col.name === "user_id")) {
      db.raw.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
  }
  var schema2 = readFileSync(join(ROOT, "apps/worker/src/db/schema.sql"), "utf8");
  for (const stmt of schema2.replace(/--[^\n]*/g, "").split(";"))
    if (stmt.trim())
      db.raw.exec(stmt);
  for (const table of USER_SCOPED_TABLES) {
    const cols = db.raw.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((col) => col.name === "user_id")) {
      db.raw.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
    db.raw.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_user ON ${table}(user_id)`);
  }
  const existingOwner = db.raw.prepare("SELECT id FROM users ORDER BY is_owner DESC, created_at ASC LIMIT 1").get();
  if (existingOwner?.id) {
    await assignUnownedDataToUser(db, existingOwner.id);
  }
  console.log("[db] using local SQLite at", DB_PATH);
}
function vaultKey() {
  if (process.env.VAULT_KEY)
    return process.env.VAULT_KEY;
  const file = join(DATA_DIR, ".vault-key");
  if (existsSync(file))
    return readFileSync(file, "utf8").trim();
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  writeFileSync(file, key, { mode: 384 });
  return key;
}
var env = {
  DB: db,
  VAULT_KEY: vaultKey(),
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || undefined
};
setLlmFallbacks({
  chat: (messages, tools) => geminiChatCompletion(messages, tools),
  webSearch: (query, num3) => geminiWebSearch(query, num3),
  vision: (dataUrl, prompt) => geminiAnalyzeImage(dataUrl, prompt)
});
setWebSearchProvider(async (query, num3) => (await geminiWebSearch(query, num3)).map((h) => ({ title: h.title, url: h.url, snippet: h.snippet, published: h.published })));
console.log("[llm] using Gemini API (@google/genai) for agent, search grounding, and vision");
var running = false;
async function tick() {
  if (running)
    return;
  running = true;
  const t0 = Date.now();
  try {
    if (db instanceof PostgresD1Shim && !db.ready) {
      await db.ensureReady();
    }
    const res = await runCron(env);
    const out = res?.outcomes ?? {};
    const errCount = Number(out.errors ?? 0);
    if (errCount > 0) {
      console.error("[cron] completed with failures:", JSON.stringify(res), `(${Date.now() - t0} ms)`);
    } else {
      console.log(
        `[cron] ok (${Date.now() - t0} ms) tasks=${res?.tasks?.length ?? 0} checked=${out.checked ?? 0} resolved=${out.resolved ?? 0} fills=${res?.limitFills ?? 0} calendar=${res?.calendar ?? 0}`
      );
    }
  } catch (e) {
    console.error("[cron] failed:", e instanceof Error ? e.message : e);
  } finally {
    running = false;
  }
}
setTimeout(() => void tick(), 15000);
setInterval(() => void tick(), CRON_EVERY_MS);
var MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json"
};
function staticResponse(pathname) {
  const decoded = decodeURIComponent(pathname);
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  if (rel.split("/").includes(".."))
    return new Response("Not found", { status: 404 });
  let file = join(DIST, rel);
  if (!existsSync(file) || !statSync(file).isFile()) {
    if (extname(rel))
      return new Response("Not found", { status: 404 });
    file = join(DIST, "index.html");
  }
  const immutable = rel.startsWith("assets/");
  const contentType =
    rel === "manifest.json"
      ? "application/manifest+json; charset=utf-8"
      : MIME[extname(file)] ?? "application/octet-stream";
  const headers = {
    "Content-Type": contentType,
    "Cache-Control":
      rel === "sw.js"
        ? "no-cache, no-store, must-revalidate"
        : immutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
    ...(rel === "sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
  };
  return new Response(readFileSync(file), { headers });
}
var pending = new Set;
var executionCtx = {
  props: {},
  waitUntil(p) {
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
  },
  passThroughOnException() {}
};
async function handler(req) {
  const { pathname } = new URL(req.url);
  try {
    if (pathname === "/api" || pathname.startsWith("/api/"))
      return await app.fetch(req, env, executionCtx);
    return staticResponse(pathname);
  } catch (e) {
    console.error("[request]", pathname, e instanceof Error ? e.stack ?? e.message : e);
    return new Response(pathname.startsWith("/api") ? JSON.stringify({ error: e instanceof Error ? e.message : "server error" }) : "Server error", { status: 500, headers: { "Content-Type": pathname.startsWith("/api") ? "application/json" : "text/plain" } });
  }
}
var stopServer = () => {};
if (typeof Bun !== "undefined") {
  const server = Bun.serve({
    port: PORT,
    hostname: HOST,
    idleTimeout: 255,
    fetch: handler
  });
  stopServer = () => server.stop();
} else {
  const { serve: serveNode } = await Promise.resolve().then(() => (init_dist(), exports_dist));
  const server = serveNode({ fetch: handler, port: PORT, hostname: HOST });
  stopServer = () => server.close();
}
console.log(`Vibe Trading listening on http://${HOST}:${PORT}  (open http://localhost:${PORT})`);
console.log(`data: ${DATABASE_URL ? "postgresql (DATABASE_URL)" : DB_PATH}  ·  spa: ${DIST}${existsSync(join(DIST, "index.html")) ? "" : '  (NOT BUILT — run "bun run build")'}  ·  cron: every ${CRON_EVERY_MS / 60000} min`);
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
function shutdown(signal) {
  console.log(`
[server] ${signal} — shutting down`);
  stopServer();
  Promise.resolve(db.close()).finally(() => process.exit(0));
}
