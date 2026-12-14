import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import express from "express";
import { createServerApp, runCron } from "./server/app.ts";
import { D1DatabaseShim } from "./server/db/sqlite.ts";
import { PostgresD1Shim } from "./server/postgres-db.ts";
import { initializeVault } from "./server/security/vault.ts";
import type { D1LikeDatabase, ServerEnv } from "./server/types.ts";

const root = process.env.APP_ROOT ? resolve(process.env.APP_ROOT) : process.cwd();
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(root, ".data");
const distDir = process.env.DIST_DIR
  ? resolve(process.env.DIST_DIR)
  : join(root, "dist");
const port = Number(process.env.PORT ?? "3000") || 3000;
const host = process.env.HOST ?? "0.0.0.0";
const isProd = process.env.NODE_ENV === "production";

async function createDatabase(): Promise<D1LikeDatabase> {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl) {
    const pg = new PostgresD1Shim(dbUrl);
    await pg.ensureReady().catch((err) => {
      console.error("[server] initial PostgreSQL/Supabase connection warning:", err instanceof Error ? err.message : err);
    });
    console.log("[db] using PostgreSQL / Supabase backend");
    return pg;
  }

  const sqlitePath = join(dataDir, "custom.db");
  const sqlite = new D1DatabaseShim(sqlitePath);
  sqlite.initSchema();
  console.log(`[db] using local SQLite store at ${sqlitePath}`);
  return sqlite;
}

async function start() {
  const db = await createDatabase();
  const vault = await initializeVault(db, dataDir);
  if (vault.status !== "ready") {
    console.warn(`[vault] status=${vault.status}: ${vault.error}`);
  }

  const env: ServerEnv = {
    DB: db,
    VAULT_KEY: vault.key,
    VAULT_STATUS: vault.status,
    VAULT_ERROR: vault.error,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    DATA_DIR: dataDir,
  };

  const app = createServerApp(env);

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      root,
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use((req, res, next) => {
      if (req.path === "/sw.js" || req.path === "/manifest.json") {
        res.setHeader("Cache-Control", "no-store, must-revalidate");
      }
      next();
    });
    app.use(express.static(distDir, { index: false }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) return next();
      const indexPath = join(distDir, "index.html");
      if (existsSync(indexPath)) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.send(readFileSync(indexPath, "utf8"));
      }
      return res.status(404).send("Build artifacts not found. Run npm run build.");
    });
  }

  const server = app.listen(port, host, () => {
    console.log(`[server] Vibe Trading listening on http://${host}:${port} (${isProd ? "prod" : "dev"})`);
  });

  // Periodic background scheduler (every 60s)
  const cronTimer = setInterval(() => {
    runCron(env).catch((err) => {
      console.warn("[cron] tick error:", err instanceof Error ? err.message : err);
    });
  }, 60_000);
  cronTimer.unref?.();

  // Graceful shutdown
  const shutdown = async () => {
    clearInterval(cronTimer);
    server.close(async () => {
      await db.close?.();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start().catch((err) => {
  console.error("[server] fatal startup error:", err);
  process.exit(1);
});
