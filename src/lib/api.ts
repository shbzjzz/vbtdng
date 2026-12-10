import type {
  AgentMemory,
  AttachmentAnalysis,
  AuthState,
  BacktestRun,
  BrokerConnection,
  BrokerDefinition,
  CandleBar,
  ChatMessage,
  ChatSession,
  Grade,
  MacroOverview,
  NotificationItem,
  PaperAccount,
  PaperOrder,
  QuoteData,
  ScanTask,
  SentimentData,
  SignalCandidate,
  SignalCardData,
  SignalStats,
  ToolTraceItem,
  VerifyResult,
} from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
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
    throw new Error(errObj?.error || errObj?.message || `Request failed (${res.status})`);
  }
  return data as T;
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
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

export function fmtRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(iso).toLocaleDateString();
}

export const api = {
  authMe: () => request<AuthState>('/api/auth/me'),
  authLogin: (payload: { username: string; password: string; register?: boolean }) =>
    request<AuthState & { ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  authLogout: () => request<{ ok: boolean }>('/api/auth/me', { method: 'DELETE' }),

  // Market & Macro
  quote: (symbol: string, fresh = true) =>
    request<QuoteData>(
      `/api/market/quote?symbol=${encodeURIComponent(symbol)}&fresh=${fresh ? '1' : '0'}`,
    ),
  quotesBatch: (symbols: string[]) =>
    request<{ quotes: QuoteData[] }>(
      `/api/market/quotes?symbols=${encodeURIComponent(symbols.join(','))}`,
    ),
  history: (symbol: string, interval: string, bars = 180) =>
    request<{ symbol: string; bars: CandleBar[]; source?: string }>(
      `/api/market/history?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&bars=${bars}`,
    ),
  verifyPrice: (symbol: string) =>
    request<VerifyResult>(`/api/market/verify?symbol=${encodeURIComponent(symbol)}`),
  searchSymbol: (q: string) =>
    request<{ results: Array<{ symbol: string; name?: string; market?: string }> }>(
      `/api/market/search?q=${encodeURIComponent(q)}`,
    ),
  macroOverview: () => request<MacroOverview>('/api/market/macro'),

  // Signals & Deep Analysis
  scanSignals: (payload: {
    universe?: string;
    timeframe?: string;
    symbols?: string[];
    symbol?: string;
    includeSentiment?: boolean;
  }) =>
    request<{
      best: SignalCandidate[];
      all: SignalCandidate[];
      byGrade: Record<Grade, SignalCandidate[]>;
      saved: number;
      error?: string;
    }>('/api/signals/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deepAnalysis: (symbol: string) => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return request<{
      symbol: string;
      analyses: SignalCandidate[];
      byGrade: Record<Grade, SignalCandidate[]>;
      cards: SignalCardData[];
      sentiment: SentimentData | null;
      verify: VerifyResult | null;
    }>(`/api/signals/deep?symbol=${encodeURIComponent(symbol)}&tz=${encodeURIComponent(tz)}`);
  },
  sentiment: (symbol: string) =>
    request<{ sentiment: SentimentData }>(
      `/api/signals/sentiment?symbol=${encodeURIComponent(symbol)}`,
    ),
  listSignals: (limit = 80) =>
    request<{ signals: SignalCandidate[]; stats: SignalStats }>(`/api/signals/list?limit=${limit}`),
  evaluateSignals: () =>
    request<{ resolved: number; wins: number; losses: number }>('/api/signals/evaluate', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  clearSignals: () => request<{ ok: boolean }>('/api/signals', { method: 'DELETE' }),
  listTasks: () => request<{ tasks: ScanTask[] }>('/api/signals/tasks'),
  createTask: (payload: {
    name: string;
    symbols: string[];
    timeframe: string;
    intervalMin: number;
    minStrength: number;
  }) =>
    request<ScanTask>('/api/signals/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  patchTask: (payload: { id: string; action?: 'run' | 'toggle' }) =>
    request<{ task?: ScanTask; signals?: number }>('/api/signals/tasks', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteTask: (id: string) =>
    request<{ ok: boolean }>(`/api/signals/tasks?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Notifications
  listNotifications: () =>
    request<{ notifications: NotificationItem[]; unread: number }>('/api/notifications?limit=60'),
  markNotificationsRead: () =>
    request<{ ok: boolean }>('/api/notifications', { method: 'PUT' }),
  deleteNotification: (id?: string) =>
    request<{ ok: boolean }>(
      id ? `/api/notifications?id=${encodeURIComponent(id)}` : '/api/notifications',
      { method: 'DELETE' },
    ),

  // Paper Accounts & Orders
  listPaperAccounts: () => request<{ accounts: PaperAccount[] }>('/api/paper/accounts'),
  createPaperAccount: (name: string, startingCash: number) =>
    request<{ account: PaperAccount; message: string }>('/api/paper/accounts', {
      method: 'POST',
      body: JSON.stringify({ name, startingCash }),
    }),
  getPaperAccount: (id: string) =>
    request<{ account: PaperAccount; orders: PaperOrder[] }>(
      `/api/paper/accounts/${encodeURIComponent(id)}`,
    ),
  paperNavHistory: (accountId: string) =>
    request<{ series: Array<{ date: string; nav: number }> }>(
      `/api/paper/nav?accountId=${encodeURIComponent(accountId)}&days=120`,
    ),
  placePaperOrder: (payload: {
    accountId: string;
    symbol: string;
    side: 'buy' | 'sell';
    type: 'market' | 'limit';
    qty: number;
    limitPrice?: number;
    note?: string;
  }) =>
    request<{ ok: boolean; orderId?: string; message: string }>('/api/paper/order', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  closePaperPosition: (accountId: string, symbol: string) =>
    request<{ ok: boolean; message: string }>('/api/paper/close', {
      method: 'POST',
      body: JSON.stringify({ accountId, symbol }),
    }),
  cancelPaperOrder: (accountId: string, orderId: string) =>
    request<{ ok: boolean; message: string }>('/api/paper/order', {
      method: 'PATCH',
      body: JSON.stringify({ cancel: true, accountId, orderId }),
    }),
  checkLimitFills: (accountId: string) =>
    request<{ ok: boolean; filled: number; message: string }>('/api/paper/order', {
      method: 'PATCH',
      body: JSON.stringify({ accountId }),
    }),

  // Backtest
  listBacktests: () => request<{ runs: BacktestRun[] }>('/api/backtest/list'),
  getBacktest: (id: string) =>
    request<BacktestRun>(`/api/backtest/${encodeURIComponent(id)}`),
  runBacktest: (payload: Record<string, unknown>) =>
    request<BacktestRun>('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Agent Sessions, Attachments, Memory & SSE Chat
  listSessions: () => request<{ sessions: ChatSession[] }>('/api/agent/sessions'),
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
    request<{ messages: ChatMessage[] }>(
      `/api/agent/messages?sessionId=${encodeURIComponent(sessionId)}`,
    ),
  uploadAttachment: (payload: { sessionId?: string | null; name: string; dataUrl: string }) =>
    request<{
      id: string;
      sessionId: string;
      name: string;
      mime: string;
      size: number;
      analysis: AttachmentAnalysis | null;
    }>('/api/agent/attachments', { method: 'POST', body: JSON.stringify(payload) }),
  listMemory: () => request<{ memories: AgentMemory[] }>('/api/agent/memory'),
  addMemory: (kind: string, content: string) =>
    request<AgentMemory>('/api/agent/memory', {
      method: 'POST',
      body: JSON.stringify({ kind, content }),
    }),
  pinMemory: (id: string, pinned: boolean) =>
    request<{ ok: boolean }>(`/api/agent/memory/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ pinned }),
    }),
  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/agent/memory/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Settings & Broker Connections
  getKillSwitch: () =>
    request<{ engaged: boolean; engagedAt?: string | null }>('/api/settings/kill-switch'),
  setKillSwitch: (engaged: boolean) =>
    request<{ engaged: boolean; engagedAt?: string | null }>('/api/settings/kill-switch', {
      method: 'POST',
      body: JSON.stringify({ engaged }),
    }),
  getSettings: () => request<{ chains: Record<string, string[]> }>('/api/settings'),
  saveSettings: (chains: Record<string, string[]>) =>
    request<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ chains }),
    }),
  listBrokers: () => request<{ brokers: BrokerDefinition[] }>('/api/connections/brokers'),
  listConnections: () =>
    request<{ connections: BrokerConnection[]; vaultReady: boolean }>('/api/connections'),
  createConnection: (payload: Record<string, unknown>) =>
    request<BrokerConnection>('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  testConnection: (id: string) =>
    request<{ ok: boolean; message: string }>(
      `/api/connections/${encodeURIComponent(id)}/test`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  deleteConnection: (id: string) =>
    request<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

export interface StreamCallbacks {
  onStart?: (sessionId: string) => void;
  onToolStart?: (ev: { name: string; args?: Record<string, unknown> }) => void;
  onToolResult?: (ev: ToolTraceItem) => void;
  onDone?: (ev: {
    messageId: string;
    content: string;
    toolTrace: ToolTraceItem[];
    sessionId: string;
  }) => void;
  onError?: (message: string) => void;
}

export async function streamAgentChat(
  payload: {
    sessionId?: string | null;
    message: string;
    attachmentIds?: string[];
    appContext?: Record<string, unknown>;
  },
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const res = await fetch('/api/agent/chat', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, tz }),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    let msg = `Chat failed (${res.status})`;
    try {
      const j = JSON.parse(errText);
      msg = j.error || j.message || msg;
    } catch {}
    callbacks.onError?.(msg);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';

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
      if (ev === 'start') callbacks.onStart?.(parsed.sessionId);
      else if (ev === 'tool_start') callbacks.onToolStart?.(parsed);
      else if (ev === 'tool_result') callbacks.onToolResult?.(parsed);
      else if (ev === 'done') callbacks.onDone?.(parsed);
      else if (ev === 'error') callbacks.onError?.(parsed.message || 'Agent error');
    } catch {
      // ignore partial JSON keepalive
    }
    eventName = ev;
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
  void eventName;
}
