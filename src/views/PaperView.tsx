import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CandlestickChart as ChartIcon,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  Wallet,
} from 'lucide-react';
import { CandlestickChart } from '../components/CandlestickChart';
import { api, fmtMoney, fmtPct, fmtPrice, isFxSymbol } from '../lib/api';
import type {
  CandleBar,
  PaperAccount,
  PaperOrder,
  PaperTab,
  QuoteData,
  SentimentData,
  VerifyResult,
} from '../lib/types';
import type { TradePrefill } from './AgentView';

interface PaperViewProps {
  activeTab: PaperTab;
  onChangeTab: (tab: PaperTab) => void;
  prefill?: TradePrefill | null;
  onClearPrefill?: () => void;
  onOpenDeepSymbol: (symbol: string) => void;
}

const WATCHLIST = [
  { symbol: 'EURUSD=X', label: 'EUR/USD' },
  { symbol: 'GBPUSD=X', label: 'GBP/USD' },
  { symbol: 'USDJPY=X', label: 'USD/JPY' },
  { symbol: 'AUDUSD=X', label: 'AUD/USD' },
  { symbol: 'NZDUSD=X', label: 'NZD/USD' },
  { symbol: 'XAUUSD', label: 'Gold' },
  { symbol: 'BTC-USDT', label: 'BTC' },
  { symbol: 'ETH-USDT', label: 'ETH' },
  { symbol: 'SOL-USDT', label: 'SOL' },
  { symbol: 'AAPL', label: 'AAPL' },
  { symbol: 'NVDA', label: 'NVDA' },
];

const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const FX_LOTS = [0.01, 0.05, 0.1, 0.5, 1.0];
const UNIT_PRESETS = [0.1, 0.5, 1, 5, 10, 50];

export function PaperView({
  activeTab,
  onChangeTab,
  prefill,
  onClearPrefill,
  onOpenDeepSymbol,
}: PaperViewProps) {
  // Chart & Market state
  const [symbol, setSymbol] = useState('EURUSD=X');
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ symbol: string; name?: string; market?: string }>
  >([]);
  const [timeframe, setTimeframe] = useState('1h');
  const [bars, setBars] = useState<CandleBar[]>([]);
  const [barsLoading, setBarsLoading] = useState(false);
  const [quote, setQuote] = useState<QuoteData | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [sentiment, setSentiment] = useState<SentimentData | null>(null);
  const [overlayLevels, setOverlayLevels] = useState<{
    entry?: number;
    stopLoss?: number;
    takeProfit?: number;
  } | null>(null);

  // Paper Accounts & Execution state
  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [orders, setOrders] = useState<PaperOrder[]>([]);
  const [navSeries, setNavSeries] = useState<Array<{ date: string; nav: number }>>([]);
  const [portfolioSubTab, setPortfolioSubTab] = useState<'positions' | 'pending' | 'history'>(
    'positions',
  );

  // Order ticket state
  const [orderType, setOrderType] = useState<'market' | 'limit'>('market');
  const [lots, setLots] = useState('0.10');
  const [unitsQty, setUnitsQty] = useState('1');
  const [limitPrice, setLimitPrice] = useState('');
  const [note, setNote] = useState('');
  const [showNote, setShowNote] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [closingSym, setClosingSym] = useState('');
  const [cancellingId, setCancellingId] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  // New Account inline state
  const [showNewAccount, setShowNewAccount] = useState(false);
  const [newAccName, setNewAccName] = useState('Trading Account');
  const [newAccCash, setNewAccCash] = useState('100000');

  const notify = (text: string, ok: boolean) => {
    setFeedback({ text, ok });
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const loadAccounts = async (preferredId?: string) => {
    try {
      const res = await api.listPaperAccounts();
      const list = res.accounts || [];
      setAccounts(list);
      const targetId =
        preferredId ||
        (list.some((a) => a.id === selectedAccountId) ? selectedAccountId : list[0]?.id || '');
      setSelectedAccountId(targetId);
      if (targetId) {
        const [detail, nav] = await Promise.all([
          api.getPaperAccount(targetId).catch(() => null),
          api.paperNavHistory(targetId).catch(() => null),
        ]);
        if (detail) {
          setOrders(detail.orders || []);
          setAccounts((prev) =>
            prev.map((a) => (a.id === detail.account.id ? detail.account : a)),
          );
        }
        if (nav) setNavSeries(nav.series || []);
      }
    } catch {
      // ignore
    }
  };

  const loadMarketSymbol = async (targetSym: string, tf: string) => {
    setBarsLoading(true);
    try {
      const [hRes, qRes, vRes, sRes] = await Promise.allSettled([
        api.history(targetSym, tf, 150),
        api.quote(targetSym, true),
        api.verifyPrice(targetSym),
        api.sentiment(targetSym),
      ]);
      if (hRes.status === 'fulfilled') setBars(hRes.value.bars || []);
      else setBars([]);

      if (qRes.status === 'fulfilled') {
        setQuote(qRes.value);
        if (!limitPrice && qRes.value.price != null) {
          setLimitPrice(fmtPrice(qRes.value.price, targetSym));
        }
      } else {
        setQuote(null);
      }

      if (vRes.status === 'fulfilled') setVerify(vRes.value);
      else setVerify(null);

      if (sRes.status === 'fulfilled') setSentiment(sRes.value.sentiment || null);
      else setSentiment(null);
    } finally {
      setBarsLoading(false);
    }
  };

  useEffect(() => {
    void loadAccounts();
  }, []);

  useEffect(() => {
    void loadMarketSymbol(symbol, timeframe);
  }, [symbol, timeframe]);

  useEffect(() => {
    if (!prefill) return;
    setSymbol(prefill.symbol);
    setOverlayLevels({
      entry: prefill.entry,
      stopLoss: prefill.stopLoss,
      takeProfit: prefill.takeProfit,
    });
    if (prefill.note) {
      setNote(prefill.note);
      setShowNote(true);
    }
    if (prefill.entry) setLimitPrice(fmtPrice(prefill.entry, prefill.symbol));
    setOrderType('market');
    onChangeTab('charts');
    onClearPrefill?.();
  }, [prefill]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) ?? accounts[0] ?? null,
    [accounts, selectedAccountId],
  );

  const floatingPnl = useMemo(
    () =>
      (activeAccount?.positions ?? []).reduce(
        (sum, p) => sum + (Number(p.unrealizedPnl) || 0),
        0,
      ),
    [activeAccount],
  );

  const fx = isFxSymbol(symbol);
  const computedQty = useMemo(() => {
    if (fx) {
      const n = Number(lots);
      return Number.isFinite(n) && n > 0 ? Math.round(n * 100_000) : 0;
    }
    const n = Number(unitsQty);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [fx, lots, unitsQty]);

  const currentSymbolPosition = useMemo(
    () =>
      (activeAccount?.positions ?? []).find(
        (p) => p.symbol.toUpperCase() === symbol.toUpperCase(),
      ) ?? null,
    [activeAccount, symbol],
  );

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;
    try {
      const res = await api.searchSymbol(q);
      if (res.results && res.results.length > 0) {
        setSearchResults(res.results);
      } else {
        setSymbol(q.toUpperCase());
        setOverlayLevels(null);
        setLimitPrice('');
        setSearchResults([]);
      }
    } catch {
      setSymbol(q.toUpperCase());
      setOverlayLevels(null);
      setLimitPrice('');
    }
  };

  const handlePlaceOrder = async (side: 'buy' | 'sell') => {
    if (!activeAccount || submittingOrder) return;
    if (!(computedQty > 0)) {
      notify('Enter a valid positive quantity or lot size.', false);
      return;
    }
    const lp = orderType === 'limit' ? Number(limitPrice) : undefined;
    if (orderType === 'limit' && !(lp && lp > 0)) {
      notify('Enter a valid positive limit price.', false);
      return;
    }
    setSubmittingOrder(true);
    try {
      const res = await api.placePaperOrder({
        accountId: activeAccount.id,
        symbol,
        side,
        type: orderType,
        qty: computedQty,
        limitPrice: lp,
        note: note.trim() || undefined,
      });
      notify(res.message || `${side.toUpperCase()} ${symbol} submitted.`, res.ok !== false);
      await loadAccounts(activeAccount.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Order rejected', false);
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleClosePosition = async (sym: string) => {
    if (!activeAccount || closingSym) return;
    setClosingSym(sym);
    try {
      const res = await api.closePaperPosition(activeAccount.id, sym);
      notify(res.message || `Closed ${sym}`, true);
      await loadAccounts(activeAccount.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to close position', false);
    } finally {
      setClosingSym('');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!activeAccount || cancellingId) return;
    setCancellingId(orderId);
    try {
      const res = await api.cancelPaperOrder(activeAccount.id, orderId);
      notify(res.message || 'Order cancelled', true);
      await loadAccounts(activeAccount.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cancel failed', false);
    } finally {
      setCancellingId('');
    }
  };

  const handleCreateAccount = async (e: FormEvent) => {
    e.preventDefault();
    const cash = Number(newAccCash);
    if (!(cash > 0)) {
      notify('Starting cash must be positive.', false);
      return;
    }
    try {
      const res = await api.createPaperAccount(newAccName.trim() || 'Paper Account', cash);
      setShowNewAccount(false);
      notify(res.message || 'Account created', true);
      await loadAccounts(res.account.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create account', false);
    }
  };

  const pendingOrders = useMemo(
    () => orders.filter((o) => o.status === 'pending'),
    [orders],
  );
  const historyOrders = useMemo(
    () => orders.filter((o) => o.status !== 'pending'),
    [orders],
  );

  // Simple SVG sparkline for NAV curve
  const navPath = useMemo(() => {
    if (navSeries.length < 2) return '';
    const vals = navSeries.map((p) => p.nav);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(1, max - min);
    return navSeries
      .map((p, idx) => {
        const x = (idx / (navSeries.length - 1)) * 600;
        const y = 110 - ((p.nav - min) / span) * 90;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [navSeries]);

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-4">
      {/* Top Selection Tab Area for Paper (Charts | Portfolio) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
        <div
          role="tablist"
          aria-label="Paper workspace views"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#11161D] border border-white/10"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'charts'}
            onClick={() => onChangeTab('charts')}
            className={`min-h-[38px] px-4 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'charts'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-50'
            }`}
          >
            <ChartIcon className="h-4 w-4" />
            <span>Charts</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'portfolio'}
            onClick={() => onChangeTab('portfolio')}
            className={`min-h-[38px] px-4 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'portfolio'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-50'
            }`}
          >
            <Wallet className="h-4 w-4" />
            <span>
              Portfolio
              {activeAccount?.positions.length ? ` (${activeAccount.positions.length})` : ''}
            </span>
          </button>
        </div>

        {/* Account Balance Quick Summary */}
        {activeAccount && (
          <div className="flex items-center gap-4 text-xs font-mono-num">
            <div>
              <span className="text-slate-500">Equity </span>
              <span className="font-semibold text-slate-100">{fmtMoney(activeAccount.nav)}</span>
            </div>
            <div>
              <span className="text-slate-500">Floating </span>
              <span className={floatingPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {fmtMoney(floatingPnl)}
              </span>
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            feedback.ok
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* CHARTS TAB */}
      {activeTab === 'charts' && (
        <div className="space-y-4">
          {/* Compact Watchlist Strip + Collapsible Ticker Search */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => setShowSearch(!showSearch)}
                aria-label="Search symbol"
                className={`h-9 px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                  showSearch
                    ? 'bg-[#171E27] border-emerald-500/40 text-emerald-400'
                    : 'bg-[#11161D] border-white/10 text-slate-300 hover:text-slate-100'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
                <span>Search</span>
              </button>
              {WATCHLIST.map((w) => {
                const active = symbol.toUpperCase() === w.symbol.toUpperCase();
                return (
                  <button
                    key={w.symbol}
                    type="button"
                    onClick={() => {
                      setSymbol(w.symbol);
                      setOverlayLevels(null);
                      setLimitPrice('');
                    }}
                    className={`h-9 px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors cursor-pointer shrink-0 ${
                      active
                        ? 'bg-[#171E27] border-emerald-500/40 text-emerald-400'
                        : 'bg-[#11161D] border-white/8 text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {w.label}
                  </button>
                );
              })}
            </div>

            {showSearch && (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3 space-y-2">
                <form onSubmit={(e) => void handleSearch(e)} className="flex items-center gap-2">
                  <input
                    autoFocus
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Enter symbol e.g. EURUSD=X, BTC-USDT, AAPL"
                    className="flex-1 h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    className="h-9 px-3.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold cursor-pointer"
                  >
                    Load
                  </button>
                </form>
                {searchResults.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {searchResults.map((r) => (
                      <button
                        key={r.symbol}
                        type="button"
                        onClick={() => {
                          setSymbol(r.symbol);
                          setOverlayLevels(null);
                          setLimitPrice('');
                          setSearchResults([]);
                          setShowSearch(false);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#0A0D12] border border-white/10 hover:border-emerald-500/40 text-xs text-slate-200 cursor-pointer"
                      >
                        {r.symbol} {r.name ? `· ${r.name}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Main Chart + Execution Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Chart Column */}
            <div className="lg:col-span-8 rounded-xl bg-[#11161D] border border-white/8 p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-base sm:text-lg font-semibold text-slate-50">{symbol}</h2>
                  <span className="font-mono-num text-lg sm:text-xl font-bold text-slate-100">
                    {quote ? fmtPrice(quote.price, symbol) : '—'}
                  </span>
                  {quote?.changePct != null && (
                    <span
                      className={`font-mono-num text-xs font-semibold ${
                        quote.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(quote.changePct)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  {verify && (
                    <span className="hidden sm:inline">
                      {verify.freshSources} sources
                      {verify.spreadPct != null ? ` · ${verify.spreadPct.toFixed(3)}%` : ''}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenDeepSymbol(symbol)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-slate-200 font-medium cursor-pointer"
                  >
                    Deep MTF
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadMarketSymbol(symbol, timeframe)}
                    aria-label="Refresh chart"
                    className="p-1.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-slate-300 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Inline Timeframe Strip */}
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`h-8 px-2.5 rounded-lg text-xs font-mono-num font-medium cursor-pointer shrink-0 ${
                      timeframe === tf
                        ? 'bg-[#171E27] text-emerald-400 border border-emerald-500/35'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              <CandlestickChart
                symbol={symbol}
                bars={bars}
                levels={overlayLevels}
                loading={barsLoading}
              />

              {overlayLevels && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 pt-1">
                  <div className="font-mono-num">
                    Levels: Entry {fmtPrice(overlayLevels.entry, symbol)} · SL{' '}
                    <span className="text-rose-400">{fmtPrice(overlayLevels.stopLoss, symbol)}</span>{' '}
                    · TP{' '}
                    <span className="text-emerald-400">{fmtPrice(overlayLevels.takeProfit, symbol)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOverlayLevels(null)}
                    className="text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Clear lines
                  </button>
                </div>
              )}
            </div>

            {/* Order Ticket Column */}
            <div className="lg:col-span-4 rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">Paper Order Ticket</h3>
                <select
                  value={activeAccount?.id || ''}
                  onChange={(e) => void loadAccounts(e.target.value)}
                  className="h-8 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-200"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0A0D12] border border-white/8">
                {(['market', 'limit'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setOrderType(t)}
                    className={`h-8 rounded-md text-xs font-medium capitalize cursor-pointer ${
                      orderType === t ? 'bg-[#171E27] text-slate-50' : 'text-slate-400'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                  <span>{fx ? 'Volume (Lots)' : 'Quantity (Units)'}</span>
                  <span className="font-mono-num text-slate-300">
                    {computedQty.toLocaleString('en-US')} units
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {(fx ? FX_LOTS : UNIT_PRESETS).map((preset) => {
                    const currentVal = fx ? Number(lots) : Number(unitsQty);
                    const isSelected = currentVal === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() =>
                          fx ? setLots(preset.toFixed(2)) : setUnitsQty(String(preset))
                        }
                        className={`px-2.5 py-1 rounded-md font-mono-num text-xs border cursor-pointer ${
                          isSelected
                            ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                            : 'bg-[#0A0D12] border-white/10 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {fx ? preset.toFixed(2) : preset}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={fx ? lots : unitsQty}
                  onChange={(e) => (fx ? setLots(e.target.value) : setUnitsQty(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-sm text-slate-100"
                />
              </div>

              {orderType === 'limit' && (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Limit Price</label>
                  <input
                    type="number"
                    step="any"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-sm text-slate-100"
                  />
                </div>
              )}

              {showNote || note ? (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Trade Note / SL &amp; TP</label>
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Optional SL / TP levels or thesis"
                    className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNote(true)}
                  className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  + Add SL / TP / Note
                </button>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={submittingOrder}
                  onClick={() => void handlePlaceOrder('sell')}
                  className="h-11 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-55 text-white font-semibold text-sm cursor-pointer"
                >
                  Sell
                </button>
                <button
                  type="button"
                  disabled={submittingOrder}
                  onClick={() => void handlePlaceOrder('buy')}
                  className="h-11 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-sm cursor-pointer"
                >
                  Buy
                </button>
              </div>

              {currentSymbolPosition && (
                <div className="pt-3 border-t border-white/8 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="text-slate-300 font-medium">
                      Open {currentSymbolPosition.qty > 0 ? 'BUY' : 'SELL'}{' '}
                      {isFxSymbol(currentSymbolPosition.symbol)
                        ? `${(Math.abs(currentSymbolPosition.qty) / 100_000).toFixed(2)} lot`
                        : Math.abs(currentSymbolPosition.qty)}
                    </div>
                    <div
                      className={`font-mono-num ${
                        currentSymbolPosition.unrealizedPnl >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {fmtMoney(currentSymbolPosition.unrealizedPnl)} (
                      {fmtPct(currentSymbolPosition.unrealizedPct)})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleClosePosition(currentSymbolPosition.symbol)}
                    disabled={closingSym === currentSymbolPosition.symbol}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-medium cursor-pointer"
                  >
                    {closingSym === currentSymbolPosition.symbol ? 'Closing...' : 'Close'}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* News Sentiment for Current Chart Symbol */}
          {sentiment && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-100">
                  {symbol} Sentiment · {sentiment.label}
                </span>
                <span className="text-xs text-slate-400">
                  {sentiment.matchedCount} matched of {sentiment.newsCount} headlines
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {(sentiment.news ?? []).slice(0, 4).map((h, i) => (
                  <a
                    key={i}
                    href={h.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg bg-[#0A0D12] border border-white/6 px-3 py-2.5 flex items-start justify-between gap-2 hover:border-emerald-500/30"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-200 line-clamp-2">{h.title}</div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        {h.source || 'News'} {h.published ? `· ${h.published}` : ''}
                      </div>
                    </div>
                    <ExternalLink className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PORTFOLIO TAB */}
      {activeTab === 'portfolio' && (
        <div className="space-y-4">
          {/* Account Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={activeAccount?.id || ''}
                onChange={(e) => void loadAccounts(e.target.value)}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/12 text-xs text-slate-100"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({fmtMoney(a.nav)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => activeAccount && void loadAccounts(activeAccount.id)}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-200 hover:border-white/20 cursor-pointer"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!activeAccount) return;
                  const res = await api.checkLimitFills(activeAccount.id).catch(() => null);
                  if (res) notify(res.message, true);
                  await loadAccounts(activeAccount.id);
                }}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-200 hover:border-white/20 cursor-pointer"
              >
                Check Limit Fills
              </button>
              <button
                type="button"
                onClick={() => setShowNewAccount(!showNewAccount)}
                className="h-10 px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs font-medium text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Account</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => onChangeTab('charts')}
              className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              Open Order Ticket
            </button>
          </div>

          {showNewAccount && (
            <form
              onSubmit={(e) => void handleCreateAccount(e)}
              className="rounded-xl bg-[#11161D] border border-white/8 p-4 flex flex-wrap items-end gap-3"
            >
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Account Name</label>
                <input
                  value={newAccName}
                  onChange={(e) => setNewAccName(e.target.value)}
                  className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Starting Cash (USD)</label>
                <input
                  type="number"
                  value={newAccCash}
                  onChange={(e) => setNewAccCash(e.target.value)}
                  className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
                />
              </div>
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                Create
              </button>
            </form>
          )}

          {/* Account Metrics */}
          {activeAccount && (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Balance</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {fmtMoney(activeAccount.cash)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Equity (NAV)</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {fmtMoney(activeAccount.nav)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Floating P&amp;L</div>
                <div
                  className={`font-mono-num text-base font-semibold mt-1 ${
                    floatingPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtMoney(floatingPnl)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Realized P&amp;L</div>
                <div
                  className={`font-mono-num text-base font-semibold mt-1 ${
                    activeAccount.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtMoney(activeAccount.realizedPnl)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5 col-span-2 lg:col-span-1">
                <div className="text-xs text-slate-400">Total Return</div>
                <div
                  className={`font-mono-num text-base font-semibold mt-1 ${
                    activeAccount.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtPct(activeAccount.totalPnlPct)}
                </div>
              </div>
            </div>
          )}

          {/* Equity Curve */}
          {navPath && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-400 mb-2">Equity Curve (120d)</div>
              <svg viewBox="0 0 600 120" className="w-full h-24">
                <path d={navPath} fill="none" stroke="#10B981" strokeWidth="2.2" />
              </svg>
            </div>
          )}

          {/* Positions / Pending / History Tabs */}
          <div className="flex items-center gap-1.5">
            {[
              { id: 'positions', label: `Open Positions (${activeAccount?.positions.length ?? 0})` },
              { id: 'pending', label: `Pending Limits (${pendingOrders.length})` },
              { id: 'history', label: `Order History (${historyOrders.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setPortfolioSubTab(t.id as 'positions' | 'pending' | 'history')}
                className={`h-9 px-3.5 rounded-lg text-xs font-medium border cursor-pointer ${
                  portfolioSubTab === t.id
                    ? 'bg-[#171E27] border-emerald-500/40 text-slate-50'
                    : 'bg-[#11161D] border-white/8 text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
            {portfolioSubTab === 'positions' ? (
              !activeAccount?.positions.length ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-200">No open positions</p>
                  <p className="text-xs text-slate-500">
                    Switch to the Charts tab above to inspect a symbol and place a paper trade.
                  </p>
                </div>
              ) : (
                <>
                  {/* Mobile Position Cards */}
                  <div className="sm:hidden divide-y divide-white/6">
                    {activeAccount.positions.map((p) => {
                      const isBuy = p.qty > 0;
                      return (
                        <div key={p.symbol} className="p-3.5 space-y-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-slate-100">{p.symbol}</span>
                              <span className={isBuy ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                {isBuy ? 'BUY' : 'SELL'}
                              </span>
                              <span className="font-mono-num text-slate-400">
                                {isFxSymbol(p.symbol)
                                  ? `${(Math.abs(p.qty) / 100_000).toFixed(2)} lot`
                                  : Math.abs(p.qty).toLocaleString('en-US')}
                              </span>
                            </div>
                            <span
                              className={`font-mono-num font-semibold ${
                                p.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {fmtMoney(p.unrealizedPnl)} ({fmtPct(p.unrealizedPct)})
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-400">
                            <span className="font-mono-num">
                              {fmtPrice(p.avgCost, p.symbol)} → {fmtPrice(p.lastPrice, p.symbol)}
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setSymbol(p.symbol);
                                  setOverlayLevels({ entry: p.avgCost });
                                  onChangeTab('charts');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-200 cursor-pointer"
                              >
                                Chart
                              </button>
                              <button
                                type="button"
                                disabled={closingSym === p.symbol}
                                onClick={() => void handleClosePosition(p.symbol)}
                                className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 cursor-pointer"
                              >
                                {closingSym === p.symbol ? '...' : 'Close'}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Positions Table */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-slate-400">
                        <tr>
                          <th className="py-3 px-4 font-medium">Symbol</th>
                          <th className="py-3 px-3 font-medium">Side / Size</th>
                          <th className="py-3 px-3 font-medium text-right">Entry</th>
                          <th className="py-3 px-3 font-medium text-right">Mark</th>
                          <th className="py-3 px-3 font-medium text-right">Floating P&amp;L</th>
                          <th className="py-3 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {activeAccount.positions.map((p) => {
                          const isBuy = p.qty > 0;
                          return (
                            <tr key={p.symbol} className="hover:bg-white/[0.02]">
                              <td className="py-3 px-4 font-semibold text-slate-100">{p.symbol}</td>
                              <td className="py-3 px-3">
                                <span className={isBuy ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                  {isBuy ? 'BUY' : 'SELL'}
                                </span>{' '}
                                <span className="font-mono-num text-slate-300">
                                  {isFxSymbol(p.symbol)
                                    ? `${(Math.abs(p.qty) / 100_000).toFixed(2)} lot`
                                    : Math.abs(p.qty).toLocaleString('en-US')}
                                </span>
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right text-slate-300">
                                {fmtPrice(p.avgCost, p.symbol)}
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right text-slate-100">
                                {fmtPrice(p.lastPrice, p.symbol)}
                              </td>
                              <td
                                className={`py-3 px-3 font-mono-num text-right font-semibold ${
                                  p.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {fmtMoney(p.unrealizedPnl)} ({fmtPct(p.unrealizedPct)})
                              </td>
                              <td className="py-3 px-4 text-right space-x-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSymbol(p.symbol);
                                    setOverlayLevels({ entry: p.avgCost });
                                    onChangeTab('charts');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-[#171E27] text-slate-200 hover:bg-white/10 cursor-pointer"
                                >
                                  Chart
                                </button>
                                <button
                                  type="button"
                                  disabled={closingSym === p.symbol}
                                  onClick={() => void handleClosePosition(p.symbol)}
                                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 cursor-pointer"
                                >
                                  {closingSym === p.symbol ? '...' : 'Close'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            ) : portfolioSubTab === 'pending' ? (
              pendingOrders.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No pending limit orders.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/8 text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Symbol</th>
                      <th className="py-3 px-3 font-medium">Side</th>
                      <th className="py-3 px-3 font-medium text-right">Limit Price</th>
                      <th className="py-3 px-3 font-medium text-right">Quantity</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {pendingOrders.map((o) => (
                      <tr key={o.id}>
                        <td className="py-3 px-4 font-medium text-slate-100">{o.symbol}</td>
                        <td className={`py-3 px-3 font-semibold ${o.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {o.side.toUpperCase()}
                        </td>
                        <td className="py-3 px-3 font-mono-num text-right text-slate-200">
                          {fmtPrice(o.limitPrice, o.symbol)}
                        </td>
                        <td className="py-3 px-3 font-mono-num text-right text-slate-300">
                          {o.qty.toLocaleString('en-US')}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={cancellingId === o.id}
                            onClick={() => void handleCancelOrder(o.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#171E27] hover:text-rose-400 text-slate-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : historyOrders.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No historical orders yet.</div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-medium">Symbol</th>
                    <th className="py-3 px-3 font-medium">Side</th>
                    <th className="py-3 px-3 font-medium">Status</th>
                    <th className="py-3 px-3 font-medium text-right">Fill Price</th>
                    <th className="py-3 px-3 font-medium text-right">Qty</th>
                    <th className="py-3 px-4 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {historyOrders.slice(0, 40).map((o) => (
                    <tr key={o.id}>
                      <td className="py-2.5 px-4 font-medium text-slate-100">{o.symbol}</td>
                      <td className={`py-2.5 px-3 font-semibold ${o.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {o.side.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 capitalize">{o.status}</td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                        {fmtPrice(o.filledPrice ?? o.limitPrice, o.symbol)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-300">
                        {o.qty.toLocaleString('en-US')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">
                        {o.note || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
