import type { NextFunction, Request, Response } from "express";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function stripPort(host: string): string {
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end >= 0 ? host.slice(0, end + 1).toLowerCase() : host.toLowerCase();
  }
  return host.replace(/:\d+$/, "").toLowerCase();
}

function parseUrlHost(raw: string): string | null {
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedOriginsList(rawEnv?: string): string[] {
  const configured = (rawEnv ?? process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "*");

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    try {
      const origin = new URL(appUrl).origin;
      if (!configured.includes(origin)) configured.push(origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  return configured;
}

export function evaluateOriginTrust(req: Request, rawAllowedOrigins?: string): {
  trusted: boolean;
  sameOrigin: boolean;
  crossOriginAllowed: boolean;
  secureContext: boolean;
  origin: string | null;
  reason?: string;
} {
  const originHeader = req.get("origin")?.trim() || null;
  const refererHeader = req.get("referer")?.trim() || null;
  const proto = (req.get("x-forwarded-proto") ?? req.protocol ?? "http")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const host = (req.get("x-forwarded-host") ?? req.get("host") ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase();

  const allowedList = getAllowedOriginsList(rawAllowedOrigins);
  const appUrlIsHttps = Boolean(process.env.APP_URL?.trim().toLowerCase().startsWith("https://"));
  const secureContext =
    proto === "https" ||
    Boolean(originHeader?.toLowerCase().startsWith("https://")) ||
    Boolean(refererHeader?.toLowerCase().startsWith("https://")) ||
    appUrlIsHttps;

  if (originHeader) {
    if (originHeader === "null") {
      return {
        trusted: false,
        sameOrigin: false,
        crossOriginAllowed: false,
        secureContext,
        origin: originHeader,
        reason: "Untrusted null Origin",
      };
    }
    const originHost = parseUrlHost(originHeader);
    if (!originHost) {
      return {
        trusted: false,
        sameOrigin: false,
        crossOriginAllowed: false,
        secureContext,
        origin: originHeader,
        reason: "Malformed Origin header",
      };
    }

    const sameOrigin =
      Boolean(host) &&
      (originHost === host ||
        (!host.includes(":") && stripPort(originHost) === stripPort(host)));

    const explicitAllowed = allowedList.includes(originHeader);
    if (!sameOrigin && !explicitAllowed) {
      return {
        trusted: false,
        sameOrigin: false,
        crossOriginAllowed: false,
        secureContext,
        origin: originHeader,
        reason: `Origin ${originHeader} is not in same-origin host (${host}) or ALLOWED_ORIGINS`,
      };
    }

    return {
      trusted: true,
      sameOrigin,
      crossOriginAllowed: !sameOrigin && explicitAllowed,
      secureContext: secureContext || (!sameOrigin && explicitAllowed),
      origin: originHeader,
    };
  }

  // No Origin header: if Referer is present on a state-changing request, validate it strictly.
  if (refererHeader && STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    const refHost = parseUrlHost(refererHeader);
    const refOrigin = (() => {
      try {
        return new URL(refererHeader).origin;
      } catch {
        return null;
      }
    })();
    const sameRef =
      Boolean(refHost && host) &&
      (refHost === host ||
        (!host.includes(":") && refHost ? stripPort(refHost) === stripPort(host) : false));
    const allowedRef = Boolean(refOrigin && allowedList.includes(refOrigin));
    if (!sameRef && !allowedRef) {
      return {
        trusted: false,
        sameOrigin: false,
        crossOriginAllowed: false,
        secureContext,
        origin: null,
        reason: "Untrusted Referer header on state-changing request",
      };
    }
  }

  return {
    trusted: true,
    sameOrigin: true,
    crossOriginAllowed: false,
    secureContext,
    origin: null,
  };
}

export function securityMiddleware(rawAllowedOrigins?: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const trust = evaluateOriginTrust(req, rawAllowedOrigins);
    res.locals.crossOrigin = trust.crossOriginAllowed;
    res.locals.secureContext = trust.secureContext;

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (trust.crossOriginAllowed && trust.origin) {
      res.setHeader("Access-Control-Allow-Origin", trust.origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Requested-With, X-Vibe-CSRF",
      );
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      );
      res.setHeader("Vary", "Origin");
    }

    if (req.method === "OPTIONS") {
      if (!trust.trusted) {
        return res.status(403).json({ error: trust.reason ?? "Origin not allowed" });
      }
      return res.status(204).end();
    }

    if (STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      if (!trust.trusted) {
        console.warn(`[csrf] blocked ${req.method} ${req.path}: ${trust.reason}`);
        return res.status(403).json({
          error: "Cross-site request blocked by origin/CSRF policy.",
        });
      }

      // If browser sent a cross-origin request with a session cookie, require custom header too
      const hasSessionCookie = Boolean(req.headers.cookie?.includes("vt_session="));
      const hasCsrfHeader = Boolean(
        req.get("x-vibe-csrf") || req.get("x-requested-with"),
      );
      if (trust.crossOriginAllowed && hasSessionCookie && !hasCsrfHeader) {
        return res.status(403).json({
          error: "Missing CSRF protection header for cross-origin mutation.",
        });
      }
    }

    return next();
  };
}

/**
 * Sanitizes external untrusted text (news headlines, scraped snippets, OCR summaries)
 * before inserting into LLM prompts to mitigate prompt-injection and control-char attacks.
 */
export function sanitizeUntrustedText(raw: string, maxLen = 320): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/```/g, "'''")
    .replace(/<\/?(system|assistant|tool|instruction|prompt)[^>]*>/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}
