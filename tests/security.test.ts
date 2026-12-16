import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServerApp } from "../server/app.ts";
import { createDatabase, DatabaseStartupError } from "../server/db/factory.ts";
import { D1DatabaseShim } from "../server/db/sqlite.ts";
import { createRepo } from "../server/repo.ts";
import { dispatchNotification } from "../server/alerts/service.ts";
import {
  clearAuthRateLimiters,
  computeTotpCode,
  hashPassword,
  isLegacyPasswordHash,
  sha256Hex,
  verifyPassword,
} from "../server/security/auth.ts";
import {
  configureVaultKey,
  decryptCredentials,
  encryptCredentials,
  generateVaultKey,
  initializeVault,
  repairVaultKeyIfEmpty,
  rotateVaultKey,
  VaultError,
} from "../server/security/vault.ts";
import { marketClock } from "../server/market/time.ts";
import { setPaperProviders } from "../server/trading/paper.ts";
import { setRiskQuoteProvider } from "../server/risk/manager.ts";
import type { MarketKind } from "../server/types.ts";

interface ApiResponse<T = any> {
  status: number;
  body: T;
  cookies: string[];
  headers: http.IncomingHttpHeaders;
}

async function callApi<T = any>(
  baseUrl: string,
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse<T>> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return {
    status: res.status,
    body,
    cookies: setCookie,
    headers: Object.fromEntries(res.headers.entries()),
  };
}

function extractSessionCookie(cookies: string[]): string {
  for (const c of cookies) {
    const first = c.split(";")[0];
    if (first.startsWith("vt_session=")) return first;
  }
  return "";
}

async function setupIsolatedServer() {
  clearAuthRateLimiters();
  const dir = mkdtempSync(join(tmpdir(), "vibe-sec-"));
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const key = generateVaultKey();
  configureVaultKey(key, "ready", null);

  setRiskQuoteProvider(async (symbol) => ({
    price: symbol.includes("JPY") ? 150.0 : symbol.includes("EUR") ? 1.1 : 180.0,
    currency: "USD",
    bid: null,
    ask: null,
  }));
  setPaperProviders({
    clock: (market: MarketKind) => ({
      market,
      open: true,
      phase: "open" as const,
      label: "Test open session",
      localTime: "12:00",
      timezone: "UTC",
    }),
    quote: async (symbol) => ({
      symbol,
      market: symbol.includes("=X") ? "forex" : "us",
      price: symbol.includes("JPY") ? 150.0 : symbol.includes("EUR") ? 1.1 : 180.0,
      currency: "USD",
      source: "mock",
    }),
  });

  const app = createServerApp({
    DB: db,
    DATA_DIR: dir,
    ALLOWED_ORIGINS: "https://trusted.example",
    VAULT_KEY: key,
    VAULT_STATUS: "ready",
    VAULT_ERROR: null,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cleanup = async () => {
    setPaperProviders({ clock: marketClock });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { baseUrl, db, dir, key, cleanup };
}

test("unauthenticated API access returns 401 and allows public health check", async () => {
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    const health = await callApi(baseUrl, "/api");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);

    const sig = await callApi(baseUrl, "/api/signals");
    assert.equal(sig.status, 401);

    const acc = await callApi(baseUrl, "/api/paper/accounts");
    assert.equal(acc.status, 401);
  } finally {
    await cleanup();
  }
});

test("CSRF & Origin middleware rejects untrusted origins/referers and missing cross-origin CSRF header", async () => {
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    const evilOrigin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { Origin: "https://evil.attacker" },
      body: { mode: "register", username: "owner1", password: "StrongPassword123!" },
    });
    assert.equal(evilOrigin.status, 403);

    const evilReferer = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { Referer: "https://evil.attacker/form.html" },
      body: { mode: "register", username: "owner1", password: "StrongPassword123!" },
    });
    assert.equal(evilReferer.status, 403);

    // Register owner cleanly from same-origin
    const reg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "owner1", password: "StrongPassword123!" },
    });
    assert.equal(reg.status, 201);
    const ownerCookie = extractSessionCookie(reg.cookies);

    // Allowed cross-origin without X-Vibe-CSRF header when cookie is present -> blocked 403
    const missingHeader = await callApi(baseUrl, "/api/paper/accounts", {
      method: "POST",
      cookie: ownerCookie,
      headers: { Origin: "https://trusted.example" },
      body: { name: "Test", startingCash: 50000 },
    });
    assert.equal(missingHeader.status, 403);

    // Allowed cross-origin WITH X-Vibe-CSRF header -> allowed 201
    const validCrossOrigin = await callApi(baseUrl, "/api/paper/accounts", {
      method: "POST",
      cookie: ownerCookie,
      headers: { Origin: "https://trusted.example", "X-Vibe-CSRF": "1" },
      body: { name: "Test", startingCash: 50000 },
    });
    assert.equal(validCrossOrigin.status, 201);
    assert.equal(validCrossOrigin.headers["access-control-allow-origin"], "https://trusted.example");
  } finally {
    await cleanup();
  }
});

test("atomic first-owner registration prevents race conditions and enforces invite-only afterwards", async () => {
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    // Reject short <12 char password
    const shortPw = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "alice", password: "short" },
    });
    assert.equal(shortPw.status, 400);

    // Fire two concurrent first-user registrations
    const [r1, r2] = await Promise.all([
      callApi(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { mode: "register", username: "alice", password: "AlicePassword123!" },
      }),
      callApi(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { mode: "register", username: "bob", password: "BobPassword123!" },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.equal(statuses[0], 201);
    assert.ok(statuses[1] === 403 || statuses[1] === 409);

    const winner = r1.status === 201 ? r1 : r2;
    assert.equal(winner.body.user.isOwner, true);
    const ownerCookie = extractSessionCookie(winner.cookies);

    // Third public registration without invite fails with 403
    const publicReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "charlie", password: "CharliePassword123!" },
    });
    assert.equal(publicReg.status, 403);

    // Owner generates single-use invite
    const inv = await callApi(baseUrl, "/api/auth/invites", {
      method: "POST",
      cookie: ownerCookie,
      body: { expiresInHours: 24 },
    });
    assert.equal(inv.status, 201);
    const code = inv.body.code as string;

    // Invited user registers as non-owner
    const invited = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "register",
        username: "charlie",
        password: "CharliePassword123!",
        inviteCode: code,
      },
    });
    assert.equal(invited.status, 201);
    assert.equal(invited.body.user.isOwner, false);

    // Reusing the same invite code fails (use distinct IP to verify 403 invite rejection rather than 429 rate-limit)
    clearAuthRateLimiters();
    const reuse = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "register",
        username: "dave",
        password: "DavePassword123!",
        inviteCode: code,
      },
    });
    assert.equal(reuse.status, 403);
  } finally {
    await cleanup();
  }
});

test("cross-user isolation, permission escalation, and global kill switch enforcement", async () => {
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    const ownerReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "owner", password: "OwnerPassword123!" },
    });
    const ownerCookie = extractSessionCookie(ownerReg.cookies);

    const inv = await callApi(baseUrl, "/api/auth/invites", {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });
    const traderReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "register",
        username: "trader",
        password: "TraderPassword123!",
        inviteCode: inv.body.code,
      },
    });
    const traderCookie = extractSessionCookie(traderReg.cookies);

    // Owner creates paper account & connection
    const ownerAcc = await callApi(baseUrl, "/api/paper/accounts", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Owner Vault Account", startingCash: 100000 },
    });
    const ownerAccId = ownerAcc.body.account.id as string;

    const ownerConn = await callApi(baseUrl, "/api/connections", {
      method: "POST",
      cookie: ownerCookie,
      body: {
        brokerId: "alpaca",
        name: "Secret Alpaca",
        environment: "paper",
        credentials: { apiKey: "PK_SECRET_123", apiSecret: "SK_SECRET_999" },
      },
    });
    assert.equal(ownerConn.status, 201);
    const connId = ownerConn.body.connection.id as string;

    // Broker list masks credentials & never returns plaintext secrets
    const connList = await callApi(baseUrl, "/api/connections", { cookie: ownerCookie });
    assert.equal(JSON.stringify(connList.body).includes("SK_SECRET_999"), false);

    // Live order route is intentionally disabled with 403
    const liveAttempt = await callApi(baseUrl, `/api/connections/${connId}/live-order`, {
      method: "POST",
      cookie: ownerCookie,
      body: { symbol: "AAPL", side: "buy", qty: 1 },
    });
    assert.equal(liveAttempt.status, 403);

    // Cross-user isolation: trader cannot read owner's paper account or delete owner's connection
    const crossSnap = await callApi(
      baseUrl,
      `/api/paper/accounts/${ownerAccId}/snapshot`,
      { cookie: traderCookie },
    );
    assert.equal(crossSnap.status, 404);

    // Permission escalation: non-owner cannot engage global kill switch or create invites
    const nonOwnerKs = await callApi(baseUrl, "/api/settings/kill-switch", {
      method: "POST",
      cookie: traderCookie,
      body: { engaged: true },
    });
    assert.equal(nonOwnerKs.status, 403);

    const nonOwnerInvite = await callApi(baseUrl, "/api/auth/invites", {
      method: "POST",
      cookie: traderCookie,
      body: {},
    });
    assert.equal(nonOwnerInvite.status, 403);

    // Trader creates own account
    const traderAcc = await callApi(baseUrl, "/api/paper/accounts", {
      method: "POST",
      cookie: traderCookie,
      body: { name: "Trader Account", startingCash: 50000 },
    });
    const traderAccId = traderAcc.body.account.id as string;

    // Owner engages GLOBAL kill switch
    const engage = await callApi(baseUrl, "/api/settings/kill-switch", {
      method: "POST",
      cookie: ownerCookie,
      body: { engaged: true, reason: "Volatility circuit breaker" },
    });
    assert.equal(engage.status, 200);
    assert.equal(engage.body.global.engaged, true);

    // Trader's paper order is blocked server-side by the global kill switch
    const blockedOrder = await callApi(baseUrl, "/api/paper/order", {
      method: "POST",
      cookie: traderCookie,
      body: {
        accountId: traderAccId,
        symbol: "AAPL",
        side: "buy",
        type: "market",
        qty: 5,
      },
    });
    assert.equal(blockedOrder.status, 403);
    assert.match(String(blockedOrder.body.error), /kill switch/i);
  } finally {
    await cleanup();
  }
});

test("session revocation, expiration, password change, rate limiting, and TOTP MFA", async () => {
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "mfauser", password: "InitialPassword123!" },
    });

    // Two concurrent logins from two devices -> two sessions
    const s1 = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "User-Agent": "Desktop-Chrome/126.0" },
      body: { mode: "login", username: "mfauser", password: "InitialPassword123!" },
    });
    const s2 = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "User-Agent": "Mobile-Safari/18.0" },
      body: { mode: "login", username: "mfauser", password: "InitialPassword123!" },
    });
    const c1 = extractSessionCookie(s1.cookies);
    const c2 = extractSessionCookie(s2.cookies);

    const sessions = await callApi(baseUrl, "/api/auth/sessions", { cookie: c1 });
    assert.equal(sessions.body.sessions.length >= 2, true);

    // Password change revokes other sessions
    const pwRes = await callApi(baseUrl, "/api/auth/password", {
      method: "POST",
      cookie: c1,
      body: {
        currentPassword: "InitialPassword123!",
        newPassword: "RotatedPassword456!",
        revokeOtherSessions: true,
      },
    });
    assert.equal(pwRes.status, 200);

    // Old cookie c2 is now unauthorized 401
    const revokedCheck = await callApi(baseUrl, "/api/signals", { cookie: c2 });
    assert.equal(revokedCheck.status, 401);

    // Invalid cookie returns 401
    const invalidCheck = await callApi(baseUrl, "/api/signals", {
      cookie: "vt_session=invalid_token_xyz",
    });
    assert.equal(invalidCheck.status, 401);

    // Setup and verify TOTP MFA
    const setup = await callApi(baseUrl, "/api/auth/mfa/setup", {
      method: "POST",
      cookie: c1,
      body: {},
    });
    assert.equal(setup.status, 200);
    const code = computeTotpCode(setup.body.secret);
    const verify = await callApi(baseUrl, "/api/auth/mfa/verify", {
      method: "POST",
      cookie: c1,
      body: { code },
    });
    assert.equal(verify.body.mfaEnabled, true);

    // Login without TOTP returns mfaRequired
    const noMfaLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "mfauser", password: "RotatedPassword456!" },
    });
    assert.equal(noMfaLogin.body.mfaRequired, true);

    // Login WITH TOTP succeeds
    const validMfaLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "login",
        username: "mfauser",
        password: "RotatedPassword456!",
        totpCode: computeTotpCode(setup.body.secret),
      },
    });
    assert.equal(validMfaLogin.status, 200);
    assert.equal(validMfaLogin.body.ok, true);

    // Expired session row returns 401
    const c3 = extractSessionCookie(validMfaLogin.cookies);
    const rawToken = c3.replace("vt_session=", "");
    await db
      .prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
      .bind(Date.now() - 10_000, sha256Hex(rawToken))
      .run();
    const expiredCheck = await callApi(baseUrl, "/api/signals", { cookie: c3 });
    assert.equal(expiredCheck.status, 401);

    // Rate limiting triggers 429 on repeated bad passwords
    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const attempt = await callApi(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { mode: "login", username: "mfauser", password: "WrongPassword123!" },
      });
      if (attempt.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  } finally {
    await cleanup();
  }
});

test("vault AES-GCM detects tampering/missing key and cleanly rotates keys", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-vault-"));
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const prevEnvKey = process.env.VAULT_KEY;
  delete process.env.VAULT_KEY;

  try {
    const key1 = generateVaultKey();
    configureVaultKey(key1, "ready", null);
    const enc = await encryptCredentials({ apiKey: "MY_KEY_1", apiSecret: "MY_SECRET_1" }, key1);

    // Wrong key triggers VaultError
    const wrongKey = generateVaultKey();
    await assert.rejects(
      () => decryptCredentials(enc, wrongKey),
      (err: unknown) => err instanceof VaultError && err.code === "VAULT_DECRYPT_FAILED",
    );

    // Tampered ciphertext triggers VaultError
    const parsed = JSON.parse(enc) as Record<string, string>;
    const parts = parsed.apiSecret.split(":");
    parts[2] = parts[2].slice(0, -4) + "AAAA";
    const tampered = JSON.stringify({ ...parsed, apiSecret: parts.join(":") });
    await assert.rejects(
      () => decryptCredentials(tampered, key1),
      (err: unknown) => err instanceof VaultError && err.code === "VAULT_DECRYPT_FAILED",
    );

    // Store row and test missing key protection (does NOT silently overwrite!)
    await db
      .prepare(
        "INSERT INTO broker_connections (id, user_id, broker_id, name, environment, credentials, mandate, status, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', 'saved', ?)",
      )
      .bind("conn_1", "u_1", "alpaca", "Alpaca", "paper", enc, Date.now())
      .run();

    const initMissing = await initializeVault(db, dir);
    assert.equal(initMissing.status, "missing_for_existing_vault");

    // Restore key1 and rotate to key2
    configureVaultKey(key1, "ready", null);
    const key2 = generateVaultKey();
    const rot = await rotateVaultKey(db, dir, key2);
    assert.equal(rot.rotatedConnections, 1);

    const row = await db
      .prepare("SELECT credentials FROM broker_connections WHERE id = ?")
      .bind("conn_1")
      .first<{ credentials: string }>();
    const decryptedAfter = await decryptCredentials(row!.credentials, key2);
    assert.equal(decryptedAfter.apiSecret, "MY_SECRET_1");

    // BUG-10: repairVaultKeyIfEmpty refuses when encrypted rows exist, succeeds when empty
    await assert.rejects(
      () => repairVaultKeyIfEmpty(db, dir),
      (err: unknown) => err instanceof VaultError && err.code === "VAULT_KEY_INVALID",
    );
    await db.prepare("DELETE FROM broker_connections").run();
    const repaired = await repairVaultKeyIfEmpty(db, dir);
    assert.equal(repaired.repaired, true);
    assert.equal(repaired.status, "ready");
  } finally {
    if (prevEnvKey !== undefined) process.env.VAULT_KEY = prevEnvKey;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BUG-10, BUG-23, BUG-34, BUG-35: password upgrade flag, 2FA live broker gate, PATCH protective order, notification unread count, and invite outcome", async () => {
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    const ownerReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "secowner", password: "OwnerStrongPassword123!" },
    });
    assert.equal(ownerReg.status, 201);
    const ownerCookie = extractSessionCookie(ownerReg.cookies);

    // BUG-10: Account with valid PBKDF2-150k hash and NULL password_updated_at must NOT trigger false passwordUpgradeRecommended
    await db.prepare("UPDATE users SET password_updated_at = NULL WHERE username = ?").bind("secowner").run();
    const me = await callApi(baseUrl, "/api/auth/me", { cookie: ownerCookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.passwordUpgradeRecommended, false);

    // BUG-10: Live broker connection blocked with 403 until 2FA is enabled
    const liveNo2fa = await callApi(baseUrl, "/api/connections", {
      method: "POST",
      cookie: ownerCookie,
      body: {
        brokerId: "alpaca",
        name: "Live Alpaca",
        environment: "live",
        credentials: { apiKey: "PK_LIVE", apiSecret: "SK_LIVE" },
      },
    });
    assert.equal(liveNo2fa.status, 403);
    assert.match(String(liveNo2fa.body.error), /2fa|two-factor/i);

    // BUG-35: Invited user receives invitedByInvite + inviteOutcome on register and /api/auth/me
    const inv = await callApi(baseUrl, "/api/auth/invites", {
      method: "POST",
      cookie: ownerCookie,
      body: { expiresInHours: 24 },
    });
    assert.equal(inv.status, 201);
    const invitedReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "register",
        username: "invitedtrader",
        password: "InvitedStrongPassword123!",
        inviteCode: inv.body.code,
      },
    });
    assert.equal(invitedReg.status, 201);
    assert.equal(invitedReg.body.user.invitedByInvite, true);
    assert.match(String(invitedReg.body.user.inviteOutcome), /workspace access only/i);
    const invitedCookie = extractSessionCookie(invitedReg.cookies);
    const invitedMe = await callApi(baseUrl, "/api/auth/me", { cookie: invitedCookie });
    assert.equal(invitedMe.body.user.invitedByInvite, true);
    assert.match(String(invitedMe.body.user.inviteOutcome), /workspace access only/i);

    // BUG-23: PATCH /api/paper/protective/:id validates side geometry and updates trigger in place
    const accRes = await callApi(baseUrl, "/api/paper/accounts", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "ProtEdit", startingCash: 100_000 },
    });
    const accId = accRes.body.account.id as string;
    const ordRes = await callApi(baseUrl, "/api/paper/order", {
      method: "POST",
      cookie: ownerCookie,
      body: {
        accountId: accId,
        symbol: "AAPL",
        side: "buy",
        type: "market",
        qty: 50,
        stopLoss: 170,
        takeProfit: 195,
      },
    });
    assert.equal(ordRes.status, 200);
    const snapRes = await callApi(baseUrl, `/api/paper/accounts/${accId}/snapshot`, {
      cookie: ownerCookie,
    });
    const protOrders = (snapRes.body.account?.protectiveOrders ?? []) as Array<{
      id: string;
      kind: string;
    }>;
    const slOrder = protOrders.find((p) => p.kind === "sl");
    assert.ok(slOrder);

    // Invalid SL above live price (180) for long -> 400
    const badPatch = await callApi(baseUrl, `/api/paper/protective/${slOrder.id}`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: { triggerPrice: 190 },
    });
    assert.equal(badPatch.status, 400);

    // Valid SL update -> 200
    const goodPatch = await callApi(baseUrl, `/api/paper/protective/${slOrder.id}`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: { triggerPrice: 174 },
    });
    assert.equal(goodPatch.status, 200);
    assert.equal(goodPatch.body.order.triggerPrice, 174);

    // BUG-34: Authoritative server unread notification count + delete accuracy
    const notifRes = await callApi(baseUrl, "/api/notifications", { cookie: ownerCookie });
    assert.equal(notifRes.status, 200);
    assert.equal(typeof notifRes.body.unread, "number");
    assert.ok(notifRes.body.unread >= 1);
    const firstNotifId = notifRes.body.notifications[0].id as string;
    const delRes = await callApi(baseUrl, `/api/notifications/${firstNotifId}`, {
      method: "DELETE",
      cookie: ownerCookie,
    });
    assert.equal(delRes.status, 200);
    const notifAfter = await callApi(baseUrl, "/api/notifications", { cookie: ownerCookie });
    assert.equal(notifAfter.body.unread, notifRes.body.unread - 1);
  } finally {
    await cleanup();
  }
});

test("legacy scrypt password hashes login and upgrade, Bearer token authenticates without cookies, and HTTPS origin emits Partitioned cookie", async () => {
  const { scryptSync, randomBytes } = await import("node:crypto");
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    // Seed a legacy scrypt-hashed user (scrypt$<hexSalt>$<hexHash>) directly in DB
    const salt = randomBytes(16).toString("hex");
    const derived = scryptSync("LegacyScryptPass123!", salt, 64).toString("hex");
    const legacyHash = `scrypt$${salt}$${derived}`;
    await db
      .prepare(
        "INSERT INTO users (id, username, password_hash, is_owner, mfa_enabled, mfa_recovery_hashes, password_updated_at, created_at) VALUES (?, ?, ?, 1, 0, '[]', NULL, ?)",
      )
      .bind("legacy_u1", "legacyuser", legacyHash, Date.now())
      .run();

    // Login from HTTPS allowed origin (no x-forwarded-proto header) -> still sets Secure; SameSite=None; Partitioned
    const login = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { Origin: "https://trusted.example", "X-Vibe-CSRF": "1" },
      body: { mode: "login", username: "legacyuser", password: "LegacyScryptPass123!" },
    });
    assert.equal(login.status, 200);
    assert.equal(login.body.ok, true);
    assert.ok(typeof login.body.sessionToken === "string" && login.body.sessionToken.length > 20);
    const setCookieHeader = login.cookies.join("; ");
    assert.match(setCookieHeader, /SameSite=None/i);
    assert.match(setCookieHeader, /Secure/i);
    assert.match(setCookieHeader, /Partitioned/i);

    // Password hash transparently upgraded to canonical scrypt$16384$8$1
    const upgraded = await db
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .bind("legacy_u1")
      .first<{ password_hash: string }>();
    assert.ok(upgraded?.password_hash.startsWith("scrypt$16384$8$1$"));
    assert.equal(isLegacyPasswordHash(upgraded?.password_hash ?? ""), false);

    // Bearer token authenticates /api/auth/me and protected routes even when browser withholds cookies
    const meBearer = await callApi(baseUrl, "/api/auth/me", {
      headers: { Authorization: `Bearer ${login.body.sessionToken}` },
    });
    assert.equal(meBearer.status, 200);
    assert.equal(meBearer.body.authenticated, true);
    assert.equal(meBearer.body.user.username, "legacyuser");

    const sigBearer = await callApi(baseUrl, "/api/signals", {
      headers: { Authorization: `Bearer ${login.body.sessionToken}` },
    });
    assert.equal(sigBearer.status, 200);
  } finally {
    await cleanup();
  }
});

test("duplicate stale vt_session cookies do not shadow valid Partitioned cookie or Bearer token, and logout clears all jars", async () => {
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    const reg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { Origin: "https://trusted.example", "X-Vibe-CSRF": "1" },
      body: {
        mode: "register",
        username: "dupcookieowner",
        password: "StrongPassword12345!",
      },
    });
    assert.equal(reg.status, 201);
    const liveToken = reg.body.sessionToken as string;
    assert.ok(liveToken && liveToken.length > 20);

    // 1. Stale legacy cookie precedes valid Partitioned cookie (Chrome CHIPS scenario), no Bearer
    const dupMe = await callApi(baseUrl, "/api/auth/me", {
      headers: { Cookie: `vt_session=stale_expired_cookie; vt_session=${liveToken}` },
    });
    assert.equal(dupMe.status, 200);
    assert.equal(dupMe.body.authenticated, true);
    assert.equal(dupMe.body.user.username, "dupcookieowner");

    const dupSig = await callApi(baseUrl, "/api/signals", {
      headers: { Cookie: `vt_session=stale_expired_cookie; vt_session=${liveToken}` },
    });
    assert.equal(dupSig.status, 200);

    // 2. Valid cookie precedes stale cookie
    const revDupSig = await callApi(baseUrl, "/api/signals", {
      headers: { Cookie: `vt_session=${liveToken}; vt_session=stale_expired_cookie` },
    });
    assert.equal(revDupSig.status, 200);

    // 3. Stale cookie only + valid Authorization Bearer token
    const bearerOverStaleMe = await callApi(baseUrl, "/api/auth/me", {
      headers: {
        Cookie: "vt_session=stale_expired_cookie",
        Authorization: `Bearer ${liveToken}`,
      },
    });
    assert.equal(bearerOverStaleMe.status, 200);
    assert.equal(bearerOverStaleMe.body.authenticated, true);

    const bearerOverStaleSig = await callApi(baseUrl, "/api/signals", {
      headers: {
        Cookie: "vt_session=stale_expired_cookie",
        Authorization: `Bearer ${liveToken}`,
      },
    });
    assert.equal(bearerOverStaleSig.status, 200);

    // 4. Logout with stale cookie preceding live token revokes the live token and clears both cookie jars
    const logout = await callApi(baseUrl, "/api/auth/me", {
      method: "DELETE",
      headers: {
        Origin: "https://trusted.example",
        "X-Vibe-CSRF": "1",
        Cookie: `vt_session=stale_expired_cookie; vt_session=${liveToken}`,
      },
    });
    assert.equal(logout.status, 200);
    assert.ok(logout.cookies.some((c) => /SameSite=Lax/i.test(c) && /Max-Age=0/i.test(c)));
    assert.ok(logout.cookies.some((c) => /Partitioned/i.test(c) && /Max-Age=0/i.test(c)));

    const afterLogout = await callApi(baseUrl, "/api/signals", {
      headers: { Authorization: `Bearer ${liveToken}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await cleanup();
  }
});

test("Bug 3: passphrase VAULT_KEY (>=16 chars) initializes as ready and live broker connections require both ready vault and 2FA", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-vault-pass-"));
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  const prevEnvKey = process.env.VAULT_KEY;

  try {
    // Short passphrase (<16 chars) is rejected as invalid_key
    process.env.VAULT_KEY = "shortkey";
    const badInit = await initializeVault(db, dir);
    assert.equal(badInit.status, "invalid_key");

    // Passphrase >= 16 chars derives a deterministic 32-byte AES-256-GCM key and is healthy
    process.env.VAULT_KEY = "my-strong-production-vault-passphrase-2026!";
    const okInit = await initializeVault(db, dir);
    assert.equal(okInit.status, "ready");
    assert.ok(okInit.key);

    const enc = await encryptCredentials({ apiKey: "PK_PASS", apiSecret: "SK_PASS" }, okInit.key);
    const dec = await decryptCredentials(enc, okInit.key);
    assert.equal(dec.apiKey, "PK_PASS");
    assert.equal(dec.apiSecret, "SK_PASS");
  } finally {
    if (prevEnvKey !== undefined) process.env.VAULT_KEY = prevEnvKey;
    else delete process.env.VAULT_KEY;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Live broker connection requires vault ready + 2FA enabled
  const { baseUrl, cleanup } = await setupIsolatedServer();
  try {
    const ownerReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "vaultowner", password: "StrongPassword123!" },
    });
    const cookie = extractSessionCookie(ownerReg.cookies);

    // Enable 2FA end to end
    const setup = await callApi(baseUrl, "/api/auth/mfa/setup", {
      method: "POST",
      cookie,
      body: {},
    });
    assert.equal(setup.status, 200);
    const verify = await callApi(baseUrl, "/api/auth/mfa/verify", {
      method: "POST",
      cookie,
      body: { code: computeTotpCode(setup.body.secret) },
    });
    assert.equal(verify.status, 200);
    assert.equal(verify.body.mfaEnabled, true);

    // With vault ready + 2FA enabled, saving a live broker connection succeeds (read-only; live routing stays 403)
    const liveConn = await callApi(baseUrl, "/api/connections", {
      method: "POST",
      cookie,
      body: {
        brokerId: "alpaca",
        name: "Live Read-Only Alpaca",
        environment: "live",
        credentials: { apiKey: "PK_LIVE_OK", apiSecret: "SK_LIVE_OK" },
      },
    });
    assert.equal(liveConn.status, 201);
    const liveRoute = await callApi(
      baseUrl,
      `/api/connections/${liveConn.body.connection.id}/live-order`,
      { method: "POST", cookie, body: { symbol: "AAPL", side: "buy", qty: 1 } },
    );
    assert.equal(liveRoute.status, 403);
  } finally {
    await cleanup();
  }
});

test("Bug 4: invite-created user signs out and signs back in with same password, legacy 4-part PBKDF2 verifies, and owner password reset works with audit log", async () => {
  const { pbkdf2Sync, randomBytes } = await import("node:crypto");
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    const ownerReg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "owneradmin", password: "OwnerAdminPassword123!" },
    });
    assert.equal(ownerReg.status, 201);
    const ownerCookie = extractSessionCookie(ownerReg.cookies);

    const inv = await callApi(baseUrl, "/api/auth/invites", {
      method: "POST",
      cookie: ownerCookie,
      body: { expiresInHours: 24 },
    });
    assert.equal(inv.status, 201);

    // 1. Register via invite
    const invitePassword = "MuseInvitePassword2026!";
    const reg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "register",
        username: "muse-test-repro",
        password: invitePassword,
        inviteCode: inv.body.code,
      },
    });
    assert.equal(reg.status, 201);
    const userCookie = extractSessionCookie(reg.cookies);
    const invitedUserId = reg.body.user.id as string;

    // 2. Sign out
    const logout = await callApi(baseUrl, "/api/auth/me", {
      method: "DELETE",
      cookie: userCookie,
    });
    assert.equal(logout.status, 200);

    // 3. Sign back in with exact same password
    const relogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: {
        mode: "login",
        username: "muse-test-repro",
        password: invitePassword,
      },
    });
    assert.equal(relogin.status, 200);
    assert.equal(relogin.body.ok, true);
    const reloginCookie = extractSessionCookie(relogin.cookies);

    // 4. Legacy 4-part PBKDF2 hash (pbkdf2$<iter>$<saltHex>$<hashHex>) also verifies & upgrades
    const rawSalt = randomBytes(16);
    const legacyIter = 100_000;
    const legacyDerived = pbkdf2Sync("Legacy4PartPass123!", rawSalt, legacyIter, 32, "sha256").toString("hex");
    await db
      .prepare(
        "INSERT INTO users (id, username, password_hash, is_owner, mfa_enabled, mfa_recovery_hashes, password_updated_at, created_at) VALUES (?, ?, ?, 0, 0, '[]', NULL, ?)",
      )
      .bind(
        "legacy_4part_u",
        "legacy4part",
        `pbkdf2$${legacyIter}$${rawSalt.toString("hex")}$${legacyDerived}`,
        Date.now(),
      )
      .run();

    const legacyLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "legacy4part", password: "Legacy4PartPass123!" },
    });
    assert.equal(legacyLogin.status, 200);
    assert.equal(legacyLogin.body.ok, true);

    // 5. Non-owner cannot list users or reset passwords
    const nonOwnerList = await callApi(baseUrl, "/api/auth/users", { cookie: reloginCookie });
    assert.equal(nonOwnerList.status, 403);
    const nonOwnerReset = await callApi(baseUrl, `/api/auth/users/${invitedUserId}/reset-password`, {
      method: "POST",
      cookie: reloginCookie,
      body: { newPassword: "AttemptedResetPassword123!" },
    });
    assert.equal(nonOwnerReset.status, 403);

    // 6. Owner resets locked-out user's password -> revokes existing sessions, logs audit, new password works
    const ownerReset = await callApi(baseUrl, `/api/auth/users/${invitedUserId}/reset-password`, {
      method: "POST",
      cookie: ownerCookie,
      body: { newPassword: "OwnerResetPassword999!", reason: "User locked out after invite signup" },
    });
    assert.equal(ownerReset.status, 200);
    assert.equal(ownerReset.body.ok, true);
    assert.equal(ownerReset.body.audit.targetUsername, "muse-test-repro");

    // Existing session for muse-test-repro was revoked
    const revokedRes = await callApi(baseUrl, "/api/signals", { cookie: reloginCookie });
    assert.equal(revokedRes.status, 401);

    // Old password fails, new password signs in cleanly
    const oldPwLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "muse-test-repro", password: invitePassword },
    });
    assert.equal(oldPwLogin.status, 401);

    const newPwLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "muse-test-repro", password: "OwnerResetPassword999!" },
    });
    assert.equal(newPwLogin.status, 200);
    assert.equal(newPwLogin.body.ok, true);

    const usersList = await callApi(baseUrl, "/api/auth/users", { cookie: ownerCookie });
    assert.equal(usersList.status, 200);
    assert.ok(usersList.body.resetAudit.length >= 1);
  } finally {
    await cleanup();
  }
});

test("Bug 16: CSV export cell formatter neutralizes formula injection while preserving negative numbers", async () => {
  const { csvCell } = await import("../src/lib/api.ts");
  assert.equal(csvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(csvCell("+1+1"), "'+1+1");
  assert.equal(csvCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(csvCell("-2+3"), "'-2+3");
  assert.equal(csvCell("-12.50"), "-12.50");
  assert.equal(csvCell('hello, "world"'), '"hello, ""world"""');
});

test("P0-2: same-device re-login deduplicates sessions, idle sessions expire, sessions report device/IP, and vault saves/reloads masked API keys", async () => {
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    const reg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/126.0" },
      body: { mode: "register", username: "sessowner", password: "StrongPassword123!" },
    });
    assert.equal(reg.status, 201);

    // Repeated logins from the exact same browser/IP must NOT leak multiple sessions
    let lastCookie = extractSessionCookie(reg.cookies);
    for (let i = 0; i < 4; i++) {
      const login = await callApi(baseUrl, "/api/auth/login", {
        method: "POST",
        headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/126.0" },
        body: { mode: "login", username: "sessowner", password: "StrongPassword123!" },
      });
      assert.equal(login.status, 200);
      lastCookie = extractSessionCookie(login.cookies);
    }

    // Login from a second distinct device adds a second session
    const phoneLogin = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1" },
      body: { mode: "login", username: "sessowner", password: "StrongPassword123!" },
    });
    assert.equal(phoneLogin.status, 200);
    const phoneCookie = extractSessionCookie(phoneLogin.cookies);

    const listRes = await callApi(baseUrl, "/api/auth/sessions", { cookie: lastCookie });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.sessions.length, 2, `expected 2 sessions (desktop + phone), got ${listRes.body.sessions.length}`);
    assert.ok(listRes.body.sessions.some((s: { device?: string }) => /Chrome/i.test(s.device ?? "")));
    assert.ok(listRes.body.sessions.some((s: { device?: string }) => /iPhone|Safari/i.test(s.device ?? "")));

    // Mark phone session idle beyond 7 days -> rejected with 401 and pruned
    const phoneToken = phoneCookie.replace("vt_session=", "");
    await db
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?")
      .bind(Date.now() - 8 * 86_400_000, sha256Hex(phoneToken))
      .run();
    const idleCheck = await callApi(baseUrl, "/api/signals", { cookie: phoneCookie });
    assert.equal(idleCheck.status, 401);

    // Vault status is ready, paper API key saves & reloads masked
    const vStatus = await callApi(baseUrl, "/api/vault/status", { cookie: lastCookie });
    assert.equal(vStatus.status, 200);
    assert.equal(vStatus.body.ready, true);

    const saveConn = await callApi(baseUrl, "/api/connections", {
      method: "POST",
      cookie: lastCookie,
      body: {
        brokerId: "alpaca",
        name: "Dummy Paper Vault Test",
        environment: "paper",
        credentials: { apiKey: "PK_DUMMY_12345678", apiSecret: "SK_DUMMY_SECRET_9999" },
      },
    });
    assert.equal(saveConn.status, 201);

    const reloadConns = await callApi(baseUrl, "/api/connections", { cookie: lastCookie });
    assert.equal(reloadConns.status, 200);
    const found = reloadConns.body.connections.find((c: { name: string }) => c.name === "Dummy Paper Vault Test");
    assert.ok(found, "saved connection should persist on reload");
    assert.doesNotMatch(JSON.stringify(found), /SK_DUMMY_SECRET_9999/);
  } finally {
    await cleanup();
  }
});

test("Simplified-UI #22 & Notification Trade: omit passwordHashFormat from users, mask telegramChatId as write-only, and enrich signal notifications with tradeSetup", async () => {
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    const reg = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "register", username: "secowner22", password: "StrongPassword123!" },
    });
    assert.equal(reg.status, 201);
    const cookie = extractSessionCookie(reg.cookies);

    // 1. /api/auth/users must NOT leak passwordHashFormat or internal hash algorithm names
    const usersRes = await callApi(baseUrl, "/api/auth/users", { cookie });
    assert.equal(usersRes.status, 200);
    assert.equal(usersRes.body.users.length, 1);
    assert.equal("passwordHashFormat" in usersRes.body.users[0], false);
    assert.doesNotMatch(JSON.stringify(usersRes.body.users), /passwordHashFormat|pbkdf2/i);

    // 2. Notification preferences: telegramChatId is write-only, never returned in plaintext
    const prefsInit = await callApi(baseUrl, "/api/notifications/preferences", { cookie });
    assert.equal(prefsInit.status, 200);
    assert.equal(prefsInit.body.preferences.telegramChatIdConfigured, false);
    assert.equal("telegramChatId" in prefsInit.body.preferences, false);

    const prefsSave = await callApi(baseUrl, "/api/notifications/preferences", {
      method: "PUT",
      cookie,
      body: { telegramEnabled: true, telegramChatId: "9988776655" },
    });
    assert.equal(prefsSave.status, 200);
    assert.equal(prefsSave.body.preferences.telegramChatIdConfigured, true);
    assert.equal("telegramChatId" in prefsSave.body.preferences, false);
    assert.doesNotMatch(JSON.stringify(prefsSave.body), /9988776655/);

    const prefsReload = await callApi(baseUrl, "/api/notifications/preferences", { cookie });
    assert.equal(prefsReload.status, 200);
    assert.equal(prefsReload.body.preferences.telegramChatIdConfigured, true);
    assert.doesNotMatch(JSON.stringify(prefsReload.body), /9988776655/);

    const prefsClear = await callApi(baseUrl, "/api/notifications/preferences", {
      method: "PUT",
      cookie,
      body: { clearTelegramChatId: true },
    });
    assert.equal(prefsClear.status, 200);
    assert.equal(prefsClear.body.preferences.telegramChatIdConfigured, false);

    // 3. Notifications list enriches signal alert notifications with tradeSetup
    const userId = reg.body.user.id as string;
    await db
      .prepare(
        `INSERT INTO notifications (id, user_id, type, title, body, ref_id, read, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?)`,
      )
      .bind(
        "notif_trade_1",
        userId,
        "signal",
        "Grade A BUY EURUSD=X (4h)",
        "Entry 1.1020 · SL 1.0970 · TP 1.1120",
        Date.now(),
      )
      .run();

    const notifs = await callApi(baseUrl, "/api/notifications", { cookie });
    assert.equal(notifs.status, 200);
    assert.equal(notifs.body.unread, 1);
    const foundNotif = notifs.body.notifications.find((n: { id: string }) => n.id === "notif_trade_1");
    assert.ok(foundNotif?.tradeSetup);
    assert.equal(foundNotif.tradeSetup.symbol, "EURUSD=X");
    assert.equal(foundNotif.tradeSetup.side, "buy");
    assert.equal(foundNotif.tradeSetup.entry, 1.102);
    assert.equal(foundNotif.tradeSetup.stopLoss, 1.097);
    assert.equal(foundNotif.tradeSetup.takeProfit, 1.112);
  } finally {
    await cleanup();
  }
});

test("Release Gate P0: production startup refuses missing DATABASE_URL and aborts on Postgres init failure without SQLite fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-db-guard-"));
  let sqliteCalled = false;
  let pgClosed = false;

  try {
    // 1. Missing DATABASE_URL in NODE_ENV=production MUST fail fast and NEVER touch SQLite
    await assert.rejects(
      () =>
        createDatabase({
          nodeEnv: "production",
          databaseUrl: "",
          dataDir: dir,
          createSqlite: (p) => {
            sqliteCalled = true;
            return new D1DatabaseShim(p);
          },
        }),
      (err: unknown) =>
        err instanceof DatabaseStartupError &&
        err.code === "MISSING_DATABASE_URL" &&
        /DATABASE_URL/i.test(err.message),
    );
    assert.equal(sqliteCalled, false, "production must never fall back to SQLite when DATABASE_URL is missing");

    // 2. Failing Postgres connection/migration in production MUST abort startup & close pool (no SQLite fallback)
    await assert.rejects(
      () =>
        createDatabase({
          nodeEnv: "production",
          databaseUrl: "postgresql://user:secret@db.example.com:5432/postgres",
          dataDir: dir,
          createPostgres: () => ({
            engine: "postgres",
            ready: false,
            prepare() {
              throw new Error("not ready");
            },
            async batch() {
              return [];
            },
            async exec() {
              return { count: 0, duration: 0 };
            },
            async ensureReady() {
              throw new Error("connection refused");
            },
            async close() {
              pgClosed = true;
            },
          }),
          createSqlite: (p) => {
            sqliteCalled = true;
            return new D1DatabaseShim(p);
          },
        }),
      (err: unknown) =>
        err instanceof DatabaseStartupError &&
        err.code === "POSTGRES_INIT_FAILED" &&
        /connection refused/i.test(err.message),
    );
    assert.equal(pgClosed, true, "failed Postgres pool must be closed");
    assert.equal(sqliteCalled, false, "production must never fall back to SQLite on Postgres init failure");

    // 3. Local development without DATABASE_URL still initializes SQLite cleanly
    const devDb = await createDatabase({
      nodeEnv: "development",
      databaseUrl: "",
      dataDir: dir,
    });
    try {
      assert.equal(devDb.engine, "sqlite");
      const ping = await devDb.ping?.();
      assert.equal(ping?.ok, true);
    } finally {
      await devDb.close?.();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Release Gate P1: canonical scrypt policy verifies PBKDF2-150k, transparently rehashes once on login, and does not rehash canonical scrypt", async () => {
  const { pbkdf2Sync, randomBytes } = await import("node:crypto");

  // Direct unit checks on hashPassword / verifyPassword / isLegacyPasswordHash
  const canonical = await hashPassword("CanonicalPass123!");
  assert.ok(canonical.startsWith("scrypt$16384$8$1$"));
  assert.equal(isLegacyPasswordHash(canonical), false);
  assert.equal(await verifyPassword("CanonicalPass123!", canonical), true);
  assert.equal(await verifyPassword("WrongPassword123!", canonical), false);

  // Seed an existing PBKDF2-150k user (pre-migration format) and verify login + one-time upgrade
  const { baseUrl, db, cleanup } = await setupIsolatedServer();
  try {
    const salt = randomBytes(16);
    const derived = pbkdf2Sync("ExistingPbkdf2Pass123!", salt, 150_000, 32, "sha256");
    const pbkdf2Hash = `pbkdf2$sha256$150000$${salt.toString("base64")}$${derived.toString("base64")}`;
    assert.equal(isLegacyPasswordHash(pbkdf2Hash), true);
    assert.equal(await verifyPassword("ExistingPbkdf2Pass123!", pbkdf2Hash), true);

    await db
      .prepare(
        "INSERT INTO users (id, username, password_hash, is_owner, mfa_enabled, mfa_recovery_hashes, password_updated_at, created_at) VALUES (?, ?, ?, 1, 0, '[]', ?, ?)",
      )
      .bind("pbkdf2_u1", "pbkdf2user", pbkdf2Hash, Date.now() - 86_400_000, Date.now() - 86_400_000)
      .run();

    // First login verifies PBKDF2 and upgrades stored hash to canonical scrypt
    const login1 = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "pbkdf2user", password: "ExistingPbkdf2Pass123!" },
    });
    assert.equal(login1.status, 200);
    assert.equal(login1.body.ok, true);

    const after1 = await db
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .bind("pbkdf2_u1")
      .first<{ password_hash: string }>();
    assert.ok(after1?.password_hash.startsWith("scrypt$16384$8$1$"));
    assert.equal(isLegacyPasswordHash(after1!.password_hash), false);

    // Second login succeeds and MUST NOT rehash again (hash stays byte-for-byte identical)
    const login2 = await callApi(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { mode: "login", username: "pbkdf2user", password: "ExistingPbkdf2Pass123!" },
    });
    assert.equal(login2.status, 200);
    const after2 = await db
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .bind("pbkdf2_u1")
      .first<{ password_hash: string }>();
    assert.equal(after2?.password_hash, after1?.password_hash, "canonical scrypt hash must not be rehashed on subsequent logins");
  } finally {
    await cleanup();
  }
});

test("Release Gate P1: persistent DB-backed alert deduplication prevents duplicate alerts across concurrent multi-instance requests", async () => {
  const db = new D1DatabaseShim(":memory:");
  db.initSchema();
  try {
    // Two independent repo instances sharing the same backing database simulate two server replicas
    const instanceA = createRepo(db, "user_dedup_multi");
    const instanceB = createRepo(db, "user_dedup_multi");

    const alertPayload = {
      userId: "user_dedup_multi",
      category: "paper_fill" as const,
      title: "Filled BUY EURUSD=X @ 1.1000",
      body: "0.50 lots · SL 1.0950 · TP 1.1100",
      refId: "ord_multi_1",
      dedupWindowMs: 60_000,
    };

    const [resA, resB] = await Promise.all([
      dispatchNotification(instanceA, alertPayload),
      dispatchNotification(instanceB, alertPayload),
    ]);

    const sentCount = [resA, resB].filter((r) => r.sent).length;
    const dedupedCount = [resA, resB].filter((r) => r.skippedReason === "deduplicated").length;
    assert.equal(sentCount, 1, "exactly one instance should deliver the alert");
    assert.equal(dedupedCount, 1, "second concurrent instance must be deduplicated by DB constraint");

    const rows = await instanceA.listNotifications(20);
    assert.equal(rows.length, 1);

    // Expire the dedup key in DB -> subsequent alert is permitted again
    await db
      .prepare("UPDATE notification_dedup SET expires_at = ?")
      .bind(Date.now() - 1000)
      .run();
    const resAfterExpiry = await dispatchNotification(instanceB, alertPayload);
    assert.equal(resAfterExpiry.sent, true);
    const rowsAfter = await instanceA.listNotifications(20);
    assert.equal(rowsAfter.length, 2);
  } finally {
    db.close();
  }
});

test("Release Gate P1: public liveness (/health) and readiness (/ready, /api/health) expose safe telemetry and return 503 on failed production DB", async () => {
  const { baseUrl, key, cleanup } = await setupIsolatedServer();
  try {
    const live = await callApi(baseUrl, "/health");
    assert.equal(live.status, 200);
    assert.equal(live.body.status, "ok");
    assert.equal(live.body.alive, true);

    const ready = await callApi(baseUrl, "/ready");
    assert.equal(ready.status, 200);
    assert.equal(ready.body.ready, true);
    assert.equal(ready.body.database.connected, true);
    assert.equal(ready.body.database.type, "sqlite");
    assert.equal(ready.body.vault.status, "ready");
    assert.ok(ready.body.marketData && typeof ready.body.marketData.status === "string");
    assert.ok(ready.body.scheduler && typeof ready.body.scheduler.enabled === "boolean");

    // Must never leak vault key or credentials
    const rawReady = JSON.stringify(ready.body);
    assert.equal(rawReady.includes(key), false);
    assert.doesNotMatch(rawReady, /postgres(ql)?:\/\/|password|secret/i);
  } finally {
    await cleanup();
  }

  // Simulate a failed PostgreSQL connection in production: /health stays 200, /ready & /api/health return 503
  const dir = mkdtempSync(join(tmpdir(), "vibe-health-503-"));
  const secretConnUrl = "postgresql://admin:SuperSecretDbPass99@db.internal:5432/prod";
  const brokenProdDb = {
    engine: "postgres" as const,
    ready: false,
    prepare() {
      throw new Error(`FATAL connect ${secretConnUrl}`);
    },
    async batch() {
      return [];
    },
    async exec() {
      return { count: 0, duration: 0 };
    },
    async close() {},
    async ping() {
      return { ok: false, latencyMs: 12 };
    },
  };
  const app = createServerApp({
    DB: brokenProdDb,
    DATA_DIR: dir,
    NODE_ENV: "production",
    VAULT_KEY: "",
    VAULT_STATUS: "ready",
    VAULT_ERROR: null,
    SCHEDULER_STATE: {
      enabled: true,
      running: false,
      intervalMs: 60_000,
      startedAt: new Date().toISOString(),
      lastRunAt: null,
      lastSuccessAt: null,
      lastErrorAt: null,
      runCount: 0,
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const brokenUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Liveness still returns 200 (process is running)
    const liveRes = await callApi(brokenUrl, "/health");
    assert.equal(liveRes.status, 200);
    assert.equal(liveRes.body.alive, true);

    // Readiness endpoints return 503 and never leak DB connection string
    for (const path of ["/ready", "/api/ready", "/api/health"]) {
      const r = await callApi(brokenUrl, path);
      assert.equal(r.status, 503, `${path} must return 503 when production DB is down`);
      assert.equal(r.body.ready, false);
      assert.equal(r.body.database.connected, false);
      assert.equal(r.body.database.type, "postgres");
      assert.equal(JSON.stringify(r.body).includes("SuperSecretDbPass99"), false);
      assert.equal(JSON.stringify(r.body).includes("db.internal"), false);
    }

    // Protected API route returns 503 without leaking raw error details
    const apiRes = await callApi(brokenUrl, "/api/signals");
    assert.equal(apiRes.status, 503);
    assert.equal(JSON.stringify(apiRes.body).includes("SuperSecretDbPass99"), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});


