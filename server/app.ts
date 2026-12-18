import express, { type Request, type Response } from "express";
import type { AppRepo } from "./repo.ts";
import { createRepo } from "./repo.ts";
import type {
  AuthUser,
  D1LikeDatabase,
  Grade,
  MarketKind,
  MarketQuote,
  ServerEnv,
} from "./types.ts";
import {
  adminResetUserPassword,
  buildOtpAuthUri,
  checkLoginRateLimit,
  checkRegisterRateLimit,
  clearLoginFailures,
  clearSessionCookies,
  createSession,
  destroySession,
  extractSessionTokens,
  generateRecoveryCodes,
  generateTotpSecret,
  getUserRecordById,
  hashPassword,
  INVITE_OUTCOME_NOTE,
  isLegacyPasswordHash,
  listPasswordResetAudit,
  listUserSessions,
  listWorkspaceUsers,
  logoutAllUserDevices,
  MIN_PASSWORD_LENGTH,
  recordLoginFailure,
  recordRegisterAttempt,
  registerUserAtomically,
  resolveSessionUser,
  revokeUserSessionByPrefix,
  sessionCookie,
  sha256Hex,
  verifyPassword,
  verifyTotpCode,
} from "./security/auth.ts";
import { securityMiddleware } from "./security/csrf.ts";
import {
  decryptCredentials,
  encryptCredentials,
  encryptValue,
  getVaultState,
  maskCredentials,
  repairVaultKeyIfEmpty,
  rotateVaultKey,
  VaultError,
} from "./security/vault.ts";
import { PostgresD1Shim } from "./postgres-db.ts";
import {
  gatewayStatus,
  getHistory,
  getMarketDataHealth,
  getQuote,
  getQuotesBatch,
  setChainOverrides,
} from "./market/gateway.ts";
import { detectMarket } from "./market/detect.ts";
import { searchSymbols } from "./market/search.ts";
import { fmtZoned, fxSessions, getMarketSessionSummary, marketClock } from "./market/time.ts";
import { verifyPrice } from "./market/verify.ts";
import {
  buildRiskDashboard,
  calculatePositionSize,
  evaluateSmallAccountPreTradeCheck,
  quoteCurrencyToUsd,
  resolveFxPairConversion,
  setRiskQuoteProvider,
} from "./risk/manager.ts";
import {
  computeClosedOrderPnlMap,
  evaluateProtectiveOrders,
  getAccountSnapshot,
  getActivePaperBroker,
  getPaperRiskMode,
  inspectPositionEvidence,
  navHistory,
  placePaperOrder,
  refreshLimitOrders,
  repairPositionEntry,
  setActivePaperBroker,
  setPaperProviders,
  setPaperRiskMode,
} from "./trading/paper.ts";
import {
  BROKERS,
  DEFAULT_MANDATE,
  getBroker,
  PAPER_BROKER_PROFILES,
} from "./trading/brokers.ts";
import { executeLiveOrder, testBrokerConnection } from "./trading/live.ts";
import { dispatchNotification, extractNotificationTradeSetup } from "./alerts/service.ts";
import {
  analyzeDeepMtf,
  analyzeSymbol,
  applyLiveQuoteGuard,
  applySignalAccuracyPolicy,
  attachPattern5yConfirmation,
  getUnifiedSignals,
  getUnifiedSymbolSignals,
  gradeRankCompare,
  groupByGrade,
  loadLiveAccuracyContext,
  resolveScanTimeframes,
  scanWide,
} from "./signals/engine.ts";
import { computeMeasuredSlippageProfile } from "./signals/costs.ts";
import {
  computeSignalStats,
  evaluateOpenSignals,
  runTaskNow,
} from "./signals/outcomes.ts";
import {
  analyzeHistoricalPattern,
  evaluatePatternAgreement,
  extractPatternVerdict,
  getCachedPatternVerdict,
  PATTERN_5Y_GATE_VERSION,
  warmPatternVerdicts,
  type Pattern5yVerdict,
} from "./signals/pattern-analog.ts";
import {
  computePooledStats,
  setPooledStatsProvider,
} from "./signals/pooled.ts";
import {
  fetchEconomicCalendar,
  fetchFearGreed,
  filterEconomicCalendar,
  getSentiment,
  setCalendarCache,
  setWebSearchProvider,
} from "./signals/sentiment.ts";
import { resolveUniverseSymbols } from "./signals/universe.ts";
import {
  runBacktest,
  STRATEGY_INFO,
  type BacktestStrategy,
} from "./backtest/engine.ts";
import { runSignalEngineReplay } from "./backtest/signal-replay.ts";
import type {
  SignalReplayConfig,
  SignalReplayJobState,
  SignalReplayResult,
} from "../shared/backtest-types.ts";
import {
  computeJournalAnalytics,
  dedupeJournalEntries,
  generateJournalCoachReview,
} from "./journal/coach.ts";
import {
  diagnoseConfiguredGeminiModels,
  geminiChatCompletion,
  geminiWebSearch,
  type ChatImagePart,
  type ChatMessage,
} from "./gemini.ts";
import {
  buildRealtimeContext,
  buildSystemPromptForIntent,
  classifyChatIntent,
  executeTool,
  selectToolsForIntent,
} from "./agent/agent.ts";
import { evaluateResearchHealth } from "./signals/monitor.ts";
import { appContextLine } from "./agent/context-line.ts";
import { summariseSession } from "./agent/memory.ts";
import {
  summarizeToolPayload,
  ToolOrchestrator,
} from "./agent/research.ts";
import {
  analyzeAttachment,
  formatImageForAgent,
  imageFromDataUrl,
} from "./agent/vision.ts";

let marketProvidersWired = false;
export function wireSharedProviders(db: D1LikeDatabase): void {
  if (marketProvidersWired) return;
  marketProvidersWired = true;

  const globalRepo = createRepo(db, null);
  setRiskQuoteProvider(getQuote);
  setPaperProviders({ quote: getQuote, history: getHistory });
  setWebSearchProvider(geminiWebSearch);
  setCalendarCache(
    () => globalRepo.kvGet("economic_calendar"),
    (events) => globalRepo.kvSet("economic_calendar", events, 6 * 3_600_000),
  );
  setPooledStatsProvider((market, timeframe) =>
    globalRepo.loadPooledStats(market, timeframe),
  );
}

const USER_TABLES = [
  "signals",
  "paper_accounts",
  "scan_tasks",
  "broker_connections",
  "notifications",
  "backtest_runs",
  "chat_sessions",
  "agent_memory",
  "trade_journal",
  "signal_replay_runs",
];

async function assignUnownedDataToOwner(
  db: D1LikeDatabase,
  ownerId: string,
): Promise<void> {
  for (const table of USER_TABLES) {
    await db
      .prepare(`UPDATE ${table} SET user_id = ? WHERE user_id IS NULL`)
      .bind(ownerId)
      .run()
      .catch(() => {});
  }
}

function getClientIp(req: Request): string {
  const fwd = req.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.ip || req.socket.remoteAddress || "unknown";
}

async function applyUserChains(repo: AppRepo): Promise<void> {
  try {
    const order = await repo.getSetting<Record<string, unknown>>("market_data_order", {});
    setChainOverrides(order);
  } catch {
    setChainOverrides({});
  }
}

async function listAllUserIds(db: D1LikeDatabase): Promise<string[]> {
  try {
    const rows = (
      await db.prepare("SELECT id FROM users ORDER BY created_at ASC").all<{ id: string }>()
    ).results;
    return rows.map((r) => String(r.id));
  } catch {
    return [];
  }
}

export async function runCron(env: ServerEnv): Promise<{
  tasksRun: number;
  signalsEvaluated: number;
  protectiveTriggered: number;
  stopOuts: number;
}> {
  wireSharedProviders(env.DB);
  const workerId = `cron_${Date.now().toString(36)}`;
  const globalRepo = createRepo(env.DB, null);

  let tasksRun = 0;
  let signalsEvaluated = 0;
  let protectiveTriggered = 0;
  let stopOuts = 0;

  try {
    const claimed = await globalRepo.claimDueTasks(4, workerId);
    for (const task of claimed) {
      const scopedRepo = createRepo(env.DB, task.userId ?? null);
      let errMsg: string | null = null;
      try {
        const res = await runTaskNow(scopedRepo, task.id);
        if (res.error) errMsg = res.error;
        tasksRun++;
      } catch (e) {
        errMsg = e instanceof Error ? e.message : "Task error";
      }
      await globalRepo.finishTask(task.id, {
        error: errMsg,
        nextRunAt: Date.now() + Math.max(5, task.intervalMin) * 60_000,
      });
    }
  } catch {
    // ignore due task errors
  }

  // Evaluate open signals & paper accounts per user
  const userIds = await listAllUserIds(env.DB);
  const scopes: Array<string | null> = userIds.length ? userIds : [null];
  for (const uid of scopes) {
    const repo = createRepo(env.DB, uid);
    try {
      const ev = await evaluateOpenSignals(
        repo,
        (symbol, o) => getHistory(symbol, { interval: o.interval, bars: o.bars, fresh: true }),
        { maxSignals: 40 },
      );
      signalsEvaluated += ev.checked;
    } catch {
      // ignore signal evaluation errors
    }

    try {
      const accounts = await repo.listAccounts();
      for (const acc of accounts) {
        await refreshLimitOrders(repo, acc.id).catch(() => 0);
        const prot = await evaluateProtectiveOrders(repo, acc.id).catch(() => ({
          triggered: 0,
          stopOuts: 0,
        }));
        protectiveTriggered += prot.triggered;
        stopOuts += prot.stopOuts;
      }
    } catch {
      // ignore paper tick errors
    }

    try {
      const monitorKey = `research_monitor:${uid ?? "global"}`;
      const prevMon = await repo.kvGet<{ evaluatedAt?: string }>(monitorKey).catch(() => null);
      const prevAt = prevMon?.evaluatedAt ? Date.parse(prevMon.evaluatedAt) : 0;
      if (!prevAt || Date.now() - prevAt >= 30 * 60_000) {
        const resolved = await repo.resolvedSignals(1000).catch(() => []);
        const openCount = await repo.countOpenSignals().catch(() => 0);
        const stats = computeSignalStats(resolved, openCount);
        const monitorReport = evaluateResearchHealth({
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
        await repo.kvSet(monitorKey, monitorReport, 2 * 3_600_000).catch(() => {});
      }
    } catch {
      // ignore research monitor tick errors
    }
  }

  // Warm economic calendar & pooled stats occasionally
  fetchEconomicCalendar().catch(() => {});
  const markets: MarketKind[] = ["forex", "crypto", "us"];
  const m = markets[Math.floor(Date.now() / 3_600_000) % markets.length];
  computePooledStats(m, "1h")
    .then((stats) => (stats.length ? globalRepo.savePooledStats(m, "1h", stats) : null))
    .catch(() => {});

  return { tasksRun, signalsEvaluated, protectiveTriggered, stopOuts };
}

interface AuthedLocals {
  user: AuthUser;
  token: string;
  repo: AppRepo;
}

export function createServerApp(env: ServerEnv) {
  wireSharedProviders(env.DB);

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "15mb" }));
  app.use(securityMiddleware(env.ALLOWED_ORIGINS));

  const startedAtMs = Date.now();
  const runtimeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();

  const probeDatabase = async (): Promise<{
    connected: boolean;
    type: "postgres" | "sqlite";
    ready: boolean;
    latencyMs: number | null;
  }> => {
    const dbType = env.DB.engine;
    const t0 = Date.now();
    try {
      const probe = env.DB.ping
        ? env.DB.ping()
        : env.DB
            .prepare("SELECT 1 AS ok")
            .first()
            .then(() => ({ ok: true, latencyMs: Date.now() - t0 }));
      const timeout = new Promise<{ ok: false; latencyMs: number }>((resolve) =>
        setTimeout(() => resolve({ ok: false, latencyMs: Date.now() - t0 }), 3_000),
      );
      const res = await Promise.race([probe, timeout]);
      const connected = Boolean(res.ok);
      const schemaReady =
        env.DB instanceof PostgresD1Shim
          ? env.DB.ready
          : env.DB.ready !== false;
      const prodEngineOk = runtimeEnv !== "production" || dbType === "postgres";
      return {
        connected,
        type: dbType,
        ready: connected && schemaReady && prodEngineOk,
        latencyMs: Number.isFinite(res.latencyMs) ? Math.max(0, Math.round(res.latencyMs)) : null,
      };
    } catch {
      return {
        connected: false,
        type: dbType,
        ready: false,
        latencyMs: Date.now() - t0,
      };
    }
  };

  const buildReadinessPayload = async () => {
    const dbStatus = await probeDatabase();
    const vault = getVaultState();
    const marketData = getMarketDataHealth();
    const sched = env.SCHEDULER_STATE;
    const schedulerStatus: "running" | "idle" | "degraded" | "disabled" = !sched
      ? "disabled"
      : !sched.enabled
        ? "disabled"
        : sched.running
          ? "running"
          : sched.lastErrorAt && (!sched.lastSuccessAt || sched.lastErrorAt > sched.lastSuccessAt)
            ? "degraded"
            : "idle";

    const ready = dbStatus.connected && dbStatus.ready;
    const status: "ok" | "degraded" | "unhealthy" = !ready
      ? "unhealthy"
      : !vault.ready || marketData.status === "degraded" || schedulerStatus === "degraded"
        ? "degraded"
        : "ok";

    return {
      status,
      ready,
      environment: runtimeEnv,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      timestamp: new Date().toISOString(),
      database: dbStatus,
      vault: {
        status: vault.status,
        ready: vault.ready,
      },
      marketData: {
        status: marketData.status,
        providers: marketData.providers,
        degradedProviders: marketData.degradedProviders,
      },
      scheduler: {
        status: schedulerStatus,
        enabled: Boolean(sched?.enabled),
        intervalMs: sched?.intervalMs ?? null,
        startedAt: sched?.startedAt ?? null,
        lastRunAt: sched?.lastRunAt ?? null,
        lastSuccessAt: sched?.lastSuccessAt ?? null,
        runCount: sched?.runCount ?? 0,
      },
    };
  };

  const handleLiveness = (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      status: "ok",
      alive: true,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      timestamp: new Date().toISOString(),
    });
  };

  const handleReadiness = async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const report = await buildReadinessPayload();
    res.status(report.ready ? 200 : 503).json(report);
  };

  // --- Liveness & Readiness Health Probes (public, zero secrets, mounted before DB/auth gates) ---
  app.get("/health", handleLiveness);
  app.get("/api/health/live", handleLiveness);
  app.get("/ready", handleReadiness);
  app.get("/api/ready", handleReadiness);
  app.get("/api/health", handleReadiness);

  // Ensure Postgres schema initialized and DB ready before serving remaining /api/*
  app.use("/api", async (_req, res, next) => {
    if (env.DB instanceof PostgresD1Shim) {
      try {
        await env.DB.ensureReady();
      } catch {
        return res.status(503).json({
          error: "Database unavailable.",
        });
      }
    } else if (env.DB.ready === false) {
      return res.status(503).json({
        error: "Database unavailable.",
      });
    }
    return next();
  });

  // --- Health & Ping ---
  app.get("/api", (_req, res) => {
    const vault = getVaultState();
    res.json({
      ok: true,
      name: "Vibe Trading API",
      engine: env.DB.engine,
      vaultReady: vault.ready,
      vaultStatus: vault.status,
    });
  });

  app.get("/api/ping", (_req, res) => {
    res.json({ ok: true, ts: Date.now() });
  });

  // --- Authentication ---
  app.get("/api/auth/me", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    try {
      const resolved = await resolveSessionUser(
        env.DB,
        req.headers.cookie,
        req.get("authorization"),
      );
      const totalUsersRow = await env.DB
        .prepare("SELECT COUNT(*) AS n FROM users")
        .first<{ n?: number }>();
      const firstRun = Number(totalUsersRow?.n ?? 0) === 0;
      if (!resolved) {
        return res.json({ authenticated: false, firstRun, user: null });
      }
      return res.json({ authenticated: true, firstRun: false, user: resolved.user });
    } catch (err) {
      console.error("[auth] /api/auth/me error:", err instanceof Error ? err.message : err);
      return res.status(500).json({ error: "Unable to verify session right now. Please try again." });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    try {
      const mode = req.body?.mode === "register" ? "register" : "login";
      const username = String(req.body?.username ?? "").trim();
      const password = String(req.body?.password ?? "");
      const inviteCode = typeof req.body?.inviteCode === "string" ? req.body.inviteCode : undefined;
      const totpCode = typeof req.body?.totpCode === "string" ? req.body.totpCode.trim() : "";
      const recoveryCode =
        typeof req.body?.recoveryCode === "string" ? req.body.recoveryCode.trim().toUpperCase() : "";
      const ip = getClientIp(req);
      const crossOrigin = Boolean(res.locals.crossOrigin);
      const secureContext = Boolean(res.locals.secureContext);

      if (mode === "register") {
        const rl = checkRegisterRateLimit(ip);
        if (!rl.allowed) {
          res.setHeader("Retry-After", String(rl.retryAfterSec));
          return res.status(429).json({
            error: `Too many registration attempts. Retry in ${rl.retryAfterSec}s.`,
          });
        }
        recordRegisterAttempt(ip);

        const reg = await registerUserAtomically(env.DB, {
          username,
          password,
          inviteCode,
          assignUnownedData: (ownerId) => assignUnownedDataToOwner(env.DB, ownerId),
        });
        if (!reg.ok) {
          return res.status(reg.status).json({ error: reg.error });
        }
        const token = await createSession(env.DB, reg.user.id, {
          ip,
          userAgent: req.get("user-agent") ?? null,
        });
        res.setHeader("Set-Cookie", sessionCookie(token, crossOrigin, undefined, secureContext));
        return res.status(201).json({ ok: true, user: reg.user, sessionToken: token });
      }

      if (!username || !password) {
        return res.status(400).json({ error: "Username and password are required." });
      }

      const rate = checkLoginRateLimit(ip, username);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(rate.retryAfterSec));
        return res.status(429).json({
          error: `Too many failed login attempts. Retry in ${rate.retryAfterSec}s.`,
        });
      }

      const row = await env.DB
        .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)")
        .bind(username)
        .first<Record<string, unknown>>();
      if (!row || !(await verifyPassword(password, String(row.password_hash)))) {
        recordLoginFailure(ip, username);
        return res.status(401).json({ error: "Invalid username or password." });
      }

      const userId = String(row.id);
      const mfaEnabled = Number(row.mfa_enabled ?? 0) === 1;
      if (mfaEnabled) {
        const mfaSecret = row.mfa_secret ? String(row.mfa_secret) : "";
        if (!totpCode && !recoveryCode) {
          return res.json({
            ok: false,
            mfaRequired: true,
            message: "Two-factor authentication code required.",
          });
        }
        let mfaValid = false;
        if (totpCode && mfaSecret && verifyTotpCode(mfaSecret, totpCode)) {
          mfaValid = true;
        } else if (recoveryCode) {
          let hashes: string[] = [];
          try {
            hashes = JSON.parse(String(row.mfa_recovery_hashes ?? "[]"));
          } catch {
            hashes = [];
          }
          const recHash = sha256Hex(recoveryCode);
          const idx = hashes.indexOf(recHash);
          if (idx >= 0) {
            mfaValid = true;
            hashes.splice(idx, 1);
            await env.DB
              .prepare("UPDATE users SET mfa_recovery_hashes = ? WHERE id = ?")
              .bind(JSON.stringify(hashes), userId)
              .run();
          }
        }
        if (!mfaValid) {
          recordLoginFailure(ip, username);
          return res.status(401).json({ error: "Invalid two-factor authentication code." });
        }
      }

      clearLoginFailures(ip, username);

      // Transparently upgrade legacy password hashes & backfill password_updated_at on valid logins (BUG-10)
      const storedHash = String(row.password_hash ?? "");
      if (isLegacyPasswordHash(storedHash)) {
        const upgraded = await hashPassword(password);
        await env.DB
          .prepare("UPDATE users SET password_hash = ?, password_updated_at = ? WHERE id = ?")
          .bind(upgraded, Date.now(), userId)
          .run()
          .catch(() => {});
      } else if (row.password_updated_at == null) {
        await env.DB
          .prepare("UPDATE users SET password_updated_at = ? WHERE id = ?")
          .bind(Date.now(), userId)
          .run()
          .catch(() => {});
      }

      let invitedByInvite = false;
      try {
        const invRow = await env.DB
          .prepare("SELECT id FROM registration_invites WHERE used_by = ? LIMIT 1")
          .bind(userId)
          .first<{ id?: string }>();
        invitedByInvite = Boolean(invRow?.id);
      } catch {
        invitedByInvite = false;
      }

      const token = await createSession(env.DB, userId, {
        ip,
        userAgent: req.get("user-agent") ?? null,
        replaceTokens: extractSessionTokens(req.headers.cookie, req.get("authorization")),
      });
      res.setHeader("Set-Cookie", sessionCookie(token, crossOrigin, undefined, secureContext));
      return res.json({
        ok: true,
        sessionToken: token,
        user: {
          id: userId,
          username: String(row.username),
          isOwner: Number(row.is_owner) === 1,
          mfaEnabled,
          passwordUpgradeRecommended: false,
          invitedByInvite,
          inviteOutcome: invitedByInvite ? INVITE_OUTCOME_NOTE : null,
        } satisfies AuthUser,
      });
    } catch (err) {
      console.error("[auth] /api/auth/login error:", err instanceof Error ? err.message : err);
      return res.status(500).json({ error: "Sign-in service error. Please retry in a moment." });
    }
  });

  app.delete("/api/auth/me", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    try {
      const tokens = extractSessionTokens(req.headers.cookie, req.get("authorization"));
      for (const t of tokens) {
        await destroySession(env.DB, t);
      }
      res.setHeader(
        "Set-Cookie",
        clearSessionCookies(Boolean(res.locals.crossOrigin), Boolean(res.locals.secureContext)),
      );
      return res.json({ ok: true });
    } catch (err) {
      console.error("[auth] DELETE /api/auth/me error:", err instanceof Error ? err.message : err);
      return res.status(500).json({ error: "Logout failed" });
    }
  });

  // --- Protected API Gate ---
  app.use("/api", async (req, res, next) => {
    try {
      const resolved = await resolveSessionUser(
        env.DB,
        req.headers.cookie,
        req.get("authorization"),
      );
      if (!resolved) {
        return res.status(401).json({ error: "Authentication required" });
      }
      const { user, token } = resolved;
      const repo = createRepo(env.DB, user.id);
      await applyUserChains(repo);
      res.locals.auth = { user, token, repo } satisfies AuthedLocals;
      return next();
    } catch (err) {
      console.error("[auth] protected gate error:", err instanceof Error ? err.message : err);
      return res.status(500).json({ error: "Session verification error" });
    }
  });

  const authOf = (res: Response) => res.locals.auth as AuthedLocals;

  // --- Password, Sessions, MFA, Invites ---
  app.post("/api/auth/password", async (req, res) => {
    const { user, token } = authOf(res);
    const currentPassword = String(req.body?.currentPassword ?? "");
    const newPassword = String(req.body?.newPassword ?? "");
    const revokeOthers = req.body?.revokeOtherSessions !== false;

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      });
    }
    const record = await getUserRecordById(env.DB, user.id);
    if (!record || !(await verifyPassword(currentPassword, record.passwordHash))) {
      return res.status(401).json({ error: "Current password is incorrect." });
    }
    const nextHash = await hashPassword(newPassword);
    await env.DB
      .prepare("UPDATE users SET password_hash = ?, password_updated_at = ? WHERE id = ?")
      .bind(nextHash, Date.now(), user.id)
      .run();

    let revokedOthers = 0;
    if (revokeOthers) {
      revokedOthers = await logoutAllUserDevices(env.DB, user.id, token);
    }
    res.json({ ok: true, revokedOtherSessions: revokedOthers });
  });

  app.get("/api/auth/sessions", async (_req, res) => {
    const { user, token } = authOf(res);
    const sessions = await listUserSessions(env.DB, user.id, token);
    res.json({ sessions });
  });

  app.delete("/api/auth/sessions/:prefix", async (req, res) => {
    const { user } = authOf(res);
    const ok = await revokeUserSessionByPrefix(env.DB, user.id, req.params.prefix);
    if (!ok) return res.status(404).json({ error: "Session not found" });
    res.json({ ok: true });
  });

  app.post("/api/auth/logout-all", async (req, res) => {
    const { user, token } = authOf(res);
    const includeCurrent = req.body?.includeCurrent === true;
    const revoked = await logoutAllUserDevices(
      env.DB,
      user.id,
      includeCurrent ? null : token,
    );
    if (includeCurrent) {
      res.setHeader(
        "Set-Cookie",
        clearSessionCookies(Boolean(res.locals.crossOrigin), Boolean(res.locals.secureContext)),
      );
    }
    res.json({ ok: true, revoked, loggedOutCurrent: includeCurrent });
  });

  app.get("/api/auth/mfa", async (_req, res) => {
    const { user } = authOf(res);
    res.json({ enabled: user.mfaEnabled });
  });

  app.post("/api/auth/mfa/setup", async (_req, res) => {
    const { user } = authOf(res);
    if (user.mfaEnabled) {
      return res.status(409).json({
        error: "Two-factor authentication is already enabled. Disable it first to enroll a new authenticator.",
      });
    }
    const secret = generateTotpSecret();
    const recovery = generateRecoveryCodes(6);
    await env.DB
      .prepare("UPDATE users SET mfa_secret = ?, mfa_recovery_hashes = ? WHERE id = ?")
      .bind(secret, JSON.stringify(recovery.hashes), user.id)
      .run();
    res.json({
      secret,
      otpauthUri: buildOtpAuthUri(user.username, secret),
      recoveryCodes: recovery.plain,
    });
  });

  app.post("/api/auth/mfa/verify", async (req, res) => {
    const { user } = authOf(res);
    const code = String(req.body?.code ?? "").trim();
    const record = await getUserRecordById(env.DB, user.id);
    if (!record?.mfaSecret) {
      return res.status(400).json({ error: "Initialize MFA setup before verifying a code." });
    }
    if (!verifyTotpCode(record.mfaSecret, code)) {
      return res.status(400).json({ error: "Invalid 6-digit authenticator code." });
    }
    await env.DB
      .prepare("UPDATE users SET mfa_enabled = 1 WHERE id = ?")
      .bind(user.id)
      .run();
    res.json({ ok: true, mfaEnabled: true });
  });

  app.post("/api/auth/mfa/disable", async (req, res) => {
    const { user } = authOf(res);
    const password = String(req.body?.password ?? "");
    const record = await getUserRecordById(env.DB, user.id);
    if (!record || !(await verifyPassword(password, record.passwordHash))) {
      return res.status(401).json({ error: "Password verification failed." });
    }
    await env.DB
      .prepare("UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_recovery_hashes = '[]' WHERE id = ?")
      .bind(user.id)
      .run();
    res.json({ ok: true, mfaEnabled: false });
  });

  app.get("/api/auth/invites", async (_req, res) => {
    const { user, repo } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Owner permission required." });
    }
    res.json({ invites: await repo.listInvites() });
  });

  app.post("/api/auth/invites", async (req, res) => {
    const { user, repo } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Owner permission required to create invite codes." });
    }
    const hours = Number(req.body?.expiresInHours ?? 48);
    const created = await repo.createInvite(user.id, Number.isFinite(hours) ? hours : 48);
    res.status(201).json(created);
  });

  app.delete("/api/auth/invites/:id", async (req, res) => {
    const { user, repo } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Owner permission required." });
    }
    await repo.deleteInvite(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/auth/users", async (_req, res) => {
    const { user } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Owner permission required." });
    }
    const [users, resetAudit] = await Promise.all([
      listWorkspaceUsers(env.DB),
      listPasswordResetAudit(env.DB, 50),
    ]);
    res.json({ users, resetAudit });
  });

  app.post("/api/auth/users/:id/reset-password", async (req, res) => {
    const { user } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Owner permission required to reset user passwords." });
    }
    const newPassword = String(req.body?.newPassword ?? "");
    const reason =
      typeof req.body?.reason === "string" && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 200)
        : "Owner password reset";
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      });
    }
    const result = await adminResetUserPassword(env.DB, {
      actor: { id: user.id, username: user.username },
      targetUserId: req.params.id,
      newPassword,
      reason,
    });
    if (!result.ok) {
      return res.status(404).json({ error: result.error ?? "Password reset failed." });
    }
    res.json({ ok: true, audit: result.audit });
  });

  // --- Global Kill Switch & Personal Trading Pause ---
  app.get("/api/settings/kill-switch", async (_req, res) => {
    const { user, repo } = authOf(res);
    const [globalState, personalPause, audit] = await Promise.all([
      repo.getGlobalKillSwitch(),
      repo.getPersonalPause(),
      user.isOwner ? repo.listKillSwitchAudit(25) : Promise.resolve([]),
    ]);
    res.json({ global: globalState, personalPause, audit, canControlGlobal: user.isOwner });
  });

  app.post("/api/settings/kill-switch", async (req, res) => {
    const { user, repo } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({
        error: "Only the workspace owner can toggle the global trading kill switch.",
      });
    }
    const engaged = Boolean(req.body?.engaged);
    const reason = typeof req.body?.reason === "string" ? req.body.reason : null;
    const globalState = await repo.setGlobalKillSwitch({
      engaged,
      actorUserId: user.id,
      actorUsername: user.username,
      reason,
    });
    await dispatchNotification(repo, {
      userId: user.id,
      category: "kill_switch",
      force: true,
      title: engaged
        ? "GLOBAL TRADING KILL SWITCH ENGAGED"
        : "Global Trading Kill Switch Released",
      body: `${user.username} ${engaged ? "halted all trading" : "resumed trading"}${globalState.reason ? `: ${globalState.reason}` : ""}`,
      refId: `ks_${Date.now()}`,
    }).catch(() => {});
    const audit = await repo.listKillSwitchAudit(25);
    res.json({ ok: true, global: globalState, audit });
  });

  app.get("/api/settings/personal-pause", async (_req, res) => {
    const { repo } = authOf(res);
    res.json(await repo.getPersonalPause());
  });

  app.post("/api/settings/personal-pause", async (req, res) => {
    const { repo } = authOf(res);
    const paused = Boolean(req.body?.paused);
    res.json({ ok: true, ...(await repo.setPersonalPause(paused)) });
  });

  // --- Vault Status & Rotation ---
  app.get("/api/vault/status", async (_req, res) => {
    const { user } = authOf(res);
    const state = getVaultState();
    res.json({
      ...state,
      envManaged: Boolean(process.env.VAULT_KEY?.trim()),
      canRotate: user.isOwner,
    });
  });

  app.post("/api/vault/rotate", async (req, res) => {
    const { user } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Only the workspace owner can rotate the vault key." });
    }
    const customKey = typeof req.body?.newKey === "string" ? req.body.newKey : undefined;
    try {
      const result = await rotateVaultKey(env.DB, env.DATA_DIR, customKey);
      const envManaged = Boolean(process.env.VAULT_KEY?.trim());
      res.json({
        ok: true,
        rotatedConnections: result.rotatedConnections,
        rotatedUsers: result.rotatedUsers,
        newKeyWrittenToFile: result.newKeyWrittenToFile,
        ...(envManaged
          ? {
              newKey: result.newKey,
              warning:
                "VAULT_KEY environment variable is set. Update VAULT_KEY in your environment with this new key before restarting.",
            }
          : {}),
      });
    } catch (err) {
      const code = err instanceof VaultError ? err.code : "VAULT_ROTATION_FAILED";
      res.status(400).json({
        error: err instanceof Error ? err.message : "Vault rotation failed.",
        code,
      });
    }
  });

  app.post("/api/vault/repair", async (_req, res) => {
    const { user } = authOf(res);
    if (!user.isOwner) {
      return res.status(403).json({ error: "Only the workspace owner can repair the vault key." });
    }
    try {
      const result = await repairVaultKeyIfEmpty(env.DB, env.DATA_DIR);
      const state = getVaultState();
      res.json({
        ok: result.repaired,
        message: result.message,
        suggestedKey: result.suggestedKey,
        status: {
          ...state,
          envManaged: Boolean(process.env.VAULT_KEY?.trim()),
          canRotate: user.isOwner,
        },
      });
    } catch (err) {
      const code = err instanceof VaultError ? err.code : "VAULT_REPAIR_FAILED";
      res.status(409).json({
        ok: false,
        error: err instanceof Error ? err.message : "Vault repair refused.",
        code,
      });
    }
  });

  // --- Settings ---
  app.get("/api/settings", async (_req, res) => {
    const { user, repo } = authOf(res);
    const [marketDataOrder, globalKillSwitch, personalPause] = await Promise.all([
      repo.getSetting("market_data_order", {}),
      repo.getGlobalKillSwitch(),
      repo.getPersonalPause(),
    ]);
    res.json({
      market_data_order: marketDataOrder,
      globalKillSwitch,
      personalPause,
      isOwner: user.isOwner,
    });
  });

  app.put("/api/settings", async (req, res) => {
    const { repo } = authOf(res);
    if (req.body?.market_data_order && typeof req.body.market_data_order === "object") {
      await repo.setSetting("market_data_order", req.body.market_data_order);
      setChainOverrides(req.body.market_data_order);
    }
    if (typeof req.body?.personalPause === "boolean") {
      await repo.setPersonalPause(req.body.personalPause);
    }
    res.json({ ok: true });
  });

  // --- Market Data & Macro ---
  app.get("/api/market/status", (_req, res) => {
    const now = new Date();
    const sessionSummary = getMarketSessionSummary(now);
    const clocks = Object.fromEntries(
      (["us", "a_share", "hk", "forex", "crypto", "global"] as MarketKind[]).map((m) => [
        m,
        marketClock(m, now),
      ]),
    );
    res.json({
      asOf: sessionSummary.asOf,
      chains: gatewayStatus(),
      fxSessions: sessionSummary.fxSessions,
      sessionSummary,
      clocks,
    });
  });

  app.get("/api/market/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.json({ results: [] });
    const results = await searchSymbols(q);
    res.json({ results });
  });

  app.get("/api/market/quote", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim();
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    try {
      const detected = detectMarket(symbol);
      const clock = marketClock(detected.market, new Date());
      const [quote, verification] = await Promise.all([
        getQuote(symbol, { fresh: req.query.fresh === "1" }),
        verifyPrice(symbol).catch(() => null),
      ]);
      const fxConversion = await resolveFxPairConversion(quote.symbol, quote.price, {
        allowStale: true,
      }).catch(() => null);
      const asOf =
        quote.asOf != null
          ? new Date(quote.asOf).toISOString()
          : quote.lagSec != null
            ? new Date(Date.now() - Math.max(0, quote.lagSec) * 1000).toISOString()
            : new Date().toISOString();
      res.json({
        quote: { ...quote, asOf, fxConversion },
        fxConversion,
        verification,
        asOf,
        marketOpen: clock.open,
        sessionLabel: clock.label,
      });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : "Quote unavailable" });
    }
  });

  app.get("/api/market/history", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim();
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    const interval = typeof req.query.interval === "string" ? req.query.interval : "1h";
    const bars = req.query.bars ? Math.min(1500, Math.max(20, Number(req.query.bars))) : undefined;
    const days = req.query.days ? Math.min(3650, Math.max(5, Number(req.query.days))) : undefined;
    try {
      const hist = await getHistory(symbol, {
        interval,
        bars,
        days,
        fresh: req.query.fresh === "1",
      });
      res.json(hist);
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : "History unavailable" });
    }
  });

  app.get("/api/market/macro", async (req, res) => {
    const currency = typeof req.query.currency === "string" ? req.query.currency : undefined;
    const impact = typeof req.query.impact === "string" ? req.query.impact : undefined;
    const hoursAhead = req.query.hours ? Number(req.query.hours) : undefined;
    const [fg, cal] = await Promise.all([
      fetchFearGreed().catch(() => null),
      fetchEconomicCalendar().catch(() => []),
    ]);
    const filtered = filterEconomicCalendar(cal, {
      currency,
      impact,
      hoursAhead: hoursAhead != null && Number.isFinite(hoursAhead) ? hoursAhead : undefined,
    });
    const now = new Date();
    const sessionSummary = getMarketSessionSummary(now);
    res.json({
      asOf: sessionSummary.asOf,
      fearGreed: fg ? { ...fg, source: "Alternative.me Crypto Fear & Greed" } : null,
      calendar: filtered,
      calendarTotalLoaded: cal.length,
      fxSessions: sessionSummary.fxSessions,
      sessionSummary,
    });
  });

  app.get("/api/sentiment", async (req, res) => {
    const symbol = String(req.query.symbol ?? "").trim();
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    try {
      const sentiment = await getSentiment(symbol);
      res.json(sentiment);
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : "Sentiment unavailable" });
    }
  });

  // --- Signals & Scheduled Tasks ---
  app.get("/api/signals", async (req, res) => {
    const { user, repo } = authOf(res);
    const limit = req.query.limit ? Number(req.query.limit) : 80;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const symbol = typeof req.query.symbol === "string" ? req.query.symbol : undefined;

    // Lazily evaluate open signals (throttled to once every 3 min per user) so resolved stats populate automatically (BUG-12)
    const evalKey = `sig_eval:${user.id}`;
    const recentlyEval = await repo.kvGet<number>(evalKey).catch(() => null);
    if (!recentlyEval) {
      await repo.kvSet(evalKey, Date.now(), 3 * 60_000).catch(() => {});
      await evaluateOpenSignals(
        repo,
        (sym, o) => getHistory(sym, { interval: o.interval, bars: o.bars, fresh: false }),
        { maxSignals: 25 },
      ).catch(() => {});
    }

    const [signals, resolved, openCount, shadowLogs, shadowBreakdown, slippageSamples] = await Promise.all([
      repo.listSignals({ limit, status, symbol }),
      repo.resolvedSignals(1000),
      repo.countOpenSignals(),
      repo.listShadow5yLogs(60).catch(() => []),
      repo.countShadow5yLogBreakdown().catch(() => ({ total: 0, postFix: 0, preFix: 0 })),
      repo.listPaperSlippageRecords(300).catch(() => []),
    ]);
    const slippageProfile = computeMeasuredSlippageProfile(slippageSamples);
    const stats = computeSignalStats(resolved, openCount, Date.now(), {
      preFixShadowSnapshots: shadowBreakdown.preFix,
      postFixShadowSnapshots: shadowBreakdown.postFix,
      slippageProfile,
    });
    const { calibrationPolicy } = await loadLiveAccuracyContext(repo);
    res.json({ signals, stats, shadowLogs, shadowBreakdown, calibrationPolicy, slippageProfile });
  });

  app.get("/api/signals/export", async (req, res) => {
    const { repo } = authOf(res);
    const format = String(req.query.format ?? "json").toLowerCase();
    const status = typeof req.query.status === "string" ? req.query.status : "all";
    const signals = await repo.listSignals({ limit: 500, status });
    if (format === "csv") {
      const headers = [
        "id",
        "created_at",
        "symbol",
        "market",
        "timeframe",
        "direction",
        "grade",
        "quality_score",
        "entry",
        "stop_loss",
        "take_profit",
        "gross_edge_r",
        "cost_r",
        "measured_slippage_r",
        "net_edge_r",
        "spread_at_signal_pct",
        "pattern_5y_state",
        "taken",
        "status",
        "exit_reason",
        "exit_price",
        "r_multiple",
        "net_r",
        "source",
      ];
      const esc = (v: unknown) => {
        const s = v == null ? "" : String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        headers.join(","),
        ...signals.map((s) =>
          [
            s.id,
            new Date(s.createdAt).toISOString(),
            s.symbol,
            s.market,
            s.timeframe,
            s.direction,
            s.grade,
            s.qualityScore,
            s.entry,
            s.stopLoss,
            s.takeProfit,
            s.grossEdgeR ?? "",
            s.costR ?? "",
            s.measuredSlippageR ?? "",
            s.edgeR ?? "",
            s.spreadAtSignalPct ?? "",
            (s.pattern5y as { state?: string } | null)?.state ?? "",
            s.taken ? "yes" : "no",
            s.status,
            s.exitReason ?? "",
            s.exitPrice ?? "",
            s.rMultiple ?? "",
            s.netR ?? "",
            s.source,
          ]
            .map(esc)
            .join(","),
        ),
      ];
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="signal-ledger-${Date.now()}.csv"`);
      return res.send(lines.join("\n"));
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="signal-ledger-${Date.now()}.json"`);
    return res.json({ exportedAt: new Date().toISOString(), count: signals.length, signals });
  });

  app.get("/api/signals/research-metrics", async (_req, res) => {
    const { repo } = authOf(res);
    const [resolved, openCount] = await Promise.all([
      repo.resolvedSignals(1500),
      repo.countOpenSignals(),
    ]);
    const stats = computeSignalStats(resolved, openCount);
    const monitoring = evaluateResearchHealth({
      resolvedSignals: resolved.map((r) => ({
        id: r.id,
        symbol: r.symbol,
        market: r.market,
        setup: r.setup ?? null,
        timeframe: r.timeframe,
        direction: r.direction,
        grade: r.grade ?? null,
        regime: r.regime ?? null,
        qualityScore: r.qualityScore ?? null,
        prob: r.prob ?? null,
        status: r.status,
        rMultiple: r.rMultiple ?? null,
        netR: r.netR ?? null,
        createdAt: r.createdAt,
        signalTs: r.signalTs ?? r.createdAt,
        exitTs: r.exitTs ?? null,
      })),
      calibrationReport: stats.calibrationReport,
    });
    res.json({
      stats,
      calibrationReport: stats.calibrationReport,
      monitoring,
      dataQuality: gatewayStatus(),
    });
  });

  app.get("/api/signals/monitoring", async (_req, res) => {
    const { repo } = authOf(res);
    const [resolved, openCount] = await Promise.all([
      repo.resolvedSignals(1500),
      repo.countOpenSignals(),
    ]);
    const stats = computeSignalStats(resolved, openCount);
    const monitoring = evaluateResearchHealth({
      resolvedSignals: resolved.map((r) => ({
        id: r.id,
        symbol: r.symbol,
        market: r.market,
        setup: r.setup ?? null,
        timeframe: r.timeframe,
        direction: r.direction,
        grade: r.grade ?? null,
        regime: r.regime ?? null,
        qualityScore: r.qualityScore ?? null,
        prob: r.prob ?? null,
        status: r.status,
        rMultiple: r.rMultiple ?? null,
        netR: r.netR ?? null,
        createdAt: r.createdAt,
        signalTs: r.signalTs ?? r.createdAt,
        exitTs: r.exitTs ?? null,
      })),
      calibrationReport: stats.calibrationReport,
    });
    res.json({ monitoring });
  });

  app.get("/api/signals/latest", async (_req, res) => {
    const { user, repo } = authOf(res);
    const snap = await repo.kvGet<Record<string, any>>(`scan_snapshot:${user.id}`).catch(() => null);
    if (!snap || !Array.isArray(snap.candidates)) {
      return res.json({ snapshot: snap ?? null });
    }
    const scannedAtMs = typeof snap.scannedAt === "string" ? Date.parse(snap.scannedAt) : NaN;
    const snapAgeMs = Number.isFinite(scannedAtMs) ? Date.now() - scannedAtMs : 0;
    const snapshotExpired = snapAgeMs > 30 * 60_000;

    const uniqueSymbols = Array.from(
      new Set(
        (snap.candidates as Array<{ symbol?: string }>)
          .map((c) => String(c.symbol ?? ""))
          .filter(Boolean),
      ),
    );
    const batch = uniqueSymbols.length
      ? await getQuotesBatch(uniqueSymbols, { fresh: true }).catch(() => [])
      : [];
    const liveQuotes = new Map<string, NonNullable<(typeof batch)[number]["quote"]>>();
    for (const item of batch) {
      if (item.quote) {
        liveQuotes.set(item.symbol, item.quote);
        liveQuotes.set(detectMarket(item.symbol).canonical, item.quote);
      }
    }

    const { calibrationPolicy, slippageProfile } = await loadLiveAccuracyContext(repo);
    const pendingPatternSet = new Set<string>();
    const guarded = (snap.candidates as any[]).map((cand) => {
      const canonical = detectMarket(String(cand.symbol ?? "")).canonical;
      const liveQ = liveQuotes.get(cand.symbol) ?? liveQuotes.get(canonical) ?? null;
      let next = applyLiveQuoteGuard(cand, liveQ);
      if (snapshotExpired && !next.dataQuality?.stale) {
        next = {
          ...next,
          grade: "D",
          qualityScore: Math.min(next.qualityScore ?? 39, 39),
          watchOnly: true,
          blockedBy: "stale — do not trade",
          dataQuality: {
            ...(next.dataQuality ?? {}),
            stale: true,
            staleReason: "Scan snapshot is older than 30 minutes — re-run scan before trading",
          },
        };
      }
      next = applySignalAccuracyPolicy(next, { calibrationPolicy, slippageProfile });
      const cachedVerdict = getCachedPatternVerdict(canonical, { quote: liveQ });
      if (cachedVerdict) {
        next = {
          ...next,
          pattern5y: evaluatePatternAgreement({
            direction: next.direction,
            timeframe: next.timeframe,
            verdict: cachedVerdict,
            signalStale: Boolean(next.dataQuality?.stale),
            signalMarketOpen: next.marketOpen,
          }),
        };
      } else if (next.pattern5y?.state === "computing") {
        pendingPatternSet.add(canonical);
      } else if (next.pattern5y) {
        // Re-check stale/closed state if live quote became stale or market closed
        if (next.dataQuality?.stale || next.marketOpen === false) {
          next = {
            ...next,
            pattern5y: evaluatePatternAgreement({
              direction: next.direction,
              timeframe: next.timeframe,
              verdict: next.pattern5y.verdict ?? null,
              signalStale: Boolean(next.dataQuality?.stale),
              signalMarketOpen: next.marketOpen,
            }),
          };
        }
      }
      return next;
    });

    res.json({
      snapshot: {
        ...snap,
        checkedAt: new Date().toISOString(),
        calibrationPolicy,
        candidates: guarded,
        byGrade: groupByGrade(guarded),
        pendingPatternSymbols: [...pendingPatternSet],
      },
    });
  });

  const makePatternBackfillHandler = (repo: AppRepo, userId: string) => {
    return (canonical: string, verdict: Pattern5yVerdict) => {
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
      void repo
        .kvGet<Record<string, any>>(`scan_snapshot:${userId}`)
        .then((snap) => {
          if (!snap || !Array.isArray(snap.candidates)) return;
          let changed = false;
          const updated = snap.candidates.map((cand: any) => {
            if (detectMarket(String(cand.symbol ?? "")).canonical !== canonical) return cand;
            changed = true;
            return {
              ...cand,
              pattern5y: evaluatePatternAgreement({
                direction: cand.direction,
                timeframe: cand.timeframe,
                verdict,
                signalStale: Boolean(cand.dataQuality?.stale),
                signalMarketOpen: cand.marketOpen,
              }),
            };
          });
          if (!changed) return;
          const prevPending = Array.isArray(snap.pendingPatternSymbols)
            ? (snap.pendingPatternSymbols as string[]).filter((s) => s !== canonical)
            : [];
          return repo.kvSet(
            `scan_snapshot:${userId}`,
            { ...snap, candidates: updated, pendingPatternSymbols: prevPending },
            30 * 60_000,
          );
        })
        .catch(() => {});
    };
  };

  app.post("/api/signals/pattern-verdicts", async (req, res) => {
    const { user, repo } = authOf(res);
    const rawSymbols = Array.isArray(req.body?.symbols)
      ? req.body.symbols.map(String).filter(Boolean).slice(0, 60)
      : [];
    if (!rawSymbols.length) {
      return res.json({ verdicts: {}, pending: [] });
    }
    // Reuse current live quotes (from gateway 20s cache or live fetch) so cached 5Y verdicts are ALWAYS
    // evaluated against fresh live quotes instead of aging out on 5Y cache age!
    const batch = await getQuotesBatch(rawSymbols, { fresh: false }).catch(() => []);
    const quotesBySymbol = new Map<string, MarketQuote | null>();
    for (const item of batch) {
      const canonical = detectMarket(item.symbol).canonical;
      quotesBySymbol.set(item.symbol, item.quote);
      quotesBySymbol.set(canonical, item.quote);
    }
    const onResolved = makePatternBackfillHandler(repo, user.id);
    const { verdicts, pending } = await warmPatternVerdicts(rawSymbols, {
      quotesBySymbol,
      maxWaitMs: 350,
      concurrency: 6,
      onResolved,
    });
    for (const [sym, v] of verdicts.entries()) {
      onResolved(sym, v);
    }
    res.json({
      verdicts: Object.fromEntries(verdicts),
      pending,
    });
  });

  app.post("/api/signals/scan", async (req, res) => {
    const { user, repo } = authOf(res);
    const explicit = Array.isArray(req.body?.symbols)
      ? req.body.symbols.map(String).filter(Boolean)
      : null;
    const universe = typeof req.body?.universe === "string" ? req.body.universe : "all";
    const timeframe = typeof req.body?.timeframe === "string" ? req.body.timeframe : "multi";
    const timeframes = Array.isArray(req.body?.timeframes)
      ? req.body.timeframes.map(String)
      : undefined;
    const save = req.body?.save !== false;
    const includeSentiment = req.body?.includeSentiment !== false;
    const enable5y = req.body?.enable5yConfirmation !== false;
    const minQuality =
      req.body?.minQuality != null && Number.isFinite(Number(req.body.minQuality))
        ? Math.max(0, Math.min(100, Number(req.body.minQuality)))
        : 0;
    const gradeFilter =
      typeof req.body?.grade === "string" && ["A", "B", "C", "D"].includes(req.body.grade)
        ? (req.body.grade as Grade)
        : null;

    const symbols = explicit?.length ? explicit : resolveUniverseSymbols(universe);
    const tfs = resolveScanTimeframes(timeframe, timeframes);
    const unified = await getUnifiedSignals(repo, symbols, {
      timeframe,
      timeframes: tfs,
      includeSentiment,
      source: "scan",
      logToLedger: false, // logged explicitly below so we capture saved IDs + notifications
      maxPatternWaitMs: enable5y ? 1200 : 0,
    });
    const cands = unified.candidates;
    const rankedAll = cands.filter((c) => c.direction !== "neutral").sort(gradeRankCompare);
    const pendingPatternSymbols = unified.pendingPatternSymbols;
    const scannedAt = new Date().toISOString();
    const scannedAtDubai = `${fmtZoned(Date.parse(scannedAt), "Asia/Dubai")} Asia/Dubai`;

    // Persist shared unfiltered snapshot so Scanner & Agent stay aligned across navigation (BUG-04 / BUG-14)
    await repo
      .kvSet(
        `scan_snapshot:${user.id}`,
        {
          scannedAt,
          universe,
          scannedSymbols: symbols.length,
          timeframes: tfs,
          totalAnalyzed: cands.length,
          calibrationPolicy: unified.calibrationPolicy,
          byGrade: groupByGrade(rankedAll),
          candidates: rankedAll,
          pendingPatternSymbols,
        },
        30 * 60_000,
      )
      .catch(() => {});

    const filtered = rankedAll.filter((c) => {
      if (minQuality > 0 && c.qualityScore < minQuality) return false;
      if (gradeFilter && c.grade !== gradeFilter) return false;
      return true;
    });

    const saved = [];
    const savedIdByKey = new Map<string, string>();
    if (save) {
      // Log EVERY generated A/B/C/D directional signal to the Signal Ledger (taken or not — no truncation!)
      for (const cand of rankedAll) {
        const ins = await repo.insertSignal({ cand, source: "scan" }).catch(() => null);
        if (ins) {
          saved.push(ins);
          savedIdByKey.set(`${cand.symbol}|${cand.timeframe}|${cand.direction}`, ins.id);
          if (!ins.duplicate && (cand.grade === "A" || cand.grade === "B") && cand.marketOpen) {
            await dispatchNotification(repo, {
              userId: user.id,
              category: "signal",
              grade: cand.grade as Grade,
              title: `${cand.direction.toUpperCase()} ${cand.symbol} · Grade ${cand.grade} · Q${cand.qualityScore}`,
              body: `${cand.timeframe} ${cand.setupLabel} — entry ${cand.entry}, SL ${cand.stopLoss}, TP ${cand.takeProfit}`,
              refId: ins.id,
            }).catch(() => {});
          }
        }
      }
      if (enable5y) {
        // Shadow-log every directional scanned signal with Asia/Dubai timestamp & 5Y agreement state (parallel, non-blocking)
        await Promise.all(
          rankedAll.map((cand) => {
            const p5 = cand.pattern5y;
            const v = p5?.verdict ?? null;
            return repo
              .logShadow5yEntry({
                signalId: savedIdByKey.get(`${cand.symbol}|${cand.timeframe}|${cand.direction}`) ?? null,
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
                source: "scan",
                gateVersion: PATTERN_5Y_GATE_VERSION,
              })
              .catch(() => {});
          }),
        );
      }
    }

    res.json({
      scannedAt,
      universe,
      scannedSymbols: symbols.length,
      timeframes: tfs,
      totalAnalyzed: cands.length,
      calibrationPolicy: unified.calibrationPolicy,
      byGrade: groupByGrade(filtered),
      candidates: filtered,
      unfilteredCount: rankedAll.length,
      pendingPatternSymbols,
      saved,
    });
  });

  app.post("/api/signals/analyze", async (req, res) => {
    const { repo } = authOf(res);
    const symbol = String(req.body?.symbol ?? "").trim();
    const timeframe = typeof req.body?.timeframe === "string" ? req.body.timeframe : "1h";
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    try {
      const unified = await getUnifiedSignals(repo, [symbol], {
        timeframes: [timeframe],
        includeSentiment: req.body?.includeSentiment !== false,
        source: "manual",
        logToLedger: true,
      });
      const cand = unified.candidates[0] ?? null;
      if (!cand) return res.status(404).json({ error: `No market data for ${symbol}` });
      let saved = null;
      if (cand.direction !== "neutral") {
        saved = await repo.insertSignal({ cand, source: "manual" }).catch(() => null);
      }
      res.json({ candidate: cand, saved, calibrationPolicy: unified.calibrationPolicy });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : "Analysis failed" });
    }
  });

  app.post("/api/signals/deep", async (req, res) => {
    const { repo } = authOf(res);
    const symbol = String(req.body?.symbol ?? "").trim();
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    const timeframes = Array.isArray(req.body?.timeframes)
      ? req.body.timeframes.map(String).filter(Boolean)
      : ["15m", "1h", "4h", "1d"];
    try {
      const deep = await getUnifiedSymbolSignals(repo, symbol, {
        timeframes,
        includeSentiment: req.body?.includeSentiment !== false,
        source: "deep",
        logToLedger: true,
      });
      if (!deep.candidates.length) {
        return res.status(404).json({ error: `No market data for ${symbol}` });
      }
      const patternReport = await analyzeHistoricalPattern(deep.symbol, {
        quote: deep.quote,
      }).catch(() => null);
      const enrichedCandidates = deep.candidates;
      res.json({
        symbol: deep.symbol,
        quote: deep.quote,
        verify: deep.verify,
        sentiment: deep.sentiment,
        calibrationPolicy: deep.calibrationPolicy,
        candidates: enrichedCandidates,
        byGrade: groupByGrade(enrichedCandidates.filter((c) => c.direction !== "neutral")),
        patternReport,
        asOf: new Date().toISOString(),
      });
    } catch (e) {
      const raw = e instanceof Error ? e.message : "Deep analysis failed";
      const safe = /Cannot read properties|TypeError|undefined/i.test(raw)
        ? `Market data feed returned an incomplete response for ${symbol}. Please retry.`
        : raw;
      res.status(400).json({ error: safe });
    }
  });

  app.post("/api/signals/evaluate", async (_req, res) => {
    const { repo } = authOf(res);
    const evaluation = await evaluateOpenSignals(
      repo,
      (symbol, o) => getHistory(symbol, { interval: o.interval, bars: o.bars, fresh: true }),
      { maxSignals: 80 },
    );
    const [resolved, openCount, shadowBreakdown] = await Promise.all([
      repo.resolvedSignals(1000),
      repo.countOpenSignals(),
      repo.countShadow5yLogBreakdown().catch(() => ({ total: 0, postFix: 0, preFix: 0 })),
    ]);
    const stats = computeSignalStats(resolved, openCount, Date.now(), {
      preFixShadowSnapshots: shadowBreakdown.preFix,
      postFixShadowSnapshots: shadowBreakdown.postFix,
    });
    res.json({ evaluation, stats });
  });

  app.delete("/api/signals", async (_req, res) => {
    const { repo } = authOf(res);
    await repo.deleteSignal();
    res.json({ ok: true });
  });

  app.delete("/api/signals/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteSignal(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/signals/pattern-analysis", async (req, res) => {
    try {
      const symbol = String(req.body?.symbol ?? "").trim();
      if (!symbol) return res.status(400).json({ error: "symbol is required" });
      const report = await analyzeHistoricalPattern(symbol, {
        windowBars: req.body?.windowBars ? Number(req.body.windowBars) : 20,
        forecastHorizonBars: req.body?.forecastHorizonBars
          ? Number(req.body.forecastHorizonBars)
          : 20,
        forceRefresh: Boolean(req.body?.forceRefresh),
      });
      res.json({ analysis: report });
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Historical pattern analysis failed";
      const safe = /Cannot read properties|TypeError|undefined/i.test(raw)
        ? `Historical market data feed returned an incomplete response for ${String(req.body?.symbol ?? "symbol")}. Please retry.`
        : raw;
      res.status(400).json({ error: safe });
    }
  });

  app.get("/api/tasks", async (_req, res) => {
    const { repo } = authOf(res);
    res.json({ tasks: await repo.listTasks() });
  });

  app.post("/api/tasks", async (req, res) => {
    const { repo } = authOf(res);
    const symbols = Array.isArray(req.body?.symbols)
      ? req.body.symbols.map(String).filter(Boolean).slice(0, 12)
      : [];
    if (!symbols.length) return res.status(400).json({ error: "At least one symbol is required" });
    const autoTrade = Boolean(req.body?.autoTrade);
    const autoTradeMinGrade =
      String(req.body?.autoTradeMinGrade ?? "B").toUpperCase() === "A" ? "A" : "B";
    const task = await repo.createTask({
      name: typeof req.body?.name === "string" ? req.body.name : undefined,
      symbols,
      timeframe: typeof req.body?.timeframe === "string" ? req.body.timeframe : "1h",
      intervalMin: Math.max(5, Number(req.body?.intervalMin ?? 60)),
      minStrength: Number(req.body?.minStrength ?? (autoTradeMinGrade === "A" ? 75 : 60)),
      active: req.body?.active !== false,
      autoTrade,
      autoTradeAccountId:
        typeof req.body?.autoTradeAccountId === "string" && req.body.autoTradeAccountId.trim()
          ? req.body.autoTradeAccountId.trim()
          : null,
      autoTradeMinGrade,
      autoTradeRiskPct: Number(req.body?.autoTradeRiskPct ?? 1),
      autoTradeMaxTradesPerRun: Number(req.body?.autoTradeMaxTradesPerRun ?? 1),
    });
    res.status(201).json({ task });
  });

  app.patch("/api/tasks/:id", async (req, res) => {
    const { repo } = authOf(res);
    const task = await repo.updateTask(req.params.id, req.body ?? {});
    if (!task) return res.status(404).json({ error: "Task not found" });
    res.json({ task });
  });

  app.delete("/api/tasks/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteTask(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/tasks/:id/run", async (req, res) => {
    const { repo } = authOf(res);
    const task = await repo.getTask(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const result = await runTaskNow(repo, task.id);
    await repo.finishTask(task.id, {
      error: result.error ?? null,
      nextRunAt: Date.now() + Math.max(5, task.intervalMin) * 60_000,
    });
    res.json(result);
  });

  // --- Risk Management & Sizing ---
  app.get("/api/risk/limits", async (_req, res) => {
    const { repo } = authOf(res);
    res.json({ limits: await repo.getRiskLimits() });
  });

  app.put("/api/risk/limits", async (req, res) => {
    const { repo } = authOf(res);
    const limits = await repo.setRiskLimits(req.body ?? {});
    res.json({ ok: true, limits });
  });

  app.get("/api/risk/dashboard", async (_req, res) => {
    const { repo } = authOf(res);
    const [accounts, limits, rawJournal, riskMode] = await Promise.all([
      repo.listAccounts(),
      repo.getRiskLimits(),
      repo.listJournal(300),
      getPaperRiskMode(repo),
    ]);
    const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
      (s): s is NonNullable<typeof s> => s !== null,
    );
    const journal = dedupeJournalEntries(rawJournal);
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const todayRealizedPnlUsd = journal
      .filter((j) => (j.closedAt ?? 0) >= todayStart.getTime())
      .reduce((s, j) => s + (j.pnlUsd ?? 0), 0);
    const peakNavUsd = snaps.reduce((s, a) => s + Math.max(a.equity ?? a.nav, a.startingCash), 0);
    const dashboard = buildRiskDashboard({
      accounts: snaps.map((s) => ({
        id: s.id,
        name: s.name,
        nav: s.nav,
        equity: s.equity,
        cash: s.cash,
        startingCash: s.startingCash,
        realizedPnl: s.realizedPnl,
        forexNotional: s.forexNotional,
        fxLeverage: s.brokerProfile?.fxLeverage,
        positions: s.positions,
      })),
      limits,
      todayRealizedPnlUsd,
      peakNavUsd,
      riskMode,
    });
    res.json({ dashboard, accounts: snaps, riskMode });
  });

  app.post("/api/risk/size", async (req, res) => {
    const { repo } = authOf(res);
    const symbol = String(req.body?.symbol ?? "").trim();
    const entry = Number(req.body?.entry);
    const stopLoss = Number(req.body?.stopLoss);
    const takeProfit =
      req.body?.takeProfit != null && req.body.takeProfit !== ""
        ? Number(req.body.takeProfit)
        : null;
    if (!symbol || !Number.isFinite(entry) || !Number.isFinite(stopLoss)) {
      return res.status(400).json({ error: "symbol, entry, and stopLoss are required" });
    }
    const [limits, accounts, riskMode] = await Promise.all([
      repo.getRiskLimits(),
      repo.listAccounts(),
      getPaperRiskMode(repo),
    ]);
    const accountId = typeof req.body?.accountId === "string" ? req.body.accountId : accounts[0]?.id;
    const [snap, brokerProfile] = await Promise.all([
      accountId ? getAccountSnapshot(repo, accountId) : Promise.resolve(null),
      getActivePaperBroker(repo, accountId),
    ]);
    const riskPct =
      req.body?.riskPct != null ? Number(req.body.riskPct) : limits.maxRiskPerTradePct;
    const side = req.body?.side === "sell" ? "sell" : "buy";
    const detected = detectMarket(symbol);
    const canonical = detected.canonical;
    const isFx = detected.market === "forex";
    const existingPos = snap?.positions.find((p) => p.symbol === canonical);
    const existingNotional = existingPos ? Math.abs(existingPos.marketValue) : 0;
    const marginLeverage = isFx
      ? brokerProfile.fxLeverage > 0
        ? brokerProfile.fxLeverage
        : 20
      : brokerProfile.cfdLeverage > 1
        ? brokerProfile.cfdLeverage
        : 1;
    const isStrict = riskMode === "strict";

    const sizing = await calculatePositionSize({
      symbol,
      side,
      entry,
      stopLoss,
      takeProfit,
      riskPct,
      maxRiskPerTradePct: isStrict ? limits.maxRiskPerTradePct : null,
      maxSymbolExposurePct: isStrict ? limits.maxSymbolExposurePct : null,
      advisoryMaxSymbolExposurePct: limits.maxSymbolExposurePct,
      riskMode,
      existingSymbolNotionalUsd: existingNotional,
      nav: snap?.equity ?? snap?.nav ?? 100_000,
      cash: snap?.freeMargin ?? snap?.cash ?? 100_000,
      marginLeverage,
      brokerName: brokerProfile.name,
      leverageLimit: isStrict ? limits.maxLeverage : marginLeverage,
    });
    res.json(sizing);
  });

  // --- Paper Broker Profiles (MT5 Fee / Spread / Leverage / Bonus Simulation) & Risk Mode ---
  app.get("/api/paper/brokers", async (req, res) => {
    const { repo } = authOf(res);
    const accountId =
      typeof req.query.accountId === "string" && req.query.accountId.trim()
        ? req.query.accountId.trim()
        : undefined;
    const [activeBroker, riskMode] = await Promise.all([
      getActivePaperBroker(repo, accountId),
      getPaperRiskMode(repo),
    ]);
    res.json({
      profiles: PAPER_BROKER_PROFILES,
      activeBroker,
      riskMode,
    });
  });

  app.post("/api/paper/broker", async (req, res) => {
    const { repo } = authOf(res);
    const brokerId = String(req.body?.brokerId ?? "").trim();
    if (!PAPER_BROKER_PROFILES.some((b) => b.id === brokerId)) {
      return res.status(400).json({ error: "Unknown paper broker profile" });
    }
    const accountId =
      typeof req.body?.accountId === "string" && req.body.accountId.trim()
        ? req.body.accountId.trim()
        : undefined;
    const activeBroker = await setActivePaperBroker(repo, brokerId, accountId);
    // Also apply across all existing user accounts if no specific accountId was supplied
    if (!accountId) {
      const accounts = await repo.listAccounts();
      await Promise.all(accounts.map((a) => setActivePaperBroker(repo, brokerId, a.id)));
    }
    const account = accountId ? await getAccountSnapshot(repo, accountId) : null;
    res.json({ ok: true, activeBroker, account });
  });

  app.post("/api/paper/risk-mode", async (req, res) => {
    const { repo } = authOf(res);
    const mode = req.body?.mode === "strict" ? "strict" : "mt5_free";
    const saved = await setPaperRiskMode(repo, mode);
    res.json({ ok: true, riskMode: saved });
  });

  // --- Paper Trading & Protective Orders ---
  app.get("/api/paper/accounts", async (_req, res) => {
    const { repo } = authOf(res);
    const accounts = await repo.listAccounts();
    const snapshots = (
      await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))
    ).filter((s): s is NonNullable<typeof s> => s !== null);
    res.json({ accounts: snapshots });
  });

  app.post("/api/paper/accounts", async (req, res) => {
    const { repo } = authOf(res);
    const name = String(req.body?.name ?? "Main").trim().slice(0, 60) || "Main";
    const baseCurrency = String(req.body?.baseCurrency ?? "USD").toUpperCase().slice(0, 6);
    const startingCash = Math.max(100, Number(req.body?.startingCash ?? 100_000));
    const acc = await repo.createAccount({ name, baseCurrency, startingCash });
    if (typeof req.body?.brokerId === "string" && req.body.brokerId.trim()) {
      await setActivePaperBroker(repo, req.body.brokerId.trim(), acc.id);
    }
    const snap = await getAccountSnapshot(repo, acc.id);
    res.status(201).json({ account: snap });
  });

  app.delete("/api/paper/accounts/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteAccount(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/paper/accounts/:id/snapshot", async (req, res) => {
    const { repo } = authOf(res);
    const snap = await getAccountSnapshot(repo, req.params.id);
    if (!snap) return res.status(404).json({ error: "Account not found" });
    res.json({ account: snap });
  });

  app.get("/api/paper/accounts/:id/orders", async (req, res) => {
    const { repo } = authOf(res);
    const orders = await repo.listOrders(req.params.id);
    // Normalize any legacy quote-currency fees (e.g. JPY on EURJPY) into USD for display (BUG-26)
    const normalized = await Promise.all(
      [...orders].reverse().map(async (o) => {
        if (o.feeCurrency === "USD" || o.fee === 0) {
          return { ...o, feeUsd: o.fee };
        }
        const ref = o.filledPrice ?? o.limitPrice ?? 1;
        const conv = (await quoteCurrencyToUsd(o.symbol, ref).catch(() => null)) ?? 1;
        return { ...o, fee: o.fee * conv, feeUsd: o.fee * conv, feeCurrency: "USD" };
      }),
    );
    res.json({ orders: normalized });
  });

  app.get("/api/paper/accounts/:id/nav", async (req, res) => {
    const { repo } = authOf(res);
    const days = req.query.days ? Math.min(365, Math.max(7, Number(req.query.days))) : 120;
    res.json({ history: await navHistory(repo, req.params.id, days) });
  });

  app.get("/api/paper/protective", async (req, res) => {
    const { repo } = authOf(res);
    const accountId = String(req.query.accountId ?? "").trim();
    if (!accountId) return res.status(400).json({ error: "accountId is required" });
    const activeOnly = req.query.active !== "0";
    res.json({ orders: await repo.listProtectiveOrders(accountId, activeOnly) });
  });

  app.post("/api/paper/protective", async (req, res) => {
    const { repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) return res.status(403).json({ error: blocked.reason });
    const accountId = String(req.body?.accountId ?? "");
    const symbol = detectMarket(String(req.body?.symbol ?? "")).canonical;
    const side = req.body?.side === "buy" ? "buy" : "sell";
    const kind = String(req.body?.kind ?? "sl") as
      | "sl"
      | "tp"
      | "trailing_stop"
      | "breakeven"
      | "oco";
    const qty = Number(req.body?.qty ?? 0);
    const triggerPrice = Number(req.body?.triggerPrice ?? 0);
    if (!accountId || !symbol || !(qty > 0) || !(triggerPrice > 0)) {
      return res.status(400).json({ error: "Invalid protective order parameters" });
    }
    try {
      const order = await repo.createProtectiveOrder({
        accountId,
        symbol,
        side,
        kind,
        qty,
        triggerPrice,
        trailDistance: req.body?.trailDistance != null ? Number(req.body.trailDistance) : null,
        highWaterMark: req.body?.highWaterMark != null ? Number(req.body.highWaterMark) : null,
        ocoGroupId: typeof req.body?.ocoGroupId === "string" ? req.body.ocoGroupId : null,
        note: typeof req.body?.note === "string" ? req.body.note : null,
      });
      res.status(201).json({ order });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : "Failed to create protective order" });
    }
  });

  app.patch("/api/paper/protective/:id", async (req, res) => {
    const { repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) return res.status(403).json({ error: blocked.reason });
    const existing = await repo.getProtectiveOrder(req.params.id);
    if (!existing || existing.status !== "active") {
      return res.status(404).json({ error: "Active protective order not found" });
    }
    const triggerPrice = Number(req.body?.triggerPrice);
    if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
      return res.status(400).json({ error: "triggerPrice must be a positive number" });
    }
    // Validate trigger side relative to live market price (BUG-23)
    const snap = await getAccountSnapshot(repo, existing.accountId);
    const pos = snap?.positions.find((p) => p.symbol === existing.symbol);
    let refPrice = pos?.lastPrice ?? 0;
    if (!(refPrice > 0)) {
      try {
        refPrice = (await getQuote(existing.symbol, { fresh: true })).price;
      } catch {
        refPrice = pos?.avgCost ?? 0;
      }
    }
    if (refPrice > 0) {
      const closingLong = existing.side === "sell";
      const isSlLike =
        existing.kind === "sl" ||
        existing.kind === "trailing_stop" ||
        existing.kind === "breakeven";
      if (isSlLike) {
        if (closingLong && triggerPrice >= refPrice) {
          return res.status(400).json({
            error: `Stop-loss for a long position must be below current price (${refPrice}).`,
          });
        }
        if (!closingLong && triggerPrice <= refPrice) {
          return res.status(400).json({
            error: `Stop-loss for a short position must be above current price (${refPrice}).`,
          });
        }
      } else {
        if (closingLong && triggerPrice <= refPrice) {
          return res.status(400).json({
            error: `Take-profit for a long position must be above current price (${refPrice}).`,
          });
        }
        if (!closingLong && triggerPrice >= refPrice) {
          return res.status(400).json({
            error: `Take-profit for a short position must be below current price (${refPrice}).`,
          });
        }
      }
    }

    await repo.updateProtectiveOrder(existing.id, { triggerPrice });
    const updated = await repo.getProtectiveOrder(existing.id);
    res.json({ ok: true, order: updated });
  });

  app.delete("/api/paper/protective/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.updateProtectiveOrder(req.params.id, { status: "canceled" });
    res.json({ ok: true });
  });

  // Inline upsert of SL and/or TP for an open position (directly from Portfolio position card)
  app.put("/api/paper/accounts/:id/positions/:symbol/protection", async (req, res) => {
    const { repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) return res.status(403).json({ error: blocked.reason });
    const accountId = req.params.id;
    const symbol = detectMarket(decodeURIComponent(req.params.symbol)).canonical;
    const snap = await getAccountSnapshot(repo, accountId);
    if (!snap) return res.status(404).json({ error: "Account not found" });
    const pos = snap.positions.find((p) => p.symbol === symbol);
    if (!pos || Math.abs(pos.qty) < 1e-9) {
      return res.status(404).json({ error: `No open position found for ${symbol}` });
    }

    const rawSl = req.body?.stopLoss;
    const rawTp = req.body?.takeProfit;
    const slProvided = rawSl !== undefined;
    const tpProvided = rawTp !== undefined;
    const nextSl = rawSl === null || rawSl === "" ? null : Number(rawSl);
    const nextTp = rawTp === null || rawTp === "" ? null : Number(rawTp);

    if (slProvided && nextSl !== null && (!Number.isFinite(nextSl) || nextSl <= 0)) {
      return res.status(400).json({ error: "Stop-loss must be a positive number or blank to remove." });
    }
    if (tpProvided && nextTp !== null && (!Number.isFinite(nextTp) || nextTp <= 0)) {
      return res.status(400).json({ error: "Take-profit must be a positive number or blank to remove." });
    }

    const isLong = pos.qty > 0;
    const refPrice = pos.lastPrice > 0 ? pos.lastPrice : pos.avgCost;
    if (nextSl !== null && refPrice > 0) {
      if (isLong && nextSl >= refPrice) {
        return res.status(400).json({
          error: `Stop-loss for a LONG position must be below current price (${refPrice}).`,
        });
      }
      if (!isLong && nextSl <= refPrice) {
        return res.status(400).json({
          error: `Stop-loss for a SHORT position must be above current price (${refPrice}).`,
        });
      }
    }
    if (nextTp !== null && refPrice > 0) {
      if (isLong && nextTp <= refPrice) {
        return res.status(400).json({
          error: `Take-profit for a LONG position must be above current price (${refPrice}).`,
        });
      }
      if (!isLong && nextTp >= refPrice) {
        return res.status(400).json({
          error: `Take-profit for a SHORT position must be below current price (${refPrice}).`,
        });
      }
    }

    const exitSide: "buy" | "sell" = isLong ? "sell" : "buy";
    const activeForSym = (await repo.listProtectiveOrders(accountId, true)).filter(
      (o) => o.symbol === symbol,
    );
    const existingSl = activeForSym.find(
      (o) => o.kind === "sl" || o.kind === "trailing_stop" || o.kind === "breakeven",
    );
    const existingTp = activeForSym.find((o) => o.kind === "tp");

    const { user } = authOf(res);
    if (slProvided) {
      if (nextSl === null) {
        if (existingSl) {
          await repo.updateProtectiveOrder(existingSl.id, { status: "canceled" });
          await repo.appendPaperAudit({
            accountId,
            symbol,
            entityType: "protection",
            entityId: existingSl.id,
            action: "protection_canceled",
            actorType: "user",
            actorId: user.id,
            before: { kind: existingSl.kind, triggerPrice: existingSl.triggerPrice },
            after: { status: "canceled" },
            reason: "Removed SL from position card",
          }).catch(() => null);
        }
      } else if (existingSl) {
        await repo.updateProtectiveOrder(existingSl.id, { triggerPrice: nextSl });
        await repo.appendPaperAudit({
          accountId,
          symbol,
          entityType: "protection",
          entityId: existingSl.id,
          action: "protection_updated",
          actorType: "user",
          actorId: user.id,
          before: { kind: existingSl.kind, triggerPrice: existingSl.triggerPrice },
          after: { kind: existingSl.kind, triggerPrice: nextSl },
          reason: "Updated SL from position card",
        }).catch(() => null);
      } else {
        const createdSl = await repo.createProtectiveOrder({
          accountId,
          symbol,
          side: exitSide,
          kind: "sl",
          qty: Math.abs(pos.qty),
          triggerPrice: nextSl,
          note: "Set from position card",
        });
        await repo.appendPaperAudit({
          accountId,
          symbol,
          entityType: "protection",
          entityId: createdSl.id,
          action: "protection_created",
          actorType: "user",
          actorId: user.id,
          before: null,
          after: { kind: "sl", triggerPrice: nextSl, qty: Math.abs(pos.qty) },
          reason: "Created SL from position card",
        }).catch(() => null);
      }
    }

    if (tpProvided) {
      if (nextTp === null) {
        if (existingTp) {
          await repo.updateProtectiveOrder(existingTp.id, { status: "canceled" });
          await repo.appendPaperAudit({
            accountId,
            symbol,
            entityType: "protection",
            entityId: existingTp.id,
            action: "protection_canceled",
            actorType: "user",
            actorId: user.id,
            before: { kind: existingTp.kind, triggerPrice: existingTp.triggerPrice },
            after: { status: "canceled" },
            reason: "Removed TP from position card",
          }).catch(() => null);
        }
      } else if (existingTp) {
        await repo.updateProtectiveOrder(existingTp.id, { triggerPrice: nextTp });
        await repo.appendPaperAudit({
          accountId,
          symbol,
          entityType: "protection",
          entityId: existingTp.id,
          action: "protection_updated",
          actorType: "user",
          actorId: user.id,
          before: { kind: existingTp.kind, triggerPrice: existingTp.triggerPrice },
          after: { kind: existingTp.kind, triggerPrice: nextTp },
          reason: "Updated TP from position card",
        }).catch(() => null);
      } else {
        const createdTp = await repo.createProtectiveOrder({
          accountId,
          symbol,
          side: exitSide,
          kind: "tp",
          qty: Math.abs(pos.qty),
          triggerPrice: nextTp,
          note: "Set from position card",
        });
        await repo.appendPaperAudit({
          accountId,
          symbol,
          entityType: "protection",
          entityId: createdTp.id,
          action: "protection_created",
          actorType: "user",
          actorId: user.id,
          before: null,
          after: { kind: "tp", triggerPrice: nextTp, qty: Math.abs(pos.qty) },
          reason: "Created TP from position card",
        }).catch(() => null);
      }
    }

    const updatedSnap = await getAccountSnapshot(repo, accountId);
    res.json({ ok: true, account: updatedSnap });
  });

  app.get("/api/paper/accounts/:id/audit", async (req, res) => {
    const { repo } = authOf(res);
    const accountId = String(req.params.id ?? "");
    const symbol = typeof req.query.symbol === "string" && req.query.symbol.trim()
      ? detectMarket(req.query.symbol.trim()).canonical
      : null;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    const entries = await repo.listPaperAudit(accountId, { symbol, limit });
    res.json({ entries });
  });

  app.get("/api/paper/accounts/:id/positions/:symbol/evidence", async (req, res) => {
    const { repo } = authOf(res);
    try {
      const evidence = await inspectPositionEvidence(
        repo,
        String(req.params.id ?? ""),
        decodeURIComponent(String(req.params.symbol ?? "")),
      );
      res.json(evidence);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : "Failed to load position evidence.",
      });
    }
  });

  app.post("/api/paper/accounts/:id/positions/:symbol/repair-entry", async (req, res) => {
    const { user, repo } = authOf(res);
    const newEntryPrice = Number(req.body?.newEntryPrice);
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    const orderId = typeof req.body?.orderId === "string" && req.body.orderId.trim() ? req.body.orderId.trim() : null;
    if (!Number.isFinite(newEntryPrice) || newEntryPrice <= 0) {
      return res.status(400).json({ error: "newEntryPrice must be a positive number." });
    }
    if (!reason) {
      return res.status(400).json({ error: "A non-empty reason is required to audit-log an entry-price repair." });
    }
    try {
      const result = await repairPositionEntry(repo, {
        accountId: String(req.params.id ?? ""),
        symbol: decodeURIComponent(String(req.params.symbol ?? "")),
        newEntryPrice,
        reason,
        actorType: "user",
        actorId: `${user.username} (${user.id})`,
        orderId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Failed to repair position entry price.",
      });
    }
  });

  app.post("/api/paper/pretrade-check", async (req, res) => {
    try {
      const { repo } = authOf(res);
      const accountId = String(req.body?.accountId ?? "");
      const rawSymbol = String(req.body?.symbol ?? "");
      const side: "buy" | "sell" = req.body?.side === "sell" ? "sell" : "buy";
      const qty = Math.max(0, Number(req.body?.qty ?? 0) || 0);
      const entryPrice = Math.max(0, Number(req.body?.entryPrice ?? 0) || 0);
      const stopLoss =
        req.body?.stopLoss != null && req.body.stopLoss !== "" && Number(req.body.stopLoss) > 0
          ? Number(req.body.stopLoss)
          : null;
      const riskPctOverride =
        req.body?.riskPct != null && Number.isFinite(Number(req.body.riskPct))
          ? Number(req.body.riskPct)
          : null;

      if (!accountId || !rawSymbol) {
        return res.status(400).json({ error: "accountId and symbol are required." });
      }
      const canonical = detectMarket(rawSymbol).canonical;
      const snap = await getAccountSnapshot(repo, accountId);
      if (!snap) return res.status(404).json({ error: "Account not found." });

      let refPx = entryPrice;
      if (!(refPx > 0)) {
        const q = await getQuote(canonical).catch(() => null);
        refPx = q?.price ?? 0;
      }
      const conv =
        refPx > 0
          ? ((await quoteCurrencyToUsd(canonical, refPx, { allowStale: true }).catch(() => null)) ?? 1)
          : 1;
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      const recentSlExitsToday = await repo
        .listRecentSlExits(accountId, todayStart.getTime())
        .catch(() => []);
      const slBySym = new Map<string, number>();
      for (const pr of snap.protectiveOrders ?? []) {
        if (
          pr.status === "active" &&
          (pr.kind === "sl" || pr.kind === "trailing_stop" || pr.kind === "breakeven") &&
          pr.triggerPrice > 0
        ) {
          slBySym.set(detectMarket(pr.symbol).canonical, pr.triggerPrice);
        }
      }
      const signalContext =
        req.body?.signalContext && typeof req.body.signalContext === "object"
          ? {
              netEdgeR:
                req.body.signalContext.netEdgeR != null
                  ? Number(req.body.signalContext.netEdgeR)
                  : null,
              pattern5yState:
                typeof req.body.signalContext.pattern5yState === "string"
                  ? req.body.signalContext.pattern5yState
                  : null,
              timeframe:
                typeof req.body.signalContext.timeframe === "string"
                  ? req.body.signalContext.timeframe
                  : null,
            }
          : null;

      const check = evaluateSmallAccountPreTradeCheck({
        equityUsd: snap.equity,
        openPositions: snap.positions.map((p) => ({
          symbol: p.symbol,
          qty: p.qty,
          avgCost: p.avgCost,
          lastPrice: p.lastPrice,
          marketValue: p.marketValue,
          stopLoss: slBySym.get(detectMarket(p.symbol).canonical) ?? null,
          convToUsd: p.conversionRate ?? 1,
        })),
        recentSlExitsToday,
        proposed: {
          symbol: canonical,
          side,
          qty,
          entryPrice: refPx,
          stopLoss,
          convToUsd: conv,
          riskPctOverride,
        },
        signalContext,
      });

      res.json({ ok: true, check });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Pre-trade check failed.",
      });
    }
  });

  app.post("/api/paper/order", async (req, res) => {
    const { user, repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) {
      return res.status(403).json({ error: blocked.reason });
    }
    const rawType = String(req.body?.type ?? "market");
    const orderType =
      rawType === "limit" || rawType === "stop_market" || rawType === "stop_limit"
        ? rawType
        : "market";
    const riskMode = await getPaperRiskMode(repo);
    const relaxedRisk =
      typeof req.body?.relaxedRisk === "boolean"
        ? req.body.relaxedRisk
        : riskMode !== "strict";
    const signalContext =
      req.body?.signalContext && typeof req.body.signalContext === "object"
        ? {
            netEdgeR:
              req.body.signalContext.netEdgeR != null
                ? Number(req.body.signalContext.netEdgeR)
                : null,
            pattern5yState:
              typeof req.body.signalContext.pattern5yState === "string"
                ? req.body.signalContext.pattern5yState
                : null,
            timeframe:
              typeof req.body.signalContext.timeframe === "string"
                ? req.body.signalContext.timeframe
                : null,
          }
        : null;
    const result = await placePaperOrder(repo, {
      accountId: String(req.body?.accountId ?? ""),
      symbol: String(req.body?.symbol ?? ""),
      side: req.body?.side === "sell" ? "sell" : "buy",
      type: orderType,
      qty: Number(req.body?.qty ?? 0),
      limitPrice:
        req.body?.limitPrice != null && req.body.limitPrice !== ""
          ? Number(req.body.limitPrice)
          : undefined,
      stopPrice:
        req.body?.stopPrice != null && req.body.stopPrice !== ""
          ? Number(req.body.stopPrice)
          : undefined,
      stopLoss: req.body?.stopLoss != null && req.body.stopLoss !== "" ? Number(req.body.stopLoss) : null,
      takeProfit: req.body?.takeProfit != null && req.body.takeProfit !== "" ? Number(req.body.takeProfit) : null,
      trailingStopPct:
        req.body?.trailingStopPct != null && req.body.trailingStopPct !== ""
          ? Number(req.body.trailingStopPct)
          : null,
      timeInForce:
        req.body?.timeInForce === "DAY" || req.body?.timeInForce === "GTD"
          ? req.body.timeInForce
          : "GTC",
      expiresAt:
        req.body?.expiresAt != null && Number.isFinite(Number(req.body.expiresAt))
          ? Number(req.body.expiresAt)
          : null,
      allowUnprotected: req.body?.allowUnprotected === true || relaxedRisk,
      relaxedRisk,
      note: typeof req.body?.note === "string" ? req.body.note : undefined,
      source: typeof req.body?.source === "string" ? req.body.source : "manual",
      actorType: "user",
      actorId: user.id,
      signalContext,
    });
    if (!result.ok) {
      return res.status(400).json(result);
    }
    const snap = await getAccountSnapshot(repo, String(req.body?.accountId ?? ""));
    res.json({ ...result, account: snap });
  });

  app.patch("/api/paper/orders/:id", async (req, res) => {
    const { user, repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) {
      return res.status(403).json({ error: blocked.reason });
    }
    const existing = await repo.getOrder(req.params.id);
    if (!existing || existing.status !== "pending") {
      return res.status(404).json({ error: "Pending order not found" });
    }
    const nextLimit =
      req.body?.limitPrice !== undefined
        ? req.body.limitPrice === null || req.body.limitPrice === ""
          ? null
          : Number(req.body.limitPrice)
        : existing.limitPrice;
    const nextStop =
      req.body?.stopPrice !== undefined
        ? req.body.stopPrice === null || req.body.stopPrice === ""
          ? null
          : Number(req.body.stopPrice)
        : existing.stopPrice ?? null;
    const nextSl =
      req.body?.stopLoss !== undefined
        ? req.body.stopLoss === null || req.body.stopLoss === ""
          ? null
          : Number(req.body.stopLoss)
        : existing.attachedStopLoss ?? null;
    const nextTp =
      req.body?.takeProfit !== undefined
        ? req.body.takeProfit === null || req.body.takeProfit === ""
          ? null
          : Number(req.body.takeProfit)
        : existing.attachedTakeProfit ?? null;
    const nextTrail =
      req.body?.trailingStopPct !== undefined
        ? req.body.trailingStopPct === null || req.body.trailingStopPct === ""
          ? null
          : Number(req.body.trailingStopPct)
        : existing.attachedTrailingStopPct ?? null;

    const refPrice = nextLimit ?? nextStop ?? 0;
    if (refPrice > 0) {
      if (nextSl != null) {
        if (!Number.isFinite(nextSl) || nextSl <= 0) {
          return res.status(400).json({ error: "stopLoss must be a positive number." });
        }
        if (existing.side === "buy" && nextSl >= refPrice) {
          return res.status(400).json({
            error: `Stop-loss (${nextSl}) for a BUY order must be below order entry price (${refPrice}).`,
          });
        }
        if (existing.side === "sell" && nextSl <= refPrice) {
          return res.status(400).json({
            error: `Stop-loss (${nextSl}) for a SELL order must be above order entry price (${refPrice}).`,
          });
        }
      }
      if (nextTp != null) {
        if (!Number.isFinite(nextTp) || nextTp <= 0) {
          return res.status(400).json({ error: "takeProfit must be a positive number." });
        }
        if (existing.side === "buy" && nextTp <= refPrice) {
          return res.status(400).json({
            error: `Take-profit (${nextTp}) for a BUY order must be above order entry price (${refPrice}).`,
          });
        }
        if (existing.side === "sell" && nextTp >= refPrice) {
          return res.status(400).json({
            error: `Take-profit (${nextTp}) for a SELL order must be below order entry price (${refPrice}).`,
          });
        }
      }
    }

    const updated = await repo.updatePendingOrder(existing.id, {
      limitPrice: nextLimit,
      stopPrice: nextStop,
      attachedStopLoss: nextSl,
      attachedTakeProfit: nextTp,
      attachedTrailingStopPct: nextTrail,
    });
    if (!updated) {
      return res.status(404).json({ error: "Pending order could not be updated" });
    }
    await repo.appendPaperAudit({
      accountId: existing.accountId,
      symbol: existing.symbol,
      entityType: "order",
      entityId: existing.id,
      action: "order_edited",
      actorType: "user",
      actorId: user.id,
      before: {
        limitPrice: existing.limitPrice,
        stopPrice: existing.stopPrice,
        attachedStopLoss: existing.attachedStopLoss,
        attachedTakeProfit: existing.attachedTakeProfit,
      },
      after: {
        limitPrice: updated.limitPrice,
        stopPrice: updated.stopPrice,
        attachedStopLoss: updated.attachedStopLoss,
        attachedTakeProfit: updated.attachedTakeProfit,
      },
      reason: "Pending order edited by user",
    }).catch(() => null);
    res.json({ ok: true, order: updated });
  });

  app.delete("/api/paper/orders/:id", async (req, res) => {
    const { user, repo } = authOf(res);
    const existing = await repo.getOrder(req.params.id);
    const ok = await repo.cancelOrder(req.params.id);
    if (!ok) return res.status(404).json({ error: "Pending order not found" });
    if (existing) {
      await repo.appendPaperAudit({
        accountId: existing.accountId,
        symbol: existing.symbol,
        entityType: "order",
        entityId: existing.id,
        action: "order_canceled",
        actorType: "user",
        actorId: user.id,
        before: { status: existing.status, limitPrice: existing.limitPrice, stopPrice: existing.stopPrice, qty: existing.qty },
        after: { status: "canceled" },
        reason: "Pending order canceled by user",
      }).catch(() => null);
      await dispatchNotification(repo, {
        userId: user.id,
        category: "paper_fill",
        title: `Pending order canceled: ${existing.side.toUpperCase()} ${existing.symbol}`,
        body: `Canceled ${existing.type} order for ${existing.qty} ${existing.symbol}${
          existing.limitPrice ? ` @ ${existing.limitPrice}` : existing.stopPrice ? ` (stop ${existing.stopPrice})` : ""
        }.`,
        refId: existing.id,
        force: true,
      }).catch(() => {});
    }
    res.json({ ok: true });
  });

  app.post("/api/paper/tick", async (req, res) => {
    const { repo } = authOf(res);
    const accountId = typeof req.body?.accountId === "string" ? req.body.accountId : null;
    const targets = accountId
      ? [await repo.getAccount(accountId)].filter((x): x is NonNullable<typeof x> => x !== null)
      : await repo.listAccounts();

    let filledLimits = 0;
    let triggeredProtective = 0;
    let stopOuts = 0;

    for (const acc of targets) {
      filledLimits += await refreshLimitOrders(repo, acc.id).catch(() => 0);
      const prot = await evaluateProtectiveOrders(repo, acc.id).catch(() => ({
        triggered: 0,
        stopOuts: 0,
      }));
      triggeredProtective += prot.triggered;
      stopOuts += prot.stopOuts;
    }

    const snapshots = (
      await Promise.all(targets.map((a) => getAccountSnapshot(repo, a.id)))
    ).filter((s): s is NonNullable<typeof s> => s !== null);

    res.json({ ok: true, filledLimits, triggeredProtective, stopOuts, accounts: snapshots });
  });

  app.get("/api/portfolio", async (_req, res) => {
    const { repo } = authOf(res);
    const [accounts, limits, rawJournal, killSwitch, personalPause, riskMode] = await Promise.all([
      repo.listAccounts(),
      repo.getRiskLimits(),
      repo.listJournal(300),
      repo.getGlobalKillSwitch(),
      repo.getPersonalPause(),
      getPaperRiskMode(repo),
    ]);
    const journal = dedupeJournalEntries(rawJournal);
    const snaps = (await Promise.all(accounts.map((a) => getAccountSnapshot(repo, a.id)))).filter(
      (s): s is NonNullable<typeof s> => s !== null,
    );
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const todayRealizedPnlUsd = journal
      .filter((j) => (j.closedAt ?? 0) >= todayStart.getTime())
      .reduce((s, j) => s + (j.pnlUsd ?? 0), 0);
    const peakNavUsd = snaps.reduce((s, a) => s + Math.max(a.equity ?? a.nav, a.startingCash), 0);
    const risk = buildRiskDashboard({
      accounts: snaps.map((s) => ({
        id: s.id,
        name: s.name,
        nav: s.nav,
        equity: s.equity,
        cash: s.cash,
        startingCash: s.startingCash,
        realizedPnl: s.realizedPnl,
        forexNotional: s.forexNotional,
        fxLeverage: s.brokerProfile?.fxLeverage,
        positions: s.positions,
      })),
      limits,
      todayRealizedPnlUsd,
      peakNavUsd,
      riskMode,
    });
    res.json({
      accounts: snaps,
      risk,
      riskMode,
      killSwitch,
      personalPause,
      recentJournal: journal.slice(0, 10),
    });
  });

  // --- Backtesting ---
  app.get("/api/backtests", async (_req, res) => {
    const { repo } = authOf(res);
    const rows = await repo.listBacktests(40);
    res.json({
      strategies: STRATEGY_INFO,
      runs: rows.map((r) => ({
        id: r.id,
        symbol: r.symbol,
        market: r.market,
        strategy: r.strategy,
        timeframe: r.timeframe ?? "1d",
        params: (() => {
          try {
            return JSON.parse(r.params);
          } catch {
            return {};
          }
        })(),
        result: (() => {
          try {
            return JSON.parse(r.result);
          } catch {
            return null;
          }
        })(),
        createdAt: r.createdAt,
      })),
    });
  });

  app.post("/api/backtest/run", async (req, res) => {
    const { repo } = authOf(res);
    const symbol = String(req.body?.symbol ?? "").trim();
    const strategy = String(req.body?.strategy ?? "sma_cross") as BacktestStrategy;
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    if (!(strategy in STRATEGY_INFO)) {
      return res.status(400).json({ error: `Unsupported strategy: ${strategy}` });
    }
    const timeframe = ["15m", "1h", "4h", "1d"].includes(String(req.body?.timeframe))
      ? String(req.body.timeframe)
      : "1d";
    const days = Math.min(3650, Math.max(30, Number(req.body?.days ?? 365)));

    try {
      const canonical = detectMarket(symbol).canonical;
      let hist;
      try {
        hist = await getHistory(canonical, {
          days,
          interval: timeframe,
          bars: timeframe === "1d" ? undefined : 900,
          fresh: true,
        });
      } catch (freshErr) {
        // Fallback to cached history if live refresh transiently fails
        hist = await getHistory(canonical, {
          days,
          interval: timeframe,
          bars: timeframe === "1d" ? undefined : 900,
          fresh: false,
        }).catch(() => {
          throw freshErr;
        });
      }
      const params = {
        initialCapital: req.body?.initialCapital != null ? Number(req.body.initialCapital) : 10_000,
        fast: req.body?.fast != null ? Number(req.body.fast) : undefined,
        slow: req.body?.slow != null ? Number(req.body.slow) : undefined,
        rsiPeriod: req.body?.rsiPeriod != null ? Number(req.body.rsiPeriod) : undefined,
        oversold: req.body?.oversold != null ? Number(req.body.oversold) : undefined,
        overbought: req.body?.overbought != null ? Number(req.body.overbought) : undefined,
        bbPeriod: req.body?.bbPeriod != null ? Number(req.body.bbPeriod) : undefined,
        bbStd: req.body?.bbStd != null ? Number(req.body.bbStd) : undefined,
        allowShorts: req.body?.allowShorts === true,
        stopLossPct:
          req.body?.stopLossPct != null && req.body.stopLossPct !== ""
            ? Number(req.body.stopLossPct)
            : null,
        takeProfitPct:
          req.body?.takeProfitPct != null && req.body.takeProfitPct !== ""
            ? Number(req.body.takeProfitPct)
            : null,
        trailingStopPct:
          req.body?.trailingStopPct != null && req.body.trailingStopPct !== ""
            ? Number(req.body.trailingStopPct)
            : null,
        feeBps: req.body?.feeBps != null && req.body.feeBps !== "" ? Number(req.body.feeBps) : undefined,
        slippageBps:
          req.body?.slippageBps != null && req.body.slippageBps !== ""
            ? Number(req.body.slippageBps)
            : undefined,
        timeframe,
        market: hist.market,
      };
      const result = runBacktest(hist.bars, strategy, params);
      const saved = await repo.insertBacktest({
        symbol: hist.symbol,
        market: hist.market,
        strategy,
        timeframe,
        params,
        result,
      });
      res.json({ id: saved.id, symbol: hist.symbol, market: hist.market, timeframe, strategy, result });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : "Backtest failed" });
    }
  });

  // --- AI Agent / Signal Engine Historical Backtesting (Async Jobs + Saved Runs + Comparison) ---
  interface InternalSignalReplayJob {
    userId: string;
    state: SignalReplayJobState;
    controller: AbortController;
  }
  const signalReplayJobs = new Map<string, InternalSignalReplayJob>();

  function pruneOldSignalReplayJobs() {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [id, entry] of signalReplayJobs.entries()) {
      if (
        entry.state.status !== "running" &&
        entry.state.status !== "queued" &&
        entry.state.updatedAt < cutoff
      ) {
        signalReplayJobs.delete(id);
      }
    }
    if (signalReplayJobs.size > 50) {
      const oldest = [...signalReplayJobs.entries()]
        .filter(([, e]) => e.state.status !== "running")
        .sort((a, b) => a[1].state.updatedAt - b[1].state.updatedAt);
      for (const [id] of oldest.slice(0, signalReplayJobs.size - 40)) {
        signalReplayJobs.delete(id);
      }
    }
  }

  app.post("/api/backtest/signal-engine/start", async (req, res) => {
    const { user, repo } = authOf(res);
    const body = (req.body ?? {}) as Partial<SignalReplayConfig> & {
      autoSave?: boolean;
      name?: string;
    };
    const symbol = String(body.symbol ?? "").trim();
    if (!symbol || symbol.length > 24) {
      return res.status(400).json({ error: "Valid instrument symbol is required." });
    }

    pruneOldSignalReplayJobs();
    // Prevent a single user from running > 2 concurrent heavy backtest jobs
    let activeForUser = 0;
    for (const j of signalReplayJobs.values()) {
      if (j.userId === user.id && (j.state.status === "running" || j.state.status === "queued")) {
        activeForUser++;
      }
    }
    if (activeForUser >= 2) {
      return res
        .status(429)
        .json({ error: "Maximum 2 concurrent signal-engine backtests allowed. Wait or cancel an active run." });
    }

    const jobId = `srj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    const nowTs = Date.now();
    const job: InternalSignalReplayJob = {
      userId: user.id,
      controller,
      state: {
        jobId,
        status: "running",
        progressPct: 1,
        phase: "Initializing historical signal-engine replay",
        processedBars: 0,
        totalBars: 0,
        startedAt: nowTs,
        updatedAt: nowTs,
        savedRunId: null,
        result: null,
      },
    };
    signalReplayJobs.set(jobId, job);

    // Run asynchronously in background with progress reporting and cancellation support
    void (async () => {
      try {
        const canonical = detectMarket(symbol).canonical;
        const [storedAgentSignals, slippageSamples] = await Promise.all([
          body.mode === "ai_agent_replay"
            ? repo.listSignals({ limit: 500, symbol: canonical }).catch(() => [])
            : Promise.resolve([]),
          repo.listPaperSlippageRecords(300).catch(() => []),
        ]);
        const measuredSlippageProfile = computeMeasuredSlippageProfile(slippageSamples);

        const result = await runSignalEngineReplay(body, {
          storedAgentSignals,
          measuredSlippageProfile,
          abortSignal: controller.signal,
          onProgress: ({ progressPct, phase, processedBars, totalBars }) => {
            job.state.progressPct = progressPct;
            job.state.phase = phase;
            job.state.processedBars = processedBars;
            job.state.totalBars = totalBars;
            job.state.updatedAt = Date.now();
          },
        });

        let savedRunId: string | null = null;
        if (body.autoSave !== false) {
          const runName =
            typeof body.name === "string" && body.name.trim()
              ? body.name.trim()
              : `${result.config.symbol} · ${result.config.timeframe} · ${
                  result.mode === "ai_agent_replay" ? "AI Agent Replay" : "Signal Engine Replay"
                }`;
          const saved = await repo.saveSignalReplayRun({ name: runName, result });
          savedRunId = saved.summary.id;
        }

        job.state.status = "completed";
        job.state.progressPct = 100;
        job.state.phase = "Completed";
        job.state.savedRunId = savedRunId;
        job.state.result = result;
        job.state.updatedAt = Date.now();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Signal-engine backtest failed";
        if (controller.signal.aborted || /cancelled/i.test(msg)) {
          job.state.status = "cancelled";
          job.state.phase = "Cancelled";
          job.state.error = "Backtest cancelled by user.";
        } else {
          job.state.status = "failed";
          job.state.phase = "Failed";
          job.state.error = msg;
        }
        job.state.updatedAt = Date.now();
      }
    })();

    res.status(202).json({ jobId, status: job.state.status });
  });

  app.get("/api/backtest/signal-engine/jobs/:jobId", async (req, res) => {
    const { user } = authOf(res);
    const job = signalReplayJobs.get(String(req.params.jobId));
    if (!job || job.userId !== user.id) {
      return res.status(404).json({ error: "Backtest job not found." });
    }
    res.json(job.state);
  });

  app.post("/api/backtest/signal-engine/jobs/:jobId/cancel", async (req, res) => {
    const { user } = authOf(res);
    const job = signalReplayJobs.get(String(req.params.jobId));
    if (!job || job.userId !== user.id) {
      return res.status(404).json({ error: "Backtest job not found." });
    }
    if (job.state.status === "running" || job.state.status === "queued") {
      job.controller.abort();
      job.state.status = "cancelled";
      job.state.phase = "Cancelled";
      job.state.updatedAt = Date.now();
    }
    res.json({ ok: true, status: job.state.status });
  });

  app.get("/api/backtest/signal-engine/runs", async (req, res) => {
    const { repo } = authOf(res);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50) || 50));
    const runs = await repo.listSignalReplayRuns(limit);
    res.json({ runs });
  });

  app.get("/api/backtest/signal-engine/runs/:id", async (req, res) => {
    const { repo } = authOf(res);
    const item = await repo.getSignalReplayRun(String(req.params.id));
    if (!item || !item.result) {
      return res.status(404).json({ error: "Saved signal-engine backtest run not found." });
    }
    const tradePage = Math.max(1, Number(req.query.tradePage ?? 1) || 1);
    const tradeLimit = Math.min(500, Math.max(10, Number(req.query.tradeLimit ?? 250) || 250));
    const decisionPage = Math.max(1, Number(req.query.decisionPage ?? 1) || 1);
    const decisionLimit = Math.min(
      500,
      Math.max(10, Number(req.query.decisionLimit ?? 250) || 250),
    );
    const paginate = req.query.paginate === "true";

    if (paginate) {
      const tStart = (tradePage - 1) * tradeLimit;
      const dStart = (decisionPage - 1) * decisionLimit;
      return res.json({
        summary: item.summary,
        result: {
          ...item.result,
          trades: item.result.trades.slice(tStart, tStart + tradeLimit),
          decisions: item.result.decisions.slice(dStart, dStart + decisionLimit),
        },
        pagination: {
          totalTrades: item.result.trades.length,
          tradePage,
          tradeLimit,
          totalDecisions: item.result.decisions.length,
          decisionPage,
          decisionLimit,
        },
      });
    }
    res.json(item);
  });

  app.post("/api/backtest/signal-engine/runs", async (req, res) => {
    const { repo } = authOf(res);
    const name = String(req.body?.name ?? "").trim();
    const result = req.body?.result as SignalReplayResult | undefined;
    if (!result || !result.config || !result.overall || !result.dataQuality) {
      return res.status(400).json({ error: "Valid signal-engine backtest result is required." });
    }
    const saved = await repo.saveSignalReplayRun({
      name: name || `${result.config.symbol} ${result.config.timeframe} Replay`,
      result,
    });
    res.status(201).json(saved);
  });

  app.delete("/api/backtest/signal-engine/runs/:id", async (req, res) => {
    const { repo } = authOf(res);
    const deleted = await repo.deleteSignalReplayRun(String(req.params.id));
    if (!deleted) {
      return res.status(404).json({ error: "Saved run not found." });
    }
    res.json({ ok: true });
  });

  app.post("/api/backtest/signal-engine/compare", async (req, res) => {
    const { repo } = authOf(res);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length < 2) {
      return res.status(400).json({ error: "Select at least 2 saved runs to compare." });
    }
    const items = await repo.getSignalReplayRunsByIds(ids);
    if (items.length < 2) {
      return res.status(404).json({ error: "Could not load at least 2 saved runs for comparison." });
    }
    res.json({
      runs: items.map(({ summary, result }) => ({
        summary,
        overall: result.overall,
        signalAccuracy: result.signalAccuracy,
        dataQuality: result.dataQuality,
        executionAssumptions: result.executionAssumptions,
        walkForwardOos: result.walkForward.aggregatedOos,
      })),
    });
  });

  // --- Trade Journal & AI Coach ---
  async function reconcileJournalEntries(repo: AppRepo, rawEntries: Awaited<ReturnType<AppRepo["listJournal"]>>) {
    const entries = dedupeJournalEntries(rawEntries);
    const accountIds = Array.from(
      new Set(
        entries
          .filter((e) => e.accountId && e.orderId)
          .map((e) => e.accountId as string),
      ),
    );
    if (!accountIds.length) return entries;
    const pnlMaps = new Map<
      string,
      Map<
        string,
        {
          grossPnlUsd: number;
          feesUsd: number;
          netPnlUsd: number;
          entryPrice: number;
          exitPrice: number;
          slippageUsd: number;
          spreadCostUsd: number;
        }
      >
    >();
    const orderById = new Map<string, { filledPrice: number | null; slippage: number; spreadCost: number }>();
    await Promise.all(
      accountIds.map(async (accId) => {
        const orders = await repo.listOrders(accId).catch(() => []);
        if (orders.length) {
          pnlMaps.set(accId, await computeClosedOrderPnlMap(orders));
          for (const o of orders) {
            orderById.set(o.id, {
              filledPrice: o.filledPrice,
              slippage: o.slippage ?? 0,
              spreadCost: o.spreadCost ?? 0,
            });
          }
        }
      }),
    );
    return dedupeJournalEntries(
      entries.map((e) => {
        if (!e.accountId || !e.orderId) return e;
        const calc = pnlMaps.get(e.accountId)?.get(e.orderId);
        const ord = orderById.get(e.orderId);
        if (!calc && !ord) return e;
        const exactExitPrice = ord?.filledPrice ?? calc?.exitPrice ?? e.exitPrice;
        const exactEntryPrice = calc?.entryPrice ?? e.entryPrice;
        const grossPnlUsd = calc ? calc.grossPnlUsd : (e.grossPnlUsd ?? null);
        const feesUsd = calc ? calc.feesUsd : (e.feesUsd ?? 0);
        const netPnlUsd =
          grossPnlUsd != null ? Math.round((grossPnlUsd - feesUsd) * 100) / 100 : e.pnlUsd;
        return {
          ...e,
          entryPrice: exactEntryPrice,
          exitPrice: exactExitPrice,
          grossPnlUsd,
          feesUsd,
          slippageUsd: calc?.slippageUsd ?? (ord ? Math.round(ord.slippage * 100) / 100 : null),
          spreadCostUsd: calc?.spreadCostUsd ?? (ord ? Math.round(ord.spreadCost * 100) / 100 : null),
          pnlUsd: netPnlUsd,
        };
      }),
    );
  }

  app.get("/api/journal", async (req, res) => {
    const { repo } = authOf(res);
    const limit = req.query.limit ? Number(req.query.limit) : 150;
    const rawEntries = await repo.listJournal(limit);
    const entries = await reconcileJournalEntries(repo, rawEntries);
    const analytics = computeJournalAnalytics(entries);
    res.json({ entries, analytics });
  });

  app.post("/api/journal", async (req, res) => {
    const { user, repo } = authOf(res);
    const symbol = detectMarket(String(req.body?.symbol ?? "")).canonical;
    const entryPrice = Number(req.body?.entryPrice ?? 0);
    const qty = Number(req.body?.qty ?? 0);
    if (!symbol || !(entryPrice > 0) || !(qty > 0)) {
      return res.status(400).json({ error: "symbol, positive entryPrice, and qty are required" });
    }
    const exitPrice =
      req.body?.exitPrice != null && req.body.exitPrice !== "" ? Number(req.body.exitPrice) : null;
    const side = req.body?.side === "sell" ? "sell" : "buy";
    let pnlUsd =
      req.body?.pnlUsd != null && req.body.pnlUsd !== "" ? Number(req.body.pnlUsd) : null;
    if (pnlUsd == null && exitPrice != null) {
      pnlUsd = (side === "buy" ? exitPrice - entryPrice : entryPrice - exitPrice) * qty;
    }

    const entry = await repo.insertJournalEntry({
      userId: user.id,
      accountId: typeof req.body?.accountId === "string" ? req.body.accountId : null,
      orderId: null,
      symbol,
      market: detectMarket(symbol).market,
      side,
      qty,
      entryPrice,
      exitPrice,
      pnlUsd: pnlUsd != null ? Math.round(pnlUsd * 100) / 100 : null,
      rMultiple:
        req.body?.rMultiple != null && req.body.rMultiple !== ""
          ? Number(req.body.rMultiple)
          : null,
      strategyTag: typeof req.body?.strategyTag === "string" ? req.body.strategyTag : null,
      setupTag: typeof req.body?.setupTag === "string" ? req.body.setupTag : null,
      sessionLabel: typeof req.body?.sessionLabel === "string" ? req.body.sessionLabel : "Manual",
      emotion: typeof req.body?.emotion === "string" ? req.body.emotion : null,
      mistakes: Array.isArray(req.body?.mistakes) ? req.body.mistakes.map(String) : [],
      notes: typeof req.body?.notes === "string" ? req.body.notes : null,
      openedAt: req.body?.openedAt ? Number(req.body.openedAt) : Date.now(),
      closedAt: exitPrice != null || pnlUsd != null ? Number(req.body?.closedAt ?? Date.now()) : null,
    });
    res.status(201).json({ entry });
  });

  app.patch("/api/journal/:id", async (req, res) => {
    const { repo } = authOf(res);
    const updated = await repo.updateJournalEntry(req.params.id, {
      strategyTag: req.body?.strategyTag,
      setupTag: req.body?.setupTag,
      emotion: req.body?.emotion,
      mistakes: Array.isArray(req.body?.mistakes) ? req.body.mistakes.map(String) : undefined,
      notes: req.body?.notes,
    });
    if (!updated) return res.status(404).json({ error: "Journal entry not found" });
    res.json({ entry: updated });
  });

  app.delete("/api/journal/:id", async (req, res) => {
    const { user, repo } = authOf(res);
    const existing = await repo.getJournalEntry(req.params.id);
    if (existing && existing.accountId) {
      await repo
        .appendPaperAudit({
          accountId: existing.accountId,
          symbol: existing.symbol,
          entityType: "journal",
          entityId: existing.id,
          action: "journal_deleted",
          actorType: "user",
          actorId: user.id,
          before: {
            journalId: existing.id,
            orderId: existing.orderId,
            symbol: existing.symbol,
            side: existing.side,
            qty: existing.qty,
            entryPrice: existing.entryPrice,
            exitPrice: existing.exitPrice,
            grossPnlUsd: existing.grossPnlUsd ?? null,
            feesUsd: existing.feesUsd ?? null,
            pnlUsd: existing.pnlUsd,
            openedAt: existing.openedAt,
            closedAt: existing.closedAt,
            notes: existing.notes,
          },
          after: { deletedFromJournalView: true, auditEvidencePreserved: true },
          reason:
            typeof req.body?.reason === "string" && req.body.reason.trim()
              ? req.body.reason.trim()
              : "Closed trade removed from journal list by user (tombstone preserved in audit log)",
        })
        .catch(() => null);
    }
    await repo.deleteJournalEntry(req.params.id);
    res.json({ ok: true, tombstoneLogged: Boolean(existing?.accountId) });
  });

  app.get("/api/journal/analytics", async (_req, res) => {
    const { repo } = authOf(res);
    const entries = await reconcileJournalEntries(repo, await repo.listJournal(300));
    res.json({ analytics: computeJournalAnalytics(entries) });
  });

  app.post("/api/journal/coach", async (req, res) => {
    const { repo } = authOf(res);
    const entries = await reconcileJournalEntries(repo, await repo.listJournal(200));
    const question = typeof req.body?.question === "string" ? req.body.question : undefined;
    const result = await generateJournalCoachReview(entries, question);
    res.json(result);
  });

  // --- Notifications & Alert Preferences ---
  app.get("/api/notifications", async (req, res) => {
    const { repo } = authOf(res);
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const [notifications, unread] = await Promise.all([
      repo.listNotifications(limit),
      repo.countUnreadNotifications(),
    ]);
    const refIds = notifications
      .map((n) => n.refId)
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0);
    const refSignals = refIds.length ? await repo.getSignalsByIds(refIds).catch(() => []) : [];
    const signalById = new Map(refSignals.map((s) => [s.id, s]));
    const enriched = notifications.map((n) => {
      const sig = n.refId ? signalById.get(n.refId) ?? null : null;
      const tradeSetup = extractNotificationTradeSetup({
        type: n.type,
        title: n.title,
        body: n.body,
        signal: sig,
      });
      return tradeSetup ? { ...n, tradeSetup } : n;
    });
    res.json({
      notifications: enriched,
      unread,
    });
  });

  app.post("/api/notifications/read", async (req, res) => {
    const { repo } = authOf(res);
    const body = (req.body ?? {}) as { ids?: unknown };
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : undefined;
    await repo.markNotificationsRead(ids);
    res.json({ ok: true });
  });

  app.delete("/api/notifications", async (_req, res) => {
    const { repo } = authOf(res);
    await repo.deleteNotification();
    res.json({ ok: true });
  });

  app.delete("/api/notifications/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteNotification(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/notifications/preferences", async (_req, res) => {
    const { repo } = authOf(res);
    const p = await repo.getNotificationPreferences();
    res.json({
      preferences: {
        minGrade: p.minGrade,
        quietHoursEnabled: p.quietHoursEnabled,
        quietStartUtc: p.quietStartUtc,
        quietEndUtc: p.quietEndUtc,
        categories: p.categories,
        browserPush: p.browserPush,
        telegramEnabled: p.telegramEnabled,
        telegramChatIdConfigured: Boolean(p.telegramChatId && p.telegramChatId.trim()),
        telegramBotConfigured: Boolean(p.telegramBotTokenEncrypted),
        updatedAt: p.updatedAt,
      },
    });
  });

  app.put("/api/notifications/preferences", async (req, res) => {
    const { repo } = authOf(res);
    let tokenEnc: string | null | undefined = undefined;
    if (req.body?.clearTelegramBotToken === true) {
      tokenEnc = null;
    } else if (typeof req.body?.telegramBotToken === "string") {
      const trimmed = req.body.telegramBotToken.trim();
      if (trimmed) {
        if (!getVaultState().ready) {
          return res.status(400).json({
            error: getVaultState().error ?? "Vault key not ready to encrypt Telegram bot token.",
          });
        }
        tokenEnc = encryptValue(trimmed);
      }
    }
    let chatIdUpdate: string | null | undefined = undefined;
    if (req.body?.clearTelegramChatId === true) {
      chatIdUpdate = null;
    } else if (typeof req.body?.telegramChatId === "string") {
      const trimmedChat = req.body.telegramChatId.trim();
      if (trimmedChat) chatIdUpdate = trimmedChat;
    }
    const saved = await repo.setNotificationPreferences({
      minGrade: req.body?.minGrade,
      quietHoursEnabled: req.body?.quietHoursEnabled,
      quietStartUtc: req.body?.quietStartUtc,
      quietEndUtc: req.body?.quietEndUtc,
      categories: req.body?.categories,
      browserPush: req.body?.browserPush,
      telegramEnabled: req.body?.telegramEnabled,
      telegramChatId: chatIdUpdate,
      telegramBotTokenEncrypted: tokenEnc,
    });
    res.json({
      ok: true,
      preferences: {
        minGrade: saved.minGrade,
        quietHoursEnabled: saved.quietHoursEnabled,
        quietStartUtc: saved.quietStartUtc,
        quietEndUtc: saved.quietEndUtc,
        categories: saved.categories,
        browserPush: saved.browserPush,
        telegramEnabled: saved.telegramEnabled,
        telegramChatIdConfigured: Boolean(saved.telegramChatId && saved.telegramChatId.trim()),
        telegramBotConfigured: Boolean(saved.telegramBotTokenEncrypted),
        updatedAt: saved.updatedAt,
      },
    });
  });

  // --- Broker Connections ---
  app.get("/api/brokers", (_req, res) => {
    res.json({ brokers: BROKERS });
  });

  app.get("/api/connections", async (_req, res) => {
    const { repo } = authOf(res);
    const rows = await repo.listConnections();
    const out = await Promise.all(
      rows.map(async (c) => {
        const { masked, decryptError } = await maskCredentials(c.credentials);
        return {
          id: c.id,
          brokerId: c.brokerId,
          name: c.name,
          environment: c.environment,
          status: decryptError ? "vault_error" : c.status,
          lastTestedAt: c.lastTestedAt,
          lastTestMessage: decryptError ?? c.lastTestMessage,
          maskedCredentials: masked,
          decryptError,
          mandate: (() => {
            try {
              return JSON.parse(c.mandate);
            } catch {
              return DEFAULT_MANDATE;
            }
          })(),
          broker: getBroker(c.brokerId) ?? null,
          createdAt: c.createdAt,
        };
      }),
    );
    res.json({ connections: out });
  });

  app.post("/api/connections", async (req, res) => {
    const { user, repo } = authOf(res);
    const vault = getVaultState();
    if (!vault.ready) {
      return res.status(503).json({
        error: vault.error ?? "Vault key is unavailable. Restore VAULT_KEY before saving broker credentials.",
      });
    }
    const envName = req.body?.environment === "live" ? "live" : "paper";
    if (envName === "live" && !user.mfaEnabled) {
      return res.status(403).json({
        error: "Two-factor authentication (2FA) must be enabled in Settings before saving live broker credentials.",
        code: "MFA_REQUIRED",
      });
    }
    const brokerId = String(req.body?.brokerId ?? "").trim();
    const broker = getBroker(brokerId);
    if (!broker) return res.status(400).json({ error: `Unknown broker: ${brokerId}` });

    const creds = req.body?.credentials;
    if (!creds || typeof creds !== "object" || Array.isArray(creds)) {
      return res.status(400).json({ error: "Credentials object is required" });
    }
    const encrypted = await encryptCredentials(creds as Record<string, string>);
    const name = String(req.body?.name ?? broker.name).trim().slice(0, 60) || broker.name;

    const conn = await repo.createConnection({
      brokerId,
      name,
      environment: envName,
      credentials: encrypted,
      mandate: JSON.stringify(DEFAULT_MANDATE),
    });
    res.status(201).json({ connection: conn ? { id: conn.id, brokerId, name, environment: envName, status: conn.status } : null });
  });

  app.post("/api/connections/:id/test", async (req, res) => {
    const { repo } = authOf(res);
    const blocked = await repo.isTradingBlocked();
    if (blocked.blocked) {
      return res.status(403).json({ error: blocked.reason });
    }
    const conn = await repo.getConnection(req.params.id);
    if (!conn) return res.status(404).json({ error: "Connection not found" });

    let plain: Record<string, string>;
    try {
      plain = await decryptCredentials(conn.credentials);
    } catch (err) {
      const msg =
        err instanceof VaultError
          ? err.message
          : "Unable to decrypt stored credentials with the active vault key.";
      return res.status(422).json({ error: msg, code: err instanceof VaultError ? err.code : "VAULT_ERROR" });
    }

    const result = await testBrokerConnection(conn.brokerId, conn.environment, plain);
    await repo.updateConnection(conn.id, {
      status: result.ok ? "connected" : "error",
      lastTestedAt: Date.now(),
      lastTestMessage: result.message,
    });
    res.json(result);
  });

  app.post("/api/connections/:id/live-order", async (_req, res) => {
    res.status(403).json(await executeLiveOrder());
  });

  app.delete("/api/connections/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteConnection(req.params.id);
    res.json({ ok: true });
  });

  // --- Agent Sessions, Attachments, Memory, Diagnostics & Chat ---
  app.get("/api/agent/model-diagnostics", async (_req, res) => {
    authOf(res);
    const diagnostics = await diagnoseConfiguredGeminiModels({ timeoutMs: 10_000 });
    res.json({ diagnostics });
  });

  app.get("/api/agent/sessions", async (_req, res) => {
    const { repo } = authOf(res);
    res.json({ sessions: await repo.listSessions() });
  });

  app.post("/api/agent/sessions", async (req, res) => {
    const { repo } = authOf(res);
    const title = String(req.body?.title ?? "New chat").trim().slice(0, 80) || "New chat";
    res.status(201).json({ session: await repo.createSession(title) });
  });

  app.patch("/api/agent/sessions/:id", async (req, res) => {
    const { repo } = authOf(res);
    const title = String(req.body?.title ?? "").trim();
    if (!title) return res.status(400).json({ error: "title is required" });
    await repo.renameSession(req.params.id, title);
    res.json({ ok: true });
  });

  app.delete("/api/agent/sessions/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteSession(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/agent/sessions/:id/messages", async (req, res) => {
    const { repo } = authOf(res);
    const session = await repo.getSession(req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ session, messages: await repo.listMessages(req.params.id) });
  });

  app.post("/api/agent/attachments", async (req, res) => {
    const { repo } = authOf(res);
    const sessionId = String(req.body?.sessionId ?? "").trim();
    const name = String(req.body?.name ?? "image.png").trim();
    const parsed = imageFromDataUrl(req.body?.dataUrl);
    if ("error" in parsed) {
      return res.status(400).json({ error: parsed.error });
    }
    if (!sessionId || !(await repo.getSession(sessionId))) {
      return res.status(404).json({ error: "Chat session not found" });
    }

    const b64 = parsed.dataUrl.split(",")[1] ?? "";
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    const att = await repo.insertAttachment({
      sessionId,
      name,
      mime: parsed.mime,
      size: bytes.byteLength,
      data: bytes,
    });
    if (!att) return res.status(500).json({ error: "Failed to save attachment" });

    const analysis = await analyzeAttachment(parsed.dataUrl, {
      withEngine: req.body?.withEngine !== false,
    });
    await repo.setAttachmentAnalysis(att.id, analysis);

    res.status(201).json({
      attachment: {
        id: att.id,
        sessionId: att.sessionId,
        name: att.name,
        mime: att.mime,
        size: att.size,
        analysis,
        createdAt: att.createdAt,
      },
    });
  });

  app.get("/api/agent/attachments/:id", async (req, res) => {
    const { repo } = authOf(res);
    const att = await repo.getAttachment(req.params.id);
    if (!att || !att.data) return res.status(404).json({ error: "Attachment not found" });
    res.setHeader("Content-Type", att.mime || "image/png");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(Buffer.from(att.data));
  });

  app.get("/api/agent/memory", async (_req, res) => {
    const { repo } = authOf(res);
    res.json({ memories: await repo.listMemories() });
  });

  app.post("/api/agent/memory", async (req, res) => {
    const { repo } = authOf(res);
    const content = String(req.body?.content ?? "").trim().slice(0, 400);
    if (!content) return res.status(400).json({ error: "content is required" });
    const memory = await repo.insertMemory({
      kind: typeof req.body?.kind === "string" ? req.body.kind : "note",
      content,
      entities: Array.isArray(req.body?.entities) ? req.body.entities.map(String) : [],
      pinned: req.body?.pinned === true,
      source: "manual",
    });
    res.status(201).json({ memory });
  });

  app.patch("/api/agent/memory/:id", async (req, res) => {
    const { repo } = authOf(res);
    const patch: { content?: string; kind?: string; pinned?: boolean } = {};
    if (typeof req.body?.content === "string") {
      const trimmed = req.body.content.trim();
      if (!trimmed) return res.status(400).json({ error: "Memory content cannot be empty" });
      patch.content = trimmed;
    }
    if (typeof req.body?.kind === "string" && req.body.kind.trim()) {
      patch.kind = req.body.kind.trim();
    }
    if (typeof req.body?.pinned === "boolean") {
      patch.pinned = req.body.pinned;
    }
    const updated = await repo.updateMemory(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: "Memory not found" });
    res.json({ ok: true, memory: updated });
  });

  app.delete("/api/agent/memory/:id", async (req, res) => {
    const { repo } = authOf(res);
    await repo.deleteMemory(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/agent/chat", async (req, res) => {
    const { user, repo } = authOf(res);
    const sessionId = String(req.body?.sessionId ?? "").trim();
    const userText = String(req.body?.message ?? "").trim();
    const clientId =
      typeof req.body?.clientId === "string" && req.body.clientId.trim()
        ? req.body.clientId.trim().slice(0, 80)
        : null;
    const attachmentIds = Array.isArray(req.body?.attachmentIds)
      ? req.body.attachmentIds.map(String)
      : [];
    const tz = typeof req.body?.tz === "string" ? req.body.tz : undefined;
    const context =
      req.body?.context && typeof req.body.context === "object"
        ? (req.body.context as Record<string, unknown>)
        : {};

    if (!sessionId || (!userText && !attachmentIds.length)) {
      return res.status(400).json({ error: "sessionId and message or attachmentIds are required" });
    }
    const session = await repo.getSession(sessionId);
    if (!session) return res.status(404).json({ error: "Session not found" });

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let closed = false;
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        closed = true;
        clearInterval(heartbeat);
      }
    }, 4_000);

    req.on("close", () => {
      closed = true;
      clearInterval(heartbeat);
    });

    const emit = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const orchestrator = new ToolOrchestrator({
      executor: (name, args) => executeTool(name, args, { repo, tz }),
      maxCallsPerTurn: 16,
      defaultTimeoutMs: 20_000,
      retryDelayMs: 200,
    });

    let pendingAssistantId: string | null = null;
    try {
      // Idempotency deduplication for retries/resends (BUG-03)
      if (clientId) {
        const existingAssistant = await repo.findMessageByClientId(sessionId, clientId, "assistant");
        if (existingAssistant) {
          if (existingAssistant.status === "done") {
            let parsedMeta = null;
            if (existingAssistant.toolMeta) {
              try {
                parsedMeta = JSON.parse(existingAssistant.toolMeta);
              } catch {
                parsedMeta = null;
              }
            }
            emit("delta", { text: existingAssistant.content });
            emit("done", {
              messageId: existingAssistant.id,
              content: existingAssistant.content,
              meta: parsedMeta,
              deduplicated: true,
            });
            return;
          }
          if (existingAssistant.status === "pending") {
            emit("status", {
              messageId: existingAssistant.id,
              status: "pending",
              detail: "Request is already generating.",
            });
            emit("done", {
              messageId: existingAssistant.id,
              content: existingAssistant.content,
              status: "pending",
              deduplicated: true,
            });
            return;
          }
        }
      }

      const existingUser = clientId
        ? await repo.findMessageByClientId(sessionId, clientId, "user")
        : null;
      const userMsg =
        existingUser ??
        (await repo.insertMessage({
          sessionId,
          role: "user",
          content: userText || "(Attached image)",
          clientId,
          status: "done",
        }));

      if (attachmentIds.length && !existingUser) {
        await repo.attachToMessage(attachmentIds, sessionId, userMsg.id);
      }

      const pendingAssistant = await repo.insertMessage({
        sessionId,
        role: "assistant",
        content: "",
        clientId,
        status: "pending",
      });
      pendingAssistantId = pendingAssistant.id;
      emit("status", { messageId: pendingAssistant.id, status: "pending" });

      const history = (await repo.listMessages(sessionId)).filter(
        (m) => m.id !== pendingAssistant.id && m.status !== "pending",
      );
      if (history.length <= 2 && session.title === "New chat" && userText) {
        await repo.renameSession(sessionId, userText.slice(0, 60));
      }

      const intent = classifyChatIntent(userText, history);
      const tools = selectToolsForIntent(intent);
      const systemParts = [buildSystemPromptForIntent(intent)];
      const screenLine = appContextLine(context);
      if (screenLine) systemParts.push(screenLine);

      const rt = await buildRealtimeContext(repo, {
        tz: tz || "Asia/Dubai",
        username: user.username,
        query: userText,
        minimal: intent.isCasualOrConcept,
        includeOpenSignals: intent.wantsSignalStatus || intent.wantsMarketScan,
        intent,
      });
      systemParts.push(rt.formatted);

      const summary = await repo.getSummary(sessionId);
      if (summary) {
        try {
          const parsedSum = JSON.parse(summary) as { text?: string };
          if (parsedSum.text) {
            systemParts.push(`## Earlier session summary\n${parsedSum.text}`);
          }
        } catch {
          // ignore
        }
      }

      // Build chat turn history (last 20 messages)
      const recentMsgs = history.slice(-20);
      const llmMessages: ChatMessage[] = [
        { role: "system", content: systemParts.join("\n\n") },
      ];

      for (const m of recentMsgs) {
        if (m.role !== "user" && m.role !== "assistant") continue;
        if (m.status === "error") continue;
        let content = m.content;
        const images: ChatImagePart[] = [];

        if (m.role === "user" && Array.isArray(m.attachments) && m.attachments.length) {
          const attNotes: string[] = [];
          for (let idx = 0; idx < m.attachments.length; idx++) {
            const meta = m.attachments[idx] as {
              id: string;
              name: string;
              mime: string;
              analysis?: any;
            };
            const fullAtt = await repo.getAttachment(meta.id);
            if (fullAtt?.data) {
              images.push({
                mimeType: fullAtt.mime || "image/png",
                data: Buffer.from(fullAtt.data).toString("base64"),
              });
            }
            if (meta.analysis) {
              attNotes.push(
                formatImageForAgent(meta.analysis, idx + 1, meta.name, {
                  includeSignalEngine: intent.wantsSignalsAny,
                }),
              );
            }
          }
          if (attNotes.length) {
            content = `${content}\n\n${attNotes.join("\n\n")}`;
          }
        }

        llmMessages.push({
          role: m.role,
          content,
          ...(images.length ? { images } : {}),
        });
      }

      // Adaptive reasoning depth: deep analytical tasks get MEDIUM thinking; quick greetings/simple lookups get LOW for snappiness.
      const needsDeepReasoning =
        !intent.isCasualOrConcept &&
        (intent.wantsSignalsAny ||
          intent.wantsPortfolio ||
          intent.wantsBacktest ||
          intent.wantsRisk ||
          intent.wantsJournal ||
          intent.wantsOrder ||
          attachmentIds.length > 0 ||
          userText.length > 90);
      const thinkingLevel: "low" | "medium" = needsDeepReasoning ? "medium" : "low";

      let finalAnswer = "";
      let streamedFinalText = "";
      const collectedSignalCards: any[] = [];
      const collectedSources: any[] = [];
      const toolTrace: Array<{ name: string; summary: string }> = [];
      let paperChanged = false;
      let memoryChanged = false;

      // Never abort mid-generation if the user navigates away; finish in background and persist to DB.
      for (let step = 0; step < 6; step++) {
        let stepStreamed = "";
        const taskTier = intent.isCasualOrConcept
          ? "fast"
          : needsDeepReasoning
            ? "deep_research"
            : "standard";
        const completion = await geminiChatCompletion(llmMessages, tools, {
          thinkingLevel: step === 0 ? thinkingLevel : "medium",
          taskTier,
          timeoutMs: 32_000,
          onDelta: (chunk) => {
            stepStreamed += chunk;
            emit("delta", { text: chunk });
          },
        });
        const choice = completion.choices?.[0]?.message;
        if (!choice) break;

        if (!choice.tool_calls?.length) {
          finalAnswer = (choice.content ?? stepStreamed).trim();
          streamedFinalText = stepStreamed;
          break;
        }

        // If the model emitted commentary before calling tools, keep final buffer clean for the actual answer.
        llmMessages.push({
          role: "assistant",
          content: choice.content,
          tool_calls: choice.tool_calls,
        });

        const parsedCalls = choice.tool_calls.map((call) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(call.function.arguments || "{}");
          } catch {
            parsedArgs = {};
          }
          return { id: call.id, name: call.function.name, args: parsedArgs };
        });

        const batchResults = await orchestrator.executeBatch(parsedCalls, {
          onStart: (c) => emit("tool_start", { name: c.name, args: c.args }),
          onEnd: (res) =>
            emit("tool_end", {
              name: res.call.name,
              ok: res.ok,
              ...(res.error ? { error: res.error } : {}),
              summary: res.output.summary,
              meta: {
                ...(res.output.meta ?? {}),
                ok: res.ok,
                cached: res.cached,
                retried: res.retried,
                blockedByGuard: res.blockedByGuard,
              },
            }),
        });

        for (const res of batchResults) {
          const out = res.output;
          toolTrace.push({
            name: res.call.name,
            summary: String(out.summary ?? ""),
          });
          if (out.meta?.signalCards) collectedSignalCards.push(...out.meta.signalCards);
          else if (out.meta?.signalCard) collectedSignalCards.push(out.meta.signalCard);
          if (out.meta?.sources) collectedSources.push(...out.meta.sources);
          if (out.meta?.paperChanged) paperChanged = true;
          if (out.meta?.memoryChanged) memoryChanged = true;

          llmMessages.push({
            role: "tool",
            tool_call_id: res.call.id,
            name: res.call.name,
            content: summarizeToolPayload(out, 16_000),
          });
        }
      }

      // Guaranteed tool-free synthesis pass if tool loop exhausted steps or returned empty text
      if (!finalAnswer.trim()) {
        try {
          let synthStreamed = "";
          const synthMessages: ChatMessage[] = [
            ...llmMessages,
            {
              role: "user",
              content:
                "Synthesize a clear, direct, quantitative final answer to my request using the tool results already collected above. Do not call any more tools.",
            },
          ];
          const synth = await geminiChatCompletion(synthMessages, [], {
            thinkingLevel: "medium",
            timeoutMs: 28_000,
            onDelta: (chunk) => {
              synthStreamed += chunk;
              emit("delta", { text: chunk });
            },
          });
          finalAnswer = (synth.choices?.[0]?.message?.content ?? synthStreamed).trim();
          streamedFinalText = synthStreamed;
        } catch {
          // Fall through to deterministic tool-summary fallback below
        }
      }

      if (!finalAnswer.trim()) {
        if (toolTrace.length) {
          finalAnswer = [
            "Here is what I gathered from live market tools (the model hit a synthesis timeout before writing full commentary):",
            ...toolTrace.map((t) => `- **${t.name}**: ${t.summary}`),
          ].join("\n");
        } else {
          finalAnswer =
            "I could not generate a complete answer on the first pass due to an upstream model timeout. Please retry your question.";
        }
      }

      const metaObj =
        collectedSignalCards.length || collectedSources.length || toolTrace.length
          ? {
              ...(collectedSignalCards.length ? { signalCards: collectedSignalCards.slice(0, 24) } : {}),
              ...(collectedSources.length ? { sources: collectedSources.slice(0, 10) } : {}),
              ...(toolTrace.length ? { toolTrace: toolTrace.slice(0, 12) } : {}),
            }
          : null;

      await repo.updateMessage(pendingAssistant.id, {
        content: finalAnswer,
        status: "done",
        toolMeta: metaObj ? JSON.stringify(metaObj) : null,
      });

      if (closed && repo.userId) {
        await dispatchNotification(repo, {
          userId: repo.userId,
          category: "signal",
          title: "Agent reply ready",
          body: finalAnswer.slice(0, 180),
          refId: pendingAssistant.id,
          force: true,
        }).catch(() => {});
      }

      // Only emit full finalAnswer as a delta if we didn't already stream it chunk-by-chunk
      if (!streamedFinalText.trim()) {
        emit("delta", { text: finalAnswer });
      }
      emit("done", {
        messageId: pendingAssistant.id,
        content: finalAnswer,
        meta: metaObj,
        paperChanged,
        memoryChanged,
      });

      // Session summarization only (silent auto-memory extraction disabled so agent_memory stays user-controlled)
      summariseSession(
        repo,
        sessionId,
        [...history, { role: "assistant", content: finalAnswer }].map((m) => ({
          role: m.role,
          content: m.content,
        })),
      ).catch(() => {});
    } catch (err) {
      const errMsg = formatFriendlyAgentError(err);
      if (pendingAssistantId) {
        await repo
          .updateMessage(pendingAssistantId, {
            content: errMsg,
            status: "error",
          })
          .catch(() => {});
      }
      emit("error", {
        error: errMsg,
        messageId: pendingAssistantId,
      });
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  });

  return app;
}

export function formatFriendlyAgentError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (
    /503|UNAVAILABLE|high demand|overloaded|RESOURCE_EXHAUSTED|429|rate limit|timeout|timed out|ETIMEDOUT|ECONNRESET/i.test(
      raw,
    )
  ) {
    return "The AI research model is temporarily busy — please retry in a few seconds.";
  }
  if (/API key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(raw)) {
    return "AI model service configuration is temporarily unavailable — please try again shortly.";
  }
  if (raw.trim().startsWith("{") || raw.includes('"error"') || raw.length > 220) {
    return "The AI research assistant hit a temporary upstream error — please retry.";
  }
  return raw.trim() || "The AI research assistant could not complete this request — please retry.";
}
