import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CandlestickChart as ChartIcon,
  Check,
  ChevronDown,
  ChevronUp,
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
import { CandlestickChart, type OverlayLevels } from '../components/CandlestickChart';
import {
  checkPositionReconciliationUi,
  PositionAuditRepairModal,
} from '../components/PositionAuditRepairModal';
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
  buildPositionChartLevels,
  clearPersistedTicketDraft,
  computeDefaultOrderSize,
  computeOrderCostBreakdown,
  fmtInputPrice,
  fmtInputQty,
  formatDisplaySymbol,
  loadPersistedTicketWithMeta,
  savePersistedTicketState,
  validateRiskPct,
  validateTicketFields,
} from '../lib/ticket';
import {
  emitNotificationsChanged,
  emitPortfolioChanged,
  subscribePortfolioChanged,
} from '../lib/events';
import type {
  CandleBar,
  FxConversionMeta,
  PaperAccount,
  PaperBrokerProfile,
  PaperOrder,
  PaperTab,
  PositionSizingResult,
  ProtectiveOrder,
  QuoteData,
  RiskLimits,
  SentimentData,
  SmallAccountPreTradeCheckResult,
  VerifyResult,
} from '../lib/types';
import type { TradePrefill } from './AgentView';
import { computeOrderMetricsShared } from '../../shared/fx-math';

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
  const initialTicketResult = useMemo(() => loadPersistedTicketWithMeta(selectedAccountId), []);
  const initialTicket = initialTicketResult?.state ?? null;
  const [restoredDraftAt, setRestoredDraftAt] = useState<number | null>(
    initialTicketResult?.restoredDraftAt ?? null,
  );
  const [symbol, setSymbol] = useState(initialTicket?.symbol || 'EURUSD=X');
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ symbol: string; name?: string; market?: string }>
  >([]);
  const [timeframe, setTimeframe] = useState(initialTicket?.timeframe || '1h');
  const [bars, setBars] = useState<CandleBar[]>([]);
  const [barsSource, setBarsSource] = useState<string | null>(null);
  const [barsLoading, setBarsLoading] = useState(false);
  const [quote, setQuote] = useState<QuoteData | null>(null);
  const [fxConversion, setFxConversion] = useState<FxConversionMeta | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [sentiment, setSentiment] = useState<SentimentData | null>(null);
  const [overlayLevels, setOverlayLevels] = useState<OverlayLevels | null>(null);
  const [ticketLevelsTouched, setTicketLevelsTouched] = useState(false);

  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsError, setAccountsError] = useState('');
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [brokerProfiles, setBrokerProfiles] = useState<PaperBrokerProfile[]>([]);
  const [activeBroker, setActiveBroker] = useState<PaperBrokerProfile | null>(null);
  const [riskMode, setRiskMode] = useState<'mt5_free' | 'strict'>('mt5_free');
  const [riskLimits, setRiskLimits] = useState<RiskLimits | null>(null);
  const [switchingBroker, setSwitchingBroker] = useState(false);
  const [orders, setOrders] = useState<PaperOrder[]>([]);
  const [navSeries, setNavSeries] = useState<Array<{ date: string; nav: number }>>([]);
  const [portfolioSubTab, setPortfolioSubTab] = useState<'positions' | 'pending' | 'protective' | 'history'>(
    'positions',
  );

  // Inline SL/TP editor directly inside a Portfolio position card
  const [inlineEditSym, setInlineEditSym] = useState<string | null>(null);
  const [inlineSlVal, setInlineSlVal] = useState('');
  const [inlineTpVal, setInlineTpVal] = useState('');
  const [savingInlineProt, setSavingInlineProt] = useState(false);
  const [auditRepairSym, setAuditRepairSym] = useState<string | null>(null);

  // Order ticket state (persisted per account with session & TTL draft safety)
  const [orderSide, setOrderSide] = useState<'buy' | 'sell'>(
    initialTicket?.orderSide === 'sell' ? 'sell' : 'buy',
  );
  const [orderType, setOrderType] = useState<'market' | 'limit' | 'stop_market' | 'stop_limit'>(
    initialTicket?.orderType || 'market',
  );
  const [lots, setLots] = useState(initialTicket?.lots || '0.10');
  const [unitsQty, setUnitsQty] = useState(initialTicket?.unitsQty || '0.01');
  const [unitsQtyManual, setUnitsQtyManual] = useState(Boolean(initialTicket?.unitsQtyManual));
  const [limitPrice, setLimitPrice] = useState(initialTicket?.limitPrice || '');
  const [stopPrice, setStopPrice] = useState(initialTicket?.stopPrice || '');
  const [stopLoss, setStopLoss] = useState(initialTicket?.stopLoss || '');
  const [takeProfit, setTakeProfit] = useState(initialTicket?.takeProfit || '');
  const [trailingStopPct, setTrailingStopPct] = useState(initialTicket?.trailingStopPct || '');
  const [orderExpiry, setOrderExpiry] = useState<'GTC' | '24H' | '7D'>('GTC');
  const [allowUnprotected, setAllowUnprotected] = useState(false);
  const [unprotectedConfirmText, setUnprotectedConfirmText] = useState('');
  const [riskPctInput, setRiskPctInput] = useState(initialTicket?.riskPctInput || '1.0');
  const [sizingPreview, setSizingPreview] = useState<PositionSizingResult | null>(null);
  const [sizingBusy, setSizingBusy] = useState(false);
  const [preTradeCheck, setPreTradeCheck] = useState<SmallAccountPreTradeCheckResult | null>(null);
  const [activeSignalContext, setActiveSignalContext] = useState<TradePrefill['signalContext'] | null>(null);
  const preTradeReqRef = useRef(0);
  const [note, setNote] = useState('');
  const [showNote, setShowNote] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showBrokerOptions, setShowBrokerOptions] = useState(false);
  const [showTicketAdvanced, setShowTicketAdvanced] = useState(false);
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

  const loadBrokerProfiles = async (accountId?: string) => {
    try {
      const [res, limRes] = await Promise.all([
        api.listPaperBrokers(accountId),
        api.getRiskLimits().catch(() => null),
      ]);
      setBrokerProfiles(res.profiles || []);
      setActiveBroker(res.activeBroker || null);
      setRiskMode(res.riskMode || 'mt5_free');
      if (limRes?.limits) setRiskLimits(limRes.limits);
    } catch {
      // ignore non-fatal broker catalog failure
    }
  };

  const handleSelectBroker = async (brokerId: string) => {
    if (!brokerId || switchingBroker) return;
    setSwitchingBroker(true);
    try {
      const res = await api.setPaperBroker(brokerId, activeAccount?.id);
      setActiveBroker(res.activeBroker);
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      await loadAccounts(activeAccount?.id);
      emitPortfolioChanged();
      notify(
        `Switched broker to ${res.activeBroker.name} (1:${res.activeBroker.fxLeverage} FX · ${res.activeBroker.depositBonusPct}% bonus · ${
          res.activeBroker.commissionPerLotPerSideUsd > 0
            ? `$${(res.activeBroker.commissionPerLotPerSideUsd * 2).toFixed(0)}/lot`
            : res.activeBroker.feeBps > 0
              ? `${res.activeBroker.feeBps} bps`
              : '$0 comm'
        }).`,
        true,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not switch broker profile', false);
    } finally {
      setSwitchingBroker(false);
    }
  };

  const loadAccounts = async (preferredId?: string) => {
    setAccountsError('');
    try {
      const res = await api.listPaperAccounts();
      const list = res.accounts || [];
      setAccounts(list);
      const currentChoice = preferredId ?? selectedAccountIdRef.current;
      const targetId =
        currentChoice && list.some((a) => a.id === currentChoice)
          ? currentChoice
          : list.length > 0 && !currentChoice
            ? list[0].id
            : list.length > 0
              ? list[0].id
              : '';
      if (targetId && targetId !== selectedAccountIdRef.current) {
        setOrders([]);
        setOrdersLoaded(false);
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
          setOrdersLoaded(true);
          setAccounts((prev) =>
            prev.map((a) => (a.id === detail.account.id ? detail.account : a)),
          );
        } else {
          setOrdersLoaded(true);
        }
        if (nav) setNavSeries(nav.history || []);
      } else {
        setOrdersLoaded(true);
      }
      setAccountsLoaded(true);
    } catch (err) {
      // Keep existing selectedAccountId on failure; never silently default to empty or Main
      setAccountsError(err instanceof Error ? err.message : 'Failed to load paper accounts');
    }
  };

  const handleClearDraft = () => {
    setOrderType('market');
    setOrderSide('buy');
    setStopLoss('');
    setTakeProfit('');
    setLimitPrice('');
    setStopPrice('');
    setTrailingStopPct('');
    setNote('');
    setRestoredDraftAt(null);
    setTicketLevelsTouched(true);
    setOverlayLevels(null);
    setSizingPreview(null);
    clearPersistedTicketDraft(activeAccount?.id || selectedAccountId, {
      symbol,
      timeframe,
      riskPctInput,
    });
  };

  const handleSwitchAccount = (nextId: string) => {
    if (!nextId) return;
    setPendingConfirm(null);
    setOrders([]);
    setOrdersLoaded(false);
    setNavSeries([]);
    onSelectAccountId(nextId);
    const loaded = loadPersistedTicketWithMeta(nextId);
    const saved = loaded?.state ?? null;
    setRestoredDraftAt(loaded?.restoredDraftAt ?? null);
    if (saved) {
      if (saved.symbol) setSymbol(saved.symbol);
      if (saved.timeframe) setTimeframe(saved.timeframe);
      if (saved.orderSide === 'buy' || saved.orderSide === 'sell') setOrderSide(saved.orderSide);
      if (saved.orderType) setOrderType(saved.orderType);
      if (saved.lots) setLots(saved.lots);
      if (saved.unitsQty) setUnitsQty(saved.unitsQty);
      setUnitsQtyManual(Boolean(saved.unitsQtyManual));
      if (saved.riskPctInput) setRiskPctInput(saved.riskPctInput);
      setStopLoss(saved.stopLoss ?? '');
      setTakeProfit(saved.takeProfit ?? '');
      setLimitPrice(saved.limitPrice ?? '');
      setStopPrice(saved.stopPrice ?? '');
      setTrailingStopPct(saved.trailingStopPct ?? '');
    }
    void loadAccounts(nextId);
    void loadBrokerProfiles(nextId);
  };

  const loadMarketSymbol = async (targetSym: string, tf: string, signal?: AbortSignal) => {
    setBarsLoading(true);
    try {
      const [hRes, qRes, sRes] = await Promise.allSettled([
        api.history(targetSym, tf, 400, signal),
        api.quoteBundle(targetSym, true, signal),
        api.sentiment(targetSym, signal),
      ]);
      if (signal?.aborted) return;

      if (hRes.status === 'fulfilled') {
        setBars(hRes.value.bars || []);
        setBarsSource(hRes.value.source ?? null);
      } else {
        setBars([]);
        setBarsSource(null);
      }

      if (qRes.status === 'fulfilled') {
        const q = qRes.value.quote;
        setQuote(q);
        setFxConversion(qRes.value.fxConversion ?? q?.fxConversion ?? null);
        setVerify(qRes.value.verification ?? null);
        if (prefillSymbolRef.current !== targetSym && q?.price != null) {
          setLimitPrice((prev) => prev || fmtInputPrice(q.price, targetSym));
        }
      } else {
        setQuote(null);
        setFxConversion(null);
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
    void loadBrokerProfiles(selectedAccountIdRef.current || undefined);
    return subscribePortfolioChanged(() => {
      void loadAccounts(selectedAccountIdRef.current);
      void loadBrokerProfiles(selectedAccountIdRef.current || undefined);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setQuote(null);
    setFxConversion(null);
    setVerify(null);
    setBars([]);
    setBarsSource(null);
    setSentiment(null);
    setSizingPreview(null);
    void loadMarketSymbol(symbol, timeframe, controller.signal);
    return () => controller.abort();
  }, [symbol, timeframe]);

  useEffect(() => {
    if (!prefill) return;
    prefillSymbolRef.current = prefill.symbol;
    if (prefill.accountId && prefill.accountId !== selectedAccountIdRef.current) {
      onSelectAccountId(prefill.accountId);
      void loadAccounts(prefill.accountId);
      void loadBrokerProfiles(prefill.accountId);
    }
    setSymbol(prefill.symbol);
    setRestoredDraftAt(null);

    const hasExplicitLevels =
      (prefill.entry != null && Number.isFinite(prefill.entry) && prefill.entry > 0) ||
      (prefill.stopLoss != null && Number.isFinite(prefill.stopLoss) && prefill.stopLoss > 0) ||
      (prefill.takeProfit != null && Number.isFinite(prefill.takeProfit) && prefill.takeProfit > 0) ||
      (Array.isArray(prefill.tranches) && prefill.tranches.length > 0);

    if (hasExplicitLevels) {
      setOverlayLevels({
        entry: prefill.entry,
        stopLoss: prefill.stopLoss,
        takeProfit: prefill.takeProfit,
        tranches: prefill.tranches,
      });
      setTicketLevelsTouched(false);
    } else {
      // Never lock an empty overlayLevels object — let currentSymbolPosition render its Entry/SL/TP lines.
      setOverlayLevels(null);
      setTicketLevelsTouched(false);
    }

    if (prefill.side === 'buy' || prefill.side === 'sell') {
      setOrderSide(prefill.side);
    }
    setLimitPrice(prefill.entry != null ? fmtInputPrice(prefill.entry, prefill.symbol) : '');
    setStopPrice('');
    setStopLoss(prefill.stopLoss != null ? fmtInputPrice(prefill.stopLoss, prefill.symbol) : '');
    setTakeProfit(prefill.takeProfit != null ? fmtInputPrice(prefill.takeProfit, prefill.symbol) : '');
    setActiveSignalContext(prefill.signalContext ?? null);
    if (prefill.note) {
      setNote(prefill.note);
      setShowNote(true);
    } else {
      setNote('');
      setShowNote(false);
    }
    setUnitsQtyManual(false);
    setOrderType('market');
    onChangeTab('charts');
    onClearPrefill?.();
  }, [prefill]);

  const activeAccount = useMemo(
    () =>
      accountsLoaded
        ? accounts.find((a) => a.id === selectedAccountId) ?? accounts[0] ?? null
        : accounts.find((a) => a.id === selectedAccountId) ?? null,
    [accounts, accountsLoaded, selectedAccountId],
  );

  // Persist ticket state per selected account
  useEffect(() => {
    const accountKey = activeAccount?.id || selectedAccountId;
    savePersistedTicketState(accountKey, {
      symbol,
      timeframe,
      orderSide,
      orderType,
      lots,
      unitsQty,
      unitsQtyManual,
      riskPctInput,
      stopLoss,
      takeProfit,
      limitPrice,
      stopPrice,
      trailingStopPct,
    });
  }, [
    activeAccount?.id,
    selectedAccountId,
    symbol,
    timeframe,
    orderSide,
    orderType,
    lots,
    unitsQty,
    unitsQtyManual,
    riskPctInput,
    stopLoss,
    takeProfit,
    limitPrice,
    stopPrice,
    trailingStopPct,
  ]);

  // Risk-sized default quantity on non-FX instruments (prevents BTC-USD defaulting to 1 whole coin ~$48k)
  useEffect(() => {
    if (isFxSymbol(symbol)) return;
    if (!quote || !(quote.price > 0)) return;
    const equity = activeAccount?.equity ?? activeAccount?.nav ?? 10_000;
    const currentNum = Number(unitsQty);
    const exceedsDefaultCap =
      !unitsQtyManual &&
      Number.isFinite(currentNum) &&
      currentNum * quote.price > equity * 0.25;
    if (!unitsQtyManual || exceedsDefaultCap) {
      const riskVal = validateRiskPct(riskPctInput).value ?? 1.0;
      const sized = computeDefaultOrderSize({
        symbol,
        price: quote.price,
        equity,
        riskPct: riskVal,
        maxSymbolExposurePct: 25,
      });
      if (sized.unitsQty !== unitsQty) {
        setUnitsQty(sized.unitsQty);
      }
    }
  }, [symbol, quote?.price, activeAccount?.id, activeAccount?.equity, unitsQtyManual]);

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

  // Reactive small-account pre-trade check: >2% risk warning, same-day post-SL re-entry block, & currency-direction correlation
  useEffect(() => {
    const accountId = activeAccount?.id;
    if (!accountId || !symbol || !(computedQty > 0)) {
      setPreTradeCheck(null);
      return;
    }
    const reqId = ++preTradeReqRef.current;
    const slNum = stopLoss.trim() ? Number(stopLoss) : null;
    const entryEst =
      orderType === 'limit' || orderType === 'stop_limit'
        ? Number(limitPrice) || quote?.price || null
        : orderType === 'stop_market'
          ? Number(stopPrice) || quote?.price || null
          : quote?.price ?? null;
    const riskVal = validateRiskPct(riskPctInput).value;
    const timer = window.setTimeout(() => {
      void api
        .pretradeCheckPaperOrder({
          accountId,
          symbol,
          side: orderSide,
          qty: computedQty,
          entry: entryEst && entryEst > 0 ? entryEst : null,
          stopLoss: slNum && Number.isFinite(slNum) && slNum > 0 ? slNum : null,
          riskPct: riskVal ?? null,
          signalContext: activeSignalContext ?? null,
        })
        .then((res) => {
          if (reqId === preTradeReqRef.current) setPreTradeCheck(res);
        })
        .catch(() => {
          if (reqId === preTradeReqRef.current) setPreTradeCheck(null);
        });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [
    activeAccount?.id,
    activeAccount?.positions?.length,
    symbol,
    orderSide,
    orderType,
    computedQty,
    limitPrice,
    stopPrice,
    stopLoss,
    riskPctInput,
    quote?.price,
    activeSignalContext,
  ]);

  const effectiveBroker: PaperBrokerProfile | null =
    activeAccount?.brokerProfile ?? activeBroker ?? null;

  const getPositionProtection = (sym: string) => {
    const upper = sym.toUpperCase();
    const list = (activeAccount?.protectiveOrders ?? []).filter(
      (po) => po.status === 'active' && po.symbol.toUpperCase() === upper,
    );
    const sl = list.find(
      (po) => po.kind === 'sl' || po.kind === 'trailing_stop' || po.kind === 'breakeven',
    );
    const tp = list.find((po) => po.kind === 'tp');
    return { sl: sl ?? null, tp: tp ?? null, all: list };
  };

  const activeFxConversion = fxConversion ?? quote?.fxConversion ?? sizingPreview?.fxConversion ?? null;

  // Compute live MT5 Bid / Ask prices and estimated USD costs using the ONE shared conversion engine
  const mt5QuoteInfo = useMemo(() => {
    const mid = quote?.price ?? 0;
    if (!(mid > 0)) return null;
    const upper = symbol.toUpperCase();
    const isMetal =
      upper.startsWith('XAU') || upper.startsWith('XAG') || upper === 'GOLD' || upper === 'SILVER';
    const marketKey = (quote?.market || (fx ? 'forex' : 'us')) as keyof PaperBrokerProfile['spreadBps'];
    const spreadBps = effectiveBroker
      ? isMetal
        ? effectiveBroker.spreadBps.metals
        : (effectiveBroker.spreadBps[marketKey] ?? effectiveBroker.spreadBps.global)
      : fx
        ? 1.0
        : 2.0;
    const halfSpread = mid * (spreadBps / 20_000);
    const bid = mid - halfSpread;
    const ask = mid + halfSpread;
    const slNum = stopLoss.trim() ? Number(stopLoss) : null;
    const tpNum = takeProfit.trim() ? Number(takeProfit) : null;
    const equity = activeAccount?.equity ?? activeAccount?.nav ?? 0;
    const breakdown = computeOrderCostBreakdown({
      symbol,
      side: orderSide,
      qty: computedQty,
      entryPrice: orderSide === 'buy' ? ask : bid,
      stopLoss: slNum != null && Number.isFinite(slNum) && slNum > 0 ? slNum : null,
      takeProfit: tpNum != null && Number.isFinite(tpNum) && tpNum > 0 ? tpNum : null,
      equity,
      broker: effectiveBroker,
      market: quote?.market,
      fxConversion: activeFxConversion,
    });
    return {
      bid,
      ask,
      spreadBps,
      spreadPrice: ask - bid,
      notionalUsd: breakdown.notionalUsd,
      estFeeUsd: breakdown.estFeeUsd,
      spreadCostUsd: breakdown.spreadCostUsd,
      reqMarginUsd: breakdown.marginUsd,
      lev: breakdown.leverage,
      leverageSourceLabel: breakdown.leverageSourceLabel,
      conversionRateLabel: breakdown.conversionRateLabel,
      conversionExact: breakdown.conversionExact,
      breakdown,
    };
  }, [
    quote,
    symbol,
    fx,
    effectiveBroker,
    computedQty,
    orderSide,
    stopLoss,
    takeProfit,
    activeAccount?.equity,
    activeAccount?.nav,
    activeFxConversion,
  ]);

  // Keep chart Entry / SL / TP lines strictly synchronized with live ticket values (or open position + split tranches before edits)
  const effectiveChartLevels = useMemo<OverlayLevels | null>(() => {
    const slNum = stopLoss.trim() ? Number(stopLoss) : NaN;
    const tpNum = takeProfit.trim() ? Number(takeProfit) : NaN;
    const limNum = limitPrice.trim() ? Number(limitPrice) : NaN;
    const stpNum = stopPrice.trim() ? Number(stopPrice) : NaN;
    const validSl = Number.isFinite(slNum) && slNum > 0 ? slNum : undefined;
    const validTp = Number.isFinite(tpNum) && tpNum > 0 ? tpNum : undefined;
    const ticketEntry =
      orderType === 'limit' || orderType === 'stop_limit'
        ? Number.isFinite(limNum) && limNum > 0
          ? limNum
          : undefined
        : orderType === 'stop_market'
          ? Number.isFinite(stpNum) && stpNum > 0
            ? stpNum
            : undefined
          : quote?.price && quote.price > 0
            ? quote.price
            : undefined;

    const hasTicketValues =
      validSl != null ||
      validTp != null ||
      (orderType !== 'market' && ticketEntry != null);

    // If user hasn't manually edited ticket inputs yet and we came from an open position with split tranches, show all position tranches!
    if (!ticketLevelsTouched && overlayLevels) {
      const hasAnyOverlay =
        overlayLevels.entry != null ||
        overlayLevels.stopLoss != null ||
        overlayLevels.takeProfit != null ||
        (Array.isArray(overlayLevels.tranches) && overlayLevels.tranches.length > 0);
      if (hasAnyOverlay) return overlayLevels;
    }

    if (hasTicketValues) {
      return {
        entry: ticketEntry,
        stopLoss: validSl,
        takeProfit: validTp,
      };
    }

    if (ticketLevelsTouched) {
      return null;
    }

    if (currentSymbolPosition) {
      const posLevels = buildPositionChartLevels({
        symbol: currentSymbolPosition.symbol,
        entryPrice: currentSymbolPosition.avgCost,
        protectiveOrders: activeAccount?.protectiveOrders,
      });
      return {
        entry: posLevels.entry,
        stopLoss: posLevels.stopLoss,
        takeProfit: posLevels.takeProfit,
        tranches: posLevels.tranches,
      };
    }

    return null;
  }, [
    stopLoss,
    takeProfit,
    limitPrice,
    stopPrice,
    orderType,
    quote?.price,
    ticketLevelsTouched,
    overlayLevels,
    currentSymbolPosition,
    activeAccount?.protectiveOrders,
  ]);

  const handleSaveInlineProtection = async (sym: string) => {
    if (!activeAccount || savingInlineProt) return;
    const slTrim = inlineSlVal.trim();
    const tpTrim = inlineTpVal.trim();
    const slNum = slTrim ? Number(slTrim) : null;
    const tpNum = tpTrim ? Number(tpTrim) : null;
    if (slTrim && !(slNum && slNum > 0)) {
      notify('Enter a valid positive Stop Loss or leave blank to remove.', false);
      return;
    }
    if (tpTrim && !(tpNum && tpNum > 0)) {
      notify('Enter a valid positive Take Profit or leave blank to remove.', false);
      return;
    }
    setSavingInlineProt(true);
    try {
      const res = await api.upsertPositionProtection(activeAccount.id, sym, {
        stopLoss: slNum,
        takeProfit: tpNum,
      });
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      }
      setInlineEditSym(null);
      notify(`Updated SL/TP for ${formatDisplaySymbol(sym)}.`, true);
      await loadAccounts(activeAccount.id);
      emitPortfolioChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save SL/TP', false);
    } finally {
      setSavingInlineProt(false);
    }
  };

  const switchSymbol = (nextSym: string) => {
    prefillSymbolRef.current = null;
    setSymbol(nextSym);
    setOverlayLevels(null);
    setTicketLevelsTouched(false);
    setRestoredDraftAt(null);
    setOrderType('market');
    setLimitPrice('');
    setStopPrice('');
    setStopLoss('');
    setTakeProfit('');
    setTrailingStopPct('');
    setNote('');
    setShowNote(false);
    setSizingPreview(null);
    setPreTradeCheck(null);
    setActiveSignalContext(null);
    setUnitsQtyManual(false);
    clearPersistedTicketDraft(activeAccount?.id || selectedAccountId, {
      symbol: nextSym,
      timeframe,
      riskPctInput,
    });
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
    const riskValidation = validateRiskPct(riskPctInput);
    if (!riskValidation.valid || riskValidation.value == null) {
      notify(riskValidation.error || 'Enter a valid Risk % between 0.1 and 10.', false);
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
        riskPct: riskValidation.value,
        accountId: activeAccount?.id,
      });
      setSizingPreview(res);
      if (res.isForex && res.lots != null && res.lots > 0) {
        setLots(fmtInputQty(res.lots, symbol));
      } else if (res.qty > 0) {
        setUnitsQty(fmtInputQty(res.qty, symbol));
        setUnitsQtyManual(true);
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

    // Paper Ticket requires SL/TP on opening orders by default (unless explicit UNPROTECTED override is confirmed).
    if (!isReducing && !unprotectedConfirmed) {
      if (!((sl && sl > 0) || (trail && trail > 0)) || !(tp && tp > 0)) {
        notify(
          allowUnprotected
            ? 'Type UNPROTECTED in the override confirmation box to submit an order without SL and TP.'
            : 'Stop Loss (or Trail %) and Take Profit are required on opening orders, or confirm the paper-only UNPROTECTED override.',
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
      allowUnprotected: riskMode !== 'strict' || unprotectedConfirmed,
    });
  };

  const executeConfirmedOrder = async () => {
    if (!pendingConfirm || submittingOrder) return;
    const req = pendingConfirm;
    setPendingConfirm(null);
    setSubmittingOrder(true);
    try {
      const expiresAt =
        req.type !== 'market' && orderExpiry === '24H'
          ? Date.now() + 24 * 60 * 60_000
          : req.type !== 'market' && orderExpiry === '7D'
            ? Date.now() + 7 * 24 * 60 * 60_000
            : null;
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
        relaxedRisk: riskMode !== 'strict',
        timeInForce: req.type === 'market' ? 'GTC' : orderExpiry === 'GTC' ? 'GTC' : 'GTD',
        expiresAt,
        note: req.noteOverride ?? (note.trim() || undefined),
        signalContext: activeSignalContext ?? null,
      });
      if (res.account) {
        setAccounts((prev) => prev.map((a) => (a.id === res.account!.id ? res.account! : a)));
      }
      if (res.ok !== false) {
        setAllowUnprotected(false);
        setUnprotectedConfirmText('');
        // Expire draft cleanly after order submission so stale levels never persist
        setRestoredDraftAt(null);
        setOrderType('market');
        setStopLoss('');
        setTakeProfit('');
        setLimitPrice('');
        setStopPrice('');
        setTrailingStopPct('');
        setActiveSignalContext(null);
        setTicketLevelsTouched(false);
        clearPersistedTicketDraft(req.accountId, {
          symbol: req.symbol,
          timeframe,
          riskPctInput,
        });
      }
      const warnSuffix =
        res.warnings && res.warnings.length > 0 ? ` · Note: ${res.warnings[0]}` : '';
      notify(
        `${res.message || `${req.side.toUpperCase()} ${formatDisplaySymbol(req.symbol)} submitted on ${req.accountName}.`}${warnSuffix}`,
        res.ok !== false,
      );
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
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 pb-10 space-y-4">
      {/* Top Selection Tab Area for Paper (Charts | Portfolio) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
        <div
          role="tablist"
          aria-label="Paper workspace views"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#121821] border border-white/[0.07]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'charts'}
            onClick={() => onChangeTab('charts')}
            className={`min-h-[36px] px-4 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'charts'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-50'
            }`}
          >
            <ChartIcon className="h-4 w-4" />
            <span>Chart &amp; Trade</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'portfolio'}
            onClick={() => onChangeTab('portfolio')}
            className={`min-h-[36px] px-4 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'portfolio'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-50'
            }`}
          >
            <Wallet className="h-4 w-4" />
            <span>
              Positions
              {accountsLoaded && activeAccount?.positions.length
                ? ` (${activeAccount.positions.length})`
                : ''}
            </span>
          </button>
        </div>

        {!accountsLoaded && !accountsError ? (
          <div className="flex items-center gap-3 text-xs animate-pulse" aria-label="Loading account metrics">
            <div className="h-4 w-24 rounded bg-white/[0.08]" />
            <div className="h-4 w-20 rounded bg-white/[0.06]" />
          </div>
        ) : activeAccount ? (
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
        ) : null}
      </div>

      {accountsError && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200"
        >
          <span>Could not load paper accounts: {accountsError}</span>
          <button
            type="button"
            onClick={() => void loadAccounts(selectedAccountId)}
            className="h-7 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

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
                  <h2 className="text-base sm:text-lg font-semibold text-slate-50" title={symbol}>
                    {formatDisplaySymbol(symbol)}
                  </h2>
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
                levels={effectiveChartLevels}
                loading={barsLoading}
                timeframe={timeframe}
                timeframes={TIMEFRAMES}
                onTimeframeChange={setTimeframe}
                livePrice={quote?.price ?? null}
                changePct={quote?.changePct ?? null}
                quoteAsOf={quote?.asOf ?? null}
                marketOpen={quote?.marketOpen}
                barsSource={barsSource}
              />

              {effectiveChartLevels && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 pt-1">
                  <div className="font-mono-num flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      Levels: Entry{' '}
                      {effectiveChartLevels.entry != null
                        ? fmtPrice(effectiveChartLevels.entry, symbol)
                        : '—'}
                    </span>
                    {effectiveChartLevels.tranches && effectiveChartLevels.tranches.length > 0 ? (
                      effectiveChartLevels.tranches.map((t, ti) => (
                        <span key={`${t.label}-${ti}`}>
                          · {t.label}{' '}
                          <span
                            className={
                              t.kind === 'tp'
                                ? 'text-emerald-400'
                                : t.kind === 'breakeven'
                                  ? 'text-amber-300'
                                  : 'text-rose-400'
                            }
                          >
                            {fmtPrice(t.price, symbol)}
                          </span>
                        </span>
                      ))
                    ) : (
                      <>
                        <span>
                          · SL{' '}
                          <span className="text-rose-400">
                            {effectiveChartLevels.stopLoss != null
                              ? fmtPrice(effectiveChartLevels.stopLoss, symbol)
                              : '—'}
                          </span>
                        </span>
                        <span>
                          · TP{' '}
                          <span className="text-emerald-400">
                            {effectiveChartLevels.takeProfit != null
                              ? fmtPrice(effectiveChartLevels.takeProfit, symbol)
                              : '—'}
                          </span>
                        </span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStopLoss('');
                      setTakeProfit('');
                      setOverlayLevels(null);
                      setTicketLevelsTouched(true);
                    }}
                    className="text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Clear lines
                  </button>
                </div>
              )}
            </div>

            {/* Order Ticket Column — Streamlined with pre-submit inline validation */}
            {(() => {
              const ticketValidation = validateTicketFields({
                accountsLoaded,
                hasAccount: activeAccount != null,
                symbol,
                quote,
                barsLoading,
                orderSide,
                orderType,
                qty: computedQty,
                limitPrice,
                stopPrice,
                stopLoss,
                takeProfit,
                trailingStopPct,
                riskPctInput,
                riskMode,
                unprotectedConfirmed,
                submitting: submittingOrder,
                requireProtection: !unprotectedConfirmed,
              });
              const isReducingCurrentOrder =
                currentSymbolPosition != null &&
                ((currentSymbolPosition.qty > 0 && orderSide === 'sell') ||
                  (currentSymbolPosition.qty < 0 && orderSide === 'buy')) &&
                computedQty <= Math.abs(currentSymbolPosition.qty) + 1e-8;
              const reentryBlockedNow =
                !isReducingCurrentOrder && Boolean(preTradeCheck?.reentryGuard.blocked);
              const buyDisabled =
                !ticketValidation.buyReady ||
                orderSide !== 'buy' ||
                (reentryBlockedNow && orderSide === 'buy');
              const sellDisabled =
                !ticketValidation.sellReady ||
                orderSide !== 'sell' ||
                (reentryBlockedNow && orderSide === 'sell');
              return (
                <div className="lg:col-span-4 rounded-xl bg-[#121821] border border-white/[0.07] p-4 space-y-3.5">
                  {/* Compact Account Header */}
                  <div className="space-y-1.5 pb-3 border-b border-white/[0.06]">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-100 whitespace-nowrap">Place Order</h3>
                      <select
                        aria-label="Target paper account"
                        disabled={!accountsLoaded || accounts.length === 0}
                        value={activeAccount?.id || ''}
                        onChange={(e) => handleSwitchAccount(e.target.value)}
                        className="h-8 px-2.5 rounded-lg bg-[#0B0F15] border border-white/12 text-xs text-slate-100 max-w-[190px]"
                      >
                        {!accountsLoaded ? (
                          <option value="">{accountsError ? 'Account load failed' : 'Loading accounts...'}</option>
                        ) : accounts.length === 0 ? (
                          <option value="">No accounts</option>
                        ) : (
                          accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({fmtMoney(a.equity ?? a.nav)})
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                    {!accountsLoaded && !accountsError ? (
                      <div className="h-3.5 w-36 rounded bg-white/[0.06] animate-pulse" />
                    ) : activeAccount ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                        <span>
                          {activeAccount.name}
                          {(activeAccount.creditBonus ?? 0) > 0 && (
                            <span className="text-sky-300 font-mono-num ml-1.5">
                              +{fmtMoney(activeAccount.creditBonus)} bonus
                            </span>
                          )}
                        </span>
                        <span className="font-mono-num">
                          Free <strong className="text-emerald-300 font-medium">{fmtMoney(activeAccount.freeMargin ?? activeAccount.cash)}</strong>
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {restoredDraftAt != null && (
                    <div
                      role="status"
                      className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-200"
                    >
                      <span className="min-w-0">
                        Restored draft from{' '}
                        <strong className="font-mono-num">{fmtTimestamp(restoredDraftAt)}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={handleClearDraft}
                        className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 font-semibold text-[11px] shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  {quote?.stale && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-200 flex items-start gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-400" />
                      <span>
                        Stale quote — market orders paused until live quote recovers.
                      </span>
                    </div>
                  )}

                  {quote?.marketOpen === false && (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-400" />
                      <span>
                        Market closed — use Limit or Stop to queue an order for open.
                      </span>
                    </div>
                  )}

                  {/* Direction Selector (Buy / Sell) */}
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0F15] border border-white/[0.07]">
                    <button
                      type="button"
                      onClick={() => setOrderSide('buy')}
                      aria-pressed={orderSide === 'buy'}
                      className={`h-8 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                        orderSide === 'buy'
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      Buy / Long
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrderSide('sell')}
                      aria-pressed={orderSide === 'sell'}
                      className={`h-8 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                        orderSide === 'sell'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      Sell / Short
                    </button>
                  </div>

                  {/* Order Type Selector */}
                  <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-[#0B0F15] border border-white/[0.07]">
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
                        onClick={() => {
                          setOrderType(t.id);
                          setRestoredDraftAt(null);
                          setTicketLevelsTouched(true);
                        }}
                        className={`h-8 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                          orderType === t.id ? 'bg-[#1B2432] text-slate-50' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {/* Volume / Quantity */}
                  <div>
                    <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                      <span>{fx ? 'Size (Lots)' : 'Quantity'}</span>
                      <span className="font-mono-num text-slate-400 text-[11px]">
                        {fmtQty(computedQty, symbol)} units
                      </span>
                    </div>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      aria-label={fx ? 'Size (Lots)' : 'Quantity'}
                      aria-invalid={Boolean(ticketValidation.qtyError)}
                      value={fx ? lots : unitsQty}
                      onChange={(e) => {
                        setRestoredDraftAt(null);
                        if (fx) {
                          setLots(e.target.value);
                        } else {
                          setUnitsQty(e.target.value);
                          setUnitsQtyManual(true);
                        }
                      }}
                      onBlur={() => {
                        if (fx) {
                          const n = Number(lots);
                          if (Number.isFinite(n) && n > 0) setLots(fmtInputQty(n, symbol));
                        } else {
                          const n = Number(unitsQty);
                          if (Number.isFinite(n) && n > 0) setUnitsQty(fmtInputQty(n, symbol));
                        }
                      }}
                      className={`w-full h-10 px-3 rounded-lg bg-[#0B0F15] border font-mono-num text-sm text-slate-100 ${
                        ticketValidation.qtyError ? 'border-rose-500/70' : 'border-white/12'
                      }`}
                    />
                    {ticketValidation.qtyError && (
                      <div role="alert" className="text-[11px] text-rose-400 mt-1">
                        {ticketValidation.qtyError}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {(fx ? FX_LOTS : UNIT_PRESETS).map((preset) => {
                        const currentVal = fx ? Number(lots) : Number(unitsQty);
                        const isSelected = currentVal === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setRestoredDraftAt(null);
                              if (fx) {
                                setLots(preset.toFixed(2));
                              } else {
                                setUnitsQty(fmtInputQty(preset, symbol));
                                setUnitsQtyManual(true);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-md font-mono-num text-[11px] border cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                : 'bg-transparent border-white/10 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {fx ? preset.toFixed(2) : preset}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {(orderType === 'stop_market' || orderType === 'stop_limit') && (
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Stop Trigger Price</label>
                      <input
                        type="number"
                        step="any"
                        aria-invalid={Boolean(ticketValidation.stopPriceError)}
                        value={stopPrice}
                        onChange={(e) => {
                          setStopPrice(e.target.value);
                          setRestoredDraftAt(null);
                          setTicketLevelsTouched(true);
                        }}
                        placeholder="Price to trigger order"
                        className={`w-full h-10 px-3 rounded-lg bg-[#0B0F15] border font-mono-num text-sm text-slate-100 ${
                          ticketValidation.stopPriceError ? 'border-rose-500/70' : 'border-white/12'
                        }`}
                      />
                      {ticketValidation.stopPriceError && (
                        <div role="alert" className="text-[11px] text-rose-400 mt-1">
                          {ticketValidation.stopPriceError}
                        </div>
                      )}
                    </div>
                  )}

                  {(orderType === 'limit' || orderType === 'stop_limit') && (
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Limit Price</label>
                      <input
                        type="number"
                        step="any"
                        aria-invalid={Boolean(ticketValidation.limitPriceError)}
                        value={limitPrice}
                        onChange={(e) => {
                          setLimitPrice(e.target.value);
                          setRestoredDraftAt(null);
                          setTicketLevelsTouched(true);
                        }}
                        className={`w-full h-10 px-3 rounded-lg bg-[#0B0F15] border font-mono-num text-sm text-slate-100 ${
                          ticketValidation.limitPriceError ? 'border-rose-500/70' : 'border-white/12'
                        }`}
                      />
                      {ticketValidation.limitPriceError && (
                        <div role="alert" className="text-[11px] text-rose-400 mt-1">
                          {ticketValidation.limitPriceError}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Clean 2-Column Stop Loss & Take Profit with Inline Pre-Submit Warnings */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">
                        Stop Loss {!unprotectedConfirmed ? '*' : ''}
                      </label>
                      <input
                        type="number"
                        step="any"
                        aria-label="Stop Loss"
                        aria-invalid={Boolean(ticketValidation.stopLossError)}
                        value={stopLoss}
                        onChange={(e) => {
                          setStopLoss(e.target.value);
                          setRestoredDraftAt(null);
                          setTicketLevelsTouched(true);
                        }}
                        onBlur={() => {
                          const n = Number(stopLoss);
                          if (stopLoss.trim() && Number.isFinite(n) && n > 0) {
                            setStopLoss(fmtInputPrice(n, symbol));
                          }
                        }}
                        placeholder={orderSide === 'buy' ? '< entry' : '> entry'}
                        className={`w-full h-9 px-2.5 rounded-lg bg-[#0B0F15] border font-mono-num text-xs text-slate-100 ${
                          ticketValidation.stopLossError ? 'border-rose-500/70' : 'border-white/12'
                        }`}
                      />
                      {ticketValidation.stopLossError && (
                        <div role="alert" className="text-[11px] text-rose-400 mt-1 leading-snug">
                          {ticketValidation.stopLossError}
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">
                        Take Profit {!unprotectedConfirmed ? '*' : ''}
                      </label>
                      <input
                        type="number"
                        step="any"
                        aria-label="Take Profit"
                        aria-invalid={Boolean(ticketValidation.takeProfitError)}
                        value={takeProfit}
                        onChange={(e) => {
                          setTakeProfit(e.target.value);
                          setRestoredDraftAt(null);
                          setTicketLevelsTouched(true);
                        }}
                        onBlur={() => {
                          const n = Number(takeProfit);
                          if (takeProfit.trim() && Number.isFinite(n) && n > 0) {
                            setTakeProfit(fmtInputPrice(n, symbol));
                          }
                        }}
                        placeholder={orderSide === 'buy' ? '> entry' : '< entry'}
                        className={`w-full h-9 px-2.5 rounded-lg bg-[#0B0F15] border font-mono-num text-xs text-slate-100 ${
                          ticketValidation.takeProfitError ? 'border-rose-500/70' : 'border-white/12'
                        }`}
                      />
                      {ticketValidation.takeProfitError && (
                        <div role="alert" className="text-[11px] text-rose-400 mt-1 leading-snug">
                          {ticketValidation.takeProfitError}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Primary Buy / Sell Action Buttons */}
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={sellDisabled}
                        onClick={() => requestOrderConfirm('sell')}
                        className="h-12 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm cursor-pointer flex flex-col items-center justify-center leading-tight transition-colors"
                      >
                        <span>Sell</span>
                        {mt5QuoteInfo && (
                          <span className="font-mono-num text-[11px] font-normal text-rose-100">
                            {fmtPrice(mt5QuoteInfo.bid, symbol)}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={buyDisabled}
                        onClick={() => requestOrderConfirm('buy')}
                        className="h-12 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-semibold text-sm cursor-pointer flex flex-col items-center justify-center leading-tight transition-colors"
                      >
                        <span>Buy</span>
                        {mt5QuoteInfo && (
                          <span className="font-mono-num text-[11px] font-normal text-slate-900">
                            {fmtPrice(mt5QuoteInfo.ask, symbol)}
                          </span>
                        )}
                      </button>
                    </div>
                    {mt5QuoteInfo && (
                      <div className="space-y-0.5 text-[11px] font-mono-num text-slate-400 px-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span>
                            Margin{' '}
                            {mt5QuoteInfo.conversionExact
                              ? fmtMoney(mt5QuoteInfo.reqMarginUsd)
                              : '—'}{' '}
                            ({mt5QuoteInfo.leverageSourceLabel})
                          </span>
                          <span>
                            Spread {mt5QuoteInfo.spreadBps.toFixed(1)}bp · Fee{' '}
                            {mt5QuoteInfo.conversionExact ? fmtMoney(mt5QuoteInfo.estFeeUsd) : '—'}
                          </span>
                        </div>
                        {fx && (
                          <div className="text-[10px] text-slate-500">
                            FX Rate: {mt5QuoteInfo.conversionRateLabel}
                          </div>
                        )}
                      </div>
                    )}
                    {!ticketValidation.ready && ticketValidation.reason && (
                      <div className="text-[11px] text-amber-300/90 text-center">
                        {ticketValidation.reason}
                      </div>
                    )}
                    {reentryBlockedNow && preTradeCheck?.reentryGuard.reason && (
                      <div
                        role="alert"
                        className="rounded-lg bg-rose-500/12 border border-rose-500/40 px-2.5 py-2 text-[11px] text-rose-200 leading-snug"
                      >
                        <strong>Re-entry Blocked:</strong> {preTradeCheck.reentryGuard.reason}
                      </div>
                    )}
                    {!isReducingCurrentOrder && preTradeCheck?.correlation.hasOverlap && preTradeCheck.correlation.warning && (
                      <div className="rounded-lg bg-amber-500/12 border border-amber-500/35 px-2.5 py-2 text-[11px] text-amber-200 leading-snug space-y-1">
                        <div>
                          <strong>Correlation Warning:</strong> {preTradeCheck.correlation.warning}
                        </div>
                        {preTradeCheck.correlation.groups.map((g) => (
                          <div key={`${g.currency}-${g.direction}`} className="font-mono-num text-[10px] text-amber-300">
                            {g.label}: combined risk {fmtMoney(g.combinedRiskUsd)} ({g.combinedRiskPct.toFixed(2)}% of equity)
                          </div>
                        ))}
                      </div>
                    )}
                    {!isReducingCurrentOrder && preTradeCheck?.highRiskWarning && (
                      <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-200 leading-snug">
                        {preTradeCheck.highRiskWarning}
                      </div>
                    )}
                  </div>

              {/* Collapsible: Position Sizer, Trailing Stop & Note */}
              <div className="pt-2 border-t border-white/[0.06] space-y-2">
                <button
                  type="button"
                  onClick={() => setShowTicketAdvanced((v) => !v)}
                  className="w-full flex items-center justify-between text-xs text-slate-400 hover:text-slate-200 cursor-pointer py-1"
                >
                  <span className="flex items-center gap-1.5">
                    <Scale className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Auto-Size ({riskPctInput}% risk), Trailing &amp; Note</span>
                  </span>
                  {showTicketAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>

                {showTicketAdvanced && (
                  <div className="space-y-3 pt-1">
                    {(() => {
                      const riskValidation = validateRiskPct(riskPctInput);
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs text-slate-400">
                              <span>Risk %</span>
                              <input
                                type="number"
                                step="any"
                                min="0.1"
                                max="10"
                                aria-label="Risk percentage per trade"
                                aria-invalid={!riskValidation.valid}
                                value={riskPctInput}
                                onChange={(e) => setRiskPctInput(e.target.value)}
                                className={`w-16 h-8 px-2 rounded-md bg-[#0B0F15] border font-mono-num text-xs text-slate-100 ${
                                  riskValidation.valid ? 'border-white/12' : 'border-rose-500/60 text-rose-200'
                                }`}
                              />
                            </div>
                            <button
                              type="button"
                              disabled={sizingBusy || !riskValidation.valid}
                              onClick={() => void handleAutoSize()}
                              className="h-8 px-3 rounded-md bg-emerald-500/15 border border-emerald-500/35 disabled:opacity-50 text-emerald-300 text-xs font-medium cursor-pointer"
                            >
                              {sizingBusy ? 'Sizing...' : 'Auto-Size'}
                            </button>
                          </div>
                          {!riskValidation.valid && riskValidation.error && (
                            <div className="text-[11px] text-rose-400">{riskValidation.error}</div>
                          )}
                          {riskValidation.valid && riskValidation.value != null && riskValidation.value > 2 && (
                            <div className="text-[11px] text-amber-300">
                              Small-account caution: {riskValidation.value.toFixed(2)}% risk exceeds the 2.0% threshold (default 1.0%).
                            </div>
                          )}
                          {sizingPreview && (
                            <div className="text-[11px] text-slate-400 font-mono-num space-y-0.5 pt-1 border-t border-white/[0.06]">
                              <div className="flex justify-between">
                                <span>Risk / Margin:</span>
                                <span className="text-slate-200">
                                  {fmtMoney(sizingPreview.riskAmountUsd)} / {fmtMoney(sizingPreview.marginRequiredUsd)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>Notional / Leverage:</span>
                                <span className="text-slate-300">
                                  {fmtMoney(sizingPreview.notionalUsd)} ({sizingPreview.leverageSourceLabel ?? `1:${sizingPreview.marginLeverage ?? effectiveBroker?.fxLeverage ?? 500}`})
                                </span>
                              </div>
                              {sizingPreview.conversionRateLabel && (
                                <div className="text-[10px] text-slate-500">
                                  Conv: {sizingPreview.conversionRateLabel}
                                </div>
                              )}
                              {sizingPreview.rrRatio != null && (
                                <div className="flex justify-between">
                                  <span>Reward : Risk:</span>
                                  <span className="text-emerald-400">{sizingPreview.rrRatio.toFixed(2)}R</span>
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
                      );
                    })()}

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Trailing Stop %</label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={trailingStopPct}
                          onChange={(e) => setTrailingStopPct(e.target.value)}
                          placeholder="e.g. 1.5"
                          className="w-full h-8 px-2.5 rounded-md bg-[#0B0F15] border border-white/12 font-mono-num text-xs text-slate-100"
                        />
                      </div>
                      {orderType !== 'market' && (
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Order Expiry</label>
                          <div className="grid grid-cols-3 gap-1">
                            {(['GTC', '24H', '7D'] as const).map((tif) => (
                              <button
                                key={tif}
                                type="button"
                                onClick={() => setOrderExpiry(tif)}
                                className={`h-8 rounded-md border font-mono-num text-[11px] cursor-pointer ${
                                  orderExpiry === tif
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                    : 'bg-[#0B0F15] border-white/10 text-slate-400'
                                }`}
                              >
                                {tif}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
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
                        <span>Allow order without SL/TP (paper override)</span>
                      </label>
                      {allowUnprotected && (
                        <input
                          value={unprotectedConfirmText}
                          onChange={(e) => setUnprotectedConfirmText(e.target.value)}
                          placeholder="Type UNPROTECTED to confirm"
                          className="w-full h-8 px-2.5 rounded-md bg-[#0B0F15] border border-amber-500/40 font-mono-num text-xs text-amber-100 placeholder:text-slate-600"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Trade Note</label>
                      <input
                        value={note}
                        onChange={(e) => {
                          setNote(e.target.value);
                          setShowNote(true);
                        }}
                        placeholder="Why are you taking this trade?"
                        className="w-full h-8 px-2.5 rounded-md bg-[#0B0F15] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
                      />
                    </div>
                  </div>
                )}

                {/* Collapsible: Broker Simulation Profile */}
                {brokerProfiles.length > 0 && (
                  <div className="pt-1 border-t border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => setShowBrokerOptions((v) => !v)}
                      className="w-full flex items-center justify-between text-xs text-slate-400 hover:text-slate-200 cursor-pointer py-1"
                    >
                      <span className="truncate">
                        Broker: <strong className="text-slate-200 font-medium">{effectiveBroker?.name || 'Default'}</strong>
                        {effectiveBroker ? ` · 1:${effectiveBroker.fxLeverage}` : ''}
                      </span>
                      {showBrokerOptions ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                    {showBrokerOptions && (
                      <div className="pt-2 space-y-2">
                        <select
                          aria-label="Broker simulation profile"
                          disabled={switchingBroker}
                          value={effectiveBroker?.id || ''}
                          onChange={(e) => void handleSelectBroker(e.target.value)}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F15] border border-white/12 text-xs text-slate-100"
                        >
                          {brokerProfiles.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                              {b.depositBonusPct > 0 ? ` (+${b.depositBonusPct}% Bonus)` : ''}
                            </option>
                          ))}
                        </select>
                        {effectiveBroker && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num text-slate-400">
                            <span>
                              Comm:{' '}
                              <strong className="text-slate-200">
                                {effectiveBroker.commissionPerLotPerSideUsd > 0
                                  ? `$${(effectiveBroker.commissionPerLotPerSideUsd * 2).toFixed(0)}/lot`
                                  : effectiveBroker.feeBps > 0
                                    ? `${effectiveBroker.feeBps} bps`
                                    : '$0'}
                              </strong>
                            </span>
                            <span>
                              Stop-Out: <strong className="text-slate-200">{effectiveBroker.stopOutPct}%</strong>
                            </span>
                            {effectiveBroker.depositBonusPct > 0 && (
                              <span className="text-emerald-300">+{effectiveBroker.depositBonusPct}% Bonus</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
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
              );
            })()}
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
                disabled={!accountsLoaded || accounts.length === 0}
                value={activeAccount?.id || ''}
                onChange={(e) => handleSwitchAccount(e.target.value)}
                className="h-10 px-3 rounded-lg bg-[#11161D] border border-white/12 text-xs text-slate-100"
              >
                {!accountsLoaded ? (
                  <option value="">Loading accounts...</option>
                ) : accounts.length === 0 ? (
                  <option value="">No paper accounts</option>
                ) : (
                  accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({fmtMoney(a.nav)} · start {fmtMoney(a.startingCash)})
                    </option>
                  ))
                )}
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

          {brokerProfiles.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs font-semibold text-slate-200">Broker Profile</span>
                <select
                  aria-label="Portfolio broker profile"
                  disabled={switchingBroker}
                  value={effectiveBroker?.id || ''}
                  onChange={(e) => void handleSelectBroker(e.target.value)}
                  className="h-8 px-2.5 rounded-lg bg-[#0A0D12] border border-emerald-500/35 text-xs text-slate-100"
                >
                  {brokerProfiles.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                      {b.depositBonusPct > 0 ? ` (+${b.depositBonusPct}% Bonus)` : ''}
                    </option>
                  ))}
                </select>
              </div>
              {effectiveBroker && (
                <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-num text-slate-400">
                  <span>
                    Leverage <strong className="text-slate-100">1:{effectiveBroker.fxLeverage}</strong>
                  </span>
                  <span>
                    Comm{' '}
                    <strong className="text-slate-100">
                      {effectiveBroker.commissionPerLotPerSideUsd > 0
                        ? `$${(effectiveBroker.commissionPerLotPerSideUsd * 2).toFixed(0)}/lot`
                        : effectiveBroker.feeBps > 0
                          ? `${effectiveBroker.feeBps} bps`
                          : '$0'}
                    </strong>
                  </span>
                  <span>
                    FX Spd <strong className="text-slate-100">{effectiveBroker.spreadBps.forex}bp</strong>
                  </span>
                  <span>
                    Bonus{' '}
                    <strong className={effectiveBroker.depositBonusPct > 0 ? 'text-sky-300' : 'text-slate-300'}>
                      +{effectiveBroker.depositBonusPct}%
                    </strong>
                  </span>
                  <span>
                    Stop-Out <strong className="text-slate-100">{effectiveBroker.stopOutPct}%</strong>
                  </span>
                </div>
              )}
            </div>
          )}

          {activeAccount && (
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Balance</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {fmtMoney(activeAccount.balance ?? activeAccount.cash)}
                </div>
                <div className="text-[10px] font-mono-num text-slate-500 mt-0.5">
                  Realized {fmtMoney(activeAccount.realizedPnl)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Credit (Bonus)</div>
                <div className="font-mono-num text-base font-semibold text-sky-300 mt-1">
                  {fmtMoney(activeAccount.creditBonus ?? 0)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {effectiveBroker?.brand || 'Broker'} · +{effectiveBroker?.depositBonusPct ?? 0}%
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Equity</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {fmtMoney(activeAccount.equity ?? activeAccount.nav)}
                </div>
                <div
                  className={`text-[10px] font-mono-num mt-0.5 ${
                    activeAccount.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtPct(activeAccount.totalPnlPct)} net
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
                {(activeAccount.openEntryFeesUsd ?? 0) > 0 && (
                  <div className="text-[10px] font-mono-num text-slate-500 mt-0.5">
                    Entry fees: -{fmtMoney(activeAccount.openEntryFeesUsd)}
                  </div>
                )}
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Free Margin</div>
                <div className="font-mono-num text-base font-semibold text-emerald-300 mt-1">
                  {fmtMoney(activeAccount.freeMargin ?? activeAccount.cash)}
                </div>
                <div className="text-[10px] font-mono-num text-slate-500 mt-0.5">
                  Used {fmtMoney(activeAccount.marginUsed ?? 0)}
                </div>
              </div>
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-xs text-slate-400">Margin Level</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {activeAccount.marginLevelPct != null ? `${activeAccount.marginLevelPct.toFixed(0)}%` : '—'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  MC {effectiveBroker?.marginCallPct ?? 100}% · SO {effectiveBroker?.stopOutPct ?? 50}%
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
              { id: 'positions', label: `Positions (${accountsLoaded ? (activeAccount?.positions.length ?? 0) : '…'})` },
              { id: 'protective', label: `SL/TP Triggers (${accountsLoaded ? protectiveOrders.length : '…'})` },
              { id: 'pending', label: `Pending Orders (${ordersLoaded ? pendingOrders.length : '…'})` },
              { id: 'history', label: `Order History (${ordersLoaded ? historyOrders.length : '…'})` },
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
              !accountsLoaded && !accountsError ? (
                <div className="p-6 space-y-3 animate-pulse" aria-label="Loading open positions">
                  {[0, 1].map((i) => (
                    <div key={i} className="flex items-center justify-between gap-3">
                      <div className="h-4 w-36 rounded bg-white/[0.08]" />
                      <div className="h-4 w-24 rounded bg-white/[0.06]" />
                    </div>
                  ))}
                </div>
              ) : accountsError && !accountsLoaded ? (
                <div className="p-8 text-center space-y-2.5">
                  <p className="text-sm font-medium text-rose-300">Could not load positions</p>
                  <p className="text-xs text-slate-400">{accountsError}</p>
                  <button
                    type="button"
                    onClick={() => void loadAccounts(selectedAccountId)}
                    className="h-8 px-3.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : !activeAccount?.positions.length ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-200">
                    No open positions{activeAccount ? ` in ${activeAccount.name}` : ''}
                  </p>
                  <p className="text-xs text-slate-500">
                    Switch to Charts &amp; Ticket above to inspect a symbol and place a paper trade.
                  </p>
                </div>
              ) : (
                <>
                  {/* Mobile Position Cards — SL & TP shown & editable directly on the card */}
                  <div className="sm:hidden divide-y divide-white/6">
                    {activeAccount.positions.map((p) => {
                      const isBuy = p.qty > 0;
                      const prot = getPositionProtection(p.symbol);
                      const isEditingHere = inlineEditSym === p.symbol;
                      const recon = checkPositionReconciliationUi(p);
                      return (
                        <div key={p.symbol} className="p-3.5 space-y-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-100" title={p.symbol}>
                                {formatDisplaySymbol(p.symbol)}
                              </span>
                              <span className={isBuy ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                                {isBuy ? 'BUY' : 'SELL'}
                              </span>
                              <span className="font-mono-num text-slate-400">
                                {isFxSymbol(p.symbol)
                                  ? `${(Math.abs(p.qty) / 100_000).toFixed(2)} lot`
                                  : fmtQty(Math.abs(p.qty), p.symbol)}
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

                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px] text-slate-400">
                            <span>
                              {fmtPrice(p.avgCost, p.symbol)} →{' '}
                              <strong className="text-slate-100">{fmtPrice(p.lastPrice, p.symbol)}</strong>
                              {recon.entryPriceModified && (
                                <span className="ml-1.5 text-amber-300 font-sans">
                                  (Edited from {fmtPrice(recon.originalAvgPrice, p.symbol)})
                                </span>
                              )}
                            </span>
                            {recon.ok ? (
                              <span
                                className="text-emerald-400/90 font-sans font-medium"
                                title={`Verified: formula ${fmtMoney(recon.expectedUnrealizedPnl)} matches shown ${fmtMoney(recon.reportedUnrealizedPnl)}`}
                              >
                                Reconciled ✓
                              </span>
                            ) : (
                              <span className="text-rose-400 font-sans font-semibold" title={recon.message ?? ''}>
                                P/L Mismatch (exp {fmtMoney(recon.expectedUnrealizedPnl)} vs shown {fmtMoney(recon.reportedUnrealizedPnl)})
                              </span>
                            )}
                          </div>

                          {/* Inline SL & TP directly on position card */}
                          <div className="rounded-lg bg-[#0A0D12] border border-white/8 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px]">
                            <div className="flex items-center gap-3 flex-wrap">
                              <span>
                                <span className="text-slate-500">SL: </span>
                                <span className={prot.sl ? 'text-rose-400 font-semibold' : 'text-slate-500'}>
                                  {prot.sl
                                    ? `${fmtPrice(prot.sl.triggerPrice, p.symbol)}${prot.sl.kind === 'trailing_stop' ? ' (Trail)' : ''}`
                                    : 'Not set'}
                                </span>
                              </span>
                              <span>
                                <span className="text-slate-500">TP: </span>
                                <span className={prot.tp ? 'text-emerald-400 font-semibold' : 'text-slate-500'}>
                                  {prot.tp ? fmtPrice(prot.tp.triggerPrice, p.symbol) : 'Not set'}
                                </span>
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditingHere) {
                                  setInlineEditSym(null);
                                } else {
                                  setInlineEditSym(p.symbol);
                                  setInlineSlVal(prot.sl ? String(prot.sl.triggerPrice) : '');
                                  setInlineTpVal(prot.tp ? String(prot.tp.triggerPrice) : '');
                                }
                              }}
                              className="px-2 py-0.5 rounded bg-[#171E27] text-slate-200 hover:text-emerald-300 font-sans text-[11px] cursor-pointer"
                            >
                              {isEditingHere ? 'Cancel' : prot.sl || prot.tp ? 'Edit SL/TP' : 'Set SL/TP'}
                            </button>
                          </div>

                          {isEditingHere && (
                            <div className="rounded-lg bg-[#0A0D12] border border-emerald-500/30 p-2.5 space-y-2">
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10px] text-rose-300 mb-0.5">Stop Loss</label>
                                  <input
                                    type="number"
                                    step="any"
                                    value={inlineSlVal}
                                    onChange={(e) => setInlineSlVal(e.target.value)}
                                    placeholder={isBuy ? '< current' : '> current'}
                                    className="w-full h-8 px-2 rounded bg-[#11161D] border border-white/12 font-mono-num text-xs text-slate-100"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] text-emerald-300 mb-0.5">Take Profit</label>
                                  <input
                                    type="number"
                                    step="any"
                                    value={inlineTpVal}
                                    onChange={(e) => setInlineTpVal(e.target.value)}
                                    placeholder={isBuy ? '> current' : '< current'}
                                    className="w-full h-8 px-2 rounded bg-[#11161D] border border-white/12 font-mono-num text-xs text-slate-100"
                                  />
                                </div>
                              </div>
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={savingInlineProt}
                                  onClick={() => void handleSaveInlineProtection(p.symbol)}
                                  className="h-8 px-3 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs cursor-pointer"
                                >
                                  {savingInlineProt ? 'Saving...' : 'Save SL/TP'}
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setAuditRepairSym(p.symbol)}
                              className="px-2.5 py-1.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-slate-300 hover:text-amber-300 font-medium cursor-pointer"
                            >
                              Audit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                prefillSymbolRef.current = p.symbol;
                                setSymbol(p.symbol);
                                setNote('');
                                setShowNote(false);
                                setTicketLevelsTouched(false);
                                setOverlayLevels(
                                  buildPositionChartLevels({
                                    symbol: p.symbol,
                                    entryPrice: p.avgCost,
                                    protectiveOrders: activeAccount?.protectiveOrders,
                                  }),
                                );
                                onChangeTab('charts');
                              }}
                              className="px-3 py-1.5 rounded-lg bg-[#171E27] hover:bg-white/10 text-slate-100 font-medium cursor-pointer inline-flex items-center gap-1"
                            >
                              <ChartIcon className="h-3.5 w-3.5 text-sky-400" />
                              <span>Chart</span>
                            </button>
                            <button
                              type="button"
                              disabled={closingSym === p.symbol}
                              onClick={() => void handleClosePosition(p.symbol, p.qty)}
                              className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-medium cursor-pointer"
                            >
                              {closingSym === p.symbol ? '...' : 'Close'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Positions Table — SL & TP shown & editable directly on every row */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/8 text-slate-400">
                        <tr>
                          <th className="py-3 px-4 font-medium">Symbol</th>
                          <th className="py-3 px-3 font-medium">Side / Size</th>
                          <th className="py-3 px-3 font-medium text-right">Entry</th>
                          <th className="py-3 px-3 font-medium text-right">Mark</th>
                          <th className="py-3 px-3 font-medium text-right">SL</th>
                          <th className="py-3 px-3 font-medium text-right">TP</th>
                          <th className="py-3 px-3 font-medium text-right">Floating P&amp;L</th>
                          <th className="py-3 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/6">
                        {activeAccount.positions.map((p) => {
                          const isBuy = p.qty > 0;
                          const prot = getPositionProtection(p.symbol);
                          const isEditingHere = inlineEditSym === p.symbol;
                          const recon = checkPositionReconciliationUi(p);
                          return (
                            <tr key={p.symbol} className="hover:bg-white/[0.02]">
                              <td className="py-3 px-4 font-semibold text-slate-100" title={p.symbol}>
                                {formatDisplaySymbol(p.symbol)}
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
                              <td className="py-3 px-3 font-mono-num text-right text-slate-300">
                                <div>{fmtPrice(p.avgCost, p.symbol)}</div>
                                {recon.entryPriceModified && (
                                  <div
                                    className="text-[10px] font-sans text-amber-300"
                                    title={recon.lastEntryEditReason ?? 'Audited entry edit'}
                                  >
                                    Edited (orig {fmtPrice(recon.originalAvgPrice, p.symbol)})
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right text-slate-100">
                                {fmtPrice(p.lastPrice, p.symbol)}
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right">
                                {isEditingHere ? (
                                  <input
                                    type="number"
                                    step="any"
                                    value={inlineSlVal}
                                    onChange={(e) => setInlineSlVal(e.target.value)}
                                    placeholder="SL"
                                    className="w-24 h-7 px-2 rounded bg-[#0A0D12] border border-rose-500/40 text-xs text-rose-200 text-right"
                                  />
                                ) : prot.sl ? (
                                  <span className="text-rose-400 font-semibold">
                                    {fmtPrice(prot.sl.triggerPrice, p.symbol)}
                                    {prot.sl.kind === 'trailing_stop' ? ' T' : ''}
                                  </span>
                                ) : (
                                  <span className="text-slate-500">—</span>
                                )}
                              </td>
                              <td className="py-3 px-3 font-mono-num text-right">
                                {isEditingHere ? (
                                  <input
                                    type="number"
                                    step="any"
                                    value={inlineTpVal}
                                    onChange={(e) => setInlineTpVal(e.target.value)}
                                    placeholder="TP"
                                    className="w-24 h-7 px-2 rounded bg-[#0A0D12] border border-emerald-500/40 text-xs text-emerald-200 text-right"
                                  />
                                ) : prot.tp ? (
                                  <span className="text-emerald-400 font-semibold">
                                    {fmtPrice(prot.tp.triggerPrice, p.symbol)}
                                  </span>
                                ) : (
                                  <span className="text-slate-500">—</span>
                                )}
                              </td>
                              <td
                                className={`py-3 px-3 font-mono-num text-right font-semibold ${
                                  p.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                <div>
                                  {fmtMoney(p.unrealizedPnl)} ({fmtPct(p.unrealizedPct)})
                                </div>
                                {recon.ok ? (
                                  <div
                                    className="text-[10px] font-sans font-normal text-emerald-400/80"
                                    title={`Verified: formula ${fmtMoney(recon.expectedUnrealizedPnl)} matches shown ${fmtMoney(recon.reportedUnrealizedPnl)}`}
                                  >
                                    Reconciled ✓
                                  </div>
                                ) : (
                                  <div
                                    className="text-[10px] font-sans text-rose-300"
                                    title={recon.message ?? 'Floating P/L mismatch'}
                                  >
                                    P/L Mismatch (exp {fmtMoney(recon.expectedUnrealizedPnl)} vs {fmtMoney(recon.reportedUnrealizedPnl)})
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                                {isEditingHere ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={savingInlineProt}
                                      onClick={() => void handleSaveInlineProtection(p.symbol)}
                                      className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
                                    >
                                      {savingInlineProt ? '...' : 'Save'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setInlineEditSym(null)}
                                      className="px-2 py-1.5 rounded-lg bg-[#171E27] text-slate-300 cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setInlineEditSym(p.symbol);
                                        setInlineSlVal(prot.sl ? fmtInputPrice(prot.sl.triggerPrice, p.symbol) : '');
                                        setInlineTpVal(prot.tp ? fmtInputPrice(prot.tp.triggerPrice, p.symbol) : '');
                                      }}
                                      className="px-2 py-1.5 rounded-lg bg-[#171E27] text-slate-300 hover:text-emerald-300 cursor-pointer"
                                    >
                                      SL/TP
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setAuditRepairSym(p.symbol)}
                                      className="px-2 py-1.5 rounded-lg bg-[#171E27] text-slate-300 hover:text-amber-300 cursor-pointer"
                                      title="Inspect fill evidence, audit log, or apply audited entry-price repair"
                                    >
                                      Audit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        prefillSymbolRef.current = p.symbol;
                                        setSymbol(p.symbol);
                                        setNote('');
                                        setShowNote(false);
                                        setTicketLevelsTouched(false);
                                        setOverlayLevels(
                                          buildPositionChartLevels({
                                            symbol: p.symbol,
                                            entryPrice: p.avgCost,
                                            protectiveOrders: activeAccount?.protectiveOrders,
                                          }),
                                        );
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
                                  </>
                                )}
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
              !accountsLoaded && !accountsError ? (
                <div className="p-6 space-y-3 animate-pulse" aria-label="Loading SL/TP triggers">
                  <div className="h-4 w-44 rounded bg-white/[0.08]" />
                  <div className="h-4 w-32 rounded bg-white/[0.06]" />
                </div>
              ) : accountsError && !accountsLoaded ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-rose-300">Could not load SL/TP triggers: {accountsError}</p>
                  <button
                    type="button"
                    onClick={() => void loadAccounts(selectedAccountId)}
                    className="h-8 px-3 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : protectiveOrders.length === 0 ? (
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
                            <td className="py-2.5 px-4 font-semibold text-slate-100" title={po.symbol}>
                              {formatDisplaySymbol(po.symbol)}
                            </td>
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
                                    onClick={() => setAuditRepairSym(po.symbol)}
                                    className="px-2.5 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-amber-300 cursor-pointer"
                                    title="Inspect fill evidence, triggers, and audit log"
                                  >
                                    Audit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingProtectiveId(po.id);
                                      setEditingTriggerVal(fmtInputPrice(po.triggerPrice, po.symbol));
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
              !ordersLoaded && !accountsError ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Loading pending orders...
                </div>
              ) : accountsError && !ordersLoaded ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-rose-300">Could not load pending orders: {accountsError}</p>
                  <button
                    type="button"
                    onClick={() => void loadAccounts(selectedAccountId)}
                    className="h-8 px-3 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : pendingOrders.length === 0 ? (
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
                        const matchingQuoteConv =
                          o.symbol.toUpperCase() === symbol.toUpperCase()
                            ? activeFxConversion
                            : null;
                        const pendingMetrics =
                          entryRef != null && o.attachedStopLoss != null
                            ? computeOrderMetricsShared({
                                symbol: o.symbol,
                                side: o.side,
                                qty: o.qty,
                                entryPrice: entryRef,
                                stopLoss: o.attachedStopLoss,
                                equity: activeAccount?.equity ?? activeAccount?.nav ?? 0,
                                leverage: isFxSymbol(o.symbol)
                                  ? effectiveBroker?.fxLeverage ?? 500
                                  : 1,
                                fxConversion: matchingQuoteConv,
                              })
                            : null;
                        const plannedRiskUsd = pendingMetrics?.priceRiskUsd ?? null;
                        const plannedRiskPct =
                          plannedRiskUsd != null &&
                          activeAccount &&
                          (activeAccount.equity ?? activeAccount.nav) > 0
                            ? (plannedRiskUsd / (activeAccount.equity ?? activeAccount.nav)) * 100
                            : null;
                        return (
                          <tr key={o.id}>
                            <td className="py-2.5 px-4 font-semibold text-slate-100" title={o.symbol}>
                              <div>{formatDisplaySymbol(o.symbol)}</div>
                              <div className="text-[10px] font-normal font-mono-num text-slate-500">
                                {o.expiresAt
                                  ? `Exp ${fmtTimestamp(o.expiresAt)}`
                                  : o.timeInForce || 'GTC'}
                              </div>
                            </td>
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
            ) : !ordersLoaded && !accountsError ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading order history...</div>
            ) : accountsError && !ordersLoaded ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-xs text-rose-300">Could not load order history: {accountsError}</p>
                <button
                  type="button"
                  onClick={() => void loadAccounts(selectedAccountId)}
                  className="h-8 px-3 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
                >
                  Retry
                </button>
              </div>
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
                        <th className="py-3 px-3 font-medium text-right">Status</th>
                        <th className="py-3 px-4 font-medium text-right">Audit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/6">
                      {historyOrders.slice(0, 40).map((o) => (
                        <tr key={o.id}>
                          <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-400 whitespace-nowrap">
                            {fmtTimestamp(o.filledAt ?? o.createdAt)}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-100" title={o.symbol}>
                            {formatDisplaySymbol(o.symbol)}
                          </td>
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
                          <td className="py-2.5 px-3 text-right text-slate-400 capitalize">{o.status}</td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setAuditRepairSym(o.symbol)}
                              className="px-2 py-1 rounded-lg bg-[#171E27] text-slate-300 hover:text-amber-300 cursor-pointer"
                              title="Inspect underlying fills, SL/TP triggers, and audit log"
                            >
                              Audit
                            </button>
                          </td>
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
              <h3 className="text-sm font-semibold text-slate-100" title={addingProtPos.symbol}>
                Attach SL / TP — {formatDisplaySymbol(addingProtPos.symbol)}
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

      {/* Order Confirmation Modal with Full Risk & Cost Breakdown */}
      {pendingConfirm && (() => {
        const entryEst =
          pendingConfirm.limitPrice ??
          pendingConfirm.stopPrice ??
          (pendingConfirm.side === 'buy' ? mt5QuoteInfo?.ask : mt5QuoteInfo?.bid) ??
          quote?.price ??
          0;
        const equity = activeAccount?.equity ?? activeAccount?.nav ?? 0;
        const confirmFxConv =
          pendingConfirm.symbol.toUpperCase() === symbol.toUpperCase()
            ? activeFxConversion
            : null;
        const breakdown = computeOrderCostBreakdown({
          symbol: pendingConfirm.symbol,
          side: pendingConfirm.side,
          qty: pendingConfirm.qty,
          entryPrice: entryEst,
          stopLoss: pendingConfirm.stopLoss,
          takeProfit: pendingConfirm.takeProfit,
          equity,
          broker: effectiveBroker,
          market: quote?.market,
          fxConversion: confirmFxConv,
        });
        const existingPosForSym = (activeAccount?.positions ?? []).find(
          (p) => p.symbol.toUpperCase() === pendingConfirm.symbol.toUpperCase(),
        );
        const existingQty = existingPosForSym?.qty ?? 0;
        const signedOrderQty =
          pendingConfirm.side === 'buy' ? pendingConfirm.qty : -pendingConfirm.qty;
        const isReducingOrder =
          existingQty !== 0 &&
          Math.abs(existingQty + signedOrderQty) <= Math.abs(existingQty) + 1e-8;
        const existingNotionalUsd = Math.abs(existingPosForSym?.marketValue ?? 0);
        const projectedExposurePct =
          equity > 0 ? ((existingNotionalUsd + breakdown.notionalUsd) / equity) * 100 : 0;
        const maxSymCapPct = riskLimits?.maxSymbolExposurePct ?? 25;
        const exceedsExposureCap = !isReducingOrder && projectedExposurePct > maxSymCapPct + 0.05;
        const strictExposureBlocked = riskMode === 'strict' && exceedsExposureCap;
        const missingFxRateBlocked = isFxSymbol(pendingConfirm.symbol) && !breakdown.conversionExact;
        return (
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
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-slate-400">Account: </span>
                <strong className="text-emerald-300">{pendingConfirm.accountName}</strong>
              </div>
              {effectiveBroker && (
                <span className="text-[11px] font-mono-num text-slate-300">
                  {effectiveBroker.name} · 1:{breakdown.leverage}
                </span>
              )}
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
                    : fmtPrice(entryEst, pendingConfirm.symbol)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Stop Loss</div>
                <div className="text-rose-400">
                  {pendingConfirm.stopLoss != null
                    ? fmtPrice(pendingConfirm.stopLoss, pendingConfirm.symbol)
                    : pendingConfirm.trailingStopPct != null
                      ? `Trail ${pendingConfirm.trailingStopPct}%`
                      : 'Not set'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 font-sans">Take Profit</div>
                <div className="text-emerald-400">
                  {pendingConfirm.takeProfit != null
                    ? fmtPrice(pendingConfirm.takeProfit, pendingConfirm.symbol)
                    : 'Not set'}
                </div>
              </div>
            </div>

            {/* Risk, Margin & Cost Breakdown */}
            <div className="rounded-xl bg-[#0A0D12] border border-white/8 p-3 space-y-1.5 text-xs font-mono-num">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-400 font-sans font-semibold">
                  Risk &amp; Cost Breakdown (USD)
                </span>
                <span className="text-[10px] text-slate-500">{breakdown.conversionRateLabel}</span>
              </div>
              {missingFxRateBlocked ? (
                <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-2.5 py-2 text-[11px] font-sans text-rose-200">
                  {breakdown.conversionReason || 'Live FX conversion rate unavailable — refresh quote before submitting.'}
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-sans">Est. Notional</span>
                    <span className="text-slate-100">
                      {fmtMoney(breakdown.notionalUsd)}
                      {breakdown.notionalPctOfEquity != null
                        ? ` (${breakdown.notionalPctOfEquity.toFixed(1)}% eq.)`
                        : ''}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-sans">Est. Risk ($ / % Equity)</span>
                    <span className={breakdown.riskUsd != null ? 'text-rose-300 font-semibold' : 'text-amber-300'}>
                      {breakdown.riskUsd != null
                        ? `${fmtMoney(breakdown.riskUsd)}${
                            breakdown.riskPctOfEquity != null
                              ? ` (${breakdown.riskPctOfEquity.toFixed(2)}% eq.)`
                              : ''
                          }`
                        : 'Uncapped (no SL)'}
                    </span>
                  </div>
                  {breakdown.priceRiskUsd != null && (
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span className="font-sans">SL Move Risk (excl. spread/fee)</span>
                      <span>{fmtMoney(breakdown.priceRiskUsd)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-sans">
                      Required Margin ({breakdown.leverageSourceLabel})
                    </span>
                    <span className="text-slate-200">{fmtMoney(breakdown.marginUsd)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-sans">Broker Fee</span>
                    <span className="text-slate-200">{fmtMoney(breakdown.estFeeUsd)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-sans">Est. Spread Cost</span>
                    <span className="text-slate-200">{fmtMoney(breakdown.spreadCostUsd)}</span>
                  </div>
                </>
              )}
              {pendingConfirm.type !== 'market' && (
                <div className="flex items-center justify-between border-t border-white/8 pt-1.5">
                  <span className="text-slate-400 font-sans">Time in Force</span>
                  <span className="text-sky-300">{orderExpiry}</span>
                </div>
              )}
            </div>

            {exceedsExposureCap && (
              <div
                className={`rounded-xl px-3 py-2 text-xs font-sans border ${
                  strictExposureBlocked
                    ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                {strictExposureBlocked
                  ? `Hard-blocked (Strict Mode): projected ${formatDisplaySymbol(pendingConfirm.symbol)} exposure is ${projectedExposurePct.toFixed(1)}% of equity vs ${maxSymCapPct}% cap.`
                  : `Advisory only (MT5 Free Mode): projected ${formatDisplaySymbol(pendingConfirm.symbol)} exposure is ${projectedExposurePct.toFixed(1)}% of equity vs ${maxSymCapPct}% advisory cap. Order is still allowed.`}
              </div>
            )}

            {!isReducingOrder && preTradeCheck?.reentryGuard.blocked && (
              <div className="rounded-xl px-3 py-2 text-xs font-sans bg-rose-500/12 border border-rose-500/40 text-rose-200">
                <strong>Same-Day Post-SL Re-entry Blocked:</strong> {preTradeCheck.reentryGuard.reason}
              </div>
            )}

            {!isReducingOrder && preTradeCheck?.correlation.hasOverlap && preTradeCheck.correlation.warning && (
              <div className="rounded-xl px-3 py-2 text-xs font-sans bg-amber-500/12 border border-amber-500/35 text-amber-200 space-y-1">
                <div>
                  <strong>Currency Correlation Warning:</strong> {preTradeCheck.correlation.warning}
                </div>
                {preTradeCheck.correlation.groups.map((g) => (
                  <div key={`${g.currency}-${g.direction}`} className="font-mono-num text-[11px] text-amber-300">
                    {g.label}: combined risk {fmtMoney(g.combinedRiskUsd)} ({g.combinedRiskPct.toFixed(2)}% of equity)
                  </div>
                ))}
              </div>
            )}

            {!isReducingOrder &&
              (preTradeCheck?.highRiskWarning ||
                (breakdown.riskPctOfEquity != null && breakdown.riskPctOfEquity > 2.0)) && (
                <div className="rounded-xl px-3 py-2 text-xs font-sans bg-amber-500/10 border border-amber-500/30 text-amber-200">
                  {preTradeCheck?.highRiskWarning ||
                    `Small-account risk warning: planned risk is ${breakdown.riskPctOfEquity?.toFixed(2)}% of equity (>2.0% threshold; default is 1.0%).`}
                </div>
              )}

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
                disabled={
                  submittingOrder ||
                  strictExposureBlocked ||
                  missingFxRateBlocked ||
                  (!isReducingOrder && Boolean(preTradeCheck?.reentryGuard.blocked))
                }
                onClick={() => void executeConfirmedOrder()}
                className={`h-9 px-4 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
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
        );
      })()}

      {auditRepairSym && activeAccount && (
        <PositionAuditRepairModal
          accountId={activeAccount.id}
          symbol={auditRepairSym}
          onClose={() => setAuditRepairSym(null)}
          onRepaired={async () => {
            await loadAccounts(activeAccount.id);
            emitPortfolioChanged();
          }}
        />
      )}
    </div>
  );
}
