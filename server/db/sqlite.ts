import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1LikeDatabase, D1Result, D1Statement } from "../types.ts";
import {
  ADDITIVE_COLUMN_MIGRATIONS,
  POSTGRES_SCHEMA_STATEMENTS,
  toSqliteSchemaStatement,
  USER_SCOPED_TABLES,
} from "./schema.ts";

function normalizeSqliteParam(v: unknown): string | number | bigint | Uint8Array | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Uint8Array) return v;
  if (typeof v === "string" || typeof v === "number" || typeof v === "bigint") return v;
  return String(v);
}

class SqliteStatementShim implements D1Statement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly args: unknown[];

  constructor(db: DatabaseSync, sql: string, args: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }

  bind(...values: unknown[]): D1Statement {
    return new SqliteStatementShim(this.db, this.sql, values);
  }

  private boundArgs() {
    return this.args.map(normalizeSqliteParam);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.boundArgs());
    return (row as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.boundArgs()) as T[];
    return {
      results: rows,
      success: true,
      meta: { changes: 0, last_row_id: 0 },
    };
  }

  runSync(): D1Result {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...this.boundArgs());
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }

  async run(): Promise<D1Result> {
    return this.runSync();
  }
}

export class D1DatabaseShim implements D1LikeDatabase {
  readonly engine = "sqlite" as const;
  private readonly db: DatabaseSync;

  constructor(filePath: string) {
    if (filePath !== ":memory:") {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    if (filePath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    }
  }

  initSchema(): void {
    for (const pgSql of POSTGRES_SCHEMA_STATEMENTS) {
      this.db.exec(toSqliteSchemaStatement(pgSql));
    }

    const existingCols = (table: string): Set<string> => {
      const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      return new Set(rows.map((r) => String(r.name)));
    };

    for (const table of USER_SCOPED_TABLES) {
      const cols = existingCols(table);
      if (!cols.has("user_id")) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_user ON ${table}(user_id)`);
    }

    for (const m of ADDITIVE_COLUMN_MIGRATIONS) {
      const cols = existingCols(m.table);
      if (!cols.has(m.column)) {
        this.db.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.sqliteType}`);
      }
    }

    // Backfill original_filled_price for legacy filled rows before installing immutability trigger
    this.db.exec(
      `UPDATE paper_orders
         SET original_filled_price = filled_price
       WHERE status = 'filled'
         AND filled_price IS NOT NULL
         AND original_filled_price IS NULL`,
    );

    // Enforce DB-level write-once immutability on filled paper_orders rows:
    // account_id, symbol, side, filled_qty, filled_at, original_filled_price can NEVER mutate.
    // filled_price can ONLY mutate via an explicit audited repair that advances entry_edited_at with a non-empty entry_edit_reason.
    this.db.exec(`DROP TRIGGER IF EXISTS trg_paper_orders_immutable_fill`);
    this.db.exec(`
      CREATE TRIGGER trg_paper_orders_immutable_fill
      BEFORE UPDATE ON paper_orders
      WHEN OLD.status = 'filled'
      BEGIN
        SELECT CASE
          WHEN NEW.account_id IS NOT OLD.account_id
            OR NEW.symbol IS NOT OLD.symbol
            OR NEW.side IS NOT OLD.side
            OR NEW.filled_qty IS NOT OLD.filled_qty
            OR NEW.filled_at IS NOT OLD.filled_at
            OR (OLD.original_filled_price IS NOT NULL AND NEW.original_filled_price IS NOT OLD.original_filled_price)
          THEN RAISE(ABORT, 'IMMUTABLE_FILL_VIOLATION: filled paper order core attributes cannot be modified')
        END;
        SELECT CASE
          WHEN NEW.filled_price IS NOT OLD.filled_price
            AND (
              NEW.entry_edited_at IS NULL
              OR (OLD.entry_edited_at IS NOT NULL AND NEW.entry_edited_at <= OLD.entry_edited_at)
              OR NEW.entry_edit_reason IS NULL
              OR length(trim(NEW.entry_edit_reason)) = 0
            )
          THEN RAISE(ABORT, 'IMMUTABLE_ENTRY_PRICE_VIOLATION: filled_price cannot be changed without an explicit audited edit')
        END;
      END;
    `);

    try {
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_owner ON users(is_owner) WHERE is_owner = 1",
      );
    } catch {
      // ignore if pre-existing data violates single-owner constraint
    }
  }

  prepare(sql: string): D1Statement {
    return new SqliteStatementShim(this.db, sql);
  }

  async batch(statements: D1Statement[]): Promise<D1Result[]> {
    this.db.exec("BEGIN");
    try {
      const out: D1Result[] = [];
      for (const stmt of statements) {
        if (stmt instanceof SqliteStatementShim) {
          out.push(stmt.runSync());
        } else {
          out.push(await stmt.run());
        }
      }
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    const t0 = Date.now();
    this.db.exec(sql);
    const count = sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean).length;
    return { count, duration: Date.now() - t0 };
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const t0 = Date.now();
    try {
      this.db.prepare("SELECT 1").get();
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : "SQLite ping failed",
      };
    }
  }

  close(): void {
    this.db.close();
  }
}
