# Vibe Trading (VBTDNG) — Personal Trading Terminal

Vibe Trading is a full-stack personal trading terminal featuring multi-market analysis, quantitative signal generation, five-year historical pattern analysis, risk-gated paper trading, realistic zero-look-ahead strategy backtesting, trade journaling with optional Gemini AI coaching, and PWA installability.

## Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4.
  - Views: `OverviewView` (multi-account portfolio & exposure), `AgentView` (AI market & vision analyst), `SignalsView` (ranked multi-market setups, 5-year historical pattern confirmation & `CandlestickChart`), `PaperView` (risk-sized execution, SL/TP/trailing stops, protective order management, margin level monitoring), `BacktestView` (15m/1h/4h/1d backtesting, IS/OOS splits, walk-forward validation, Monte Carlo bootstrap, parameter sensitivity), `JournalView` (deduplicated closed-trade ledger, win/expectancy analytics, Gemini AI Coach), `SettingsView` (global kill switch, risk limits, MFA, sessions, invites, vault, notifications, brokers).
  - PWA: `public/manifest.json`, `public/sw.js`, RGBA PNG icon suite, `usePWAInstall`, `PWAInstallButton`, and `OfflineIndicator`.
- **Backend (`server/` + `server.ts`)**: Express + TypeScript modular server.
  - `server/app.ts` + `server/repo.ts` + `server/db/factory.ts`: Route orchestration and dual database repository supporting PostgreSQL/Supabase (`server/postgres-db.ts`) in production and local SQLite (`server/db/sqlite.ts`) for local development and isolated tests via additive migrations (`server/db/schema.ts`). When `NODE_ENV=production`, `DATABASE_URL` is strictly required and startup aborts rather than falling back to SQLite.
  - `server/security/`: Session/cookie auth (`auth.ts`: `scrypt` hashing with `N=16384, r=8, p=1`, 32-byte derived key, 16-byte random salt, transparent verification & rehash migration from legacy PBKDF2 and legacy scrypt hashes on login, 12-char min passwords, IP+username progressive rate limiting, atomic single-owner bootstrap, invite-only registration after owner setup, session list/revoke/logout-all, opt-in TOTP MFA), strict Origin/Referer/CSRF middleware (`csrf.ts`), and AES-256-GCM credential vault with owner key rotation (`vault.ts`).
  - `server/risk/manager.ts`: Exact FX/cross-pair USD conversion and micro-lot sizing (returns `qty=0`, `lots=0`, `affordable=false`, `exact=false` with missing conversion pair warning when live FX conversion is unavailable) plus hard pre-trade risk gates.
  - `server/alerts/service.ts`: Persistent database-backed notification deduplication (`notification_dedup` primary-key constraint) safe across concurrent requests and multiple server instances.
  - `server/trading/`: Paper engine (`paper.ts`: spread, slippage, fees, shorting, SL/TP/trailing/OCO protective orders, 100% margin call / 50% stop-out, auto-journaling), honest broker registry (`brokers.ts`), and live-order safety block (`live.ts`: `liveExecutionEnabled: false`, HTTP `403`).
  - `server/backtest/engine.ts` & `server/signals/`: Zero-look-ahead backtester, 5-year historical pattern engine, and regime/quality-scored signal engine.

## Quick Start

Requires **Node.js 22.x** and **Bun 1.4.5** (`bun.lock` is the single lockfile).

```bash
bun install --frozen-lockfile
cp .env.example .env
bun run dev
```

The server binds port `3000` in both development (`tsx server.ts` mounting Vite middlewares) and production (`bun run build && NODE_ENV=production DATABASE_URL=... bun run start`).

## Health & Readiness Endpoints

- `GET /health` (alias `GET /api/health/live`): **Liveness probe** — returns HTTP `200` while the application process is alive.
- `GET /ready` (aliases `GET /api/ready`, `GET /api/health`): **Readiness & status probe** — verifies live database connectivity (`SELECT 1`), database type (`postgres` / `sqlite`), vault readiness, market data provider health, and background scheduler state without exposing secrets or connection strings. Returns HTTP `200` when ready and HTTP `503` if the database is unreachable or uninitialized.

## Environment Variables

| Variable | Purpose | Required |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL / Supabase connection string | **Required in production (`NODE_ENV=production`)**; optional locally (uses local SQLite) |
| `DATABASE_CA_CERT` | PEM string or path to CA certificate (e.g. Supabase `prod-ca-2021.crt`) for strict CA verification | Optional |
| `VAULT_KEY` | 32-byte base64 or 64-char hex master key (or ≥16-char passphrase) for AES-256-GCM broker/Telegram secret encryption | Strongly recommended in production |
| `ALLOWED_ORIGINS` | Comma-separated explicit origins permitted for credentialed cross-origin requests | Optional (same-origin allowed by default) |
| `GEMINI_API_KEY` | Enables Gemini AI agent analysis and Trade Journal AI Coach | Optional |
| `APP_URL` | Public deployment URL for CSRF allowlisting and self-links | Optional |

## Security Model & Safety Defaults

- **Global Kill Switch**: Persisted in `global_controls` (`settings`) and enforced at the execution boundary immediately before every new opening order (manual, pending limit fill, and scheduled auto-trade). Internal protective exits (SL/TP/trailing) and emergency margin stop-out liquidation remain permitted so open risk can be closed safely.
- **Password Hashing Policy**: New and upgraded accounts use Node `crypto.scrypt` (`N=16384, r=8, p=1`, 32-byte key, 16-byte random salt, stored as `scrypt$16384$8$1$<salt>$<digest>`). Existing PBKDF2 and legacy scrypt accounts continue to verify and transparently migrate to canonical `scrypt` on successful login without repeated rehashing.
- **PostgreSQL TLS**: Encrypted TLS (`rejectUnauthorized: false`) is used by default for remote connections so Supabase works out of the box. Supplying `DATABASE_CA_CERT` (or `PGSSL_STRICT=true`) enables strict CA certificate verification; `PGSSL_DISABLE=true` disables TLS entirely.
- **Live Broker Execution Disabled**: All broker adapters advertise `liveExecutionEnabled: false` and live execution endpoints return `403 Forbidden`. Only simulated paper trading is enabled.

## Testing & Verification

```bash
bun install --frozen-lockfile   # Reproducible dependency install
bun run lint                    # TypeScript typecheck (tsc --noEmit)
bun run test                    # Security & trading engine test suites (tsx --test tests/*.test.ts)
bun run build                   # Vite production client bundle
```
