-- Vibe Trading — Cloudflare D1 schema (snake_case, epoch-ms INTEGER timestamps, 0/1 booleans)
-- Apply with:  bunx wrangler d1 execute vibe-trading --remote --file=apps/worker/src/db/schema.sql
-- Every statement is idempotent (IF NOT EXISTS), so re-applying after an upgrade is safe:
-- features added later live in their own tables rather than in new columns, so no ALTER is needed.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,            -- pbkdf2$sha256$<iter>$<salt b64>$<hash b64>
  is_owner INTEGER NOT NULL DEFAULT 0,    -- first registered account
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,            -- sha256(token); the raw token only lives in the cookie
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                    -- JSON
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS broker_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  broker_id TEXT NOT NULL,
  name TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'paper',
  credentials TEXT NOT NULL,              -- AES-GCM encrypted JSON (VAULT_KEY)
  mandate TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'untested',
  last_tested_at INTEGER,
  last_test_message TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_broker_connections_user ON broker_connections(user_id);

CREATE TABLE IF NOT EXISTS paper_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'USD',
  cash REAL NOT NULL,
  starting_cash REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_accounts_user ON paper_accounts(user_id);

CREATE TABLE IF NOT EXISTS paper_orders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  type TEXT NOT NULL,
  qty REAL NOT NULL,
  limit_price REAL,
  status TEXT NOT NULL DEFAULT 'pending',
  filled_price REAL,
  filled_qty REAL,
  fee REAL NOT NULL DEFAULT 0,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at INTEGER NOT NULL,
  filled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_paper_orders_account ON paper_orders(account_id, created_at);

CREATE TABLE IF NOT EXISTS backtest_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  strategy TEXT NOT NULL,
  timeframe TEXT,
  params TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backtest_runs_user ON backtest_runs(user_id);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user ON chat_sessions(user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_name TEXT,
  tool_args TEXT,
  tool_meta TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  direction TEXT NOT NULL,
  strength REAL NOT NULL,
  grade TEXT,
  setup TEXT,
  setup_label TEXT,
  entry REAL NOT NULL,
  stop_loss REAL NOT NULL,
  take_profit REAL NOT NULL,
  risk_reward REAL NOT NULL,
  time_horizon TEXT NOT NULL,
  stop_atr REAL,
  trigger TEXT,
  trigger_bar TEXT,
  signal_ts INTEGER,                      -- close time of the trigger bar (entry = next bar open)
  confluence REAL,
  prob REAL,
  edge_r REAL,
  cost_pct REAL,
  cost_r REAL,
  data_quality TEXT,                      -- JSON
  session_label TEXT,
  event_risk TEXT,
  factors TEXT,                           -- JSON
  sentiment TEXT,                         -- JSON
  levels TEXT,                            -- JSON
  news_used TEXT,                         -- JSON
  validation TEXT,                        -- JSON
  rationale TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',    -- open | win | loss | expired
  exit_reason TEXT,
  exit_ts INTEGER,
  exit_price REAL,
  entry_price REAL,
  pnl_pct REAL,
  r_multiple REAL,
  net_r REAL,
  bars_held INTEGER,
  max_favorable REAL,
  max_adverse REAL,
  mfe_r REAL,
  mae_r REAL,
  eval_interval TEXT,
  checked_at INTEGER,
  created_at INTEGER NOT NULL,
  analyzed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status, created_at);
CREATE INDEX IF NOT EXISTS idx_signals_created ON signals(created_at);
CREATE INDEX IF NOT EXISTS idx_signals_user ON signals(user_id, created_at);

CREATE TABLE IF NOT EXISTS scan_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT,
  symbols TEXT NOT NULL DEFAULT '[]',     -- JSON array
  timeframe TEXT NOT NULL DEFAULT '1h',
  interval_min INTEGER NOT NULL DEFAULT 60,
  min_strength INTEGER NOT NULL DEFAULT 60,
  active INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  next_run_at INTEGER,
  run_count INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,                     -- atomic claim (cron + manual runs never double-execute)
  claimed_by TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scan_tasks_user ON scan_tasks(user_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  ref_id TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS setup_stats (  -- pooled walk-forward statistics per market/timeframe/setup
  market TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  stats_key TEXT NOT NULL,
  stats TEXT NOT NULL,                    -- JSON PooledStats
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (market, timeframe, stats_key)
);

CREATE TABLE IF NOT EXISTS kv_cache (     -- economic calendar, rotation counters, misc
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS signal_plans ( -- exact entry window + indicator snapshot of a signal (1:1, written with it)
  signal_id TEXT PRIMARY KEY,
  plan TEXT NOT NULL,                    -- JSON TradePlan (src/lib/signals/plan.ts)
  indicators TEXT,                       -- JSON SignalIndicators (values on the trigger bar)
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_memory ( -- durable facts the agent recalls across sessions
  id TEXT PRIMARY KEY,
  user_id TEXT,
  kind TEXT NOT NULL,                    -- preference | position | watchlist | insight | note
  content TEXT NOT NULL,                 -- one self-contained sentence
  entities TEXT NOT NULL DEFAULT '[]',   -- JSON array of symbols / topics mentioned
  source TEXT NOT NULL,                  -- chat | image | tool
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0      -- pinned memories are always in the agent's context
);
CREATE INDEX IF NOT EXISTS idx_agent_memory_kind ON agent_memory(kind, pinned);
CREATE INDEX IF NOT EXISTS idx_agent_memory_user ON agent_memory(user_id, pinned);

CREATE TABLE IF NOT EXISTS chat_attachments ( -- images attached to a chat message (positions, charts, portfolio screenshots)
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  message_id TEXT,                       -- set once the user message is stored
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  analysis TEXT,                         -- JSON ImageAnalysis from the vision model
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_attachments_session ON chat_attachments(session_id, created_at);
