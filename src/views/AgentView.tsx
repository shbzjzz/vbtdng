import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import {
  Brain,
  ChevronDown,
  ChevronRight,
  ImagePlus,
  MessageSquarePlus,
  PanelLeft,
  Pencil,
  Pin,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api, fmtPrice, fmtRelativeTime, fmtTimestamp, streamAgentChat } from '../lib/api';
import { emitNotificationsChanged, emitPortfolioChanged } from '../lib/events';
import { formatDisplaySymbol } from '../lib/ticket';
import type {
  AgentMemory,
  AttachmentAnalysis,
  ChatMessage,
  ChatSession,
  Grade,
  SignalCardData,
  ToolTraceItem,
} from '../lib/types';
import { Pattern5yBadge } from '../components/Pattern5yBadge';

export interface TradePrefillTranche {
  kind: 'sl' | 'tp' | 'trailing_stop' | 'breakeven';
  label: string;
  price: number;
}

export interface TradePrefill {
  symbol: string;
  accountId?: string;
  side?: 'buy' | 'sell';
  entry?: number;
  stopLoss?: number;
  takeProfit?: number;
  tranches?: TradePrefillTranche[];
  note?: string;
  signalContext?: {
    netEdgeR?: number | null;
    pattern5yState?: string | null;
    timeframe?: string | null;
  };
}

interface AgentViewProps {
  activeSessionId: string | null;
  onActiveSessionIdChange: (id: string | null) => void;
  onOpenTrade: (prefill: TradePrefill) => void;
  onOpenDeepSymbol: (symbol: string) => void;
}

const QUICK_PROMPTS = [
  {
    label: "Find today's best setups",
    subtitle: 'Scan Forex, Crypto, Stocks, Gold & Oil',
    prompt:
      'Perform a wide multi-timeframe scan across all markets (Forex, Crypto, US stocks, Gold, Oil, Indices) using sentiment, macro calendar, and price verification, and show all Grade A, B, C, and D setups separately.',
  },
  {
    label: 'Analyze EUR/USD or Gold',
    subtitle: 'Full trend check, news & entry levels',
    prompt:
      'Run a full multi-timeframe deep analysis on EURUSD=X including sentiment, calendar events, and entry window.',
  },
  {
    label: 'Crypto mood & 4h setups',
    subtitle: 'Market sentiment and fresh crypto ideas',
    prompt:
      'Scan crypto 4h signals and check the current Crypto Fear & Greed index and macro headlines.',
  },
  {
    label: 'Check my open positions',
    subtitle: 'Review P&L, stops & risk balance',
    prompt:
      'Review my paper portfolio positions, unrealized P&L, exposure, and suggest exit or risk adjustments.',
  },
];

function gradeTextClass(g: Grade): string {
  if (g === 'A') return 'text-emerald-400';
  if (g === 'B') return 'text-sky-400';
  if (g === 'C') return 'text-amber-400';
  return 'text-orange-400';
}

function renderInlineMarkdown(line: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|https?:\/\/[^\s)]+)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-50">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded bg-[#0A0D12] border border-white/10 font-mono-num text-[12px] text-emerald-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={idx} className="italic text-slate-200">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (/^https?:\/\//.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-emerald-400 underline underline-offset-2 hover:text-emerald-300 break-all"
        >
          {part}
        </a>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedMessage({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const raw = lines[idx];
    const trimmed = raw.trim();

    if (!trimmed) {
      blocks.push(<div key={`sp-${idx}`} className="h-1.5" />);
      idx++;
      continue;
    }

    // Markdown table block
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && idx + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[idx + 1].trim())) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseCells(trimmed);
      idx += 2;
      const bodyRows: string[][] = [];
      while (idx < lines.length && lines[idx].trim().startsWith('|') && lines[idx].trim().endsWith('|')) {
        bodyRows.push(parseCells(lines[idx]));
        idx++;
      }
      blocks.push(
        <div key={`tbl-${idx}`} className="overflow-x-auto rounded-lg border border-white/8 my-1">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0A0D12] border-b border-white/8 text-slate-300">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="py-2 px-2.5 font-semibold whitespace-nowrap">
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="py-1.5 px-2.5 text-slate-200">
                      {renderInlineMarkdown(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const headingMatch = /^\*\*([A-Z0-9\s/&:-]+)\*\*(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <div key={idx} className="pt-2 first:pt-0">
          <span className="text-xs font-bold tracking-wide text-emerald-400">
            {headingMatch[1]}
          </span>
          {headingMatch[2] && (
            <span className="text-slate-200">{renderInlineMarkdown(headingMatch[2])}</span>
          )}
        </div>,
      );
      idx++;
      continue;
    }
    if (/^#{1,4}\s+/.test(trimmed)) {
      blocks.push(
        <h4 key={idx} className="text-xs font-bold tracking-wide text-emerald-400 pt-2">
          {renderInlineMarkdown(trimmed.replace(/^#{1,4}\s+/, ''))}
        </h4>,
      );
      idx++;
      continue;
    }
    if (/^[-•*]\s+/.test(trimmed)) {
      blocks.push(
        <div key={idx} className="flex items-start gap-2 pl-1">
          <span className="text-slate-500 mt-0.5">•</span>
          <div className="flex-1 min-w-0">
            {renderInlineMarkdown(trimmed.replace(/^[-•*]\s+/, ''))}
          </div>
        </div>,
      );
      idx++;
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const m = /^(\d+\.)\s+(.*)$/.exec(trimmed)!;
      blocks.push(
        <div key={idx} className="flex items-start gap-2 pl-1">
          <span className="text-slate-500 font-mono-num text-xs mt-0.5">{m[1]}</span>
          <div className="flex-1 min-w-0">{renderInlineMarkdown(m[2])}</div>
        </div>,
      );
      idx++;
      continue;
    }
    blocks.push(<p key={idx}>{renderInlineMarkdown(raw.trimEnd())}</p>);
    idx++;
  }

  return <div className="space-y-1.5 text-sm leading-relaxed text-slate-200">{blocks}</div>;
}

interface PendingAttachment {
  tempId: string;
  id: string | null;
  name: string;
  preview: string;
  status: 'uploading' | 'ready' | 'error';
  analysis?: AttachmentAnalysis | null;
  error?: string;
}

function formatAttachmentBrief(
  name: string,
  analysis?: AttachmentAnalysis | null,
): { title: string; detail: string } {
  if (!analysis) {
    return { title: name, detail: 'Image ready' };
  }
  const kindRaw = (analysis.kind || 'image').trim();
  const kindLabel = kindRaw.charAt(0).toUpperCase() + kindRaw.slice(1);
  if (analysis.positions && analysis.positions.length > 0) {
    const posParts = analysis.positions.slice(0, 3).map((p) => {
      const qty = p.qtyText ? ` ${p.qtyText}` : p.qty != null ? ` ${p.qty}` : '';
      const pnl = p.pnl != null ? ` (${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(2)})` : '';
      return `${p.symbol}${qty}${pnl}`;
    });
    const more = analysis.positions.length > 3 ? '…' : '';
    return {
      title: `${kindLabel} · ${name}`,
      detail: `${analysis.positions.length} position${analysis.positions.length === 1 ? '' : 's'}: ${posParts.join(', ')}${more}`,
    };
  }
  if (analysis.instrument) {
    const tf = analysis.timeframe ? ` ${analysis.timeframe}` : '';
    const tr = analysis.trend ? ` · ${analysis.trend}` : '';
    return {
      title: `${kindLabel} · ${analysis.instrument}${tf}${tr}`,
      detail: analysis.summary || name,
    };
  }
  return {
    title: `${kindLabel} · ${name}`,
    detail: analysis.summary || 'Image analyzed',
  };
}

async function prepareImageDataUrl(file: File): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });

  const supported = /^data:image\/(?:png|jpeg|webp);base64,/i.test(rawDataUrl);
  if (supported && file.size <= 1_800_000) {
    return rawDataUrl;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image'));
      el.src = objectUrl;
    });
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 800) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 600) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;
    ctx.drawImage(img, 0, 0, w, h);
    const png = canvas.toDataURL('image/png');
    if (png.length < 2_400_000) return png;
    return canvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return rawDataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function parseMetaParts(toolMeta: ChatMessage['toolMeta']): {
  tools: ToolTraceItem[];
  cards: SignalCardData[];
} {
  if (!toolMeta) return { tools: [], cards: [] };
  let parsed: unknown = toolMeta;
  if (typeof toolMeta === 'string') {
    try {
      parsed = JSON.parse(toolMeta);
    } catch {
      return { tools: [], cards: [] };
    }
  }
  const seen = new Set<string>();
  const cards: SignalCardData[] = [];
  const tools: ToolTraceItem[] = [];

  const addCard = (c: SignalCardData) => {
    const key = `${c.symbol}|${c.timeframe}|${c.direction}`;
    if (seen.has(key)) return;
    seen.add(key);
    cards.push(c);
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed as ToolTraceItem[]) {
      tools.push(item);
      if (Array.isArray(item.meta?.signalCards)) {
        item.meta.signalCards.forEach(addCard);
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as { signalCards?: SignalCardData[]; toolTrace?: ToolTraceItem[] };
    if (Array.isArray(obj.toolTrace)) {
      for (const item of obj.toolTrace) {
        if (item?.name) tools.push(item);
      }
    }
    if (Array.isArray(obj.signalCards)) {
      obj.signalCards.forEach(addCard);
    }
  }

  return { tools, cards };
}

export function AgentView({
  activeSessionId,
  onActiveSessionIdChange,
  onOpenTrade,
  onOpenDeepSymbol,
}: AgentViewProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const setActiveSessionId = onActiveSessionIdChange;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveTools, setLiveTools] = useState<Array<{ name: string; summary?: string; done: boolean }>>([]);
  const [errorMsg, setErrorMsg] = useState('');

  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [uploadingImg, setUploadingImg] = useState(false);

  const [showSessionsDrawer, setShowSessionsDrawer] = useState(false);
  const [showMemoryDrawer, setShowMemoryDrawer] = useState(false);
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [memoriesLoaded, setMemoriesLoaded] = useState(false);
  const [memKind, setMemKind] = useState('preference');
  const [memText, setMemText] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [expandedToolsMsgId, setExpandedToolsMsgId] = useState<Record<string, boolean>>({});
  const [expandedCardsMsgId, setExpandedCardsMsgId] = useState<Record<string, boolean>>({});

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const userClearedNewChatRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const uploadPromisesRef = useRef<Map<string, Promise<{ id: string; sessionId: string } | null>>>(
    new Map(),
  );
  const skipNextFetchRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;

  const refreshSessions = async (selectId?: string) => {
    try {
      const res = await api.listSessions();
      const list = res.sessions || [];
      setSessions(list);
      if (selectId) {
        userClearedNewChatRef.current = false;
        setActiveSessionId(selectId);
      }
      // Never auto-open an older chat when starting a fresh session; keep activeSessionId null (New Chat).
    } catch {
      // ignore
    } finally {
      setLoadingSessions(false);
    }
  };

  const loadMemories = async () => {
    try {
      const res = await api.listMemory();
      setMemories(res.memories || []);
    } catch {
      // ignore
    } finally {
      setMemoriesLoaded(true);
    }
  };

  const ensureSession = async (titleHint?: string): Promise<string> => {
    if (activeSessionIdRef.current) return activeSessionIdRef.current;
    const created = await api.createSession(titleHint ? titleHint.slice(0, 60) : 'New chat');
    const sid = created.session.id;
    skipNextFetchRef.current = sid;
    activeSessionIdRef.current = sid;
    setActiveSessionId(sid);
    void refreshSessions(sid);
    return sid;
  };

  useEffect(() => {
    void refreshSessions();
    void loadMemories();
  }, []);

  useEffect(() => {
    if (!showSessionsDrawer && !showMemoryDrawer) return;
    const handleBack = (e: Event) => {
      if (showMemoryDrawer) {
        e.preventDefault();
        setShowMemoryDrawer(false);
      } else if (showSessionsDrawer) {
        e.preventDefault();
        setShowSessionsDrawer(false);
      }
    };
    window.addEventListener('vibe:back', handleBack);
    return () => window.removeEventListener('vibe:back', handleBack);
  }, [showSessionsDrawer, showMemoryDrawer]);

  useEffect(() => {
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    if (skipNextFetchRef.current === activeSessionId) {
      skipNextFetchRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadingMsgs(true);
    api
      .listMessages(activeSessionId)
      .then((res) => {
        if (!cancelled) setMessages(res.messages || []);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMsgs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

  useEffect(() => {
    if (!sending) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sending]);

  const hasPendingAssistant = useMemo(
    () => messages.some((m) => m.role === 'assistant' && m.status === 'pending'),
    [messages],
  );

  useEffect(() => {
    if (sending || !activeSessionId || !hasPendingAssistant) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.listMessages(activeSessionId);
        if (cancelled) return;
        const nextMsgs = res.messages || [];
        setMessages(nextMsgs);
        if (!nextMsgs.some((m) => m.role === 'assistant' && m.status === 'pending')) {
          void refreshSessions(activeSessionId);
          emitNotificationsChanged();
          emitPortfolioChanged();
        }
      } catch {
        // ignore transient poll errors
      }
    };
    const id = window.setInterval(() => void poll(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [sending, activeSessionId, hasPendingAssistant]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, liveTools.length, streamingText.length]);

  const handleNewChat = () => {
    userClearedNewChatRef.current = true;
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    setMessages([]);
    setStreamingText('');
    setPendingAttachments([]);
    setErrorMsg('');
    setShowSessionsDrawer(false);
  };

  const handleSend = async (promptOverride?: string) => {
    const rawText = (promptOverride ?? input).trim();
    const hasPending = pendingAttachments.length > 0;
    if ((!rawText && !hasPending) || sending || sendingRef.current) return;
    sendingRef.current = true;
    userClearedNewChatRef.current = false;
    setErrorMsg('');
    if (!promptOverride) setInput('');
    setSending(true);
    setStreamingText('');
    setLiveTools([]);
    const clientId = `cid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    let effectiveSessionId: string;
    try {
      effectiveSessionId = await ensureSession(rawText || 'Chart analysis');
    } catch (err) {
      sendingRef.current = false;
      setSending(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start chat session');
      return;
    }

    const currentSnapshot = [...pendingAttachments];
    const tempUserMsgId = `tmp_u_${Date.now()}`;
    const tempUserMsg: ChatMessage = {
      id: tempUserMsgId,
      sessionId: effectiveSessionId,
      role: 'user',
      content: rawText || '(attached an image)',
      createdAt: Date.now(),
      attachments: currentSnapshot.map((a) => ({
        id: a.id || a.tempId,
        name: a.name,
        mime: 'image/png',
        size: 0,
        previewUrl: a.preview,
        analysis: a.analysis ?? null,
      })),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    const readyAttachmentIds: string[] = [];
    for (const att of currentSnapshot) {
      if (att.id) {
        readyAttachmentIds.push(att.id);
        continue;
      }
      const inFlight = uploadPromisesRef.current.get(att.tempId);
      if (inFlight) {
        const res = await inFlight;
        if (res?.id) {
          readyAttachmentIds.push(res.id);
        }
      }
    }

    if (!rawText && readyAttachmentIds.length === 0) {
      sendingRef.current = false;
      setSending(false);
      setMessages((prev) => prev.filter((m) => m.id !== tempUserMsgId));
      setErrorMsg('Image could not be uploaded. Please retry attaching the image.');
      return;
    }

    setPendingAttachments([]);

    const controller = new AbortController();
    abortRef.current = controller;

    let streamDropped = false;
    try {
      await streamAgentChat(
        {
          sessionId: effectiveSessionId,
          message: rawText,
          clientId,
          attachmentIds: readyAttachmentIds,
          context: { view: 'agent' },
        },
        {
          onDelta: (chunk) => {
            setStreamingText((prev) => prev + chunk);
          },
          onToolStart: (ev) => {
            setStreamingText('');
            setLiveTools((prev) => [...prev, { name: ev.name, done: false }]);
          },
          onToolResult: (ev) => {
            setLiveTools((prev) => {
              const idx = prev.findIndex((t) => t.name === ev.name && !t.done);
              if (idx === -1) return [...prev, { name: ev.name, summary: ev.summary, done: true }];
              const next = [...prev];
              next[idx] = { name: ev.name, summary: ev.summary, done: true };
              return next;
            });
          },
          onDone: (ev) => {
            setLiveTools([]);
            setStreamingText('');
            const assistantMsg: ChatMessage = {
              id: ev.messageId || `tmp_a_${Date.now()}`,
              sessionId: effectiveSessionId,
              role: 'assistant',
              content: ev.content,
              status: 'done',
              createdAt: Date.now(),
              toolMeta:
                ev.meta ??
                (ev.toolTrace?.length > 0 ? ev.toolTrace : null),
            };
            setMessages((prev) => [...prev, assistantMsg]);
            void refreshSessions(effectiveSessionId);
            void loadMemories();
            emitNotificationsChanged();
            if (ev.toolTrace?.some((t) => t.name === 'place_paper_order')) {
              emitPortfolioChanged();
            }
          },
          onError: (msg) => {
            setStreamingText('');
            setErrorMsg(msg);
          },
          onStreamDropped: () => {
            streamDropped = true;
          },
        },
        controller.signal,
      );
      const refreshed = await api.listMessages(effectiveSessionId).catch(() => null);
      if (refreshed?.messages) {
        setMessages(refreshed.messages);
        if (streamDropped) {
          const hasReplyOrPending = refreshed.messages.some(
            (m) =>
              m.role === 'assistant' &&
              (m.status === 'pending' || (m.status === 'done' && m.content.trim().length > 0)),
          );
          if (!hasReplyOrPending) {
            setErrorMsg('Connection interrupted before the agent responded. Please retry.');
          }
        }
      } else if (streamDropped) {
        setErrorMsg('Connection interrupted before the agent responded. Please retry.');
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        const refreshed = await api.listMessages(effectiveSessionId).catch(() => null);
        if (refreshed?.messages) {
          setMessages(refreshed.messages);
        }
        const stillPending = refreshed?.messages?.some(
          (m) => m.role === 'assistant' && m.status === 'pending',
        );
        if (!stillPending) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to reach agent');
        }
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
      setStreamingText('');
      setLiveTools([]);
      abortRef.current = null;
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const isImageFile =
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
    if (!isImageFile) {
      setErrorMsg('Please attach a valid image file (PNG, JPEG, WebP, or GIF).');
      return;
    }

    const tempId = `att_tmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setUploadingImg(true);
    setErrorMsg('');

    let dataUrl = '';
    let sid = '';
    try {
      [dataUrl, sid] = await Promise.all([
        prepareImageDataUrl(file),
        ensureSession(file.name),
      ]);
    } catch (err) {
      setUploadingImg(false);
      setErrorMsg(err instanceof Error ? err.message : 'Could not read image');
      return;
    }

    setPendingAttachments((prev) => [
      ...prev,
      { tempId, id: null, name: file.name, preview: dataUrl, status: 'uploading' },
    ]);

    const uploadPromise = api
      .uploadAttachment({
        sessionId: sid,
        name: file.name,
        dataUrl,
      })
      .then((res) => {
        const att = res.attachment;
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.tempId === tempId
              ? { ...item, id: att.id, status: 'ready', analysis: att.analysis ?? null }
              : item,
          ),
        );
        void loadMemories();
        return { id: att.id, sessionId: att.sessionId };
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Image upload failed';
        setErrorMsg(msg);
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.tempId === tempId ? { ...item, status: 'error', error: msg } : item,
          ),
        );
        return null;
      })
      .finally(() => {
        uploadPromisesRef.current.delete(tempId);
        if (uploadPromisesRef.current.size === 0) {
          setUploadingImg(false);
        }
      });

    uploadPromisesRef.current.set(tempId, uploadPromise);
  };

  const handleDeleteSession = async (id: string) => {
    await api.deleteSession(id).catch(() => {});
    if (activeSessionId === id) {
      setActiveSessionId(null);
      activeSessionIdRef.current = null;
      setMessages([]);
    }
    void refreshSessions();
  };

  const handleRenameSubmit = async (e: FormEvent, id: string) => {
    e.preventDefault();
    const title = renameValue.trim();
    if (!title) return;
    await api.renameSession(id, title).catch(() => {});
    setRenamingId(null);
    void refreshSessions();
  };

  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editMemKind, setEditMemKind] = useState('preference');
  const [editMemText, setEditMemText] = useState('');

  const handleAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!memText.trim()) return;
    await api.addMemory(memKind, memText.trim()).catch(() => {});
    setMemText('');
    void loadMemories();
  };

  const handleSaveMemoryEdit = async (e: FormEvent, id: string) => {
    e.preventDefault();
    if (!editMemText.trim()) return;
    await api
      .updateMemory(id, { kind: editMemKind, content: editMemText.trim() })
      .catch(() => {});
    setEditingMemoryId(null);
    void loadMemories();
  };

  const visibleMessages = useMemo(
    () => messages.filter((m) => m.role === 'user' || m.role === 'assistant'),
    [messages],
  );

  const sessionsListContent = (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-white/8 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleNewChat}
          className="flex-1 h-10 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span>New chat</span>
        </button>
        <button
          type="button"
          onClick={() => setShowSessionsDrawer(false)}
          className="lg:hidden p-2 rounded-lg text-slate-400 hover:text-slate-100"
          aria-label="Close chats"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto scroll-touch p-2 space-y-1">
        {loadingSessions ? (
          <div className="p-3 text-xs text-slate-500">Loading history...</div>
        ) : sessions.length === 0 ? (
          <div className="p-4 text-xs text-slate-500">No conversations yet.</div>
        ) : (
          sessions.map((s) => {
            const active = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                className={`group rounded-xl px-2.5 py-2 transition-colors ${
                  active ? 'bg-[#171E27] text-slate-50' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                }`}
              >
                {renamingId === s.id ? (
                  <form onSubmit={(e) => void handleRenameSubmit(e, s.id)} className="flex gap-1">
                    <input
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      className="flex-1 min-w-0 bg-[#0A0D12] border border-emerald-500/50 rounded px-2 py-1 text-xs text-slate-100"
                    />
                    <button
                      type="submit"
                      className="px-2 py-1 text-[11px] text-emerald-400 font-semibold cursor-pointer"
                    >
                      Save
                    </button>
                  </form>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        userClearedNewChatRef.current = false;
                        setActiveSessionId(s.id);
                        setShowSessionsDrawer(false);
                      }}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="text-xs font-medium truncate">{s.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {s.messageCount} msgs · {fmtRelativeTime(s.updatedAt)}
                      </div>
                    </button>
                    <div className="flex items-center opacity-80 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(s.id);
                          setRenameValue(s.title);
                        }}
                        aria-label="Rename conversation"
                        className="p-1.5 rounded hover:bg-white/10 text-slate-400 hover:text-slate-100 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSession(s.id)}
                        aria-label="Delete conversation"
                        className="p-1.5 rounded hover:bg-white/10 text-slate-400 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="h-full flex min-h-0 relative">
      {/* Desktop Chat History Sidebar */}
      <aside className="hidden lg:flex w-60 shrink-0 border-r border-white/[0.07] bg-[#0F141D] flex-col">
        {sessionsListContent}
      </aside>

      {/* Mobile Sessions Drawer */}
      {showSessionsDrawer && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setShowSessionsDrawer(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] h-full bg-[#0F141D] border-r border-white/10">
            {sessionsListContent}
          </div>
        </div>
      )}

      {/* Main Chat Column */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#0B0F15]">
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 sm:px-6 py-2.5 border-b border-white/[0.07] bg-[#0B0F15]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setShowSessionsDrawer(true)}
              className="lg:hidden min-h-[34px] px-2.5 rounded-lg bg-[#121821] border border-white/[0.08] text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <PanelLeft className="h-3.5 w-3.5" />
              <span>History</span>
            </button>
            <button
              type="button"
              onClick={handleNewChat}
              className="lg:hidden min-h-[34px] px-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-xs font-medium text-emerald-300 cursor-pointer"
            >
              New
            </button>
            <span className="hidden sm:inline text-xs text-slate-400 truncate">
              {sessions.find((s) => s.id === activeSessionId)?.title || 'New conversation'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowMemoryDrawer(!showMemoryDrawer);
              void loadMemories();
            }}
            className={`min-h-[34px] px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              showMemoryDrawer
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#121821] border-white/[0.08] text-slate-300 hover:border-white/15'
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            <span>Notes & Rules</span>
            {memoriesLoaded && (
              <span className="font-mono-num text-slate-400">({memories.length})</span>
            )}
          </button>
        </div>

        {/* Thread Scroll Area */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden scroll-touch px-4 sm:px-6 py-6 space-y-5">
          {loadingMsgs ? (
            <div className="text-xs text-slate-500 text-center py-10">Loading conversation...</div>
          ) : visibleMessages.length === 0 ? (
            <div className="max-w-2xl mx-auto pt-4 sm:pt-12 space-y-6">
              <div>
                <h2 className="text-xl sm:text-2xl font-semibold text-slate-50 tracking-tight">
                  How can I help you trade today?
                </h2>
                <p className="text-sm text-slate-400 mt-1.5 leading-relaxed">
                  Ask me to scan for setups, check a chart screenshot, review your open paper trades, or explain what&apos;s moving the market.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    onClick={() => void handleSend(q.prompt)}
                    className="text-left px-4 py-3.5 rounded-xl bg-[#121821] border border-white/[0.07] hover:border-emerald-500/40 hover:bg-[#151D28] transition-colors cursor-pointer"
                  >
                    <div className="text-sm font-medium text-slate-100">{q.label}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{q.subtitle}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-6">
              {visibleMessages.map((msg) => {
                const isUser = msg.role === 'user';
                const { tools, cards } = !isUser
                  ? parseMetaParts(msg.toolMeta)
                  : { tools: [], cards: [] };
                const expanded = !!expandedToolsMsgId[msg.id];

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    {isUser ? (
                      <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm bg-[#171E27] border border-white/10 px-4 py-3 text-sm text-slate-100">
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mb-2.5 space-y-1.5">
                            {msg.attachments.map((att) => {
                              const brief = formatAttachmentBrief(att.name, att.analysis);
                              return (
                                <div
                                  key={att.id}
                                  className="flex items-center gap-2.5 rounded-xl bg-[#10161E] border border-white/10 p-1.5"
                                >
                                  <img
                                    src={att.previewUrl || `/api/agent/attachments/${att.id}`}
                                    alt={att.name}
                                    className="h-14 w-20 object-cover rounded-lg border border-white/10 shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 pr-1">
                                    <div className="text-[11px] font-semibold text-slate-200 truncate">
                                      {brief.title}
                                    </div>
                                    <div className="text-[11px] text-slate-400 line-clamp-2 leading-snug mt-0.5">
                                      {brief.detail}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                      </div>
                    ) : (
                      <div className="w-full space-y-3">
                        {tools.length > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedToolsMsgId((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                            >
                              {expanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>
                                Verified with {tools.length} tool call{tools.length === 1 ? '' : 's'}
                              </span>
                            </button>
                            {expanded && (
                              <div className="mt-2 rounded-xl bg-[#11161D] border border-white/8 divide-y divide-white/6 text-xs">
                                {tools.map((t, idx) => (
                                  <div key={idx} className="px-3 py-2 flex items-start justify-between gap-3">
                                    <span className="font-mono-num text-emerald-400 shrink-0">
                                      {t.name}
                                    </span>
                                    <span className="text-slate-400 text-right">{t.summary}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        <div
                          className={
                            msg.status === 'error'
                              ? 'rounded-xl border px-4 py-3 bg-rose-500/10 border-rose-500/35'
                              : 'py-0.5'
                          }
                        >
                          {msg.status === 'pending' && !msg.content ? (
                            <span className="text-xs text-emerald-300 animate-pulse">
                              Completing response in background…
                            </span>
                          ) : (
                            <FormattedMessage content={msg.content} />
                          )}
                        </div>

                        {cards.length > 0 && (() => {
                          const showAll = Boolean(expandedCardsMsgId[msg.id]);
                          const visibleCards =
                            cards.length > 6 && !showAll ? cards.slice(0, 6) : cards;
                          return (
                            <div className="space-y-2.5 pt-1">
                              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                                <span className="font-mono-num">
                                  {cards.length > 6 && !showAll
                                    ? `Showing 6 of ${cards.length} setups`
                                    : `${cards.length} setup card${cards.length === 1 ? '' : 's'}`}
                                </span>
                                {cards.length > 6 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedCardsMsgId((prev) => ({
                                        ...prev,
                                        [msg.id]: !prev[msg.id],
                                      }))
                                    }
                                    className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                                  >
                                    {showAll ? 'Show fewer' : `Show all ${cards.length}`}
                                  </button>
                                )}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {visibleCards.map((card, cIdx) => {
                                  const isBuy = card.direction === 'buy';
                                  const cardClosed =
                                    card.marketOpen === false ||
                                    card.pattern5y?.freshnessGate?.marketOpen === false;
                                  const cardStale =
                                    Boolean(card.stale) ||
                                    card.pattern5y?.state === 'stale' ||
                                    Boolean(card.pattern5y?.freshnessGate?.stale);
                                  const effectiveNetEdge = card.netEdgeR ?? card.edgeR ?? null;
                                  const tradeBlocked =
                                    card.grade === 'C' ||
                                    card.grade === 'D' ||
                                    Boolean(card.watchOnly || card.blockedBy || cardStale || cardClosed) ||
                                    (effectiveNetEdge != null && effectiveNetEdge <= 0);
                                  const calibrationBanner =
                                    card.gradeCalibrationLabel ||
                                    (card.uncalibrated ? 'uncalibrated' : null);
                                  const proofLabel =
                                    card.gradeProofLabel ||
                                    (card.gradeResolvedN != null
                                      ? card.gradeProven
                                        ? `n=${card.gradeResolvedN}/100 — proven`
                                        : `n=${card.gradeResolvedN}/100 — unproven`
                                      : 'n=0/100 — unproven');
                                  return (
                                    <div
                                      key={`${card.symbol}-${card.timeframe}-${cIdx}`}
                                      className={`rounded-xl bg-[#121821] border p-4 flex flex-col justify-between gap-3 ${
                                        cardStale ? 'border-amber-500/40' : 'border-white/[0.07]'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 text-sm font-semibold flex-wrap">
                                          <span className="text-slate-50" title={card.symbol}>
                                            {formatDisplaySymbol(card.symbol)}
                                          </span>
                                          <span className="text-slate-600">·</span>
                                          <span className={gradeTextClass(card.grade)}>
                                            Grade {card.grade}
                                            {card.rawGrade && card.rawGrade !== card.grade ? ` (capped from ${card.rawGrade})` : ''}
                                          </span>
                                          <span className="text-slate-600">·</span>
                                          <span className={isBuy ? 'text-emerald-400' : 'text-rose-400'}>
                                            {card.direction.toUpperCase()}
                                          </span>
                                        </div>
                                        <span className="font-mono-num text-xs text-slate-400 shrink-0">
                                          {card.timeframe}
                                        </span>
                                      </div>

                                      {calibrationBanner && (
                                        <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-1.5">
                                          <span className="font-medium">{calibrationBanner}</span>
                                          <span className="font-mono-num text-[10px] text-amber-300/90">
                                            {proofLabel}
                                          </span>
                                        </div>
                                      )}

                                      {!calibrationBanner && (
                                        <div className="text-[10px] font-mono-num text-slate-400">
                                          Grade {card.grade} proof: {proofLabel}
                                        </div>
                                      )}

                                      {cardClosed ? (
                                        <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-200 font-medium">
                                          Market Closed — No Exact Levels (reopens next session)
                                        </div>
                                      ) : cardStale ? (
                                        <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-200 font-medium">
                                          Stale — Do Not Trade (no exact levels)
                                          {card.staleReason || card.pattern5y?.freshnessGate?.reason
                                            ? ` · ${card.staleReason || card.pattern5y?.freshnessGate?.reason}`
                                            : ''}
                                        </div>
                                      ) : (
                                        <div className="grid grid-cols-3 gap-2 font-mono-num text-xs py-2 border-y border-white/[0.06]">
                                          <div>
                                            <div className="text-[11px] text-slate-500">Entry</div>
                                            <div className="text-slate-100 mt-0.5">
                                              {fmtPrice(card.entry, card.symbol)}
                                            </div>
                                          </div>
                                          <div>
                                            <div className="text-[11px] text-slate-500">Stop</div>
                                            <div className="text-rose-400 mt-0.5">
                                              {fmtPrice(card.stopLoss, card.symbol)}
                                            </div>
                                          </div>
                                          <div>
                                            <div className="text-[11px] text-slate-500">Target</div>
                                            <div className="text-emerald-400 mt-0.5">
                                              {fmtPrice(card.takeProfit, card.symbol)}
                                            </div>
                                          </div>
                                        </div>
                                      )}

                                      {/* Gross Edge / Execution Cost (Spread + Slippage) / Net Edge */}
                                      {(card.grossEdgeR != null || effectiveNetEdge != null) && (
                                        <div className="rounded-lg bg-[#0A0D12] border border-white/[0.06] px-2.5 py-1.5 font-mono-num text-[11px] flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                                          <span className="text-slate-400">
                                            Gross{' '}
                                            <strong className="text-slate-200">
                                              {card.grossEdgeR != null
                                                ? `${card.grossEdgeR >= 0 ? '+' : ''}${card.grossEdgeR.toFixed(2)}R`
                                                : '—'}
                                            </strong>
                                          </span>
                                          <span className="text-slate-500">
                                            Cost{' '}
                                            <span className="text-amber-300">
                                              -{(card.totalCostR ?? ((card.spreadCostR ?? 0) + (card.measuredSlippageR ?? 0))).toFixed(2)}R
                                            </span>
                                            {card.measuredSlippageR != null
                                              ? ` (slip ${card.measuredSlippageR.toFixed(2)}R)`
                                              : ''}
                                          </span>
                                          <span
                                            className={`font-semibold ${
                                              effectiveNetEdge != null && effectiveNetEdge >= 0.4
                                                ? 'text-emerald-400'
                                                : effectiveNetEdge != null && effectiveNetEdge > 0
                                                  ? 'text-amber-300'
                                                  : 'text-rose-400'
                                            }`}
                                          >
                                            Net{' '}
                                            {effectiveNetEdge != null
                                              ? `${effectiveNetEdge >= 0 ? '+' : ''}${effectiveNetEdge.toFixed(2)}R`
                                              : '—'}
                                          </span>
                                        </div>
                                      )}

                                      {card.gradeCappedReason && (
                                        <div className="text-[11px] text-amber-300/90 leading-snug">
                                          {card.gradeCappedReason}
                                        </div>
                                      )}

                                      <Pattern5yBadge
                                        compact
                                        confirmation={card.pattern5y}
                                        onClick={() => onOpenDeepSymbol(card.symbol)}
                                      />

                                      {(card.priceSource || card.quoteAsOf) && (
                                        <div className="text-[11px] text-slate-500 font-mono-num">
                                          {card.priceSource || 'quote'}
                                          {cardClosed ? ' (closed)' : cardStale ? ' (stale)' : ''}
                                          {card.quoteAsOf ? ` · ${fmtTimestamp(card.quoteAsOf)}` : ''}
                                        </div>
                                      )}

                                      <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                                        <span>
                                          {card.qualityScore != null ? `Score ${card.qualityScore}` : card.setup}
                                          {card.gradeProven && card.prob != null
                                            ? ` · ${Math.round(card.prob * 100)}%`
                                            : ''}
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() => onOpenDeepSymbol(card.symbol)}
                                            className="px-2.5 py-1.5 rounded-lg bg-[#18202C] hover:bg-white/10 text-slate-200 text-xs font-medium cursor-pointer"
                                          >
                                            Details
                                          </button>
                                          {tradeBlocked ? (
                                            <span className="px-2 py-1.5 rounded-lg bg-[#0B0F15] border border-white/[0.08] text-[11px] text-slate-400">
                                              {cardClosed ? 'Closed' : cardStale ? 'Stale' : 'Watchlist Only'}
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                onOpenTrade({
                                                  symbol: card.symbol,
                                                  side: card.direction,
                                                  entry: card.entry,
                                                  stopLoss: card.stopLoss,
                                                  takeProfit: card.takeProfit,
                                                  note: `Grade ${card.grade} ${card.setup} ${card.timeframe}`,
                                                  signalContext: {
                                                    netEdgeR: effectiveNetEdge,
                                                    pattern5yState: card.pattern5y?.state ?? null,
                                                    timeframe: card.timeframe,
                                                  },
                                                })
                                              }
                                              className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
                                            >
                                              Paper Trade
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                              {cards.length > 6 && !showAll && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCardsMsgId((prev) => ({
                                      ...prev,
                                      [msg.id]: true,
                                    }))
                                  }
                                  className="w-full h-9 rounded-lg bg-[#121821] hover:bg-white/[0.06] border border-white/[0.08] text-xs font-medium text-emerald-300 cursor-pointer"
                                >
                                  Showing 6 of {cards.length} setups — Show all
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                );
              })}

              {sending && (
                <div className="space-y-2.5">
                  <div className="rounded-xl bg-[#121821] border border-white/[0.07] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-emerald-400">
                      <span>
                        {streamingText.trim()
                          ? 'Writing response...'
                          : liveTools.length > 0
                            ? 'Checking live market data...'
                            : 'Thinking...'}
                      </span>
                      <span className="font-mono-num text-[11px] text-slate-400">
                        {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, '0')}
                      </span>
                    </div>
                    {liveTools.map((t, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-3 text-xs text-slate-400"
                      >
                        <span className="font-mono-num text-slate-200">{t.name}</span>
                        <span className="truncate">{t.summary || 'running...'}</span>
                      </div>
                    ))}
                    {streamingText.trim() && (
                      <div className="pt-2 border-t border-white/[0.07]">
                        <FormattedMessage content={streamingText} />
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* Error & Attachments Bar */}
        {errorMsg && (
          <div className="mx-4 mb-2 rounded-xl bg-rose-500/12 border border-rose-500/30 px-3.5 py-2 text-xs text-rose-300 flex items-center justify-between">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div className="mx-3 sm:mx-4 mb-2 flex flex-col sm:flex-row sm:flex-wrap gap-2">
            {pendingAttachments.map((att) => {
              const brief = formatAttachmentBrief(att.name, att.analysis);
              return (
                <div
                  key={att.tempId}
                  className={`relative flex items-center gap-2.5 rounded-xl border bg-[#11161D] p-1.5 pr-8 max-w-full sm:max-w-md ${
                    att.status === 'error' ? 'border-rose-500/60' : 'border-white/15'
                  }`}
                >
                  <img
                    src={att.preview}
                    alt={att.name}
                    className="h-12 w-16 object-cover rounded-lg shrink-0 border border-white/10"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-100 truncate">
                      {att.status === 'ready' ? brief.title : att.name}
                    </div>
                    {att.status === 'uploading' && (
                      <div className="text-[11px] text-emerald-400 animate-pulse truncate mt-0.5">
                        Analyzing image...
                      </div>
                    )}
                    {att.status === 'ready' && (
                      <div className="text-[11px] text-slate-400 line-clamp-2 leading-snug mt-0.5">
                        {brief.detail}
                      </div>
                    )}
                    {att.status === 'error' && (
                      <div className="text-[11px] text-rose-300 truncate mt-0.5">
                        {att.error || 'Analysis failed'}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((x) => x.tempId !== att.tempId))
                    }
                    className="absolute top-1.5 right-1.5 bg-white/8 hover:bg-white/15 rounded-full p-1 text-slate-300 cursor-pointer"
                    aria-label="Remove attachment"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Composer */}
        <div className="shrink-0 px-3 sm:px-6 py-3 border-t border-white/[0.07] bg-[#0B0F15]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="max-w-3xl mx-auto flex items-end gap-2"
          >
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={sending}
              title="Attach chart or portfolio screenshot"
              className="h-11 w-11 shrink-0 rounded-xl bg-[#121821] border border-white/[0.08] hover:border-white/15 text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              <ImagePlus className="h-4 w-4" />
            </button>
            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                uploadingImg
                  ? 'Reading image...'
                  : 'Ask about signals, charts, or trades...'
              }
              className="flex-1 min-h-[44px] max-h-28 resize-none rounded-xl bg-[#121821] border border-white/[0.08] focus:border-emerald-500 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {sending ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="h-11 px-4 shrink-0 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() && pendingAttachments.length === 0}
                className="h-11 px-4 shrink-0 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
            )}
          </form>
        </div>
      </div>

      {/* Memory Drawer */}
      {showMemoryDrawer && (
        <aside className="fixed inset-y-0 right-0 z-50 w-80 max-w-[90vw] lg:static lg:z-auto bg-[#0E1319] border-l border-white/10 flex flex-col min-h-0">
          <div className="p-3.5 border-b border-white/8 flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-100">Agent Memory</span>
            <button
              type="button"
              onClick={() => setShowMemoryDrawer(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <form onSubmit={(e) => void handleAddMemory(e)} className="p-3 border-b border-white/8 space-y-2">
            <select
              value={memKind}
              onChange={(e) => setMemKind(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/10 text-xs text-slate-200"
            >
              <option value="preference">Preference / Risk Rule</option>
              <option value="position">External Position</option>
              <option value="watchlist">Watchlist</option>
              <option value="insight">Trading Note</option>
            </select>
            <div className="flex gap-1.5">
              <input
                value={memText}
                onChange={(e) => setMemText(e.target.value)}
                placeholder="e.g. Max risk 1% per trade"
                className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/10 text-xs text-slate-100"
              />
              <button
                type="submit"
                className="px-3 h-9 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                Add
              </button>
            </div>
          </form>
          <div className="flex-1 min-h-0 overflow-y-auto scroll-touch p-3 space-y-2">
            {memories.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-6">
                No saved memories yet.
              </p>
            ) : (
              memories.map((m) => (
                <div
                  key={m.id}
                  className="rounded-xl bg-[#11161D] border border-white/8 p-2.5 text-xs space-y-1.5"
                >
                  {editingMemoryId === m.id ? (
                    <form
                      onSubmit={(e) => void handleSaveMemoryEdit(e, m.id)}
                      className="space-y-1.5"
                    >
                      <select
                        value={editMemKind}
                        onChange={(e) => setEditMemKind(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg bg-[#0A0D12] border border-white/10 text-[11px] text-slate-200"
                      >
                        <option value="preference">Preference / Risk Rule</option>
                        <option value="position">External Position</option>
                        <option value="watchlist">Watchlist</option>
                        <option value="insight">Trading Note</option>
                      </select>
                      <textarea
                        rows={2}
                        value={editMemText}
                        onChange={(e) => setEditMemText(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg bg-[#0A0D12] border border-emerald-500/40 text-xs text-slate-100 resize-none"
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingMemoryId(null)}
                          className="px-2 py-1 rounded text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="px-2.5 py-1 rounded bg-emerald-500 text-slate-950 font-semibold text-[11px] cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400">
                          {m.kind}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemoryId(m.id);
                              setEditMemKind(m.kind || 'preference');
                              setEditMemText(m.content || '');
                            }}
                            title="Edit"
                            aria-label="Edit memory"
                            className="p-1 rounded hover:bg-white/10 text-slate-500 hover:text-slate-200 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void api.pinMemory(m.id, !m.pinned).then(() => void loadMemories())
                            }
                            title={m.pinned ? 'Unpin' : 'Pin'}
                            className={`p-1 rounded hover:bg-white/10 cursor-pointer ${
                              m.pinned ? 'text-amber-400' : 'text-slate-500'
                            }`}
                          >
                            <Pin className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void api.deleteMemory(m.id).then(() => void loadMemories())
                            }
                            title="Delete"
                            className="p-1 rounded hover:bg-white/10 text-slate-500 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <p className="text-slate-200 leading-snug">{m.content}</p>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
