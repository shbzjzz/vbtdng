import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Play } from 'lucide-react';
import { api, fmtMoney, fmtPct, fmtPrice } from '../lib/api';
import type { BacktestRun } from '../lib/types';

export function BacktestView() {
  const [symbol, setSymbol] = useState('AAPL');
  const [strategy, setStrategy] = useState<'sma_cross' | 'rsi' | 'buy_hold'>('sma_cross');
  const [days, setDays] = useState(365);
  const [fast, setFast] = useState(20);
  const [slow, setSlow] = useState(50);
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [initialCapital, setInitialCapital] = useState(100000);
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
        days: Number(days) || 365,
        fast: Number(fast) || 20,
        slow: Number(slow) || 50,
        rsiPeriod: Number(rsiPeriod) || 14,
        initialCapital: Number(initialCapital) || 100000,
      });
      setActiveRun(res);
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setRunning(false);
    }
  };

  const { equityPath, benchPath } = useMemo(() => {
    const eq = activeRun?.equity ?? [];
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
  }, [activeRun]);

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-5">
      <form
        onSubmit={(e) => void handleRun(e)}
        className="rounded-xl bg-[#11161D] border border-white/8 p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end"
      >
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
            onChange={(e) => setStrategy(e.target.value as 'sma_cross' | 'rsi' | 'buy_hold')}
            className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
          >
            <option value="sma_cross">SMA Crossover</option>
            <option value="rsi">RSI Mean Reversion</option>
            <option value="buy_hold">Buy &amp; Hold</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">History Days</label>
          <input
            type="number"
            min={60}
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
        ) : (
          <div className="text-xs text-slate-500 h-10 flex items-center">Benchmark hold</div>
        )}
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Initial Capital</label>
          <input
            type="number"
            value={initialCapital}
            onChange={(e) => setInitialCapital(Number(e.target.value))}
            className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num"
          />
        </div>
        <button
          type="submit"
          disabled={running}
          className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Play className="h-3.5 w-3.5" />
          <span>{running ? 'Running...' : 'Run Backtest'}</span>
        </button>
      </form>

      {error && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {activeRun && activeRun.metrics && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Total Return', val: fmtPct(activeRun.metrics.totalReturnPct) },
              { label: 'Final Equity', val: fmtMoney(activeRun.metrics.finalEquity) },
              { label: 'Max Drawdown', val: fmtPct(activeRun.metrics.maxDrawdownPct) },
              {
                label: 'Win Rate',
                val:
                  activeRun.metrics.winRatePct != null
                    ? `${activeRun.metrics.winRatePct.toFixed(1)}%`
                    : '—',
              },
              {
                label: 'Sharpe',
                val: activeRun.metrics.sharpe != null ? activeRun.metrics.sharpe.toFixed(2) : '—',
              },
              { label: 'Trades', val: String(activeRun.metrics.tradeCount ?? 0) },
            ].map((m) => (
              <div key={m.label} className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
                <div className="text-[11px] text-slate-400">{m.label}</div>
                <div className="font-mono-num text-base font-semibold text-slate-100 mt-1">
                  {m.val}
                </div>
              </div>
            ))}
          </div>

          {equityPath && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400 mb-2">
                <span>
                  {activeRun.symbol} Equity Curve ({activeRun.strategy})
                </span>
                {activeRun.metrics.benchmarkReturnPct != null && (
                  <span className="font-mono-num">
                    Benchmark {fmtPct(activeRun.metrics.benchmarkReturnPct)}
                  </span>
                )}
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

          {activeRun.trades && activeRun.trades.length > 0 && (
            <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/8 text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-medium">Entry Date</th>
                    <th className="py-3 px-3 font-medium">Exit Date</th>
                    <th className="py-3 px-3 font-medium text-right">Entry Price</th>
                    <th className="py-3 px-3 font-medium text-right">Exit Price</th>
                    <th className="py-3 px-4 font-medium text-right">Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {activeRun.trades.slice(0, 30).map((t, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-4 font-mono-num text-slate-300">{t.entryDate}</td>
                      <td className="py-2.5 px-3 font-mono-num text-slate-300">
                        {t.exitDate || 'Open'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                        {fmtPrice(t.entryPrice, activeRun.symbol)}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-right text-slate-200">
                        {fmtPrice(t.exitPrice, activeRun.symbol)}
                      </td>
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
                onClick={() => void api.getBacktest(r.id).then(setActiveRun)}
                className="text-left rounded-lg bg-[#0A0D12] border border-white/8 hover:border-emerald-500/40 px-3 py-2.5 text-xs cursor-pointer"
              >
                <div className="font-medium text-slate-100">{r.title || `${r.symbol} · ${r.strategy}`}</div>
                <div className="font-mono-num text-slate-400 mt-0.5">
                  Return {fmtPct(r.metrics?.totalReturnPct)} · Trades {r.metrics?.tradeCount ?? 0}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
