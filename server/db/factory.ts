import { join } from "node:path";
import { D1DatabaseShim } from "./sqlite.ts";
import { PostgresD1Shim } from "../postgres-db.ts";
import type { D1LikeDatabase } from "../types.ts";

export interface DatabaseInitOptions {
  nodeEnv?: string;
  databaseUrl?: string;
  dataDir: string;
  /** Optional dependency-injection hook for tests (PostgreSQL client factory). */
  createPostgres?: (url: string) => D1LikeDatabase & { ensureReady(): Promise<void> };
  /** Optional dependency-injection hook for tests (SQLite client factory). */
  createSqlite?: (filePath: string) => D1DatabaseShim;
}

export class DatabaseStartupError extends Error {
  readonly code: "MISSING_DATABASE_URL" | "POSTGRES_INIT_FAILED";
  constructor(code: "MISSING_DATABASE_URL" | "POSTGRES_INIT_FAILED", message: string) {
    super(message);
    this.name = "DatabaseStartupError";
    this.code = code;
  }
}

/**
 * Selects and initializes the application database backend.
 *
 * Production invariant (NODE_ENV=production):
 * - DATABASE_URL MUST be provided.
 * - PostgreSQL/Supabase MUST be used; never silently falls back to SQLite.
 * - Connection and schema migration MUST succeed or startup aborts with DatabaseStartupError.
 *
 * Local development & tests (NODE_ENV !== "production"):
 * - Uses PostgreSQL when DATABASE_URL is explicitly configured.
 * - Uses local SQLite store when DATABASE_URL is unset.
 */
export async function createDatabase(options: DatabaseInitOptions): Promise<D1LikeDatabase> {
  const nodeEnv = (options.nodeEnv ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();
  const isProd = nodeEnv === "production";
  const dbUrl = (options.databaseUrl ?? process.env.DATABASE_URL ?? "").trim();

  if (isProd && !dbUrl) {
    throw new DatabaseStartupError(
      "MISSING_DATABASE_URL",
      "FATAL: DATABASE_URL is required when NODE_ENV=production. Refusing to fall back to local SQLite.",
    );
  }

  if (dbUrl) {
    const pg = options.createPostgres
      ? options.createPostgres(dbUrl)
      : new PostgresD1Shim(dbUrl);
    try {
      await pg.ensureReady();
    } catch (err) {
      await Promise.resolve(pg.close?.()).catch(() => {});
      const detail = err instanceof Error ? err.message : String(err);
      if (isProd) {
        throw new DatabaseStartupError(
          "POSTGRES_INIT_FAILED",
          `FATAL: PostgreSQL/Supabase connection or migration failed in production: ${detail}`,
        );
      }
      throw new DatabaseStartupError(
        "POSTGRES_INIT_FAILED",
        `PostgreSQL connection or migration failed: ${detail}`,
      );
    }
    console.log("[db] using PostgreSQL / Supabase backend");
    return pg;
  }

  const sqlitePath = join(options.dataDir, "custom.db");
  const sqlite = options.createSqlite
    ? options.createSqlite(sqlitePath)
    : new D1DatabaseShim(sqlitePath);
  sqlite.initSchema();
  console.log(`[db] using local SQLite store at ${sqlitePath}`);
  return sqlite;
}
