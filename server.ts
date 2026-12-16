import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import express from "express";
import { createServerApp, runCron } from "./server/app.ts";
import { createDatabase } from "./server/db/factory.ts";
import { initializeVault } from "./server/security/vault.ts";
import type { SchedulerHealthState, ServerEnv } from "./server/types.ts";

const root = process.env.APP_ROOT ? resolve(process.env.APP_ROOT) : process.cwd();
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(root, ".data");
const distDir = process.env.DIST_DIR
  ? resolve(process.env.DIST_DIR)
  : join(root, "dist");
const port = Number(process.env.PORT ?? "3000") || 3000;
const host = process.env.HOST ?? "0.0.0.0";
const nodeEnv = process.env.NODE_ENV ?? "development";
const isProd = nodeEnv === "production";
const SCHEDULER_INTERVAL_MS = 60_000;

async function start() {
  const db = await createDatabase({
    nodeEnv,
    databaseUrl: process.env.DATABASE_URL,
    dataDir,
  });

  const vault = await initializeVault(db, dataDir);
  if (vault.status !== "ready") {
    console.warn(`[vault] status=${vault.status}: ${vault.error}`);
  }

  const schedulerState: SchedulerHealthState = {
    enabled: true,
    running: false,
    intervalMs: SCHEDULER_INTERVAL_MS,
    startedAt: new Date().toISOString(),
    lastRunAt: null,
    lastSuccessAt: null,
    lastErrorAt: null,
    runCount: 0,
  };

  const env: ServerEnv = {
    DB: db,
    VAULT_KEY: vault.key,
    VAULT_STATUS: vault.status,
    VAULT_ERROR: vault.error,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    DATA_DIR: dataDir,
    NODE_ENV: nodeEnv,
    SCHEDULER_STATE: schedulerState,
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
      if (req.path.startsWith("/api") || req.path === "/health" || req.path === "/ready") {
        return next();
      }
      const indexPath = join(distDir, "index.html");
      if (existsSync(indexPath)) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.send(readFileSync(indexPath, "utf8"));
      }
      return res.status(404).send("Build artifacts not found. Run bun run build.");
    });
  }

  const server = app.listen(port, host, () => {
    console.log(`[server] Vibe Trading listening on http://${host}:${port} (${isProd ? "prod" : "dev"})`);
  });

  // Periodic background scheduler (every 60s)
  const cronTimer = setInterval(() => {
    if (schedulerState.running) return;
    schedulerState.running = true;
    schedulerState.lastRunAt = new Date().toISOString();
    runCron(env)
      .then(() => {
        schedulerState.lastSuccessAt = new Date().toISOString();
        schedulerState.runCount += 1;
      })
      .catch((err) => {
        schedulerState.lastErrorAt = new Date().toISOString();
        console.warn("[cron] tick error:", err instanceof Error ? err.message : err);
      })
      .finally(() => {
        schedulerState.running = false;
      });
  }, SCHEDULER_INTERVAL_MS);
  cronTimer.unref?.();

  // Graceful shutdown
  const shutdown = async () => {
    clearInterval(cronTimer);
    schedulerState.enabled = false;
    server.close(async () => {
      await db.close?.();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start().catch((err) => {
  console.error("[server] fatal startup error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
