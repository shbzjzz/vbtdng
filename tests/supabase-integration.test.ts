import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPoolConfig,
  convertSqliteSqlToPostgres,
  PostgresD1Shim,
} from "../server/postgres-db.ts";
import { createDatabase, DatabaseStartupError } from "../server/db/factory.ts";
import {
  ADDITIVE_COLUMN_MIGRATIONS,
  POSTGRES_SCHEMA_STATEMENTS,
  USER_SCOPED_TABLES,
} from "../server/db/schema.ts";
import { createRepo } from "../server/repo.ts";
import { createServerApp } from "../server/app.ts";
import { clearAuthRateLimiters } from "../server/security/auth.ts";
import { configureVaultKey, generateVaultKey } from "../server/security/vault.ts";
import {
  clearFxRateCache,
  setRiskQuoteProvider,
} from "../server/risk/manager.ts";
import {
  getAccountSnapshot,
  placePaperOrder,
  setActivePaperBroker,
  setPaperProviders,
} from "../server/trading/paper.ts";
import { evaluateResearchHealth } from "../server/signals/monitor.ts";
import { getQuote } from "../server/market/gateway.ts";
import { marketClock } from "../server/market/time.ts";
import type { MarketKind } from "../server/types.ts";

// ---------------------------------------------------------------------------
// 1. Always-run PostgreSQL/Supabase Compatibility & Safety Contracts
// ---------------------------------------------------------------------------

test("Supabase/Postgres contract: SQL conversion, TLS config preservation, schema structure & production DB guard", async () => {
  // SQL placeholder + IS NULL-safe conversion
  assert.equal(
    convertSqliteSqlToPostgres("SELECT * FROM users WHERE username = ? AND deleted_at IS ? ORDER BY rowid ASC"),
    "SELECT * FROM users WHERE username = $1 AND deleted_at IS NOT DISTINCT FROM $2 ORDER BY id ASC",
  );
  // Single-quoted '?' must never be rewritten
  assert.equal(
    convertSqliteSqlToPostgres("SELECT '?' AS q, id FROM users WHERE id = ?"),
    "SELECT '?' AS q, id FROM users WHERE id = $1",
  );

  // TLS config preservation (local disables SSL; remote defaults to non-strict rejectUnauthorized:false unless PGSSL_STRICT/CA is set)
  const localCfg = buildPoolConfig("postgresql://postgres:pass@127.0.0.1:5432/testdb");
  assert.equal(localCfg.ssl, false);
  const remoteCfg = buildPoolConfig("postgresql://postgres:pass@db.example.supabase.co:5432/postgres");
  assert.ok(remoteCfg.ssl && typeof remoteCfg.ssl === "object");

  // Production MUST refuse to start without DATABASE_URL (no silent SQLite fallback)
  await assert.rejects(
    () =>
      createDatabase({
        nodeEnv: "production",
        databaseUrl: "",
        dataDir: tmpdir(),
      }),
    (err: unknown) => err instanceof DatabaseStartupError && /DATABASE_URL/i.test(err.message),
  );

  // Additive schema compatibility checks (all CREATE TABLE IF NOT EXISTS, non-destructive)
  assert.ok(POSTGRES_SCHEMA_STATEMENTS.length >= 15);
  for (const stmt of POSTGRES_SCHEMA_STATEMENTS) {
    assert.ok(
      !/\bDROP\s+TABLE\b/i.test(stmt) && !/\bTRUNCATE\b/i.test(stmt),
      `Schema statement must be non-destructive: ${stmt.slice(0, 60)}`,
    );
  }
  assert.ok(ADDITIVE_COLUMN_MIGRATIONS.length > 0);
  assert.ok(USER_SCOPED_TABLES.includes("paper_accounts"));
  assert.ok(USER_SCOPED_TABLES.includes("signals"));
  assert.ok(USER_SCOPED_TABLES.includes("trade_journal"));
});

// ---------------------------------------------------------------------------
// 2. Live PostgreSQL / Supabase Test-DB Integration Suite
//    Runs ONLY when TEST_DATABASE_URL is explicitly configured and strictly
//    differs from production DATABASE_URL.
// ---------------------------------------------------------------------------

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim() || "";
const PROD_DATABASE_URL = process.env.DATABASE_URL?.trim() || "";

test("Supabase/Postgres live integration: connection, migrations, restart persistence, FX valuation, monitoring & production start", async (t) => {
  if (!TEST_DATABASE_URL) {
    t.skip("TEST_DATABASE_URL is not configured; skipping live PostgreSQL/Supabase integration test.");
    return;
  }

  // HARD SAFETY GUARD: NEVER run tests against production DATABASE_URL
  assert.notEqual(
    TEST_DATABASE_URL,
    PROD_DATABASE_URL,
    "Refusing to run integration test: TEST_DATABASE_URL must be a separate test database, never equal to DATABASE_URL.",
  );

  const testUserId = `pg-integ-user-${Date.now()}`;
  const testUsername = `pg_integ_${Date.now()}`;
  let accountId = "";

  // 1. Connect via PostgresD1Shim & verify idempotent migrations (run twice)
  const db1 = new PostgresD1Shim(TEST_DATABASE_URL);
  await db1.ensureReady();
  await db1.ensureReady();
  assert.equal(await db1.ping(), true);

  // Verify required tables exist in PostgreSQL catalog
  const tablesRes = await db1
    .prepare(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('users','paper_accounts','paper_orders','trade_journal','signals','kv_store')",
    )
    .all<{ table_name: string }>();
  const tableSet = new Set(tablesRes.results.map((r) => r.table_name));
  for (const required of [
    "users",
    "paper_accounts",
    "paper_orders",
    "trade_journal",
    "signals",
    "kv_store",
  ]) {
    assert.ok(tableSet.has(required), `Missing required PostgreSQL table: ${required}`);
  }

  // Seed deterministic FX quotes for repeatable cross-currency valuation
  clearFxRateCache();
  const fxPrices: Record<string, number> = {
    "EURGBP=X": 0.8500,
    "GBPUSD=X": 1.3000,
    "USDJPY=X": 150.0,
  };
  setPaperProviders({
    quote: async (sym) => {
      const p = fxPrices[sym.toUpperCase()];
      if (p == null) throw new Error(`Missing test quote ${sym}`);
      return { symbol: sym, price: p, market: "forex", source: "pg-integ" };
    },
    clock: (market: MarketKind) => ({
      market,
      open: true,
      phase: "open",
      label: "Test open",
      localTime: "12:00",
      timezone: "UTC",
    }),
  });
  setRiskQuoteProvider(async (sym) => {
    const p = fxPrices[sym.toUpperCase()];
    if (p == null) throw new Error(`Missing test FX quote ${sym}`);
    return { price: p };
  });

  try {
    // 2. Create isolated user, paper account, FX order history, and persistent monitoring snapshot
    await db1
      .prepare(
        "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(testUserId, testUsername, "test-hash-not-used", "user", Date.now())
      .run();

    const repo1 = createRepo(db1, testUserId);
    const acc = await repo1.createAccount({
      name: "PG Restart Verification",
      startingCash: 100_000,
      baseCurrency: "USD",
    });
    accountId = acc.id;
    await setActivePaperBroker(repo1, "onys_kapital_raw", acc.id);

    const openOrder = await placePaperOrder(repo1, {
      accountId: acc.id,
      symbol: "EURGBP=X",
      side: "buy",
      qty: 10_000,
      type: "market",
      relaxedRisk: true,
    });
    assert.equal(openOrder.ok, true, openOrder.message);

    // Move price and persist a research monitoring snapshot
    fxPrices["EURGBP=X"] = 0.8600;
    const snapBeforeRestart = await getAccountSnapshot(repo1, acc.id);
    assert.ok(snapBeforeRestart);
    assert.equal(snapBeforeRestart.valuation.status, "complete");
    assert.equal(snapBeforeRestart.positions.length, 1);

    const monitorSnapshot = evaluateResearchHealth({
      resolvedSignals: [],
      marketDataQuality: { totalChecks: 10, staleOrFailedChecks: 0 },
    });
    await repo1.setSetting("research_monitor_last_snapshot", monitorSnapshot);

    // Close DB pool cleanly to simulate server restart
    await db1.close();

    // 3. Reconnect fresh PostgresD1Shim after restart & verify all records + FX valuation + monitoring state survived
    const db2 = new PostgresD1Shim(TEST_DATABASE_URL);
    await db2.ensureReady();
    const repo2 = createRepo(db2, testUserId);

    const accAfter = await repo2.getAccount(accountId);
    assert.ok(accAfter, "Paper account must persist across PostgreSQL reconnect/restart");
    assert.equal(accAfter.name, "PG Restart Verification");

    const ordersAfter = await repo2.listOrders(accountId);
    assert.equal(ordersAfter.length, 1);
    assert.equal(ordersAfter[0].symbol, "EURGBP=X");

    const snapAfterRestart = await getAccountSnapshot(repo2, accountId);
    assert.ok(snapAfterRestart);
    assert.equal(snapAfterRestart.valuation.status, "complete");
    assert.equal(snapAfterRestart.positions.length, 1);
    assert.equal(snapAfterRestart.positions[0].qty, 10_000);
    assert.ok(
      Math.abs((snapAfterRestart.navUsd ?? 0) - (snapBeforeRestart.navUsd ?? 0)) < 0.01,
      "FX account NAV must match identically after restart",
    );
    assert.ok(
      snapAfterRestart.reconciliation.navDiscrepancyUsd != null &&
        Math.abs(snapAfterRestart.reconciliation.navDiscrepancyUsd) < 0.05,
    );

    const savedMonitor = await repo2.getSetting<typeof monitorSnapshot | null>(
      "research_monitor_last_snapshot",
      null,
    );
    assert.ok(savedMonitor, "Monitoring state must persist across restart");
    assert.equal(savedMonitor.status, monitorSnapshot.status);

    // 4. Verify Express /health and /ready endpoints backed by live PostgresD1Shim
    clearAuthRateLimiters();
    const dir = mkdtempSync(join(tmpdir(), "vbtdng-pg-"));
    const key = generateVaultKey();
    configureVaultKey(key, "ready", null);
    const app = createServerApp({
      DB: db2,
      DATA_DIR: dir,
      ALLOWED_ORIGINS: "https://trusted.example",
      VAULT_KEY: key,
      VAULT_STATUS: "ready",
      VAULT_ERROR: null,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(healthRes.status, 200);
      const readyRes = await fetch(`http://127.0.0.1:${port}/ready`);
      assert.equal(readyRes.status, 200);
      const readyBody = (await readyRes.json()) as { ok: boolean; database?: string };
      assert.equal(readyBody.ok, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }

    // 5. Verify exact production start command (`node server.ts` with NODE_ENV=production & DATABASE_URL=TEST_DATABASE_URL)
    const prodPort = 3297;
    const prodDir = mkdtempSync(join(tmpdir(), "vbtdng-prod-start-"));
    const child = spawn(process.execPath, ["server.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: TEST_DATABASE_URL,
        DATA_DIR: prodDir,
        PORT: String(prodPort),
        VAULT_MASTER_KEY: generateVaultKey(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    try {
      let readyOk = false;
      for (let i = 0; i < 40; i++) {
        try {
          const h = await fetch(`http://127.0.0.1:${prodPort}/health`);
          const r = await fetch(`http://127.0.0.1:${prodPort}/ready`);
          if (h.status === 200 && r.status === 200) {
            readyOk = true;
            break;
          }
        } catch {
          // retry until server binds
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(
        readyOk,
        true,
        `Production start command (node server.ts) did not become ready. stderr=${stderr.slice(0, 400)}`,
      );
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 200));
      rmSync(prodDir, { recursive: true, force: true });
    }

    // Cleanup ONLY the isolated test user rows created by this test
    await db2.prepare("DELETE FROM paper_orders WHERE account_id = ?").bind(accountId).run();
    await db2.prepare("DELETE FROM trade_journal WHERE user_id = ?").bind(testUserId).run();
    await db2.prepare("DELETE FROM paper_accounts WHERE user_id = ?").bind(testUserId).run();
    await db2.prepare("DELETE FROM kv_store WHERE key LIKE ?").bind(`%${accountId}%`).run();
    await db2.prepare("DELETE FROM users WHERE id = ?").bind(testUserId).run();
    await db2.close();
  } finally {
    setRiskQuoteProvider((symbol, opts) => getQuote(symbol, opts));
    setPaperProviders({ clock: marketClock });
    clearFxRateCache();
  }
});
