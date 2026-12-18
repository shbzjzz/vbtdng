import { AlertTriangle, CheckCircle2, Clock, Loader2, MinusCircle } from 'lucide-react';
import type { FreshnessGateResult, Pattern5yConfirmation, Pattern5yVerdict } from '../lib/types';

export const PATTERN_CONFIRMATION_TIMEFRAMES_CLIENT = new Set(['4h', '1d']);
export const PATTERN_MIN_PROJECTION_PCT_CLIENT = 0.25;
export const PATTERN_5Y_GATE_VERSION_CLIENT = 'v2_quote_only';
export const PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT =
  'Confirmation context — does not affect A–D grades, quality scores, edge, or trade eligibility. Confirmed requires 4H/1D signal direction matching directional 5Y bias with |20-candle projection| ≥ 0.25%, fresh live quote, and open market. 15M/1H show context text only.';

function fmtCacheAge(sec?: number | null): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  const s = Math.max(0, Math.round(sec));
  if (s < 5) return 'cache fresh';
  if (s < 60) return `cache ${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `cache ${m}m ${rem}s` : `cache ${m}m`;
}

export function roundProjectionPctClient(val: number): number {
  const r = Math.round(val * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function formatProjectionPctClient(val: number): string {
  const r = roundProjectionPctClient(val);
  return `${r >= 0 ? '+' : ''}${r.toFixed(2)}%`;
}

/**
 * Mirrors server `evaluatePatternAgreement` 1-to-1 so async polling updates
 * Scanner cards identically to the server engine.
 */
export function evaluatePatternAgreementClient(params: {
  direction: 'buy' | 'sell' | 'neutral';
  timeframe: string;
  verdict: Pattern5yVerdict | null;
  signalStale?: boolean;
  signalMarketOpen?: boolean;
  computing?: boolean;
}): Pattern5yConfirmation {
  const tf = String(params.timeframe || '').toLowerCase();
  const timeframeEligible = PATTERN_CONFIRMATION_TIMEFRAMES_CLIENT.has(tf);
  const v = params.verdict;

  if (params.computing && !v) {
    return {
      state: 'computing',
      rawState: 'computing',
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible ? '5Y: computing…' : '5Y context: computing…',
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: null,
      verdict: null,
    };
  }

  const isClosed = (v ? !v.marketOpen : false) || params.signalMarketOpen === false;
  const isStale = Boolean(v?.stale) || Boolean(params.signalStale) || isClosed;

  if (isStale) {
    const gate: FreshnessGateResult | null = v?.freshnessGate
      ? {
          ...v.freshnessGate,
          stale: true,
          marketOpen: !isClosed,
          status: isClosed ? 'market_closed' : v.freshnessGate.status === 'fresh' ? 'quote_stale' : v.freshnessGate.status,
          failedInput: isClosed ? 'market_closed' : v.freshnessGate.failedInput ?? 'quote_stale',
          reason:
            v.freshnessGate.reason ??
            (isClosed ? 'Market closed — session closed' : 'Signal live quote is stale'),
        }
      : null;
    return {
      state: 'stale',
      rawState: 'stale',
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible
        ? '5Y: Stale/Closed — no confirmation'
        : '5Y context: Stale/Closed — no confirmation',
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: gate,
      verdict: v,
    };
  }

  if (!v) {
    return {
      state: 'neutral',
      rawState: 'neutral',
      timeframeEligible,
      badgeLabel: null,
      contextText: timeframeEligible ? '5Y: unavailable' : '5Y context: unavailable',
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: null,
      verdict: null,
    };
  }

  const proj = roundProjectionPctClient(v.expectedReturnPct);
  const projText = formatProjectionPctClient(proj);
  const span = `${v.yearsCovered.toFixed(1)}y`;
  const isBull5y = v.bias === 'buy' && proj >= PATTERN_MIN_PROJECTION_PCT_CLIENT;
  const isBear5y = v.bias === 'sell' && proj <= -PATTERN_MIN_PROJECTION_PCT_CLIENT;
  const biasLabel = isBull5y ? 'Bullish' : isBear5y ? 'Bearish' : 'Neutral';
  const dominantPct = isBull5y
    ? v.bullishPct
    : isBear5y
      ? v.bearishPct
      : Math.max(v.sidewaysPct, v.bullishPct, v.bearishPct);

  let rawState: Pattern5yConfirmation['rawState'] = 'neutral';
  if (params.direction === 'buy') {
    if (isBull5y) rawState = 'confirmed';
    else if (isBear5y) rawState = 'contradicts';
  } else if (params.direction === 'sell') {
    if (isBear5y) rawState = 'confirmed';
    else if (isBull5y) rawState = 'contradicts';
  }

  const belowBaseRate = Boolean(v.belowBaseRate);
  const belowBaseSuffix = belowBaseRate ? ' · below base rate — context only' : '';

  if (!timeframeEligible) {
    const summary =
      biasLabel === 'Neutral'
        ? `5Y context (${span}): Neutral (${v.bullishPct}B/${v.bearishPct}S/${v.sidewaysPct}F · proj ${projText})${belowBaseSuffix}`
        : `5Y context (${span}): ${biasLabel} ${dominantPct}% · proj ${projText}${belowBaseSuffix}`;
    return {
      state: 'neutral',
      rawState,
      timeframeEligible: false,
      belowBaseRate,
      badgeLabel: null,
      contextText: summary,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: v.freshnessGate ?? null,
      verdict: v,
    };
  }

  if (rawState === 'confirmed') {
    const dirTag = params.direction === 'buy' ? 'BUY' : 'SELL';
    const label = `5Y ✓ Confirms ${dirTag} · ${biasLabel} ${dominantPct}% · proj ${projText} · ${span}${belowBaseSuffix}`;
    return {
      state: 'confirmed',
      rawState: 'confirmed',
      timeframeEligible: true,
      belowBaseRate,
      badgeLabel: label,
      contextText: `5Y confirms ${dirTag}: ${biasLabel} ${dominantPct}%, proj ${projText}, k=${v.k}, ${span}${belowBaseSuffix}`,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: v.freshnessGate ?? null,
      verdict: v,
    };
  }

  if (rawState === 'contradicts') {
    const dirTag = params.direction === 'buy' ? 'BUY' : 'SELL';
    const label = `5Y ⚠ Contradicts · ${biasLabel} ${dominantPct}% · proj ${projText} · ${span}${belowBaseSuffix}`;
    return {
      state: 'contradicts',
      rawState: 'contradicts',
      timeframeEligible: true,
      belowBaseRate,
      badgeLabel: label,
      contextText: `5Y contradicts ${dirTag}: ${biasLabel} ${dominantPct}%, proj ${projText}, k=${v.k}, ${span}${belowBaseSuffix}`,
      methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
      gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
      freshnessGate: v.freshnessGate ?? null,
      verdict: v,
    };
  }

  return {
    state: 'neutral',
    rawState: 'neutral',
    timeframeEligible: true,
    belowBaseRate,
    badgeLabel: null,
    contextText: `5Y: Neutral (${v.bullishPct}B/${v.bearishPct}S/${v.sidewaysPct}F · proj ${projText} · ${span})${belowBaseSuffix}`,
    methodNote: PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
    gateVersion: PATTERN_5Y_GATE_VERSION_CLIENT,
    freshnessGate: v.freshnessGate ?? null,
    verdict: v,
  };
}

function buildGateTooltip(confirmation: Pattern5yConfirmation, clickable: boolean): string {
  const { verdict, methodNote, freshnessGate } = confirmation;
  const gate = freshnessGate ?? verdict?.freshnessGate ?? null;
  const cacheLabel = verdict ? fmtCacheAge(verdict.cacheAgeSec) : null;
  const lines: Array<string | null> = [
    methodNote || PATTERN_CONFIRMATION_METHOD_NOTE_CLIENT,
    verdict
      ? `k=${verdict.k} analogs · Bull ${verdict.bullishPct}% / Bear ${verdict.bearishPct}% / Flat ${verdict.sidewaysPct}% · proj ${formatProjectionPctClient(verdict.expectedReturnPct)} · ${cacheLabel ?? 'live'} (15m TTL)`
      : null,
    gate
      ? `Gate: ${gate.status} · market ${gate.marketOpen ? 'open' : 'closed'} · live quote age ${
          gate.quoteAgeSec != null ? `${gate.quoteAgeSec}s` : 'n/a'
        } (limit ${gate.staleLimitSec}s)${
          gate.barCloseAgeSec != null ? ` · daily bar close ${gate.barCloseAgeSec}s old (info only)` : ''
        }`
      : null,
    gate?.reason ? `Reason: ${gate.reason}` : verdict?.staleReason ? `Reason: ${verdict.staleReason}` : null,
    clickable ? 'Click to open full Deep MTF 5Y analysis.' : null,
  ];
  return lines.filter(Boolean).join('\n');
}

interface Pattern5yBadgeProps {
  confirmation?: Pattern5yConfirmation | null;
  onClick?: () => void;
  compact?: boolean;
}

export function Pattern5yBadge({ confirmation, onClick, compact = false }: Pattern5yBadgeProps) {
  if (!confirmation) return null;

  const { state, timeframeEligible, badgeLabel, contextText, verdict } = confirmation;
  const isBelowBaseRate = Boolean(confirmation.belowBaseRate || verdict?.belowBaseRate);
  const cacheLabel = verdict ? fmtCacheAge(verdict.cacheAgeSec) : null;
  const tooltip = buildGateTooltip(confirmation, Boolean(onClick));

  // 15M / 1H: render plain context text ONLY — NEVER a confirmation badge, contradiction badge, or stale badge button!
  if (!timeframeEligible) {
    const label =
      state === 'stale'
        ? '5Y context: Stale/Closed — no confirmation'
        : state === 'computing'
          ? '5Y context: computing…'
          : contextText;
    return (
      <div
        title={tooltip}
        onClick={onClick}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        onKeyDown={
          onClick
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onClick();
                }
              }
            : undefined
        }
        className={`flex items-center justify-between gap-2 px-0.5 py-0.5 text-slate-400 ${
          onClick ? 'hover:text-slate-200 cursor-pointer' : ''
        } ${compact ? 'text-[10px]' : 'text-[11px]'}`}
      >
        <span className="truncate">{label}</span>
        {isBelowBaseRate && !label.includes('below base rate') && (
          <span className="text-[10px] text-amber-300 shrink-0 font-medium">
            below base rate — context only
          </span>
        )}
        {cacheLabel && state !== 'computing' && (
          <span className="text-[10px] text-slate-500 font-mono-num shrink-0 hidden sm:inline">
            {cacheLabel}
          </span>
        )}
      </div>
    );
  }

  // 4H / 1D: eligible for confirmation / contradiction / neutral / stale badge
  if (state === 'confirmed' && badgeLabel) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={tooltip}
        className={`w-full text-left rounded-lg border transition-colors px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer ${
          isBelowBaseRate
            ? 'border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/15'
            : 'border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/15'
        } ${compact ? 'text-[10px]' : 'text-[11px]'}`}
      >
        <span
          className={`inline-flex items-center gap-1.5 font-medium min-w-0 ${
            isBelowBaseRate ? 'text-amber-200' : 'text-emerald-300'
          }`}
        >
          {isBelowBaseRate ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          )}
          <span className="truncate">
            {isBelowBaseRate && !badgeLabel.includes('below base rate')
              ? `${badgeLabel} · below base rate — context only`
              : badgeLabel}
          </span>
        </span>
        {cacheLabel && (
          <span
            className={`text-[10px] font-mono-num shrink-0 hidden sm:inline ${
              isBelowBaseRate ? 'text-amber-400/75' : 'text-emerald-400/75'
            }`}
          >
            {cacheLabel}
          </span>
        )}
      </button>
    );
  }

  if (state === 'contradicts' && badgeLabel) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={tooltip}
        className={`w-full text-left rounded-lg border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/18 transition-colors px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer ${
          compact ? 'text-[10px]' : 'text-[11px]'
        }`}
      >
        <span className="inline-flex items-center gap-1.5 font-medium text-amber-300 min-w-0">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className="truncate">{badgeLabel}</span>
        </span>
        {cacheLabel && (
          <span className="text-[10px] text-amber-400/75 font-mono-num shrink-0 hidden sm:inline">
            {cacheLabel}
          </span>
        )}
      </button>
    );
  }

  if (state === 'computing') {
    return (
      <button
        type="button"
        onClick={onClick}
        title={tooltip}
        className={`w-full text-left rounded-lg border border-white/8 bg-[#0A0D12] hover:bg-white/[0.04] transition-colors px-2.5 py-1.5 flex items-center gap-1.5 text-slate-400 cursor-pointer ${
          compact ? 'text-[10px]' : 'text-[11px]'
        }`}
      >
        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-slate-400" />
        <span className="truncate">{contextText || '5Y: computing…'}</span>
      </button>
    );
  }

  if (state === 'stale') {
    return (
      <button
        type="button"
        onClick={onClick}
        title={tooltip}
        className={`w-full text-left rounded-lg border border-white/8 bg-[#0A0D12] hover:bg-white/[0.04] transition-colors px-2.5 py-1.5 flex items-center gap-1.5 text-slate-400 cursor-pointer ${
          compact ? 'text-[10px]' : 'text-[11px]'
        }`}
      >
        <Clock className="h-3 w-3 shrink-0 text-slate-500" />
        <span className="truncate">5Y: Stale/Closed — no confirmation</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title={tooltip}
      className={`w-full text-left rounded-lg border border-white/6 bg-[#0A0D12]/80 hover:bg-white/[0.04] transition-colors px-2.5 py-1.5 flex items-center justify-between gap-2 text-slate-400 cursor-pointer ${
        compact ? 'text-[10px]' : 'text-[11px]'
      }`}
    >
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <MinusCircle className="h-3 w-3 shrink-0 text-slate-500" />
        <span className="truncate">{contextText}</span>
      </span>
      {cacheLabel && (
        <span className="text-[10px] text-slate-500 font-mono-num shrink-0 hidden sm:inline">
          {cacheLabel}
        </span>
      )}
    </button>
  );
}
