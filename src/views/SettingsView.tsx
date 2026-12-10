import { useEffect, useState, type FormEvent } from 'react';
import { LogOut, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { BrokerConnection, BrokerDefinition } from '../lib/types';

interface SettingsViewProps {
  username: string;
  killSwitchEngaged: boolean;
  onKillSwitchChange: (engaged: boolean) => void;
  onLogout: () => void;
}

export function SettingsView({
  username,
  killSwitchEngaged,
  onKillSwitchChange,
  onLogout,
}: SettingsViewProps) {
  const [brokers, setBrokers] = useState<BrokerDefinition[]>([]);
  const [connections, setConnections] = useState<BrokerConnection[]>([]);
  const [selectedBrokerId, setSelectedBrokerId] = useState('');
  const [connName, setConnName] = useState('');
  const [connEnv, setConnEnv] = useState<'paper' | 'live'>('paper');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  const loadData = async () => {
    try {
      const [bRes, cRes] = await Promise.all([api.listBrokers(), api.listConnections()]);
      setBrokers(bRes.brokers || []);
      setConnections(cRes.connections || []);
      if (!selectedBrokerId && bRes.brokers?.length) {
        setSelectedBrokerId(bRes.brokers[0].id);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const selectedBroker = brokers.find((b) => b.id === selectedBrokerId) ?? brokers[0];

  const handleToggleKillSwitch = async () => {
    try {
      const res = await api.setKillSwitch(!killSwitchEngaged);
      onKillSwitchChange(!!res.engaged);
    } catch {
      // ignore
    }
  };

  const handleCreateConnection = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedBroker) return;
    setStatusMsg('');
    try {
      await api.createConnection({
        brokerId: selectedBroker.id,
        name: connName.trim() || selectedBroker.name,
        environment: connEnv,
        credentials: creds,
      });
      setConnName('');
      setCreds({});
      setShowAddForm(false);
      setStatusMsg('Connection saved securely.');
      void loadData();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not save connection');
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-6 pb-8 space-y-5">
      {/* Trading Kill Switch */}
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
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
              ? 'Order execution and broker connection tests are currently halted.'
              : 'Paper execution and scheduled monitoring are active.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleToggleKillSwitch()}
          className={`h-10 px-4 rounded-xl text-xs font-semibold cursor-pointer ${
            killSwitchEngaged
              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
              : 'bg-rose-600 hover:bg-rose-500 text-white'
          }`}
        >
          {killSwitchEngaged ? 'Release Kill Switch' : 'Engage Kill Switch'}
        </button>
      </section>

      {/* Broker Connections Vault */}
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Broker Connections</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Encrypted credentials scoped strictly to your account.
            </p>
          </div>
          {brokers.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAddForm(!showAddForm)}
              className="h-9 px-3.5 rounded-lg bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showAddForm ? 'Cancel' : 'Add Broker'}</span>
            </button>
          )}
        </div>

        {showAddForm && brokers.length > 0 && (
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
                      {b.name}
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
                  <option value="live">Live</option>
                </select>
              </div>
            </div>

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
                      className="w-full h-10 px-3 rounded-lg bg-[#0A0D12] border border-white/12 text-xs text-slate-100"
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-400">{statusMsg}</span>
              <button
                type="submit"
                className="h-10 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Connection</span>
              </button>
            </div>
          </form>
        )}

        {connections.length > 0 && (
          <div className="divide-y divide-white/6 border-t border-white/8 pt-2">
            {connections.map((c) => (
              <div key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-medium text-slate-100">
                    {c.name} · <span className="text-slate-400">{c.brokerName} ({c.environment})</span>
                  </div>
                  <div className="text-slate-400 mt-0.5">
                    Status: {c.status} {c.lastTestMsg ? `· ${c.lastTestMsg}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.testConnection(c.id).catch(() => null);
                      if (res) setStatusMsg(res.message);
                      void loadData();
                    }}
                    className="h-8 px-3 rounded-lg bg-[#171E27] text-slate-200 hover:bg-white/10 cursor-pointer"
                  >
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => void api.deleteConnection(c.id).then(loadData)}
                    className="h-8 px-2.5 rounded-lg bg-[#171E27] text-slate-400 hover:text-rose-400 cursor-pointer"
                    aria-label="Delete connection"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Account Session */}
      <section className="rounded-xl bg-[#11161D] border border-white/8 p-5 flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-slate-100">Signed in as @{username}</div>
          <p className="text-xs text-slate-400 mt-0.5">
            All chats, memories, paper accounts, and signals are private to this session.
          </p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="h-10 px-4 rounded-xl bg-[#171E27] hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-2 cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign out</span>
        </button>
      </section>
    </div>
  );
}
