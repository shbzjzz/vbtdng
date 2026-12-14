import { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Trash2, X } from 'lucide-react';
import { api, fmtRelativeTime } from '../lib/api';
import { subscribeNotificationsChanged, subscribePortfolioChanged } from '../lib/events';
import type { NotificationItem } from '../lib/types';

interface NotificationsMenuProps {
  onSelectSymbol?: (symbol: string) => void;
}

export function NotificationsMenu({ onSelectSymbol }: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.listNotifications();
      setItems(res.notifications || []);
      setUnread(res.unread || 0);
    } catch {
      // ignore transient network failures
    } finally {
      setLoading(false);
      setLoaded(true);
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

  const handleDelete = async (id?: string) => {
    await api.deleteNotification(id).catch(() => {});
    if (!id) {
      setItems([]);
      setUnread(0);
    } else {
      setItems((prev) => prev.filter((n) => n.id !== id));
      void load();
    }
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
        aria-label={`Notifications (${unread} unread)`}
        className="relative min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-[#11161D] border border-white/10 hover:border-white/20 text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
      >
        <Bell className="h-4 w-4 text-slate-300" />
        {unread > 0 && (
          <span className="font-mono-num text-[11px] font-semibold text-emerald-400">
            {unread > 99 ? '99+' : unread}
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
              {unread > 0 && (
                <span className="font-mono-num text-xs text-emerald-400">{unread} new</span>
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
            {(!loaded || loading) && items.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">Loading alerts...</div>
            ) : items.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm font-medium text-slate-300">No notifications</p>
                <p className="text-xs text-slate-500 mt-1">
                  Signal alerts, protective stop triggers, margin notices, and trade outcomes appear here.
                </p>
              </div>
            ) : (
              items.map((item) => {
                const tag = item.symbol || item.type || item.kind;
                return (
                  <div
                    key={item.id}
                    className={`px-4 py-3 flex items-start justify-between gap-3 transition-colors ${
                      item.read ? 'opacity-80' : 'bg-emerald-500/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (item.symbol && onSelectSymbol) {
                          onSelectSymbol(item.symbol);
                          setOpen(false);
                        }
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        {!item.read && <span className="text-emerald-400 font-semibold">New</span>}
                        {tag && (
                          <span className="font-mono-num font-semibold text-slate-200 uppercase text-[10px]">
                            {tag}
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
