import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bell, CheckCheck, RefreshCw, Trash2, X } from 'lucide-react';
import { api, fmtPrice, fmtRelativeTime } from '../lib/api';
import { subscribeNotificationsChanged, subscribePortfolioChanged } from '../lib/events';
import { formatDisplaySymbol } from '../lib/ticket';
import type { NotificationItem } from '../lib/types';
import type { TradePrefill } from '../views/AgentView';

interface NotificationsMenuProps {
  onSelectSymbol?: (symbol: string) => void;
  onOpenTrade?: (prefill: TradePrefill) => void;
}

export function NotificationsMenu({ onSelectSymbol, onOpenTrade }: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listNotifications();
      const list = res.notifications || [];
      setItems(list);
      setUnread(typeof res.unread === 'number' ? res.unread : list.filter((n) => !n.read).length);
      setLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load notifications');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 45_000);
    const unsubNotif = subscribeNotificationsChanged(() => void load());
    const unsubPort = subscribePortfolioChanged(() => void load());
    return () => {
      window.clearInterval(id);
      unsubNotif();
      unsubPort();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleBack = (e: Event) => {
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    window.addEventListener('vibe:back', handleBack);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      window.removeEventListener('vibe:back', handleBack);
    };
  }, [open]);

  const handleMarkAll = async () => {
    await api.markNotificationsRead().catch(() => {});
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnread(0);
  };

  const handleMarkOneRead = (id: string) => {
    const target = items.find((n) => n.id === id);
    if (!target || target.read) return;
    void api.markNotificationsRead([id]).catch(() => {});
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnread((prev) => Math.max(0, prev - 1));
  };

  const handleDelete = async (id?: string) => {
    await api.deleteNotification(id).catch(() => {});
    if (!id) {
      setItems([]);
      setUnread(0);
    } else {
      setItems((prev) => {
        const removed = prev.find((n) => n.id === id);
        if (removed && !removed.read) {
          setUnread((u) => Math.max(0, u - 1));
        }
        return prev.filter((n) => n.id !== id);
      });
    }
  };

  // Single atomic unread source for both aria-label and visible badge
  const syncedUnread = loaded ? unread : 0;
  const buttonAriaLabel = !loaded
    ? error
      ? 'Notifications (load error)'
      : 'Notifications (loading)'
    : `Notifications (${syncedUnread} unread)`;

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
        aria-label={buttonAriaLabel}
        aria-expanded={open}
        className="relative min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-[#11161D] border border-white/10 hover:border-white/20 text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
      >
        <Bell className="h-4 w-4 text-slate-300" />
        {loaded && syncedUnread > 0 && (
          <span
            data-unread-count={syncedUnread}
            className="font-mono-num text-[11px] font-semibold text-emerald-400"
          >
            {syncedUnread > 99 ? '99+' : syncedUnread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-3 top-14 sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-96 max-h-[75vh] flex flex-col rounded-2xl bg-[#11161D] border border-white/12 shadow-2xl z-50 overflow-hidden"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/8">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">Notifications</span>
              {loaded && syncedUnread > 0 && (
                <span className="font-mono-num text-xs text-emerald-400">{syncedUnread} new</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {items.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleMarkAll()}
                    title="Mark all as read"
                    className="p-2 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-white/5 cursor-pointer"
                  >
                    <CheckCheck className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    title="Clear all"
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-white/5 cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto scroll-touch divide-y divide-white/6">
            {!loaded && loading ? (
              <div className="p-5 space-y-3 animate-pulse" aria-label="Loading notifications">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="h-3 w-24 rounded bg-white/[0.06]" />
                    <div className="h-4 w-56 rounded bg-white/[0.08]" />
                  </div>
                ))}
              </div>
            ) : error && items.length === 0 ? (
              <div className="p-6 text-center space-y-2.5" role="alert">
                <p className="text-xs font-medium text-rose-300">Could not load notifications</p>
                <p className="text-[11px] text-slate-400">{error}</p>
                <button
                  type="button"
                  onClick={() => void load()}
                  className="h-8 px-3 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm font-medium text-slate-300">No notifications</p>
                <p className="text-xs text-slate-500 mt-1">
                  Signal alerts, protective stop triggers, margin notices, and trade outcomes appear here.
                </p>
              </div>
            ) : (
              items.map((item) => {
                const displayTag = item.symbol
                  ? formatDisplaySymbol(item.symbol)
                  : item.type || item.kind;
                const setup = item.tradeSetup;
                return (
                  <div
                    key={item.id}
                    className={`px-4 py-3 flex items-start justify-between gap-2.5 transition-colors ${
                      item.read ? 'opacity-80' : 'bg-emerald-500/[0.04]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          handleMarkOneRead(item.id);
                          if (item.symbol && onSelectSymbol) {
                            onSelectSymbol(item.symbol);
                            setOpen(false);
                          }
                        }}
                        className="text-left w-full cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                          {!item.read && <span className="text-emerald-400 font-semibold">New</span>}
                          {displayTag && (
                            <span
                              title={item.symbol || undefined}
                              className="font-mono-num font-semibold text-slate-200 uppercase text-[10px]"
                            >
                              {displayTag}
                            </span>
                          )}
                          {item.createdAt != null && (
                            <>
                              <span>·</span>
                              <span>{fmtRelativeTime(item.createdAt)}</span>
                            </>
                          )}
                        </div>
                        <div className="text-sm font-medium text-slate-100 mt-0.5 leading-snug">
                          {item.title}
                        </div>
                        {item.body && (
                          <p className="text-xs text-slate-400 mt-1 line-clamp-2">{item.body}</p>
                        )}
                      </button>

                      {setup && onOpenTrade && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[10px] font-mono-num text-slate-400">
                            <strong className={setup.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}>
                              {setup.side.toUpperCase()}
                            </strong>{' '}
                            {formatDisplaySymbol(setup.symbol)}
                            {setup.entry != null ? ` @ ${fmtPrice(setup.entry, setup.symbol)}` : ''}
                            {setup.stopLoss != null ? ` · SL ${fmtPrice(setup.stopLoss, setup.symbol)}` : ''}
                            {setup.takeProfit != null ? ` · TP ${fmtPrice(setup.takeProfit, setup.symbol)}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              handleMarkOneRead(item.id);
                              onOpenTrade({
                                symbol: setup.symbol,
                                side: setup.side,
                                entry: setup.entry ?? undefined,
                                stopLoss: setup.stopLoss ?? undefined,
                                takeProfit: setup.takeProfit ?? undefined,
                                note: item.title,
                              });
                              setOpen(false);
                            }}
                            className="h-7 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <span>Trade</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDelete(item.id)}
                      aria-label="Delete notification"
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-white/5 shrink-0 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
