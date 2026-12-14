# Security Summary

This document summarizes the security hardening, trading safety controls, and verification evidence implemented across the Vibe Trading platform.

## Key Security Findings & Fixes

1. **Repository Secrets & Example DB Hygiene**
   - Legacy `db/custom.db` and `db/.vault-key` artifacts are absent from `db/`, and `.gitignore` explicitly excludes `db/`, `data/`, `*.db*`, `*.sqlite*`, `.vault-key`, `*.vault-key`, `.env*` (preserving `.env.example`), `*.pem`, `*.key`, `*.crt`, `logs/`, `*.log`, `tmp/`, and `backups/`.
   - Note: No `.git` directory is present in the workspace container, so `.gitignore` rules protect future repository commits while active workspace cleanliness was verified directly.

2. **AES-256-GCM Credential Vault (`server/security/vault.ts`)**
   - Uses a fresh 12-byte random IV per encryption (`crypto.randomBytes(12)`), AES-256-GCM authenticated encryption, and 16-byte authentication tag verification.
   - Missing or wrong decryption keys throw explicit `VaultError` failures rather than silently generating a new key and wiping/corrupting unreadable secrets.
   - Owner-only `POST /api/vault/rotate` re-encrypts stored credentials under a new master key.
   - Plaintext broker credentials and Telegram bot tokens are never logged or returned in API responses.

3. **Strict Origin, Referer & CSRF Middleware (`server/security/csrf.ts`)**
   - Replaced permissive logging behavior with strict rejection (`403 Cross-site request blocked by origin/CSRF policy.`) for untrusted `Origin` or `Referer` headers on state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`).
   - Cross-origin requests from explicitly configured `ALLOWED_ORIGINS` (never wildcard `*` with credentials) must also include `X-Vibe-CSRF: 1`.

4. **Authentication, Sessions & Owner Bootstrap (`server/security/auth.ts`, `server/repo.ts`)**
   - Enforces a 12-character minimum password policy using `scrypt` per-user salted hashes (`crypto.scryptSync` + `crypto.timingSafeEqual`).
   - Progressive IP + username rate limiting protects `/api/auth/login` and `/api/auth/register` (`429` with `Retry-After`).
   - Atomic single-owner bootstrap uses database transaction/unique owner constraint protection so concurrent first-user registrations cannot create multiple owners; subsequent registration requires a valid owner-issued invite code.
   - Added active session management (`GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `POST /api/auth/logout-all`), authenticated password change (`POST /api/auth/change-password`), and opt-in TOTP MFA (`setup`, `verify`, `disable`, `verify-login` with single-use recovery codes).

5. **PostgreSQL / Supabase Connection & TLS (`server/postgres-db.ts`)**
   - Uses pooled connections (`pg.Pool`) with parameterized `$1, $2, ...` bindings and `user_id` scoping across user-owned tables.
   - Connects over encrypted TLS with `rejectUnauthorized: false` by default when no custom CA cert is configured (Supabase requires SSL transport and rejects plaintext `no encryption`), while automatically enabling strict CA validation (`rejectUnauthorized: true`) whenever `DATABASE_CA_CERT`, `PGSSLROOTCERT`, or `PGSSL_STRICT=true` is supplied (`PGSSL_DISABLE=true` disables TLS if needed for custom local setups).

---

## PoC Verification

### 1. Automated Test Suite (`npm test`)

Command executed: `npm test` (`tsx --test tests/*.test.ts`)

Observed result: **11 passed, 0 failed** (duration ~3.1s):
- `tests/security.test.ts` (6/6 passed):
  1. Unauthenticated API access returns `401` while `GET /api` returns `200`.
  2. Untrusted `Origin`, untrusted `Referer`, and missing `X-Vibe-CSRF` header return `403`.
  3. Concurrent first-user registration race creates only 1 `owner` (`409` / invite-required for others); invite-only registration and single-use invite consumption enforced.
  4. Cross-user data isolation (`404`/`403`), non-owner privilege escalation (`403`), live order endpoint (`403`), and owner global kill switch blocking trader orders (`423`).
  5. Session listing/revocation, expired session rejection, password change, progressive login rate limiting (`429`), and TOTP MFA enrollment + login challenge.
  6. AES-256-GCM tamper detection, wrong/missing key `VaultError`, and key rotation re-encryption.
- `tests/trading.test.ts` (5/5 passed):
  1. FX and cross-currency (`EURGBP`) pip valuation & micro-lot position sizing.
  2. Pre-trade risk limits gating oversized risk, max open positions, and daily drawdown breaches.
  3. Paper engine spread/slippage, SL/TP/trailing OCO execution, 50% margin stop-out liquidation, and automatic trade journaling.
  4. Offline signal engine `qualityScore` (0–100) and market `regime` classification.
  5. Zero-look-ahead backtest (`lookAheadFree: true`), IS/OOS 70/30 slices, walk-forward folds, 200-run Monte Carlo bootstrap, and 3-point sensitivity grid.

### 2. TypeScript Check & Production Build

- `npm run lint` (`tsc --noEmit`): exited `0` with no errors.
- `npm run build` (`compile_applet` / Vite build): exited `0` (`Build succeeded - the applet is compiled`).

### 3. Live Dev Server Checks (`http://localhost:3000`)

After `restart_dev_server`:
- `GET /` -> `200 text/html` (`len=2164`, `<div id="root">` present).
- `GET /api` -> `200 {"ok":true,"name":"Vibe Trading API","engine":"postgres","vaultReady":false,"vaultStatus":"invalid_key"}` (Supabase schema & additive migrations verified live).
- `GET /api/auth/status`, `/api/signals`, `/api/brokers`, `/api/kill-switch` (unauthenticated) -> all `401 {"error":"Authentication required"}`.
- `POST /api/auth/login` with `Origin: https://evil.attacker` -> `403 {"error":"Cross-site request blocked by origin/CSRF policy."}`.
- `GET /manifest.json` -> `200 application/json` (`1442B`).
- `GET /sw.js` -> `200 text/javascript` (`3796B`).
- `GET /icon-32.png`, `/icon-192.png`, `/icon-512.png`, `/icon-192-maskable.png`, `/icon-512-maskable.png`, `/apple-touch-icon.png` -> all `200 image/png` with PNG magic header `89504e47`.
