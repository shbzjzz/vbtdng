import type {
  AgentMemory,
  AttachmentAnalysis,
  AuthState,
  AuthUser,
  BacktestRun,
  BrokerConnection,
  BrokerDefinition,
  CandleBar,
  ChatMessage,
  ChatSession,
  GlobalKillSwitchState,
  Grade,
  GradeCalibrationPolicy,
  HistoricalPatternReport,
  JournalAnalytics,
  JournalEntry,
  KillSwitchAuditEntry,
  MacroOverview,
  MeasuredSlippageProfile,
  NotificationItem,
  NotificationPreferences,
  PaperAccount,
  PaperAuditLogEntry,
  PaperOrder,
  PasswordResetAuditEntry,
  PositionEvidenceResponse,
  PositionSizingResult,
  ProtectiveOrder,
  QuoteData,
  RegistrationInvite,
  RiskDashboardSummary,
  RiskLimits,
  ScanTask,
  SentimentData,
  SessionInfo,
  SignalCandidate,
  SignalCardData,
  SignalStats,
  SmallAccountPreTradeCheckResult,
  ToolTraceItem,
  VaultStatus,
  VerifyResult,
  WorkspaceUserSummary,
} from './types';
import type {
  SavedSignalReplayRunSummary,
  SignalReplayComparison,
  SignalReplayConfig,
  SignalReplayJobState,
  SignalReplayResult,
} from '../../shared/backtest-types';

let inMemorySessionToken: string | null = null;
const unauthorizedListeners = new Set<() => void>();

export function clearInMemorySessionToken(): void {
  inMemorySessionToken = null;
}

export function subscribeUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  inMemorySessionToken = null;
  for (const fn of unauthorizedListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

async function request<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 2 : 1;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = !init?.signal ? new AbortController() : null;
    const timeoutMs = init?.timeoutMs ?? 30_000;
    let timedOut = false;
    const timer =
      controller != null
        ? window.setTimeout(() => {
            timedOut = true;
            controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s — please retry`));
          }, timeoutMs)
        : null;

    try {
      const res = await fetch(path, {
        credentials: 'include',
        ...init,
        signal: init?.signal ?? controller?.signal,
        headers: {
          'X-Vibe-CSRF': '1',
          ...(inMemorySessionToken ? { Authorization: `Bearer ${inMemorySessionToken}` } : {}),
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
        },
      });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        const errObj = data as { error?: string; message?: string } | null;
        const msg = errObj?.error || errObj?.message || `Request failed (${res.status})`;
        if (
          res.status === 401 &&
          msg === 'Authentication required' &&
          !path.startsWith('/api/auth/login') &&
          !path.startsWith('/api/auth/me')
        ) {
          notifyUnauthorized();
        }
        if (attempt + 1 < maxAttempts && res.status >= 502 && res.status <= 504) {
          lastError = new Error(msg);
          await new Promise((r) => window.setTimeout(r, 350));
          continue;
        }
        throw new Error(msg);
      }
      return data as T;
    } catch (err) {
      const aborted = (err as { name?: string })?.name === 'AbortError' || timedOut;
      lastError = timedOut
        ? new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s — please retry`)
        : err instanceof Error
          ? err
          : new Error('Network error');
      if (attempt + 1 < maxAttempts && !aborted) {
        await new Promise((r) => window.setTimeout(r, 350));
        continue;
      }
      throw lastError;
    } finally {
      if (timer != null) window.clearTimeout(timer);
    }
  }
  throw lastError ?? new Error('Request failed');
}

export function isFxSymbol(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  return s.endsWith('=X') || s === 'XAUUSD' || s === 'XAGUSD';
}

export function fmtPrice(val: number | null | undefined, symbol = ''): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (isFxSymbol(symbol) && !/JPY|XAU|XAG/i.test(symbol)) return val.toFixed(5);
  if (abs >= 1000) return val.toFixed(2);
  if (abs >= 1) return val.toFixed(4);
  return val.toFixed(6);
}

export function fmtMoney(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : '';
  return (
    sign +
    '$' +
    Math.abs(val).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function fmtPct(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const normalized = Math.abs(val) < 0.005 ? 0 : val;
  return `${normalized >= 0 ? '+' : ''}${normalized.toFixed(2)}%`;
}

export function fmtDrawdownPct(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs < 0.005) return '0.00%';
  return `-${abs.toFixed(2)}%`;
}

export function fmtQty(val: number | null | undefined, symbol = ''): string {
  if (val == null || !Number.isFinite(val)) return '—';
  if (Math.abs(val) < 1e-10) return '0';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const maxFrac = isFxSymbol(symbol)
    ? 2
    : abs >= 100
      ? 3
      : abs >= 1
        ? 4
        : 6;
  const rounded = Number(abs.toFixed(maxFrac));
  return sign + rounded.toLocaleString('en-US', { maximumFractionDigits: maxFrac });
}

export const DEFAULT_DISPLAY_TZ = 'Asia/Dubai';

export function getDisplayTimeZone(): string {
  try {
    const saved = window.localStorage.getItem('vibe_timezone');
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // ignore storage errors
  }
  return DEFAULT_DISPLAY_TZ;
}

export function getTimeZoneShortLabel(tz = getDisplayTimeZone()): string {
  if (tz === 'Asia/Dubai') return 'GMT+4';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz;
  } catch {
    return tz;
  }
}

export function fmtTimestamp(ts?: string | number | null, tz = getDisplayTimeZone()): string {
  if (ts == null) return '—';
  const epoch = typeof ts === 'number' ? ts : Date.parse(String(ts));
  if (!Number.isFinite(epoch)) return '—';
  try {
    const formatted = new Date(epoch).toLocaleString('en-US', {
      timeZone: tz,
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    return `${formatted} ${getTimeZoneShortLabel(tz)}`;
  } catch {
    return new Date(epoch).toLocaleString('en-US', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    });
  }
}

export function fmtChartTime(
  tsOrDate: number | string | null | undefined,
  timeframe = '1h',
  tz = getDisplayTimeZone(),
): string {
  if (tsOrDate == null) return '—';
  const raw = typeof tsOrDate === 'number'
    ? tsOrDate
    : Date.parse(
        String(tsOrDate).includes('T') || String(tsOrDate).includes('Z')
          ? String(tsOrDate)
          : `${String(tsOrDate).replace(' ', 'T')}Z`,
      );
  if (!Number.isFinite(raw)) return String(tsOrDate);
  const d = new Date(raw);
  const intraday = ['1m', '5m', '15m', '30m', '1h', '4h'].includes(timeframe);
  try {
    const formatted = intraday
      ? d.toLocaleString('en-US', {
          timeZone: tz,
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : d.toLocaleDateString('en-US', {
          timeZone: tz,
          year: 'numeric',
          month: 'short',
          day: '2-digit',
        });
    return intraday ? `${formatted} ${getTimeZoneShortLabel(tz)}` : formatted;
  } catch {
    return String(tsOrDate);
  }
}

export function csvCell(value: unknown): string {
  if (value == null) return '';
  let str = String(value);
  const trimmed = str.trimStart();
  const isFormulaStart =
    trimmed.startsWith('=') ||
    trimmed.startsWith('+') ||
    trimmed.startsWith('@') ||
    trimmed.startsWith('\t') ||
    trimmed.startsWith('\r') ||
    (trimmed.startsWith('-') && !/^-\d+(\.\d+)?$/.test(trimmed));
  if (isFormulaStart) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportCsv(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((r) => r.map(csvCell).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fmtRelativeTime(ts?: string | number | null): string {
  if (ts == null) return '';
  const epoch = typeof ts === 'number' ? ts : Date.parse(String(ts));
  if (!Number.isFinite(epoch)) return '';
  const ms = Date.now() - epoch;
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(epoch).toLocaleDateString();
}

export const api = {
  // --- Auth, Sessions, MFA & Invites ---
  authMe: () => request<AuthState>('/api/auth/me'),
  authLogin: async (payload: {
    mode: 'login' | 'register';
    username: string;
    password: string;
    inviteCode?: string;
    totpCode?: string;
    recoveryCode?: string;
  }) => {
    const res = await request<{
      ok: boolean;
      mfaRequired?: boolean;
      message?: string;
      user?: AuthUser;
      sessionToken?: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.ok && res.sessionToken) {
      inMemorySessionToken = res.sessionToken;
    }
    return res;
  },
  authLogout: async () => {
    try {
      return await request<{ ok: boolean }>('/api/auth/me', { method: 'DELETE' });
    } finally {
      inMemorySessionToken = null;
    }
  },
  changePassword: (payload: {
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions?: boolean;
  }) =>
    request<{ ok: boolean; revokedOtherSessions: number }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listAuthSessions: () => request<{ sessions: SessionInfo[] }>('/api/auth/sessions'),
  revokeSession: (prefix: string) =>
    request<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(prefix)}`, {
      method: 'DELETE',
    }),
  logoutAllDevices: async (includeCurrent = false) => {
    const res = await request<{ ok: boolean; revoked: number; loggedOutCurrent: boolean }>(
      '/api/auth/logout-all',
      {
        method: 'POST',
        body: JSON.stringify({ includeCurrent }),
      },
    );
    if (includeCurrent && res.ok) {
      inMemorySessionToken = null;
    }
    return res;
  },
  mfaSetup: () =>
    request<{ secret: string; otpauthUri: string; recoveryCodes: string[] }>(
      '/api/auth/mfa/setup',
      { method: 'POST', body: JSON.stringify({}) },
    ),
  mfaVerify: (code: string) =>
    request<{ ok: boolean; mfaEnabled: boolean }>('/api/auth/mfa/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  mfaDisable: (password: string) =>
    request<{ ok: boolean; mfaEnabled: boolean }>('/api/auth/mfa/disable', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  listInvites: () => request<{ invites: RegistrationInvite[] }>('/api/auth/invites'),
  createInvite: (expiresInHours = 48) =>
    request<{ invite: RegistrationInvite; code: string }>('/api/auth/invites', {
      method: 'POST',
      body: JSON.stringify({ expiresInHours }),
    }),
  deleteInvite: (id: string) =>
    request<{ ok: boolean }>(`/api/auth/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listWorkspaceUsers: () =>
    request<{ users: WorkspaceUserSummary[]; resetAudit: PasswordResetAuditEntry[] }>(
      '/api/auth/users',
    ),
  adminResetUserPassword: (
    userId: string,
    payload: { newPassword: string; reason?: string },
  ) =>
    request<{ ok: boolean; audit: PasswordResetAuditEntry }>(
      `/api/auth/users/${encodeURIComponent(userId)}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // --- Market & Macro ---
  quoteBundle: (symbol: string, fresh = true, signal?: AbortSignal) =>
    request<{
      quote: QuoteData;
      fxConversion?: import('./types').FxConversionMeta | null;
      verification: VerifyResult | null;
      asOf?: string;
      marketOpen?: boolean;
      sessionLabel?: string;
    }>(
      `/api/market/quote?symbol=${encodeURIComponent(symbol)}&fresh=${fresh ? '1' : '0'}`,
      { signal },
    ),
  history: (symbol: string, interval: string, bars = 180, signal?: AbortSignal) =>
    request<{ symbol: string; bars: CandleBar[]; source?: string }>(
      `/api/market/history?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&bars=${bars}`,
      { signal },
    ),
  searchSymbol: (q: string) =>
    request<{ results: Array<{ symbol: string; name?: string; market?: string }> }>(
      `/api/market/search?q=${encodeURIComponent(q)}`,
    ),
  macroOverview: (opts?: { currency?: string; impact?: string; hours?: number }) => {
    const params = new URLSearchParams();
    if (opts?.currency) params.set('currency', opts.currency);
    if (opts?.impact) params.set('impact', opts.impact);
    if (opts?.hours != null) params.set('hours', String(opts.hours));
    const qs = params.toString();
    return request<MacroOverview>(`/api/market/macro${qs ? `?${qs}` : ''}`);
  },
  sentiment: (symbol: string, signal?: AbortSignal) =>
    request<SentimentData>(`/api/sentiment?symbol=${encodeURIComponent(symbol)}`, { signal }),

  // --- Signals & Scheduled Tasks ---
  scanSignals: (payload: {
    universe?: string;
    timeframe?: string;
    symbols?: string[];
    includeSentiment?: boolean;
    save?: boolean;
    minQuality?: number;
    grade?: Grade;
    enable5yConfirmation?: boolean;
  }) =>
    request<{
      scannedAt?: string;
      scannedSymbols: number;
      timeframes: string[];
      totalAnalyzed: number;
      totalBeforeFilter?: number;
      byGrade: Record<Grade, SignalCandidate[]>;
      candidates: SignalCandidate[];
      pendingPatternSymbols?: string[];
      saved: SignalCandidate[];
      error?: string;
    }>('/api/signals/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 65_000,
    }),
  patternVerdicts: (symbols: string[]) =>
    request<{
      verdicts: Record<string, import('./types').Pattern5yVerdict>;
      pending: string[];
    }>('/api/signals/pattern-verdicts', {
      method: 'POST',
      body: JSON.stringify({ symbols }),
      timeoutMs: 15_000,
    }),
  latestScan: () =>
    request<{
      snapshot: {
        scannedAt: string;
        universe: string;
        timeframe: string;
        scannedSymbols: number;
        totalAnalyzed: number;
        byGrade: Record<Grade, SignalCandidate[]>;
        candidates: SignalCandidate[];
        pendingPatternSymbols?: string[];
      } | null;
    }>('/api/signals/latest'),
  analyzeSymbol: (symbol: string, timeframe: string, includeSentiment = true) =>
    request<{ candidate: SignalCandidate; saved: SignalCandidate | null }>('/api/signals/analyze', {
      method: 'POST',
      body: JSON.stringify({ symbol, timeframe, includeSentiment, save: false }),
      timeoutMs: 45_000,
    }),
  deepAnalysis: async (symbol: string) => {
    const res = await request<{
      symbol?: string;
      quote?: QuoteData | null;
      verify?: VerifyResult | null;
      sentiment?: SentimentData | null;
      candidates?: SignalCandidate[];
      patternReport?: HistoricalPatternReport | null;
      asOf?: string;
    } | null>('/api/signals/deep', {
      method: 'POST',
      body: JSON.stringify({ symbol, includeSentiment: true }),
      timeoutMs: 45_000,
    });
    if (!res || typeof res !== 'object') {
      throw new Error(`Deep analysis returned an empty response for ${symbol} — please retry.`);
    }
    return {
      symbol: res.symbol || symbol,
      quote: res.quote ?? null,
      analyses: Array.isArray(res.candidates) ? res.candidates : [],
      sentiment: res.sentiment ?? null,
      verify: res.verify ?? null,
      patternReport: res.patternReport ?? null,
      asOf: res.asOf ?? new Date().toISOString(),
    };
  },
  analyzeHistoricalPattern: (
    symbol: string,
    opts?: { windowBars?: number; forecastHorizonBars?: number; forceRefresh?: boolean },
  ) =>
    request<{ analysis: HistoricalPatternReport }>('/api/signals/pattern-analysis', {
      method: 'POST',
      body: JSON.stringify({
        symbol,
        ...(opts?.windowBars ? { windowBars: opts.windowBars } : {}),
        ...(opts?.forecastHorizonBars ? { forecastHorizonBars: opts.forecastHorizonBars } : {}),
        ...(opts?.forceRefresh ? { forceRefresh: true } : {}),
      }),
      timeoutMs: 45_000,
    }),
  listSignals: (limit = 80, status?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (status && status !== 'all') params.set('status', status);
    return request<{
      signals: SignalCandidate[];
      stats: SignalStats;
      calibrationPolicy?: GradeCalibrationPolicy;
      slippageProfile?: MeasuredSlippageProfile;
      shadowLogs?: import('./types').Shadow5yLogEntry[];
    }>(`/api/signals?${params.toString()}`);
  },
  exportSignalsLedger: async (format: 'csv' | 'json') => {
    const res = await fetch(`/api/signals/export?format=${encodeURIComponent(format)}`, {
      credentials: 'include',
      headers: {
        'X-Vibe-CSRF': '1',
        ...(inMemorySessionToken ? { Authorization: `Bearer ${inMemorySessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Export failed (${res.status})`);
    }
    const text = await res.text();
    const mime =
      format === 'json' ? 'application/json;charset=utf-8;' : 'text/csv;charset=utf-8;';
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vibe-signal-ledger-${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  evaluateSignals: () =>
    request<{ evaluation: { checked: number; resolved: number }; stats: SignalStats }>(
      '/api/signals/evaluate',
      { method: 'POST', body: JSON.stringify({}) },
    ),
  getResearchMetrics: () =>
    request<{
      stats: SignalStats;
      calibrationReport: import('./types').CalibrationReportSummary;
      monitoring: import('./types').ResearchMonitoringSummary;
      dataQuality?: Record<string, unknown>;
    }>('/api/signals/research-metrics'),
  clearSignals: () => request<{ ok: boolean }>('/api/signals', { method: 'DELETE' }),
  listTasks: () => request<{ tasks: ScanTask[] }>('/api/tasks'),
  createTask: (payload: {
    name: string;
    symbols: string[];
    timeframe: string;
    intervalMin: number;
    minStrength: number;
    autoTrade?: boolean;
    autoTradeAccountId?: string | null;
    autoTradeMinGrade?: 'A' | 'B';
    autoTradeRiskPct?: number;
    autoTradeMaxTradesPerRun?: number;
  }) =>
    request<{ task: ScanTask }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTask: (
    id: string,
    patch: {
      active?: boolean;
      name?: string;
      symbols?: string[];
      timeframe?: string;
      intervalMin?: number;
      minStrength?: number;
      autoTrade?: boolean;
      autoTradeAccountId?: string | null;
      autoTradeMinGrade?: 'A' | 'B';
      autoTradeRiskPct?: number;
      autoTradeMaxTradesPerRun?: number;
    },
  ) =>
    request<{ task: ScanTask }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  runTaskNow: (id: string) =>
    request<{
      saved?: number;
      found?: number;
      notified?: number;
      autoTrades?: Array<{
        symbol: string;
        side: 'buy' | 'sell';
        grade: Grade;
        ok: boolean;
        message: string;
        accountId: string;
        accountName: string;
        orderId?: string;
        qty?: number;
        entry?: number;
        stopLoss?: number;
        takeProfit?: number;
      }>;
      summary?: string;
      error?: string;
    }>(`/api/tasks/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: 60_000,
    }),
  deleteTask: (id: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Risk Management & Sizing ---
  getRiskLimits: () => request<{ limits: RiskLimits }>('/api/risk/limits'),
  setRiskLimits: (patch: Partial<RiskLimits>) =>
    request<{ ok: boolean; limits: RiskLimits }>('/api/risk/limits', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  riskDashboard: () =>
    request<{
      dashboard: RiskDashboardSummary;
      accounts: PaperAccount[];
      riskMode?: 'mt5_free' | 'strict';
    }>('/api/risk/dashboard'),
  riskSize: (payload: {
    symbol: string;
    side?: 'buy' | 'sell';
    entry: number;
    stopLoss: number;
    takeProfit?: number | null;
    riskPct?: number;
    accountId?: string;
  }) =>
    request<PositionSizingResult>('/api/risk/size', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Paper Accounts, Orders & Protective Orders ---
  portfolioOverview: () =>
    request<{
      accounts: PaperAccount[];
      risk: RiskDashboardSummary;
      riskMode?: 'mt5_free' | 'strict';
      killSwitch: GlobalKillSwitchState;
      personalPause: { paused: boolean; pausedAt: string | null };
      recentJournal: JournalEntry[];
    }>('/api/portfolio'),
  listPaperBrokers: (accountId?: string) =>
    request<{
      profiles: import('./types').PaperBrokerProfile[];
      activeBroker: import('./types').PaperBrokerProfile;
      riskMode: 'mt5_free' | 'strict';
    }>(`/api/paper/brokers${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''}`),
  setPaperBroker: (brokerId: string, accountId?: string) =>
    request<{
      ok: boolean;
      activeBroker: import('./types').PaperBrokerProfile;
      account: PaperAccount | null;
    }>('/api/paper/broker', {
      method: 'POST',
      body: JSON.stringify({ brokerId, ...(accountId ? { accountId } : {}) }),
    }),
  setPaperRiskMode: (mode: 'mt5_free' | 'strict') =>
    request<{ ok: boolean; riskMode: 'mt5_free' | 'strict' }>('/api/paper/risk-mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  upsertPositionProtection: (
    accountId: string,
    symbol: string,
    payload: { stopLoss?: number | null; takeProfit?: number | null },
  ) =>
    request<{ ok: boolean; account: PaperAccount }>(
      `/api/paper/accounts/${encodeURIComponent(accountId)}/positions/${encodeURIComponent(symbol)}/protection`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),
  listPaperAccounts: () => request<{ accounts: PaperAccount[] }>('/api/paper/accounts'),
  createPaperAccount: (name: string, startingCash: number, brokerId?: string) =>
    request<{ account: PaperAccount }>('/api/paper/accounts', {
      method: 'POST',
      body: JSON.stringify({ name, startingCash, ...(brokerId ? { brokerId } : {}) }),
    }),
  getPaperAccount: async (id: string) => {
    const [snap, ord] = await Promise.all([
      request<{ account: PaperAccount }>(`/api/paper/accounts/${encodeURIComponent(id)}/snapshot`),
      request<{ orders: PaperOrder[] }>(`/api/paper/accounts/${encodeURIComponent(id)}/orders`),
    ]);
    return { account: snap.account, orders: ord.orders };
  },
  paperNavHistory: (accountId: string) =>
    request<{ history: Array<{ date: string; nav: number }> }>(
      `/api/paper/accounts/${encodeURIComponent(accountId)}/nav?days=120`,
    ),
  listProtectiveOrders: (accountId: string, activeOnly = true) =>
    request<{ orders: ProtectiveOrder[] }>(
      `/api/paper/protective?accountId=${encodeURIComponent(accountId)}&active=${activeOnly ? '1' : '0'}`,
    ),
  createProtectiveOrder: (payload: {
    accountId: string;
    symbol: string;
    side: 'buy' | 'sell';
    kind: ProtectiveOrder['kind'];
    qty: number;
    triggerPrice: number;
    trailDistance?: number | null;
    note?: string;
  }) =>
    request<{ order: ProtectiveOrder }>('/api/paper/protective', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProtectiveOrder: (id: string, triggerPrice: number) =>
    request<{ order: ProtectiveOrder }>(`/api/paper/protective/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ triggerPrice }),
    }),
  cancelProtectiveOrder: (id: string) =>
    request<{ ok: boolean }>(`/api/paper/protective/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  pretradeCheckPaperOrder: (payload: {
    accountId: string;
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;
    entry?: number | null;
    stopLoss?: number | null;
    riskPct?: number | null;
    signalContext?: {
      netEdgeR?: number | null;
      pattern5yState?: string | null;
      timeframe?: string | null;
    } | null;
  }) =>
    request<SmallAccountPreTradeCheckResult>('/api/paper/pretrade-check', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  placePaperOrder: (payload: {
    accountId: string;
    symbol: string;
    side: 'buy' | 'sell';
    type: 'market' | 'limit' | 'stop_market' | 'stop_limit';
    qty: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    trailingStopPct?: number | null;
    allowUnprotected?: boolean;
    relaxedRisk?: boolean;
    timeInForce?: 'GTC' | 'DAY' | 'GTD';
    expiresAt?: number | null;
    note?: string;
    signalContext?: {
      netEdgeR?: number | null;
      pattern5yState?: string | null;
      timeframe?: string | null;
    } | null;
  }) =>
    request<{
      ok: boolean;
      orderId?: string;
      message?: string;
      error?: string;
      warnings?: string[];
      reentryBlocked?: boolean;
      preTradeCheck?: SmallAccountPreTradeCheckResult;
      account?: PaperAccount;
    }>('/api/paper/order', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePendingOrder: (
    orderId: string,
    patch: {
      limitPrice?: number | null;
      stopPrice?: number | null;
      stopLoss?: number | null;
      takeProfit?: number | null;
      trailingStopPct?: number | null;
    },
  ) =>
    request<{ ok: boolean; order: PaperOrder }>(`/api/paper/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  closePaperPosition: (accountId: string, symbol: string, currentQty: number) =>
    request<{ ok: boolean; message?: string; error?: string; account?: PaperAccount }>(
      '/api/paper/order',
      {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          symbol,
          side: currentQty > 0 ? 'sell' : 'buy',
          type: 'market',
          qty: Math.abs(currentQty),
          note: 'Manual position close',
        }),
      },
    ),
  cancelPaperOrder: (orderId: string) =>
    request<{ ok: boolean }>(`/api/paper/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
    }),
  tickPaperAccount: (accountId?: string) =>
    request<{
      ok: boolean;
      filledLimits: number;
      triggeredProtective: number;
      stopOuts: number;
      accounts: PaperAccount[];
    }>('/api/paper/tick', {
      method: 'POST',
      body: JSON.stringify(accountId ? { accountId } : {}),
    }),
  paperAccountAudit: (accountId: string, symbol?: string, limit = 100) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (symbol) params.set('symbol', symbol);
    return request<{ entries: PaperAuditLogEntry[] }>(
      `/api/paper/accounts/${encodeURIComponent(accountId)}/audit?${params.toString()}`,
    );
  },
  paperPositionEvidence: (accountId: string, symbol: string) =>
    request<PositionEvidenceResponse>(
      `/api/paper/accounts/${encodeURIComponent(accountId)}/positions/${encodeURIComponent(symbol)}/evidence`,
    ),
  repairPaperPositionEntry: (
    accountId: string,
    symbol: string,
    payload: { newEntryPrice: number; reason: string; orderId?: string },
  ) =>
    request<{
      ok: boolean;
      repairedOrderIds: string[];
      repairedOrders?: PaperOrder[];
      snapshot?: PaperAccount;
      evidence?: PositionEvidenceResponse;
    }>(
      `/api/paper/accounts/${encodeURIComponent(accountId)}/positions/${encodeURIComponent(symbol)}/repair-entry`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // --- Backtest ---
  listBacktests: () => request<{ runs: BacktestRun[] }>('/api/backtests'),
  runBacktest: (payload: Record<string, unknown>) =>
    request<BacktestRun>('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 60_000,
    }),

  // --- AI Agent / Signal Engine Historical Backtest ---
  startSignalEngineBacktest: (
    payload: Partial<SignalReplayConfig> & { autoSave?: boolean; name?: string },
  ) =>
    request<{ jobId: string; status: string }>('/api/backtest/signal-engine/start', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 20_000,
    }),
  getSignalEngineJob: (jobId: string) =>
    request<SignalReplayJobState>(
      `/api/backtest/signal-engine/jobs/${encodeURIComponent(jobId)}`,
      { timeoutMs: 60_000 },
    ),
  cancelSignalEngineJob: (jobId: string) =>
    request<{ ok: boolean; status: string }>(
      `/api/backtest/signal-engine/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' },
    ),
  listSignalReplayRuns: (limit = 50) =>
    request<{ runs: SavedSignalReplayRunSummary[] }>(
      `/api/backtest/signal-engine/runs?limit=${limit}`,
    ),
  getSignalReplayRun: (id: string) =>
    request<{ summary: SavedSignalReplayRunSummary; result: SignalReplayResult }>(
      `/api/backtest/signal-engine/runs/${encodeURIComponent(id)}`,
      { timeoutMs: 30_000 },
    ),
  saveSignalReplayRun: (name: string, result: SignalReplayResult) =>
    request<{ summary: SavedSignalReplayRunSummary; result: SignalReplayResult }>(
      '/api/backtest/signal-engine/runs',
      {
        method: 'POST',
        body: JSON.stringify({ name, result }),
        timeoutMs: 30_000,
      },
    ),
  deleteSignalReplayRun: (id: string) =>
    request<{ ok: boolean }>(
      `/api/backtest/signal-engine/runs/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  compareSignalReplayRuns: (ids: string[]) =>
    request<SignalReplayComparison>('/api/backtest/signal-engine/compare', {
      method: 'POST',
      body: JSON.stringify({ ids }),
      timeoutMs: 30_000,
    }),

  // --- Trade Journal & AI Coach ---
  listJournal: (limit = 150) =>
    request<{ entries: JournalEntry[]; analytics: JournalAnalytics }>(
      `/api/journal?limit=${limit}`,
    ),
  createJournalEntry: (payload: {
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;
    entryPrice: number;
    exitPrice?: number | null;
    pnlUsd?: number | null;
    rMultiple?: number | null;
    strategyTag?: string;
    setupTag?: string;
    emotion?: string;
    mistakes?: string[];
    notes?: string;
  }) =>
    request<{ entry: JournalEntry }>('/api/journal', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateJournalEntry: (
    id: string,
    patch: Partial<{
      strategyTag: string | null;
      setupTag: string | null;
      emotion: string | null;
      mistakes: string[];
      notes: string | null;
    }>,
  ) =>
    request<{ entry: JournalEntry }>(`/api/journal/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteJournalEntry: (id: string) =>
    request<{ ok: boolean }>(`/api/journal/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  askJournalCoach: (question?: string) =>
    request<{ review: string; groundedTrades: number }>('/api/journal/coach', {
      method: 'POST',
      body: JSON.stringify({ question }),
      timeoutMs: 45_000,
    }),

  // --- Notifications & Preferences ---
  listNotifications: () =>
    request<{ notifications: NotificationItem[]; unread: number }>('/api/notifications?limit=60'),
  markNotificationsRead: (ids?: string[]) =>
    request<{ ok: boolean }>('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
    }),
  deleteNotification: (id?: string) =>
    request<{ ok: boolean }>(
      id ? `/api/notifications/${encodeURIComponent(id)}` : '/api/notifications',
      { method: 'DELETE' },
    ),
  getNotificationPrefs: () =>
    request<{ preferences: NotificationPreferences }>('/api/notifications/preferences'),
  saveNotificationPrefs: (
    patch: Partial<NotificationPreferences> & {
      telegramBotToken?: string;
      clearTelegramBotToken?: boolean;
      telegramChatId?: string;
      clearTelegramChatId?: boolean;
    },
  ) =>
    request<{ ok: boolean; preferences: NotificationPreferences }>(
      '/api/notifications/preferences',
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    ),

  // --- Agent Sessions, Attachments & Memory ---
  listSessions: () => request<{ sessions: ChatSession[] }>('/api/agent/sessions'),
  createSession: (title = 'New chat') =>
    request<{ session: ChatSession }>('/api/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  renameSession: (id: string, title: string) =>
    request<{ ok: boolean }>(`/api/agent/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  deleteSession: (id: string) =>
    request<{ ok: boolean }>(`/api/agent/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listMessages: (sessionId: string) =>
    request<{ session: ChatSession; messages: ChatMessage[] }>(
      `/api/agent/sessions/${encodeURIComponent(sessionId)}/messages`,
    ),
  uploadAttachment: (payload: { sessionId: string; name: string; dataUrl: string }) =>
    request<{
      attachment: {
        id: string;
        sessionId: string;
        name: string;
        mime: string;
        size: number;
        analysis: AttachmentAnalysis | null;
        createdAt: number;
      };
    }>('/api/agent/attachments', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 45_000,
    }),
  listMemory: () => request<{ memories: AgentMemory[] }>('/api/agent/memory'),
  addMemory: (kind: string, content: string) =>
    request<{ memory: AgentMemory }>('/api/agent/memory', {
      method: 'POST',
      body: JSON.stringify({ kind, content }),
    }),
  pinMemory: (id: string, pinned: boolean) =>
    request<{ ok: boolean }>(`/api/agent/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned }),
    }),
  updateMemory: (id: string, patch: { content?: string; kind?: string; pinned?: boolean }) =>
    request<{ ok: boolean; memory?: AgentMemory }>(`/api/agent/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/agent/memory/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // --- Kill Switch, Vault, Settings & Broker Connections ---
  getKillSwitch: () =>
    request<{
      global: GlobalKillSwitchState;
      personalPause: { paused: boolean; pausedAt: string | null };
      audit: KillSwitchAuditEntry[];
      canControlGlobal: boolean;
    }>('/api/settings/kill-switch'),
  setKillSwitch: (engaged: boolean, reason?: string) =>
    request<{ ok: boolean; global: GlobalKillSwitchState; audit: KillSwitchAuditEntry[] }>(
      '/api/settings/kill-switch',
      {
        method: 'POST',
        body: JSON.stringify({ engaged, reason }),
      },
    ),
  setPersonalPause: (paused: boolean) =>
    request<{ ok: boolean; paused: boolean; pausedAt: string | null }>(
      '/api/settings/personal-pause',
      {
        method: 'POST',
        body: JSON.stringify({ paused }),
      },
    ),
  getVaultStatus: () => request<VaultStatus>('/api/vault/status'),
  repairVault: () =>
    request<{ ok: boolean; message: string; status: VaultStatus }>('/api/vault/repair', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  rotateVaultKey: (newKey?: string) =>
    request<{
      ok: boolean;
      rotatedConnections: number;
      rotatedUsers: number;
      newKeyWrittenToFile: boolean;
      newKey?: string;
      warning?: string;
    }>('/api/vault/rotate', {
      method: 'POST',
      body: JSON.stringify(newKey ? { newKey } : {}),
    }),
  listBrokers: () => request<{ brokers: BrokerDefinition[] }>('/api/brokers'),
  listConnections: () => request<{ connections: BrokerConnection[] }>('/api/connections'),
  createConnection: (payload: {
    brokerId: string;
    name: string;
    environment: 'paper' | 'live';
    credentials: Record<string, string>;
  }) =>
    request<{ connection: BrokerConnection | null }>('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  testConnection: (id: string) =>
    request<{
      ok: boolean;
      verifiedLiveRead?: boolean;
      formatValidatedOnly?: boolean;
      message: string;
    }>(`/api/connections/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  deleteConnection: (id: string) =>
    request<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

export interface StreamCallbacks {
  onStart?: (sessionId: string) => void;
  onDelta?: (text: string) => void;
  onToolStart?: (ev: { name: string; args?: Record<string, unknown> }) => void;
  onToolResult?: (ev: ToolTraceItem) => void;
  onDone?: (ev: {
    messageId: string;
    content: string;
    toolTrace: ToolTraceItem[];
    meta?: { signalCards?: SignalCardData[]; sources?: unknown[]; toolTrace?: ToolTraceItem[] } | null;
    sessionId: string;
  }) => void;
  onError?: (message: string) => void;
  onStreamDropped?: () => void;
}

export async function streamAgentChat(
  payload: {
    sessionId: string;
    message: string;
    clientId?: string;
    attachmentIds?: string[];
    context?: Record<string, unknown>;
  },
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const tz = getDisplayTimeZone();
  const res = await fetch('/api/agent/chat', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Vibe-CSRF': '1',
      ...(inMemorySessionToken ? { Authorization: `Bearer ${inMemorySessionToken}` } : {}),
    },
    body: JSON.stringify({ ...payload, tz }),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    let msg = `Chat failed (${res.status})`;
    try {
      const j = JSON.parse(errText);
      msg = j.error || j.message || msg;
    } catch {
      // ignore parse failure
    }
    if (res.status === 401 && msg === 'Authentication required') {
      notifyUnauthorized();
    }
    callbacks.onError?.(msg);
    return;
  }

  callbacks.onStart?.(payload.sessionId);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedTerminal = false;
  const recordedTools: ToolTraceItem[] = [];

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let ev = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        ev = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (!dataLines.length) return;
    const raw = dataLines.join('\n');
    try {
      const parsed = JSON.parse(raw);
      if (ev === 'start') {
        callbacks.onStart?.(parsed.sessionId || payload.sessionId);
      } else if (ev === 'delta') {
        if (typeof parsed.text === 'string' && parsed.text) {
          callbacks.onDelta?.(parsed.text);
        }
      } else if (ev === 'tool_start') {
        callbacks.onToolStart?.(parsed);
      } else if (ev === 'tool_end' || ev === 'tool_result') {
        const item: ToolTraceItem = {
          name: parsed.name,
          summary: parsed.summary || '',
          meta: parsed.meta ?? null,
        };
        recordedTools.push(item);
        callbacks.onToolResult?.(item);
      } else if (ev === 'done') {
        receivedTerminal = true;
        callbacks.onDone?.({
          messageId: parsed.messageId || `msg_${Date.now()}`,
          content: parsed.content || '',
          meta: parsed.meta ?? null,
          toolTrace: parsed.toolTrace || parsed.meta?.toolTrace || recordedTools,
          sessionId: parsed.sessionId || payload.sessionId,
        });
      } else if (ev === 'error') {
        receivedTerminal = true;
        callbacks.onError?.(parsed.error || parsed.message || 'Agent error');
      }
    } catch {
      // ignore partial keepalive JSON
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx: number;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      dispatchBlock(block);
    }
  }
  if (buffer.trim()) dispatchBlock(buffer);
  if (!receivedTerminal && !signal?.aborted) {
    callbacks.onStreamDropped?.();
  }
}
