# Vibe Trading (VBTDNG) — Personal Trading Terminal

Vibe Trading is a full-stack personal trading terminal featuring multi-market analysis, quantitative signal generation, risk-gated paper trading, realistic zero-look-ahead strategy backtesting, trade journaling with optional Gemini AI coaching, and PWA installability.

## Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4.
  - Views: `OverviewView` (multi-account portfolio & exposure), `AgentView` (AI market & vision analyst), `SignalsView` (ranked multi-market setups + `CandlestickChart` with drawing tools, SMA 20, RSI 14), `PaperView` (risk-sized execution, SL/TP/trailing stops, protective order management, margin level monitoring), `BacktestView` (15m/1h/4h/1d backtesting, IS/OOS splits, walk-forward validation, Monte Carlo bootstrap, parameter sensitivity), `JournalView` (closed-trade ledger, win/expectancy analytics, Gemini AI Coach), `SettingsView` (global kill switch, risk limits, MFA, sessions, invites, vault, notifications, brokers).
  - PWA: `public/manifest.json`, `public/sw.js`, RGBA PNG icon suite (`icon-32.png`, `icon-192.png`, `icon-512.png`, maskables, `apple-touch-icon.png`), `usePWAInstall`, `PWAInstallButton`, and `OfflineIndicator`.
- **Backend (`server/` + `server.ts`)**: Express + TypeScript modular server.
  - `server/app.ts` + `server/repo.ts`: Route orchestration and dual database repository supporting PostgreSQL/Supabase (`server/postgres-db.ts`) and local SQLite fallback (`server/db/sqlite.ts`) via additive migrations (`server/db/schema.ts`).
  - `server/security/`: Session/cookie auth (`auth.ts`: scrypt hashing, 12-char min passwords, IP+username progressive rate limiting, atomic single-owner bootstrap, invite-only registration after owner setup, session list/revoke/logout-all, opt-in TOTP MFA), strict Origin/Referer/CSRF middleware (`csrf.ts`), and AES-256-GCM credential vault with owner key rotation (`vault.ts`).
  - `server/risk/manager.ts`: FX/cross-pair pip valuation, micro-lot sizing, and hard pre-trade risk gates.
  - `server/trading/`: Paper engine (`paper.ts`: spread, slippage, fees, shorting, SL/TP/trailing/OCO protective orders, 100% margin call / 50% stop-out, auto-journaling), honest broker registry (`brokers.ts`: capability-labeled `verified_rest_read` vs `format_validated_only`), and live-order safety block (`live.ts`: `liveExecutionEnabled: false`, HTTP `403`).
  - `server/backtest/engine.ts` & `server/signals/`: Zero-look-ahead backtester and regime/quality-scored signal engine.

## Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

The server binds port `3000` in both development (`tsx server.ts` mounting Vite middlewares) and production (`npm run build && npm start`).

## Environment Variables

| Variable | Purpose | Required |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL / Supabase connection string (falls back to local SQLite if unset) | Recommended for persistence |
| `DATABASE_CA_CERT` | PEM string or path to CA certificate (e.g. Supabase `prod-ca-2021.crt`) for strict CA verification | Optional |
| `VAULT_KEY` | 32-byte base64 or 64-char hex master key for AES-256-GCM broker/Telegram secret encryption | Recommended (auto-generated outside repo if unset) |
| `ALLOWED_ORIGINS` | Comma-separated explicit origins permitted for credentialed cross-origin requests | Optional (same-origin allowed by default) |
| `GEMINI_API_KEY` | Enables Gemini AI agent analysis and Trade Journal AI Coach | Optional |
| `APP_URL` | Public deployment URL for CSRF allowlisting and self-links | Optional |

## Security Model & Safety Defaults

- **Global Kill Switch**: Persisted in `global_controls` and enforced server-side before every trading order. Only the `owner` account can engage or release it, and all transitions are written to `kill_switch_audit`.
- **PostgreSQL TLS**: Encrypted TLS (`rejectUnauthorized: false`) is used by default for remote connections so Supabase works out of the box without requiring `prod-ca-2021.crt`. Supplying `DATABASE_CA_CERT` (or `PGSSL_STRICT=true`) enables strict CA certificate verification; `PGSSL_DISABLE=true` disables TLS entirely.
- **Live Broker Execution Disabled**: All broker adapters advertise `liveExecutionEnabled: false` and live execution endpoints return `403 Forbidden`. Only simulated paper trading is enabled.

## Testing & Verification

```bash
npm run lint    # TypeScript typecheck (tsc --noEmit)
npm test        # Security & trading engine test suites (tsx --test tests/*.test.ts)
npm run build   # Vite production client bundle
```
