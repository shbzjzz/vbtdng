import { useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  Copy,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { api, fmtRelativeTime, fmtTimestamp } from '../lib/api';
import { emitPortfolioChanged } from '../lib/events';
import type {
  AuthUser,
  BrokerConnection,
  BrokerDefinition,
  GlobalKillSwitchState,
  Grade,
  KillSwitchAuditEntry,
  NotificationPreferences,
  PaperBrokerProfile,
  PasswordResetAuditEntry,
  RegistrationInvite,
  RiskLimits,
  SessionInfo,
  VaultStatus,
  WorkspaceUserSummary,
} from '../lib/types';

interface SettingsViewProps {
  user: AuthUser;
  killSwitchEngaged: boolean;
  onKillSwitchChange: (engaged: boolean) => void;
  onUserRefresh?: () => Promise<boolean>;
  onLogout: () => void;
}

export function SettingsView({
  user,
  killSwitchEngaged,
  onKillSwitchChange,
  onUserRefresh,
  onLogout,
}: SettingsViewProps) {
  const [statusMsg, setStatusMsg] = useState<{ text: string; ok: boolean } | null>(null);

  // Kill Switch & Personal Pause
  const [globalKs, setGlobalKs] = useState<GlobalKillSwitchState | null>(null);
  const [personalPaused, setPersonalPaused] = useState(false);
  const [ksReason, setKsReason] = useState('');
  const [ksAudit, setKsAudit] = useState<KillSwitchAuditEntry[]>([]);
  const [canControlGlobal, setCanControlGlobal] = useState(false);

  // Risk Limits & Paper Mode
  const [riskLimits, setRiskLimits] = useState<RiskLimits | null>(null);
  const [paperRiskMode, setPaperRiskMode] = useState<'mt5_free' | 'strict'>('mt5_free');
  const [paperBrokerProfiles, setPaperBrokerProfiles] = useState<PaperBrokerProfile[]>([]);
  const [activePaperBroker, setActivePaperBroker] = useState<PaperBrokerProfile | null>(null);
  const [savingPaperBroker, setSavingPaperBroker] = useState(false);

  // Security, Password, Sessions & MFA
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [mfaEnabled, setMfaEnabled] = useState(user.mfaEnabled);
  const [mfaSetupData, setMfaSetupData] = useState<{
    secret: string;
    otpauthUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaDisablePassword, setMfaDisablePassword] = useState('');

  // Invites, Users & Vault
  const [invites, setInvites] = useState<RegistrationInvite[]>([]);
  const [generatedInviteCode, setGeneratedInviteCode] = useState('');
  const [workspaceUsers, setWorkspaceUsers] = useState<WorkspaceUserSummary[]>([]);
  const [resetAudit, setResetAudit] = useState<PasswordResetAuditEntry[]>([]);
  const [resetTargetUserId, setResetTargetUserId] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetReasonInput, setResetReasonInput] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [rotatedKeyOut, setRotatedKeyOut] = useState('');

  // Settings sub-tab navigation (Kill Switch stays pinned above all tabs)
  const [settingsTab, setSettingsTab] = useState<'trading' | 'security' | 'accounts' | 'notifications'>('trading');

  // Notification Preferences (write-only inputs for Telegram credentials — raw values never rendered in DOM)
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [telegramChatIdInput, setTelegramChatIdInput] = useState('');
  const [telegramTokenInput, setTelegramTokenInput] = useState('');

  // Broker Connections
  const [brokers, setBrokers] = useState<BrokerDefinition[]>([]);
  const [connections, setConnections] = useState<BrokerConnection[]>([]);
  const [selectedBrokerId, setSelectedBrokerId] = useState('');
  const [connName, setConnName] = useState('');
  const [connEnv, setConnEnv] = useState<'paper' | 'live'>('paper');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [showAddBroker, setShowAddBroker] = useState(false);

  const flash = (text: string, ok = true) => {
    setStatusMsg({ text, ok });
    window.setTimeout(() => setStatusMsg(null), 6000);
  };

  const loadAll = async () => {
    const [ksRes, riskRes, sessRes, vaultRes, notifRes, brokerRes, connRes, inviteRes, usersRes, paperBrokerRes] =
      await Promise.allSettled([
        api.getKillSwitch(),
        api.getRiskLimits(),
        api.listAuthSessions(),
        api.getVaultStatus(),
        api.getNotificationPrefs(),
        api.listBrokers(),
        api.listConnections(),
        user.isOwner ? api.listInvites() : Promise.resolve({ invites: [] }),
        user.isOwner
          ? api.listWorkspaceUsers()
          : Promise.resolve({ users: [], resetAudit: [] }),
        api.listPaperBrokers(),
      ]);

    if (ksRes.status === 'fulfilled') {
      setGlobalKs(ksRes.value.global);
      setPersonalPaused(Boolean(ksRes.value.personalPause?.paused));
      setKsAudit(ksRes.value.audit || []);
      setCanControlGlobal(ksRes.value.canControlGlobal);
      onKillSwitchChange(Boolean(ksRes.value.global.engaged));
    }
    if (riskRes.status === 'fulfilled') setRiskLimits(riskRes.value.limits);
    if (sessRes.status === 'fulfilled') setSessions(sessRes.value.sessions || []);
    if (vaultRes.status === 'fulfilled') setVaultStatus(vaultRes.value);
    setVaultLoaded(true);
    if (notifRes.status === 'fulfilled') setNotifPrefs(notifRes.value.preferences);
    if (paperBrokerRes.status === 'fulfilled') {
      setPaperBrokerProfiles(paperBrokerRes.value.profiles || []);
      setActivePaperBroker(paperBrokerRes.value.activeBroker || null);
      setPaperRiskMode(paperBrokerRes.value.riskMode || 'mt5_free');
    }
    if (brokerRes.status === 'fulfilled') {
      const bList = brokerRes.value.brokers || [];
      setBrokers(bList);
      if (!selectedBrokerId && bList.length) setSelectedBrokerId(bList[0].id);
    }
    if (connRes.status === 'fulfilled') setConnections(connRes.value.connections || []);
    if (inviteRes.status === 'fulfilled') setInvites(inviteRes.value.invites || []);
    if (usersRes.status === 'fulfilled') {
      setWorkspaceUsers(usersRes.value.users || []);
      setResetAudit(usersRes.value.resetAudit || []);
    }
  };

  useEffect(() => {
    setMfaEnabled(user.mfaEnabled);
  }, [user.mfaEnabled]);

  useEffect(() => {
    void loadAll();
  }, []);

  const selectedBroker = brokers.find((b) => b.id === selectedBrokerId) ?? brokers[0];

  const handleToggleGlobalKillSwitch = async () => {
    try {
      const res = await api.setKillSwitch(!killSwitchEngaged, ksReason.trim() || undefined);
      setGlobalKs(res.global);
      setKsAudit(res.audit || []);
      onKillSwitchChange(Boolean(res.global.engaged));
      setKsReason('');
      flash(
        res.global.engaged
          ? 'Global kill switch engaged across all accounts.'
          : 'Global kill switch released.',
        true,
      );
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not update global kill switch', false);
    }
  };

  const handleTogglePersonalPause = async () => {
    try {
      const res = await api.setPersonalPause(!personalPaused);
      setPersonalPaused(res.paused);
      flash(res.paused ? 'Personal trading paused.' : 'Personal trading resumed.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to toggle pause', false);
    }
  };

  const handleSaveRiskLimits = async (e: FormEvent) => {
    e.preventDefault();
    if (!riskLimits) return;
    try {
      const res = await api.setRiskLimits(riskLimits);
      setRiskLimits(res.limits);
      flash('Risk limits updated.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to update risk limits', false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 12) {
      flash('New password must be at least 12 characters.', false);
      return;
    }
    try {
      const res = await api.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions,
      });
      setCurrentPassword('');
      setNewPassword('');
      flash(
        `Password updated (${res.revokedOtherSessions} other sessions revoked).`,
        true,
      );
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Password change failed', false);
    }
  };

  const handleMfaSetup = async () => {
    try {
      const res = await api.mfaSetup();
      setMfaSetupData(res);
      flash('Scan the OTP URI in your authenticator app and verify with a 6-digit code.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to start MFA setup', false);
    }
  };

  const handleMfaVerify = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.mfaVerify(mfaCode.trim());
      setMfaEnabled(true);
      setMfaSetupData(null);
      setMfaCode('');
      void onUserRefresh?.();
      flash('Two-factor authentication enabled.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Invalid verification code', false);
    }
  };

  const handleMfaDisable = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.mfaDisable(mfaDisablePassword);
      setMfaEnabled(false);
      setMfaDisablePassword('');
      void onUserRefresh?.();
      flash('Two-factor authentication disabled.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not disable MFA', false);
    }
  };

  const handleAdminResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTargetUserId) return;
    if (resetPasswordInput.length < 12) {
      flash('Temporary password must be at least 12 characters.', false);
      return;
    }
    setResetSubmitting(true);
    try {
      const res = await api.adminResetUserPassword(resetTargetUserId, {
        newPassword: resetPasswordInput,
        reason: resetReasonInput.trim() || 'Owner password reset',
      });
      setResetTargetUserId(null);
      setResetPasswordInput('');
      setResetReasonInput('');
      flash(
        `Password reset for @${res.audit.targetUsername} (${res.audit.revokedSessions} active sessions revoked).`,
        true,
      );
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Password reset failed', false);
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleCreateInvite = async () => {
    try {
      const res = await api.createInvite(48);
      setGeneratedInviteCode(res.code);
      flash('Single-use invite generated (valid 48h). Copy it now.', true);
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to create invite', false);
    }
  };

  const handleRotateVaultKey = async () => {
    try {
      const res = await api.rotateVaultKey();
      if (res.newKey) setRotatedKeyOut(res.newKey);
      flash(
        `Vault rotated (${res.rotatedConnections} connections, ${res.rotatedUsers} user keys re-encrypted).`,
        true,
      );
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Vault rotation failed', false);
    }
  };

  const handleRepairVault = async () => {
    try {
      const res = await api.repairVault();
      setVaultStatus(res.status);
      flash(res.message || 'Vault key repaired.', true);
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Vault repair failed', false);
    }
  };

  const handleSaveNotifPrefs = async (e: FormEvent) => {
    e.preventDefault();
    if (!notifPrefs) return;
    try {
      const res = await api.saveNotificationPrefs({
        minGrade: notifPrefs.minGrade,
        quietHoursEnabled: notifPrefs.quietHoursEnabled,
        quietStartUtc: notifPrefs.quietStartUtc,
        quietEndUtc: notifPrefs.quietEndUtc,
        categories: notifPrefs.categories,
        telegramEnabled: notifPrefs.telegramEnabled,
        ...(telegramChatIdInput.trim() ? { telegramChatId: telegramChatIdInput.trim() } : {}),
        ...(telegramTokenInput.trim() ? { telegramBotToken: telegramTokenInput.trim() } : {}),
      });
      setNotifPrefs(res.preferences);
      setTelegramChatIdInput('');
      setTelegramTokenInput('');
      flash('Notification preferences saved.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to save preferences', false);
    }
  };

  const handleClearTelegramField = async (field: 'chatId' | 'botToken') => {
    if (!notifPrefs) return;
    try {
      const res = await api.saveNotificationPrefs({
        ...(field === 'chatId' ? { clearTelegramChatId: true } : { clearTelegramBotToken: true }),
      });
      setNotifPrefs(res.preferences);
      if (field === 'chatId') setTelegramChatIdInput('');
      else setTelegramTokenInput('');
      flash(field === 'chatId' ? 'Saved Telegram Chat ID cleared.' : 'Saved Telegram Bot Token cleared.', true);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not clear Telegram setting', false);
    }
  };

  const handleCreateConnection = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedBroker) return;
    try {
      await api.createConnection({
        brokerId: selectedBroker.id,
        name: connName.trim() || selectedBroker.name,
        environment: connEnv,
        credentials: creds,
      });
      setConnName('');
      setCreds({});
      setShowAddBroker(false);
      flash('Broker credentials encrypted and saved.', true);
      void loadAll();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not save connection', false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 pb-10 space-y-5">
      {statusMsg && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            statusMsg.ok
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-300'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Pinned 1-Tap Safety Bar: Global Kill Switch & Personal Pause (always visible) */}
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              {killSwitchEngaged ? (
                <ShieldAlert className="h-4 w-4 text-rose-400" />
              ) : (
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
              )}
              <span>Global Trading Kill Switch</span>
            </div>
            <p className="text-xs text-slate-400">
              {killSwitchEngaged
                ? `HALTED server-wide${globalKs?.reason ? ` (${globalKs.reason})` : ''}${
                    globalKs?.engagedByUsername ? ` by @${globalKs.engagedByUsername}` : ''
                  }.`
                : 'Global execution and connection testing are active.'}
            </p>
          </div>
          {canControlGlobal ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={ksReason}
                onChange={(e) => setKsReason(e.target.value)}
                placeholder="Reason (optional)"
                className="h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handleToggleGlobalKillSwitch()}
                className={`h-10 px-4 rounded-xl text-xs font-semibold cursor-pointer ${
                  killSwitchEngaged
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                    : 'bg-rose-600 hover:bg-rose-500 text-white'
                }`}
              >
                {killSwitchEngaged ? 'Release Global Switch' : 'Engage Global Kill Switch'}
              </button>
            </div>
          ) : (
            <span className="px-2.5 py-1 rounded-lg bg-[#0A0D12] border border-white/10 text-[11px] text-slate-400">
              Owner controlled
            </span>
          )}
        </div>

        <div className="pt-3 border-t border-white/8 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-200">Personal Trading Pause</div>
            <div className="text-[11px] text-slate-400">
              Pause paper execution only for your user account without affecting others.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleTogglePersonalPause()}
            className={`h-9 px-3.5 rounded-lg text-xs font-medium border cursor-pointer ${
              personalPaused
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[#171E27] border-white/10 text-slate-200'
            }`}
          >
            {personalPaused ? 'Resume My Trading' : 'Pause My Trading'}
          </button>
        </div>

        {ksAudit.length > 0 && (
          <details className="pt-2 border-t border-white/8 text-xs">
            <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
              Kill Switch Audit Log ({ksAudit.length})
            </summary>
            <div className="mt-2 space-y-1 text-[11px] text-slate-400">
              {ksAudit.slice(0, 8).map((entry) => (
                <div key={entry.id} className="flex justify-between gap-2">
                  <span>
                    <strong className={entry.action === 'engage' ? 'text-rose-300' : 'text-emerald-300'}>
                      {entry.action.toUpperCase()}
                    </strong>{' '}
                    by @{entry.actorUsername}
                    {entry.reason ? ` — ${entry.reason}` : ''}
                  </span>
                  <span className="text-slate-500">{fmtRelativeTime(entry.createdAt)}</span>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Clean 4-Tab Settings Navigation */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-[#121821] border border-white/[0.07] w-full sm:w-auto"
      >
        {(
          [
            { id: 'trading', label: 'Trading & Risk' },
            { id: 'security', label: 'Security' },
            { id: 'accounts', label: 'Accounts & Invites' },
            { id: 'notifications', label: 'Notifications' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={settingsTab === tab.id}
            onClick={() => setSettingsTab(tab.id)}
            className={`min-h-[36px] px-3.5 rounded-lg text-xs font-medium whitespace-nowrap text-center transition-colors cursor-pointer ${
              settingsTab === tab.id
                ? 'bg-[#1B2432] text-emerald-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: TRADING & RISK — Paper Broker Profiles */}
      {settingsTab === 'trading' && paperBrokerProfiles.length > 0 && (
        <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Paper Trading Broker Profile (MT5 Fees, Spreads &amp; Bonus)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Select a broker to simulate its exact spreads, commissions, leverage, stop-out level, and deposit credit bonus in paper trading — no real broker API keys needed.
              </p>
            </div>
            {activePaperBroker && (
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs font-semibold text-emerald-300">
                Active: {activePaperBroker.name}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {paperBrokerProfiles.map((b) => {
              const isSelected = activePaperBroker?.id === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={savingPaperBroker}
                  onClick={async () => {
                    setSavingPaperBroker(true);
                    try {
                      const res = await api.setPaperBroker(b.id);
                      setActivePaperBroker(res.activeBroker);
                      emitPortfolioChanged();
                      flash(`Applied ${res.activeBroker.name} fees, spreads, leverage & bonus to paper trading.`, true);
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Failed to set broker profile', false);
                    } finally {
                      setSavingPaperBroker(false);
                    }
                  }}
                  className={`text-left rounded-xl p-3 border transition-colors cursor-pointer space-y-1.5 ${
                    isSelected
                      ? 'bg-emerald-500/10 border-emerald-500/45'
                      : 'bg-[#0A0D12] border-white/8 hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">{b.name}</span>
                    {b.depositBonusPct > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] font-mono-num text-sky-300 shrink-0">
                        +{b.depositBonusPct}% Bonus
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] font-mono-num text-slate-400">
                    <span>FX Spd: <strong className="text-slate-200">{b.spreadBps.forex}bp</strong></span>
                    <span>
                      Comm:{' '}
                      <strong className="text-slate-200">
                        {b.commissionPerLotPerSideUsd > 0
                          ? `$${(b.commissionPerLotPerSideUsd * 2).toFixed(0)}/lot`
                          : b.feeBps > 0
                            ? `${b.feeBps}bp`
                            : '$0'}
                      </strong>
                    </span>
                    <span>Leverage: <strong className="text-slate-200">1:{b.fxLeverage}</strong></span>
                    <span>Stop-Out: <strong className="text-slate-200">{b.stopOutPct}%</strong></span>
                  </div>
                  <p className="text-[11px] text-slate-500 line-clamp-2">{b.notes}</p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Risk Management Limits */}
      {settingsTab === 'trading' && riskLimits && (
        <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Paper Execution Risk Mode &amp; Limits</h3>
              <p className="text-xs text-slate-400">
                {paperRiskMode === 'mt5_free'
                  ? 'MT5 Free Mode active: risk caps below (exposure, daily loss, drawdown) act as advisory warnings — only Free Margin & Kill Switch block orders. Paper Ticket still requires SL/TP by default unless you explicitly confirm the UNPROTECTED paper override.'
                  : 'Strict Mode active: limits below (including symbol exposure cap) and mandatory SL/TP are hard-blocked before opening any paper order.'}
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-[#0A0D12] border border-white/10 p-1 text-xs">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.setPaperRiskMode('mt5_free');
                    setPaperRiskMode(res.riskMode);
                    emitPortfolioChanged();
                    flash('Switched to MT5 Free Mode (advisory risk caps; Ticket still requires SL/TP unless UNPROTECTED override is confirmed).', true);
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Could not update risk mode', false);
                  }
                }}
                className={`h-7 px-2.5 rounded-md font-medium cursor-pointer ${
                  paperRiskMode === 'mt5_free'
                    ? 'bg-emerald-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                MT5 Free Mode
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.setPaperRiskMode('strict');
                    setPaperRiskMode(res.riskMode);
                    emitPortfolioChanged();
                    flash('Switched to Strict Risk Mode (server hard-blocks exposure/risk breaches & requires SL/TP).', true);
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Could not update risk mode', false);
                  }
                }}
                className={`h-7 px-2.5 rounded-md font-medium cursor-pointer ${
                  paperRiskMode === 'strict'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Strict Blocks
              </button>
            </div>
          </div>
          <form onSubmit={(e) => void handleSaveRiskLimits(e)} className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: 'Max Risk/Trade %', key: 'maxRiskPerTradePct', step: 0.25 },
                { label: 'Max Daily Loss %', key: 'maxDailyLossPct', step: 0.5 },
                { label: 'Max Drawdown %', key: 'maxDrawdownPct', step: 1 },
                { label: 'Max Open Positions', key: 'maxOpenPositions', step: 1 },
                { label: 'Max Leverage', key: 'maxLeverage', step: 1 },
                {
                  label:
                    paperRiskMode === 'strict'
                      ? 'Max Symbol Exp % (Hard)'
                      : 'Max Symbol Exp % (Advisory)',
                  key: 'maxSymbolExposurePct',
                  step: 5,
                },
              ].map((f) => (
                <div key={f.key}>
                  <label className="block text-[11px] text-slate-400 mb-1">{f.label}</label>
                  <input
                    type="number"
                    step={f.step}
                    value={Number(riskLimits[f.key as keyof RiskLimits] ?? 0)}
                    onChange={(e) =>
                      setRiskLimits((prev) =>
                        prev ? { ...prev, [f.key]: Number(e.target.value) } : prev,
                      )
                    }
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-xs text-slate-100"
                  />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={riskLimits.blockDuringHighImpactNews}
                  onChange={(e) =>
                    setRiskLimits((prev) =>
                      prev ? { ...prev, blockDuringHighImpactNews: e.target.checked } : prev,
                    )
                  }
                />
                <span>Block new entries near high-impact macro releases</span>
              </label>
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                Save Risk Limits
              </button>
            </div>
          </form>
        </section>
      )}

      {/* TAB 2: SECURITY — Account Security, Password, MFA & Sessions */}
      {settingsTab === 'security' && (
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Lock className="h-4 w-4 text-emerald-400" />
              <span>Account Security &amp; Sessions (@{user.username})</span>
            </h3>
            {user.passwordUpgradeRecommended && (
              <p className="text-xs text-amber-300 mt-1">
                Legacy password hash detected. Change your password below to upgrade to a stronger 12+ character hash.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void api.logoutAllDevices(true).then(() => onLogout())}
            className="h-9 px-3 rounded-lg bg-[#171E27] border border-white/10 text-xs text-slate-200 hover:text-rose-300 cursor-pointer"
          >
            Log out all devices
          </button>
        </div>

        {/* Password change */}
        <form
          onSubmit={(e) => void handleChangePassword(e)}
          className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-3 border-t border-white/8 items-end"
        >
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Current Password</label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">New Password (min 12)</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300 h-9 cursor-pointer">
            <input
              type="checkbox"
              checked={revokeOtherSessions}
              onChange={(e) => setRevokeOtherSessions(e.target.checked)}
            />
            <span>Revoke other sessions</span>
          </label>
          <button
            type="submit"
            className="h-9 px-4 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/12 text-xs font-semibold text-slate-100 cursor-pointer"
          >
            Update Password
          </button>
        </form>

        {/* TOTP MFA */}
        <div className="pt-3 border-t border-white/8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Smartphone className="h-4 w-4 text-emerald-400" />
              <span>Two-Factor Authentication (TOTP MFA):</span>
              <span className={mfaEnabled ? 'text-emerald-400' : 'text-slate-400'}>
                {mfaEnabled ? 'Enabled' : 'Disabled'}
              </span>
            </div>
            {!mfaEnabled && !mfaSetupData && (
              <button
                type="button"
                onClick={() => void handleMfaSetup()}
                className="h-8 px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-300 cursor-pointer"
              >
                Enable 2FA
              </button>
            )}
          </div>

          {mfaSetupData && (
            <form
              onSubmit={(e) => void handleMfaVerify(e)}
              className="rounded-lg bg-[#0A0D12] border border-white/10 p-3.5 space-y-3 text-xs"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-slate-400">Authenticator Secret (Base32):</div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(mfaSetupData.secret);
                      flash('Authenticator secret copied to clipboard.', true);
                    }}
                    className="px-2 py-1 rounded bg-[#171E27] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="h-3 w-3" />
                    Copy Secret
                  </button>
                </div>
                <div className="font-mono-num text-emerald-300 select-all break-all">
                  {mfaSetupData.secret}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-[11px] text-slate-500 break-all flex-1 min-w-0">
                    {mfaSetupData.otpauthUri}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(mfaSetupData.otpauthUri);
                      flash('OTPAuth URI copied to clipboard.', true);
                    }}
                    className="px-2 py-1 rounded bg-[#171E27] text-slate-300 text-[11px] shrink-0 cursor-pointer"
                  >
                    Copy URI
                  </button>
                </div>
              </div>
              <div>
                <div className="text-slate-400">One-Time Recovery Codes (store safely):</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono-num text-slate-200 mt-1">
                  {mfaSetupData.recoveryCodes.map((c) => (
                    <span key={c} className="px-2 py-1 rounded bg-[#11161D] border border-white/8">
                      {c}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="Enter 6-digit TOTP code"
                  inputMode="numeric"
                  className="h-9 px-3 rounded-lg bg-[#11161D] border border-white/12 font-mono-num text-xs text-slate-100"
                />
                <button
                  type="submit"
                  className="h-9 px-4 rounded-lg bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                >
                  Verify &amp; Activate
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMfaSetupData(null);
                    setMfaCode('');
                  }}
                  className="h-9 px-3 rounded-lg bg-[#171E27] text-slate-300 text-xs cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {mfaEnabled && (
            <form onSubmit={(e) => void handleMfaDisable(e)} className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={mfaDisablePassword}
                onChange={(e) => setMfaDisablePassword(e.target.value)}
                placeholder="Confirm password to disable 2FA"
                className="h-8 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
              />
              <button
                type="submit"
                className="h-8 px-3 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-300 cursor-pointer"
              >
                Disable 2FA
              </button>
            </form>
          )}
        </div>

        {/* Active Sessions */}
        {sessions.length > 0 && (
          <div className="pt-3 border-t border-white/8 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-200">
                Active Sessions ({sessions.length})
              </div>
              {sessions.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    void api.logoutAllDevices(false).then((res) => {
                      flash(
                        `Revoked ${res.revoked ?? sessions.length - 1} other active session(s).`,
                        true,
                      );
                      void loadAll();
                    })
                  }
                  className="h-7 px-2.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25 cursor-pointer"
                >
                  Revoke All Other Sessions
                </button>
              )}
            </div>
            <div className="divide-y divide-white/6">
              {sessions.map((s) => (
                <div
                  key={s.tokenPrefix}
                  className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <span className="font-medium text-slate-100">
                      {s.device || 'Unknown device'}
                    </span>{' '}
                    <span className="font-mono-num text-[11px] text-slate-400">
                      ({s.tokenPrefix}…)
                    </span>{' '}
                    {s.isCurrent && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                        Current
                      </span>
                    )}
                    <div className="text-[11px] text-slate-500 font-mono-num">
                      {s.ip || 'unknown IP'} · last seen {fmtTimestamp(s.lastSeenAt ?? s.createdAt)} (
                      {fmtRelativeTime(s.lastSeenAt ?? s.createdAt)})
                    </div>
                  </div>
                  {!s.isCurrent && (
                    <button
                      type="button"
                      onClick={() =>
                        void api.revokeSession(s.tokenPrefix).then(() => {
                          flash('Session revoked.', true);
                          void loadAll();
                        })
                      }
                      className="h-7 px-2.5 rounded bg-[#171E27] text-slate-300 hover:text-rose-300 cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
      )}

      {/* TAB 2: SECURITY — Encryption Vault */}
      {settingsTab === 'security' && (
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-emerald-400" />
              <span>Encryption Vault</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Vault Status:{' '}
              {!vaultLoaded ? (
                <span className="text-slate-400">Checking vault status...</span>
              ) : vaultStatus?.ready ? (
                <span className="text-emerald-400 font-semibold">Ready (AES-256-GCM)</span>
              ) : (
                <span className="text-rose-400 font-semibold">
                  {vaultStatus?.status ?? 'unavailable'}
                  {vaultStatus?.error ? ` — ${vaultStatus.error}` : ''}
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {user.isOwner && vaultStatus && !vaultStatus.ready && (
              <button
                type="button"
                onClick={() => void handleRepairVault()}
                className="h-9 px-3.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs font-medium text-amber-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>Repair Empty Vault Key</span>
              </button>
            )}
            {user.isOwner && vaultStatus?.canRotate && (
              <button
                type="button"
                onClick={() => void handleRotateVaultKey()}
                className="h-9 px-3.5 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Rotate Vault Key</span>
              </button>
            )}
          </div>
        </div>

        {rotatedKeyOut && (
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-200">
            Update <code className="font-mono-num">VAULT_KEY</code> in your environment if env-managed:{' '}
            <code className="font-mono-num break-all select-all">{rotatedKeyOut}</code>
          </div>
        )}
      </section>
      )}

      {/* TAB 3: ACCOUNTS & INVITES — Invites & Workspace Users */}
      {settingsTab === 'accounts' && (
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-200">Registration Invites</div>
              <div className="text-[11px] text-slate-400">
                {user.isOwner
                  ? 'Public registration is disabled. Single-use invite codes grant workspace registration access only (no referral credit or bonus).'
                  : user.inviteOutcome || 'Invite codes grant workspace registration access only (no referral credit or bonus). Only the workspace owner can generate invites.'}
              </div>
            </div>
            {user.isOwner && (
              <button
                type="button"
                onClick={() => void handleCreateInvite()}
                className="h-8 px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Generate Invite</span>
              </button>
            )}
          </div>

          {user.isOwner && generatedInviteCode && (
              <div className="rounded-lg bg-[#0A0D12] border border-emerald-500/35 p-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="font-mono-num text-emerald-300 select-all">
                  {generatedInviteCode}
                </span>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(generatedInviteCode)}
                  className="px-2 py-1 rounded bg-[#171E27] text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  Copy
                </button>
              </div>
            )}

            {user.isOwner && invites.length > 0 && (
              <div className="divide-y divide-white/6 text-xs">
                {invites.map((inv) => (
                  <div key={inv.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-mono-num text-slate-200">{inv.codePreview}</span>{' '}
                      <span className="text-slate-500">
                        {inv.usedAt ? '· used' : `· expires ${new Date(inv.expiresAt).toLocaleString()}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void api.deleteInvite(inv.id).then(loadAll)}
                      className="text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
        </div>

        {/* Owner User Management & Audited Password Reset */}
        {user.isOwner && (
          <div className="pt-3 border-t border-white/8 space-y-3">
            <div>
              <div className="text-xs font-semibold text-slate-200">
                Workspace Users &amp; Locked-Out Password Reset
              </div>
              <div className="text-[11px] text-slate-400">
                Resetting a user&apos;s password hashes with PBKDF2-SHA256, revokes all their active sessions, clears lockouts, and writes an audit entry.
              </div>
            </div>

            {workspaceUsers.length > 0 && (
              <div className="divide-y divide-white/6 text-xs">
                {workspaceUsers.map((u) => (
                  <div key={u.id} className="py-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-semibold text-slate-100">@{u.username}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#0A0D12] border border-white/10 text-[10px] text-slate-300">
                          {u.isOwner ? 'Owner' : 'Invited User'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] border ${
                            u.mfaEnabled
                              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                              : 'bg-[#0A0D12] border-white/10 text-slate-400'
                          }`}
                        >
                          2FA {u.mfaEnabled ? 'On' : 'Off'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setResetTargetUserId(resetTargetUserId === u.id ? null : u.id);
                          setResetPasswordInput('');
                          setResetReasonInput('');
                        }}
                        className="h-7 px-2.5 rounded bg-[#171E27] hover:bg-white/10 border border-white/10 text-[11px] text-amber-300 cursor-pointer"
                      >
                        {resetTargetUserId === u.id ? 'Cancel Reset' : 'Reset Password'}
                      </button>
                    </div>

                    {resetTargetUserId === u.id && (
                      <form
                        onSubmit={(e) => void handleAdminResetPassword(e)}
                        className="rounded-lg bg-[#0A0D12] border border-amber-500/30 p-3 flex flex-wrap items-end gap-2"
                      >
                        <div className="flex-1 min-w-[180px]">
                          <label className="block text-[10px] text-slate-400 mb-1">
                            New Password for @{u.username} (min 12 chars)
                          </label>
                          <input
                            type="password"
                            value={resetPasswordInput}
                            onChange={(e) => setResetPasswordInput(e.target.value)}
                            placeholder="Set temporary 12+ char password"
                            className="w-full h-8 px-2.5 rounded bg-[#11161D] border border-white/12 text-xs text-slate-100"
                          />
                        </div>
                        <div className="flex-1 min-w-[160px]">
                          <label className="block text-[10px] text-slate-400 mb-1">
                            Audit Reason
                          </label>
                          <input
                            value={resetReasonInput}
                            onChange={(e) => setResetReasonInput(e.target.value)}
                            placeholder="e.g. User locked out after invite signup"
                            className="w-full h-8 px-2.5 rounded bg-[#11161D] border border-white/12 text-xs text-slate-100"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={resetSubmitting}
                          className="h-8 px-3.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          {resetSubmitting ? 'Resetting...' : 'Confirm Reset'}
                        </button>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            )}

            {resetAudit.length > 0 && (
              <details className="pt-2 border-t border-white/6 text-xs">
                <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
                  Password Reset Audit Log ({resetAudit.length})
                </summary>
                <div className="mt-2 space-y-1 text-[11px] text-slate-400">
                  {resetAudit.slice(0, 10).map((entry) => (
                    <div key={entry.id} className="flex flex-wrap justify-between gap-2">
                      <span>
                        <strong className="text-amber-300">@{entry.targetUsername}</strong> reset by{' '}
                        @{entry.actorUsername}
                        {entry.reason ? ` — ${entry.reason}` : ''} ({entry.revokedSessions} sessions revoked)
                      </span>
                      <span className="text-slate-500">{fmtRelativeTime(entry.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
      </section>
      )}

      {/* TAB 4: NOTIFICATIONS — Notification Preferences & Telegram Delivery */}
      {settingsTab === 'notifications' && notifPrefs && (
        <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Bell className="h-4 w-4 text-emerald-400" />
            <span>Notification Preferences &amp; Telegram Delivery</span>
          </div>
          <form onSubmit={(e) => void handleSaveNotifPrefs(e)} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Minimum Signal Grade</label>
                <select
                  value={notifPrefs.minGrade}
                  onChange={(e) =>
                    setNotifPrefs({ ...notifPrefs, minGrade: e.target.value as Grade })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-slate-100"
                >
                  <option value="A">Grade A only</option>
                  <option value="B">Grade B+</option>
                  <option value="C">Grade C+</option>
                  <option value="D">All (Grade D+)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Quiet Hours Start (UTC)</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={notifPrefs.quietStartUtc}
                  onChange={(e) =>
                    setNotifPrefs({ ...notifPrefs, quietStartUtc: Number(e.target.value) })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Quiet Hours End (UTC)</label>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={notifPrefs.quietEndUtc}
                  onChange={(e) =>
                    setNotifPrefs({ ...notifPrefs, quietEndUtc: Number(e.target.value) })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 font-mono-num text-slate-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifPrefs.quietHoursEnabled}
                  onChange={(e) =>
                    setNotifPrefs({ ...notifPrefs, quietHoursEnabled: e.target.checked })
                  }
                />
                <span>Enable quiet hours (critical margin/risk alerts bypass)</span>
              </label>
              {(Object.keys(notifPrefs.categories) as Array<keyof NotificationPreferences['categories']>).map(
                (cat) => (
                  <label key={cat} className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifPrefs.categories[cat]}
                      onChange={(e) =>
                        setNotifPrefs({
                          ...notifPrefs,
                          categories: { ...notifPrefs.categories, [cat]: e.target.checked },
                        })
                      }
                    />
                    <span className="capitalize">{cat.replace('_', ' ')}</span>
                  </label>
                ),
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-white/8 items-end">
              <label className="flex items-center gap-2 text-slate-200 h-9 cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifPrefs.telegramEnabled}
                  onChange={(e) =>
                    setNotifPrefs({ ...notifPrefs, telegramEnabled: e.target.checked })
                  }
                />
                <span>Telegram Bot Alerts</span>
              </label>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] text-slate-400">
                    Telegram Chat ID{' '}
                    {notifPrefs.telegramChatIdConfigured ? (
                      <span className="text-emerald-400">(configured)</span>
                    ) : null}
                  </label>
                  {notifPrefs.telegramChatIdConfigured && (
                    <button
                      type="button"
                      onClick={() => void handleClearTelegramField('chatId')}
                      className="text-[10px] text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  autoComplete="off"
                  value={telegramChatIdInput}
                  onChange={(e) => setTelegramChatIdInput(e.target.value)}
                  placeholder={
                    notifPrefs.telegramChatIdConfigured
                      ? 'Saved (enter new ID to replace)'
                      : 'Enter Telegram chat ID'
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-slate-100"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] text-slate-400">
                    Bot Token{' '}
                    {notifPrefs.telegramBotConfigured ? (
                      <span className="text-emerald-400">(configured)</span>
                    ) : null}
                  </label>
                  {notifPrefs.telegramBotConfigured && (
                    <button
                      type="button"
                      onClick={() => void handleClearTelegramField('botToken')}
                      className="text-[10px] text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  autoComplete="off"
                  value={telegramTokenInput}
                  onChange={(e) => setTelegramTokenInput(e.target.value)}
                  placeholder={
                    notifPrefs.telegramBotConfigured
                      ? 'Saved (enter new token to replace)'
                      : 'Paste bot token'
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[#0A0D12] border border-white/12 text-slate-100"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
              >
                Save Notification Preferences
              </button>
            </div>
          </form>
        </section>
      )}

      {/* TAB 1: TRADING & RISK — Broker Connections Vault */}
      {settingsTab === 'trading' && (
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Broker Connections Vault</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              AES-256-GCM encrypted credentials. Live real-money order routing is intentionally disabled.
            </p>
          </div>
          {brokers.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAddBroker(!showAddBroker)}
              className="h-9 px-3.5 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showAddBroker ? 'Cancel' : 'Add Broker'}</span>
            </button>
          )}
        </div>

        {vaultLoaded && (!vaultStatus?.ready || !mfaEnabled) && (
          <div className="rounded-lg bg-rose-500/12 border border-rose-500/35 px-3.5 py-2.5 text-xs text-rose-200 space-y-1">
            <div className="font-semibold text-rose-300">
              Live Broker Credentials Blocked
            </div>
            {!vaultStatus?.ready && (
              <div>
                • Credential vault status is <strong>{vaultStatus?.status ?? 'unavailable'}</strong>
                {vaultStatus?.error ? ` (${vaultStatus.error})` : ''}. Vault must be healthy before saving broker credentials.
              </div>
            )}
            {vaultStatus?.ready && (
              <div className="text-emerald-300">
                • Credential vault status: <strong>Ready (AES-256-GCM)</strong> — Paper/Sandbox credentials can be saved encrypted.
              </div>
            )}
            {!mfaEnabled && (
              <div>
                • Two-factor authentication (2FA) is <strong>disabled</strong>. Enable TOTP 2FA in Account Security above before connecting Live broker credentials.
              </div>
            )}
          </div>
        )}

        {showAddBroker && brokers.length > 0 && (
          <form onSubmit={(e) => void handleCreateConnection(e)} className="space-y-3 pt-2 border-t border-white/8">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Broker</label>
                <select
                  value={selectedBrokerId}
                  onChange={(e) => {
                    setSelectedBrokerId(e.target.value);
                    setCreds({});
                  }}
                  className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                >
                  {brokers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} (
                      {b.verificationSupport === 'verified_rest_read'
                        ? 'Verified Read-Only'
                        : 'Format-Validated Only'}
                      )
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Label</label>
                <input
                  value={connName}
                  onChange={(e) => setConnName(e.target.value)}
                  placeholder={selectedBroker?.name || 'Connection name'}
                  className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Environment</label>
                <select
                  value={connEnv}
                  onChange={(e) => setConnEnv(e.target.value as 'paper' | 'live')}
                  className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                >
                  <option value="paper">Paper / Sandbox</option>
                  <option value="live" disabled={!vaultStatus?.ready || !mfaEnabled}>
                    Live (Read-Only){!vaultStatus?.ready || !mfaEnabled ? ' — Requires Vault + 2FA' : ''}
                  </option>
                </select>
              </div>
            </div>

            {selectedBroker?.notes && (
              <p className="text-[11px] text-slate-400">{selectedBroker.notes}</p>
            )}

            {selectedBroker && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {selectedBroker.fields.map((f) => (
                  <div key={f.key}>
                    <label className="block text-[11px] text-slate-400 mb-1">{f.label}</label>
                    <input
                      type={f.secret ? 'password' : 'text'}
                      value={creds[f.key] || ''}
                      onChange={(e) =>
                        setCreds((prev) => ({ ...prev, [f.key]: e.target.value }))
                      }
                      placeholder={f.placeholder}
                      className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!vaultStatus?.ready || (connEnv === 'live' && !mfaEnabled)}
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Save Connection</span>
              </button>
            </div>
          </form>
        )}

        {connections.length > 0 && (
          <div className="divide-y divide-white/6 border-t border-white/8 pt-2">
            {connections.map((c) => {
              const supportLabel =
                c.broker?.verificationSupport === 'verified_rest_read'
                  ? 'Verified Read-Only'
                  : 'Format-Validated Only';
              return (
                <div
                  key={c.id}
                  className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="font-medium text-slate-100 flex flex-wrap items-center gap-2">
                      <span>{c.name}</span>
                      <span className="text-slate-400">
                        {c.broker?.name || c.brokerId} ({c.environment})
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#0A0D12] border border-white/10 text-[10px] text-slate-300">
                        {supportLabel}
                      </span>
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      Status: <span className={c.decryptError ? 'text-rose-400' : 'text-slate-300'}>{c.status}</span>
                      {c.lastTestMessage ? ` · ${c.lastTestMessage}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await api.testConnection(c.id);
                          flash(res.message, res.ok);
                        } catch (err) {
                          flash(err instanceof Error ? err.message : 'Test failed', false);
                        }
                        void loadAll();
                      }}
                      className="h-8 px-3 rounded-lg bg-[#171E27] text-slate-200 hover:bg-white/10 cursor-pointer"
                    >
                      Test
                    </button>
                    <button
                      type="button"
                      onClick={() => void api.deleteConnection(c.id).then(loadAll)}
                      className="h-8 px-2.5 rounded-lg bg-[#171E27] text-slate-400 hover:text-rose-400 cursor-pointer"
                      aria-label="Delete connection"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* TAB 3: ACCOUNTS & INVITES — Install App & Sign Out */}
      {settingsTab === 'accounts' && (
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-slate-100">
            Signed in as @{user.username} {user.isOwner ? '(Owner)' : ''}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            All chats, journal entries, paper accounts, and signals are isolated to your account.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onLogout}
            className="h-10 px-4 rounded-xl bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </section>
      )}
    </div>
  );
}
