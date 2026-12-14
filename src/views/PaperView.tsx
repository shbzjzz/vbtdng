import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CandlestickChart as ChartIcon,
  Check,
  Download,
  Edit3,
  ExternalLink,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Shield,
  Wallet,
  X,
} from 'lucide-react';
import { CandlestickChart } from '../components/CandlestickChart';
import {
  api,
  exportCsv,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtQty,
  fmtRelativeTime,
  fmtTimestamp,
  isFxSymbol,
} from '../lib/api';
import {
  emitNotificationsChanged,
  emitPortfolioChanged,
  subscribePortfolioChanged,
} from '../lib/events';
import type {
  CandleBar,
  PaperAccount,
  PaperOrder,
  PaperTab,
  PositionSizingResult,
  ProtectiveOrder,
  QuoteData,
  SentimentData,
  VerifyResult,
} from '../lib/types';
import type { TradePrefill } from './AgentView';

interface PaperViewProps {
  activeTab: PaperTab;
  onChangeTab: (tab: PaperTab) => void;
  selectedAccountId: string;
  onSelectAccountId: (id: string) => void;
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
  selectedAccountId,
  onSelectAccountId,
  prefill,
  onClearPrefill,
  onOpenDeepSymbol,
}: PaperViewProps) {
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

  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [orders, setOrders] = useState<PaperOrder[]>([]);
  const [navSeries, setNavSeries] = useState<Array<{ date: string; nav: number }>>([]);
  const [portfolioSubTab, setPortfolioSubTab] = useState<'positions' | 'pending' | 'protective' | 'history'>(
    'positions',
  );

  // Order ticket state
  const [orderType, setOrderType] = useState<'market' | 'limit' | 'stop_market' | 'stop_limit'>('market');
  const [lots, setLots] = useState('0.10');
  const [unitsQty, setUnitsQty] = useState('1');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [trailingStopPct, setTrailingStopPct] = useState('');
  const [allowUnprotected, setAllowUnprotected] = useState(false);
  const [unprotectedConfirmText, setUnprotectedConfirmText] = useState('');
  const [riskPctInput, setRiskPctInput] = useState('1.0');
  const [sizingPreview, setSizingPreview] = useState<PositionSizingResult | null>(null);
  const [sizingBusy, setSizingBusy] = useState(false);
  const [note, setNote] = useState('');
  const [showNote, setShowNote] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    side: 'buy' | 'sell';
    accountId: string;
    accountName: string;
    symbol: string;
    type: 'market' | 'limit' | 'stop_market' | 'stop_limit';
    qty: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss: number | null;
    takeProfit: number | null;
    trailingStopPct: number | null;
    allowUnprotected: boolean;
    noteOverride?: string;
  } | null>(null);
  const [ticking, setTicking] = useState(false);
  const [closingSym, setClosingSym] = useState('');
  const [cancellingId, setCancellingId] = useState('');
  const [editingProtectiveId, setEditingProtectiveId] = useState<string | null>(null);
  const [editingTriggerVal, setEditingTriggerVal] = useState('');
  const [savingProtectiveId, setSavingProtectiveId] = useState('');
  const [editingPendingId, setEditingPendingId] = useState<string | null>(null);
  const [editPendingSl, setEditPendingSl] = useState('');
  const [editPendingTp, setEditPendingTp] = useState('');
  const [savingPendingId, setSavingPendingId] = useState('');
  const [addingProtPos, setAddingProtPos] = useState<{
    symbol: string;
    qty: number;
    avgCost: number;
    lastPrice: number;
  } | null>(null);
  const [addProtSl, setAddProtSl] = useState('');
  const [addProtTp, setAddProtTp] = useState('');
  const [savingNewProt, setSavingNewProt] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  const [showNewAccount, setShowNewAccount] = useState(false);
  const [newAccName, setNewAccName] = useState('Trading Account');
  const [newAccCash, setNewAccCash] = useState('10000');
  const [confirmCreateAccount, setConfirmCreateAccount] = useState(false);
  const [creatingAccount, setCreatingAccount] = useState(false);

  const prefillSymbolRef = useRef<string | null>(null);
  const selectedAccountIdRef = useRef(selectedAccountId);
  selectedAccountIdRef.current = selectedAccountId;

  const notify = (text: string, ok: boolean) => {
    setFeedback({ text, ok });
    window.setTimeout(() => setFeedback(null), 6000);
  };

  const loadAccounts = async (preferredId?: string) => {
    try {
      const res = await api.listPaperAccounts();
      const list = res.accounts || [];
      setAccounts(list);
      const currentChoice = preferredId ?? selectedAccountIdRef.current;
      const targetId =
        currentChoice && list.some((a) => a.id === currentChoice)
          ? currentChoice
          : list[0]?.id || '';
      if (targetId && targetId !== selectedAccountIdRef.current) {
        setOrders([]);
        setNavSeries([]);
        onSelectAccountId(targetId);
      }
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
        if (nav) setNavSeries(nav.history || []);
      }
    } catch {
      // ignore
    } finally {
      setAccountsLoaded(true);
    }
  };

  const handleSwitchAccount = (nextId: string) => {
    if (!nextId) return;
    setPendingConfirm(null);
    setOrders([]);
    setNavSeries([]);
    onSelectAccountId(nextId);
    void loadAccounts(nextId);
  };

  const loadMarketSymbol = async (targetSym: string, tf: string, signal?: AbortSignal) => {
    setBarsLoading(true);
    try {
      const [hRes, qRes, sRes] = await Promise.allSettled([
        api.history(targetSym, tf, 180, signal),
        api.quoteBundle(targetSym, true, signal),
        api.sentiment(targetSym, signal),
      ]);
      if (signal?.aborted) return;

      if (hRes.status === 'fulfilled') setBars(hRes.value.bars || []);
      else setBars([]);

      if (qRes.status === 'fulfilled') {
        const q = qRes.value.quote;
        setQuote(q);
        setVerify(qRes.value.verification ?? null);
        if (prefillSymbolRef.current !== targetSym && q?.price != null) {
          setLimitPrice((prev) => prev || fmtPrice(q.price, targetSym));
        }
      } else {
        setQuote(null);
        setVerify(null);
      }

      if (sRes.status === 'fulfilled') setSentiment(sRes.value || null);
      else setSentiment(null);
    } finally {
      if (!signal?.aborted) setBarsLoading(false);
    }
  };

  useEffect(() => {
    void loadAccounts();
    return subscribePortfolioChanged(() => {
      void loadAccounts(selectedAccountIdRef.current);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setQuote(null);
    setVerify(null);
    setBars([]);
    setSentiment(null);
    setSizingPreview(null);
    void loadMarketSymbol(symbol, timeframe, controller.signal);
    return () => controller.abort();
  }, [symbol, timeframe]);

  useEffect(() => {
    if (!prefill) return;
    prefillSymbolRef.current = prefill.symbol;
    setSymbol(prefill.symbol);
    setOverlayLevels({
      entry: prefill.entry,
      stopLoss: prefill.stopLoss,
      takeProfit: prefill.takeProfit,
    });
    if (prefill.entry != null) setLimitPrice(fmtPrice(prefill.entry, prefill.symbol));
    if (prefill.stopLoss != null) setStopLoss(fmtPrice(prefill.stopLoss, prefill.symbol));
    if (prefill.takeProfit != null) setTakeProfit(fmtPrice(prefill.takeProfit, prefill.symbol));
    if (prefill.note) {
      setNote(prefill.note);
      setShowNote(true);
    }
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

  const switchSymbol = (nextSym: string) => {
    prefillSymbolRef.current = null;
    setSymbol(nextSym);
    setOverlayLevels(null);
    setLimitPrice('');
    setStopPrice('');
    setStopLoss('');
    setTakeProfit('');
    setTrailingStopPct('');
    setSizingPreview(null);
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;
    try {
      const res = await api.searchSymbol(q);
      if (res.results && res.results.length > 0) {
        setSearchResults(res.results);
      } else {
        switchSymbol(q.toUpperCase());
        setSearchResults([]);
      }
    } catch {
      switchSymbol(q.toUpperCase());
    }
  };

  const handleAutoSize = async () => {
    const slNum = Number(stopLoss);
    const entryNum =
      (orderType === 'limit' || orderType === 'stop_limit') && Number(limitPrice) > 0
        ? Number(limitPrice)
        : orderType === 'stop_market' && Number(stopPrice) > 0
          ? Number(stopPrice)
          : quote?.price;
    if (!(entryNum && entryNum > 0) || !(slNum > 0)) {
      notify('Enter a valid Stop Loss price (and quote/entry price) to calculate position size.', false);
      return;
    }
    const inferredSide: 'buy' | 'sell' = slNum < entryNum ? 'buy' : 'sell';
    setSizingBusy(true);
    try {
      const res = await api.riskSize({
        symbol,
        side: inferredSide,
        entry: entryNum,
        stopLoss: slNum,
        takeProfit: takeProfit && Number(takeProfit) > 0 ? Number(takeProfit) : null,
        riskPct: Number(riskPctInput) || 1,
        accountId: activeAccount?.id,
      });
      setSizingPreview(res);
      if (res.isForex && res.lots != null && res.lots > 0) {
        setLots(res.lots.toFixed(2));
      } else if (res.qty > 0) {
        setUnitsQty(String(Number(res.qty.toFixed(4))));
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Position sizing failed', false);
    } finally {
      setSizingBusy(false);
    }
  };

  const unprotectedConfirmed =
    allowUnprotected && unprotectedConfirmText.trim().toUpperCase() === 'UNPROTECTED';

  const requestOrderConfirm = (side: 'buy' | 'sell') => {
    if (!activeAccount || submittingOrder) return;
    if (!(computedQty > 0)) {
      notify('Enter a valid positive quantity or lot size.', false);
      return;
    }
    if (orderType === 'market' && quote?.stale) {
      notify(
        `Market quote is stale (${quote.staleReason || 'fallback data'}). Refresh live price before placing a market order.`,
        false,
      );
      return;
    }
    const lp =
      orderType === 'limit' || orderType === 'stop_limit' ? Number(limitPrice) : undefined;
    const sp =
      orderType === 'stop_market' || orderType === 'stop_limit' ? Number(stopPrice) : undefined;
    if ((orderType === 'limit' || orderType === 'stop_limit') && !(lp && lp > 0)) {
      notify('Enter a valid positive limit price.', false);
      return;
    }
    if ((orderType === 'stop_market' || orderType === 'stop_limit') && !(sp && sp > 0)) {
      notify('Enter a valid positive stop trigger price.', false);
      return;
    }
    if ((orderType === 'stop_market' || orderType === 'stop_limit') && quote?.price && sp) {
      if (side === 'buy' && sp <= quote.price) {
        notify(
          `BUY stop trigger (${fmtPrice(sp, symbol)}) must be above current market (${fmtPrice(quote.price, symbol)}).`,
          false,
        );
        return;
      }
      if (side === 'sell' && sp >= quote.price) {
        notify(
          `SELL stop trigger (${fmtPrice(sp, symbol)}) must be below current market (${fmtPrice(quote.price, symbol)}).`,
          false,
        );
        return;
      }
    }

    const sl = stopLoss.trim() ? Number(stopLoss) : null;
    const tp = takeProfit.trim() ? Number(takeProfit) : null;
    const trail = trailingStopPct.trim() ? Number(trailingStopPct) : null;

    const isReducing =
      currentSymbolPosition != null &&
      ((currentSymbolPosition.qty > 0 && side === 'sell') ||
        (currentSymbolPosition.qty < 0 && side === 'buy')) &&
      computedQty <= Math.abs(currentSymbolPosition.qty) + 1e-8;

    const refPrice =
      orderType === 'stop_limit'
        ? lp ?? sp ?? quote?.price ?? null
        : orderType === 'stop_market'
          ? sp ?? quote?.price ?? null
          : orderType === 'limit' && lp
            ? lp
            : quote?.price ?? null;

    if (!isReducing && !unprotectedConfirmed) {
      if (!((sl && sl > 0) || (trail && trail > 0)) || !(tp && tp > 0)) {
        notify(
          allowUnprotected
            ? 'Type UNPROTECTED in the override confirmation box to submit an order without SL and TP.'
            : 'Stop Loss (or Trail %) and Take Profit are required for opening orders, or confirm the paper unprotected override.',
          false,
        );
        return;
      }
    }
    if (refPrice && refPrice > 0) {
      if (sl && sl > 0) {
        if (side === 'buy' && sl >= refPrice) {
          notify(`Stop Loss (${fmtPrice(sl, symbol)}) must be below entry (${fmtPrice(refPrice, symbol)}) for BUY.`, false);
          return;
        }
        if (side === 'sell' && sl <= refPrice) {
          notify(`Stop Loss (${fmtPrice(sl, symbol)}) must be above entry (${fmtPrice(refPrice, symbol)}) for SELL.`, false);
          return;
        }
      }
      if (tp && tp > 0) {
        if (side === 'buy' && tp <= refPrice) {
          notify(`Take Profit (${fmtPrice(tp, symbol)}) must be above entry (${fmtPrice(refPrice, symbol)}) for BUY.`, false);
          return;
        }
        if (side === 'sell' && tp >= refPrice) {
          notify(`Take Profit (${fmtPrice(tp, symbol)}) must be below entry (${fmtPrice(refPrice, symbol)}) for SELL.`, false);
          return;
        }
      }
    }

    setPendingConfirm({
      side,
      accountId: activeAccount.id,
      accountName: activeAccount.name,
      symbol,
      type: orderType,
      qty: computedQty,
      limitPrice: lp,
      stopPrice: sp,
      stopLoss: sl && sl > 0 ? sl : null,
      takeProfit: tp && tp > 0 ? tp : null,
      trailingStopPct: trail && trail > 0 ? trail : null,
      allowUnprotected: unprotectedConfirmed,
    });
  };

  const requestReduceTo25 = (p: PaperAccount['positions'][number]) => {
    if (!activeAccount || !(activeAccount.nav > 0) || !(p.lastPrice > 0)) return;
    const targetNotional = activeAccount.nav * 0.245;
    const currentNotional = Math.abs(p.marketValue);
    if (currentNotional <= targetNotional) return;
    const keepRatio = targetNotional / currentNotional;
    const rawReduceQty = Math.abs(p.qty) * (1 - keepRatio);
    const reduceQty = isFxSymbol(p.symbol)
      ? Math.max(1000, Math.ceil(rawReduceQty / 1000) * 1000)
      : Number(rawReduceQty.toFixed(6));
    if (!(reduceQty > 0)) return;
    const clampedReduce = Math.min(Math.abs(p.qty), reduceQty);
    setPendingConfirm({
      side: p.qty > 0 ? 'sell' : 'buy',
      accountId: activeAccount.id,
      accountName: activeAccount.name,
      symbol: p.symbol,
      type: 'market',
      qty: clampedReduce,
      stopLoss: null,
      takeProfit: null,
      trailingStopPct: null,
      allowUnprotected: true,
      noteOverride: 'Reduce position under 25% exposure cap',
    });
  };

  const executeConfirmedOrder = async () => {
    if (!pendingConfirm || submittingOrder) return;
    const req = pendingConfirm;
    setPendingConfirm(null);
    setSubmittingOrder(true);
    try {
      const res = await api.placePaperOrder({
        accountId: req.accountId,
        symbol: req.symbol,
        side: req.side,
        type: req.type,
        qty: req.qty,
        limitPrice: req.limitPrice,
        stopPrice: req.stopPrice,
        stopLoss: req.stopLoss,
        takeProfit: req.takeProfit,
        trailingStopPct: req.trailingStopPct,
        allowUnprotected: req.allowUnprotected,
        note: req.noteOverride ?? (note.trim() || undefined),
      });
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      if (res.ok !== false) {
        setAllowUnprotected(false);
        setUnprotectedConfirmText('');
      }
      notify(res.message || `${req.side.toUpperCase()} ${req.symbol} submitted on ${req.accountName}.`, res.ok !== false);
      await loadAccounts(req.accountId);
      emitPortfolioChanged();
      emitNotificationsChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Order rejected', false);
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleClosePosition = async (sym: string, qty: number) => {
    if (!activeAccount || closingSym) return;
    setClosingSym(sym);
    try {
      const res = await api.closePaperPosition(activeAccount.id, sym, qty);
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      notify(res.message || `Closed ${sym}`, true);
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
      emitNotificationsChanged();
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
      await api.cancelPaperOrder(orderId);
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      notify('Pending order cancelled.', true);
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
      emitNotificationsChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cancel failed', false);
    } finally {
      setCancellingId('');
    }
  };

  const handleSavePendingOrder = async (o: PaperOrder) => {
    if (!activeAccount || savingPendingId) return;
    const nextSl = editPendingSl.trim() ? Number(editPendingSl) : null;
    const nextTp = editPendingTp.trim() ? Number(editPendingTp) : null;
    if ((editPendingSl.trim() && !(nextSl && nextSl > 0)) || (editPendingTp.trim() && !(nextTp && nextTp > 0))) {
      notify('Enter valid positive SL/TP numbers (or leave blank to clear).', false);
      return;
    }
    setSavingPendingId(o.id);
    try {
      const res = await api.updatePendingOrder(o.id, {
        stopLoss: nextSl,
        takeProfit: nextTp,
      });
      setOrders((prev) => prev.map((item) => (item.id === o.id ? res.order : item)));
      setEditingPendingId(null);
      notify(`Updated attached SL/TP on pending ${o.symbol} order.`, true);
      emitPortfolioChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update pending order', false);
    } finally {
      setSavingPendingId('');
    }
  };

  const handleCancelProtective = async (id: string) => {
    if (!activeAccount || cancellingId) return;
    setCancellingId(id);
    try {
      await api.cancelProtectiveOrder(id);
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === activeAccount.id
            ? { ...a, protectiveOrders: (a.protectiveOrders ?? []).filter((po) => po.id !== id) }
            : a,
        ),
      );
      notify('Protective order cancelled.', true);
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
      emitNotificationsChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cancel failed', false);
    } finally {
      setCancellingId('');
    }
  };

  const handleSaveProtective = async (po: ProtectiveOrder) => {
    if (!activeAccount || savingProtectiveId) return;
    const nextPrice = Number(editingTriggerVal);
    if (!(nextPrice > 0)) {
      notify('Enter a valid positive trigger price.', false);
      return;
    }
    setSavingProtectiveId(po.id);
    try {
      const res = await api.updateProtectiveOrder(po.id, nextPrice);
      setEditingProtectiveId(null);
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === activeAccount.id
            ? {
                ...a,
                protectiveOrders: (a.protectiveOrders ?? []).map((item) =>
                  item.id === po.id ? res.order : item,
                ),
              }
            : a,
        ),
      );
      notify(`Updated ${po.kind.toUpperCase()} trigger for ${po.symbol} to ${fmtPrice(nextPrice, po.symbol)}.`, true);
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update trigger price', false);
    } finally {
      setSavingProtectiveId('');
    }
  };

  const handleAddPositionProtection = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !addingProtPos || savingNewProt) return;
    const slNum = addProtSl.trim() ? Number(addProtSl) : null;
    const tpNum = addProtTp.trim() ? Number(addProtTp) : null;
    if (!(slNum && slNum > 0) && !(tpNum && tpNum > 0)) {
      notify('Enter at least a Stop Loss or Take Profit trigger price.', false);
      return;
    }
    const isLong = addingProtPos.qty > 0;
    const closeSide: 'buy' | 'sell' = isLong ? 'sell' : 'buy';
    const absQty = Math.abs(addingProtPos.qty);
    setSavingNewProt(true);
    try {
      if (slNum && slNum > 0) {
        await api.createProtectiveOrder({
          accountId: activeAccount.id,
          symbol: addingProtPos.symbol,
          side: closeSide,
          kind: 'sl',
          qty: absQty,
          triggerPrice: slNum,
          note: 'Added protective SL',
        });
      }
      if (tpNum && tpNum > 0) {
        await api.createProtectiveOrder({
          accountId: activeAccount.id,
          symbol: addingProtPos.symbol,
          side: closeSide,
          kind: 'tp',
          qty: absQty,
          triggerPrice: tpNum,
          note: 'Added protective TP',
        });
      }
      notify(`Attached protective order(s) for ${addingProtPos.symbol}.`, true);
      setAddingProtPos(null);
      setAddProtSl('');
      setAddProtTp('');
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
      emitNotificationsChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to attach protective order', false);
    } finally {
      setSavingNewProt(false);
    }
  };

  const handleTickMarket = async () => {
    if (!activeAccount || ticking) return;
    setTicking(true);
    try {
      const res = await api.tickPaperAccount(activeAccount.id);
      notify(
        `Market check complete: ${res.filledLimits} pending orders filled, ${res.triggeredProtective} SL/TP triggered, ${res.stopOuts} stop-outs.`,
        true,
      );
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
      emitNotificationsChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Tick failed', false);
    } finally {
      setTicking(false);
    }
  };

  const handleCreateAccount = async (e: FormEvent) => {
    e.preventDefault();
    const cash = Number(newAccCash);
    if (!(cash > 0)) {
      notify('Starting cash must be positive.', false);
      return;
    }
    if (!confirmCreateAccount) {
      setConfirmCreateAccount(true);
      return;
    }
    if (creatingAccount) return;
    setCreatingAccount(true);
    try {
      const res = await api.createPaperAccount(newAccName.trim() || 'Paper Account', cash);
      setShowNewAccount(false);
      setConfirmCreateAccount(false);
      setOrders([]);
      setNavSeries([]);
      setAccounts((prev) => [...prev.filter((a) => a.id !== res.account.id), res.account]);
      onSelectAccountId(res.account.id);
      notify(`Created "${res.account.name}" with ${fmtMoney(cash)} starting equity.`, true);
      await loadAccounts(res.account.id);
      emitPortfolioChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create account', false);
    } finally {
      setCreatingAccount(false);
    }
  };

  const handleExportOrderHistoryCsv = () => {
    const headers = [
      'Timestamp',
      'Account',
      'Symbol',
      'Side',
      'Type',
      'Qty',
      'Trigger Price',
      'Fill / Limit Price',
      'Fee USD',
      'Status',
      'Note',
    ];
    const rows = historyOrders.map((o) => [
      o.filledAt ? new Date(o.filledAt).toISOString() : o.createdAt ? new Date(o.createdAt).toISOString() : '',
      activeAccount?.name || '',
      o.symbol,
      o.side.toUpperCase(),
      o.type.toUpperCase(),
      o.filledQty ?? o.qty,
      o.stopPrice ?? '',
      o.filledPrice ?? o.limitPrice ?? '',
      o.fee != null ? o.fee.toFixed(2) : '',
      o.status,
      o.note || '',
    ]);
    exportCsv(
      `vibe-order-history-${(activeAccount?.name || 'paper').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.csv`,
      headers,
      rows,
    );
    notify(`Exported ${historyOrders.length} historical order${historyOrders.length === 1 ? '' : 's'} to CSV.`, true);
  };

  const pendingOrders = useMemo(
    () => orders.filter((o) => o.status === 'pending'),
    [orders],
  );
  const historyOrders = useMemo(
    () => orders.filter((o) => o.status !== 'pending'),
    [orders],
  );
  const protectiveOrders = activeAccount?.protectiveOrders ?? [];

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
            <span>Charts &amp; Ticket</span>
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
              {accountsLoaded && activeAccount?.positions.length
                ? ` (${activeAccount.positions.length})`
                : ''}
            </span>
          </button>
        </div>

        {activeAccount && (
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono-num">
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
            {activeAccount.marginLevelPct != null && (
              <div>
                <span className="text-slate-500">Margin </span>
                <span
                  className={
                    activeAccount.marginLevelPct <= 100 ? 'text-rose-400' : 'text-slate-200'
                  }
                >
                  {activeAccount.marginLevelPct.toFixed(0)}%
                </span>
              </div>
            )}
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
          {/* Watchlist Strip + Collapsible Search */}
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
                    onClick={() => switchSymbol(w.symbol)}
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
                          switchSymbol(r.symbol);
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

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Chart Column */}
            <div className="lg:col-span-8 rounded-xl bg-[#11161D] border border-white/8 p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 className="text-base sm:text-lg font-semibold text-slate-50">{symbol}</h2>
                  <span className="font-mono-num text-lg sm:text-xl font-bold text-slate-100">
                    {quote ? fmtPrice(quote.price, symbol) : barsLoading ? 'Loading…' : '—'}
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
                  {quote?.stale && (
                    <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-[10px] font-semibold text-rose-300">
                      Stale — Do Not Trade
                    </span>
                  )}
                  {quote?.marketOpen === false && (
                    <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                      Market Closed{quote.sessionLabel ? ` · ${quote.sessionLabel}` : ''}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  {quote?.asOf && (
                    <span
                      className="text-[11px] text-slate-500 font-mono-num"
                      title={fmtTimestamp(quote.asOf)}
                    >
                      {quote.source ? `${quote.source} · ` : ''}
                      {fmtTimestamp(quote.asOf)}
                    </span>
                  )}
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
            <div className="lg:col-span-4 rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">Paper Order Ticket</h3>
                <select
                  aria-label="Target paper account"
                  value={activeAccount?.id || ''}
                  onChange={(e) => handleSwitchAccount(e.target.value)}
                  className="h-8 px-2 rounded-lg bg-[#0A0D12] border border-emerald-500/35 text-xs text-slate-100 max-w-[175px]"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({fmtMoney(a.nav)})
                    </option>
                  ))}
                </select>
              </div>

              {activeAccount && (
                <div className="rounded-lg bg-emerald-500/8 border border-emerald-500/25 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-300 truncate">
                    Target: <strong className="text-emerald-300">{activeAccount.name}</strong>
                  </span>
                  <span className="font-mono-num text-slate-200 shrink-0">
                    Cash {fmtMoney(activeAccount.cash)}
                  </span>
                </div>
              )}

              {quote && (
                <div className="text-[11px] font-mono-num text-slate-400 flex items-center justify-between gap-2 px-1">
                  <span>
                    Quote: <strong className="text-slate-200">{fmtPrice(quote.price, symbol)}</strong>
                  </span>
                  <span className="text-slate-500 truncate">
                    {quote.source || 'live'}
                    {quote.asOf ? ` · ${fmtRelativeTime(quote.asOf)}` : ''}
                  </span>
                </div>
              )}

              {quote?.stale && (
                <div className="rounded-lg bg-rose-500/12 border border-rose-500/35 px-3 py-2 text-[11px] text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-400" />
                  <span>
                    Stale quote — do not trade ({quote.staleReason || 'fallback price'}). Market orders are disabled until live quote recovers.
                  </span>
                </div>
              )}

              {quote?.marketOpen === false && (
                <div className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>
                    Market is currently closed. Market orders are blocked; pending limit/stop orders will queue until session open.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-[#0A0D12] border border-white/8">
                {(
                  [
                    { id: 'market', label: 'Market' },
                    { id: 'limit', label: 'Limit' },
                    { id: 'stop_market', label: 'Stop' },
                    { id: 'stop_limit', label: 'Stop-Lim' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setOrderType(t.id)}
                    className={`h-8 rounded-md text-[11px] font-medium cursor-pointer ${
                      orderType === t.id ? 'bg-[#171E27] text-slate-50' : 'text-slate-400'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                  <span>{fx ? 'Volume (Lots)' : 'Quantity (Units)'}</span>
                  <span className="font-mono-num text-slate-300">
                    {fmtQty(computedQty, symbol)} units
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

              {(orderType === 'stop_market' || orderType === 'stop_limit') && (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Stop Trigger Price
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={stopPrice}
                    onChange={(e) => setStopPrice(e.target.value)}
                    placeholder="Breakout / breakdown trigger"
                    className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-sm text-slate-100"
                  />
                </div>
              )}

              {(orderType === 'limit' || orderType === 'stop_limit') && (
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

              {/* Protective SL / TP / Trailing Stop */}
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Stop Loss *</label>
                    <input
                      type="number"
                      step="any"
                      value={stopLoss}
                      onChange={(e) => setStopLoss(e.target.value)}
                      placeholder="Required"
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Take Profit *</label>
                    <input
                      type="number"
                      step="any"
                      value={takeProfit}
                      onChange={(e) => setTakeProfit(e.target.value)}
                      placeholder="Required"
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Trail %</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={trailingStopPct}
                      onChange={(e) => setTrailingStopPct(e.target.value)}
                      placeholder="e.g. 1.5"
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowUnprotected}
                      onChange={(e) => {
                        setAllowUnprotected(e.target.checked);
                        if (!e.target.checked) setUnprotectedConfirmText('');
                      }}
                      className="accent-amber-500"
                    />
                    <span>Allow unprotected order (paper override)</span>
                  </label>
                  {allowUnprotected && (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-2 space-y-1">
                      <div className="text-[10px] text-amber-200">
                        Type <strong className="font-mono-num">UNPROTECTED</strong> to confirm submitting without SL/TP (resets after order):
                      </div>
                      <input
                        value={unprotectedConfirmText}
                        onChange={(e) => setUnprotectedConfirmText(e.target.value)}
                        placeholder="Type UNPROTECTED"
                        className="w-full h-8 px-2.5 rounded bg-[#0A0D12] border border-amber-500/40 font-mono-num text-xs text-amber-100 placeholder:text-slate-600"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Risk-Based Auto-Sizing */}
              <div className="rounded-lg bg-[#0A0D12] border border-white/8 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Scale className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Risk %</span>
                    <input
                      type="number"
                      step="0.25"
                      min="0.1"
                      max="10"
                      value={riskPctInput}
                      onChange={(e) => setRiskPctInput(e.target.value)}
                      className="w-14 h-7 px-2 rounded bg-[#11161D] border border-white/12 font-mono-num text-xs text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={sizingBusy}
                    onClick={() => void handleAutoSize()}
                    className="h-7 px-2.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium cursor-pointer"
                  >
                    {sizingBusy ? 'Sizing...' : 'Auto-Size'}
                  </button>
                </div>
                {sizingPreview && (
                  <div className="text-[11px] text-slate-400 font-mono-num space-y-0.5">
                    <div className="flex justify-between">
                      <span>Risk USD / Margin:</span>
                      <span className="text-slate-200">
                        {fmtMoney(sizingPreview.riskAmountUsd)} / {fmtMoney(sizingPreview.marginRequiredUsd)}
                      </span>
                    </div>
                    {sizingPreview.exposurePctAfter != null && (
                      <div className="flex justify-between">
                        <span>Symbol Exposure After:</span>
                        <span className={sizingPreview.exposurePctAfter > 25 ? 'text-amber-300' : 'text-slate-200'}>
                          {sizingPreview.exposurePctAfter.toFixed(1)}%
                        </span>
                      </div>
                    )}
                    {sizingPreview.pipsToStop != null && (
                      <div className="flex justify-between">
                        <span>Stop / Pip Value:</span>
                        <span className="text-slate-200">
                          {sizingPreview.pipsToStop.toFixed(1)} pips ·{' '}
                          {sizingPreview.pipValueUsdPerLot != null
                            ? `${fmtMoney(sizingPreview.pipValueUsdPerLot)}/lot`
                            : '—'}
                        </span>
                      </div>
                    )}
                    {sizingPreview.rrRatio != null && (
                      <div className="flex justify-between">
                        <span>R:R Ratio:</span>
                        <span className="text-emerald-400">{sizingPreview.rrRatio.toFixed(2)}R</span>
                      </div>
                    )}
                    {sizingPreview.appliedCaps && sizingPreview.appliedCaps.length > 0 && (
                      <div className="text-amber-300 font-sans">
                        Capped by: {sizingPreview.appliedCaps.join(', ')}
                      </div>
                    )}
                    {sizingPreview.warnings.map((w, i) => (
                      <div key={i} className="text-amber-400 font-sans">
                        {w}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {showNote || note ? (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Trade Note</label>
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Setup or execution rationale"
                    className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNote(true)}
                  className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  + Add trade note
                </button>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={
                    submittingOrder ||
                    (orderType === 'market' && (quote?.marketOpen === false || quote?.stale === true))
                  }
                  onClick={() => requestOrderConfirm('sell')}
                  className="h-11 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-55 text-white font-semibold text-sm cursor-pointer"
                >
                  Sell
                </button>
                <button
                  type="button"
                  disabled={
                    submittingOrder ||
                    (orderType === 'market' && (quote?.marketOpen === false || quote?.stale === true))
                  }
                  onClick={() => requestOrderConfirm('buy')}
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
                        : fmtQty(Math.abs(currentSymbolPosition.qty), currentSymbolPosition.symbol)}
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
                    onClick={() =>
                      void handleClosePosition(currentSymbolPosition.symbol, currentSymbolPosition.qty)
                    }
                    disabled={closingSym === currentSymbolPosition.symbol}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-medium cursor-pointer"
                  >
                    {closingSym === currentSymbolPosition.symbol ? 'Closing...' : 'Close'}
                  </button>
                </div>
              )}
            </div>
          </div>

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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Select paper account"
                value={activeAccount?.id || ''}
                onChange={(e) => handleSwitchAccount(e.target.value)}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/12 text-xs text-slate-100"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({fmtMoney(a.nav)} · start {fmtMoney(a.startingCash)})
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
                disabled={ticking}
                onClick={() => void handleTickMarket()}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/10 text-xs text-slate-200 hover:border-white/20 cursor-pointer"
              >
                {ticking ? 'Checking...' : 'Tick Market & SL/TP'}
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
              className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Account Name</label>
                  <input
                    value={newAccName}
                    onChange={(e) => {
                      setNewAccName(e.target.value);
                      setConfirmCreateAccount(false);
                    }}
                    className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Starting Equity (USD)</label>
                  <input
                    type="number"
                    min={100}
                    step="any"
                    value={newAccCash}
                    onChange={(e) => {
                      setNewAccCash(e.target.value);
                      setConfirmCreateAccount(false);
                    }}
                    className="h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[1000, 10000, 25000, 100000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setNewAccCash(String(preset));
                        setConfirmCreateAccount(false);
                      }}
                      className={`h-9 px-2.5 rounded-lg text-[11px] font-mono-num border cursor-pointer ${
                        Number(newAccCash) === preset
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#0A0D12] border-white/10 text-slate-400'
                      }`}
                    >
                      ${(preset / 1000).toFixed(0)}k
                    </button>
                  ))}
                </div>
                {!confirmCreateAccount && (
                  <button
                    type="submit"
                    className="h-9 px-4 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    Review &amp; Create
                  </button>
                )}
              </div>
              {confirmCreateAccount && (
                <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-emerald-200">
                    Confirm creating paper account{' '}
                    <strong>{newAccName.trim() || 'Paper Account'}</strong> with{' '}
                    <strong className="font-mono-num">{fmtMoney(Number(newAccCash) || 0)}</strong>{' '}
                    starting equity?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmCreateAccount(false)}
                      className="h-8 px-3 rounded-lg bg-[#171E27] text-slate-300 cursor-pointer"
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={creatingAccount}
                      className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold cursor-pointer"
                    >
                      {creatingAccount ? 'Creating...' : 'Confirm Create'}
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          {activeAccount && (
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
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
                {(activeAccount.openEntryFeesUsd ?? 0) > 0 && (
                  <div className="text-[10px] font-mono-num text-slate-500 mt-0.5">
                    Open entry fees: -{fmtMoney(activeAccount.openEntryFeesUsd)}
                  </div>
                )}
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Margin Level</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {activeAccount.marginLevelPct != null ? `${activeAccount.marginLevelPct.toFixed(0)}%` : '—'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  Equity / Margin · FX 5% / Short 50%
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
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

          {navPath && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="text-xs font-medium text-slate-400 mb-2">Equity Curve (120d)</div>
              <svg viewBox="0 0 600 120" className="w-full h-24">
                <path d={navPath} fill="none" stroke="#10B981" strokeWidth="2.2" />
              </svg>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'positions', label: `Positions (${activeAccount?.positions.length ?? 0})` },
              { id: 'protective', label: `SL/TP Triggers (${protectiveOrders.length})` },
              { id: 'pending', label: `Pending Orders (${pendingOrders.length})` },
              { id: 'history', label: `Order History (${historyOrders.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() =>
                  setPortfolioSubTab(t.id as 'positions' | 'pending' | 'protective' | 'history')
                }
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
                    Switch to Charts &amp; Ticket above to inspect a symbol and place a paper trade.
                  </p>
                </div>
              ) : (
                <>
                  <div className="sm:hidden divide-y divide-white/6">
                    {activeAccount.positions.map((p) => {
                      const isBuy = p.qty > 0;
                      const exposurePct =
                        activeAccount.nav > 0
                          ? (Math.abs(p.marketValue) / activeAccount.nav) * 100
                          : 0;
                      const exposureBreach = exposurePct > 25.05;
                      const hasSl = protectiveOrders.some(
                        (po) =>
                          po.symbol.toUpperCase() === p.symbol.toUpperCase() &&
                          (po.kind === 'sl' || po.kind === 'trailing_stop'),
                      );
                      return (
                        <div key={p.symbol} className="p-3.5 space-y-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-100">{p.symbol}</span>
                              <span className={isBuy ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                {isBuy ? 'BUY' : 'SELL'}
                              </span>
                              <span className="font-mono-num text-slate-400">
                                {isFxSymbol(p.symbol)
                                  ? `${(Math.abs(p.qty) / 100_000).toFixed(2)} lot`
                                  : fmtQty(Math.abs(p.qty), p.symbol)}
                              </span>
                              {exposureBreach && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-[10px] font-semibold text-rose-300">
                                  BREACH {exposurePct.toFixed(0)}%
                                </span>
                              )}
                              {!hasSl && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                                  UNPROTECTED
                                </span>
                              )}
                            </div>
                            <span
                              className={`font-mono-num font-semibold ${
                                p.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {fmtMoney(p.unrealizedPnl)} ({fmtPct(p.unrealizedPct)})
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400">
                            <span className="font-mono-num">
                              {fmtPrice(p.avgCost, p.symbol)} → {fmtPrice(p.lastPrice, p.symbol)}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {!hasSl && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingProtPos({
                                      symbol: p.symbol,
                                      qty: p.qty,
                                      avgCost: p.avgCost,
                                      lastPrice: p.lastPrice,
                                    });
                                    setAddProtSl('');
                                    setAddProtTp('');
                                  }}
                                  className="px-2 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 cursor-pointer"
                                >
                                  Add SL/TP
                                </button>
                              )}
                              {exposureBreach && (
                                <button
                                  type="button"
                                  onClick={() => requestReduceTo25(p)}
                                  className="px-2 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-200 cursor-pointer"
                                >
                                  Reduce to 25%
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  switchSymbol(p.symbol);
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
                                onClick={() => void handleClosePosition(p.symbol, p.qty)}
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

                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-slate-400">
                        <tr>
                          <th className="py-3 px-4 font-medium">Symbol</th>
                          <th className="py-3 px-3 font-medium">Side / Size</th>
                          <th className="py-3 px-3 font-medium text-right">Exposure</th>
                          <th className="py-3 px-3 font-medium text-right">Entry</th>
                          <th className="py-3 px-3 font-medium text-right">Mark</th>
                          <th className="py-3 px-3 font-medium text-right">Floating P&amp;L</th>
                          <th className="py-3 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {activeAccount.positions.map((p) => {
                          const isBuy = p.qty > 0;
                          const exposurePct =
                            activeAccount.nav > 0
                              ? (Math.abs(p.marketValue) / activeAccount.nav) * 100
                              : 0;
                          const exposureBreach = exposurePct > 25.05;
                          const hasSl = protectiveOrders.some(
                            (po) =>
                              po.symbol.toUpperCase() === p.symbol.toUpperCase() &&
                              (po.kind === 'sl' || po.kind === 'trailing_stop'),
                          );
                          return (
                            <tr key={p.symbol} className="hover:bg-white/[0.02]">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-slate-100">{p.symbol}</span>
                                  {!hasSl && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-300">
                                      UNPROTECTED
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3">
                                <span className={isBuy ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                  {isBuy ? 'BUY' : 'SELL'}
                                </span>{' '}
                                <span className="font-mono-num text-slate-300">
                                  {isFxSymbol(p.symbol)
                                    ? `${(Math.abs(p.qty) / 100_000).toFixed(2)} lot`
                                    : fmtQty(Math.abs(p.qty), p.symbol)}
                                </span>
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right">
                                <span className={exposureBreach ? 'text-rose-400 font-semibold' : 'text-slate-300'}>
                                  {exposurePct.toFixed(1)}%
                                </span>
                                {exposureBreach && (
                                  <div className="text-[10px] text-rose-400 font-sans">BREACH &gt;25%</div>
                                )}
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
                              <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                                {!hasSl && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAddingProtPos({
                                        symbol: p.symbol,
                                        qty: p.qty,
                                        avgCost: p.avgCost,
                                        lastPrice: p.lastPrice,
                                      });
                                      setAddProtSl('');
                                      setAddProtTp('');
                                    }}
                                    className="px-2 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 cursor-pointer"
                                  >
                                    Add SL/TP
                                  </button>
                                )}
                                {exposureBreach && (
                                  <button
                                    type="button"
                                    onClick={() => requestReduceTo25(p)}
                                    className="px-2 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-200 cursor-pointer"
                                  >
                                    Reduce to 25%
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    switchSymbol(p.symbol);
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
                                  onClick={() => void handleClosePosition(p.symbol, p.qty)}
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
            ) : portfolioSubTab === 'protective' ? (
              protectiveOrders.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No active SL, TP, or trailing stop protective orders.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-3 px-4 font-medium">Symbol</th>
                        <th className="py-3 px-3 font-medium">Type</th>
                        <th className="py-3 px-3 font-medium">Side</th>
                        <th className="py-3 px-3 font-medium text-right">Trigger</th>
                        <th className="py-3 px-3 font-medium text-right">Qty</th>
                        <th className="py-3 px-4 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {protectiveOrders.map((po) => {
                        const isEditing = editingProtectiveId === po.id;
                        return (
                          <tr key={po.id}>
                            <td className="py-2.5 px-4 font-semibold text-slate-100">{po.symbol}</td>
                            <td className="py-2.5 px-3 uppercase text-slate-300">
                              <span className="inline-flex items-center gap-1">
                                <Shield className="h-3 w-3 text-emerald-400" />
                                {po.kind}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 uppercase text-slate-300">{po.side}</td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-100">
                              {isEditing ? (
                                <input
                                  type="number"
                                  step="any"
                                  value={editingTriggerVal}
                                  onChange={(e) => setEditingTriggerVal(e.target.value)}
                                  className="w-28 h-7 px-2 rounded bg-[#0A0D12] border border-emerald-500/50 text-right text-xs text-slate-100"
                                />
                              ) : (
                                fmtPrice(po.triggerPrice, po.symbol)
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-300">
                              {fmtQty(po.qty, po.symbol)}
                            </td>
                            <td className="py-2.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={savingProtectiveId === po.id}
                                    onClick={() => void handleSaveProtective(po)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Check className="h-3 w-3" />
                                    {savingProtectiveId === po.id ? '...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingProtectiveId(null)}
                                    className="px-2 py-1 rounded-lg bg-[#171E27] text-slate-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingProtectiveId(po.id);
                                      setEditingTriggerVal(String(po.triggerPrice));
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Edit3 className="h-3 w-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={cancellingId === po.id}
                                    onClick={() => void handleCancelProtective(po.id)}
                                    className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-rose-300 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <X className="h-3 w-3" />
                                    Cancel
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : portfolioSubTab === 'pending' ? (
              pendingOrders.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No pending limit or stop orders.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-3 px-4 font-medium">Symbol</th>
                        <th className="py-3 px-3 font-medium">Side / Type</th>
                        <th className="py-3 px-3 font-medium text-right">Trigger / Limit</th>
                        <th className="py-3 px-3 font-medium text-right">Attached SL / TP</th>
                        <th className="py-3 px-3 font-medium text-right">Planned Risk</th>
                        <th className="py-3 px-3 font-medium text-right">Qty</th>
                        <th className="py-3 px-4 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {pendingOrders.map((o) => {
                        const isEditing = editingPendingId === o.id;
                        const entryRef = o.limitPrice ?? o.stopPrice ?? null;
                        const plannedRiskUsd =
                          entryRef != null && o.attachedStopLoss != null
                            ? Math.abs(entryRef - o.attachedStopLoss) * o.qty
                            : null;
                        const plannedRiskPct =
                          plannedRiskUsd != null && activeAccount && activeAccount.nav > 0
                            ? (plannedRiskUsd / activeAccount.nav) * 100
                            : null;
                        return (
                          <tr key={o.id}>
                            <td className="py-2.5 px-4 font-semibold text-slate-100">{o.symbol}</td>
                            <td className="py-2.5 px-3 uppercase">
                              <span
                                className={`font-semibold ${
                                  o.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {o.side}
                              </span>{' '}
                              <span className="text-slate-400">{o.type.replace('_', '-')}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-200">
                              {o.stopPrice != null && o.limitPrice != null
                                ? `S ${fmtPrice(o.stopPrice, o.symbol)} / L ${fmtPrice(o.limitPrice, o.symbol)}`
                                : o.stopPrice != null
                                  ? `Stop ${fmtPrice(o.stopPrice, o.symbol)}`
                                  : fmtPrice(o.limitPrice, o.symbol)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-slate-400">
                              {isEditing ? (
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    type="number"
                                    step="any"
                                    placeholder="SL"
                                    value={editPendingSl}
                                    onChange={(e) => setEditPendingSl(e.target.value)}
                                    className="w-20 h-7 px-1.5 rounded bg-[#0A0D12] border border-rose-500/40 text-right text-xs text-slate-100"
                                  />
                                  <input
                                    type="number"
                                    step="any"
                                    placeholder="TP"
                                    value={editPendingTp}
                                    onChange={(e) => setEditPendingTp(e.target.value)}
                                    className="w-20 h-7 px-1.5 rounded bg-[#0A0D12] border border-emerald-500/40 text-right text-xs text-slate-100"
                                  />
                                </div>
                              ) : o.attachedStopLoss != null ||
                                o.attachedTakeProfit != null ||
                                o.attachedTrailingStopPct != null ? (
                                <>
                                  <span className="text-rose-400">
                                    {o.attachedStopLoss != null
                                      ? fmtPrice(o.attachedStopLoss, o.symbol)
                                      : o.attachedTrailingStopPct != null
                                        ? `Trail ${o.attachedTrailingStopPct}%`
                                        : '—'}
                                  </span>
                                  {' / '}
                                  <span className="text-emerald-400">
                                    {o.attachedTakeProfit != null
                                      ? fmtPrice(o.attachedTakeProfit, o.symbol)
                                      : '—'}
                                  </span>
                                </>
                              ) : (
                                <span className="text-amber-300">No SL/TP</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num">
                              {plannedRiskUsd != null ? (
                                <span className="text-slate-200">
                                  {fmtMoney(plannedRiskUsd)}
                                  {plannedRiskPct != null ? ` (${plannedRiskPct.toFixed(1)}%)` : ''}
                                </span>
                              ) : (
                                <span className="text-amber-400 font-sans">No SL set</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num">
                              {fmtQty(o.qty, o.symbol)}
                            </td>
                            <td className="py-2.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={savingPendingId === o.id}
                                    onClick={() => void handleSavePendingOrder(o)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                                  >
                                    {savingPendingId === o.id ? '...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingPendingId(null)}
                                    className="px-2 py-1 rounded-lg bg-[#171E27] text-slate-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingPendingId(o.id);
                                      setEditPendingSl(
                                        o.attachedStopLoss != null ? String(o.attachedStopLoss) : '',
                                      );
                                      setEditPendingTp(
                                        o.attachedTakeProfit != null ? String(o.attachedTakeProfit) : '',
                                      );
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-emerald-300 cursor-pointer"
                                  >
                                    Edit SL/TP
                                  </button>
                                  <button
                                    type="button"
                                    disabled={cancellingId === o.id}
                                    onClick={() => void handleCancelOrder(o.id)}
                                    className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-rose-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : historyOrders.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No historical orders yet.</div>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-white/8">
                  <span className="text-xs text-slate-400">
                    Showing {Math.min(40, historyOrders.length)} of {historyOrders.length} orders
                  </span>
                  <button
                    type="button"
                    onClick={handleExportOrderHistoryCsv}
                    className="h-8 px-2.5 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export CSV</span>
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/8 text-slate-400">
                      <tr>
                        <th className="py-3 px-4 font-medium">Timestamp</th>
                        <th className="py-3 px-3 font-medium">Symbol</th>
                        <th className="py-3 px-3 font-medium">Side / Type</th>
                        <th className="py-3 px-3 font-medium text-right">Fill Price</th>
                        <th className="py-3 px-3 font-medium text-right">Qty</th>
                        <th className="py-3 px-3 font-medium text-right">Fee</th>
                        <th className="py-3 px-4 font-medium text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {historyOrders.slice(0, 40).map((o) => (
                        <tr key={o.id}>
                          <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-400 whitespace-nowrap">
                            {fmtTimestamp(o.filledAt ?? o.createdAt)}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-100">{o.symbol}</td>
                          <td className="py-2.5 px-3 uppercase text-slate-300">
                            {o.side} · {o.type.replace('_', '-')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num">
                            {fmtPrice(o.filledPrice ?? o.limitPrice ?? o.stopPrice, o.symbol)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num">
                            {fmtQty(o.filledQty ?? o.qty, o.symbol)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-num text-slate-400">
                            {o.fee != null ? fmtMoney(o.fee) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right text-slate-400 capitalize">{o.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add SL/TP Modal for Unprotected Open Position */}
      {addingProtPos && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleAddPositionProtection(e)}
            className="w-full max-w-sm rounded-2xl bg-[#11161D] border border-white/12 p-5 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Attach SL / TP — {addingProtPos.symbol}
              </h3>
              <button
                type="button"
                onClick={() => setAddingProtPos(null)}
                className="text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="text-xs text-slate-400 font-mono-num">
              {addingProtPos.qty > 0 ? 'LONG' : 'SHORT'} {fmtQty(Math.abs(addingProtPos.qty), addingProtPos.symbol)} ·
              Mark {fmtPrice(addingProtPos.lastPrice, addingProtPos.symbol)}
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Stop Loss</label>
                <input
                  type="number"
                  step="any"
                  value={addProtSl}
                  onChange={(e) => setAddProtSl(e.target.value)}
                  placeholder={addingProtPos.qty > 0 ? 'Below mark' : 'Above mark'}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Take Profit</label>
                <input
                  type="number"
                  step="any"
                  value={addProtTp}
                  onChange={(e) => setAddProtTp(e.target.value)}
                  placeholder={addingProtPos.qty > 0 ? 'Above mark' : 'Below mark'}
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddingProtPos(null)}
                className="h-9 px-3 rounded-lg bg-[#171E27] text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingNewProt}
                className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {savingNewProt ? 'Saving...' : 'Attach'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Order Confirmation Modal (BUG-02) */}
      {pendingConfirm && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#11161D] border border-white/12 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Confirm Paper Order</h3>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-xs">
              <span className="text-slate-400">Target Account: </span>
              <strong className="text-emerald-300">{pendingConfirm.accountName}</strong>
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs font-mono-num rounded-xl bg-[#0A0D12] border border-white/8 p-3">
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Instrument</div>
                <div className="text-slate-100 font-semibold">{pendingConfirm.symbol}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Side / Type</div>
                <div className={pendingConfirm.side === 'buy' ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                  {pendingConfirm.side.toUpperCase()} · {pendingConfirm.type.replace('_', '-').toUpperCase()}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Quantity</div>
                <div className="text-slate-100">
                  {isFxSymbol(pendingConfirm.symbol)
                    ? `${(pendingConfirm.qty / 100_000).toFixed(2)} lot (${fmtQty(pendingConfirm.qty, pendingConfirm.symbol)})`
                    : fmtQty(pendingConfirm.qty, pendingConfirm.symbol)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">
                  {pendingConfirm.stopPrice != null
                    ? 'Trigger / Est. Entry'
                    : 'Est. Entry'}
                </div>
                <div className="text-slate-100">
                  {pendingConfirm.stopPrice != null && pendingConfirm.limitPrice != null
                    ? `S ${fmtPrice(pendingConfirm.stopPrice, pendingConfirm.symbol)} / L ${fmtPrice(pendingConfirm.limitPrice, pendingConfirm.symbol)}`
                    : fmtPrice(
                        pendingConfirm.limitPrice ?? pendingConfirm.stopPrice ?? quote?.price,
                        pendingConfirm.symbol,
                      )}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Stop Loss</div>
                <div className="text-rose-400">
                  {pendingConfirm.stopLoss != null
                    ? fmtPrice(pendingConfirm.stopLoss, pendingConfirm.symbol)
                    : pendingConfirm.trailingStopPct != null
                      ? `Trail ${pendingConfirm.trailingStopPct}%`
                      : 'None (override)'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Take Profit</div>
                <div className="text-emerald-400">
                  {pendingConfirm.takeProfit != null
                    ? fmtPrice(pendingConfirm.takeProfit, pendingConfirm.symbol)
                    : 'None (override)'}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="h-9 px-3.5 rounded-lg bg-[#171E27] text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingOrder}
                onClick={() => void executeConfirmedOrder()}
                className={`h-9 px-4 rounded-lg text-xs font-semibold cursor-pointer ${
                  pendingConfirm.side === 'buy'
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                    : 'bg-rose-600 hover:bg-rose-500 text-white'
                }`}
              >
                Confirm {pendingConfirm.side.toUpperCase()}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
