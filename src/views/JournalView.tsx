import { useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Download, Edit3, History, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { api, exportCsv, fmtMoney, fmtPrice, fmtQty, fmtRelativeTime, fmtTimestamp } from '../lib/api';
import { subscribePortfolioChanged } from '../lib/events';
import { formatDisplaySymbol } from '../lib/ticket';
import { PositionAuditRepairModal } from '../components/PositionAuditRepairModal';
import type { JournalAnalytics, JournalBucket, JournalEntry } from '../lib/types';

function BucketTable({ title, data }: { title: string; data: Record<string, JournalBucket> }) {
  const rows = Object.entries(data).sort((a, b) => b[1].trades - a[1].trades);
  if (!rows.length) return null;
  return (
    <div className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-2.5">
      <h4 className="text-xs font-semibold text-slate-200">{title}</h4>
      <div className="divide-y divide-white/6 text-xs">
        {rows.slice(0, 8).map(([key, b]) => (
          <div key={key} className="py-1.5 flex items-center justify-between gap-2">
            <span className="text-slate-300 truncate">{key}</span>
            <div className="flex items-center gap-3 font-mono-num shrink-0">
              <span className="text-slate-500">{b.trades}t</span>
              <span className="text-slate-300">{b.winRatePct.toFixed(0)}%</span>
              <span className={b.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {fmtMoney(b.netPnlUsd)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function JournalView() {
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [analytics, setAnalytics] = useState<JournalAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState('');

  // Manual trade form
  const [showAdd, setShowAdd] = useState(false);
  const [symbol, setSymbol] = useState('EURUSD=X');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [qty, setQty] = useState('10000');
  const [entryPrice, setEntryPrice] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [pnlUsd, setPnlUsd] = useState('');
  const [strategyTag, setStrategyTag] = useState('');
  const [emotion, setEmotion] = useState('Calm / Disciplined');
  const [mistakesText, setMistakesText] = useState('');
  const [notes, setNotes] = useState('');

  // Inline edit
  const [editing, setEditing] = useState<JournalEntry | null>(null);
  const [editStrategy, setEditStrategy] = useState('');
  const [editEmotion, setEditEmotion] = useState('');
  const [editMistakes, setEditMistakes] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [auditTarget, setAuditTarget] = useState<{ accountId: string; symbol: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4500);
  };

  // Gemini AI Coach
  const [coachQuestion, setCoachQuestion] = useState('');
  const [coachAnswer, setCoachAnswer] = useState('');
  const [coachGroundedCount, setCoachGroundedCount] = useState<number | null>(null);
  const [coachBusy, setCoachBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listJournal(200);
      setEntries(res.entries || []);
      setAnalytics(res.analytics || null);
      setHasLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load journal');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return subscribePortfolioChanged(() => {
      void load();
    });
  }, []);

  const handleExportCsv = () => {
    const headers = [
      'Symbol',
      'Side',
      'Qty',
      'Entry',
      'Exit',
      'Gross P&L USD',
      'Fees USD',
      'Net P&L USD',
      'R-Multiple',
      'Strategy',
      'Session',
      'Emotion',
      'Mistakes',
      'Notes',
      'Opened At',
      'Closed At',
    ];
    const rows = entries.map((e) => [
      e.symbol,
      e.side.toUpperCase(),
      e.qty,
      e.entryPrice,
      e.exitPrice ?? '',
      e.grossPnlUsd != null ? e.grossPnlUsd.toFixed(2) : '',
      (e.feeUsd ?? e.feesUsd ?? 0).toFixed(2),
      e.pnlUsd != null ? e.pnlUsd.toFixed(2) : '',
      e.rMultiple != null ? e.rMultiple.toFixed(2) : '',
      e.strategyTag || e.setupTag || '',
      e.sessionLabel || e.market || '',
      e.emotion || '',
      (e.mistakes || []).join('; '),
      e.notes || '',
      e.openedAt ? new Date(e.openedAt).toISOString() : '',
      e.closedAt ? new Date(e.closedAt).toISOString() : '',
    ]);
    exportCsv(`vibe-trade-journal-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    flashToast(`Exported ${entries.length} journal ${entries.length === 1 ? 'entry' : 'entries'} to CSV.`);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.createJournalEntry({
        symbol: symbol.trim().toUpperCase(),
        side,
        qty: Number(qty),
        entryPrice: Number(entryPrice),
        exitPrice: exitPrice.trim() ? Number(exitPrice) : null,
        pnlUsd: pnlUsd.trim() ? Number(pnlUsd) : null,
        strategyTag: strategyTag.trim() || undefined,
        emotion: emotion.trim() || undefined,
        mistakes: mistakesText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        notes: notes.trim() || undefined,
      });
      setShowAdd(false);
      setEntryPrice('');
      setExitPrice('');
      setPnlUsd('');
      setNotes('');
      setMistakesText('');
      flashToast('Trade logged to journal.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save trade');
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing || savingEdit) return;
    setSavingEdit(true);
    setError('');
    try {
      await api.updateJournalEntry(editing.id, {
        strategyTag: editStrategy.trim() || null,
        emotion: editEmotion.trim() || null,
        mistakes: editMistakes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        notes: editNotes.trim() || null,
      });
      setEditing(null);
      flashToast('Trade review saved.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAskCoach = async (e: FormEvent) => {
    e.preventDefault();
    setCoachBusy(true);
    try {
      const res = await api.askJournalCoach(coachQuestion.trim() || undefined);
      setCoachAnswer(res.review);
      setCoachGroundedCount(res.groundedTrades);
    } catch (err) {
      setCoachAnswer(err instanceof Error ? err.message : 'Coach analysis unavailable');
    } finally {
      setCoachBusy(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 pb-8 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-slate-50">
            Trade Journal &amp; Performance Analytics
          </h2>
          <p className="text-xs text-slate-400">
            Closed paper trades auto-log here. Annotate psychology, mistakes, and ask the grounded AI coach.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={handleExportCsv}
            className="h-9 px-3 rounded-lg bg-[#171E27] hover:bg-white/10 disabled:opacity-45 border border-white/10 text-slate-200 font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAdd(!showAdd)}
            className="h-9 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{showAdd ? 'Close Form' : 'Log Trade'}</span>
          </button>
        </div>
      </div>

      {toast && (
        <div role="status" className="rounded-xl bg-emerald-500/12 border border-emerald-500/35 px-4 py-2.5 text-xs text-emerald-300">
          {toast}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="h-7 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {showAdd && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-xl bg-[#11161D] border border-white/10 p-4 grid grid-cols-2 sm:grid-cols-4 gap-3"
        >
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Symbol</label>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              required
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Side</label>
            <select
              value={side}
              onChange={(e) => setSide(e.target.value as 'buy' | 'sell')}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            >
              <option value="buy">BUY</option>
              <option value="sell">SELL</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Qty</label>
            <input
              type="number"
              step="any"
              required
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Entry Price</label>
            <input
              type="number"
              step="any"
              required
              value={entryPrice}
              onChange={(e) => setEntryPrice(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Exit Price (optional)</label>
            <input
              type="number"
              step="any"
              value={exitPrice}
              onChange={(e) => setExitPrice(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Net P&amp;L USD (optional)</label>
            <input
              type="number"
              step="any"
              value={pnlUsd}
              onChange={(e) => setPnlUsd(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Strategy Tag</label>
            <input
              value={strategyTag}
              onChange={(e) => setStrategyTag(e.target.value)}
              placeholder="e.g. Pullback, Breakout"
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Emotion</label>
            <select
              value={emotion}
              onChange={(e) => setEmotion(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            >
              <option value="Calm / Disciplined">Calm / Disciplined</option>
              <option value="FOMO">FOMO</option>
              <option value="Revenge">Revenge</option>
              <option value="Hesitant">Hesitant</option>
              <option value="Overconfident">Overconfident</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">Mistakes (comma-separated)</label>
            <input
              value={mistakesText}
              onChange={(e) => setMistakesText(e.target.value)}
              placeholder="e.g. moved_stop, early_exit, oversized"
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <div className="col-span-2 flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-[11px] text-slate-400 mb-1">Notes</label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Execution notes & lessons"
                className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Analytics KPI Strip */}
      {analytics && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Closed Trades', val: `${analytics.closedTrades} (${analytics.wins}W / ${analytics.losses}L)` },
            { label: 'Win Rate', val: `${analytics.winRatePct.toFixed(1)}%` },
            {
              label: 'Net P&L',
              val: fmtMoney(analytics.netPnlUsd),
              tone: analytics.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400',
            },
            {
              label: 'Profit Factor',
              val: analytics.profitFactor != null ? analytics.profitFactor.toFixed(2) : '—',
            },
            {
              label: 'Avg R',
              val: analytics.avgR != null ? `${analytics.avgR >= 0 ? '+' : ''}${analytics.avgR.toFixed(2)}R` : '—',
              sub:
                analytics.avgRSampleCount != null
                  ? `${analytics.avgRSampleCount}/${analytics.closedTrades} with SL`
                  : undefined,
            },
            {
              label: 'Expectancy / Trade',
              val: fmtMoney(analytics.expectancyUsd),
              tone: analytics.expectancyUsd >= 0 ? 'text-emerald-400' : 'text-rose-400',
            },
          ].map((k) => (
            <div key={k.label} className="rounded-xl bg-[#11161D] border border-white/8 p-3.5">
              <div className="text-[11px] text-slate-400">{k.label}</div>
              <div className={`font-mono-num text-sm sm:text-base font-semibold mt-1 ${k.tone || 'text-slate-100'}`}>
                {k.val}
              </div>
              {'sub' in k && k.sub && (
                <div className="text-[10px] text-slate-500 mt-0.5 font-mono-num">{k.sub}</div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* AI Journal Coach */}
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            <span>AI Performance Coach</span>
          </div>
          {coachGroundedCount != null && (
            <span className="text-[11px] text-slate-400 font-mono-num">
              Grounded in {coachGroundedCount} closed trade{coachGroundedCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <form onSubmit={(e) => void handleAskCoach(e)} className="flex flex-wrap gap-2">
          <input
            value={coachQuestion}
            onChange={(e) => setCoachQuestion(e.target.value)}
            placeholder="Ask about your worst leak, best session, or sizing discipline..."
            className="flex-1 min-w-[220px] h-10 px-3.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100 placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={coachBusy}
            className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {coachBusy ? 'Reviewing...' : 'Analyze My Journal'}
          </button>
        </form>
        {coachAnswer && (
          <div className="rounded-xl bg-[#0A0D12] border border-white/8 p-3.5 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
            {coachAnswer}
          </div>
        )}
      </section>

      {/* Breakdown Grid */}
      {analytics && analytics.closedTrades > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <BucketTable title="By Strategy" data={analytics.byStrategy} />
          <BucketTable title="By Session" data={analytics.bySession} />
          <BucketTable title="By Weekday (UTC)" data={analytics.byWeekday} />
          <BucketTable title="By Emotion" data={analytics.byEmotion} />
        </div>
      )}

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="w-full max-w-md rounded-2xl bg-[#11161D] border border-white/12 p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Annotate {editing.symbol} ({editing.side.toUpperCase()})
              </h3>
              <button type="button" onClick={() => setEditing(null)} className="text-slate-400 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Strategy Tag</label>
              <input
                value={editStrategy}
                onChange={(e) => setEditStrategy(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Emotion</label>
              <input
                value={editEmotion}
                onChange={(e) => setEditEmotion(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Mistakes (comma-separated)</label>
              <input
                value={editMistakes}
                onChange={(e) => setEditMistakes(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Notes</label>
              <textarea
                rows={3}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full p-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="h-9 px-3 rounded-lg bg-[#171E27] text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {savingEdit ? 'Saving...' : 'Save Review'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Entries Table */}
      <div className="rounded-xl bg-[#11161D] border border-white/8 overflow-hidden">
        {loading && !hasLoaded ? (
          <div className="p-6 space-y-3 animate-pulse" aria-label="Loading trade journal">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3">
                <div className="h-4 w-32 rounded bg-white/[0.08]" />
                <div className="h-4 w-24 rounded bg-white/[0.06]" />
                <div className="h-4 w-20 rounded bg-white/[0.08]" />
              </div>
            ))}
          </div>
        ) : error && !hasLoaded ? (
          <div className="p-8 text-center space-y-2.5">
            <p className="text-sm font-medium text-rose-300">Could not load trade journal</p>
            <p className="text-xs text-slate-400">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="h-8 px-3.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold text-xs cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <BookOpen className="h-6 w-6 text-slate-600 mx-auto" />
            <p className="text-sm font-medium text-slate-200">No journal entries yet</p>
            <p className="text-xs text-slate-500">
              Close any paper trade or click &ldquo;Log Trade&rdquo; above to start tracking statistics.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/8 text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-medium">Instrument</th>
                  <th className="py-3 px-3 font-medium">Side / Qty</th>
                  <th className="py-3 px-3 font-medium text-right">Entry → Exit</th>
                  <th className="py-3 px-3 font-medium text-right">Gross / Fees</th>
                  <th className="py-3 px-3 font-medium text-right">Net P&amp;L / R</th>
                  <th className="py-3 px-3 font-medium">Tag / Emotion</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-100" title={entry.symbol}>
                        {formatDisplaySymbol(entry.symbol)}
                      </div>
                      <div
                        className="text-[11px] text-slate-500"
                        title={fmtTimestamp(entry.closedAt ?? entry.openedAt)}
                      >
                        {entry.sessionLabel || entry.market} · {fmtRelativeTime(entry.closedAt ?? entry.openedAt)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={entry.side === 'buy' ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {entry.side.toUpperCase()}
                      </span>{' '}
                      <span className="font-mono-num text-slate-300">
                        {fmtQty(entry.qty, entry.symbol)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-right text-slate-300">
                      {fmtPrice(entry.entryPrice, entry.symbol)} →{' '}
                      {entry.exitPrice != null ? fmtPrice(entry.exitPrice, entry.symbol) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-right text-slate-400">
                      {entry.grossPnlUsd != null ? (
                        <>
                          <div className="text-slate-300">Gross {fmtMoney(entry.grossPnlUsd)}</div>
                          <div className="text-[11px] text-slate-500">
                            Fees -{fmtMoney(Math.abs(entry.feeUsd ?? entry.feesUsd ?? 0)).replace(/^[+-]/, '')}
                          </div>
                          {((entry.slippageUsd ?? 0) + (entry.spreadCostUsd ?? 0)) > 0 && (
                            <div
                              className="text-[10px] text-slate-500"
                              title="Included inside execution fill price (not subtracted a second time)"
                            >
                              Slip/Spread {fmtMoney((entry.slippageUsd ?? 0) + (entry.spreadCostUsd ?? 0))} (in fill)
                            </div>
                          )}
                        </>
                      ) : (
                        <span>—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-right">
                      <div
                        className={
                          (entry.pnlUsd ?? 0) >= 0
                            ? 'text-emerald-400 font-semibold'
                            : 'text-rose-400 font-semibold'
                        }
                      >
                        {entry.pnlUsd != null ? fmtMoney(entry.pnlUsd) : 'Open'}
                      </div>
                      {entry.rMultiple != null && (
                        <div className="text-[11px] text-slate-400">
                          {entry.rMultiple >= 0 ? '+' : ''}
                          {entry.rMultiple.toFixed(2)}R
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-300">
                      <div>{entry.strategyTag || entry.setupTag || '—'}</div>
                      <div className="text-[11px] text-slate-500 truncate max-w-[180px]">
                        {[entry.emotion, ...(entry.mistakes || [])].filter(Boolean).join(' · ') || entry.notes || '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right space-x-1 whitespace-nowrap">
                      {entry.accountId && (
                        <button
                          type="button"
                          onClick={() =>
                            setAuditTarget({
                              accountId: entry.accountId!,
                              symbol: entry.symbol,
                            })
                          }
                          aria-label={`Audit ${formatDisplaySymbol(entry.symbol)}`}
                          title="Inspect underlying fills, SL/TP triggers, and immutable audit log"
                          className="px-2 py-1.5 rounded-lg bg-[#171E27] text-slate-300 hover:text-amber-300 inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer align-middle"
                        >
                          <History className="h-3 w-3" />
                          <span>Audit</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(entry);
                          setEditStrategy(entry.strategyTag || '');
                          setEditEmotion(entry.emotion || '');
                          setEditMistakes((entry.mistakes || []).join(', '));
                          setEditNotes(entry.notes || '');
                        }}
                        aria-label="Edit trade note"
                        className="p-1.5 rounded-lg bg-[#171E27] text-slate-300 hover:text-emerald-400 cursor-pointer align-middle"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void api.deleteJournalEntry(entry.id).then(() => {
                            flashToast(
                              'Journal entry removed — permanent audit tombstone preserved in paper audit log.',
                            );
                            return load();
                          })
                        }
                        aria-label="Delete trade"
                        title="Remove from journal list (preserves permanent audit tombstone)"
                        className="p-1.5 rounded-lg bg-[#171E27] text-slate-400 hover:text-rose-400 cursor-pointer align-middle"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {auditTarget && (
        <PositionAuditRepairModal
          accountId={auditTarget.accountId}
          symbol={auditTarget.symbol}
          onClose={() => setAuditTarget(null)}
          onRepaired={() => void load()}
        />
      )}
    </div>
  );
}
