import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, History, ShieldAlert, X } from 'lucide-react';
import { api, fmtMoney, fmtPrice, fmtQty, fmtTimestamp } from '../lib/api';
import { formatDisplaySymbol } from '../lib/ticket';
import type { PaperPosition, PositionEvidenceResponse } from '../lib/types';

export interface UiPositionReconciliation {
  ok: boolean;
  expectedUnrealizedPnl: number | null;
  reportedUnrealizedPnl: number;
  deltaUsd: number | null;
  entryPriceModified: boolean;
  originalAvgPrice: number | null;
  lastEntryEditReason: string | null;
  message: string | null;
}

/**
 * Independent UI floating P/L self-check.
 * Verifies `(lastPrice - avgCost) * signedQty * conversionRate` against the server-reported
 * `unrealizedPnl` AND surfaces any backend reconciliation mismatch or audited entry edit.
 */
export function checkPositionReconciliationUi(p: PaperPosition): UiPositionReconciliation {
  const backend = p.reconciliation;
  const conv =
    p.conversionRate != null && Number.isFinite(p.conversionRate) ? p.conversionRate : null;

  let expected: number | null = backend?.expectedUnrealizedPnl ?? null;
  if (
    expected == null &&
    p.valuationStatus !== 'incomplete' &&
    conv != null &&
    conv > 0 &&
    Number.isFinite(p.lastPrice) &&
    Number.isFinite(p.avgCost) &&
    Number.isFinite(p.qty)
  ) {
    expected = Number(((p.lastPrice - p.avgCost) * p.qty * conv).toFixed(2));
  }

  const reported = Number((p.unrealizedPnl ?? 0).toFixed(2));
  const deltaUsd = expected != null ? Number((reported - expected).toFixed(2)) : null;
  const uiMismatch = deltaUsd != null && Math.abs(deltaUsd) > 0.05;
  const backendMismatch = backend?.ok === false;
  const ok = !uiMismatch && !backendMismatch;

  const message = !ok
    ? `Floating P/L mismatch: reported ${fmtMoney(reported)} vs formula ${fmtMoney(expected)} (Δ ${fmtMoney(deltaUsd)}).`
    : null;

  return {
    ok,
    expectedUnrealizedPnl: expected,
    reportedUnrealizedPnl: reported,
    deltaUsd,
    entryPriceModified: Boolean(backend?.entryPriceModified),
    originalAvgPrice: backend?.originalAvgCost ?? null,
    lastEntryEditReason: backend?.lastEntryEditReason ?? null,
    message,
  };
}

interface Props {
  accountId: string;
  symbol: string;
  onClose: () => void;
  onRepaired: () => Promise<void> | void;
}

export function PositionAuditRepairModal({ accountId, symbol, onClose, onRepaired }: Props) {
  const [evidence, setEvidence] = useState<PositionEvidenceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [newEntryPrice, setNewEntryPrice] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [repairSuccess, setRepairSuccess] = useState('');

  const loadEvidence = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.paperPositionEvidence(accountId, symbol);
      setEvidence(res);
      if (res.position && !newEntryPrice) {
        setNewEntryPrice(String(res.position.avgCost));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load position evidence');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvidence();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, symbol]);

  const handleRepairSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setRepairSuccess('');
    const parsedPrice = Number(newEntryPrice);
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setError('Enter a valid positive entry price.');
      return;
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('An explicit non-empty audit reason is required to edit an entry price.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.repairPaperPositionEntry(accountId, symbol, {
        newEntryPrice: parsedPrice,
        reason: cleanReason,
      });
      const repairedCount = res.repairedOrderIds?.length ?? res.repairedOrders?.length ?? 0;
      setRepairSuccess(
        `Entry price updated to ${fmtPrice(parsedPrice, symbol)} (${repairedCount} fill record(s) audited; original fill price permanently preserved).`,
      );
      setReason('');
      await loadEvidence();
      await onRepaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to repair entry price');
    } finally {
      setSubmitting(false);
    }
  };

  const pos = evidence?.position ?? null;
  const recon = pos ? checkPositionReconciliationUi(pos) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`Position Audit & Entry Repair for ${formatDisplaySymbol(symbol)}`}
    >
      <div className="w-full max-w-3xl rounded-2xl bg-[#11161D] border border-white/12 shadow-2xl overflow-hidden my-auto">
        <div className="px-5 py-4 border-b border-white/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-sky-400 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Position Audit Log &amp; Entry Price Repair · {formatDisplaySymbol(symbol)}
                {evidence?.accountName ? ` (${evidence.accountName})` : ''}
              </h3>
              <p className="text-[11px] text-slate-400">
                Open-position entry prices are write-once at fill. Any correction requires an explicit audit reason and permanently preserves the original fill price.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/10 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto text-xs">
          {loading ? (
            <div className="py-8 text-center text-slate-400">Loading fill evidence and audit trail...</div>
          ) : (
            <>
              {error && (
                <div className="rounded-lg bg-rose-500/12 border border-rose-500/35 px-3 py-2 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {repairSuccess && (
                <div className="rounded-lg bg-emerald-500/12 border border-emerald-500/35 px-3 py-2 text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{repairSuccess}</span>
                </div>
              )}

              {/* Reconciliation Summary */}
              {pos && recon && (
                <div
                  className={`rounded-xl border p-3.5 space-y-2 ${
                    recon.ok
                      ? 'bg-emerald-500/[0.05] border-emerald-500/25'
                      : 'bg-rose-500/[0.08] border-rose-500/40'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-100">
                      {recon.ok ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-rose-400" />
                      )}
                      <span>
                        {recon.ok
                          ? 'Floating P/L Reconciliation: OK'
                          : 'Floating P/L Reconciliation Mismatch Detected'}
                      </span>
                    </div>
                    {recon.entryPriceModified && recon.originalAvgPrice != null && (
                      <span className="font-mono-num text-[11px] text-amber-300">
                        Edited from original fill {fmtPrice(recon.originalAvgPrice, symbol)}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-num text-[11px]">
                    <div>
                      <div className="text-slate-500">Current Entry</div>
                      <div className="text-slate-100">{fmtPrice(pos.avgCost, symbol)}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Current Mark</div>
                      <div className="text-slate-100">{fmtPrice(pos.lastPrice, symbol)}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Reported Floating P/L</div>
                      <div className={pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {fmtMoney(recon.reportedUnrealizedPnl)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Formula Expected P/L</div>
                      <div className="text-slate-200">
                        {recon.expectedUnrealizedPnl != null
                          ? fmtMoney(recon.expectedUnrealizedPnl)
                          : '—'}
                      </div>
                    </div>
                  </div>
                  {recon.message && <div className="text-rose-200 text-[11px]">{recon.message}</div>}
                </div>
              )}

              {!pos && (
                <div className="rounded-xl bg-slate-800/40 border border-white/10 px-3.5 py-2.5 text-[11px] text-slate-300">
                  No currently open position for {formatDisplaySymbol(symbol)} in this account. Showing full historical fills, SL/TP trigger records, and immutable audit trail below (read-only).
                </div>
              )}

              {/* Underlying Orders / Fill Evidence */}
              <div className="rounded-xl bg-[#0D1117] border border-white/8 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-white/8 text-slate-200 font-semibold">
                  Underlying Order &amp; Fill Records ({evidence?.orders.length ?? 0})
                </div>
                {!evidence?.orders.length ? (
                  <div className="p-4 text-slate-500">No orders found for this symbol.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="text-slate-400 border-b border-white/6">
                          <th className="text-left px-3 py-2">Order ID</th>
                          <th className="text-left px-3 py-2">Filled / Created</th>
                          <th className="text-left px-3 py-2">Side · Status</th>
                          <th className="text-right px-3 py-2">Qty</th>
                          <th className="text-right px-3 py-2">Original Fill</th>
                          <th className="text-right px-3 py-2">Current Fill</th>
                          <th className="text-left px-3 py-2">Actor / Source</th>
                          <th className="text-left px-3 py-2">Edit Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono-num">
                        {evidence.orders.map((o) => (
                          <tr key={o.id}>
                            <td className="px-3 py-2 text-slate-400 whitespace-nowrap" title={o.id}>
                              {o.id.slice(0, 8)}
                            </td>
                            <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                              {fmtTimestamp(o.filledAt ?? o.createdAt)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={
                                  o.side === 'buy'
                                    ? 'text-emerald-400 uppercase font-semibold'
                                    : 'text-rose-400 uppercase font-semibold'
                                }
                              >
                                {o.side}
                              </span>{' '}
                              <span className="text-slate-400">{o.status}</span>
                            </td>
                            <td className="px-3 py-2 text-right text-slate-200">
                              {fmtQty(o.filledQty ?? o.qty, o.symbol)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-300">
                              {fmtPrice(o.originalFilledPrice ?? o.filledPrice, o.symbol)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-100">
                              {fmtPrice(o.filledPrice, o.symbol)}
                            </td>
                            <td className="px-3 py-2 text-slate-400 font-sans">
                              {o.actorType ?? 'system'}
                              {o.source ? ` (${o.source})` : ''}
                            </td>
                            <td className="px-3 py-2 text-amber-300 font-sans">
                              {o.entryEditReason ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Protective SL / TP Trigger Records */}
              <div className="rounded-xl bg-[#0D1117] border border-white/8 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-white/8 text-slate-200 font-semibold">
                  Protective SL / TP Triggers ({evidence?.protectiveOrders?.length ?? 0})
                </div>
                {!evidence?.protectiveOrders?.length ? (
                  <div className="p-4 text-slate-500">
                    No protective SL/TP triggers recorded for this symbol.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <thead>
                        <tr className="text-slate-400 border-b border-white/6">
                          <th className="text-left px-3 py-2">Trigger ID</th>
                          <th className="text-left px-3 py-2">Kind · Side</th>
                          <th className="text-right px-3 py-2">Trigger Price</th>
                          <th className="text-right px-3 py-2">Qty</th>
                          <th className="text-left px-3 py-2">Status</th>
                          <th className="text-left px-3 py-2">Triggered / Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono-num">
                        {evidence.protectiveOrders.map((po) => (
                          <tr key={po.id}>
                            <td className="px-3 py-2 text-slate-400 whitespace-nowrap" title={po.id}>
                              {po.id.slice(0, 8)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="uppercase font-semibold text-slate-200">
                                {po.kind.replace('_', ' ')}
                              </span>{' '}
                              <span className="text-slate-400 uppercase">{po.side}</span>
                            </td>
                            <td className="px-3 py-2 text-right text-slate-100">
                              {fmtPrice(po.triggerPrice, po.symbol)}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-200">
                              {fmtQty(po.qty, po.symbol)}
                            </td>
                            <td className="px-3 py-2 capitalize">
                              <span
                                className={
                                  po.status === 'active'
                                    ? 'text-sky-300'
                                    : po.status === 'triggered'
                                      ? 'text-amber-300'
                                      : 'text-slate-500'
                                }
                              >
                                {po.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                              {fmtTimestamp(po.triggeredAt ?? po.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Audited Entry-Price Repair Form */}
              {pos && (
                <form
                  onSubmit={(e) => void handleRepairSubmit(e)}
                  className="rounded-xl bg-[#0D1117] border border-amber-500/30 p-4 space-y-3"
                >
                  <div className="font-semibold text-amber-200">
                    Audited Entry-Price Repair (Preserves Original Fill Price)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Verified Entry Price
                      </label>
                      <input
                        type="number"
                        step="any"
                        required
                        value={newEntryPrice}
                        onChange={(e) => setNewEntryPrice(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg bg-[#11161D] border border-white/12 font-mono-num text-xs text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Audit Reason (Required)
                      </label>
                      <input
                        type="text"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. Restore verified fill price from execution audit"
                        className="w-full h-9 px-2.5 rounded-lg bg-[#11161D] border border-white/12 text-xs text-slate-100"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      {submitting ? 'Saving Repair...' : 'Save Audited Entry Repair'}
                    </button>
                  </div>
                </form>
              )}

              {/* Persistent Paper Audit Log */}
              <div className="rounded-xl bg-[#0D1117] border border-white/8 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-white/8 text-slate-200 font-semibold">
                  Persistent Audit Log ({evidence?.auditLog.length ?? 0})
                </div>
                {!evidence?.auditLog.length ? (
                  <div className="p-4 text-slate-500">
                    No audit log entries recorded for this position yet.
                  </div>
                ) : (
                  <div className="divide-y divide-white/5 max-h-56 overflow-y-auto">
                    {evidence.auditLog.map((entry) => (
                      <div key={entry.id} className="px-3.5 py-2 space-y-0.5 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono-num font-semibold text-sky-300">
                            {entry.action}
                          </span>
                          <span className="font-mono-num text-slate-500">
                            {fmtTimestamp(entry.createdAt)} · {entry.actorType}
                            {entry.actorId ? ` (${entry.actorId})` : ''}
                          </span>
                        </div>
                        {entry.reason && (
                          <div className="text-slate-300">Reason: {entry.reason}</div>
                        )}
                        {(entry.before || entry.after) && (
                          <div className="font-mono-num text-[10px] text-slate-400 break-all">
                            {entry.before ? `Before: ${JSON.stringify(entry.before)}` : ''}
                            {entry.before && entry.after ? ' → ' : ''}
                            {entry.after ? `After: ${JSON.stringify(entry.after)}` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
