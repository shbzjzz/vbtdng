import {
  createHmac,
  pbkdf2 as pbkdf2Cb,
  randomBytes,
  randomUUID,
  scrypt as scryptCb,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
import type {
  AuthUser,
  D1LikeDatabase,
  PasswordResetAuditEntry,
  SessionInfo,
  UserRecord,
  WorkspaceUserSummary,
} from "../types.ts";

const pbkdf2Async = promisify(pbkdf2Cb);
const scryptAsync = (
  password: string,
  salt: string | Buffer,
  keylen: number,
  options?: { N?: number; r?: number; p?: number; maxmem?: number },
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const cb = (err: Error | null, derivedKey: Buffer) => {
      if (err) reject(err);
      else resolve(derivedKey);
    };
    if (options) {
      scryptCb(password, salt, keylen, options, cb);
    } else {
      scryptCb(password, salt, keylen, cb);
    }
  });

export const MIN_PASSWORD_LENGTH = 12;
export const SCRYPT_N = 16_384;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_KEYLEN = 32;
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;
/** Retained for backward-compatible verification of existing PBKDF2 account hashes during migration. */
export const PBKDF2_ITERATIONS = 150_000;
export const SESSION_DAYS = 30;
export const SESSION_IDLE_DAYS = 7;
export const SESSION_IDLE_MS = SESSION_IDLE_DAYS * 86_400_000;

export function parseDeviceLabel(userAgent: string | null | undefined): string {
  const ua = (userAgent || "").trim();
  if (!ua) return "Unknown device";
  if (/curl|httpie|node|undici|postman|insomnia/i.test(ua)) return "API / CLI Client";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /OPR\//i.test(ua)
      ? "Opera"
      : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
        ? "Chrome"
        : /Firefox\//i.test(ua)
          ? "Firefox"
          : /Safari\//i.test(ua) && !/Chrome/i.test(ua)
            ? "Safari"
            : "Browser";
  const os = /iPhone|iPad|iPod/i.test(ua)
    ? "iOS"
    : /Android/i.test(ua)
      ? "Android"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macOS"
          : /Linux/i.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

export async function pruneStaleSessions(
  db: D1LikeDatabase,
  userId?: string,
  idleMs = SESSION_IDLE_MS,
  keepTokenHash?: string | null,
): Promise<number> {
  const now = Date.now();
  const idleCutoff = now - idleMs;
  try {
    let removed = 0;
    if (userId) {
      const res = await db
        .prepare(
          "DELETE FROM sessions WHERE user_id = ? AND (revoked_at IS NOT NULL OR expires_at <= ? OR COALESCE(last_seen_at, created_at) <= ?)",
        )
        .bind(userId, now, idleCutoff)
        .run();
      removed += Number(res.meta.changes ?? 0);

      // Collapse historical duplicate sessions from the exact same IP + User-Agent,
      // keeping the current session (if any) and otherwise the most recently seen session.
      const rows = (
        await db
          .prepare(
            "SELECT token_hash, ip, user_agent FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY COALESCE(last_seen_at, created_at) DESC",
          )
          .bind(userId)
          .all<{ token_hash: string; ip: string | null; user_agent: string | null }>()
      ).results;

      const seen = new Set<string>();
      const dupHashes: string[] = [];
      // Reserve current session's key first so it is never pruned
      if (keepTokenHash) {
        const cur = rows.find((r) => String(r.token_hash) === keepTokenHash);
        if (cur && cur.ip && cur.user_agent) {
          seen.add(`${cur.ip}|${cur.user_agent}`);
        }
      }
      for (const r of rows) {
        const h = String(r.token_hash);
        if (keepTokenHash && h === keepTokenHash) continue;
        if (!r.ip || !r.user_agent) continue;
        const key = `${r.ip}|${r.user_agent}`;
        if (seen.has(key)) {
          dupHashes.push(h);
        } else {
          seen.add(key);
        }
      }
      for (const h of dupHashes) {
        const del = await db
          .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash = ?")
          .bind(userId, h)
          .run();
        removed += Number(del.meta.changes ?? 0);
      }
      return removed;
    }
    const res = await db
      .prepare(
        "DELETE FROM sessions WHERE revoked_at IS NOT NULL OR expires_at <= ? OR COALESCE(last_seen_at, created_at) <= ?",
      )
      .bind(now, idleCutoff)
      .run();
    return Number(res.meta.changes ?? 0);
  } catch {
    return 0;
  }
}

// Progressive rate limiting store (per IP and per IP+username)
interface AttemptRecord {
  count: number;
  firstAt: number;
  lockedUntil: number;
}

const loginAttempts = new Map<string, AttemptRecord>();
const registerAttempts = new Map<string, AttemptRecord>();

const RATE_WINDOW_MS = 15 * 60_000;
const BASE_DELAY_ATTEMPTS = 3;
const LOCKOUT_THRESHOLD = 6;
const LOCKOUT_DURATION_MS = 15 * 60_000;

export function clearAuthRateLimiters(): void {
  loginAttempts.clear();
  registerAttempts.clear();
}

export function checkLoginRateLimit(
  ip: string,
  username: string,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const keys = [`ip:${ip}`, `acct:${ip}:${username.toLowerCase()}`];
  let maxRetry = 0;

  for (const key of keys) {
    const rec = loginAttempts.get(key);
    if (!rec) continue;
    if (now - rec.firstAt > RATE_WINDOW_MS && rec.lockedUntil < now) {
      loginAttempts.delete(key);
      continue;
    }
    if (rec.lockedUntil > now) {
      maxRetry = Math.max(maxRetry, Math.ceil((rec.lockedUntil - now) / 1000));
    }
  }

  if (maxRetry > 0) {
    return { allowed: false, retryAfterSec: maxRetry };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(ip: string, username: string): void {
  const now = Date.now();
  const keys = [`ip:${ip}`, `acct:${ip}:${username.toLowerCase()}`];
  for (const key of keys) {
    const prev = loginAttempts.get(key);
    if (!prev || now - prev.firstAt > RATE_WINDOW_MS) {
      loginAttempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
      continue;
    }
    const count = prev.count + 1;
    let lockedUntil = prev.lockedUntil;
    if (count >= LOCKOUT_THRESHOLD) {
      lockedUntil = now + LOCKOUT_DURATION_MS;
    } else if (count >= BASE_DELAY_ATTEMPTS) {
      // Progressive cooldown: 2s, 4s, 8s
      const delayMs = Math.min(30_000, 1000 * 2 ** (count - BASE_DELAY_ATTEMPTS + 1));
      lockedUntil = now + delayMs;
    }
    loginAttempts.set(key, { count, firstAt: prev.firstAt, lockedUntil });
  }
}

export function clearLoginFailures(ip: string, username: string): void {
  loginAttempts.delete(`ip:${ip}`);
  loginAttempts.delete(`acct:${ip}:${username.toLowerCase()}`);
}

export function clearLoginFailuresForUsername(username: string): void {
  const suffix = `:${username.trim().toLowerCase()}`;
  for (const key of Array.from(loginAttempts.keys())) {
    if (key.endsWith(suffix)) {
      loginAttempts.delete(key);
    }
  }
}

export function checkRegisterRateLimit(ip: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const rec = registerAttempts.get(ip);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  if (now - rec.firstAt > RATE_WINDOW_MS) {
    registerAttempts.delete(ip);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (rec.count >= 5) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.firstAt + RATE_WINDOW_MS - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordRegisterAttempt(ip: string): void {
  const now = Date.now();
  const rec = registerAttempts.get(ip);
  if (!rec || now - rec.firstAt > RATE_WINDOW_MS) {
    registerAttempts.set(ip, { count: 1, firstAt: now, lockedUntil: 0 });
  } else {
    registerAttempts.set(ip, { ...rec, count: rec.count + 1 });
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const digest = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${digest.toString("base64")}`;
}

export function isLegacyPasswordHash(stored: string | null | undefined): boolean {
  if (!stored || typeof stored !== "string") return true;
  const parts = stored.trim().split("$");
  // Current canonical policy: scrypt$N$r$p$<base64Salt>$<base64Digest>
  if (parts.length !== 6 || parts[0] !== "scrypt") return true;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < SCRYPT_N ||
    r < SCRYPT_R ||
    p < SCRYPT_P
  ) {
    return true;
  }
  const saltBytes = decodeHashBytes(parts[4]);
  const digestBytes = decodeHashBytes(parts[5]);
  if (saltBytes.length < 16 || digestBytes.length < SCRYPT_KEYLEN) return true;
  return false;
}

export const INVITE_OUTCOME_NOTE =
  "Registered via owner invite code (workspace access only — no monetary referral bonus or credit).";

function decodeHashBytes(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-f]+$/i.test(trimmed) && trimmed.length % 2 === 0 && trimmed.length >= 16) {
    return Buffer.from(trimmed, "hex");
  }
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Buffer.from(padded, "base64");
}

export function describePasswordHashFormat(stored: string | null | undefined): string {
  if (!stored || typeof stored !== "string") return "missing";
  const parts = stored.split("$");
  if (parts[0] === "pbkdf2") {
    return parts.length === 5
      ? `pbkdf2$${parts[1]}$${parts[2]} (5 parts)`
      : `pbkdf2 (${parts.length} parts)`;
  }
  if (parts[0] === "scrypt") {
    return `scrypt (${parts.length} parts)`;
  }
  if (stored.includes(":")) {
    return `colon-delimited (${stored.split(":").length} parts)`;
  }
  return `unknown (${stored.length} chars)`;
}

async function verifyPbkdf2Variants(
  password: string,
  saltRaw: string,
  expectedRaw: string,
  iterations: number,
  digestAlgo: "sha256" | "sha512" = "sha256",
): Promise<boolean> {
  const expected = decodeHashBytes(expectedRaw);
  if (!expected.length) return false;

  // Try decoded salt bytes (standard current format)
  const saltBytes = decodeHashBytes(saltRaw);
  if (saltBytes.length > 0) {
    const actualBytes = await pbkdf2Async(password, saltBytes, iterations, expected.length, digestAlgo);
    if (actualBytes.length === expected.length && timingSafeEqual(actualBytes, expected)) {
      return true;
    }
  }

  // Fallback: try raw UTF-8 salt string (legacy implementations that passed hex/base64 string directly)
  const actualStr = await pbkdf2Async(password, saltRaw, iterations, expected.length, digestAlgo);
  if (actualStr.length === expected.length && timingSafeEqual(actualStr, expected)) {
    return true;
  }

  // Also check if expectedRaw was decoded as hex when it was actually base64 (rare 32+ char hex-only base64)
  if (/^[0-9a-f]+$/i.test(expectedRaw.trim())) {
    const b64Expected = Buffer.from(expectedRaw.trim(), "base64");
    if (b64Expected.length > 0 && b64Expected.length !== expected.length) {
      const saltB64 = Buffer.from(saltRaw.trim(), "base64");
      const actualB64 = await pbkdf2Async(password, saltB64, iterations, b64Expected.length, digestAlgo);
      if (actualB64.length === b64Expected.length && timingSafeEqual(actualB64, b64Expected)) {
        return true;
      }
    }
  }

  return false;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  if (!stored || typeof stored !== "string") return false;
  const trimmedStored = stored.trim();
  const parts = trimmedStored.split("$");

  // Current format: pbkdf2$sha256$<iterations>$<salt>$<digest>
  if ((parts[0] === "pbkdf2" || parts[0] === "pbkdf2_sha256") && parts.length >= 3) {
    try {
      if (parts.length === 5 && parts[0] === "pbkdf2") {
        const algo = parts[1].toLowerCase() === "sha512" ? "sha512" : "sha256";
        const iterations = Number(parts[2]) || PBKDF2_ITERATIONS;
        return await verifyPbkdf2Variants(password, parts[3], parts[4], iterations, algo);
      }
      if (parts.length === 4) {
        // Legacy 4-part: pbkdf2$<iterations>$<salt>$<digest> or pbkdf2_sha256$<iterations>$<salt>$<digest>
        const iterations = Number(parts[1]) || 100_000;
        return await verifyPbkdf2Variants(password, parts[2], parts[3], iterations, "sha256");
      }
      if (parts.length === 3) {
        for (const iters of [PBKDF2_ITERATIONS, 100_000]) {
          if (await verifyPbkdf2Variants(password, parts[1], parts[2], iters, "sha256")) {
            return true;
          }
        }
      }
    } catch {
      return false;
    }
  }

  // Legacy scrypt formats:
  //   scrypt$<salt>$<hash>
  //   scrypt$<N>$<r>$<p>$<salt>$<hash>
  //   scrypt$v1$<salt>$<hash>
  if (parts[0] === "scrypt") {
    try {
      if (parts.length === 3) {
        const expected = decodeHashBytes(parts[2]);
        if (!expected.length) return false;
        const actualRaw = await scryptAsync(password, parts[1], expected.length);
        if (actualRaw.length === expected.length && timingSafeEqual(actualRaw, expected)) {
          return true;
        }
        const saltBuf = decodeHashBytes(parts[1]);
        const actualBuf = await scryptAsync(password, saltBuf, expected.length);
        return actualBuf.length === expected.length && timingSafeEqual(actualBuf, expected);
      }
      if (parts.length === 4) {
        const expected = decodeHashBytes(parts[3]);
        if (!expected.length) return false;
        const actualRaw = await scryptAsync(password, parts[2], expected.length);
        if (actualRaw.length === expected.length && timingSafeEqual(actualRaw, expected)) {
          return true;
        }
        const saltBuf = decodeHashBytes(parts[2]);
        const actualBuf = await scryptAsync(password, saltBuf, expected.length);
        return actualBuf.length === expected.length && timingSafeEqual(actualBuf, expected);
      }
      if (parts.length === 6) {
        const N = Number(parts[1]) || SCRYPT_N;
        const r = Number(parts[2]) || SCRYPT_R;
        const p = Number(parts[3]) || SCRYPT_P;
        const expected = decodeHashBytes(parts[5]);
        if (!expected.length) return false;
        const opts = { N, r, p, maxmem: Math.max(SCRYPT_MAXMEM, 256 * N * r) };
        // Try decoded salt bytes first (canonical format), then raw string fallback for legacy 6-part hashes
        const saltBuf = decodeHashBytes(parts[4]);
        if (saltBuf.length > 0) {
          const actualBuf = await scryptAsync(password, saltBuf, expected.length, opts);
          if (actualBuf.length === expected.length && timingSafeEqual(actualBuf, expected)) {
            return true;
          }
        }
        const actualRaw = await scryptAsync(password, parts[4], expected.length, opts);
        return actualRaw.length === expected.length && timingSafeEqual(actualRaw, expected);
      }
    } catch {
      return false;
    }
  }

  // Legacy colon-delimited format: <saltHex>:<hashHex> (scrypt or pbkdf2)
  const colonParts = trimmedStored.split(":");
  if (colonParts.length === 2 && colonParts[0] && colonParts[1]) {
    try {
      const expected = decodeHashBytes(colonParts[1]);
      if (!expected.length) return false;
      const actualRaw = await scryptAsync(password, colonParts[0], expected.length);
      if (actualRaw.length === expected.length && timingSafeEqual(actualRaw, expected)) {
        return true;
      }
      const saltBuf = decodeHashBytes(colonParts[0]);
      const actualBuf = await scryptAsync(password, saltBuf, expected.length);
      if (actualBuf.length === expected.length && timingSafeEqual(actualBuf, expected)) {
        return true;
      }
      for (const iters of [100_000, PBKDF2_ITERATIONS]) {
        if (await verifyPbkdf2Variants(password, colonParts[0], colonParts[1], iters, "sha256")) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function newToken(): string {
  return randomBytes(32)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function createSession(
  db: D1LikeDatabase,
  userId: string,
  meta?: { ip?: string | null; userAgent?: string | null; replaceTokens?: string[] },
): Promise<string> {
  const token = newToken();
  const now = Date.now();
  const cleanIp = meta?.ip ? meta.ip.slice(0, 64) : null;
  const cleanUa = meta?.userAgent ? meta.userAgent.slice(0, 200) : null;

  // Prune revoked, expired, or idle sessions before creating a new one
  await pruneStaleSessions(db, userId);

  // Revoke/delete any prior session tokens from the same client cookie/header
  if (meta?.replaceTokens && meta.replaceTokens.length > 0) {
    for (const prevTok of meta.replaceTokens) {
      if (!prevTok) continue;
      await db
        .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash = ?")
        .bind(userId, sha256Hex(prevTok))
        .run()
        .catch(() => {});
    }
  }

  // Prevent session leaks from repeated logins on the exact same IP + User-Agent
  if (cleanIp && cleanUa) {
    await db
      .prepare(
        "DELETE FROM sessions WHERE user_id = ? AND ip = ? AND user_agent = ? AND revoked_at IS NULL",
      )
      .bind(userId, cleanIp, cleanUa)
      .run()
      .catch(() => {});
  }

  await db
    .prepare(
      "INSERT INTO sessions (token_hash, user_id, ip, user_agent, last_seen_at, revoked_at, created_at, expires_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)",
    )
    .bind(
      sha256Hex(token),
      userId,
      cleanIp,
      cleanUa,
      now,
      now,
      now + SESSION_DAYS * 86_400_000,
    )
    .run();
  return token;
}

export async function getSessionUser(
  db: D1LikeDatabase,
  token: string | null,
): Promise<AuthUser | null> {
  if (!token) return null;
  const hash = sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.password_hash, u.is_owner, u.mfa_enabled, u.password_updated_at,
              s.expires_at, s.revoked_at, s.last_seen_at, s.created_at AS session_created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .bind(hash)
    .first<{
      id: string;
      username: string;
      password_hash?: string | null;
      is_owner: number;
      mfa_enabled?: number;
      password_updated_at?: number | null;
      expires_at: number;
      revoked_at?: number | null;
      last_seen_at?: number | null;
      session_created_at?: number | null;
    }>();

  if (!row) return null;
  const now = Date.now();
  const lastActivity = Number(row.last_seen_at ?? row.session_created_at ?? now);
  if (
    row.revoked_at != null ||
    Number(row.expires_at) < now ||
    now - lastActivity > SESSION_IDLE_MS
  ) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run().catch(() => {});
    return null;
  }

  if (!row.last_seen_at || now - Number(row.last_seen_at) > 5 * 60_000) {
    await db
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?")
      .bind(now, hash)
      .run()
      .catch(() => {});
  }

  let invitedByInvite = false;
  try {
    const invRow = await db
      .prepare("SELECT id FROM registration_invites WHERE used_by = ? LIMIT 1")
      .bind(String(row.id))
      .first<{ id?: string }>();
    invitedByInvite = Boolean(invRow?.id);
  } catch {
    invitedByInvite = false;
  }

  return {
    id: String(row.id),
    username: String(row.username),
    isOwner: Number(row.is_owner) === 1,
    mfaEnabled: Number(row.mfa_enabled ?? 0) === 1,
    passwordUpgradeRecommended: isLegacyPasswordHash(row.password_hash),
    invitedByInvite,
    inviteOutcome: invitedByInvite ? INVITE_OUTCOME_NOTE : null,
  };
}

export async function destroySession(
  db: D1LikeDatabase,
  token: string | null,
): Promise<void> {
  if (!token) return;
  await db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ?")
    .bind(Date.now(), sha256Hex(token))
    .run();
}

export async function listUserSessions(
  db: D1LikeDatabase,
  userId: string,
  currentToken: string | null,
): Promise<SessionInfo[]> {
  const currentHash = currentToken ? sha256Hex(currentToken) : "";
  await pruneStaleSessions(db, userId, SESSION_IDLE_MS, currentHash || null);
  const now = Date.now();
  const idleCutoff = now - SESSION_IDLE_MS;
  const rows = (
    await db
      .prepare(
        "SELECT token_hash, user_id, ip, user_agent, last_seen_at, revoked_at, created_at, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? AND COALESCE(last_seen_at, created_at) > ? ORDER BY COALESCE(last_seen_at, created_at) DESC",
      )
      .bind(userId, now, idleCutoff)
      .all<{
        token_hash: string;
        user_id: string;
        ip: string | null;
        user_agent: string | null;
        last_seen_at: number | null;
        revoked_at: number | null;
        created_at: number;
        expires_at: number;
      }>()
  ).results;

  return rows.map((r) => ({
    tokenHash: String(r.token_hash),
    tokenPrefix: String(r.token_hash).slice(0, 12),
    userId: String(r.user_id),
    ip: r.ip ? String(r.ip) : null,
    userAgent: r.user_agent ? String(r.user_agent) : null,
    device: parseDeviceLabel(r.user_agent),
    createdAt: Number(r.created_at),
    lastSeenAt: r.last_seen_at != null ? Number(r.last_seen_at) : null,
    expiresAt: Number(r.expires_at),
    revokedAt: r.revoked_at != null ? Number(r.revoked_at) : null,
    isCurrent: String(r.token_hash) === currentHash,
  }));
}

export async function revokeUserSessionByPrefix(
  db: D1LikeDatabase,
  userId: string,
  prefixOrHash: string,
): Promise<boolean> {
  const target = prefixOrHash.trim();
  if (!target) return false;
  const sessions = await listUserSessions(db, userId, null);
  const match = sessions.find(
    (s) => s.tokenHash === target || s.tokenPrefix === target,
  );
  if (!match) return false;
  await db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND user_id = ?")
    .bind(Date.now(), match.tokenHash, userId)
    .run();
  return true;
}

export async function logoutAllUserDevices(
  db: D1LikeDatabase,
  userId: string,
  keepToken?: string | null,
): Promise<number> {
  const now = Date.now();
  if (keepToken) {
    const res = await db
      .prepare(
        "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL",
      )
      .bind(now, userId, sha256Hex(keepToken))
      .run();
    return Number(res.meta.changes ?? 0);
  }
  const res = await db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
    .bind(now, userId)
    .run();
  return Number(res.meta.changes ?? 0);
}

export function parseAllCookies(
  header: string | undefined,
  name: string,
): string[] {
  if (!header) return [];
  const values: string[] = [];
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k !== name) continue;
    const rawVal = trimmed.slice(eq + 1).trim();
    if (!rawVal) continue;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      if (decoded) values.push(decoded);
    } catch {
      values.push(rawVal);
    }
  }
  return values;
}

export function parseCookie(
  header: string | undefined,
  name: string,
): string | null {
  const all = parseAllCookies(header, name);
  return all[0] ?? null;
}

/**
 * Returns unique candidate session tokens ordered by highest reliability:
 * 1. Explicit `Authorization: Bearer <token>` (active in-memory session token)
 * 2. All `vt_session` cookie values, newest/last first (handles Chrome CHIPS
 *    Partitioned + legacy unpartitioned duplicate cookies in the same header).
 */
export function extractSessionTokens(
  cookieHeader: string | undefined,
  authHeader: string | undefined,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (val: string | null | undefined) => {
    const clean = val?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push(clean);
  };

  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    add(authHeader.replace(/^Bearer\s+/i, ""));
  }

  const cookies = parseAllCookies(cookieHeader, "vt_session");
  for (let i = cookies.length - 1; i >= 0; i--) {
    add(cookies[i]);
  }

  return candidates;
}

export function extractSessionToken(
  cookieHeader: string | undefined,
  authHeader: string | undefined,
): string | null {
  return extractSessionTokens(cookieHeader, authHeader)[0] ?? null;
}

/**
 * Checks every candidate token from Authorization + Cookie headers and returns
 * the first valid active session, preventing stale/legacy cookies from shadowing
 * a newly issued Partitioned cookie or Bearer token.
 */
export async function resolveSessionUser(
  db: D1LikeDatabase,
  cookieHeader: string | undefined,
  authHeader: string | undefined,
): Promise<{ user: AuthUser; token: string } | null> {
  const candidates = extractSessionTokens(cookieHeader, authHeader);
  for (const token of candidates) {
    const user = await getSessionUser(db, token);
    if (user) {
      return { user, token };
    }
  }
  return null;
}

export function sessionCookie(
  token: string | null,
  crossOrigin: boolean,
  maxAgeSeconds = SESSION_DAYS * 86_400,
  secure = crossOrigin,
): string {
  const useCrossSite = secure || crossOrigin;
  const sameSite = useCrossSite ? "None" : "Lax";
  const attrs = [
    "Path=/",
    "HttpOnly",
    ...(useCrossSite ? ["Secure", "Partitioned"] : []),
    `SameSite=${sameSite}`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  return `vt_session=${token ?? ""}; ${attrs.join("; ")}`;
}

/**
 * Emits Set-Cookie clearing headers for both Partitioned and legacy unpartitioned
 * cookie jars so stale cookies cannot survive logout.
 */
export function clearSessionCookies(
  crossOrigin: boolean,
  secure = crossOrigin,
): string[] {
  const headers = [
    "vt_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
  ];
  if (secure || crossOrigin) {
    headers.push("vt_session=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0");
    headers.push("vt_session=; Path=/; HttpOnly; Secure; Partitioned; SameSite=None; Max-Age=0");
  }
  return headers;
}

/**
 * Atomic user registration preventing owner race conditions and enforcing invite-only registration
 * after the initial owner has been created.
 */
export async function registerUserAtomically(
  db: D1LikeDatabase,
  input: {
    username: string;
    password: string;
    inviteCode?: string;
    assignUnownedData?: (ownerId: string) => Promise<void>;
  },
): Promise<
  | { ok: true; user: AuthUser }
  | { ok: false; status: number; error: string }
> {
  const username = input.username.trim();
  if (!username || username.length < 2 || username.length > 48) {
    return { ok: false, status: 400, error: "Username must be 2 to 48 characters." };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(username)) {
    return {
      ok: false,
      status: 400,
      error: "Username may contain only letters, numbers, dots, underscores, and hyphens.",
    };
  }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }

  const existingUser = await db
    .prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
    .bind(username)
    .first();
  if (existingUser) {
    return { ok: false, status: 409, error: "Username already exists." };
  }

  const ownerRow = await db
    .prepare("SELECT id FROM users WHERE is_owner = 1 LIMIT 1")
    .first<{ id?: string }>();
  const totalUsersRow = await db
    .prepare("SELECT COUNT(*) AS n FROM users")
    .first<{ n?: number }>();
  const totalUsers = Number(totalUsersRow?.n ?? 0);
  const ownerExists = Boolean(ownerRow?.id) || totalUsers > 0;

  let inviteId: string | null = null;
  if (ownerExists) {
    const code = input.inviteCode?.trim() ?? "";
    if (!code) {
      return {
        ok: false,
        status: 403,
        error:
          "Public registration is disabled. Ask the workspace owner for an invitation code.",
      };
    }
    const invite = await db
      .prepare(
        "SELECT id, used_at, expires_at FROM registration_invites WHERE code_hash = ?",
      )
      .bind(sha256Hex(code))
      .first<{ id: string; used_at: number | null; expires_at: number }>();
    if (!invite || invite.used_at != null || Number(invite.expires_at) < Date.now()) {
      return {
        ok: false,
        status: 403,
        error: "Invalid or expired invitation code.",
      };
    }
    inviteId = String(invite.id);
  }

  const userId = randomUUID();
  const passwordHash = await hashPassword(input.password);
  const now = Date.now();
  const willBeOwner = !ownerExists;

  try {
    if (inviteId) {
      await db.batch([
        db
          .prepare(
            "INSERT INTO users (id, username, password_hash, is_owner, mfa_enabled, mfa_recovery_hashes, password_updated_at, created_at) VALUES (?, ?, ?, 0, 0, '[]', ?, ?)",
          )
          .bind(userId, username, passwordHash, now, now),
        db
          .prepare(
            "UPDATE registration_invites SET used_by = ?, used_at = ? WHERE id = ? AND used_at IS NULL",
          )
          .bind(userId, now, inviteId),
      ]);
      // Confirm invite was actually claimed by us
      const claimed = await db
        .prepare("SELECT used_by FROM registration_invites WHERE id = ?")
        .bind(inviteId)
        .first<{ used_by?: string | null }>();
      if (claimed?.used_by !== userId) {
        await db.prepare("DELETE FROM users WHERE id = ?").bind(userId).run().catch(() => {});
        return { ok: false, status: 409, error: "Invitation code was already used." };
      }
    } else {
      // Atomic first-owner creation guarded by idx_users_single_owner unique partial index
      await db
        .prepare(
          "INSERT INTO users (id, username, password_hash, is_owner, mfa_enabled, mfa_recovery_hashes, password_updated_at, created_at) VALUES (?, ?, ?, ?, 0, '[]', ?, ?)",
        )
        .bind(userId, username, passwordHash, willBeOwner ? 1 : 0, now, now)
        .run();
      if (willBeOwner && input.assignUnownedData) {
        await input.assignUnownedData(userId);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unique|constraint/i.test(msg)) {
      if (msg.includes("idx_users_single_owner") || willBeOwner) {
        return {
          ok: false,
          status: 409,
          error:
            "Workspace owner was already registered concurrently. An invitation code is now required.",
        };
      }
      return { ok: false, status: 409, error: "Username already exists." };
    }
    throw err;
  }

  return {
    ok: true,
    user: {
      id: userId,
      username,
      isOwner: willBeOwner,
      mfaEnabled: false,
      passwordUpgradeRecommended: false,
      invitedByInvite: Boolean(inviteId),
      inviteOutcome: inviteId ? INVITE_OUTCOME_NOTE : null,
    },
  };
}

export async function getUserRecordById(
  db: D1LikeDatabase,
  userId: string,
): Promise<UserRecord | null> {
  const r = await db
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<Record<string, unknown>>();
  if (!r) return null;
  let recovery: string[] = [];
  try {
    recovery = JSON.parse(String(r.mfa_recovery_hashes ?? "[]"));
  } catch {
    recovery = [];
  }
  return {
    id: String(r.id),
    username: String(r.username),
    passwordHash: String(r.password_hash),
    isOwner: Number(r.is_owner) === 1,
    mfaEnabled: Number(r.mfa_enabled ?? 0) === 1,
    mfaSecret: r.mfa_secret ? String(r.mfa_secret) : null,
    mfaRecoveryHashes: Array.isArray(recovery) ? recovery.map(String) : [],
    passwordUpdatedAt: r.password_updated_at != null ? Number(r.password_updated_at) : null,
    createdAt: Number(r.created_at),
  };
}

export async function listWorkspaceUsers(
  db: D1LikeDatabase,
): Promise<WorkspaceUserSummary[]> {
  const rows = (
    await db
      .prepare(
        `SELECT u.id, u.username, u.password_hash, u.is_owner, u.mfa_enabled, u.password_updated_at, u.created_at,
                EXISTS(SELECT 1 FROM registration_invites ri WHERE ri.used_by = u.id) AS invited
         FROM users u
         ORDER BY u.is_owner DESC, u.created_at ASC`,
      )
      .all<Record<string, unknown>>()
  ).results;

  return rows.map((r) => {
    const hash = r.password_hash ? String(r.password_hash) : "";
    return {
      id: String(r.id),
      username: String(r.username),
      isOwner: Number(r.is_owner) === 1,
      mfaEnabled: Number(r.mfa_enabled ?? 0) === 1,
      invitedByInvite: Boolean(r.invited && Number(r.invited) !== 0),
      passwordUpgradeRecommended: isLegacyPasswordHash(hash),
      passwordUpdatedAt: r.password_updated_at != null ? Number(r.password_updated_at) : null,
      createdAt: Number(r.created_at),
    };
  });
}

export async function listPasswordResetAudit(
  db: D1LikeDatabase,
  limit = 25,
): Promise<PasswordResetAuditEntry[]> {
  try {
    const rows = (
      await db
        .prepare("SELECT * FROM password_reset_audit ORDER BY created_at DESC LIMIT ?")
        .bind(limit)
        .all<Record<string, unknown>>()
    ).results;
    return rows.map((r) => ({
      id: String(r.id),
      targetUserId: String(r.target_user_id),
      targetUsername: String(r.target_username),
      actorUserId: String(r.actor_user_id),
      actorUsername: String(r.actor_username),
      reason: r.reason ? String(r.reason) : null,
      sessionsRevoked: Number(r.sessions_revoked ?? 0),
      createdAt: Number(r.created_at),
    }));
  } catch {
    return [];
  }
}

export async function adminResetUserPassword(
  db: D1LikeDatabase,
  input: {
    targetUserId: string;
    newPassword: string;
    actor: { id: string; username: string };
    reason?: string | null;
  },
): Promise<
  | { ok: true; audit: PasswordResetAuditEntry }
  | { ok: false; status: number; error: string }
> {
  if (!input.newPassword || input.newPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  const target = await getUserRecordById(db, input.targetUserId);
  if (!target) {
    return { ok: false, status: 404, error: "User not found." };
  }
  const now = Date.now();
  const nextHash = await hashPassword(input.newPassword);
  await db
    .prepare("UPDATE users SET password_hash = ?, password_updated_at = ? WHERE id = ?")
    .bind(nextHash, now, target.id)
    .run();

  const sessionsRevoked = await logoutAllUserDevices(db, target.id);
  clearLoginFailuresForUsername(target.username);

  const audit: PasswordResetAuditEntry = {
    id: randomUUID(),
    targetUserId: target.id,
    targetUsername: target.username,
    actorUserId: input.actor.id,
    actorUsername: input.actor.username,
    reason: input.reason?.trim() ? input.reason.trim().slice(0, 240) : "Owner password reset",
    sessionsRevoked,
    createdAt: now,
  };

  await db
    .prepare(
      "INSERT INTO password_reset_audit (id, target_user_id, target_username, actor_user_id, actor_username, reason, sessions_revoked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      audit.id,
      audit.targetUserId,
      audit.targetUsername,
      audit.actorUserId,
      audit.actorUsername,
      audit.reason,
      audit.sessionsRevoked,
      audit.createdAt,
    )
    .run();

  return { ok: true, audit };
}

// --- RFC 6238 TOTP (Base32 + HMAC-SHA1) ---

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function buildOtpAuthUri(username: string, secret: string): string {
  const issuer = encodeURIComponent("Vibe Trading");
  const acct = encodeURIComponent(username);
  return `otpauth://totp/${issuer}:${acct}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export function computeTotpCode(secret: string, timeMs = Date.now()): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timeMs / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export function verifyTotpCode(
  secret: string,
  codeInput: string,
  timeMs = Date.now(),
  windowSteps = 1,
): boolean {
  const clean = codeInput.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  for (let w = -windowSteps; w <= windowSteps; w++) {
    const candidate = computeTotpCode(secret, timeMs + w * 30_000);
    if (timingSafeEqual(Buffer.from(candidate), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 6): {
  plain: string[];
  hashes: string[];
} {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = randomBytes(5).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    plain.push(formatted);
    hashes.push(sha256Hex(formatted));
  }
  return { plain, hashes };
}
