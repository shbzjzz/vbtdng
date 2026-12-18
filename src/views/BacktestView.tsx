import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Play } from 'lucide-react';
import { api, fmtDrawdownPct, fmtMoney, fmtPct, fmtPrice } from '../lib/api';
import type { BacktestRun, BacktestStrategyId } from '../lib/types';
import { SignalEngineBacktestPanel } from '../components/SignalEngineBacktestPanel';

export function BacktestView() {
  const [backtestMode, setBacktestMode] = useState<'signal_engine' | 'technical'>('signal_engine');
  const [symbol, setSymbol] = useState('AAPL');
  const [strategy, setStrategy] = useState<BacktestStrategyId>('sma_cross');
  const [timeframe, setTimeframe] = useState<'15m' | '1h' | '4h' | '1d'>('1d');
  const [days, setDays] = useState(365);
  const [fast, setFast] = useState(20);
  const [slow, setSlow] = useState(50);
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [bbPeriod, setBbPeriod] = useState(20);
  const [bbStd, setBbStd] = useState(2);
  const [allowShorts, setAllowShorts] = useState(false);
  const [stopLossPct, setStopLossPct] = useState('');
  const [takeProfitPct, setTakeProfitPct] = useState('');
  const [trailingStopPct, setTrailingStopPct] = useState('');
  const [initialCapital, setInitialCapital] = useState(10000);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  const [runs, setRuns] = useState<BacktestRun[]>([]);
  const [activeRun, setActiveRun] = useState<BacktestRun | null>(null);

  const loadList = async () => {
    try {
      const res = await api.listBacktests();
      setRuns(res.runs || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  const handleRun = async (e: FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError('');
    try {
      const res = await api.runBacktest({
        symbol: symbol.trim().toUpperCase(),
        strategy,
        timeframe,
        days: Number(days) || 365,
        fast: Number(fast) || 20,
        slow: Number(slow) || 50,
        rsiPeriod: Number(rsiPeriod) || 14,
        bbPeriod: Number(bbPeriod) || 20,
        bbStd: Number(bbStd) || 2,
        allowShorts,
        stopLossPct: stopLossPct ? Number(stopLossPct) : null,
        takeProfitPct: takeProfitPct ? Number(takeProfitPct) : null,
        trailingStopPct: trailingStopPct ? Number(trailingStopPct) : null,
        initialCapital: Number(initialCapital) || 10000,
      });
      setActiveRun(res);
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setRunning(false);
    }
  };

  const result = activeRun?.result ?? null;

  const { equityPath, benchPath } = useMemo(() => {
    const eq = result?.equity ?? [];
    if (eq.length < 2) return { equityPath: '', benchPath: '' };
    const vals = eq.flatMap((p) => (p.benchmark != null ? [p.strategy, p.benchmark] : [p.strategy]));
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(1, max - min);
    const toPath = (pick: (p: (typeof eq)[number]) => number) =>
      eq
        .map((p, idx) => {
          const x = (idx / (eq.length - 1)) * 700;
          const y = 150 - ((pick(p) - min) / span) * 130;
          return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
    return {
      equityPath: toPath((p) => p.strategy),
      benchPath: eq.every((p) => p.benchmark != null) ? toPath((p) => p.benchmark ?? p.strategy) : '',
    };
  }, [result]);

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Backtesting</h1>
          <p className="text-xs text-slate-400">
            Test the live production AI Agent / Signal Engine historically or run generic technical benchmarks.
          </p>
        </div>
        <div className="inline-flex rounded-xl bg-[#11161D] border border-white/10 p-1 text-xs">
          <button
            type="button"
            onClick={() => setBacktestMode('signal_engine')}
            className={`px-3.5 py-2 rounded-lg font-medium transition-colors ${
              backtestMode === 'signal_engine'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            AI Agent / Signal Engine Backtest
          </button>
          <button
            type="button"
            onClick={() => setBacktestMode('technical')}
            className={`px-3.5 py-2 rounded-lg font-medium transition-colors ${
              backtestMode === 'technical'
                ? 'bg-white/10 text-slate-100 border border-white/15'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Technical Strategy Backtest
          </button>
        </div>
      </div>

      {backtestMode === 'signal_engine' ? (
        <SignalEngineBacktestPanel />
      ) : (
        <>
          <form
            onSubmit={(e) => void handleRun(e)}
            className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3"
          >
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Symbol</label>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Strategy</label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as BacktestStrategyId)}
              className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            >
              <option value="sma_cross">SMA Crossover</option>
              <option value="macd_cross">MACD Crossover</option>
              <option value="rsi">RSI Mean Reversion</option>
              <option value="bb_mean_reversion">Bollinger Mean Reversion</option>
              <option value="buy_hold">Buy &amp; Hold</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Timeframe</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as '15m' | '1h' | '4h' | '1d')}
              className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            >
              <option value="15m">15m</option>
              <option value="1h">1h</option>
              <option value="4h">4h</option>
              <option value="1d">1d</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">History Days</label>
            <input
              type="number"
              min={30}
              max={1500}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 font-mono-num"
            />
          </div>
          {strategy === 'sma_cross' ? (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Fast / Slow SMA</label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  value={fast}
                  onChange={(e) => setFast(Number(e.target.value))}
                  className="w-1/2 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
                />
                <input
                  type="number"
                  value={slow}
                  onChange={(e) => setSlow(Number(e.target.value))}
                  className="w-1/2 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
                />
              </div>
            </div>
          ) : strategy === 'rsi' ? (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">RSI Period</label>
              <input
                type="number"
                value={rsiPeriod}
                onChange={(e) => setRsiPeriod(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
              />
            </div>
          ) : strategy === 'bb_mean_reversion' ? (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">BB Period / Std</label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  value={bbPeriod}
                  onChange={(e) => setBbPeriod(Number(e.target.value))}
                  className="w-1/2 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
                />
                <input
                  type="number"
                  step="0.5"
                  value={bbStd}
                  onChange={(e) => setBbStd(Number(e.target.value))}
                  className="w-1/2 h-10 px-2 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Capital ($)</label>
              <input
                type="number"
                value={initialCapital}
                onChange={(e) => setInitialCapital(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={running}
            className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{running ? 'Running...' : 'Run Backtest'}</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2 border-t border-white/6 items-center">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Stop Loss %</label>
            <input
              type="number"
              step="0.25"
              min="0"
              value={stopLossPct}
              onChange={(e) => setStopLossPct(e.target.value)}
              placeholder="e.g. 2"
              className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Take Profit %</label>
            <input
              type="number"
              step="0.25"
              min="0"
              value={takeProfitPct}
              onChange={(e) => setTakeProfitPct(e.target.value)}
              placeholder="e.g. 5"
              className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Trailing Stop %</label>
            <input
              type="number"
              step="0.25"
              min="0"
              value={trailingStopPct}
              onChange={(e) => setTrailingStopPct(e.target.value)}
              placeholder="Optional"
              className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Initial Capital</label>
            <input
              type="number"
              value={initialCapital}
              onChange={(e) => setInitialCapital(Number(e.target.value))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300 pt-4 cursor-pointer">
            <input
              type="checkbox"
              checked={allowShorts}
              onChange={(e) => setAllowShorts(e.target.checked)}
              className="rounded border-white/20"
            />
            <span>Allow short selling</span>
          </label>
        </div>
      </form>

      {error && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {activeRun && result && (
        <div className="space-y-4">
          {result.warnings && result.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Validation &amp; Bias Notices</span>
              </div>
              {result.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'Total Return', val: fmtPct(result.metrics.totalReturnPct) },
              { label: 'Final Equity', val: fmtMoney(result.metrics.finalEquity) },
              { label: 'Max Drawdown', val: fmtDrawdownPct(result.metrics.maxDrawdownPct) },
              {
                label: 'Closed-Trade Win Rate',
                val:
                  result.metrics.winRatePct != null
                    ? `${result.metrics.winRatePct.toFixed(1)}%`
                    : '—',
                sub:
                  result.metrics.openTradeCount && result.metrics.openTradeCount > 0
                    ? `Excludes ${result.metrics.openTradeCount} open position`
                    : undefined,
              },
              ...(result.metrics.openTradeCount && result.metrics.openTradeCount > 0
                ? [
                    {
                      label: 'Win Rate (Incl. Open)',
                      val:
                        result.metrics.winRateInclOpenPct != null
                          ? `${result.metrics.winRateInclOpenPct.toFixed(1)}%`
                          : '—',
                      sub: `${result.metrics.closedTradeCount ?? 0} closed + ${result.metrics.openTradeCount} open`,
                    },
                    {
                      label: 'Open Position P&L',
                      val: fmtMoney(result.metrics.openUnrealizedPnl ?? 0),
                      tone:
                        (result.metrics.openUnrealizedPnl ?? 0) >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400',
                      sub: `${result.metrics.openTradeCount} open at end`,
                    },
                  ]
                : []),
              { label: 'Sharpe', val: result.metrics.sharpe.toFixed(2) },
              {
                label: 'Profit Factor',
                val:
                  result.metrics.profitFactor != null
                    ? result.metrics.profitFactor.toFixed(2)
                    : '—',
              },
              {
                label: 'Trades',
                val: `${result.metrics.closedTradeCount ?? result.metrics.tradeCount ?? 0} closed`,
                sub:
                  result.metrics.openTradeCount && result.metrics.openTradeCount > 0
                    ? `+ ${result.metrics.openTradeCount} open`
                    : undefined,
              },
            ].map((m) => (
              <div key={m.label} className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-[11px] text-slate-400">{m.label}</div>
                <div className={`font-mono-num text-base font-semibold mt-1 ${'tone' in m && m.tone ? m.tone : 'text-slate-100'}`}>
                  {m.val}
                </div>
                {m.sub && (
                  <div className="text-[10px] font-mono-num text-amber-300 mt-0.5">{m.sub}</div>
                )}
              </div>
            ))}
          </div>

          {result.executionModel && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Execution model: <strong className="text-slate-200">{result.executionModel.fillConvention || 'next-bar open'}</strong>
                {result.executionModel.lookAheadFree ? ' · look-ahead free' : ''}
              </span>
              <span className="font-mono-num">
                Fee {result.executionModel.feeBps ?? 0} bps · Slippage {result.executionModel.slippageBps ?? 0} bps · Spread {result.executionModel.spreadBps ?? 0} bps
              </span>
            </div>
          )}

          {equityPath && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-400 mb-2">
                <span>
                  {activeRun.symbol} Equity Curve ({activeRun.strategy} · {activeRun.timeframe || '1d'})
                </span>
                <span className="font-mono-num">
                  Benchmark {fmtPct(result.metrics.benchmarkReturnPct)} · Costs{' '}
                  {fmtMoney((result.metrics.totalFees ?? 0) + (result.metrics.totalSlippageAndSpread ?? 0))}
                </span>
              </div>
              <svg viewBox="0 0 700 160" className="w-full h-36">
                {benchPath && (
                  <path
                    d={benchPath}
                    fill="none"
                    stroke="#64748B"
                    strokeDasharray="4 4"
                    strokeWidth="1.5"
                  />
                )}
                <path d={equityPath} fill="none" stroke="#10B981" strokeWidth="2.2" />
              </svg>
            </div>
          )}

          {/* In-Sample vs Out-of-Sample + Monte Carlo */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {(result.inSample || result.outOfSample) && (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-200">
                  In-Sample (70%) vs Out-of-Sample (30%)
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  {[
                    { title: 'In-Sample', data: result.inSample },
                    { title: 'Out-of-Sample', data: result.outOfSample },
                  ].map(({ title, data }) => (
                    <div
                      key={title}
                      className="rounded-lg bg-[#0A0D12] border border-white/6 p-3 space-y-1"
                    >
                      <div className="font-semibold text-slate-200">{title}</div>
                      {data ? (
                        <div className="font-mono-num text-slate-400 space-y-0.5">
                          <div>Return: {fmtPct(data.totalReturnPct)}</div>
                          <div>Sharpe: {data.sharpe.toFixed(2)}</div>
                          <div>Max DD: {data.maxDrawdownPct.toFixed(2)}%</div>
                          <div>Trades: {data.tradeCount}</div>
                        </div>
                      ) : (
                        <div className="text-slate-500">Insufficient bars</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {result.monteCarlo && (
              <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-200">
                  Monte Carlo Bootstrap ({result.monteCarlo.runs} runs · {result.monteCarlo.tradesSampled} trades)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono-num">
                  <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-2.5">
                    <div className="text-[11px] text-slate-400 font-sans">5th / Median / 95th</div>
                    <div className="text-slate-100 mt-1">
                      {fmtPct(result.monteCarlo.returnP5Pct)} / {fmtPct(result.monteCarlo.returnMedianPct)} /{' '}
                      {fmtPct(result.monteCarlo.returnP95Pct)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-2.5">
                    <div className="text-[11px] text-slate-400 font-sans">P95 Max Drawdown</div>
                    <div className="text-rose-400 mt-1">
                      {fmtDrawdownPct(result.monteCarlo.maxDrawdownP95Pct)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0A0D12] border border-white/6 p-2.5">
                    <div className="text-[11px] text-slate-400 font-sans">Loss Probability</div>
                    <div className="text-slate-100 mt-1">
                      {result.monteCarlo.probabilityOfLossPct.toFixed(1)}%
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {result.walkForward && result.walkForward.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5 overflow-x-auto">
              <div className="text-xs font-semibold text-slate-200">Walk-Forward Rolling Folds</div>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-slate-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Fold</th>
                    <th className="py-2 px-3 font-medium">Test Window</th>
                    <th className="py-2 px-3 font-medium text-right">Return</th>
                    <th className="py-2 px-3 font-medium text-right">Benchmark</th>
                    <th className="py-2 px-3 font-medium text-right">Sharpe</th>
                    <th className="py-2 pl-3 font-medium text-right">Max DD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6 font-mono-num">
                  {result.walkForward.map((f) => (
                    <tr key={f.fold}>
                      <td className="py-2 pr-3 text-slate-300">#{f.fold}</td>
                      <td className="py-2 px-3 text-slate-400">{f.testRange}</td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          f.testReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(f.testReturnPct)}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-400">
                        {fmtPct(f.benchmarkReturnPct)}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-200">{f.sharpe.toFixed(2)}</td>
                      <td className="py-2 pl-3 text-right text-slate-400">
                        {fmtDrawdownPct(f.maxDrawdownPct)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {result.sensitivity && result.sensitivity.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-200">Parameter Sensitivity</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                {result.sensitivity.map((s) => (
                  <div key={s.label} className="rounded-lg bg-[#0A0D12] border border-white/6 p-2.5 text-xs">
                    <div className="text-slate-300 font-medium">{s.label}</div>
                    <div
                      className={`font-mono-num font-semibold mt-0.5 ${
                        s.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(s.totalReturnPct)}
                    </div>
                    <div className="text-[11px] font-mono-num text-slate-500">
                      SR {s.sharpe.toFixed(2)} · {s.tradeCount}t
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.trades && result.trades.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-medium">Side</th>
                    <th className="py-3 px-3 font-medium">Entry Date</th>
                    <th className="py-3 px-3 font-medium">Exit Date</th>
                    <th className="py-3 px-3 font-medium text-right">Entry</th>
                    <th className="py-3 px-3 font-medium text-right">Exit</th>
                    <th className="py-3 px-3 font-medium">Reason</th>
                    <th className="py-3 px-4 font-medium text-right">Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {result.trades.slice(0, 40).map((t, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-4 uppercase font-semibold text-slate-300">
                        {t.side ?? 'long'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-slate-300">{t.entryDate}</td>
                      <td className="py-2.5 px-3 font-mono-num text-slate-300">
                        {t.exitDate || 'Open'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                        {fmtPrice(t.entryPrice, activeRun.symbol)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                        {fmtPrice(t.exitPrice, activeRun.symbol)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400">{t.reason ?? 'signal'}</td>
                      <td
                        className={`py-2.5 px-4 font-mono-num text-right font-semibold ${
                          t.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(t.returnPct)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {runs.length > 0 && (
        <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5">
          <div className="text-xs font-semibold text-slate-200">Recent Backtest Runs</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {runs.slice(0, 9).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setActiveRun(r)}
                className="text-left rounded-lg bg-[#0A0D12] border border-white/8 hover:border-emerald-500/40 px-3 py-2.5 text-xs cursor-pointer"
              >
                <div className="font-medium text-slate-100">
                  {r.symbol} · {r.strategy} ({r.timeframe || '1d'})
                </div>
                <div className="font-mono-num text-slate-400 mt-0.5">
                  Return {fmtPct(r.result?.metrics?.totalReturnPct)} · Trades{' '}
                  {r.result?.metrics?.tradeCount ?? 0}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
