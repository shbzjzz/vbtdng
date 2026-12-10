import { Pool, types } from "pg";
import type { PoolClient, PoolConfig } from "pg";

// Parse PostgreSQL INT8 / BIGINT (OID 20) as JS Number so epoch-ms timestamps
// and COUNT(*) behave identically to SQLite (safe up to 9e15; epoch ms is ~1.8e12).
types.setTypeParser(20, (val: string | null) => (val === null ? null : Number(val)));

export interface D1Meta {
  changes: number;
  last_row_id: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1LikeDatabase {
  engine: "postgres" | "sqlite";
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<{ count: number; duration: number }>;
  close(): Promise<void> | void;
}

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
      // Check if preceded by `IS` keyword (e.g. `s.user_id IS ?` -> `IS NOT DISTINCT FROM $1`)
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

function buildPoolConfig(connectionString: string): PoolConfig {
  const trimmed = connectionString.trim();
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
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    };
  } catch {
    // Fallback if password contains raw unencoded characters (e.g. `#` or `@`)
    const isLocal = /@(?:localhost|127\.0\.0\.1|::1)(?:[:/]|$)/i.test(trimmed);
    const cleaned = trimmed.replace(/[?&]sslmode=[^&]+/gi, (m, offset) =>
      offset === trimmed.indexOf("?") ? "?" : "",
    ).replace(/\?$/, "");
    return {
      connectionString: cleaned,
      ssl: isLocal ? false : { rejectUnauthorized: false },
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

const POSTGRES_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_owner INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS broker_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    broker_id TEXT NOT NULL,
    name TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'paper',
    credentials TEXT NOT NULL,
    mandate TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'untested',
    last_tested_at BIGINT,
    last_test_message TEXT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_broker_connections_user ON broker_connections(user_id)`,
  `CREATE TABLE IF NOT EXISTS paper_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    name TEXT NOT NULL,
    base_currency TEXT NOT NULL DEFAULT 'USD',
    cash DOUBLE PRECISION NOT NULL,
    starting_cash DOUBLE PRECISION NOT NULL,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_paper_accounts_user ON paper_accounts(user_id)`,
  `CREATE TABLE IF NOT EXISTS paper_orders (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    market TEXT NOT NULL,
    side TEXT NOT NULL,
    type TEXT NOT NULL,
    qty DOUBLE PRECISION NOT NULL,
    limit_price DOUBLE PRECISION,
    status TEXT NOT NULL DEFAULT 'pending',
    filled_price DOUBLE PRECISION,
    filled_qty DOUBLE PRECISION,
    fee DOUBLE PRECISION NOT NULL DEFAULT 0,
    note TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at BIGINT NOT NULL,
    filled_at BIGINT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_paper_orders_account ON paper_orders(account_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS backtest_runs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    symbol TEXT NOT NULL,
    market TEXT NOT NULL,
    strategy TEXT NOT NULL,
    timeframe TEXT,
    params TEXT NOT NULL DEFAULT '{}',
    result TEXT NOT NULL,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_backtest_runs_user ON backtest_runs(user_id)`,
  `CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    title TEXT NOT NULL,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_sessions_user ON chat_sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tool_name TEXT,
    tool_args TEXT,
    tool_meta TEXT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    symbol TEXT NOT NULL,
    market TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    direction TEXT NOT NULL,
    strength DOUBLE PRECISION NOT NULL,
    grade TEXT,
    setup TEXT,
    setup_label TEXT,
    entry DOUBLE PRECISION NOT NULL,
    stop_loss DOUBLE PRECISION NOT NULL,
    take_profit DOUBLE PRECISION NOT NULL,
    risk_reward DOUBLE PRECISION NOT NULL,
    time_horizon TEXT NOT NULL,
    stop_atr DOUBLE PRECISION,
    trigger TEXT,
    trigger_bar TEXT,
    signal_ts BIGINT,
    confluence DOUBLE PRECISION,
    prob DOUBLE PRECISION,
    edge_r DOUBLE PRECISION,
    cost_pct DOUBLE PRECISION,
    cost_r DOUBLE PRECISION,
    data_quality TEXT,
    session_label TEXT,
    event_risk TEXT,
    factors TEXT,
    sentiment TEXT,
    levels TEXT,
    news_used TEXT,
    validation TEXT,
    rationale TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    task_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    exit_reason TEXT,
    exit_ts BIGINT,
    exit_price DOUBLE PRECISION,
    entry_price DOUBLE PRECISION,
    pnl_pct DOUBLE PRECISION,
    r_multiple DOUBLE PRECISION,
    net_r DOUBLE PRECISION,
    bars_held INTEGER,
    max_favorable DOUBLE PRECISION,
    max_adverse DOUBLE PRECISION,
    mfe_r DOUBLE PRECISION,
    mae_r DOUBLE PRECISION,
    eval_interval TEXT,
    checked_at BIGINT,
    created_at BIGINT NOT NULL,
    analyzed_at BIGINT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_signals_created ON signals(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_signals_user ON signals(user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS scan_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    name TEXT,
    symbols TEXT NOT NULL DEFAULT '[]',
    timeframe TEXT NOT NULL DEFAULT '1h',
    interval_min INTEGER NOT NULL DEFAULT 60,
    min_strength INTEGER NOT NULL DEFAULT 60,
    active INTEGER NOT NULL DEFAULT 1,
    last_run_at BIGINT,
    next_run_at BIGINT,
    run_count INTEGER NOT NULL DEFAULT 0,
    claimed_at BIGINT,
    claimed_by TEXT,
    last_error TEXT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_tasks_user ON scan_tasks(user_id)`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    ref_id TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS setup_stats (
    market TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    stats_key TEXT NOT NULL,
    stats TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (market, timeframe, stats_key)
  )`,
  `CREATE TABLE IF NOT EXISTS kv_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    expires_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS signal_plans (
    signal_id TEXT PRIMARY KEY,
    plan TEXT NOT NULL,
    indicators TEXT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_memory (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    entities TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    last_used_at BIGINT,
    use_count INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memory_kind ON agent_memory(kind, pinned)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memory_user ON agent_memory(user_id, pinned)`,
  `CREATE TABLE IF NOT EXISTS chat_attachments (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    message_id TEXT,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BYTEA NOT NULL,
    analysis TEXT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_attachments_session ON chat_attachments(session_id, created_at)`,
];

const USER_SCOPED_TABLES = [
  "broker_connections",
  "paper_accounts",
  "backtest_runs",
  "chat_sessions",
  "signals",
  "scan_tasks",
  "notifications",
  "agent_memory",
];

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
      const check = await client.query(
        "SELECT to_regclass('public.users') AS u, to_regclass('public.chat_attachments') AS a, to_regclass('public.agent_memory') AS m",
      );
      const row = check.rows?.[0] as
        | { u?: string | null; a?: string | null; m?: string | null }
        | undefined;
      if (!row?.u || !row?.a || !row?.m) {
        await client.query(POSTGRES_SCHEMA_STATEMENTS.join(";\n"));
        const alterStmts = USER_SCOPED_TABLES.flatMap((table) => [
          `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS user_id TEXT`,
          `CREATE INDEX IF NOT EXISTS idx_${table}_user ON ${table}(user_id)`,
        ]);
        await client.query(alterStmts.join(";\n"));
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

  async close(): Promise<void> {
    await this.pool.end();
  }
}
