"use client";

import { useState, useEffect } from "react";
import { ArrowRight, LogOut, BarChart3, Settings as SettingsIcon, ShieldAlert, RefreshCw, Play, Plus } from "lucide-react";
import { apiGet, apiPost, apiPut, apiDelete, getToken, removeToken } from "@/lib/api";
import { GlossyCard } from "@/components/GlossyCard";
import { GlossyButton } from "@/components/GlossyButton";
import { useAuth } from "@/context/AuthContext";

interface Decision {
  id: string;
  symbol: string;
  side: string;
  agent: string;
  confidence: number;
  reasoning: string;
  executed: boolean;
  createdAt: string;
  fallback?: boolean;
}

interface Position {
  id: string;
  symbol: string;
  side: string;
  entryPrice: number;
  quantity: number;
  leverage: number;
  slPrice: number | null;
  tpPrice: number | null;
  status: string;
  pnl: number;
  openedAt: string;
  closedAt: string | null;
}

interface Report {
  id: string;
  periodStart: string;
  periodEnd: string;
  balance: number;
  pnl4h: number;
  openPositions: number;
  watchlist: string[];
  createdAt: string;
}

const TABS = [
  { key: "dashboard", label: "Dashboard", icon: BarChart3 },
  { key: "settings", label: "Settings", icon: SettingsIcon },
  { key: "agents", label: "Agents", icon: ShieldAlert },
];

const pnlColor = (v: number) => (v >= 0 ? "text-emerald-600" : "text-rose-600");
const sideColor = (s: string) => (s === "BUY" ? "text-emerald-600" : s === "SELL" ? "text-rose-600" : "text-gray-600");
const statusColor = (s: string) => (s === "open" ? "text-emerald-600" : "text-gray-600");

function SummaryCard({ title, value, sub, icon: Icon, color }: { title: string; value: React.ReactNode; sub?: string; icon: any; color: string }) {
  return (
    <GlossyCard className="p-5">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">{title}</p>
          <div className="text-2xl font-bold text-gray-800 mt-1">{value}</div>
          {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
        </div>
        <div className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-sm" style={{ background: color }}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
    </GlossyCard>
  );
}

export default function DashboardPage() {
  const { user, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState("dashboard");
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [agentPerf, setAgentPerf] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const [d, p, r, a] = await Promise.all([
        apiGet("/api/decisions?limit=50"),
        apiGet("/api/positions?limit=50"),
        apiGet("/api/reports?limit=20"),
        apiGet("/api/agents/performance"),
      ]);
      setDecisions(d.decisions || []);
      setPositions(p.positions || []);
      setReports(r.reports || []);
      setAgentPerf(a.ok ? a : null);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const totalPnl = reports.reduce((a, b) => a + b.pnl4h, 0);

  const handleSignOut = () => {
    signOut();
    removeToken();
    window.location.assign("/");
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-indigo-50 to-blue-50">
      <header className="sticky top-0 z-20 bg-white/60 backdrop-blur-md border-b border-white/60">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white shadow-sm">
              <BarChart3 className="w-5 h-5" />
            </div>
            <span className="font-bold text-xl text-gray-800 tracking-tight">Binance Trader</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-600 hidden md:inline">{user?.email}</span>
            <GlossyButton variant="ghost" onClick={handleSignOut}>
              <LogOut className="w-4 h-4 mr-2" /> Sign out
            </GlossyButton>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex gap-1 mb-8">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <GlossyButton
                key={t.key}
                variant={active ? "primary" : "ghost"}
                onClick={() => setActiveTab(t.key)}
                className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
              >
                <Icon className="w-4 h-4" />
                <span className={active ? "font-semibold" : ""}>{t.label}</span>
              </GlossyButton>
            );
          })}
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 mb-6 text-rose-700 text-sm flex items-center gap-2">
            <span>⚠️</span> {error}
            <button onClick={load} className="ml-auto underline text-blue-600">Retry</button>
          </div>
        )}

        {activeTab === "dashboard" && (
          <DashboardContent
            decisions={decisions}
            setDecisions={setDecisions}
            positions={positions}
            reports={reports}
            totalPnl={totalPnl}
            loading={loading}
            onRefresh={load}
          />
        )}

        {activeTab === "settings" && <SettingsTab onRefresh={load} />}

        {activeTab === "agents" && <AgentsTab agentPerf={agentPerf} loading={loading} onRefresh={load} />}
      </div>
    </div>
  );
}

function DashboardContent({
  decisions,
  setDecisions,
  positions,
  reports,
  totalPnl,
  loading,
  onRefresh,
}: {
  decisions: Decision[];
  setDecisions: (val: Decision[]) => void;
  positions: Position[];
  reports: Report[];
  totalPnl: number;
  loading: boolean;
  onRefresh: () => void;
}) {
  const [analyzeSymbol, setAnalyzeSymbol] = useState("BTCUSDT");
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeResult, setAnalyzeResult] = useState<string | null>(null);
  const [clearingDecisions, setClearingDecisions] = useState(false);

  const handleClearDecisions = async () => {
    if (!window.confirm("Clear all decision traces? This cannot be undone.")) return;
    setClearingDecisions(true);
    try {
      await apiDelete("/api/decisions");
      setDecisions([]);
      onRefresh();
    } catch (err: any) {
      setAnalyzeResult(`Failed to clear decisions: ${err?.message ?? "unknown error"}`);
    } finally {
      setClearingDecisions(false);
    }
  };

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setAnalyzeResult(null);
    try {
      const res = await apiPost("/api/analyze", { symbol: analyzeSymbol, interval: "1h" });
      setAnalyzeResult(`Queued analysis for ${res.symbol ?? analyzeSymbol} (job ${res.jobId})`);
      // Refresh decisions after a short delay to let agents process
      setTimeout(() => {
        onRefresh();
      }, 3000);
    } catch (err: any) {
      const message = err?.message ?? "unknown error";
      setAnalyzeResult(
        message === "Settings not configured"
          ? "Settings not configured. Save your Binance API key and secret in Settings, then retry."
          : `Analysis failed: ${message}`
      );
    } finally {
      setAnalyzing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mb-4" />
        <p className="text-gray-600">Loading your dashboard...</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <GlossyCard className="p-6">
        <div className="flex flex-col md:flex-row md:items-center gap-4">
          <div className="flex items-center gap-3">
            <Play className="w-5 h-5 text-blue-600" />
            <span className="font-bold text-gray-800">Run Agent Analysis</span>
          </div>
          <div className="flex items-center gap-2 w-full md:w-auto">
            <input
              value={analyzeSymbol}
              onChange={(e) => setAnalyzeSymbol(e.target.value.toUpperCase())}
              placeholder="BTCUSDT"
              className="px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none w-full md:w-32"
            />
            <GlossyButton onClick={handleAnalyze} disabled={analyzing}>
              {analyzing ? "Running..." : "Analyze"} <Play className="ml-2 w-4 h-4" />
            </GlossyButton>
          </div>
          {analyzeResult && (
            <p className={`text-sm ${analyzeResult.startsWith("Analysis failed") ? "text-rose-600" : "text-emerald-600"} font-medium`}>
              {analyzeResult}
            </p>
          )}
        </div>
      </GlossyCard>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard title="Open Positions" value={positions.length} icon={BarChart3} color="bg-blue-500" />
        <SummaryCard title="Total PnL (4h)" value={`${totalPnl.toFixed(2)} USDT`} sub={totalPnl >= 0 ? "Profit" : "Loss"} icon={BarChart3} color={totalPnl >= 0 ? "bg-emerald-500" : "bg-rose-500"} />
        <SummaryCard title="Decisions (24h)" value={decisions.length} icon={ShieldAlert} color="bg-indigo-500" />
        <SummaryCard title="Latest Balance" value={reports[0]?.balance?.toFixed(2) ?? "—"} sub="USDT" icon={BarChart3} color="bg-purple-500" />
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-800">Positions</h2>
          <GlossyButton variant="ghost" onClick={onRefresh}>
            <RefreshCw className="w-4 h-4 mr-2" /> Refresh
          </GlossyButton>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Side</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Entry</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Qty</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">SL</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">TP</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Status</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">PnL</th>
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-gray-500">No open positions</td>
                </tr>
              ) : (
                positions.map((p) => (
                  <tr key={p.id} className="border-b border-gray-100/50 hover:bg-gray-50/50">
                    <td className="px-4 py-3 font-medium text-gray-800">{p.symbol}</td>
                    <td className="px-4 py-3 text-sm font-medium {sideColor(p.side)}">{p.side}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{p.entryPrice.toFixed(2)}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{p.quantity.toFixed(6)}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{p.slPrice !== null ? p.slPrice.toFixed(2) : "—"}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{p.tpPrice !== null ? p.tpPrice.toFixed(2) : "—"}</td>
                    <td className="px-4 py-3 text-sm font-medium {statusColor(p.status)}">{p.status}</td>
                    <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(p.pnl)}`}>{p.pnl.toFixed(2)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-800">Recent Decisions</h2>
          <GlossyButton
            variant="ghost"
            onClick={handleClearDecisions}
            disabled={clearingDecisions}
            className="px-3 py-1.5 text-xs"
          >
            {clearingDecisions ? "Clearing..." : "Clear All"}
          </GlossyButton>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Date / Time</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Agent</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Side</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Conf.</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Executed</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Reasoning</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody>
              {decisions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-gray-500">No decisions yet</td>
                </tr>
              ) : (
                decisions.map((d) => {
                  const isError = d.reasoning.toLowerCase().includes("error") || d.reasoning.toLowerCase().includes("timeout") || Boolean(d.fallback);
                  return (
                    <tr
                      key={d.id}
                      className={`border-b border-gray-100/50 hover:bg-gray-50/50 ${isError ? "bg-rose-50" : ""}`}
                    >
                      <td className="px-4 py-2 text-xs text-gray-700">
                        {new Date(d.createdAt).toLocaleDateString()} {new Date(d.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="px-4 py-2 text-xs font-medium text-gray-800">{d.symbol}</td>
                      <td className="px-4 py-2 text-xs text-gray-600 capitalize">{d.agent}</td>
                      <td className={`px-4 py-2 text-xs font-medium ${sideColor(d.side)}`}>{d.side}</td>
                      <td className="px-4 py-2 text-xs text-gray-600">{d.confidence.toFixed(2)}</td>
                      <td className="px-4 py-2 text-xs">{d.executed ? "✅" : "—"}</td>
                      <td className="px-4 py-2 text-xs text-gray-600 max-w-[300px] truncate" title={d.reasoning}>
                        {d.reasoning}
                      </td>
                      <td className="px-4 py-2 text-xs">
                        <div className="flex gap-1">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(d.reasoning);
                            }}
                            className="text-blue-600 hover:text-blue-800 underline"
                            title="Copy reasoning"
                          >
                            Copy
                          </button>
                          {isError && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                navigator.clipboard.writeText(d.reasoning);
                              }}
                              className="text-rose-600 hover:text-rose-800 underline"
                              title="Copy error message"
                            >
                              Copy Error
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60">
          <h2 className="text-lg font-bold text-gray-800">4h Reports</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Period</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Balance</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">PnL 4h</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Open Pos.</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Watchlist</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Generated</th>
              </tr>
            </thead>
            <tbody>
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-gray-500">No reports yet</td>
                </tr>
              ) : (
                reports.map((r) => (
                  <tr key={r.id} className="border-b border-gray-100/50 hover:bg-gray-50/50">
                    <td className="px-4 py-3 font-medium text-gray-800">{new Date(r.periodStart).toLocaleDateString()}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{r.balance.toFixed(2)} USDT</td>
                    <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(r.pnl4h)}`}>{r.pnl4h.toFixed(2)}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{r.openPositions}</td>
                    <td className="px-4 py-3 text-sm text-gray-600">{r.watchlist.join(", ")}</td>
                    <td className="px-4 py-3 text-xs text-gray-500">{new Date(r.createdAt).toLocaleString()}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function SettingsTab({ onRefresh }: { onRefresh: () => void }) {
  const [settings, setSettings] = useState<any>(null);
  const [secrets, setSecrets] = useState({
    binanceApiKey: "",
    binanceApiSecret: "",
    aiApiKey: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiGet("/api/settings")
      .then((data) => {
        setSettings(data ?? {});
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await apiPut("/api/settings", {
        binanceMode: settings.binanceMode || "SPOT",
        testnet: settings.testnet ?? true,
        aiBaseUrl: settings.aiBaseUrl || undefined,
        aiModel: settings.aiModel || undefined,
        aiTemperature: settings.aiTemperature ?? 0.7,
        riskMaxAllocationPct: settings.riskMaxAllocationPct ?? 10,
        riskMaxOpenPositions: settings.riskMaxOpenPositions ?? 5,
        riskMaxLeverage: settings.riskMaxLeverage ?? 5,
        riskDailyDrawdownKillPct: settings.riskDailyDrawdownKillPct ?? 5,
        riskSlPct: settings.riskSlPct ?? 2,
        riskTpPct: settings.riskTpPct ?? 4,
        ...(secrets.binanceApiKey.trim()
          ? { binanceApiKey: secrets.binanceApiKey.trim() }
          : {}),
        ...(secrets.binanceApiSecret.trim()
          ? { binanceApiSecret: secrets.binanceApiSecret.trim() }
          : {}),
        ...(secrets.aiApiKey.trim() ? { aiApiKey: secrets.aiApiKey.trim() } : {}),
      });
      setSaved(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mx-auto mb-4" />
        <p className="text-center text-gray-600">Loading settings...</p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-8">
        <h2 className="text-lg font-bold text-gray-800 mb-6">Settings</h2>
        <p className="text-sm text-gray-500 mb-6">
          Configure your Binance API keys and risk parameters. These are encrypted and tied to your Google account.
        </p>

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-6 text-rose-700 text-sm">
            {error}
          </div>
        )}
        {saved && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-6 text-emerald-700 text-sm flex items-center gap-2">
            <span>✅</span> Settings saved successfully.
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance API Key</label>
              <input
                type="text"
                value={secrets.binanceApiKey}
                placeholder={settings.binanceApiKey ? "Saved — leave blank to keep" : "Required for first setup"}
                onChange={(e) => setSecrets({ ...secrets, binanceApiKey: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance API Secret</label>
              <input
                type="password"
                value={secrets.binanceApiSecret}
                placeholder={settings.binanceApiSecret ? "Saved — leave blank to keep" : "Required for first setup"}
                onChange={(e) => setSecrets({ ...secrets, binanceApiSecret: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-white/50 bg-white/30 p-5">
            <div>
              <h3 className="font-semibold text-gray-800">AI provider</h3>
              <p className="mt-1 text-sm text-gray-500">
                Add a provider URL, model, and API key for agent decisions. The key is encrypted; leave it blank to keep a saved key.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI API URL</label>
                <input
                  type="url"
                  value={settings.aiBaseUrl || ""}
                  placeholder="https://integrate.api.nvidia.com/v1"
                  onChange={(e) => setSettings({ ...settings, aiBaseUrl: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI Model</label>
                <input
                  type="text"
                  value={settings.aiModel || ""}
                  placeholder="nvidia/nemotron-3.5-lightning-30b-a3b"
                  onChange={(e) => setSettings({ ...settings, aiModel: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI API Key</label>
              <input
                type="password"
                value={secrets.aiApiKey}
                placeholder={settings.aiApiKey ? "Saved — leave blank to keep" : "Enter provider API key"}
                onChange={(e) => setSecrets({ ...secrets, aiApiKey: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
          </div>

          <div className="bg-white/50 rounded-xl p-4 border border-white/50">
            <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance Mode</label>
            <select
              defaultValue={settings.binanceMode || "SPOT"}
              onChange={(e) => setSettings({ ...settings, binanceMode: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="SPOT">SPOT</option>
              <option value="FUTURES">FUTURES</option>
              <option value="BOTH">BOTH</option>
            </select>
          </div>

          <div className="flex items-center gap-3 p-4 bg-blue-50 rounded-lg border border-blue-100">
            <input
              type="checkbox"
              defaultChecked={settings.testnet !== false}
              onChange={(e) => setSettings({ ...settings, testnet: e.target.checked })}
              className="w-5 h-5 text-blue-600 rounded"
            />
            <label className="text-sm font-medium text-gray-700">
              Testnet Mode (Safe for development)
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Max Allocation %</label>
              <input
                type="number"
                defaultValue={settings.riskMaxAllocationPct ?? 10}
                onChange={(e) => setSettings({ ...settings, riskMaxAllocationPct: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Max Open Positions</label>
              <input
                type="number"
                defaultValue={settings.riskMaxOpenPositions ?? 5}
                onChange={(e) => setSettings({ ...settings, riskMaxOpenPositions: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">SL % / TP %</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  defaultValue={settings.riskSlPct ?? 2}
                  onChange={(e) => setSettings({ ...settings, riskSlPct: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
                <input
                  type="number"
                  defaultValue={settings.riskTpPct ?? 4}
                  onChange={(e) => setSettings({ ...settings, riskTpPct: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
            </div>
          </div>

          <div className="pt-4">
            <GlossyButton type="submit" disabled={saving} className="w-full">
              {saving ? "Saving..." : "Save Changes"}
            </GlossyButton>
          </div>
        </form>
      </div>
    </div>
  );
}

function AgentsTab({ agentPerf, loading, onRefresh }: { agentPerf: any; loading: boolean; onRefresh: () => void }) {
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mb-4" />
        <p className="text-gray-600">Loading agent performance...</p>
      </div>
    );
  }

  const byAgent = agentPerf?.byAgent || {};
  const timeline = agentPerf?.timeline || [];
  const agents = Object.entries(byAgent).map(([name, data]: [string, any]) => ({
    name,
    ...data,
  }));

  return (
    <div className="space-y-8">
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-6">
        <h2 className="text-lg font-bold text-gray-800 mb-6">Agent Performance</h2>
        <p className="text-sm text-gray-500 mb-6">
          See how the super agent and each sub-agent (TA, sentiment, execution, reporter) have functioned.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {agents.length === 0 ? (
            <div className="col-span-3 p-8 text-center text-gray-500">No agent activity yet. Run an analysis from the dashboard.</div>
          ) : (
            agents.map((a) => (
              <GlossyCard key={a.name} className="p-5">
                <div className="flex items-center justify-between mb-4">
                  <span className="font-bold text-gray-800 capitalize">{a.name}</span>
                  <span className={`text-xs font-bold px-2 py-1 rounded-full ${a.total > 0 ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-500"}`}>
                    {a.total} decisions
                  </span>
                </div>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Executed</span>
                    <span className="font-medium text-gray-800">{a.executed}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Avg confidence</span>
                    <span className="font-medium text-gray-800">{(a.avgConf * 100).toFixed(1)}%</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2 mt-2">
                    <div
                      className="bg-blue-500 h-2 rounded-full transition-all duration-500"
                      style={{ width: `${Math.min((a.avgConf || 0) * 100, 100)}%` }}
                    />
                  </div>
                </div>
              </GlossyCard>
            ))
          )}
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-6">
        <h3 className="text-base font-bold text-gray-800 mb-4">Decision Confidence Over Time</h3>
        <div className="h-64 w-full">
          <ConfidenceGraph timeline={timeline} />
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-800">Decision Timeline</h3>
          <GlossyButton variant="ghost" onClick={onRefresh}>
            <RefreshCw className="w-4 h-4 mr-2" /> Refresh
          </GlossyButton>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Time</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Agent</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Side</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Confidence</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Executed</th>
              </tr>
            </thead>
            <tbody>
              {timeline.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-gray-500">No decisions yet</td>
                </tr>
              ) : (
                timeline.slice(0, 50).map((t: any) => (
                  <tr key={`${t.createdAt}-${t.agent}`} className="border-b border-gray-100/50 hover:bg-gray-50/50">
                    <td className="px-4 py-3 text-sm text-gray-700">{new Date(t.createdAt).toLocaleString()}</td>
                    <td className="px-4 py-3 text-sm font-medium text-gray-800 capitalize">{t.agent}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{t.symbol}</td>
                    <td className="px-4 py-3 text-sm font-medium {sideColor(t.side)}">{t.side}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{(t.confidence * 100).toFixed(1)}%</td>
                    <td className="px-4 py-3 text-sm">{t.executed ? "✅" : "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ConfidenceGraph({ timeline }: { timeline: any[] }) {
  const data = timeline
    .slice()
    .reverse()
    .slice(0, 20)
    .map((t) => ({
      name: new Date(t.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      confidence: Math.round((t.confidence || 0) * 100),
    }));

  return (
    <div className="w-full h-full">
      <LineChart data={data} />
    </div>
  );
}

function LineChart({ data }: { data: { name: string; confidence: number }[] }) {
  if (data.length === 0) return <div className="h-full flex items-center justify-center text-gray-400 text-sm">No data</div>;

  const height = 260;
  const padding = 40;
  const confidences = data.map((d) => d.confidence);
  const maxConf = Math.max(...confidences, 80);
  const minConf = Math.min(...confidences, 0);

  const points = data.map((d, i) => {
    const x = padding + (i / Math.max(data.length - 1, 1)) * (300 - 2 * padding);
    const y = height - padding - ((d.confidence - minConf) / Math.max(maxConf - minConf, 1)) * (height - 2 * padding);
    return `${x},${y}`;
  }).join(" ");

  return (
    <svg viewBox={`0 0 340 ${height}`} className="w-full max-w-md mx-auto" preserveAspectRatio="none">
      <defs>
        <linearGradient id="grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polyline points={points} fill="none" stroke="url(#grad)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <polyline points={points} fill="none" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {data.map((d, i) => (
        <circle
          key={i}
          cx={padding + (i / Math.max(data.length - 1, 1)) * (300 - 2 * padding)}
          cy={height - padding - ((d.confidence - minConf) / Math.max(maxConf - minConf, 1)) * (height - 2 * padding)}
          r={3.5}
          fill="#3b82f6"
          stroke="white"
          strokeWidth="2"
        />
      ))}
      <text x="20" y={height - 10} fill="#94a3b8" fontSize="11">{minConf}%</text>
      <text x="20" y={padding - 10} fill="#94a3b8" fontSize="11">{maxConf}%</text>
    </svg>
  );
}