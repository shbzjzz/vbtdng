import { existsSync, readFileSync } from "node:fs";
import { Pool, types } from "pg";
import type { PoolClient, PoolConfig } from "pg";
import type { D1LikeDatabase, D1Result, D1Statement } from "./types.ts";
import {
  ADDITIVE_COLUMN_MIGRATIONS,
  POSTGRES_SCHEMA_STATEMENTS,
  USER_SCOPED_TABLES,
} from "./db/schema.ts";

// Parse PostgreSQL INT8 / BIGINT (OID 20) as JS Number so epoch-ms timestamps
// and COUNT(*) behave identically to SQLite (safe up to 9e15; epoch ms is ~1.8e12).
types.setTypeParser(20, (val: string | null) => (val === null ? null : Number(val)));

export type { D1LikeDatabase, D1Meta, D1Result, D1Statement } from "./types.ts";

function normalizeParam(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

/**
 * Converts SQLite-style `?` placeholders (and `IS ?` / `rowid`) into
 * PostgreSQL `$1, $2, ...` placeholders without touching single-quoted strings.
 */
export function convertSqliteSqlToPostgres(rawSql: string): string {
  const sql = rawSql.replace(/\browid\s+ASC\b/gi, "id ASC");
  let out = "";
  let idx = 0;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
      continue;
    }

    if (!inSingleQuote && ch === "?") {
      idx++;
      const match = /\bIS\s+$/i.exec(out);
      if (match) {
        out = out.slice(0, out.length - match[0].length) + `IS NOT DISTINCT FROM $${idx}`;
      } else {
        out += `$${idx}`;
      }
      continue;
    }

    out += ch;
  }

  return out;
}

function loadOptionalCaCert(): string | undefined {
  const inlineOrPath =
    process.env.DATABASE_CA_CERT?.trim() || process.env.PGSSLROOTCERT?.trim() || "";
  if (!inlineOrPath) return undefined;
  if (inlineOrPath.includes("-----BEGIN")) {
    return inlineOrPath.replace(/\\n/g, "\n");
  }
  if (existsSync(inlineOrPath)) {
    return readFileSync(inlineOrPath, "utf8");
  }
  return undefined;
}

export function buildPoolConfig(connectionString: string): PoolConfig {
  const trimmed = connectionString.trim();
  const ca = loadOptionalCaCert();
  const strictTls = process.env.PGSSL_STRICT === "true" || Boolean(ca);
  const disableSsl = process.env.PGSSL_DISABLE === "true";

  const tlsConfig = (isLocal: boolean): PoolConfig["ssl"] => {
    if (isLocal || disableSsl) return false;
    if (strictTls) {
      return {
        rejectUnauthorized: true,
        ...(ca ? { ca } : {}),
      };
    }
    return { rejectUnauthorized: false };
  };

  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    const port = u.port ? Number(u.port) : 5432;
    const database = u.pathname.replace(/^\/+/, "") || "postgres";

    return {
      host: u.hostname,
      port: Number.isFinite(port) ? port : 5432,
      user: decodeURIComponent(u.username || "postgres"),
      password: decodeURIComponent(u.password || ""),
      database,
      ssl: tlsConfig(isLocal),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    };
  } catch {
    const isLocal = /@(?:localhost|127\.0\.0\.1|::1)(?:[:/]|$)/i.test(trimmed);
    const cleaned = trimmed
      .replace(/[?&]sslmode=[^&]+/gi, (m, offset) =>
        offset === trimmed.indexOf("?") ? "?" : "",
      )
      .replace(/\?$/, "");
    return {
      connectionString: cleaned,
      ssl: tlsConfig(isLocal),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    };
  }
}

class PostgresStatementShim implements D1Statement {
  private readonly pool: Pool;
  private readonly rawSql: string;
  private readonly args: unknown[];

  constructor(pool: Pool, rawSql: string, args: unknown[] = []) {
    this.pool = pool;
    this.rawSql = rawSql;
    this.args = args;
  }

  bind(...values: unknown[]): D1Statement {
    return new PostgresStatementShim(this.pool, this.rawSql, values);
  }

  private compiled(): { text: string; values: unknown[] } {
    return {
      text: convertSqliteSqlToPostgres(this.rawSql),
      values: this.args.map(normalizeParam),
    };
  }

  async executeWith(client: Pool | PoolClient): Promise<D1Result> {
    const { text, values } = this.compiled();
    const res = await client.query(text, values);
    return {
      results: (res.rows ?? []) as Record<string, unknown>[],
      success: true,
      meta: { changes: res.rowCount ?? 0, last_row_id: 0 },
    };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const { text, values } = this.compiled();
    const res = await this.pool.query(text, values);
    return (res.rows?.[0] as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const { text, values } = this.compiled();
    const res = await this.pool.query(text, values);
    return {
      results: (res.rows ?? []) as T[],
      success: true,
      meta: { changes: res.rowCount ?? 0, last_row_id: 0 },
    };
  }

  async run(): Promise<D1Result> {
    return this.executeWith(this.pool);
  }
}

export class PostgresD1Shim implements D1LikeDatabase {
  readonly engine = "postgres" as const;
  readonly pool: Pool;
  ready = false;
  initError: string | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(connectionString: string) {
    this.pool = new Pool(buildPoolConfig(connectionString));
    this.pool.on("error", (err) => {
      console.error("[db] postgres pool error:", err.message);
    });
  }

  async ensureReady(): Promise<void> {
    if (this.ready) return;
    if (!this.initPromise) {
      this.initPromise = this.runInit();
    }
    return this.initPromise;
  }

  private async runInit(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(POSTGRES_SCHEMA_STATEMENTS.join(";\n"));

      const userColStmts = USER_SCOPED_TABLES.flatMap((table: string) => [
        `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS user_id TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_${table}_user ON ${table}(user_id)`,
      ]);
      await client.query(userColStmts.join(";\n"));

      const addColStmts = ADDITIVE_COLUMN_MIGRATIONS.map(
        (m: (typeof ADDITIVE_COLUMN_MIGRATIONS)[number]) =>
          `ALTER TABLE ${m.table} ADD COLUMN IF NOT EXISTS ${m.column} ${m.pgType}`,
      );
      if (addColStmts.length > 0) {
        await client.query(addColStmts.join(";\n"));
      }

      // Backfill original_filled_price for legacy filled rows before installing immutability trigger
      await client.query(`
        UPDATE paper_orders
           SET original_filled_price = filled_price
         WHERE status = 'filled'
           AND filled_price IS NOT NULL
           AND original_filled_price IS NULL
      `);

      // Enforce DB-level write-once immutability on filled paper_orders rows
      await client.query(`
        CREATE OR REPLACE FUNCTION enforce_paper_order_fill_immutability()
        RETURNS TRIGGER AS $$
        BEGIN
          IF OLD.status = 'filled' THEN
            IF NEW.account_id IS DISTINCT FROM OLD.account_id
              OR NEW.symbol IS DISTINCT FROM OLD.symbol
              OR NEW.side IS DISTINCT FROM OLD.side
              OR NEW.filled_qty IS DISTINCT FROM OLD.filled_qty
              OR NEW.filled_at IS DISTINCT FROM OLD.filled_at
              OR (OLD.original_filled_price IS NOT NULL AND NEW.original_filled_price IS DISTINCT FROM OLD.original_filled_price)
            THEN
              RAISE EXCEPTION 'IMMUTABLE_FILL_VIOLATION: filled paper order core attributes cannot be modified';
            END IF;
            IF NEW.filled_price IS DISTINCT FROM OLD.filled_price THEN
              IF NEW.entry_edited_at IS NULL
                OR (OLD.entry_edited_at IS NOT NULL AND NEW.entry_edited_at <= OLD.entry_edited_at)
                OR NEW.entry_edit_reason IS NULL
                OR length(trim(NEW.entry_edit_reason)) = 0
              THEN
                RAISE EXCEPTION 'IMMUTABLE_ENTRY_PRICE_VIOLATION: filled_price cannot be changed without an explicit audited edit';
              END IF;
            END IF;
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        DROP TRIGGER IF EXISTS trg_paper_orders_immutable_fill ON paper_orders;
        CREATE TRIGGER trg_paper_orders_immutable_fill
        BEFORE UPDATE ON paper_orders
        FOR EACH ROW
        EXECUTE FUNCTION enforce_paper_order_fill_immutability();
      `);

      try {
        await client.query(
          "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_owner ON users(is_owner) WHERE is_owner = 1",
        );
      } catch {
        console.warn("[db] could not enforce single-owner unique index on existing data");
      }

      this.ready = true;
      this.initError = null;
    } catch (err) {
      this.initError = err instanceof Error ? err.message : String(err);
      this.initPromise = null;
      throw err;
    } finally {
      client.release();
    }
  }

  prepare(sql: string): D1Statement {
    return new PostgresStatementShim(this.pool, sql);
  }

  async batch(statements: D1Statement[]): Promise<D1Result[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out: D1Result[] = [];
      for (const stmt of statements) {
        if (stmt instanceof PostgresStatementShim) {
          out.push(await stmt.executeWith(client));
        } else {
          out.push(await stmt.run());
        }
      }
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    const t0 = Date.now();
    let count = 0;
    for (const stmt of sql.split(";")) {
      const s = stmt.trim();
      if (!s || /^PRAGMA\b/i.test(s)) continue;
      await this.pool.query(convertSqliteSqlToPostgres(s));
      count++;
    }
    return { count, duration: Date.now() - t0 };
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const t0 = Date.now();
    try {
      await this.pool.query("SELECT 1");
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : "Database ping failed",
      };
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
