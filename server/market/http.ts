const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export class HttpError extends Error {
  status: number;
  constructor(status: number, body = "") {
    super(`HTTP ${status}${body ? ` ${body.slice(0, 80)}` : ""}`);
    this.status = status;
  }
}

export function isRateLimited(err: unknown): boolean {
  return err instanceof HttpError && (err.status === 429 || err.status === 503);
}

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

async function request(
  url: string,
  init?: RequestOptions,
  accept = "application/json, text/plain, */*",
): Promise<Response> {
  const { timeoutMs = 12_000, ...rest } = init ?? {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...rest,
      signal: ctrl.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: accept,
        ...(rest.headers ?? {}),
      },
      cache: "no-store",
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

export async function fetchJson<T = unknown>(url: string, init?: RequestOptions): Promise<T> {
  const res = await request(url, init);
  const text = await res.text();
  return JSON.parse(text) as T;
}

export async function fetchText(url: string, init?: RequestOptions): Promise<string> {
  const res = await request(url, init, "text/csv, text/plain, */*");
  return res.text();
}
